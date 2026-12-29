import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createQuota2 } from './quota2.mjs';

function makeTempDir() {
  return mkdtempSync(path.join(os.tmpdir(), 'sg-quota2-test-'));
}

test('quota2 v3: migrates legacy v2 monthly.json cleanly and keeps integer seconds', () => {
  const dir = makeTempDir();
  try {
    const file = path.join(dir, 'monthly.json');
    writeFileSync(file, JSON.stringify({
      monthKey: '2026-12',
      base: 100,
      earned: 20,
      used: 1800,
      usedMobile: 600,
      penalty: 5,
      bonus: 10,
      carry: 0,
    }), 'utf8');

    const q = createQuota2({
      file,
      cfg: { quota2: { monthlyMinutes: 100 } },
      nowFn: () => new Date('2026-12-05T10:00:00Z'),
    });
    const s = q.summary();
    assert.equal(s.version, 3);
    assert.equal(s.epoch, 1);
    assert.equal(s.baseMin, 100);
    assert.equal(s.earnedMin, 20);
    assert.equal(s.bonusMin, 10);
    assert.equal(s.penaltyMin, 5);
    assert.equal(s.usedSec, 1800);
    assert.equal(s.usedMobileSec, 600);
    // (100 + 20 + 10 - 5) * 60 - 1800 = 7500 - 1800 = 5700 sec = 95 min
    assert.equal(s.remainSec, 5700);
    assert.equal(s.remainMin, 95);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('quota2 v3: idempotent eventId prevents duplicate settlement on replay and restart', () => {
  const dir = makeTempDir();
  try {
    const file = path.join(dir, 'monthly.json');
    const now = () => new Date('2026-12-05T10:00:00Z');
    const q1 = createQuota2({ file, cfg: { quota2: { monthlyMinutes: 100 } }, nowFn: now });

    const r1 = q1.applyEvent({ eventId: 'evt-mobile-001', type: 'consume_mobile', deltaSec: 300, source: 'mobile' });
    assert.equal(r1.ok, true);
    assert.equal(r1.appliedSec, 300);
    assert.equal(q1.summary().usedMobileSec, 300);

    // Same process replay
    const r2 = q1.applyEvent({ eventId: 'evt-mobile-001', type: 'consume_mobile', deltaSec: 300, source: 'mobile' });
    assert.equal(r2.ok, true);
    assert.equal(r2.duplicate, true);
    assert.equal(r2.appliedSec, 0);
    assert.equal(q1.summary().usedMobileSec, 300);

    // Restart process replay
    const q2 = createQuota2({ file, cfg: { quota2: { monthlyMinutes: 100 } }, nowFn: now });
    const r3 = q2.applyEvent({ eventId: 'evt-mobile-001', type: 'consume_mobile', deltaSec: 300, source: 'mobile' });
    assert.equal(r3.duplicate, true);
    assert.equal(q2.summary().usedMobileSec, 300);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('quota2 v3: resetPool bumps epoch and rejects stale epoch late events', () => {
  const dir = makeTempDir();
  try {
    const file = path.join(dir, 'monthly.json');
    const now = () => new Date('2026-12-05T10:00:00Z');
    const q = createQuota2({ file, cfg: { quota2: { monthlyMinutes: 100 } }, nowFn: now });

    const epoch1 = q.summary().epoch;
    assert.equal(epoch1, 1);
    q.applyEvent({ eventId: 'e1-use', type: 'consume_mobile', deltaSec: 1200, epoch: epoch1 });
    assert.equal(q.summary().remainSec, 4800);

    const afterReset = q.resetPool({ reason: 'test_reset' });
    assert.equal(afterReset.epoch, 2);
    assert.equal(afterReset.remainSec, 6000);
    assert.equal(afterReset.usedMobileSec, 0);

    // Late mobile backfill from epoch 1 must not pollute epoch 2
    const stale = q.applyEvent({ eventId: 'e1-late', type: 'consume_mobile', deltaSec: 900, epoch: 1 });
    assert.equal(stale.ok, true);
    assert.equal(stale.staleEpoch, true);
    assert.equal(stale.appliedSec, 0);
    assert.equal(q.summary().remainSec, 6000);
    assert.equal(q.summary().usedMobileSec, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('quota2 v3: persistent pause intervals block consumption across restarts until ended', () => {
  const dir = makeTempDir();
  try {
    const file = path.join(dir, 'monthly.json');
    let current = new Date('2026-12-05T10:00:00Z');
    const nowFn = () => current;

    const q1 = createQuota2({ file, cfg: { quota2: { monthlyMinutes: 100 } }, nowFn });
    const started = q1.startPause({ durationMin: 30, scope: 'consume', reason: '午休' });
    assert.equal(started.ok, true);
    assert.equal(q1.isPaused({ scope: 'consume' }), true);

    // Simulate restart during pause
    current = new Date('2026-12-05T10:15:00Z');
    const q2 = createQuota2({ file, cfg: { quota2: { monthlyMinutes: 100 } }, nowFn });
    assert.equal(q2.isPaused({ scope: 'consume' }), true);

    const duringPause = q2.applyEvent({ type: 'consume_pc', deltaSec: 600, occurredAt: current });
    assert.equal(duringPause.paused, true);
    assert.equal(duringPause.appliedSec, 0);
    assert.equal(q2.summary().usedSec, 0);

    // Study earning is still allowed while scope='consume'
    const earnDuringPause = q2.applyEvent({ type: 'earn', deltaSec: 300, occurredAt: current });
    assert.equal(earnDuringPause.appliedSec, 300);
    assert.equal(q2.summary().earnedMin, 5);

    // After pause expires, consumption resumes
    current = new Date('2026-12-05T10:35:00Z');
    assert.equal(q2.isPaused({ scope: 'consume' }), false);
    const afterPause = q2.applyEvent({ type: 'consume_pc', deltaSec: 600, occurredAt: current });
    assert.equal(afterPause.appliedSec, 600);
    assert.equal(q2.summary().usedSec, 600);

    // Explicit endPause closes open-ended pause
    q2.startPause({ durationMin: 0, scope: 'consume', reason: '开发暂停' });
    assert.equal(q2.isPaused({ scope: 'consume' }), true);
    const ended = q2.endPause({ scope: 'consume' });
    assert.equal(ended.ok, true);
    assert.equal(ended.closed, 1);
    assert.equal(q2.isPaused({ scope: 'consume' }), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('quota2 v3: adjustments preserve audit trail and disk write failure rolls back memory', () => {
  const dir = makeTempDir();
  try {
    const file = path.join(dir, 'monthly.json');
    const eventsFile = path.join(dir, 'ledger-events.jsonl');
    let failWrite = false;
    const q = createQuota2({
      file,
      eventsFile,
      cfg: { quota2: { monthlyMinutes: 100 } },
      nowFn: () => new Date('2026-12-05T10:00:00Z'),
      writeFileImpl: (p, data, enc) => {
        if (failWrite) throw new Error('ENOSPC: disk full');
        writeFileSync(p, data, enc);
      },
    });

    const adj = q.addAdjustmentSec(600, '误扣补偿', { eventId: 'adj-1' });
    assert.equal(adj.ok, true);
    assert.equal(q.summary().adjustmentMin, 10);
    assert.equal(q.summary().remainMin, 110);

    const lines = readFileSync(eventsFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.ok(lines.some((l) => l.type === 'adjustment' && l.eventId === 'adj-1'));

    // Disk failure must fail and roll back memory state
    failWrite = true;
    const failed = q.applyEvent({ eventId: 'evt-fail', type: 'consume_mobile', deltaSec: 600 });
    assert.equal(failed.ok, false);
    assert.match(failed.error, /ENOSPC/);
    assert.equal(q.summary().usedMobileSec, 0);
    assert.equal(q.summary().remainMin, 110);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('quota2 v3: month rollover archives previous month and increments epoch', () => {
  const dir = makeTempDir();
  try {
    const file = path.join(dir, 'monthly.json');
    let current = new Date(2026, 10, 30, 23, 50, 0);
    const q = createQuota2({
      file,
      cfg: { quota2: { monthlyMinutes: 100, carryOver: false } },
      nowFn: () => current,
    });
    q.addEarned(30);
    assert.equal(q.summary().monthKey, '2026-11');
    assert.equal(q.summary().epoch, 1);

    current = new Date(2026, 11, 1, 0, 5, 0);
    const s = q.summary();
    assert.equal(s.monthKey, '2026-12');
    assert.equal(s.epoch, 2);
    assert.equal(s.earnedMin, 0);
    assert.equal(s.remainMin, 100);
    assert.equal(s.history.length, 1);
    assert.equal(s.history[0].monthKey, '2026-11');
    assert.equal(s.history[0].earned, 30);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('unreadable or corrupt quota is never reset or overwritten', t => {
  const dir = makeTempDir();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'monthly.json');
  const q = createQuota2({ file });
  for (const text of ['{"used":5400,', 'null', '[]', '{}', '{"base":100,"monthKey":"2026-12","used":"bad"}']) {
    writeFileSync(file, text);
    assert.throws(() => q.summary(), /JSON|ledger/);
    assert.throws(() => q.addEarned(10), /JSON|ledger/);
    assert.equal(readFileSync(file, 'utf8'), text);
  }
  assert.throws(() => createQuota2({ file: dir }).summary(), /EISDIR|EPERM|EACCES/);
});

test('Feynman counter survives restart, event eviction and reset, then expires at local midnight', t => {
  const dir = makeTempDir();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'monthly.json');
  const date = new Date(2026, 10, 2, 23, 59);
  const q = createQuota2({ file, nowFn: () => date });
  const unlock = i => q.addEarned(10, { source: 'feynman_unlock', eventId: 'pass-' + i });
  for (let i = 1; i <= 4; i++) assert.equal(unlock(i), 10);
  for (let i = 0; i < 2001; i++) q.consumeSec(1, { eventId: 'used-' + i });
  q.flush();
  q.reload();
  assert.equal(q.hasEventId('pass-1'), false);
  assert.equal(unlock(5), 0);
  q.resetPool();
  assert.equal(unlock(5), 0);
  date.setMinutes(60);
  assert.equal(unlock(5), 10);
  assert.equal(q.feynmanCount(), 1);
});

test('old ledgers migrate the entire retained day before the first new credit', t => {
  const dir = makeTempDir();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'monthly.json');
  const now = new Date(2026, 10, 2, 12);
  const legacy = { monthKey: '2026-11', base: 100, earned: 40 };
  writeFileSync(file, JSON.stringify(legacy));
  const lines = Array.from({ length: 4 }, (_, i) => JSON.stringify({
    ts: now.toISOString(), type: 'earn', source: 'feynman_unlock', eventId: 'old-' + i,
  }));
  writeFileSync(path.join(dir, 'ledger-events.jsonl'), [...lines, ...Array(2001).fill('{}')].join('\n'));
  const q = createQuota2({ file, nowFn: () => now });
  assert.equal(q.feynmanCount(), 4);
  assert.equal(q.addEarned(10, { source: 'feynman_unlock', eventId: 'new' }), 0);
  assert.equal(q.summary().earnedMin, 40);
});

test('overrun is historical, recurring credits remain spendable after migration, rollback, reset and rollover', t => {
  const dir = makeTempDir();
  t.after(() => rmSync(dir, {recursive:true, force:true}));
  const file = path.join(dir, 'monthly.json');
  const now = new Date(2026,11,29,10);
  const old = { monthKey:'2026-12', base:100, earned:618, penalty:270, used:277800, usedMobile:32092 };
  writeFileSync(file, JSON.stringify({...old, overrunSec:-1}));
  assert.throws(() => createQuota2({file,nowFn:()=>now}).summary(), /overrunSec/);
  writeFileSync(file, JSON.stringify(old));
  let fail = false;
  const q = createQuota2({file, nowFn:()=>now, cfg:{quota2:{carryOver:true}}, writeFileImpl(...args) {
    if (fail) throw Error('disk full');
    writeFileSync(...args);
  }});
  assert.equal(q.summary().overrunSec, 4182 * 60);
  assert.equal(q.summary().usedSec, old.used);
  assert.equal(q.reload().overrunSec, 4182 * 60);
  assert.equal(q.addEarned(15, {eventId:'fresh',source:'fresh_start'}), 15);
  assert.equal(q.addEarned(15, {eventId:'fresh'}), 0);
  assert.equal(q.listEvents().at(-1).beforeSec,0);
  assert.equal(q.reload().remainSec,900);
  const snapshot = q.summary();
  fail = true;
  assert.equal(q.applyEvent({type:'consume_mobile',deltaSec:1100,eventId:'m'}).ok,false);
  assert.equal(q.summary().overrunSec,snapshot.overrunSec);
  assert.equal(q.remainSec(),900);
  fail = false;
  q.consumeSec(1100,{mobile:true,persist:true,eventId:'m'});
  assert.equal(q.reload().overrunSec, snapshot.overrunSec + 200);
  assert.equal(q.remainSec(),0);
  q.consumeSec(90);
  q.addPenaltyMin(10);
  q.addBonusMin(5);
  assert.equal(q.reload().remainSec,300);
  now.setMonth(12);
  assert.equal(q.summary().carryMin,5);
  assert.equal(q.summary().overrunSec,0);
  q.consumeSec(8000);
  assert.ok(q.summary().overrunSec > 0);
  assert.equal(q.resetPool().overrunSec,0);
  assert.equal(q.remainSec(),6000);
});
