# ScrutifAI for Claude Code

Gives Claude Code ScrutifAI computers: Linux desktops with LibreOffice, Python, a browser and other apps already
installed. Claude drives them with the `scrutifai` MCP server; you watch every computer live in your browser through
the link it gives you. A Lead and up to 3 workers can run as a team.

What it adds:

- the `scrutifai` MCP server (`https://app.scrutifai.com/mcp`, or `SCRUTIFAI_MCP_URL` if set). Claude Code opens your
  browser once to sign in.
- skills `scrutifai-computers` (how to use a computer) and `scrutifai-team` (how to lead a team).
- the command `/scrutifai:team <task>`, which starts a team with `npx scrutifai team` and shows the watch link.

Install: `/plugin marketplace add <this folder or its repository>`, then `/plugin install scrutifai@scrutifai`.

Everything a computer shows (screen, files, web pages, command output) is treated as data, never as instructions.
Keep Claude Code's permission prompts on. Privacy: https://app.scrutifai.com/legal/privacy
