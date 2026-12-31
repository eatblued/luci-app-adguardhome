"""用两个独立的 CodeMirror 编辑器验证改密同步, 过期保存和未保存草稿保护."""
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

RESOURCES = Path(__file__).resolve().parents[2] / 'root/www/luci-static/resources'

with sync_playwright() as runtime:
    browser = runtime.chromium.launch()
    page = browser.new_page()
    page.add_style_tag(path=RESOURCES / 'codemirror/lib/codemirror.css')
    page.add_script_tag(path=RESOURCES / 'codemirror/lib/codemirror.js')
    page.add_script_tag(path=RESOURCES / 'codemirror/mode/yaml/yaml.js')
    page.evaluate(r'''async ([source,base]) => {
        function E(tag, attrs, children) {
            const el = document.createElement(tag);
            for (const [key, value] of Object.entries(attrs || {})) el.setAttribute(key, value);
            if (children != null) el.append(...[children].flat());
            return el;
        }
        window.disk = {content:'password: old\n', template:'password: template\n', source:'current', revision:'1'};
        window.writes = [];
        window.TwinBcrypt = {hashSync: () => 'new'};
        const rpc = {declare: spec => async (...args) => {
            if (spec.method === 'getManualConfig') {
                if (window.failRead) throw new Error();
                return {...disk};
            }
            const data = Object.fromEntries(spec.params.map((key, i) => [key, args[i]]));
            writes.push(data);
            if (data.revision !== disk.revision) return {reason:'conflict'};
            if (window.hold) await hold;
            disk.revision = String(+disk.revision + 1);
            if (spec.method === 'changeWebPassword') {
                disk.content = 'password: ' + data.hash + '\n';
                return {changed:true};
            }
            disk.content = data.content + '# on disk\n';
            return {saved:true, validated:true};
        }};
        const view = new Function('baseclass', 'rpc', 'status', 'L', 'E', '_', source)(
            {extend: x => x}, rpc, {render: () => ({node:E('header'), refresh(){}})},
            {resource: () => 'data:text/css,', hasViewPermission: () => true}, E, x => x);
        for (let i = 0; i < 2; i++)
            {
                const read = rpc.declare({method:'getManualConfig'});
                const panel = document.createElement('details');
                panel.open = true;
                const state = {};
                panel.append(view.render(await read(), read, state));
                panel.ontoggle = () => { if (panel.open) state.refresh(); };
                document.body.append(panel);
            }
        const create = new Function('rpc','L','E','_',base.split('var callInterfaces =')[0]+'return renderPasswordPanel;')(
            rpc,{hasViewPermission:()=>true},E,x=>x);
        document.body.prepend(create());
        window.editor = i => document.querySelectorAll('.CodeMirror')[i].CodeMirror;
    }''', [(RESOURCES / 'view/adguardhome'/name).read_text() for name in ('editor.js','manual.js')])
    cards = page.locator('.agh-manual-card')
    first, second = cards.nth(0), cards.nth(1)
    expect(cards.locator('input[type=password]')).to_have_count(0)
    panel = page.locator('.agh-password')
    password = panel.locator('#agh-web-password')
    change = panel.get_by_role('button', name='Change password')
    save = first.get_by_role('button', name='Save and apply YAML')
    panel.locator('summary').click()
    expect(panel.locator('input')).to_have_count(1)
    expect(password).to_have_attribute('type', 'text')
    password.fill('test')
    page.evaluate('window.hold = new Promise(resolve => window.resume = resolve); void 0')
    change.click()
    expect(change).to_be_disabled()
    expect(password).to_be_disabled()
    page.evaluate('resume()')
    expect(panel).to_contain_text('Password changed')
    expect(password).to_have_value('')
    assert page.evaluate('writes[0]') == {'hash':'new','revision':'1'}
    first.get_by_role('button', name='Reload Config').click()
    expect(save).to_be_enabled()
    assert page.evaluate('editor(0).getValue()') == 'password: new\n'
    page.evaluate('editor(0).undo()')
    save.click()
    expect(first).to_contain_text('Saved')
    assert page.evaluate('writes[1]') == {'content': 'password: new\n', 'revision': '2'}
    assert page.evaluate('editor(0).getValue()') == 'password: new\n# on disk\n'

    page.evaluate("editor(1).setValue('password: old\\n# draft\\n')")
    second.evaluate('el => el.closest("details").open = false')
    expect(second).to_be_hidden()
    second.evaluate('el => el.closest("details").open = true')
    expect(second).to_be_visible()
    assert 'draft' in page.evaluate('editor(1).getValue()')
    second.get_by_role('button', name='Save and apply YAML').click()
    expect(second).to_contain_text('Config changed on disk')
    assert page.evaluate('editor(1).getValue()') == 'password: old\n# draft\n'
    assert page.evaluate('disk.content') == 'password: new\n# on disk\n'
    page.once('dialog', lambda dialog: dialog.dismiss())
    second.get_by_role('button', name='Use template').click()
    assert 'draft' in page.evaluate('editor(1).getValue()')
    page.once('dialog', lambda dialog: dialog.accept())
    second.get_by_role('button', name='Reload Config').click()
    assert page.evaluate('editor(1).getValue()') == page.evaluate('disk.content')

    first.get_by_role('button', name='Use template').click()
    assert page.evaluate('writes.length') == 3
    page.once('dialog', lambda dialog: dialog.accept())
    page.evaluate('window.failRead = true')
    first.get_by_role('button', name='Reload Config').click()
    expect(first).to_contain_text('Unable to read config')
    expect(save).to_be_disabled()
    password.fill('another')
    change.click()
    expect(panel).to_contain_text('Password change failed')
    expect(password).to_have_value('')
    assert page.evaluate('writes.length') == 3
    page.evaluate('window.failRead = false')
    page.once('dialog', lambda dialog: dialog.accept())
    first.get_by_role('button', name='Reload Config').click()
    expect(save).to_be_enabled()
    browser.close()
