// Real adaptation controls with delayed local RPC responses and a browser clock.
const assert = require('node:assert/strict');
const path = require('node:path');
const { buildSync } = require('esbuild');
const { chromium } = require('playwright');

async function main() {
  const { outputFiles } = buildSync({ bundle: true, write: false, outfile: 'panel.js', jsx: 'automatic', stdin: {
    resolveDir: path.resolve(__dirname, '../ui/src'), loader: 'tsx', contents: `
      import React from 'react';
      import {createRoot} from 'react-dom/client';
      import {AdaptPanel} from './features/documents/platform/AdaptPanel';
      import {accountStore} from './data/client';
      accountStore.set('fixture');
      const draft = {draft_id:'draft',revision:1,title:'原题',platform:'douyin',platform_label:'抖音',spec:{body_label:'作品描述'}};
      window.calls = [];
      let current = null;
      const make = id => ({proposal_id:id,status:'generating',checks:{},result:{},decision:{}});
      window.ice = {request:async(method, params) => {
        window.calls.push(method);
        if (method === 'channels.adapt_list') {
          if (window.calls.length === 1) return new Promise(resolve => { window.oldList = () => resolve([]); });
          return [current];
        }
        if (method === 'channels.adapt_start') { current = make(current ? 'second' : 'first'); return current; }
        if (method === 'channels.adapt_cancel') { current = {...current,status:'cancelled'}; return current; }
        if (method === 'channels.adapt_get') {
          const snapshot = current;
          if (snapshot.proposal_id === 'first') return new Promise(resolve => { window.oldPoll = () => resolve(snapshot); });
          current = {...snapshot,status:'ready',result:{title:'第二次的新标题'}};
          return current;
        }
        throw Error(method);
      }};
      createRoot(document.getElementById('root')).render(<AdaptPanel draft={draft} dirty={false}
        here={()=>true} settled={async()=>draft} onApplied={()=>{}} />);
    ` } });
  const browser = await chromium.launch({ executablePath: process.env.ICE_TEST_CHROME || '/opt/google/chrome/chrome',
    args: ['--no-sandbox', '--disable-background-networking'] });
  try {
    const page = await browser.newPage();
    await page.route('**/*', route => route.abort());
    await page.setContent('<div id="root"></div>');
    await page.clock.install();
    await page.addScriptTag({ content: outputFiles.find(f => f.path.endsWith('.js')).text });
    const summary = page.locator('summary');
    const button = name => page.getByRole('button', { name, exact: true });
    const count = method => page.evaluate(m => window.calls.filter(c => c === m).length, 'channels.adapt_' + method);
    await summary.click();
    await page.waitForFunction(() => !!window.oldList);
    await button('生成改编建议').click();
    await button('取消').waitFor();
    await page.evaluate(() => window.oldList());
    await page.clock.runFor(2100);
    await page.waitForFunction(() => !!window.oldPoll);
    await page.clock.runFor(4100);
    assert.equal(await count('get'), 1, 'a slow poll must not overlap another poll');
    await button('取消').click();
    await page.getByText('上次已取消。').waitFor();
    await page.evaluate(() => window.oldPoll());
    await page.clock.runFor(2100);
    assert.equal(await button('取消').count(), 0);
    assert.equal(await count('get'), 1);
    await button('生成改编建议').click();
    await button('取消').waitFor();
    await summary.click();
    await page.clock.runFor(4100);
    assert.equal(await count('get'), 1, 'collapsed panel must stop polling');
    await summary.click();
    await button('取消').waitFor();
    await page.clock.runFor(2200);
    await page.getByText('建议：第二次的新标题').waitFor();
    await page.clock.runFor(4100);
    assert.equal(await count('get'), 2);
    assert.equal(await count('start'), 2);
    assert.equal(await count('cancel'), 1);
  } finally { await browser.close(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
