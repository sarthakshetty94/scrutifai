// A stand-in PC for the tests of this PC's own desktop image: a Docker that keeps images in a map and records each
// build, stand-in packs in a temp folder, and an install folder with a certificate. Nothing here touches the real
// Docker or the real home folder.
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import type { RunOptions, RunResult } from '../src/env.ts';
import { ensureImage, LOCAL_IMAGE, type EnsureOptions, type ImageInstall } from '../src/image.ts';
import { BUILT_HERE } from '../src/release.ts';
import { tempCtx, type TestCtx } from './helpers.ts';
import { writeImages } from './stand-in-images.ts';

export const KEY = '-----BEGIN RSA PRIVATE KEY-----\nNOT-A-REAL-KEY\n-----END RSA PRIVATE KEY-----\n';
export const CERT = '-----BEGIN CERTIFICATE-----\nNOT-A-REAL-CERTIFICATE\n-----END CERTIFICATE-----\n';
export const ok = (stdout = ''): RunResult => ({ code: 0, stdout, stderr: '' });
export const fail = (stderr = 'failed'): RunResult => ({ code: 1, stdout: '', stderr });
export const id = (n: number) => `sha256:${String(n).padStart(64, '0')}`;

export interface Build { args: string[]; dockerfile: string; files: string[]; env?: NodeJS.ProcessEnv; signal?: AbortSignal }
/** What the stand-in Docker holds. */
export interface World {
  /** image name or id -> id */
  images: Map<string, string>;
  /** how many names an image id has (for the clean-up of a replaced image) */
  tags: Map<string, number>;
  /** image ids someone gave a name of their own */
  named: Set<string>;
  builds: Build[];
  removed: string[];
  /** What a build does: the output it gives as it runs, and how it ends. Default: it works and says nothing. */
  onBuild?: (b: Build, n: number) => { out?: string; result?: RunResult } | undefined;
  /** The downloads asked for (`docker pull`), and what one does. Default: it works and the part is there. */
  pulls?: string[];
  /** Docker is installed but not running: every call fails. */
  stopped?: boolean;
  onPull?: (ref: string) => RunResult | undefined;
}

function tree(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string) => { for (const e of readdirSync(d, { withFileTypes: true })) { if (e.isDirectory()) walk(join(d, e.name)); else out.push(relative(dir, join(d, e.name)).replace(/\\/g, '/')); } };
  walk(dir);
  return out.sort();
}

export function docker(w: World) {
  return (file: string, args: string[], o?: RunOptions): RunResult => {
    if (!/docker/.test(file)) return ok();
    if (w.stopped) return fail('error during connect: this error may indicate that the docker daemon is not running');
    if (args[0] === 'image' && args[1] === 'inspect') {
      const found = w.images.get(args[2]!);
      if (!found) return fail('No such image');
      return ok(args.includes('{{len .RepoTags}}') ? `${w.tags.get(found) ?? 1}\n` : `${found}\n`);
    }
    if (args[0] === 'image' && args[1] === 'rm') { w.removed.push(args[2]!); return ok(); }
    if (args[0] === 'pull') {
      (w.pulls ??= []).push(args[1]!);
      const r = w.onPull?.(args[1]!) ?? ok();
      if (r.code === 0) w.images.set(args[1]!, id(7));
      return r;
    }
    if (args[0] === 'tag') {
      const from = w.images.get(args[1]!);
      if (!from) return fail('No such image');
      w.images.set(args[2]!, from);
      return ok();
    }
    if (args[0] === 'build') {
      const dir = args[args.length - 1]!;
      const b: Build = { args, dockerfile: readFileSync(args[args.indexOf('-f') + 1]!, 'utf8'), files: tree(dir), env: o?.env, signal: o?.signal };
      w.builds.push(b);
      const did = w.onBuild?.(b, w.builds.length) ?? {};
      if (did.out) for (const piece of did.out.match(/[\s\S]{1,37}/g) ?? []) o?.onOutput?.(piece); // in odd pieces, as a pipe gives them
      const r = did.result ?? ok();
      if (r.code === 0) {
        const old = w.images.get(LOCAL_IMAGE);
        if (old) w.tags.set(old, w.named.has(old) ? 1 : 0);
        w.images.set(LOCAL_IMAGE, id(100 + w.builds.length));
        w.images.set(id(100 + w.builds.length), id(100 + w.builds.length));
      }
      return r;
    }
    return ok();
  };
}

export interface Pc { ctx: TestCtx; w: World; inst: ImageInstall; images: string; said: string[]; go: (o?: EnsureOptions) => ReturnType<typeof ensureImage>; done: () => void }

/** A temp PC with stand-in packs of its own (a test may change them), an install folder with a certificate, and a
 *  Docker that has the base image. */
export function pc(o: { base?: boolean; cert?: string | null; image?: string } = {}): Pc {
  const w: World = { images: new Map(), tags: new Map(), named: new Set(), builds: [], removed: [] };
  if (o.base !== false) w.images.set(BUILT_HERE.base, id(1));
  const root = mkdtempSync(join(tmpdir(), 'scrutifai-cli-image-'));
  const images = writeImages(root);
  const ctx = tempCtx({ onPath: ['docker'], env: { SCRUTIFAI_IMAGES_DIR: images, SCRUTIFAI_REGISTRY: 'none' }, run: docker(w) }); // none: whatever this copy was published as
  const dir = join(ctx.home, '.scrutifai', 'local');
  mkdirSync(join(dir, 'certs'), { recursive: true });
  writeFileSync(join(dir, 'certs', 'mitmproxy-ca.pem'), KEY + CERT);
  if (o.cert !== null) writeFileSync(join(dir, 'certs', 'mitmproxy-ca-cert.pem'), o.cert ?? CERT);
  // the settings file of an install, as `scrutifai up` writes it: the commands find the install by it
  writeFileSync(join(dir, '.env'), `SCRUTIFAI_PROJECT=scrutifai-local\nSCRUTIFAI_DESKTOP_IMAGE=${o.image ?? LOCAL_IMAGE}\nSCRUTIFAI_LOCAL_TOKEN=${'t'.repeat(64)}\n`);
  const inst: ImageInstall = { dir, env: {} };
  const said: string[] = [];
  return { ctx, w, inst, images, said,
    go: (opts = {}) => ensureImage(ctx, ctx.which('docker')!, inst, { say: (l) => said.push(l), ...opts }),
    done: () => { ctx.cleanup(); rmSync(root, { recursive: true, force: true }); } };
}
