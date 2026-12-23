import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { readSys, writeSys, pushMsg, pruneSeen } from './system.mjs';
import { decisionSettings, recordDailyEmission, readAttentionPolicy, attentionBudget, attentionVeto } from './decision-coordinator.mjs';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createProactiveEngine, isSleepWindow } from './proactive-engine.mjs';
import { openStateDb } from './state-db.mjs';
import { generateEmbedding } from './local-ai.mjs';

test('proactive-engine: fail-fast contracts reject invalid inputs', () => {
  assert.throws(() => createProactiveEngine({}), TypeError);
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-proactive-ff-'));
  try {
    const engine = createProactiveEngine({ dataDir: dir });
    assert.throws(() => engine.gatePulse('', 'msg'), TypeError);
    assert.throws(() => engine.recordInteractionFeedback({ kind: '', action: 'engaged' }), TypeError);
    assert.throws(() => engine.recordInteractionFeedback({ kind: 'briefing', action: 'invalid_action' }), RangeError);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('proactive-engine: interruptibility gate defers pulses in deep flow and flushes on boundary', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-proactive-gate-'));
  const db = openStateDb(path.join(dir, 'state.sqlite'));
  try {
    const baseMs = Date.parse('2026-12-08T10:00:00.000Z');
    const engine = createProactiveEngine({ dataDir: dir, stateDb: db, nowFn: () => new Date(baseMs) });

    // 深度心流中：普通脉冲被门控暂缓入延迟收件箱
    const g1 = engine.gatePulse('ai_autodraft', '已草拟笔记', { priority: 'low' }, {
      attentionCoherence: { cleanMin: 18, switchesPerMin: 0.5 },
      nowMs: baseMs,
    });
    assert.equal(g1.delivered, false);
    assert.equal(g1.deferred, true);
    assert.equal(engine.snapshot().deferredCount, 1);

    // critical 优先级始终直达
    const gCrit = engine.gatePulse('quota_exhausted', '额度已耗尽', { priority: 'critical' }, {
      attentionCoherence: { cleanMin: 18, switchesPerMin: 0.5 },
      nowMs: baseMs + 1000,
    });
    assert.equal(gCrit.delivered, true);

    // 自然任务边界批量释放延迟脉冲
    const released = engine.flushDeferred({ maxItems: 3, nowMs: baseMs + 2000 });
    assert.equal(released.length, 1);
    assert.equal(released[0].kind, 'ai_autodraft');
    assert.equal(engine.snapshot().deferredCount, 0);
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('proactive-engine: implicit micro-feedback adapts kind acceptance rate', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-proactive-fb-'));
  const db = openStateDb(path.join(dir, 'state.sqlite'));
  try {
    const engine = createProactiveEngine({ dataDir: dir, stateDb: db });
    const r1 = engine.recordInteractionFeedback({ kind: 'auto_encounter', action: 'dismissed', latencyMs: 1200, contextKey: 'morning:coding' });
    const r2 = engine.recordInteractionFeedback({ kind: 'auto_encounter', action: 'dismissed', latencyMs: 800, contextKey: 'morning:coding' });
    assert.ok(r2.kindAcceptanceRate < r1.kindAcceptanceRate);

    const r3 = engine.recordInteractionFeedback({ kind: 'morning_awaken', action: 'engaged', contextKey: 'morning:idle' });
    assert.ok(r3.kindAcceptanceRate > r2.kindAcceptanceRate);
    assert.ok(db.listEvents({ kind: 'proactive_feedback', limit: 10 }).length === 3);
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('proactive-engine: sleep-time consolidation distills episodic logs into semantic memory', () => {
  assert.equal(isSleepWindow({ idleSec: 700, hour: 14, activeSession: null }), true);
  assert.equal(isSleepWindow({ idleSec: 700, hour: 14, activeSession: { id: 's1' } }), false);
  assert.equal(isSleepWindow({ idleSec: 30, hour: 14, activeSession: null }), false);

  const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-proactive-sleep-'));
  const db = openStateDb(path.join(dir, 'state.sqlite'));
  try {
    const nowMs = Date.parse('2026-12-08T23:00:00.000Z');
    const engine = createProactiveEngine({ dataDir: dir, stateDb: db, nowFn: () => new Date(nowMs) });
    const mem = engine.consolidateSemanticMemory({
      artifacts: [
        { id: 'a1', attrId: 'craft', ts: '2026-12-07T09:30:00.000Z', missedCheckpoints: ['WAL 刷盘时机'] },
        { id: 'a2', attrId: 'craft', ts: '2026-12-08T09:15:00.000Z', missedCheckpoints: ['WAL 刷盘时机', 'MVCC 快照'] },
      ],
      ledgerEvents: [
        { kind: 'consume', app: 'bilibili.com', deltaSec: 900, at: '2026-12-08T21:10:00.000Z' },
        { kind: 'consume', app: 'zhihu.com', deltaSec: 200, at: '2026-12-08T21:30:00.000Z' },
      ],
      lifeEvents: [{ kind: 'exam_week', label: '期末冲刺周', untilMs: nowMs + 86400_000 }],
      nowMs,
    });
    assert.equal(mem.sampleArtifacts, 2);
    assert.equal(mem.topDistractionSources[0], 'bilibili.com');
    assert.equal(mem.recurringBlindspots[0], 'WAL 刷盘时机');
    assert.equal(mem.activeLifeContexts[0], '期末冲刺周');
    assert.ok(db.getJson('semantic_memory').briefSummary.includes('bilibili.com'));
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('proactive-engine: composite state transitions detect offdesk phone trap, overload, and desk return', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-proactive-comp-'));
  const db = openStateDb(path.join(dir, 'state.sqlite'));
  try {
    db.upsertSearchDoc('art1', { kind: 'artifact', title: 'Rust 生命周期', body: '借用检查与 NLL 规则' });
    const baseMs = Date.parse('2026-12-08T15:00:00.000Z');
    const engine = createProactiveEngine({ dataDir: dir, stateDb: db, nowFn: () => new Date(baseMs) });

    // 先在心流期间攒一条延迟脉冲
    engine.gatePulse('obsidian_sync', '吸收 2 篇笔记', { priority: 'low' }, {
      attentionCoherence: { cleanMin: 16, switchesPerMin: 0.4 },
      nowMs: baseMs,
    });

    // 场景 A：离桌 > 20 分钟 + 手机娱乐增量 >= 180s
    const tA = engine.evaluateCompositeTransitions({
      radarPresent: false,
      radarAwayMin: 25,
      mobileEntertainDeltaSec: 360,
      nowMs: baseMs + 60_000,
    });
    assert.equal(tA.some((t) => t.kind === 'offdesk_phone_trap' && t.targetChannel === 'mobile'), true);

    // 场景 B：手表高压 + 高频切屏 >= 4/分
    const tB = engine.evaluateCompositeTransitions({
      watchStressHigh: true,
      attentionCoherence: { switchesPerMin: 5.2 },
      nowMs: baseMs + 120_000,
    });
    assert.equal(tB.some((t) => t.kind === 'cognitive_overload' && t.recommendedAction === 'breathing_reset'), true);

    // 场景 C：离座 → 回座触发回座接续卡并释放延迟收件箱
    const tC = engine.evaluateCompositeTransitions({
      radarPresent: true,
      radarAwayMin: 26,
      activeMain: { id: 'm1', title: 'Rust 生命周期', lastTrace: '刚看完借用检查规则' },
      nowMs: baseMs + 180_000,
    });
    const ret = tC.find((t) => t.kind === 'desk_return');
    assert.ok(ret);
    assert.equal(ret.resumeCard.oneClickAction.questId, 'm1');
    assert.equal(ret.resumeCard.relatedNotes[0].id, 'art1');
    assert.equal(ret.releasedDeferred.length, 1);
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('local-ai: generateEmbedding supports Ollama /api/embed, OpenAI /v1/embeddings, and fail-fast', async () => {
  await assert.rejects(() => generateEmbedding({ baseUrl: 'http://127.0.0.1:11434', model: 'qwen3-embedding' }, ''), TypeError);

  let seenUrl = '';
  const ollamaRes = await generateEmbedding(
    { baseUrl: 'http://127.0.0.1:11434', embeddingModel: 'qwen3-embedding:0.6b' },
    'SQLite FTS5 混合检索',
    {
      fetchImpl: async (url) => {
        seenUrl = url;
        return { ok: true, status: 200, text: async () => JSON.stringify({ embeddings: [[0.6, 0.8]] }) };
      },
    }
  );
  assert.equal(seenUrl, 'http://127.0.0.1:11434/api/embed');
  assert.deepEqual(ollamaRes.vector, [0.6, 0.8]);

  const openaiRes = await generateEmbedding(
    { baseUrl: 'https://api.example.com/v1', embeddingModel: 'text-embedding-3-small', apiKey: 'k' },
    'test input',
    {
      fetchImpl: async (url) => {
        seenUrl = url;
        return { ok: true, status: 200, text: async () => JSON.stringify({ data: [{ embedding: [0.1, 0.2, 0.3] }] }) };
      },
    }
  );
  assert.equal(seenUrl, 'https://api.example.com/v1/embeddings');
  assert.deepEqual(openaiRes.vector, [0.1, 0.2, 0.3]);
});

test('opted-in attention policy caps actual engine emissions and does not bypass refusal or duplicate protection', () => {
  const dataDir = mkdtempSync(path.join(os.tmpdir(), 'sg-attention-'));
  try {
    let now = Date.now();
    const policy = { hourlyLimit: 2, cooldownMin: 0, workMode: 'unknown' };
    const context = {};
    const engine = createProactiveEngine({
      dataDir, nowFn: () => new Date(now),
      attentionGuard: (usage, at) => ({ veto: attentionVeto(attentionBudget(policy, usage, at), context) }),
    });
    const pulse = kind => engine.gatePulse(kind, 'test');
    assert.equal(pulse('coach').reason, 'work_status_unknown');
    policy.workMode = 'off_work';
    for (const flag of ['quiet', 'paused', 'focused']) {
      context[flag] = true;
      assert.equal(pulse('coach').silent, true);
      context[flag] = false;
    }
    assert.equal(engine.attentionUsage().used, 0);
    assert.equal(pulse('coach').delivered, true);
    assert.equal(pulse('coach').reason, 'duplicate');
    policy.cooldownMin = 10;
    assert.equal(pulse('next').reason, 'cooldown');
    now += 11 * 60000;
    assert.equal(pulse('next').delivered, true);
    assert.equal(pulse('third').reason, 'hourly_limit');
    assert.equal(engine.attentionUsage().used, 2);
    assert.equal(engine.gatePulse('ask', 'test', { userInitiated: true }).delivered, true);
    assert.equal(engine.attentionUsage().used, 2);
    now += 61 * 60000;
    engine.recordInterventionDecline(now);
    engine.recordInterventionDecline(now);
    assert.equal(pulse('third').reason, 'cooldown');
    now += 121 * 60000;
    assert.equal(pulse('third').delivered, true);
    policy.hourlyLimit = 0;
    assert.equal(pulse('fourth').reason, 'hourly_limit');
  } finally { rmSync(dataDir, { recursive: true, force: true }); }
});

test('desktop channels share stable event identity; only accepted dispatch consumes the budget', t => {
  const dataDir = mkdtempSync(path.join(os.tmpdir(), 'sg-delivery-'));
  t.after(() => rmSync(dataDir, { recursive: true, force: true }));
  const engine = createProactiveEngine({ dataDir, attentionGuard: () => ({ veto: null }) });
  const pulse = (kind, dispatch) => engine.gatePulse(kind, 'private message', {}, { reminder: true, dispatch });
  assert.equal(pulse('evolution_nudge', () => 'no_receiver').reason, 'no_receiver');
  assert.equal(pulse('evolution_nudge', () => { throw Error('private transport'); }).reason, 'dispatch_failed');
  assert.equal(pulse('evolution_nudge', () => false).reason, 'dispatch_failed');
  assert.equal(engine.attentionUsage().used, 0);
  assert.equal(pulse('evolution_nudge', () => true).dispatchAccepted, true);
  let duplicateWrites = 0;
  const duplicate = () => { duplicateWrites++; return true; };
  assert.equal(engine.gateInbox('entertain', {}, duplicate).reason, 'duplicate');
  assert.equal(engine.gateInbox('streak_risk', {}, () => true).dispatchAccepted, true);
  assert.equal(pulse('streak_guard', duplicate).reason, 'duplicate');
  assert.equal(duplicateWrites, 0);
  assert.equal(engine.attentionUsage().used, 2);
  const snapshot = engine.dispatchSnapshot();
  assert.equal(snapshot.receipts.length, 3);
  assert.equal(snapshot.receipts[0].status, 'duplicate');
  assert.equal(snapshot.receipts[1].channel, 'inbox');
  assert.doesNotMatch(JSON.stringify(snapshot), /private|streak|entertain|episodeId|pulseId/);
  engine.clearDispatch();
  assert.deepEqual(engine.dispatchSnapshot().receipts, []);
});

test('actual notifier checks before model and again before inbox commit, never replays a veto as fallback', async t => {
  const guard = readFileSync(new URL('./guard.mjs', import.meta.url), 'utf8');
  const src = guard.slice(guard.indexOf('async function notifierTick('), guard.indexOf('function sysSnapshot('));
  for (const mode of ['initial_veto', 'budget_changed', 'revoked', 'failed', 'race', 'model', 'fallback', 'rule', 'legacy', 'manual']) {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-inbox-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const db = openStateDb(':memory:');
    t.after(() => db.close());
    const set = (key, obj) => db.setJson(key, obj);
    const policy = { hourlyLimit: mode === 'initial_veto' ? 0 : 3, cooldownMin: 0,
      workMode: 'off_work', dailyOptIn: true, revision: 1, changedAtMs: Date.now() };
    set('decision-attention-v1', policy);
    const env = { STUDYGUARD_DECISION_SHADOW: mode === 'legacy' ? '0' : '1' };
    const engine = createProactiveEngine({ dataDir: dir, stateDb: db, attentionGuard(usage, at) {
      if (!decisionSettings(db, env).previewEnabled) return null;
      return { veto: attentionVeto(attentionBudget(readAttentionPolicy(db, at), usage, at), {}) };
    } });
    let calls = 0;
    let writes = 0;
    const candidate = { key: 'entertain', dedupe: 'ent:test', fallback: { title: 'saved fallback', body: 'test' } };
    const run = runInNewContext(src + '\nnotifierTick', {
      SYS: { notify: { quietStart: 0, quietEnd: 0 }, brain: { enabled: mode !== 'rule' } },
      process: { env }, decisionSettings, STATE_DB: db, PROACTIVE: engine, recordDailyEmission,
      notifyAt: 0, brainAt: 0, lastSpokeAt: 0, lastCandSig: '', brainHourStamp: 0, brainHourCount: 0,
      brainBusy: false, PAGE: {}, getAttentionCoherence: () => ({ status: 'steady' }), log() {},
      todayStr: () => 'test', sysLoad: () => readSys(dir), sysSettleBoost() {}, pushMsg, pruneSeen,
      sysSave: s => { writes++; if (mode === 'failed') throw Error('simulated'); return writeSys(dir, s); },
      readState: () => ({}), readStudy: () => ({}), readTasks: () => ({}), QUOTA2: { summary: () => ({}) },
      buildCandidates: () => [candidate], buildView: () => ({}),
      brainDecide: async () => {
        calls++;
        if (mode === 'budget_changed') set('decision-attention-v1', { ...policy, hourlyLimit: 0, revision: 2 });
        if (mode === 'revoked') set('decision-settings-v1', { revision: 1, previewEnabled: false, startEnabled: false });
        if (mode === 'race') {
          const newer = readSys(dir);
          pushMsg(newer, { ...candidate.fallback, dedupe: candidate.dedupe, title: 'different writer' });
          writeSys(dir, newer);
        }
        if (mode === 'fallback') return { ok: false };
        return { ok: true, item: { pick: 'entertain', title: 'selected model', body: 'test' } };
      },
    });
    await run(mode === 'manual', true);
    const accepted = ['model', 'fallback', 'rule', 'manual', 'legacy'].includes(mode);
    const counted = accepted && !['legacy', 'manual'].includes(mode);
    assert.equal(calls, Number(!['initial_veto', 'rule'].includes(mode)), mode);
    assert.equal(writes, Number(accepted || mode === 'failed'), mode);
    assert.equal(engine.attentionUsage().used, Number(counted), mode);
    assert.equal(readAttentionPolicy(db).dailyEmitted, Number(counted), mode);
    const inbox = readSys(dir).inbox;
    assert.equal(inbox.length, Number(accepted || mode === 'race'), mode);
    if (mode === 'race') assert.equal(inbox[0].title, 'different writer');
    if (mode === 'model') assert.equal(inbox[0].title, 'selected model');
    if (mode === 'fallback') assert.equal(inbox[0].title, 'saved fallback');
    const last = engine.dispatchSnapshot().receipts[0];
    if (counted) assert.equal(last.status, 'channel_accepted');
    if (mode === 'budget_changed') assert.equal(last.reason, 'hourly_limit');
    if (mode === 'failed') assert.equal(last.status, 'failed');
    if (mode === 'race') assert.equal(last.status, 'duplicate');
    if (mode === 'legacy' || mode === 'manual') assert.equal(last, undefined);
  }
});

test('guard inbox and SSE reject corrupt or unreadable snapshots, without repairing them', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-unreadable-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const guard = readFileSync(new URL('./guard.mjs', import.meta.url), 'utf8');
  const section = (start, end) => guard.slice(guard.indexOf(start), guard.indexOf(end, guard.indexOf(start)));
  let quests = '{"main":[]}';
  let valid = '{"restUntil":0}';
  let writes = 0;
  const context = {
    SYS: { notify: { quietStart: 0, quietEnd: 0 } }, cfg: {}, process: { env: {} }, path, DATA_DIR: dir,
    getAttentionCoherence: () => ({ status: 'steady' }), VALID_PATH: 'valid', STATE_DB: null,
    GROWTH: { loadQuests: () => { throw Error('must not repair'); } }, WATCH: null,
    SSE_CLIENTS: new Set([{ write() { writes++; } }]), recordDailyEmission() {},
    decisionSettings: () => ({ ok: true, previewEnabled: true }),
    readAttentionPolicy: () => ({ workMode: 'off_work', cooldownMin: 0, hourlyLimit: 3 }),
    attentionVeto, attentionBudget, readPauseUntil: () => 0, readFocusUntil: () => 0,
    readFileSync(name) {
      const value = name === 'valid' ? valid : quests;
      if (value instanceof Error) throw value;
      return value;
    },
  };
  const helpers = section('function readJson(p, def,', 'const WATCH = createWatchSync(') +
    section('function decisionContext(', 'function currentReview(');
  const attentionGuard = runInNewContext(helpers + '\npulseAttentionGuard', context);
  const engine = createProactiveEngine({ dataDir: dir, attentionGuard });
  const send = runInNewContext(helpers + section('function emitSystemPulse(', 'let lastUltradianPulseAt') +
    '\nemitSystemPulse', { ...context, PROACTIVE: engine });
  function blocked() {
    assert.equal(engine.gateInbox('streak_risk', {}, () => { writes++; return true; }).delivered, false);
    assert.equal(send('streak_guard', 'test').delivered, false);
    assert.equal(engine.attentionUsage().used, 0);
    assert.equal(writes, 0);
  }
  for (const broken of ['{', 'null', '{}', Object.assign(Error('private'), { code: 'EACCES' })]) {
    quests = broken;
    blocked();
    quests = '{"main":[]}';
    valid = broken;
    blocked();
    valid = '{"restUntil":0}';
  }
  valid = Object.assign(Error('absent'), { code: 'ENOENT' });
  assert.equal(send('streak_guard', 'test').dispatchAccepted, true);
  assert.equal(writes, 1);
});
