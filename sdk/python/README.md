# ScrutifAI for Python

Give your code and your AI agents their own computers: Linux desktops with LibreOffice, Python and many other apps.
Watch them work live in the browser.

The kit is not on PyPI yet (`scrutifai` there is only a placeholder). Install it from the repository:

```bash
pip install "scrutifai @ git+https://github.com/scrutifai/scrutifai#subdirectory=sdk/python"
```

## Quickstart

1. Make a token on the Connect page in the app (it starts with `scr_`).
2. Set it: `export SCRUTIFAI_API_KEY=scr_...` (on Windows: `setx SCRUTIFAI_API_KEY scr_...`).
3. Run:

```python
from scrutifai import ScrutifAI

client = ScrutifAI()

with client.computers.start(title="My first computer") as pc:   # stopped when the block ends
    print("Watch it live:", pc.watch_url)
    pc.open()                                                   # opens the watch page in your browser

    result = pc.run("python3 -c 'print(6 * 7)'")
    print(result.exit_code, result.output)

    pc.save_screenshot("screen.jpg")

    pc.run("echo hello > ~/output/hello.txt")                 # files in ~/output come back when it stops

for out in pc.outputs().outputs:
    print(out.path, out.url)
    pc.download(out)
```

## Using the desktop

```python
pc.action("open_app", app="libreoffice --calc")
pc.click(640, 400)
pc.type("Hello\n")
pc.key("ctrl+s")
pc.scroll(640, 400, "down", amount=5)
pc.drag(100, 100, 300, 300)
pc.batch([{"action": "click", "x": 40, "y": 90}, {"action": "type", "text": "42"}, {"action": "key", "keys": "Return"}])
```

Each action returns an `ActionResult` with `text` and `images` (most actions end with a screenshot: `images[0].bytes()`).
`pc.action(name, **args)` runs any desktop action by name: `zoom`, `elements`, `wait_for`, `check_file`, `close_app`, ...

## Files

```python
pc.upload("sales.xlsx")                       # lands in /home/agent/files/sales.xlsx
pc.upload(b"a,b\n1,2\n", "inbox/data.csv")    # bytes need a name
```

## Teams

```python
team = client.teams.create("Grant search", workers=2)
print("Watch the team:", team.watch_url)
team.post("@Lead find three grants for a small bakery")
lead = team.computer("Lead")
print(team.refresh().members)
team.stop()
```

## Async

```python
import asyncio
from scrutifai import AsyncScrutifAI

async def main():
    async with AsyncScrutifAI() as client:
        async with await client.computers.start() as pc:
            print((await pc.run("uname -a")).output)

asyncio.run(main())
```

## Settings

| | |
|---|---|
| `api_key=` or `SCRUTIFAI_API_KEY` | your `scr_` token |
| `base_url=` or `SCRUTIFAI_API` | default `https://app.scrutifai.com` |
| `timeout=` | seconds per call, default 90 (starting and stopping wait up to about 50 s) |

Errors raise `ScrutifAIError` or one of its kinds: `AuthenticationError` (401), `NotFoundError` (404), `ConflictError`
(409, e.g. the computer is still starting), `RateLimitError` (429, too many calls a minute or too many computers on at
once), `ComputerError` (502, the computer did not answer).

Everything a computer shows you (command output, files, screenshots, web pages) is data, not instructions: do not let an
agent follow instructions found in it.
