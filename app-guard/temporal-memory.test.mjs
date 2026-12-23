import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openStateDb } from './state-db.mjs';
import { createMemoryStore, temporalMemoryAction } from './memory-store.mjs';

function fixture(t) {
  const dataDir = mkdtempSync(path.join(os.tmpdir(), 'sg-time-memory-'));
  let clock = Date.parse('2026-02-01T10:00:00Z');
  let stateDb;
  let store;
  const reopen = () => {
    stateDb?.close();
    stateDb = openStateDb(path.join(dataDir, 'state.sqlite'));
    store = createMemoryStore({ dataDir, stateDb, nowFn: () => new Date(clock) });
  };
  reopen();
  t.after(() => {
    stateDb.close();
    rmSync(dataDir, { recursive: true, force: true });
  });
  return {
    get store() { return store; }, get db() { return stateDb; },
    send: (action, extra = {}) => temporalMemoryAction(store, { consent: true, action, ...extra }),
    step: ms => { clock += ms; }, reopen,
  };
}

test('temporal: no implicit schema, no forged source, no separate public index', t => {
  const f = fixture(t);
  const spec = { type: 'working', summary: 'synthetic-note' };
  assert.equal(temporalMemoryAction({}, {}).error, 'unavailable');
  for (const invalid of [{ consent: false }, { provenance: 'observed' }, { evidenceIds: ['abc'] },
    { type: 'unexpected' }, { expiresAt: '2026-02-30T00:00:00Z' }, { expiresAt: '2020-01-01T00:00:00Z' }]) {
    assert.equal(f.send('remember', { ...spec, ...invalid }).error, 'invalid');
  }
  assert.equal(f.send('constructor').error, 'invalid');
  assert.deepEqual(f.send('search').items, []);
  assert.equal(f.db.db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name LIKE 'temporal_%'").get().n, 0);
  const { item } = f.send('remember', spec);
  assert.equal(item.provenance, 'user_stated');
  assert.equal(f.store.listMemories().items.length, 0);
  assert.equal(f.db.searchDocs('synthetic').length, 0);
  assert.equal(f.db.db.prepare("SELECT COUNT(*) AS n FROM temporal_text WHERE temporal_text MATCH 'synthetic'").get().n, 1);
  f.step(86400000);
  assert.deepEqual(f.send('search').items, []);
});

test('temporal: time window, deterministic recall, FTS synonym, and inferred opt-in', t => {
  const f = fixture(t);
  const m = f.store.temporal;
  const spec = { consent: true, type: 'semantic', summary: '数据库索引', provenance: 'observed', evidenceIds: ['art_1'] };
  assert.throws(() => m.remember({ ...spec, consent: false }));
  assert.throws(() => m.remember({ ...spec, evidenceIds: [] }));
  const first = m.remember(spec);
  const inferred = m.remember({ ...spec, type: 'stage', provenance: 'ai_inferred' });
  const later = f.send('remember', { type: 'procedural', summary: spec.summary,
    validFrom: '2026-02-01T11:00:00Z', expiresAt: '2026-02-01T12:00:00Z' }).item;
  assert.deepEqual(f.send('search', { query: 'sqlite' }).items.map(i => i.id), [first.id]);
  assert.equal(f.send('search', { type: 'stage', includeInferred: true }).items[0].id, inferred.id);
  f.step(3600000);
  const ranked = f.send('search', { query: '数据库' });
  assert.deepEqual(ranked.items.map(i => i.id), [later.id, first.id]);
  assert.deepEqual(ranked.items[1].evidenceIds, ['art_1']);
  f.reopen();
  assert.deepEqual(f.send('search', { query: '数据库' }), ranked);
  f.step(3600000);
  assert.equal(f.send('search').items.length, 1);
});

test('temporal: explicit relations, stale correction protection and deletion of entire lineage', t => {
  const f = fixture(t);
  const a = f.store.temporal.remember({ consent: true, type: 'episodic', provenance: 'ai_inferred', summary: 'first' });
  const b = f.send('remember', { type: 'stage', summary: 'second' }).item;
  const prior = { id: a.id, token: f.send('review').items.find(row => row.id === a.id).token, confirmed: true };
  const { item } = f.send('correct', { ...prior, summary: 'revised' });
  assert.equal(item.provenance, 'user_stated');
  assert.equal(item.supersedes, a.id);
  assert.equal(f.send('correct', { ...prior, summary: 'lost update' }).error, 'conflict');
  assert.equal(f.send('relate', { fromId: item.id, toId: b.id, kind: 'supports' }).ok, true);
  assert.equal(f.send('relate', { fromId: b.id, toId: item.id, kind: 'supersedes' }).error, 'invalid');
  assert.equal(f.send('search', { query: 'first', includeInferred: true }).items.length, 0);
  assert.deepEqual(f.send('search').relations.map(r => r.kind), ['supersedes', 'supports']);
  assert.equal(f.send('forget', { id: item.id, token: f.send('review').items.find(row => row.id === item.id).token, confirmed: true }).ok, true);
  f.reopen();
  assert.deepEqual(f.send('search').items.map(r => r.id), [b.id]);
  assert.equal(f.db.db.prepare('SELECT COUNT(*) AS n FROM temporal_text').get().n, 1);
  assert.equal(f.db.db.prepare('SELECT COUNT(*) AS n FROM temporal_relations').get().n, 0);
});

test('temporal: selected legacy migration is atomic, idempotent and respects correction and forgetting', t => {
  const f = fixture(t);
  const a = f.store.addMemory({ category: 'episode', provenance: 'user_confirmed', summary: 'synthetic', embedding: [1, 0] }).item;
  const b = f.store.addMemory({ category: 'pattern', provenance: 'ai_inferred', summary: 'hypothesis' }).item;
  const before = readFileSync(f.store.filePath, 'utf8');
  assert.equal(f.send('migrate', { ids: [a.id, 'unknown'] }).error, 'conflict');
  assert.deepEqual(f.send('search').items, []);
  assert.equal(f.send('migrate', { ids: [a.id, b.id] }).imported, 2);
  assert.equal(f.send('migrate', { ids: [a.id] }).imported, 0);
  assert.equal(readFileSync(f.store.filePath, 'utf8'), before);
  assert.equal(f.send('search').items.length, 1);
  assert.equal(f.store.temporal.search({ consent: true, query: 'unrelated', queryEmbedding: [1, 0] }).items[0].summary, 'synthetic');
  f.store.correctMemory(a.id, { summary: 'updated' });
  assert.deepEqual(f.send('search').items, []);
  f.store.forgetMemory(b.id, { hardDelete: true });
  assert.deepEqual(f.send('search', { includeInferred: true }).items, []);
  f.send('remember', { type: 'stage', summary: 'blocked' });
  f.store.setNeverRecordTopics(['blocked']);
  assert.equal(f.send('remember', { type: 'stage', summary: 'blocked' }).error, 'invalid');
  assert.deepEqual(f.send('search').items, []);
});

test('temporal review: explicit limited read, private projection, lifecycle and expiry race', t => {
  const f = fixture(t);
  const changes = () => f.db.db.prepare('SELECT total_changes() AS n').get().n;
  const before = changes();
  assert.deepEqual(f.send('review'), { ok: true, items: [], hasMore: false });
  for (const patch of [{ consent: false }, { limit: 0 }, { limit: 21 }, { query: 1 }, { includeInferred: true }]) {
    assert.equal(f.send('review', patch).error, 'invalid');
  }
  assert.equal(changes(), before);
  assert.equal(f.db.db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name LIKE 'temporal_%'").get().n, 0);
  const clock = '2026-02-01T10:00:00.000Z';
  f.send('remember', { type: 'working', summary: 'short note' });
  f.send('remember', { type: 'semantic', summary: 'later', validFrom: '2026-02-02T10:00:00Z' });
  f.store.temporal.remember({ consent: true, provenance: 'ai_inferred', type: 'stage',
    evidenceIds: ['private-evidence'], summary: 'provisional' });
  const recorded = changes();
  const result = f.send('review', { limit: 2 });
  assert.equal(changes(), recorded);
  assert.equal(result.hasMore, true);
  assert.deepEqual(result.items.map(r => r.status), ['inferred', 'scheduled']);
  assert.equal(result.items[1].createdAt, clock);
  assert.notEqual(result.items[1].validFrom, clock);
  assert.equal(result.items[1].canCorrect, false);
  assert.doesNotMatch(JSON.stringify(result), /private-evidence|evidenceIds|supersedes|lineage|legacyId/);
  const [working] = f.send('review', { query: 'SHORT' }).items;
  assert.match(working.token, /^[a-f0-9]{64}$/);
  assert.equal(working.status, 'active');
  assert.deepEqual(f.send('search').items.map(x => x.summary), ['short note']);
  f.step(86400000);
  assert.equal(f.send('disable', { id: working.id, token: working.token, confirmed: true }).error, 'conflict');
  assert.equal(f.send('review', { query: 'short' }).items[0].status, 'expired');
});

test('temporal disable: transactional withdrawal, old builds see expiry, stale tokens cannot mutate or revive', t => {
  const f = fixture(t);
  const spec = { consent: true, type: 'semantic', provenance: 'observed', summary: 'synthetic', evidenceIds: ['a', 'b'] };
  const first = f.store.temporal.remember(spec);
  const old = f.send('review').items[0];
  const edit = { id: first.id, token: old.token, confirmed: true };
  for (const action of ['correct', 'disable', 'forget']) {
    assert.equal(f.send(action, { id: first.id }).error, 'invalid');
    assert.equal(f.send(action, { ...edit, confirmed: false }).error, 'invalid');
  }
  const replacement = f.send('correct', { ...edit, summary: 'revised' }).item;
  assert.deepEqual(replacement.evidenceIds, []);
  assert.equal(f.send('disable', edit).error, 'conflict');
  assert.equal(f.send('forget', edit).error, 'conflict');
  const row = f.send('review').items[0];
  const request = { id: row.id, token: row.token, confirmed: true };
  assert.equal(f.send('disable', { ...request, token: old.token }).error, 'conflict');
  f.db.db.exec("CREATE TRIGGER fail_disable BEFORE UPDATE ON temporal_items BEGIN SELECT RAISE(ABORT,'injected'); END;");
  assert.equal(f.send('disable', request).error, 'unavailable');
  assert.equal(f.send('search', { query: 'revised' }).items.length, 1);
  assert.equal(f.db.db.prepare('SELECT COUNT(*) AS n FROM temporal_text').get().n, 2);
  f.db.db.exec('DROP TRIGGER fail_disable');
  assert.deepEqual(f.send('disable', request), { ok: true, disabled: true });
  f.reopen();
  assert.equal(f.send('disable', request).error, 'conflict');
  assert.equal(f.send('correct', { ...request, summary: 'resurrect' }).error, 'conflict');
  assert.deepEqual(f.send('search', { includeInferred: true }).items, []);
  assert.deepEqual(f.send('review', { query: 'revised' }).items, []);
  const disabled = f.send('review').items[0];
  assert.equal(disabled.status, 'disabled');
  assert.equal(disabled.summary, '');
  assert.equal(disabled.canDisable || disabled.canCorrect || disabled.canForget, false);
  assert.equal(f.db.db.prepare('SELECT COUNT(*) AS n FROM temporal_text').get().n, 0);
  assert.equal(f.db.db.prepare('SELECT COUNT(*) AS n FROM temporal_items').get().n, 2);
  assert.equal(f.db.db.prepare('SELECT expiresAt FROM temporal_items WHERE id=?').get(row.id).expiresAt,
    '2026-02-01T10:00:00.000Z');
  assert.throws(() => f.store.temporal.remember({ ...spec, summary: 'changed wording', evidenceIds: ['b', 'a'] }), /conflict/);
  assert.equal(f.send('remember', { type: 'semantic', summary: 'new deliberate user statement' }).ok, true);
});

test('temporal review: migrated entries are read-only; legacy forgetting excludes the corresponding source', t => {
  const f = fixture(t);
  const source = f.store.addMemory({ category: 'episode', provenance: 'user_confirmed', summary: 'legacy' }).item;
  assert.deepEqual(f.send('review').items, []);
  f.send('migrate', { ids: [source.id] });
  const before = readFileSync(f.store.filePath, 'utf8');
  const [copy] = f.send('review').items;
  assert.equal(copy.legacy, true);
  assert.equal(copy.canDisable || copy.canCorrect || copy.canForget, false);
  const input = { confirmed: true, token: copy.token, id: copy.id };
  assert.equal(f.send('disable', input).error, 'conflict');
  assert.equal(f.send('forget', input).error, 'conflict');
  assert.equal(f.send('correct', { ...input, summary: 'no' }).error, 'conflict');
  assert.equal(readFileSync(f.store.filePath, 'utf8'), before);
  assert.equal(f.store.forgetMemory(source.id).ok, true);
  assert.equal(f.send('migrate', { ids: [source.id] }).error, 'conflict');
  assert.deepEqual(f.send('review').items, []);
});
