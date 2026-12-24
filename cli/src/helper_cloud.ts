// The helper kind `cloud_login` (contract C3). The app's "Connect to ScrutifAI servers" button sends it; this PC then
// signs in to ScrutifAI's servers in the browser (the device sign-in of login.ts) and adds the "scrutifai-cloud" entry
// to the AI tools found here, so an agent can use computers on this PC and on the servers side by side.
// Kept apart from helper.ts so that file can be replaced whole. index.ts imports this file, which registers the kind.
import { placeServers, runConnect } from './connect/index.ts';
import { CLOUD_SERVER } from './connect/targets.ts';
import { registerKind, type KindHandler } from './helper.ts';
import { deviceLogin } from './login.ts';
import { INTEGRATIONS_DIR } from './paths.ts';

export const CLOUD_LOGIN = 'cloud_login';

/** What stands before the sign-in link in the line the app shows. The page finds the link by these words
 *  (web/src/cloudConnect.ts LINK_LEAD, kept equal by a test there) and decides itself whether it may be clicked. */
export const LINK_LEAD = 'If no page opened, open this link:';

/** The line the app shows while the user signs in: the code to compare and, last, the link the servers gave, for when
 *  the browser did not open by itself. A link that is not one plain web address is left out. */
export function codeLine(code: string, link: string): string {
  const line = `Sign in on the page that opened in your browser. Check that it shows the code ${code}, then press Allow.`;
  return /^https?:\/\/[^\s]+$/.test(link) ? `${line} ${LINK_LEAD} ${link}` : line;
}

/** A sign-in error in words for the app. Addresses, network codes and a server's own words stay out: the handler
 *  prints those in the window that runs ScrutifAI. */
function plain(e: unknown): string {
  const m = e instanceof Error ? e.message : String(e);
  if (/cannot reach|could not start sign-in/.test(m)) {
    return "ScrutifAI's servers did not answer. They may be offline for now. Nothing was changed on this PC. Try again later.";
  }
  if (/cancelled/.test(m)) return 'The sign-in was cancelled in the browser. Nothing was changed on this PC.';
  if (/expired/.test(m)) return 'The sign-in was not finished in time. Nothing was changed on this PC. Press the button to try again.';
  if (/stopped/.test(m)) return 'The sign-in was stopped because ScrutifAI on this PC was closing. Nothing was changed.';
  return 'The sign-in did not work. Nothing was changed on this PC. Try again.';
}

export const cloudLogin: KindHandler = async (_payload, call) => {
  const { ctx } = call;
  await call.progress("Opening ScrutifAI's site in your browser.");
  try {
    await deviceLogin(ctx, {
      signal: call.signal,
      onCode: (code, link) => call.progress(codeLine(code, link)),
    });
  } catch (e) {
    ctx.out(`The sign-in to ScrutifAI's servers did not finish: ${e instanceof Error ? e.message : String(e)}`);
    throw new Error(plain(e));
  }
  // Signed in. The AI tools on this PC get the servers' entry. The entry for this PC is not touched: whoever connected
  // the agent wrote it, maybe with a token the CLI config does not hold.
  const tools: string[] = [];
  const servers = placeServers(ctx).filter((s) => s.place === 'cloud');
  // "scrutifai-cloud" next to ScrutifAI on this PC. With no local place in the config the servers are the one entry, "scrutifai".
  const entry = servers[0]?.name ?? CLOUD_SERVER;
  try {
    await call.progress('Signed in. Adding the servers to the AI tools on this PC.');
    const done = await runConnect(ctx, { servers, withToken: true, integrationsDir: INTEGRATIONS_DIR, dryRun: false });
    for (const t of done) if (t.ok && t.changed) tools.push(t.name);
  } catch (e) {
    ctx.out(`Could not add ${entry} to the AI tools on this PC: ${(e as Error).message}`);
  }
  const message = tools.length
    ? `Signed in to ScrutifAI's servers. Your agent can use the computers there as ${entry}. Added to: ${tools.join(', ')}. Restart a tool that was open.`
    : `Signed in to ScrutifAI's servers. No AI tool on this PC was changed. To add ${entry} to your tools later, run: npx scrutifai connect${entry === CLOUD_SERVER ? ' --place cloud' : ''}`;
  return { message, result: { entry, tools } };
};

export function registerCloudKinds(register: typeof registerKind = registerKind): void {
  register(CLOUD_LOGIN, cloudLogin);
}

registerCloudKinds();
