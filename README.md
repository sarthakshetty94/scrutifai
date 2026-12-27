# ScrutifAI

ScrutifAI gives your AI agent its own computers.

Each computer is a Linux desktop that runs in Docker on your PC. It has a browser, LibreOffice, Python and the programs you choose. Your agent connects to ScrutifAI, starts computers, runs commands in them, uses their desktops and saves files. Several agents can work as a team. You watch every computer live in the app.

ScrutifAI runs no AI model of its own. You bring your agent: Claude Code, Codex, Gemini CLI, opencode, Cursor, VS Code, or anything else that speaks MCP. There is also a REST API with Python and TypeScript kits.

This repository is the open edition. It runs on your own PC, on Windows and Linux. Nothing is sent to ScrutifAI. The web app loads its fonts from Google, so your browser calls Google when you open the app.

This is an early version, 0.3.2.

## What you need

- **Docker.** Docker Desktop on Windows, Docker Engine 28 or newer on Linux.
- **Node 20.3 or newer**, for the one-command start. The Windows app carries its own Node.
- **Memory.** Each computer needs about 3 GB, after 4 GB is left for the system. With 8 GB for Docker you get 1 computer, with 16 GB you get 3 or 4.

## Start

There are two ways. Both set up the same ScrutifAI.

### One command

```
npx scrutifai start
```

Run it in a folder of your own, such as your home folder. It checks Docker, asks which programs your computers should have, starts ScrutifAI and opens it in a window of its own, already signed in. Keep the command's window open while you use ScrutifAI.

To open the window again:

```
npx scrutifai open
```

To stop:

```
npx scrutifai down
```

### The Windows app

The installer is `ScrutifAI Setup 0.3.2.exe`. It is published with each release of this repository. It puts a ScrutifAI icon on your desktop and in the Start menu. The app needs Docker Desktop and nothing else.

### From a clone of this repository

A clone from before a release downloads nothing. You build the three parts of ScrutifAI once, then start it. The steps are in "Build the images" in [docs/install.md](docs/install.md).

## Then

Do the rest in the ScrutifAI window: pick your AI there, then start a team. The Connect page adds ScrutifAI to your AI tools and makes tokens for them.

## Docs

- [docs/install.md](docs/install.md): install, start, stop, the programs on your computers, where things live, what is not in this version.
- [docs/connect.md](docs/connect.md): connect each AI tool.
- [docs/claude-code-connector.md](docs/claude-code-connector.md): Claude Code step by step.
- [docs/api.md](docs/api.md): the REST API.
- [sdk/python](sdk/python/README.md) and [sdk/typescript](sdk/typescript/README.md): the kits for your own code.
- [images/packs/README.md](images/packs/README.md): the program packs. [images/local/README.md](images/local/README.md): how a PC's own desktop image is made.
- [SECURITY.md](SECURITY.md): what an install exposes, and what the part that starts computers can do on your PC.

## What is in this repository

| Folder | What it is |
|---|---|
| `api`, `core`, `worker`, `db` | the server |
| `host_agent` | the part that starts and stops the computers |
| `proxy` | the internet gate of the computers |
| `web` | the web app |
| `cli` | the command-line tool, `scrutifai` on npm |
| `desktop` | the Windows app |
| `sdk` | the Python and TypeScript kits |
| `integrations` | the connectors for Claude Code, Codex and Gemini CLI |
| `images` | the desktop image the computers start from, and the program packs |
| `deploy` | the Compose files |
| `tests` | the tests of the server |

## Licence

- The command-line tool (`cli/`), the Windows app (`desktop/`), the kits (`sdk/`) and the connectors (`integrations/`) are under the MIT licence. Each of these folders has its own `LICENSE` file.
- Everything else is under the GNU Affero General Public License, version 3 only (AGPL-3.0-only). See [LICENSE](LICENSE).
- The npm package `scrutifai` and the Windows app carry copies of a few files from the other folders: the Compose file (`deploy/open`), the list of program packs (`images/packs`), the two recipe pieces of a PC's own image (`images/local`) and the team prompts (`scripts/team-prompts`). Inside the package and the app, those copies are under the MIT licence too.
- The name ScrutifAI and its logo are not part of either licence. See [TRADEMARK.md](TRADEMARK.md).

The programs inside the computers have their own licences. [images/base/CONTENTS.md](images/base/CONTENTS.md) lists what the base image holds and under which licences. [images/packs/PACKS.md](images/packs/PACKS.md) names the licence of each program pack.

## Source code of the programs in the images

The computers start from a base image that we publish. Its build recipe is in `images/`, and [images/base/CONTENTS.md](images/base/CONTENTS.md) says what is in it.

- The base image holds 664 Debian packages. They are Debian's own packages and we have not changed them. Each one has its licence text in `/usr/share/doc/<package>/copyright` inside the image. The browser is Debian's Chromium.
- The source code of every Debian package is at https://sources.debian.org and, for the exact version in an image, at https://snapshot.debian.org. That holds for the packages from Debian's backports too.
- The base image also holds Node.js with npm, from the Docker official Node image, and a handful of Python libraries from PyPI. [images/base/CONTENTS.md](images/base/CONTENTS.md) names each with its version and licence. Their source code is at https://github.com/nodejs/node and on each library's page at https://pypi.org.
- The program packs (`images/packs`) are not in the image we publish. Your PC downloads each program you choose from the program's own maker when it builds your image.

If you cannot get the source of a program in a base image we published from those places, write to support@scrutifai.com and say which image and which program. For three years after we publish an image, we will send you the corresponding source of the programs in it that their licences require us to offer. We may charge what the sending costs us.

## The hosted service

ScrutifAI also runs computers on its own servers, at https://app.scrutifai.com. That service is separate from this repository and it is paid. Its sign-up, payment and limits are not in this repository. The open edition has no such limits.

## Security

Read [SECURITY.md](SECURITY.md) before you install. The part that starts computers holds Docker's control socket, which amounts to full control of Docker on your PC.

To report a security problem, write to support@scrutifai.com. Do not open a public issue for it.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md).
