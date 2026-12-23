import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  ASSISTANCE_LEVELS,
  CAPABILITY_LEVELS,
  DELAYED_CHECK_DAYS,
  computeCapabilityProof,
} from './growth-evidence.mjs';
import { createGrowthEngine } from './growth.mjs';
import { createEvolutionEngine } from './evolution-engine.mjs';
import { createProactiveEngine } from './proactive-engine.mjs';
import { createEvalEngine } from './eval-engine.mjs';

test('recommendations match ordered events by item and verified session, excluding revoked work', t => {
  const dataDir = mkdtempSync(path.join(os.tmpdir(),'sg-funnel-'));
  t.after(()=>rmSync(dataDir,{recursive:true,force:true}));
  const art = {sessionId:'sess_0123456789',ts:new Date().toISOString(),status:'verified'};
  const engine = createEvalEngine({dataDir,GROWTH:{loadQuests:()=>({artifacts:[art]})}});
  const record = (event,itemId,sessionId) => engine.recordRecommendationOutcome({kind:'hero',event,itemId,sessionId});
  assert.throws(()=>record('shown','a',art.sessionId),/sessionId/);
  record('accepted','a');
  record('shown','a');
  record('shown','a');
  record('completed','a');
  record('shown','b');
  record('accepted','b',art.sessionId);
  record('completed','unrelated');
  const stats = () => engine.getEvalSummary().recommendations;
  assert.deepEqual(stats().matched,{shown:2,started:1,finished:1});
  assert.equal(stats().acceptanceRate,0.5);
  art.trustTier='self_report';
  assert.equal(stats().completionRate,0);
  art.trustTier='verified';
  art.status='revoked';
  assert.equal(stats().completionRate,0);
});
import { BACKUP_WHITELIST } from './backup-diagnostics.mjs';
import { handleGrowthRoutes } from './routes-growth.mjs';
import { handleAiRoutes } from './routes-ai.mjs';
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

function makeJsonReq(payload, { method = 'POST', url = '/' } = {}) {
  const req = Readable.from(payload ? [Buffer.from(JSON.stringify(payload), 'utf8')] : []);
  req.method = method;
  req.url = url;
  req.headers = { 'content-type': 'application/json' };
  return req;
}

test('4.6-A: L1-L5 capability proof distinguishes AI assistance levels, schedules 1/7/30-day delayed checks & upgrades on independent retest', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-v46-cap-'));
  try {
    let nowMs = Date.parse('2026-12-01T10:00:00+08:00');
    const nowFn = () => new Date(nowMs);
    const growth = createGrowthEngine({ dataDir: dir, nowFn });

    // Fail Fast contracts on computeCapabilityProof
    assert.throws(() => computeCapabilityProof({ receipt: null }), TypeError);
    assert.throws(() => computeCapabilityProof({ receipt: {}, assistanceLevel: 'ghost' }), TypeError);
    assert.throws(() => computeCapabilityProof({ receipt: {}, delayedChecks: 'bad' }), TypeError);
    assert.deepEqual([...DELAYED_CHECK_DAYS], [1, 7, 30]);
    assert.ok(ASSISTANCE_LEVELS.independent && CAPABILITY_LEVELS.L5);

    // 1) AI-generated output is NOT allowed to claim L3 independent capability
    const qAi = growth.createQuest({ kind: 'main', title: 'AI代写的文件整理脚本', estMin: 25 });
    const doneAi = growth.completeQuest(qAi.id, {
      evidenceType: 'artifact',
      assistanceLevel: 'ai_generated',
      note: '由 AI 直接生成了完整的 Python 文件整理脚本并运行通过',
      sessionValidSec: 1200,
    });
    assert.equal(doneAi.ok, true);
    assert.equal(doneAi.artifact.assistanceLevel, 'ai_generated');
    assert.equal(doneAi.artifact.capabilityProof.level, 'L1');
    assert.equal(doneAi.artifact.capabilityProof.independentVerified, false);
    assert.equal(doneAi.artifact.capabilityProof.needsIndependentRetest, true);
    assert.equal(doneAi.artifact.delayedChecks.length, 3);
    const missingTime = computeCapabilityProof({
      receipt: doneAi.artifact.receipt, assistanceLevel: 'ai_generated',
      delayedChecks: [{ ...doneAi.artifact.delayedChecks[1], status:'passed', passed:true, assistanceLevel:'independent' }],
    });
    assert.equal(missingTime.independentVerified, false);

    // 1.5) Unlabeled assistanceLevel defaults to 'unknown' and CANNOT claim L3 independent capability
    const qUnk = growth.createQuest({ kind: 'main', title: '未标注辅助程度的产出', estMin: 20 });
    const doneUnk = growth.completeQuest(qUnk.id, {
      evidenceType: 'artifact',
      note: '提交了文档总结但未标注是否使用 AI 辅助完成',
      sessionValidSec: 1200,
    });
    assert.equal(doneUnk.artifact.assistanceLevel, 'unknown');
    assert.equal(doneUnk.artifact.capabilityProof.level, 'L2');
    assert.equal(doneUnk.artifact.capabilityProof.independentVerified, false);

    // 2) Independent output reaches L3 immediately
    const qInd = growth.createQuest({ kind: 'main', title: '独立实现缓存淘汰模块', estMin: 25, projectId: 'proj_1' });
    const doneInd = growth.completeQuest(qInd.id, {
      evidenceType: 'artifact',
      assistanceLevel: 'independent',
      note: '脱离教程独立实现了 LRU 缓存并补齐边界单测',
      sessionValidSec: 1500,
    });
    assert.equal(doneInd.artifact.capabilityProof.level, 'L3');
    assert.equal(doneInd.artifact.capabilityProof.independentVerified, true);

    // 3) Real-world validation on project-linked independent artifact persists L5 directly on stored artifact
    const rw = growth.recordRealWorldFeedback(doneInd.artifact.id, { outcome: 'used_by_others', note: '团队已在生产使用' });
    assert.equal(rw.ok, true);
    assert.equal(rw.artifact.capabilityProof.level, 'L5');
    const persistedInd = growth.loadQuests().artifacts.find((a) => a.id === doneInd.artifact.id);
    assert.equal(persistedInd.capabilityProof.level, 'L5');

    // 4) P0-1: Early delayed check at day 0 MUST be rejected (CHECK_NOT_DUE), and failed check does not upgrade
    const earlyChk = growth.recordDelayedCapabilityCheck(doneAi.artifact.id, {
      intervalDay: 7,
      passed: true,
      assistanceLevel: 'independent',
    });
    assert.equal(earlyChk.ok, false);
    assert.equal(earlyChk.code, 'CHECK_NOT_DUE');
    assert.equal(growth.loadQuests().artifacts.find((a) => a.id === doneAi.artifact.id).capabilityProof.level, 'L1');

    assert.throws(() => growth.recordDelayedCapabilityCheck(doneAi.artifact.id, { intervalDay: 5, passed: true }), RangeError);
    assert.throws(() => growth.recordDelayedCapabilityCheck(doneAi.artifact.id, { intervalDay: 7, passed: 'yes' }), TypeError);
    assert.throws(() => growth.completeQuest(qInd.id, { assistanceLevel: 'invalid_mode' }), TypeError);

    nowMs += 8 * 86_400_000;
    const dueSummary = growth.getCapabilitySummary({ days: 30 });
    assert.ok(dueSummary.pendingDelayedChecks.length >= 2);
    assert.equal(dueSummary.aiAssistedCount, 1);

    // Failed check keeps level below L3 and remains in pendingDelayedChecks for retry
    const failChk = growth.recordDelayedCapabilityCheck(doneAi.artifact.id, {
      intervalDay: 7,
      passed: false,
      assistanceLevel: 'independent',
      note: '卡在边界条件没写出来',
    });
    assert.equal(failChk.ok, true);
    assert.equal(failChk.capabilityProof.level, 'L1');
    const retrySummary = growth.getCapabilitySummary({ days: 30 });
    assert.ok(retrySummary.pendingDelayedChecks.some((c) => c.artifactId === doneAi.artifact.id && c.intervalDay === 7));

    const chk = growth.recordDelayedCapabilityCheck(doneAi.artifact.id, {
      intervalDay: 7,
      passed: true,
      assistanceLevel: 'independent',
      note: '7天后脱离 AI 独立在陌生目录重构通过',
    });
    assert.equal(chk.ok, true);
    assert.equal(chk.alreadyPassed, false);
    assert.equal(chk.capabilityProof.level, 'L4');
    assert.equal(chk.capabilityProof.independentVerified, true);
    assert.equal(chk.capabilityProof.crossSceneVerified, true);

    // Duplicate pass is idempotent
    const dupChk = growth.recordDelayedCapabilityCheck(doneAi.artifact.id, {
      intervalDay: 7,
      passed: true,
      assistanceLevel: 'independent',
    });
    assert.equal(dupChk.ok, true);
    assert.equal(dupChk.alreadyPassed, true);

    // Once AI artifact passes independent retest, aiAssistedCount drops to 0!
    const summary = growth.getCapabilitySummary({ days: 30 });
    assert.equal(summary.independentCount, 2);
    assert.equal(summary.crossSceneCount, 2);
    assert.equal(summary.aiAssistedCount, 0);
    assert.match(summary.summaryText, /可独立使用能力/);
    nowMs += 23 * 86_400_000;
    const nextMonth = growth.getCapabilitySummary({days:30});
    assert.equal(nextMonth.total, 0);
    assert.ok(nextMonth.pendingDelayedChecks.some(c => c.artifactId === doneAi.artifact.id && c.intervalDay === 30));
    const review = passed => growth.recordDelayedCapabilityCheck(doneAi.artifact.id, {intervalDay:30,passed,assistanceLevel:'independent'});
    assert.equal(review(false).ok, true);
    assert.equal(growth.getCapabilitySummary().dueCheckCount, nextMonth.dueCheckCount);
    assert.equal(review(true).ok, true);
    assert.equal(review(true).alreadyPassed, true);
    assert.equal(growth.getCapabilitySummary().dueCheckCount, nextMonth.dueCheckCount - 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('4.6-B: MRT causal lift records propensity, flags insufficient_data, and computes treatment vs silent_observe netLift & ipwLift', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-v46-mrt-'));
  try {
    let studySec = 0;
    let nextRand = 0.8;
    const evo = createEvolutionEngine({ dataDir: dir, getStudySecAt: () => studySec, rng: () => nextRand });

    // Fail Fast on invalid minSamplesPerArm
    assert.throws(() => evo.computeCausalLift({ minSamplesPerArm: 0 }), RangeError);
    assert.throws(() => evo.computeCausalLift({ minSamplesPerArm: -2 }), RangeError);

    // Initially insufficient data -> netLift & ipwLift must be null
    const emptyLift = evo.computeCausalLift({ minSamplesPerArm: 3 });
    assert.equal(emptyLift.overall.status, 'insufficient_data');
    assert.equal(emptyLift.overall.netLift, null);
    assert.equal(emptyLift.overall.ipwLift, null);

    // Run 4 treatment episodes (all gain >= 180s -> reward=1) and 4 forced control episodes (1/4 reward=1)
    let t = new Date(2026, 0, 5, 12).getTime();
    nextRand = 0.8;
    for (let i = 0; i < 4; i++) {
      const sel = evo.selectAction({ vitalState: 'steady', hour: 14, nowMs: t });
      assert.ok(sel.propensity > 0 && sel.propensity <= 1);
      if (sel.selected.id === 'silent_observe') {
        studySec += 0;
      } else {
        studySec += 300;
      }
      t += 11 * 60_000;
      evo.settlePendingEpisodes(t);
    }
    nextRand = 0.1;
    for (let i = 0; i < 4; i++) {
      // nextRand=0.1 triggers MRT forced silent_observe control arm (propensity = 0.25)
      const sel = evo.selectAction({ vitalState: 'steady', hour: 14, nowMs: t });
      assert.equal(sel.selected.id, 'silent_observe');
      assert.equal(sel.isControl, true);
      assert.equal(sel.propensity, 0.25);
      studySec += i === 0 ? 300 : 0;
      t += 11 * 60_000;
      evo.settlePendingEpisodes(t);
    }

    const lift = evo.computeCausalLift({ minSamplesPerArm: 3 });
    assert.equal(lift.overall.status, 'sufficient');
    assert.ok(lift.overall.treatmentCount >= 3);
    assert.ok(lift.overall.controlCount >= 3);
    assert.ok(lift.overall.netLift > 0.3);
    assert.ok(lift.overall.ipwLift > 0.3);
    assert.equal(lift.overall.verdict, 'positive_lift');
    assert.equal(lift.overall.estimand, 'randomized_assignment');
    assert.equal(lift.overall.dispatchAcceptedCount, 0);
    assert.equal(lift.overall.deliveryUnconfirmedCount, 4);
    assert.deepEqual(evo.evolveSkillsAndContracts().promoted, []);

    // P0-2: 10,000-draw Monte Carlo check verifies actual control rate matches recorded 0.25 propensity
    let seed = 1337;
    const seededRng = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 0x100000000;
    };
    const evoMc = createEvolutionEngine({ dataDir: dir, getStudySecAt: () => 0, rng: seededRng });
    let silentCount = 0;
    const draws = 10000;
    for (let i = 0; i < draws; i++) {
      const s = evoMc.selectAction({ vitalState: 'steady', hour: 14, recordEpisode: false });
      if (s.selected.id === 'silent_observe') {
        silentCount += 1;
        assert.equal(s.propensity, 0.25);
      } else {
        assert.equal(s.propensity, 0.75);
      }
    }
    const empiricalSilentRate = silentCount / draws;
    assert.ok(empiricalSilentRate >= 0.23 && empiricalSilentRate <= 0.27, `expected ~0.25 silent rate, got ${empiricalSilentRate}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('4.6-C: eval-engine synthesizes unified AI self-eval metrics, HTTP routes work end-to-end, and backup whitelist includes eval-metrics.json', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-v46-eval-'));
  try {
    const growth = createGrowthEngine({ dataDir: dir });
    const evo = createEvolutionEngine({ dataDir: dir, GROWTH: growth });
    const proactive = createProactiveEngine({ dataDir: dir });
    const evalEngine = createEvalEngine({ dataDir: dir, GROWTH: growth, EVOLUTION: evo, PROACTIVE: proactive });

    assert.ok(BACKUP_WHITELIST.includes('eval-metrics.json'));
    assert.throws(() => evalEngine.recordRecommendationOutcome({ event: 'invalid' }), TypeError);
    assert.throws(() => evalEngine.recordInferenceLatency({ latencyMs: -10 }), RangeError);
    assert.throws(() => evalEngine.getEvalSummary({ days: 0 }), RangeError);

    evalEngine.recordRecommendationOutcome({ kind: 'hero', event: 'shown', itemId: 'q1' });
    evalEngine.recordRecommendationOutcome({ kind: 'hero', event: 'accepted', itemId: 'q1' });
    evalEngine.recordRecommendationOutcome({ kind: 'hero', event: 'accepted', itemId: 'q1' });
    evalEngine.recordRecommendationOutcome({ kind: 'hero', event: 'completed', itemId: 'q1' });
    evalEngine.recordInferenceLatency({ route: '/api/companion/chat', model: 'Qwen4-35B-A3B', local: true, latencyMs: 1200, ok: true });
    evalEngine.recordInferenceLatency({ route: '/api/ai/vision-note', model: 'gemini-3.5-flash', local: false, latencyMs: 2400, ok: true });

    const reloaded = evalEngine.reload();
    assert.equal(reloaded.recommendations.acceptanceRate, 1);
    assert.equal(reloaded.recommendations.completionRate, 1);
    assert.equal(reloaded.inference.localCount, 1);
    assert.equal(reloaded.inference.cloudCount, 1);
    assert.equal(reloaded.inference.avgMs, 1800);

    // Real HTTP routes: /api/eval/summary, /api/growth/capabilities, /api/growth/capabilities/check, /api/evolution/causal-lift
    const q = growth.createQuest({ kind: 'main', title: '测试能力核验接口', estMin: 20 });
    const done = growth.completeQuest(q.id, { evidenceType: 'artifact', assistanceLevel: 'ai_collab', note: '与 AI 协作完成原型验证', sessionValidSec: 900 });

    const callGrowthRoute = async (method, url, payload = null) => {
      const res = makeMockRes();
      await handleGrowthRoutes(makeJsonReq(payload, { method, url }), res, {
        url,
        port: 39100,
        cors: {},
        originOk: () => true,
        isExtOrigin: () => false,
        readBody: readJsonBody,
        GROWTH: growth,
        EVOLUTION: evo,
        PROACTIVE: proactive,
        EVAL_ENGINE: evalEngine,
      });
      return { status: res.out.status, body: JSON.parse(res.out.body) };
    };

    const evalRes = await callGrowthRoute('GET', '/api/eval/summary');
    assert.equal(evalRes.status, 200);
    assert.equal(evalRes.body.ok, true);
    assert.equal(evalRes.body.recommendations.completed, 1);
    assert.equal(evalRes.body.causalLift.overall.status, 'insufficient_data');

    const capRes = await callGrowthRoute('GET', '/api/growth/capabilities');
    assert.equal(capRes.status, 200);
    assert.equal(capRes.body.aiAssistedCount, 1);

    // Early check at day 0 returns 409 CHECK_NOT_DUE
    const earlyRes = await callGrowthRoute('POST', '/api/growth/capabilities/check', {
      artifactId: done.artifact.id,
      intervalDay: 1,
      passed: true,
      assistanceLevel: 'independent',
    });
    assert.equal(earlyRes.status, 409);
    assert.equal(earlyRes.body.code, 'CHECK_NOT_DUE');

    const badChk = await callGrowthRoute('POST', '/api/growth/capabilities/check', {
      artifactId: done.artifact.id,
      intervalDay: 99,
      passed: true,
    });
    assert.equal(badChk.status, 400);

    const liftRes = makeMockRes();
    await handleAiRoutes(makeJsonReq(null, { method: 'GET', url: '/api/evolution/causal-lift' }), liftRes, {
      url: '/api/evolution/causal-lift',
      port: 39100,
      cors: {},
      originOk: () => true,
      tokenOk: () => true,
      readBody: readJsonBody,
      EVOLUTION: evo,
      GROWTH: growth,
    });
    assert.equal(liftRes.out.status, 200);
    assert.equal(JSON.parse(liftRes.out.body).overall.status, 'insufficient_data');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
