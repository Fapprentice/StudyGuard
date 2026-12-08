import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createEvolutionEngine, deriveContextKey, sampleBeta } from './evolution-engine.mjs';
import { createGrowthEngine } from './growth.mjs';

test('evolution feedback distinguishes rest, output-only, and declined reminders without training the bandit', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-evo-feedback-'));
  try {
    const evo = createEvolutionEngine({ dataDir: dir, getStudySecToday: () => 0, rng: () => 0.5 });
    const neutralResponses = ['planned_rest', 'output_only', 'declined_reminder'];
    for (const [index, response] of neutralResponses.entries()) {
      const nowMs = 1000 + index * 20 * 60_000;
      const pick = evo.selectAction({ vitalState: 'steady', hour: 15, nowMs, recordEpisode: true });
      assert.equal(evo.recordExperience({ episodeId: pick.episodeId, response }).ok, true);
      const settled = evo.settlePendingEpisodes(nowMs + 11 * 60_000);
      assert.equal(settled.neutral, 1);
    }
    const neutralSnapshot = evo.getSnapshot(10_000_000);
    assert.equal(neutralSnapshot.historyCount, 0);
    assert.equal(neutralSnapshot.globalArms.reduce((sum, arm) => sum + arm.pulls, 0), 0);
    assert.deepEqual(neutralSnapshot.experienceFeedback.map((item) => item.response), [...neutralResponses].reverse());

    const active = evo.selectAction({ vitalState: 'steady', hour: 15, nowMs: 10_000_000, recordEpisode: true });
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
    const evo = createEvolutionEngine({ dataDir: dir, getStudySecToday: () => 0, rng: () => 0.5 });
    const neutralResponses = ['planned_rest', 'output_only', 'declined_reminder'];
    for (const [index, response] of neutralResponses.entries()) {
      const nowMs = 1000 + index * 20 * 60_000;
      const pick = evo.selectAction({ vitalState: 'steady', hour: 15, nowMs, recordEpisode: true });
      assert.equal(evo.recordExperience({ episodeId: pick.episodeId, response }).ok, true);
      const settled = evo.settlePendingEpisodes(nowMs + 11 * 60_000);
      assert.equal(settled.neutral, 1);
    }
    const neutralSnapshot = evo.getSnapshot(10_000_000);
    assert.equal(neutralSnapshot.historyCount, 0);
    assert.equal(neutralSnapshot.globalArms.reduce((sum, arm) => sum + arm.pulls, 0), 0);
    assert.deepEqual(neutralSnapshot.experienceFeedback.map((item) => item.response), [...neutralResponses].reverse());

    const active = evo.selectAction({ vitalState: 'steady', hour: 15, nowMs: 10_000_000, recordEpisode: true });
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
    const evo = createEvolutionEngine({ dataDir: dir, getStudySecToday: () => 0, rng: () => 0.5 });
    const pick = evo.selectAction({ vitalState: 'steady', hour: 15, nowMs: 1000, recordEpisode: true });
    const before = evo.getSnapshot(1000).globalArms.find((arm) => arm.id === pick.selected.id);
    evo.settlePendingEpisodes(1000 + 11 * 60_000);
    const afterObjective = evo.getSnapshot(1000 + 12 * 60_000);
    assert.equal(afterObjective.historyCount, 1);
    assert.equal(afterObjective.feedbackPendingEpisodes[0].settlement, 'objective_settled');

    const feedback = evo.recordExperience({ episodeId: pick.episodeId, response: 'planned_rest' });
    assert.equal(feedback.ok, true);
    assert.equal(feedback.reconciled, true);
    const afterFeedback = evo.getSnapshot(1000 + 13 * 60_000);
    const armAfterFeedback = afterFeedback.globalArms.find((arm) => arm.id === pick.selected.id);
    assert.equal(afterFeedback.historyCount, 0);
    assert.equal(armAfterFeedback.pulls, before.pulls);
    assert.equal(afterFeedback.feedbackPendingEpisodes.length, 0);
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
      getStudySecToday: () => studySec,
    });

    // 1) 生活事件温柔保护：生病期间过滤掉中等强度的契约/考题臂
    const lc = evo.addLifeContext({ label: '感冒恢复', mode: 'gentle_override', ttlDays: 3, nowMs: 1000 });
    assert.equal(lc.ok, true);
    const pickGentle = evo.selectAction({ vitalState: 'steady', hour: 15, nowMs: 2000, recordEpisode: true });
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
    assert.ok(sk.totalSkills >= 1);

    const nl = evo.detectLifeContextFromText('我这两天有点感冒发烧，需要休养 4 天');
    assert.equal(nl.ok, true);
    assert.equal(nl.item.mode, 'gentle_override');
    assert.equal(nl.item.ttlDays, 4);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
