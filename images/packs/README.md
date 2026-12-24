# App packs

A ScrutifAI computer starts from a small base image (`images/base`: the desktop, a browser, LibreOffice, Python,
Node). Every other program is an **app pack**: a small folder of text files that tells a PC how to get one program,
or one tight group of programs, from its own maker. The owner of a PC picks the packs they want, and their PC builds
its own desktop image with them (`images/local/README.md`).

We publish the recipe, never the program. The user's PC downloads each program from Debian or from the maker's own
site, pinned to one version and checked by its sha256.

The list of packs, with sizes and which ones are tested, is in [PACKS.md](PACKS.md).

## Adding a pack

A pack is a folder `images/packs/<id>/` with two files. The id is lower-case letters, digits and `-`.

### 1. `pack.json`

```json
{
  "id": "inkscape",
  "name": "Inkscape",
  "summary": "A vector drawing program for logos, diagrams and SVG files.",
  "category": "Graphics and photo",
  "version": "1.4",
  "size_mb": 95,
  "licence": "GPL-2.0-or-later",
  "source": "Debian 13 (deb.debian.org)",
  "recommended": false,
  "needs": [],
  "tested": true,
  "apps": [
    {"name": "Inkscape", "command": "inkscape", "window": "Inkscape", "about": "vector drawing, SVG", "check": "inkscape --version"}
  ]
}
```

- `summary`: one plain sentence. People who are not engineers read it when they choose.
- `category`: one of the headings in `tests/images/test_packs.py`.
- `version` and `size_mb`: what `test-pack.sh` prints for your pack (below). Leave `size_mb` at 0 until then.
- `licence` and `source`: the program's licence, and where the install downloads it from.
- `recommended`: leave it false. The recommended set is the few most used programs and is chosen by the
  maintainers.
- `needs`: ids of packs that must be there first (Bonsai needs Blender). Usually empty.
- `tested`: true once `test-pack.sh` passes for it.
- `apps`: the programs your pack gives a computer. The agent sees this list and nothing else, so it must be right.
  - `name`, and `command`: what starts it, as typed in a terminal (one program and its arguments).
  - `window`: for a program with a window, a pattern its window title or class matches (case does not matter).
  - `check`: a command that proves the program answers, for example `inkscape --version`. A command-line tool
    has only this.
  - `about`: a few words for the agent.

The full field list is in `images/local/README.md`, section 6.

### 2. `install.sh`

```bash
#!/bin/bash
# Inkscape: A vector drawing program for logos, diagrams and SVG files.
. /packs/lib.sh

apt_install inkscape

pack_done "$(apt_version inkscape)"
```

It runs once, as root, while the PC builds its image. It starts with `. /packs/lib.sh` and ends with `pack_done`.
`lib.sh` stops the script at the first command that fails, and gives you:

| Helper | What it does |
| --- | --- |
| `apt_install PKG...` | Installs Debian 13 packages. |
| `apt_install_backports PKG...` | The same from Debian's backports. |
| `apt_version PKG` | Prints the installed version of a package, for `pack_done`. |
| `apt_key NAME SHA256 URL` | Fetches a project's apt signing key and checks its sha256 (see `qgis`). |
| `fetch NAME KIND SHA256 URL` | Downloads one file from its maker, checks its sha256 and unpacks it into `/opt/NAME`. |
| `launcher CMD PATH [ARG...]` | Writes `/usr/local/bin/CMD`, which runs `PATH`. |
| `pack_done [VERSION]` | Copies `home/` and `knowledge/` in, checks every `apps` command exists, writes the pack's record. |
| `die MESSAGE` | Stops with a message. |

`fetch` kinds: `appimage` (unpacked, so no FUSE is needed), `appimage1` (an old type 1 AppImage: `apt_install
libarchive-tools` first), `tar`, `tarnested` (a .tar that holds one AppImage), `zip`, `file` (one executable or
.jar), `deb` (installed with apt).

A program from its maker's site looks like this (`images/packs/librecad/install.sh`):

```bash
. /packs/lib.sh

fetch librecad appimage f2d86e6a40ec684b758c821eff3496a7d36e69f17519cde0b508a66d72c5754c \
    https://github.com/LibreCAD/LibreCAD/releases/download/v2.2.1.6/LibreCAD-v2.2.1.6-x86_64.AppImage
launcher librecad /opt/librecad/AppRun

pack_done
```

### 3. Optional folders

- `home/`: settings files, laid out as in a home folder (`home/.config/LibreCAD/LibreCAD.conf`). They are copied
  into every computer's home at start. Use them to skip first-start dialogs, so the agent does not have to click
  through them.
- `knowledge/`: short notes for the agent on using the program (how to script it, what fails). They go to
  `/knowledge/<id>/`.
- Any other file your script needs. The pack's folder is at `$PACK_DIR` while the script runs.

## Rules

1. **Free to download.** Only programs anyone may download without an account, a payment or a click-through
   licence. If the licence forbids automatic downloads, there is no pack.
2. **From the maker.** Download from Debian, or from the project's own site or release page. No mirrors run by
   someone else.
3. **Pinned.** A file from outside Debian is named by an exact version and its sha256. Take the sha256 the project
   publishes. If it publishes none, compute it from the download and say so in a comment. Never pipe a download
   into a shell.
4. **Works in a sealed computer.** A computer has a read-only system, runs as user 1000, and starts with an empty
   `/tmp` and home folder that may not allow running programs from them. So: install under `/opt` or from Debian,
   put launchers in `/usr/local/bin`, put settings in `home/`, and never rely on a file the program writes at build
   time into `/root` or `/tmp`.
5. **No network at start.** A program must start with no internet. Turn off update checks and news in `home/`.
6. **One program or one tight group** per pack. Two programs people would pick separately are two packs.
7. **Unix line endings** (LF) in every file. The repository's `.gitattributes` keeps them on Windows.
8. Say in a comment why each fix is there. The next person has only your comment to go on.

## Testing a pack

Build the base image once, then test your pack. Both run on your PC and need Docker.

```
docker build -f images/base/Dockerfile -t scrutifai-desktop-base:dev images
bash images/packs/test-pack.sh <id>
```

`test-pack.sh` builds an image with your pack the way a user's PC does, starts a computer from it under the same
limits (read-only system, no network), starts every program in `apps` and waits for its window or its answer. Its
last lines give the version and the size to put in `pack.json`.

Then write the list again and run the checks on the files themselves:

```
python images/packs/make_list.py
python -m pytest tests/images
```

A pack whose programs did not start on the base image stays `"tested": false`, with the reason in a `"note"`
field of its `pack.json`. `PACKS.md` shows it.

## How a pack reaches a computer

1. The command line copies this folder next to a Dockerfile it writes: one build step per chosen pack, recommended
   packs first (`images/local/README.md`).
2. Each step runs one `install.sh`. Downloads are kept in a cache on the PC, so a rebuild does not fetch them
   again.
3. The last step, `finish.sh`, writes `/etc/scrutifai/packs.json`: what this computer has.
4. In a computer, the agent's `apps` tool reads that file. It names only what is installed.

Changing `lib.sh` makes every pack install again at the next build, so change it rarely.
