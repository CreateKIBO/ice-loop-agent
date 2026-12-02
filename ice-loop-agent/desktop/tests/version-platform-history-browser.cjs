// Drive the real version-history controls with a strictly local RPC fixture.
const assert = require('node:assert/strict');
const path = require('node:path');
const {buildSync} = require('esbuild');
const {chromium} = require('playwright');

async function main() {
  const {outputFiles} = buildSync({bundle:true, write:false, outfile:'history.js', jsx:'automatic', stdin:{
    resolveDir:path.resolve(__dirname, '../ui/src'), loader:'tsx', contents:`
      import React from 'react';
      import {createRoot} from 'react-dom/client';
      import {QueryClientProvider} from '@tanstack/react-query';
      import {VersionPlatformHistory} from './features/documents/platform/VersionPlatformHistory';
      import {accountStore, queryClient as client} from './data/client';
      accountStore.set('workspace');
      client.setDefaultOptions({queries:{retry:false}});
      const root = createRoot(document.getElementById('root'));
      const uses = ['chan-one', 'chan-two'].map((channel_id, n) => ({platform:'douyin', channel_id,
        channel_name:'同名', published:n===0, platform_confirmed:false, deliveries:n===0?3:1}));
      window.calls = [];
      let fail = true;
      window.writes = [];
      window.verifications = [];
      window.folderChecks = [];
      window.ice = {verifyPackageFolder: async params => {
        window.folderChecks.push(params);
        if (window.folderChecks.length === 1) return null;
        return {directory:'/offline/relocated',result:{status:'intact',matched:5,issues:[]}};
      },request:async(method, params)=>{
        if (method === 'channels.verify_package') {
          window.verifications.push(params);
          if (params.delivery_id === 'd4')
            return {status:'different',matched:4,issues:[{kind:'missing', path:'manifest.json'}]};
          return {status:'intact',matched:5,issues:[]};
        }
        if (method === 'channels.publication_register') {
          window.writes.push(params);
          if (window.writes.length === 1) throw Error('响应丢失');
          return {state:'active'};
        }
        if (method !== 'documents.version_deliveries') throw Error('unexpected method');
        window.calls.push(params);
        const base = {platform:'douyin', draft_id:'draft-a', channel_id:'chan-one', channel_name:'同名', created_at:'2026-12-02T01:00Z',
          kind:'export', draft_revision:3, title:'原稿', fingerprint:'同一指纹', withdrawn:0, registered:0};
        if (!params.before) return {items:[
          {...base,delivery_id:'d3',registered:1}, {...base,delivery_id:'d2',channel_id:'chan-two',handoff_status:'handed_off'}],
          next_cursor:'d2'};
        if (fail) {fail=false; throw Error('临时读取失败');}
        return {items:[{...base,delivery_id:'d1',registered:window.writes.length ? 1 : 0,channel_name:'交付时旧名',withdrawn:1,kind:'copy_text'}, {...base,delivery_id:'d4',destination:'/offline/old'}],next_cursor:null};
      }};
      root.render(<QueryClientProvider client={client}><VersionPlatformHistory documentId="doc-a"
        version={{version_id:'ver-a',platform_uses:uses}}/></QueryClientProvider>);
    `}});
  const browser = await chromium.launch({executablePath:process.env.ICE_TEST_CHROME || '/opt/google/chrome/chrome',
    args:['--no-sandbox','--disable-background-networking']});
  try {
    const page = await browser.newPage();
    await page.route('**/*', route=>route.abort());
    await page.setContent('<div id="root"></div>');
    await page.addStyleTag({content: outputFiles.find(f=>f.path.endsWith('.css')).text});
    await page.addScriptTag({content: outputFiles.find(f=>f.path.endsWith('.js')).text});
    const button = name => page.getByRole('button',{name,exact:true});
    await button('查看平台交付（4）').waitFor();
    assert.equal(await page.evaluate(()=>window.calls.length),0);
    await page.getByText('抖音 · 同名（chan-one） · 作者已登记',{exact:true}).waitFor();
    await page.getByText('抖音 · 同名（chan-two）',{exact:true}).waitFor();
    await button('查看平台交付（4）').click();
    const region = page.getByRole('region',{name:'本版本的平台交付'});
    await region.getByText('作者已登记 1 条').waitFor();
    await region.getByText('已交给平台（H5 交接）').waitFor();
    assert.equal(await region.getByText('平台已确认发布').count(),0);
    await button('查看更早交付').click();
    await button('重试读取交付记录').waitFor();
    assert.equal(await region.getByRole('listitem').count(),2);
    await button('重试读取交付记录').click();
    await region.getByText('已撤销登记 1 条').waitFor();
    await region.getByText('交付时旧名',{exact:false}).waitFor();
    assert.equal(await region.getByRole('listitem').count(),4);
    assert.equal(await button('查看更早交付').count(),0);
    const calls = await page.evaluate(()=>window.calls);
    assert.deepEqual(calls.map(p=>p.before),[null,'d2','d2']);
    assert.ok(calls.every(p=>p.document_id==='doc-a' && p.version_id==='ver-a' && p.account_id==='workspace'));
    const oldRow = region.getByRole('listitem').filter({hasText:'交付时旧名'});
    assert.equal(await oldRow.getByRole('button',{name:'复核本地图文包'}).count(),0);
    const olderExport = region.getByRole('listitem').filter({hasText:'交付 d4'});
    const newerExport = region.getByRole('listitem').filter({hasText:'交付 d3'});
    await olderExport.getByRole('button',{name:'复核本地图文包'}).click();
    await olderExport.getByText('缺失 · manifest.json',{exact:true}).waitFor();
    await newerExport.getByRole('button',{name:'复核本地图文包'}).click();
    await newerExport.getByText('文件与导出时一致',{exact:true}).waitFor();
    await olderExport.getByText('图文包有差异',{exact:true}).waitFor();
    assert.deepEqual(await page.evaluate(()=>window.verifications),['d4','d3'].map(delivery_id=>({
      account_id:'workspace',draft_id:'draft-a',delivery_id,
    })));
    const choose = olderExport.getByRole('button',{name:'选择其他目录复核'});
    assert.equal(await oldRow.getByRole('button',{name:'选择其他目录复核'}).count(),0);
    await choose.click();
    await olderExport.getByText('图文包有差异',{exact:true}).waitFor();
    assert.equal(await olderExport.getByText('所选目录',{exact:false}).count(),0);
    await choose.click();
    await olderExport.getByText('文件与导出时一致',{exact:true}).waitFor();
    await olderExport.getByText('所选目录 /offline/relocated',{exact:false}).waitFor();
    assert.deepEqual(await page.evaluate(()=>window.folderChecks), Array.from({length:2},()=>({
      account_id:'workspace', draft_id:'draft-a', delivery_id:'d4',
    })));
    await olderExport.getByRole('button',{name:'复核本地图文包'}).click();
    await olderExport.getByText('图文包有差异',{exact:true}).waitFor();
    await olderExport.getByText('原导出目录 ·',{exact:false}).waitFor();
    await oldRow.getByRole('button',{name:'按这次交付登记'}).click();
    const form = region.getByRole('region',{name:'登记这次交付的作品'});
    await form.getByText('绑定交付 d1',{exact:true}).waitFor();
    await form.getByText('抖音 · 交付时旧名（chan-one）',{exact:true}).waitFor();
    await form.getByLabel('作品链接（可留空）').fill('不是链接');
    await button('确认登记').click();
    await form.getByRole('alert').getByText(/作品链接需为/).waitFor();
    assert.equal(await page.evaluate(()=>window.writes.length),0);
    await form.getByLabel('作品链接（可留空）').fill('https://example.invalid/work');
    await form.getByLabel('备注').fill('补登历史作品');
    await button('确认登记').click();
    await form.getByRole('alert').getByText(/响应丢失/).waitFor();
    assert.equal(await form.getByLabel('备注').isDisabled(),true);
    await button('重试这次登记').click();
    await form.waitFor({state:'detached'});
    await oldRow.getByText('作者已登记 1 条').waitFor();
    const writes = await page.evaluate(()=>window.writes);
    assert.equal(writes.length,2);
    assert.deepEqual(writes[0],writes[1]);
    assert.ok(writes[0].request_id && writes[0].published_at);
    assert.deepEqual([writes[0].delivery_id,writes[0].account_id,writes[0].note],['d1','workspace','补登历史作品']);
    await button('收起平台交付').click();
    await region.waitFor({state:'detached'});
  } finally { await browser.close(); }
}
main().catch(error=>{ console.error(error); process.exitCode=1; });
