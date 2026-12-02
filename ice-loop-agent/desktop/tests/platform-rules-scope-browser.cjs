// Managed rules are keyed by scope even when the alias looks like a scope label.
const assert = require('node:assert/strict');
const path = require('node:path');
const {buildSync} = require('esbuild');
const {chromium} = require('playwright');

async function main() {
  const {outputFiles} = buildSync({bundle:true, write:false, outfile:'rules.js', jsx:'automatic', stdin:{
    resolveDir:path.resolve(__dirname,'../ui/src'),loader:'tsx',contents:`
      import React from 'react';
      import {createRoot} from 'react-dom/client';
      import {accountStore} from './data/client';
      import {RulesPanel} from './features/documents/platform/RulesPanel';
      accountStore.set('workspace');
      const record=(value,note)=>({value,note,hard:false,checked_at:'2026-12-02'});
      let general=record(20,'平台备注'), specific=record(10,'专属备注');
      const get=()=>({rules:{title_max:{value:(specific??general).value,kind:'measured',source:'后台实测（全部账号）'}},
        overrides:{all:{title_max:general},channel:specific?{title_max:specific}:{}}});
      window.writes=[];
      window.ice={request:async(method,p)=>{
        if(p.account_id!=='workspace') throw Error('wrong workspace');
        if(method==='channels.rules_get') return structuredClone(get());
        if(method!=='channels.rules_save') throw Error(method);
        window.writes.push(p);
        if(p.channel_id==='chan'){
          if(JSON.stringify(p.expected_override)!==JSON.stringify(specific)) throw Error('专属规则已变化');
          specific=p.value===null?null:record(p.value,p.note);
        } else if(p.channel_id===''){
          if(JSON.stringify(p.expected_override)!==JSON.stringify(general)) throw Error('通用规则已变化');
          general=record(p.value,p.note);
        } else throw Error('wrong channel');
        return structuredClone(get());
      }};
      window.intervene=()=>{general=record(30,'另一窗口备注');};
      const draft={platform:'xiaohongshu',channel_id:'chan',rules_version:'fixture',rules:get().rules};
      createRoot(document.getElementById('root')).render(<RulesPanel draft={draft} onChanged={()=>{}}/>);
    ` }});
  const browser=await chromium.launch({executablePath:process.env.ICE_TEST_CHROME||'/opt/google/chrome/chrome',
    args:['--no-sandbox','--disable-background-networking']});
  try {
    const page=await browser.newPage();
    await page.route('**/*',route=>route.abort());
    await page.setContent('<div id="root"></div>');
    await page.addScriptTag({content:outputFiles.find(f=>f.path.endsWith('.js')).text});
    const button=name=>page.getByRole('button',{name,exact:true});
    const value=page.getByLabel('标题字数 实测值');
    await page.getByText('平台规则与实测值',{exact:true}).click();
    await button('编辑平台通用').click();
    assert.equal(await value.inputValue(),'20');
    assert.equal(await page.getByLabel('实测说明').inputValue(),'平台备注');
    await value.fill('25');
    await page.evaluate(()=>window.intervene());
    await button('保存实测值').click();
    await page.getByText('通用规则已变化',{exact:true}).waitFor();
    await page.getByText(/平台通用 · 30/).waitFor();
    await button('编辑平台通用').click();
    assert.equal(await value.inputValue(),'30');
    await value.fill('26');
    await button('保存实测值').click();
    await page.getByText(/平台通用 · 26/).waitFor();
    await button('删除此账号专属').click();
    await page.getByText('此账号专属 · 未设置',{exact:true}).waitFor();
    await page.getByText(/26 · 后台实测/).waitFor();
    const writes=await page.evaluate(()=>window.writes);
    assert.deepEqual(writes.map(p=>[p.channel_id,p.expected_override.value,p.value]),[['',20,25],['',30,26],['chan',10,null]]);
  } finally { await browser.close(); }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
