'use strict';
'require view';
'require fs';
'require poll';
'require rpc';
'require ui';
'require view/adguardhome/status as status';

var readDnsPath = rpc.declare({ object: 'luci.adguardhome', method: 'getDnsPath', expect: {'':{}}, reject: true });

return view.extend({
	handleSave: null,
	handleSaveApply: null,
	handleReset: null,

	render: function() {
		var dnsValue = E('span', {}, '—'), dnsPort = E('span',{},'—'), http = E('span',{},'—');
		var external = null, currentMode = '', allowed = false, running = false, acting = false;
		function lineIcon(path) {
			var ns='http://www.w3.org/2000/svg', svg=document.createElementNS(ns,'svg'), shape=document.createElementNS(ns,'path');
			for (var [k,v] of Object.entries({viewBox:'0 0 24 24', width:16, height:16, fill:'none',stroke:'currentColor','stroke-width':1.7,'stroke-linecap':'round','stroke-linejoin':'round','aria-hidden':true})) svg.setAttribute(k,v);
			shape.setAttribute('d',path); svg.appendChild(shape); return svg;
		}
		var power = E('button',{type:'button',class:'btn'}), restart = E('button',{type:'button',class:'btn'},_('Restart'));
		var dashboard = E('button', { type:'button', class:'agh-open' }, [
			_('Open dashboard'), lineIcon('M14 4h6v6m0-6L10 14m0-9H4v15h15v-6')
		]);
		var url = null;
		dashboard.onclick = function() {
			if (url && !dashboard.disabled) window.open(url, '_blank', 'noopener,noreferrer');
		};
		function showDns() {
			dnsValue.textContent = currentMode === 'none' ? (external == null ? '—' : external ? _('External forwarding') : _('No redirect detected')) :
				({'redirect':_('Firewall redirect'),'exchange':_('Direct'),'dnsmasq-upstream':_('Upstream')})[currentMode] || '—';
		}
		function refreshDns() {
			if (document.hidden) return;
			return readDnsPath().then(function(r) {
				dnsPort.textContent = r.port || '—'; external = !!r.external; showDns();
			}).catch(function(){ external = null; dnsValue.textContent = dnsPort.textContent = '—'; });
		}
		function controls(){
			power.replaceChildren(lineIcon(running?'M7 5h10q2 0 2 2v10q0 2-2 2H7q-2 0-2-2V7q0-2 2-2Z':'M6 4l13 8-13 8Z'),running ? _('Stop') : _('Start'));
			dashboard.disabled = acting || !running || !url;
			power.disabled = acting || (!running && !allowed);
			restart.disabled = acting || !running;
			power.hidden = restart.hidden = !L.hasViewPermission();
		}
		async function act(action) {
			if (acting || !L.hasViewPermission()) return;
			if (action !== 'start' && !window.confirm(_('This may interrupt DNS resolution. Continue?'))) return;
			acting = true; controls();
			try {
				var r = await fs.exec('/etc/init.d/AdGuardHome', [action]);
				if (!r || r.code) throw new Error();
				await Promise.all([sharedStatus.refresh(),refreshDns()]);
			} catch (_) { ui.addNotification(null,E('p',{},'AdGuard Home 操作失败，请检查日志'),'error'); }
			finally { acting = false; controls(); }
		}
		power.onclick = function(){ return act(running?'stop':'start'); };
		restart.prepend(lineIcon('M3 10a9 9 0 1 1 2 8M3 4v7h7'));
		restart.onclick = function(){ return act('restart'); };
		controls();
		var sharedStatus = status.render(null, function(info,live) {
			currentMode = info.mode; allowed = info.enabled; running = live;
			var port = String(info.httpport || '');
			http.textContent = port || '—';
			url = /^[0-9]+$/.test(port) && +port > 0 && +port < 65536
				? 'http://' + window.location.hostname + ':' + port + '/' : null;
			showDns(); controls();
		});
		refreshDns(); poll.add(refreshDns,30);

		var header = E('div', {class:'agh-head'},[
			E('div',{class:'agh-title shield'},[E('span',{class:'agh-mark','aria-hidden':'true'}),E('div',{},[E('div',{},'AdGuard Home'),sharedStatus.service])]),
			E('div',{class:'agh-toolbar'},[power,restart])
		]);
		function fact(name, value, icon) {
			return E('div', {}, [E('small', {}, [lineIcon(icon), name]), E('strong', {}, value)]);
		}
		var overview = E('div', {class:'agh-compact-card agh-overview'}, [header,
			E('div', {class:'agh-facts'}, [
				fact(_('Management port'), E('span', {class:'agh-port'}, [http, dashboard]), 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M2 12h20M12 2q-9 10 0 20 9-10 0-20'),
				fact(_('DNS access'), dnsValue, 'M4 6h15l-3-3m3 3-3 3M20 18H5l3-3m-3 3 3 3'),
				fact(_('DNS port'), dnsPort, 'M3 5h18v11h-6v3H9v-3H3ZM7 8v3m5-3v3m5-3v3'),
				fact(_('Core version'), sharedStatus.version, 'M12 3 3 8v9l9 5 9-5V8ZM3 8l9 5 9-5m-9 5v9M7.5 5.5l9 5')
			])
		]);
		overview.appendChild(sharedStatus.feedback);
		return E([E('link', { rel: 'stylesheet', href: L.resource('view/adguardhome/compact.css') }), overview]);
	}
});
