import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createGrowthEngine } from './growth.mjs';
import { createHealthMonitor } from './health-monitor.mjs';
import { createSecretStore } from './secret-store.mjs';
import { createMijiaRadarBridge } from './mijia-radar.mjs';

test('offscreen exploit fix: pre-existing PC idle time cannot instantly pass newly spawned high-stress event', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-harden-offscreen-'));
  let now = new Date('2026-12-05T12:00:00+08:00');
  try {
    const g = createGrowthEngine({ dataDir: dir, nowFn: () => now });
    // Trigger high-stress event at 12:00:00
    g.syncVitalEvents({ code: 'high-stress', label: '心率偏高', reason: '当前心率 111 bpm' });

    // 10 seconds later, PC has been idle for 154 minutes (from BEFORE the event was created!)
    now = new Date('2026-12-05T12:00:10+08:00');
    const adjEarly = g.adjudicateTimedGoals({ pcIdleSec: 154 * 60, cameraAwaySec: 0 });
    assert.equal(adjEarly.passed.length, 0, 'pre-existing idle time must NOT auto-pass a 10s-old event');

    // 6 minutes AFTER event creation, genuine post-event away time >= 5 min DOES pass it
    now = new Date('2026-12-05T12:06:00+08:00');
    const adjAfter = g.adjudicateTimedGoals({ pcIdleSec: 160 * 60, cameraAwaySec: 0 });
    assert.equal(adjAfter.passed.length, 1);
    assert.match(adjAfter.passed[0].reason, /触发后离屏放松/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('cold-start restraint marks trajectory sandbox and cognitive fingerprint as insufficientData on empty profile', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-harden-cold-'));
  try {
    const g = createGrowthEngine({ dataDir: dir });
    const dash = g.getDashboard();
    assert.equal(dash.trajectorySandbox.insufficientData, true);
    assert.equal(dash.trajectorySandbox.confidence, 'insufficient');
    assert.match(dash.trajectorySandbox.headline, /数据积累中/);
    assert.equal(dash.cognitiveFingerprint.insufficientData, true);
    assert.equal(dash.dopamineBaseline.insufficientData, true);
    assert.equal(dash.dopamineBaseline.label, '待采样');
    assert.match(dash.dopamineBaseline.advice, /暂不生成估分/);
    assert.equal(dash.dopamineBaseline.factors.includes('今日娱乐消耗较低'), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('createHealthMonitor tracks heartbeats, escalates consecutive errors, and clears on recovery', () => {
  const hm = createHealthMonitor();
  hm.register('mijia', '米家存在雷达');
  hm.recordError('mijia', new Error('rate limit -127'));
  let snap = hm.snapshot();
  assert.equal(snap.overall, 'warn');
  hm.recordError('mijia', new Error('rate limit -127 again'));
  snap = hm.snapshot();
  assert.equal(snap.overall, 'error');
  assert.equal(snap.errorNodes, 1);
  assert.equal(snap.recentErrors.length, 2);

  hm.recordOk('mijia', '在座 · 134lx');
  snap = hm.snapshot();
  assert.equal(snap.overall, 'ok');
  assert.equal(snap.nodes[0].consecutiveErrors, 0);
});

test('createSecretStore encrypts/decrypts transparently and auto-migrates plaintext mijia.json', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-harden-secret-'));
  try {
    const store = createSecretStore({ dataDir: dir, useDpapi: false });
    const enc = store.encryptString('super-secret-token');
    assert.ok(enc.startsWith('enc:v1:'));
    assert.equal(store.decryptString(enc), 'super-secret-token');
    assert.equal(store.decryptString('legacy-plaintext'), 'legacy-plaintext');

    // Write legacy plaintext mijia.json, then initialize bridge with secretStore
    const mijiaPath = path.join(dir, 'mijia.json');
    writeFileSync(mijiaPath, JSON.stringify({
      userId: '10001',
      ssecurity: 'plain-ssec',
      serviceToken: 'plain-stoken',
    }), 'utf8');

    const bridge = createMijiaRadarBridge({ dataDir: dir, secretStore: store });
    assert.equal(bridge.status().bound, true);
    const onDisk = JSON.parse(readFileSync(mijiaPath, 'utf8'));
    assert.ok(onDisk.serviceToken.startsWith('enc:v1:'), 'plaintext serviceToken should be migrated to ciphertext');
    assert.ok(onDisk.ssecurity.startsWith('enc:v1:'), 'plaintext ssecurity should be migrated to ciphertext');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
