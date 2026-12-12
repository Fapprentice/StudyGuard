// StudyGuard 4.3 · 五类长期记忆底座（目标 / 偏好 / 能力 / 规律 / 经历）
// 严格分离「用户确认事实」与「系统/AI 推断假设」，支持查看、修改、遗忘与禁止记录黑名单。

import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export const MEMORY_CATEGORIES = Object.freeze(['goal', 'preference', 'capability', 'pattern', 'episode']);
export const MEMORY_PROVENANCES = Object.freeze(['user_confirmed', 'evidence_verified', 'ai_inferred']);

const CATEGORY_SET = new Set(MEMORY_CATEGORIES);
const PROVENANCE_SET = new Set(MEMORY_PROVENANCES);

function defaultState() {
  return {
    version: 1,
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

  function loadState() {
    if (existsSync(filePath)) {
      const parsed = JSON.parse(readFileSync(filePath, 'utf8'));
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('corrupted memory-store.json');
      }
      return {
        version: 1,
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
    if (stateDb && typeof stateDb.setJson === 'function') {
      stateDb.setJson('memory_store', state);
    }
  }

  function syncFtsItem(item) {
    if (!stateDb || typeof stateDb.indexDoc !== 'function') return;
    if (item.forgotten) {
      if (typeof stateDb.removeDoc === 'function') stateDb.removeDoc(item.id);
      return;
    }
    stateDb.indexDoc(item.id, `memory_${item.category}`, item.category, item.summary);
  }

  function isTopicForbidden(text) {
    const lower = String(text || '').toLowerCase();
    return state.neverRecordTopics.some((topic) => topic && lower.includes(topic.toLowerCase()));
  }

  function addMemory({ category, provenance = 'ai_inferred', summary, evidenceIds = [], locked = false } = {}) {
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
    if (isTopicForbidden(cleanSummary)) {
      return { ok: false, blocked: true, reason: 'topic_forbidden' };
    }
    const nowIso = nowFn().toISOString();
    const item = {
      id: 'mem_' + randomUUID().replace(/-/g, '').slice(0, 10),
      category,
      provenance,
      summary: cleanSummary,
      evidenceIds: Array.isArray(evidenceIds) ? evidenceIds.map((x) => String(x)).filter(Boolean).slice(0, 20) : [],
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
      item.summary = clean;
    }
    item.provenance = 'user_confirmed';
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
      item.summary = clean;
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

  function listMemories({ category = '', provenance = '', includeForgotten = false } = {}) {
    if (category && !CATEGORY_SET.has(category)) {
      throw new TypeError(`category must be one of ${MEMORY_CATEGORIES.join(', ')}`);
    }
    if (provenance && !PROVENANCE_SET.has(provenance)) {
      throw new TypeError(`provenance must be one of ${MEMORY_PROVENANCES.join(', ')}`);
    }
    const items = state.items.filter((x) => {
      if (!includeForgotten && x.forgotten) return false;
      if (category && x.category !== category) return false;
      if (provenance && x.provenance !== provenance) return false;
      return true;
    });
    return { ok: true, items, neverRecordTopics: state.neverRecordTopics };
  }

  function searchMemories(query, { limit = 8 } = {}) {
    if (typeof limit !== 'number' || !Number.isInteger(limit) || limit <= 0 || limit > 50) {
      throw new RangeError('limit must be an integer between 1 and 50');
    }
    const q = typeof query === 'string' ? query.trim().toLowerCase() : '';
    if (!q) return [];
    const tokens = q.split(/\s+/).filter(Boolean);
    return state.items
      .filter((x) => !x.forgotten)
      .map((x) => {
        const lower = x.summary.toLowerCase();
        const hits = tokens.reduce((acc, tok) => acc + (lower.includes(tok) ? 1 : 0), 0);
        return { item: x, hits };
      })
      .filter((x) => x.hits > 0)
      .sort((a, b) => b.hits - a.hits)
      .slice(0, limit)
      .map(({ item }) => ({
        ...item,
        promptTag: item.provenance === 'user_confirmed' ? '[用户确认事实]' : (item.provenance === 'evidence_verified' ? '[成果验证事实]' : '[系统观察假设]'),
      }));
  }

  function reload() {
    state = loadState();
    return listMemories();
  }

  return {
    addMemory,
    confirmMemory,
    updateMemory,
    forgetMemory,
    setNeverRecordTopics,
    listMemories,
    searchMemories,
    reload,
    filePath,
  };
}
