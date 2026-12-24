// Team saving, the agents' side (the launcher's part): what the launcher writes down about a team's agents so they
// can be started again after the team was stopped and started again, and what each agent is then told.
//
// ~/.scrutifai/teams/<id>/members.json holds, for each member whose agent this PC started, the tool and model it
// ran, and where the launcher ran (the folder, and whether it ran inside the helper): with those the same logs are
// found again, and an agent's log holds its session id. No token and no prompt is in the file.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isModelId, TOOL_IDS } from './agents/validate.ts';
import { resumeArgs, sessionIdOf } from './reconnect.ts';

/** The one line a resumed agent is told. */
export const CONTINUE_RESUME =
  'The team was stopped and started again, and you have your history. Your computer is a fresh start with your files in place: ' +
  '/home/agent and the shared folder are as you left them, programs that were running are not, and programs installed outside ' +
  'the home folder are gone. Read your new messages (read_messages) first, then carry on where you left off. Do not redo work you already did.\n';

/** What an agent with no session to resume is told, after its whole prompt. */
export const CONTINUE_NOTE =
  '\n\nNOTE: this team was stopped and started again, and your earlier history could not be resumed. You are not at the ' +
  'beginning of the work. Your computer is a fresh start with your files in place: /home/agent and the shared folder are as ' +
  'you left them, programs that were running are not, and programs installed outside the home folder are gone. Before ' +
  'anything else, read the team chat (read_messages) and look at the files in /home/agent and the shared folder to see what ' +
  'is already done. Do not redo work that is done.\n';

export interface TeamRecord {
  /** The launcher ran inside the helper (a team started from the app). */
  hosted: boolean;
  /** The folder the launcher ran in: a team started from the command line keeps its logs under it. */
  cwd: string;
  members: Record<string, { tool: string; model: string }>;
}

export function recordPath(priv: string): string { return join(priv, 'members.json'); }

/** The team's record on this PC, or null when this PC never started an agent for it. Values that are not plain are
 *  left out: they become arguments of a tool. */
export function readRecord(priv: string): TeamRecord | null {
  try {
    if (!existsSync(recordPath(priv))) return null;
    const v = JSON.parse(readFileSync(recordPath(priv), 'utf8'));
    if (!v || typeof v !== 'object' || typeof v.cwd !== 'string' || !v.members || typeof v.members !== 'object') return null;
    const members: TeamRecord['members'] = {};
    for (const [label, m] of Object.entries(v.members as Record<string, { tool?: unknown; model?: unknown }>)) {
      if (!/^[A-Za-z0-9·]{1,20}$/u.test(label) || !m || typeof m !== 'object') continue;
      if (!(TOOL_IDS as readonly unknown[]).includes(m.tool) || !isModelId(m.model)) continue;
      members[label] = { tool: m.tool as string, model: m.model as string };
    }
    return { hosted: v.hosted === true, cwd: v.cwd, members };
  } catch { return null; }
}

/** Write down the tool and model a member's agent was started with. Never throws: a team runs without its record. */
export function saveMember(priv: string, where: { hosted: boolean; cwd: string }, label: string, tool: string, model: string): void {
  try {
    const rec = readRecord(priv) ?? { ...where, members: {} };
    rec.hosted = where.hosted;
    rec.cwd = where.cwd;
    rec.members[label] = { tool, model };
    writeFileSync(recordPath(priv), JSON.stringify(rec, null, 2) + '\n', 'utf8');
  } catch { /* the folder cannot be written: only a later start again is affected */ }
}

/** How to start an agent again after its team was stopped: its arguments with the tool's resume option when its log
 *  holds a session and the tool can resume one, else its arguments as they were (`session` null: a fresh session). */
export function againPlan(harness: string, args: string[], log: string): { args: string[]; session: string | null } {
  const session = sessionIdOf(log);
  const resumed = session ? resumeArgs(harness, args, session) : null;
  return resumed ? { args: resumed, session } : { args, session: null };
}

/** Which agents came back. `running`: agents this PC still runs for the team, left as they are. */
export interface AgentsAgain { resumed: string[]; fresh: string[]; failed: string[]; running?: string[] }
