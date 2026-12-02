'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const {installPackageVerification} = require('../package-verification.cjs');

const selectedPath = path.resolve('offline-package');
const scope = {account_id: 'account-a', draft_id: 'draft-a', delivery_id: 'delivery-a'};
const result = {status: 'intact', matched: 5, issues: []};

function fixture(selection) {
  const calls = [];
  let handler;
  installPackageVerification({
    ipcMain: {handle: (channel, callback) => {
      assert.equal(channel, 'ice:verify-package-folder');
      handler = callback;
    }},
    assertSender: event => { if (event !== 'trusted') throw Error('invalid sender'); },
    selectDirectory: async () => { calls.push('choose'); return selection; },
    request: async (method, params) => { calls.push({method, params}); return result; },
  });
  return {handler, calls};
}

test('verification uses only the native selection and preserves the exact delivery scope', async () => {
  const {handler, calls} = fixture({canceled: false, filePaths: [selectedPath]});
  assert.deepEqual(await handler('trusted', {...scope, directory: '/injected'}), {directory: selectedPath, result});
  assert.deepEqual(calls, ['choose', {
    method: 'channels.verify_package_at', params: {...scope, directory: selectedPath},
  }]);
});

test('cancellation, untrusted senders, invalid scopes and invalid selections stop before engine reads', async () => {
  const canceled = fixture({canceled: true, filePaths: []});
  await assert.rejects(canceled.handler('untrusted', scope), /sender/);
  await assert.rejects(canceled.handler('trusted', {...scope, account_id: ''}), /交付记录/);
  assert.deepEqual(canceled.calls, []);
  assert.equal(await canceled.handler('trusted', scope), null);
  assert.deepEqual(canceled.calls, ['choose']);
  for (const filePaths of [[], ['relative'], ['//server/share'], [selectedPath, selectedPath]]) {
    const invalid = fixture({canceled: false, filePaths});
    await assert.rejects(invalid.handler('trusted', scope), /本地图文包/);
    assert.deepEqual(invalid.calls, ['choose']);
  }
});

test('alternate path RPC stays off the renderer allowlist and its IPC module is shipped', () => {
  const methods = require('../workbench-methods.cjs');
  assert.ok(methods.includes('channels.verify_package'));
  assert.ok(!methods.includes('channels.verify_package_at'));
  assert.ok(require('../electron-builder.json').files.includes('package-verification.cjs'));
});
