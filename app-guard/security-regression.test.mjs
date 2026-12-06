import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { originOk, resolveListenHost, tokenOk } from './agent.mjs';
import { isAllowedLanRequest, isPathInsideVault } from './routes-integration.mjs';
import { createQuota2 } from './quota2.mjs';
import { createMobileSync } from './mobile.mjs';
import { createWatchSync } from './watch.mjs';
import { createValidTime } from './validtime.mjs';

test('security: originOk rejects Origin: null and mismatched ports', () => {
  assert.equal(originOk({ headers: { origin: 'null' } }), false);
  assert.equal(originOk({ headers: { origin: 'https://evil.example' } }), false);
  assert.equal(originOk({ headers: { origin: 'http://127.0.0.1:39100' } }, 39100), true);
  assert.equal(originOk({ headers: { origin: 'http://127.0.0.1:9999' } }, 39100), false);
  assert.equal(originOk({ headers: {} }, 39100), true);
});

test('security: LAN listener binds locally by default and opens only by explicit opt-in', () => {
  assert.equal(resolveListenHost({}, {}), '127.0.0.1');
  assert.equal(resolveListenHost({ network: { lanEnabled: true } }, {}), '0.0.0.0');
  assert.equal(resolveListenHost({}, { STUDYGUARD_LAN: '1' }), '0.0.0.0');
  assert.equal(resolveListenHost({ network: { lanEnabled: false } }, { STUDYGUARD_LAN: '0' }), '127.0.0.1');
});

test('security: LAN credentials grant only mobile routes and authenticated or paired APK downloads', () => {
  const lanToken = 'lan-secret';
  const reqFor = (url, authorization = '') => ({
    url,
    headers: { host: '192.168.1.20:39100', authorization },
  });
  const allowed = (url, method, req) => isAllowedLanRequest({ url, method, req, lanToken, tokenOk });

  const bearer = reqFor('/api/mobile/lan-sync', 'Bearer lan-secret');
  assert.equal(allowed('/api/mobile/lan-sync', 'POST', bearer), true);
  assert.equal(allowed('/api/mobile/jitai-policy', 'GET', reqFor('/api/mobile/jitai-policy', 'Bearer lan-secret')), true);
  for (const [url, method] of [
    ['/api/agent/manifest', 'GET'],
    ['/api/agent/call', 'POST'],
    ['/api/study/add', 'POST'],
  ]) {
    assert.equal(allowed(url, method, reqFor(url, 'Bearer lan-secret')), false, `${url} must reject lanToken`);
  }

  assert.equal(allowed('/download/mobile.apk', 'GET', reqFor('/download/mobile.apk')), false);
  assert.equal(allowed('/download/mobile.apk', 'GET', reqFor('/download/mobile.apk', 'Bearer lan-secret')), true);
});

test('security: vault path containment rejects prefix siblings and traversal', () => {
  const root = path.join(os.tmpdir(), 'sg-vault-boundary', 'vault');
  assert.equal(isPathInsideVault(root, path.join(root, 'note.md')), true);
  assert.equal(isPathInsideVault(root, path.join(os.tmpdir(), 'sg-vault-boundary', 'vault-evil', 'note.md')), false);
  assert.equal(isPathInsideVault(root, path.resolve(root, '..', 'vault-evil', 'note.md')), false);
  assert.equal(isPathInsideVault(root, root), false);
});

test('quota2 regression: rejects negative deltaSec, rolls back failed resetPool, preserves fractional minutes', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-q2-reg-'));
  try {
    let failWrites = false;
    const q = createQuota2({
      file: path.join(dir, 'monthly.json'),
      cfg: () => ({ quota2: { monthlyMinutes: 100 } }),
      writeFileImpl: (p, data, enc) => {
        if (failWrites) throw new Error('disk full');
        writeFileSync(p, data, enc);
      },
    });
    const neg = q.applyEvent({ eventId: 'neg-1', type: 'earn', deltaSec: -60 });
    assert.equal(neg.ok, false);
    assert.equal(q.state().seenEventIds.includes('neg-1'), false);

    // 0.5 min = 30s should not be rounded to 60s or 0s
    const earned = q.addEarned(0.5, { eventId: 'frac-1' });
    assert.equal(earned, 0.5);
    assert.equal(q.state().earnedSec, 30);

    // resetPool write failure must roll back epoch and counters
    const beforeEpoch = q.summary().epoch;
    failWrites = true;
    const r = q.resetPool({ reason: 'test_fail' });
    assert.equal(r.ok, false);
    assert.equal(q.summary().epoch, beforeEpoch);
    assert.equal(q.state().earnedSec, 30);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('mobile regression: onRemoteCommand pulls and executes without ReferenceError', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-mob-cmd-'));
  try {
    writeFileSync(path.join(dir, 'mobile.json'), JSON.stringify({ pcToken: 'test-pc-tok' }));
    const q = createQuota2({ file: path.join(dir, 'monthly.json'), cfg: () => ({ quota2: { monthlyMinutes: 100 } }) });
    const received = [];
    const mobile = createMobileSync({
      dataDir: dir,
      getConfig: () => ({ mobile: { enabled: true, relayBaseUrl: 'https://relay.example', device: 'phone1' } }),
      quota: q,
      onRemoteCommand: async (cmd) => { received.push(cmd); },
      fetchImpl: async (url) => {
        const s = String(url);
        if (s.includes('/v1/pull')) return { ok: true, status: 200, json: async () => ({ ok: true, rows: [] }) };
        if (s.includes('/v1/commands')) return { ok: true, status: 200, json: async () => ({ ok: true, commands: [{ id: 'c1', action: 'pause_30' }] }) };
        return { ok: true, status: 200, json: async () => ({ ok: true }) };
      },
    });
    const res = await mobile.sync();
    assert.equal(res.ok, true);
    assert.equal(received.length, 1);
    assert.equal(received[0].action, 'pause_30');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('watch regression: sync() fetches snapshots and studyState() ignores stale metrics', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-watch-reg-'));
  try {
    writeFileSync(path.join(dir, 'mobile.json'), JSON.stringify({ pcToken: 'pc-tok' }));
    let now = new Date('2026-12-03T10:00:00Z');
    const w = createWatchSync({
      dataDir: dir,
      getConfig: () => ({ watch: { enabled: true, device: 'watch1', relayBaseUrl: 'https://relay.example' } }),
      nowFn: () => now,
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          rows: [{
            batchId: 'b1',
            capturedAt: '2026-12-01T08:00:00Z',
            metrics: { hr: 130, stress: 85 },
          }],
        }),
      }),
    });
    const r = await w.sync();
    assert.equal(r.ok, true);
    assert.equal(r.rows, 1);
    const st = w.status();
    assert.equal(st.hostVitalState.code, 'unavailable');
    assert.equal(st.studyState, '体征已过期');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('validtime regression: settle() preserves active current-minute bucket', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-vt-reg-'));
  try {
    const vt = createValidTime({ file: path.join(dir, 'validtime.json') });
    vt.tick({ dtSec: 10, hasInput: true, pageActive: true, learning: true });
    const settled = vt.settle();
    assert.equal(settled, 0);
    // Bucket must still be alive with accumulated 10s
    const s = vt.summary();
    assert.equal(s.frontSec, 10);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
