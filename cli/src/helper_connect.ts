// The helper kinds `connect_status` and `connect_tool` (contract C5). The app's "Use ScrutifAI inside your own AI
// tool" box sends them: the first lists the AI tools `scrutifai connect` knows with whether each is on this PC, the
// second adds ScrutifAI on this PC to one of them. No terminal and no second sign-in for the user.
// Kept apart from helper.ts, as helper_cloud.ts is. index.ts imports this file, which registers the kinds.
//
// Safety. A request comes from a web page, so the one thing taken from it is `target`, and only when it is the id of
// one of the command's own tools (TARGETS): never an address, a name, a path or a token. The entry is always named
// "scrutifai" and always points at the address this helper itself talks to, which is on this PC (helper.ts
// isLoopback). The token comes from the server (POST /local/helper/{id}/token, named "<tool> (added by ScrutifAI)"
// there) and goes into the tool's own settings and nowhere else: connect's own lines are held back, and what the app
// and this window get is one fixed sentence. The server ends the tool's earlier tokens of that name when this helper
// reports the request done, not before: a write that fails here leaves the tool with a token that still works.
// A tool that keeps its own sign-in on this PC (Claude Code and VS Code off Windows, targets.ts tokenByCommand) gets
// no token: none is asked for, and the done sentence says the tool will ask the user to sign in.
import { apiClient, ApiError } from './api.ts';
import { isPlainValue } from './agents/validate.ts';
import { mcpUrl } from './config.ts';
import { runConnect, type ToolResult } from './connect/index.ts';
import { SERVER, TARGETS, type Target } from './connect/targets.ts';
import type { Ctx } from './env.ts';
import { isLoopback, registerKind, type KindHandler, type KindResult } from './helper.ts';
import { INTEGRATIONS_DIR } from './paths.ts';

export const CONNECT_STATUS = 'connect_status';
export const CONNECT_TOOL = 'connect_tool';

export const UNKNOWN_TOOL = 'ScrutifAI does not know that tool.';
export const ADDED = (name: string) => `ScrutifAI is added to ${name}.`;
export const NOT_ADDED = (name: string) => `ScrutifAI could not add itself to ${name} on this PC. Set it up by hand below.`;
/** The server refused a new token because the user has as many as they may have. A fixed sentence with no number in
 *  it, so the app can show it in the reader's language (web/src/ownTools.ts keeps the same words). */
export const TOO_MANY = 'You have too many sign-ins for your tools. Revoke one in the list below, then try again.';
/** How long one command of a tool (`claude mcp add`, `code --add-mcp`) may take. One that waits for input would
 *  otherwise hold up this request, and every Add pressed after it, until ScrutifAI is started again. */
export const COMMAND_LIMIT_MS = 60_000;
// A stand-in for the token while the steps are only planned. It is never written or sent.
const STAND_IN = 'scr_not_a_token';

/** The same Ctx with nothing printed: connect's lines name files and folders of this PC, which the app has no use for. */
const silent = (ctx: Ctx): Ctx => ({ ...ctx, out: () => undefined });

function found(ctx: Ctx, t: Target): boolean {
  try { return Boolean(t.detect(ctx)); } catch { return false; }
}

/** `connect_status` {}: every tool the command knows, in its order, with whether it is on this PC. Changes nothing. */
export const connectStatus: KindHandler = async (_payload, call) => ({
  result: { tools: TARGETS.map((t) => ({ id: t.id, name: t.name, found: found(call.ctx, t) })) },
});

// One tool at a time. The server ends a tool's earlier token when it makes the next one, so two presses that ran
// side by side could leave the tool holding the token that was just ended.
let adding: Promise<unknown> = Promise.resolve();

/** `connect_tool` {target}: add ScrutifAI on this PC to one tool. */
export const connectTool: KindHandler = (payload, call) => {
  const target = typeof payload.target === 'string' ? TARGETS.find((t) => t.id === payload.target) : undefined;
  if (!target) return Promise.reject(new Error(UNKNOWN_TOOL));
  const run = adding.then(() => addTo(target, call));
  adding = run.catch(() => undefined);
  return run;
};

async function addTo(target: Target, call: Parameters<KindHandler>[1]): Promise<KindResult> {
  const ctx = silent(call.ctx);
  const nothing: ToolResult = { id: target.id, name: target.name, ok: false, manual: false, changed: false };
  const no = (result: ToolResult, message = NOT_ADDED(target.name)): KindResult => ({ ok: false, message, result });
  // The address is this helper's own, and the helper only ever runs for an address on this PC.
  if (!isLoopback(call.api)) return no(nothing);
  const url = mcpUrl(call.api);
  // A tool that is not on this PC gets nothing written and no token.
  if (!found(ctx, target)) return no(nothing);
  // So does a tool that would be left with a step for the user (its command is missing, its settings file cannot be
  // read safely, its settings are written by hand): a token nobody holds would only be one more to revoke. Planning
  // reads and writes nothing, and the token here is a stand-in that is never used.
  let holdsToken: boolean;
  let signIn: string[];
  try {
    const steps = target.plan(ctx, { url, token: STAND_IN, withToken: true, integrationsDir: INTEGRATIONS_DIR, server: SERVER, place: 'local' });
    if (steps.some((s) => s.kind === 'manual')) return no({ ...nothing, ok: true, manual: true });
    // A tool that keeps its own sign-in on this PC has no place for a token in its steps: none is asked for.
    holdsToken = JSON.stringify(steps).includes(STAND_IN);
    signIn = holdsToken ? [] : steps.flatMap((s) => (s.kind === 'note' && s.short ? [s.short] : []));
  } catch { return no(nothing); }

  let token: string | undefined;
  if (holdsToken) {
    let got: unknown;
    try {
      got = (await apiClient(call.api, call.token).post<{ token?: unknown }>(`/local/helper/${call.id}/token`))?.token;
    } catch (e) {
      // The one refusal the user can act on: the limit of live tokens. The server's own sentence has the number and
      // the word "tokens" in it, so the app gets the fixed one.
      const detail = e instanceof ApiError && e.status === 409 && e.body && typeof e.body === 'object' ? (e.body as Record<string, unknown>).detail : null;
      return no(nothing, typeof detail === 'string' && /^You have \d+ tokens\. /.test(detail) ? TOO_MANY : undefined);
    }
    // The token goes into tools' settings files and, on Windows, onto a tool's command line: a plain value only.
    if (typeof got !== 'string' || !got.startsWith('scr_') || !isPlainValue(got)) return no(nothing);
    token = got;
  }

  let done: ToolResult | undefined;
  try {
    [done] = await runConnect(ctx, {
      servers: [{ name: SERVER, url, token, place: 'local' }], withToken: holdsToken, integrationsDir: INTEGRATIONS_DIR, tool: target.id, dryRun: false,
      commandTimeoutMs: COMMAND_LIMIT_MS,
    });
  } catch { /* said below, in the one fixed sentence */ }
  const result: ToolResult = done
    ? { id: target.id, name: target.name, ok: done.ok === true, manual: done.manual === true, changed: done.changed === true }
    : nothing;
  if (!(result.ok && result.changed && !result.manual)) return no(result);
  return { ok: true, message: [ADDED(target.name), ...signIn].join(' '), result };
}

export function registerConnectKinds(register: typeof registerKind = registerKind): void {
  register(CONNECT_STATUS, connectStatus);
  register(CONNECT_TOOL, connectTool);
}

registerConnectKinds();
