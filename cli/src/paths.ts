// Where the package's own files are: dist/../ (published) or src/../ (tests), both the cli/ folder.
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

export const PKG_ROOT = fileURLToPath(new URL('..', import.meta.url));
export const PROMPTS_DIR = join(PKG_ROOT, 'prompts');
export const INTEGRATIONS_DIR = join(PKG_ROOT, 'integrations');
/** The icon files of the desktop and menu entry (scrutifai.ico, scrutifai.png). They live in the package's own
 *  folder in the repo too (cli/assets, drawn by scripts/make-icons.py), so nothing copies them at build time. */
export const ASSETS_DIR = join(PKG_ROOT, 'assets');
