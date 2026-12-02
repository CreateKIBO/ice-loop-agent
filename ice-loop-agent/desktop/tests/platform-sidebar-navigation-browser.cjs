// Real sidebar, account/target controls, platform draft selector and production save path.
const assert = require('node:assert/strict');
const path = require('node:path');
const {buildSync} = require('esbuild');
const {chromium} = require('playwright');

async function main() {
  const {outputFiles} = buildSync({bundle:true,write:false,outfile:'sidebar.js',jsx:'automatic',stdin:{
    resolveDir:path.resolve(__dirname,'../ui/src'),loader:'tsx',contents:`
      import React from 'react';
      import {createRoot} from 'react-dom/client';
      import {QueryClientProvider} from '@tanstack/react-query';
      import {accountStore,queryClient,dirtyStore,registerDirtyFlush} from './data/client';
      import {DocumentSidePanel} from './features/documents/DocumentSidePanel';
      import {DEFAULT_STYLE} from './features/documents/documentsApi';
      import {Toaster} from './components/toast';
      accountStore.set('workspace');
      window.motherFlushes=0;
      dirtyStore.markDirty('document:mother');
      registerDirtyFlush('document:mother',()=>{window.motherFlushes++;throw Error('母稿正在编辑');});
      const rule={value:99,kind:'hint'};
      const channel=platform=>({channel_id:'channel-'+platform,platform,state:'active',display_name:'测试号'});
      const make=(id,platform,title)=>({draft_id:id,document_id:'doc',platform,platform_label:platform==='xiaohongshu'?'小红书':'抖音',
        title,body:'初始文案',topics:[],images:[],text:'初始文案',state:'active',revision:1,source:{},
        spec:{aspects:['original'],body_label:'正文',stored_body_max:20000,stored_topic_max:40,stored_topics_max:30},
        rules:{title_max:rule,body_max:rule,images_max:rule},channel:channel(platform),channel_id:channel(platform).channel_id,
        issues:[],notices:[],complete:true,image_status:[],counts:{title:4,body:4}});
      const rows=[make('one','xiaohongshu','第一份稿'),make('two','xiaohongshu','第二份稿'),make('three','douyin','抖音稿')];
      window.saved=[];
      window.ice={request:async(method,p)=>{
        if(method==='channels.accounts_list') return [channel(p.platform)];
        if(method==='channels.drafts_list') return structuredClone(rows);
        if(method==='channels.draft_get') return structuredClone(rows.find(d=>d.draft_id===p.draft_id));
        if(method==='channels.draft_save'){
          if(window.rejectSave) throw Error('模拟保存失败');
          if(window.holdSave) await new Promise(resolve=>window.releaseSave=resolve);
          const row=rows.find(d=>d.draft_id===p.draft_id);
          Object.assign(row,p.fields,{revision:p.revision+1});
          window.saved.push([row.draft_id,row.title]);
          return structuredClone(row);
        }
        if(method==='channels.h5_history') return {available:false,operations:[]};
        if(method==='documents.render_delivery') return {issues:[],images:[],html:'',text:'',complete:true,version_id:'base'};
        if(method==='publications.list') return [];
        if(method==='wechat.status') return {configured:false,groups:[]};
        return [];
      }};
      createRoot(document.getElementById('root')).render(<QueryClientProvider client={queryClient}>
        <DocumentSidePanel panel="delivery" onPanel={()=>{}} documentId="doc" style={DEFAULT_STYLE} onStyle={()=>{}}
          revision={()=>1} flush={async()=>{}} commitVersion={async()=>({version_id:'base',created:false})}
          unversioned={false} onRestored={()=>{}} detail={{meta:{},deliveries:[],imports:[]}} assist={{}}/><Toaster/>
      </QueryClientProvider>);
    ` }});
  const browser=await chromium.launch({executablePath:process.env.ICE_TEST_CHROME||'/opt/google/chrome/chrome',
    args:['--no-sandbox','--disable-background-networking']});
  try {
    const page=await browser.newPage();
    await page.route('**/*',route=>route.abort());
    await page.setContent('<div id="root"></div>');
    await page.addScriptTag({content:outputFiles.find(f=>f.path.endsWith('.js')).text});
    const radio=name=>page.getByRole('radio',{name,exact:true});
    await radio('小红书').click();
    const title=page.getByLabel('平台稿标题',{exact:true});
    const select=page.getByLabel('选择平台稿',{exact:true});
    await title.waitFor();
    await page.clock.install();
    const now=await page.evaluate(()=>Date.now());
    await page.clock.pauseAt(now+1000);
    await title.fill('第一份待保存');
    await page.evaluate(()=>window.holdSave=true);
    await select.selectOption('two');
    await page.waitForFunction(()=>!!window.releaseSave);
    assert.equal(await select.inputValue(),'one');
    assert.equal(await radio('小红书').getAttribute('aria-checked'),'true');
    await radio('抖音').click();
    assert.equal(await radio('抖音').getAttribute('aria-checked'),'false');
    await page.evaluate(()=>{window.holdSave=false;window.releaseSave();});
    await page.waitForFunction(()=>document.querySelector('[aria-label="平台稿标题"]')?.value==='第二份稿');

    await title.fill('第二份待重试');
    await page.evaluate(()=>window.rejectSave=true);
    await radio('抖音').click();
    await page.getByText('当前平台稿尚未保存',{exact:true}).waitFor();
    assert.equal(await title.inputValue(),'第二份待重试');
    assert.equal(await radio('小红书').getAttribute('aria-checked'),'true');
    await page.evaluate(()=>window.rejectSave=false);
    await radio('抖音').click();
    await page.waitForFunction(()=>document.querySelector('[aria-label="平台稿标题"]')?.value==='抖音稿');
    assert.deepEqual(await page.evaluate(()=>window.saved),[['one','第一份待保存'],['two','第二份待重试']]);
    assert.equal(await page.evaluate(()=>window.motherFlushes),0);
  } finally { await browser.close(); }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
