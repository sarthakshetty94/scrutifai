// The bridge between the start screen (src/start/start.html) and the app. Only the start screen has it: the view
// that shows ScrutifAI's own pages has no preload at all (src/main.js).
// It passes the screen's content one way and five button presses the other way. Nothing else of Electron or Node
// is reachable from the page.
'use strict';

const { contextBridge, ipcRenderer } = require('electron');

const ACTIONS = ['retry', 'quit', 'get-docker', 'install-docker', 'close-anyway'];

contextBridge.exposeInMainWorld('scrutifaiStart', {
  /** Call `show` with what the screen shows, now and at every change. */
  onScreen(show) {
    ipcRenderer.on('screen', (_event, screen) => show(screen));
    ipcRenderer.send('screen-ready');
  },
  /** A button was pressed: 'retry', 'quit', 'get-docker', 'install-docker' or 'close-anyway'. */
  press(action) {
    if (ACTIONS.includes(action)) ipcRenderer.send('press', action);
  },
});
