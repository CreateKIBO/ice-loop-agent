// Real canvas, editor and autosave, with an offline, interruptible image-import RPC.
const assert = require('node:assert/strict');
const path = require('node:path');
const {buildSync} = require('esbuild');
const {chromium} = require('playwright');

async function main() {
  const {outputFiles} = buildSync({bundle:true, write:false, outfile:'cards.js', jsx:'automatic', stdin:{
    resolveDir:path.resolve(__dirname,'../ui/src'), loader:'tsx', contents:`
      import React from 'react';
      import {createRoot} from 'react-dom/client';
      import {accountStore} from './data/client';
      import {DraftEditor} from './features/documents/platform/DraftEditor';
      import {planCard} from './features/documents/platform/cardLayout';
      accountStore.set('A');
      const root = createRoot(document.getElementById('root'));
      const rule = {value:9,kind:'hint'};
      window.row = {draft_id:'draft',revision:1,platform:'douyin',platform_label:'抖音',title:'原题',body:'原文',topics:[],
        images:[{resource_id:'resource-original',caption:'原说明',aspect:'original'}],rules:{images_max:rule,title_max:rule,body_max:rule},
        spec:{aspects:['original'],body_label:'描述',stored_images_max:4}, channel:{display_name:'测试号'},source:{},
        counts:{title:2,body:2},issues:[],notices:[],complete:true,text:'原文',image_status:[]};
      window.attempts=[]; window.saved=[]; window.pg=[];
      window.ice={request:async(method,p)=>{
        if(method==='channels.images') return p.resource_ids.map(resource_id=>({resource_id,ok:false}));
        if(method==='channels.draft_get') return structuredClone(window.row);
        if(method==='channels.h5_history') return {available:false,operations:[]};
        if(method==='channels.card_import'){
          if(p.account_id!=='A') throw Error('wrong workspace');
          const n=window.attempts.push(p);
          if(n===2) throw Error('模拟磁盘写入失败');
          if(n===3 || window.holdImport) await new Promise(resolve=>window.resume=resolve);
          return {resource_id:'resource-card-'+n};
        }
        if(method==='channels.draft_save'){
          window.saved.push(p.fields);
          Object.assign(window.row,p.fields,{revision:p.revision+1});
          return structuredClone(window.row);
        }
        return [];
      }};
      window.checkLayout=(text,platform,template)=>{
        const ctx=document.createElement('canvas').getContext('2d');
        const plan=planCard(ctx,platform,{template,title:'排版测试',text,color:0,footer:''});
        ctx.font=plan.bodyFont;
        const lines=plan.pages.flat();
        return {lines,pages:plan.pages.length,height:plan.height,maxWidth:Math.max(...lines.map(s=>ctx.measureText(s).width))};
      };
      window.leave=()=>{accountStore.set('B');root.unmount();};
      const here=()=>true;
      root.render(<DraftEditor draftId="draft" revision={()=>1} flush={async()=>{}} here={here} onChanged={()=>{}}/>);
    ` }});
  const browser=await chromium.launch({executablePath:process.env.ICE_TEST_CHROME||'/opt/google/chrome/chrome',
    args:['--no-sandbox','--disable-background-networking']});
  try {
    const page=await browser.newPage();
    await page.route('**/*',route=>route.abort());
    await page.setContent('<div id="root"></div>');
    await page.addScriptTag({content:outputFiles.find(f=>f.path.endsWith('.js')).text});
    const button=name=>page.getByRole('button',{name,exact:true});
    const input=page.getByLabel('图卡文字',{exact:true});
    const word='VeryLongIdentifier123'.repeat(12);
    const cluster='👩🏽‍💻';
    const sample=[word, '', '    a = 1', '\tindented', cluster.repeat(30), ...Array.from({length:36},(_,i)=>'第'+i+'行')].join('\n');
    for(const platform of ['douyin','xiaohongshu']){
      for(const template of ['text','table']){
        const plan=await page.evaluate(([s,p,t])=>window.checkLayout(s,p,t),[sample,platform,template]);
        assert.equal(plan.height,platform==='douyin'?1920:1440);
        assert.ok(plan.pages>1);
        assert.ok(plan.maxWidth<=888);
        assert.equal(plan.lines.join(''),sample.replaceAll('\t','    ').replaceAll('\n',''));
        assert.ok(plan.lines.includes('') && plan.lines.includes('    a = 1'));
        assert.ok(plan.lines.filter(l=>l.includes('👩')).every(l=>l.replaceAll(cluster,'')===''));
      }
    }
    await button('图卡').click();
    await input.fill('封面副标题\n不能隐去这行');
    await page.getByText(/封面副标题只能放一行/).waitFor();
    assert.equal(await button('加入为封面（第 1 张）').isDisabled(),true);
    await page.getByRole('radio',{name:'表格/代码卡'}).click();
    const oversized='很长'.repeat(2001);
    await input.fill(oversized);
    await page.getByText(/一次最多排 4000 字/).waitFor();
    assert.equal(await input.inputValue(),oversized);
    assert.equal(await button('加入到图片末尾').isDisabled(),true);
    await input.fill(Array.from({length:120},(_,i)=>'line '+i).join('\n'));
    await page.getByText(/当前只剩 3 个/).waitFor();
    assert.equal(await button('整组放在最前').isDisabled(),true);
    await input.fill(sample);
    const counter=page.getByText(/^第 1 \/ [23] 张$/);
    await counter.waitFor();
    const total=Number((await counter.innerText()).split('/')[1].match(/\d+/)[0]);
    const preview=page.getByLabel('图卡预览');
    for(let n=1;n<=total;n++){
      await preview.evaluate(canvas=>window.pg.push(canvas.toDataURL('image/png')));
      if(n<total) await button('下一张').click();
    }
    await button('整组放在最前').click();
    await page.getByRole('alert').filter({hasText:'已入库 1/'}).waitFor();
    assert.deepEqual(await page.evaluate(()=>window.saved),[]);
    await button('整组放在最前').click();
    await page.waitForFunction(()=>!!window.resume);
    await page.getByLabel('第 1 张说明',{exact:true}).fill('导入期间修改的说明');
    await page.evaluate(()=>window.resume());
    await page.waitForFunction(n=>window.row.images.length===n+1,total);
    const result=await page.evaluate(()=>({matches:window.attempts.map(a=>window.pg.indexOf(a.data_url)),
      images:window.row.images,body:window.row.body,saves:window.saved.map(f=>f.images?.length)}));
    const indexes=Array.from({length:total},(_,n)=>n);
    assert.deepEqual(result.matches,[0,1,...indexes.slice(1)]);
    assert.deepEqual(result.images.map(i=>i.resource_id),[...indexes.map(n=>'resource-card-'+(n===0?1:n+2)),'resource-original']);
    assert.equal(result.images.at(-1).caption,'导入期间修改的说明');
    assert.equal(result.body,'原文');
    assert.ok(result.saves.every(n=>n===total+1 || n===1));
    // A late import after leaving the workspace may finish in the asset library, but cannot edit a draft.
    await page.getByRole('button',{name:'移除第 1 张',exact:true}).click();
    await page.waitForFunction(n=>window.row.images.length===n,total);
    await button('图卡').click();
    await page.evaluate(()=>{ window.holdImport=true; window.resume=null; });
    await button('加入为封面（第 1 张）').click();
    await page.waitForFunction(()=>!!window.resume);
    const beforeLeave=await page.evaluate(()=>window.saved.length);
    await page.evaluate(()=>{window.leave();window.resume();});
    await page.clock.install();
    await page.clock.runFor(1000);
    assert.equal(await page.evaluate(()=>window.saved.length),beforeLeave);
  } finally { await browser.close(); }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
