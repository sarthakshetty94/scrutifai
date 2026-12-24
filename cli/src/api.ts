// A thin fetch client for the ScrutifAI API with the `scr_` token.
export class ApiError extends Error {
  status: number;
  body: unknown;
  constructor(status: number, message: string, body: unknown) {
    super(message);
    this.status = status;
    this.body = body;
  }
}

export interface Api {
  get<T = any>(path: string): Promise<T>;
  post<T = any>(path: string, body?: unknown): Promise<T>;
}

function detailOf(body: unknown): string {
  if (body && typeof body === 'object') {
    const b = body as Record<string, unknown>;
    if (typeof b.detail === 'string') return b.detail;
    if (typeof b.error_description === 'string') return b.error_description;
    if (typeof b.error === 'string') return b.error;
    if (b.detail) return JSON.stringify(b.detail);
  }
  return typeof body === 'string' ? body.slice(0, 300) : '';
}

/** No call waits for ever on a server that stopped answering (every route answers at once: none is a long poll). */
export const API_TIMEOUT_MS = 120_000;

/** `signIn` is what a 401 tells the user to do. It depends on the place (config.ts signInAdvice). */
export function apiClient(base: string, token?: string, signIn = 'run: npx scrutifai login', timeoutMs: number = API_TIMEOUT_MS): Api {
  const call = async (method: string, path: string, body?: unknown) => {
    const headers: Record<string, string> = { accept: 'application/json' };
    if (token) headers.authorization = `Bearer ${token}`;
    if (body !== undefined) headers['content-type'] = 'application/json';
    let res: Response;
    try {
      res = await fetch(base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs) });
    } catch (e) {
      if ((e as Error).name === 'TimeoutError') throw new ApiError(0, `ScrutifAI at ${base} did not answer in time. Try again.`, null);
      throw new ApiError(0, `cannot reach ScrutifAI at ${base} (${(e as Error).message})`, null);
    }
    const text = await res.text();
    let parsed: unknown = text;
    try { parsed = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
    if (!res.ok) {
      const why = res.status === 401 ? `not signed in (${signIn})` : detailOf(parsed) || res.statusText;
      throw new ApiError(res.status, `${method} ${path} failed (${res.status}): ${why}`, parsed);
    }
    return parsed as any;
  };
  return { get: (p) => call('GET', p), post: (p, b) => call('POST', p, b ?? {}) };
}
