// StudyGuard 4.0 · Node 24 原生 SQLite 事务状态库（零第三方依赖，WAL 模式）
// 为 app-guard 提供单事务跨实体原子写入、事件流索引与 JSON 存量文件镜像迁移底座

import { DatabaseSync } from 'node:sqlite';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

export function openStateDb(dbPath) {
  if (typeof dbPath !== 'string' || !dbPath.trim()) {
    throw new TypeError('openStateDb requires a non-empty dbPath');
  }
  if (dbPath !== ':memory:') {
    mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true });
  }
  const db = new DatabaseSync(dbPath);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS kv_store (
      key TEXT PRIMARY KEY,
      value_json TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS state_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      kind TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_state_events_kind_id ON state_events(kind, id DESC);
    CREATE VIRTUAL TABLE IF NOT EXISTS fts_docs USING fts5(
      doc_id UNINDEXED,
      kind UNINDEXED,
      title,
      body,
      tokenize = 'unicode61'
    );
    CREATE TABLE IF NOT EXISTS embeddings (
      id TEXT PRIMARY KEY,
      model TEXT NOT NULL,
      text_hash TEXT NOT NULL,
      vector_json TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_embeddings_model ON embeddings(model);
  `);

  const getStmt = db.prepare('SELECT value_json FROM kv_store WHERE key = ?');
  const setStmt = db.prepare(`
    INSERT INTO kv_store (key, value_json, updated_at) VALUES (?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at
  `);
  const delStmt = db.prepare('DELETE FROM kv_store WHERE key = ?');
  const insertEventStmt = db.prepare('INSERT INTO state_events (kind, payload_json, created_at) VALUES (?, ?, ?)');
  const listEventsStmt = db.prepare('SELECT id, kind, payload_json, created_at FROM state_events WHERE kind = ? ORDER BY id DESC LIMIT ?');
  const listAllEventsStmt = db.prepare('SELECT id, kind, payload_json, created_at FROM state_events ORDER BY id DESC LIMIT ?');
  const deleteFtsStmt = db.prepare('DELETE FROM fts_docs WHERE doc_id = ?');
  const insertFtsStmt = db.prepare('INSERT INTO fts_docs (doc_id, kind, title, body) VALUES (?, ?, ?, ?)');
  const searchFtsAllStmt = db.prepare(
    'SELECT doc_id, kind, title, body, bm25(fts_docs) AS rank FROM fts_docs WHERE fts_docs MATCH ? ORDER BY rank ASC LIMIT ?'
  );
  const searchFtsKindStmt = db.prepare(
    'SELECT doc_id, kind, title, body, bm25(fts_docs) AS rank FROM fts_docs WHERE fts_docs MATCH ? AND kind = ? ORDER BY rank ASC LIMIT ?'
  );
  const setEmbeddingStmt = db.prepare(`
    INSERT INTO embeddings (id, model, text_hash, vector_json, updated_at) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      model = excluded.model,
      text_hash = excluded.text_hash,
      vector_json = excluded.vector_json,
      updated_at = excluded.updated_at
  `);
  const getEmbeddingStmt = db.prepare('SELECT id, model, text_hash, vector_json, updated_at FROM embeddings WHERE id = ?');
  const listEmbeddingsStmt = db.prepare('SELECT id, model, text_hash, vector_json, updated_at FROM embeddings');
  const listEmbeddingsByModelStmt = db.prepare('SELECT id, model, text_hash, vector_json, updated_at FROM embeddings WHERE model = ?');
  const countKvStmt = db.prepare('SELECT COUNT(*) AS n FROM kv_store');
  const countEventsStmt = db.prepare('SELECT COUNT(*) AS n FROM state_events');
  const countFtsStmt = db.prepare('SELECT COUNT(*) AS n FROM fts_docs');
  const countEmbStmt = db.prepare('SELECT COUNT(*) AS n FROM embeddings');

  function assertKey(key) {
    if (typeof key !== 'string' || !key.trim()) throw new TypeError('State key must be a non-empty string');
  }

  function getJson(key, fallback = null) {
    assertKey(key);
    const row = getStmt.get(key);
    if (!row) return fallback;
    return JSON.parse(row.value_json);
  }

  function setJson(key, value) {
    assertKey(key);
    if (value === undefined) throw new TypeError('State value cannot be undefined');
    setStmt.run(key, JSON.stringify(value), new Date().toISOString());
  }

  function deleteKey(key) {
    assertKey(key);
    delStmt.run(key);
  }

  function appendEvent(kind, payload = {}) {
    if (typeof kind !== 'string' || !kind.trim()) throw new TypeError('Event kind must be a non-empty string');
    const now = new Date().toISOString();
    const res = insertEventStmt.run(kind.trim(), JSON.stringify(payload), now);
    return { id: Number(res.lastInsertRowid), kind: kind.trim(), payload, createdAt: now };
  }

  function listEvents({ kind = '', limit = 50 } = {}) {
    const lim = Math.max(1, Math.min(500, Number(limit) || 50));
    const rows = kind ? listEventsStmt.all(kind, lim) : listAllEventsStmt.all(lim);
    return rows.map((r) => ({
      id: r.id,
      kind: r.kind,
      payload: JSON.parse(r.payload_json),
      createdAt: r.created_at,
    }));
  }

  function transaction(fn) {
    if (typeof fn !== 'function') throw new TypeError('transaction requires a callback function');
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  function importJsonFiles(dataDir, keys = ['profile', 'quests', 'monthly', 'learning-path', 'evolution-state']) {
    if (typeof dataDir !== 'string' || !dataDir.trim()) throw new TypeError('dataDir is required');
    const imported = [];
    transaction(() => {
      for (const key of keys) {
        const filePath = path.join(dataDir, `${key}.json`);
        if (!existsSync(filePath)) continue;
        const parsed = JSON.parse(readFileSync(filePath, 'utf8'));
        setJson(key, parsed);
        imported.push(key);
      }
    });
    return imported;
  }

  function buildFtsQuery(rawQuery) {
    const terms = String(rawQuery || '')
      .replace(/["'*()[\]{}^~:\\/+-]/g, ' ')
      .split(/\s+/)
      .map((t) => t.trim())
      .filter((t) => t.length >= 2)
      .slice(0, 12);
    if (!terms.length) return '';
    return terms.map((t) => `"${t}"`).join(' OR ');
  }

  function upsertSearchDoc(id, { kind = 'artifact', title = '', body = '' } = {}) {
    assertKey(id);
    const k = String(kind || 'artifact').trim() || 'artifact';
    deleteFtsStmt.run(id);
    insertFtsStmt.run(id, k, String(title || ''), String(body || ''));
  }

  function deleteSearchDoc(id) {
    assertKey(id);
    deleteFtsStmt.run(id);
  }

  function searchDocs(query, { kind = '', limit = 10 } = {}) {
    const ftsQuery = buildFtsQuery(query);
    if (!ftsQuery) return [];
    const lim = Math.max(1, Math.min(100, Number(limit) || 10));
    const rows = kind
      ? searchFtsKindStmt.all(ftsQuery, String(kind), lim)
      : searchFtsAllStmt.all(ftsQuery, lim);
    return rows.map((r) => ({
      id: r.doc_id,
      kind: r.kind,
      title: r.title,
      body: r.body,
      rank: Number(r.rank),
    }));
  }

  function setEmbedding(id, { model, textHash, vector } = {}) {
    assertKey(id);
    if (typeof model !== 'string' || !model.trim()) throw new TypeError('Embedding model must be a non-empty string');
    if (typeof textHash !== 'string' || !textHash.trim()) throw new TypeError('Embedding textHash must be a non-empty string');
    if (!Array.isArray(vector) || vector.length === 0 || !vector.every((v) => Number.isFinite(Number(v)))) {
      throw new TypeError('Embedding vector must be a non-empty array of finite numbers');
    }
    const cleanVec = vector.map((v) => Number(v));
    setEmbeddingStmt.run(id, model.trim(), textHash.trim(), JSON.stringify(cleanVec), new Date().toISOString());
  }

  function getEmbedding(id, { model = '', textHash = '' } = {}) {
    assertKey(id);
    const row = getEmbeddingStmt.get(id);
    if (!row) return null;
    if (model && row.model !== model) return null;
    if (textHash && row.text_hash !== textHash) return null;
    return {
      id: row.id,
      model: row.model,
      textHash: row.text_hash,
      vector: JSON.parse(row.vector_json),
      updatedAt: row.updated_at,
    };
  }

  function listEmbeddings({ model = '' } = {}) {
    const rows = model ? listEmbeddingsByModelStmt.all(String(model)) : listEmbeddingsStmt.all();
    return rows.map((r) => ({
      id: r.id,
      model: r.model,
      textHash: r.text_hash,
      vector: JSON.parse(r.vector_json),
      updatedAt: r.updated_at,
    }));
  }

  function stats() {
    return {
      kvCount: Number(countKvStmt.get().n || 0),
      eventCount: Number(countEventsStmt.get().n || 0),
      ftsCount: Number(countFtsStmt.get().n || 0),
      embeddingCount: Number(countEmbStmt.get().n || 0),
    };
  }

  function close() {
    db.close();
  }

  return {
    db,
    getJson,
    setJson,
    deleteKey,
    appendEvent,
    listEvents,
    transaction,
    importJsonFiles,
    upsertSearchDoc,
    deleteSearchDoc,
    searchDocs,
    setEmbedding,
    getEmbedding,
    listEmbeddings,
    stats,
    close,
  };
}
