import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { openStateDb } from './state-db.mjs';
import { twinAction } from './twin-simulation.mjs';

const context = { kind: 'main', attrId: 'craft', projectId: 'private-project', milestoneId: 'private-stage' };
const start = Date.UTC(2025, 1, 1, 12);
const now = start + 20 * 86400_000;
const body = { consent: true };
function sample(day, minutes, output = minutes === 15) {
  const ts = new Date(start + day * 86400_000 + minutes * 60_000).toISOString();
  return {
    ...context, id: day + ':' + minutes, ts, estMin: minutes, status: 'verified',
    receipt: { version: 2, recordedAt: ts, output: { confirmed: output } },
    get note() { throw new Error('never access free text'); },
    get vitalState() { throw new Error('no health input'); },
  };
}
const history = () => Array.from({ length: 16 }, (_, i) => [sample(i, 15), sample(i, 25)]).flat().reverse();
function evaluate(artifacts, task = context, input = body) {
  return twinAction({ getJson(key) {
    assert.equal(key, 'quests');
    return { main: [{ ...task, status: 'active' }], artifacts };
  } }, input, now);
}

test('twin compares local history, holds out complete days, and suppresses extrapolation', () => {
  const rows = history();
  const result = evaluate(rows);
  assert.equal(result.status, 'sufficient');
  assert.deepEqual(result.scenarios.map((s) => s.estimate), [1, 0, null]);
  assert.equal(result.scenarios[2].reason, 'out_of_distribution');
  assert.equal(result.scenarios[0].sampleCount, 16);
  assert.equal(result.scenarios[0].coverage, 0.5);
  assert.equal(result.scenarios[0].holdoutCount, 4);
  assert.deepEqual(result.scenarios[0].calibration,
    { prediction: 1, baseline: 0.5, observed: 1, brier: 0, baselineBrier: 0.25, absoluteGap: 0 });
  assert.equal(JSON.stringify(result).includes('private-'), false);
  assert.deepEqual(evaluate([...rows, sample(24, 15, false), rows[0]]), result);
  const changed = evaluate(rows.map((r) => r.estMin === 15 && Number(r.id.split(':')[0]) >= 12
    ? sample(Number(r.id.split(':')[0]), 15, false) : r));
  const failed = changed.scenarios[0];
  assert.equal(failed.calibration.prediction, 1);
  assert.equal(failed.calibration.baseline, 0.5);
  assert.equal(failed.calibration.observed, 0);
  assert.equal(failed.reason, 'poor_holdout');
  assert.equal(failed.estimate, null);
  assert.equal(changed.status, 'insufficient_data');
});

test('twin abstains on sparse, missing, incompatible phases or dimensions and invalid receipts', () => {
  for (const result of [
    evaluate(history().slice(0, 6)), evaluate(history(), { ...context, attrId: 'focus' }),
    evaluate(history(), { ...context, milestoneId: 'next' }), evaluate(history(), { ...context, projectId: 'different' }),
    evaluate(history(), { ...context, milestoneId: '' }), evaluate(history(), { ...context, attrId: '' }),
    evaluate(history().map((a) => Object.assign(a, { receipt: null }))),
    evaluate(history().map((a) => Object.assign(a, { status: 'pending_review' }))),
    evaluate(history().map((a) => Object.assign(a, { trustTier: 'pending_review' }))),
  ]) {
    assert.equal(result.status, 'insufficient_data');
    assert.ok(result.scenarios.every((s) => s.estimate === null));
  }
});

test('twin rejects extra fields, missing consent and invalid times before reading; never writes', () => {
  let reads = 0;
  const db = { getJson() { reads++; throw new Error('offline'); } };
  for (const input of [null, {}, { ...body, sleep: 8 }, { ...body, minutes: [15, 15] },
    { ...body, minutes: [15, null] }, { ...body, minutes: [30] }, { ...body, minutes: [5, 181] }]) {
    assert.deepEqual(twinAction(db, input), { ok: false, error: 'invalid' });
  }
  assert.equal(reads, 0);
  assert.deepEqual(twinAction(db, body), { ok: false, error: 'unavailable' });
  assert.equal(reads, 1);
});

const minute = 60_000;
const day = 1440 * minute;
const list = { consent: true, action: 'completion-list' };
const declare = (revision, minutes = 15, group = 'study') =>
  ({ consent: true, action: 'completion-plan', revision, minutes, group });
const answer = (current, outcome) => ({ consent: true, action: 'completion-outcome',
  revision: current.revision, id: current.pending.id, outcome });

test('completion intentions survive SQLite restart; no early, overwritten, retroactive or stale reports', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'sg-twin-history-'));
  const file = path.join(dir, 'state.sqlite');
  let db = openStateDb(file);
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  const act = (input, time = start) => twinAction(db, input, time);
  assert.equal(act(list).revision, 0);
  assert.equal(db.getJson('twin-completion-v1'), null);
  for (const extra of [{ consent: false }, { text: 'secret' }, { minutes: 16 }, { health: 1 },
    { startedMs: start - minute }, { group: 'other' }, { outcome: 'finished' }]) {
    assert.equal(act({ ...declare(0), ...extra }).error, 'invalid');
  }
  const saved = act(declare(0));
  assert.equal(saved.pending.canReport, false);
  assert.equal(saved.counts.pending, 1);
  assert.equal(saved.pending.plannedAt, new Date(start).toISOString());
  assert.equal(saved.pending.dueAt, new Date(start + 15 * minute).toISOString());
  assert.equal(act(declare(1)).error, 'conflict');
  assert.equal(act(list, start - 1).error, 'conflict');
  db.close();
  db = openStateDb(file);
  assert.deepEqual(act(list), saved);
  const done = answer(saved, 'finished');
  const at = start + 15 * minute;
  assert.equal(act(done, at - 1).error, 'conflict');
  assert.equal(act(answer(saved, 'unfinished'), at - 1).error, 'conflict');
  const result = act(done, at);
  assert.equal(result.counts.finished, 1);
  assert.equal(result.pending, null);
  assert.equal(act(done, at).error, 'conflict');
  assert.equal(act({ ...done, revision: result.revision, outcome: 'unfinished' }, at).error, 'conflict');
  assert.equal(act({ ...list, action: 'completion-clear', revision: 0 }, at).error, 'conflict');
  const cleared = act({ ...list, action: 'completion-clear', revision: result.revision }, at);
  assert.equal(cleared.counts.total, 0);
  assert.equal(cleared.revision, result.revision + 1);
  assert.equal(act(declare(0), at).error, 'conflict');
  assert.equal(JSON.stringify(db.getJson('twin-completion-v1')).includes(saved.pending.id), false);
});

function fakeDb() {
  let record;
  return {
    transaction: (fn) => fn(),
    getJson(key, fallback) {
      assert.equal(key, 'twin-completion-v1');
      return record ?? fallback;
    },
    setJson(key, next) {
      assert.equal(key, 'twin-completion-v1');
      record = structuredClone(next);
    },
  };
}

test('unreported, explicitly unknown and withdrawn plans never count as failure', () => {
  const db = fakeDb();
  const first = twinAction(db, declare(0), start);
  const expiry = Date.parse(first.pending.reportUntil);
  const old = db.getJson('twin-completion-v1');
  assert.equal(twinAction(db, list, expiry).pending.canReport, true);
  const expired = twinAction(db, list, expiry + 1);
  assert.equal(expired.counts.unreported, 1);
  assert.equal(expired.pending, null);
  assert.deepEqual(db.getJson('twin-completion-v1'), old);
  assert.equal(twinAction(db, answer(first, 'finished'), expiry + 1).error, 'conflict');
  const second = twinAction(db, declare(expired.revision), expiry + 2);
  const cancelled = twinAction(db, answer(second, 'withdrawn'), expiry + 3);
  const third = twinAction(db, declare(cancelled.revision), expiry + 4);
  const final = twinAction(db, answer(third, 'unknown'), expiry + 5);
  assert.deepEqual(final.counts, { total: 3, finished: 0, unfinished: 0, unknown: 2,
    withdrawn: 1, unreported: 1, pending: 0 });
  assert.equal(final.scenarios[0].sampleCount, 0);
  assert.equal(final.scenarios[0].coverage, 0);
  assert.equal(final.scenarios[0].estimate, null);
});

function collectReports(outcomes) {
  const db = fakeDb();
  let record = twinAction(db, list, start);
  for (let i = 0; i < outcomes.length; i++) {
    // A second duration gives the frozen empirical baseline a distinct rate.
    for (const minutes of [15, 25]) {
      const at = start + i * day + (minutes === 15 ? 0 : 60 * minute);
      const current = twinAction(db, declare(record.revision, minutes), at);
      const outcome = minutes === 15 ? outcomes[i] : 'unfinished';
      record = twinAction(db, answer(current, outcome), at + minutes * minute);
      assert.equal(record.ok, true);
    }
  }
  return record;
}

test('voluntary completion estimates: same group and duration, frozen time split, empirical benchmark, censoring gates', () => {
  const alternating = Array.from({ length: 16 }, (_, i) => i % 2 ? 'unfinished' : 'finished');
  const report = collectReports(alternating);
  assert.equal(report.scope, 'declared_plan_completion');
  const [matched, other] = report.scenarios;
  assert.equal(matched.estimate, 0.5);
  assert.equal(matched.trainCount, 12);
  assert.equal(matched.holdoutCount, 4);
  assert.equal(matched.calibration.prediction, 0.5);
  assert.equal(matched.calibration.baseline, 0.25);
  assert.ok(matched.uncertainty[0] < 0.5 && matched.uncertainty[1] > 0.5);
  assert.equal(other.estimate, null);
  assert.equal(other.reason, 'one_sided');
  assert.equal(report.scenarios.find((s) => s.group === 'project').sampleCount, 0);
  const changed = collectReports([...alternating.slice(0, 12), 'finished', 'unfinished', 'unfinished', 'unfinished']).scenarios[0];
  assert.equal(changed.calibration.prediction, matched.calibration.prediction);
  assert.equal(changed.calibration.baseline, matched.calibration.baseline);
  assert.equal(changed.reason, 'poor_holdout');
  assert.equal(changed.estimate, null);
  const missing = collectReports([...Array(4).fill('unknown'), ...alternating.slice(4)]).scenarios[0];
  assert.equal(missing.reason, 'low_coverage');
  assert.equal(missing.estimate, null);
  assert.equal(collectReports(Array(16).fill('finished')).scenarios[0].reason, 'one_sided');
  assert.equal(collectReports(alternating.slice(0, 7)).scenarios[0].reason, 'sparse_history');
});

test('completion ledger keeps at most 240 intentions and no personal fields', () => {
  const db = fakeDb();
  let revision = 0;
  let first;
  for (let i = 0; i < 241; i++) {
    const at = start + i * minute;
    const current = twinAction(db, declare(revision), at);
    first ??= current.pending.id;
    revision = twinAction(db, answer(current, 'withdrawn'), at).revision;
  }
  const state = db.getJson('twin-completion-v1');
  assert.equal(state.rows.length, 240);
  assert.equal(state.rows.some((row) => row.id === first), false);
  assert.deepEqual(Object.keys(state.rows[0]).sort(), ['group','id','minutes','outcome','reportedMs','startedMs']);
  state.rows[0].reportedMs = state.rows[0].startedMs - 1;
  assert.deepEqual(twinAction(db, list, start + day), {ok:false,error:'unavailable'});
});

const effortList = { ...list, effortConsent: true };
const eraseEffort = (revision) => ({ consent: true, action: 'completion-clear-effort', effortConsent: true, revision });
const rating = (record, outcome, effort) => ({ ...answer(record, outcome), effortConsent: true, effort });

test('effort requires separate consent at report time; private keys never appear on ordinary reads', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'sg-twin-effort-'));
  const file = path.join(dir, 'data.sqlite');
  let db = openStateDb(file);
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  const due = start + 15 * minute;
  const current = twinAction(db, declare(0), start);
  const rated = rating(current, 'finished', 'hard');
  for (const extra of [{ effortConsent: false }, { effort: 'secret' }, { effort: 3 }, { reason: 'private' },
    { sleep: 8 }, { outcome: 'unknown' }, { outcome: 'withdrawn' }, { action: 'completion-list' }]) {
    assert.equal(twinAction(db, { ...rated, ...extra }, due).error, 'invalid');
  }
  assert.equal(twinAction(db, { ...answer(current, 'finished'), effort: 'easy' }, due).error, 'invalid');
  assert.equal(twinAction(db, rated, due - 1).error, 'conflict');
  assert.equal(twinAction(db, rated, due + day + 1).error, 'conflict');
  const key = 'twin-effort-v1:' + current.pending.id;
  const fail = { ...db, setJson(k, v) {
    if (k === 'twin-completion-v1') throw new Error('synthetic write failure');
    db.setJson(k, v);
  } };
  assert.equal(twinAction(fail, rated, due).error, 'unavailable');
  assert.equal(db.getJson(key), null);
  const saved = twinAction(db, rated, due);
  assert.equal(saved.ok, true);
  assert.doesNotMatch(JSON.stringify(saved), /effort/i);
  assert.equal(twinAction(db, { ...rated, revision: saved.revision, effort: 'easy' }, due).error, 'conflict');
  db.close();
  db = openStateDb(file);
  const ordinary = { getJson(k, fallback) {
    assert.equal(k, 'twin-completion-v1');
    return db.getJson(k, fallback);
  } };
  assert.deepEqual(twinAction(ordinary, list, due), saved);
  assert.deepEqual(twinAction(db, effortList, due).effortCounts,
    { easy: 0, moderate: 0, hard: 1, rated: 1, missing: 0 });
  assert.equal(twinAction(db, eraseEffort(current.revision), due).error, 'conflict');
  assert.equal(twinAction(db, eraseEffort(saved.revision), start).error, 'conflict');
  const cleared = twinAction(db, eraseEffort(saved.revision), due);
  assert.deepEqual(cleared, { ...saved, revision: saved.revision + 1 });
  assert.equal(db.getJson(key), null);
  const read = twinAction(db, effortList, due);
  assert.equal(read.effortCounts.missing, 1);
  assert.equal(read.effortCounts.easy, 0);
  assert.equal(read.scenarios[0].effort.estimate, null);
  assert.equal(twinAction(db, { ...rated, revision: read.revision }, due).error, 'conflict');
});

function multiKeyStore() {
  const map = new Map();
  return {
    getJson: (k, fallback = null) => map.get(k) ?? fallback,
    setJson: (k, v) => map.set(k, v),
    deleteKey: (k) => map.delete(k),
    transaction: (fn) => fn(),
  };
}

test('effort validates independently of completion, with temporal holdout, baseline and missing labels', () => {
  const outcomes = Array.from({ length: 16 }, (_, i) => i % 2 ? 'finished' : 'unfinished');
  const sample = (ratings) => {
    const db = multiKeyStore();
    let revision = 0;
    for (let i = 0; i < 16; i++) {
      for (const m of [15, 25]) {
        const at = start + i * day + (m === 15 ? 0 : 60 * minute);
        const current = twinAction(db, declare(revision, m), at);
        const result = m === 15 ? outcomes[i] : 'unfinished';
        const reported = m === 15 ? ratings[i] : 'easy';
        const action = reported ? rating(current, result, reported) : answer(current, result);
        revision = twinAction(db, action, at + m * minute).revision;
      }
    }
    const plain = twinAction(db, list, now);
    const report = twinAction(db, effortList, now);
    assert.deepEqual(plain, collectReports(outcomes));
    assert.deepEqual(plain.scenarios, report.scenarios.map((s) => {
      const copy = { ...s }; delete copy.effort; return copy;
    }));
    assert.equal(report.scenarios[1].effort.reason, 'one_sided');
    assert.equal(report.scenarios[3].effort.estimate, null);
    return report.scenarios[0].effort;
  };
  const mixed = outcomes.map((_, i) => i % 2 ? 'hard' : 'moderate');
  const measured = sample(mixed);
  assert.equal(measured.estimate, 0.5);
  assert.equal(measured.sampleCount, 16);
  assert.ok(measured.uncertainty[0] < measured.estimate && measured.uncertainty[1] > measured.estimate);
  assert.equal(measured.calibration.prediction, 0.5);
  assert.equal(measured.calibration.baseline, 0.25);
  const changed = sample([...mixed.slice(0, 12), 'hard', 'easy', 'easy', 'moderate']);
  assert.equal(changed.reason, 'poor_holdout');
  assert.equal(changed.calibration.prediction, measured.calibration.prediction);
  assert.equal(changed.calibration.baseline, measured.calibration.baseline);
  const low = sample([...Array(4), ...mixed.slice(4)]);
  assert.equal(low.coverage, 0.75);
  assert.equal(low.reason, 'low_coverage');
  assert.equal(low.estimate, null);
  assert.equal(sample(['moderate']).reason, 'sparse_history');
  assert.equal(sample([]).estimate, null);
});

test('completion retention and clear remove linked optional ratings without touching other keys', () => {
  const db = multiKeyStore();
  db.setJson('untouched', 'ok');
  let revision = 0;
  let first, last;
  for (let i = 0; i < 241; i++) {
    const at = start + i * day;
    const record = twinAction(db, declare(revision), at);
    first ??= record.pending.id;
    last = record.pending.id;
    const action = i === 0 || i === 240 ? rating(record, 'finished', 'moderate') : answer(record, 'withdrawn');
    revision = twinAction(db, action, at + 15 * minute).revision;
  }
  assert.equal(db.getJson('twin-effort-v1:' + first), null);
  assert.equal(db.getJson('twin-effort-v1:' + last), 'moderate');
  const clear = twinAction(db, { ...list, action: 'completion-clear', revision }, start + 241 * day);
  assert.equal(clear.counts.total, 0);
  assert.equal(db.getJson('twin-effort-v1:' + last), null);
  assert.equal(db.getJson('untouched'), 'ok');
});
