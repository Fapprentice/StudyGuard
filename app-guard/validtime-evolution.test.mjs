import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createValidTime } from './validtime.mjs';
import { createLegacyTaskStore } from './legacy-tasks.mjs';
import { evaluateStudyContext } from './guard-app-classifier.mjs';
import { createEvolutionEngine } from './evolution-engine.mjs';

function fixture(t) {
  const dataDir = mkdtempSync(path.join(tmpdir(), 'sg-valid-evo-'));
  t.after(() => rmSync(dataDir, { recursive: true, force: true }));
  const file = path.join(dataDir, 'validtime.json');
  const validMinute = { enabled: true };
  const vt = createValidTime({ file, cfg: { quota2: { validMinute } } });
  const start = new Date(2026, 4, 5, 12).getTime();
  t.mock.timers.enable({ apis: ['Date'], now: start });
  return { dataDir, file, validMinute, vt, start, read: () => vt.studySecToday(60_000) };
}

test('study pages belong to the foreground browser, not a different window or a timer-only decision', () => {
  const page = { browser: 'msedge', tier: 'study', fresh: true, visible: true };
  const rows = [{ name: 'msedge.exe', fg: true }];
  assert.equal(evaluateStudyContext({ rows, page }).learning, true);
  for (const name of ['chrome', 'explorer', 'Atrium']) {
    assert.equal(evaluateStudyContext({ rows: [{name, fg:true}], page }).learning, false);
  }
  const activeSession = { questId:'a', endAt: new Date(Date.now()+60000).toISOString() };
  assert.equal(evaluateStudyContext({ activeSession }).learning, false);
  assert.equal(evaluateStudyContext({ rows:[{name:'LockApp',fg:true}], activeSession }).learning, false);
  assert.equal(evaluateStudyContext({ rows, activeSession:{...activeSession, decisionTimerOnly:true} }).learning, false);
  assert.equal(evaluateStudyContext({ rows, page:{...page, visible:false} }).learning, false);
});

test('dropping an unredeemed minute removes pending credit exactly once', t => {
  const { vt } = fixture(t);
  for (let i = 0; i < 10; i++) vt.tick({dtSec:4, learning:true, hasInput:true});
  vt.tick({dtSec:4, learning:false});
  const minute = vt.summary().minutes[0].m;
  assert.equal(vt.dropMinute(minute).droppedSec, 40);
  assert.equal(vt.dropMinute(minute).ok, false);
  assert.equal(vt.settle(), 0);
});

test('interrupted focus carries unredeemed seconds and task evidence counts automatic credits once', t => {
  const { vt } = fixture(t);
  const settle = () => vt.settle({forceClose:true, wholeMinutes:true});
  for (const expected of [0,60]) {
    for (let i = 0; i < 10; i++) {
      vt.tick({dtSec:4, learning:true, hasInput:true});
      t.mock.timers.tick(4000);
    }
    assert.equal(settle(), expected);
    t.mock.timers.tick(20000);
  }
  assert.equal(vt.summary().pendingSec, 20);
  assert.equal(settle(), 0);
  const study = { date:'today', minutes:4, sessions:[{source:'auto', minutes:1}, {source:'http', minutes:3}] };
  const store = createLegacyTaskStore({studyPath:'study', tasksPath:'tasks', readJson:()=>study,
    readState:()=>({studyRealSec:600}), todayStr:()=> 'today', getValidTime:()=>vt});
  assert.deepEqual(store.studyEvidence(), {realMin:1, manualMin:3, totalMin:4});
  assert.equal(store.taskCtx().validMin, 1);
  study.sessions[0] = {note:'有效分钟自动结算', minutes:1};
  assert.equal(store.studyEvidence().totalMin, 4);
  study.minutes = 0;
  assert.throws(()=>store.studyEvidence(), /manual minutes/);
  vt.state().pendingSec = -1;
  assert.throws(settle, /pendingSec/);
});

function episode(t, target) {
  const { dataDir, vt, start } = fixture(t);
  const read = (asOfMs, startedAtMs) => vt.studySecAt(asOfMs, startedAtMs, 20_000);
  const evo = createEvolutionEngine({
    dataDir, getStudySecAt: read, rng: () => 0.5,
    getStudyObservationAt: (asOfMs, startedAtMs) => vt.studyObservationAt(asOfMs, startedAtMs, 20_000),
  });
  const sample = (seconds, learning = false) => {
    t.mock.timers.tick(seconds * 1000);
    vt.tick({ dtSec: seconds, maxGapMs: 20_000, learning, hasInput: learning });
  };
  assert.equal(read(start), null);
  vt.tick({ dtSec: 4, maxGapMs: 20_000 });
  assert.equal(read(start), 0);
  const pick = evo.selectAction({ vitalState: 'steady', hour: 12, nowMs: start, recordEpisode: true });
  evo.recordDelivery({ episodeId: pick.episodeId, delivered: true, reason: 'dispatch_accepted', nowMs: start });
  for (let i = 0; i < 4; i++) {
    const last = i === 3 ? target - 165 : 15;
    sample(15, true);
    sample(15, true);
    sample(last, true);
    sample(30 - last);
  }
  assert.equal(read(Date.now(), start), target);
  assert.equal(vt.settle(), target);
  assert.equal(read(Date.now(), start), target);
  for (let i = 0; i < 24; i++) sample(15);
  return { evo, sample, start, read, deadline: start + 600_000 };
}

test('evolution uses measured seconds across quota settlement, not earned minutes', (t) => {
  const { evo } = episode(t, 180);
  evo.settlePendingEpisodes(Date.now());
  assert.equal(evo.getSettledEpisodes()[0].reward, 1);
});

test('a qualifying minute closed during the poll grace period does not earn a reward', (t) => {
  const { evo, sample, start, deadline, read } = episode(t, 179);
  sample(15, true);
  sample(15, true);
  sample(15);
  sample(14);
  assert.equal(Date.now(), deadline + 59_000);
  assert.equal(read(Date.now(), start), 209);
  assert.equal(read(deadline, start), 179);
  evo.settlePendingEpisodes(Date.now());
  assert.equal(evo.getSettledEpisodes()[0].reward, 0);
});

test('synthetic cumulative counters: 179 at 600s and 180 at 659s stay distinct', (t) => {
  const { vt, start } = fixture(t);
  const record = (total) => {
    vt.state().settledSec = total;
    vt.tick({ dtSec: 1, maxGapMs: 60_000 });
  };
  record(0);
  for (let i = 1; i <= 10; i++) {
    t.mock.timers.tick(60_000);
    record(Math.min(179, i * 18));
  }
  t.mock.timers.tick(59_000);
  record(180);
  assert.equal(vt.studySecAt(start + 600_000, start, 60_000), 179);
  assert.equal(vt.studySecAt(start + 659_000, start, 60_000), 180);
});

test('incomplete or ambiguous study windows abstain instead of crediting partial minutes', (t) => {
  const { vt, start, file } = fixture(t);
  const tick = (ms, learning = false) => {
    t.mock.timers.tick(ms);
    vt.tick({ dtSec: 4, learning, hasInput: learning });
  };
  tick(0);
  tick(4000, true);
  tick(4000);
  assert.equal(vt.studySecAt(start + 2000, start), null);
  assert.equal(vt.studySecAt(start + 9000, start), null);
  tick(9001);
  assert.equal(vt.studySecAt(Date.now(), start), null);
  const fresh = Date.now();
  tick(4000);
  assert.equal(vt.studySecAt(Date.now(), fresh), 0);
  const restarted = createValidTime({ file });
  restarted.tick({ dtSec: 4 });
  assert.equal(restarted.studySecAt(Date.now(), fresh), null);
  t.mock.timers.setTime(start + 12 * 3600_000 - 1000);
  tick(0);
  tick(2000);
  assert.equal(vt.studySecAt(Date.now(), Date.now() - 2000), null);
  const beforeRollback = Date.now();
  tick(4000);
  t.mock.timers.setTime(beforeRollback + 500);
  tick(0);
  assert.equal(vt.studySecAt(Date.now(), beforeRollback), null);
});

test('disabled, stale, reversed, cross-day and corrupt measurements are not zeros', (t) => {
  const { file, validMinute, vt, start, read } = fixture(t);
  const sample = () => vt.tick({ dtSec: 4, learning: false });
  sample();
  validMinute.enabled = false;
  assert.equal(read(), null);
  validMinute.enabled = true;
  t.mock.timers.tick(60_001);
  assert.equal(read(), null);
  sample();
  t.mock.timers.setTime(start);
  assert.equal(read(), null);
  t.mock.timers.setTime(start + 12 * 3600_000 - 1000);
  sample();
  t.mock.timers.tick(1000);
  assert.equal(read(), null);
  sample();
  assert.equal(read(), 0);
  for (const invalid of [null, -1, NaN, Infinity, '60', 0.5, 86401]) {
    vt.state().pendingSec = invalid;
    assert.equal(read(), null);
  }
  writeFileSync(file, '{');
  vt.reload();
  sample();
  assert.equal(read(), null);
});

test('non-aligned 12:10:47 cutoff: late idle close confirms only wholly earlier activity', (t) => {
  const { vt, start } = fixture(t);
  const origin = start + 47_000;
  const at = (seconds, learning = false, dtSec = 10) => {
    t.mock.timers.setTime(origin + seconds * 1000);
    vt.tick({ dtSec, maxGapMs: 20_000, learning, hasInput: learning });
  };
  const read = () => vt.studySecAt(origin + 600_000, origin, 20_000);
  for (let i = 0; i <= 560; i += 20) at(i, false, 20);
  at(569, false, 9);
  at(579, true);
  at(589, true);
  at(599, true);
  t.mock.timers.tick(1000);
  assert.equal(read(), null);
  at(609);
  assert.equal(read(), 30);
  assert.deepEqual(vt.studyObservationAt(origin + 600_000, origin, 20_000),
    { kind: 'exact', seconds: 30, throughMs: origin + 600_000 });
  assert.equal(vt.studySecAt(origin + 595_000, origin, 20_000), null);
  at(619, true);
  at(629, true);
  at(639, true);
  at(649);
  assert.equal(read(), 30);
  assert.equal(vt.studySecAt(origin + 649_000, origin, 20_000), 60);
});

function fourSecondTrial(t, activity) {
  const { vt, dataDir, start } = fixture(t);
  const deadline = start + 600_000;
  const before = 1200;
  vt.state().settledSec = before;
  vt.tick({ dtSec: 4 });
  const evo = createEvolutionEngine({
    dataDir, getStudySecAt: vt.studySecAt, getStudyObservationAt: vt.studyObservationAt,
    rng: () => 0.5,
  });
  const pick = evo.selectAction({ vitalState: 'steady', hour: 12, nowMs: start, recordEpisode: true });
  evo.recordDelivery({ episodeId: pick.episodeId, delivered: true, reason: 'dispatch_accepted', nowMs: start });
  let elapsed = 0;
  const tick = (sec, learning) => {
    t.mock.timers.tick(sec * 1000);
    elapsed += sec;
    vt.tick({ dtSec: sec, learning, hasInput: learning });
  };
  while (elapsed < 600) {
    const { sec = 4, active } = activity(elapsed);
    tick(sec, active);
  }
  assert.equal(Date.now(), deadline);
  const observe = () => vt.studyObservationAt(deadline, start);
  const settle = () => {
    evo.settlePendingEpisodes(Date.now(), false);
    return evo.getSettledEpisodes()[0];
  };
  return { vt, start, deadline, before, tick, observe, settle };
}

test('4s sampling: stopping after 460s gives an exact measured endpoint', (t) => {
  const { before, deadline, observe, settle } = fourSecondTrial(t, (at) => ({ active: at < 460 }));
  assert.deepEqual(observe(), { kind: 'exact', seconds: before + 460, throughMs: deadline });
  const outcome = settle();
  assert.equal(outcome.gainedSec, 460);
  assert.equal(outcome.measurementKind, 'exact');
  assert.equal(outcome.reward, 1);
});

test('4s sampling: 580s uninterrupted through cutoff confirms threshold from closed buckets alone', (t) => {
  const { vt, start, before, deadline, observe, tick, settle } = fourSecondTrial(t, (at) => ({ active: at >= 20 }));
  assert.equal(vt.studySecAt(deadline, start), null);
  const bound = observe();
  assert.equal(bound.kind, 'lower_bound');
  assert.equal(bound.seconds - before, 576);
  assert.ok(bound.throughMs <= deadline);
  for (let i = 0; i < 15; i++) tick(4, true);
  assert.ok(vt.summary().validSec > bound.seconds);
  assert.deepEqual(observe(), bound);
  const outcome = settle();
  assert.equal(outcome.measurementKind, 'lower_bound');
  assert.equal(outcome.gainedSec, 576);
  assert.equal(outcome.throughMs, bound.throughMs);
  assert.equal(outcome.reward, 1);
});

test('179s lower bound stays unknown even if later activity crosses the threshold', (t) => {
  const { start, before, observe, tick, settle } = fourSecondTrial(t, (at) => {
    // Four completed buckets: 56 + 60 + 31 + 32. One 3s/1s split models jitter.
    if (at === 144) return { active: true, sec: 3 };
    if (at === 147) return { active: false, sec: 1 };
    return { active: at < 144 || (at >= 176 && at < 208) || at >= 596 };
  });
  const bound = observe();
  assert.deepEqual(bound, { kind: 'lower_bound', seconds: before + 179, throughMs: start + 212_000 });
  for (let i = 0; i < 15; i++) tick(4, true);
  assert.deepEqual(observe(), bound);
  const outcome = settle();
  assert.equal(outcome.measurementKind, 'lower_bound');
  assert.equal(outcome.reward, null);
  assert.equal(outcome.gainedSec, null);
  assert.equal(outcome.trained, false);
});

test('no bound across an ambiguous baseline or gap even when the observed counter is high', (t) => {
  const { vt, start, deadline, observe, tick } = fourSecondTrial(t, () => ({ active: true }));
  assert.equal(vt.studyObservationAt(deadline, start + 12_000), null);
  assert.equal(vt.studyObservationAt(deadline, start + 1500), null);
  assert.equal(vt.studyObservationAt(deadline), null);
  tick(12, true);
  assert.equal(observe(), null);
});
