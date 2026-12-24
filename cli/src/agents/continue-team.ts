// Team saving, the agents' side: a stopped team that was started again gets its agents back on this PC.
//
// `scrutifai team --continue <team id>` (continueTeam): starts the team's computers again (POST
// /teams/{id}/start-again; a team the page already started again is taken as it is), then runs the launcher for it
// with every member on the tool and model it ran before (continue.ts: the team's record on this PC). Each agent
// resumes its own session where its tool can; otherwise it starts fresh and is told what happened.
//
// Helper kind `continue_team` {team_id} (continueTeamKind): the team page's Start again button, which has started the
// computers itself. The request ends when the agents were started; the launcher keeps running inside the helper, as
// for `start_team`.
//
// A team this PC never started an agent for (its agents run elsewhere, or its Lead is the owner's own tool) is not
// guessed at: the owner is told to start the agents the way they did before.
import { join } from 'node:path';
import { apiClient, ApiError } from '../api.ts';
import { activePlace, loadConfig, noSignIn, scrutifaiDir, teamPlace, withPlace } from '../config.ts';
import { readRecord, type AgentsAgain, type TeamRecord } from '../continue.ts';
import type { Ctx } from '../env.ts';
import { runTeam, type Conn, type MemberChoice } from '../launcher.ts';
import { localConn, plain, TEAMS_RUNNING } from './team.ts';
import type { HelperCall, KindResult } from './types.ts';
import { isTeamId } from './validate.ts';

const NOT_A_TEAM = 'That is not a team id. A team id looks like 123e4567-e89b-12d3-a456-426614174000.';
export const NO_RECORD = 'This PC did not start this team\'s agents, so it cannot start them again. Start them the way you did before.';
export const KEPT_LINE = 'Each computer has its files back. Programs installed outside the home folder are not kept.';

/** What the server said when it refused: the plain words of a {"code", "message"} detail, and its code. */
function refusal(e: unknown): { code: string | null; message: string } {
  const detail = e instanceof ApiError && e.body && typeof e.body === 'object' ? (e.body as Record<string, unknown>).detail : null;
  if (detail && typeof detail === 'object') {
    const d = detail as Record<string, unknown>;
    return { code: typeof d.code === 'string' ? d.code : null, message: typeof d.message === 'string' && d.message ? d.message : plain(e) };
  }
  if (e instanceof ApiError && e.status === 404) return { code: null, message: 'This ScrutifAI cannot start a team again, or it has no such team.' };
  return { code: null, message: plain(e) };
}

function recordOf(ctx: Ctx, teamId: string): TeamRecord {
  if (!isTeamId(teamId)) throw new Error(NOT_A_TEAM);
  const rec = readRecord(join(scrutifaiDir(ctx), 'teams', teamId));
  if (!rec || !Object.keys(rec.members).length) throw new Error(NO_RECORD);
  return rec;
}

const choices = (rec: TeamRecord): MemberChoice[] => Object.entries(rec.members).map(([label, m]) => ({ label, ...m }));

/** The line the page and the window show once the agents were started again. */
export function agentsLine(a: AgentsAgain): string {
  const n = a.resumed.length + a.fresh.length;
  if (!n && !a.failed.length && a.running?.length) return 'The agents of this team are already running on this PC.';
  if (!a.failed.length) return `Started ${n} ${n === 1 ? 'agent' : 'agents'} again.`;
  return `Started ${n} of ${n + a.failed.length} agents again. Not started: ${a.failed.join(', ')}. The chat says why.`;
}

export interface ContinueOpts {
  conn?: Conn; pollMs?: number; signal?: AbortSignal;
  onAgents?: (agents: AgentsAgain) => void;
}

/** `scrutifai team --continue <team id>`. Resolves when the team stops (like `team`), with the launcher's code. */
export async function continueTeam(ctx: Ctx, teamId: string, o: ContinueOpts = {}): Promise<number> {
  const rec = recordOf(ctx, teamId); // first: nothing is started for a team this PC cannot run the agents of
  let conn = o.conn;
  if (!conn) {
    const cfg = loadConfig(ctx);
    if (!cfg.token) throw new Error(noSignIn(activePlace(ctx)));
    conn = { api: cfg.api, web: cfg.web, token: cfg.token };
  }
  try {
    await apiClient(conn.api, conn.token).post(`/teams/${teamId}/start-again`, {});
    ctx.out(`The team is starting again. ${KEPT_LINE}`);
  } catch (e) {
    const said = refusal(e);
    if (said.code !== 'running') throw new Error(said.message);
    ctx.out('The team is already running. Starting its agents.');
  }
  return runTeam({ ...ctx, cwd: rec.cwd }, {
    attach: teamId, continued: true, members: choices(rec), hosted: rec.hosted, conn, open: false, pollMs: o.pollMs, signal: o.signal,
    onAgents: (a) => { ctx.out(agentsLine(a)); o.onAgents?.(a); },
  });
}

/** Helper kind `continue_team` {team_id}. */
export async function continueTeamKind(payload: Record<string, unknown>, call: HelperCall): Promise<KindResult> {
  const { ctx, deps } = call;
  const teamId = typeof payload.team_id === 'string' ? payload.team_id : '';
  const rec = recordOf(ctx, teamId);
  // Only this PC's own ScrutifAI: a team on ScrutifAI's servers is not started again from here.
  if ((teamPlace(ctx, teamId) ?? 'local') !== 'local') throw new Error(NO_RECORD);
  const teamCtx = { ...withPlace(ctx, 'local'), cwd: rec.cwd };

  /** Run the launcher. Resolves when the agents were started again; the launcher then runs on in the background. */
  const start = (c: Conn) => new Promise<AgentsAgain>((resolve, reject) => {
    let told = false;
    const run = deps.runTeam(teamCtx, {
      attach: teamId, continued: true, members: choices(rec), hosted: rec.hosted, conn: c, open: false, signal: call.signal,
      pollMs: deps.teamPollMs, onAgents: (a) => { told = true; resolve(a); },
    }).then(
      () => { if (!told) reject(new Error('The agents could not be started again.')); },
      (e) => { if (told) ctx.out(`Team ${teamId}: ${plain(e)}`); else reject(e); },
    );
    TEAMS_RUNNING.add(run);
    void run.finally(() => TEAMS_RUNNING.delete(run));
  });

  let { conn, minted } = await localConn(call);
  let agents: AgentsAgain;
  try {
    agents = await start(conn);
  } catch (e) {
    // A kept token the owner revoked (or that ran out): get a new one once.
    if (minted || !(e instanceof ApiError) || e.status !== 401) throw new Error(refusal(e).message);
    ({ conn, minted } = await localConn(call, conn.token));
    try { agents = await start(conn); } catch (again) { throw new Error(refusal(again).message); }
  }
  return { ok: agents.resumed.length + agents.fresh.length > 0 || !agents.failed.length, message: agentsLine(agents), result: agents };
}
