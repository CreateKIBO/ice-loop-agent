// Exercise the real platform panel and editor with a local revision-conflict fixture.
const assert = require('node:assert/strict');
const path = require('node:path');
const {buildSync} = require('esbuild');
const {chromium} = require('playwright');

async function main() {
  const {outputFiles} = buildSync({bundle:true,write:false,outfile:'archive.js',jsx:'automatic',stdin:{
    resolveDir:path.resolve(__dirname,'../ui/src'),loader:'tsx',contents:`
      import React from 'react';
      import {createRoot} from 'react-dom/client';
      import {accountStore} from './data/client';
      import {PlatformDeliveryPanel} from './features/documents/platform/PlatformDeliveryPanel';
      accountStore.set('workspace');
      const channel={channel_id:'channel-first',display_name:'同名账号',state:'active'};
      const second={channel_id:'channel-other',display_name:'同名账号',state:'active'};
      const rule={value:99,kind:'hint'};
      const row={draft_id:'draft-original',document_id:'doc',platform:'xiaohongshu',platform_label:'小红书',state:'archived',
        channel_id:channel.channel_id,channel_name:'同名账号',channel,revision:2,title:'原平台稿',body:'原正文',
        topics:[],images:[],issues:[],notices:[],complete:true,text:'原正文',image_status:[],
        spec:{aspects:['original'],body_label:'正文'},source:{},counts:{title:4,body:3},
        rules:{title_max:rule,body_max:rule,images_max:rule}};
      const summary=()=>({...row,channel_state:channel.state,deliveries:2,publications:1});
      window.calls=[];
      window.ice={request:async(method,p)=>{
        window.calls.push([method,p]);
        if(method==='channels.accounts_list') return structuredClone([channel,second]);
        if(method==='channels.account_archive') {
          if(p.channel_id!==channel.channel_id) throw Error('账号错绑');
          channel.state=p.restore?'active':'archived';
          return structuredClone(channel);
        }
        if(method==='channels.account_save') {
          if(p.channel_id!==channel.channel_id) throw Error('账号错绑');
          row.channel_name=channel.display_name=p.display_name;
          return structuredClone(channel);
        }
        if(method==='channels.drafts_list') {
          if(p.state==='archived') return row.state==='archived'?[summary(),{...summary(),platform:'douyin',draft_id:'other',title:'另一平台稿'}]:[];
          return row.state==='active'?[summary()]:[];
        }
        if(method==='channels.draft_archive') {
          if(p.restore && row.revision===2) {row.revision=3;throw Error('这份稿已在另一窗口更新');}
          if(p.revision!==row.revision) throw Error('修订不符');
          row.state=p.restore?'active':'archived';
          row.revision++;
          return {state:row.state,draft_id:row.draft_id};
        }
        if(method==='channels.draft_get') return structuredClone(row);
        throw Error(method);
      }};
      createRoot(document.getElementById('root')).render(<PlatformDeliveryPanel platform="xiaohongshu" documentId="doc"
        revision={()=>1} flush={async()=>{}}/>);
    ` }});
  const browser=await chromium.launch({executablePath:process.env.ICE_TEST_CHROME||'/opt/google/chrome/chrome',
    args:['--no-sandbox','--disable-background-networking']});
  try {
    const page=await browser.newPage();
    await page.route('**/*',route=>route.abort());
    await page.setContent('<div id="root"></div>');
    await page.addScriptTag({content:outputFiles.find(f=>f.path.endsWith('.js')).text});
    const open=page.getByText('已归档平台稿',{exact:true});
    const restore=page.getByRole('button',{name:'恢复这份稿'});
    await open.waitFor();
    assert.equal(await page.evaluate(()=>window.calls.filter(([,p])=>p.state==='archived').length),0);
    await open.click();
    await page.getByText('交付 2 次 · 作者登记 1 条',{exact:true}).waitFor();
    assert.equal(await restore.count(),1);
    await restore.click();
    await page.getByRole('alert').getByText('这份稿已在另一窗口更新',{exact:true}).waitFor();
    await page.getByText(/原平台稿.*第 3 版/).waitFor();
    await restore.click();
    const title=page.getByLabel('平台稿标题',{exact:true});
    await title.waitFor();
    assert.equal(await title.inputValue(),'原平台稿');
    await page.getByText('没有已归档的小红书稿。',{exact:true}).waitFor();
    await page.getByRole('button',{name:'归档这份平台稿'}).click();
    await title.waitFor({state:'detached'});
    await page.getByText(/原平台稿.*第 5 版/).waitFor();
    const writes=await page.evaluate(()=>window.calls.filter(([m])=>m==='channels.draft_archive').map(([,p])=>p));
    assert.deepEqual(writes.map(p=>[p.account_id,p.draft_id,p.revision,Boolean(p.restore)]),[
      ['workspace','draft-original',2,true],['workspace','draft-original',3,true],['workspace','draft-original',4,false],
    ]);
    await restore.click();
    await title.waitFor();
    await page.getByText('管理账号别名',{exact:true}).click();
    const alias=page.getByRole('listitem').filter({has:page.getByText('同名账号（irst）',{exact:true})});
    const other=page.getByRole('listitem').filter({has:page.getByText('同名账号（ther）',{exact:true})});
    await alias.getByRole('button',{name:'改名'}).click();
    await page.getByLabel('新的账号别名').fill('原账号改名');
    await page.getByRole('button',{name:'保存别名'}).click();
    const renamed=page.getByRole('listitem').filter({has:page.getByText('原账号改名（irst）',{exact:true})});
    await renamed.getByRole('button',{name:'停用账号'}).click();
    await renamed.getByRole('button',{name:'确认停用'}).click();
    await page.getByText('此稿绑定的账号已停用。恢复账号后可以继续交付。',{exact:true}).waitFor();
    const createAccount=page.getByRole('combobox',{name:'小红书账号'});
    assert.equal(await createAccount.inputValue(),'channel-other');
    assert.equal(await other.getByText('使用中',{exact:true}).count(),1);
    assert.equal(await page.getByRole('button',{name:'导出图文包',exact:true}).isDisabled(),true);
    assert.equal(await title.inputValue(),'原平台稿');
    await renamed.getByRole('button',{name:'恢复账号'}).click();
    await createAccount.locator('option[value="channel-first"]').waitFor({state:'attached'});
    assert.equal(await page.getByRole('button',{name:'导出图文包',exact:true}).isEnabled(),true);
  } finally { await browser.close(); }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
