import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  createMemoryStore,
  tokenizeHybrid,
  cosineSimilarity,
} from './memory-store.mjs';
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

function makeJsonReq(payload, { method = 'POST', url = '/' } = {}) {
  const req = Readable.from(payload ? [Buffer.from(JSON.stringify(payload), 'utf8')] : []);
  req.method = method;
  req.url = url;
  req.headers = { 'content-type': 'application/json' };
  return req;
}

test('4.7-A: Chinese bigram & cross-lingual hybrid search retrieves unspaced Chinese and bridged technical queries', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-v47-mem-'));
  try {
    const store = createMemoryStore({ dataDir: dir });

    assert.ok(tokenizeHybrid('安卓页面切换状态保存').includes('安卓'));
    assert.ok(tokenizeHybrid('安卓页面切换状态保存').includes('切换'));
    assert.throws(() => cosineSimilarity([1, 0], [1]), TypeError);
    assert.throws(() => cosineSimilarity([1, NaN], [1, 0]), TypeError);

    store.addMemory({
      category: 'episode',
      provenance: 'evidence_verified',
      summary: '最近写安卓应用时，总是搞不明白页面切换后的状态保存',
    });
    store.addMemory({
      category: 'preference',
      provenance: 'user_confirmed',
      summary: '我喜欢上午做数据库索引优化，下午处理轻量阅读',
    });

    // Cross-lingual & conceptual bridge: "Activity 生命周期" matches "安卓...页面切换后的状态保存"
    const hits1 = store.searchMemories('Activity 生命周期遇到过什么问题');
    assert.ok(hits1.length >= 1);
    assert.match(hits1[0].summary, /安卓/);

    // Unspaced Chinese substring query
    const hits2 = store.searchMemories('数据库索引');
    assert.ok(hits2.length >= 1);
    assert.match(hits2[0].summary, /数据库索引优化/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('4.7-B: hybrid vector cosine similarity, provenance ranking, TTL expiry, and user correction with revision history', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-v47-vec-'));
  try {
    let nowMs = Date.parse('2026-12-01T10:00:00+08:00');
    const nowFn = () => new Date(nowMs);
    const store = createMemoryStore({ dataDir: dir, nowFn });

    // Fail Fast contracts on confidence, ttlDays, embedding
    assert.throws(() => store.addMemory({ category: 'pattern', summary: 'x', confidence: 1.5 }), RangeError);
    assert.throws(() => store.addMemory({ category: 'pattern', summary: 'x', ttlDays: 0 }), RangeError);
    assert.throws(() => store.addMemory({ category: 'pattern', summary: 'x', embedding: [] }), TypeError);

    // 1) Semantic vector retrieval ranks matching embedding #1 even with zero lexical overlap
    const mSem = store.addMemory({
      category: 'episode',
      provenance: 'evidence_verified',
      summary: '重构了离线持久化同步引擎',
      embedding: [0.95, 0.31, 0.0],
    });
    store.addMemory({
      category: 'episode',
      provenance: 'evidence_verified',
      summary: '完成了户外十公里长跑训练',
      embedding: [0.0, 0.0, 1.0],
    });
    const semHits = await store.searchMemoriesHybrid('完全不同的提问词', {
      embedFn: async () => [0.96, 0.28, 0.0],
    });
    assert.equal(semHits[0].id, mSem.item.id);
    assert.ok(semHits[0].matchSignals.semantic > 0.99);

    // 2) Provenance ranking: user_confirmed outranks ai_inferred on same topic
    store.addMemory({
      category: 'preference',
      provenance: 'ai_inferred',
      confidence: 0.5,
      summary: '系统猜测用户偏好晚间写代码',
    });
    const mUser = store.addMemory({
      category: 'preference',
      provenance: 'user_confirmed',
      summary: '用户确认偏好上午写代码',
    });
    const rankHits = store.searchMemories('偏好写代码');
    assert.equal(rankHits[0].id, mUser.item.id);

    // 3) Temporary memory TTL expiry
    const mTemp = store.addMemory({
      category: 'pattern',
      provenance: 'ai_inferred',
      summary: '临时状态：这两天感冒精力偏低',
      ttlDays: 2,
    });
    assert.equal(store.listMemories().items.some((x) => x.id === mTemp.item.id), true);
    nowMs += 3 * 86_400_000;
    assert.equal(store.listMemories().items.some((x) => x.id === mTemp.item.id), false);
    assert.equal(store.searchMemories('感冒').length, 0);
    const pruned = store.pruneExpiredMemories(nowMs);
    assert.equal(pruned.prunedCount, 1);

    // 4) User correction overrides ai_inferred -> user_confirmed, keeps revision history & clears stale embedding
    const mAi = store.addMemory({
      category: 'capability',
      provenance: 'ai_inferred',
      confidence: 0.6,
      summary: 'AI 猜测：用户擅长前端动画',
      embedding: [0.5, 0.5, 0.5],
    });
    const corr = store.correctMemory(mAi.item.id, {
      summary: '实际更擅长后端架构与系统调试，动画只是偶尔接触',
      reason: '纠正系统早期误判',
    });
    assert.equal(corr.ok, true);
    assert.equal(corr.item.provenance, 'user_confirmed');
    assert.equal(corr.item.confidence, 1);
    assert.equal(corr.item.correctedByUser, true);
    assert.equal(corr.item.embedding, null);
    assert.equal(corr.item.revisions.length, 1);
    assert.match(corr.item.revisions[0].summary, /前端动画/);

    // 5) Real HTTP routes: /api/memory/add indexes vector & /api/memory/search calls hybrid embedText
    const embedCalls = [];
    const mockEmbed = async (text) => {
      embedCalls.push(text);
      return text.includes('完全无重合语义测试') || text.includes('后端架构') ? [0.99, 0.01, 0.0] : [0.0, 1.0, 0.0];
    };
    const invoke = async (method, url, payload = null) => {
      const res = makeMockRes();
      await handleGrowthRoutes(makeJsonReq(payload, { method, url }), res, {
        url,
        port: 39100,
        cors: {},
        originOk: () => true,
        isExtOrigin: () => false,
        readBody: readJsonBody,
        MEMORY_STORE: store,
        embedText: mockEmbed,
      });
      return { status: res.out.status, body: JSON.parse(res.out.body) };
    };
    const addVecRes = await invoke('POST', '/api/memory/add', { category: 'capability', provenance: 'user_confirmed', summary: '精通后端架构与高并发系统设计' });
    assert.equal(addVecRes.status, 200);
    const searchRes = await invoke('GET', `/api/memory/search?q=${encodeURIComponent('完全无重合语义测试')}&limit=5`);
    assert.equal(searchRes.status, 200);
    assert.ok(embedCalls.length >= 2);
    assert.equal(searchRes.body.items[0].id, addVecRes.body.item.id);
    assert.ok(searchRes.body.items[0].matchSignals.semantic > 0.99);
    const badLim = await invoke('GET', '/api/memory/search?q=test&limit=-1');
    assert.equal(badLim.status, 400);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
