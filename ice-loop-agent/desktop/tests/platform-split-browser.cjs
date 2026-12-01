// Render the production split controls, with an offline RPC fixture.
const assert = require('node:assert/strict');
const path = require('node:path');
const { buildSync } = require('esbuild');
const { chromium } = require('playwright');

async function main() {
  const bundle = buildSync({
    bundle: true, write: false, outfile: 'panel.js', jsx: 'automatic',
    stdin: { resolveDir: path.resolve(__dirname, '../ui/src'), loader: 'tsx', contents: `
      import React from 'react';
      import { createRoot } from 'react-dom/client';
      import { SplitPanel } from './features/documents/platform/SplitPanel';
      import { accountStore } from './data/client';
      accountStore.set('workspace');
      window.revision = 4;
      window.confirmed = [];
      const draft = {draft_id: 'draft', revision: 4};
      const plan = {draft_id: 'draft', revision: 4, plan_id: 'chosen', target: 12, limit: 7,
        overhead: 5, target_kind: 'hard', parts: [
          {index: 1, title: '连载（1/2）', total_chars: 12, excerpt: '首篇正文'},
          {index: 2, title: '连载（2/2）', total_chars: 8, excerpt: '末篇正文'}]};
      window.ice = {request: async (method, params) => {
        if (method === 'channels.split_plan') return {...plan, blocked_reason: window.blocked || ''};
        if (method === 'channels.draft_split') {
          window.confirmed.push(params);
          if (window.expired) throw new Error('分页方案已过期，请重新查看后再确认');
          return {draft, created: ['child']};
        }
        throw new Error(method);
      }};
      createRoot(document.getElementById('root')).render(<SplitPanel draft={draft}
        settled={async () => ({...draft, revision: window.revision})}
        onDone={value => window.created = value.created} />);
    ` },
  });
  const browser = await chromium.launch({
    executablePath: process.env.ICE_TEST_CHROME || '/opt/google/chrome/chrome', args: ['--no-sandbox'],
  });
  try {
    const page = await browser.newPage();
    await page.route('**/*', route => route.abort());
    await page.setContent('<div id="root"></div>');
    await page.addScriptTag({ content: bundle.outputFiles.find(f => f.path.endsWith('.js')).text });
    const button = name => page.getByRole('button', { name, exact: true });
    const load = button('查看分页方案'), apply = button('确认拆成 2 篇');
    await page.evaluate(() => window.blocked = '话题占满预算，请先删减话题。');
    await load.click();
    await page.getByRole('status').filter({hasText: '请先删减话题'}).waitFor();
    assert.equal(await apply.count(), 0);
    await button('关闭方案').click();
    await page.evaluate(() => window.blocked = '');
    await load.click();
    await page.getByText('每篇含话题硬上限 12 字', {exact: true}).waitFor();
    await page.getByText('含话题 8 / 12 字', {exact: true}).waitFor();
    await page.getByText('连载（2/2）', {exact: true}).waitFor();
    await page.evaluate(() => window.revision++);
    await apply.click();
    await page.getByRole('alert').filter({hasText: '稿件已更新'}).waitFor();
    assert.equal(await page.evaluate(() => window.confirmed.length), 0);
    await page.evaluate(() => { window.revision = 4; window.expired = true; });
    await load.click();
    await apply.click();
    await page.getByRole('alert').filter({hasText: '分页方案已过期'}).waitFor();
    assert.equal(await page.evaluate(() => window.created), undefined);
    await page.evaluate(() => window.expired = false);
    await load.click();
    await apply.click();
    await page.waitForFunction(() => window.created?.[0] === 'child');
    const last = await page.evaluate(() => window.confirmed.at(-1));
    assert.deepEqual([last.draft_id, last.revision, last.plan_id], ['draft', 4, 'chosen']);
  } finally {
    await browser.close();
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
