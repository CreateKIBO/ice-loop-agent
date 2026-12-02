const assert = require('node:assert/strict');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');
const { buildSync } = require('esbuild');
const { chromium } = require('playwright');

async function main() {
  const repo = path.resolve(__dirname, '../..');
  const bundle = buildSync({bundle:true, write:false, outfile:'editor.js', jsx:'automatic', stdin:{
    resolveDir:path.join(repo, 'desktop/ui/src'), loader:'tsx', contents:`
      import React from 'react';
      import {createRoot} from 'react-dom/client';
      import {DraftEditor} from './features/documents/platform/DraftEditor';
      import {accountStore} from './data/client';
      accountStore.set(window.seed.account);
      window.copies = [];
      window.ice = {request:window.request, copyText:async text=>{window.copies.push(text);return {ok:true};}};
      createRoot(document.getElementById('root')).render(<DraftEditor draftId={window.seed.draft_id}
        revision={()=>window.seed.revision} here={()=>true} flush={async()=>{}} onChanged={()=>{}}/>);
    `}}).outputFiles;
  const python = process.env.ICE_PYTHON || path.join(repo, process.platform === 'win32' ? '.venv/Scripts/python.exe' : '.venv/bin/python');
  const engine = spawn(python, ['-u', '-m', 'tests.source_review_fixture'], {cwd:repo, stdio:['pipe','pipe','inherit']});
  const lines = createInterface({input:engine.stdout})[Symbol.asyncIterator]();
  async function read() {
    const next = await lines.next();
    if (next.done) throw Error('源版本测试引擎已退出');
    return JSON.parse(next.value);
  }
  let queue = Promise.resolve();
  function rpc(method, params) {
    const run = queue.then(async () => {
      engine.stdin.write(JSON.stringify([method,params]) + '\n');
      const reply = await read();
      if (reply.error) throw Error(reply.error);
      return reply.value;
    });
    queue = run.catch(() => {});
    return run;
  }
  let browser;
  try {
    const seed = await read();
    browser = await chromium.launch({executablePath:process.env.ICE_TEST_CHROME || '/opt/google/chrome/chrome', args:['--no-sandbox']});
    const page = await browser.newPage();
    await page.route('**/*', route => route.abort());
    await page.exposeFunction('request', (method, params) => {
      assert.ok(method.startsWith('channels.'));
      return rpc(method, params);
    });
    await page.setContent('<div id="root"></div>');
    await page.evaluate(s => { window.seed = s; }, seed);
    await page.addScriptTag({content:bundle.find(f => f.path.endsWith('.js')).text});
    const button = name => page.getByRole('button', {name, exact:true});
    const compare = page.getByRole('region', {name:'对照母稿更新'});
    const paragraphs = page.getByRole('list', {name:'原文段落'});
    await button('插入原文段落').click();
    await paragraphs.getByText('旧版附注', {exact:true}).waitFor();
    await button('对照并选择采纳').click();
    const images = compare.getByRole('checkbox', {name:'采纳图片顺序、图注和裁切'});
    assert.equal(await images.isChecked(),false);
    await compare.getByText('封面 · 新封面图注 · 3:4', {exact:false}).waitFor();
    await compare.locator('mark').filter({hasText:'新结论'}).waitFor();
    // An edit while this review is open invalidates the old choices.
    await page.getByLabel('平台稿标题',{exact:true}).fill('平台专用标题');
    assert.equal(await button('采纳所选').isDisabled(),true);
    await button('重新对照').click();
    await compare.getByText('当前稿 · 平台专用标题').waitFor();
    assert.equal(await compare.getByRole('checkbox',{name:'采纳标题'}).isChecked(),false);
    // The source advances again without touching the platform draft.
    const revision = await rpc('test.freeze', {});
    await page.evaluate(value => { window.seed.revision=value; },revision);
    await images.check();
    await button('采纳所选').click();
    await compare.getByRole('alert').filter({hasText:'重新对照'}).waitFor();
    await button('重新对照').click();
    await compare.getByText('采纳后 · 母稿乙').waitFor();
    await images.check();
    await button('采纳所选').click();
    await compare.waitFor({state:'detached'});
    assert.equal(await page.getByLabel('平台稿标题',{exact:true}).inputValue(),'平台专用标题');
    const stored = await rpc('channels.draft_get', {draft_id:seed.draft_id});
    assert.equal(stored.images[0].caption,'新封面图注');
    assert.equal(stored.images[0].aspect,'3:4');
    assert.ok(stored.body.includes('新结论'));
    await paragraphs.getByText('新版附注', {exact:true}).waitFor();
    assert.equal(await paragraphs.getByText('旧版附注',{exact:true}).count(),0);
    assert.equal(stored.source.outdated,false);

    const longRevision = await rpc('test.long_body', {});
    await page.setContent('<div id="root"></div>');
    await page.evaluate(s => { window.seed = s; }, {...seed, revision:longRevision});
    await page.addScriptTag({content:bundle.find(f => f.path.endsWith('.js')).text});
    await button('对照并选择采纳').click();
    const bodyChoice = compare.getByRole('checkbox',{name:'采纳正文或作品描述'});
    await compare.getByText(/只保留前 20000 字/).waitFor();
    assert.equal(await bodyChoice.isEnabled(),true);
    assert.equal(await bodyChoice.isChecked(),false);
    await button('暂不处理').click();

    // Count Unicode code points, and keep rejected edits out of the real autosave path.
    const bodyField = page.getByRole('textbox',{name:'正文',exact:true});
    const allowed = '😀'.repeat(20000);
    await bodyField.fill(allowed);
    await page.getByText('已保存',{exact:true}).waitFor();
    assert.ok((await bodyField.inputValue())===allowed, "editor must retain the 20,000-code-point body");
    await bodyField.fill(allowed+'超');
    await page.getByRole('status').filter({hasText:'超过本地上限 20000 字'}).waitFor();
    assert.ok((await bodyField.inputValue())===allowed, "editor must retain the 20,000-code-point body");
    await button('插入原文段落').click();
    await page.getByRole('button',{name:'插入原文段落 1',exact:true}).click();
    assert.ok((await bodyField.inputValue())===allowed, "editor must retain the 20,000-code-point body");
    assert.ok((await rpc('channels.draft_get',{draft_id:seed.draft_id})).body===allowed, 'saved body must retain 20,000 code points');
    await bodyField.fill('😀');
    await page.getByText('1/1000',{exact:true}).waitFor();
    const topic=page.getByLabel('添加话题');
    await topic.fill('#【测试】 ＃测试， [测试]');
    await topic.press('Enter');
    await page.getByText('6/1000',{exact:true}).waitFor();
    assert.equal(await page.getByRole('button',{name:'删除话题 测试',exact:true}).count(),1);
    const longTopic = '😀'.repeat(41);
    await topic.fill(longTopic);
    await topic.press('Enter');
    await page.getByRole('status').filter({hasText:'单个话题最多 40 字'}).waitFor();
    assert.equal(await topic.inputValue(),longTopic);
    await bodyField.fill('😀仍可编辑');
    await button('复制正文与话题').click();
    await page.waitForFunction(()=>window.copies.length===1);
    assert.deepEqual(await page.evaluate(()=>window.copies),['😀仍可编辑\n\n#测试']);
    await page.getByText('已保存',{exact:true}).waitFor();
    const fullBatch = Array.from({length:30},(_,i)=>'话题'+i).join('，');
    await topic.fill(fullBatch);
    await button('添加话题').click();
    await page.getByRole('status').filter({hasText:'去重后有 31 个话题'}).waitFor();
    assert.equal(await topic.inputValue(),fullBatch);
    assert.equal(await page.getByRole('button',{name:/^删除话题 /}).count(),1);
    await topic.fill('😀'.repeat(40));
    await button('添加话题').click();
    await page.getByRole('button',{name:'删除话题 '+'😀'.repeat(40),exact:true}).waitFor();
    await page.getByRole('button',{name:'删除话题 '+'😀'.repeat(40),exact:true}).click();
    await page.getByRole('button',{name:'删除话题 测试',exact:true}).click();
    await bodyField.fill('😀');
    await page.getByText('1/1000',{exact:true}).waitFor();
    const cdp = await page.context().newCDPSession(page);
    const almostFull = allowed.slice(0, -2);
    await bodyField.fill(almostFull);
    await bodyField.evaluate(area=>area.setSelectionRange(area.value.length,area.value.length));
    await cdp.send('Input.imeSetComposition',{text:'中文',selectionStart:2,selectionEnd:2});
    assert.ok((await bodyField.inputValue())===almostFull+'中文','IME intermediate text should remain visible');
    await cdp.send('Input.insertText',{text:'中'});
    await page.getByText('已保存',{exact:true}).waitFor();
    assert.ok((await rpc('channels.draft_get',{draft_id:seed.draft_id})).body.endsWith('中'),'IME commit must autosave');
    assert.ok((await bodyField.inputValue())===almostFull+'中','IME final text should fit');
  } finally {
    engine.stdin.end();
    if (browser) await browser.close();
  }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
