import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  FSRS7_DEFAULT_PARAMS,
  fsrs7Retention,
  computeCalibrationMetrics,
  evaluateFsrsShadow,
} from './growth-science.mjs';
import { buildDigitalTwinSnapshot } from './digital-twin.mjs';
import { createGrowthEngine } from './growth.mjs';
import { createMemoryStore } from './memory-store.mjs';
import { createProjectStore } from './projects.mjs';
import { createProactiveEngine } from './proactive-engine.mjs';
import { createEvolutionEngine } from './evolution-engine.mjs';
import { handleGrowthRoutes } from './routes-growth.mjs';
import { readJsonBody } from './http-utils.mjs';

function makeMockRes() {
  const out = { status: 0, headers: {}, body: '' };
  return {
    out,
    writeHead(status, headers = {}) {
      out.status = status;
      out.headers = headers;
    },
    end(payload = '') {
      out.body = String(payload || '');
      return true;
    },
  };
}

function makeReq(url, method = 'GET') {
  const req = Readable.from([]);
  req.method = method;
  req.url = url;
  req.headers = {};
  return req;
}

test('4.8-A: FSRS-7 fractional-interval predictor, Log Loss / RMSE-Bins calibration & shadow switch recommendation', () => {
  // Fail Fast contracts (including NaN params!)
  assert.throws(() => fsrs7Retention(-1, 2), RangeError);
  assert.throws(() => fsrs7Retention(1, 0), RangeError);
  assert.throws(() => fsrs7Retention(1, 2, { memoryType: 'invalid' }), TypeError);
  assert.throws(() => fsrs7Retention(1, 2, { params: [NaN, NaN, NaN, NaN, NaN] }), TypeError);
  assert.throws(() => fsrs7Retention(1, 2, { params: [0.2, 0.1, 0.08, 0.9, 1.0, 99] }), TypeError);
  assert.throws(() => fsrs7Retention(1, 2, { params: [0.2, -0.1, 0.08, 0.9, 1.0] }), RangeError);
  assert.throws(() => fsrs7Retention(1, 2, { sameDayCount: '2' }), RangeError);
  assert.throws(() => fsrs7Retention(1, 2, { sameDayCount: NaN }), RangeError);
  assert.throws(() => computeCalibrationMetrics([{ prob: 1.5, actual: 1 }]), RangeError);
  assert.throws(() => computeCalibrationMetrics([{ prob: 0.5, actual: 2 }]), RangeError);
  assert.throws(() => evaluateFsrsShadow([], { minSamples: 0 }), RangeError);

  // P0-3: Every single declared FSRS shadow parameter actively affects prediction (zero dead parameters!)
  const basePred = fsrs7Retention(0.4, 2.5, { sameDayCount: 2, difficulty: 7, memoryType: 'concept', params: [...FSRS7_DEFAULT_PARAMS] });
  for (let i = 0; i < FSRS7_DEFAULT_PARAMS.length; i++) {
    const mutated = [...FSRS7_DEFAULT_PARAMS];
    mutated[i] = mutated[i] * 1.4 + 0.05;
    const altPred = fsrs7Retention(0.4, 2.5, { sameDayCount: 2, difficulty: 7, memoryType: 'concept', params: mutated });
    assert.notEqual(altPred, basePred, `param[${i}] must affect fsrs7Retention prediction`);
  }

  // Fractional sub-day same-day consolidation boosts retention vs no same-day review
  const rNoSameDay = fsrs7Retention(0.25, 2, { sameDayCount: 0, memoryType: 'concept' });
  const rWithSameDay = fsrs7Retention(0.25, 2, { sameDayCount: 2, memoryType: 'concept' });
  assert.ok(rWithSameDay > rNoSameDay);

  // Coding skill decays slower than pure fact concept at equal interval
  const rConcept = fsrs7Retention(10, 5, { memoryType: 'concept' });
  const rSkill = fsrs7Retention(10, 5, { memoryType: 'coding_skill' });
  assert.ok(rSkill > rConcept);

  // Insufficient samples -> never recommends switch
  const small = evaluateFsrsShadow([{ fsrs6Prob: 0.6, fsrs7Prob: 0.9, actual: 1 }], { minSamples: 10 });
  assert.equal(small.winner, 'insufficient_data');
  assert.equal(small.recommendSwitch, false);

  // When FSRS-7 is significantly better calibrated over >= 20 reviews -> recommends switch
  const logs = Array.from({ length: 24 }, (_, i) => ({
    fsrs6Prob: i % 2 === 0 ? 0.55 : 0.45,
    fsrs7Prob: i % 2 === 0 ? 0.92 : 0.1,
    actual: i % 2 === 0 ? 1 : 0,
  }));
  const report = evaluateFsrsShadow(logs, { minSamples: 20 });
  assert.equal(report.winner, 'shadow_experimental');
  assert.equal(report.recommendSwitch, true);
  assert.ok(report.fsrs7.logLoss < report.fsrs6.logLoss);
  assert.ok(report.fsrs7.rmseBins < report.fsrs6.rmseBins);

  // Mismatched predictorVersion logs are excluded from calibration
  const mixed = evaluateFsrsShadow([
    { fsrs6Prob: 0.5, fsrs7Prob: 0.9, actual: 1, predictorVersion: 'legacy-v0' },
  ], { minSamples: 1 });
  assert.equal(mixed.sampleCount, 0);
  assert.equal(mixed.winner, 'insufficient_data');
});

test('4.8-B: completeRecall records real FSRS-6 vs FSRS-7 shadow logs & Digital Twin synthesizes evidence-backed state via HTTP routes', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-v48-twin-'));
  try {
    let nowMs = Date.parse('2026-12-10T09:00:00+08:00');
    const nowFn = () => new Date(nowMs);
    const growth = createGrowthEngine({ dataDir: dir, nowFn });
    const memory = createMemoryStore({ dataDir: dir, nowFn });
    const projects = createProjectStore({ dataDir: dir, nowFn });
    const proactive = createProactiveEngine({ dataDir: dir, nowFn });
    const evolution = createEvolutionEngine({ dataDir: dir, GROWTH: growth });

    memory.addMemory({ category: 'goal', provenance: 'user_confirmed', summary: '三个月内独立上线个人 Android 工具' });
    const proj = projects.createProject({ title: 'Android 离线笔记工具', milestones: ['Room 数据库初始化', '同步引擎'] });
    projects.updateCheckpoint(proj.project.id, { currentBlocker: 'Room 数据库迁移脚本报错' });

    const q = growth.createQuest({ kind: 'main', title: '完成 Room 数据库查询封装', projectId: proj.project.id, estMin: 25 });
    const done = growth.completeQuest(q.id, {
      evidenceType: 'artifact',
      assistanceLevel: 'independent',
      note: '独立封装了 Room DAO 查询层并通过单元测试验证',
      sessionValidSec: 1500,
    });
    nowMs += 24 * 3600_000;
    const recalled = growth.completeRecall(done.artifact.id, { rating: 3 });
    assert.equal(recalled.ok, true);

    const shadow = growth.getFsrsShadowReport({ minSamples: 20 });
    assert.equal(shadow.sampleCount, 1);
    assert.equal(shadow.winner, 'insufficient_data');

    // Low sleep (< 6h) triggers conserve energy mode (15 min block) with explicit evidence & confidence
    const twinLowSleep = buildDigitalTwinSnapshot({
      GROWTH: growth,
      MEMORY_STORE: memory,
      PROJECTS: projects,
      WATCH: { status: () => ({ latest: { metrics: { sleep: { hours: 5.2 } } }, hostVitalState: { code: 'low', label: '睡眠偏短' } }) },
      EVOLUTION: evolution,
      PROACTIVE: proactive,
      nowMs,
    });
    assert.equal(twinLowSleep.energyState.level, 'conserve');
    assert.equal(twinLowSleep.recommendedPlan.durationMin, 15);
    assert.ok(twinLowSleep.energyState.evidence.some((e) => e.includes('5.2')));
    assert.ok(twinLowSleep.recommendedPlan.confidence > 0 && twinLowSleep.recommendedPlan.confidence <= 1);
    assert.equal(twinLowSleep.projectAlignment.confirmedGoals.length, 1);

    // Real HTTP routes: GET /api/twin/state & GET /api/growth/fsrs-shadow
    const callGet = async (url) => {
      const res = makeMockRes();
      await handleGrowthRoutes(makeReq(url, 'GET'), res, {
        url,
        port: 39100,
        cors: {},
        originOk: () => true,
        isExtOrigin: () => false,
        readBody: readJsonBody,
        GROWTH: growth,
        MEMORY_STORE: memory,
        PROJECTS: projects,
        WATCH: { status: () => ({}) },
        EVOLUTION: evolution,
        PROACTIVE: proactive,
      });
      return { status: res.out.status, body: JSON.parse(res.out.body) };
    };
    const twinRes = await callGet('/api/twin/state');
    assert.equal(twinRes.status, 200);
    assert.equal(twinRes.body.ok, true);
    assert.ok(twinRes.body.recommendedPlan.title);

    const fsrsRes = await callGet('/api/growth/fsrs-shadow');
    assert.equal(fsrsRes.status, 200);
    assert.equal(fsrsRes.body.sampleCount, 1);

    // 4.9 Project coach gap analysis route
    const coachRes = await callGet(`/api/projects/coach?id=${encodeURIComponent(proj.project.id)}`);
    assert.equal(coachRes.status, 200);
    assert.equal(coachRes.body.ok, true);
    assert.ok(coachRes.body.gaps.some((g) => g.kind === 'blocker'));
    assert.match(coachRes.body.nextCoachAction.title, /Room 数据库迁移脚本报错/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
