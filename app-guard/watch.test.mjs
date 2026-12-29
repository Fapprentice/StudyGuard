import test from 'node:test';
import { createHash, createHmac, randomUUID } from 'node:crypto';
import { openDb } from '../relay/src/db.mjs';
import { createRelay } from '../relay/src/server.mjs';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createWatchSync, verifiedWatchSleepHours } from './watch.mjs';

function makeWatchDir(snapshots) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-watch-test-'));
  writeFileSync(path.join(dir, 'watch-state.json'), JSON.stringify({
    lastCapturedAt: snapshots.length ? snapshots[snapshots.length - 1].capturedAt : '',
    lastSyncAt: Date.now(),
    lastError: '',
    snapshots,
  }), 'utf8');
  return dir;
}

test('watch v3: preserves original measuredAt for fallback fields and marks stale/unsupported metrics', () => {
  const nowMs = Date.parse('2026-12-01T14:00:00Z');
  const dir = makeWatchDir([
    {
      batchId: 'b1',
      device: 'watch-test', capturedAt: '2026-12-01T08:00:00Z',
      metricTimes: { sleep: Date.parse('2026-12-01T08:00:00Z'), stress: Date.parse('2026-12-01T08:00:00Z') },
      metrics: {
        sleep: { hours: 5.2, score: 65 },
        stress: 72, // 6 hours old -> stale (> 180 min)
      },
    },
    {
      batchId: 'b2',
      device: 'watch-test', capturedAt: '2026-12-01T13:50:00Z',
      metricTimes: { hr: Date.parse('2026-12-01T13:50:00Z') },
      metrics: {
        hr: 74,
        spo2: 98,
      },
    },
  ]);

  try {
    const w = createWatchSync({
      dataDir: dir,
      getConfig: () => ({ watch: { enabled: true, device: 'watch-test' } }),
      nowFn: () => nowMs,
    });
    const st = w.status();
    assert.deepEqual(st.heartTrend, [[Date.parse('2026-12-01T13:50:00Z'), 74]]);
    assert.equal(st.latest.metrics.hr, 74);
    assert.equal(st.latest.metricMeta.hr.measuredAt, '2026-12-01T13:50:00.000Z');
    assert.equal(st.latest.metricMeta.hr.fromFallback, false);
    assert.equal(st.latest.metricMeta.hr.stale, false);

    // Sleep came from b1 (6h ago), within 24h window -> fresh fallback
    assert.equal(st.latest.metricMeta.sleep.measuredAt, '2026-12-01T08:00:00.000Z');
    assert.equal(st.latest.metricMeta.sleep.fromFallback, true);
    assert.equal(st.latest.metricMeta.sleep.stale, false);

    // Stress came from b1 (6h ago), > 3h window -> stale
    assert.equal(st.latest.metricMeta.stress.measuredAt, '2026-12-01T08:00:00.000Z');
    assert.equal(st.latest.metricMeta.stress.fromFallback, true);
    assert.equal(st.latest.metricMeta.stress.stale, true);

    // BP missing -> unsupported
    assert.equal(st.latest.metricMeta.bp.quality, 'unsupported');

    // Vital state should reflect low-energy from fresh 5.2h sleep
    assert.equal(st.hostVitalState.code, 'low-energy');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('watch v3: derives optimal and high-stress vital states accurately', () => {
  const nowMs = Date.parse('2026-12-01T14:00:00Z');
  const dir1 = makeWatchDir([
    {
      batchId: 'b1',
      device: 'watch-grasslte', capturedAt: '2026-12-01T13:30:00Z',
      metricTimes: { sleep: Date.parse('2026-12-01T13:30:00Z'), stress: Date.parse('2026-12-01T13:30:00Z'), hr: Date.parse('2026-12-01T13:30:00Z') },
      metrics: { sleep: { hours: 7.8, score: 86 }, stress: 32, hr: 68 },
    },
  ]);
  const dir2 = makeWatchDir([
    {
      batchId: 'b1',
      device: 'watch-grasslte', capturedAt: '2026-12-01T13:40:00Z',
      metricTimes: { sleep: Date.parse('2026-12-01T13:40:00Z'), stress: Date.parse('2026-12-01T13:40:00Z'), hr: Date.parse('2026-12-01T13:40:00Z') },
      metrics: { sleep: { hours: 7.5, score: 82 }, stress: 68, hr: 82 },
    },
  ]);
  try {
    const w1 = createWatchSync({ dataDir: dir1, getConfig: () => ({}), nowFn: () => nowMs });
    assert.equal(w1.status().hostVitalState.code, 'optimal');

    const w2 = createWatchSync({ dataDir: dir2, getConfig: () => ({}), nowFn: () => nowMs });
    assert.equal(w2.status().hostVitalState.code, 'high-stress');
  } finally {
    rmSync(dir1, { recursive: true, force: true });
    rmSync(dir2, { recursive: true, force: true });
  }
});

test('watch: legacy, future, mixed devices and invalid measurement times never become fresh', (t) => {
  const now = Date.now();
  const capturedAt = new Date(now - 10_000).toISOString();
  const device = 'watch-test';
  for (const time of [undefined, 'not-a-time', now + 1, now - 5000, 0, String(now - 10000)]) {
    const dir = makeWatchDir([
      { device, capturedAt, metrics: { stress: 78 }, metricTimes: { stress: now - 15_000 } },
      { device, capturedAt, receivedAt: new Date(now).toISOString(), metrics: { stress: 78, hr: 74 },
        metricTimes: { stress: time, hr: time }, metricMeta: { stress: { measuredAt: capturedAt } } },
      { device: 'other', capturedAt, metrics: { stress: 22 }, metricTimes: { stress: now - 10_000 } },
    ]);
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const watch = createWatchSync({ dataDir: dir, getConfig: () => ({ watch: { device } }), nowFn: () => now });
    assert.deepEqual(watch.status().heartTrend, []);
    const { latest, hostVitalState } = watch.status();
    assert.equal(latest.metrics.stress, 78);
    assert.equal(latest.metricTimes.stress, undefined);
    assert.equal(latest.metricMeta.stress.measuredAt, '');
    assert.equal(latest.metricMeta.stress.stale, true);
    assert.equal(latest.metricMeta.stress.quality, 'unverified');
    assert.equal(hostVitalState.code, 'unavailable');
    assert.equal(hostVitalState.updatedAt, '');
  }
});

test('watch: signed local Relay to device preview preserves per-metric origin and expiry', async (t) => {
  const device = 'watch-synthetic';
  const token = 'synthetic-watch-test';
  const pcToken = 'synthetic-pc-test';
  const dir = makeWatchDir([]);
  const db = openDb(':memory:');
  const server = createRelay({ db, deviceTokens: new Map([[device, token]]), pcToken });
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  const relayBaseUrl = 'http://127.0.0.1:' + server.address().port;
  writeFileSync(path.join(dir, 'mobile.json'), JSON.stringify({ pcToken }));
  const watch = createWatchSync({ dataDir: dir, getConfig: () => ({ watch: { device, relayBaseUrl } }) });
  const post = async (payload) => {
    const body = JSON.stringify(payload);
    const timestamp = String(Math.floor(Date.now() / 1000));
    const nonce = randomUUID();
    const hash = createHash('sha256').update(body).digest('hex');
    const signature = createHmac('sha256', token).update([timestamp, nonce, device, hash].join('\n')).digest('hex');
    const response = await fetch(relayBaseUrl + '/v1/health', { method: 'POST', body, headers: {
      Authorization: 'Bearer ' + token, 'Content-Type': 'application/json', 'X-Device-Id': device,
      'X-Timestamp': timestamp, 'X-Nonce': nonce, 'X-Signature': signature,
    } });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).accepted, 1);
    assert.equal((await watch.sync()).ok, true);
  };
  const now = Date.now();
  const measured = now - 90_000;
  await post({ batchId: 'watch-legacy-1', capturedAt: new Date(now - 50_000).toISOString(), metrics: { stress: 74 } });
  assert.equal(watch.status().latest.metricMeta.stress.quality, 'unverified');
  assert.equal(watch.status().hostVitalState.code, 'unavailable');
  await post({ batchId: 'watch-stale-2', capturedAt: new Date(now - 40_000).toISOString(),
    metrics: { stress: 74 }, metricTimes: { stress: now - 4 * 60 * 60_000 } });
  assert.equal(watch.status().latest.metricMeta.stress.stale, true);
  await post({ batchId: 'watch-active-3', capturedAt: new Date(now - 30_000).toISOString(),
    metrics: { stress: 74, hr: 86 }, metricTimes: { stress: measured, hr: now - 31_000 },
    metricMeta: { stress: { source: 'measureReport', unit: 'score' } } });
  const current = watch.status().latest;
  assert.equal(current.metricTimes.stress, new Date(measured).toISOString());
  assert.equal(current.metricTimes.hr, new Date(now - 31_000).toISOString());
  assert.equal(current.metricMeta.stress.measuredAt, current.metricTimes.stress);
  assert.equal(current.metricMeta.stress.source, 'measureReport');
  assert.equal(current.metricMeta.stress.unit, 'score');
  assert.equal(watch.status().hostVitalState.code, 'high-stress');
  await post({ batchId: 'watch-partial-4', capturedAt: new Date(now - 10_000).toISOString(),
    metrics: { hr: 80 }, metricTimes: { hr: now - 11_000 } });
  const partial = watch.status().latest;
  assert.equal(partial.metricTimes.stress, current.metricTimes.stress);
  assert.equal(partial.metricMeta.stress.fromFallback, true);
  assert.equal(partial.metricMeta.stress.source, 'measureReport');
});

test('watch: skin temperature alone cannot imply a study state or device advice', (t) => {
  const now = Date.now();
  const device = 'watch-synthetic';
  const dataDir = makeWatchDir([{ device, capturedAt: new Date(now).toISOString(),
    metrics: { skinTempC: 34 }, metricTimes: { skinTempC: now - 1000 } }]);
  t.after(() => rmSync(dataDir, { recursive: true, force: true }));
  const config = { device, relayBaseUrl: 'https://relay.invalid' };
  const watch = createWatchSync({ dataDir, getConfig: () => ({ watch: config }) });
  assert.equal(watch.status().hostVitalState.code, 'unavailable');
  assert.equal(watch.status().sourceConfigured, true);
  config.relayBaseUrl = '';
  assert.equal(watch.status().sourceConfigured, false);
});

test('verifiedWatchSleepHours accepts fresh measured sleep and rejects stale, fallback, disabled or invalid clocks', () => {
  const nowMs = Date.parse('2026-12-13T10:00:00Z');
  const freshAt = '2026-12-13T07:00:00Z';
  const base = {
    enabled: true,
    latest: {
      metrics: { sleep: { hours: 5.44 } },
      metricTimes: { sleep: freshAt },
      metricMeta: { sleep: { quality: 'ok', stale: false, fromFallback: false, measuredAt: freshAt } },
    },
  };
  assert.equal(verifiedWatchSleepHours(base, nowMs), 5.4);
  assert.equal(verifiedWatchSleepHours({ ...base, enabled: false }, nowMs), null);
  assert.equal(verifiedWatchSleepHours({
    ...base,
    latest: { ...base.latest, metricMeta: { sleep: { quality: 'ok', stale: true, fromFallback: false, measuredAt: freshAt } } },
  }, nowMs), null);
  assert.equal(verifiedWatchSleepHours({
    ...base,
    latest: { ...base.latest, metricMeta: { sleep: { quality: 'ok', stale: false, fromFallback: true, measuredAt: freshAt } } },
  }, nowMs), null);
  assert.equal(verifiedWatchSleepHours({
    ...base,
    latest: { ...base.latest, metricTimes: { sleep: '2026-12-13T11:00:00Z' }, metricMeta: { sleep: { quality: 'ok', stale: false, fromFallback: false, measuredAt: '2026-12-13T11:00:00Z' } } },
  }, nowMs), null);
  assert.throws(() => verifiedWatchSleepHours(base, NaN), TypeError);
});

test('watch: LAN ingestSnapshot updates state without cloud relay and rejects invalid payloads', async (t) => {
  const now = Date.parse('2026-12-19T12:30:00Z');
  const dir = makeWatchDir([]);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const watch = createWatchSync({
    dataDir: dir,
    getConfig: () => ({ watch: { enabled: true, device: 'watch-grasslte', relayBaseUrl: '' } }),
    nowFn: () => now,
  });

  // Cloud relay empty -> sync skips cleanly without error pollution
  const skipped = await watch.sync();
  assert.equal(skipped.ok, false);
  assert.equal(skipped.skipped, true);
  assert.equal(watch.status().lastError, '');
  assert.equal(watch.status().sourceConfigured, false);

  // Fail-fast rejections for malformed, future, or wrong-device snapshots
  assert.throws(() => watch.ingestSnapshot(null), TypeError);
  assert.throws(() => watch.ingestSnapshot({ capturedAt: '2026-12-19T12:25:00Z' }), TypeError);
  assert.throws(() => watch.ingestSnapshot({ capturedAt: 'not-a-date', metrics: { hr: 70 } }), TypeError);
  assert.throws(() => watch.ingestSnapshot({ capturedAt: '2026-12-19T13:30:00Z', metrics: { hr: 70 } }), RangeError);
  assert.throws(() => watch.ingestSnapshot({ device: 'other-watch', capturedAt: '2026-12-19T12:25:00Z', metrics: { hr: 70 } }), RangeError);

  // Valid LAN watch snapshot with real metricTimes activates sourceConfigured and fresh vital state
  const measuredMs = Date.parse('2026-12-19T12:20:00Z');
  const res = watch.ingestSnapshot({
    batchId: 'lan-batch-1',
    device: 'watch-grasslte',
    capturedAt: '2026-12-19T12:25:00Z',
    metrics: { hr: 68, stress: 25, sleep: { hours: 7.5, score: 82 } },
    metricTimes: { hr: measuredMs, stress: measuredMs, sleep: measuredMs },
  });
  assert.equal(res.ok, true);
  assert.equal(res.accepted, 1);
  const st = watch.status();
  assert.equal(st.sourceConfigured, true);
  assert.equal(st.hostVitalState.code, 'optimal');
  assert.equal(st.latest.metrics.hr, 68);
  assert.equal(st.latest.metricMeta.sleep.quality, 'ok');
  assert.equal(st.latest.metricMeta.sleep.stale, false);
});

test('watch plugin LAN routes enforce bearer token, reject invalid snapshots, and return full quota payload', async (t) => {
  const { createWatchPlugin } = await import('./plugin-watch.mjs');
  const now = Date.parse('2026-12-29T14:00:00Z');
  const dir = makeWatchDir([]);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const watch = createWatchSync({
    dataDir: dir,
    getConfig: () => ({ watch: { enabled: true, device: 'watch-grasslte', relayBaseUrl: '' } }),
    nowFn: () => now,
  });
  let pulsed = 0;
  const plugin = createWatchPlugin({
    watch,
    watchDefault: { enabled: true, device: 'watch-grasslte' },
    getCfg: () => ({ watch: { enabled: true, device: 'watch-grasslte' } }),
    cfgPath: path.join(dir, 'config.json'),
    dataDir: dir,
    tokenOk: (req, tok) => req.headers.authorization === `Bearer ${tok}`,
    getAgentToken: () => 'lan-secret-token',
    getLanQuotaPayload: () => ({ monthKey: '2026-12', remainMin: 120, totalMin: 150, usedMin: 30, nextQuestTitle: '真实场景验证' }),
    emitSystemPulse: () => { pulsed++; },
    writeFileAtomic: () => {},
    log: () => {},
  });

  const call = async (url, method, headers = {}, body = {}) => {
    let status = 0;
    let payload = null;
    const handled = await plugin.handleRoute(
      { method, headers },
      { writeHead(code) { status = code; }, end(text) { payload = JSON.parse(text); } },
      { url, port: 39100, cors: {}, originOk: () => false, readBody: async () => body },
    );
    return { handled, status, payload };
  };

  assert.equal(plugin.matchesRoute('/api/mobile/watch-sync', 'POST'), true);
  assert.equal(plugin.matchesRoute('/api/mobile/jitai-policy', 'GET'), true);

  // Missing or wrong bearer token rejected with 403
  assert.equal((await call('/api/mobile/watch-sync', 'POST', {}, {})).status, 403);
  assert.equal((await call('/api/mobile/jitai-policy', 'GET', { authorization: 'Bearer wrong' })).status, 403);

  // Invalid snapshot rejected with 400
  const bad = await call('/api/mobile/watch-sync', 'POST', { authorization: 'Bearer lan-secret-token' }, { capturedAt: 'bad' });
  assert.equal(bad.status, 400);

  // Valid LAN snapshot accepted with 200 and updates watch status
  const measuredMs = Date.parse('2026-12-29T13:55:00Z');
  const okSync = await call('/api/mobile/watch-sync', 'POST', { authorization: 'Bearer lan-secret-token' }, {
    batchId: 'lan-http-1',
    device: 'watch-grasslte',
    capturedAt: '2026-12-29T13:58:00Z',
    metrics: { hr: 67, spo2: 100, stress: 30, sleep: { hours: 7.2, score: 80 } },
    metricTimes: { hr: measuredMs, spo2: measuredMs, stress: measuredMs, sleep: measuredMs },
  });
  assert.equal(okSync.status, 200);
  assert.equal(okSync.payload.ok, true);
  assert.equal(pulsed, 1);
  assert.equal(watch.status().latest.metrics.hr, 67);

  // LAN quota pull returns full payload
  const okQuota = await call('/api/mobile/jitai-policy', 'GET', { authorization: 'Bearer lan-secret-token' });
  assert.equal(okQuota.status, 200);
  assert.equal(okQuota.payload.remainMin, 120);
  assert.equal(okQuota.payload.nextQuestTitle, '真实场景验证');
});
