// A stand-in for the app: it starts the stand-in tool through src/child.js, as the app starts `scrutifai up`,
// says so, and then waits to be ended by force, as a crash ends the app.
'use strict';

const path = require('node:path');
const { startTool } = require('../../src/child.js');

startTool(process.execPath, [path.join(__dirname, 'fake-up.js'), 'mark', process.argv[2]],
  { env: { ...process.env, SCRUTIFAI_HOST_APP_KEY: 'crash-test-shared-value-01' }, cwd: __dirname, input: true, outliveApp: process.argv[3] === 'outlive', key: 'crash-test-shared-value-01' },
  { text() {}, errText() {}, event() { process.stdout.write('ready\n'); }, exit() {} });
setInterval(() => {}, 1000);
