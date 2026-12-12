import test from 'node:test';
import assert from 'node:assert/strict';
import {
  STRENGTH_CATALOG,
  analyzeRealStrengths,
  getStrengthStageIndex,
  getMicroStepsForStrength,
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
