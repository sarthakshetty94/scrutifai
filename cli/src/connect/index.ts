// `scrutifai connect`: find the AI tools on this computer and add ScrutifAI's MCP server to each, one entry for each
// place the user has (placeServers).
// What it prints: every step's line (`runConnect` as other code calls it, and the command with --details or
// --dry-run), or the short form the command shows by default (`short`): one line a tool, then only what is left for
// the user to do.
import { copyFileSync, cpSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname } from 'node:path';
import { loadConfig, loadPlaces, mcpUrl, type PlaceName } from '../config.ts';
import { childEnv, type Ctx } from '../env.ts';
import { CLOUD_SERVER, SERVER, shellArg, TARGETS, type Step } from './targets.ts';

/** One MCP entry to write: its name in the tools' configs, its address, and the token when there is one.
 *  `withToken`: put this entry's token in every tool's config, whatever ConnectOpts.withToken says. */
export interface Server { name: string; url: string; token?: string; place?: PlaceName; withToken?: boolean }

export interface ConnectOpts {
  /** One entry named "scrutifai" at this address (the form from before the places). */
  url?: string;
  token?: string;
  /** Or the entries to write. `url` and `token` are not used when this is given. */
  servers?: Server[];
  /** Put the token in the config of tools that could sign in with OAuth instead. */
  withToken: boolean;
  integrationsDir: string;
  tool?: string;
  dryRun: boolean;
  /** One line a tool, then the steps left for the user, in place of a line for every step. Not with `dryRun`. */
  short?: boolean;
  /** How long to wait for an entry that a tool's own command should have saved (default 3 s). */
  verifyWaitMs?: number;
  /** Stop a tool's own command (`claude mcp add`, `code --add-mcp`) when it takes longer than this, and leave that
   *  tool's other steps undone. Without it a command may take as long as it likes: the user can press Ctrl+C. */
  commandTimeoutMs?: number;
}
/** `ok`: no step failed. `manual`: a step is left for the user. `changed`: ScrutifAI's entry was written to the tool
 *  (a file, or the tool's own command), so the tool can be named as connected. */
export interface ToolResult { id: string; name: string; ok: boolean; manual: boolean; changed: boolean }

/** A command step's environment: this window's without the install's token, with the step's own names set or taken out. */
function stepEnv(ctx: Ctx, own: Record<string, string | undefined>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...childEnv(ctx.env) };
  for (const [name, value] of Object.entries(own)) {
    for (const key of Object.keys(env)) if (key.toUpperCase() === name.toUpperCase()) delete env[key];
    if (value !== undefined) env[name] = value;
  }
  return env;
}

/** The entries for the places in the CLI config. ScrutifAI on this PC is "scrutifai", and the servers are
 *  "scrutifai-cloud" once the user has signed in to them. Without ScrutifAI on this PC the servers are the one entry,
 *  "scrutifai", as before the places.
 *  The entry for this PC carries its saved token into every tool (`withToken`): the token is this PC's own, made with
 *  no step by the user (helper.ts), so no tool has to ask for a second sign-in. The servers' entry is as before:
 *  a sign-in in the tool, unless the command says --with-token. */
export function placeServers(ctx: Ctx): Server[] {
  const entry = (name: string, place: PlaceName): Server => {
    const c = loadConfig(ctx, place);
    if (!c.token) return { name, url: mcpUrl(c.web), place };
    return place === 'local' ? { name, url: mcpUrl(c.web), token: c.token, place, withToken: true } : { name, url: mcpUrl(c.web), token: c.token, place };
  };
  const places = loadPlaces(ctx);
  if (!places.local) return [entry(SERVER, 'cloud')];
  return places.cloud.token ? [entry(SERVER, 'local'), entry(CLOUD_SERVER, 'cloud')] : [entry(SERVER, 'local')];
}

export function mask(text: string, token?: string): string {
  if (!token || token.length < 8) return text;
  return text.split(token).join(`${token.slice(0, 4)}…${token.slice(-4)}`);
}

function maskAll(text: string, tokens: string[]): string {
  return tokens.reduce((t, token) => mask(t, token), text);
}

function describe(step: Step, tokens: string[] = []): string {
  switch (step.kind) {
    case 'file': return `write ${step.path}`;
    case 'command': return maskAll(`run: ${basename(step.file, extname(step.file))} ${step.args.map(shellArg).join(' ')}`, tokens);
    case 'copy': return `copy ${step.summary}`;
    case 'manual': return maskAll(`do this yourself: ${step.text}`, tokens);
    case 'note': return step.text;
  }
}

/** A tool's steps for every entry. Two entries in one file become one write that holds both: the second entry is
 *  planned on top of the first one's text (Spec.pending). */
function planAll(ctx: Ctx, t: (typeof TARGETS)[number], servers: Server[], opts: ConnectOpts): Step[] {
  const pending = new Map<string, string>();
  const steps: Step[] = [];
  for (const sv of servers) {
    const part = t.plan(ctx, { url: sv.url, token: sv.token, withToken: sv.withToken ?? opts.withToken, integrationsDir: opts.integrationsDir,
      server: sv.name, place: sv.place, pending });
    for (const step of part) {
      const earlier = step.kind === 'file' ? steps.findIndex((x) => x.kind === 'file' && x.path === step.path) : -1;
      if (step.kind === 'file') pending.set(step.path, step.content);
      if (earlier >= 0) steps[earlier] = step;
      else steps.push(step);
    }
  }
  return steps;
}

/** What the short form says of one tool: the steps left for the user, what failed, and the few words of its notes. */
interface Told { left: string[]; failed: string[]; notes: string[] }

/** The words after a tool's name in the short form. */
function shortState(r: ToolResult, t: Told): string {
  if (!r.ok) return 'not added, see below';
  if (r.manual) return t.left.length > 1 ? `${t.left.length} steps are left for you, see below` : 'one step is left for you, see below';
  if (r.changed) return t.notes.length ? `added. ${t.notes.join(' ')}` : 'added';
  return 'nothing to change';
}

function sayShort(ctx: Ctx, results: ToolResult[], told: Told[]): void {
  ctx.out('Adding ScrutifAI to the AI tools on this PC:');
  ctx.out('');
  const width = Math.max(...results.map((r) => r.name.length)) + 3;
  results.forEach((r, i) => ctx.out(`  ${r.name.padEnd(width)}${shortState(r, told[i]!)}`));
  results.forEach((r, i) => {
    for (const f of told[i]!.failed) { ctx.out(''); ctx.out(`${r.name}: this did not work: ${f}`); }
    for (const l of told[i]!.left) { ctx.out(''); ctx.out(`${r.name}: ${l}`); }
  });
}

export async function runConnect(ctx: Ctx, opts: ConnectOpts): Promise<ToolResult[]> {
  const servers: Server[] = opts.servers ?? (opts.url ? [{ name: SERVER, url: opts.url, token: opts.token }] : []);
  if (!servers.length) throw new Error('connect needs a server address');
  const tokens = servers.map((s) => s.token).filter((t): t is string => Boolean(t));
  let targets = TARGETS;
  if (opts.tool) {
    targets = TARGETS.filter((t) => t.id === opts.tool);
    if (!targets.length) throw new Error(`unknown tool "${opts.tool}". Tools: ${TARGETS.map((t) => t.id).join(', ')}`);
  } else {
    targets = TARGETS.filter((t) => t.detect(ctx));
  }
  if (!targets.length) {
    ctx.out(`No AI tools found on this computer. ScrutifAI connects to: ${TARGETS.map((t) => t.name).join(', ')}.`);
    ctx.out(`Any other MCP client: add the server ${servers.map((s) => s.url).join(' and ')}`);
    return [];
  }
  const short = Boolean(opts.short) && !opts.dryRun;
  // The full lines, one for every step. The short form keeps them back and says its own at the end.
  const say = short ? () => undefined : ctx.out;
  const results: ToolResult[] = [];
  const told: Told[] = [];
  say(opts.dryRun ? 'Changes connect would make (nothing is changed: --dry-run):' : 'Connecting ScrutifAI:');
  for (const t of targets) {
    const steps = planAll(ctx, t, servers, opts);
    const mine: Told = { left: [], failed: [], notes: [] };
    let ok = true;
    let changed = false;
    let manual = steps.some((s) => s.kind === 'manual');
    say('');
    say(`${t.name}`);
    let ranOut = false; // a command of this tool was stopped at the time limit: its other steps are not started
    for (const step of steps) {
      if (ranOut) break;
      if (step.kind === 'manual') mine.left.push(maskAll(step.text, tokens));
      if (step.kind === 'note' && step.short && !mine.notes.includes(step.short)) mine.notes.push(step.short);
      if (opts.dryRun || step.kind === 'manual' || step.kind === 'note') {
        if (opts.dryRun && step.kind === 'file') say(`  - ${describe(step)}:\n${indent(maskAll(step.content, tokens), '      ')}`);
        else say(`  - ${describe(step, tokens)}`);
        continue;
      }
      try {
        if (step.kind === 'file') {
          mkdirSync(dirname(step.path), { recursive: true });
          const backup = existsSync(step.path) ? `${step.path}.scrutifai-bak` : null;
          if (backup) copyFileSync(step.path, backup);
          // A new file that holds the token is readable by its owner only (an existing file keeps its own mode).
          const secret = tokens.some((token) => step.content.includes(token));
          writeFileSync(step.path, step.content, secret ? { encoding: 'utf8', mode: 0o600 } : 'utf8');
          say(`  - updated ${step.path}${backup ? ` (backup: ${backup})` : ''}`);
          changed = true;
        } else if (step.kind === 'copy') {
          mkdirSync(dirname(step.to), { recursive: true });
          cpSync(step.from, step.to, { recursive: true, force: true });
          say(`  - added ${step.summary}`);
        } else {
          const limit = opts.commandTimeoutMs;
          const how = { ...(step.env ? { env: stepEnv(ctx, step.env) } : {}), ...(limit ? { timeoutMs: limit } : {}) };
          const r = await ctx.run(step.file, step.args, step.env || limit ? how : undefined);
          if (r.timedOut || (r.code !== 0 && !step.ignoreFailure)) {
            ok = false;
            ranOut = r.timedOut === true;
            const said = ranOut ? `it did not finish in ${Math.round((limit ?? 0) / 1000)} seconds` : (r.stderr || r.stdout).trim();
            const why = maskAll(`${describe(step)}\n    ${said}`, tokens);
            mine.failed.push(why);
            say(`  - FAILED: ${why}`);
          } else if (r.code === 0 && step.verify && !(await saved(step.verify.has, opts.verifyWaitMs ?? 3000))) {
            manual = true;
            mine.left.push(maskAll(step.verify.otherwise, tokens));
            say(maskAll(`  - do this yourself: ${step.verify.otherwise}`, tokens));
          } else if (r.code === 0) {
            say(`  - ${step.summary}`);
            if (!step.ignoreFailure) changed = true;
          }
        }
      } catch (e) {
        ok = false;
        const why = maskAll(`${describe(step, tokens)}: ${(e as Error).message}`, tokens);
        mine.failed.push(why);
        say(`  - FAILED: ${why}`);
      }
    }
    results.push({ id: t.id, name: t.name, ok, manual, changed: changed && ok });
    told.push(mine);
  }
  const missing = TARGETS.filter((t) => !targets.includes(t)).map((t) => t.name);
  if (!opts.tool && missing.length) { say(''); say(`Not found here: ${missing.join(', ')}.`); }
  if (short) sayShort(ctx, results, told);
  return results;
}

/** True once `has` says so. A tool that is open can save its entry a moment after its command ended. */
async function saved(has: () => boolean, waitMs: number): Promise<boolean> {
  for (const end = Date.now() + waitMs; ;) {
    if (has()) return true;
    if (Date.now() >= end) return false;
    await new Promise((r) => setTimeout(r, 200));
  }
}

function indent(text: string, pad: string): string {
  return text.trimEnd().split('\n').map((l) => pad + l).join('\n');
}
