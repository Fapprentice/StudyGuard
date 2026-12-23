import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensureToken } from './agent.mjs';
import { createEvolutionEngine } from './evolution-engine.mjs';
import { createEvalEngine, evaluateOfflinePolicy } from './eval-engine.mjs';
import { createGrowthEngine } from './growth.mjs';
import { transcribeLocalAudio } from './local-ai.mjs';
import { createLocalAiRuntime } from './local-ai-runtime.mjs';
import { buildMdnsAnnouncement, createMdnsAdvertiser } from './mdns-advertiser.mjs';
import { isAllowedLanRequest, handleMobileRoutes } from './routes-mobile.mjs';
import { buildModuleHealthList } from './routes-system.mjs';
import { createProactiveEngine } from './proactive-engine.mjs';
import { suggestPostSessionAction, handleGrowthRoutes } from './routes-growth.mjs';
import { gradeFeynmanOffline } from './causal-insights.mjs';
import { classifyMobilePackage, MOBILE_DEFAULT } from './mobile.mjs';
import { createQuota2 } from './quota2.mjs';
import { createHealthMonitor } from './health-monitor.mjs';
import { createWatchSync } from './watch.mjs';
import { evaluateStudyContext } from './guard-app-classifier.mjs';
import { buildRequest, classifyFast } from './pagebrain.mjs';
import { createProjectStore } from './projects.mjs';
import { computeAdaptiveAdjustment, createLearningPath, learningTaskSnapshot, summarizeSignals, aggregateLocalEvidence } from './learning-path.mjs';
import { computePilotReport } from './pilot-metrics.mjs';
import { fetchSignalSource, parseFeedXml, parseGitHubReleasePayload, validateSignalSource } from './signal-fetcher.mjs';
import { createSecretStore } from './secret-store.mjs';
import { expectedSignature, verifySignedRequest } from '../relay/src/auth.mjs';
import { validateDateRange, validateHealth, validateHealthRange, validateIngest } from '../relay/src/validate.mjs';

import { checkRecord } from './ui-modules/growth-lab-core.mjs';
import { checkPairs } from './ui-modules/growth-lab-pairs.mjs';
import { createAiDispatcher, createJournal, createMeter, privacyFilter } from './ai-router.mjs';
import { createLocalCliAgents, formatMessagesForCli } from './local-cli-agents.mjs';
import { createPendingActionStore } from './copilot-actions.mjs';

const GUARD_ENTRY = fileURLToPath(new URL('./guard.mjs', import.meta.url));

test('local voluntary growth records never silently reinterpret damaged consent or evidence', () => {
  for (const input of [null,{}, { schema: 'older-format' }, { rev: -1, phase: 'transfer' }]) {
    assert.throws(() => checkRecord(input));
    assert.throws(() => checkPairs(input));
  }
});

test('ensureToken preserves malformed credentials and exposes file I/O errors', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-invalid-agent-'));
  const agentPath = path.join(dir, 'agent.json');
  const malformed = '{ invalid json';
  writeFileSync(agentPath, malformed);
  try {
    assert.throws(() => ensureToken(dir), SyntaxError);
    assert.equal(readFileSync(agentPath, 'utf8'), malformed);

    const filePath = path.join(dir, 'not-a-directory');
    writeFileSync(filePath, 'file');
    assert.throws(() => ensureToken(filePath), { code: 'ENOENT' });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('ensureToken adds a distinct persisted lanToken without changing existing agent credentials', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-lan-agent-'));
  const agentPath = path.join(dir, 'agent.json');
  const original = { token: 'agent-secret', profile: 'coach', custom: true };
  writeFileSync(agentPath, JSON.stringify(original));
  try {
    const agent = ensureToken(dir);
    assert.match(agent.lanToken, /^[a-f0-9]{48}$/);
    assert.notEqual(agent.lanToken, agent.token);
    assert.deepEqual(JSON.parse(readFileSync(agentPath, 'utf8')), agent);
    assert.deepEqual({ ...agent, lanToken: undefined }, { ...original, lanToken: undefined });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('decryptString rejects truncated and tampered encrypted values', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-invalid-cipher-'));
  try {
    const store = createSecretStore({ dataDir: dir, useDpapi: false });
    assert.throws(() => store.decryptString('enc:v1:AA=='), /too short/);
    const encrypted = store.encryptString('secret');
    const bytes = Buffer.from(encrypted.slice('enc:v1:'.length), 'base64');
    bytes[bytes.length - 1] ^= 0xff;
    assert.throws(() => store.decryptString(`enc:v1:${bytes.toString('base64')}`), /Failed to decrypt/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('guard startup fails on a data path that is a file instead of masking it as missing config', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-invalid-data-dir-'));
  const filePath = path.join(dir, 'data');
  writeFileSync(filePath, 'not a directory');
  try {
    const child = spawnSync(process.execPath, [GUARD_ENTRY, '--ui', '0'], {
      env: { ...process.env, GUARD_DATA_DIR: filePath },
      encoding: 'utf8',
      timeout: 5000,
      windowsHide: true,
    });
    assert.equal(child.error, undefined);
    assert.notEqual(child.status, 0);
    assert.match(child.stderr, /EEXIST|ENOTDIR/);
    assert.doesNotMatch(child.stderr, /config\.json.*ENOENT/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('fail-fast contract: createSecretStore requires explicit dataDir and must not default silently', () => {
  assert.throws(() => createSecretStore(), { name: 'TypeError' });
  assert.throws(() => createSecretStore({}), { name: 'TypeError' });
});

test('fail-fast contract: expectedSignature must throw when token is missing instead of defaulting to empty secret', () => {
  assert.throws(
    () =>
      expectedSignature({
        token: undefined,
        timestamp: '1700000000',
        nonce: 'nonce-1234',
        deviceId: 'dev-1',
        body: Buffer.from('{}'),
      }),
    { name: 'TypeError' },
  );
});

test('fail-fast contract: validateIngest rejects negative and overflowing durations instead of clamping', () => {
  const negative = validateIngest({
    batchId: 'batch-12345678',
    epoch: '1',
    rows: [
      {
        date: '2026-12-05',
        package: 'com.example.app',
        label: 'App',
        foregroundSec: -5,
        launches: 1,
        lastEventAt: '2026-12-05T10:00:00Z',
      },
    ],
  });
  assert.deepEqual(negative, { ok: false, error: 'bad_row' });

  const overflow = validateIngest({
    batchId: 'batch-12345678',
    epoch: '1',
    rows: [
      {
        date: '2026-12-05',
        package: 'com.example.app',
        label: 'App',
        foregroundSec: 999999,
        launches: 1,
        lastEventAt: '2026-12-05T10:00:00Z',
      },
    ],
  });
  assert.deepEqual(overflow, { ok: false, error: 'bad_row' });

  const emptyRows = validateIngest({
    batchId: 'batch-12345678',
    epoch: '1',
    rows: [],
  });
  assert.deepEqual(emptyRows, { ok: false, error: 'bad_rows' });
});

test('fail-fast contract: validateDateRange and validateHealthRange reject reversed or malformed ranges instead of auto-swapping', () => {
  assert.equal(validateDateRange('2026-12-10', '2026-12-05'), false);
  assert.equal(validateDateRange('2026-1-5', '2026-12-05'), false);
  assert.equal(validateHealthRange('2026-12-05T12:00:00Z', '2026-12-05T10:00:00Z'), false);
  assert.equal(validateHealthRange('not-a-date', '2026-12-05T10:00:00Z'), false);
});

test('fail-fast contract: validateHealth rejects non-object metrics and invalid capturedAt', () => {
  assert.deepEqual(
    validateHealth({
      batchId: 'health-12345678',
      capturedAt: 'invalid-ts',
      metrics: { hr: 70 },
    }),
    { ok: false, error: 'bad_captured_at' },
  );
  assert.deepEqual(
    validateHealth({
      batchId: 'health-12345678',
      capturedAt: '2026-12-05T10:00:00Z',
      metrics: [],
    }),
    { ok: false, error: 'bad_metrics' },
  );
});

test('fail-fast contract: verifySignedRequest rejects missing token or headers without silent fallback', () => {
  const noToken = verifySignedRequest({
    req: { headers: {} },
    body: Buffer.alloc(0),
    token: '',
    deviceId: 'dev-1',
  });
  assert.equal(noToken.ok, false);
  assert.equal(noToken.code, 'unauthorized');

  const missingHeaders = verifySignedRequest({
    req: { headers: { authorization: 'Bearer secret-token' } },
    body: Buffer.alloc(0),
    token: 'secret-token',
    deviceId: 'dev-1',
  });
  assert.equal(missingHeaders.ok, false);
  assert.equal(missingHeaders.code, 'bad_request');
});

test('fail-fast contract: growth rejects invalid persisted trial-match state', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-growth-trial-match-failfast-'));
  try {
    const growth = createGrowthEngine({ dataDir: dir });
    growth.loadQuests();
    writeFileSync(path.join(dir, 'quests.json'), JSON.stringify({ version: 1, trialMatches: { id: 'not-an-array' } }));
    assert.throws(() => growth.loadQuests(), { code: 'INVALID_TRIAL_MATCHES' });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('fail-fast contract: learning-path adaptive helpers, outcome contracts, and rollback reject invalid inputs', () => {
  assert.throws(() => computeAdaptiveAdjustment(null), { name: 'TypeError' });
  assert.throws(() => computeAdaptiveAdjustment({}), { name: 'TypeError' });
  assert.throws(() => summarizeSignals('not-an-array'), { name: 'TypeError' });

  const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-lp-failfast-'));
  try {
    const store = createLearningPath(dir);
    assert.throws(() => store.rollbackDirection(), /no previous direction/);

    store.saveProfile({ interests: ['编程'], experience: '基础', goal: '做项目', weeklyHours: '5', constraints: '晚间', region: '中国' });
    const analyzed = store.saveCandidates([
      { title: '方向 A', rationale: ['理由'], risks: [], firstProjects: ['项目 A'], confidence: 'medium' },
      { title: '方向 B', rationale: ['理由'], risks: [], firstProjects: ['项目 B'], confidence: 'low' },
    ], {}, { profile: store.get().profile, signalIds: [] });
    store.chooseDirection(analyzed.candidates[0].id);
    const snap = learningTaskSnapshot(store.get());
    assert.throws(
      () => store.prepareTasks([{ title: '坏提示级别', deliverable: '报告', minutes: 20, promptLevel: 'magic' }], snap),
      { name: 'TypeError' },
    );
    const planned = store.setTasks([{ title: '任务 1', deliverable: '报告', minutes: 20 }], snap);
    const taskId = planned.tasks[0].id;
    assert.throws(() => store.recordOutcome({ taskId, result: 'completed', actualMinutes: 0 }), { name: 'RangeError' });
    assert.throws(() => store.recordOutcome({ taskId, result: 'completed', assistMode: 'telepathy' }), { name: 'TypeError' });
    assert.throws(() => store.recordOutcome({ taskId, result: 'completed', masteryState: 'godlike' }), { name: 'TypeError' });
    assert.throws(() => store.recordOutcome({ taskId, result: 'skipped', masteryState: 'independent_pass' }), { name: 'RangeError' });
    assert.throws(
      () => store.addSignal({ title: '无效替代', url: 'https://example.com/s', status: 'effective', supersedesSignalId: 'missing-id' }),
      /superseded signal not found/,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('fail-fast contract: pilot-metrics, local evidence, comparisons, and signal-fetcher reject invalid inputs', async () => {
  assert.throws(() => computePilotReport({ growthDashboard: null, learningState: {} }), { name: 'TypeError' });
  assert.throws(() => computePilotReport({ growthDashboard: {}, learningState: [] }), { name: 'TypeError' });
  assert.throws(() => computePilotReport({ growthDashboard: {}, learningState: {}, evolutionStatus: 'bad' }), { name: 'TypeError' });
  assert.throws(() => computePilotReport({ growthDashboard: {}, learningState: {}, now: 'not-a-date' }), { name: 'TypeError' });

  assert.throws(() => aggregateLocalEvidence({ artifacts: 'bad' }), { name: 'TypeError' });
  assert.throws(() => aggregateLocalEvidence({ allowedSources: { obsidian: 'yes', artifacts: true, git: true } }), { name: 'TypeError' });

  assert.throws(() => validateSignalSource({ kind: 'ftp', label: 'bad', url: 'https://example.com/feed.xml' }), { name: 'TypeError' });
  assert.throws(() => validateSignalSource({ kind: 'https_feed', label: 'local', url: 'https://127.0.0.1/feed.xml' }), { name: 'TypeError' });
  assert.throws(() => validateSignalSource({ kind: 'https_feed', label: 'private', url: 'https://192.168.1.1/feed.xml' }), { name: 'TypeError' });
  assert.throws(() => validateSignalSource({ kind: 'https_feed', label: 'http', url: 'http://example.com/feed.xml' }), { name: 'TypeError' });
  assert.throws(() => validateSignalSource({ kind: 'github_release', label: 'bad-host', url: 'https://example.com/owner/repo' }), { name: 'TypeError' });
  assert.throws(() => validateSignalSource({ kind: 'https_feed', label: 'bad-cadence', url: 'https://example.com/feed.xml', cadenceDays: 0 }), { name: 'RangeError' });
  assert.throws(() => parseGitHubReleasePayload('bad', { label: 'x' }), { name: 'TypeError' });
  assert.throws(() => parseFeedXml('<rss></rss>', { label: 'x' }), { name: 'SyntaxError' });
  await assert.rejects(
    () => fetchSignalSource({ kind: 'https_feed', label: 'x', url: 'https://example.com/feed.xml' }, { fetchImpl: 'not-fn' }),
    { name: 'TypeError' },
  );

  const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-lp-v4-failfast-'));
  try {
    const store = createLearningPath(dir);
    assert.throws(() => store.setEvidenceSources({ unknownSource: true }), { name: 'TypeError' });
    assert.throws(() => store.setEvidenceSources({ obsidian: 'true' }), { name: 'TypeError' });
    assert.throws(() => store.syncLocalEvidence('not-array'), { name: 'TypeError' });
    assert.throws(() => store.startComparison({ candidateAId: 'a', candidateBId: 'a', taskA: 't1', taskB: 't2', minutes: 20 }), { name: 'RangeError' });
    assert.throws(() => store.startComparison({ candidateAId: 'a', candidateBId: 'b', taskA: 't1', taskB: 't2', minutes: 10 }), { name: 'RangeError' });
    assert.throws(() => store.recordComparisonResult('missing', { slot: 'C', completed: true, actualMinutes: 20, wantContinue: true, canExplain: true }), { name: 'TypeError' });
    assert.throws(() => store.removeSignalSource('missing-id'), /signal source not found/);
    assert.throws(() => store.recordSignalSourceCheck('missing-id', { ok: true }), /signal source not found/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('fail-fast contract: offline ASR, intervention fatigue, and Doubly Robust OPE reject invalid inputs', async () => {
  await assert.rejects(() => transcribeLocalAudio(null, { audioBase64: 'YWJj' }), { name: 'TypeError' });
  await assert.rejects(() => transcribeLocalAudio({ baseUrl: '' }, { audioBase64: 'YWJj' }), /未配置/);
  await assert.rejects(() => transcribeLocalAudio({ baseUrl: 'http://127.0.0.1:8000/v1' }, { audioBase64: '' }), { name: 'TypeError' });

  assert.throws(() => evaluateOfflinePolicy('not-array', () => 0.5), { name: 'TypeError' });
  assert.throws(() => evaluateOfflinePolicy([], 'not-fn'), { name: 'TypeError' });
  assert.throws(() => evaluateOfflinePolicy([], () => 0.5, { minSamples: 0 }), { name: 'RangeError' });
  assert.throws(() => evaluateOfflinePolicy([{ propensity: 0, reward: 1 }], () => 0.5), { name: 'RangeError' });
  assert.throws(() => evaluateOfflinePolicy([{ propensity: 1.2, reward: 1 }], () => 0.5), { name: 'RangeError' });
  assert.throws(() => evaluateOfflinePolicy([{ propensity: 0.5, reward: 'bad' }], () => 0.5), { name: 'TypeError' });
  assert.throws(() => evaluateOfflinePolicy([{ propensity: 0.5, reward: 1 }], () => 1.5), { name: 'RangeError' });

  const ope = evaluateOfflinePolicy(
    [
      { contextKey: 'steady_evening', armId: 'icebreaker_2m', propensity: 0.75, reward: 1 },
      { contextKey: 'steady_evening', armId: 'icebreaker_2m', propensity: 0.75, reward: 1 },
      { contextKey: 'steady_evening', armId: 'silent_observe', propensity: 0.25, reward: 0 },
      { contextKey: 'steady_evening', armId: 'silent_observe', propensity: 0.25, reward: 0 },
    ],
    (ep) => (ep.armId === 'icebreaker_2m' ? 0.9 : 0.1),
  );
  assert.equal(ope.ok, true);
  assert.equal(ope.status, 'sufficient');
  assert.ok(ope.drEstimate > ope.loggedMeanReward);
  assert.ok(ope.effectiveSampleSize > 0);

  const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-evo-fatigue-'));
  try {
    const evo = createEvolutionEngine({ dataDir: dir, getStudySecAt: () => 0, rng: () => 0.8 });
    assert.throws(() => evo.computeInterventionFatigue({ windowMs: 0 }), { name: 'RangeError' });
    const baseMs = new Date(2026, 0, 5, 12).getTime();
    for (let i = 0; i < 5; i += 1) {
      const t = baseMs + i * 15 * 60_000;
      const picked = evo.selectAction({ vitalState: 'steady', hour: 20, nowMs: t, recordEpisode: true });
      evo.recordDelivery({ episodeId: picked.episodeId, delivered: true, reason: 'dispatch_accepted', nowMs: t });
      evo.settlePendingEpisodes(t + 11 * 60_000);
      evo.recordExperience({ episodeId: picked.episodeId, response: 'declined_reminder', nowMs: t + 11 * 60_000 });
    }
    const fatigue = evo.computeInterventionFatigue({ nowMs: baseMs + 90 * 60_000 });
    assert.equal(fatigue.level, 'high');
    assert.equal(fatigue.controlProb, 0.7);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('fail-fast contract: local AI runtime controller validates config, probes status, and manages start/stop', async () => {
  assert.throws(() => createLocalAiRuntime({ dataDir: '' }), { name: 'TypeError' });

  const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-local-ai-rt-'));
  try {
    let killedPid = null;
    let fakeOnline = false;
    const rt = createLocalAiRuntime({
      dataDir: dir,
      platform: 'linux',
      fetchFn: async () => {
        if (!fakeOnline) throw new Error('ECONNREFUSED');
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ data: [{ id: 'qwen3-4b' }] }),
        };
      },
      spawnFn: (_exe, _args) => {
        fakeOnline = true;
        return {
          pid: 43210,
          exitCode: null,
          killed: false,
          on() {},
          unref() {},
          kill() {
            killedPid = 43210;
            fakeOnline = false;
          },
        };
      },
    });

    assert.throws(() => rt.saveRuntimeConfig({ executable: '' }), { name: 'TypeError' });
    await assert.rejects(() => rt.start({ baseUrl: 'http://127.0.0.1:8080/v1', model: 'qwen3-4b' }), /未配置本地 AI 启动命令/);

    const saved = rt.saveRuntimeConfig({ executable: 'llama-server', args: '-m qwen.gguf --port 8080' });
    assert.equal(saved.ok, true);
    assert.deepEqual(saved.config.args, ['-m', 'qwen.gguf', '--port', '8080']);

    const started = await rt.start({ baseUrl: 'http://127.0.0.1:8080/v1', model: 'qwen3-4b' });
    assert.equal(started.ok, true);
    assert.equal(started.pid, 43210);
    assert.equal(started.status.reachable, true);
    assert.deepEqual(started.status.loadedModels, ['qwen3-4b']);

    const stopped = await rt.stop({ baseUrl: 'http://127.0.0.1:8080/v1', model: 'qwen3-4b' });
    assert.equal(stopped.ok, true);
    assert.equal(killedPid, 43210);
    assert.equal(stopped.status.running, false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('fail-fast contract: mDNS advertiser validates inputs and LAN allowlist authorizes mobile 5.0 routes', () => {
  assert.throws(() => buildMdnsAnnouncement({ ipv4: 'not-an-ip', port: 39100 }), { name: 'TypeError' });
  assert.throws(() => buildMdnsAnnouncement({ ipv4: '192.168.1.10', port: 0 }), { name: 'RangeError' });
  assert.throws(() => createMdnsAdvertiser({ port: 39100, getIpv4: null }), { name: 'TypeError' });

  const pkt = buildMdnsAnnouncement({ instanceName: 'StudyGuard-Test', ipv4: '100.64.1.8', port: 39100 });
  assert.ok(Buffer.isBuffer(pkt) && pkt.length > 40);
  assert.ok(pkt.includes(Buffer.from('_studyguard', 'utf8')));

  const authReq = { url: '/api/ai/mobile-voice-note', headers: { host: '100.64.1.8:39100', authorization: 'Bearer lan-secret' } };
  const tokenOk = (req, tok) => req.headers.authorization === `Bearer ${tok}`;
  assert.equal(isAllowedLanRequest({ url: '/api/ai/mobile-voice-note', method: 'POST', req: authReq, lanToken: 'lan-secret', tokenOk }), true);
  assert.equal(isAllowedLanRequest({ url: '/api/mobile/health-sync', method: 'POST', req: authReq, lanToken: 'lan-secret', tokenOk }), true);
  assert.equal(isAllowedLanRequest({ url: '/api/evolution/experience', method: 'POST', req: authReq, lanToken: 'lan-secret', tokenOk }), true);
  assert.equal(isAllowedLanRequest({ url: '/api/ai/mobile-voice-note', method: 'POST', req: authReq, lanToken: 'wrong', tokenOk }), false);
});

test('fail-fast contract: mobile LAN sync enforces per-app billing, idempotency, epoch guard, and rejects invalid rows', async () => {
  assert.throws(() => classifyMobilePackage(''), /non-empty/);
  assert.deepEqual(classifyMobilePackage('com.duolingo', MOBILE_DEFAULT), { category: 'study', mult: 0 });
  assert.deepEqual(classifyMobilePackage('com.ss.android.ugc.aweme', MOBILE_DEFAULT), { category: 'video', mult: 2 });
  assert.deepEqual(classifyMobilePackage('com.tencent.tmgp.sgame', MOBILE_DEFAULT), { category: 'game', mult: 3 });

  const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-lan-sync-ff-'));
  try {
    const QUOTA2 = createQuota2({ file: path.join(dir, 'monthly.json'), cfg: { quota2: { monthlyMinutes: 60 } } });
    const HEALTH = createHealthMonitor();
    const GROWTH = { loadQuests: () => ({ contracts: [] }) };
    const AGENT = { lanToken: 'lan-secret' };

    const callLanSync = async (body) => {
      let status = 0;
      let raw = '';
      const res = {
        writeHead(s) { status = s; },
        end(chunk) { raw = String(chunk || ''); },
      };
      await handleMobileRoutes(
        { method: 'POST', url: '/api/mobile/lan-sync', headers: { authorization: 'Bearer lan-secret', host: '127.0.0.1:39100' } },
        res,
        {
          url: '/api/mobile/lan-sync',
          port: 39100,
          cors: {},
          originOk: () => false,
          tokenOk: (req, tok) => req.headers.authorization === `Bearer ${tok}`,
          readBody: async () => body,
          detectBestLanIp: () => '192.168.1.5',
          AGENT,
          HEALTH,
          GROWTH,
          QUOTA2,
          WATCH: null,
          AI_AUTOPILOT: null,
          EVOLUTION: null,
          dataDir: dir,
          projectRoot: dir,
        },
      );
      return { status, json: JSON.parse(raw) };
    };

    // 非法输入必须 400 拒绝，禁止静默裁剪或兜底
    assert.equal((await callLanSync({ batchId: '', rows: [] })).status, 400);
    assert.equal((await callLanSync({ batchId: 'b1', rows: 'bad' })).status, 400);
    assert.equal((await callLanSync({ batchId: 'b1', epoch: 0, rows: [] })).status, 400);
    assert.equal((await callLanSync({ batchId: 'b1', rows: [{ pkg: '', deltaSec: 10 }] })).status, 400);
    assert.equal((await callLanSync({ batchId: 'b1', rows: [{ pkg: 'com.ss.android.ugc.aweme', deltaSec: -5 }] })).status, 400);
    assert.equal((await callLanSync({ batchId: 'b1', rows: [{ pkg: 'com.ss.android.ugc.aweme', deltaSec: 9999 }] })).status, 400);
    assert.equal((await callLanSync({ batchId: 'b1', rows: [{ pkg: 'com.ss.android.ugc.aweme', deltaSec: 12.5 }] })).status, 400);

    // 同一周期内学习软件 12 秒（0x）+ 抖音 3 秒（2x）= 仅扣 6 秒，不再串账到前台娱乐 App
    const r1 = await callLanSync({
      deviceId: 'phone-1',
      batchId: 'batch-per-app-1',
      epoch: 1,
      rows: [
        { pkg: 'com.duolingo', deltaSec: 12 },
        { pkg: 'com.ss.android.ugc.aweme', deltaSec: 3 },
      ],
    });
    assert.equal(r1.status, 200);
    assert.equal(r1.json.chargedSec, 6);
    assert.equal(QUOTA2.summary().usedMobileSec, 6);

    // 相同 batchId 重试幂等，不重复扣费
    const rDup = await callLanSync({
      deviceId: 'phone-1',
      batchId: 'batch-per-app-1',
      epoch: 1,
      rows: [
        { pkg: 'com.duolingo', deltaSec: 12 },
        { pkg: 'com.ss.android.ugc.aweme', deltaSec: 3 },
      ],
    });
    assert.equal(rDup.status, 200);
    assert.equal(rDup.json.chargedSec, 0);
    assert.equal(rDup.json.duplicateRows, 1);
    assert.equal(QUOTA2.summary().usedMobileSec, 6);

    // 重置额度递增 epoch 后，旧代次批次被拒绝且不污染新账本
    QUOTA2.resetPool({ monthlyMinutes: 60 });
    assert.equal(QUOTA2.summary().epoch, 2);
    const rStale = await callLanSync({
      deviceId: 'phone-1',
      batchId: 'batch-old-epoch',
      epoch: 1,
      rows: [{ pkg: 'com.ss.android.ugc.aweme', deltaSec: 60 }],
    });
    assert.equal(rStale.status, 200);
    assert.equal(rStale.json.staleEpoch, true);
    assert.equal(rStale.json.currentEpoch, 2);
    assert.equal(rStale.json.chargedSec, 0);
    assert.equal(QUOTA2.summary().usedMobileSec, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('fail-fast contract: mobile 5.1 study-pack, FSRS/Feynman study-review, and cross-device task-handoff', async () => {
  const tokenOk = (req, tok) => req.headers.authorization === `Bearer ${tok}`;
  const authReq = { url: '/api/mobile/study-pack', headers: { host: '192.168.1.5:39100', authorization: 'Bearer lan-secret' } };
  assert.equal(isAllowedLanRequest({ url: '/api/mobile/study-pack', method: 'GET', req: authReq, lanToken: 'lan-secret', tokenOk }), true);
  assert.equal(isAllowedLanRequest({ url: '/api/mobile/study-review', method: 'POST', req: authReq, lanToken: 'lan-secret', tokenOk }), true);
  assert.equal(isAllowedLanRequest({ url: '/api/mobile/task-handoff', method: 'POST', req: authReq, lanToken: 'lan-secret', tokenOk }), true);
  assert.equal(isAllowedLanRequest({ url: '/api/mobile/study-pack', method: 'GET', req: authReq, lanToken: 'wrong', tokenOk }), false);

  const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-mobile-study-51-'));
  try {
    const QUOTA2 = createQuota2({ file: path.join(dir, 'monthly.json'), cfg: { quota2: { monthlyMinutes: 60 } } });
    const HEALTH = createHealthMonitor();
    const GROWTH = createGrowthEngine({ dataDir: dir });
    const PROJECTS = createProjectStore({ dataDir: dir });
    const proj = PROJECTS.createProject({
      title: '数据库索引实验',
      milestones: [{ title: '理解 B+Tree 叶子节点结构' }, { title: '压测联合索引覆盖扫描' }],
    });
    assert.equal(proj.ok, true);

    const a1 = GROWTH.upsertExternalArtifact({
      obsidianRelPath: 'notes/btree.md',
      title: 'B+Tree 索引原理',
      note: 'B+Tree 通过多叉平衡树降低磁盘 I/O 次数，叶子节点有序链表支持高效范围查询。',
      source: 'obsidian',
    });
    const a2 = GROWTH.upsertExternalArtifact({
      obsidianRelPath: 'notes/mvcc.md',
      title: 'MVCC 快照读机制',
      note: 'MVCC 通过隐藏事务 ID 与 ReadView 版本链实现读写无锁并发隔离。',
      source: 'obsidian',
    });
    assert.equal(a1.ok, true);
    assert.equal(a2.ok, true);

    const callRoute = async (method, url, body = null) => {
      let status = 0;
      let raw = '';
      const res = {
        writeHead(s) { status = s; },
        end(chunk) { raw = String(chunk || ''); },
      };
      await handleMobileRoutes(
        { method, url, headers: { authorization: 'Bearer lan-secret', host: '127.0.0.1:39100' } },
        res,
        {
          url,
          port: 39100,
          cors: {},
          originOk: () => false,
          tokenOk,
          readBody: async () => body,
          detectBestLanIp: () => '192.168.1.5',
          AGENT: { lanToken: 'lan-secret' },
          HEALTH,
          GROWTH,
          QUOTA2,
          PROJECTS,
          WATCH: null,
          AI_AUTOPILOT: null,
          EVOLUTION: null,
          dataDir: dir,
          projectRoot: dir,
        },
      );
      return { status, json: JSON.parse(raw) };
    };

    // 1) 获取学习包 + 跨端活跃项目上下文
    const pack = await callRoute('GET', '/api/mobile/study-pack');
    assert.equal(pack.status, 200);
    assert.equal(pack.json.ok, true);
    assert.equal(pack.json.dueCards.length, 2);
    assert.equal(pack.json.activeTask.projectId, proj.project.id);
    assert.equal(pack.json.activeTask.title, '数据库索引实验');

    // 2) 非法 study-review 输入必须 400/404 拒绝
    assert.equal((await callRoute('POST', '/api/mobile/study-review', { artifactId: '', rating: 3 })).status, 400);
    assert.equal((await callRoute('POST', '/api/mobile/study-review', { artifactId: a1.artifact.id, mode: 'bad', rating: 3 })).status, 400);
    assert.equal((await callRoute('POST', '/api/mobile/study-review', { artifactId: a1.artifact.id, mode: 'fsrs', rating: 5 })).status, 400);
    assert.equal((await callRoute('POST', '/api/mobile/study-review', { artifactId: a1.artifact.id, mode: 'feynman', answer: '短' })).status, 400);
    assert.equal((await callRoute('POST', '/api/mobile/study-review', { artifactId: 'missing-id', mode: 'fsrs', rating: 3 })).status, 404);

    // 3) 同一天可连续复习多张卡片 + reviewId 幂等
    const rev1 = await callRoute('POST', '/api/mobile/study-review', {
      reviewId: 'rev-card-1',
      artifactId: a1.artifact.id,
      mode: 'fsrs',
      rating: 4,
    });
    assert.equal(rev1.status, 200);
    assert.equal(rev1.json.ok, true);
    assert.equal(rev1.json.duplicate, false);
    assert.ok(rev1.json.recall.stabilityDays > 2);

    const rev1Dup = await callRoute('POST', '/api/mobile/study-review', {
      reviewId: 'rev-card-1',
      artifactId: a1.artifact.id,
      mode: 'fsrs',
      rating: 4,
    });
    assert.equal(rev1Dup.status, 200);
    assert.equal(rev1Dup.json.duplicate, true);

    const rev2 = await callRoute('POST', '/api/mobile/study-review', {
      reviewId: 'rev-card-2',
      artifactId: a2.artifact.id,
      mode: 'feynman',
      answer: 'MVCC 通过隐藏事务 ID 和 ReadView 版本链实现读写并发隔离，不需要加锁阻塞。',
    });
    assert.equal(rev2.status, 200);
    assert.equal(rev2.json.ok, true);
    assert.equal(rev2.json.mode, 'feynman');
    assert.ok(rev2.json.grade && typeof rev2.json.grade.score === 'number');

    // 4) 跨端任务接续：非法输入 400，合法卡点回写电脑当前项目；sync_focus 严格校验时长并通知桌面
    assert.equal((await callRoute('POST', '/api/mobile/task-handoff', { action: 'unknown', text: 'x' })).status, 400);
    assert.equal((await callRoute('POST', '/api/mobile/task-handoff', { action: 'report_blocker', text: '   ' })).status, 400);
    assert.equal((await callRoute('POST', '/api/mobile/task-handoff', { action: 'sync_focus', text: '随身专注', durationMin: 0 })).status, 400);
    assert.equal((await callRoute('POST', '/api/mobile/task-handoff', { action: 'sync_focus', text: '随身专注', durationMin: 121 })).status, 400);
    assert.equal((await callRoute('POST', '/api/mobile/task-handoff', { action: 'sync_focus', text: '随身专注', durationMin: 12.5 })).status, 400);
    const syncedFocus = await callRoute('POST', '/api/mobile/task-handoff', { action: 'sync_focus', text: '随身专注', durationMin: 15 });
    assert.equal(syncedFocus.status, 200);
    assert.equal(syncedFocus.json.durationMin, 15);
    const unrelated = await callRoute('POST', '/api/mobile/task-handoff', {
      action: 'report_blocker', projectId: '', text: '独立主线卡点',
    });
    assert.equal(unrelated.json.updatedProject, false);
    const handoff = await callRoute('POST', '/api/mobile/task-handoff', {
      action: 'report_blocker',
      text: '路上想到问题：联合索引最左前缀遇到范围查询会截断吗？',
    });
    assert.equal(handoff.status, 200);
    assert.equal(handoff.json.updatedProject, true);
    assert.match(PROJECTS.getActiveResumeContext().currentBlocker, /联合索引最左前缀/);

    // 4.5) 自动结算后智能下一步建议：高疲劳/压力优先休息 > 到期复习 > 下一任务 > 放松，非法输入必须抛错
    assert.equal(suggestPostSessionAction({ continuousFocusMin: 80, dueReviewCount: 3, nextTaskTitle: '写代码' }).action, 'rest');
    assert.equal(suggestPostSessionAction({ vitalState: { level: 'high_stress' }, dueReviewCount: 3 }).action, 'rest');
    assert.equal(suggestPostSessionAction({ continuousFocusMin: 25, dueReviewCount: 2, nextTaskTitle: '写代码' }).action, 'review');
    assert.equal(suggestPostSessionAction({ continuousFocusMin: 25, dueReviewCount: 0, nextTaskTitle: '写代码' }).action, 'next_task');
    assert.equal(suggestPostSessionAction({ continuousFocusMin: 25, dueReviewCount: 0, nextTaskTitle: '' }).action, 'idle');
    assert.throws(() => suggestPostSessionAction({ continuousFocusMin: -1 }), TypeError);
    assert.throws(() => suggestPostSessionAction({ dueReviewCount: 1.5 }), TypeError);

    // 5) 5.2 情境感知 JITAI 策略：睡眠不足触发 gentleOverride，silent_observe 关闭主动干预，携带双用途包名列表
    const callPolicy = async ({ sleepHours, pick, missing = false }) => {
      const calls = [];
      let status = 0;
      let raw = '';
      const res = {
        writeHead(s) { status = s; },
        end(chunk) { raw = String(chunk || ''); },
      };
      await handleMobileRoutes(
        { method: 'GET', url: '/api/mobile/jitai-policy', headers: { authorization: 'Bearer lan-secret', host: '127.0.0.1:39100' } },
        res,
        {
          url: '/api/mobile/jitai-policy',
          port: 39100,
          cors: {},
          originOk: () => false,
          tokenOk,
          readBody: async () => null,
          detectBestLanIp: () => '192.168.1.5',
          AGENT: { lanToken: 'lan-secret' },
          HEALTH,
          GROWTH,
          QUOTA2,
          PROJECTS,
          WATCH: { status: () => ({ hostVitalState: { state: 'low_recovery' }, latest: { sleepHours } }) },
          AI_AUTOPILOT: null,
          EVOLUTION: missing ? null : { selectAction: args => {
            calls.push(args);
            if (pick instanceof Error) throw pick;
            return pick;
          } },
          dataDir: dir,
          projectRoot: dir,
        },
      );
      assert.deepEqual(calls, missing ? [] : [{ vitalState: 'low_recovery', recordEpisode: false }]);
      return { status, json: JSON.parse(raw) };
    };

    const arm = id => ({ ok: true, selected: { id }, isControl: id === 'silent_observe', gentleOverride: false });
    const polSilent = await callPolicy({ sleepHours: 5.2, pick: arm('silent_observe') });
    assert.equal(polSilent.json.recommendedIntervention, 'silent_observe');
    assert.equal(polSilent.status, 200);
    assert.equal(polSilent.json.sleepHours, 5.2);
    assert.equal(polSilent.json.gentleOverride, true);
    assert.equal(polSilent.json.interventionAllowed, false);
    assert.ok(polSilent.json.dualUsePackages.includes('tv.danmaku.bili'));

    for (const id of ['icebreaker_2m', 'breath_60s', 'contract_nudge', 'feynman_unlock']) {
      const polActive = await callPolicy({ sleepHours: 7.5, pick: arm(id) });
      assert.equal(polActive.status, 200);
      assert.equal(polActive.json.gentleOverride, false);
      assert.equal(polActive.json.recommendedIntervention, id);
      assert.equal(polActive.json.interventionAllowed, true);
    }
    const active = arm('icebreaker_2m');
    for (const pick of [null, undefined, {}, new Error('unavailable'), arm('unknown'), arm(''),
      { ...active, ok: false }, { ...active, selected: null }, { ...active, selected: 'icebreaker_2m' },
      { ...active, isControl: true }, { ...active, isControl: undefined },
      { ...active, selected: { id: 'silent_observe' } }]) {
      const denied = await callPolicy({ sleepHours: 7.5, pick });
      assert.equal(denied.status, 200);
      assert.equal(denied.json.recommendedIntervention, 'silent_observe');
      assert.equal(denied.json.interventionAllowed, false);
      assert.deepEqual(denied.json.dualUsePackages, polSilent.json.dualUsePackages);
    }
    assert.equal((await callPolicy({ sleepHours: 7.5, missing: true })).json.interventionAllowed, false);

    // 6) 5.4 生理节奏与主观疲劳校正：非法疲劳值 400 拒绝，低睡眠返回轻量建议且不扣额度
    const badHealth = await callRoute('POST', '/api/mobile/health-sync', { subjectiveFatigue: 9 });
    assert.equal(badHealth.status, 400);
    const okHealth = await callRoute('POST', '/api/mobile/health-sync', {
      sleepHours: 5.5,
      heartRate: 68,
      subjectiveFatigue: 4,
    });
    assert.equal(okHealth.status, 200);
    assert.equal(okHealth.json.recommendation.intensity, 'light');
    assert.equal(okHealth.json.recommendation.recommendedFocusMin, 20);
    assert.equal(QUOTA2.summary().usedMobileSec, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('candidate OPE isolates v3 group assignments without altering historical episodes', (t) => {
  const dataDir = mkdtempSync(path.join(os.tmpdir(), 'sg-ope-v2-'));
  t.after(() => rmSync(dataDir, { recursive: true, force: true }));
  const active = {
    contextKey: 'steady_morning', armId: 'icebreaker_2m', isControl: false,
    mrtForcedControl: false, propensity: 0.75, rewardVersion: 3, reward: 1, gainedSec: 180,
  };
  const silent = { ...active, armId: 'silent_observe', isControl: true, mrtForcedControl: true, propensity: 0.25, reward: 0, gainedSec: 0 };
  const rows = [
    { ...active, rewardVersion: undefined }, { ...silent, rewardVersion: 1 },
    { ...active, rewardVersion: 2 }, { ...silent, propensity: 0.01 },
    { ...active, propensity: null }, { ...active, reward: 2 }, { ...active, isControl: true },
    active, silent,
  ];
  const source = structuredClone(rows);
  const engine = createEvalEngine({ dataDir, EVOLUTION: { getSettledEpisodes: () => rows } });
  const options = { policyScope: 'assignment_group' };
  const legacy = engine.evaluateCandidatePolicy(() => assert.fail('no logged action propensity'));
  assert.equal(legacy.status, 'insufficient_data');
  assert.equal(legacy.reason, 'action_propensities_unavailable');
  assert.equal(legacy.estimatedLift, null);
  const seen = [];
  const insufficient = engine.evaluateCandidatePolicy((ep) => {
    seen.push([ep.armId, ep.propensity]);
    return ep.propensity;
  }, options);
  assert.deepEqual(seen, [['active_intervention', 0.75], ['silent_observe', 0.25]]);
  assert.deepEqual(rows, source);
  assert.equal(insufficient.status, 'insufficient_data');
  assert.equal(insufficient.reason, 'too_few_eligible_samples');
  assert.equal(insufficient.excludedCount, 7);
  assert.equal(insufficient.estimatedLift, null);
  rows.push({ ...active, armId: 'breath_60s' });
  const report = engine.evaluateCandidatePolicy((ep) => ep.propensity, options);
  assert.equal(report.status, 'sufficient');
  assert.equal(report.sampleCount, 3);
  assert.equal(report.rewardVersion, 3);
  assert.equal(report.propensityScope, 'assignment_group');
  assert.equal(report.snipsEstimate, 0.667);
  assert.equal(engine.evaluateCandidatePolicy(() => 0, options).reason, 'no_target_support');
  rows.splice(8, 1, active);
  const unilateral = engine.evaluateCandidatePolicy(() => 0.5, options);
  assert.equal(unilateral.reason, 'missing_assignment_group');
  assert.equal(unilateral.drEstimate, null);
});

test('finite-action DR integrates target probabilities once per action and rejects unsupported direct terms', () => {
  const rows = [1, 1, 0, 0].map((reward) => ({
    contextKey: 'steady', armId: reward ? 'active' : 'silent', propensity: 0.5, reward,
  }));
  const run = (p) => evaluateOfflinePolicy(rows, (ep) => ep.armId === 'active' ? p : 1 - p);
  const active = run(1);
  assert.equal(active.ipsEstimate, 1);
  assert.equal(active.snipsEstimate, 1);
  assert.equal(active.drEstimate, 1);
  assert.equal(active.estimatedLift, 0.5);
  assert.equal(run(0.7).drEstimate, 0.7);
  assert.equal(run(0).drEstimate, 0);
  const missing = evaluateOfflinePolicy(rows.slice(0, 2), () => 0.5, { minSamples: 2 });
  assert.equal(missing.drUnavailableReason, 'unsupported_target_distribution');
  assert.equal(missing.drEstimate, null);
  assert.equal(missing.estimatedLift, null);
  const unstable = evaluateOfflinePolicy(rows, (ep) => ep === rows[1] ? 0.25 : 0.5);
  assert.equal(unstable.drUnavailableReason, 'inconsistent_target_policy');
  assert.equal(unstable.drEstimate, null);
});

test('P0 study detection: recognizes active Growth focus session, foreground study apps, and rejects invalid inputs', () => {
  assert.throws(() => evaluateStudyContext({ rows: 'bad' }), TypeError);
  assert.throws(() => evaluateStudyContext({ chargeable: null }), TypeError);
  assert.throws(() => evaluateStudyContext({ nowMs: NaN }), TypeError);

  const nowMs = Date.parse('2026-12-19T12:20:00Z');
  // 1. Active Growth focus session counts as focusStudy & pageActive even without browser or physical sensor
  const activeFocus = evaluateStudyContext({
    rows: [{ pid: 1, name: 'explorer', fg: true }],
    chargeable: [],
    page: null,
    activeSession: { sessionId: 'sess_1', questId: 'main_1', endAt: '2026-12-19T12:45:00Z' },
    nowMs,
  });
  assert.equal(activeFocus.focusStudy, true);
  assert.equal(activeFocus.learning, true);
  assert.equal(activeFocus.pageActive, true);
  assert.equal(activeFocus.source, 'focus_session');

  // 2. Foreground desktop study app (VS Code / Obsidian / PDF) counts as study without requiring browser study page
  const vscode = evaluateStudyContext({
    rows: [{ pid: 2, name: 'Code.exe', fg: true }, { pid: 3, name: 'msedge', fg: false }],
    chargeable: [],
    page: null,
    nowMs,
  });
  assert.equal(vscode.onStudyApp, true);
  assert.equal(vscode.learning, true);
  assert.equal(vscode.pageActive, true);

  // 3. Plain utility app (explorer) without active session does NOT falsely count as study
  const idleUtil = evaluateStudyContext({
    rows: [{ pid: 1, name: 'explorer', fg: true }],
    chargeable: [],
    page: null,
    nowMs,
  });
  assert.equal(idleUtil.learning, false);
  assert.equal(idleUtil.onStudyApp, false);

  // 4. Foreground chargeable game blocks study counting even if an activeSession is running
  const gameRow = { pid: 9, name: 'steam', fg: true };
  const gaming = evaluateStudyContext({
    rows: [gameRow],
    chargeable: [gameRow],
    page: { tier: 'study', fresh: true, visible: true },
    activeSession: { sessionId: 'sess_1', questId: 'main_1', endAt: '2026-12-19T12:45:00Z' },
    nowMs,
  });
  assert.equal(gaming.learning, false);
  assert.equal(gaming.focusStudy, false);
  assert.equal(gaming.onStudyPage, false);
});

test('P0 pagebrain & growth session settle: disables reasoning for OpenAI T2, catches gaming videos in T1, and records settledSessionIds', () => {
  const t2Req = buildRequest({ protocol: 'openai', model: 'Qwen4-35B-A3B', temperature: 0 }, 'http://127.0.0.1:39110/v1', 'hi', 64, null, { disableReasoning: true });
  assert.equal(t2Req.body.reasoning_effort, 'none');
  assert.equal(t2Req.body.max_tokens, 64);

  const gameVideo = classifyFast({
    url: 'https://www.bilibili.com/video/BV1EqUbznETQ/',
    title: '活久见！杨齐家大坝弹药箱开出15发红弹！_游戏热门视频',
  });
  assert.equal(gameVideo.tier, 'entertain');

  const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-sess-settle-'));
  try {
    const g = createGrowthEngine({ dataDir: dir });
    const q = g.createQuest({ kind: 'main', title: 'P0 聚焦验证', attrId: 'focus' });
    const started = g.startSession(q.id, { validSec: 0, durationMin: 15 });
    assert.equal(started.ok, true);
    assert.equal(g.startSession(q.id).error, 'active_session');
    assert.equal(g.loadQuests().activeSession.sessionId, started.session.sessionId);
    const done = g.completeQuest(q.id, { evidenceType: 'artifact', note: '完成系统链路验证并补齐回归测试', currentValidSec: 600 });
    assert.equal(done.ok, true);
    const loaded = g.loadQuests();
    assert.equal(loaded.activeSession, null);
    assert.ok(loaded.settledSessionIds.includes(started.session.sessionId));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('P0 watch LAN route: /api/mobile/watch-sync is LAN-authorized, ingests valid watch packets, and rejects invalid ones', async (t) => {
  const tokenOk = (req, expected) => req.headers.authorization === `Bearer ${expected}`;
  const authReq = { headers: { authorization: 'Bearer lan-secret', host: '192.168.1.10:39100' }, url: '/api/mobile/watch-sync' };
  const anonReq = { headers: { host: '192.168.1.10:39100' }, url: '/api/mobile/watch-sync' };
  assert.equal(isAllowedLanRequest({ url: '/api/mobile/watch-sync', method: 'POST', req: authReq, lanToken: 'lan-secret', tokenOk }), true);
  assert.equal(isAllowedLanRequest({ url: '/api/mobile/watch-sync', method: 'POST', req: anonReq, lanToken: 'lan-secret', tokenOk }), false);

  const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-watch-lan-route-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const nowMs = Date.parse('2026-12-19T12:30:00Z');
  const WATCH = createWatchSync({
    dataDir: dir,
    getConfig: () => ({ watch: { enabled: true, device: 'watch-grasslte', relayBaseUrl: '' } }),
    nowFn: () => nowMs,
  });
  const HEALTH = createHealthMonitor();
  HEALTH.register('watch', '智能手表体征');
  const QUOTA2 = createQuota2({ file: path.join(dir, 'monthly.json'), ledgerFile: path.join(dir, 'ledger.jsonl') });
  const GROWTH = createGrowthEngine({ dataDir: dir });

  async function callWatchSync(body) {
    let status = 0;
    let raw = '';
    const res = {
      writeHead(code) { status = code; },
      end(chunk) { raw = String(chunk || ''); },
    };
    const req = { method: 'POST', url: '/api/mobile/watch-sync', headers: { authorization: 'Bearer lan-secret', host: '127.0.0.1:39100' } };
    const handled = await handleMobileRoutes(req, res, {
      url: '/api/mobile/watch-sync',
      port: 39100,
      cors: {},
      originOk: () => false,
      tokenOk,
      readBody: async () => body,
      detectBestLanIp: () => '192.168.1.10',
      AGENT: { lanToken: 'lan-secret' },
      HEALTH,
      GROWTH,
      QUOTA2,
      WATCH,
      dataDir: dir,
      projectRoot: dir,
    });
    assert.equal(handled, true);
    return { status, json: JSON.parse(raw) };
  }

  const bad = await callWatchSync({ capturedAt: 'bad-date', metrics: {} });
  assert.equal(bad.status, 400);

  const measuredMs = Date.parse('2026-12-19T12:25:00Z');
  const ok = await callWatchSync({
    batchId: 'watch-lan-1',
    device: 'watch-grasslte',
    capturedAt: '2026-12-19T12:28:00Z',
    metrics: { hr: 72, stress: 30, sleep: { hours: 7.4, score: 80 } },
    metricTimes: { hr: measuredMs, stress: measuredMs, sleep: measuredMs },
  });
  assert.equal(ok.status, 200);
  assert.equal(ok.json.ok, true);
  assert.equal(ok.json.hostVitalState.code, 'optimal');
  assert.equal(WATCH.status().sourceConfigured, true);
});

test('P1/P2 loops: recommendation completion, FSRS recall init, sleep consolidation ledger parsing, protocol exposure & module health panel', (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-p1p2-loops-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  // 1) Eval engine closes accepted -> completed loop without fabricating unaccepted completions
  const evalEngine = createEvalEngine({ dataDir: dir });
  assert.throws(() => evalEngine.recordCompletedIfAccepted({ itemId: 123 }), TypeError);
  assert.throws(() => evalEngine.recordCompletedIfAccepted({ sessionId: null }), TypeError);
  assert.equal(evalEngine.recordCompletedIfAccepted({ itemId: 'q_unseen' }).recorded, false);
  evalEngine.recordRecommendationOutcome({ kind: 'hero', event: 'shown', itemId: 'q_1' });
  evalEngine.recordRecommendationOutcome({ kind: 'hero', event: 'accepted', itemId: 'q_1', sessionId: 'sess_abcdef1234' });
  assert.equal(evalEngine.recordCompletedIfAccepted({ itemId: 'q_1', sessionId: 'sess_1111111111' }).recorded, false);
  assert.equal(evalEngine.recordCompletedIfAccepted({ itemId: 'q_2', sessionId: 'sess_abcdef1234' }).recorded, false);
  const done1 = evalEngine.recordCompletedIfAccepted({ itemId: 'q_1', sessionId: 'sess_abcdef1234' });
  assert.equal(done1.recorded, true);
  assert.equal(evalEngine.recordCompletedIfAccepted({ itemId: 'q_1', sessionId: 'sess_abcdef1234' }).recorded, false);
  assert.equal(evalEngine.getEvalSummary({ days: 7 }).recommendations.completed, 1);

  // 2) Verified artifacts initialize FSRS nextRecallAt; suggestPostSessionAction handles hostVitalState.code === 'high-stress'
  const g = createGrowthEngine({ dataDir: dir });
  const q = g.createQuest({ kind: 'main', title: '梳理并发控制机制', attrId: 'craft' });
  const completed = g.completeQuest(q.id, {
    evidenceType: 'artifact',
    note: '整理了锁粒度、死锁检测与乐观并发控制的核心取舍',
    sessionValidSec: 600,
  });
  assert.equal(completed.ok, true);
  assert.ok(completed.artifact.nextRecallAt);
  assert.equal(completed.artifact.recallCount, 0);
  const restAdvice = suggestPostSessionAction({
    continuousFocusMin: 20,
    vitalState: { code: 'high-stress', label: '压力偏高' },
  });
  assert.equal(restAdvice.action, 'rest');
  assert.equal(restAdvice.reason, 'high_stress');

  // 3) Sleep-time consolidation consumes real QUOTA2 ledger events (type: consume_mobile)
  const proactive = createProactiveEngine({ dataDir: dir });
  const nowMs = Date.parse('2026-12-19T13:00:00Z');
  const consolidated = proactive.consolidateSemanticMemory({
    artifacts: [completed.artifact],
    ledgerEvents: [
      { ts: '2026-12-19T12:00:00Z', type: 'consume_mobile', deltaSec: 300, source: 'mobile', meta: { pkg: 'tv.danmaku.bili' } },
    ],
    nowMs,
  });
  assert.ok(consolidated.topDistractionSources.includes('tv.danmaku.bili'));

  // 4) Module health panel reports all 10 modules with lastSuccessAt & errorReason and rejects invalid clocks
  assert.throws(() => buildModuleHealthList({ nowMs: NaN }), TypeError);
  assert.throws(() => buildModuleHealthList({ validSummary: { validSec: -1 } }), RangeError);
  const heartbeat = buildModuleHealthList({
    healthSnapshot: { nodes: ['autopilot', 'aiAutopilot', 'evolution'].map((name) => ({ name, lastOkAt: nowMs })) },
    validSummary: { validSec: 0, frontSec: 120 },
    quests: { artifacts: [{ status: 'verified', trustTier: 'self_report', ts: nowMs }] },
    aiAutopilotCache: { updatedAt: nowMs, briefing: { ok: false, generatedAt: nowMs } },
    watchStatus: { lastSyncAt: nowMs },
  });
  for (const id of ['study_timer', 'local_ai', 'evolution', 'focus_session', 'watch']) {
    const row = heartbeat.find((m) => m.id === id);
    assert.equal(row.lastSuccessAt, '', id);
    assert.notEqual(row.status, 'ok', id);
  }
  const mods = buildModuleHealthList({
    healthSnapshot: { nodes: [] },
    quotaSummary: { remainMin: 45, paused: false },
    validSummary: { validSec: 900, frontSec: 1200, pendingSec: 0 },
    pageDb: { byApp: { msedge: { host: 'github.com', tier: 'study', fresh: true, at: '2026-12-19T12:59:00Z' } } },
    watchStatus: { count: 1, latest: { capturedAt: '2026-12-17T00:25:39Z' }, hostVitalState: { code: 'unavailable', label: '体征数据已过期', reason: '所有指标均超过有效新鲜度窗口' } },
    mijiaStatus: { bound: true, lastError: '米家登录凭证已过期，请重新扫码授权' },
    obsidianStatus: { vaultPath: 'D:\\vault', vaultName: 'StudyGuard-CG', linkedCount: 11, lastSyncAt: '2026-12-19T12:40:00Z' },
    quests: g.loadQuests(),
    nowMs,
  });
  assert.equal(mods.length, 10);
  const mijiaMod = mods.find((m) => m.id === 'mijia');
  assert.equal(mijiaMod.status, 'error');
  assert.match(mijiaMod.errorReason, /重新扫码/);
  const watchMod = mods.find((m) => m.id === 'watch');
  assert.equal(watchMod.status, 'warn');
  assert.equal(watchMod.lastSuccessAt, '2026-12-17T00:25:39.000Z');
  const browserMod = mods.find((m) => m.id === 'browser_ext');
  assert.equal(browserMod.status, 'ok');
  const browser = (rec, enabled = true) => buildModuleHealthList({
    nowMs, pageDb: { enabled, byApp: { msedge: rec } },
  }).find((m) => m.id === 'browser_ext');
  const stale = { tier: 'entertain', fresh: false, at: '2026-12-19T12:50:00Z' };
  assert.equal(browser(stale).status, 'warn');
  assert.equal(browser(stale, false).status, 'idle');
  assert.equal(browser({ ...stale, at: '2026-12-19T13:01:00Z', fresh: true }).lastSuccessAt, '');
});

test('engagement loops: game-pass shop item credits quota, 2-min quick recharge enforces daily cap & fail-fast validation', async (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-engage-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const g = createGrowthEngine({ dataDir: dir });
  const q2 = createQuota2({ file: path.join(dir, 'monthly.json'), ledgerFile: path.join(dir, 'ledger.jsonl') });

  // 1) addShopItem rejects invalid grantMinutes fail-fast
  assert.throws(() => g.addShopItem({ title: 'bad', costCoins: 20, grantMinutes: -5 }), RangeError);
  assert.throws(() => g.addShopItem({ title: 'bad', costCoins: 20, grantMinutes: 240 }), RangeError);
  assert.throws(() => g.addShopItem({ title: 'bad', costCoins: 20, grantMinutes: 12.5 }), RangeError);

  // 2) Seed coins via verified quest completion, then redeem built-in 30-min game pass via HTTP route
  const quest = g.createQuest({ kind: 'main', title: '理解并发队列与背压机制', attrId: 'craft', rewardExp: 100, rewardMin: 0 });
  const done = g.completeQuest(quest.id, {
    evidenceType: 'artifact',
    note: '整理了有界队列、背压传播和消费者限流的完整工程实现方案',
    sessionValidSec: 900,
  });
  assert.equal(done.ok, true);
  assert.ok(done.coins >= 30);

  async function callGrowth(url, body) {
    let status = 0;
    let raw = '';
    const res = {
      writeHead(code) { status = code; },
      end(chunk) { raw = String(chunk || ''); },
    };
    const req = { method: 'POST', url, headers: { origin: 'http://127.0.0.1:39100', host: '127.0.0.1:39100' } };
    const handled = await handleGrowthRoutes(req, res, {
      url,
      port: 39100,
      cors: {},
      originOk: () => true,
      isExtOrigin: () => false,
      readBody: async () => body,
      GROWTH: g,
      QUOTA2: q2,
      VALIDT: { summary: () => ({ validSec: 900 }) },
      WATCH: { status: () => ({}) },
      MOBILE: { publishQuota: async () => ({ ok: true }) },
      emitSystemPulse: () => {},
      quotaAudit: () => {},
      log: () => {},
    });
    assert.equal(handled, true);
    return { status, json: JSON.parse(raw) };
  }

  const beforeMin = q2.remainMin();
  const rdm = await callGrowth('/api/growth/shop/redeem', { id: 'shop_game_pass_30' });
  assert.equal(rdm.status, 200);
  assert.equal(rdm.json.ok, true);
  assert.equal(rdm.json.creditedMin, 30);
  assert.equal(q2.remainMin(), beforeMin + 30);

  // 3) quickRecharge rejects invalid kind / missing args fail-fast
  assert.throws(() => g.quickRecharge({ kind: 'invalid' }), TypeError);
  assert.throws(() => g.quickRecharge({ kind: 'recall', artifactId: '' }), TypeError);
  assert.throws(() => g.quickRecharge({ kind: 'feynman', title: '队列', answer: '有界队列通过限制缓冲长度把压力传导给上游生产者' }), TypeError);
  const badRoute = await callGrowth('/api/growth/quick-recharge', { kind: 'bogus' });
  assert.equal(badRoute.status, 400);
  const offTopic = await callGrowth('/api/growth/quick-recharge', {
    kind: 'feynman',
    title: '并发队列背压机制',
    answer: '今天天气很好适合出去散步吃顿火锅看电影',
  });
  assert.equal(offTopic.status, 400);

  // 4) Recall quick-recharge credits +10 min and logs FSRS review; Feynman quick-recharge credits +12 min; 4th hit hits daily cap
  const qr1 = await callGrowth('/api/growth/quick-recharge', { kind: 'recall', artifactId: done.artifact.id, rating: 3 });
  assert.equal(qr1.status, 200);
  assert.equal(qr1.json.creditedMin, 10);
  assert.equal(qr1.json.remainingToday, 2);

  const qr2 = await callGrowth('/api/growth/quick-recharge', {
    kind: 'feynman',
    title: '并发队列背压机制',
    answer: '有界并发队列在下游处理变慢时限制缓冲上限，把背压反馈给上游防止内存暴涨和雪崩',
  });
  assert.equal(qr2.status, 200);
  assert.equal(qr2.json.creditedMin, 12);
  assert.equal(qr2.json.remainingToday, 1);

  const qr3 = g.quickRecharge({
    kind: 'feynman',
    title: '米家令牌续期',
    answer: '当米家接口返回426过期时利用本地保存的passToken换取新的serviceToken并自动重试',
    gradeFn: gradeFeynmanOffline,
  });
  assert.equal(qr3.ok, true);
  assert.equal(qr3.remainingToday, 0);

  const qr4 = await callGrowth('/api/growth/quick-recharge', { kind: 'recall', artifactId: done.artifact.id, rating: 4 });
  assert.equal(qr4.status, 400);
  assert.equal(qr4.json.code, 'DAILY_LIMIT_REACHED');
});

test('ai-router fail-fast contracts: rejects invalid journal, meter, dispatcher, and multimodal image payloads', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-router-ff-'));
  try {
    const secrets = createSecretStore({ dataDir: dir, useDpapi: false });
    assert.throws(() => createJournal('', secrets, writeFileSync), TypeError);
    assert.throws(() => createJournal(path.join(dir, 'j.json'), null, writeFileSync), TypeError);
    assert.throws(() => createMeter('', writeFileSync), TypeError);
    assert.throws(() => createAiDispatcher({}), TypeError);

    // Reject remote image URLs & malformed content in privacyFilter
    assert.throws(() => privacyFilter(12345), TypeError);
    assert.throws(() => privacyFilter([{ type: 'image_url', image_url: { url: 'https://evil.example/leak.png' } }]), TypeError);
    const localImg = [{ type: 'image_url', image_url: { url: 'data:image/png;base64,iVBORw0KGgo=' } }];
    assert.deepEqual(privacyFilter(localImg), localImg);

    // Reject corrupted journal file and invalid configure args
    const jFile = path.join(dir, 'corrupt-journal.json');
    writeFileSync(jFile, JSON.stringify({ enabled: true, revision: 'r1', payload: 'plaintext-not-encrypted' }));
    const corruptJournal = createJournal(jFile, secrets, writeFileSync);
    assert.throws(() => corruptJournal.status(), /对话存储异常/);

    const goodJournal = createJournal(path.join(dir, 'good-journal.json'), secrets, writeFileSync);
    assert.throws(() => goodJournal.configure({ enabled: 'yes', clear: false, revision: null }), /无效/);
    assert.throws(() => goodJournal.history(0), RangeError);

    // Reject negative / non-integer limits and corrupted meter ledger
    const mFile = path.join(dir, 'meter.json');
    const meter = createMeter(mFile, writeFileSync);
    assert.throws(() => meter.reserve(-1), RangeError);
    assert.throws(() => meter.reserve({ dailyTokenLimit: 1.5 }), RangeError);
    writeFileSync(mFile, JSON.stringify({ [new Date().toLocaleDateString('sv-SE')]: { requests: -5, tokens: 0, reported: 0 } }));
    assert.throws(() => meter.status(), /用量记录无效/);

    // Reject invalid local CLI agent store initialization & malformed prompt input
    assert.throws(() => createLocalCliAgents({ file: '', write: writeFileSync }), TypeError);
    assert.throws(() => createLocalCliAgents({ file: path.join(dir, 'cli.json') }), TypeError);
    assert.throws(() => formatMessagesForCli('not-array'), TypeError);

    // Reject invalid confirmation store and unconfirmed growth reset
    const pending = createPendingActionStore();
    assert.throws(() => pending.create({ type: 'create_quest', args: {}, label: 'x', impact: 'y' }), TypeError);
    assert.throws(() => pending.consume(''), TypeError);
    const g = createGrowthEngine({ dataDir: dir });
    assert.throws(() => g.resetGrowthData(), TypeError);
    assert.throws(() => g.resetGrowthData({ confirm: false }), TypeError);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
