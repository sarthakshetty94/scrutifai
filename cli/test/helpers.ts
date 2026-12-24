// Test helpers: a temp home folder and a Ctx that never touches this PC's real tool configs or runs real commands.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { PINS, type PinnedTool } from '../src/agents/pins.ts';
import { markInstalled } from '../src/agents/store.ts';
import type { Ctx, RunResult } from '../src/env.ts';

export interface TestCtx extends Ctx {
  lines: string[];
  ran: { file: string; args: string[] }[];
  /** The folder each program in `ran` was started in (undefined: the folder ScrutifAI itself was started in). */
  ranIn: (string | undefined)[];
  opened: string[];
  /** The addresses opened in ScrutifAI's own window (only with `appWindow`). No test starts a real window. */
  windows: string[];
  cleanup: () => void;
}

/** Remove a test's scratch folder. On Windows a program the test just ended can hold the folder for a moment more
 *  (EPERM or EBUSY), and Node's own retry option does not wait there, so this waits itself: up to 10 seconds. */
export function removeScratch(root: string): void {
  for (let n = 0; ; n++) {
    try { rmSync(root, { recursive: true, force: true }); return; } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (n >= 40 || (code !== 'EPERM' && code !== 'EBUSY' && code !== 'ENOTEMPTY')) throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 250);
    }
  }
}

export function tempCtx(opts: { onPath?: string[]; platform?: NodeJS.Platform; env?: Record<string, string>;
  /** The home folder's own name (a name with other letters or signs in it). */
  homeName?: string;
  /** This PC has a program for ScrutifAI's own window: `openApp` takes the address. Without it, as on a PC with no
   *  such program, `openApp` hands the address to `openUrl`. */
  appWindow?: boolean;
  run?: (file: string, args: string[], o?: { timeoutMs?: number }) => RunResult | Promise<RunResult> } = {}): TestCtx {
  const root = mkdtempSync(join(tmpdir(), 'scrutifai-cli-test-'));
  const home = join(root, opts.homeName ?? 'home');
  const appData = join(root, 'appdata');
  const cwd = join(root, 'work');
  const lines: string[] = [];
  const ran: { file: string; args: string[] }[] = [];
  const ranIn: (string | undefined)[] = [];
  const opened: string[] = [];
  const windows: string[] = [];
  const onPath = new Set(opts.onPath ?? []);
  const ctx: TestCtx = {
    home, appData, cwd,
    platform: opts.platform ?? 'win32',
    env: { ...(opts.env ?? {}) },
    out: (l: string) => { lines.push(l); },
    which: (cmd: string) => (onPath.has(cmd) ? join(root, 'bin', cmd + '.exe') : null),
    run: async (file: string, args: string[], o?: { timeoutMs?: number; cwd?: string }) => {
      ran.push({ file, args });
      ranIn.push(o?.cwd);
      return opts.run ? opts.run(file, args, o) : { code: 0, stdout: '', stderr: '' };
    },
    openUrl: (u: string) => { opened.push(u); },
    // through ctx.openUrl as it is at the time of the call: a test may put its own there
    openApp: async (u: string) => {
      if (opts.appWindow) { windows.push(u); return 'window' as const; }
      ctx.openUrl(u);
      return 'browser' as const;
    },
    lines, ran, ranIn, opened, windows,
    cleanup: () => removeScratch(root),
  };
  return ctx;
}

/** Each tool's `bin` entry, as its real package.json has it on Windows (read from an install of the pinned versions). */
export const TOOL_ENTRY: Record<PinnedTool, string> = {
  claude: 'bin/claude.exe', codex: 'bin/codex.js', gemini: 'bundle/gemini.js', opencode: './bin/opencode.exe',
};

/** Put a tool where `npm install --prefix ~/.scrutifai/agents` puts it: its package folder with a package.json
 *  (version, bin) and the entry file. Returns the entry's path. `mark: false` leaves out ScrutifAI's own mark of a
 *  finished install: the files alone, as npm leaves them (also when it was stopped half way). */
export function plantTool(ctx: Ctx, id: PinnedTool, o: { version?: string; content?: string; mark?: boolean } = {}): string {
  const dir = join(ctx.home, '.scrutifai', 'agents', 'node_modules', ...PINS[id].name.split('/'));
  const entry = join(dir, ...TOOL_ENTRY[id].split('/').filter((x) => x !== '.'));
  mkdirSync(dirname(entry), { recursive: true });
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: PINS[id].name, version: o.version ?? PINS[id].version, bin: { [id]: TOOL_ENTRY[id] } }));
  writeFileSync(entry, o.content ?? '');
  if (o.mark !== false) markInstalled(ctx, id, o.version);
  return entry;
}
