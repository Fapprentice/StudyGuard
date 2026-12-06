import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import path from 'node:path';

export function openDb(file) {
  mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    CREATE TABLE IF NOT EXISTS usage (
      device_id TEXT NOT NULL,
      date TEXT NOT NULL,
      package TEXT NOT NULL,
      epoch TEXT NOT NULL,
      label TEXT NOT NULL DEFAULT '',
      foreground_sec INTEGER NOT NULL DEFAULT 0,
      launches INTEGER NOT NULL DEFAULT 0,
      last_event_at TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL,
      PRIMARY KEY (device_id, date, package, epoch)
    );
    CREATE TABLE IF NOT EXISTS batches (
      batch_id TEXT PRIMARY KEY,
      device_id TEXT NOT NULL,
      rows INTEGER NOT NULL,
      received_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS nonces (
      device_id TEXT NOT NULL,
      nonce TEXT NOT NULL,
      seen_at INTEGER NOT NULL,
      PRIMARY KEY (device_id, nonce)
    );
    CREATE TABLE IF NOT EXISTS quota_state (
      device_id TEXT PRIMARY KEY,
      payload TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS health (
      batch_id TEXT PRIMARY KEY,
      device_id TEXT NOT NULL,
      captured_at TEXT NOT NULL,
      payload TEXT NOT NULL,
      received_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS pending_commands (
      id TEXT PRIMARY KEY,
      cmd TEXT NOT NULL,
      payload TEXT NOT NULL,
      device_id TEXT NOT NULL,
      ts_ms INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS usage_by_date ON usage(date);
    CREATE INDEX IF NOT EXISTS batches_by_time ON batches(received_at);
    CREATE INDEX IF NOT EXISTS health_by_device_time ON health(device_id, captured_at);
    CREATE INDEX IF NOT EXISTS commands_by_time ON pending_commands(ts_ms);
  `);
  return db;
}

export function upsertUsage(db, deviceId, epoch, row) {
  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO usage (device_id, date, package, epoch, label, foreground_sec, launches, last_event_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(device_id, date, package, epoch) DO UPDATE SET
      label = excluded.label,
      foreground_sec = MAX(usage.foreground_sec, excluded.foreground_sec),
      launches = MAX(usage.launches, excluded.launches),
      last_event_at = CASE WHEN excluded.last_event_at > usage.last_event_at THEN excluded.last_event_at ELSE usage.last_event_at END,
      updated_at = excluded.updated_at
  `).run(
    deviceId,
    row.date,
    row.package,
    epoch,
    row.label || '',
    row.foregroundSec,
    row.launches,
    row.lastEventAt || '',
    now,
  );
}

export function recordBatch(db, batchId, deviceId, rows) {
  const r = db.prepare(
    'INSERT OR IGNORE INTO batches (batch_id, device_id, rows, received_at) VALUES (?, ?, ?, ?)'
  ).run(batchId, deviceId, rows, new Date().toISOString());
  return Number(r.changes) > 0;
}

export function pullUsage(db, { since, until, device }) {
  const base = `SELECT device_id, date, package, epoch, label, foreground_sec, launches, last_event_at
                FROM usage WHERE date >= ? AND date <= ?`;
  const stmt = device
    ? db.prepare(base + ' AND device_id = ? ORDER BY date, device_id, package LIMIT 5000')
    : db.prepare(base + ' ORDER BY date, device_id, package LIMIT 5000');
  const rows = device ? stmt.all(since, until, device) : stmt.all(since, until);
  return rows.map((r) => ({
    device: r.device_id,
    date: r.date,
    package: r.package,
    epoch: r.epoch,
    label: r.label,
    foregroundSec: Number(r.foreground_sec),
    launches: Number(r.launches),
    lastEventAt: r.last_event_at,
  }));
}

export function rememberNonce(db, deviceId, nonce, seenAt) {
  const r = db.prepare(
    'INSERT OR IGNORE INTO nonces (device_id, nonce, seen_at) VALUES (?, ?, ?)'
  ).run(deviceId, nonce, seenAt);
  return Number(r.changes) > 0;
}

export function upsertQuota(db, deviceId, payload) {
  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO quota_state (device_id, payload, updated_at) VALUES (?, ?, ?)
    ON CONFLICT(device_id) DO UPDATE SET payload = excluded.payload, updated_at = excluded.updated_at
  `).run(deviceId, JSON.stringify(payload), now);
  return now;
}

export function getQuota(db, deviceId) {
  const row = db.prepare('SELECT payload, updated_at FROM quota_state WHERE device_id = ?').get(deviceId);
  if (!row) return null;
  let quota = null;
  try { quota = JSON.parse(row.payload); } catch {}
  return { quota, updatedAt: row.updated_at };
}

export function recordHealth(db, { batchId, deviceId, capturedAt, payload }) {
  const r = db.prepare(`
    INSERT OR IGNORE INTO health (batch_id, device_id, captured_at, payload, received_at)
    VALUES (?, ?, ?, ?, ?)
  `).run(batchId, deviceId, capturedAt, JSON.stringify(payload), new Date().toISOString());
  return Number(r.changes) > 0;
}

export function pullHealth(db, { since, until, device, limit = 200 }) {
  const base = `SELECT batch_id, device_id, captured_at, payload, received_at
                FROM health WHERE captured_at >= ? AND captured_at <= ?`;
  const stmt = device
    ? db.prepare(base + ' AND device_id = ? ORDER BY captured_at ASC LIMIT ?')
    : db.prepare(base + ' ORDER BY captured_at ASC LIMIT ?');
  const rows = device ? stmt.all(since, until, device, limit) : stmt.all(since, until, limit);
  return rows.map((r) => {
    let payload = {};
    try { payload = JSON.parse(r.payload); } catch {}
    return {
      device: r.device_id,
      batchId: r.batch_id,
      capturedAt: r.captured_at,
      receivedAt: r.received_at,
      metrics: payload.metrics || {},
      quota: payload.quota || null,
    };
  });
}

export function enqueueCommand(db, { id, cmd, payload, deviceId, tsMs }) {
  db.prepare('INSERT INTO pending_commands (id, cmd, payload, device_id, ts_ms) VALUES (?, ?, ?, ?, ?)')
    .run(id, cmd, JSON.stringify(payload), deviceId, tsMs);
  db.prepare('DELETE FROM pending_commands WHERE id IN (SELECT id FROM pending_commands ORDER BY ts_ms DESC, rowid DESC LIMIT -1 OFFSET 50)').run();
}

export function pullCommands(db, { sinceMs, cutoffMs }) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const rows = db.prepare('SELECT id, cmd, payload, device_id, ts_ms FROM pending_commands WHERE ts_ms >= ? AND ts_ms <= ? ORDER BY ts_ms, rowid').all(sinceMs, cutoffMs);
    const remove = db.prepare('DELETE FROM pending_commands WHERE id = ?');
    for (const row of rows) remove.run(row.id);
    db.exec('COMMIT');
    return rows.map((row) => ({
      id: row.id,
      device: row.device_id,
      action: row.cmd,
      payload: JSON.parse(row.payload),
      ts: new Date(row.ts_ms).toISOString(),
    }));
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export function prune(db, retentionDays = 45, clockSkewSec = 300) {
  const cutoffDate = new Date(Date.now() - retentionDays * 86400000).toISOString().slice(0, 10);
  const cutoffTime = new Date(Date.now() - retentionDays * 86400000).toISOString();
  const nonceWindowSec = Math.max(600, Math.ceil(Number(clockSkewSec) || 300) * 2);
  const nonceCutoff = Math.floor(Date.now() / 1000) - nonceWindowSec;
  db.prepare('DELETE FROM usage WHERE date < ?').run(cutoffDate);
  db.prepare('DELETE FROM batches WHERE received_at < ?').run(cutoffTime);
  db.prepare('DELETE FROM health WHERE captured_at < ?').run(cutoffTime);
  db.prepare('DELETE FROM nonces WHERE seen_at < ?').run(nonceCutoff);
  db.prepare('DELETE FROM pending_commands WHERE ts_ms < ?').run(Date.now() - 24 * 3600_000);
}
