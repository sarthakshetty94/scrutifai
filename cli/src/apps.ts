// `scrutifai apps`: the programs the computers of this PC can have. `apps` lists the packs with their sizes and what
// is installed, `apps add <name>` and `apps remove <name>` change the choice and build this PC's own desktop image
// again (image.ts). The same list goes to the app's own page (helper_apps.ts, `appsStatus`).
//
// A computer that is running keeps the image it started from: Docker does not change a running container. The next
// computer starts from the new image. The commands say so.
import { certState } from './cert.ts';
import type { Ctx } from './env.ts';
import { dk } from './docker.ts';
import { buildUnderWay, ensureImage, imageThere, LOCAL_IMAGE, packLine, readApps, SAY as IMAGE_SAY, type AppsState } from './image.ts';
import { dockerReady, NOT_SET_UP, readInstall, type Install } from './local.ts';
import { ChoiceError, findPack, imagesDir, loadPacks, PACK_ID, resolveChoice, sayable, type Choice, type Pack, type Packs } from './packs.ts';
import { join } from 'node:path';

export const SAY = {
  ownImage: (image: string) => `This install uses a set of programs of its own (${image}), so they are not chosen here. To choose them here, start it with: npx scrutifai start --apps recommended`,
  notStarted: (names: string) => `ScrutifAI has not been started on this PC yet. Start it once first: npx scrutifai start --apps ${names}`,
  notSetUpYet: 'ScrutifAI is not set up on this PC yet. Start it and choose: npx scrutifai start',
  keep: 'Computers that are running now keep the programs they started with. New computers get the new set.',
  already: (name: string) => `${name} is already on your computers.`,
  notChosen: (name: string) => `${name} is not one of your programs.`,
  needed: (by: Pack, name: string) => `${by.name} needs ${name}. Remove ${by.name} first: npx scrutifai apps remove ${by.id}`,
  noName: (verb: string) => `Give the name of a program, for example: npx scrutifai apps ${verb} beta`,
  usage: 'The apps command takes add or remove, or nothing for the list: npx scrutifai apps',
  always: 'Every computer also has a browser, LibreOffice, Python and the everyday tools.',
  dockerStopped: 'Docker is not running on this PC. Start Docker, then choose the programs of your computers.',
  goneOff: (id: string) => `${id} is no longer in ScrutifAI's list. It was taken off your choice.`,
} as const;

/** The image an install's computers start from, when it is not this PC's own one: a developer's choice in its .env. */
export function ownImageOf(inst: { env: Record<string, string> }): string | null {
  const image = inst.env.SCRUTIFAI_DESKTOP_IMAGE || LOCAL_IMAGE;
  return image === LOCAL_IMAGE ? null : image;
}

export interface PackStatus {
  id: string; name: string; summary: string; category: string; size_mb: number; recommended: boolean; tested: boolean;
  needs: string[];
  /** Part of the choice, or needed by a pack that is. */
  chosen: boolean;
  /** In the image the next computer starts from. */
  installed: boolean;
  /** Chosen, but it could not be installed the last time. */
  failed: boolean;
}

export interface AppsStatus {
  /** false: the programs cannot be chosen here. `reason` says why, in a sentence for the person. */
  available: boolean;
  reason: string;
  /** null: nothing was chosen yet. custom: a list of the owner's own. */
  choice: 'recommended' | 'basic' | 'custom' | null;
  /** This PC's own image is built. */
  image: boolean;
  /** A build that is under way, with the line it last said. */
  building: { line: string } | null;
  /** The disk space of the Recommended choice, 0 when it was not measured. */
  recommended_mb: number;
  /** Every pack, by kind and then by name. */
  packs: PackStatus[];
}

const ordered = (packs: Packs): Pack[] => [...packs.values()].sort((a, b) => a.category.localeCompare(b.category) || a.name.localeCompare(b.name));
const kindOf = (c: Choice | undefined): AppsStatus['choice'] => (c === undefined ? null : Array.isArray(c) ? (c.length ? 'custom' : 'basic') : c);
/** The packs of a saved choice. A choice that no longer fits the packs (a pack was taken away) counts as none. */
function wantedOf(choice: Choice | undefined, packs: Packs): string[] {
  if (choice === undefined) return [];
  try { return resolveChoice(Array.isArray(choice) ? choice.filter((id) => packs.has(id)) : choice, packs); } catch { return []; }
}

interface Look { packs: Packs; inst: Install | null; state: AppsState; reason: string }

/** The packs, the install and its saved choice, with the reason when the choice cannot be changed here. */
function look(ctx: Ctx): Look {
  const images = imagesDir(ctx);
  const packs = images ? loadPacks(join(images, 'packs')) : new Map<string, Pack>();
  const inst = readInstall(ctx);
  const own = inst ? ownImageOf(inst) : null;
  const reason = !images ? IMAGE_SAY.noList : !inst ? NOT_SET_UP : own ? SAY.ownImage(own) : '';
  return { packs, inst, state: inst && !own ? readApps(inst.dir) : {}, reason };
}

/** What the list of programs shows. It changes nothing and builds nothing. */
export async function appsStatus(ctx: Ctx): Promise<AppsStatus> {
  const seen = look(ctx);
  const { packs, inst, state } = seen;
  const docker = ctx.which('docker');
  // Docker installed but not running: nothing can be learned or changed, and the list says so
  const stopped = Boolean(inst && !seen.reason && docker && (await dk(ctx, docker, ['info', '--format', '{{.ServerVersion}}'])).code !== 0);
  const reason = seen.reason || (stopped ? SAY.dockerStopped : '');
  const image = Boolean(inst && !reason && docker && await imageThere(ctx, docker, state.built));
  const wanted = new Set(wantedOf(state.choice, packs));
  const installed = new Set(image ? state.built?.packs ?? [] : []);
  const failed = new Set(image ? state.built?.failed ?? [] : []);
  const rec = wantedOf('recommended', packs).map((id) => packs.get(id)!.sizeMb);
  const building = inst ? buildUnderWay(inst.dir) : null;
  return {
    available: !reason, reason, choice: kindOf(state.choice), image,
    building: building ? { line: building.line } : null,
    recommended_mb: rec.every((s) => s > 0) ? rec.reduce((a, b) => a + b, 0) : 0,
    packs: ordered(packs).map((p) => ({
      id: p.id, name: p.name, summary: p.summary, category: p.category, size_mb: p.sizeMb, recommended: p.recommended,
      tested: p.tested, needs: p.needs, chosen: wanted.has(p.id), installed: installed.has(p.id), failed: failed.has(p.id) && !installed.has(p.id),
    })),
  };
}

const CHOICE_WORDS = { recommended: 'Recommended', basic: 'Basic', custom: 'your own list' } as const;

async function list(ctx: Ctx): Promise<number> {
  const s = await appsStatus(ctx);
  const { packs } = look(ctx);
  if (!packs.size) { ctx.out(IMAGE_SAY.noList); return 1; }
  ctx.out(`The programs your computers can have.${s.available ? (s.choice ? ` Your choice now: ${CHOICE_WORDS[s.choice]}.` : ' Nothing is chosen yet.') : ''}`);
  ctx.out('');
  const width = Math.max(...s.packs.map((p) => p.id.length));
  let category = '';
  const seen = new Set<string>();
  for (const p of s.packs) {
    if (p.category !== category) { category = p.category; ctx.out(category); }
    const mark = p.installed ? 'installed' : p.failed ? 'failed' : p.chosen ? 'chosen' : '';
    seen.add(mark);
    ctx.out(`  ${mark.padEnd(9)}  ${p.id.padEnd(width)}  ${packLine(packs.get(p.id)!, packs)}`);
  }
  ctx.out('');
  ctx.out(SAY.always);
  if (!s.available) { ctx.out(s.reason === NOT_SET_UP ? SAY.notSetUpYet : s.reason); return 0; }
  ctx.out('Add a program:     npx scrutifai apps add <name>');
  ctx.out('Remove a program:  npx scrutifai apps remove <name>');
  if (seen.has('failed')) ctx.out('"failed" programs could not be installed the last time. Try one again with: npx scrutifai apps add <name>');
  if (seen.has('chosen')) ctx.out('"chosen" programs are set up the next time ScrutifAI starts: npx scrutifai start');
  if (s.building) ctx.out(`The programs are being set up now${s.building.line ? `: ${s.building.line}` : '.'}`);
  return 0;
}

/** `scrutifai apps [add|remove <name>...]`. The exit code: 0 when the computers have what was asked. */
export async function appsCommand(ctx: Ctx, args: string[], o: { signal?: AbortSignal } = {}): Promise<number> {
  const [verb, ...names] = args;
  if (verb === undefined) return list(ctx);
  if (verb !== 'add' && verb !== 'remove') { ctx.out(SAY.usage); return 1; }
  if (!names.length) { ctx.out(SAY.noName(verb)); return 1; }
  const { packs, inst, state, reason } = look(ctx);
  if (reason || !inst) { ctx.out(reason); return 1; }
  const asked: Pack[] = [];
  // remove: an id that is in the saved choice but no longer in the list (a newer ScrutifAI dropped the program)
  const gone: string[] = [];
  for (const typed of names) {
    const p = findPack(packs, typed);
    const id = typed.trim().toLowerCase();
    if (!p && verb === 'remove' && PACK_ID.test(id) && Array.isArray(state.choice) && state.choice.includes(id)) {
      if (!gone.includes(id)) gone.push(id);
      continue;
    }
    if (!p) { ctx.out(IMAGE_SAY.unknown(sayable(typed))); return 1; }
    if (!asked.includes(p)) asked.push(p);
  }
  // The choice as a list of its own: Recommended becomes the packs it stands for.
  const now = wantedOf(state.choice, packs);
  const listed = Array.isArray(state.choice) ? state.choice.filter((id) => packs.has(id)) : now;
  const docker = ctx.which('docker');
  const image = Boolean(docker && await imageThere(ctx, docker, state.built));
  const installed = new Set(image ? state.built?.packs ?? [] : []);
  let next: Choice | undefined = state.choice;
  let retry = false;
  if (verb === 'add') {
    const there = asked.filter((p) => installed.has(p.id));
    for (const p of there) ctx.out(SAY.already(p.name));
    if (there.length === asked.length) return 0;
    const fresh = asked.filter((p) => !now.includes(p.id)).map((p) => p.id);
    if (fresh.length) next = [...listed, ...fresh];
    // A chosen pack that could not be installed the last time is tried again.
    retry = true;
  } else {
    const going = new Set(asked.map((p) => p.id));
    const staying = listed.filter((id) => !going.has(id));
    let any = false;
    for (const p of asked) {
      const by = staying.find((id) => wantedOf([id], packs).includes(p.id));
      if (by) { ctx.out(SAY.needed(packs.get(by)!, p.name)); return 1; }
      if (!listed.includes(p.id)) ctx.out(SAY.notChosen(p.name)); else any = true;
    }
    for (const id of gone) ctx.out(SAY.goneOff(id));
    if (!any && !gone.length) return 0;
    next = staying.length ? staying : 'basic';
  }
  if (certState(join(inst.dir, 'certs')) !== 'ready') {
    ctx.out(SAY.notStarted(Array.isArray(next) ? next.join(',') : next ?? 'recommended'));
    return 1;
  }
  const ready = await dockerReady(ctx, `npx scrutifai apps ${verb} ${asked.map((p) => p.id).join(' ')}`);
  if (!ready) return 1;
  let r: Awaited<ReturnType<typeof ensureImage>>;
  try {
    r = await ensureImage(ctx, ready.docker, inst, { apps: next, retry, signal: o.signal });
  } catch (e) {
    if (!(e instanceof ChoiceError)) throw e;
    ctx.out(e.message);
    return 1;
  }
  if (!r.ok) {
    if (r.stopped) ctx.out('Stopped. Your computers keep the programs they had.');
    return 1;
  }
  if (r.built) ctx.out(SAY.keep);
  return verb === 'add' && asked.some((p) => r.failed.includes(p.id)) ? 1 : 0;
}
