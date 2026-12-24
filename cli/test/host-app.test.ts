// `scrutifai up --host-app` as a real child process, as the ScrutifAI desktop app starts it: with pipes for its
// input and output and no console. The other --host-app tests (local.test.ts) call the code directly. This one is
// for what only a real process shows: what happens when the app that started it is gone.
// It is a first start, as the app's first start is: no certificate and no desktop image of this PC yet, no choice of
// programs, and nobody at a terminal to ask.
// It uses a stand-in docker program, stand-in program packs and a stand-in app server. Nothing here touches this
// PC's Docker or the real ~/.scrutifai.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeImages } from './stand-in-images.ts';

const ENTRY = fileURLToPath(new URL('../src/index.ts', import.meta.url));

// A docker that has every part of ScrutifAI and the base image, but not yet this PC's own desktop image. It makes
// the two certificate files when the certificate script is run (as the proxy image does), "builds" the desktop image
// with the output of a real build's last step, and writes down what it was asked.
const FAKE_DOCKER = `
const fs = require('node:fs');
const path = require('node:path');
const args = process.argv.slice(2);
fs.appendFileSync(path.join(__dirname, 'calls.log'), args.join(' ') + '\\n');
const built = path.join(__dirname, 'local-image-built');
if (args[0] === 'info') process.stdout.write(String(16 * 2 ** 30) + ' 28.0.0\\n');
else if (args[0] === 'volume' && args[1] === 'inspect') process.exitCode = 1; // no database from before
else if (args[0] === 'image' && args[1] === 'inspect') {
  if (args[2] === 'scrutifai-desktop:local' && !fs.existsSync(built)) { process.stderr.write('Error response from daemon: No such image\\n'); process.exitCode = 1; }
  else process.stdout.write(args.includes('{{len .RepoTags}}') ? '1\\n' : 'sha256:' + (args[2] === 'scrutifai-desktop:local' ? '2' : '1').repeat(64) + '\\n');
} else if (args[0] === 'run') {
  const mount = args[args.indexOf('-v') + 1];
  const dir = mount.slice(0, mount.lastIndexOf(':/out'));
  const cert = '-----BEGIN CERTIFICATE-----\\nNOT-A-REAL-CERTIFICATE\\n-----END CERTIFICATE-----\\n';
  fs.writeFileSync(path.join(dir, 'mitmproxy-ca-cert.pem'), cert);
  fs.writeFileSync(path.join(dir, 'mitmproxy-ca.pem'), '-----BEGIN RSA PRIVATE KEY-----\\nNOT-A-REAL-KEY\\n-----END RSA PRIVATE KEY-----\\n' + cert);
  process.stdout.write('made\\n');
} else if (args[0] === 'build') {
  fs.copyFileSync(args[args.indexOf('-f') + 1], path.join(__dirname, 'Dockerfile.built'));
  process.stderr.write('#7 [stage-0 4/4] RUN --mount=type=bind,source=packs/finish.sh,target=/packs/finish.sh bash /packs/finish.sh\\n#7 DONE 0.4s\\n');
  fs.writeFileSync(built, '');
} else if (args[0] === 'ps') { const named = args.find((a) => a.startsWith('name=')); if (named) process.stdout.write(named.slice(5) + '\\n'); }
`;

/** A temp folder with a home, a `docker` on its own PATH folder and a folder of stand-in program packs. */
function scratch() {
  const root = mkdtempSync(join(tmpdir(), 'scrutifai-host-app-test-'));
  const bin = join(root, 'bin');
  const home = join(root, 'home');
  for (const d of [bin, home]) mkdirSync(d, { recursive: true });
  const images = writeImages(root);
  writeFileSync(join(bin, 'fake-docker.js'), FAKE_DOCKER);
  if (process.platform === 'win32') {
    // the shape of an npm shim: the command starts the JavaScript file with this Node and no shell (env.ts shimTarget)
    writeFileSync(join(bin, 'docker.cmd'), '@ECHO OFF\r\n"%~dp0\\node.exe" "%~dp0\\fake-docker.js" %*\r\n');
  } else {
    writeFileSync(join(bin, 'docker'), `#!/bin/sh\nexec "${process.execPath}" "${join(bin, 'fake-docker.js')}" "$@"\n`);
    chmodSync(join(bin, 'docker'), 0o755);
  }
  const calls = () => (existsSync(join(bin, 'calls.log')) ? readFileSync(join(bin, 'calls.log'), 'utf8').split('\n').filter(Boolean) : []);
  return { root, bin, home, images, calls, cleanup: () => rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }) };
}

test('up --host-app as a real child, at a first start: it sets this PC up with the basic programs, and when the app that started it is gone (every pipe broken) it still stops what it started', async () => {
  const s = scratch();
  const app = createServer((req, res) => {
    if (req.url === '/health') { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"ok":true}'); return; }
    res.writeHead(404, { 'content-type': 'application/json' });
    res.end('{"detail":"Not Found"}');
  });
  await new Promise<void>((r) => app.listen(0, '127.0.0.1', r));
  const port = (app.address() as AddressInfo).port;
  const env: NodeJS.ProcessEnv = { ...process.env, USERPROFILE: s.home, HOME: s.home, APPDATA: join(s.home, 'AppData', 'Roaming'),
    LOCALAPPDATA: join(s.home, 'AppData', 'Local'), PATH: `${s.bin}${delimiter}${dirname(process.execPath)}`, SCRUTIFAI_NO_BROWSER: '1',
    // the parts are on this PC (the stand-in docker has them): nothing is downloaded, whatever the release file names
    SCRUTIFAI_REGISTRY: 'none' };
  for (const k of Object.keys(env)) if (/^SCRUTIFAI_IMAGES_DIR$/i.test(k)) delete env[k];
  env.SCRUTIFAI_IMAGES_DIR = s.images;
  delete env.Path;
  for (const k of Object.keys(env)) if (/^SCRUTIFAI_(LOCAL_PROJECT|API|WEB|PLACE)$/i.test(k)) delete env[k];
  // as the app starts it, but for the port: no --certs and no --apps
  const child = spawn(process.execPath, [ENTRY, 'up', '--host-app', '--port', String(port)],
    { env, cwd: s.home, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  try {
    const ended = new Promise<number | null>((resolve) => child.on('exit', (code) => resolve(code)));
    // wait for the line with the link, as the app does
    let out = '';
    let err = '';
    child.stderr.setEncoding('utf8').on('data', (d) => { err += d; });
    await new Promise<void>((resolve, reject) => {
      const late = setTimeout(() => reject(new Error(`no link came. It said:\n${out.replace(/code=\S+/g, 'code=...')}\n${err}`)), 60_000);
      child.stdout.setEncoding('utf8').on('data', (d) => {
        out += d;
        if (/^\{"event":"open","url":"http:\/\/127\.0\.0\.1:\d+\/auth\/local\?code=[^"]+"\}$/m.test(out)) { clearTimeout(late); resolve(); }
      });
      child.on('exit', () => { clearTimeout(late); reject(new Error(`it ended before the link came. It said:\n${out}\n${err}`)); });
    });
    const upAt = s.calls().findIndex((c) => / up -d$/.test(c));
    assert.ok(upAt >= 0, s.calls().join('\n'));
    // the first start: this PC's own certificate, then its own desktop image with the basic programs, then the start
    const local = join(s.home, '.scrutifai', 'local');
    const said = out.slice(0, out.indexOf('{"event":')).split(/\r?\n/).filter(Boolean);
    assert.deepEqual(said, [
      'Making a certificate for this PC. Your computers need it to reach the internet.',
      'Your computers get the basic programs for now. To add more, open Programs in ScrutifAI.',
      'Setting up your computers. This is done once and takes a few minutes.',
      'Finishing up.',
      'Your computers have the basic programs.',
      'Starting ScrutifAI on this PC...',
      'ScrutifAI is running on this PC.',
    ]);
    const before = s.calls().slice(0, upAt);
    const certAt = before.findIndex((c) => c.startsWith('run --rm ') && c.includes(' --network none ') && c.includes(`${join(local, 'certs')}:/out`));
    const buildAt = before.findIndex((c) => c.startsWith('build --progress=plain -t scrutifai-desktop:local -f '));
    assert.ok(certAt >= 0 && buildAt > certAt, before.join('\n'));
    assert.equal(before.filter((c) => c.startsWith('build ')).length, 1);
    assert.doesNotMatch(readFileSync(join(s.bin, 'Dockerfile.built'), 'utf8'), /install\.sh/, 'Basic: no program pack is installed');
    assert.equal(JSON.parse(readFileSync(join(local, 'apps.json'), 'utf8')).choice, 'basic');
    assert.ok(existsSync(join(local, 'certs', 'mitmproxy-ca.pem')) && existsSync(join(local, 'certs', 'mitmproxy-ca-cert.pem')));
    assert.ok(existsSync(join(s.home, '.scrutifai', 'local', 'up.pid')));
    // the app is gone: nobody reads its output any more, and its input closes
    child.stdout.destroy();
    child.stderr.destroy();
    child.stdin.destroy();
    assert.equal(await ended, 0, 'it ends well');
    const calls = s.calls();
    assert.ok(calls.slice(upAt + 1).some((c) => /^compose .* down$/.test(c)), `the services were stopped:\n${calls.join('\n')}`);
    assert.ok(!existsSync(join(s.home, '.scrutifai', 'local', 'up.pid')), 'its lock file is gone');
  } finally {
    child.kill();
    await new Promise<void>((r) => { app.closeAllConnections(); app.close(() => r()); });
    s.cleanup();
  }
});
