// A stand-in for the docker program, for the test of scripts/publish_images.ps1 (publish-images.test.ts). It is run
// through a .cmd file the test writes. It keeps no images and reaches nothing: what it answers is in the JSON file
// named by FAKE_DOCKER_STATE, and every call is added to the file named by FAKE_DOCKER_LOG.
import { appendFileSync, readFileSync } from 'node:fs';

const args = process.argv.slice(2);
const state = JSON.parse(readFileSync(process.env.FAKE_DOCKER_STATE, 'utf8'));
appendFileSync(process.env.FAKE_DOCKER_LOG, `${JSON.stringify(args)}\n`);
const out = (text) => { process.stdout.write(`${text}\n`); };
const die = (text, code = 1) => { process.stderr.write(`${text}\n`); process.exit(code); };

if (state.stopped) die('error during connect: this error may indicate that the docker daemon is not running');
if (args[0] === 'image' && args[1] === 'inspect') {
  const name = args[args.length - 1];
  const format = args[args.indexOf('--format') + 1] ?? '';
  if (format.includes('RepoDigests')) out(JSON.stringify(state.repoDigests?.[name] ?? []));
  else {
    const image = state.images?.[name];
    if (!image) die(`Error response from daemon: No such image: ${name}`);
    out(`${image.id},${image.size},${image.created ?? '2026-12-20T09:08:07.123456789Z'}`);
  }
} else if (args[0] === 'tag') {
  // by name or by id, as Docker takes both
  if (!state.images?.[args[1]] && !Object.values(state.images ?? {}).some((i) => i.id === args[1])) die(`Error response from daemon: No such image: ${args[1]}`);
} else if (args[0] === 'push') {
  const did = state.push?.[args[1]];
  if (!did) die(`unexpected push of ${args[1]}`, 3);
  if (did.code) die(did.out, did.code);
  out(did.out);
} else if (args[0] === 'manifest' && args[1] === 'inspect') {
  const manifest = state.manifests?.[args[2]];
  if (!manifest) die(`no such manifest: ${args[2]}`);
  out(JSON.stringify(manifest, null, 2));
} else die(`the stand-in does not know: docker ${args.join(' ')}`, 2);
