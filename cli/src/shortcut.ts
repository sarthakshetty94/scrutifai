// The ScrutifAI icon: a desktop and menu entry that starts ScrutifAI on this PC (`scrutifai up --wait-on-error`).
// `up` makes it once, after its first good start. A mark file (~/.scrutifai/local/icon-made) records that, so an
// icon the user deleted does not come back. The mark also keeps what the icon starts. When that has changed at a
// later start (Node was replaced, the command now runs from another folder), the icon is written again, but only
// where its file still is and still is what ScrutifAI made: one the user changed is left alone.
//
//   Windows: ScrutifAI.lnk on the desktop and in Start menu, Programs. Windows names the two folders itself
//     ([Environment]::GetFolderPath), so a desktop that was moved (to OneDrive, to another drive) is found.
//   Linux:   ~/.local/share/applications/scrutifai.desktop, and a copy on the desktop when there is one.
//   macOS:   nothing.
//
// What the icon starts:
//   - the Node that runs this command, with this command's own entry file, when the command is installed;
//   - `npx -y --package scrutifai@<this version> -- scrutifai` when this command runs from npx's cache (a folder
//     named _npx in its path): npx may clean that cache, and an icon that pointed into it would then start nothing.
//     The version is this one, so the icon starts the program that made it and not whatever the registry serves
//     later under the same name.
//
// Where the npx form starts. npx looks for the package in "the local project" before it asks the registry: the
// first folder, from the start folder upwards, that has a package.json or a node_modules folder (npm 11.16,
// @npmcli/config `loadLocalPrefix`, libnpmexec `missingFromTree`). `--package` does not change that. When that
// project holds `scrutifai` at the version asked for, npx installs nothing and runs `scrutifai` from the
// node_modules\.bin folders above the start folder. On Windows any user can make C:\node_modules, so an icon
// that started in the home folder could run another user's program. So the npx form starts in ScrutifAI's own
// folder (~/.scrutifai/local, which only the user can write) and that folder has a package.json: npx stops there,
// finds no such package, takes it from the registry into its cache and puts the cache first on PATH. The command
// of the icon runs npx only while that package.json is there. The other form names this command's own file by its
// full path and does not go through npx, so it has no such lookup.
//
// Which `node` the npx form runs (Windows). The package's command file in npx's cache is a .cmd that runs `node` by
// name. npm has by then put on PATH, before the PC's own folders, the node_modules\.bin of the start folder and of
// every folder above it, so a node.cmd in C:\node_modules\.bin would run in place of Node. The start folder's own
// node_modules\.bin comes first of those, and ScrutifAI keeps a node.cmd there that starts the Node npm itself runs
// with (`NODE_GUARD`, `startFolder`). The command of the icon runs npx only while that file is there too. Once this
// command runs, it takes those folders off PATH for itself and the programs it starts (env.ts `cleanPath`).
// A typed `npx scrutifai start` has no such folder of its own: there npm does its lookups before any code of
// ScrutifAI runs (SECURITY.md).
//
// Safety. On Windows the shortcut is made by Windows PowerShell, started by its full path with one fixed script
// (SHORTCUT_PS). The target, its arguments, the start folder and the icon file go in through the environment and are
// never part of the script's text (the pattern of agents/terminal.ts). The npx form runs through cmd.exe, which has
// no safe quoting, so every path of a shortcut must pass the plain-path check of env.ts (`isDrivePath`). When one
// does not, no icon is made and one line says so. Windows' shortcut writer keeps only the letters of the system's
// own code page: on a Western Windows an Arabic or Chinese folder name comes back as "?", and a full-width quotation
// mark as a real one. So the script writes each shortcut to a second file (ScrutifAI.new.<random>.lnk), reads that
// back, and moves it over ScrutifAI.lnk only when it is what was asked for. Otherwise the second file is removed, and
// a shortcut that was there before stays as it was.
//
// Whose shortcut. The desktop app's installer makes shortcuts named ScrutifAI.lnk in the same two folders, and a user
// can keep one of their own there. A ScrutifAI.lnk that is there is written over only when it is this tool's: at
// the first make, one that already is exactly what would be made (the mark was lost). In a repair, one that still is
// what the mark says was made. Any other is left alone (`kept`).
// Nothing here ever fails `up`.
import { chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, posix, win32 } from 'node:path';
import { scrutifaiDir } from './config.ts';
import { randomBytes } from 'node:crypto';
import { childEnv, isDrivePath, system32, type Ctx } from './env.ts';
import { ASSETS_DIR, PKG_ROOT } from './paths.ts';

export interface ShortcutOptions {
  /** This command's own entry file (dist/index.js). */
  entry: string;
  /** The Node program that runs it (default: the one running now). */
  node?: string;
  /** The folder with scrutifai.ico and scrutifai.png (default: the package's own). */
  assets?: string;
  /** This package's version (default: from its package.json). The npx form of the icon names it. */
  version?: string;
}
type Program = Required<Pick<ShortcutOptions, 'entry' | 'node'>> & Pick<ShortcutOptions, 'version'>;

export const ICON_MADE = {
  windows: { both: 'A ScrutifAI icon is on your desktop and in the Start menu.', desktop: 'A ScrutifAI icon is on your desktop.', menu: 'A ScrutifAI icon is in the Start menu.' },
  linux: { both: 'A ScrutifAI icon is on your desktop and in the app menu.', menu: 'A ScrutifAI icon is in the app menu.', desktop: 'A ScrutifAI icon is on your desktop.' },
} as const;
export const NO_ICON = 'ScrutifAI could not make its desktop icon on this PC. To start ScrutifAI, run: npx scrutifai start';
/** Said once when the icon could not be changed to what this start would need. The icon that was there still is. */
export const ICON_NOT_UPDATED = 'ScrutifAI could not update its desktop icon on this PC. If the icon does not start ScrutifAI, run: npx scrutifai start';
/** What the npx form of the icon says in its window when its start folder is no longer as ScrutifAI made it. Fixed
 *  text with nothing cmd.exe or a shell reads as more than text: it is part of the icon's command. */
export const ICON_STALE = 'This icon cannot start ScrutifAI any more. To start it, run: npx scrutifai start';

/** What the icon runs after the program: start ScrutifAI, and keep the window open when the start fails. */
const UP = ['up', '--wait-on-error'];

/** The file that says the icon was made (or cannot be made) on this PC. */
export function shortcutMark(ctx: Ctx): string { return join(scrutifaiDir(ctx), 'local', 'icon-made'); }

/** What the mark says. `made`: an icon was made (false: it could not be, for these paths). `target` and `args`: what
 *  it starts. A mark from before those were kept is an icon made for a target nobody wrote down. `notTarget` and
 *  `notArgs`: what the icon could not be changed to (Windows could not keep those paths), so that is not tried at
 *  every start: the icon is still the one `target` and `args` say. */
export interface Mark { made: boolean; target?: string; args?: string; notTarget?: string; notArgs?: string }

export function readMark(ctx: Ctx): Mark | null {
  let text: string;
  try { text = readFileSync(shortcutMark(ctx), 'utf8'); } catch { return null; }
  try {
    const v = JSON.parse(text);
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      const text = (k: 'target' | 'args' | 'notTarget' | 'notArgs') => (typeof v[k] === 'string' ? { [k]: v[k] as string } : {});
      return { made: v.made !== false, ...text('target'), ...text('args'), ...text('notTarget'), ...text('notArgs') };
    }
  } catch { /* the mark of an earlier version: a date */ }
  return { made: true };
}

function writeMark(ctx: Ctx, mark: Mark): void {
  const file = shortcutMark(ctx);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify({ at: new Date().toISOString(), ...mark })}\n`, 'utf8');
}

/** True when this command runs from npx's cache: a part of its path is `_npx`. */
export function fromNpxCache(entry: string): boolean { return entry.split(/[\\/]+/).includes('_npx'); }

function ownVersion(): string {
  try { return String(JSON.parse(readFileSync(join(PKG_ROOT, 'package.json'), 'utf8')).version); } catch { return ''; }
}

// A plain version number: the one thing of the package that is put on a command line.
const VERSION = /^\d+\.\d+\.\d+(-[0-9A-Za-z][0-9A-Za-z.-]*)?$/;
const NAME = 'scrutifai';

/** What the npx form of the icon asks npx for: this package at this version, `scrutifai@1.2.3`. null when the icon
 *  may not name the registry's package: the version is not a plain number, or npx was asked for something else than
 *  the registry's `scrutifai` (a file, an address). npx writes what it was asked for into the package.json of its
 *  cache folder (`_npx.packages`). When that cannot be read (an older npm), the registry is taken. */
export function npxPackage(entry: string, version: string): string | null {
  if (!VERSION.test(version)) return null;
  const folder = /^(.*[\\/]_npx[\\/][^\\/]+)[\\/]/.exec(entry)?.[1];
  let asked: unknown;
  try { asked = folder ? JSON.parse(readFileSync(join(folder, 'package.json'), 'utf8'))?._npx?.packages : undefined; } catch { /* no note */ }
  if (Array.isArray(asked) && !asked.some((p) => typeof p === 'string' && (p === NAME || (p.startsWith(`${NAME}@`) && !/[\\/:]/.test(p.slice(NAME.length + 1)))))) return null;
  return `${NAME}@${version}`;
}

/** The words after `npx`: this package at this version, then its command. */
const npxWords = (pkg: string) => ['-y', '--package', pkg, '--', NAME, ...UP];

/** The text of `node_modules\\.bin\\node.cmd` in the icon's start folder (Windows, see `startFolder`). npm's command
 *  file for `scrutifai` runs `node` by name. This file is the first `node` npm's PATH has, and it starts the Node
 *  that npm itself runs with: npm names that program in `npm_node_execpath` for everything it starts. No path of
 *  this PC is in the text, so a Node that was updated or moved leaves nothing old here. Started by anything but npm,
 *  it says one line and starts nothing: it never looks for another `node` by name. */
export const NODE_GUARD = [
  '@rem ScrutifAI made this file. The ScrutifAI icon needs it: please leave it here.',
  '@if not defined npm_node_execpath (echo This file only works when npm starts ScrutifAI. 1>&2 & exit /b 1)',
  '@"%npm_node_execpath%" %*',
  '',
].join('\r\n');

/** The folder the npx form of the icon starts in: ScrutifAI's own (~/.scrutifai/local), with a package.json in it,
 *  so npx looks for nothing in the folders above (see the top of this file). The package.json is written when there
 *  is none. One that is there is never written over: any package.json npm can read does the same. null when there
 *  is one npm could not read or that is not a file: then there is no npx icon.
 *
 *  On Windows the folder also gets `node_modules\.bin\node.cmd` (`NODE_GUARD`). npm puts on PATH, before the PC's
 *  own folders, the `node_modules\.bin` of the start folder and then of every folder above it, up to
 *  `C:\node_modules\.bin`, which any signed-in user can make. npm's command file for `scrutifai` then runs `node` by
 *  name. With this file, the first `node` on that PATH is ScrutifAI's own. It is written again when it is missing or
 *  holds another text (each `up` from npx comes through here). null when it cannot be written. */
export function startFolder(ctx: Ctx): string | null {
  const dir = join(scrutifaiDir(ctx), 'local');
  const file = join(dir, 'package.json');
  try {
    mkdirSync(dir, { recursive: true });
    let made = false;
    try { writeFileSync(file, '{"private":true}\n', { encoding: 'utf8', flag: 'wx' }); made = true; } catch { /* there is one */ }
    if (!made) {
      if (!lstatSync(file).isFile()) return null;
      const v: unknown = JSON.parse(readFileSync(file, 'utf8'));
      if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
    }
    if (ctx.platform === 'win32') writeNodeGuard(dir);
    return dir;
  } catch { return null; }
}

/** Write `node_modules\.bin\node.cmd` (`NODE_GUARD`) in `dir`, a folder npm is started in or installs into, when it
 *  is missing or holds another text. Throws when it cannot be written. Windows only: the caller checks. */
export function writeNodeGuard(dir: string): void {
  const guard = join(dir, 'node_modules', '.bin', 'node.cmd');
  let has: string | null = null;
  try { has = readFileSync(guard, 'utf8'); } catch { /* not there, or not a file */ }
  if (has === NODE_GUARD) return;
  mkdirSync(dirname(guard), { recursive: true });
  writeFileSync(guard, NODE_GUARD, 'utf8');
}

// Fixed text. For each of the two folders Windows names, one line:
//   made <folder>     the shortcut is there and reads back as it was asked for
//   none <folder>     Windows has no such folder
//   changed <folder>  Windows could not keep the paths as they are (letters outside its code page, or a target it
//                     refuses). Nothing was written: a shortcut that was there before is as it was
//   failed <folder>   anything else
//   kept <folder>     a shortcut is there that is not this tool's: it was left alone. At the first make, this
//                     tool's is one with the target and arguments asked for now. In a repair, one that still is
//                     what was made (SCRUTIFAI_LNK_WAS_TARGET and _WAS_ARGS, or, when those are not known, arguments
//                     that end in ScrutifAI's own words)
// and only in a repair (SCRUTIFAI_LNK_ONLY_THERE=1):
//   gone <folder>     no shortcut was there, so none was made
export const SHORTCUT_PS = [
  '$ErrorActionPreference = \'Stop\';',
  '$target = [string]$env:SCRUTIFAI_LNK_TARGET;',
  '$arguments = [string]$env:SCRUTIFAI_LNK_ARGS;',
  '$start = [string]$env:SCRUTIFAI_LNK_DIR;',
  '$icon = [string]$env:SCRUTIFAI_LNK_ICON;',
  '$onlyThere = ([string]$env:SCRUTIFAI_LNK_ONLY_THERE) -eq \'1\';',
  '$wasTarget = [string]$env:SCRUTIFAI_LNK_WAS_TARGET;',
  '$wasArgs = [string]$env:SCRUTIFAI_LNK_WAS_ARGS;',
  'if (-not $target -or -not $start -or -not $icon) { \'refused\'; exit 0 };',
  '$same = { param($a, $b) [string]::Equals([string]$a, [string]$b, [StringComparison]::OrdinalIgnoreCase) };',
  '$shell = New-Object -ComObject WScript.Shell;',
  'foreach ($name in @(\'Desktop\', \'Programs\')) {',
  '  $new = \'\';',
  '  try {',
  '    $folder = [Environment]::GetFolderPath($name);',
  '    if (-not $folder -or -not (Test-Path -LiteralPath $folder -PathType Container)) { \'none \' + $name; continue };',
  '    $file = Join-Path $folder \'ScrutifAI.lnk\';',
  '    $there = Test-Path -LiteralPath $file -PathType Leaf;',
  '    if ($onlyThere -and -not $there) { \'gone \' + $name; continue };',
  '    if ($there) {',
  '      $old = $shell.CreateShortcut($file);',
  '      if (-not $onlyThere) { $ours = (& $same $old.TargetPath $target) -and (& $same $old.Arguments $arguments) }',
  '      elseif ($wasTarget) { $ours = (& $same $old.TargetPath $wasTarget) -and (& $same $old.Arguments $wasArgs) }',
  '      else { $ours = ([string]$old.Arguments).TrimEnd(\'"\').EndsWith(\'up --wait-on-error\', [StringComparison]::Ordinal) };',
  '      if (-not $ours) { \'kept \' + $name; continue }',
  '    };',
  '    $new = Join-Path $folder (\'ScrutifAI.new.\' + [Guid]::NewGuid().ToString(\'N\') + \'.lnk\');',
  '    $link = $shell.CreateShortcut($new);',
  '    try { $link.TargetPath = $target } catch { \'changed \' + $name; continue };',
  '    $link.Arguments = $arguments;',
  '    $link.WorkingDirectory = $start;',
  '    $link.IconLocation = $icon + \',0\';',
  '    $link.Description = \'ScrutifAI on this PC\';',
  '    $link.Save();',
  '    $back = $shell.CreateShortcut($new);',
  '    if (-not ((& $same $back.TargetPath $target) -and (& $same $back.Arguments $arguments) -and (& $same $back.WorkingDirectory $start))) {',
  '      Remove-Item -LiteralPath $new -Force; \'changed \' + $name; continue',
  '    };',
  '    Move-Item -LiteralPath $new -Destination $file -Force;',
  '    \'made \' + $name',
  '  } catch {',
  '    if ($new) { Remove-Item -LiteralPath $new -Force -ErrorAction SilentlyContinue };',
  '    \'failed \' + $name',
  '  }',
  '}',
].join(' ');

/** The target and the arguments of the Windows shortcut, or null when a path cannot be used safely. */
export function windowsShortcut(ctx: Ctx, o: Program, icon: string):
  { target: string; args: string; dir: string; icon: string } | null {
  const plain = (...paths: string[]) => paths.every(isDrivePath);
  if (fromNpxCache(o.entry)) {
    // `npx.cmd` is next to node.exe in every Node install for Windows. It is a .cmd file, so cmd.exe runs it:
    // /s with one outer pair of quotes keeps the inner pair, so its path stays one path (agents/terminal.ts, V-3).
    const npx = win32.join(win32.dirname(o.node), 'npx.cmd');
    const cmd = system32('cmd.exe', ctx.env);
    const pkg = npxPackage(o.entry, o.version ?? ownVersion());
    if (!pkg || !plain(npx, cmd, icon) || !existsSync(npx)) return null;
    const start = startFolder(ctx);
    if (!start || !plain(start)) return null;
    // Started in ScrutifAI's own folder, and npx runs only while that folder has its package.json and its node.cmd
    // (see `startFolder`), and while the npx.cmd named here is there (a Node that was moved or removed). Otherwise
    // one line says what to do, and the window waits for a key.
    const stale = `(echo ${ICON_STALE} & pause)`;
    return { target: cmd, dir: start, icon,
      args: `/d /s /c "if not exist package.json ${stale} else if not exist node_modules\\.bin\\node.cmd ${stale} else if not exist "${npx}" ${stale} else ("${npx}" ${npxWords(pkg).join(' ')})"` };
  }
  if (!plain(o.node, o.entry, ctx.home, icon)) return null;
  return { target: o.node, args: `"${o.entry}" ${UP.join(' ')}`, dir: ctx.home, icon };
}

/** What one try gave. `made`: an icon is there (`say` names where), or, in a repair, every place is settled (written
 *  again, gone, or the user's own). `never`: it cannot be made for these paths, so the same paths are not tried
 *  again. In a repair the icon that was there is as it was. `kept`: at a make, every place already has a ScrutifAI
 *  icon that is not this tool's (the desktop app's, the user's own): none was made, and there is nothing to say.
 *  `retry`: it did not work this time. */
type Outcome = { kind: 'made'; say: string } | { kind: 'never' } | { kind: 'kept' } | { kind: 'retry' };
/** What the icon was made as, by the mark. Both missing: the mark does not say. */
interface Was { target?: string; args?: string }
/** What the icon starts on this PC, and how to put it there. `repair`: write it again only where its file still is
 *  and still is what `repair` says was made, in place of making it. */
interface Plan { target: string; args: string; put: (repair: Was | null) => Promise<Outcome> }

function windowsPlan(ctx: Ctx, o: Required<ShortcutOptions>): Plan | null {
  const icon = win32.join(scrutifaiDir(ctx), 'local', 'scrutifai.ico');
  const s = windowsShortcut(ctx, o, icon);
  if (!s) return null;
  const put = async (repair: Was | null): Promise<Outcome> => {
    mkdirSync(dirname(icon), { recursive: true });
    copyFileSync(join(o.assets, 'scrutifai.ico'), icon);
    const ps = system32(win32.join('WindowsPowerShell', 'v1.0', 'powershell.exe'), ctx.env);
    const env = { ...childEnv(ctx.env), SCRUTIFAI_LNK_TARGET: s.target, SCRUTIFAI_LNK_ARGS: s.args, SCRUTIFAI_LNK_DIR: s.dir, SCRUTIFAI_LNK_ICON: s.icon,
      SCRUTIFAI_LNK_ONLY_THERE: repair ? '1' : '', SCRUTIFAI_LNK_WAS_TARGET: repair?.target ?? '', SCRUTIFAI_LNK_WAS_ARGS: repair?.args ?? '' };
    // Started in PowerShell's own folder, not in the folder ScrutifAI was started in.
    const r = await ctx.run(ps, ['-NoProfile', '-NonInteractive', '-Command', SHORTCUT_PS], { env, timeoutMs: 30_000, cwd: win32.dirname(ps) });
    if (r.code !== 0) return { kind: 'retry' }; // may work at the next start
    const said = r.stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const some = (word: string) => said.some((l) => l.startsWith(`${word} `));
    const [desktop, menu] = [said.includes('made Desktop'), said.includes('made Programs')];
    if (repair) {
      // One that could not be written this time is tried again at the next start. One Windows cannot keep is not:
      // the shortcut that was there still is. Else every place is settled: written again, gone, or the user's own.
      if (some('failed')) return { kind: 'retry' };
      if (some('changed')) return { kind: 'never' };
      return said.length > 0 && said.every((l) => /^(made|gone|none|kept) /.test(l)) ? { kind: 'made', say: '' } : { kind: 'retry' };
    }
    if (desktop || menu) return { kind: 'made', say: desktop && menu ? ICON_MADE.windows.both : desktop ? ICON_MADE.windows.desktop : ICON_MADE.windows.menu };
    if (some('failed')) return { kind: 'retry' }; // may work at the next start
    if (some('changed')) return { kind: 'never' };
    // Every place Windows has holds a ScrutifAI icon of another program. Anything else may work at the next start.
    return some('kept') && said.every((l) => /^(kept|none) /.test(l)) ? { kind: 'kept' } : { kind: 'retry' };
  };
  return { target: s.target, args: s.args, put };
}

/** One argument of an Exec line, by the desktop entry rules: between double quotes, with a backslash before each of
 *  `"`, `` ` ``, `$` and `\`. Then, as in every string of such a file, each backslash is written twice, and a `%`
 *  (the sign of a field code in Exec) is written twice. */
export function execArg(arg: string): string {
  return `"${arg.replace(/(["`$\\])/g, '\\$1').replace(/\\/g, '\\\\').replace(/%/g, '%%')}"`;
}

const NOT_IN_SH = /['\u0000-\u001f\u007f]/;

/** The text of the Linux entry, or null when a path cannot be used safely. The command runs in a shell with Node's
 *  own folder first on PATH: a desktop does not always have the PATH of the user's terminal (a Node from nvm), and
 *  both npx and the tools ScrutifAI installs look for `node` there. Each path stands between single quotes. */
export function linuxEntry(o: Program, icon: string, start?: string | null): string | null {
  const nodeDir = posix.dirname(o.node);
  const npx = posix.join(nodeDir, 'npx');
  const viaNpx = fromNpxCache(o.entry);
  const paths = viaNpx ? [nodeDir, npx, icon, start] : [nodeDir, o.node, o.entry, icon];
  const pkg = viaNpx ? npxPackage(o.entry, o.version ?? ownVersion()) : null;
  if (paths.some((p) => !p || NOT_IN_SH.test(p)) || (viaNpx && (!pkg || !existsSync(npx)))) return null;
  const q = (s: string) => `'${s}'`;
  const program = pkg ? `${q(npx)} ${npxWords(pkg).join(' ')}` : `${q(o.node)} ${q(o.entry)} ${UP.join(' ')}`;
  // The npx form: in ScrutifAI's own folder (`start`, see `startFolder`), and only while its package.json is there.
  const first = pkg && start ? `cd ${q(start)} && [ -f package.json ] || { echo ${q(ICON_STALE)}; read _; exit 1; }; ` : '';
  const line = `${first}PATH=${q(nodeDir)}:"$PATH"; export PATH; exec ${program}`;
  return [
    '[Desktop Entry]',
    'Type=Application',
    'Name=ScrutifAI',
    'Comment=Start ScrutifAI on this PC',
    `Exec=/bin/sh -c ${execArg(line)}`,
    ...(pkg && start ? [`Path=${start.replace(/\\/g, '\\\\')}`] : []),
    `Icon=${icon.replace(/\\/g, '\\\\')}`,
    'Terminal=true',
    'Categories=Development;',
    '',
  ].join('\n');
}

const isDir = (p: string) => { try { return statSync(p).isDirectory(); } catch { return false; } };

/** The user's desktop folder on Linux: what `xdg-user-dir DESKTOP` says (a desktop can have another name in another
 *  language), else ~/Desktop. null when there is none. Without a desktop folder xdg-user-dir names the home folder. */
async function linuxDesktop(ctx: Ctx): Promise<string | null> {
  const tool = ctx.which('xdg-user-dir');
  if (tool) {
    const r = await ctx.run(tool, ['DESKTOP'], { timeoutMs: 5000 });
    const said = r.code === 0 ? r.stdout.trim() : '';
    if (said && isAbsolute(said) && !/[\r\n]/.test(said) && said.replace(/\/+$/, '') !== ctx.home.replace(/\/+$/, '') && isDir(said)) return said;
  }
  const usual = join(ctx.home, 'Desktop');
  return isDir(usual) ? usual : null;
}

function linuxPlan(ctx: Ctx, o: Required<ShortcutOptions>): Plan | null {
  const icon = join(scrutifaiDir(ctx), 'local', 'scrutifai.png');
  const text = linuxEntry(o, icon, fromNpxCache(o.entry) ? startFolder(ctx) : null);
  if (!text) return null;
  // Written to a second file and moved over the entry in one step: an entry that was there is whole at every moment.
  // The second file's name has a random part, so it is never a file of the user's.
  const write = (file: string) => {
    mkdirSync(dirname(file), { recursive: true });
    const second = `${file}.${randomBytes(6).toString('hex')}.new`;
    writeFileSync(second, text, { encoding: 'utf8', mode: 0o755 });
    chmodSync(second, 0o755);
    renameSync(second, file);
  };
  const put = async (repair: Was | null): Promise<Outcome> => {
    mkdirSync(dirname(icon), { recursive: true });
    copyFileSync(join(o.assets, 'scrutifai.png'), icon);
    // An entry that is there is written over only when it is this tool's. At a make: one that already is the text
    // that would be written. In a repair: one that still is the text ScrutifAI wrote (the mark keeps it), or, when
    // the mark does not say, plainly ScrutifAI's own. Another program's entry, or one the user changed, is left alone.
    const wanted = (file: string): boolean => {
      let there: string;
      try { there = readFileSync(file, 'utf8'); } catch { return !repair && !existsSync(file); }
      if (!repair) return there === text;
      return repair.args !== undefined ? there === repair.args : /^Name=ScrutifAI$/m.test(there) && /^Exec=.* up --wait-on-error"$/m.test(there);
    };
    const menu = join(ctx.home, '.local', 'share', 'applications', 'scrutifai.desktop');
    let [inMenu, onDesktop] = [false, false];
    if (wanted(menu)) { write(menu); inMenu = true; }
    try {
      const desktop = await linuxDesktop(ctx);
      const file = desktop ? join(desktop, 'scrutifai.desktop') : null;
      if (file && wanted(file)) { write(file); onDesktop = true; }
    } catch { /* the menu entry is there */ }
    if (repair) return { kind: 'made', say: '' };
    if (!inMenu && !onDesktop) return { kind: 'kept' };
    return { kind: 'made', say: inMenu && onDesktop ? ICON_MADE.linux.both : inMenu ? ICON_MADE.linux.menu : ICON_MADE.linux.desktop };
  };
  return { target: fromNpxCache(o.entry) ? posix.join(posix.dirname(o.node), 'npx') : o.node, args: text, put };
}

/** Make the icon when this PC has none from ScrutifAI yet, or write it again when what it starts has changed and its
 *  file is still there as ScrutifAI made it. Returns the one line to say, or undefined when there is nothing to say
 *  (it was made before, it was only repaired, or this system gets none). Never throws. */
export async function makeShortcut(ctx: Ctx, opts: ShortcutOptions): Promise<string | undefined> {
  if (ctx.platform !== 'win32' && ctx.platform !== 'linux') return undefined;
  const o: Required<ShortcutOptions> = { entry: opts.entry, node: opts.node ?? process.execPath, assets: opts.assets ?? ASSETS_DIR, version: opts.version ?? ownVersion() };
  let first = true;
  try {
    const mark = readMark(ctx);
    first = mark === null;
    const plan = ctx.platform === 'win32' ? windowsPlan(ctx, o) : linuxPlan(ctx, o);
    if (!mark) {
      // The first start on this PC.
      if (!plan) { writeMark(ctx, { made: false }); return NO_ICON; } // the same paths next time: said once
      const done = await plan.put(null);
      if (done.kind !== 'retry') writeMark(ctx, { made: done.kind === 'made', target: plan.target, args: plan.args });
      return done.kind === 'made' ? done.say : done.kind === 'kept' ? undefined : NO_ICON;
    }
    // A later start. Nothing to do while the icon would start what it starts now, or what it could not be changed to.
    if (!plan || (mark.target === plan.target && mark.args === plan.args)) return undefined;
    if (mark.notTarget === plan.target && mark.notArgs === plan.args) return undefined;
    if (!mark.made) {
      // It could not be made for the paths of that time. These are other paths: as the first time.
      const done = await plan.put(null);
      if (done.kind !== 'retry') writeMark(ctx, { made: done.kind === 'made', target: plan.target, args: plan.args });
      return done.kind === 'made' ? done.say : undefined;
    }
    // Made before, for a target that has changed. Written again where it still is as it was made: one the user
    // deleted stays gone, and one the user changed stays theirs.
    const was: Was = { ...(mark.target !== undefined ? { target: mark.target } : {}), ...(mark.args !== undefined ? { args: mark.args } : {}) };
    const done = await plan.put(was);
    if (done.kind === 'made') writeMark(ctx, { made: true, target: plan.target, args: plan.args });
    if (done.kind !== 'never') return undefined;
    // Windows cannot keep the new paths. The icon is still the one the mark names: the mark keeps that, and notes
    // what was tried, so this is said once.
    writeMark(ctx, { made: true, ...was, notTarget: plan.target, notArgs: plan.args });
    return ICON_NOT_UPDATED;
  } catch {
    return first ? NO_ICON : undefined;
  }
}
