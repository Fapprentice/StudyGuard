const { ipcRenderer } = require('electron');

globalThis.addEventListener('sg-theme', event => {
  if (['dark', 'light', 'system'].includes(event.detail)) ipcRenderer.send('sg-theme', event.detail);
});
