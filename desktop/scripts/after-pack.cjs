// electron-builder runs this after it has laid out the app's folder and before it makes the installer
// ("afterPack" in package.json). It puts what the app carries beside Electron into the app's resources:
//
//   resources/node/   node.exe, npm.cmd, npx.cmd, node_modules/npm
//   resources/cli/    the built command-line tool, with the list of programs a computer can have (cli/images)
//
// from desktop/resources (scripts/prepare-resources.mjs). A plain copy, file for file, as bytes: electron-builder's
// own "extraResources" leaves out every folder named node_modules, and npm lives in one.
// It also takes out Electron's sample app (default_app.asar), which comes along with the unpacked Electron and
// which this app never loads. Then it checks the packed folder (scripts/carry.cjs) and says what it holds. A packed
// folder without the list of programs, or with an npm settings file that is not the fixed text, stops the build.
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { checkCarried, copyTree, imagesLine, sha256Of } = require('./carry.cjs');

/** `say`: where the lines for the person who builds go (tests pass their own). */
exports.default = async function afterPack(context, say = console.log) {
  const from = path.join(context.packager.projectDir, 'resources');
  const to = path.join(context.appOutDir, 'resources');
  for (const part of ['node', 'cli']) {
    if (!fs.existsSync(path.join(from, part))) throw new Error(`no ${part}/ in ${from}: run "npm run resources" first`);
    copyTree(path.join(from, part), path.join(to, part));
  }
  fs.rmSync(path.join(to, 'default_app.asar'), { force: true });
  const carried = checkCarried(to);
  say(`the packed app carries, in ${to}:`);
  say(imagesLine(carried.images));
  say(`  node.exe sha256 ${sha256Of(path.join(to, 'node', 'node.exe'))}`);
  return carried;
};
