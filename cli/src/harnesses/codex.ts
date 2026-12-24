// OpenAI Codex CLI. UNTESTED LIVE: codex is not installed on the build PC. Flags confirmed from the Codex docs and
// source (Context7 /openai/codex, 2026-12-19): `codex exec` reads the prompt from stdin with `-`, `-c key=value` takes
// a dotted path and a TOML value, `mcp_servers.<name>.url` / `http_headers` / `env_http_headers` set a streamable HTTP
// server, `--sandbox workspace-write`, `--skip-git-repo-check`, `--json`. `approval_policy` is a config.toml key.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { toolBin } from '../agents/store.ts';
import { isModelId } from '../agents/validate.ts';
import type { Ctx } from '../env.ts';
import { MEMBER_HEADER, TEAM_SERVER, type Harness } from './types.ts';

export const DEFAULT_CODEX_MODEL = 'codex';

function configText(ctx: Ctx): string {
  const p = join(ctx.env.CODEX_HOME || join(ctx.home, '.codex'), 'config.toml');
  return existsSync(p) ? readFileSync(p, 'utf8') : '';
}

const toml = (v: string) => JSON.stringify(v);

export const codex: Harness = {
  id: 'codex',
  name: 'Codex',
  detect: (ctx) => toolBin(ctx, 'codex'),
  models(ctx) {
    // We do not guess OpenAI model names: offer the user's own default model.
    const m = /^\s*model\s*=\s*"([^"]+)"/m.exec(configText(ctx).split(/^\s*\[/m)[0]);
    // A name that is not plain (it becomes an argument) is not offered: the default model then.
    return m && isModelId(m[1]) ? [{ id: m[1], name: `${m[1]} (Codex)`, harness: 'codex' }]
      : [{ id: DEFAULT_CODEX_MODEL, name: 'Codex (default model)', harness: 'codex' }];
  },
  plan(ctx, exe, m) {
    const s = `mcp_servers.${TEAM_SERVER}`;
    const args = [
      'exec', '--skip-git-repo-check', '--json', '--sandbox', 'workspace-write',
      '-c', 'approval_policy="never"',
      '-c', `${s}.url=${toml(m.mcpUrl)}`,
      '-c', `${s}.http_headers={ "${MEMBER_HEADER}" = ${toml(m.runId)} }`,
      '-c', `${s}.env_http_headers={ "Authorization" = "SCRUTIFAI_AUTH" }`,
    ];
    // The user's own ScrutifAI servers (from `connect`) have no member header: switch them off for this agent.
    const own = configText(ctx);
    for (const name of ['scrutifai', 'scrutifai-proto', 'scrutifai-cloud']) {
      if (new RegExp(`^\\s*\\[\\s*mcp_servers\\.["']?${name}["']?\\s*\\]`, 'm').test(own)) args.push('-c', `mcp_servers.${name}.enabled=false`);
    }
    if (m.model && m.model !== DEFAULT_CODEX_MODEL) args.push('-m', m.model);
    args.push('-');
    return { file: exe, args, env: { SCRUTIFAI_AUTH: `Bearer ${m.token}` }, cwd: m.outDir, files: [] };
  },
};
