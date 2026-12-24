// Gemini CLI. From its docs (Context7 /google-gemini/gemini-cli, 2026-12-19): `-p` runs headless and is appended to
// stdin, `-m`, `--approval-mode yolo`, `--allowed-mcp-server-names`, `-o stream-json`, `mcpServers.<name>.httpUrl` +
// `headers`.
//
// How a member starts (fix round 6, O-1). Measured on the pinned Gemini CLI 0.74.1 with a throwaway home, no sign-in
// and no way out of this PC (2026-12-22):
//   - A headless start in a folder that is not trusted ends at once ("Gemini CLI is not running in a trusted
//     directory", exit 55), as soon as there is a sign-in. Before that check, yolo is switched back to "default"
//     there and MCP servers are off.
//   - The settings file named by GEMINI_CLI_SYSTEM_SETTINGS_PATH is skipped ("Skipping system settings file ...
//     insecure") unless an administrator or SYSTEM owns its folder. ScrutifAI's folders are the user's, so that file
//     was never read.
//   - A folder's own `.gemini/settings.json` is read when the folder is trusted before the settings are loaded: with
//     GEMINI_CLI_TRUST_WORKSPACE=true in the environment. `--skip-trust` sets that same variable, but only after the
//     settings were loaded, so with the option alone the folder's settings are left out.
//   - Settings are read from the folder Gemini CLI starts in, not from a folder given with --include-directories (a
//     broken settings file planted there changed nothing), and `$NAME` in a settings value is filled from the
//     environment (the Authorization header arrived filled at a listener on this PC).
// So: the member starts in a folder of its own inside the team's private folder. ScrutifAI empties that folder and
// writes the settings into it before every start, and trusts it for that one start through the environment. Every
// way Gemini CLI offers means "this folder is trusted", and a trusted folder's settings, `.env` and commands are
// obeyed. The out folder is where a member writes, so it is never the folder a member starts in: it is given as a
// folder to work in. The token is not in the settings file, which the member can read: it comes from the environment.
// NOT run: a start with a real sign-in and a model call, and that `tools.exclude` (read in the program's text,
// marked there as going away in 1.0) keeps the shell and web tools off in a real run.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { toolBin } from '../agents/store.ts';
import { isModelId, isPlainValue } from '../agents/validate.ts';
import { memberKey, MEMBER_HEADER, TEAM_SERVER, type Harness } from './types.ts';

export const DEFAULT_GEMINI_MODEL = 'gemini';
const AUTH_ENV = 'SCRUTIFAI_AUTH';

export const gemini: Harness = {
  id: 'gemini',
  name: 'Gemini CLI',
  detect: (ctx) => toolBin(ctx, 'gemini'),
  models(ctx) {
    const p = join(ctx.home, '.gemini', 'settings.json');
    let id: string | undefined;
    try {
      const s = existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) : {};
      id = typeof s.model === 'string' ? s.model : typeof s.model?.name === 'string' ? s.model.name : undefined;
    } catch { /* unreadable settings: default model */ }
    // A name that is not plain (it becomes an argument) is not offered: the default model then.
    return isModelId(id) ? [{ id, name: `${id} (Gemini)`, harness: 'gemini' }]
      : [{ id: DEFAULT_GEMINI_MODEL, name: 'Gemini (default model)', harness: 'gemini' }];
  },
  plan(ctx, exe, m) {
    // Gemini CLI fills $NAME and ${NAME} in every settings value from the environment, and the token goes into the
    // environment: what the server sent is used only when it is plain.
    if (![m.token, m.runId, m.mcpUrl].every(isPlainValue)) {
      throw new Error('This member\'s sign-in or address cannot be used with Gemini CLI. Start the team again.');
    }
    // `--include-directories` is split at a comma.
    if (m.outDir.includes(',')) {
      // True in both cases (W-2): a comma in the home folder's own path is in every folder ScrutifAI could use.
      const start = 'Gemini CLI cannot use a folder with a comma in its path';
      throw new Error(ctx.home.includes(',') && m.outDir.startsWith(ctx.home)
        ? `${start}, and your home folder has one (${ctx.home}). Choose another agent for this member.`
        : `${start}, and this team's folder is ${m.outDir}. Start the team from a folder with no comma in its path, or choose another agent for this member.`);
    }
    // The member's own folder: empty at every start but for these settings (see the top of this file).
    const cwd = join(m.privDir, `gemini-${memberKey(m.label)}-cwd`);
    const settings = {
      mcpServers: { [TEAM_SERVER]: { httpUrl: m.mcpUrl, headers: { Authorization: `$${AUTH_ENV}`, [MEMBER_HEADER]: m.runId } } },
      tools: { exclude: ['run_shell_command', 'web_fetch', 'google_web_search'] },
    };
    const args = ['--include-directories', m.outDir, '--approval-mode', 'yolo', '--allowed-mcp-server-names', TEAM_SERVER, '-o', 'stream-json'];
    if (m.model && m.model !== DEFAULT_GEMINI_MODEL) args.push('-m', m.model);
    args.push('-p', 'Follow the instructions above.');
    return { file: exe, args, env: { GEMINI_CLI_TRUST_WORKSPACE: 'true', [AUTH_ENV]: `Bearer ${m.token}` }, cwd, freshDirs: [cwd],
      files: [{ path: join(cwd, '.gemini', 'settings.json'), content: JSON.stringify(settings, null, 2) + '\n' }] };
  },
};
