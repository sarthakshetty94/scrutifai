// How ScrutifAI on this PC calls Docker and keeps a file private. Used by local.ts (the services), cert.ts (this
// PC's own certificate) and image.ts (this PC's own desktop image).
import { chmodSync } from 'node:fs';
import { userInfo } from 'node:os';
import { system32 } from './env.ts';
import type { Ctx, RunOptions, RunResult } from './env.ts';

/** Only the user may read the file: a file mode where the system has modes, the access list on Windows. When
 *  Windows does not do it, two lines say so (the file is named as `shown`), and false comes back: the caller goes on. */
export async function makePrivate(ctx: Ctx, path: string, shown = path): Promise<boolean> {
  try { chmodSync(path, 0o600); } catch { /* Windows: ACLs, not modes */ }
  if (ctx.platform !== 'win32') return true;
  const no = (why: string): boolean => {
    ctx.out(`ScrutifAI could not make this file readable by you alone: ${shown}`);
    ctx.out(`Other people who use this PC may be able to read it. ${why}`);
    return false;
  };
  // The user's name from the environment, as Windows sets it. Without it, the name Windows gives for this program.
  let who = ctx.env.USERNAME ? (ctx.env.USERDOMAIN ? `${ctx.env.USERDOMAIN}\\${ctx.env.USERNAME}` : ctx.env.USERNAME) : '';
  if (!who) { try { who = userInfo().username; } catch { /* said below */ } }
  if (!who) return no('Windows did not say which user this is.');
  // by its full path: a bare `icacls` is looked for in the folder ScrutifAI was started in first
  const r = await ctx.run(system32('icacls.exe', ctx.env), [path, '/inheritance:r', '/grant:r', `${who}:F`]);
  return r.code === 0 ? true : no(`Windows said: ${lastLines(r.stderr || r.stdout, 2) || 'nothing'}`);
}

/** Run docker out of reach of a Ctrl+C typed in this window, so it never cuts a start or a stop half way, and
 * without the shell's own SCRUTIFAI_* values: Compose reads the shell before the .env file, and only the file may
 * count.
 * - Linux: detached, so the child is in a process group of its own and the terminal's Ctrl+C does not go to it.
 * - Windows: not detached. `ctx.run` starts the child hidden with its output captured, and Windows then gives it a
 *   console of its own without a window: a Ctrl+C goes only to the programs of the console it is typed in. A
 *   detached child has no console at all, and the Compose plugin would open a visible window for itself.
 * `more`: a signal that stops the command (a long build may be stopped), a watcher of its output, values added
 * to its environment, and the longest it may take. */
export function dk(ctx: Ctx, docker: string, args: string[],
  more: Pick<RunOptions, 'signal' | 'onOutput' | 'timeoutMs'> & { env?: Record<string, string> } = {}): Promise<RunResult> {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(ctx.env)) {
    if (!/^SCRUTIFAI_/i.test(k) && k.toUpperCase() !== 'PROXY_RATE_PER_MIN') env[k] = v;
  }
  Object.assign(env, more.env ?? {});
  const opts: RunOptions = { detached: ctx.platform !== 'win32', env };
  if (more.signal) opts.signal = more.signal;
  if (more.onOutput) opts.onOutput = more.onOutput;
  if (more.timeoutMs) opts.timeoutMs = more.timeoutMs;
  return ctx.run(docker, args, opts);
}

/** A name Docker takes as an image's name. A name from an install's settings file is checked with this before it is
 *  put in a Docker command, so that it is never read as an option (it cannot start with "-"). */
export const IMAGE_NAME = /^[a-z0-9][A-Za-z0-9._/:@-]{0,199}$/;
export const badName = (setting: string) => `The settings file of this install has a name Docker cannot use, in the line ${setting}. Correct that line or take it out, then start ScrutifAI again.`;

/** The last lines a program said, for the person to read in the window or on the app's page. The text is not ours (a
 *  download site's words can be in it), so only plain letters are kept, as for a program's own reason (image.ts), and
 *  a line is cut short. */
export const LINE_MAX = 300;
export function lastLines(text: string, n = 6): string {
  return text.trim().split(/\r?\n/).slice(-n).map((line) => line.replace(/[^\x20-\x7e]/g, '').slice(0, LINE_MAX)).join('\n');
}
