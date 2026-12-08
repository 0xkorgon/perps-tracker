// npm run dist: builds the Windows installer and the portable .exe into dist/.
// On Windows electron-builder needs nothing else. On Linux or macOS it would need Wine for one step
// (the installer's uninstaller): build/extract-uninstaller.js does that step instead.
'use strict';

const path = require('path');
const { spawnSync } = require('child_process');

const env = { ...process.env };
if (process.platform !== 'win32' && !env.ELECTRON_BUILDER_WINE_TOOLSET_DIR) env.ELECTRON_BUILDER_WINE_TOOLSET_DIR = path.join(__dirname, 'no-wine');
const cli = require.resolve('electron-builder/cli.js');
const r = spawnSync(process.execPath, [cli, '--win', '--x64', ...process.argv.slice(2)], { cwd: path.join(__dirname, '..'), env, stdio: 'inherit' });
process.exit(r.status == null ? 1 : r.status);
