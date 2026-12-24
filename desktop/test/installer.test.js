// The installer's own check for a running ScrutifAI (build/installer.nsh). The installer cannot be run by a test, but
// its check is one PowerShell command: this runs that command, as it is written in the file, against a real process.
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');

const NSH = fs.readFileSync(path.join(__dirname, '..', 'build', 'installer.nsh'), 'utf8');
const code = (text) => text.replace(/^\s*;.*$/gm, ''); // without its comment lines

/** The PowerShell command of the check, as PowerShell gets it: NSIS writes a $ twice. */
function checkCommand() {
  const m = /; SCRUTIFAI-CHECK-BEGIN[^\n]*\n\s*nsExec::Exec `"\$PowerShellPath" -NoProfile -NonInteractive -C "([^`]*)"`\r?\n\s*; SCRUTIFAI-CHECK-END/.exec(NSH);
  assert.ok(m, 'the check is one nsExec::Exec line between its two marks');
  assert.ok(!m[1].includes('"'), 'no double quote inside the command: it is passed in double quotes');
  assert.ok(!/\$(?!\$)/.test(m[1].replace(/\$\$/g, '')), 'every $ is written twice, so NSIS puts no value of its own into the command');
  return m[1].replace(/\$\$/g, '$');
}

test('the installer ends nothing: its check only looks, and a running ScrutifAI stops the installer and the uninstaller with one sentence', () => {
  const text = code(NSH);
  assert.match(text, /!macro customCheckAppRunning/);
  for (const ends of [/Stop-Process/i, /taskkill/i, /KillProcess/i, /CloseProcess/i, /KILL_PROCESS/, /\.Kill\(/, /Terminate/i]) assert.ok(!ends.test(text), String(ends));
  assert.ok(text.includes('MessageBox MB_OK|MB_ICONEXCLAMATION "ScrutifAI is running. Quit it from its icon by the clock first, then start this again." /SD IDOK'));
  // after the sentence it stops: nothing of the install or the uninstall has happened yet
  assert.equal((text.match(/\/SD IDOK\r?\n\s*SetErrorLevel 2\r?\n\s*Quit\r?\n/g) || []).length, 2);
  // the app is closed but what it started is still being stopped: there is no icon then, so another sentence
  assert.ok(text.includes('MessageBox MB_OK|MB_ICONEXCLAMATION "ScrutifAI is still stopping. Wait a minute, then start this again. If this message stays, restart this PC first." /SD IDOK'));
  assert.equal((text.match(/MessageBox /g) || []).length, 3, 'these two and the uninstaller\'s sentence: no other box');
  // the folder and the process number go through the environment, in a register: no path is part of a command text
  assert.ok(text.includes('StrCpy $R1 "$INSTDIR"'));
  assert.ok(text.includes(`System::Call 'kernel32::SetEnvironmentVariable(t "SCRUTIFAI_SETUP_DIR", t R1)'`));
  assert.equal((text.match(/\$INSTDIR/g) || []).length, 1, 'the install folder is named once, where it is put into the register');
  assert.ok(!/cmd\.exe|\$CmdPath|%[A-Z]+%/i.test(text), 'no command prompt');
  // what electron-builder's templates promise (app-builder-lib/templates/nsis): the name of the macro, and the two
  // paths its caller sets before it
  const tpl = path.join(__dirname, '..', 'node_modules', 'app-builder-lib', 'templates', 'nsis');
  if (fs.existsSync(tpl)) {
    const one = fs.readFileSync(path.join(tpl, 'include', 'allowOnlyOneInstallerInstance.nsh'), 'utf8');
    assert.match(one, /StrCpy \$PowerShellPath "\$SYSDIR\\WindowsPowerShell\\v1\.0\\powershell\.exe"\s+!ifmacrodef customCheckAppRunning\s+!insertmacro customCheckAppRunning\s+!else/);
    assert.match(fs.readFileSync(path.join(tpl, 'installSection.nsh'), 'utf8'), /!insertmacro CHECK_APP_RUNNING[\s\S]*!insertmacro uninstallOldVersion/, 'checked before the old version is taken away');
    const un = fs.readFileSync(path.join(tpl, 'uninstaller.nsh'), 'utf8');
    assert.match(un, /Function un\.checkAppRunning\s+!insertmacro CHECK_APP_RUNNING\s+FunctionEnd/);
    assert.match(un, /MessageBox MB_OKCANCEL "\$\(areYouSureToUninstall\)" IDOK \+2\s+Quit[\s\S]*?call un\.checkAppRunning\s+SetSilent silent/, 'asked first, checked before it goes silent');
    assert.match(un, /!ifmacrodef customUnInit\s+!insertmacro customUnInit/);
  }
});

test('the uninstaller says in one sentence what stays on the PC, and says nothing when it was started with /S', () => {
  const text = code(NSH);
  const m = /!macro customUnInit([\s\S]*?)!macroend/.exec(text);
  assert.ok(m);
  const said = [...m[1].matchAll(/MessageBox [A-Z_|]+ "([^"]*)"/g)].map((x) => x[1]);
  assert.deepEqual(said, ['The programs and files of your computers (they are kept by Docker, as volumes) and the folder $PROFILE\\.scrutifai stay on this PC.']);
  assert.match(m[1], /\$\{GetOptions\} \$R0 "\/S" \$R1\s+\$\{If\} \$\{Errors\}\s+MessageBox/);
});

test('the check tells a running app from a ScrutifAI that is still stopping and from nothing running, whatever the case of the path', { skip: process.platform !== 'win32' }, async () => {
  const command = checkCommand();
  const windows = process.env.SystemRoot || process.env.windir || 'C:\\Windows';
  // the installer is a 32-bit program and gets the 32-bit PowerShell: that one first, when this PC has it
  const shells = [path.join(windows, 'SysWOW64', 'WindowsPowerShell', 'v1.0', 'powershell.exe'), path.join(windows, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')]
    .filter((f) => fs.existsSync(f));
  assert.ok(shells.length > 0, 'Windows PowerShell is on this PC');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scrutifai-installer-test-'));
  const folder = path.join(dir, 'ScrutifAI');
  const inside = path.join(folder, 'resources', 'node');
  fs.mkdirSync(inside, { recursive: true });
  fs.mkdirSync(path.join(dir, 'ScrutifAI Other'));
  // stand-ins: this Node, copied into the "install folder" as the carried Node that runs `up`, and as the app itself
  const node = path.join(inside, 'node.exe');
  const app = path.join(folder, 'ScrutifAI.exe');
  fs.copyFileSync(process.execPath, node);
  fs.copyFileSync(process.execPath, app);
  const running = [];
  const start = async (file) => {
    const child = spawn(file, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', windowsHide: true });
    running.push(child);
    await new Promise((resolve, reject) => { child.once('spawn', resolve); child.once('error', reject); });
    return child;
  };
  const end = async (child) => {
    child.kill();
    await new Promise((resolve) => { if (child.exitCode !== null || child.signalCode) resolve(); else child.once('exit', resolve); });
  };
  const check = (shell, installDir, pid = '') => spawnSync(shell, ['-NoProfile', '-NonInteractive', '-C', command],
    { env: { ...process.env, SCRUTIFAI_SETUP_DIR: installDir, SCRUTIFAI_SETUP_PID: pid, SCRUTIFAI_SETUP_EXE: 'ScrutifAI.exe' }, windowsHide: true, shell: false, timeout: 60_000 }).status;
  try {
    const [first, ...others] = shells;
    assert.equal(check(first, folder), 11, 'nothing of the folder runs: the installer goes on');
    // the app was closed (or ended by force) and the Node that stops ScrutifAI still runs
    const up = await start(node);
    for (const shell of shells) assert.equal(check(shell, folder), 13, 'another program of the folder runs, the app does not');
    assert.equal(check(first, `${folder}\\`), 13);
    assert.equal(check(first, folder.toUpperCase()), 13);
    // the installer itself does not count, should it ever run from that folder
    assert.equal(check(first, folder, String(up.pid)), 11);
    // a folder whose name only begins the same, another folder, and no folder at all
    assert.equal(check(first, path.join(dir, 'Scrutif')), 11);
    assert.equal(check(first, path.join(dir, 'ScrutifAI Other')), 11);
    assert.equal(check(first, ''), 12, 'no folder: none of the answers, so the installer looks by name');
    // Windows cannot give its list of programs: none of the answers either, and never "nothing runs" (RA-5)
    assert.ok(command.includes('Win32_Process'));
    for (const shell of shells) {
      const broken = spawnSync(shell, ['-NoProfile', '-NonInteractive', '-C', command.replace('Win32_Process', 'Win32_NoSuchClassHere')],
        { env: { ...process.env, SCRUTIFAI_SETUP_DIR: folder, SCRUTIFAI_SETUP_PID: '', SCRUTIFAI_SETUP_EXE: 'ScrutifAI.exe' }, windowsHide: true, shell: false, timeout: 60_000 }).status;
      assert.equal(broken, 12, shell);
    }
    // a folder name with signs that end a text in PowerShell changes nothing: it is never part of the command
    assert.equal(check(first, `${dir}\\x'; exit 10; '`), 11);
    // the app itself runs
    await start(app);
    for (const shell of shells) assert.equal(check(shell, folder), 10, 'the app runs');
    assert.equal(check(others[0] || first, folder.toLowerCase()), 10);
  } finally {
    for (const child of running) await end(child);
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});
