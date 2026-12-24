// Which program is behind a process number (fix round 8, H-1). A number that ScrutifAI wrote down can belong to
// another program later: Windows gives the numbers of ended programs to new ones, and a file with numbers outlives a
// crash, a closed window and a restart of the PC. So next to each number ScrutifAI writes down when it started that
// program, and before it ends a number it asks the system when the program that has it now was started. Only the
// same start is the same program. The sign-in window's close works the same way (agents/terminal.ts).
import { readFileSync } from 'node:fs';
import { win32 } from 'node:path';
import { childEnv, runCommand, system32 } from './env.ts';

// Fixed text. The numbers come in through the environment and are never part of the command.
const START_PS = [
  '$ErrorActionPreference = \'Stop\';',
  'foreach ($t in ([string]$env:SCRUTIFAI_PIDS).Split(\',\')) {',
  '  $id = 0;',
  '  if (-not [int]::TryParse($t, [ref]$id) -or $id -le 0) { continue };',
  '  try { $g = Get-Process -Id $id; [string]$id + \' \' + [string][long][math]::Round(($g.StartTime.ToUniversalTime() - [datetime]\'1970-01-01\').TotalMilliseconds) } catch { }',
  '};',
  '\'done\'',
].join(' ');

/** When a program was started according to Linux: the boot time plus the program's start, which /proc gives in
 *  hundredths of a second since the boot. */
function linuxStart(pid: number): number | undefined {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
    const ticks = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19]); // field 22, the name can hold spaces
    const boot = Number(/^btime (\d+)$/m.exec(readFileSync('/proc/stat', 'utf8'))?.[1]);
    return Number.isFinite(ticks) && Number.isFinite(boot) && boot > 0 ? boot * 1000 + ticks * 10 : undefined;
  } catch { return undefined; }
}

export interface Starts {
  /** False: the system could not be asked at all, so nothing is known about any number. */
  asked: boolean;
  /** Process number -> when that program was started (ms since 1970). A number that is missing does not run now, or
   *  belongs to a program this user may not look at. */
  at: Map<number, number>;
}

/** When the programs that have these numbers now were started. One way on every system: the system's own record of
 *  the start (Windows: the process's StartTime, Linux: /proc, others: ps). Starts nothing but that one question. */
export async function startTimes(pids: number[], env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): Promise<Starts> {
  const at = new Map<number, number>();
  const ids = [...new Set(pids.filter((p) => Number.isInteger(p) && p > 0))];
  if (!ids.length) return { asked: true, at };
  if (platform === 'win32') {
    const ps = system32(win32.join('WindowsPowerShell', 'v1.0', 'powershell.exe'), env);
    // Started in PowerShell's own folder, not in the folder ScrutifAI was started in.
    const r = await runCommand(ps, ['-NoProfile', '-NonInteractive', '-Command', START_PS], env,
      { env: { ...childEnv(env), SCRUTIFAI_PIDS: ids.join(',') }, timeoutMs: 30_000, cwd: win32.dirname(ps) });
    const lines = r.stdout.split(/\r?\n/).map((l) => l.trim());
    if (r.code !== 0 || !lines.includes('done')) return { asked: false, at };
    for (const l of lines) {
      const m = /^(\d+) (\d+)$/.exec(l);
      if (m && ids.includes(Number(m[1]))) at.set(Number(m[1]), Number(m[2]));
    }
    return { asked: true, at };
  }
  if (platform === 'linux') {
    for (const id of ids) { const t = linuxStart(id); if (t !== undefined) at.set(id, t); }
    return { asked: true, at };
  }
  // macOS and the rest: ps prints the start as a date in the C locale ("Tue Dec 22 20:10:05 2026").
  for (const id of ids) {
    const r = await runCommand('/bin/ps', ['-o', 'lstart=', '-p', String(id)], env, { env: { ...childEnv(env), LC_ALL: 'C', TZ: 'UTC' }, timeoutMs: 10_000 });
    if (r.code === -1) return { asked: false, at };
    const t = Date.parse(`${r.stdout.trim()} UTC`);
    if (r.code === 0 && Number.isFinite(t)) at.set(id, t);
  }
  return { asked: true, at };
}

/** `noted`: what ScrutifAI wrote down right after it started a program. `born`: when the program that has the number
 *  now was started. The same program: started at most half a minute before the note (the note is written after the
 *  start, and a busy PC can be slow), and not after it, give or take the two seconds a system's clock is coarse by.
 *  A program that got the number later was started later. */
export function sameStart(noted: number, born: number | undefined): boolean {
  return born !== undefined && born >= noted - 30_000 && born <= noted + 2_000;
}

/** When this program itself was started. */
export const SELF_STARTED = Math.round(Date.now() - process.uptime() * 1000);
