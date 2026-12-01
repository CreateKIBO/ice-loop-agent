// Production editor, isolated RPC/clipboard, no external web traffic.
const assert = require('node:assert/strict');
const path = require('node:path');
const { buildSync } = require('esbuild');
const { chromium } = require('playwright');

async function main() {
  const {outputFiles} = buildSync({bundle: true, write: false, outfile: 'editor.js', jsx: 'automatic',
    stdin: {resolveDir: path.resolve(__dirname, '../ui/src'), loader: 'tsx', contents: `
      import React from 'react';
      import {createRoot} from 'react-dom/client';
      import {DraftEditor} from './features/documents/platform/DraftEditor';
      import {accountStore} from './data/client';
      accountStore.set('A');
      const root = createRoot(document.getElementById('root'));
      const here = () => true;
      const rule = {value:99, kind:'hint'};
      window.row = {draft_id:'draft', revision:1, title:'原标题', body:'原正文', topics:[], images:[],
        rules:{title_max:rule,body_max:rule,images_max:rule}, spec:{aspects:['original'],body_label:'正文'},
        source:{},channel:{display_name:'测试号'}, counts:{title:3,body:3}, platform:'xiaohongshu',
        platform_label:'小红书',issues:[], notices:[], complete:true, text:'原正文', image_status:[]};
      window.calls=[]; window.copies=[];
      window.ice={copyText:async text=>window.copies.push(text),request:async(method,p)=>{
        window.calls.push({method,p});
        if(window.host) return window.host(method,p);
        if(method==='channels.images') return p.resource_ids.map(id=>({resource_id:id,ok:false,preview:''}));
        if(method==='channels.h5_history') return {available:false,operations:[]};
        if(method==='channels.draft_get') return structuredClone(window.row);
        if(method==='channels.draft_save'){
          if(window.hold) await new Promise(resolve=>window.release=resolve);
          if(p.revision !== window.row.revision) return {conflict:true,server:structuredClone(window.row)};
          Object.assign(window.row,p.fields,{revision:p.revision+1,text:p.fields.body});
          return structuredClone(window.row);
        }
        return [];
      }};
      window.show=(visible=true)=>root.render(visible?<DraftEditor draftId="draft" revision={()=>1}
        flush={async()=>{}} here={here} onChanged={()=>{}}/>:null);
      window.account=id=>accountStore.set(id);
      window.show();
    ` }});
  const browser = await chromium.launch({executablePath:process.env.ICE_TEST_CHROME || '/opt/google/chrome/chrome', args:['--no-sandbox']});
  try {
    const page = await browser.newPage();
    await page.route('**/*', route=>route.abort());
    await page.setContent('<div id="root"></div>');
    await page.addScriptTag({content:outputFiles.find(f=>f.path.endsWith('.js')).text});
    const title = page.getByLabel('平台稿标题',{exact:true});
    const body = page.getByRole('textbox',{name:'正文',exact:true});
    await title.waitFor();
    await page.evaluate(()=>Object.assign(window.row,{revision:2,title:'另一窗口标题',topics:['另一窗口话题']}));
    await title.fill('本窗口标题');
    await body.fill('仅本窗口改正文');
    await page.getByRole('button',{name:'复制正文与话题'}).click();
    await page.waitForFunction(()=>window.calls.some(c=>c.method==='channels.draft_save'));
    const review = page.getByRole('region',{name:'核对平台稿修改'});
    await review.waitFor();
    assert.deepEqual(await page.evaluate(()=>window.copies),[]);
    assert.equal(await page.getByRole('toolbar',{name:'交付操作'}).count(),0);
    assert.equal(await page.getByRole('button',{name:'确认所选内容'}).isDisabled(),true);
    await page.evaluate(()=>window.show(false)); await review.waitFor({state:'detached'});
    await page.evaluate(()=>{window.account('B');window.show();}); await title.waitFor();
    assert.equal(await title.inputValue(),'另一窗口标题');
    await page.evaluate(()=>window.show(false)); await title.waitFor({state:'detached'});
    await page.evaluate(()=>{window.account('A');window.show();}); await review.waitFor();
    await page.getByLabel('标题使用本窗口').check();
    await page.evaluate(()=>Object.assign(window.row,{revision:3,title:'第三次标题'}));
    await page.getByRole('button',{name:'确认所选内容'}).click();
    await page.getByText('第三次标题',{exact:true}).waitFor();
    assert.equal(await page.getByRole('button',{name:'确认所选内容'}).isDisabled(),true);
    await page.getByLabel('标题使用本窗口').check();
    await page.getByRole('button',{name:'确认所选内容'}).click();
    await title.waitFor();
    assert.equal(await title.inputValue(),'本窗口标题');
    assert.deepEqual(await page.evaluate(()=>[window.row.body,window.row.topics,window.row.revision]),
      ['仅本窗口改正文',['另一窗口话题'],4]);
    assert.deepEqual(await page.evaluate(()=>window.copies),[]);
    // Capture edits made while a stale save is in flight, including ordered repeated images.
    await page.evaluate(()=>window.show(false)); await title.waitFor({state:'detached'});
    await page.evaluate(()=>{
      const img = caption => ({resource_id:'resource-1',caption,aspect:'original'});
      Object.assign(window.row,{platform:'douyin',platform_label:'抖音',images:[img('首图'),img('步骤')],
        topics:['旧话题'],spec:{aspects:['original','3:4'],body_label:'描述'}});
      window.show();
    });
    await title.waitFor();
    await page.evaluate(()=>{
      window.row.images[1].aspect='3:4';
      window.row.topics=['另一组']; window.row.revision++;
      window.hold=true;
    });
    await page.getByLabel('第 2 张上移').click();
    await page.getByLabel('添加话题').fill('本组');
    await page.getByLabel('添加话题').press('Enter');
    await page.waitForFunction(()=>typeof window.release === 'function');
    await page.getByLabel('第 2 张说明').fill('最后输入的图注');
    await page.evaluate(()=>{window.hold=false; window.release(); window.release=null;});
    await review.waitFor();
    await page.getByText(/2\. 最后输入的图注/).waitFor();
    await page.getByLabel('图片顺序、图注和裁切使用本窗口').check();
    await page.getByLabel('话题使用已保存版').check();
    await page.getByRole('button',{name:'确认所选内容'}).click();
    await title.waitFor();
    await page.waitForFunction(()=>window.row.images[1].caption==='最后输入的图注');
    assert.deepEqual(await page.evaluate(()=>[window.row.images.map(i=>i.caption),window.row.topics]),
      [['步骤','最后输入的图注'],['另一组']]);

    // Leave during a successful write, after reverting that field. Reopen must see the later keystroke.
    await page.evaluate(()=>window.hold=true);
    await title.fill('写入途中的标题');
    await page.waitForFunction(()=>typeof window.release==='function');
    await title.fill('本窗口标题');
    await page.evaluate(()=>window.show(false)); await title.waitFor({state:'detached'});
    await page.evaluate(()=>window.show());
    await page.evaluate(()=>{window.hold=false;window.release();});
    await review.waitFor();
    await review.getByText('本窗口标题',{exact:true}).waitFor();
    await page.getByRole('button',{name:'确认所选内容'}).click();
    await page.waitForFunction(()=>window.row.title==='本窗口标题');
    assert.deepEqual(await page.evaluate(()=>window.copies),[]);

    // Two independent renderer windows opening the same revision and saving against one RPC store.
    const second = await browser.newPage();
    await second.route('**/*', route=>route.abort());
    await second.exposeFunction('host', (method, params) =>
      page.evaluate(([m,p])=>window.ice.request(m,p),[method,params]));
    await second.setContent('<div id="root"></div>');
    await second.addScriptTag({content:outputFiles.find(f=>f.path.endsWith('.js')).text});
    const secondTitle = second.getByLabel('平台稿标题',{exact:true});
    await secondTitle.waitFor();
    await title.fill('窗口甲保存的标题');
    await page.waitForFunction(()=>window.row.title==='窗口甲保存的标题');
    await secondTitle.fill('窗口乙待核对的标题');
    await second.getByRole('region',{name:'核对平台稿修改'}).waitFor();
    await second.getByLabel('标题使用已保存版').check();
    await second.getByRole('button',{name:'确认所选内容'}).click();
    await secondTitle.waitFor();
    assert.equal(await secondTitle.inputValue(),'窗口甲保存的标题');
    assert.equal(await page.evaluate(()=>window.row.title),'窗口甲保存的标题');
  } finally { await browser.close(); }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
