// Build the Windows installer: electron-builder with the settings in package.json ("build"), NSIS target, x64.
// Not signed unless a certificate is named: see scripts/signing.cjs (SCRUTIFAI_SIGN_SUBJECT, SCRUTIFAI_SIGN_SHA1).
// Unsigned, electron-builder says so for each program it leaves unsigned. Signed, the app's program and the
// installer are checked with Windows after the build, and the build fails when either is not validly signed.
//
// One step needs help on some PCs. electron-builder makes the uninstaller by running a small program it has just
// built. Windows with Smart App Control switched on refuses to run a program that nobody signed, and the build
// stops with "spawn UNKNOWN". electron-builder has a second way to get the uninstaller, which reads it out of that
// small program without running it (UninstallerReader, its own code for macOS). When Windows refuses, this script
// uses that way. Nothing that Windows blocked is run, and no setting of Windows is changed. On a PC where the
// program runs, electron-builder works as it always does.
'use strict';

const path = require('node:path');
const builder = require('electron-builder');
const { WineVmManager } = require('app-builder-lib/out/vm/WineVm');
const { UninstallerReader } = require('app-builder-lib/out/targets/nsis/nsisUtil');
const { signingFrom, checkSigned } = require('./signing.cjs');

const REFUSED = ['UNKNOWN', 'EACCES', 'EPERM'];

const runIt = WineVmManager.prototype.exec;
WineVmManager.prototype.exec = async function exec(file, args, ...rest) {
  try {
    return await runIt.call(this, file, args, ...rest);
  } catch (e) {
    const makesUninstaller = process.platform === 'win32' && /\.exe$/i.test(file) && (!args || args.length === 0);
    if (!makesUninstaller || !REFUSED.includes(e && e.code)) throw e;
    // the same name electron-builder gives it (NsisTarget.computeScriptAndSignUninstaller)
    const uninstaller = path.join(path.dirname(file), `${path.basename(file, 'exe')}__uninstaller.exe`);
    console.log('  • Windows refused to run the program that writes the uninstaller (Smart App Control blocks unsigned programs).');
    console.log('  • Reading the uninstaller out of it instead, without running it.');
    await UninstallerReader.exec(file, uninstaller);
    return '';
  }
};

let signing = null;
try { signing = signingFrom(process.env); } catch (e) { console.error(e.message); process.exit(1); }
console.log(signing
  ? `  • Signing with the certificate ${signing.subject || signing.sha1} from this PC's certificate store.`
  : '  • Not signing: no certificate is named (SCRUTIFAI_SIGN_SUBJECT or SCRUTIFAI_SIGN_SHA1).');

builder.build({ targets: builder.Platform.WINDOWS.createTarget('nsis', builder.Arch.x64), publish: 'never', ...(signing ? { config: signing.config } : {}) })
  .then((files) => {
    for (const f of files) console.log(`built ${f}`);
    if (!signing) return;
    const installers = files.filter((f) => /\.exe$/i.test(f));
    if (installers.length === 0) throw new Error('the build made no installer to check');
    const app = path.join(path.dirname(installers[0]), 'win-unpacked', 'ScrutifAI.exe');
    for (const f of [app, ...installers]) console.log(`signed ${f}: ${checkSigned(f, signing).subject}`);
  })
  .catch((e) => { console.error(e && e.stack ? e.stack : e); process.exitCode = 1; });
