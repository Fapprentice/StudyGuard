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

  function close() {
    db.close();
  }

  return { db, getJson, setJson, deleteKey, appendEvent, listEvents, transaction, importJsonFiles, close };
}
