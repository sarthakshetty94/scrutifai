// Sign-in with the OAuth device flow (RFC 8628) against the contract in the ship plan ("Auth"):
// POST /oauth/device -> {device_code, user_code, verification_uri, interval, expires_in}; the user opens
// <web>/device, signs in and presses Allow; POST /oauth/token (grant_type device_code) -> {access_token: "scr_..."}.
// Both requests are form-encoded with client_id, as RFC 8628 and RFC 6749 require.
// Plain `login` signs in to the cloud place (ScrutifAI's servers). ScrutifAI on this PC answers the same flow: `scrutifai up`
// saves its place with no token (the app's own sign-in is a cookie), so the commands that need one ask this PC for it.
import { loadConfig, savePlace, type PlaceName } from './config.ts';
import type { Ctx } from './env.ts';

export const CLIENT_ID = 'scrutifai-cli';
/** Checks in a row that may get no answer before the sign-in gives up (a short drop while the user is in the browser). */
const MISSED_CHECKS = 5;
const DEVICE_GRANT = 'urn:ietf:params:oauth:grant-type:device_code';

async function postForm(url: string, form: Record<string, string>): Promise<{ status: number; body: any }> {
  let res: Response;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      body: new URLSearchParams(form).toString(),
    });
  } catch (e) {
    throw new Error(`cannot reach ScrutifAI at ${new URL(url).origin} (${(e as Error).message})`);
  }
  const text = await res.text();
  let body: any = {};
  try { body = text ? JSON.parse(text) : {}; } catch { body = { error: text.slice(0, 200) }; }
  return { status: res.status, body };
}

export interface DeviceLoginOpts {
  sleep?: (ms: number) => Promise<void>;
  /** Told the code the browser page shows, once the sign-in has started (the host helper shows it in the app). */
  onCode?: (userCode: string, link: string) => void | Promise<void>;
  /** Stops the wait for the browser. */
  signal?: AbortSignal;
  /** Where to sign in. Default: ScrutifAI's servers. */
  place?: PlaceName;
}

export async function deviceLogin(ctx: Ctx, opts: DeviceLoginOpts = {}): Promise<string> {
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const place = opts.place ?? 'cloud';
  const again = place === 'cloud' ? 'npx scrutifai login' : 'npx scrutifai login --place local';
  const cfg = loadConfig(ctx, place);
  let start: { status: number; body: any };
  try {
    start = await postForm(`${cfg.api}/oauth/device`, { client_id: CLIENT_ID, client_name: 'ScrutifAI CLI' });
  } catch (e) {
    if (place === 'local') throw new Error('ScrutifAI on this PC did not answer. Start it with: npx scrutifai start');
    throw e;
  }
  if (start.status !== 200 || !start.body.device_code) {
    throw new Error(`could not start sign-in (${start.status}): ${start.body.error_description ?? start.body.detail ?? start.body.error ?? 'no device code'}`);
  }
  const d = start.body as { device_code: string; user_code: string; verification_uri: string;
    verification_uri_complete?: string; interval?: number; expires_in?: number };
  const link = d.verification_uri_complete ?? d.verification_uri;
  ctx.out('');
  ctx.out(place === 'cloud'
    ? `Sign in to ScrutifAI in your browser: ${link}`
    : `Let this command work with ScrutifAI on this PC. A page opens in your browser: ${link}`);
  ctx.out(`Check that it shows this code, then press Allow:  ${d.user_code}`);
  ctx.out('');
  ctx.openUrl(link);
  await opts.onCode?.(d.user_code, link);
  let interval = Math.max(0, d.interval ?? 5) * 1000;
  const deadline = Date.now() + Math.max(1, d.expires_in ?? 900) * 1000;
  let missed = 0;
  while (Date.now() < deadline) {
    if (opts.signal?.aborted) throw new Error('sign-in was stopped');
    await sleep(interval);
    let r: { status: number; body: any };
    try {
      r = await postForm(`${cfg.api}/oauth/token`, { grant_type: DEVICE_GRANT, device_code: d.device_code, client_id: CLIENT_ID });
      missed = 0;
    } catch (e) {
      if (++missed >= MISSED_CHECKS) throw e;
      continue;
    }
    if (r.status === 200 && typeof r.body.access_token === 'string') {
      savePlace(ctx, place, { ...loadConfig(ctx, place), token: r.body.access_token });
      ctx.out('Signed in.');
      return r.body.access_token;
    }
    const err = r.body.error;
    if (err === 'authorization_pending') continue;
    if (err === 'slow_down') { interval += 5000; continue; }
    if (err === 'access_denied') throw new Error('sign-in was cancelled in the browser');
    if (err === 'expired_token') throw new Error(`the sign-in code expired; run: ${again}`);
    throw new Error(`sign-in failed (${r.status}): ${r.body.error_description ?? err ?? r.body.detail ?? 'unknown error'}`);
  }
  throw new Error('the sign-in code expired; run: npx scrutifai login');
}

export function logout(ctx: Ctx, place: PlaceName = 'cloud'): boolean {
  const cfg = loadConfig(ctx, place);
  const had = Boolean(cfg.token);
  savePlace(ctx, place, { ...cfg, token: undefined });
  return had;
}
