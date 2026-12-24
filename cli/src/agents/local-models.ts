// Local model servers on this PC (spec A5) and the helper kind `list_local_models`: Ollama on 127.0.0.1:11434,
// LM Studio on 127.0.0.1:1234, and any other OpenAI-compatible address the user typed.
import { PROVIDERS } from '../harnesses/opencode.ts';
import { isBaseUrl, isModelId, SAY } from './validate.ts';
import type { HelperCall, KindResult } from './types.ts';

export interface LocalServer { id: string; name: string; baseUrl: string; running: boolean; models: string[] }

const TIMEOUT_MS = 2000;
const names = (list: unknown, key: string): string[] =>
  (Array.isArray(list) ? list : []).map((m) => (m && typeof m === 'object' ? (m as Record<string, unknown>)[key] : null))
    // A model server's answer is checked like a request: only plain model names are listed or used.
    .filter(isModelId).slice(0, 200);

async function ask(fetchFn: typeof fetch, url: string, pick: (body: any) => string[]): Promise<{ running: boolean; models: string[] }> {
  try {
    const res = await fetchFn(url, { signal: AbortSignal.timeout(TIMEOUT_MS), headers: { accept: 'application/json' } });
    if (!res.ok) return { running: false, models: [] };
    return { running: true, models: pick(await res.json()) };
  } catch { return { running: false, models: [] }; }
}

/** Ollama and LM Studio, then the typed address when given. A server that does not answer is `running: false`. */
export async function localModels(fetchFn: typeof fetch, baseUrl?: string): Promise<LocalServer[]> {
  const openai = (b: any) => names(b?.data, 'id');
  const jobs: Promise<LocalServer>[] = [
    ask(fetchFn, 'http://127.0.0.1:11434/api/tags', (b) => names(b?.models, 'name'))
      .then((r) => ({ id: 'ollama', name: PROVIDERS.ollama.name, baseUrl: PROVIDERS.ollama.baseUrl!, ...r })),
    ask(fetchFn, `${PROVIDERS.lmstudio.baseUrl}/models`, openai)
      .then((r) => ({ id: 'lmstudio', name: PROVIDERS.lmstudio.name, baseUrl: PROVIDERS.lmstudio.baseUrl!, ...r })),
  ];
  if (baseUrl) jobs.push(ask(fetchFn, `${baseUrl}/models`, openai).then((r) => ({ id: 'custom', name: PROVIDERS.custom.name, baseUrl, ...r })));
  return Promise.all(jobs);
}

/** Helper kind `list_local_models` {baseUrl?}. */
export async function listLocalModels(payload: Record<string, unknown>, call: HelperCall): Promise<KindResult> {
  const typed = typeof payload.baseUrl === 'string' ? payload.baseUrl.trim().replace(/\/+$/, '') : '';
  if (typed && !isBaseUrl(typed)) throw new Error(SAY.baseUrl);
  return { result: { servers: await localModels(call.deps.fetch, typed || undefined) } };
}
