// The exact version of each agent tool ScrutifAI installs. A pinned version is one whose flags, config shape and
// sign-in this code was written against. `npm install` without a pin would install whatever is newest that day.
//
// All four were installed once into a scratch folder on 2026-12-22 with the command the helper uses
// (`npm install --prefix <folder> --no-fund --no-audit <package>@<version>`, npm 11.16.0) and each started with
// `--version`. What was checked from that install is written next to the code that relies on it. None was signed in
// to and none made a model call.
//   opencode 1.19.5 is the version the config and the permission object were measured on (1.19.6 is newer: not used).
//   The team launcher uses only this copy of opencode, never one found on PATH.
export const PINS = {
  claude: { name: '@anthropic-ai/claude-code', version: '2.1.355' },
  codex: { name: '@openai/codex', version: '0.179.0' },
  gemini: { name: '@google/gemini-cli', version: '0.74.1' },
  opencode: { name: 'opencode-ai', version: '1.19.5' },
} as const;
export type PinnedTool = keyof typeof PINS;
