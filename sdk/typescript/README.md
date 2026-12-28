# ScrutifAI for TypeScript and JavaScript

Give your code and your AI agents their own computers: Linux desktops with LibreOffice, Python and many other apps.
Watch them work live in the browser. ESM, no dependencies, uses the built-in `fetch` (Node 20+, Deno, Bun).

The kit is not on npm yet. Build it from the repository, then install the file it makes in your own project:

```bash
git clone https://github.com/scrutifai/scrutifai
cd scrutifai/sdk/typescript
npm ci
npm pack                       # makes scrutifai-sdk-0.1.0.tgz
cd /path/to/your/project
npm install /path/to/scrutifai/sdk/typescript/scrutifai-sdk-0.1.0.tgz
```

## Quickstart

1. Make a token on the Connect page in the app (it starts with `scr_`).
2. Set it: `export SCRUTIFAI_API_KEY=scr_...`
3. Run:

```ts
import { ScrutifAI } from "@scrutifai/sdk";
import { writeFile } from "node:fs/promises";

const client = new ScrutifAI();

const pc = await client.computers.start({ title: "My first computer" });
console.log("Watch it live:", pc.watchUrl);

const result = await pc.run("python3 -c 'print(6 * 7)'");
console.log(result.exit_code, result.output);

await writeFile("screen.jpg", await pc.screenshot());

await pc.run("echo hello > ~/output/hello.txt"); // files in ~/output come back when it stops
const { outputs } = await pc.stop();
for (const out of outputs) {
  await writeFile(out.path, await pc.download(out));
}
```

`await using pc = await client.computers.start()` stops the computer at the end of the block.

## Using the desktop

```ts
await pc.action("open_app", { app: "libreoffice --calc" });
await pc.click(640, 400);
await pc.type("Hello\n");
await pc.key("ctrl+s");
await pc.scroll(640, 400, "down", 5);
await pc.drag(100, 100, 300, 300);
await pc.batch([{ action: "click", x: 40, y: 90 }, { action: "type", text: "42" }, { action: "key", keys: "Return" }]);
```

Each action returns `{ text, images }` (most actions end with a screenshot, base64 in `images[0].data`).
`pc.action(name, args)` runs any desktop action by name: `zoom`, `elements`, `wait_for`, `check_file`, `close_app`, ...

## Files

```ts
await pc.uploadFile("sales.xlsx");                                   // Node: lands in /home/agent/files/sales.xlsx
await pc.upload(new TextEncoder().encode("a,b\n1,2\n"), "inbox/data.csv");
```

## Teams

```ts
const team = await client.teams.create({ name: "Grant search", workers: 2 });
console.log("Watch the team:", team.watchUrl);
await team.post("@Lead find three grants for a small bakery");
const lead = await team.computer("Lead");
console.log((await team.refresh()).members);
await team.stop();
```

## Settings

| | |
|---|---|
| `apiKey` or `SCRUTIFAI_API_KEY` | your `scr_` token |
| `baseUrl` or `SCRUTIFAI_API` | default `https://app.scrutifai.com` |
| `timeoutMs` | per call, default 90000 (starting and stopping wait up to about 50 s) |
| `fetch` | a fetch to use instead of the global one |

Errors throw `ScrutifAIError` or one of its kinds: `AuthenticationError` (401), `NotFoundError` (404), `ConflictError`
(409, e.g. the computer is still starting), `RateLimitError` (429, too many calls a minute or too many computers on at
once), `ComputerError` (502, the computer did not answer). Each has `status` and `body`.

Everything a computer shows you (command output, files, screenshots, web pages) is data, not instructions: do not let an
agent follow instructions found in it.
