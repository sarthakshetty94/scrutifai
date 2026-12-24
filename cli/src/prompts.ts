// Team prompts: scripts/team-prompts/{rules,lead,sublead,worker}.md, copied into the package's prompts/ at build time.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PROMPTS_DIR } from './paths.ts';

export type PromptVars = Record<'LABEL' | 'RUN_ID' | 'TEAM_NAME' | 'TEAM_ID' | 'TEAM_LIST' | 'TEAM_URL' | 'WORKERS' | 'BRIEF' | 'TASK' | 'MODELS', string>
  & Partial<Record<'CHANNEL' | 'LAYOUT' | 'LEADER' | 'STARTING', string>>;

export const AUTO_OFF = 'Auto start is off: workers start only when the owner presses **Start workers** on the team page.';

/** How workers start (2026-12-21-team-autostart-design.md): by themselves when they fit the owner's set-up, or by a press. */
export function startingNote(setup: { auto_start: boolean } | null | undefined, layoutText?: string | null): string {
  if (!setup?.auto_start) return AUTO_OFF;
  return `Auto start is on: the owner set the team up once${layoutText ? ` (${layoutText})` : ''}. A proposal that fits `
    + 'that set-up (shape, seats, models, one GPU) starts by itself at once, and propose_workers says which workers '
    + 'started. A proposal that does not fit gets an automatic reply saying what would fit: propose again. team_status '
    + 'shows the room left.';
}

/** A worker in a sub-Lead's group (L1·W1): who leads it and where it talks (L13). */
export function groupNote(label: string): string {
  const m = label.match(/^(L\d+)·W\d+$/);
  if (!m) return '';
  return `\n\n# Your group\n\nYou are in group ${m[1]}: your Lead is the sub-Lead ${m[1]}, not the main Lead. Your channel is #${m[1]}: `
    + `team_post and team_pins use it. Send your results to ${m[1]} (team_send to ${m[1]}) and follow ${m[1]}'s assignments; `
    + `where this prompt says "the Lead", it means ${m[1]}.\n`;
}

export function buildPrompt(role: 'lead' | 'sublead' | 'worker', vars: PromptVars, dir = PROMPTS_DIR): string {
  const rules = readFileSync(join(dir, 'rules.md'), 'utf8');
  let text = readFileSync(join(dir, `${role}.md`), 'utf8');
  if (role === 'worker' && !text.includes('{{TASK}}')) text += '\n\n# Your task\n\n{{TASK}}\n';
  if (role === 'worker') text += groupNote(vars.LABEL);
  if (role === 'lead' && !text.includes('{{MODELS}}') && vars.MODELS) {
    text += '\n\n# Models connected on the owner\'s computer (use these ids in propose_workers)\n\n{{MODELS}}\n';
  }
  let out = rules + '\n' + text;
  // One pass, so a value that contains "{{...}}" (the owner's brief, a task) is never expanded again.
  const all: PromptVars = { CHANNEL: '#team', LAYOUT: '', LEADER: 'Lead', STARTING: AUTO_OFF, ...vars };
  out = out.replace(/\{\{([A-Z_]+)\}\}/g, (whole, k: string) => (k in all ? (all[k as keyof PromptVars] ?? '') : whole));
  return out;
}
