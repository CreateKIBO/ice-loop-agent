'use strict';

const path = require('node:path');

function installPackageVerification({ ipcMain, assertSender, selectDirectory, request }) {
  ipcMain.handle('ice:verify-package-folder', async (event, params) => {
    assertSender(event);
    const { account_id, draft_id, delivery_id } = params ?? {};
    if (![account_id, draft_id, delivery_id].every(id => typeof id === 'string' && id.trim() && id.length <= 200)) {
      throw new Error('请选择有效的图文包交付记录');
    }
    const selection = await selectDirectory();
    if (selection.canceled) return null;
    const [directory] = selection.filePaths;
    if (selection.filePaths.length !== 1 || !path.isAbsolute(directory) || /^[\\/]{2}/.test(directory)) {
      throw new Error('请选择一个本地图文包文件夹');
    }
    const result = await request('channels.verify_package_at', { account_id, draft_id, delivery_id, directory });
    return { directory, result };
  });
}

module.exports = { installPackageVerification };
