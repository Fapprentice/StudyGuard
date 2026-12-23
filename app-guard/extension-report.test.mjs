import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { setImmediate } from 'node:timers/promises';

test('visible pages retry failed reports, renew after acknowledgement and stop when hidden', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 100000 });
  const listeners = [];
  const events = {};
  const reports = [];
  const warnings = [];
  let tick;
  const noop = () => {};
  const runtime = {
    getManifest: () => ({ version: '1.2.1' }),
    onMessage: { addListener: fn => listeners.push(fn) },
    onStartup: { addListener: noop }, onInstalled: { addListener: noop },
    sendMessage: message => new Promise(resolve => {
      assert.equal(listeners[0](message, {}, resolve), true);
    }),
  };
  const document = { visibilityState: 'visible', querySelector: () => null, querySelectorAll: () => [],
    addEventListener: (name, fn) => { events[name] = fn; } };
  const context = {
    Date, URL, AbortSignal, document, window: document, location: { href: 'https://example.org/' },
    navigator: { userAgent: 'Edg/120' }, console: { warn: (...args) => warnings.push(args) },
    setInterval: fn => { tick = fn; },
    chrome: { runtime, storage: { local: { get: async () => ({ port: 39100 }), set: noop } },
      action: { setBadgeText: noop, setBadgeBackgroundColor: noop } },
    fetch: async (url, options) => {
      if (url.endsWith('/api/page')) {
        reports.push(JSON.parse(options.body));
        assert.ok(options.signal);
        if (reports.length === 1) return { ok: false, status: 503 };
      }
      return { ok: true, json: async () => ({ ok: true, tier: 'study' }) };
    },
  };
  for (const name of ['bg', 'cs']) {
    runInNewContext(readFileSync(new URL('./extension/' + name + '.js', import.meta.url), 'utf8'), context);
  }
  await setImmediate();
  assert.match(warnings[0][1], /503/);
  const advance = async ms => { t.mock.timers.tick(ms); tick(); await setImmediate(); };
  await advance(4000);
  assert.equal(reports.length, 1);
  await advance(8000);
  assert.equal(reports.length, 2);
  assert.equal(reports[1].browser, 'msedge');
  await advance(56000);
  assert.equal(reports.length, 2);
  await advance(4000);
  assert.equal(reports.length, 3);
  document.visibilityState = 'hidden';
  await advance(90000);
  await events.focus();
  assert.equal(reports.length, 3);
  document.visibilityState = 'visible';
  await events.pageshow();
  assert.equal(reports.length, 4);
  assert.equal(warnings.length, 1);
});
