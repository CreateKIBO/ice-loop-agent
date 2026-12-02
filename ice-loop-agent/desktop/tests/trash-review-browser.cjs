const assert = require('node:assert/strict');
const path = require('node:path');
const {spawn} = require('node:child_process');
const {createInterface} = require('node:readline');
const {buildSync} = require('esbuild');
const {chromium} = require('playwright');

async function main() {
  const repo = path.resolve(__dirname, '../..');
  const {outputFiles} = buildSync({bundle:true, write:false, outfile:'trash.js', jsx:'automatic', stdin:{
    resolveDir:path.join(repo, 'desktop/ui/src'), loader:'tsx', contents:`
      import React from 'react'; import {createRoot} from 'react-dom/client';
      import {QueryClientProvider} from '@tanstack/react-query';
      import {ArticleHome} from './features/documents/ArticleHome';
      import {accountStore, queryClient} from './data/client';
      import './styles/tokens.css';
      accountStore.set(window.owner);
      window.ice={request:(method,params)=> method==='bootstrap' ? {} : window.request(method,params)};
      createRoot(document.getElementById('root')).render(<QueryClientProvider client={queryClient}><ArticleHome/></QueryClientProvider>);
    `}});
  const python = process.env.ICE_PYTHON || path.join(repo, process.platform==='win32'?'.venv/Scripts/python.exe':'.venv/bin/python');
  const engine = spawn(python, ['-u','-m','tests.trash_review_fixture'], {cwd:repo,stdio:['pipe','pipe','inherit']});
  const lines = createInterface({input:engine.stdout})[Symbol.asyncIterator]();
  async function read() {
    const next = await lines.next();
    if (next.done) throw Error('本地测试引擎已退出');
    return JSON.parse(next.value);
  }
  let queue = Promise.resolve();
  function rpc(method, params) {
    const call = queue.then(async () => {
      engine.stdin.write(JSON.stringify([method,params])+'\n');
      const reply = await read();
      if (reply.error) throw Error(reply.error);
      return reply.value;
    });
    queue = call.catch(()=>{});
    return call;
  }
  let browser;
  try {
    const {account} = await read();
    browser = await chromium.launch({executablePath:process.env.ICE_TEST_CHROME || '/opt/google/chrome/chrome',
      args:['--no-sandbox','--disable-background-networking']});
    const page = await browser.newPage({reducedMotion:'reduce'});
    await page.route('**/*', route=>route.fulfill({contentType:'text/html',body:'<div id="root"></div>'}));
    await page.goto('http://owned.test');
    await page.exposeFunction('request',(method,params)=> {
      assert.ok(['documents.list','documents.delete_preview','documents.delete_reviewed'].includes(method),method);
      return rpc(method,params);
    });
    await page.evaluate(value=>{window.owner=value;},account);
    await page.addStyleTag({content:outputFiles.find(f=>f.path.endsWith('.css')).text});
    await page.addScriptTag({content:outputFiles.find(f=>f.path.endsWith('.js')).text});
    const button = name=>page.getByRole('button',{name,exact:true});
    await button('回收站').click();
    await page.getByText('普通草稿',{exact:true}).waitFor();
    const protectedRow = page.locator('.ice-doc-row-card').filter({hasText:'阳台香草换盆记录'});
    assert.equal(await protectedRow.getByRole('button',{name:'永久删除',exact:true}).isDisabled(),true);
    await button('清空回收站').click();
    const dialog = page.getByRole('dialog');
    await dialog.getByText('共 2 篇，将删除 1 篇，保留 1 篇。').waitFor();
    await rpc('test.add',{});
    await button('永久删除 1 篇').click();
    await dialog.getByRole('alert').filter({hasText:'重新核对'}).waitFor();
    assert.equal(await button('永久删除 0 篇').isDisabled(),true);
    await button('重新核对').click();
    await dialog.getByText('共 3 篇，将删除 2 篇，保留 1 篇。').waitFor();
    await dialog.getByText('另一窗口移入 · 将永久删除').waitFor();
    await button('取消').click();
    const search = page.getByRole('searchbox',{name:'搜索文章'});
    await search.fill('普通草稿');
    await protectedRow.waitFor({state:'detached'});
    assert.equal(await button('清空回收站').count(),0);
    await button('永久删除').click();
    await dialog.getByText('共 1 篇，将删除 1 篇，保留 0 篇。').waitFor();
    await button('永久删除 1 篇').click();
    await dialog.waitFor({state:'detached'});
    const result = await rpc('documents.list',{lifecycle:'trashed'});
    assert.deepEqual(result.documents.map(d=>d.title).sort(),['另一窗口移入','阳台香草换盆记录'].sort());
  } finally {
    engine.stdin.end();
    if (browser) await browser.close();
  }
}
main().catch(error=>{console.error(error); process.exitCode=1;});
