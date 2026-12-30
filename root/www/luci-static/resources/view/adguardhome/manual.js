'use strict';
'require view';
'require rpc';

var callManualConfig = rpc.declare({
	object: 'luci.adguardhome',
	method: 'getManualConfig',
	expect: { '': {} },
	reject: true
});

var callSetManualConfig = rpc.declare({
	object: 'luci.adguardhome',
	method: 'setManualConfig',
	params: [ 'content', 'revision' ],
	expect: { '': {} },
	reject: true
});

var codeMirrorLoader;

function loadCodeMirror() {
	if (window.CodeMirror)
		return Promise.resolve(window.CodeMirror);
	if (!codeMirrorLoader) {
		codeMirrorLoader = new Promise(function(resolve, reject) {
			var stylesheet = document.createElement('link');
			stylesheet.rel = 'stylesheet';
			stylesheet.href = L.resource('codemirror/lib/codemirror.css');
			document.head.appendChild(stylesheet);
			var theme = document.createElement('link');
			theme.rel = 'stylesheet';
			theme.href = L.resource('codemirror/theme/dracula.css');
			document.head.appendChild(theme);
			var script = document.createElement('script');
			script.src = L.resource('codemirror/lib/codemirror.js');
			script.onload = function() {
				var yaml = document.createElement('script');
				yaml.src = L.resource('codemirror/mode/yaml/yaml.js');
				yaml.onload = function() { resolve(window.CodeMirror); };
				yaml.onerror = reject;
				document.head.appendChild(yaml);
			};
			script.onerror = reject;
			document.head.appendChild(script);
		});
	}
	return codeMirrorLoader;
}

return view.extend({
	handleSave: null,
	handleSaveApply: null,
	handleReset: null,

	load: function() {
		return callManualConfig().catch(function() {
			return { content: '', template: '', source: 'error' };
		});
	},

	render: function(initial) {
		var config = initial;
		var readonly = !L.hasViewPermission();
		var editor;
		var message = E('span', { 'role': 'status' }, '');
		var configArea = E('textarea', {
			'class': 'cbi-input-textarea',
			'rows': 20,
			'wrap': 'off',
			'style': 'width:100%;box-sizing:border-box;font-family:monospace;'
		});
		var editorWrap = E('div', { 'class': 'agh-editor-wrap' }, configArea);
		var templateButton = E('button', {
			'class': 'btn cbi-button', 'type': 'button'
		}, _('Use template'));
		var reloadButton = E('button', {
			'class': 'btn cbi-button', 'type': 'button'
		}, _('Reload Config'));
		var saveButton = E('button', {
			'class': 'btn cbi-button cbi-button-apply', 'type': 'button'
		}, _('Save & Apply'));
		function setBusy(busy) {
			var locked = busy || readonly || !config.revision;
			reloadButton.disabled = busy;
			saveButton.disabled = configArea.readOnly = locked;
			templateButton.disabled = locked || !config.template;
			if (editor)
				editor.setOption('readOnly', locked);
		}

		function content() {
			return editor ? editor.getValue() : configArea.value;
		}

		function dirty() {
			return content() !== (config.content || '').replace(/\r\n?/g, '\n');
		}

		function showConfig(text, reset) {
			if (editor) {
				editor.setValue(text);
				// 重新载入后撤销栈不能带回旧密码或旧配置.
				if (reset)
					editor.clearHistory();
			} else
				configArea.value = text;
		}

		function refreshConfig() {
			return callManualConfig().then(function(result) {
				if (!result.revision || result.source === 'error')
					throw new Error();
				config = result;
				showConfig(config.content, true);
				message.textContent = '';
			}).catch(function() {
				// 保留编辑区内容供复制, 直到重新取得与磁盘内容匹配的版本.
				config.revision = null;
				message.textContent = _('Unable to read config');
			});
		}

		function failure(result, fallback) {
			if (result.reason === 'conflict')
				return _('Config changed on disk. Copy any edits you want to keep before reloading.');
			if (result.reason === 'busy')
				return _('Another core task is running. This operation did not start. Try again when it finishes.');
			if (result.reason === 'reload_failed')
				return _('Service reload failed. Reload the configuration to check the saved changes.');
			if (result.reason === 'validation_failed')
				return _('Configuration validation failed.') + (result.log ? ' ' + result.log : '');
			return fallback;
		}

		function canDiscard() {
			return !dirty() || window.confirm(_('Discard unsaved YAML changes?'));
		}

		templateButton.addEventListener('click', function() {
			if (!canDiscard())
				return;
			message.textContent = '';
			showConfig(config.template, false);
		});
		reloadButton.addEventListener('click', function() {
			if (!canDiscard())
				return;
			setBusy(true);
			return refreshConfig().finally(function() { setBusy(false); });
		});
		saveButton.addEventListener('click', function() {
			setBusy(true);
			message.textContent = _('Saving...');
			return callSetManualConfig(content(), config.revision).then(function(result) {
				if (!result.saved) {
					message.textContent = failure(result, _('Save failed'));
					return;
				}
				// 服务重载可能迁移 YAML, 保存成功后以实际落盘的版本为准.
				return refreshConfig().then(function() {
					if (config.revision)
						message.textContent = result.validated === false ? _('Saved without validation (core missing).') : _('Saved');
				});
			}).catch(function() {
				message.textContent = _('Save failed');
			}).finally(function() { setBusy(false); });
		});
		showConfig(config.content || '', true);
		setBusy(false);
		if (!config.revision)
			message.textContent = _('Unable to read config');

		var page = E('div', {}, [
			E('link', { 'rel': 'stylesheet', 'href': L.resource('view/adguardhome/compact.css') }),
			E('div', { 'class': 'cbi-section agh-compact-card agh-manual-card' }, [
				E('div', { 'class': 'agh-head' }, [
					E('div', { 'class': 'agh-title code' }, _('Configuration file')),
					E('div', { 'class': 'agh-toolbar' }, [templateButton, reloadButton])
				]),
				editorWrap,
				E('div', { 'class': 'agh-path' }, initial.path || ''),
				E('div', { 'class': 'agh-head' }, [message, saveButton])
			])
		]);
		loadCodeMirror().then(function(CodeMirror) {
			editor = CodeMirror.fromTextArea(configArea, {
				mode: 'text/yaml',
				readOnly: configArea.readOnly,
				lineNumbers: true,
				theme: 'dracula',
				lineWrapping: true,
				matchBrackets: true
			});
			editor.getWrapperElement().style.fontSize = '14px';
			editor.getWrapperElement().style.lineHeight = '1.5';
			editor.setSize(null, 'clamp(280px, 46vh, 540px)');
			editor.refresh();
		}).catch(function() {
			message.textContent = _('Unable to load editor');
		});
		return page;
	}
});
