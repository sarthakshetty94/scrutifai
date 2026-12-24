// A scratch world for tests that start the real `npx.cmd` of this PC's Node, offline (round Z, RF-1):
//   <root>\node_modules\.bin\        what another user of the PC could make in C:\ (the tests plant programs here)
//   <root>\home\                      the user's home folder (USERPROFILE, APPDATA, LOCALAPPDATA point into it)
//   <root>\home\AppData\Local\npm-cache\_npx\<hash>\   npx's own cache, already holding `scrutifai` 9.9.9 with a
//                                     command shim exactly as npm 11 writes it, so nothing is downloaded
// The registry npm asks is a stand-in on 127.0.0.1 that knows the package and hands out no file. npm's own settings
// of the test run are not handed on. Nothing outside <root> is written, and no real program of the PC is run but
// cmd.exe, npx.cmd and Node.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join, win32 } from 'node:path';

export const realNpx = win32.join(win32.dirname(process.execPath), 'npx.cmd');
export const canRunNpx = process.platform === 'win32' && existsSync(realNpx);

/** A command shim as npm 11 writes it on Windows (cmd-shim): it runs `node` by name when no node.exe is beside it. */
export const shim = (rel: string) => ['@ECHO off', 'GOTO start', ':find_dp0', 'SET dp0=%~dp0', 'EXIT /b', ':start', 'SETLOCAL', 'CALL :find_dp0', '',
  'IF EXIST "%dp0%\\node.exe" (', '  SET "_prog=%dp0%\\node.exe"', ') ELSE (', '  SET "_prog=node"', '  SET PATHEXT=%PATHEXT:;.JS;=;%', ')', '',
  `endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\${rel}" %*`, ''].join('\r\n');

/** Run a shortcut the way Windows does: the target with its arguments as one line, in its start folder. */
export function runLink(target: string, args: string, cwd: string, env: NodeJS.ProcessEnv, limitMs = 120_000): Promise<{ code: number | null; out: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(target, [args], { shell: false, windowsVerbatimArguments: true, windowsHide: true, cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { out += d; });
    const timer = setTimeout(() => { child.kill(); }, limitMs);
    child.on('error', (e) => { clearTimeout(timer); reject(e); });
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, out }); });
  });
}

export interface NpxWorld {
  root: string; home: string;
  /** The folder of the package in npx's cache (its entry file is the program below). */
  pkg: string;
  /** The environment the icon is started in. */
  env: NodeJS.ProcessEnv;
  /** What the stand-in registry was asked for. */
  asked: string[];
  /** Put a program into <root>\node_modules\.bin, as another user of the PC could. */
  plant: (name: string, text: string) => string;
  close: () => void;
}

/** `program`: the text of the package's own program (an ES module), which the shim starts with Node. */
export async function npxWorld(program: string): Promise<NpxWorld> {
  const root = mkdtempSync(join(tmpdir(), 'scrutifai-npx-world-'));
  const asked: string[] = [];
  const server: Server = createServer((req, res) => {
    asked.push(req.url ?? '');
    const port = (server.address() as { port: number }).port;
    const version = { name: 'scrutifai', version: '9.9.9', bin: { scrutifai: 'x.mjs' }, dist: { tarball: `http://127.0.0.1:${port}/scrutifai/-/scrutifai-9.9.9.tgz` } };
    if (req.url === '/scrutifai') { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ name: 'scrutifai', 'dist-tags': { latest: '9.9.9' }, versions: { '9.9.9': version } })); } else { res.statusCode = 404; res.end('{}'); }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const home = join(root, 'home');
  const cache = join(home, 'AppData', 'Local', 'npm-cache');
  const kept = join(cache, '_npx', createHash('sha512').update('scrutifai@9.9.9').digest('hex').slice(0, 16));
  const pkg = join(kept, 'node_modules', 'scrutifai');
  mkdirSync(pkg, { recursive: true });
  mkdirSync(join(kept, 'node_modules', '.bin'));
  writeFileSync(join(pkg, 'package.json'), JSON.stringify({ name: 'scrutifai', version: '9.9.9', bin: { scrutifai: 'x.mjs' } }));
  writeFileSync(join(pkg, 'x.mjs'), program);
  writeFileSync(join(kept, 'node_modules', '.bin', 'scrutifai.cmd'), shim('..\\scrutifai\\x.mjs'));
  writeFileSync(join(kept, 'package.json'), JSON.stringify({ dependencies: { scrutifai: '9.9.9' }, _npx: { packages: ['scrutifai@9.9.9'] } }));
  const env: NodeJS.ProcessEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^npm_/i.test(k) && k.toUpperCase() !== 'NODE'));
  Object.assign(env, { USERPROFILE: home, HOME: home, APPDATA: join(home, 'AppData', 'Roaming'), LOCALAPPDATA: join(home, 'AppData', 'Local'),
    npm_config_cache: cache, npm_config_registry: `http://127.0.0.1:${(server.address() as { port: number }).port}/`, npm_config_fetch_retries: '0', npm_config_update_notifier: 'false' });
  const plant = (name: string, text: string) => {
    mkdirSync(join(root, 'node_modules', '.bin'), { recursive: true });
    const file = join(root, 'node_modules', '.bin', name);
    writeFileSync(file, text);
    return file;
  };
  return { root, home, pkg, env, asked, plant, close: () => { server.close(); rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } };
}
