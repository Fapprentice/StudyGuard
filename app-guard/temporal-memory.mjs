// Local-only, opt-in. No background ingestion, LLM calls, or shared search-doc index.
import { createHash, randomUUID } from 'node:crypto';

const types = ['working', 'episodic', 'semantic', 'procedural', 'stage'];
const sources = ['user_stated', 'observed', 'ai_inferred'];
const categoryMap = { goal: 'stage', episode: 'episodic', preference: 'semantic',
  capability: 'semantic', pattern: 'semantic' };
const sourceMap = { user_confirmed: 'user_stated', evidence_verified: 'observed', ai_inferred: 'ai_inferred' };
const day = 86400000;

function check(valid) {
  if (!valid) throw new TypeError('invalid');
}
function available(valid) {
  if (!valid) throw new Error('conflict');
}
function iso(value) {
  check(typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d{1,3})?)?(Z|[+-]\d\d:\d\d)$/.test(value)
    && Number.isFinite(Date.parse(value)) && new Date(value.slice(0, 10)).toISOString().slice(0, 10) === value.slice(0, 10));
  return new Date(value).toISOString();
}

export function createTemporalMemory({ stateDb, nowFn = () => new Date(), legacy = () => [],
  forbidden = () => false, tokenize = text => text.toLowerCase().split(/\s+/), similarity = null }) {
  const { db } = stateDb;
  const exists = () => Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='temporal_items'").get());
  function write(input, fn) {
    check(input?.consent === true);
    return stateDb.transaction(() => {
      if (!exists()) db.exec(`
        CREATE TABLE temporal_items(
          id TEXT PRIMARY KEY, lineage TEXT NOT NULL, legacyId TEXT, type TEXT NOT NULL,
          provenance TEXT NOT NULL, summary TEXT NOT NULL, evidenceIds TEXT NOT NULL,
          validFrom TEXT NOT NULL, expiresAt TEXT, createdAt TEXT NOT NULL, supersedes TEXT UNIQUE
        );
        CREATE TABLE temporal_relations(
          fromId TEXT NOT NULL, toId TEXT NOT NULL, kind TEXT NOT NULL, createdAt TEXT NOT NULL,
          PRIMARY KEY(fromId,toId,kind)
        );
        CREATE VIRTUAL TABLE temporal_text USING fts5(id UNINDEXED,words);
      `);
      return fn(nowFn().toISOString());
    });
  }

  function insert(input, now, prior = null, source = null) {
    const { type, provenance, evidenceIds = [] } = input;
    check(types.includes(type) && sources.includes(provenance));
    check(typeof input.summary === 'string');
    const summary = input.summary.trim();
    check(summary && summary.length <= 320 && !summary.includes('\0') && !forbidden(summary));
    check(Array.isArray(evidenceIds) && evidenceIds.length <= 20 &&
      evidenceIds.every(id => typeof id === 'string' && /^[\w:.-]{1,128}$/.test(id)));
    check(provenance !== 'observed' || evidenceIds.length > 0 || source);
    // A repeated automatic import of the same evidence set is not a new
    // observation. Do not suppress a new explicit user statement or other sources.
    if (!source && provenance !== 'user_stated' && evidenceIds.length) {
      const key = JSON.stringify([...new Set(evidenceIds)].sort());
      const blocked = db.prepare(`SELECT original.evidenceIds FROM temporal_items original
        JOIN temporal_items latest ON latest.lineage=original.lineage
        JOIN temporal_relations marker ON marker.fromId=latest.id AND marker.toId=latest.id
        WHERE marker.kind='disabled' AND original.type=? AND original.legacyId IS NULL`).all(type);
      available(!blocked.some(r => JSON.stringify(JSON.parse(r.evidenceIds).sort()) === key));
    }
    const validFrom = input.validFrom === undefined ? now : iso(input.validFrom);
    const expiresAt = input.expiresAt !== undefined ? iso(input.expiresAt)
      : type === 'working' ? new Date(Date.parse(validFrom) + day).toISOString() : null;
    check(!expiresAt || (expiresAt > validFrom && expiresAt > now));
    const id = randomUUID();
    const item = { id, type, provenance, summary, evidenceIds: [...new Set(evidenceIds)],
      validFrom, expiresAt, createdAt: now, supersedes: prior?.id || null };
    db.prepare('INSERT INTO temporal_items VALUES(?,?,?,?,?,?,?,?,?,?,?)').run(
      id, prior?.lineage || id, source?.id || prior?.legacyId || null, type, provenance,
      summary, JSON.stringify(item.evidenceIds), validFrom, expiresAt, now, item.supersedes);
    db.prepare('INSERT INTO temporal_text(id,words) VALUES(?,?)').run(id, tokenize(summary).join(' '));
    if (prior) db.prepare("INSERT INTO temporal_relations VALUES(?,?,'supersedes',?)").run(id, prior.id, now);
    return item;
  }

  // One current revision per lineage, including inactive rows only for the
  // explicit local inspector. A self-edge is an internal lifecycle marker;
  // the public relate() operation cannot create it.
  const current = `SELECT t.*, EXISTS(SELECT 1 FROM temporal_relations d
      WHERE d.fromId=t.id AND d.toId=t.id AND d.kind='disabled') AS disabled
    FROM temporal_items t WHERE NOT EXISTS(SELECT 1 FROM temporal_items n WHERE n.supersedes=t.id)`;

  function describe(row, now) {
    const legacyItem = row.legacyId !== null;
    const status = row.disabled ? 'disabled' : row.expiresAt && row.expiresAt <= now ? 'expired'
      : row.validFrom > now ? 'scheduled' : row.provenance === 'ai_inferred' ? 'inferred' : 'active';
    const editable = !legacyItem && (status === 'active' || status === 'inferred');
    const item = {
      id: row.id, type: row.type, provenance: row.provenance,
      summary: row.disabled ? '' : row.summary, validFrom: row.validFrom,
      expiresAt: row.expiresAt, createdAt: row.createdAt, status, legacy: legacyItem,
      canDisable: editable || (!legacyItem && status === 'scheduled'),
      canCorrect: editable, canForget: editable,
    };
    item.token = createHash('sha256').update(JSON.stringify(item)).digest('hex');
    return item;
  }

  function review({ consent, query = '', limit = 8 } = {}) {
    check(consent === true && typeof query === 'string' && query.length <= 320
      && Number.isInteger(limit) && limit > 0 && limit <= 20);
    const items = [];
    if (!exists()) return { items, hasMore: false };
    const now = nowFn().toISOString();
    const needle = query.trim().toLowerCase();
    const originals = new Map(legacy().map(r => [r.id, r]));
    for (const row of db.prepare(current + ' ORDER BY t.createdAt DESC, t.rowid DESC').iterate()) {
      if (forbidden(row.summary) || (row.legacyId && !sourceValid(row, originals.get(row.legacyId), now))) continue;
      const item = describe(row, now);
      if (needle && !item.summary.toLowerCase().includes(needle)) continue;
      if (items.length === limit) return { items, hasMore: true };
      items.push(item);
    }
    return { items, hasMore: false };
  }

  function sourceValid(row, original, now) {
    if (!original || original.forgotten || forbidden(original.summary)
      || (original.expiresAt && !(Date.parse(original.expiresAt) > Date.parse(now)))) return false;
    const initial = row.supersedes ? db.prepare('SELECT * FROM temporal_items WHERE id=?').get(row.lineage) : row;
    return initial && initial.summary === original.summary && initial.provenance === sourceMap[original.provenance];
  }

  function selected(input, now, permission) {
    check(input.confirmed === true && typeof input.id === 'string' && input.id.length > 0
      && typeof input.token === 'string' && /^[a-f0-9]{64}$/.test(input.token));
    const row = db.prepare(current + ' AND t.id=?').get(input.id);
    available(row && !row.legacyId && !forbidden(row.summary));
    const item = describe(row, now);
    available(item[permission] && item.token === input.token);
    return row;
  }

  function disable(input) {
    return write(input, now => {
      const row = selected(input, now, 'canDisable');
      db.prepare("INSERT INTO temporal_relations VALUES(?,?,'disabled',?)").run(row.id, row.id, now);
      db.prepare('DELETE FROM temporal_text WHERE id IN (SELECT id FROM temporal_items WHERE lineage=?)').run(row.lineage);
      // Older builds do not understand the marker; expiry also stops their recall.
      db.prepare('UPDATE temporal_items SET expiresAt=? WHERE id=?').run(now, row.id);
      return { disabled: true };
    });
  }

  function active(now) {
    return db.prepare(`SELECT * FROM temporal_items t WHERE validFrom <= ?
      AND (expiresAt IS NULL OR expiresAt > ?)
      AND NOT EXISTS(SELECT 1 FROM temporal_items n WHERE n.supersedes=t.id)
      AND NOT EXISTS(SELECT 1 FROM temporal_relations d WHERE d.fromId=t.id AND d.toId=t.id AND d.kind='disabled')
      ORDER BY validFrom DESC, rowid DESC`).all(now, now).filter(r => !forbidden(r.summary));
  }

  function correct(input) {
    return write(input, now => {
      const prior = selected(input, now, 'canCorrect');
      // Manual correction does not inherit a verification badge, stale vectors or evidence.
      return insert({ type: prior.type, provenance: 'user_stated', summary: input.summary,
        expiresAt: prior.expiresAt || undefined }, now, prior);
    });
  }

  function relate(input) {
    return write(input, now => {
      const { fromId, toId, kind } = input;
      check(fromId !== toId && ['related_to', 'supports'].includes(kind));
      const ids = new Set(active(now).map(r => r.id));
      available(ids.has(fromId) && ids.has(toId));
      db.prepare('INSERT OR IGNORE INTO temporal_relations VALUES(?,?,?,?)').run(fromId, toId, kind, now);
      return { fromId, toId, kind };
    });
  }

  function erase(lineage) {
    const ids = 'SELECT id FROM temporal_items WHERE lineage=?';
    db.prepare(`DELETE FROM temporal_relations WHERE fromId IN (${ids}) OR toId IN (${ids})`).run(lineage, lineage);
    db.prepare(`DELETE FROM temporal_text WHERE id IN (${ids})`).run(lineage);
    db.prepare('DELETE FROM temporal_items WHERE lineage=?').run(lineage);
  }

  function forget(input) {
    return write(input, now => {
      const row = selected(input, now, 'canForget');
      erase(row.lineage);
      return { ok: true };
    });
  }

  // Invalidating a legacy source never imports replacement text without separate consent.
  function reconcile() {
    if (!exists()) return;
    const byId = new Map(legacy().map(r => [r.id, r]));
    const remove = new Set();
    for (const row of db.prepare('SELECT * FROM temporal_items').all()) {
      if (forbidden(row.summary)) remove.add(row.lineage);
      if (!row.legacyId || row.supersedes) continue;
      const original = byId.get(row.legacyId);
      if (!original || original.forgotten || original.summary !== row.summary ||
          sourceMap[original.provenance] !== row.provenance) remove.add(row.lineage);
    }
    if (remove.size) stateDb.transaction(() => remove.forEach(erase));
  }

  function migrate(input) {
    return write(input, now => {
      check(Array.isArray(input.ids) && input.ids.length && input.ids.length <= 50);
      const byId = new Map(legacy().map(r => [r.id, r]));
      let imported = 0;
      for (const id of new Set(input.ids)) {
        const src = byId.get(id);
        available(src && !src.forgotten && !forbidden(src.summary) && (!src.expiresAt || iso(src.expiresAt) > now));
        if (db.prepare('SELECT 1 FROM temporal_items WHERE legacyId=?').get(id)) continue;
        insert({ summary: src.summary, type: categoryMap[src.category], provenance: sourceMap[src.provenance],
          evidenceIds: src.evidenceIds || [], validFrom: src.updatedAt || src.createdAt,
          expiresAt: src.expiresAt || undefined }, now, null, src);
        imported++;
      }
      return { imported };
    });
  }

  function search({ consent, query = '', type = '', limit = 8, includeInferred = false, queryEmbedding = null } = {}) {
    check(consent === true && typeof query === 'string' && query.length <= 320 &&
      (type === '' || types.includes(type)) && Number.isInteger(limit) && limit >= 1 && limit <= 50 &&
      typeof includeInferred === 'boolean');
    if (!exists()) return { items: [], relations: [] };
    const now = nowFn().toISOString();
    const needle = query.trim().toLowerCase();
    const terms = tokenize(needle).filter(t => /[\p{L}\p{N}]/u.test(t)).slice(0, 32);
    const hits = new Set();
    if (terms.length) {
      const expr = terms.map(t => '"' + t.replaceAll('"', '""') + '"').join(' OR ');
      for (const r of db.prepare('SELECT id FROM temporal_text WHERE temporal_text MATCH ?').all(expr)) hits.add(r.id);
    }
    const source = new Map(legacy().map(r => [r.id, r]));
    const ranked = [];
    for (const row of active(now)) {
      if ((type && type !== row.type) || (!includeInferred && row.provenance === 'ai_inferred')) continue;
      const { lineage, legacyId, ...item } = row;
      const original = legacyId ? source.get(legacyId) : null;
      if (legacyId && !sourceValid(row, original, now)) continue;
      // No vector copies: only reuse an existing embedding for the unchanged imported source.
      const vec = !item.supersedes && original?.embedding;
      const semantic = similarity && queryEmbedding && vec?.length === queryEmbedding.length
        ? Math.max(0, similarity(queryEmbedding, vec)) : 0;
      const text = needle && item.summary.toLowerCase().includes(needle) ? 1 : hits.has(item.id) ? 0.65 : 0;
      if ((needle || queryEmbedding) && !text && semantic < 0.5) continue;
      const days = (Date.parse(now) - Date.parse(item.validFrom)) / day;
      const score = text + 0.5 * semantic + 0.25 / (1 + days / 30);
      ranked.push({ ...item, evidenceIds: JSON.parse(item.evidenceIds), score });
    }
    // Stable sort keeps the SQL ordering for same-time ties.
    const items = ranked.sort((a, b) => b.score - a.score).slice(0, limit);
    const ids = new Set(items.map(r => r.id));
    const relations = db.prepare('SELECT * FROM temporal_relations ORDER BY rowid').all()
      .filter(r => ids.has(r.fromId) && (ids.has(r.toId) || r.kind === 'supersedes'));
    return { items, relations };
  }

  return { remember: input => write(input, now => insert(input, now)), correct, forget,
    relate, search, review, disable, migrate, reconcile };
}
