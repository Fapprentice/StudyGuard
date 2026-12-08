import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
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
