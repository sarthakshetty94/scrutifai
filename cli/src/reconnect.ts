// Recovery from internet drops (ws-l). When an agent's process ends while the team still runs and the end looks like a
// lost connection (its last result names an API, connection, TLS, DNS or timeout error, or it died with no result at
// all), the launcher does not report it failed: it reports `reconnecting`, waits for the network, then starts the same
// tool again with its resume option and a short prompt, so the agent carries on with its history.
//
// Resume options (checked 2026-12-20): Claude Code `--resume <session_id>` (session_id is on every stream-json line).
// Codex `codex exec [options] resume <SESSION_ID> -` (Context7 /openai/codex, codex-rs/exec/src/cli.rs: the
// `thread.started` event's thread_id is the session id, `-` reads the prompt from stdin). Gemini CLI
// `--resume <session UUID>` (Context7 /google-gemini/gemini-cli, docs/cli/session-management.md; the stream-json `init`
// event carries the session id). Codex and Gemini are UNTESTED LIVE: neither is installed on the build PC.
import { readFileSync, statSync, openSync, readSync, closeSync } from 'node:fs';

/** Timings and limits. Tests pass smaller ones. */
export interface ReconnectPolicy {
  /** First wait between network probes, doubled after each failed probe up to maxMs. */
  firstMs: number;
  maxMs: number;
  /** Give up (report failed) after this long without a stable agent. */
  offlineGiveUpMs: number;
  /** Give up after this many relaunches within crashWindowMs that had no network problem behind them. */
  crashLimit: number;
  crashWindowMs: number;
  /** A relaunched agent that stays up this long ends the trouble: the next drop starts afresh. */
  stableMs: number;
}

export const DEFAULT_POLICY: ReconnectPolicy = {
  firstMs: 5_000, maxMs: 60_000, offlineGiveUpMs: 2 * 60 * 60_000, crashLimit: 5, crashWindowMs: 10 * 60_000,
  stableMs: 10 * 60_000,
};

/** The wait before the n-th retry (n from 0): first, doubling, at most max. */
export function backoffMs(n: number, p: Pick<ReconnectPolicy, 'firstMs' | 'maxMs'> = DEFAULT_POLICY): number {
  return Math.min(p.firstMs * 2 ** Math.max(0, n), p.maxMs);
}

// Words in an error that mean the connection, not the request, failed.
const NET = /(api_error|connect|connection|network|tls|ssl|certificate|cert_|untrusted|socket|dns|getaddrinfo|enotfound|eai_again|econnreset|econnrefused|econnaborted|etimedout|ehostunreach|enetunreach|enetdown|epipe|timed? ?out|timeout|fetch failed|hang up|stream disconnected|overloaded|unavailable|bad gateway|gateway timeout|\b5\d\d\b|\b529\b)/i;
// Errors that a relaunch cannot fix: these end the agent as before.
const NOT_NET = /(auth|login|log in|credential|api key|apikey|permission|forbidden|billing|credit|quota|usage limit|rate.?limit|invalid_request|invalid request|max_turns|context.?length|prompt is too long)/i;

export interface ExitVerdict {
  /** Relaunch: the end looks like a lost connection (or a death with no result). */
  drop: boolean;
  /** The log itself names a network error (so a relaunch after it never counts as a plain crash). */
  netError: boolean;
  /** What to show: the error, or why it is not a drop. */
  reason: string;
}

/** The JSON lines of the end of a log (at most `bytes` bytes). Lines that are not JSON are skipped. */
export function tailJson(file: string, bytes = 64 * 1024): Record<string, unknown>[] {
  let text = '';
  try {
    const size = statSync(file).size;
    const start = Math.max(0, size - bytes);
    const buf = Buffer.alloc(size - start);
    const fd = openSync(file, 'r');
    try { readSync(fd, buf, 0, buf.length, start); } finally { closeSync(fd); }
    text = buf.toString('utf8');
  } catch { return []; }
  const out: Record<string, unknown>[] = [];
  for (const line of text.split('\n')) {
    const l = line.trim();
    if (!l.startsWith('{')) continue;
    try { const v = JSON.parse(l); if (v && typeof v === 'object') out.push(v); } catch { /* a cut or foreign line */ }
  }
  return out;
}

function tailText(file: string, bytes = 8 * 1024): string {
  try {
    const all = readFileSync(file, 'utf8');
    return all.slice(-bytes);
  } catch { return ''; }
}

const str = (v: unknown) => (typeof v === 'string' ? v : v == null ? '' : JSON.stringify(v));

/** The last line that ends a turn or a run: Claude Code / Gemini `result`, Codex `turn.failed`, `turn.completed`,
 *  `error`. */
function lastEnd(lines: Record<string, unknown>[]): Record<string, unknown> | undefined {
  for (let i = lines.length - 1; i >= 0; i--) {
    const t = lines[i].type;
    if (t === 'result' || t === 'turn.failed' || t === 'turn.completed' || t === 'error') return lines[i];
  }
  return undefined;
}

function isErrorEnd(e: Record<string, unknown>): boolean {
  if (e.type === 'turn.failed' || e.type === 'error') return true;
  if (e.type === 'turn.completed') return false;
  return e.is_error === true || e.status === 'error' || (typeof e.subtype === 'string' && e.subtype.startsWith('error'));
}

/** Text that names the error of an end line. */
function errorText(e: Record<string, unknown>): string {
  return [e.terminal_reason, e.api_error, e.subtype, e.error, e.message, e.result].map(str).filter(Boolean).join(' ');
}

/** Decide whether an agent that ended with `code` lost its connection, from its stream-json log and error log. */
export function classifyExit(code: number | null, logFile: string, errFile: string): ExitVerdict {
  const end = lastEnd(tailJson(logFile));
  const errTail = tailText(errFile);
  if (end) {
    if (!isErrorEnd(end)) {
      return code === 0 ? { drop: false, netError: false, reason: 'ended' }
        : { drop: true, netError: NET.test(errTail) && !NOT_NET.test(errTail), reason: `exit code ${code} after a finished turn` };
    }
    const text = errorText(end);
    if (NOT_NET.test(text)) return { drop: false, netError: false, reason: text.slice(0, 300) };
    if (NET.test(text)) return { drop: true, netError: true, reason: text.slice(0, 300) };
    return { drop: false, netError: false, reason: text.slice(0, 300) || 'error' };
  }
  if (code === 0) return { drop: false, netError: false, reason: 'ended' };
  // Died with no result line: a crash or a lost connection. The error log may say which.
  if (errTail && NOT_NET.test(errTail) && !NET.test(errTail)) return { drop: false, netError: false, reason: errTail.trim().slice(-300) };
  const net = NET.test(errTail);
  return { drop: true, netError: net, reason: net ? errTail.trim().split('\n').pop()!.slice(0, 300) : `died with no result (exit code ${code})` };
}

/** The agent's session id from its log: the last `session_id` (Claude Code, Gemini CLI) or `thread_id` (Codex). */
export function sessionIdOf(logFile: string): string | null {
  const lines = tailJson(logFile, 4 * 1024 * 1024);
  for (let i = lines.length - 1; i >= 0; i--) {
    const l = lines[i];
    const id = l.session_id ?? l.sessionId ?? (l.type === 'thread.started' ? l.thread_id : undefined);
    if (typeof id === 'string' && /^[A-Za-z0-9_.:-]{4,200}$/.test(id)) return id;
  }
  return null;
}

/** The launch args that resume `session` for a harness, or null when it has no resume option. */
export function resumeArgs(harness: string, args: string[], session: string): string[] | null {
  if (harness === 'claude') return [...args, '--resume', session];
  if (harness === 'gemini') return [...args, '--resume', session];
  if (harness === 'codex') {
    // `codex exec <options> resume <id> -`: the exec options stay before the subcommand, the prompt comes on stdin.
    const base = args[args.length - 1] === '-' ? args.slice(0, -1) : [...args];
    return [...base, 'resume', session, '-'];
  }
  return null;
}

/** The address a harness's model calls go to: reachable over TLS means the internet is back for it. */
export function probeUrlOf(harness: string, env: NodeJS.ProcessEnv): string {
  if (harness === 'claude') return env.ANTHROPIC_BASE_URL || 'https://api.anthropic.com';
  if (harness === 'codex') return env.OPENAI_BASE_URL || 'https://api.openai.com';
  if (harness === 'gemini') return env.GOOGLE_GEMINI_BASE_URL || 'https://generativelanguage.googleapis.com';
  return 'https://www.google.com';
}

/** True when `url` answers at all (any HTTP status) within `ms`: DNS, TCP and TLS all work. */
export async function probeUrl(url: string, ms = 10_000): Promise<boolean> {
  try {
    const res = await fetch(url, { method: 'HEAD', signal: AbortSignal.timeout(ms) });
    await res.body?.cancel().catch(() => undefined);
    return true;
  } catch { return false; }
}

export const RESUME_PROMPT =
  'Your internet connection dropped and your agent process was restarted, with your history. Read your new messages ' +
  '(read_messages) first, then carry on where you left off. Do not redo work you already did.\n';

export const RESTART_NOTE =
  '\n\nNOTE: you were restarted after your internet connection dropped, and your earlier history could not be resumed. ' +
  'Before anything else, read the team chat (read_messages) and your notes and files in your working folder to see what ' +
  'you already did. Do not redo work that is done.\n';

/** Wait `ms`, or less when `signal` aborts. */
export function wait(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((r) => {
    if (signal?.aborted) return r();
    const t = setTimeout(done, ms);
    function done() { clearTimeout(t); signal?.removeEventListener('abort', done); r(); }
    signal?.addEventListener('abort', done, { once: true });
  });
}

/** Counts relaunches with no network problem behind them, in a sliding window. */
export class CrashCounter {
  private times: number[] = [];
  private readonly limit: number;
  private readonly windowMs: number;
  constructor(limit: number, windowMs: number) { this.limit = limit; this.windowMs = windowMs; }
  /** Record one at `now`; true when the limit is reached. */
  add(now: number): boolean {
    this.times = this.times.filter((t) => now - t < this.windowMs);
    this.times.push(now);
    return this.times.length >= this.limit;
  }
}
