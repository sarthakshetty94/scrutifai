// Where the app's files are and how the command-line tool is started (src/setup.js), and the fixed settings of
// the window and the package.
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { setup, envGet, DEV_ONLY, KEY_NAME } = require('../src/setup.js');

const RES = 'C:\\Users\\me\\AppData\\Local\\Programs\\ScrutifAI\\resources';
const HOME = 'C:\\Users\\me';
const APP = 'C:\\src\\desktop';
const packagedWith = (env) => setup({ packaged: true, resourcesPath: RES, appDir: APP, home: HOME, env });
const devWith = (env) => setup({ packaged: false, resourcesPath: 'C:\\x\\electron\\resources', appDir: APP, home: HOME, env });

test('a packaged app starts its own node.exe with the tool it carries, and the carried Node is first on PATH', () => {
  const s = packagedWith({ Path: 'C:\\Windows\\System32;C:\\Program Files\\Docker\\Docker\\resources\\bin', USERPROFILE: HOME });
  assert.equal(s.node, `${RES}\\node\\node.exe`);
  assert.equal(s.entry, `${RES}\\cli\\dist\\index.js`);
  assert.deepEqual(s.upArgs, [`${RES}\\cli\\dist\\index.js`, 'up', '--host-app']);
  assert.deepEqual(s.openArgs, [`${RES}\\cli\\dist\\index.js`, 'open', '--host-app']);
  // what the button Install Docker Desktop runs
  assert.deepEqual(s.installDockerArgs, [`${RES}\\cli\\dist\\index.js`, 'install-docker', '--host-app']);
  assert.equal(s.icon, `${RES}\\cli\\assets\\scrutifai.ico`);
  assert.equal(s.logFile, `${HOME}\\.scrutifai\\local\\app.log`);
  assert.equal(s.cwd, HOME);
  assert.equal(s.userData, null);
  const paths = Object.keys(s.childEnv).filter((k) => k.toUpperCase() === 'PATH');
  assert.equal(paths.length, 1, 'one PATH, whatever the case it was written in');
  assert.equal(s.childEnv[paths[0]], `${RES}\\node;C:\\Windows\\System32;C:\\Program Files\\Docker\\Docker\\resources\\bin`);
  assert.equal(s.childEnv.USERPROFILE, HOME);
});

test('a packaged app reads none of the developer settings: it is always the one install of this PC', () => {
  const env = {
    PATH: 'C:\\Windows\\System32', SCRUTIFAI_APP_HOME: 'C:\\scratch\\home', SCRUTIFAI_APP_PORT: '8655', SCRUTIFAI_APP_CERTS: 'C:\\certs',
    SCRUTIFAI_LOCAL_PROJECT: 'scrutifai-other', SCRUTIFAI_IMAGES_DIR: 'C:\\other\\images', SCRUTIFAI_APP_SHOT: 'C:\\x\\shot.png', SCRUTIFAI_APP_SHOTS: 'C:\\x', SCRUTIFAI_APP_QUIT_AFTER_SHOT: '1',
    ELECTRON_RUN_AS_NODE: '1',
  };
  const s = packagedWith(env);
  assert.equal(s.dev, false);
  assert.deepEqual(s.upArgs, [`${RES}\\cli\\dist\\index.js`, 'up', '--host-app']);
  assert.equal(s.home, HOME);
  assert.equal(s.userData, null);
  assert.equal(s.shot, null);
  assert.equal(s.shots, null);
  assert.equal(s.quitAfterShot, 0);
  assert.deepEqual(s.devFolders, []);
  // SCRUTIFAI_IMAGES_DIR: the tool would take its list of programs from that folder, not from the one the app carries
  for (const name of [...DEV_ONLY, 'SCRUTIFAI_LOCAL_PROJECT', 'SCRUTIFAI_IMAGES_DIR', 'ELECTRON_RUN_AS_NODE']) assert.equal(envGet(s.childEnv, name), undefined, name);
  assert.equal(envGet(s.childEnv, 'USERPROFILE'), undefined, 'the home folder is not changed');
});

test('a packaged app passes on no switch of the tool or of Node: NODE_OPTIONS and every SCRUTIFAI_ name are taken out', () => {
  const env = {
    Path: 'C:\\Windows\\System32', USERPROFILE: HOME, APPDATA: `${HOME}\\AppData\\Roaming`, HTTPS_PROXY: 'http://proxy:8080',
    NODE_OPTIONS: '--require C:\\tools\\hook.js', node_options: '--inspect', NODE_EXTRA_CA_CERTS: 'C:\\certs\\company.pem',
    SCRUTIFAI_FAKE_HARNESS: '1', SCRUTIFAI_API: 'https://example.com', SCRUTIFAI_WEB: 'https://example.com', SCRUTIFAI_PLACE: 'cloud',
    SCRUTIFAI_REGISTRY: 'registry.example.com', SCRUTIFAI_LOCAL_TOKEN: 'a-token', scrutifai_images_dir: 'C:\\other', Scrutifai_New_Switch: 'x',
    SCRUTIFAI_HOST_APP_KEY: 'planted-by-another-program-000',
  };
  const s = setup({ packaged: true, resourcesPath: RES, appDir: APP, home: HOME, env, key: 'the-apps-own-value-0123456789' });
  const names = Object.keys(s.childEnv);
  assert.deepEqual(names.filter((k) => /^scrutifai_/i.test(k)), [KEY_NAME], 'only what the app itself sets');
  assert.equal(s.childEnv[KEY_NAME], 'the-apps-own-value-0123456789');
  assert.equal(s.key, 'the-apps-own-value-0123456789');
  assert.deepEqual(names.filter((k) => /^node_options$/i.test(k)), []);
  // the rest of the user's environment is the tool's as before: Docker, npm and a company proxy need it
  for (const name of ['USERPROFILE', 'APPDATA', 'HTTPS_PROXY', 'NODE_EXTRA_CA_CERTS']) assert.equal(s.childEnv[name], env[name], name);
  assert.ok(envGet(s.childEnv, 'PATH').endsWith('C:\\Windows\\System32'));
  assert.deepEqual(env.NODE_OPTIONS, '--require C:\\tools\\hook.js', 'the app\'s own environment is not changed');
  // without a value of its own the app sets none, and a planted one is still taken out
  const none = setup({ packaged: true, resourcesPath: RES, appDir: APP, home: HOME, env });
  assert.deepEqual(Object.keys(none.childEnv).filter((k) => /^scrutifai_/i.test(k)), []);
  assert.equal(none.key, null);
});

test('in development the shared value is the app\'s own too, and the developer\'s other settings of the tool stay', () => {
  const s = setup({ packaged: false, resourcesPath: 'C:\\x', appDir: APP, home: HOME, key: 'the-apps-own-value-0123456789',
    env: { PATH: 'C:\\Windows\\System32', SCRUTIFAI_LOCAL_PROJECT: 'scrutifai-t8', SCRUTIFAI_IMAGES_DIR: 'C:\\standin', scrutifai_host_app_key: 'planted' } });
  assert.deepEqual(Object.keys(s.childEnv).filter((k) => /^scrutifai_host_app_key$/i.test(k)), [KEY_NAME]);
  assert.equal(s.childEnv[KEY_NAME], 'the-apps-own-value-0123456789');
  assert.equal(s.childEnv.SCRUTIFAI_LOCAL_PROJECT, 'scrutifai-t8');
  assert.equal(s.childEnv.SCRUTIFAI_IMAGES_DIR, 'C:\\standin');
});

test('the shared value is made new at every start of the app, from random bytes, and no line of the app writes it anywhere', () => {
  const main = fs.readFileSync(path.join(__dirname, '..', 'src', 'main.js'), 'utf8');
  assert.match(main, /key: crypto\.randomBytes\(32\)\.toString\('hex'\)/);
  for (const l of main.split(/\r?\n/)) {
    if (/log\.write|\.send\(|writeFileSync|process\.std(out|err)/.test(l)) assert.ok(!/\bkey\b|childEnv/i.test(l.replace(/keyAction/g, '')), l.trim());
  }
  assert.equal((main.match(/cfg\.key/g) || []).length, 2, 'used for the two commands the app starts, and nowhere else');
});

test('in development the environment may name a second install: its home, port, project and certificate folder', () => {
  const s = devWith({
    Path: 'C:\\Windows\\System32', USERPROFILE: HOME, APPDATA: `${HOME}\\AppData\\Roaming`, SCRUTIFAI_APP_HOME: 'C:\\scratch\\home',
    SCRUTIFAI_APP_PORT: '8655', SCRUTIFAI_APP_CERTS: 'C:\\certs', SCRUTIFAI_LOCAL_PROJECT: 'scrutifai-t8', SCRUTIFAI_APP_SHOT: 'C:\\x\\shot.png',
    SCRUTIFAI_APP_SHOTS: 'C:\\x', SCRUTIFAI_APP_QUIT_AFTER_SHOT: '20',
  });
  assert.equal(s.dev, true);
  assert.equal(s.node, `${APP}\\resources\\node\\node.exe`);
  assert.deepEqual(s.upArgs, [`${APP}\\resources\\cli\\dist\\index.js`, 'up', '--host-app', '--port', '8655', '--certs', 'C:\\certs']);
  assert.equal(s.home, 'C:\\scratch\\home');
  assert.equal(s.cwd, 'C:\\scratch\\home');
  assert.equal(s.logFile, 'C:\\scratch\\home\\.scrutifai\\local\\app.log');
  assert.equal(s.userData, 'C:\\scratch\\home\\AppData\\Roaming\\ScrutifAI');
  assert.equal(s.childEnv.USERPROFILE, 'C:\\scratch\\home');
  assert.equal(s.childEnv.HOME, 'C:\\scratch\\home');
  assert.equal(s.childEnv.APPDATA, 'C:\\scratch\\home\\AppData\\Roaming');
  assert.equal(s.childEnv.LOCALAPPDATA, 'C:\\scratch\\home\\AppData\\Local');
  assert.equal(s.childEnv.SCRUTIFAI_LOCAL_PROJECT, 'scrutifai-t8');
  assert.equal(s.shot, 'C:\\x\\shot.png');
  assert.equal(s.shots, 'C:\\x');
  assert.equal(s.quitAfterShot, 20);
  // the app's own settings are not the tool's
  for (const name of DEV_ONLY) assert.equal(envGet(s.childEnv, name), undefined, name);
  assert.ok(s.devFolders.includes('C:\\scratch\\home\\AppData\\Local'));
});

test('in development without those settings it is the same start as a packaged app, from the resources folder beside the source', () => {
  const s = devWith({ PATH: 'C:\\Windows\\System32' });
  assert.deepEqual(s.upArgs, [`${APP}\\resources\\cli\\dist\\index.js`, 'up', '--host-app']);
  assert.equal(s.home, HOME);
  assert.equal(s.userData, null);
  // no PATH at all: the carried Node is still on it
  assert.equal(devWith({}).childEnv.PATH, `${APP}\\resources\\node`);
});

test('a developer setting that is wrong stops the start with a plain reason', () => {
  assert.throws(() => devWith({ SCRUTIFAI_APP_PORT: '0' }), /SCRUTIFAI_APP_PORT/);
  assert.throws(() => devWith({ SCRUTIFAI_APP_PORT: '70000' }), /SCRUTIFAI_APP_PORT/);
  assert.throws(() => devWith({ SCRUTIFAI_APP_PORT: '8655 --certs x' }), /SCRUTIFAI_APP_PORT/);
  assert.throws(() => devWith({ SCRUTIFAI_APP_HOME: 'relative\\home' }), /SCRUTIFAI_APP_HOME/);
  assert.throws(() => devWith({ SCRUTIFAI_APP_CERTS: 'certs' }), /SCRUTIFAI_APP_CERTS/);
  assert.throws(() => devWith({ SCRUTIFAI_APP_SHOT: 'C:\\x\\shot.exe' }), /SCRUTIFAI_APP_SHOT/);
  assert.throws(() => devWith({ SCRUTIFAI_APP_SHOTS: 'pictures' }), /SCRUTIFAI_APP_SHOTS/);
  assert.throws(() => devWith({ SCRUTIFAI_APP_QUIT_AFTER_SHOT: 'yes' }), /SCRUTIFAI_APP_QUIT_AFTER_SHOT/);
});

test('the window settings: ScrutifAI\'s pages get no preload, both pages are isolated and sandboxed', () => {
  const main = fs.readFileSync(path.join(__dirname, '..', 'src', 'main.js'), 'utf8');
  const view = /new WebContentsView\(\{([\s\S]*?)\}\);/.exec(main);
  assert.ok(view, 'the view of ScrutifAI\'s pages');
  assert.ok(!/preload/.test(view[1]), 'no preload for ScrutifAI\'s pages');
  for (const setting of ['contextIsolation: true', 'nodeIntegration: false', 'sandbox: true', 'partition: APP_PARTITION']) assert.ok(view[1].includes(setting), setting);
  assert.match(main, /const APP_PARTITION = 'persist:[a-z]+'/, 'a persistent session of its own');
  const start = /new BrowserWindow\(\{([\s\S]*?)\}\);/.exec(main);
  for (const setting of ['contextIsolation: true', 'nodeIntegration: false', 'sandbox: true']) assert.ok(start[1].includes(setting), setting);
  assert.equal((main.match(/new (BrowserWindow|WebContentsView)\(/g) || []).length, 2, 'one window and one view, no others');
  assert.ok(main.includes('requestSingleInstanceLock'));
  // Quit is never asked for from inside the window's 'close' or the app's 'before-quit': Electron drops a quit that
  // is asked for while it handles an event that was just prevented (seen live: the window stayed after "closing")
  assert.equal((main.match(/setImmediate\(\(\) => dispatch\(\{ type: 'quit' \}\)\)/g) || []).length, 2);
  for (const handler of [/win\.on\('close', \(event\) => \{([\s\S]*?)\n    \}\);/, /app\.on\('before-quit', \(event\) => \{([\s\S]*?)\n  \}\);/]) {
    const body = handler.exec(main);
    assert.ok(body, String(handler));
    assert.ok(!/(?<!=> )dispatch\(\{ type: 'quit' \}\)/.test(body[1]), 'no quit straight from the handler');
  }
  // the start screen loads nothing from outside
  const html = fs.readFileSync(path.join(__dirname, '..', 'src', 'start', 'start.html'), 'utf8');
  assert.ok(html.includes("default-src 'none'"));
  assert.ok(!/https?:\/\//.test(html), 'no address in the start screen');
});

test('the package: exact versions, the app id and name, a per-user installer, the licence field as cli/ has it', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
  for (const [name, version] of Object.entries(pkg.devDependencies)) assert.match(version, /^\d+\.\d+\.\d+$/, `${name} has an exact version`);
  assert.equal(pkg.dependencies, undefined);
  assert.equal(pkg.build.appId, 'com.scrutifai.desktop');
  assert.equal(pkg.build.productName, 'ScrutifAI');
  assert.equal(pkg.build.nsis.perMachine, false);
  // the installer never ends a running ScrutifAI by force: it asks the user to quit it first (build/installer.nsh)
  assert.equal(pkg.build.nsis.include, 'build/installer.nsh');
  const nsh = fs.readFileSync(path.join(__dirname, '..', 'build', 'installer.nsh'), 'utf8');
  assert.match(nsh, /!macro customCheckAppRunning/);
  assert.ok(nsh.includes('ScrutifAI is running. Quit it from its icon by the clock first, then start this again.'));
  assert.ok(!/Stop-Process|taskkill|nsProcess::Kill|KILL_PROCESS/i.test(nsh.replace(/^\s*[;#].*$/gm, '')), 'it ends no process');
  // the switches of Electron that let another program run code as this app are off (R8-5)
  assert.deepEqual(pkg.build.electronFuses, {
    runAsNode: false, enableNodeOptionsEnvironmentVariable: false, enableNodeCliInspectArguments: false,
    onlyLoadAppFromAsar: true, enableEmbeddedAsarIntegrityValidation: true, enableCookieEncryption: true,
  });
  assert.equal(pkg.build.asar, undefined, 'the app is packed as app.asar (the default), which two of the switches need');
  assert.equal(pkg.build.win.icon, '../cli/assets/scrutifai.ico');
  const cli = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'cli', 'package.json'), 'utf8'));
  assert.equal(pkg.license, cli.license, 'the licence field as cli/ has it');
});
