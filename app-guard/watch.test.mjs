import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createWatchSync } from './watch.mjs';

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
      capturedAt: '2026-12-01T08:00:00Z',
      metrics: {
        sleep: { hours: 5.2, score: 65 },
        stress: 72, // 6 hours old -> stale (> 180 min)
      },
    },
    {
      batchId: 'b2',
      capturedAt: '2026-12-01T13:50:00Z',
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
    assert.equal(st.latest.metrics.hr, 74);
    assert.equal(st.latest.metricMeta.hr.measuredAt, '2026-12-01T13:50:00Z');
    assert.equal(st.latest.metricMeta.hr.fromFallback, false);
    assert.equal(st.latest.metricMeta.hr.stale, false);

    // Sleep came from b1 (6h ago), within 24h window -> fresh fallback
    assert.equal(st.latest.metricMeta.sleep.measuredAt, '2026-12-01T08:00:00Z');
    assert.equal(st.latest.metricMeta.sleep.fromFallback, true);
    assert.equal(st.latest.metricMeta.sleep.stale, false);

    // Stress came from b1 (6h ago), > 3h window -> stale
    assert.equal(st.latest.metricMeta.stress.measuredAt, '2026-12-01T08:00:00Z');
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
      capturedAt: '2026-12-01T13:30:00Z',
      metrics: { sleep: { hours: 7.8, score: 86 }, stress: 32, hr: 68 },
    },
  ]);
  const dir2 = makeWatchDir([
    {
      batchId: 'b1',
      capturedAt: '2026-12-01T13:40:00Z',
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
