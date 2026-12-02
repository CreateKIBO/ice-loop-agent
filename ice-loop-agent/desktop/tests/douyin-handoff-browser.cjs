// Real React controls with a memory-only RPC adapter. All browser requests are intercepted.
const assert = require('node:assert/strict');
const path = require('node:path');
const { buildSync } = require('esbuild');
const { chromium } = require('playwright');

async function main() {
  const bundle = buildSync({bundle:true, write:false, outfile:'panel.js', jsx:'automatic', stdin:{
    resolveDir:path.resolve(__dirname, '../ui/src'), loader:'tsx', contents:`
      import React from 'react'; import {createRoot} from 'react-dom/client';
      import {Publications} from './features/documents/platform/Records';
      import {accountStore} from './data/client';
      accountStore.set('workspace');
      const row = id => ({delivery_id:id,channel_id:'channel',channel_name:'测试号',kind:'export',
        fingerprint:'fingerprint-'+id,draft_revision:1,created_at:'2026-12-01T00:00Z',images:2});
      let deliveries=[row('A'),{...row('copy'),kind:'copy_text'}]; window.ops=[]; window.calls=[]; window.available=false;
      window.ice={verifyPackageFolder:async params=>{
        window.selectedDelivery=params.delivery_id;
        return {directory:'/offline/moved',result:{status:'different',matched:4,issues:[{kind:'changed',path:'标题.txt'}]}};
      },request:async(method,p)=>{
        window.calls.push({method,p});
        if(method==='channels.verify_package') return window.verification;
        if(method==='channels.h5_history') return {available:window.available,operations:structuredClone(window.ops)};
        if(method==='channels.h5_start') window.ops=[{...p,channel_name:'测试号',op_id:'test-op',status:'waiting'}];
        if(method==='channels.h5_check') window.ops[0].status=window.next;
        if(method==='channels.h5_cancel') window.ops[0].status='cancelled';
        return {};
      }};
      const root=createRoot(document.getElementById('root'));
      function render(){ root.render(<Publications draft={{platform:'douyin',draft_id:'draft', deliveries, publications:[]}} onChanged={()=>{}}/>); }
      window.exportB=()=>{deliveries=[row('B'),...deliveries];render();};render();
    `}}).outputFiles;
  const browser=await chromium.launch({executablePath:process.env.ICE_TEST_CHROME||'/opt/google/chrome/chrome',args:['--no-sandbox','--disable-background-networking']});
  try {
    const page=await browser.newPage();
    await page.route('**/*', route=>route.fulfill({contentType:'text/html',body:'<div id="root"></div>'}));
    await page.goto('http://owned.test'); await page.addStyleTag({content:bundle.find(f=>f.path.endsWith('.css')).text});
    await page.addScriptTag({content:bundle.find(f=>f.path.endsWith('.js')).text});
    const button=name=>page.getByRole('button',{name,exact:true});
    await page.getByText('官方 H5 投稿待准入', {exact:false}).waitFor();
    assert.equal(await button('交接此快照').count(),0);
    await page.evaluate(()=>window.available=true); await button('刷新交接记录').click();
    await button('交接此快照').click(); await page.getByText('等待交接',{exact:true}).waitFor();
    assert.equal(await button('交接此快照').count(),0);
    async function check(next,label){
      await page.evaluate(s=>window.next=s,next);await button('核对原操作').click();
      await page.getByText(label,{exact:true}).waitFor();
    }
    await check('handed_off','已交给平台（H5 交接）');
    assert.equal(await page.getByText('平台已确认发布',{exact:true}).count(),0);
    await check('needs_check','结果待核对');
    await page.evaluate(()=>window.exportB()); await button('按此交付人工登记').click();
    await page.getByText('绑定交付 A',{exact:true}).waitFor(); await button('确认登记').click();
    assert.equal(await page.evaluate(()=>window.calls.find(c=>c.method==='channels.publication_register').p.delivery_id),'A');
    // The original package remains independently verifiable after a second export.
    await page.getByText(/交付记录（3）/).click();
    const verifyButtons=button('复核本地图文包');
    assert.equal(await verifyButtons.count(),2);
    await page.evaluate(()=>window.verification={status:'different',matched:4,issues:[{kind:'missing',path:'图片/01-封面.png'}]});
    await verifyButtons.nth(1).click();
    await page.getByText('缺失 · 图片/01-封面.png',{exact:true}).waitFor();
    assert.equal(await page.evaluate(()=>window.calls.find(c=>c.method==='channels.verify_package').p.delivery_id),'A');
    await page.evaluate(()=>window.verification={status:'no_evidence',matched:0,issues:[]});
    await verifyButtons.first().click();
    await page.getByText(/这次导出没有保存校验依据/).waitFor();
    await page.evaluate(()=>window.verification={status:'intact',matched:5,issues:[]});
    await verifyButtons.nth(1).click();
    await page.getByText('文件与导出时一致',{exact:true}).waitFor();
    assert.equal(await page.getByText('缺失 · 图片/01-封面.png',{exact:true}).count(),0);
    await button('选择其他目录复核').nth(1).click();
    await page.getByText('已修改 · 标题.txt',{exact:true}).waitFor();
    await page.getByText('所选目录 /offline/moved',{exact:false}).waitFor();
    assert.equal(await page.evaluate(()=>window.selectedDelivery),'A');
    await check('published','平台已确认发布');
    assert.equal(await button('核对原操作').count(),0);
    // Reopen previous states, as with persisted operation history after restarting.
    for(const [state,label] of [['waiting','等待交接'],['cancelled','已取消'],['expired','已过期'],['starting','交接中']]){
      await page.evaluate(s=>window.ops[0].status=s,state);await button('刷新交接记录').click();
      await page.getByText(label,{exact:true}).waitFor();
      if(state==='waiting'){await button('取消交接').click();await page.getByText('已取消',{exact:true}).waitFor();}
    }
    assert.equal(await page.evaluate(()=>window.calls.filter(c=>c.method==='channels.h5_start').length),1);
  } finally {await browser.close();}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
