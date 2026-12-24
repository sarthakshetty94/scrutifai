// The helper kinds `graphics_status` and `graphics_set`: the app's Programs page says whether graphics card computers
// are on, off or not possible on this PC, and has the switch. The work is in local.ts (`graphicsStatus`,
// `setGraphics`) and the rules are in graphics.ts. Kept apart from helper.ts, as helper_apps.ts is. index.ts imports
// this file, which registers the kinds.
//
// Safety. A request comes from a web page, so the one thing taken from it is `mode`, and only when it is one of the
// three words auto, on and off. What goes back is the state in fixed words and fixed sentences: no line of the
// settings file, no name of a part and nothing Docker said.
//
// A change needs the part that starts computers started again, and that part ends every running computer when it
// starts. So `setGraphics` restarts it only when Docker lists no computer of this install. Otherwise only the setting
// is saved, and `up` makes the change at the next start.
import { isGraphicsMode, SET_SAY } from './graphics.ts';
import { registerKind, type KindHandler } from './helper.ts';
import { graphicsStatus, setGraphics } from './local.ts';

export const GRAPHICS_STATUS = 'graphics_status';
export const GRAPHICS_SET = 'graphics_set';

/** `graphics_status` {}: the setting, what the check of this start said, and whether graphics card computers are on.
 *  Changes nothing. */
export const graphicsStatusKind: KindHandler = async (_payload, call) => ({ result: await graphicsStatus(call.ctx) });

/** `graphics_set` {mode: "auto" | "on" | "off"}: save the setting and, when no computer runs, make the change now. */
export const graphicsSet: KindHandler = async (payload, call) => {
  const mode = payload.mode;
  if (!isGraphicsMode(mode)) return { ok: false, message: SET_SAY.bad };
  const r = await setGraphics(call.ctx, mode, { signal: call.signal });
  return { ok: r.ok, message: r.message, result: r.status };
};

export function registerGraphicsKinds(register: typeof registerKind = registerKind): void {
  register(GRAPHICS_STATUS, graphicsStatusKind);
  register(GRAPHICS_SET, graphicsSet);
}

registerGraphicsKinds();
