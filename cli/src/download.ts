// Downloading the parts of ScrutifAI that are not on the PC (release.ts names them), with `docker pull`.
//
// Safety. The only names ever downloaded are the release's own: this file takes a part ('server', 'egress', 'base')
// and builds the name itself from the checked release. No name from a request, a web page, a settings file or a pack
// reaches the Docker call. The call is an argument list with no shell: `pull <name>`, or `pull <name>@<digest>` and
// then `tag <name>@<digest> <name>` when the release has the part's digest.
//
// A download that fails changes nothing: what Docker already fetched stays in its store, and the next start goes on
// from there.
import { dk, lastLines } from './docker.ts';
import type { Ctx } from './env.ts';
import { sizeText } from './packs.ts';
import { checkRelease, partName, PARTS, pullRef, type Part, type Release } from './release.ts';

/** The parts in a person's words. */
export const WHAT: Readonly<Record<Part, string>> = {
  server: 'the app itself',
  egress: 'the internet gate for your computers',
  base: 'the starting set of programs for your computers',
};

export const SAY = {
  downloading: (k: number, n: number, part: Part, mb: number) =>
    `Downloading ScrutifAI, part ${k} of ${n}: ${WHAT[part]}${mb ? `, about ${sizeText(mb)}` : ''}. This is done once.`,
  noInternet: 'ScrutifAI could not be downloaded: the place it comes from did not answer. Check that this PC is on the internet.',
  notPublished: (version: string) => `ScrutifAI could not be downloaded: version ${version} is not there to download. Install the newest ScrutifAI.`,
  diskFull: 'ScrutifAI could not be downloaded: there is not enough free disk space. Free some space on this PC, or give Docker more in its settings.',
  failed: 'ScrutifAI could not be downloaded. Docker said:',
  again: 'To try again, start ScrutifAI again.',
} as const;

/** How often a long step says that it still runs. */
export const TIMING = { stillMs: 5 * 60_000 };
export const stillLine = (line: string, minutes: number): string =>
  `${line}${/[.!?]$/.test(line) ? '' : '.'} Still working: ${minutes} minute${minutes === 1 ? '' : 's'} on this step.`;

const DISK_FULL = /no space left on device|not enough (?:free )?(?:disk )?space|disk quota exceeded/i;
const NO_INTERNET = /no such host|dial tcp|i\/o timeout|connection refused|connection reset|network is unreachable|tls handshake timeout|client\.timeout|context deadline exceeded|temporary failure in name resolution|server misbehaving|proxyconnect/i;
const NOT_THERE = /manifest unknown|not found|pull access denied|repository does not exist|name unknown|access to the resource is denied|unauthorized/i;

export type DownloadResult = { ok: true } | { ok: false; stopped?: true; lines: string[]; hint?: string };

export interface DownloadOptions {
  signal?: AbortSignal;
  /** Where the lines for the person go (default: ctx.out). */
  say?: (line: string) => void;
  /** Say every few minutes that a long download still runs. Not for the app's page, which has such a line of its own. */
  still?: boolean;
}

/** Download these parts of the release, one after the other. It says one line a part. A failure is not said here:
 *  the caller gets its sentences (`lines`, and `hint` for what to do next). */
export async function downloadParts(ctx: Ctx, docker: string, release: Release, parts: Part[], o: DownloadOptions = {}): Promise<DownloadResult> {
  checkRelease(release);
  if (!release.registry) throw new Error('this copy of ScrutifAI has nowhere to download from');
  for (const part of parts) if (!PARTS.includes(part)) throw new Error(`not a part of ScrutifAI: ${String(part)}`);
  const say = o.say ?? ctx.out;
  const failed = (said: string): DownloadResult => ({
    ok: false, hint: SAY.again,
    lines: DISK_FULL.test(said) ? [SAY.diskFull] : NO_INTERNET.test(said) ? [SAY.noInternet]
      : NOT_THERE.test(said) ? [SAY.notPublished(release.version)] : [SAY.failed, lastLines(said)],
  });
  for (const [n, part] of parts.entries()) {
    if (o.signal?.aborted) return { ok: false, stopped: true, lines: [] };
    const line = SAY.downloading(n + 1, parts.length, part, release.sizes[part] ?? 0);
    say(line);
    const since = Date.now();
    const still = o.still ? setInterval(() => say(stillLine(line, Math.floor((Date.now() - since) / 60_000))), TIMING.stillMs) : undefined;
    try {
      const name = partName(release, part);
      const ref = pullRef(release, part);
      const got = await dk(ctx, docker, ['pull', ref], { signal: o.signal });
      if (o.signal?.aborted) return { ok: false, stopped: true, lines: [] };
      if (got.code !== 0) return failed(got.stderr || got.stdout);
      if (ref !== name) {
        // Fetched by its digest: it has no name yet. The name is given here, on this PC.
        const named = await dk(ctx, docker, ['tag', ref, name], { signal: o.signal });
        if (o.signal?.aborted) return { ok: false, stopped: true, lines: [] };
        if (named.code !== 0) return { ok: false, lines: [SAY.failed, lastLines(named.stderr || named.stdout)], hint: SAY.again };
      }
    } finally { clearInterval(still); }
  }
  return { ok: true };
}
