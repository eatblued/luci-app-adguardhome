'use strict';
'require view';
'require poll';
'require rpc';

var readLog = rpc.declare({
	object: 'luci.adguardhome',
	method: 'getRuntimeLog',
	params: ['offset', 'identity'],
	expect: { '': {} },
	reject: true
});

function parseLine(line) {
	var m = line.match(/^(?:(\d{4}\/\d\d\/\d\d) (\d\d:\d\d:\d\d)(?:\.\d+)?\s+(?:\d+#\d+\s+)?)?(?:\[(debug|info|warn|warning|error|fatal|panic)\]\s*)?(.*)$/i);
	var level = (m[3] || '').toLowerCase();
	// AdGuardLegacyHandler writes warnings as [info] [component: ]warning: ...
	if (level === 'warning' || (level === 'info' && /^(?:[\w.-]+:\s+)?warning:/i.test(m[4]))) level = 'warn';
	if (level === 'fatal' || level === 'panic') level = 'error';
	var label = {debug: _('Debug'), info: _('Info'), warn: _('Warning'), error: _('Error')}[level] || '';
	return { date: m[1] || '', time: m[2] || '', level: level, label: label,
		body: m[4], search: (line + ' ' + label).toLowerCase() };
}

// Only use complete resource records. Never join fragments across concurrent requests.
function summarize(entries) {
	var groups = new Map(), summary = [];
	for (var e of entries) {
		if (e.level === 'debug') {
			var match = e.body.match(/^dnsproxy: out line_num=\d+ line="([^;"\\\s]+)\\t\d+\\tIN\\t(A|AAAA|CNAME)\\t([^"\\\s]+)"$/);
			if (!match) {
				// Keep standalone debug events. The Debug filter also shows raw DNS packet fragments.
				if (!/^dnsproxy: (in|out) line_num=\d+ line=/.test(e.body)) summary.push(e);
				continue;
			}
			var host = match[1].replace(/\.$/, ''), value = match[3].replace(/\.$/, '');
			var key = host + '|' + e.date + '|' + e.time + '|' + match[2];
			var group = groups.get(key);
			if (!group) {
				group = { ips: new Set(), count: 0, row: Object.assign({}, e, {level: 'answer', label: _('Answer')}) };
				groups.set(key, group);
				summary.push(group.row);
			}
			group.ips.add(value);
			group.count++;
			group.row.body = host + ' ' + match[2] + ' → ' + Array.from(group.ips).join('、') + (group.count > 1 ? '  × ' + group.count : '');
			group.row.search = (group.row.body + ' ' + group.row.label + ' ' + group.row.time).toLowerCase();
		} else if (e.body.trim()) {
			// Do not drop repeated warnings or errors.
			summary.push(e);
		}
	}
	return summary;
}

return view.extend({
	handleSave: null,
	handleSaveApply: null,
	handleReset: null,

	render: function() {
		var auto = E('input', { type: 'checkbox', checked: true });
		var refresh = E('button', { type: 'button', 'class': 'btn agh-update', 'aria-label': _('Refresh'), title:_('Refresh') }, E('span', {}, _('Refresh')));
		var search = E('input', { type: 'search', placeholder: _('Search logs'), 'aria-label': _('Search logs') });
		var note = E('div', { 'class': 'agh-stamp', role: 'status' });
		var list = E('div', { 'class': 'agh-lines', tabindex: '0', 'aria-label': _('Runtime log') });
		var filters = ['', 'debug', 'info', 'warn', 'error'];
		var buttons = [_('All'), _('Debug'), _('Info'), _('Warning'), _('Error')].map(function(label, i) {
			var btn = E('button', { type: 'button', 'aria-pressed': String(i === 0) }, label);
			btn.onclick = function() {
				level = filters[i];
				buttons.forEach(function(b) { b.setAttribute('aria-pressed', String(b === btn)); });
				draw(true);
			};
			return btn;
		});
		var level = '', offset = 0, identity = '', bytes = new Uint8Array(), entries = [], summary = [];
		var stamp = '', failed = false, busy = false;
		function draw(reset) {
			var query = search.value.trim().toLowerCase();
			var pool = level ? entries.filter(function(e) {
				return level === e.level;
			}) : summary;
			var shown = pool.filter(function(e) { return e.search.includes(query); }).slice(0, 200);
			note.textContent = (failed ? _('Unable to read runtime log') + ' · ' : '') +
				stamp + ' · ' + shown.length + ' / ' + pool.length + ' ' + _('entries') + ' · ' + _('Newest first');
			var pos = reset ? 0 : list.scrollTop;
			var rows = document.createDocumentFragment();
			shown.forEach(function(e) {
				var time = E('time'), tag = E('b'), message = E('span');
				time.title = e.date;
				time.textContent = e.time;
				tag.textContent = e.label;
				message.textContent = e.body;
				rows.appendChild(E('div', { 'class': 'agh-line ' + e.level }, [tag, time, message]));
			});
			if (!shown.length && !failed)
				rows.appendChild(E('span', {}, pool.length ? _('No matching entries') : _('No log entries')));
			list.replaceChildren(rows);
			list.scrollTop = pos; paused();
		}
		async function update() {
			if (busy) return;
			refresh.disabled = busy = true;
			try {
				var result = await readLog(offset, identity);
				var chunk = atob(result.previous_b64 || '') + atob(result.content_b64);
				var replace = result.reset || result.identity !== identity;
				if (!replace && !chunk.length && !failed) {
					stamp = new Date().toTimeString().slice(0, 8) + ' ' + _('refreshed');
					note.firstChild.nodeValue = note.firstChild.nodeValue.replace(/^\d\d:\d\d:\d\d/, stamp.slice(0,8));
					return;
				}
				var keep = replace ? 0 : Math.min(bytes.length, Math.max(0, 262144 - chunk.length));
				var next = new Uint8Array(keep + chunk.length);
				if (keep) next.set(bytes.subarray(bytes.length - keep));
				for (var i = 0; i < chunk.length; i++) next[keep + i] = chunk.charCodeAt(i);
				var lines = new TextDecoder().decode(next).replace(/\0/g, '').split(/\r?\n/);
				if (result.offset > next.length || (!replace && keep < bytes.length)) lines.shift();
				if (replace || chunk.length) {
					entries = lines.filter(Boolean).reverse().map(parseLine);
					summary = summarize(entries);
				}
				bytes = next;
				offset = result.offset;
				identity = result.identity;
				stamp = new Date().toTimeString().slice(0, 8) + ' ' + _('refreshed');
				failed = false;
			} catch (err) {
				failed = true;
			} finally {
				refresh.disabled = busy = false;
			}
			draw(false);
		}
		var topLink = E('button', {type:'button',class:'log-back',hidden:true}, _('Paused · Back to top'));
		topLink.onclick=function(){ list.scrollTop=0; paused(); };
		function paused(){
			topLink.hidden = list.scrollTop <= 0;
			topLink.textContent = auto.checked ? _('Paused · Back to top') : '回顶部';
			if(!topLink.hidden && !topLink.parentNode) note.appendChild(topLink);
		}
		list.addEventListener('scroll',paused,{passive:true});
		auto.addEventListener('change',paused);
		search.oninput = function() { draw(true); };
		refresh.onclick = update;
		auto.onchange = function() { if (auto.checked && !list.scrollTop) update(); };
		this.tick = function() { if (auto.checked && !document.hidden && list.scrollTop === 0) return update(); };
		poll.add(this.tick, 10);
		update();

		return E('div', {}, [
			E('link', { rel: 'stylesheet', href: L.resource('view/adguardhome/compact.css') }),
			E('div', { 'class': 'agh-compact-card agh-log-controls' }, [
				E('div', { 'class': 'agh-head' }, [
					E('div', { 'class': 'agh-title log' }, _('Runtime log')),
					E('div', { 'class': 'agh-toolbar' }, [
						E('label', {}, [_('Auto refresh'), auto]), refresh
					])
				]),
				E('div', { 'class': 'agh-head agh-filters' }, [E('div', { 'class': 'agh-seg' }, buttons), search]),
				note, list,
				E('div', { 'class': 'agh-storage' }, [
					_('Storage location'), E('code', {}, '/tmp/AdGuardHome.log')
				])
			])
		]);
	},
	unload: function() {
		if (this.tick) poll.remove(this.tick);
	}
});
