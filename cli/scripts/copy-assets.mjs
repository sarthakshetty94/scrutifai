// Copy the team prompts (scripts/team-prompts/*.md), the skill files (integrations/) and the Compose file of an install
// on the user's own PC (deploy/open/docker-compose.yml, for `scrutifai up`) from the repo into the package,
// so the published CLI carries them. Runs before tests and at build time. The copies are git-ignored.
// The icon files (assets/scrutifai.ico and .png, for the desktop and menu entry) are not copies: they are kept in
// cli/assets itself. This script only checks that they are there.
// The list of programs a computer can have (images/packs) and the two pieces of Dockerfile text of a PC's own desktop
// image (images/local/*.dockerfile) are copied to cli/images, where src/packs.ts finds them in a published package.
// With --need-programs (prepack) the step fails when they are missing: such a package could not set up a computer.
// Without it (npm test, npm run build) it only warns, so a branch that does not hold them yet can still be tested.
import { cpSync, existsSync, lstatSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const cli = fileURLToPath(new URL('..', import.meta.url));
const repo = join(cli, '..');

const promptsSrc = join(repo, 'scripts', 'team-prompts');
const promptsDst = join(cli, 'prompts');
if (!existsSync(promptsSrc)) throw new Error(`no team prompts in ${promptsSrc}`);
rmSync(promptsDst, { recursive: true, force: true });
mkdirSync(promptsDst, { recursive: true });
for (const f of readdirSync(promptsSrc)) if (f.endsWith('.md')) cpSync(join(promptsSrc, f), join(promptsDst, f));

const intSrc = join(repo, 'integrations');
const intDst = join(cli, 'integrations');
rmSync(intDst, { recursive: true, force: true });
if (existsSync(intSrc)) cpSync(intSrc, intDst, { recursive: true });

const composeSrc = join(repo, 'deploy', 'open', 'docker-compose.yml');
const composeDst = join(cli, 'compose');
if (!existsSync(composeSrc)) throw new Error(`no Compose file at ${composeSrc}`);
rmSync(composeDst, { recursive: true, force: true });
mkdirSync(composeDst, { recursive: true });
cpSync(composeSrc, join(composeDst, 'docker-compose.yml'));

// Plain files and folders only, byte for byte: the scripts run inside Linux and keep their line feeds.
const imagesSrc = join(repo, 'images');
const imagesDst = join(cli, 'images');
const fragments = ['certificate.dockerfile', 'finish.dockerfile'];
rmSync(imagesDst, { recursive: true, force: true });
if (fragments.every((f) => existsSync(join(imagesSrc, 'local', f))) && existsSync(join(imagesSrc, 'packs', 'lib.sh'))) {
  mkdirSync(join(imagesDst, 'local'), { recursive: true });
  for (const f of fragments) cpSync(join(imagesSrc, 'local', f), join(imagesDst, 'local', f));
  cpSync(join(imagesSrc, 'packs'), join(imagesDst, 'packs'), {
    recursive: true,
    filter: (from) => { const st = lstatSync(from); return (st.isFile() || st.isDirectory()) && !from.includes('__pycache__'); },
  });
} else if (process.argv.includes('--need-programs')) {
  console.error(`copy-assets: no images/local and images/packs in ${repo}: a package without the list of programs cannot set up a computer, so it is not packed`);
  process.exit(1);
} else {
  // A package built like this cannot set up the computers' programs: `scrutifai up` says so.
  console.warn(`copy-assets: no images/local and images/packs in ${repo}: the package has no list of programs`);
}

for (const f of ['scrutifai.ico', 'scrutifai.png']) {
  if (!existsSync(join(cli, 'assets', f))) throw new Error(`no icon file at ${join(cli, 'assets', f)} (draw it with scripts/make-icons.py)`);
}
