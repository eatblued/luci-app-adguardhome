'use strict';
'require view';
'require form';
'require fs';
'require poll';
'require request';
'require rpc';
'require ui';
'require view/adguardhome/status as status';

var readDnsPath = rpc.declare({ object: 'luci.adguardhome', method: 'getDnsPath', expect: {'':{}}, reject: true });
var callManualConfig = rpc.declare({
	object: 'luci.adguardhome',
	method: 'getManualConfig',
	expect: { '': {} },
	reject: true
});

var callChangeWebPassword = rpc.declare({
	object: 'luci.adguardhome',
	method: 'changeWebPassword',
	params: [ 'hash', 'revision' ],
	expect: { '': {} },
	reject: true
});

var bcryptLoader;

function loadBcrypt() {
	if (window.TwinBcrypt)
		return Promise.resolve(window.TwinBcrypt);

	if (!bcryptLoader) {
		bcryptLoader = new Promise(function(resolve, reject) {
			var script = document.createElement('script');
			script.src = L.resource('twin-bcrypt.min.js');
			script.onload = function() {
				if (window.TwinBcrypt)
					resolve(window.TwinBcrypt);
				else
					reject(new Error('bcrypt unavailable'));
			};
			script.onerror = reject;
			document.head.appendChild(script);
		}).catch(function(error) {
			bcryptLoader = null;
			throw error;
		});
	}

	return bcryptLoader;
}

function renderPasswordPanel() {
	var input = E('input', {
		type: 'password', id: 'agh-web-password', autocomplete: 'new-password',
		placeholder: _('New password'), 'aria-label': _('New password'), spellcheck: 'false'
	});
	var again = input.cloneNode(false);
	again.id = 'agh-confirm-password';
	again.placeholder = _('Confirm password');
	again.setAttribute('aria-label', again.placeholder);
	var show = E('button', {type:'button',class:'btn'}, _('Show password'));
	show.onclick = function() {
		var reveal = input.type === 'password';
		input.type = again.type = reveal ? 'text' : 'password';
		show.textContent = reveal ? _('Hide password') : _('Show password');
	};
	var submit = E('button', { type: 'button', 'class': 'btn cbi-button cbi-button-apply' }, _('Change password'));
	var notice = E('span', { role: 'status', 'aria-live': 'polite' });
	var panel = E('details', { 'class': 'agh-password' }, [
		E('summary', {}, _('Change browser management password')),
		E('div', { 'class': 'agh-password-row' }, [input, show, again, submit]),
		notice
	]);
	var busy = false;
	function sync() {
		again.disabled = input.disabled = busy || !L.hasViewPermission();
		submit.disabled = input.disabled || !input.value;
	}
	panel.ontoggle = function() {
		if (!panel.open) {
			input.value = again.value = '';
			if (input.type !== 'password') show.click();
			notice.textContent = '';
			sync();
		}
	};
	again.oninput = input.oninput = function() { notice.textContent = ''; sync(); };
	again.onkeydown = input.onkeydown = function(event) {
		if (event.key === 'Enter' && !event.isComposing) {
			event.preventDefault();
			event.stopPropagation();
			submit.click();
		}
	};
	submit.onclick = async function() {
		if (busy || !input.value || !L.hasViewPermission()) return;
		if (again.value !== input.value) {
			notice.className = 'error';
			notice.textContent = _('Passwords do not match');
			again.focus();
			return;
		}
		busy = true;
		sync();
		notice.className = '';
		notice.textContent = _('Changing password...');
		try {
			var config = await callManualConfig();
			if (config.source !== 'current' || !config.revision) {
				notice.className = 'error';
				notice.textContent = _('Unable to read config');
				return;
			}
			var bcrypt = await loadBcrypt();
			if (!panel.open || !input.value) return;
			var hash = bcrypt.hashSync(input.value);
			input.value = again.value = '';
			if (input.type !== 'password') show.click();
			var result = await callChangeWebPassword(hash, config.revision);
			notice.className = result.changed ? 'ok' : 'error';
			if (result.changed) notice.textContent = _('Password changed');
			else if (result.reason === 'busy') notice.textContent = _('Another core task is running. This operation did not start. Try again when it finishes.');
			else if (result.reason === 'reload_failed') notice.textContent = _('Service reload failed. Reload the configuration to check the saved changes.');
			else if (result.reason === 'conflict') notice.textContent = _('Configuration changed. Please try again.');
			else notice.textContent = _('Password change failed');
		} catch (err) {
			notice.className = 'error';
			notice.textContent = _('Password change failed');
		} finally {
			input.value = again.value = '';
			if (input.type !== 'password') show.click();
			busy = false;
			sync();
		}
	};
	sync();
	return panel;
}

var callInterfaces = rpc.declare({
	object: 'luci.adguardhome',
	method: 'getInterfaces',
	expect: { '': {} },
	reject: true
});

var callCoreUpdate = rpc.declare({
	object: 'luci.adguardhome',
	method: 'getCoreUpdate',
	expect: { '': {} },
	reject: true
});

var callStartCoreUpdate = rpc.declare({
	object: 'luci.adguardhome',
	method: 'startCoreUpdate',
	params: [ 'force' ],
	expect: { '': {} },
	reject: true
});

var callPrepareCoreUpload = rpc.declare({
	object: 'luci.adguardhome', method: 'prepareCoreUpload', expect: { '': {} }, reject: true
});
var callStartCoreUpload = rpc.declare({
	object: 'luci.adguardhome', method: 'startCoreUpload', params: [ 'token', 'sha256' ], expect: { '': {} }, reject: true
});
var callCancelCoreUpload = rpc.declare({
	object: 'luci.adguardhome', method: 'cancelCoreUpload', params: [ 'token' ], reject: true
});

function localizeUpdateLog(log) {
	return log.split('\n').map(function(line) {
		if (!line)
			return '';
		var translated = _(line, 'Core update log');
		var separator = line.indexOf(': ');
		if (translated !== line || separator === -1)
			return translated;

		var label = line.slice(0, separator);
		var value = line.slice(separator + 2);
		if (label === 'Current AdGuard Home version' && value === 'unknown')
			value = _('unknown', 'Core update log');
		return _(label, 'Core update log') + ': ' + value;
	}).join('\n');
}

function updateProgress(result) {
	if (result.phase === 'downloading') {
		var label = _('Downloading', 'Core update log');
		var bytes = Math.max(0, Number(result.downloaded) || 0);
		var total = Number(result.total) || 0;
		if (!bytes && !total)
			return label + '...';
		var unit = Math.max(bytes, total) < 1048576 ? 1024 : 1048576;
		var suffix = unit === 1024 ? ' KiB' : ' MiB';
		var progress = label + ' ' + (bytes / unit).toFixed(1);
		if (total <= 0)
			return progress + suffix;
		var percent = Math.min(100, Math.floor(100 * bytes / total));
		return progress + ' / ' + (total / unit).toFixed(1) + suffix + ' (' + percent + '%)';
	}
	return {
		checking: _('Check...'),
		verifying: _('Verifying core...'),
		backing_up: _('Backing up core and YAML...'),
		installing: _('Installing core...'),
		restarting: _('Restarting service...')
	}[result.phase] || '';
}

return view.extend({
	handleSaveApply: function(ev, mode) {
		var target = {
			mode: this.redirectOption.formvalue('AdGuardHome') || 'none',
			enabled: this.enabledOption.formvalue('AdGuardHome') === '1'
		};
		if (this.externalDns && target.mode !== 'none' && target.enabled && !window.confirm('已检测到外部 DNS 转发，额外接管可能造成冲突。仍要继续吗？')) return Promise.resolve();
		this.sharedStatus.beginSwitch(target);
		return this.handleSave(ev).then(function() {
			ui.changes.apply(mode == '0');
		}).catch(function(error) {
			this.sharedStatus.cancelSwitch();
			throw error;
		}.bind(this));
	},

	load: function() {
		return callInterfaces().catch(function() { return { interfaces: [] }; });
	},

	render: function(data) {
		let m, s, o;
		var self = this;
		var interfaces = data.interfaces || [];

		m = new form.Map('AdGuardHome');

		s = m.section(
			form.TypedSection,
			'AdGuardHome'
		);

		s.anonymous = true;
		s.addremove = false;
		s.renderContents = function(cfgsections, nodes) {
			var card = form.TypedSection.prototype.renderContents.call(this, cfgsections, nodes);
			card.classList.add('agh-compact-card', 'agh-base-card');
			return card;
		};

		o = s.option(
			form.Flag,
			'enabled',
			_('Enable and start at boot')
		);
		this.enabledOption = o;
		o.default = '0';
		o.rmempty = false;

		o = s.option(
			form.Value,
			'httpport',
			_('Browser management port')
		);
		o.datatype = 'port';
		o.placeholder = '3000';
		o.default = '3000';
		o.rmempty = false;

		o = s.option(
			form.ListValue,
			'redirect',
			_('DNS handling mode')
		);

		this.redirectOption = o;
		o.value('none', _('Do not handle DNS'));
		o.value('redirect', _('Forward port 53 requests through the firewall (recommended)'));
		o.value('dnsmasq-upstream', _('Run as dnsmasq upstream server'));
		o.value('exchange', _('Use port 53 instead of dnsmasq'));

		o.default = 'none';
		o.rmempty = false;

		o = s.option(
			form.DynamicList,
			'wan_ifname',
			_('Network devices excluded from forwarding'),
			_('DNS requests arriving on these network devices are not forwarded to AdGuardHome')
		);
		o.depends('redirect', 'redirect');
		o.retain = true;
		o.datatype = 'string';
		o.rmempty = true;
		interfaces.filter(function(name) { return name !== 'lo'; }).forEach(function(name) {
			o.value(name, name);
		});

		o = s.option(
			form.Value,
			'binpath',
			_('Bin Path')
		);
		o.default = '/usr/bin/AdGuardHome/AdGuardHome';
		o.rmempty = false;

		o = s.option(
			form.Value,
			'configpath',
			_('Config Path')
		);
		o.default = '/etc/AdGuardHome.yaml';
		o.rmempty = false;

		o = s.option(
			form.Value,
			'workdir',
			_('Work dir')
		);
		o.default = '/usr/bin/AdGuardHome';
		o.rmempty = false;


		return m.render().then(function(node) {
			var packageNote = E('div', { 'class': 'cbi-value-description agh-core-package' });
			var dnsValue = E('span', {}, '—'), dnsPort = E('span',{},'—'), http = E('span',{},'—');
			var external = false, currentMode = '', allowed = false, running = false, acting = false;
			function lineIcon(path) {
				var ns='http://www.w3.org/2000/svg', svg=document.createElementNS(ns,'svg'), shape=document.createElementNS(ns,'path');
				for (var [k,v] of Object.entries({viewBox:'0 0 24 24', width:16, height:16, fill:'none',stroke:'currentColor','stroke-width':1.7,'stroke-linecap':'round','stroke-linejoin':'round','aria-hidden':true})) svg.setAttribute(k,v);
				shape.setAttribute('d',path); svg.appendChild(shape); return svg;
			}
			var power = E('button',{type:'button',class:'btn'}), restart = E('button',{type:'button',class:'btn'},_('Restart'));
			function showDns() {
				dnsValue.textContent = currentMode === 'none' ? (external ? _('External forwarding') : _('No redirect detected')) :
					({'redirect':_('Firewall redirect'),'exchange':_('Direct'),'dnsmasq-upstream':_('Upstream')})[currentMode] || '—';
			}
			function refreshDns() {
				if (document.hidden) return;
				return readDnsPath().then(function(r) {
					dnsPort.textContent = r.port || '—'; self.externalDns = external = !!r.external; showDns();
				}).catch(function(){ dnsValue.textContent = dnsPort.textContent = '—'; });
			}
			function controls(){
				power.replaceChildren(lineIcon(running?'M7 5h10q2 0 2 2v10q0 2-2 2H7q-2 0-2-2V7q0-2 2-2Z':'M6 4l13 8-13 8Z'),running ? _('Stop') : _('Start'));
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
			var sharedStatus = status.render(function(info) {
				var manager = info.package_manager;
				packageNote.textContent = manager === 'apk' || manager === 'opkg'
					? _('This core is managed by %s. Updating it here leaves the recorded package version unchanged.').replace('%s', manager)
					: '';
			}, function(info,live) {
				currentMode = info.mode; allowed = info.enabled; running = live;
				http.textContent = info.httpport || '—'; showDns(); controls();
			});
			refreshDns(); poll.add(refreshDns,30);
			self.sharedStatus = sharedStatus;

			var updateButton = E('button', {
				'class': 'btn cbi-button agh-update', 'type': 'button'
			}, _('Update core'));
			var forceButton = E('button', {
				'class': 'btn cbi-button agh-force', 'type': 'button'
			}, _('Force update'));
			var uploadButton = E('button', {
				'class': 'btn cbi-button', 'type': 'button'
			}, _('Upload core'));
			var updateMessage = E('span', { 'class': 'agh-update-status', 'role': 'status' }, '');
			var fileInput = E('input', { 'class': 'cbi-input-file', 'type': 'file', 'aria-label': _('Core file') });
			var fileError = E('p', { 'role': 'alert' });
			var digestInput = E('input', {
				'class': 'cbi-input-text', 'id': 'agh-upload-sha256', 'type': 'text',
				'autocomplete': 'off', 'autocapitalize': 'none', 'spellcheck': 'false',
				'aria-describedby': 'agh-upload-sha256-error'
			});
			var digestError = E('p', { 'id': 'agh-upload-sha256-error', 'role': 'alert' });
			var installButton = E('button', {
				'class': 'btn cbi-button cbi-button-apply', 'type': 'button'
			}, _('Upload and install'));
			var reverseLog = E('input', { 'type': 'checkbox' });
			var updateLog = E('textarea', {
				'class': 'cbi-input-textarea agh-update-log', 'rows': 8, 'readonly': 'readonly',
				'style': 'display:none;'
			});
			var logOptions = E('label', { 'class': 'agh-update-options', 'style': 'display:none;' }, [
				reverseLog, E('span', {}, _('reverse'))
			]);
			var updatePanel = E('div', { 'class': 'agh-compact-card agh-core' }, [
				E('div', { 'class': 'agh-head' }, [
					E('div', { 'class': 'agh-title chip' }, [ _('Core management') ]),
					E('div', { 'class': 'agh-toolbar' }, [updateButton, uploadButton, forceButton])
				]),
				updateMessage, packageNote, logOptions, updateLog
			]);
			var lastLog = '';
			var starting = false;
			var startError = '';
			var statusRequest = 0;
			var activeUpdate = false;
			var updateFinishedHere = false;
			var messages = {
				current: _('Already up to date'),
				finished: _('Updated'),
				start_failed: _('Core installed, service failed to start'),
				failure: _('Update failed'),
				restore_start_failed: _('Service failed to start during restore'),
				rollback_failed: _('Rollback incomplete. The previous files are kept for the next attempt.', 'Core update log'),
				rollback_start_failed: _('The previous files were restored, but the original service failed to start.', 'Core update log'),
				backup_failed: _('Backup failed'),
				restore_failed: _('Restore failed'),
				delete_failed: _('Delete failed')
			};

			function selectedDigest() {
				var value = digestInput.value.trim();
				if (!value)
					return '';
				var match = /^(?:sha256:)?([0-9a-f]{64})$/i.exec(value);
				return match ? match[1].toLowerCase() : null;
			}

			function updateSelection() {
				var file = fileInput.files[0];
				var invalid = file && (file.size === 0 || file.size > 128 * 1024 * 1024);
				var invalidDigest = selectedDigest() === null;
				fileError.hidden = !invalid;
				fileError.textContent = invalid ? _('Choose a non-empty file of up to 128 MiB.') : '';
				digestError.hidden = !invalidDigest;
				digestError.textContent = invalidDigest ? _('Enter 64 hexadecimal characters with or without the sha256: prefix.') : '';
				digestInput.setAttribute('aria-invalid', String(invalidDigest));
				installButton.disabled = uploadButton.disabled || !file || invalid || invalidDigest;
			}

			function setBusy(busy) {
				updateButton.disabled = forceButton.disabled = uploadButton.disabled = !!(busy || m.readonly);
				updateSelection();
			}
			setBusy(false);

			function showLog() {
				updateLog.value = reverseLog.checked ? lastLog.split('\n').reverse().join('\n') : lastLog;
			}
			reverseLog.addEventListener('change', showLog);

			function showUpdateStatus(result) {
				var state = result.state || 'idle';
				if (state === 'running') {
					startError = '';
					activeUpdate = true;
				} else if (activeUpdate && state !== 'idle') {
					activeUpdate = false;
					updateFinishedHere = true;
					sharedStatus.refresh();
				}

				setBusy(state === 'running');
				if (state === 'running' || updateFinishedHere) {
					updateMessage.textContent = state === 'running' ? updateProgress(result) : messages[state] || '';
					if (state === 'failure' && result.reason === 'target_yaml_invalid')
						updateMessage.textContent += ': ' + _('The target core could not validate the current YAML configuration.', 'Core update log');
					lastLog = localizeUpdateLog(result.log || '');
					logOptions.style.display = lastLog ? 'inline-flex' : 'none';
					updateLog.style.display = lastLog ? 'block' : 'none';
					showLog();
				} else {
					updateMessage.textContent = startError;
					lastLog = '';
					logOptions.style.display = updateLog.style.display = 'none';
				}
			}

			function refreshUpdate() {
				if (starting)
					return;
				var request = ++statusRequest;
				return Promise.resolve(callCoreUpdate()).then(function(result) {
					if (request === statusRequest)
						showUpdateStatus(result);
				}).catch(function() {
					if (request === statusRequest)
						updateMessage.textContent = _('Update status unavailable');
				});
			}

			function runUpdate(start, message, failure) {
				if (updateButton.disabled)
					return;
				starting = true;
				startError = '';
				statusRequest++;
				activeUpdate = true;
				updateFinishedHere = false;
				setBusy(true);
				updateMessage.textContent = message;
				lastLog = '';
				showLog();
				updateLog.style.display = logOptions.style.display = 'none';
				return start().then(function(result) {
					starting = false;
					if (!result.started) {
						if (result.reason !== 'busy')
							throw new Error();
						ui.addNotification(null, E('p', {}, _('Another core task is running. This operation did not start. Try again when it finishes.')));
					}
					return refreshUpdate();
				}).catch(function() {
					starting = false;
					activeUpdate = false;
					setBusy(false);
					startError = failure;
					updateMessage.textContent = startError;
				});
			}

			function startUpdate(force) {
				return runUpdate(function() { return callStartCoreUpdate(force); }, _('Check...'), _('Unable to start update'));
			}

			async function uploadCore(file, digest) {
				var upload = await callPrepareCoreUpload();
				if (!upload.token || !upload.path)
					throw new Error();

				var started = false;
				try {
					var data = new FormData();
					data.append('sessionid', rpc.getSessionID());
					data.append('filename', upload.path);
					data.append('filedata', file);
					var response = await request.post(L.env.cgi_base + '/cgi-upload', data, {
						timeout: 0,
						progress: function(event) {
							if (event.lengthComputable && event.total > 0)
								updateMessage.textContent = _('Uploading core...') + ' ' + Math.floor(event.loaded * 100 / event.total) + '%';
						}
					});
					var receipt = response.json();
					if (!response.ok || !receipt || receipt.failure || Number(receipt.size) !== file.size)
						throw new Error();
					var result = await callStartCoreUpload(upload.token, digest);
					started = result.started;
					return result;
				} finally {
					if (!started)
						await callCancelCoreUpload(upload.token).catch(function() {});
				}
			}

			fileInput.addEventListener('change', updateSelection);
			digestInput.addEventListener('input', updateSelection);
			installButton.addEventListener('click', function() {
				var digest = selectedDigest();
				if (installButton.disabled || digest === null)
					return;
				var file = fileInput.files[0];
				ui.hideModal();
				fileInput.value = '';
				return runUpdate(function() { return uploadCore(file, digest); }, _('Uploading core...'), _('Unable to upload or install the core.'));
			});
			uploadButton.addEventListener('click', function() {
				if (uploadButton.disabled)
					return;
				fileInput.value = '';
				digestInput.value = '';
				updateSelection();
				ui.showModal(_('Upload core'), [
					E('p', {}, _('Choose the AdGuard Home Linux binary or its official .tar.gz archive for this device (up to 128 MiB). Use a trusted source.')),
					fileInput, fileError,
					E('div', { 'class': 'agh-upload-digest' }, [
						E('label', { 'for': digestInput.id }, _('File SHA-256 (optional)')),
						digestInput, digestError
					]),
					E('div', { 'class': 'right' }, [
						E('button', { 'class': 'btn', 'type': 'button', 'click': ui.hideModal }, _('Cancel')), ' ', installButton
					])
				]);
			});
			updateButton.addEventListener('click', function() { return startUpdate(false); });
			forceButton.addEventListener('click', function() { return startUpdate(true); });
			// Check once on entry and only poll while an upgrade is in flight.
			refreshUpdate();
			poll.add(function() {
				if (!document.hidden && activeUpdate && !starting) return refreshUpdate();
			}, 1);
			var settingsCard = node.querySelector('.cbi-section');
			var settingsFields = settingsCard.querySelector('.cbi-section-node') || settingsCard;
			var header = E('div', {class:'agh-head'},[
				E('div',{class:'agh-title shield'},[E('div',{},[E('div',{},'AdGuard Home'),sharedStatus.service])]),
				E('div',{class:'agh-toolbar'},[power,restart])
			]);
			var glyphs=['M12 3 3 8v9l9 5 9-5V8ZM3 8l9 5 9-5m-9 5v9M7.5 5.5l9 5','M4 6h15l-3-3m3 3-3 3M20 18H5l3-3m-3 3 3 3','M3 5h18v11h-6v3H9v-3H3ZM7 8v3m5-3v3m5-3v3','M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M2 12h20M12 2q-9 10 0 20 9-10 0-20'];
			function fact(name,value) {return E('div',{},[E('small',{},[lineIcon(glyphs.shift()),name]),E('strong',{},value)]);}
			var overview = E('div',{class:'agh-compact-card agh-overview'},[header,
				E('div',{class:'agh-facts'},[fact(_('Core version'),sharedStatus.version),fact(_('DNS access'),dnsValue),fact(_('DNS port'),dnsPort),fact(_('Management port'),http)])]);
			settingsCard.parentNode.insertBefore(overview,settingsCard);
			var enabled = settingsFields.querySelector('[data-name="enabled"]');
			if (enabled) enabled.prepend(E('div',{class:'agh-title chip'},_('Basic settings')));
			var paths = E('details', {}, [E('summary', {}, _('Core and file paths'))]);
			['binpath', 'configpath', 'workdir'].forEach(function(name) {
				var field = node.querySelector('[data-name="' + name + '"]');
				if (field) paths.appendChild(field);
			});
			settingsFields.appendChild(sharedStatus.feedback);
			settingsFields.appendChild(renderPasswordPanel());
			settingsFields.appendChild(paths);
			paths.appendChild(updatePanel);

			var portInput = node.querySelector('[data-name="httpport"] input');
			if (portInput) {
				var webLink = E('button', { 'type': 'button', 'class': 'btn agh-open' }, _('Open dashboard'));
				var host = window.location.hostname;
				if (host.indexOf(':') >= 0 && host.charAt(0) !== '[')
					host = '[' + host + ']';

				function updateWebLink() {
					var port = portInput.value.trim();
					var valid = /^[0-9]+$/.test(port) && +port >= 1 && +port <= 65535;
					webLink.onclick = valid ? function() {
						window.open('http://' + host + ':' + port + '/', '_blank', 'noopener,noreferrer');
					} : null;
					webLink.disabled = !valid;
				}

				var portField=portInput.closest('.cbi-value-field');
				if(portField){portField.classList.add('agh-web-port');portField.appendChild(webLink);}
				portInput.addEventListener('input', updateWebLink);
				updateWebLink();
			}

			return E([E('link', {
				'rel': 'stylesheet', 'href': L.resource('view/adguardhome/compact.css')
			}), node]);
		});
	}
});
