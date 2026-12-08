// Stands in for Wine when the Windows installer is built on Linux or macOS (build/dist.js points
// electron-builder here with ELECTRON_BUILDER_WINE_TOOLSET_DIR). electron-builder makes a first
// installer and runs it under Wine only so that it writes out its uninstaller; electron-builder's own
// UninstallerReader (what it uses on macOS Catalina) takes the uninstaller straight out of that file.
'use strict';

const path = require('path');
const { UninstallerReader } = require('app-builder-lib/out/targets/nsis/nsisUtil');

const installer = process.argv[2];
if (!installer || !/\.exe$/i.test(installer)) {
  console.error('extract-uninstaller: expected the installer .exe');
  process.exit(1);
}
// The same name electron-builder gives it (NsisTarget.computeScriptAndSignUninstaller).
const out = path.join(path.dirname(installer), `${path.basename(installer, 'exe')}__uninstaller.exe`);
UninstallerReader.exec(installer, out).then(
  () => process.exit(0),
  (e) => {
    console.error(`extract-uninstaller: ${e.message}`);
    process.exit(1);
  }
);
