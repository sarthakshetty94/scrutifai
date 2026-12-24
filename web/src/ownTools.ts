// The Connect page's box "Use ScrutifAI inside your own AI tool" (components/o1/OwnTools.tsx), in the open edition on
// the user's own PC: which AI tools the PC has, and adding ScrutifAI to one of them with one button. Both are requests
// to the host helper (api/routes/local.py, cli/src/helper.ts), contract C5 of the easy-start round:
//   connect_status {}                  -> result { tools: [{ id, name, found }] }, every tool the PC's command knows
//   connect_tool   { target: <id> }    -> done "ScrutifAI is added to {name}." or failed with NOT_ADDED
// The PC makes the tool's sign-in itself and never sends it here: nothing in this file reads or keeps one.
// No React or DOM import, so `node --test` can drive it. The texts are English keys: the box shows them through t().
import { openOnThisPc, type ToolId } from './connect.ts'
import { askPc, progressLine, type ApiFn, type AskOpts, type PcRequest } from './localAgents.ts'

export const STATUS_KIND = 'connect_status'
export const ADD_KIND = 'connect_tool'

/** The row of a tool that was added. The sentence to type stays in English: it is what the user types. */
export const ADDED_ROW = 'Added. Open {name} and type: Use ScrutifAI to …'
/** The PC's sentences for a tool it could not add (cli/src/helper_connect.ts), kept here so they are translated. */
export const NOT_ADDED = 'ScrutifAI could not add itself to {name} on this PC. Set it up by hand below.'
export const UNKNOWN_TOOL = 'ScrutifAI does not know that tool.'
/** The PC's sentence when the user has as many sign-ins as they may have (cli/src/helper_connect.ts TOO_MANY). It has
 *  no name or number in it, so the row shows it through t() as it came and it is translated. */
export const TOO_MANY = 'You have too many sign-ins for your tools. Revoke one in the list below, then try again.'
const NO_LUCK = 'That did not work. Try again.'

export interface OwnTool {
  id: string
  name: string
  found: boolean // the tool is on this PC
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object'
// The ids of cli/src/connect/targets.ts are plain words. Anything else never becomes a row or a request.
const PLAIN_ID = /^[a-z][a-z0-9-]{0,39}$/

/** The tools in a `connect_status` answer, in the PC's order, one row per tool. */
export function ownToolsOf(result: unknown): OwnTool[] {
  const list = isObj(result) && Array.isArray(result.tools) ? result.tools : []
  const seen = new Set<string>()
  const out: OwnTool[] = []
  for (const x of list) {
    if (!isObj(x) || typeof x.id !== 'string' || typeof x.name !== 'string' || typeof x.found !== 'boolean') continue
    if (!PLAIN_ID.test(x.id) || !x.name.trim() || seen.has(x.id)) continue
    seen.add(x.id)
    out.push({ id: x.id, name: x.name.trim().slice(0, 60), found: x.found })
  }
  return out
}

/** The tools this PC has first, then the rest, each group in the PC's order. */
export function foundFirst(tools: OwnTool[]): OwnTool[] {
  return [...tools.filter((x) => x.found), ...tools.filter((x) => !x.found)]
}

/** The `connect_tool` request. The field is `target`: `tool` means one of the four agent tools to the PC. */
export function addPayload(id: string): { target: string } {
  return { target: id }
}

/** Whether this page can ask the PC: the open edition, signed in, opened at an address on the PC itself. */
export function onThisPc(open: boolean, signedIn: boolean, pageUrl: string): boolean {
  return signedIn && openOnThisPc(open, pageUrl)
}

/** The by-hand tab for a tool of the PC's list. The ids are the same on both sides. A tool with no tab of its own
 *  on this page (Claude Desktop on the user's own PC, connect.ts toolsFor) gets the tab for any tool. */
export function tabFor(id: string, offered: readonly { id: ToolId }[]): ToolId | null {
  return offered.find((x) => x.id === id)?.id ?? offered.find((x) => x.id === 'any')?.id ?? null
}

/** A sentence and what goes into its {placeholders}, for t(). */
export interface Line {
  text: string
  vars?: Record<string, string>
}

/** What a row says when its tool was not added: the PC's own words. The contract's sentence for this tool is given as
 *  its key with the name apart, so it is shown in the reader's language. */
export function notAddedLine(r: PcRequest, name: string): Line {
  if (!r.message || r.message === NOT_ADDED.replace('{name}', name)) return { text: NOT_ADDED, vars: { name } }
  return { text: r.message }
}

export type Row =
  | { step: 'added' }
  // byHand: the PC answered that it could not, so the page opens the by-hand part at this tool's tab
  | { step: 'failed'; line: Line; byHand: boolean }

export interface ToolsAnswer {
  tools: OwnTool[] | null // null: no list to show
  line: string // what the box says in its place
  failed: boolean
}

/** Ask the PC which AI tools it has. While it has not answered, `opts.onUpdate` gets each state for progressLine,
 *  the same lines the agents box shows. */
export async function askTools(api: ApiFn, opts: AskOpts = {}): Promise<ToolsAnswer> {
  let r: PcRequest
  try {
    r = await askPc(api, STATUS_KIND, {}, opts)
  } catch (e) {
    return { tools: null, line: (e as Error).message || NO_LUCK, failed: true }
  }
  if (r.status === 'failed') return { tools: null, line: progressLine(r, 0), failed: true }
  if (r.status !== 'done') return { tools: null, line: '', failed: false } // the page was left
  const tools = foundFirst(ownToolsOf(r.result))
  return tools.length ? { tools, line: '', failed: false } : { tools: null, line: NO_LUCK, failed: true }
}

/** Ask the PC to add ScrutifAI to one tool, and give the row's new state. Null when the page was left. */
export async function addTool(api: ApiFn, tool: OwnTool, opts: AskOpts = {}): Promise<Row | null> {
  let r: PcRequest
  try {
    r = await askPc(api, ADD_KIND, addPayload(tool.id), opts)
  } catch (e) {
    return { step: 'failed', line: { text: (e as Error).message || NO_LUCK }, byHand: false }
  }
  if (r.status === 'done') return { step: 'added' }
  if (r.status === 'failed') return { step: 'failed', line: notAddedLine(r, tool.name), byHand: true }
  return null
}
