// Exercise delivery selection, editing history and waiting for saved evidence before copying.
const assert = require('node:assert/strict');
const path = require('node:path');
const {buildSync} = require('esbuild');
const {chromium} = require('playwright');

async function main() {
  const {outputFiles} = buildSync({bundle:true, write:false, outfile:'field.js', jsx:'automatic', stdin:{
    resolveDir:path.resolve(__dirname,'../ui/src'), loader:'tsx', contents:`
      import React from 'react';
      import {createRoot} from 'react-dom/client';
      import {accountStore} from './data/client';
      import {FieldTestPanel} from './features/documents/platform/Records';
      accountStore.set('workspace');
      const created_at='2026-12-02T05:00:00Z';
      const delivery=id=>({delivery_id:id,kind:'export',fingerprint:'same-fingerprint',draft_revision:1,created_at});
      const draft={draft_id:'draft',document_id:'doc',platform_label:'抖音',deliveries:['new','old'].map(delivery)};
      const record=(id,notes)=>({record_id:'test-'+id, delivery_id:id, created_at, notes,
        snapshot:{delivery_kind:'export',delivered_at:created_at,draft_revision:1,images:2,cropped:0,channel_name:'测试号'},
        items:[], stages:[], environment:{}, numbers:{}, number_fields:[],progress:{done:0,total:20}});
      const rows=[record('new','新交付'),record('old','旧交付')];
      window.calls=[]; window.copies=[];
      let fail=true;
      window.ice={copyText:async text=>window.copies.push(text),request:async(method,p)=>{
        window.calls.push([method,p]);
        if (method==='channels.field_tests') {
          if (fail) {fail=false;throw Error('临时读取失败');}
          return structuredClone(rows);
        }
        if (method==='channels.field_test_create') return structuredClone(rows.find(r=>r.delivery_id===p.delivery_id));
        const row=rows.find(r=>r.record_id===p.record_id);
        if (method==='channels.field_test_save') {
          await new Promise(resolve=>window.releaseSave=resolve);
          row.notes=p.notes;
          return structuredClone(row);
        }
        if (method==='channels.field_report') return {markdown:row.notes};
        throw Error(method);
      }};
      createRoot(document.getElementById('root')).render(<FieldTestPanel draft={draft} here={()=>true}/>);
    ` }});
  const browser=await chromium.launch({executablePath:process.env.ICE_TEST_CHROME||'/opt/google/chrome/chrome',
    args:['--no-sandbox','--disable-background-networking']});
  try {
    const page=await browser.newPage();
    await page.route('**/*', route=>route.abort());
    await page.setContent('<div id="root"></div>');
    await page.addScriptTag({content:outputFiles.find(f=>f.path.endsWith('.js')).text});
    const button=name=>page.getByRole('button',{name,exact:true});
    const notes=page.getByLabel('实测总体说明');
    await page.getByText('后台实测记录',{exact:true}).click();
    await page.getByRole('alert').getByText('临时读取失败').waitFor();
    await button('重试读取').click();
    await notes.waitFor();
    assert.equal(await notes.inputValue(),'新交付');
    const choose=page.getByLabel('查看实测记录');
    await choose.selectOption('test-old');
    assert.equal(await notes.inputValue(),'旧交付');
    await page.getByLabel('本次实测交付').selectOption('old');
    await button('开始或继续这次实测').click();
    await page.waitForFunction(()=>window.calls.some(([m])=>m==='channels.field_test_create'));
    assert.equal(await choose.locator('option').count(),2);
    await notes.fill('编辑旧交付后立即复制');
    await button('复制本次记录').click();
    await page.waitForFunction(()=>!!window.releaseSave);
    assert.equal(await page.evaluate(()=>window.calls.some(([m])=>m==='channels.field_report')),false);
    await page.evaluate(()=>window.releaseSave());
    await page.waitForFunction(()=>window.copies.length===1);
    const result=await page.evaluate(()=>({calls:window.calls.slice(-3),copies:window.copies}));
    assert.deepEqual(result.calls.map(([m,p])=>[m,p.delivery_id??p.record_id,p.account_id]),[
      ['channels.field_test_create','old','workspace'],
      ['channels.field_test_save','test-old','workspace'],
      ['channels.field_report','test-old','workspace'],
    ]);
    assert.deepEqual(result.copies,['编辑旧交付后立即复制']);
  } finally { await browser.close(); }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
