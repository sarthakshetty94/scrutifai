// The start screen. It shows what the app tells it (src/state.js screenOf) and passes four button presses back.
// Text is always set as text, never as HTML.
'use strict';

const el = (id) => document.getElementById(id);

function show(screen) {
  el('title').textContent = screen.title;
  el('note').textContent = screen.note;
  el('note').hidden = !screen.note;
  el('busy').hidden = !screen.busy;
  const list = el('lines');
  list.replaceChildren(...screen.lines.map((line) => {
    const item = document.createElement('li');
    item.textContent = line;
    return item;
  }));
  list.hidden = screen.lines.length === 0;
  const b = screen.buttons;
  el('buttons').hidden = !(b.docker || b.retry || b.quit || b.close);
  el('docker').hidden = !b.docker;
  el('retry').hidden = !b.retry;
  el('quit').hidden = !b.quit;
  // only after a stop that takes too long
  el('close').hidden = !b.close;
  // with Docker missing, getting it is the main thing to do. Otherwise it is Try again.
  el('retry').className = b.docker ? '' : 'primary';
}

el('docker').addEventListener('click', () => window.scrutifaiStart.press('get-docker'));
el('retry').addEventListener('click', () => window.scrutifaiStart.press('retry'));
el('quit').addEventListener('click', () => window.scrutifaiStart.press('quit'));
el('close').addEventListener('click', () => window.scrutifaiStart.press('close-anyway'));
window.scrutifaiStart.onScreen(show);
