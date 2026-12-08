// electron-builder afterPack: puts the Perps Tracker icon and version details into the .exe.
// electron-builder does this with rcedit, which needs Wine when building on Linux or macOS; resedit
// does the same in plain JavaScript, so the app builds anywhere (package.json: signAndEditExecutable
// is off, this replaces it).
'use strict';

const fs = require('fs');
const path = require('path');
const ResEdit = require('resedit');

exports.default = async function afterPack(context) {
  if (context.electronPlatformName !== 'win32') return;
  const info = context.packager.appInfo;
  const exe = path.join(context.appOutDir, `${info.productFilename}.exe`);
  const exeFile = ResEdit.NtExecutable.from(fs.readFileSync(exe), { ignoreCert: true });
  const res = ResEdit.NtExecutableResource.from(exeFile);

  // Icon: replace every icon group Electron ships with ours.
  const ico = ResEdit.Data.IconFile.from(fs.readFileSync(path.join(__dirname, 'icon.ico')));
  const groups = ResEdit.Resource.IconGroupEntry.fromEntries(res.entries);
  if (!groups.length) throw new Error('No icon in the Electron executable to replace.');
  for (const g of groups) ResEdit.Resource.IconGroupEntry.replaceIconsForResource(res.entries, g.id, g.lang, ico.icons.map((i) => i.data));

  // Version details (Properties → Details in Explorer, and Task Manager's name for it).
  const [vi] = ResEdit.Resource.VersionInfo.fromEntries(res.entries);
  const v = String(info.version).split('.').map((n) => parseInt(n, 10) || 0);
  while (v.length < 4) v.push(0);
  const lang = vi.getAllLanguagesForStringValues()[0] || { lang: 1033, codepage: 1200 };
  vi.setFileVersion(v[0], v[1], v[2], v[3], lang.lang);
  vi.setProductVersion(v[0], v[1], v[2], v[3], lang.lang);
  vi.setStringValues(lang, {
    ProductName: info.productName,
    FileDescription: info.productName,
    CompanyName: '0xkorgon',
    LegalCopyright: 'MIT License · 0xkorgon',
    InternalName: info.productFilename,
    OriginalFilename: `${info.productFilename}.exe`,
    FileVersion: info.version,
    ProductVersion: info.version,
  });
  vi.outputToResourceEntries(res.entries);

  res.outputResource(exeFile);
  fs.writeFileSync(exe, Buffer.from(exeFile.generate()));
  console.log(`  • set icon and version ${info.version} on ${path.basename(exe)}`);
};
