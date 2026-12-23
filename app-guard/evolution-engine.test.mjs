import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createEvolutionEngine, deriveContextKey, sampleBeta } from './evolution-engine.mjs';
import { createGrowthEngine } from './growth.mjs';
import { buildDigitalTwinSnapshot } from './digital-twin.mjs';

test('evolution feedback distinguishes rest, output-only, and declined reminders without training the bandit', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-evo-feedback-'));
  try {
    const evo = createEvolutionEngine({ dataDir: dir, getStudySecAt: () => 0, rng: () => 0.5 });
    const neutralResponses = ['planned_rest', 'output_only', 'declined_reminder'];
    for (const [index, response] of neutralResponses.entries()) {
      const nowMs = 1000 + index * 20 * 60_000;
      const pick = assign(evo, { vitalState: 'steady', hour: 15, nowMs, recordEpisode: true });
      assert.equal(evo.recordExperience({ episodeId: pick.episodeId, response }).ok, true);
      const settled = evo.settlePendingEpisodes(nowMs + 11 * 60_000);
      assert.equal(settled.neutral, 1);
    }
    const neutralSnapshot = evo.getSnapshot(10_000_000);
    assert.equal(neutralSnapshot.historyCount, 0);
    assert.equal(neutralSnapshot.globalArms.reduce((sum, arm) => sum + arm.pulls, 0), 0);
    assert.deepEqual(neutralSnapshot.experienceFeedback.map((item) => item.response), [...neutralResponses].reverse());

    const active = assign(evo, { vitalState: 'steady', hour: 15, nowMs: 10_000_000, recordEpisode: true });
    evo.recordExperience({ episodeId: active.episodeId, response: 'continued_study' });
    evo.settlePendingEpisodes(10_000_000 + 11 * 60_000);
    const afterStudy = evo.getSnapshot(10_000_000 + 12 * 60_000);
    assert.equal(afterStudy.historyCount, 1);
    assert.throws(() => evo.recordExperience({ episodeId: active.episodeId, response: 'guess' }), { name: 'TypeError' });
    assert.throws(() => evo.recordExperience({ response: 'planned_rest' }), { name: 'TypeError' });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('evolution feedback distinguishes rest, output-only, and declined reminders without training the bandit', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-evo-feedback-'));
  try {
    const evo = createEvolutionEngine({ dataDir: dir, getStudySecAt: () => 0, rng: () => 0.5 });
    const neutralResponses = ['planned_rest', 'output_only', 'declined_reminder'];
    for (const [index, response] of neutralResponses.entries()) {
      const nowMs = 1000 + index * 20 * 60_000;
      const pick = assign(evo, { vitalState: 'steady', hour: 15, nowMs, recordEpisode: true });
      assert.equal(evo.recordExperience({ episodeId: pick.episodeId, response }).ok, true);
      const settled = evo.settlePendingEpisodes(nowMs + 11 * 60_000);
      assert.equal(settled.neutral, 1);
    }
    const neutralSnapshot = evo.getSnapshot(10_000_000);
    assert.equal(neutralSnapshot.historyCount, 0);
    assert.equal(neutralSnapshot.globalArms.reduce((sum, arm) => sum + arm.pulls, 0), 0);
    assert.deepEqual(neutralSnapshot.experienceFeedback.map((item) => item.response), [...neutralResponses].reverse());

    const active = assign(evo, { vitalState: 'steady', hour: 15, nowMs: 10_000_000, recordEpisode: true });
    evo.recordExperience({ episodeId: active.episodeId, response: 'continued_study' });
    evo.settlePendingEpisodes(10_000_000 + 11 * 60_000);
    const afterStudy = evo.getSnapshot(10_000_000 + 12 * 60_000);
    assert.equal(afterStudy.historyCount, 1);
    assert.throws(() => evo.recordExperience({ episodeId: active.episodeId, response: 'guess' }), { name: 'TypeError' });
    assert.throws(() => evo.recordExperience({ response: 'planned_rest' }), { name: 'TypeError' });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('late neutral experience feedback reconciles an objective bandit result', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-evo-late-feedback-'));
  try {
    const evo = createEvolutionEngine({ dataDir: dir, getStudySecAt: () => 0, rng: () => 0.5 });
    const pick = assign(evo, { vitalState: 'steady', hour: 15, nowMs: 1000, recordEpisode: true });
    const before = evo.getSnapshot(1000).globalArms.find((arm) => arm.id === pick.selected.id);
    evo.settlePendingEpisodes(1000 + 11 * 60_000);
    const afterObjective = evo.getSnapshot(1000 + 12 * 60_000);
    assert.equal(afterObjective.historyCount, 1);
    assert.ok(afterObjective.lastTrainedAt);
    assert.equal(afterObjective.delayedCount, 1);
    assert.equal(afterObjective.feedbackPendingEpisodes[0].settlement, 'objective_settled');
    const card = nowMs => buildDigitalTwinSnapshot({ EVOLUTION:evo, nowMs }).behaviorState.reminderFeedback;
    assert.equal(card(1000 + 12 * 60_000).id, pick.episodeId);
    assert.equal(card(999), null);
    assert.equal(card(1000 + 86_400_000), null);

    const feedback = evo.recordExperience({ episodeId: pick.episodeId, response: 'planned_rest' });
    assert.equal(feedback.ok, true);
    assert.equal(feedback.reconciled, true);
    const afterFeedback = evo.getSnapshot(1000 + 13 * 60_000);
    const armAfterFeedback = afterFeedback.globalArms.find((arm) => arm.id === pick.selected.id);
    assert.equal(afterFeedback.historyCount, 0);
    assert.equal(afterFeedback.lastTrainedAt, undefined);
    assert.equal(afterFeedback.delayedCount, 0);
    assert.equal(afterFeedback.feedbackCount, 1);
    assert.equal(armAfterFeedback.pulls, before.pulls);
    assert.equal(afterFeedback.feedbackPendingEpisodes.length, 0);
    assert.equal(card(1000 + 13 * 60_000), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('evolution-engine: Beta sampling bounds and context key derivation', () => {
  for (let i = 0; i < 20; i++) {
    const v = sampleBeta(2, 5);
    assert.ok(v >= 0 && v <= 1);
  }
  assert.equal(deriveContextKey({ vitalState: 'optimal', hour: 9 }), 'high_morning');
  assert.equal(deriveContextKey({ vitalState: 'low-energy', hour: 21 }), 'low_evening');
});

test('evolution-engine: Thompson Sampling learns from objective study-time rewards and respects Life-Context override', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-evo-'));
  try {
    let studySec = 0;
    const growth = createGrowthEngine({ dataDir: dir });
    const evo = createEvolutionEngine({
      dataDir: dir,
      GROWTH: growth,
      getStudySecAt: () => studySec,
    });

    // 1) 生活事件温柔保护：生病期间过滤掉中等强度的契约/考题臂
    const lc = evo.addLifeContext({ label: '感冒恢复', mode: 'gentle_override', ttlDays: 3, nowMs: 1000 });
    assert.equal(lc.ok, true);
    const pickGentle = assign(evo, { vitalState: 'steady', hour: 15, nowMs: 2000, recordEpisode: true });
    assert.equal(pickGentle.gentleOverride, true);
    assert.notEqual(pickGentle.selected.intensity, 'medium');

    // 2) 模拟 10 分钟后有效学习增长 +240 秒 → 自动客观结算 reward = 1
    studySec = 240;
    const settled = evo.settlePendingEpisodes(2000 + 11 * 60 * 1000);
    assert.equal(settled.settled, 1);

    const snap = evo.getSnapshot(2000 + 11 * 60 * 1000);
    assert.equal(snap.historyCount, 1);
    const hitArm = snap.globalArms.find((a) => a.id === pickGentle.selected.id);
    assert.equal(hitArm.rewards, 1);

    // 3) 分级低风险自动演化（限制最大步长 ±5 分钟）+ 一键回滚
    const ev = evo.autoEvolveFlow({ targetFlowMin: 40, rationale: '夜间专注稳定' });
    assert.equal(ev.ok, true);
    assert.equal(ev.changed, true);
    assert.equal(ev.prevFlow, 25);
    assert.equal(ev.nextFlow, 30); // 安全护栏：单次最多 +5 分钟
    assert.equal(growth.getProfile().rules.recommendedFlowMin, 30);

    const rb = evo.rollbackEvolution(ev.entry.id);
    assert.equal(rb.ok, true);
    assert.equal(growth.getProfile().rules.recommendedFlowMin, 25);

    // 4) Voyager 高胜率技能晋升 & 自然语言生活事件识别
    evo.recordFeedback({ contextKey: 'high_evening', armId: 'icebreaker_2m', reward: 1 });
    evo.recordFeedback({ contextKey: 'high_evening', armId: 'icebreaker_2m', reward: 1 });
    evo.recordFeedback({ contextKey: 'high_evening', armId: 'icebreaker_2m', reward: 1 });
    const sk = evo.evolveSkillsAndContracts();
    assert.equal(sk.ok, true);
    assert.equal(sk.totalSkills, 0, "manual wins are not randomized evidence");

    const nl = evo.detectLifeContextFromText('我这两天有点感冒发烧，需要休养 4 天');
    assert.equal(nl.ok, true);
    assert.equal(nl.item.mode, 'gentle_override');
    assert.equal(nl.item.ttlDays, 4);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

function trialStore(t, initial = {}, options = {}) {
  const dataDir = mkdtempSync(path.join(os.tmpdir(), 'sg-v2-mrt-'));
  t.after(() => rmSync(dataDir, { recursive: true, force: true }));
  writeFileSync(path.join(dataDir, 'evolution-state.json'), JSON.stringify({ learnerVersion: 3, ...initial }));
  return createEvolutionEngine({ dataDir, ...options });
}

test('automatic experiment cooldown rejects malformed persisted timestamps', t => {
  const evo = trialStore(t, { pendingEpisodes: [{ rewardVersion: 3, startedAtMs: '1000' }] });
  assert.throws(() => evo.autoExperimentReadyAt(), /invalid experiment startedAtMs/);
});

function trials(control, wins, losses, winP, lossP) {
  return Array.from({ length: wins + losses }, (_, i) => ({
    id: String(control) + i, contextKey: 'steady_morning',
    armId: control ? 'silent_observe' : 'icebreaker_2m',
    rewardVersion: 3, isControl: control, mrtForcedControl: control, trained: true,
    startedAtMs: 1000, evaluateAfterMs: 601000, gainedSec: i < wins ? 180 : 0,
    delivery: control ? null : { delivered: true, reason: 'dispatch_accepted', atMs: 1001 },
    reward: Number(i < wins), propensity: i < wins ? winP : lossP,
  }));
}

test('MRT uses assigned-group IPW when raw and weighted directions conflict; promotion follows support', (t) => {
  const rows = [...trials(false, 8, 2, 0.75, 0.3), ...trials(true, 6, 4, 0.25, 0.7)];
  const evo = trialStore(t, { settledEpisodes: rows });
  const { overall, byContext } = evo.computeCausalLift();
  assert.equal(overall.netLift, 0.2);
  assert.ok(overall.ipwLift < -0.15);
  assert.equal(overall.verdict, 'negative_lift');
  assert.deepEqual(overall, byContext.steady_morning);
  for (let i = 0; i < 10; i++) evo.recordFeedback({ contextKey: 'steady_morning', armId: 'icebreaker_2m', reward: 1 });
  assert.deepEqual(evo.evolveSkillsAndContracts().promoted, []);
  const positive = trialStore(t, { settledEpisodes: [...trials(false, 7, 3, 0.3, 0.75), ...trials(true, 8, 2, 0.7, 0.25)] });
  assert.ok(positive.computeCausalLift().overall.netLift < 0);
  assert.equal(positive.computeCausalLift().overall.verdict, 'positive_lift');
  assert.deepEqual(positive.evolveSkillsAndContracts().promoted.map((x) => x.id), ['icebreaker_2m']);
});

test('MRT retains but excludes legacy, malformed and unsupported rows; checks ESS before rounding', (t) => {
  const sample = trials(false, 1, 0, 0.75)[0];
  const invalid = [undefined, null, '0.25', 0, 1, -1, 0.001, 0.99].map((propensity) => ({ ...sample, propensity }));
  const rows = [...invalid, { ...sample, rewardVersion: undefined }, { ...sample, reward: null },
    { ...sample, rewardVersion: 2 }, { ...sample, mrtForcedControl: true },
    ...trials(true, 2, 2, 0.25, 0.25)];
  const evo = trialStore(t, { settledEpisodes: rows });
  assert.equal(evo.computeCausalLift().overall.treatmentCount, 0);
  evo.evolveSkillsAndContracts();
  evo.reload();
  assert.equal(evo.getSettledEpisodes().length, rows.length);
  const low = trialStore(t, { settledEpisodes: [...rows, ...trials(false, 1, 2, 0.3, 0.75)] });
  const report = low.computeCausalLift().overall;
  assert.equal(report.treatmentCount, 3);
  assert.ok(report.treatmentESS < 3);
  assert.equal(report.status, 'insufficient_data');
  assert.equal(report.ipwLift, null);
  assert.equal(report.verdict, null);
});

test('only same-day observed nondecreasing v3 counters settle; unknowns never award or penalize', (t) => {
  const noon = new Date(2026, 0, 5, 12).getTime();
  const late = new Date(2026, 0, 5, 23, 55).getTime();
  for (const [start, before, after, delay, expected] of [
    [noon, null, 300, 600, null], [noon, 0, null, 600, null],
    [late, 0, 300, 600, null], [noon, 0, 500, 1800, null],
    [noon, 0, 0, 600, 0], [noon, 0, 179, 600, 0], [noon, 0, 180, 600, 1],
  ]) {
    let sec = before;
    const evo = trialStore(t, {}, { getStudySecAt: () => sec });
    assign(evo, { nowMs: start });
    sec = after;
    evo.settlePendingEpisodes(start + delay * 1000);
    if (delay === 1800) assert.equal(evo.getSnapshot().lastTrainingBlocker, '结算超出观测时限');
    assert.equal(evo.getSettledEpisodes()[0]?.reward ?? null, expected);
    assert.equal(evo.getSnapshot().historyCount, Number(expected !== null));
    assert.equal(evo.settleDelayedGrowthEvaluations({ nowMs: start + 7 * 3600_000 }).evaluated, Number(expected !== null));
  }
  const legacy = { id: 'old', startedAtMs: noon, evaluateAfterMs: noon + 600_000, baselineStudySec: 0 };
  const evo = trialStore(t, { pendingEpisodes: [legacy] }, { getStudySecAt: () => 500 });
  assert.equal(evo.settlePendingEpisodes(noon + 600_000).neutral, 1);
  assert.equal(evo.getSnapshot().historyCount, 0);
});

function assign(evo, options) {
  const pick = evo.selectAction(options);
  if (!pick.isControl) {
    assert.equal(evo.recordDelivery({ episodeId: pick.episodeId, delivered: true,
      reason: 'dispatch_accepted', nowMs: options.nowMs }).ok, true);
  }
  return pick;
}

test('v3: unconfirmed active exposure remains an assignment, not a learned or promotable intervention', (t) => {
  const start = new Date(2026, 3, 5, 12).getTime();
  for (const reason of ['no_receiver', 'attention_veto', 'dispatch_failed', null]) {
    const evo = trialStore(t, {}, { rng: () => 0.8, getStudySecAt: (at) => at === start ? 0 : 235 });
    const pick = evo.selectAction({ nowMs: start });
    assert.equal(pick.isControl, false);
    const episodeId = pick.episodeId;
    if (reason) {
      assert.ok(evo.recordDelivery({ episodeId, reason, delivered: false, nowMs: start + 1 }).ok);
      assert.equal(evo.recordDelivery({ episodeId, delivered: true, reason: 'dispatch_accepted', nowMs: start + 2 }).ok, false);
    }
    assert.equal(evo.recordFeedback({ episodeId, reward: 1 }).ok, false);
    assert.equal(evo.recordExperience({ episodeId, response: 'continued_study' }).ok, false);
    evo.reload();
    assert.equal(evo.settlePendingEpisodes(start + 659000).neutral, 1);
    const [row] = evo.getSettledEpisodes();
    assert.equal(row.delivery?.reason ?? null, reason);
    assert.equal(row.propensity, pick.propensity);
    assert.equal(row.reward, 1);
    assert.equal(row.trained, false);
    const report = evo.computeCausalLift().overall;
    assert.equal(report.treatmentCount, 1);
    assert.equal(report.deliveryUnconfirmedCount, 1);
    assert.equal(evo.getSnapshot().historyCount, 0);
    assert.equal(evo.getSnapshot().feedbackPendingEpisodes.length, 0);
    assert.equal(evo.settleDelayedGrowthEvaluations({ nowMs: start + 7 * 3600_000, hasRealGrowth: () => true }).evaluated, 0);
  }
  const mixed = [...trials(false, 5, 0, 0.75), ...trials(true, 0, 5, 0.25, 0.25)];
  mixed[0].delivery = null;
  const evo = trialStore(t, { settledEpisodes: mixed });
  assert.equal(evo.computeCausalLift().overall.verdict, 'positive_lift');
  assert.deepEqual(evo.evolveSkillsAndContracts().promoted, []);
});

test('v3: delayed poll always queries deadline, never credits post-cutoff progress or legacy callbacks', (t) => {
  const start = new Date(2026, 3, 5, 12).getTime();
  const deadline = start + 600000;
  for (const sec of [179, 180]) {
    const reads = [];
    const evo = trialStore(t, {}, { rng: () => 0.8, getStudySecAt(at, since) {
      reads.push([at, since]);
      return at === start ? 0 : at === deadline ? sec : 180;
    } });
    const pick = assign(evo, { nowMs: start });
    evo.settlePendingEpisodes(deadline + 59000);
    assert.deepEqual(reads, [[start, start], [deadline, start]]);
    const row = evo.getSettledEpisodes()[0];
    assert.equal(row.reward, Number(sec >= 180));
    assert.equal(row.trained, true);
    assert.equal(row.experienceResponse, undefined);
    const arm = evo.getSnapshot().globalArms.find((a) => a.id === pick.selected.id);
    assert.equal(arm.pulls, 1);
    assert.equal(arm.rewards, Number(sec >= 180));
    evo.recordExperience({ episodeId: pick.episodeId, response: 'declined_reminder' });
    assert.equal(evo.computeCausalLift().overall.treatmentCount, 1);
    assert.equal(evo.getSnapshot().historyCount, 0);
    assert.equal(evo.settleDelayedGrowthEvaluations({ nowMs: start + 7 * 3600_000, hasRealGrowth: () => true }).evaluated, 0);
  }
  const old = trialStore(t, {}, { getStudySecToday: () => 999, rng: () => 0.8 });
  assign(old, { nowMs: start });
  assert.equal(old.settlePendingEpisodes(deadline).neutral, 1);
  assert.equal(old.computeCausalLift().overall.unavailableTreatmentCount, 1);
  assert.equal(old.getSettledEpisodes()[0].delivery.reason, 'dispatch_accepted');
});

test('v3: legacy priors, skills, history and both queues remain readable but inactive after restart', (t) => {
  const old = {
    learnerVersion: undefined, version: 2, historyCount: 91,
    bandits: { steady_morning: { icebreaker_2m: { alpha: 92, beta: 1.5, pulls: 91, rewards: 91 } } },
    skills: [{ id: 'icebreaker_2m', rewardVersion: 2 }],
    settledEpisodes: [{ id: 'old', rewardVersion: 2, reward: 1 }],
    pendingEpisodes: [{ id: 'old-pending', rewardVersion: 2, evaluateAfterMs: 1200 }],
    delayedEvaluations: [{ episodeId: 'old', rewardVersion: 2, evaluateAfterMs: 1300 }],
  };
  const evo = trialStore(t, old, { rng: () => 0.8, getStudySecAt: () => 0 });
  assert.equal(evo.getSnapshot().historyCount, 0);
  assert.equal(evo.getSnapshot().globalArms.every((a) => a.pulls === 0 && a.winRatePct === 50), true);
  assert.equal(evo.getSnapshot().skills.length, 0);
  assert.equal(evo.settleDelayedGrowthEvaluations({ nowMs: 2000, hasRealGrowth: () => true }).evaluated, 0);
  assert.equal(evo.settlePendingEpisodes(2000).settled, 0);
  assign(evo, { nowMs: 3000 });
  evo.reload();
  const archive = evo.getLearningArchive();
  assert.equal(archive.length, 1);
  for (const key of ['bandits', 'skills', 'pendingEpisodes', 'settledEpisodes', 'delayedEvaluations']) {
    assert.deepEqual(archive[0][key], old[key]);
  }
  assert.equal(evo.getSnapshot().pendingCount, 1);
  assert.equal(evo.getSnapshot().archivedLearners[0].historyCount, 91);
});

test('v3: one poll retry uses the same boundary, never extends or double-counts the window', (t) => {
  const start = new Date(2026, 3, 5, 12).getTime();
  const reads = [];
  const evo = trialStore(t, {}, { rng: () => 0.8, getStudySecAt(at) {
    reads.push(at);
    return at === start ? 0 : reads.length === 2 ? null : 180;
  } });
  assign(evo, { nowMs: start });
  assert.equal(evo.settlePendingEpisodes(start + 600001).settled, 0);
  assert.equal(evo.settlePendingEpisodes(start + 660001).settled, 1);
  assert.equal(evo.settlePendingEpisodes(start + 660002).settled, 0);
  assert.deepEqual(reads, [start, start + 600000, start + 600000]);
  assert.equal(evo.getSnapshot().historyCount, 1);
});

test('v3 binary threshold accepts only proven lower-bound successes, never trains on ambiguous failures', (t) => {
  const start = new Date(2026, 3, 5, 12, 0, 47).getTime();
  const deadline = start + 600000;
  const baseline = 400;
  for (const [kind, delta, through, expected] of [
    ['lower_bound', 180, 540, 1], ['lower_bound', 179, 540, null],
    ['lower_bound', 178, 540, null], ['exact', 179, 600, 0], ['exact', 180, 600, 1],
  ]) {
    const evo = trialStore(t, {}, { rng: () => 0.8,
      getStudySecAt: (at) => at === start ? baseline : baseline + 500,
      getStudyObservationAt: (at, since) => {
        assert.equal(at, deadline);
        assert.equal(since, start);
        return { kind, seconds: baseline + delta, throughMs: start + through * 1000 };
      },
    });
    assign(evo, { nowMs: start });
    evo.settlePendingEpisodes(deadline + 59000);
    const [outcome] = evo.getSettledEpisodes();
    assert.equal(outcome.reward, expected);
    assert.equal(outcome.gainedSec, expected === null ? null : delta);
    assert.equal(outcome.trained, expected !== null);
    assert.equal(evo.getSnapshot().historyCount, Number(expected !== null));
    const report = evo.computeCausalLift().overall;
    assert.equal(report.measurement.treatment.lowerBoundSuccess, Number(expected === 1 && kind === 'lower_bound'));
    assert.equal(report.measurement.treatment.exact, Number(expected !== null && kind === 'exact'));
    assert.equal(report.measurement.treatment.unresolved, Number(expected === null));
    assert.equal(report.treatmentCount, Number(expected !== null));
    if (expected !== null) {
      assert.equal(outcome.measurementKind, kind);
      assert.equal(outcome.throughMs, start + through * 1000);
    }
  }
});

test('v3 provider exceptions propagate before learner mutation; null means unavailable, never fallback', (t) => {
  const start = new Date(2026, 3, 5, 12).getTime();
  const fault = new Error('test observation failure');
  const baselineFault = trialStore(t, {}, { getStudySecAt() { throw fault; } });
  const blank = baselineFault.getSnapshot();
  assert.throws(() => baselineFault.selectAction({ nowMs: start }), (err) => err === fault);
  assert.deepEqual(baselineFault.getSnapshot(), blank);
  for (const scope of ['exact', 'observation']) {
    let fail = true;
    const provider = () => { if (fail) throw fault; return null; };
    const evo = trialStore(t, {}, { rng: () => 0.8,
      getStudySecAt: (at) => at === start ? 0 : scope === 'exact' ? provider() : 300,
      getStudyObservationAt: scope === 'observation' ? provider : null,
    });
    assign(evo, { nowMs: start });
    const before = evo.getSnapshot();
    assert.throws(() => evo.settlePendingEpisodes(start + 650000), (err) => err === fault);
    assert.deepEqual(evo.getSnapshot(), before);
    assert.equal(evo.getSettledEpisodes().length, 0);
    assert.equal(evo.reload().pendingCount, 1);
    fail = false;
    assert.equal(evo.settlePendingEpisodes(start + 651000).neutral, 1);
    assert.equal(evo.getSnapshot().historyCount, 0);
    assert.equal(evo.getSettledEpisodes()[0].reward, null);
  }
});

test('malformed observations fault without removing assignments or consuming the missing-data retry', (t) => {
  const start = new Date(2026, 3, 5, 12).getTime();
  const cutoff = start + 600000;
  const valid = { kind: 'exact', seconds: 480, throughMs: cutoff };
  const failure = { name: 'TypeError', code: 'ERR_STUDY_OBSERVATION' };
  const badScalars = [undefined, false, '480', NaN, Infinity, -1, 0.5, 86401];
  for (const seconds of badScalars) {
    const evo = trialStore(t, {}, { getStudySecAt: () => seconds });
    const before = evo.getSnapshot();
    assert.throws(() => evo.selectAction({ nowMs: start }), failure);
    assert.deepEqual(evo.getSnapshot(), before);
  }
  for (const bad of [
    undefined, false, [], {}, 480, { ...valid, kind: 'typo' }, { ...valid, kind: 'estimate' },
    { ...valid, throughMs: cutoff - 1 }, { ...valid, throughMs: cutoff + 4000 },
    { ...valid, throughMs: NaN }, { ...valid, throughMs: cutoff - 0.5 },
    { ...valid, kind: 'lower_bound', throughMs: start - 1 },
    { ...valid, kind: 'lower_bound', throughMs: cutoff + 4000 },
    { ...valid, kind: 'lower_bound', throughMs: start + 176000 },
    ...[null, 0, 901, ...badScalars].map((seconds) => ({ ...valid, seconds })),
  ]) {
    let value = bad;
    const evo = trialStore(t, {}, {
      rng: () => 0.8, getStudySecAt: () => 300, getStudyObservationAt: () => value,
    });
    assign(evo, { nowMs: start });
    const before = evo.getSnapshot();
    assert.throws(() => evo.settlePendingEpisodes(cutoff), failure);
    assert.deepEqual(evo.getSnapshot(), before);
    assert.deepEqual(evo.getSettledEpisodes(), []);
    assert.deepEqual(evo.reload(), before);
    value = null;
    assert.equal(evo.settlePendingEpisodes(cutoff + 1000).settled, 0);
    value = valid;
    assert.equal(evo.settlePendingEpisodes(cutoff + 61000).settled, 1);
    assert.equal(evo.getSnapshot().historyCount, 1);
    assert.equal(evo.getSettledEpisodes()[0].reward, 1);
  }
  let latest = 0;
  const scalar = trialStore(t, {}, { getStudySecAt: (ms) => ms === start ? 300 : latest });
  assign(scalar, { nowMs: start });
  for (latest of [0, 901, ...badScalars]) {
    assert.throws(() => scalar.settlePendingEpisodes(cutoff + 59000), failure);
    assert.equal(scalar.getSnapshot().pendingCount, 1);
  }
  latest = 479;
  assert.equal(scalar.settlePendingEpisodes(cutoff + 60000).settled, 1);
  assert.equal(scalar.getSettledEpisodes()[0].reward, 0);
});

test('desktop experiment has independent arms and rejects unknown triggers', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(),'sg-desktop-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const evo = createEvolutionEngine({dataDir:dir,getStudySecAt:()=>0,rng:()=>0.5});
  assert.throws(()=>evo.selectAction({trigger:'invalid'}),/trigger/);
  const pick = evo.selectAction({trigger:'desktop',hour:14});
  assert.match(pick.contextKey,/^desktop_/);
  assert.ok(pick.episodeId);
  assert.equal(evo.getSnapshot().pendingCount,1);
});
