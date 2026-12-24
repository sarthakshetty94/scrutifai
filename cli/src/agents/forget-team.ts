// Team saving, this PC's side of Delete team. Helper kind `forget_team` {team_id}: the page deleted a stopped team
// (DELETE /teams/{id}) and asks this PC to remove what it kept for it: the team's private folder
// ~/.scrutifai/teams/<id> (the agents' token files, prompts, logs, and the record `continue_team` reads).
// The folder the agents worked in (~/scrutifai-teams/team-<id>, or the folder `team` was run in) is the owner's work
// and is never touched. Nothing is removed while a program this PC started for the team still runs.
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { scrutifaiDir, teamPlace } from '../config.ts';
import type { Ctx } from '../env.ts';
import { isAlive } from '../launcher.ts';
import { wait } from '../reconnect.ts';
import type { HelperCall, KindResult } from './types.ts';
import { isTeamId } from './validate.ts';

const NOT_A_TEAM = 'That is not a team id. A team id looks like 123e4567-e89b-12d3-a456-426614174000.';
export const FORGOT = 'What this PC kept for the team was removed.';
export const NOTHING_KEPT = 'This PC kept nothing for the team.';
export const STILL_RUNNING = 'The agents of this team still run on this PC, so nothing was removed here.';
export const NOT_HERE = 'This team is not on this PC\'s own ScrutifAI, so nothing was removed here.';

/** A program this PC started for the team (pids.json) still runs. */
function running(dir: string): boolean {
  try {
    const pids: unknown = JSON.parse(readFileSync(join(dir, 'pids.json'), 'utf8'));
    return Array.isArray(pids) && pids.some((p) => Number.isInteger(p?.pid) && p.pid !== process.pid && isAlive(p.pid));
  } catch { return false; }
}

/** Remove the team's private folder. Its agents end by themselves when the team stops: that is waited for first. */
export async function forgetTeam(ctx: Ctx, teamId: string, o: { waitMs?: number } = {}): Promise<string> {
  if (!isTeamId(teamId)) throw new Error(NOT_A_TEAM); // the id becomes a folder name: checked before any path is made
  const dir = join(scrutifaiDir(ctx), 'teams', teamId);
  if (!existsSync(dir)) return NOTHING_KEPT;
  if ((teamPlace(ctx, teamId) ?? 'local') !== 'local') throw new Error(NOT_HERE);
  for (const end = Date.now() + (o.waitMs ?? 10_000); running(dir) && Date.now() < end;) await wait(50);
  if (running(dir)) throw new Error(STILL_RUNNING);
  rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  return FORGOT;
}

/** Helper kind `forget_team` {team_id}. */
export async function forgetTeamKind(payload: Record<string, unknown>, call: HelperCall): Promise<KindResult> {
  return forgetTeam(call.ctx, typeof payload.team_id === 'string' ? payload.team_id : '');
}
