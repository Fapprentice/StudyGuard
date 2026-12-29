import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { createRequire } from 'node:module';

const source = readFileSync(new URL('../main.js', import.meta.url), 'utf8');
const req = createRequire(import.meta.url);

test('window theme rejects other frames and invalid modes and restores system mode', () => {
  const nativeTheme = { themeSource: 'system', get shouldUseDarkColors() { return this.themeSource === 'dark'; } };
  const bind = runInNewContext(source.slice(source.indexOf('function syncWindowTheme('),
    source.indexOf('function createWindow(')) + 'syncWindowTheme', { nativeTheme });
  const webContents = new (req('node:events').EventEmitter)();
  const colors = [];
  const overlays = [];
  bind({
    webContents,
    setBackgroundColor: color => colors.push(color),
    setTitleBarOverlay: cfg => overlays.push({ ...cfg }),
  });
  webContents.mainFrame = {};
  webContents.emit('ipc-message', { senderFrame: {} }, 'sg-theme', 'dark');
  assert.equal(nativeTheme.themeSource, 'system');
  for (const [mode, expected] of [['dark', 'dark'], ['invalid', 'dark'], ['light', 'light'], ['system', 'system']]) {
    webContents.emit('ipc-message', { senderFrame: webContents.mainFrame }, 'sg-theme', mode);
    assert.equal(nativeTheme.themeSource, expected);
  }
  assert.deepEqual(colors, ['#0e0f12', '#f5f4ef', '#f5f4ef']);
  assert.deepEqual(overlays, [
    { color: '#00000000', symbolColor: '#eff4ff', height: 34 },
    { color: '#00000000', symbolColor: '#171f36', height: 34 },
    { color: '#00000000', symbolColor: '#171f36', height: 34 },
  ]);
});

test('unpacked Chromium extension trusts only the synced directory or explicit override', () => {
  const configure = runInNewContext(source.slice(source.indexOf('function configureExtension'), source.indexOf('function syncExtension')) + 'configureExtension', { require: req });
  const env = {};
  configure(null, env, 'win32');
  assert.deepEqual(env, {});
  const dir = String.raw`c:\Users\lianyue\AppData\Roaming\study-guard\extension`;
  configure(dir, env, 'win32');
  assert.equal(env.STUDYGUARD_EXTENSION_ORIGIN, 'chrome-extension://poonlckbhdcfhnjkgeegbdfgndjbcakl');
  const other = {};
  configure(dir + '2', other, 'win32');
  assert.notEqual(other.STUDYGUARD_EXTENSION_ID, env.STUDYGUARD_EXTENSION_ID);
  assert.throws(() => configure(dir, { ...env, STUDYGUARD_EXTENSION_ORIGIN: other.STUDYGUARD_EXTENSION_ORIGIN }, 'win32'), /配置无效/);
  assert.throws(() => configure(dir, { STUDYGUARD_EXTENSION_ID: '*' }, 'win32'), /配置无效/);
});

function probe(flag, value, packaged, lock = true) {
  const calls = [];
  const pending = new Promise(() => {});
  const app = {
    isPackaged: packaged,
    exit: code => calls.push(code),
    requestSingleInstanceLock: () => { calls.push('lock'); return lock; },
    getPath: key => { calls.push(key); return 'tmp'; },
    setPath: key => calls.push(key),
    setAppLogsPath() {}, disableHardwareAcceleration() {}, commandLine: { appendSwitch() {} },
    whenReady: () => { calls.push('ready'); return pending; },
    on: event => calls.push(event),
  };
  runInNewContext(source, {
    process: { argv: flag ? ['--studyguard-packaged-smoke'] : [], env: value === undefined ? {} : { STUDYGUARD_PACKAGED_SMOKE: value } },
    require: id => id === 'electron' ? { app } : id === 'node:fs' ? { mkdtempSync: () => 'new-root' } : req(id),
    setTimeout: () => ({ unref() {} }),
  });
  return calls;
}

test('packaged check: no accidentally missing flag or developer run may start a live session', () => {
  assert.deepEqual(probe(true, undefined, true), [2]);
  assert.deepEqual(probe(false, '1', true), [2]);
  assert.deepEqual(probe(true, '0', true), [2]);
  assert.deepEqual(probe(true, '1', false), [2]);
  assert.deepEqual(probe(true, '1', true), ['temp', 'userData', 'sessionData', 'crashDumps', 'ready']);
  assert.deepEqual(probe(false, undefined, true, false), ['lock', 0]);
  assert.ok(probe(false, undefined, true).includes('second-instance'));
});

test('candidate and lock agree; packaged smoke has no production guard or network startup', () => {
  const pkg = req('../package.json');
  const lock = req('../package-lock.json');
  assert.equal(pkg.version, lock.version);
  assert.equal(pkg.version, lock.packages[''].version);
  const smoke = source.slice(source.indexOf('async function packagedSmoke'), source.indexOf('const gotLock ='));
  assert.doesNotMatch(smoke, /ensureGuard|syncExtension|globalShortcut|startWatcher|startupPreflight|requestSingleInstanceLock/);
  assert.match(smoke, /sandbox: true/);
  assert.match(smoke, /nodeIntegration: false/);
  assert.match(smoke, /default-src 'none'/);
  assert.match(smoke, /setPermissionCheckHandler\(\(\) => false\)/);
});
