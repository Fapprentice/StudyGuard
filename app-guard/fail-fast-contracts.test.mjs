import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensureToken } from './agent.mjs';
import { createGrowthEngine } from './growth.mjs';
import { transcribeLocalAudio } from './local-ai.mjs';
import { createLocalAiRuntime } from './local-ai-runtime.mjs';
import { buildModuleHealthList } from './routes-system.mjs';
import { suggestPostSessionAction, handleGrowthRoutes } from './routes-growth.mjs';
import { gradeFeynmanOffline } from './causal-insights.mjs';
import { createQuota2 } from './quota2.mjs';
import { createHealthMonitor } from './health-monitor.mjs';
import { createWatchSync } from './watch.mjs';
import { evaluateStudyContext } from './guard-app-classifier.mjs';
import { buildRequest, classifyFast } from './pagebrain.mjs';
import { createSecretStore } from './secret-store.mjs';
import { expectedSignature, verifySignedRequest } from '../relay/src/auth.mjs';
import { validateDateRange, validateHealth, validateHealthRange, validateIngest } from '../relay/src/validate.mjs';
import { createAiDispatcher, createJournal, createMeter, privacyFilter } from './ai-router.mjs';
import { createLocalCliAgents, formatMessagesForCli } from './local-cli-agents.mjs';
import { createPendingActionStore } from './copilot-actions.mjs';

const GUARD_ENTRY = fileURLToPath(new URL('./guard.mjs', import.meta.url));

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

test('fail-fast contract: offline ASR rejects invalid inputs', async () => {
  await assert.rejects(() => transcribeLocalAudio(null, { audioBase64: 'YWJj' }), { name: 'TypeError' });
  await assert.rejects(() => transcribeLocalAudio({ baseUrl: '' }, { audioBase64: 'YWJj' }), /未配置/);
  await assert.rejects(() => transcribeLocalAudio({ baseUrl: 'http://127.0.0.1:8000/v1' }, { audioBase64: '' }), { name: 'TypeError' });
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

test('fail-fast contract: suggestPostSessionAction prioritizes rest > review > next_task and rejects invalid inputs', () => {
  assert.equal(suggestPostSessionAction({ continuousFocusMin: 80, dueReviewCount: 3, nextTaskTitle: '写代码' }).action, 'rest');
  assert.equal(suggestPostSessionAction({ vitalState: { level: 'high_stress' }, dueReviewCount: 3 }).action, 'rest');
  assert.equal(suggestPostSessionAction({ continuousFocusMin: 25, dueReviewCount: 2, nextTaskTitle: '写代码' }).action, 'review');
  assert.equal(suggestPostSessionAction({ continuousFocusMin: 25, dueReviewCount: 0, nextTaskTitle: '写代码' }).action, 'next_task');
  assert.equal(suggestPostSessionAction({ continuousFocusMin: 25, dueReviewCount: 0, nextTaskTitle: '' }).action, 'idle');
  assert.throws(() => suggestPostSessionAction({ continuousFocusMin: -1 }), TypeError);
  assert.throws(() => suggestPostSessionAction({ dueReviewCount: 1.5 }), TypeError);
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

test('P1/P2 loops: FSRS recall init, post-session rest advice, and module health panel', (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-p1p2-loops-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  // 1) Verified artifacts initialize FSRS nextRecallAt; suggestPostSessionAction handles hostVitalState.code === 'high-stress'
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

  // 2) Module health panel reports all 7 core modules with lastSuccessAt & errorReason and rejects invalid clocks
  const nowMs = Date.parse('2026-12-19T13:00:00Z');
  assert.throws(() => buildModuleHealthList({ nowMs: NaN }), TypeError);
  assert.throws(() => buildModuleHealthList({ validSummary: { validSec: -1 } }), RangeError);
  const heartbeat = buildModuleHealthList({
    healthSnapshot: { nodes: ['autopilot'].map((name) => ({ name, lastOkAt: nowMs })) },
    validSummary: { validSec: 0, frontSec: 120 },
    quests: { artifacts: [{ status: 'verified', trustTier: 'self_report', ts: nowMs }] },
    watchStatus: { lastSyncAt: nowMs },
  });
  for (const id of ['study_timer', 'focus_session', 'watch']) {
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
    obsidianStatus: { vaultPath: 'D:\\vault', vaultName: 'StudyGuard-CG', linkedCount: 11, lastSyncAt: '2026-12-19T12:40:00Z' },
    quests: g.loadQuests(),
    nowMs,
  });
  assert.equal(mods.length, 7);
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

test('pure Aurora UI contract: no legacy 3.0 shell, 3.1 floating hub, or Simple Mode scripts remain in host3.html', () => {
  const html = readFileSync(new URL('./host3.html', import.meta.url), 'utf8');
  assert.match(html, /id="aurora"/);
  assert.match(html, /id="auroraHome"/);
  assert.match(html, /id="auroraViews"/);
  assert.match(html, /id="aiHubDlg"/);
  assert.match(html, /id="feynmanUnlockDlg"/);
  assert.match(html, /src="\/assets\/aurora-hub\.mjs"/);
  assert.doesNotMatch(html, /simple-mode\.mjs|host3-v31\.mjs|host3-v31\.css|class="shell"|id="simpleModeRoot"|id="sideCopilot"/);
  const watch = createWatchSync({
    dataDir: mkdtempSync(path.join(os.tmpdir(), 'sg-watch-pub-')),
    getConfig: () => ({ watch: { enabled: false, device: 'watch-test', relayBaseUrl: '' } }),
  });
  assert.equal(typeof watch.publishQuota, 'function');
  assert.equal(createHealthMonitor().snapshot().overall, 'ok');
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
