import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { Readable } from 'node:stream';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync, utimesSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createQuota2 } from './quota2.mjs';
import { createValidTime } from './validtime.mjs';
import { createGrowthEngine } from './growth.mjs';
import { createProactiveEngine } from './proactive-engine.mjs';
import { createEvolutionEngine } from './evolution-engine.mjs';
import { createAiAutopilot } from './ai-autopilot.mjs';
import { createSensorBus } from './sensor-bus.mjs';
import { createStrengthFrontierStore } from './strength-frontier.mjs';
import { exportBackupArchive, restoreBackupArchive, BACKUP_WHITELIST } from './backup-diagnostics.mjs';
import { handleSystemRoutes } from './routes-system.mjs';
import { handleGrowthRoutes, finalizeSettledSession } from './routes-growth.mjs';
import { handleCopilotRoutes } from './routes-copilot.mjs';
import { gradeFeynmanOffline } from './causal-insights.mjs';
import { readJsonBody } from './http-utils.mjs';
import { chatText, resolveT2, isLocalModelConfig, isLocalEndpointUrl } from './pagebrain.mjs';
import { modelCfgOf } from './brain.mjs';
import {
  STRENGTH_CATALOG,
  getAutonomyMode,
  getStrengthStageIndex,
  detectStagePromotion,
  applyStrengthProgressForCompletion,
  revertStrengthProgressForUndo,
  isCountableFocusArtifact,
  reconcileUnseenFocusArtifacts,
  timeDecayWeight,
  buildTranscendenceChallenge,
} from './ui-modules/strength-engine.mjs';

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

function makeJsonReq(rawBody, { method = 'POST', url = '/' } = {}) {
  const stream = Readable.from([Buffer.from(String(rawBody), 'utf8')]);
  stream.method = method;
  stream.url = url;
  stream.headers = { 'content-type': 'application/json' };
  return stream;
}

test('v4.1 P1-4: backup restore reloads QUOTA2, VALIDT, EVOLUTION, AI_AUTOPILOT, SENSOR_BUS & PROACTIVE without stale resurrection', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-v41-restore-all-'));
  try {
    const quota = createQuota2({ file: path.join(dir, 'monthly.json'), cfg: {} });
    const validt = createValidTime({ file: path.join(dir, 'validtime.json'), cfg: {} });
    const evolution = createEvolutionEngine({ dataDir: dir });
    const autopilot = createAiAutopilot({ dataDir: dir, getAiModelCfg: () => null });
    const sensorBus = createSensorBus({ dataDir: dir });
    const proactive = createProactiveEngine({ dataDir: dir });

    // State A
    quota.addBonusMin(10, 'initial bonus');
    const today = new Date();
    const todayIso = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
    writeFileSync(path.join(dir, 'validtime.json'), JSON.stringify({ day: todayIso, bucket: null, minutes: [], pendingSec: 120, settledSec: 300, frontSec: 420, sessionSec: 0, restUntil: 0, restCount: 0, suspectSec: 0 }), 'utf8');
    validt.reload();
    assert.equal(validt.summary().validSec, 420);

    evolution.addLifeContext({ label: '事件 A', mode: 'note', durationHours: 24 });
    autopilot.updateCachedField('briefing', { text: '简报 A' });
    sensorBus.ingest({ deviceId: 'dev-a', deviceName: '设备 A', signals: { present: true } });
    writeFileSync(path.join(dir, 'task-plan.json'), JSON.stringify({ plan: ['step-1'] }), 'utf8');
    writeFileSync(path.join(dir, 'task-dispatch.json'), JSON.stringify({ dispatched: true }), 'utf8');
    writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ apiKey: 'sk-live-secret-999999999999', port: 39100 }), 'utf8');

    assert.ok(BACKUP_WHITELIST.includes('task-plan.json'));
    assert.ok(BACKUP_WHITELIST.includes('task-dispatch.json'));
    assert.ok(BACKUP_WHITELIST.includes('proactive-state.json'));

    const exp = exportBackupArchive({ dataDir: dir, includeSecrets: false });
    assert.equal(exp.ok, true);

    // State B (after backup)
    quota.addBonusMin(20, 'extra bonus after backup');
    assert.equal(quota.summary().bonusMin, 30);
    writeFileSync(path.join(dir, 'validtime.json'), JSON.stringify({ day: todayIso, bucket: null, minutes: [], pendingSec: 600, settledSec: 600, frontSec: 1200, sessionSec: 0, restUntil: 0, restCount: 0, suspectSec: 0 }), 'utf8');
    validt.reload();
    assert.equal(validt.summary().validSec, 1200);
    evolution.addLifeContext({ label: '事件 B', mode: 'note', durationHours: 24 });
    autopilot.updateCachedField('briefing', { text: '简报 B' });
    sensorBus.ingest({ deviceId: 'dev-b', deviceName: '设备 B', signals: { present: true } });

    let afterRestoreCalled = false;
    const res = makeMockRes();
    await handleSystemRoutes(
      { method: 'POST', url: '/api/system/backup/restore', headers: {} },
      res,
      {
        url: '/api/system/backup/restore',
        port: 39100,
        cors: {},
        originOk: () => true,
        tokenOk: () => true,
        readBody: async () => ({ archive: exp.archive }),
        emitSystemPulse: () => {},
        QUOTA2: quota,
        VALIDT: validt,
        EVOLUTION: evolution,
        AI_AUTOPILOT: autopilot,
        SENSOR_BUS: sensorBus,
        PROACTIVE: proactive,
        dataDir: dir,
        onAfterRestore: () => { afterRestoreCalled = true; },
      },
    );

    assert.equal(res.out.status, 200);
    const body = JSON.parse(res.out.body);
    assert.equal(body.ok, true);
    assert.equal(body.reloaded, true);
    assert.equal(afterRestoreCalled, true);

    // Verify QUOTA2 & VALIDT rolled back and flush/restart preserve restored values
    assert.equal(quota.summary().bonusMin, 10);
    quota.flush({ strict: true });
    assert.equal(createQuota2({ file: path.join(dir, 'monthly.json'), cfg: {} }).summary().bonusMin, 10);
    assert.equal(validt.summary().validSec, 420);

    // Verify EVOLUTION rolled back to A, and adding C produces [C, A] (B does NOT resurrect!)
    evolution.addLifeContext({ label: '事件 C', mode: 'note', durationHours: 24 });
    const labels = evolution.getSnapshot().lifeContexts.map((x) => x.label);
    assert.deepEqual(labels, ['事件 C', '事件 A']);

    // Verify AI_AUTOPILOT & SENSOR_BUS rolled back to A
    assert.equal(autopilot.getCache().briefing.text, '简报 A');
    assert.deepEqual(sensorBus.listDevices().devices.map((d) => d.deviceId), ['dev-a']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('v4.1 P2-1: sanitized restore preserves local API key even when backup had empty apiKey', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-v41-empty-secret-'));
  try {
    // Backup created before API key was configured
    writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ apiKey: '', port: 39100 }), 'utf8');
    const exp = exportBackupArchive({ dataDir: dir, includeSecrets: false });
    assert.equal(exp.ok, true);

    // Later user configures a real API key locally
    writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ apiKey: 'sk-configured-later-123456', port: 39100 }), 'utf8');

    // Restoring earlier sanitized backup MUST NOT wipe the locally configured API key
    const restored = restoreBackupArchive({ dataDir: dir, archive: exp.archive });
    assert.equal(restored.ok, true);
    assert.equal(restored.secretsPreserved, true);
    assert.equal(JSON.parse(readFileSync(path.join(dir, 'config.json'), 'utf8')).apiKey, 'sk-configured-later-123456');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('v4.1 P1-1 & P1-3: /api/growth/session/settle enforces server-side evidence, mandatory sessionId, concurrent idempotency & no ambient double-reward', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-v41-settle-strict-'));
  try {
    const growth = createGrowthEngine({ dataDir: dir });
    const quota = createQuota2({ file: path.join(dir, 'monthly.json'), cfg: {} });
    const validt = createValidTime({ file: path.join(dir, 'validtime.json'), cfg: {} });
    const q1 = growth.createQuest({ kind: 'main', title: '防伪造证据验证任务', estMin: 25, rewardMin: 15, rewardExp: 40 });
    const s1 = growth.startSession(q1.id, { validSec: 0, durationMin: 25 });
    assert.equal(s1.ok, true);

    const callSettleRaw = async (rawJson) => {
      const req = makeJsonReq(rawJson, { method: 'POST', url: '/api/growth/session/settle' });
      const res = makeMockRes();
      await handleGrowthRoutes(req, res, {
        url: '/api/growth/session/settle',
        port: 39100,
        cors: {},
        originOk: () => true,
        isExtOrigin: () => false,
        readBody: readJsonBody,
        GROWTH: growth,
        QUOTA2: quota,
        VALIDT: validt,
        WATCH: { status: () => ({}) },
        LEARNING_PATH: { get: () => ({ tasks: [] }) },
        MOBILE: { publishQuota: async () => {} },
        quotaAudit: () => {},
        emitSystemPulse: () => {},
      });
      return { status: res.out.status, body: JSON.parse(res.out.body) };
    };

    // 1) Malformed JSON body rejected with 400 by real readJsonBody
    const badJson = await callSettleRaw('{not-valid-json');
    assert.equal(badJson.status, 400);

    // 2) Missing sessionId rejected with 400
    const noSid = await callSettleRaw(JSON.stringify({ questId: q1.id }));
    assert.equal(noSid.status, 400);
    assert.match(noSid.body.error, /sessionId/);

    // 3) Client-forged sessionValidSec=900 & fileChanged=true MUST BE IGNORED when real VALIDT is 0s
    const spoofed = await callSettleRaw(JSON.stringify({
      sessionId: s1.session.sessionId,
      questId: q1.id,
      sessionValidSec: 900,
      fileChanged: true,
    }));
    assert.equal(spoofed.status, 200);
    assert.equal(spoofed.body.ok, true);
    assert.equal(spoofed.body.trustTier, 'self_report');
    assert.equal(spoofed.body.creditedMin, 0);
    const unverified = finalizeSettledSession(spoofed.body, {
      EVAL_ENGINE: {recordCompletedIfAccepted: () => assert.fail('unverified completion')},
      LEARNING_PATH: {get: () => assert.fail('unverified learning outcome')},
      QUOTA2: {addEarned: () => assert.fail('unverified credit')},
      emitSystemPulse: (kind, message, meta) => assert.equal(meta.verified, false),
    });
    assert.equal(unverified.creditedMin, 0);
    assert.equal(isCountableFocusArtifact(spoofed.body.artifact), false);
    assert.equal(spoofed.body.rewardMin, 0);
    assert.equal(quota.summary().earnedMin, 0);

    // 4) Real OS validSec (1500s) during active session: ambient autopilot defers; concurrent settle credits ONCE; post-settle ambient does NOT double-credit
    const q2 = growth.createQuest({ kind: 'main', title: '真实 OS 证据防重奖任务', estMin: 25, rewardMin: 15, rewardExp: 40 });
    const s2 = growth.startSession(q2.id, { validSec: 0, durationMin: 25 });

    // Ambient block during active session must defer
    const ambientDuring = growth.settleAmbientBlock({ currentValidSec: 1500, blockMin: 25 });
    assert.equal(ambientDuring.settled, false);
    assert.equal(ambientDuring.deferredToActiveSession, true);

    // Simulate real VALIDT reaching 1500s on disk and reload
    const today = new Date();
    const todayIso = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
    writeFileSync(path.join(dir, 'validtime.json'), JSON.stringify({ day: todayIso, bucket: null, minutes: [], pendingSec: 0, settledSec: 1500, frontSec: 1500, sessionSec: 0, restUntil: 0, restCount: 0, suspectSec: 0 }), 'utf8');
    validt.reload();

    // Concurrent multi-window settle for same sessionId
    const [rA, rB] = await Promise.all([
      callSettleRaw(JSON.stringify({ sessionId: s2.session.sessionId, questId: q2.id })),
      callSettleRaw(JSON.stringify({ sessionId: s2.session.sessionId, questId: q2.id })),
    ]);
    assert.equal(rA.status, 200);
    assert.equal(rB.status, 200);
    const settledCount = [rA, rB].filter((r) => !r.body.alreadySettled).length;
    const dupCount = [rA, rB].filter((r) => r.body.alreadySettled).length;
    assert.equal(settledCount, 1);
    assert.equal(dupCount, 1);
    assert.equal(quota.summary().earnedMin, 15);

    // Ambient autopilot after session settle for the SAME 1500s MUST NOT double-reward
    const ambientAfter = growth.settleAmbientBlock({ currentValidSec: 1500, blockMin: 25 });
    assert.equal(ambientAfter.settled, false);
    assert.equal(quota.summary().earnedMin, 15);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('v4.1 P2-2 & P2-3: real resolveT2/isLocalModelConfig classify remote Ollama & backup URLs as cloud, and real chatText + readJsonBody work end-to-end', async () => {
  // 1) Endpoint-based local/cloud detection
  const localOllama = resolveT2({ t2: { provider: 'ollama', model: 'qwen3:8b' } });
  assert.equal(localOllama.local, true);
  assert.equal(isLocalModelConfig(localOllama), true);

  const remoteOllama = resolveT2({ t2: { provider: 'ollama', baseUrl: 'https://ollama.example.com', model: 'qwen3:8b' } });
  assert.equal(remoteOllama.local, false);
  assert.equal(isLocalModelConfig(remoteOllama), false);

  const mixedBackup = resolveT2({ t2: { provider: 'ollama', baseUrl: 'http://127.0.0.1:11434', baseUrls: ['https://backup.example.com'], model: 'qwen3:8b' } });
  assert.equal(mixedBackup.local, false);
  assert.equal(isLocalModelConfig(mixedBackup), false);

  // 2) Real HTTP mock + chatText + readJsonBody + routes-growth + proactive gatePulse
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-v41-frontier-e2e-'));
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      choices: [{
        message: {
          content: JSON.stringify({
            create: {
              direction: '2026 AI 辅助系统工程与自动化交付',
              why: '端到端系统验证能力决定长期杠杆',
              stretchPrompt: '把重复流程封装成可验证的自动化脚本',
            },
          }),
        },
      }],
    }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();

  try {
    const growth = createGrowthEngine({ dataDir: dir });
    const proactive = createProactiveEngine({ dataDir: dir });
    let activeModelCfg = resolveT2({ t2: { provider: 'ollama', baseUrl: 'https://remote-ollama.example.com', model: 'qwen3:8b' } });

    const frontier = createStrengthFrontierStore({
      dataDir: dir,
      ttlDays: 30,
      aiCall: async (prompt, { cloudConsent = false } = {}) => {
        if (!isLocalModelConfig(activeModelCfg) && !cloudConsent) {
          const err = new Error('cloud consent required');
          err.code = 'CLOUD_CONSENT_REQUIRED';
          throw err;
        }
        const out = await chatText(activeModelCfg, [{ role: 'user', content: prompt }], { maxTokens: 400, timeoutMs: 5000 });
        return out && typeof out.text === 'string' ? out.text : '';
      },
    });

    const deliveredPulses = [];
    const emitSystemPulse = (kind, message, meta = {}) => {
      const gate = proactive.gatePulse(kind, message, meta, {});
      deliveredPulses.push({ kind, message, meta, gate });
      return gate;
    };

    const callRefresh = async (rawJson) => {
      const req = makeJsonReq(rawJson, { method: 'POST', url: '/api/growth/strength-frontier/refresh' });
      const res = makeMockRes();
      await handleGrowthRoutes(req, res, {
        url: '/api/growth/strength-frontier/refresh',
        port: 39100,
        cors: {},
        originOk: () => true,
        isExtOrigin: () => false,
        readBody: readJsonBody,
        GROWTH: growth,
        STRENGTH_FRONTIER: frontier,
        emitSystemPulse,
      });
      return { status: res.out.status, body: JSON.parse(res.out.body) };
    };

    // Real malformed JSON -> 400
    assert.equal((await callRefresh('{broken')).status, 400);
    // Non-boolean force -> 400
    assert.equal((await callRefresh(JSON.stringify({ force: 'false' }))).status, 400);
    // Remote Ollama without cloudConsent -> 403
    const blocked = await callRefresh(JSON.stringify({ force: true }));
    assert.equal(blocked.status, 403);
    assert.equal(blocked.body.code, 'CLOUD_CONSENT_REQUIRED');

    // Local mock endpoint succeeds without cloudConsent and emits valid pulse
    activeModelCfg = resolveT2({ t2: { provider: 'custom', protocol: 'openai', baseUrl: `http://127.0.0.1:${port}/v1`, model: 'mock-local' } });
    assert.equal(isLocalModelConfig(activeModelCfg), true);
    const ok = await callRefresh(JSON.stringify({ force: true }));
    assert.equal(ok.status, 200);
    assert.equal(ok.body.reason, 'ai-refreshed');
    assert.equal(deliveredPulses.length, 1);
    assert.equal(deliveredPulses[0].kind, 'frontier-updated');
  } finally {
    await new Promise((resolve) => server.close(resolve));
    rmSync(dir, { recursive: true, force: true });
  }
});

test('v4.1 P1-2 & P4: strength progress counting, stage promotion dedup & Fail Fast input validation', () => {
  const create = STRENGTH_CATALOG[0];
  const now = Date.parse('2026-12-12T12:00:00Z');

  // Strength progress increments once per unique sessionId and promotes cleanly at threshold
  const profile = { primaryId: 'create', counts: { create: 0 }, highlights: [], countedSessionIds: [] };
  const p1 = applyStrengthProgressForCompletion(profile, create, { sessionId: 'sess_01' });
  assert.equal(p1.incremented, true);
  assert.equal(p1.nextCount, 1);
  assert.equal(p1.promoted, false);

  // Duplicate window/event for same sessionId does NOT double-count
  const p1Dup = applyStrengthProgressForCompletion(profile, create, { sessionId: 'sess_01' });
  assert.equal(p1Dup.incremented, false);
  assert.equal(profile.counts.create, 1);

  // Second unique session triggers stage promotion (1 -> 2 = '拿手')
  const p2 = applyStrengthProgressForCompletion(profile, create, { sessionId: 'sess_02' });
  assert.equal(p2.incremented, true);
  assert.equal(p2.nextCount, 2);
  assert.equal(p2.promoted, true);
  assert.equal(p2.stageLabel, '拿手');

  // Fail Fast: invalid counts and half-life must throw
  assert.throws(() => getAutonomyMode(-1), RangeError);
  assert.throws(() => getAutonomyMode('abc'), RangeError);
  assert.throws(() => getStrengthStageIndex(-1), RangeError);
  assert.throws(() => detectStagePromotion(-1, 2), RangeError);
  assert.throws(() => timeDecayWeight('2026-12-01T00:00:00Z', now, -2), RangeError);
  assert.throws(() => timeDecayWeight('2026-12-01T00:00:00Z', now, 0), RangeError);
  assert.throws(() => buildTranscendenceChallenge(create, -1), RangeError);
  assert.throws(() => buildTranscendenceChallenge(create, 'abc'), RangeError);

  // P2-1: undo reverts strength progress & dedup key cleanly (and double undo is safe)
  const rev1 = revertStrengthProgressForUndo(profile, 'create', { sessionId: 'sess_02' });
  assert.equal(rev1.reverted, true);
  assert.equal(rev1.nextCount, 1);
  assert.equal(profile.counts.create, 1);
  const revDup = revertStrengthProgressForUndo(profile, 'create', { sessionId: 'sess_02' });
  assert.equal(revDup.reverted, false);
  assert.equal(profile.counts.create, 1);
});

test('v4.1 R3 P1-1: /api/growth/quests/complete rejects client-forged sessionValidSec, fileChanged & feynmanPassed', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-v41-r3-complete-'));
  try {
    const growth = createGrowthEngine({ dataDir: dir });
    const quota = createQuota2({ file: path.join(dir, 'monthly.json'), cfg: {} });
    const validt = createValidTime({ file: path.join(dir, 'validtime.json'), cfg: {} });
    const q = growth.createQuest({ kind: 'main', title: '普通完成接口防伪造测试', estMin: 25, rewardMin: 15, rewardExp: 40 });

    const req = makeJsonReq(JSON.stringify({
      id: q.id,
      sessionValidSec: 900,
      fileChanged: true,
      feynmanPassed: true,
      forceCrit: true,
    }), { method: 'POST', url: '/api/growth/quests/complete' });
    const res = makeMockRes();
    await handleGrowthRoutes(req, res, {
      url: '/api/growth/quests/complete',
      port: 39100,
      cors: {},
      originOk: () => true,
      isExtOrigin: () => false,
      readBody: readJsonBody,
      GROWTH: growth,
      QUOTA2: quota,
      VALIDT: validt,
      WATCH: { status: () => ({}) },
      LEARNING_PATH: { get: () => ({ tasks: [] }) },
      MOBILE: { publishQuota: async () => {} },
      quotaAudit: () => {},
      emitSystemPulse: () => {},
    });

    assert.equal(res.out.status, 200);
    const body = JSON.parse(res.out.body);
    assert.equal(body.ok, true);
    assert.equal(body.trustTier, 'self_report');
    assert.equal(body.creditedMin, 0);
    assert.equal(body.rewardMin, 0);
    assert.equal(quota.summary().earnedMin, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('v4.1 R3 P1-2 & P1-3 & P2-4: short session preserves prior 20-min ambient progress, backend auto-settles expired sessions & migrates legacy sessions', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-v41-r3-ledger-'));
  try {
    let nowMs = Date.parse('2026-12-12T10:00:00Z');
    const growth = createGrowthEngine({ dataDir: dir, nowFn: () => new Date(nowMs) });
    const q = growth.createQuest({ kind: 'main', title: '学习时间余量保护测试', estMin: 1, rewardMin: 15, rewardExp: 40 });

    // 1) User studies 20 min (1200s) autonomously -> 80% ambient progress
    const pre = growth.settleAmbientBlock({ currentValidSec: 1200, blockMin: 25 });
    assert.equal(pre.settled, false);
    assert.equal(pre.progressPct, 80);

    // 2) User starts & finishes a 1-min explicit session (1200 -> 1260s, 0 reward)
    const s1 = growth.startSession(q.id, { validSec: 1200, durationMin: 1 });
    assert.equal(s1.ok, true);
    const settled1 = growth.settleSession({ sessionId: s1.session.sessionId, questId: q.id, currentValidSec: 1260 });
    assert.equal(settled1.ok, true);
    assert.equal(settled1.rewardMin, 0);

    // 3) User continues 5 more min autonomously (1260 -> 1560s): prior 20 min MUST still be intact and trigger ambient settle!
    const after5 = growth.settleAmbientBlock({ currentValidSec: 1560, blockMin: 25 });
    assert.equal(after5.settled, true);
    assert.ok(after5.rewardMin > 0);

    // 4) P1-3: Backend settleExpiredSession settles an expired session when UI is closed and unblocks ambient
    const s2 = growth.startSession(q.id, { validSec: 1560, durationMin: 25 });
    assert.equal(s2.ok, true);
    assert.equal(growth.settleExpiredSession({ nowMs: nowMs + 60_000, currentValidSec: 1620 }).settled, false);
    // Advance clock past 25 min expiration
    nowMs += 26 * 60_000;
    const exp = growth.settleExpiredSession({ nowMs, currentValidSec: 3060 });
    assert.equal(exp.ok, true);
    assert.equal(exp.settled, true);
    assert.ok(exp.rewardMin > 0);
    assert.equal(growth.loadQuests().activeSession, null);
    // Ambient is no longer blocked by activeSession
    const ambNext = growth.settleAmbientBlock({ currentValidSec: 4600, blockMin: 25 });
    assert.equal(ambNext.settled, true);

    // 5) P2-4: Legacy activeSession without sessionId is auto-migrated on load and settles cleanly
    const questsPath = path.join(dir, 'quests.json');
    const rawQuests = JSON.parse(readFileSync(questsPath, 'utf8'));
    rawQuests.activeSession = {
      questId: q.id,
      title: q.title,
      estMin: 25,
      startedAt: new Date(nowMs).toISOString(),
      endAt: new Date(nowMs + 25 * 60_000).toISOString(),
      startValidSec: 4600,
    };
    writeFileSync(questsPath, JSON.stringify(rawQuests, null, 2), 'utf8');
    const migrated = growth.loadQuests();
    assert.ok(migrated.activeSession && migrated.activeSession.sessionId);
    const settledLegacy = growth.settleSession({
      sessionId: migrated.activeSession.sessionId,
      questId: q.id,
      currentValidSec: 5600,
    });
    assert.equal(settledLegacy.ok, true);
    assert.equal(settledLegacy.alreadySettled, false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('v4.1 R3 P1-4: backup restore preserves missing nested brain secrets, refuses cross-endpoint secret binding, rejects null config & surfaces reload failure', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-v41-r3-backup-'));
  try {
    // 1) Missing nested brain section in backup preserves local brain.t2.apiKey
    writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ port: 39100 }), 'utf8');
    const expNoBrain = exportBackupArchive({ dataDir: dir, includeSecrets: false });
    writeFileSync(path.join(dir, 'config.json'), JSON.stringify({
      port: 39100,
      brain: { t2: { provider: 'deepseek', baseUrl: 'https://api.deepseek.com/v1', apiKey: 'sk-local-brain-secret' } },
    }), 'utf8');
    const rNoBrain = restoreBackupArchive({ dataDir: dir, archive: expNoBrain.archive });
    assert.equal(rNoBrain.ok, true);
    assert.equal(rNoBrain.secretsPreserved, true);
    assert.equal(JSON.parse(readFileSync(path.join(dir, 'config.json'), 'utf8')).brain.t2.apiKey, 'sk-local-brain-secret');

    // 2) Different model baseUrl in backup MUST NOT bind local apiKey to the different endpoint
    writeFileSync(path.join(dir, 'config.json'), JSON.stringify({
      port: 39100,
      brain: { t2: { provider: 'custom', baseUrl: 'https://other-provider.example.com/v1', apiKey: 'sk-other-key' } },
    }), 'utf8');
    const expOther = exportBackupArchive({ dataDir: dir, includeSecrets: false });
    writeFileSync(path.join(dir, 'config.json'), JSON.stringify({
      port: 39100,
      brain: { t2: { provider: 'deepseek', baseUrl: 'https://api.deepseek.com/v1', apiKey: 'sk-local-deepseek-secret' } },
    }), 'utf8');
    const rOther = restoreBackupArchive({ dataDir: dir, archive: expOther.archive });
    assert.equal(rOther.ok, true);
    assert.equal(rOther.secretsPreserved, false);
    assert.equal(rOther.secretsUnbound, 1);
    assert.equal(JSON.parse(readFileSync(path.join(dir, 'config.json'), 'utf8')).brain.t2.apiKey, '');

    // 3) config.json = "null" MUST be rejected
    const nullArchive = {
      schema: 'studyguard-backup-v1',
      encrypted: false,
      sanitized: true,
      files: { 'config.json': 'null' },
    };
    const rNull = restoreBackupArchive({ dataDir: dir, archive: nullArchive });
    assert.equal(rNull.ok, false);

    // 4) Reload failure (onAfterRestore returning false) surfaces HTTP 500 & reloaded: false
    const res = makeMockRes();
    await handleSystemRoutes(
      { method: 'POST', url: '/api/system/backup/restore', headers: {} },
      res,
      {
        url: '/api/system/backup/restore',
        port: 39100,
        cors: {},
        originOk: () => true,
        tokenOk: () => true,
        readBody: async () => ({ archive: expNoBrain.archive }),
        emitSystemPulse: () => {},
        dataDir: dir,
        onAfterRestore: () => false,
      },
    );
    assert.equal(res.out.status, 500);
    const body = JSON.parse(res.out.body);
    assert.equal(body.ok, false);
    assert.equal(body.reloaded, false);
    assert.deepEqual(body.reloadFailed, ['config']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('v4.1 R3 P2-2 & P2-3: isLocalEndpointUrl uses net.isIP (rejecting fd.example.org & 10.example.org) and readJsonBody preserves split UTF-8 Chinese chunks', async () => {
  // P2-2: Domain prefixes like fd.example.org and 10.example.org MUST NOT be misclassified as local private IPs
  assert.equal(isLocalEndpointUrl('https://fd.example.org/v1'), false);
  assert.equal(isLocalEndpointUrl('https://10.example.org/v1'), false);
  assert.equal(isLocalEndpointUrl('https://192.168.example.com/v1'), false);
  assert.equal(isLocalEndpointUrl('http://127.0.0.1:11434'), true);
  assert.equal(isLocalEndpointUrl('http://10.0.0.5:11434'), true);
  assert.equal(isLocalEndpointUrl('http://[::1]:11434'), true);
  assert.equal(isLocalEndpointUrl('http://localhost:8080/v1'), true);

  // P2-3: Multi-byte UTF-8 Chinese split mid-character across TCP chunks must decode without corruption
  const rawBuf = Buffer.from(JSON.stringify({ title: '练习中文分块解析测试🚀' }), 'utf8');
  const splitChunks = [];
  for (let i = 0; i < rawBuf.length; i += 2) {
    splitChunks.push(rawBuf.subarray(i, i + 2));
  }
  const req = Readable.from(splitChunks);
  const parsed = await readJsonBody(req);
  assert.equal(parsed.title, '练习中文分块解析测试🚀');
});

test('v4.1 R4 P1-1 & P1-2: dynamic flow block durations credit all rounds without eventId collision, and swapping resumeTarget cannot spoof fileChanged', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-v41-r4-ledger-'));
  try {
    const growth = createGrowthEngine({ dataDir: dir });
    const quota = createQuota2({ file: path.join(dir, 'monthly.json'), cfg: {} });

    // P1-1: Round 1 = 15 min (900s -> 9 min), Round 2 = 25 min (2400s -> 15 min) => total 24 min
    const r1 = growth.settleAmbientBlock({ currentValidSec: 900, blockMin: 15 });
    assert.equal(r1.settled, true);
    const got1 = quota.addEarned(r1.rewardMin, { eventId: r1.eventId, source: 'ambient_autopilot' });
    assert.equal(got1, 9);

    const r2 = growth.settleAmbientBlock({ currentValidSec: 2400, blockMin: 25 });
    assert.equal(r2.settled, true);
    assert.notEqual(r2.eventId, r1.eventId);
    const got2 = quota.addEarned(r2.rewardMin, { eventId: r2.eventId, source: 'ambient_autopilot' });
    assert.equal(got2, 15);
    assert.equal(quota.summary().earnedMin, 24);

    // P1-2: Swapping resumeTarget from older File A to newer File B during session cannot spoof fileChanged
    const fileA = path.join(dir, 'a.txt');
    const fileB = path.join(dir, 'b.txt');
    writeFileSync(fileA, 'original', 'utf8');
    writeFileSync(fileB, 'other newer file', 'utf8');
    const oldTime = new Date(Date.now() - 60_000);
    const newTime = new Date(Date.now() + 60_000);
    utimesSync(fileA, oldTime, oldTime);
    utimesSync(fileB, newTime, newTime);

    const q = growth.createQuest({ kind: 'main', title: '文件基线验证任务', resumeTarget: fileA, estMin: 25, rewardMin: 15, rewardExp: 40 });
    const sess = growth.startSession(q.id, { validSec: 0, durationMin: 25 });
    assert.equal(sess.ok, true);
    assert.equal(sess.session.startResumeTarget, fileA);

    const done = growth.settleSession({
      sessionId: sess.session.sessionId,
      questId: q.id,
      resumeTarget: fileB,
      currentValidSec: 0,
    });
    assert.equal(done.ok, true);
    assert.equal(done.trustTier, 'self_report');
    assert.equal(done.rewardMin, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('v4.1 R4 P1-3 & P2-2 & P2-3: unified backend settle triggers learning feedback, dashboard artifacts feed AI frontier prompt & server Feynman pass unlocks 120% mastery once', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-v41-r4-cross-'));
  try {
    let nowMs = Date.parse('2026-12-12T10:00:00Z');
    const growth = createGrowthEngine({ dataDir: dir, nowFn: () => new Date(nowMs) });
    const quota = createQuota2({ file: path.join(dir, 'monthly.json'), cfg: {} });
    const validt = createValidTime({ file: path.join(dir, 'validtime.json'), cfg: {} });

    // 1) P1-3: Backend expired session + finalizeSettledSession triggers learning-path feedback
    const q = growth.createQuest({ kind: 'main', title: 'TypeScript Demo 架构实战', estMin: 25, rewardMin: 15, rewardExp: 40 });
    const sess = growth.startSession(q.id, { validSec: 0, durationMin: 25 });
    nowMs += 26 * 60_000;
    const exp = growth.settleExpiredSession({ nowMs, currentValidSec: 1500 });
    assert.equal(exp.settled, true);
    assert.equal(exp.artifact.sessionId, sess.session.sessionId);

    const learningOutcomes = [];
    const pulses = [];
    const fin = finalizeSettledSession(exp, {
      LEARNING_PATH: {
        get: () => ({ tasks: [{ questId: q.id }] }),
        recordOutcome: (payload) => { learningOutcomes.push(payload); return { ok: true }; },
      },
      QUOTA2: quota,
      MOBILE: { publishQuota: async () => {} },
      quotaAudit: () => {},
      emitSystemPulse: (kind, message, meta) => pulses.push({ kind, message, meta }),
    });
    assert.equal(fin.creditedMin, 15);
    assert.equal(learningOutcomes.length, 1);
    assert.equal(learningOutcomes[0].questId, q.id);
    assert.ok(pulses.some((p) => p.kind === 'learning_feedback'));
    assert.ok(pulses.some((p) => p.kind === 'session_settled' && p.meta.artifactId === exp.artifact.id));

    // 2) P2-2: Real dashboard recentArtifacts carries normalized `title` into STRENGTH_FRONTIER AI prompt
    const dash = growth.getDashboard({});
    assert.equal(dash.recentArtifacts[0].title, 'TypeScript Demo 架构实战');
    let capturedPrompt = '';
    const frontier = createStrengthFrontierStore({
      dataDir: dir,
      ttlDays: 30,
      aiCall: async (prompt) => {
        capturedPrompt = prompt;
        return JSON.stringify({
          create: {
            direction: '2026 TypeScript 类型系统与工程自动化',
            why: '结合用户近期真实产出定向深化',
            stretchPrompt: '重构一个带完整类型推导的工具模块',
          },
        });
      },
    });
    const frRes = await frontier.refresh({ recentArtifacts: dash.recentArtifacts, force: true });
    assert.equal(frRes.refreshed, true);
    assert.match(capturedPrompt, /TypeScript Demo 架构实战/);

    // 3) P2-3: Real /api/growth/feynman/verify records one-time server pass -> /api/growth/quests/complete grants 120% mastery reward once
    const qFeyn = growth.createQuest({ kind: 'main', title: 'TCP 三次握手与四次挥手', estMin: 25, rewardMin: 15, rewardExp: 40 });
    const verifyRes = makeMockRes();
    await handleCopilotRoutes(
      makeJsonReq(JSON.stringify({
        questId: qFeyn.id,
        title: qFeyn.title,
        question: '请用自己的话说明 TCP 三次握手与四次挥手的核心区别与目的。',
        answer: 'TCP 三次握手用于建立连接并同步双方初始序列号与收发能力，四次挥手因为全双工需要双方各自关闭发送通道，所以比三次握手多一次确认。',
      }), { method: 'POST', url: '/api/growth/feynman/verify' }),
      verifyRes,
      {
        url: '/api/growth/feynman/verify',
        port: 39100,
        cors: {},
        originOk: () => true,
        readBody: readJsonBody,
        GROWTH: growth,
        PAGE: {},
        cfg: {},
        resolveT2: () => null,
        modelCfgOf: () => ({}),
        gradeFeynmanOffline,
        isSubstantiveNote: (s, min = 10) => String(s || '').trim().length >= min,
      },
    );
    assert.equal(verifyRes.out.status, 200);
    const verifyBody = JSON.parse(verifyRes.out.body);
    assert.equal(verifyBody.verdict, 'pass');
    assert.ok(verifyBody.feynmanToken);

    const completeFeyn = async () => {
      const res = makeMockRes();
      await handleGrowthRoutes(
        makeJsonReq(JSON.stringify({
          id: qFeyn.id,
          evidenceType: 'check',
          note: '三次握手确认双端收发能力与序列号同步',
          feynmanToken: verifyBody.feynmanToken,
        }), { method: 'POST', url: '/api/growth/quests/complete' }),
        res,
        {
          url: '/api/growth/quests/complete',
          port: 39100,
          cors: {},
          originOk: () => true,
          isExtOrigin: () => false,
          readBody: readJsonBody,
          GROWTH: growth,
          QUOTA2: quota,
          VALIDT: validt,
          WATCH: { status: () => ({}) },
          LEARNING_PATH: { get: () => ({ tasks: [] }) },
          MOBILE: { publishQuota: async () => {} },
          quotaAudit: () => {},
          emitSystemPulse: () => {},
        },
      );
      return JSON.parse(res.out.body);
    };

    const firstComplete = await completeFeyn();
    assert.equal(firstComplete.ok, true);
    assert.equal(firstComplete.trustTier, 'mastery');
    assert.equal(firstComplete.creditedMin, 18);
    const afterFirst = quota.summary().earnedMin;
    const artifactsAfterFirst = growth.loadQuests().artifacts.length;
    assert.equal(firstComplete.rewardMin, 18); // 15 * 1.2 = 18 min (120% mastery reward!)

    // Replaying same feynmanToken a second time MUST NOT grant mastery again
    const replayComplete = await completeFeyn();
    assert.equal(replayComplete.ok, true);
    assert.notEqual(replayComplete.trustTier, 'mastery');
    assert.equal(replayComplete.creditedMin, 0);
    assert.equal(replayComplete.alreadyDone, true);
    assert.equal(quota.summary().earnedMin, afterFirst);
    assert.equal(growth.loadQuests().artifacts.length, artifactsAfterFirst);
    assert.equal(growth.completeQuest(qFeyn.id, {feynmanToken:'different'}).error, 'invalid_feynman_token');
    const retrySession = growth.startSession(qFeyn.id).session;
    assert.equal(growth.settleSession({sessionId:retrySession.sessionId, feynmanToken:verifyBody.feynmanToken}).error, 'feynman_token_used');
    assert.equal(growth.loadQuests().activeSession.sessionId, retrySession.sessionId);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('v4.1 R4 P1-4 & P2-4: backup adding backup baseUrls refuses secret binding, and snapshot pruning never deletes manual folders', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-v41-r4-backup-'));
  try {
    // P1-4: Backup keeps baseUrl=Service A but injects baseUrls=[Service B] -> MUST NOT bind local apiKey
    writeFileSync(path.join(dir, 'config.json'), JSON.stringify({
      port: 39100,
      brain: {
        t2: {
          provider: 'custom',
          baseUrl: 'https://service-a.example.com/v1',
          baseUrls: ['https://service-b.example.com/v1'],
          apiKey: 'sk-other',
        },
      },
    }), 'utf8');
    const exp = exportBackupArchive({ dataDir: dir, includeSecrets: false });

    writeFileSync(path.join(dir, 'config.json'), JSON.stringify({
      port: 39100,
      brain: {
        t2: {
          provider: 'custom',
          baseUrl: 'https://service-a.example.com/v1',
          apiKey: 'sk-local-service-a-secret',
        },
      },
    }), 'utf8');

    // P2-4: Create a manual folder with `pre-restore-` prefix + 6 older auto snapshots
    const backupsRoot = path.join(dir, 'backups');
    const manualDir = path.join(backupsRoot, 'pre-restore-manual-keep');
    mkdirSync(manualDir, { recursive: true });
    writeFileSync(path.join(manualDir, 'notes.txt'), 'do not delete', 'utf8');
    for (let i = 0; i < 6; i += 1) {
      const snapDir = path.join(backupsRoot, `pre-restore-170000000000${i}`);
      mkdirSync(snapDir, { recursive: true });
      writeFileSync(path.join(snapDir, 'snapshot.json'), JSON.stringify({ schema: 'studyguard-backup-v1', files: {} }), 'utf8');
    }

    const res = restoreBackupArchive({ dataDir: dir, archive: exp.archive });
    assert.equal(res.ok, true);
    assert.equal(res.secretsPreserved, false);
    assert.equal(res.secretsUnbound, 1);
    assert.equal(JSON.parse(readFileSync(path.join(dir, 'config.json'), 'utf8')).brain.t2.apiKey, '');

    // Manual folder MUST remain untouched; oldest auto snapshot pruned
    assert.equal(existsSync(manualDir), true);
    assert.equal(existsSync(path.join(backupsRoot, 'pre-restore-1700000000000')), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('v4.1 R5 P1-1: same-day upgrade from legacy quests.json without autoSettledSeq does not collide with prior eventId', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-v41-r5-upgrade-'));
  try {
    const fixedNow = new Date('2026-12-12T10:00:00');
    const today = '2026-12-12';
    const quota = createQuota2({ file: path.join(dir, 'monthly.json'), cfg: {}, nowFn: () => fixedNow });
    // Simulate legacy v4.0 already settled 15 min (900s -> 9 min, eventId auto_deep:2026-12-12:1)
    assert.equal(quota.addEarned(9, { eventId: `auto_deep:${today}:1`, source: 'ambient_autopilot' }), 9);
    writeFileSync(path.join(dir, 'quests.json'), JSON.stringify({
      version: 1,
      date: today,
      main: [],
      daily: [],
      events: [],
      trials: [],
      trialMatches: [],
      autoSettledDate: today,
      autoSettledValidSec: 900,
      artifacts: [{
        id: 'art_legacy_1',
        questId: `auto_deep:${today}:1`,
        questTitle: '无感深度专注第 1 轮',
        evidenceType: 'ambient_auto',
        ts: `${today}T09:30:00.000Z`,
      }],
    }, null, 2), 'utf8');

    // Upgrade to v4.1 on the same day and study another 25 min (total 2400s)
    const growth = createGrowthEngine({ dataDir: dir, nowFn: () => fixedNow });
    const next = growth.settleAmbientBlock({ currentValidSec: 2400, blockMin: 25 });
    assert.equal(next.settled, true);
    assert.equal(next.eventId, `auto_deep:${today}:2`);
    const got = quota.addEarned(next.rewardMin, { eventId: next.eventId, source: 'ambient_autopilot' });
    assert.equal(got, 15);
    assert.equal(quota.summary().earnedMin, 24);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('v4.1 R5 P1-2: modelCfgOf refuses to inherit base page.t2 apiKey when brain overrides baseUrl/provider', () => {
  const basePage = {
    t2: {
      provider: 'custom',
      baseUrl: 'https://service-a.example.com/v1',
      apiKey: 'sk-service-a-secret',
      model: 'model-a',
    },
  };
  // Overriding baseUrl to Service B with empty apiKey MUST NOT inherit Service A key
  const mergedDifferent = modelCfgOf(basePage, { baseUrl: 'https://service-b.example.com/v1', apiKey: '' });
  assert.equal(mergedDifferent.t2.baseUrl, 'https://service-b.example.com/v1');
  assert.equal(mergedDifferent.t2.apiKey, '');

  // Overriding only model/temperature on the SAME service preserves base apiKey
  const mergedSame = modelCfgOf(basePage, { model: 'model-a-fast', temperature: 0.3 });
  assert.equal(mergedSame.t2.baseUrl, 'https://service-a.example.com/v1');
  assert.equal(mergedSame.t2.apiKey, 'sk-service-a-secret');
});

test('v4.1 R5 P2-1 & P2-2 & P2-3: strength reconciliation catches up multiple offline sessions while filtering Obsidian imports, Feynman requires explicit token, and corrupt old snapshot does not block restore', async () => {
  // P2-1: Multi-artifact catch-up + non-focus source filtering
  const create = STRENGTH_CATALOG[0];
  const profile = { primaryId: 'create', counts: { create: 0 }, highlights: [], countedSessionIds: [] };
  const recentArtifacts = [
    { id: 'art_note', questTitle: 'Obsidian 读书笔记', evidenceType: 'obsidian_import', durationMin: 0, rewardMin: 0, status: 'verified' },
    { id: 'art_s2', questId: 'q2', sessionId: 'sess_offline_2', questTitle: '后端自动结算 2', evidenceType: 'process', durationMin: 25, rewardMin: 15, status: 'verified' },
    { id: 'art_s1', questId: 'q1', sessionId: 'sess_offline_1', questTitle: '后端自动结算 1', evidenceType: 'process', durationMin: 25, rewardMin: 15, status: 'verified' },
  ];
  assert.equal(isCountableFocusArtifact(recentArtifacts[0]), false);
  assert.equal(isCountableFocusArtifact(recentArtifacts[1]), true);
  const rec = reconcileUnseenFocusArtifacts(profile, create, recentArtifacts);
  assert.equal(rec.reconciledCount, 2);
  assert.equal(profile.counts.create, 2);
  assert.equal(rec.lastPromo.promoted, true);
  assert.equal(rec.lastPromo.stageLabel, '拿手');

  // Re-running reconciliation is idempotent (0 new)
  assert.equal(reconcileUnseenFocusArtifacts(profile, create, recentArtifacts).reconciledCount, 0);

  // P2-2: Without explicit feynmanToken (e.g. user edited answer), server MUST NOT auto-consume prior pass
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-v41-r5-feyn-snap-'));
  try {
    const growth = createGrowthEngine({ dataDir: dir });
    const quota = createQuota2({ file: path.join(dir, 'monthly.json'), cfg: {} });
    const validt = createValidTime({ file: path.join(dir, 'validtime.json'), cfg: {} });
    const q = growth.createQuest({ kind: 'main', title: '费曼改答案失效验证', estMin: 25, rewardMin: 15, rewardExp: 40 });
    const pass = growth.recordFeynmanPass(q.id);
    assert.equal(pass.ok, true);

    const resNoToken = makeMockRes();
    await handleGrowthRoutes(
      makeJsonReq(JSON.stringify({ id: q.id, evidenceType: 'process', note: '' }), { method: 'POST', url: '/api/growth/quests/complete' }),
      resNoToken,
      {
        url: '/api/growth/quests/complete',
        port: 39100,
        cors: {},
        originOk: () => true,
        isExtOrigin: () => false,
        readBody: readJsonBody,
        GROWTH: growth,
        QUOTA2: quota,
        VALIDT: validt,
        WATCH: { status: () => ({}) },
        LEARNING_PATH: { get: () => ({ tasks: [] }) },
        MOBILE: { publishQuota: async () => {} },
        quotaAudit: () => {},
        emitSystemPulse: () => {},
      },
    );
    const bodyNoToken = JSON.parse(resNoToken.out.body);
    assert.equal(bodyNoToken.trustTier, 'self_report');
    assert.equal(bodyNoToken.rewardMin, 0);

    // P2-3: Corrupt old auto snapshot must NOT block valid backup restore and must be preserved with warning
    writeFileSync(path.join(dir, 'profile.json'), JSON.stringify({ hostName: '正常备份' }), 'utf8');
    const exp = exportBackupArchive({ dataDir: dir, includeSecrets: false });
    const backupsRoot = path.join(dir, 'backups');
    const corruptSnap = path.join(backupsRoot, 'pre-restore-1700000000000');
    mkdirSync(corruptSnap, { recursive: true });
    writeFileSync(path.join(corruptSnap, 'snapshot.json'), '{corrupt-json', 'utf8');
    for (let i = 1; i <= 5; i += 1) {
      const okSnap = path.join(backupsRoot, `pre-restore-170000000000${i}`);
      mkdirSync(okSnap, { recursive: true });
      writeFileSync(path.join(okSnap, 'snapshot.json'), JSON.stringify({ schema: 'studyguard-backup-v1', files: {} }), 'utf8');
    }
    const restored = restoreBackupArchive({ dataDir: dir, archive: exp.archive });
    assert.equal(restored.ok, true);
    assert.equal(existsSync(corruptSnap), true);
    assert.ok(Array.isArray(restored.pruneWarnings) && restored.pruneWarnings.length >= 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
