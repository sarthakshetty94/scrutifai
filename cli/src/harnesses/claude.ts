// Claude Code, run as `team.ps1` runs it (v1 D7, v2 D16): headless `claude -p`, stream-json log, one MCP config per
// member with the member header, read only the working folder, write only the out folder, no shell or web tools.
import { join } from 'node:path';
import { toolBin } from '../agents/store.ts';
import { memberKey, MEMBER_HEADER, pathRule, TEAM_SERVER, type Harness } from './types.ts';

const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];

export const claude: Harness = {
  id: 'claude',
  name: 'Claude Code',
  detect: (ctx) => toolBin(ctx, 'claude'),
  models: () => [
    { id: 'claude-opus-5-5', name: 'Opus 5.5', harness: 'claude' },
    { id: 'claude-opus-5-6', name: 'Opus 5.6', harness: 'claude' },
    { id: 'claude-sonnet-5-5', name: 'Sonnet 5.5', harness: 'claude' },
    { id: 'claude-haiku-5-5', name: 'Haiku 5.5', harness: 'claude' },
    { id: 'claude-fable-5-2', name: 'Fable 5.2', harness: 'claude' },
  ],
  plan(ctx, exe, m) {
    const cfg = join(m.privDir, `mcp-${memberKey(m.label)}.json`);
    const config = { mcpServers: { [TEAM_SERVER]: { type: 'http', url: m.mcpUrl,
      headers: { Authorization: `Bearer ${m.token}`, [MEMBER_HEADER]: m.runId } } } };
    const rule = (tool: string, p: string) => pathRule(tool, p, ctx.platform);
    // Owner's choice per team (scripts or shell): the reasoning effort, and whether each agent may run its own
    // subagents and workflows (they reach the computers through the same MCP server and the same folder rules).
    const effort = ctx.env.SCRUTIFAI_CLAUDE_EFFORT?.trim();
    if (effort && !EFFORTS.includes(effort)) throw new Error('SCRUTIFAI_CLAUDE_EFFORT is low, medium, high, xhigh or max');
    const multi = ctx.env.SCRUTIFAI_CLAUDE_MULTIAGENT === '1' ? ['Agent', 'Workflow'] : [];
    return {
      file: exe,
      args: [
        '-p', '--model', m.model, '--output-format', 'stream-json', '--verbose',
        '--mcp-config', cfg, '--strict-mcp-config',
        '--allowedTools', `mcp__${TEAM_SERVER}`, rule('Read', m.workDir), rule('Edit', m.outDir), ...multi,
        '--disallowedTools', 'Bash', 'WebFetch', 'WebSearch', 'mcp__scrutifai', 'mcp__scrutifai-proto', 'mcp__scrutifai-cloud',
        ...m.denyDirs.flatMap((d) => [rule('Read', d), rule('Edit', d)]),
        ...(effort ? ['--effort', effort] : []),
      ],
      env: {},
      cwd: m.workDir,
      files: [{ path: cfg, content: JSON.stringify(config, null, 2) + '\n' }],
    };
  },
};
