const { ipcRenderer } = require('electron');

globalThis.addEventListener('sg-theme', event => {
  if (['dark', 'light', 'system'].includes(event.detail)) ipcRenderer.send('sg-theme', event.detail);
});

globalThis.addEventListener('sg-hud-pin-on', () => {
  ipcRenderer.send('sg-hud-pin', true);
});

globalThis.addEventListener('sg-hud-pin-off', () => {
  ipcRenderer.send('sg-hud-pin', false);
});

ipcRenderer.on('sg-hud-expanded', (_event, expanded) => {
  if (typeof expanded === 'boolean') {
    globalThis.dispatchEvent(new Event(expanded ? 'sg-hud-expand' : 'sg-hud-collapse'));
  }
});
