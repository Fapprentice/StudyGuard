import test from 'node:test';
import assert from 'node:assert/strict';
import {
  STRENGTH_CATALOG,
  analyzeRealStrengths,
  getStrengthStageIndex,
  getMicroStepsForStrength,
  buildTranscendenceChallenge,
  detectStagePromotion,
  getAutonomyMode,
  snapFocusDuration,
  computeProactiveDecision,
} from './ui-modules/simple-mode.mjs';

test('simple-mode: STRENGTH_CATALOG defines 6 all-ages strengths with 4-stage ladders', () => {
  assert.equal(STRENGTH_CATALOG.length, 6);
  for (const s of STRENGTH_CATALOG) {
    assert.ok(s.id && s.name && s.tagline);
    assert.equal(s.ladder.length, 4);
    assert.equal(getMicroStepsForStrength(s.id).length, 3);
  }
});

test('simple-mode: analyzeRealStrengths discovers top and secondary strengths from artifacts & counts', () => {
  const dash = {
    recentArtifacts: [
      { title: '完成了前端代码重构作品' },
      { title: '搭建新模块程序' },
      { title: '整理数学错题与解题规律' },
    ],
    quests: { main: [], daily: [{ title: '看书查资料', doneToday: true }] },
  };
  const res = analyzeRealStrengths(dash, { counts: { create: 1 } });
  assert.equal(res.topDiscovered.id, 'create');
  assert.ok(res.secondDiscovered);
  assert.ok(res.scores.create > res.scores.logic);
});

test('simple-mode: getStrengthStageIndex advances cleanly across 4 mastery stages', () => {
  assert.equal(getStrengthStageIndex(0), 0);
  assert.equal(getStrengthStageIndex(1), 0);
  assert.equal(getStrengthStageIndex(2), 1);
  assert.equal(getStrengthStageIndex(6), 2);
  assert.equal(getStrengthStageIndex(12), 3);
});

test('simple-mode: buildTranscendenceChallenge adapts to recent highlights and unlocks beyond-ceiling stage', () => {
  const create = STRENGTH_CATALOG.find((s) => s.id === 'create');
  const base = buildTranscendenceChallenge(create, 0, []);
  assert.equal(base.stageLabel, '萌芽');
  assert.equal(base.isBeyond, false);

  const stretched = buildTranscendenceChallenge(create, 3, [{ strengthId: 'create', tag: '比上次更顺手' }]);
  assert.equal(stretched.stageLabel, '拿手');
  assert.match(stretched.goal, /顺势加码/);

  const beyond = buildTranscendenceChallenge(create, 20, []);
  assert.equal(beyond.stageLabel, '突破边界');
  assert.equal(beyond.isBeyond, true);
  assert.match(beyond.goal, /第 21 轮/);

  assert.deepEqual(detectStagePromotion(0, 1), { promoted: false, stageLabel: '' });
  assert.deepEqual(detectStagePromotion(1, 2), { promoted: true, stageLabel: '拿手' });
  assert.deepEqual(detectStagePromotion(5, 6), { promoted: true, stageLabel: '出众' });
  assert.deepEqual(detectStagePromotion(19, 20), { promoted: true, stageLabel: '突破边界' });
});

test('simple-mode: computeProactiveDecision autonomously adapts to fatigue, return-resume & passive autopilot', () => {
  assert.equal(snapFocusDuration(15), 15);
  assert.equal(snapFocusDuration(25), 25);
  assert.equal(snapFocusDuration(50), 45);

  const create = STRENGTH_CATALOG.find((s) => s.id === 'create');
  const tired = computeProactiveDecision({ chronobiology: { ultradianAlert: true } }, {}, create, 1, []);
  assert.equal(tired.kind, 'suggest-break');

  const resumed = computeProactiveDecision({}, { returnResume: { message: '继续刚才的代码模块' } }, create, 1, []);
  assert.equal(resumed.kind, 'resume');
  assert.match(resumed.reason, /代码模块/);

  const passive = computeProactiveDecision({ autopilot: { enabled: true, progressPct: 68 }, flowChannel: { recommendedMin: 40 } }, {}, create, 1, []);
  assert.equal(passive.kind, 'autopilot-live');
  assert.equal(passive.autopilotPct, 68);
  assert.equal(passive.recommendedDuration, 45);
});

test('simple-mode: getAutonomyMode fades scaffolding as user reaches mastery stages', () => {
  const early = getAutonomyMode(2);
  assert.equal(early.mode, 'scaffold');
  assert.equal(early.showMicroSteps, true);
  assert.equal(early.allowSelfAuthored, false);

  const master = getAutonomyMode(6);
  assert.equal(master.mode, 'autonomous');
  assert.equal(master.showMicroSteps, false);
  assert.equal(master.allowSelfAuthored, true);
});

test('strength-engine: filters out high-frequency duty chores and anchors guidance to real artifacts & 2026 era frontier', () => {
  const dash = {
    recentArtifacts: [
      { title: '刷数学错题卷 1', durationMin: 15 },
      { title: '刷数学错题卷 2', durationMin: 15 },
      { title: '搭建 AI Agent 工具脚本', durationMin: 35 },
    ],
    quests: { main: [], daily: [] },
  };
  const profile = {
    counts: {},
    highlights: [
      { strengthId: 'logic', title: '刷数学错题卷 1', tag: '例行应付' },
      { strengthId: 'logic', title: '刷数学错题卷 2', tag: '例行应付' },
      { strengthId: 'create', title: '搭建 AI Agent 工具脚本', tag: '忘我投入' },
    ],
  };
  const res = analyzeRealStrengths(dash, profile);
  assert.equal(res.topDiscovered.id, 'create');
  assert.equal(res.topSubNiche, '软件与 AI 构建');
  assert.ok(res.scores.create > res.scores.logic);

  const challenge = buildTranscendenceChallenge(res.topDiscovered, 2, profile.highlights, dash.recentArtifacts);
  assert.match(challenge.goal, /承接「搭建 AI Agent/);
  assert.match(challenge.frontier.era, /2026/);
  assert.ok(challenge.frontier.direction.length > 6);
});
