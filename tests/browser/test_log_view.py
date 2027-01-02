"""Render the real log view with a byte-based RPC fixture."""
from pathlib import Path
from playwright.sync_api import sync_playwright, expect

view = Path(__file__).resolve().parents[2] / 'root/www/luci-static/resources/view/adguardhome'
with sync_playwright() as runtime:
    browser = runtime.chromium.launch()
    page = browser.new_page()
    page.add_style_tag(path=view/'compact.css')
    page.evaluate(r'''source => {
        function E(tag, attrs={}, children=[]) {
            const el = document.createElement(tag);
            for (let [k,v] of Object.entries(attrs)) el.setAttribute(k,v);
            el.append(...[children].flat());
            return el;
        }
        window.calls=0;
        const data = ['debug','info','warn','error','fatal'].map(k=>'2026/12/30 20:01:02.000000 123#25 ['+k+'] <img src=x> '+k).join('\n');
        const rpc={declare:spec=>async()=>{calls++;return {content_b64:btoa(data),reset:true,offset:data.length,identity:'file'}}};
        const poll={add(fn,seconds){if(seconds!==10)throw Error();window.tick=fn},remove(){window.tick=null}};
        window.view=new Function('view','rpc','poll','L','E','_',source)({extend:x=>x},rpc,poll,{resource:()=> 'data:text/css,'},E,x=>x);
        document.body.append(E('div',{id:'view'},view.render()));
    }''', (view/'log.js').read_text())
    lines=page.locator('.agh-line')
    expect(page.locator('.agh-seg button').first).to_have_text('All')
    expect(lines).to_have_count(5)
    expect(lines.first.locator('b:first-child + time + span')).to_have_count(1)
    expect(page.locator('img,select,a,textarea')).to_have_count(0)
    expect(lines.first.locator('time')).to_have_text('20:01:02')
    expect(lines.first.locator('b')).to_have_text('Error')
    expect(page.locator('.agh-seg button')).to_have_count(5)
    page.add_style_tag(content='.agh-line time {font-size:19px!important}')
    for width in [390, 1024]:
        page.set_viewport_size({'width':width,'height':700})
        assert lines.first.locator('time').evaluate('t => {const r=document.createRange();r.selectNodeContents(t);return r.getClientRects().length===1 && t.scrollWidth<=t.clientWidth+1}')
    for i,n in enumerate([5,1,1,1,2]):
        page.locator('.agh-seg button').nth(i).click()
        expect(lines).to_have_count(n)
    page.get_by_role('searchbox').fill('src=x> error')
    expect(lines).to_have_count(1)
    page.get_by_role('checkbox').uncheck()
    page.evaluate('tick()')
    assert page.evaluate('calls')==1
    page.locator('.agh-update').click()
    assert page.evaluate('calls')==2
    for width in [320,390,1200]:
        page.set_viewport_size({'width':width,'height':720})
        assert page.evaluate('document.documentElement.scrollWidth<=innerWidth')
    page.evaluate('view.unload()')
    assert page.evaluate('tick===null')
    browser.close()
