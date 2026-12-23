// StudyGuard 4.7 · 五类长期记忆底座（目标 / 偏好 / 能力 / 规律 / 经历）
// 严格分离「用户确认事实」与「系统/AI 推断假设」，支持中英混合检索（CJK n-gram + 同义桥接 + 语义向量 + FTS5）、
// 临时状态 TTL 过期、用户纠错覆盖 AI 推断、修订历史留痕与禁止记录黑名单。

import { randomUUID } from 'node:crypto';
import { createTemporalMemory } from './temporal-memory.mjs';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export const MEMORY_CATEGORIES = Object.freeze(['goal', 'preference', 'capability', 'pattern', 'episode']);
export const MEMORY_PROVENANCES = Object.freeze(['user_confirmed', 'evidence_verified', 'ai_inferred']);

const CATEGORY_SET = new Set(MEMORY_CATEGORIES);
const PROVENANCE_SET = new Set(MEMORY_PROVENANCES);

const PROVENANCE_WEIGHTS = Object.freeze({
  user_confirmed: 1.35,
  evidence_verified: 1.2,
  ai_inferred: 0.85,
});

// 常见中英技术/学习领域语义桥接词群，用于无 Embedding 时也能跨词召回
const SYNONYM_GROUPS = Object.freeze([
  ['安卓', 'android', 'activity', 'fragment', 'kotlin', 'compose'],
  ['生命周期', '状态保存', '页面切换', 'lifecycle', 'savedinstance'],
  ['数据库', 'sqlite', 'sql', 'room', '索引', '查询'],
  ['前端', '界面', 'ui', 'css', 'html', 'react', 'vue'],
  ['网络', '接口', 'http', 'api', '请求', '代理', 'proxy'],
  ['算法', '刷题', 'leetcode', '数据结构', '推导'],
  ['模型', 'llm', 'ai', '提示词', 'prompt', '向量', 'embedding'],
  ['专注', '心流', '拖延', '分心', '节律', '番茄'],
]);

export function tokenizeHybrid(text) {
  const raw = String(text || '').toLowerCase().trim();
  if (!raw) return [];
  const tokens = new Set();

  // 1) ASCII 词元（英文单词、技术术语、数字标识）
  const asciiMatches = raw.match(/[a-z0-9_+#.-]{2,}/g) || [];
  for (const w of asciiMatches) tokens.add(w);

  // 2) 中文连续片段切分为 bigram（以及单字兜底），解决中文无空格无法命中问题
  const cjkRuns = raw.match(/[\u4e00-\u9fff]+/g) || [];
  for (const run of cjkRuns) {
    if (run.length === 1) {
      tokens.add(run);
    } else {
      for (let i = 0; i < run.length - 1; i++) {
        tokens.add(run.slice(i, i + 2));
      }
      if (run.length <= 4) tokens.add(run);
    }
  }

  // 3) 轻量跨语种语义桥接
  for (const group of SYNONYM_GROUPS) {
    if (group.some((term) => raw.includes(term))) {
      for (const term of group) tokens.add(`~syn:${group[0]}:${term}`);
    }
  }
  return [...tokens];
}

export function cosineSimilarity(vecA, vecB) {
  if (!Array.isArray(vecA) || !Array.isArray(vecB) || vecA.length === 0 || vecA.length !== vecB.length) {
    throw new TypeError('cosineSimilarity requires two non-empty numeric arrays of equal length');
  }
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < vecA.length; i++) {
    const a = vecA[i];
    const b = vecB[i];
    if (typeof a !== 'number' || !Number.isFinite(a) || typeof b !== 'number' || !Number.isFinite(b)) {
      throw new TypeError('embedding vectors must contain only finite numbers');
    }
    dot += a * b;
    normA += a * a;
    normB += b * b;
  }
  if (normA === 0 || normB === 0) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

function validateEmbedding(embedding) {
  if (embedding === null || embedding === undefined) return null;
  if (!Array.isArray(embedding) || embedding.length === 0) {
    throw new TypeError('embedding must be a non-empty array of finite numbers');
  }
  const clean = [];
  for (const v of embedding) {
    if (typeof v !== 'number' || !Number.isFinite(v)) {
      throw new TypeError('embedding must contain only finite numbers');
    }
    clean.push(v);
  }
  return clean;
}

function defaultConfidenceFor(provenance) {
  if (provenance === 'user_confirmed') return 1;
  if (provenance === 'evidence_verified') return 0.9;
  return 0.65;
}

function defaultState() {
  return {
    version: 2,
    items: [],
    neverRecordTopics: [],
    updatedAt: '',
  };
}

export function createMemoryStore({ dataDir, stateDb = null, nowFn = () => new Date() } = {}) {
  if (typeof dataDir !== 'string' || !dataDir.trim()) {
    throw new TypeError('createMemoryStore requires a non-empty dataDir');
  }
  const filePath = path.join(dataDir, 'memory-store.json');
  let state = loadState();
  const temporal = stateDb?.db?.prepare && typeof stateDb.transaction === 'function'
    ? createTemporalMemory({ stateDb, nowFn, legacy: () => state.items, forbidden: isTopicForbidden,
      tokenize: tokenizeHybrid, similarity: cosineSimilarity })
    : null;

  function loadState() {
    if (existsSync(filePath)) {
      const parsed = JSON.parse(readFileSync(filePath, 'utf8'));
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('corrupted memory-store.json');
      }
      return {
        version: 2,
        items: Array.isArray(parsed.items) ? parsed.items : [],
        neverRecordTopics: Array.isArray(parsed.neverRecordTopics) ? parsed.neverRecordTopics.filter((x) => typeof x === 'string' && x.trim()) : [],
        updatedAt: String(parsed.updatedAt || ''),
      };
    }
    return defaultState();
  }

  function saveState() {
    mkdirSync(path.dirname(filePath), { recursive: true });
    state.updatedAt = nowFn().toISOString();
    const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
    writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf8');
    renameSync(tmp, filePath);
    temporal?.reconcile();
    if (stateDb && typeof stateDb.setJson === 'function') {
      stateDb.setJson('memory_store', state);
    }
  }

  function isExpired(item, nowMs = nowFn().getTime()) {
    if (!item || !item.expiresAt) return false;
    const expMs = Date.parse(item.expiresAt);
    return Number.isFinite(expMs) && nowMs >= expMs;
  }

  function syncFtsItem(item) {
    if (!stateDb || typeof stateDb.indexDoc !== 'function') return;
    if (item.forgotten || isExpired(item)) {
      if (typeof stateDb.removeDoc === 'function') stateDb.removeDoc(item.id);
      return;
    }
    stateDb.indexDoc(item.id, `memory_${item.category}`, item.category, item.summary);
  }

  function isTopicForbidden(text) {
    const lower = String(text || '').toLowerCase();
    return state.neverRecordTopics.some((topic) => topic && lower.includes(topic.toLowerCase()));
  }

  function pushRevision(item, reason = '') {
    if (!Array.isArray(item.revisions)) item.revisions = [];
    item.revisions.unshift({
      summary: item.summary,
      provenance: item.provenance,
      confidence: Number.isFinite(Number(item.confidence)) ? Number(item.confidence) : defaultConfidenceFor(item.provenance),
      revisedAt: nowFn().toISOString(),
      reason: typeof reason === 'string' ? reason.trim().slice(0, 120) : '',
    });
    item.revisions = item.revisions.slice(0, 20);
  }

  function addMemory({
    category,
    provenance = 'ai_inferred',
    summary,
    evidenceIds = [],
    locked = false,
    confidence = null,
    ttlDays = null,
    embedding = null,
    projectId = '',
  } = {}) {
    if (!CATEGORY_SET.has(category)) {
      throw new TypeError(`category must be one of ${MEMORY_CATEGORIES.join(', ')}`);
    }
    if (!PROVENANCE_SET.has(provenance)) {
      throw new TypeError(`provenance must be one of ${MEMORY_PROVENANCES.join(', ')}`);
    }
    const cleanSummary = typeof summary === 'string' ? summary.trim().slice(0, 320) : '';
    if (!cleanSummary) {
      throw new TypeError('summary must be a non-empty string');
    }
    if (category === 'goal' && provenance !== 'user_confirmed') {
      throw new TypeError('goal memories require user_confirmed provenance');
    }
    let finalConf = defaultConfidenceFor(provenance);
    if (confidence !== null && confidence !== undefined) {
      if (typeof confidence !== 'number' || !Number.isFinite(confidence) || confidence < 0 || confidence > 1) {
        throw new RangeError('confidence must be a finite number between 0 and 1');
      }
      finalConf = Math.round(confidence * 100) / 100;
    }
    let expiresAt = '';
    if (ttlDays !== null && ttlDays !== undefined) {
      if (typeof ttlDays !== 'number' || !Number.isFinite(ttlDays) || ttlDays <= 0) {
        throw new RangeError('ttlDays must be a positive finite number');
      }
      expiresAt = new Date(nowFn().getTime() + ttlDays * 86_400_000).toISOString();
    }
    const cleanEmbedding = validateEmbedding(embedding);
    if (isTopicForbidden(cleanSummary)) {
      return { ok: false, blocked: true, reason: 'topic_forbidden' };
    }
    const nowIso = nowFn().toISOString();
    const item = {
      id: 'mem_' + randomUUID().replace(/-/g, '').slice(0, 10),
      category,
      provenance,
      confidence: finalConf,
      summary: cleanSummary,
      projectId: typeof projectId === 'string' ? projectId.trim().slice(0, 64) : '',
      evidenceIds: Array.isArray(evidenceIds) ? evidenceIds.map((x) => String(x)).filter(Boolean).slice(0, 20) : [],
      embedding: cleanEmbedding,
      expiresAt,
      revisions: [],
      correctedByUser: false,
      locked: Boolean(locked),
      forgotten: false,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    state.items.unshift(item);
    state.items = state.items.slice(0, 500);
    saveState();
    syncFtsItem(item);
    return { ok: true, item };
  }

  function confirmMemory(id, { summary } = {}) {
    const cleanId = typeof id === 'string' ? id.trim() : '';
    if (!cleanId) throw new TypeError('id is required');
    const item = state.items.find((x) => x.id === cleanId && !x.forgotten);
    if (!item) return { ok: false, error: 'memory not found' };
    if (summary !== undefined) {
      const clean = typeof summary === 'string' ? summary.trim().slice(0, 320) : '';
      if (!clean) throw new TypeError('summary must be a non-empty string');
      if (isTopicForbidden(clean)) return { ok: false, blocked: true, reason: 'topic_forbidden' };
      if (clean !== item.summary) {
        pushRevision(item, 'user_confirm_edit');
        item.summary = clean;
        item.embedding = null;
      }
    }
    item.provenance = 'user_confirmed';
    item.confidence = 1;
    item.expiresAt = '';
    item.updatedAt = nowFn().toISOString();
    saveState();
    syncFtsItem(item);
    return { ok: true, item };
  }

  // StudyGuard 4.7 · 用户纠错覆盖 AI 推断，保留修订历史并清空过时向量
  function correctMemory(id, { summary, reason = '' } = {}) {
    const cleanId = typeof id === 'string' ? id.trim() : '';
    if (!cleanId) throw new TypeError('id is required');
    const clean = typeof summary === 'string' ? summary.trim().slice(0, 320) : '';
    if (!clean) throw new TypeError('summary must be a non-empty string');
    const item = state.items.find((x) => x.id === cleanId && !x.forgotten);
    if (!item) return { ok: false, error: 'memory not found' };
    if (isTopicForbidden(clean)) return { ok: false, blocked: true, reason: 'topic_forbidden' };
    pushRevision(item, reason || 'user_correction');
    item.summary = clean;
    item.provenance = 'user_confirmed';
    item.confidence = 1;
    item.correctedByUser = true;
    item.expiresAt = '';
    item.embedding = null;
    item.updatedAt = nowFn().toISOString();
    saveState();
    syncFtsItem(item);
    return { ok: true, item };
  }

  function updateMemory(id, { summary, locked } = {}) {
    const cleanId = typeof id === 'string' ? id.trim() : '';
    if (!cleanId) throw new TypeError('id is required');
    const item = state.items.find((x) => x.id === cleanId && !x.forgotten);
    if (!item) return { ok: false, error: 'memory not found' };
    if (summary !== undefined) {
      const clean = typeof summary === 'string' ? summary.trim().slice(0, 320) : '';
      if (!clean) throw new TypeError('summary must be a non-empty string');
      if (isTopicForbidden(clean)) return { ok: false, blocked: true, reason: 'topic_forbidden' };
      if (clean !== item.summary) {
        pushRevision(item, 'user_update');
        item.summary = clean;
        item.embedding = null;
      }
    }
    if (locked !== undefined) {
      if (typeof locked !== 'boolean') throw new TypeError('locked must be a boolean');
      item.locked = locked;
    }
    item.updatedAt = nowFn().toISOString();
    saveState();
    syncFtsItem(item);
    return { ok: true, item };
  }

  function indexMemoryEmbedding(id, embedding) {
    const cleanId = typeof id === 'string' ? id.trim() : '';
    if (!cleanId) throw new TypeError('id is required');
    const vec = validateEmbedding(embedding);
    if (!vec) throw new TypeError('embedding must be a non-empty array of finite numbers');
    const item = state.items.find((x) => x.id === cleanId && !x.forgotten);
    if (!item) return { ok: false, error: 'memory not found' };
    item.embedding = vec;
    item.updatedAt = nowFn().toISOString();
    saveState();
    return { ok: true, id: cleanId, dimensions: vec.length };
  }

  function pruneExpiredMemories(nowMs = nowFn().getTime()) {
    if (!Number.isFinite(nowMs)) throw new TypeError('nowMs must be a finite timestamp');
    let prunedCount = 0;
    for (const item of state.items) {
      if (!item || item.forgotten) continue;
      if (isExpired(item, nowMs)) {
        item.forgotten = true;
        item.expiredAt = new Date(nowMs).toISOString();
        item.updatedAt = item.expiredAt;
        if (stateDb && typeof stateDb.removeDoc === 'function') stateDb.removeDoc(item.id);
        prunedCount += 1;
      }
    }
    if (prunedCount > 0) saveState();
    return { ok: true, prunedCount };
  }

  function forgetMemory(id, { hardDelete = false } = {}) {
    const cleanId = typeof id === 'string' ? id.trim() : '';
    if (!cleanId) throw new TypeError('id is required');
    const idx = state.items.findIndex((x) => x.id === cleanId);
    if (idx < 0) return { ok: false, error: 'memory not found' };
    if (hardDelete) {
      const [removed] = state.items.splice(idx, 1);
      if (stateDb && typeof stateDb.removeDoc === 'function') stateDb.removeDoc(removed.id);
    } else {
      state.items[idx].forgotten = true;
      state.items[idx].updatedAt = nowFn().toISOString();
      syncFtsItem(state.items[idx]);
    }
    saveState();
    return { ok: true, id: cleanId, hardDelete: Boolean(hardDelete) };
  }

  function setNeverRecordTopics(topics) {
    if (!Array.isArray(topics)) throw new TypeError('topics must be an array');
    state.neverRecordTopics = [...new Set(topics.map((t) => String(t || '').trim()).filter(Boolean))].slice(0, 100);
    saveState();
    return { ok: true, neverRecordTopics: state.neverRecordTopics };
  }

  function listMemories({ category = '', provenance = '', includeForgotten = false, includeExpired = false } = {}) {
    if (category && !CATEGORY_SET.has(category)) {
      throw new TypeError(`category must be one of ${MEMORY_CATEGORIES.join(', ')}`);
    }
    if (provenance && !PROVENANCE_SET.has(provenance)) {
      throw new TypeError(`provenance must be one of ${MEMORY_PROVENANCES.join(', ')}`);
    }
    const nowMs = nowFn().getTime();
    const items = state.items.filter((x) => {
      if (!includeForgotten && x.forgotten) return false;
      if (!includeExpired && isExpired(x, nowMs)) return false;
      if (category && x.category !== category) return false;
      if (provenance && x.provenance !== provenance) return false;
      return true;
    });
    return { ok: true, items, neverRecordTopics: state.neverRecordTopics };
  }

  // StudyGuard 4.7 · 中文/跨语种混合检索（CJK bigram + 同义桥接 + 语义向量 + FTS5 + 来源可信度与时间衰减）
  function searchMemories(query, { limit = 8, queryEmbedding = null, category = '', includeExpired = false } = {}) {
    if (typeof limit !== 'number' || !Number.isInteger(limit) || limit <= 0 || limit > 50) {
      throw new RangeError('limit must be an integer between 1 and 50');
    }
    if (category && !CATEGORY_SET.has(category)) {
      throw new TypeError(`category must be one of ${MEMORY_CATEGORIES.join(', ')}`);
    }
    const cleanVec = validateEmbedding(queryEmbedding);
    const q = typeof query === 'string' ? query.trim() : '';
    if (!q && !cleanVec) return [];

    const nowMs = nowFn().getTime();
    const qTokens = tokenizeHybrid(q);
    const qLower = q.toLowerCase();

    const ftsHits = new Set();
    if (q && stateDb && typeof stateDb.searchFts === 'function') {
      const ftsRows = stateDb.searchFts(q, limit * 2) || [];
      for (const row of ftsRows) {
        if (row && row.id) ftsHits.add(row.id);
      }
    }

    const candidates = state.items.filter((x) => {
      if (!x || x.forgotten) return false;
      if (!includeExpired && isExpired(x, nowMs)) return false;
      if (category && x.category !== category) return false;
      return true;
    });

    const scored = [];
    for (const item of candidates) {
      const lower = String(item.summary || '').toLowerCase();
      const itemTokens = new Set(tokenizeHybrid(item.summary));

      // 1) 词法与跨语种桥接得分
      let lexicalScore = 0;
      if (qTokens.length > 0) {
        let hitWeight = 0;
        let totalWeight = 0;
        for (const tok of qTokens) {
          const isSyn = tok.startsWith('~syn:');
          const w = isSyn ? 0.45 : 1.0;
          totalWeight += w;
          if (itemTokens.has(tok) || (!isSyn && lower.includes(tok))) {
            hitWeight += w;
          }
        }
        lexicalScore = totalWeight > 0 ? hitWeight / totalWeight : 0;
        if (qLower.length >= 2 && lower.includes(qLower)) {
          lexicalScore = Math.min(1, lexicalScore + 0.35);
        }
      }

      // 2) 语义向量余弦相似度
      let semanticScore = 0;
      let hasSemantic = false;
      if (cleanVec && Array.isArray(item.embedding) && item.embedding.length === cleanVec.length) {
        semanticScore = Math.max(0, cosineSimilarity(cleanVec, item.embedding));
        hasSemantic = true;
      }

      // 3) FTS5 命中加成
      const ftsBoost = ftsHits.has(item.id) ? 0.18 : 0;

      const baseRelevance = hasSemantic
        ? (semanticScore * 0.58 + lexicalScore * 0.42 + ftsBoost)
        : (lexicalScore + ftsBoost);

      if (baseRelevance <= 0.05) continue;

      const provWeight = PROVENANCE_WEIGHTS[item.provenance] || 1;
      const conf = Number.isFinite(Number(item.confidence)) ? Number(item.confidence) : defaultConfidenceFor(item.provenance);
      const updatedMs = Date.parse(item.updatedAt || item.createdAt || '') || nowMs;
      const ageDays = Math.max(0, (nowMs - updatedMs) / 86_400_000);
      const recencyFactor = 0.8 + 0.2 * Math.exp(-ageDays / 60);
      const finalScore = Math.round(baseRelevance * provWeight * (0.65 + 0.35 * conf) * recencyFactor * 1000) / 1000;

      scored.push({
        item,
        score: finalScore,
        matchSignals: {
          lexical: Math.round(lexicalScore * 1000) / 1000,
          semantic: hasSemantic ? Math.round(semanticScore * 1000) / 1000 : null,
          fts: ftsHits.has(item.id),
        },
      });
    }

    return scored
      .sort((a, b) => b.score - a.score)
      .slice(0, limit)
      .map(({ item, score, matchSignals }) => ({
        ...item,
        score,
        matchSignals,
        promptTag: item.provenance === 'user_confirmed' ? '[用户确认事实]' : (item.provenance === 'evidence_verified' ? '[成果验证事实]' : '[系统观察假设]'),
      }));
  }

  async function searchMemoriesHybrid(query, { limit = 8, embedFn = null, category = '', includeExpired = false } = {}) {
    let queryEmbedding = null;
    if (typeof embedFn === 'function' && typeof query === 'string' && query.trim()) {
      const vec = await embedFn(query.trim());
      if (Array.isArray(vec) && vec.length > 0) queryEmbedding = vec;
    }
    return searchMemories(query, { limit, queryEmbedding, category, includeExpired });
  }

  function reload() {
    state = loadState();
    temporal?.reconcile();
    return listMemories();
  }

  return {
    temporal,
    addMemory,
    confirmMemory,
    correctMemory,
    updateMemory,
    indexMemoryEmbedding,
    pruneExpiredMemories,
    forgetMemory,
    setNeverRecordTopics,
    listMemories,
    searchMemories,
    searchMemoriesHybrid,
    isTopicForbidden,
    reload,
    filePath,
  };
}

// The local UI can state or correct its own memory, never forge observations or evidence.
export function temporalMemoryAction(memoryStore, body) {
  const temporal = memoryStore?.temporal;
  if (!temporal) return { ok: false, error: 'unavailable' };
  const fields = {
    remember: ['type', 'summary', 'validFrom', 'expiresAt'],
    review: ['query', 'limit'],
    disable: ['id', 'token', 'confirmed'],
    correct: ['id', 'token', 'confirmed', 'summary'],
    forget: ['id', 'token', 'confirmed'],
    search: ['query', 'type', 'limit', 'includeInferred'],
    relate: ['fromId', 'toId', 'kind'],
    migrate: ['ids'],
  };
  if (body?.consent !== true || typeof body.action !== 'string' || !Object.hasOwn(fields, body.action)
      || Object.keys(body).some(key => !['action', 'consent', ...fields[body.action]].includes(key))) {
    return { ok: false, error: 'invalid' };
  }
  try {
    const action = body.action;
    if (action === 'remember') return { ok: true, item: temporal.remember({ ...body, provenance: 'user_stated' }) };
    if (action === 'correct') return { ok: true, item: temporal.correct(body) };
    if (action === 'relate') return { ok: true, relation: temporal.relate(body) };
    return { ok: true, ...temporal[action](body) };
  } catch (error) {
    if (error.message === 'conflict') return { ok: false, error: 'conflict' };
    return { ok: false, error: error instanceof TypeError ? 'invalid' : 'unavailable' };
  }
}
