// opencode, for an API key or a local model (spec A2, A4-A6). NO MODEL CALL WAS MADE with it on the build PC. The
// config is the shape opencode-ai 1.19.5 takes, the version this repo measured (the retired built-in agent:
// `permission` object, `provider.<id>.options`, `mcp.<name>`, `{env:NAME}`). Only ScrutifAI's own copy at that exact
// version is ever run (agents/store.ts toolBin), never one on PATH: another version may read this config differently.
// Confirmed from the opencode source (Context7 /anomalyco/opencode, 2026-12-22): `opencode run --format json` reads
// the prompt from piped stdin when no message is given, and OPENCODE_CONFIG names a per-run config file.
//
// Where opencode looks for config, checked on 1.19.5 with `opencode debug config` and `opencode debug agent build`
// (2026-12-22, a throwaway home, no sign-in, no model call): the user's global config, then OPENCODE_CONFIG, then
// `opencode.json` in the working folder AND in the folders above it, then `.opencode/`, then OPENCODE_CONFIG_CONTENT.
// A planted `opencode.json` in the working folder turned `bash` on and added an MCP server. So a member never runs
// in a folder it (or another member) can write to between starts:
//   - its working folder is its own empty folder in the team's private folder, emptied before every start
//     (LaunchPlan.freshDirs), and the shared out folder is only allowed as an outside folder;
//   - XDG_CONFIG_HOME is another empty folder of its own, so the owner's own global opencode config is not read;
//   - OPENCODE_DISABLE_PROJECT_CONFIG=1 (checked: the planted file is then not read);
//   - OPENCODE_CONFIG_CONTENT repeats the member's limits (checked: it wins over the same keys of a project config);
//   - `--pure` and OPENCODE_DISABLE_CLAUDE_CODE=1: no plugins, no Claude Code files.
// NOT checked: that OPENCODE_DISABLE_PROJECT_CONFIG also skips a `.opencode` folder (the emptied folder covers it),
// and what a real model request lists as tools (docs/manual check before release).
//
// Measured on 1.19.5 (2026-11-04): a `tools` denial does nothing while "permission" is "allow", and a `tools` key next
// to a permission object breaks it. So a member gets a permission object with "*": "deny" first and the few things it
// may do after it: the last matching key wins. After an opencode upgrade, check again by reading the `tools` list of a
// real model request.
//
// opencode's own calls, read from the program text of 1.19.5 and run once with its real program in a throwaway home,
// every web request sent to a local logger that refused it (2026-12-22, `opencode models` and `opencode debug config`,
// no sign-in, no model call):
//   - A session's title and summaries use the title agent's model, else `small_model`, else a small model of the SAME
//     provider (a "haiku", "flash" or "nano" one), else the session's model. 1.19.5 has no fall-back to opencode's own
//     hosted provider. `small_model` is set to the member's model, so no other model of the provider is called either.
//   - `enabled_providers` holds the member's provider only: no other provider is loaded (the schema's words: "ONLY
//     these providers will be enabled").
//   - At every start opencode downloads its list of models from models.opencode.ai. Seen: two tries without
//     OPENCODE_DISABLE_MODELS_FETCH, none with it. A local model or another address is written out in the config and
//     needs no list, so the download is off for those ("Nothing leaves your PC"). A provider opencode knows itself
//     (Anthropic, OpenAI, OpenRouter) takes its models from that list: the download stays, or a model newer than the
//     list inside the package would not be found. It sends nothing of the user's.
//   - The update check reads opencode's GLOBAL config, which is an empty folder for a member, so `autoupdate: false`
//     in this file is not what stops it: OPENCODE_DISABLE_AUTOUPDATE=1 is. OPENCODE_DISABLE_LSP_DOWNLOAD=1 stops the
//     download of a language server when a member opens a code file.
// NOT proven here: what a real session sends. The request list of a first real run is the check (owner, MP1 to MP4).
//
// One config file per member in the team's private folder. It holds no secret: the API key and the member's ScrutifAI
// token come from the environment ({env:SCRUTIFAI_LLM_KEY}, {env:SCRUTIFAI_AUTH}).
import { join } from 'node:path';
import { readKeys, toolBin, type ProviderEntry } from '../agents/store.ts';
import { isModelId, isPlainValue } from '../agents/validate.ts';
import { memberKey, MEMBER_HEADER, TEAM_SERVER, type Harness } from './types.ts';

export interface Provider {
  name: string;
  /** opencode knows this provider itself: it only needs the key. */
  builtin?: boolean;
  /** The address when the user typed none (the local model servers). */
  baseUrl?: string;
  /** Where its model calls go, for the launcher's "is the internet back" check. */
  probe?: string;
}

/** The providers the Connect page offers (spec A1). `custom` is any other OpenAI-compatible address. */
export const PROVIDERS: Record<string, Provider> = {
  anthropic: { name: 'Anthropic', builtin: true, probe: 'https://api.anthropic.com' },
  openai: { name: 'OpenAI', builtin: true, probe: 'https://api.openai.com' },
  openrouter: { name: 'OpenRouter', builtin: true, probe: 'https://openrouter.ai' },
  ollama: { name: 'Ollama', baseUrl: 'http://127.0.0.1:11434/v1' },
  lmstudio: { name: 'LM Studio', baseUrl: 'http://127.0.0.1:1234/v1' },
  custom: { name: 'Other provider' },
};

/** What a team member may do: use its team tools, read and write in its own folder. No shell, no web, no subagents,
 *  nothing outside the folder. "*" must stay first. */
export const OPENCODE_PERMISSION: Record<string, 'allow' | 'deny'> = {
  '*': 'deny',
  read: 'allow',
  glob: 'allow',
  grep: 'allow',
  list: 'allow',
  edit: 'allow',
  todowrite: 'allow',
  todoread: 'allow',
  [`${TEAM_SERVER}_*`]: 'allow',
  bash: 'deny',
  webfetch: 'deny',
  websearch: 'deny',
  task: 'deny',
  external_directory: 'deny',
  // The owner's own ScrutifAI servers (from `connect`) have no member header: never for a team member, whatever the
  // owner's own opencode config allows. These stay last.
  'scrutifai_*': 'deny',
  'scrutifai-cloud_*': 'deny',
  'scrutifai-proto_*': 'deny',
};

/** The member's limits with the one outside folder it may use: the team's out folder. Rules are read in key order
 *  and the last match wins, so "*" is first in each list. Accepted by 1.19.5 (`opencode debug agent build`). */
export function memberPermission(outDir: string, platform: NodeJS.Platform = process.platform): Record<string, unknown> {
  const dir = outDir.replace(/[\\/]+$/, '');
  // A folder name with { or } could be read by opencode as something to fill in: such an out folder is not allowed.
  const forms = /[{}]/.test(dir) || !dir ? [] : platform === 'win32' ? [dir.replace(/\//g, '\\'), dir.replace(/\\/g, '/')] : [dir];
  const outside: Record<string, 'allow' | 'deny'> = { '*': 'deny' };
  for (const f of new Set(forms)) {
    const sep = f.includes('\\') ? '\\' : '/';
    outside[f] = 'allow';
    outside[`${f}${sep}*`] = 'allow';
    outside[`${f}${sep}**`] = 'allow';
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(OPENCODE_PERMISSION)) out[k] = k === 'external_directory' ? outside : v;
  return out;
}

/** The provider with this id, or undefined (never something inherited, like "constructor"). */
export const providerOf = (id: string): Provider | undefined => (Object.hasOwn(PROVIDERS, id) ? PROVIDERS[id] : undefined);

const KEY_ENV = 'SCRUTIFAI_LLM_KEY';
const AUTH_ENV = 'SCRUTIFAI_AUTH';

const trimUrl = (u: string) => u.replace(/\/+$/, '');
function originOf(url: string): string | undefined {
  try { return new URL(url).origin; } catch { return undefined; }
}

/** `openrouter/qwen/qwen3-coder` -> provider openrouter, model qwen/qwen3-coder. */
export function splitModel(id: string): { provider: string; model: string } | null {
  const i = id.indexOf('/');
  return i > 0 && i < id.length - 1 ? { provider: id.slice(0, i), model: id.slice(i + 1) } : null;
}

function providerConfig(id: string, def: Provider, entry: ProviderEntry, model: string): Record<string, unknown> {
  const key = entry.apiKey ? { apiKey: `{env:${KEY_ENV}}` } : {};
  if (def.builtin) return { options: { ...key } };
  return {
    npm: '@ai-sdk/openai-compatible', name: def.name,
    options: { baseURL: trimUrl(entry.baseUrl ?? def.baseUrl ?? ''), ...key },
    models: { [model]: { name: model } },
  };
}

export const opencode: Harness = {
  id: 'opencode',
  name: 'opencode',
  detect: (ctx) => toolBin(ctx, 'opencode'),
  models(ctx) {
    // Only what `plan` can run: a provider ScrutifAI knows, with its key (or, for a model server, its address).
    return Object.entries(readKeys(ctx)).flatMap(([id, entry]) => {
      const def = providerOf(id);
      if (!def || (def.builtin ? !entry.apiKey : !(entry.baseUrl ?? def.baseUrl))) return [];
      return entry.models.filter((m) => isModelId(`${id}/${m}`)).map((m) => ({
        id: `${id}/${m}`, name: `${m} (${def.name})`.slice(0, 80), harness: 'opencode',
      }));
    });
  },
  plan(ctx, exe, m) {
    const parts = splitModel(m.model);
    const def = parts ? providerOf(parts.provider) : undefined;
    if (!parts || !def) throw new Error(`${m.model} is not a model ScrutifAI connected. Connect it on the Connect page.`);
    const keys = readKeys(ctx);
    const entry = Object.hasOwn(keys, parts.provider) ? keys[parts.provider] : undefined;
    if (!entry || def.builtin && !entry.apiKey || !def.builtin && !(entry.baseUrl ?? def.baseUrl)) {
      throw new Error(`${def.name} is not connected on this computer. Connect it on the Connect page.`);
    }
    // Only a model that was saved on the Connect page (plain names only, store.ts readKeys) goes into the arguments
    // and the config: nothing else can bring a `"` or a `{env:...}` here.
    if (!isModelId(m.model) || !entry.models.includes(parts.model)) {
      throw new Error(`${m.model} is not a model ScrutifAI connected. Connect it on the Connect page.`);
    }
    // The member's token, run id and MCP address come from the server. They go into this config, or into the
    // environment opencode fills it from, and opencode fills {file:...} there too: plain values only.
    if (![m.token, m.runId, m.mcpUrl].every(isPlainValue)) {
      throw new Error('This member\'s sign-in or address cannot be used with opencode. Start the team again.');
    }
    // The out folder's path goes into the config too (a folder may have spaces and other signs, but not these).
    if (/[{}]/.test(m.outDir)) throw new Error('opencode cannot work in a folder with { or } in its name. Start ScrutifAI from another folder.');
    const key = memberKey(m.label);
    const file = join(m.privDir, `opencode-${key}.json`);
    // The owner's own opencode config is not for a team member (its MCP servers, its allow rules): opencode looks for
    // it in this folder, which is the member's own and empty at every start. Measured on 1.19.5 (re-review RR-3).
    const xdg = join(m.privDir, `opencode-${key}-config`);
    const permission = memberPermission(m.outDir, ctx.platform);
    const config = {
      $schema: 'https://opencode.ai/config.json',
      autoupdate: false,
      share: 'disabled',
      model: m.model,
      small_model: m.model,
      enabled_providers: [parts.provider],
      permission,
      provider: { [parts.provider]: providerConfig(parts.provider, def, entry, parts.model) },
      mcp: { [TEAM_SERVER]: { type: 'remote', url: m.mcpUrl, enabled: true,
        headers: { Authorization: `{env:${AUTH_ENV}}`, [MEMBER_HEADER]: m.runId } } },
    };
    return {
      file: exe,
      // No message argument: `opencode run` reads the prompt from stdin.
      args: ['run', '--pure', '--format', 'json', '--model', m.model],
      env: {
        OPENCODE_CONFIG: file,
        XDG_CONFIG_HOME: xdg,
        OPENCODE_DISABLE_PROJECT_CONFIG: '1',
        OPENCODE_DISABLE_CLAUDE_CODE: '1',
        OPENCODE_DISABLE_AUTOUPDATE: '1',
        OPENCODE_DISABLE_LSP_DOWNLOAD: '1',
        ...(def.builtin ? {} : { OPENCODE_DISABLE_MODELS_FETCH: '1' }),
        OPENCODE_CONFIG_CONTENT: JSON.stringify({ permission }),
        [AUTH_ENV]: `Bearer ${m.token}`, ...(entry.apiKey ? { [KEY_ENV]: entry.apiKey } : {}),
      },
      // Never the out folder: opencode reads `opencode.json` from its working folder and the folders above it.
      cwd: join(m.privDir, `opencode-${key}-cwd`),
      freshDirs: [join(m.privDir, `opencode-${key}-cwd`), xdg],
      files: [{ path: file, content: JSON.stringify(config, null, 2) + '\n' }],
      probeUrl: def.probe ?? originOf(entry.baseUrl ?? def.baseUrl ?? ''),
    };
  },
};
