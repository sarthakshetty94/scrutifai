// Stand-ins for the repo's images/ folder (images/local and images/packs): the two Dockerfile fragments, lib.sh,
// finish.sh and a few small packs. Written into a temp folder with line feeds only, so a Windows checkout with
// converted line endings never changes what the tests build from. Nothing here is a real program.
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const CERT_FRAGMENT = [
  '# the certificate (stand-in)',
  'USER root',
  'COPY proxy-ca.crt /usr/local/share/ca-certificates/scrutifai-egress.crt',
  'RUN update-ca-certificates',
  '',
].join('\n');

export const FINISH_FRAGMENT = [
  '# set last (stand-in)',
  'ENV HTTP_PROXY=http://scrutifai-egress:8080',
  'USER agent',
  'WORKDIR /home/agent',
  '',
].join('\n');

export interface StandInPack {
  name?: string; summary?: string; category?: string; version?: string; size_mb?: number;
  recommended?: boolean; needs?: string[]; tested?: boolean;
}

/** The packs of the image builder's own test (tests/images/test_local_dockerfile.py FAKE), with names and sizes. */
export const STAND_IN_PACKS: Record<string, StandInPack> = {
  zeta: { name: 'Zeta', summary: 'A drawing program.', category: 'Graphics and photo', version: '2.0', size_mb: 1400, recommended: true },
  alpha: { name: 'Alpha Calc', summary: 'A sums program.', category: 'Office and documents', version: '1.0', size_mb: 300 },
  beta: { name: 'Beta', summary: 'A 3D program.', category: '3D, rendering and BIM', version: '5.3.0', size_mb: 600, recommended: true },
  addon: { name: 'Addon (for Zeta)', summary: 'More brushes for Zeta.', category: 'Graphics and photo', version: '0.9', size_mb: 40, needs: ['zeta'] },
  deep: { name: 'Deep', summary: 'Needs two others.', category: 'Office and documents', version: '3', size_mb: 0, needs: ['addon', 'alpha'], tested: false },
};

export function packJson(id: string, p: StandInPack): string {
  return JSON.stringify({
    id, name: p.name ?? id, summary: p.summary ?? '', category: p.category ?? 'Other', version: p.version ?? '1',
    size_mb: p.size_mb ?? 0, licence: 'MIT', source: 'example.org', recommended: p.recommended === true,
    needs: p.needs ?? [], tested: p.tested !== false, apps: [{ name: p.name ?? id, command: id, check: `${id} --version` }],
  }, null, 2) + '\n';
}

/** Write an images folder (local/ and packs/) into `root` and give its path. */
export function writeImages(root: string, packs: Record<string, StandInPack> = STAND_IN_PACKS): string {
  const dir = join(root, 'images');
  mkdirSync(join(dir, 'local'), { recursive: true });
  mkdirSync(join(dir, 'packs'), { recursive: true });
  writeFileSync(join(dir, 'local', 'certificate.dockerfile'), CERT_FRAGMENT);
  writeFileSync(join(dir, 'local', 'finish.dockerfile'), FINISH_FRAGMENT);
  writeFileSync(join(dir, 'packs', 'lib.sh'), '#!/bin/bash\n# stand-in\npack_done() { :; }\n');
  writeFileSync(join(dir, 'packs', 'finish.sh'), '#!/bin/bash\n# stand-in\n');
  for (const [id, p] of Object.entries(packs)) {
    mkdirSync(join(dir, 'packs', id, 'knowledge'), { recursive: true });
    writeFileSync(join(dir, 'packs', id, 'pack.json'), packJson(id, p));
    writeFileSync(join(dir, 'packs', id, 'install.sh'), `#!/bin/bash\n. /packs/lib.sh\necho ${id}\npack_done\n`);
    writeFileSync(join(dir, 'packs', id, 'knowledge', 'notes.md'), `# ${id}\n`);
  }
  return dir;
}

let shared: string | undefined;

/** One images folder for a whole test file: tests that only read it share it. */
export function standInImages(): string {
  shared ??= writeImages(mkdtempSync(join(tmpdir(), 'scrutifai-cli-images-')));
  return shared;
}
