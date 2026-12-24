// Where the app's own files are, and how it starts the command-line tool. No Electron here: test/setup.test.js
// runs it with plain Node.
//
// The app does not run the command-line tool inside Electron. It carries a real node.exe with npm beside it, and
// the built command-line tool, as resources:
//   <resources>/node/node.exe, npm.cmd, node_modules/npm/
//   <resources>/cli/dist/index.js, package.json, prompts/, integrations/, compose/, assets/, images/
// and starts `node.exe <cli>/dist/index.js up --host-app` with the carried Node's folder first on PATH (the tool
// finds `npm` there when it installs an agent). scripts/prepare-resources.mjs fills that folder.
//
// The tool gets the user's environment (Docker, npm and a company proxy need it), with two kinds of names taken
// out in a packaged app: NODE_OPTIONS, which would make the carried Node load a file or open a debugger port, and
// every name that starts with SCRUTIFAI_, which are the tool's own switches for developers and tests (another
// server, a stand-in agent, another list of programs, another registry). The app then sets the one name it needs
// itself: SCRUTIFAI_HOST_APP_KEY, the shared value of this start (src/lines.js).
//
// For development and proof only, never in a packaged app, the environment may name a second install beside a
// real one:
//   SCRUTIFAI_APP_HOME=<folder>     the home folder of that install (and of the app's own data)
//   SCRUTIFAI_APP_PORT=<n>          its port (`up --port`)
//   SCRUTIFAI_APP_CERTS=<folder>    the folder with the proxy certificate files (`up --certs`)
//   SCRUTIFAI_LOCAL_PROJECT=<name>  its Docker project (the command-line tool reads this itself)
//   SCRUTIFAI_APP_SHOT=<file>       save a picture of the window after the app's page loads
//   SCRUTIFAI_APP_SHOTS=<folder>    save a picture of the start screen at each change (starting.png, failed.png, stopping.png)
//   SCRUTIFAI_APP_QUIT_AFTER_SHOT=<seconds>  that long after the picture of the app's page (or of a failed start),
//                                   quit as Quit does
'use strict';

const path = require('node:path');

const KEY_NAME = 'SCRUTIFAI_HOST_APP_KEY';
const DEV_ONLY = ['SCRUTIFAI_APP_HOME', 'SCRUTIFAI_APP_PORT', 'SCRUTIFAI_APP_CERTS', 'SCRUTIFAI_APP_SHOT', 'SCRUTIFAI_APP_SHOTS',
  'SCRUTIFAI_APP_QUIT_AFTER_SHOT'];

/** Read a value of the environment whatever the case of its name (Windows names have no case). */
function envGet(env, name) {
  const key = Object.keys(env).find((k) => k.toUpperCase() === name.toUpperCase());
  return key === undefined ? undefined : env[key];
}

/** Set a value in a copy of the environment, replacing the name in whatever case it was written. */
function envSet(env, name, value) {
  for (const k of Object.keys(env)) if (k.toUpperCase() === name.toUpperCase()) delete env[k];
  if (value !== undefined) env[name] = value;
}

const isFullPath = (v) => typeof v === 'string' && v.length > 0 && v.length < 1000 && path.isAbsolute(v) && !/[\r\n"]/.test(v);

/** Everything main.js needs to know before it starts.
 *  `packaged`: app.isPackaged. `resourcesPath`: process.resourcesPath. `appDir`: the folder of package.json.
 *  `home`: the user's home folder. `env`: the app's environment. `key`: the shared value of this start, which the
 *  tool gives back in its event line (random, made by main.js, written nowhere). */
function setup({ packaged, resourcesPath, appDir, home, env, key }) {
  const dev = !packaged;
  const resources = packaged ? resourcesPath : path.join(appDir, 'resources');
  const nodeDir = path.join(resources, 'node');
  const node = path.join(nodeDir, 'node.exe');
  const cliDir = path.join(resources, 'cli');
  const entry = path.join(cliDir, 'dist', 'index.js');

  let userData = null;
  const upArgs = [entry, 'up', '--host-app'];
  const childEnv = { ...env };
  for (const name of DEV_ONLY) envSet(childEnv, name, undefined);
  // Electron's own switches are not for the tool
  for (const k of Object.keys(childEnv)) if (/^ELECTRON_/i.test(k)) delete childEnv[k];

  let shot = null;
  let shots = null;
  let quitAfterShot = 0; // seconds, 0: do not quit
  if (dev) {
    const devHome = envGet(env, 'SCRUTIFAI_APP_HOME');
    if (devHome !== undefined) {
      if (!isFullPath(devHome)) throw new Error('SCRUTIFAI_APP_HOME must be the full path of a folder');
      home = devHome;
      userData = path.join(home, 'AppData', 'Roaming', 'ScrutifAI');
      envSet(childEnv, 'USERPROFILE', home);
      envSet(childEnv, 'HOME', home);
      envSet(childEnv, 'APPDATA', path.join(home, 'AppData', 'Roaming'));
      envSet(childEnv, 'LOCALAPPDATA', path.join(home, 'AppData', 'Local'));
    }
    const port = envGet(env, 'SCRUTIFAI_APP_PORT');
    if (port !== undefined) {
      if (!/^[1-9][0-9]{0,4}$/.test(port) || Number(port) > 65535) throw new Error('SCRUTIFAI_APP_PORT must be a number from 1 to 65535');
      upArgs.push('--port', port);
    }
    const certs = envGet(env, 'SCRUTIFAI_APP_CERTS');
    if (certs !== undefined) {
      if (!isFullPath(certs)) throw new Error('SCRUTIFAI_APP_CERTS must be the full path of a folder');
      upArgs.push('--certs', certs);
    }
    const shotFile = envGet(env, 'SCRUTIFAI_APP_SHOT');
    if (shotFile !== undefined) {
      if (!isFullPath(shotFile) || !/\.png$/i.test(shotFile)) throw new Error('SCRUTIFAI_APP_SHOT must be the full path of a .png file');
      shot = shotFile;
    }
    const shotsDir = envGet(env, 'SCRUTIFAI_APP_SHOTS');
    if (shotsDir !== undefined) {
      if (!isFullPath(shotsDir)) throw new Error('SCRUTIFAI_APP_SHOTS must be the full path of a folder');
      shots = shotsDir;
    }
    const quit = envGet(env, 'SCRUTIFAI_APP_QUIT_AFTER_SHOT');
    if (quit !== undefined) {
      if (!/^[1-9][0-9]{0,2}$/.test(quit)) throw new Error('SCRUTIFAI_APP_QUIT_AFTER_SHOT must be a number of seconds from 1 to 999');
      quitAfterShot = Number(quit);
    }
  } else {
    // A packaged app is always the one install of this PC, with the list of programs it carries itself, the real
    // agents and this PC's own server: none of the tool's switches reaches it, whatever the user's environment holds.
    for (const k of Object.keys(childEnv)) if (/^SCRUTIFAI_/i.test(k) || /^NODE_OPTIONS$/i.test(k)) delete childEnv[k];
  }
  // what the app itself sets, in place of anything of that name that was there
  envSet(childEnv, KEY_NAME, typeof key === 'string' && key ? key : undefined);

  // The carried Node first: the tool starts `npm` from there, and its agents find `node`.
  const before = envGet(childEnv, 'PATH');
  envSet(childEnv, 'PATH', before ? `${nodeDir}${path.delimiter}${before}` : nodeDir);

  return {
    dev,
    home,
    userData,
    node,
    nodeDir,
    entry,
    icon: path.join(cliDir, 'assets', 'scrutifai.ico'),
    logFile: path.join(home, '.scrutifai', 'local', 'app.log'),
    cwd: home,
    upArgs,
    openArgs: [entry, 'open', '--host-app'],
    installDockerArgs: [entry, 'install-docker', '--host-app'],
    childEnv,
    key: typeof key === 'string' && key ? key : null,
    devFolders: userData ? [home, path.join(home, 'AppData', 'Roaming'), path.join(home, 'AppData', 'Local'), userData] : [],
    shot,
    shots,
    quitAfterShot,
  };
}

module.exports = { setup, envGet, envSet, DEV_ONLY, KEY_NAME };
