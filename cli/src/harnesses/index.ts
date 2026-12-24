// The harness table and starting an agent process.
import { spawn, type ChildProcess } from 'node:child_process';
import { closeSync, mkdirSync, openSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, extname, isAbsolute, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scrutifaiDir } from '../config.ts';
import { childEnv, NO_PROGRAMS_FROM_CWD, spawnSpec, type Ctx } from '../env.ts';
import { claude } from './claude.ts';
import { codex } from './codex.ts';
import { gemini } from './gemini.ts';
import { opencode } from './opencode.ts';
import type { Harness, LaunchPlan, Model } from './types.ts';

export * from './types.ts';

export const HARNESSES: Harness[] = [claude, codex, gemini, opencode];

export interface Found { harness: Harness; exe: string; fake: boolean }

/** The agent tools ScrutifAI installed in ~/.scrutifai/agents at their pinned versions (agents/store.ts): never one on PATH. SCRUTIFAI_FAKE_HARNESS=1 (or a list like "claude,codex") makes those tools appear
 *  installed and starts the fake agent instead of them. */
export function detectHarnesses(ctx: Ctx): Found[] {
  const fakeEnv = ctx.env.SCRUTIFAI_FAKE_HARNESS;
  if (fakeEnv) {
    const ids = fakeEnv === '1' ? ['claude'] : fakeEnv.split(',').map((s) => s.trim());
    return HARNESSES.filter((h) => ids.includes(h.id)).map((h) => ({ harness: h, exe: h.id, fake: true }));
  }
  const out: Found[] = [];
  for (const h of HARNESSES) {
    const exe = h.detect(ctx);
    if (exe) out.push({ harness: h, exe, fake: false });
  }
  return out;
}

export function modelsOf(ctx: Ctx, found: Found[]): Model[] {
  return found.flatMap((f) => f.harness.models(ctx));
}

const here = fileURLToPath(import.meta.url);
export const FAKE_AGENT = fileURLToPath(new URL(`../fake-agent${extname(here)}`, import.meta.url));

export function writePlanFiles(plan: LaunchPlan): void {
  for (const f of plan.files) {
    mkdirSync(dirname(f.path), { recursive: true });
    writeFileSync(f.path, f.content, { encoding: 'utf8', mode: 0o600 });
  }
}

/** Start the agent in the background: prompt file on stdin, stdout to the log, stderr to the error log. */
export function spawnAgent(ctx: Ctx, plan: LaunchPlan, fake: boolean, io: { prompt: string; log: string; err: string }): ChildProcess {
  const [file, args] = fake ? [process.execPath, [FAKE_AGENT, plan.file, ...plan.args]] : [plan.file, plan.args];
  const s = spawnSpec(file, args, ctx.platform);
  for (const dir of plan.freshDirs ?? []) {
    // Only ever a folder inside the teams' private folder: this deletes.
    const inside = relative(join(scrutifaiDir(ctx), 'teams'), dir);
    if (!inside || inside.startsWith('..') || isAbsolute(inside)) throw new Error('the agent\'s own folder is not in ScrutifAI\'s folder');
  }
  for (const dir of plan.freshDirs ?? []) {
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
  }
  // A file of the plan can be in a folder that was just emptied (Gemini CLI's settings): written at every start.
  if (plan.freshDirs?.length) writePlanFiles(plan);
  mkdirSync(plan.cwd, { recursive: true });
  const fds = [openSync(io.prompt, 'r'), openSync(io.log, 'a'), openSync(io.err, 'a')];
  try {
    return spawn(s.file, s.args, {
      // W-4: a member can write in the folder it works in, and its tool starts programs (Gemini CLI: git) by bare name.
      cwd: plan.cwd, env: { ...childEnv(ctx.env), ...NO_PROGRAMS_FROM_CWD, ...plan.env }, stdio: fds, detached: true, windowsHide: true,
      windowsVerbatimArguments: s.verbatim,
    });
  } finally {
    for (const fd of fds) closeSync(fd);
  }
}
