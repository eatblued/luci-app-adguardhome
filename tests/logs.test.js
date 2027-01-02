/* 用模拟的 fs/uci 执行兼容 JavaScript 的 RPC 逻辑.
 * 此处验证日志传输边界, OpenWrt 上的 ucode/LuCI 集成仍需实机验证.
 */
async function runLogTests(rpcSource, viewSource) {
	function check(value, message) {
		if (!value) throw new Error(message);
	}
	var limit = 262144;
	var data = 'a'.repeat(limit * 20) + 'TAIL';
	var inode = 1;
	var readSize = 0;
	var readOffset = -1;
	var closed = false;
	var rpcCode = rpcSource.replace(/^#!.*\n/, '').replace(/^import .*;\n/gm, '');
	var api = new Function('lstat', 'open', 'cursor', 'int', 'length', 'die', 'b64enc', 'timer', 'lsdir', 'filter','sort', rpcCode)(
		function() { return { type: 'file', uid: 0, dev: { major: 0, minor: 1 }, inode: inode, size: data.length }; },
		function() {
			return {
				seek: function(offset) { readOffset = offset; return true; },
				read: function(size) { readSize = size; return data.slice(readOffset, readOffset + size); },
				close: function() { closed = true; }
			};
		},
		function() { return { get: function() { return '/tmp/test.log'; }, unload: function() {} }; },
		Math.trunc, function(s) { return s.length; }, function(s) { throw new Error(s); }, btoa, () => {}, () => [], (a,f)=>a.filter(f), a=>a.sort()
	)['luci.adguardhome'];
	var backendRead = api.getRuntimeLog.call;
	function read(request) {
		var result = backendRead(request);
		check(typeof result.content_b64 === 'string', 'binary-safe transport present');
		check(!result.content_b64.includes('\0'), 'wire text contains no NUL');
		// 模拟 rpcd 的 C 字符串传输, 检查 NUL 不会截断有效内容.
		result.content = atob(result.content_b64.split('\0')[0]);
		return result;
	}
	var initial = read({ args: { offset: 0, identity: '' } });
	check(readSize === limit && readOffset === data.length - limit && closed, 'bounded tail read');
	check(initial.content.length === limit && initial.content.endsWith('TAIL'), 'latest data returned');
	data += 'APPEND';
	var appended = read({ args: { offset: initial.offset, identity: initial.identity } });
	check(appended.content === 'APPEND' && !appended.reset, 'incremental append');
	data = '';
	var truncated = read({ args: { offset: appended.offset, identity: appended.identity } });
	check(truncated.reset && truncated.offset === 0 && truncated.content === '', 'truncate reset');
	data = 'n'.repeat(appended.offset + 100);
	inode++;
	var rotated = read({ args: { offset: appended.offset, identity: appended.identity } });
	check(rotated.reset && rotated.content.length === limit, 'replacement by larger file resets');
	data += 'x'.repeat(limit * 2);
	var lagged = read({ args: { offset: rotated.offset, identity: rotated.identity } });
	check(lagged.reset && readSize === limit && lagged.content === 'x'.repeat(limit), 'slow reader skips old backlog');

	// 复现清空日志后写入进程仍保留原偏移量的稀疏文件.
	data = '\0'.repeat(120000) + 'visible after clear\n';
	var sparse = read({ args: { offset: 0, identity: '' } });
	check(sparse.offset === data.length, 'cursor includes sparse bytes');
	check(sparse.content.endsWith('visible after clear\n'), 'text after NUL survives rpcd transport');
	var unicodeBytes = new TextEncoder().encode('中文日志正常\n');
	var unicodeBinary = Array.from(unicodeBytes, function(b) { return String.fromCharCode(b); }).join('');
	data += unicodeBinary;
	var unicode = read({ args: { offset: sparse.offset, identity: sparse.identity } });
	check(unicode.offset === data.length && unicode.content === unicodeBinary, 'UTF-8 byte cursor remains correct');

	check(!api.clearRuntimeLog && !api.setVerboseLog, 'no log mutation endpoints');
	check(!viewSource.includes('createObjectURL'), 'no download');
}

const test = require('node:test');

test('运行日志只读传输、有界读取、UTF-8 与文件轮转', { timeout: 5000 }, async () => {
	const fs = require('fs');
	const path = require('path');
	const root = path.resolve(__dirname, '..');
	await runLogTests(
		fs.readFileSync(path.join(root, 'root/usr/share/rpcd/ucode/luci.adguardhome'), 'utf8'),
		fs.readFileSync(path.join(root, 'root/www/luci-static/resources/view/adguardhome/log.js'), 'utf8')
	);
});

test('摘要按完整 DNS 回答去重，调试原文与重复告警保留', () => {
	const assert = require('node:assert/strict');
	const source = require('node:fs').readFileSync(require('node:path').resolve(__dirname,
		'../root/www/luci-static/resources/view/adguardhome/log.js'), 'utf8');
	const api = new Function('rpc', '_', source.slice(0, source.indexOf('return view.extend')) +
		'return {parseLine, summarize}')({declare() {}}, x => x);
	const record = (name, type, value) => '[debug] dnsproxy: out line_num=8 line="' +
		name + '.\\t42\\tIN\\t' + type + '\\t' + value + '"';
	const lines = [
		record('example.test', 'A', '192.0.2.1'),
		'[debug] dnsproxy: out line_num=9 line=""',
		'[debug] dnsproxy: out line_num=6 line=";; ANSWER SECTION:"',
		record('example.test', 'A', '192.0.2.1'),
		record('example.test', 'AAAA', '2001:db8::1'),
		record('alias.test', 'CNAME', 'example.test.'),
		'[warn] retry', '[warn] retry', '[error] failed', '[info] ready'
	].map((s,i) => api.parseLine('2026/12/30 21:00:0'+i+'.123456 12#34 '+s));
	assert.deepEqual(api.summarize(lines).map(e => e.body), [
		'example.test A → 192.0.2.1', 'example.test A → 192.0.2.1',
		'example.test AAAA → 2001:db8::1', 'alias.test CNAME → example.test',
		'retry', 'retry', 'failed', 'ready'
	]);
	assert.equal(api.summarize([lines[0], lines[0]])[0].body, 'example.test A → 192.0.2.1  × 2');
	lines[4].time = lines[0].time;
	assert.equal(api.summarize([lines[0], lines[4]]).length, 2);
	assert.equal(lines.length, 10);
	assert.match(lines[0].body, /line_num=8/);
});

test('旧格式警告按前缀识别，致命异常归入错误，保留原文', () => {
	const assert = require('node:assert/strict');
	const source = require('node:fs').readFileSync(require('node:path').resolve(__dirname,
		'../root/www/luci-static/resources/view/adguardhome/log.js'), 'utf8');
	const parse = new Function('rpc', '_', source.slice(0, source.indexOf('return view.extend')) +
		'return parseLine')({declare() {}}, x => x);
	for (const [raw, expected] of [
		['[info] warning: timeout','warn'], ['[info] dnsproxy: warning: timeout','warn'],
		['[info] config_migrator: warning: invalid','warn'], ['[warn] retry','warn'],
		['[info] message contains warning: retry','info'], ['[debug] warning: example','debug'],
		['[error] fatal error err=failed','error'], ['[fatal] failed','error'], ['[panic] failed','error']
	]) {
		const e = parse('2027/01/02 12:34:56.123456 123#45 ' + raw);
		assert.equal(e.level, expected);
		assert.equal(e.body, raw.slice(raw.indexOf(' ') + 1));
	}
});
