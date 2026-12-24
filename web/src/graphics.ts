// The graphics card switch on the Programs page (components/GraphicsSwitch.tsx), in the open edition on the user's own
// PC: whether computers that use the PC's graphics card are on, off or not possible there. Two requests to the host
// helper (api/routes/local.py, cli/src/helper_graphics.ts):
//   graphics_status {}                              -> the setting and the state
//   graphics_set    { mode: "auto" | "on" | "off" } -> saves the setting and, when no computer runs, makes the change
// The PC never ends a running computer for this: with computers running it only saves the setting and says that the
// change is made at the next start. The page sends one of the three words and nothing else, and reads only the fields
// named here. No React or DOM import, so `node --test` can drive it. The texts are English keys: the page shows them
// through t().
import { askPc, progressLine, type ApiFn, type AskOpts, type PcRequest } from './localAgents.ts'

export const STATUS_KIND = 'graphics_status'
export const SET_KIND = 'graphics_set'
const NO_LUCK = 'That did not work. Try again.'

export type Mode = 'auto' | 'on' | 'off'
export type Why = '' | 'system' | 'card' | 'unknown'

export interface GraphicsStatus {
  mode: Mode // the setting: auto is on when this PC can do it
  possible: boolean | null // what the PC's check said. null: it got no answer
  why: Why // why the check said no
  on: boolean // graphics card computers are on now
  pending: boolean // the setting asks for the other one: it comes at the next start
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const MODES: readonly unknown[] = ['auto', 'on', 'off']
const WHYS: readonly unknown[] = ['', 'system', 'card', 'unknown']

/** The status in an answer of the PC, or null when the answer is not one or the PC has no install to say it of
 *  (`available` false): the page then shows no switch. */
export function statusOf(result: unknown): GraphicsStatus | null {
  if (!isObj(result) || result.available !== true || !MODES.includes(result.mode)) return null
  if (typeof result.on !== 'boolean' || typeof result.pending !== 'boolean') return null
  return {
    mode: result.mode as Mode,
    possible: typeof result.possible === 'boolean' ? result.possible : null,
    why: WHYS.includes(result.why) ? (result.why as Why) : '',
    on: result.on,
    pending: result.pending,
  }
}

/** The switch's position: what the setting asks for. */
export function wantedOn(s: GraphicsStatus): boolean {
  return s.pending ? !s.on : s.on
}

/** Can the switch be moved? Not when it is off and this PC cannot give a computer a graphics card. */
export function canSwitch(s: GraphicsStatus): boolean {
  return wantedOn(s) || s.possible !== false
}

/** The word to send for a position of the switch. On is `auto`: on while this PC can do it. */
export function modeFor(on: boolean): Mode {
  return on ? 'auto' : 'off'
}

export const LINES = {
  on: 'Graphics card computers are on. A team can give a worker a computer that uses the graphics card of this PC.',
  off: 'Graphics card computers are off.',
  notPossible: 'Graphics card computers are not possible on this PC.',
  turnsOn: 'Graphics card computers turn on the next time ScrutifAI starts.',
  turnsOff: 'Graphics card computers turn off the next time ScrutifAI starts.',
} as const

// The same sentences as the window of ScrutifAI says (cli/src/graphics.ts SAY), kept equal by a test.
export const NOTES = {
  system: 'They need Windows with Docker Desktop set to use WSL 2.',
  card: 'Docker on this PC could not give a computer a graphics card. It works with an NVIDIA card and a current driver.',
  unknown: 'Docker did not answer when ScrutifAI checked the graphics card. Start ScrutifAI again to check once more.',
  forced: 'This PC did not pass the graphics card check, so a graphics card computer may not work.',
} as const

// What the PC answers when the switch is moved (cli/src/graphics.ts SET_SAY, kept equal by a test). The page shows the
// PC's line as it came, through t(), so each of these has its translations.
export const PC_LINES = [
  'Choose on or off.',
  'ScrutifAI is not set up on this PC.',
  'Docker is not running on this PC, so nothing was changed.',
  'ScrutifAI is closing, so nothing was changed.',
  'Computers are running, so the change is made the next time ScrutifAI starts. The running computers are not touched.',
  'Docker did not say whether computers are running, so the change is made the next time ScrutifAI starts.',
  'ScrutifAI could not restart the part that starts computers, so the change is made the next time ScrutifAI starts.',
] as const

/** The sentence next to the switch. */
export function stateLine(s: GraphicsStatus): string {
  if (s.pending) return s.on ? LINES.turnsOff : LINES.turnsOn
  if (s.on) return LINES.on
  return s.possible === false ? LINES.notPossible : LINES.off
}

/** A second sentence under it, or '': why it is not possible, or that it is on though the check did not pass. */
export function noteLine(s: GraphicsStatus): string {
  if (s.pending) return ''
  if (s.on) return s.mode === 'on' && s.possible === false ? NOTES.forced : ''
  if (s.possible === false) return s.why ? NOTES[s.why] : ''
  return s.possible === null && s.mode !== 'off' ? NOTES.unknown : ''
}

export interface GraphicsAnswer {
  status: GraphicsStatus | null // null: no switch to show
  line: string // what the PC said, or what went wrong
  failed: boolean
}

/** Ask the PC for the state. `failed` false with no status: this PC has no switch to show (or the page was left). */
export async function askGraphics(api: ApiFn, opts: AskOpts = {}): Promise<GraphicsAnswer> {
  let r: PcRequest
  try {
    r = await askPc(api, STATUS_KIND, {}, opts)
  } catch (e) {
    return { status: null, line: (e as Error).message || NO_LUCK, failed: true }
  }
  if (r.status === 'failed') return { status: null, line: progressLine(r, 0), failed: true }
  return { status: r.status === 'done' ? statusOf(r.result) : null, line: '', failed: false }
}

/** Send the setting and follow the PC to the end. The answer has the state as it is now, and the PC's line when it
 *  has something to say: that the change waits for the next start, or what went wrong. Null when the page was left. */
export async function setGraphics(api: ApiFn, mode: Mode, opts: AskOpts = {}): Promise<GraphicsAnswer | null> {
  let r: PcRequest
  try {
    r = await askPc(api, SET_KIND, { mode }, opts)
  } catch (e) {
    return { status: null, line: (e as Error).message || NO_LUCK, failed: true }
  }
  if (r.status !== 'done' && r.status !== 'failed') return null
  const failed = r.status === 'failed'
  return { status: statusOf(r.result), line: failed ? progressLine(r, 0) : r.message, failed }
}
