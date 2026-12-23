import test from 'node:test';
import * as decisionTools from './decision-coordinator.mjs';
import { createMemoryStore, temporalMemoryAction } from './memory-store.mjs';
import { createTutorPractice } from './tutor-practice.mjs';
import { compareFsrs7 } from './fsrs7-shadow.mjs';
import { knowledgeAction, readKnowledgeReceipts } from './knowledge-tracking.mjs';
import { multimodalAction, multimodalPreview } from './multimodal-context.mjs';
import { personalStateAction } from './personal-state.mjs';
import { twinAction } from './twin-simulation.mjs';
import { createProactiveEngine } from './proactive-engine.mjs';
import { openStateDb } from './state-db.mjs';
import { originOk } from './agent.mjs';
import { runInNewContext } from 'node:vm';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createGrowthEngine } from './growth.mjs';
import { decisionShadow, saveDecisionFeedback, decisionQueue, startQueuedTimer, decisionSettings, updateDecisionSettings, readAttentionPolicy } from './decision-coordinator.mjs';

const nowMs = new Date(2026, 5, 2, 12).getTime();
const step = (age = 0, projectId = 'p') => ({
  id: 'main_' + age, title: 'private title', status: 'active', projectId, nextStep: 'private sample', nextStepUpdatedAt: new Date(nowMs - age).toISOString(),
});
const context = () => ({
  nowMs, system: {}, project: { projectId: 'p' },
  dash: { attentionCoherence: { status: 'steady' }, quests: { main: [step(0, 'other'), step(5000), step(100)] } },
  arbitrate: () => ({ decision: 'deliver' }),
});

test('shadow is off unless explicitly enabled; no extra read', () => {
  let calls = 0;
  for (const flag of [undefined, '', '0', 'true', true]) {
    assert.equal(decisionShadow(flag, () => calls++), undefined);
  }
  assert.equal(calls, 0);
});

test('preview respects chosen project, is inert, and discloses no task text', () => {
  const c = context();
  let effects = 0;
  c.send = c.gatePulse = c.consumeSec = c.setInterval = () => effects++;
  c.arbitrate = candidate => {
    assert.deepEqual(candidate, { kind: 'resume_main', priority: 'normal', userInitiated: false });
    return { decision: 'deliver' };
  };
  const before = structuredClone(c.dash);
  const result = decisionShadow('1', () => c);
  assert.match(result.previewId, /^[a-f0-9]{32}$/);
  assert.deepEqual(result, { previewId: result.previewId, expiresAtMs: nowMs - 100 + 86400000, mode: 'shadow', executable: false, action: 'preview_resume_main',
    mainIndex: 2, freshness: 'fresh', reason: 'active_project_step', attentionVeto: 'work_status_unknown' });
  assert.deepEqual(c.dash, before);
  assert.equal(effects, 0);
  assert.doesNotMatch(readFileSync(new URL('./decision-coordinator.mjs', import.meta.url), 'utf8'),
    /\b(import(?! \{ createHash, createHmac, randomBytes \} from 'node:crypto')|setTimeout|setInterval|gatePulse|consumeSec|emitSystemPulse|fetch)\b/);
});

test('attention vetoes are conservative, with no arbitration on protected time', () => {
  let calls = 0;
  const c = context();
  c.arbitrate = () => { calls++; };
  for (const [override, reason] of [
    [{ system: { enabled: false } }, 'disabled'], [{ working: true }, 'working'],
    [{ paused: true }, 'break'], [{ focused: true }, 'deep_focus'],
    [{ dash: { activeSession: {} } }, 'deep_focus'], [{ dash: { attentionCoherence: { status: 'deep' } } }, 'deep_focus'],
    [{ nowMs: new Date(2026, 5, 1, 23).getTime() }, 'quiet'],
    [{ system: { notify: { quietStart: 11, quietEnd: 13 } } }, 'quiet'],
  ]) assert.equal(decisionShadow('1', () => ({ ...c, ...override })).reason, reason);
  assert.equal(calls, 0);
  for (const reason of ['rest_day_respected', 'advisor_stage_quiet_default', 'consecutive_decline_cooldown', 'private']) {
    c.arbitrate = () => ({ decision: 'defer', reason });
    assert.equal(decisionShadow('1', () => c).reason, reason === 'private' ? 'attention_veto' : reason);
  }
});

test('no fabricated opportunity, stale/future/invalid timestamps rejected, failures isolated', () => {
  const c = context();
  for (const [task, expected] of [
    [step(-1), 'invalid'], [step(86400001), 'stale'], [{ ...step(), nextStepUpdatedAt: 'bad' }, 'invalid'],
    [{ ...step(), status: 'done' }, 'missing'], [{ ...step(), nextStep: ' ' }, 'missing'], [step(0, 'other'), 'missing'],
  ]) {
    c.dash.quests.main = [task];
    const result = decisionShadow('1', () => c);
    assert.equal(result.action, 'hold');
    assert.equal(result.freshness, expected);
  }
  c.project = null;
  assert.equal(decisionShadow('1', () => c).action, 'hold');
  c.dash.quests.main = [step(0, '')];
  assert.equal(decisionShadow('1', () => c).reason, 'recent_main_step');
  assert.equal(decisionShadow('1', () => { throw Error('private'); }).reason, 'unavailable');
});

test('review identity follows the saved action, not its index or polling time', () => {
  const c = context();
  const review = () => decisionShadow('1', () => c);
  const original = review();
  c.nowMs += 1;
  c.dash.quests.main.reverse();
  assert.equal(review().mainIndex, 0);
  assert.equal(review().previewId, original.previewId);
  c.working = false;
  assert.equal(review().attentionVeto, null);
  assert.equal(review().executable, false);
  for (const change of [{ nextStep: 'new' }, { title: 'new' }, { id: 'other' },
    { nextStepUpdatedAt: new Date(nowMs).toISOString() }]) {
    const saved = c.dash.quests.main[0];
    c.dash.quests.main[0] = { ...saved, ...change };
    assert.notEqual(review().previewId, original.previewId);
    c.dash.quests.main[0] = saved;
  }
  c.project.nextConcreteStep = 'new checkpoint';
  assert.notEqual(review().previewId, original.previewId);
  c.project.projectId = 'other';
  assert.notEqual(review().previewId, original.previewId);
  c.project.projectId = 'unrelated';
  assert.equal(review().action, 'hold');
});

test('expired, invalid or detached navigation targets never include a preview ID', () => {
  const c = context();
  for (const task of [step(86400000), { ...step(), id: '' }, { ...step(), title: ' ' },
    { ...step(), milestoneId: 'retired' }, { ...step(), projectId: '' }]) {
    c.dash.quests.main = [task];
    const result = decisionShadow('1', () => c);
    assert.equal(result.action, 'hold');
    assert.equal('previewId' in result, false);
  }
});

test('click recheck uses only read capabilities; no dashboard sync or timer rollover', () => {
  const guard = readFileSync(new URL('./guard.mjs', import.meta.url), 'utf8');
  const between = (start, end) => {
    const from = guard.indexOf(start);
    const until = guard.indexOf(end, from + 1);
    assert.ok(from >= 0 && until > from);
    return guard.slice(from, until);
  };
  const source = [
    between('function attentionSnapshot(', 'const MOBILE ='),
    between('function readDecisionPreview(', 'function startUi('),
    '(() => {',
    between("    if (url === '/api/growth/decision-preview'", "    if (url === '/api/growth/decision-feedback'"),
    '})()',
  ].join('\n');
  const c = context();
  const records = {
    'quests.json': c.dash.quests,
    'profile.json': { rules: { autopilot: true } },
    'validtime.json': { day: 'today', settledSec: 0, pendingSec: 0 },
  };
  let reads = 0;
  function request(flag, expectedStatus = 200) {
    const body = runInNewContext(source, {
      url: '/api/growth/decision-preview', req: { method: 'GET' }, cors: {},
      res: { writeHead: (status, h) => {
        assert.equal(status, expectedStatus);
        assert.equal(h['Cache-Control'], 'no-store');
      }, end: s => s },
      decisionShadow, process: { env: { STUDYGUARD_DECISION_SHADOW: flag } }, Date: { now: () => nowMs },
      readAttentionPolicy, decisionSettings, STATE_DB: { getJson: (_, fallback) => fallback }, DATA_DIR: '.', VALID_PATH: 'validtime.json', path: { join: (_, f) => f }, todayStr: () => 'today',
      readFileSync: file => {
        reads++;
        if (!(file in records)) throw Object.assign(Error('missing'), { code: 'ENOENT' });
        if (records[file] instanceof Error) throw records[file];
        return JSON.stringify(records[file]);
      }, existsSync: file => file in records,
      PROJECTS: { getActiveResumeContext: () => c.project }, PROACTIVE: { arbitrateIntervention: c.arbitrate },
      SYS: {}, cfg: {}, readPauseUntil: () => 0, readFocusUntil: () => 0, lastDistractionAt: 0,
      ATTENTION_LOG: Object.freeze([{ at: 0 }]),
    });
    return JSON.parse(body);
  }
  assert.deepEqual(request(undefined), { ok: true });
  assert.equal(reads, 0);
  const first = request('1');
  assert.deepEqual(first, { ok: true, decisionShadow: decisionShadow('1', () => c) });
  assert.equal(first.decisionShadow.action, 'preview_resume_main');
  records['quests.json'].main[2].nextStep = 'different';
  assert.notEqual(request('1').decisionShadow.previewId, first.decisionShadow.previewId);
  records['validtime.json'].settledSec = 1800;
  assert.equal(request('1').decisionShadow.reason, 'deep_focus');
  records['profile.json'].rules.autopilot = false;
  assert.equal(request('1').decisionShadow.reason, 'disabled');
  delete records['profile.json'];
  delete records['validtime.json'];
  assert.equal(request('1').decisionShadow.action, 'preview_resume_main');
  delete records['quests.json'];
  assert.equal(request('1').decisionShadow.reason, 'no_fresh_step');
  for (const file of ['quests.json', 'profile.json', 'validtime.json']) {
    for (const failure of [undefined, Object.assign(Error('private file'), { code: 'EACCES' })]) {
      records[file] = failure;
      assert.deepEqual(request('1', 503), { ok: false, error: 'unavailable' });
    }
    delete records[file];
  }
});

test('feedback route rejects untrusted, stale and duplicate requests; receipt survives process key rotation', async t => {
  const db = openStateDb(':memory:');
  t.after(() => db.close());
  const source = readFileSync(new URL('./guard.mjs', import.meta.url), 'utf8');
  const route = source.slice(source.indexOf("    if (url === '/api/growth/decision-feedback'"),
    source.indexOf("    if (url === '/api/growth/decision-queue'"));
  const c = context();
  c.nowMs = Date.now();
  c.system = { notify: { quietStart: 0, quietEnd: 0 } };
  c.dash.quests.main = [{ ...step(), nextStepUpdatedAt: new Date(c.nowMs).toISOString() }];
  let decide = decisionShadow;
  const current = () => decide('1', () => ({ ...c, savedKey: db.getJson('decision-preview-key-v1') }));
  const body = { previewId: current().previewId, feedback: 'helpful' };
  const host = '127.0.0.1:39100';
  const headers = { host, origin: 'http://' + host, 'content-type': 'application/json' };
  const request = (data, overrides = {}) => runInNewContext('(async () => {' + route + '})()', {
    url: '/api/growth/decision-feedback', req: { method: 'POST', headers }, port: 39100, cors: {},
    originOk, isLoopback: true, process: { env: { STUDYGUARD_DECISION_SHADOW: '1' } },
    sendJson: (_, status, response) => ({ status, response }), res: {}, readBody: async () => data,
    decisionSettings, saveDecisionFeedback, STATE_DB: db, readDecisionPreview: current, ...overrides,
  });
  for (const overrides of [
    { isLoopback: false }, { process: { env: {} } },
    ...['', 'null', 'https://example.org', 'http://localhost:39100'].map(origin =>
      ({ req: { method: 'POST', headers: { ...headers, origin } } })),
  ]) assert.equal((await request(body, overrides)).status, 403);
  for (const invalid of [null, {}, { ...body, text: 'private' }, { ...body, feedback: 'completed' },
    { ...body, previewId: ['bad'] }]) assert.equal((await request(invalid)).status, 400);
  assert.equal((await request(body, { readDecisionPreview: () => ({ ...current(), expiresAtMs: Date.now() }) })).status, 409);
  c.dash.quests.main[0].nextStep = 'changed';
  assert.equal((await request(body)).status, 409);
  assert.equal(db.getJson('decision-feedback-v1'), null);
  assert.equal(db.getJson('decision-preview-key-v1'), null);
  c.dash.quests.main[0].nextStep = 'private sample';
  const saved = await request(body);
  assert.equal(saved.status, 200);
  assert.equal(saved.response.receipt.feedback, 'helpful');
  const expected = [{ ...body, savedAtMs: saved.response.receipt.savedAtMs }];
  assert.deepEqual(db.getJson('decision-feedback-v1'), expected);
  decide = (await import('./decision-coordinator.mjs?restart')).decisionShadow;
  assert.equal(current().previewId, body.previewId);
  const replay = await request({ ...body, feedback: 'not_helpful' });
  assert.equal(replay.status, 409);
  assert.equal(replay.response.error, 'duplicate');
  assert.deepEqual(db.getJson('decision-feedback-v1'), expected);
  for (let i = 0; i < 100; i++) {
    c.dash.quests.main[0].nextStep = 'step ' + i;
    assert.equal((await request({ previewId: current().previewId, feedback: 'not_helpful' })).status, 200);
  }
  const rows = db.getJson('decision-feedback-v1');
  assert.equal(rows.length, 100);
  assert.ok(rows.every(row => row.previewId !== body.previewId && row.feedback === 'not_helpful'));
  assert.doesNotMatch(JSON.stringify(rows), /private|step |main_/);
});

test('manual queue is opt-in, local-only, read-only on GET, replay-safe, and rechecked on resume', async t => {
  const db = openStateDb(':memory:');
  t.after(() => db.close());
  const source = readFileSync(new URL('./guard.mjs', import.meta.url), 'utf8');
  const route = source.slice(source.indexOf("    if (url === '/api/growth/decision-queue'"),
    source.indexOf("    if (url === '/api/growth/dashboard'"));
  const c = context();
  c.nowMs = Date.now();
  c.system = { notify: { quietStart: 0, quietEnd: 0 } };
  c.dash.quests.main = [{ ...step(), nextStepUpdatedAt: new Date(c.nowMs).toISOString() }];
  let decide = decisionShadow;
  let operations = decisionQueue;
  let reads = 0;
  const current = () => {
    reads++;
    return decide('1', () => ({ ...c, savedKey: db.getJson('decision-preview-key-v1') }));
  };
  const host = '127.0.0.1:39100';
  const headers = { host, origin: 'http://' + host, 'content-type': 'application/json' };
  const request = (data, overrides = {}) => runInNewContext('(async () => {' + route + '})()', {
    url: '/api/growth/decision-queue', req: { method: data === undefined ? 'GET' : 'POST', headers },
    port: 39100, cors: {}, originOk, isLoopback: true, process: { env: { STUDYGUARD_DECISION_SHADOW: '1' } },
    sendJson: (_, status, response) => ({ status, response }), res: {}, readBody: async () => data,
    decisionSettings, decisionQueue: operations, STATE_DB: db, readDecisionPreview: current, ...overrides,
  });
  const changes = () => db.db.prepare('SELECT total_changes() AS n').get().n;
  const initial = changes();
  const save = { action: 'save', previewId: current().previewId };
  for (const data of [undefined, save]) {
    for (const overrides of [
      { isLoopback: false }, { process: { env: {} } },
      { req: { method: data ? 'POST' : 'GET', headers: { ...headers, origin: 'https://example.org' } } },
    ]) assert.equal((await request(data, overrides)).status, 403);
  }
  assert.equal(reads, 1);
  assert.equal((await request(save, { req: { method: 'POST', headers: { host } } })).status, 403);
  for (const invalid of [null, {}, { ...save, text: 'private' }, { ...save, action: 'start' },
    { ...save, action: 'cancel' }, { ...save, previewId: 'invalid' }]) {
    assert.equal((await request(invalid)).status, 400);
  }
  assert.deepEqual((await request()).response.items, []);
  assert.equal(changes(), initial);
  const saved = (await request(save)).response.items[0];
  assert.equal(saved.status, 'ready');
  assert.equal(saved.available, true);
  assert.equal(saved.mainIndex, 0);
  const original = changes();
  assert.equal((await request(save)).response.error, 'duplicate');
  const edit = (action, revision) => request({ ...save, action, revision });
  assert.equal((await edit('resume', 1)).status, 409);
  assert.equal((await edit('pause', 2)).status, 409);
  assert.equal(changes(), original);
  assert.equal((await edit('pause', 1)).response.items[0].status, 'paused');
  const restart = await import('./decision-coordinator.mjs?queue-restart');
  decide = restart.decisionShadow;
  operations = restart.decisionQueue;
  const paused = changes();
  assert.equal((await request()).response.items[0].status, 'paused');
  assert.equal((await edit('pause', 1)).status, 409);
  c.focused = true;
  assert.equal((await edit('resume', 2)).status, 409);
  c.focused = false;
  c.project.projectId = 'different';
  const detached = (await request()).response.items[0];
  assert.equal(detached.available, false);
  assert.equal('mainIndex' in detached, false);
  assert.equal((await edit('resume', 2)).status, 409);
  c.project.projectId = 'p';
  assert.equal(changes(), paused);
  assert.equal((await edit('resume', 2)).response.items[0].status, 'ready');
  assert.equal((await edit('cancel', 2)).status, 409);
  const missing = { readDecisionPreview: () => { throw Error('missing source'); } };
  assert.equal((await request(undefined, missing)).status, 503);
  assert.deepEqual((await request(undefined, missing)).response, { ok: false, error: 'unavailable' });
  assert.deepEqual((await request({ ...save, action: 'cancel', revision: 3 }, missing)).response.items, []);
  assert.equal((await request()).response.blockedPreviewId, save.previewId);
  assert.equal((await request(save)).status, 409);
  assert.equal((await edit('cancel', 3)).status, 409);
  assert.doesNotMatch(JSON.stringify(db.getJson('decision-queue-v1')), /private|main_|project|revision/);
});

test('queue bound, expiry and cleanup require no timers or GET writes', t => {
  const db = openStateDb(':memory:');
  t.after(() => db.close());
  const c = context();
  c.nowMs = Date.now();
  c.system = { notify: { quietStart: 0, quietEnd: 0 } };
  c.dash.quests.main = [{ ...step(), nextStepUpdatedAt: new Date(c.nowMs).toISOString() }];
  const read = () => decisionShadow('1', () => ({ ...c, savedKey: db.getJson('decision-preview-key-v1') }));
  const save = () => decisionQueue({ action: 'save', previewId: read().previewId }, db, read);
  for (let n = 0; n < 10; n++) {
    c.dash.quests.main[0].nextStep = 'private ' + n;
    assert.equal(save().body.items.length, n + 1);
  }
  c.dash.quests.main[0].nextStep = 'private extra';
  assert.equal(save().body.error, 'full');
  const rows = db.getJson('decision-queue-v1');
  assert.doesNotMatch(JSON.stringify(rows), /private|main_|project|mainIndex|available/);
  const expired = rows[0];
  expired.createdAtMs = Date.now() - 5000;
  expired.expiresAtMs = Date.now() - 1000;
  db.setJson('decision-queue-v1', rows);
  assert.equal(decisionQueue(null, db, read).body.items.length, 9);
  assert.deepEqual(db.getJson('decision-queue-v1'), rows);
  assert.equal(save().body.items.length, 10);
  assert.ok(!db.getJson('decision-queue-v1').some(row => row.previewId === expired.previewId));
});

test('explicit 5-minute claim starts exactly once; stale, busy or untrusted requests cannot start or replace', async t => {
  const dataDir = mkdtempSync(join(tmpdir(), 'studyguard-timer-'));
  const db = openStateDb(':memory:');
  t.after(() => { db.close(); rmSync(dataDir, { recursive: true, force: true }); });
  const growth = createGrowthEngine({ dataDir, stateDb: db });
  const task = growth.createQuest({ kind: 'main', title: 'private timer fixture', nextStep: 'private note' });
  const read = () => JSON.parse(readFileSync(join(dataDir, 'quests.json'), 'utf8'));
  const source = readFileSync(new URL('./guard.mjs', import.meta.url), 'utf8');
  const section = (a, b) => source.slice(source.indexOf(a), source.indexOf(b, source.indexOf(a)));
  const helpers = [
    section('function attentionSnapshot(', 'const MOBILE ='),
    section('function readDecisionPreview(', 'function startUi('),
  ].join('\n');
  const route = section("    if (url === '/api/growth/decision-start'", "    if (url === '/api/growth/dashboard'");
  const host = '127.0.0.1:39100';
  const headers = { host, origin: 'http://' + host, 'content-type': 'application/json' };
  const env = { STUDYGUARD_DECISION_SHADOW: '1', STUDYGUARD_DECISION_START: '1' };
  let focus = false;
  const scope = {
    process: { env }, readAttentionPolicy, decisionSettings, decisionShadow, DATA_DIR: dataDir, VALID_PATH: join(dataDir, 'validtime.json'),
    path: { join }, existsSync, readFileSync, STATE_DB: db, GROWTH: growth,
    verifiedTimerStart: decisionTools.verifiedTimerStart,
    VALIDT: { summary: () => ({ validSec: 12 }) }, PROJECTS: { getActiveResumeContext: () => null },
    PROACTIVE: { arbitrateIntervention: () => ({ decision: 'deliver' }) },
    SYS: { notify: { quietStart: 0, quietEnd: 0 } }, cfg: {}, ATTENTION_LOG: [], lastDistractionAt: 0,
    readPauseUntil: () => 0, readFocusUntil: () => focus ? Date.now() + 60000 : 0,
  };
  const candidate = runInNewContext(helpers + '\nreadTimerCandidate', scope);
  const run = (payload, overrides = {}) => runInNewContext(helpers + '\n(async()=>{' + route + '})()', {
    ...scope, url: '/api/growth/decision-start', req: { method: 'POST', headers }, port: 39100,
    cors: {}, originOk, isLoopback: true, res: {}, startQueuedTimer, readBody: async () => payload,
    sendJson: (_, status, body) => ({ status, body }), ...overrides,
  });
  const previewId = candidate().previewId;
  const body = { previewId, revision: 1, confirm: true, durationMin: 5 };
  const queue = (action, revision) => decisionQueue({ action, previewId, ...(revision ? { revision } : {}) }, db, candidate);
  assert.equal(queue('save').body.items[0].startAllowed, true);
  for (const altered of [{ confirm: false }, { durationMin: 15 }, { title: 'private' }]) {
    assert.equal((await run({ ...body, ...altered })).status, 400);
  }
  assert.equal((await run(body, { isLoopback: false })).status, 403);
  assert.equal((await run(body, { process: { env: { STUDYGUARD_DECISION_SHADOW: '1' } } })).status, 403);
  assert.equal((await run(body, { req: { method: 'POST', headers: { ...headers, origin: 'null' } } })).status, 403);
  assert.equal((await run({ ...body, revision: 2 })).status, 409);
  assert.equal(queue('pause', 1).status, 200);
  assert.equal((await run({ ...body, revision: 2 })).status, 409);
  assert.equal(queue('resume', 2).status, 200);
  body.revision = 3;
  focus = true;
  assert.equal((await run(body)).body.error, 'stale');
  focus = false;
  const file = join(dataDir, 'quests.json');
  const pristine = read();
  writeFileSync(file, '{private broken snapshot');
  assert.equal((await run(body)).status, 503);
  assert.equal((await run(body)).body.error, 'unavailable');
  assert.equal(db.getJson('decision-queue-v1')[0].status, 'ready');
  writeFileSync(file, JSON.stringify(pristine));
  for (const altered of [{ nextStep: 'different' }, { resumeTarget: 'private file' }, { doneToday: true }]) {
    const q = read();
    Object.assign(q.main[0], altered);
    writeFileSync(file, JSON.stringify(q));
    assert.equal((await run(body)).body.error, 'stale');
    writeFileSync(file, JSON.stringify(pristine));
  }
  const other = growth.startSession(task.id, { durationMin: 9 }).session;
  assert.equal((await run(body)).body.error, 'active');
  assert.equal(read().activeSession.sessionId, other.sessionId);
  assert.equal(growth.clearSession(other.sessionId).ok, true);
  const before = read();
  const [first, second] = await Promise.all([run(body), run(body)]);
  assert.equal(first.status, 200);
  assert.equal(first.body.replayed, false);
  assert.equal(second.body.replayed, true);
  assert.deepEqual(second.body.receipt, first.body.receipt);
  const receiptSnapshot = () => decisionTools.decisionReceipts(db, readKnowledgeReceipts);
  const verified = receiptSnapshot();
  assert.equal(verified.items.length, 1);
  assert.equal(verified.items[0].status, 'verified');
  assert.equal(verified.items[0].atMs, first.body.receipt.startedAtMs);
  assert.match(verified.items[0].id, /^[a-f0-9]{64}$/);
  assert.equal(JSON.stringify(verified).includes(first.body.receipt.previewId), false);
  const session = read().activeSession;
  assert.equal(session.decisionTimerOnly, true);
  assert.equal(session.questId, task.id);
  assert.equal(session.startValidSec, 12);
  assert.equal(session.estMin, 5);
  assert.equal(read().sessionStarts.length, before.sessionStarts.length + 1);
  assert.equal(growth.clearSession('unrelated').ok, false);
  assert.equal(updateDecisionSettings({ setting: 'preview', enabled: false, revision: 0 }, db, env).status, 200);
  assert.equal((await run(body)).status, 403);
  assert.equal(read().activeSession.sessionId, session.sessionId);
  assert.equal(growth.clearSession(session.sessionId).ok, true);
  assert.equal(read().activeSession, null);
  // Reconstruct the same active fixture for the independent expiry check.
  writeFileSync(join(dataDir, 'quests.json'), JSON.stringify({ ...read(), activeSession: session }));
  updateDecisionSettings({ setting: 'preview', enabled: true, revision: 1 }, db, env);
  assert.equal((await run(body)).status, 403);
  updateDecisionSettings({ setting: 'start', enabled: true, revision: 2 }, db, env);
  assert.equal(growth.settleSession({ sessionId: session.sessionId }).error, 'timer_only');
  assert.equal(growth.settleExpiredSession({ nowMs: Date.parse(session.endAt) }).settled, false);
  assert.equal(read().activeSession, null);
  assert.deepEqual(read().main, before.main);
  assert.deepEqual(read().artifacts, before.artifacts);
  assert.equal((await run(body)).body.replayed, true);
  assert.equal(read().activeSession, null);
  assert.equal(decisionQueue(null, db, candidate).body.items.length, 0);
  assert.deepEqual(receiptSnapshot(), verified);
  assert.deepEqual(decisionTools.decisionReceipts(db, readKnowledgeReceipts, verified.items[0].expiresAtMs).items, []);
  assert.equal(queue('save').status, 409);
  assert.doesNotMatch(JSON.stringify(db.getJson('decision-queue-v1')), /private|main_|sess_/);
});

test('decision source errors refuse feedback, queue activation and timer claims without mutation', t => {
  const db = openStateDb(':memory:');
  t.after(() => db.close());
  const previewId = 'c'.repeat(32);
  const now = Date.now();
  const row = { previewId, status: 'ready', revision: 1, createdAtMs: now, expiresAtMs: now + 60000 };
  const unavailable = { status: 503, body: { ok: false, error: 'unavailable' } };
  const failure = () => { throw new Error('private path'); };
  for (const source of [failure, () => decisionShadow('1', failure)]) {
    db.setJson('decision-queue-v1', [row]);
    assert.deepEqual(saveDecisionFeedback({ previewId, feedback: 'helpful' }, db, source), unavailable);
    assert.deepEqual(decisionQueue(null, db, source), unavailable);
    assert.deepEqual(decisionQueue({ action: 'save', previewId }, db, source), unavailable);
    assert.deepEqual(startQueuedTimer({ previewId, revision: 1, durationMin: 5, confirm: true },
      db, source, () => assert.fail('must not start')), unavailable);
    assert.deepEqual(db.getJson('decision-queue-v1'), [row]);
    assert.equal(decisionQueue({ action: 'pause', previewId, revision: 1 }, db, source).status, 200);
    assert.deepEqual(decisionQueue({ action: 'resume', previewId, revision: 2 }, db, source), unavailable);
    assert.equal(db.getJson('decision-queue-v1')[0].status, 'paused');
    assert.equal(decisionQueue({ action: 'cancel', previewId, revision: 2 }, db, source).status, 200);
  }
});

test('failed or ambiguous timer starts remain consumed before and after the session write', () => {
  for (const afterWrite of [false, true]) {
    const db = openStateDb(':memory:');
    try {
      const previewId = 'b'.repeat(32);
      const now = Date.now();
      const row = { previewId, status: 'ready', revision: 1, createdAtMs: now, expiresAtMs: now + 60000 };
      db.setJson('decision-queue-v1', [row]);
      const body = { previewId, revision: 1, durationMin: 5, confirm: true };
      let calls = 0;
      let session = null;
      const run = () => startQueuedTimer(body, db, () => ({ ...row, startAllowed: true, target: 'fixture' }), () => {
        calls++;
        if (afterWrite) session = { startedAt: now };
        throw new Error('write interrupted');
      });
      assert.equal(run().body.error, 'uncertain');
      assert.equal(run().body.error, 'uncertain');
      assert.equal(calls, 1);
      assert.equal(!!session, afterWrite);
      assert.equal(db.getJson('decision-queue-v1')[0].status, 'claimed');
      const [claim] = decisionTools.decisionReceipts(db, readKnowledgeReceipts).items;
      assert.equal(claim.status, 'uncertain');
      assert.equal(claim.atMs, null);
      assert.equal(claim.recovery, 'check_timer');
      assert.equal(calls, 1);
    } finally { db.close(); }
  }
});

test('interrupted start: only exact persisted timer history can resolve a consumed claim across restart', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'studyguard-claim-'));
  const path = join(dir, 'test.sqlite');
  const file = join(dir, 'quests.json');
  let db = openStateDb(path);
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  const growth = createGrowthEngine({ dataDir: dir, stateDb: db });
  const task = growth.createQuest({ kind: 'main', title: 'private synthetic task', nextStep: 'private note' });
  const code = readFileSync(new URL('./guard.mjs', import.meta.url), 'utf8');
  const section = (a, b) => code.slice(code.indexOf(a), code.indexOf(b, code.indexOf(a)));
  const start = section('function startConfirmedTimer(', 'function startUi(');
  const evidence = section('async function evidenceAction(', 'function readDecisionPreview(');
  const now = Date.now();
  const row = { previewId: 'd'.repeat(32), status: 'ready', revision: 1, createdAtMs: now, expiresAtMs: now + 60000 };
  const other = { ...row, previewId: 'e'.repeat(32) };
  db.setJson('decision-queue-v1', [row, other]);
  let attempts = 0;
  function interrupted(item, after) {
    const candidate = () => ({...item,startAllowed:true,target:task.id});
    const invoke = runInNewContext(start + '\nstartConfirmedTimer', {
      GROWTH: {startSession(...args) {
        attempts++;
        if (after) assert.equal(growth.startSession(...args).ok,true);
        throw new Error('simulated interruption');
      }},
      VALIDT:{summary:()=>({validSec:0})},readTimerCandidate:candidate,
    });
    const body = {previewId:item.previewId,revision:1,durationMin:5,confirm:true};
    return startQueuedTimer(body,db,candidate,invoke);
  }
  assert.equal(interrupted(other,false).body.error,'uncertain');
  assert.equal(interrupted(row,true).body.error,'uncertain');
  const snapshot = JSON.parse(readFileSync(file,'utf8'));
  const seen = snapshot.sessionStarts.at(-1);
  assert.equal(snapshot.activeSession.sessionId,seen.sessionId);
  assert.match(seen.decisionClaimHash,/^[a-f0-9]{64}$/);
  assert.equal(growth.clearSession(seen.sessionId).ok,true);
  db.close();
  db = openStateDb(path);
  const saved = db.getJson('decision-queue-v1');
  const original = readFileSync(file,'utf8');
  const changes = () => db.db.prepare('SELECT total_changes() AS n').get().n;
  const before = changes();
  let reads = 0;
  const receipt = (read = readFileSync) => runInNewContext(evidence + "\nevidenceAction('receipts',{consent:true})", {
    STATE_DB: db, DATA_DIR:dir,path:{join},readKnowledgeReceipts, ...decisionTools,
    readFileSync(p, enc) { reads++; assert.equal(p,file); return read(p,enc); },
  });
  const result = await receipt();
  assert.equal(reads,1);
  assert.deepEqual(result.items.map(item=>item.status),['uncertain','verified_started']);
  assert.equal(result.items[1].atMs,Date.parse(seen.startedAt));
  for (const secret of [row.previewId,task.id,seen.sessionId,seen.decisionClaimHash,saved[0].claimNonce,'private']) {
    assert.ok(!JSON.stringify(result).includes(secret));
  }
  for (const rows of [[],[seen,seen],[{...seen,estMin:6}],[{...seen,source:'automatic'}],
    [{...seen,decisionClaimHash:'0'.repeat(64)}],[{...seen,decisionTimerOnly:false}],
    [{...seen,startedAt:new Date(now-1).toISOString()}],[{...seen,startedAt:new Date(now+86400000).toISOString()}]]) {
    const unknown = await receipt(()=>JSON.stringify({sessionStarts:rows}));
    assert.deepEqual(unknown.items.map(r=>r.status),['uncertain','uncertain']);
  }
  for (const read of [()=>'{',()=>{throw Error('no access');}]) {
    const failed = await receipt(read);
    assert.equal(failed.ok,false);
    assert.match(failed.error,/^(invalid_history|history_unavailable)$/);
    assert.ok(failed.items.every(r=>r.status==='uncertain' && r.atMs===null));
  }
  assert.equal(interrupted(row,true).body.error,'uncertain');
  assert.equal(attempts,2);
  assert.deepEqual(await receipt(),result);
  assert.equal(changes(),before);
  assert.equal(readFileSync(file,'utf8'),original);
  assert.deepEqual(db.getJson('decision-queue-v1'),saved);
  const latestReads = reads;
  db.setJson('decision-queue-v1',saved.map(({previewId,status,revision,createdAtMs,expiresAtMs}) =>
    ({previewId,status,revision,createdAtMs,expiresAtMs})));
  assert.ok((await receipt()).items.every(r=>r.status==='uncertain'));
  assert.equal(reads,latestReads);
});

test('decision permissions persist only by explicit independent changes and reject stale tabs', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'studyguard-settings-'));
  const path = join(dir, 'isolated.sqlite');
  let db = openStateDb(path);
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  const guard = readFileSync(new URL('./guard.mjs', import.meta.url), 'utf8');
  const route = guard.slice(guard.indexOf("    if (url === '/api/growth/decision-settings'"),
    guard.indexOf("    if (url === '/api/growth/dashboard'"));
  const host = '127.0.0.1:39100';
  const headers = { host, 'content-type': 'application/json', origin: 'http://' + host };
  const env = {};
  const tutor = createTutorPractice();
  const request = (data, overrides = {}) => runInNewContext('(async () => {' + route + '})()', {
    TUTOR: tutor, PROACTIVE: {}, url: '/api/growth/decision-settings', req: { method: data === undefined ? 'GET' : 'POST', headers },
    port: 39100, cors: {}, originOk, isLoopback: true, process: { env },
    sendJson: (_, status, body, responseHeaders) => {
      assert.equal(responseHeaders['Cache-Control'], 'no-store');
      return { status, body };
    },
    res: {}, readBody: async () => data, STATE_DB: db, decisionSettings, updateDecisionSettings,
    ...overrides,
  });
  const changes = () => db.db.prepare('SELECT total_changes() AS n').get().n;
  const baseline = changes();
  const change = (setting, enabled, revision) => ({ setting, enabled, revision });
  assert.deepEqual((await request()).body, { ok: true, source: 'default', revision: 0,
    previewEnabled: false, startEnabled: false });
  env.STUDYGUARD_DECISION_START = '1';
  assert.equal((await request()).body.startEnabled, false);
  assert.equal((await request(change('start', true, 0))).status, 409);
  env.STUDYGUARD_DECISION_SHADOW = '1';
  assert.deepEqual((await request()).body, { ok: true, source: 'environment', revision: 0,
    previewEnabled: true, startEnabled: true });
  const off = change('preview', false, 0);
  for (const invalid of [null, { ...off, extra: 1 }, { ...off, enabled: 'false' },
    { ...off, setting: 'notify' }, { ...off, revision: -1 }, { ...off, revision: 0.5 }]) {
    assert.equal((await request(invalid)).status, 400);
  }
  for (const bad of [
    { isLoopback: false },
    { req: { method: 'POST', headers: { host } } },
    { req: { method: 'GET', headers: { host: 'example.org' } } },
    { req: { method: 'POST', headers: { ...headers, origin: 'http://localhost:39100' } } },
  ]) assert.equal((await request(off, bad)).status, 403);
  assert.equal(changes(), baseline);
  const prior = tutor({action:'start',consent:true});
  assert.equal((await request(off)).status, 200);
  assert.notEqual(tutor({action:'start',consent:true}).token, prior.token);
  db.close();
  db = openStateDb(path);
  const persisted = changes();
  assert.deepEqual((await request()).body, { ok: true, source: 'local', revision: 1,
    previewEnabled: false, startEnabled: false });
  assert.equal((await request(change('preview', true, 0))).status, 409);
  for (const name of ['feedback', 'queue', 'start']) {
    assert.equal((await request({}, { url: '/api/growth/decision-' + name })).status, 403);
  }
  assert.equal(changes(), persisted);
  assert.equal((await request(change('preview', true, 1))).body.startEnabled, false);
  assert.equal((await request(change('start', true, 2))).body.startEnabled, true);
  assert.equal((await request(change('start', false, 3))).body.previewEnabled, true);
  assert.equal((await request(change('start', true, 4))).body.startEnabled, true);
  assert.equal((await request(change('preview', false, 5))).body.startEnabled, false);
  assert.equal((await request(change('preview', true, 6))).body.startEnabled, false);
  assert.equal(db.db.prepare('SELECT COUNT(*) AS n FROM kv_store').get().n, 1);
  db.setJson('decision-settings-v1', { revision: 8, previewEnabled: false, startEnabled: true });
  assert.equal((await request()).status, 503);
  assert.equal((await request(change('preview', true, 8))).status, 503);
  assert.equal(decisionSettings(db, env).startEnabled, false);
});

test('unified review routes isolate five consented sources, hold on protected time, and never write during review', async t => {
  const dataDir = mkdtempSync(join(tmpdir(), 'studyguard-review-'));
  const db = openStateDb(':memory:');
  t.after(() => { db.close(); rmSync(dataDir, { recursive: true, force: true }); });
  const file = join(dataDir, 'quests.json');
  writeFileSync(file, JSON.stringify({ main: [], artifacts: [] }));
  const memory = createMemoryStore({ dataDir, stateDb: db });
  const proactive = createProactiveEngine({ dataDir, stateDb: db });
  const guard = readFileSync(new URL('./guard.mjs', import.meta.url), 'utf8');
  const section = (a, b) => guard.slice(guard.indexOf(a), guard.indexOf(b, guard.indexOf(a)));
  const source = [
    section('function attentionSnapshot(', 'const MOBILE ='),
    section('function decisionContext(', 'function startUi('),
    '(async () => {',
    section("    if ((url === '/api/growth/decision-review'", "    if (url === '/api/growth/decision-settings'"),
    '})()',
  ].join('\n');
  const host = '127.0.0.1:39100';
  const headers = { host, origin: 'http://' + host, 'content-type': 'application/json' };
  const env = {};
  const system = { notify: { quietStart: 0, quietEnd: 0 } };
  const request = (which, body, overrides = {}) => runInNewContext(source, {
    ...decisionTools, compareFsrs7, temporalMemoryAction, knowledgeAction, readKnowledgeReceipts, twinAction, personalStateAction,
    multimodalPreview, multimodalAction, MEMORY_STORE: memory, STATE_DB: db, PROACTIVE: proactive,
    PROJECTS: { getActiveResumeContext: () => null }, cfg: {}, SYS: system, process: { env },
    DATA_DIR: dataDir, VALID_PATH: join(dataDir, 'validtime.json'), path: { join }, existsSync, readFileSync,
    readJson: (p, fallback) => existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) : fallback,
    readFocusUntil: () => 0, readPauseUntil: () => 0, lastDistractionAt: 0, ATTENTION_LOG: [],
    url: '/api/growth/decision-' + which, req: { method: body ? 'POST' : 'GET', headers },
    port: 39100, cors: {}, isLoopback: true, originOk, res: {}, readBody: async () => body,
    sendJson: (_, status, result) => ({ status, result }), ...overrides,
  });
  const changes = () => db.db.prepare('SELECT total_changes() AS n').get().n;
  const baseline = changes();
  assert.equal((await request('review')).status, 403);
  const receipts = (args = {}) => request('evidence/receipts', { consent: true }, args);
  assert.equal((await receipts()).status, 403);
  env.STUDYGUARD_DECISION_SHADOW = '1';
  assert.equal((await receipts({isLoopback: false})).status, 403);
  assert.equal((await receipts({req:{method:'POST',headers:{...headers,origin:'http://localhost:39100'}}})).status, 403);
  assert.equal((await request('evidence/receipts', {consent:false})).status, 400);
  assert.equal((await request('evidence/receipts', {consent:true,action:'start'})).status, 400);
  assert.deepEqual((await receipts()).result, {ok:true,items:[]});
  assert.equal((await receipts({readKnowledgeReceipts:()=>{throw Error('private');}})).status, 503);
  assert.equal((await receipts({readBody:async()=>{delete env.STUDYGUARD_DECISION_SHADOW;return {consent:true};}})).status, 403);
  env.STUDYGUARD_DECISION_SHADOW = '1';
  const first = await request('review');
  assert.equal(first.status, 200);
  assert.equal(first.result.decision.attentionVeto, 'work_status_unknown');
  assert.ok(first.result.evidence.every(item => item.status === 'not_requested'));
  assert.equal(changes(), baseline);
  const policy = { revision: 0, workMode: 'off_work', hourlyLimit: 2, cooldownMin: 10 };
  assert.equal((await request('attention', policy, { isLoopback: false })).status, 403);
  assert.equal((await request('attention', { ...policy, hourlyLimit: 5 })).status, 400);
  assert.equal((await request('attention', policy)).status, 200);
  assert.equal((await request('attention', policy)).status, 409);
  assert.equal(readAttentionPolicy(db, Date.now() + 9 * 3600000).workMode, 'unknown');
  const memoryEntry = { consent: true, action: 'remember', type: 'working', summary: 'private fixture text' };
  assert.equal((await request('evidence/memory', { ...memoryEntry, consent: false })).status, 400);
  assert.equal((await request('evidence/memory', memoryEntry)).status, 200);
  const graph = { consent: true, action: 'save', revision: 0, skills: [{ id: 'A' }, { id: 'B', requires: ['A'] }], events: [], targetId: 'B' };
  assert.equal((await request('evidence/knowledge', graph)).status, 200);
  const listed = await request('evidence/knowledge', { consent: true, action: 'list' });
  assert.equal(listed.result.skills.length, 2);
  const saved = changes();
  const review = sources => request('evidence/review', { consent: true, sources });
  const sources = {
    memory: { consent: true, action: 'search' },
    knowledge: { consent: true, action: 'review' },
    twin: { consent: true },
    multimodal: { consent: true, manual: true, sensitive: false, context: 'sheet', domRole: 'grid' },
    'personal-state': { consent: true, signals: [] },
  };
  const combined = await review(sources);
  assert.equal(combined.status, 200);
  assert.equal(combined.result.decision.nextAction, 'review_context');
  assert.equal(combined.result.arbitration.selected, 'none');
  assert.equal(combined.result.decision.permission, 'review_only');
  assert.deepEqual(combined.result.evidence.map(e => e.status), ['available', 'available', 'insufficient', 'tentative', 'insufficient']);
  assert.doesNotMatch(JSON.stringify(combined.result), /private fixture|targetId|sessionId/);
  const forbidden = await review({ memory: memoryEntry, knowledge: graph });
  assert.ok(forbidden.result.evidence.every(e => e.status !== 'available'));
  assert.equal(changes(), saved);
  await t.test('manual temporal corrections: stale lineage cannot disable a child, and disabled history cannot drive review', async t => {
    const dir = mkdtempSync(join(tmpdir(),'sg-memory-entry-'));
    let clock = Date.now();
    let local, mem;
    function reopen() {
      local?.close();
      local = openStateDb(join(dir,'state.sqlite'));
      mem = createMemoryStore({dataDir:dir,stateDb:local,nowFn:()=>new Date(clock)});
    }
    reopen();
    t.after(()=>{local.close();rmSync(dir,{recursive:true,force:true});});
    const opts = () => ({STATE_DB:local,MEMORY_STORE:mem});
    const send = (body,extra={}) => request('evidence/memory',{consent:true,...body},{...opts(),...extra});
    const browse = async () => (await send({action:'review',limit:8})).result.items;
    const joint = async (action='search') => (await request('evidence/review',
      {consent:true,sources:{memory:{consent:true,action}}},opts())).result;
    const count = () => local.db.prepare('SELECT total_changes() AS n').get().n;
    const before = count();
    assert.equal((await send({action:'review',consent:false})).status,400);
    assert.equal((await send({action:'review'},{isLoopback:false})).status,403);
    assert.deepEqual(await browse(),[]);
    assert.equal(count(),before);
    const item = mem.temporal.remember({consent:true,type:'semantic',provenance:'observed',
      evidenceIds:['secret_reference'],summary:'synthetic original'});
    const [old] = await browse();
    assert.equal(old.id,item.id);
    assert.equal(old.status,'active');
    assert.equal(old.provenance,'observed');
    assert.doesNotMatch(JSON.stringify(old),/secret_reference|lineage|evidenceIds/);
    const search = await send({action:'search'});
    assert.equal(search.result.items[0].provenance,'observed');
    assert.doesNotMatch(JSON.stringify(search.result),/secret_reference|token|evidenceIds|supersedes|relations/);
    const beforeEdit = count();
    const correct = {action:'correct',id:old.id,token:old.token,confirmed:true,summary:'synthetic revised'};
    assert.equal((await send({...correct,confirmed:false})).status,400);
    assert.equal((await send({...correct,provenance:'observed'})).status,400);
    assert.equal((await send(correct,{process:{env:{}}})).status,403);
    let revision=1;
    assert.equal((await send(correct,{decisionSettings:()=>({previewEnabled:true,revision}),
      readBody:async()=>{revision+=2;return {consent:true,...correct};}})).status,403);
    assert.equal((await joint('review')).evidence[0].status,'unavailable');
    assert.equal(count(),beforeEdit);
    clock+=1000;
    assert.equal((await send(correct)).status,200);
    assert.equal((await send(correct)).status,409);
    assert.equal((await send({action:'forget',id:old.id,token:old.token,confirmed:true})).status,409);
    const current = (await browse()).find(r=>r.status==='active');
    assert.notEqual(current.id,old.id);
    assert.equal(current.summary,'synthetic revised');
    assert.equal(current.provenance,'user_stated');
    const active = await joint();
    assert.equal(active.decision.nextAction,'review_context');
    assert.doesNotMatch(JSON.stringify(active),/synthetic|secret_reference|lineage/);
    const disable = {action:'disable',id:current.id,token:current.token,confirmed:true};
    assert.equal((await send({...disable,token:old.token})).status,409);
    assert.equal((await send({...disable,confirmed:false})).status,400);
    assert.equal((await send(disable)).status,200);
    assert.equal((await send(disable)).status,409);
    reopen();
    const check = count();
    const history = await browse();
    assert.ok(history.some(r=>r.id===current.id && r.status==='disabled'));
    assert.ok(!history.some(r=>r.status==='active'));
    assert.deepEqual((await send({action:'search',includeInferred:true})).result.items,[]);
    const withdrawn = await joint();
    assert.equal(withdrawn.evidence[0].status,'insufficient');
    assert.notEqual(withdrawn.decision.nextAction,'review_context');
    assert.equal(count(),check);
    assert.equal(existsSync(join(dir,'memory-store.json')),false);
    const expiring = await send({...memoryEntry,summary:'expires',expiresAt:new Date(clock+1000).toISOString()});
    const entry = (await browse()).find(r=>r.id===expiring.result.item.id);
    clock+=1000;
    assert.equal((await send({...correct,id:entry.id,token:entry.token})).status,409);
    assert.equal((await browse()).find(r=>r.id===entry.id).status,'expired');
    assert.equal((await joint()).evidence[0].status,'insufficient');
    const legacy = mem.addMemory({category:'episode',provenance:'user_confirmed',summary:'legacy fixture'}).item;
    const oldFile = readFileSync(mem.filePath,'utf8');
    assert.equal((await send({action:'migrate',ids:[legacy.id]})).status,200);
    const mirror = (await browse()).find(r=>r.legacy);
    assert.ok(mirror && !mirror.canCorrect && !mirror.canDisable && !mirror.canForget);
    const beforeLegacy = count();
    for (const action of ['correct','disable','forget']) {
      assert.equal((await send({action,id:mirror.id,token:mirror.token,confirmed:true,
        ...(action==='correct'?{summary:'incorrect reassignment'}:{})})).status,409);
    }
    assert.equal(count(),beforeLegacy);
    assert.equal(readFileSync(mem.filePath,'utf8'),oldFile);
  });

  const measuredAt = new Date().toISOString();
  writeFileSync(file, JSON.stringify({ main: [{ id: 'private-task', title: 'private title', status: 'active',
    nextStep: 'private work', nextStepUpdatedAt: measuredAt }] }));
  await t.test('tutor is explicit, same-origin and memory-only, never a joint review or an automatic grade', async () => {
    let now = Date.now();
    let calls = 0;
    const tutor = createTutorPractice();
    const start = {consent:true,action:'start'};
    const settingsOnly = {
      getJson(key, fallback) {
        assert.equal(key,'decision-settings-v1');
        return db.getJson(key,fallback);
      },
    };
    const send = (body = start, extra = {}) => request('evidence/tutor',body,{
      STATE_DB:settingsOnly, TUTOR:input=>{ calls++; return tutor(input,now); },
      readBody:async(_,limit)=>{ assert.equal(limit,1024); return body; },
      readFileSync:()=>{ throw Error('unexpected profile access'); },
      sendJson:(_,status,result,headers)=>{
        assert.equal(headers['Cache-Control'],'no-store');
        return {status,result};
      },...extra,
    });
    const before = changes();
    const snapshot = readFileSync(file,'utf8');
    for (const extra of [{isLoopback:false},{process:{env:{}}},
      {req:{method:'POST',headers:{...headers,origin:'http://localhost:39100'}}},
      {readBody:async()=>{delete env.STUDYGUARD_DECISION_SHADOW;return start;}}]) {
      assert.equal((await send(start,extra)).status,403);
    }
    env.STUDYGUARD_DECISION_SHADOW = '1';
    let revision = 0;
    assert.equal((await send(start,{decisionSettings:()=>({previewEnabled:true,revision}),
      readBody:async()=>{revision++;return start;}})).status,403);
    assert.equal((await send({action:'start'})).status,400);
    assert.equal((await send(start,{req:{method:'POST',headers:{...headers,'content-length':'1025'}}})).status,400);
    assert.equal((await request('evidence/review',{consent:true,sources:{tutor:start}})).status,400);
    assert.equal(calls,0);
    assert.equal((await send({...start,answer:'private freeform'})).status,400);
    const first = (await send()).result;
    const payload = (state,action) => ({consent:true,token:state.token,revision:state.revision,action});
    assert.equal(first.stage,'practice');
    assert.equal(first.solution,null);
    assert.equal(first.hint,null);
    assert.deepEqual((await send()).result,first);
    assert.equal((await send(payload(first,'solution'))).status,409);
    const {rows,threshold} = first.fixture;
    const wrong = rows.filter(row=>row.value<threshold).map(row=>row.id);
    const attempt = {...payload(first,'submit'),ids:wrong,external:false};
    const submitted = (await send(attempt)).result;
    assert.equal(submitted.attempts,1);
    assert.equal(submitted.correct,false);
    assert.equal(submitted.solution,null);
    assert.equal((await send(attempt)).status,409);
    assert.equal((await send({...attempt,revision:submitted.revision})).status,409);
    assert.equal((await send()).result.attempts,1);
    const hinted = (await send(payload(submitted,'hint'))).result;
    assert.ok(hinted.hint);
    assert.equal(hinted.solution,null);
    assert.equal((await send(payload(hinted,'end'))).result.stage,'ended');
    const second = (await send()).result;
    assert.notEqual(second.token,first.token);
    const solve = state => send({...payload(state,'submit'),external:false,
      ids:state.fixture.rows.filter(row=>row.value>=state.fixture.threshold).map(row=>row.id)});
    const success = (await solve(second)).result;
    assert.equal(success.correct,true);
    assert.equal(success.stage,'practice');
    const transfer = (await send(payload(success,'transfer'))).result;
    assert.equal(transfer.stage,'transfer');
    assert.equal(transfer.solution,null);
    assert.equal(transfer.attempts,0);
    const final = (await solve(transfer)).result;
    assert.equal(final.stage,'done');
    assert.equal(final.correct,true);
    assert.equal((await solve(transfer)).status,409);
    assert.equal((await send()).result.stage,'done');
    now += 16*60*1000;
    assert.equal((await send(payload(final,'end'))).status,409);
    const failed = await send(start,{TUTOR:()=>{throw Error('private');}});
    assert.equal(failed.status,503);
    assert.doesNotMatch(JSON.stringify(failed),/private/);
    assert.equal(changes(),before);
    assert.equal(readFileSync(file,'utf8'),snapshot);
  });

  await t.test('delayed transfer: trusted time, consent, restart and one local slot only', async t => {
    const path = join(dataDir,'delayed.sqlite');
    let store = openStateDb(path);
    let tutor = createTutorPractice();
    t.after(()=>{tutor.clear();store.close();});
    const key = 'tutor-delayed-v1';
    const snapshot = readFileSync(file,'utf8');
    const t0 = Date.now();
    let now = t0;
    class Clock extends Date { static now() {return now;} }
    const changes = () => store.db.prepare('SELECT total_changes() AS n').get().n;
    const send = (input,extra={}) => request('evidence/tutor',{consent:true,...input},{
      Date:Clock,STATE_DB:store,TUTOR:tutor,readFileSync:()=>{throw Error('unexpected profile access');},...extra,
    });
    const delayed = (action,revision,extra={}) => ({
      action:'delayed-'+action,delayedConsent:true,...(revision===undefined?{}:{delayedRevision:revision}),...extra,
    });
    const status = async () => (await send(delayed('status'))).result;
    const restart = () => {
      tutor.clear();
      store.close();
      store = openStateDb(path);
      tutor = createTutorPractice();
    };
    const launchTraining = async () => {
      const practice = (await send({action:'start'})).result;
      const token = practice.token;
      const solve = state => send({action:'submit',revision:state.revision,token,external:false,
        ids:state.fixture.rows.filter(row=>row.value>=state.fixture.threshold).map(row=>row.id)});
      const first = (await solve(practice)).result;
      const next = (await send({action:'transfer',token,revision:first.revision})).result;
      const done = (await solve(next)).result;
      assert.equal(done.stage,'done');
      return {token,revision:done.revision};
    };
    const baseline = changes();
    const training = await launchTraining();
    const empty = await status();
    assert.equal(empty.status,'none');
    const enroll = delayed('enroll',empty.delayedRevision,training);
    for (const patch of [{delayedConsent:false},{consent:false},{nowMs:t0},{answer:'private'}]) {
      assert.equal((await send({...enroll,...patch})).status,400);
    }
    assert.equal((await send(enroll,{isLoopback:false})).status,403);
    assert.equal((await send(enroll,{process:{env:{}}})).status,403);
    const allowedReads = [];
    const settingsOnly = {getJson(name,fallback){allowedReads.push(name);return store.getJson(name,fallback);}};
    assert.equal((await send(delayed('status'),{process:{env:{}},STATE_DB:settingsOnly})).status,403);
    assert.equal((await send({action:'delayed-status'},{STATE_DB:settingsOnly})).status,400);
    assert.ok(allowedReads.every(name=>name==='decision-settings-v1'));
    assert.equal(changes(),baseline);
    assert.equal(store.getJson(key),null);
    const waiting = (await send(enroll)).result;
    assert.equal(waiting.status,'waiting');
    assert.equal(Date.parse(waiting.dueAt),t0+86400000);
    assert.equal(waiting.fixture,null);
    assert.ok(!JSON.stringify(store.getJson(key)).includes(training.token));
    const saved = changes();
    assert.equal((await send(enroll)).status,409);
    const launch = delayed('launch',waiting.delayedRevision);
    assert.equal((await send(launch)).status,409);
    assert.equal(changes(),saved);
    restart();
    const afterRestart = changes();
    assert.deepEqual(await status(),waiting);
    now=t0-1;
    assert.ok([409,503].includes((await send(delayed('status'))).status));
    assert.ok([409,503].includes((await send(launch)).status));
    now=Date.parse(waiting.dueAt)-1;
    assert.equal((await status()).status,'waiting');
    now++;
    assert.equal((await status()).status,'due');
    assert.equal(changes(),afterRestart);
    const active = (await send(launch)).result;
    assert.equal(active.status,'active');
    assert.equal(active.correct,null);
    assert.equal((await send(launch)).status,409);
    restart();
    const resumed = await status();
    assert.deepEqual(resumed,active);
    const submit = delayed('submit',active.delayedRevision,{external:false,
      ids:active.fixture.rows.filter(r=>r.value>=active.fixture.threshold).map(r=>r.id)});
    assert.equal((await send({...submit,delayedConsent:false})).status,400);
    assert.equal((await send({...submit,external:'unknown'})).status,400);
    const result = (await send(submit)).result;
    assert.equal(result.status,'done');
    assert.equal(result.correct,true);
    const completed = changes();
    assert.equal((await send(submit)).status,409);
    assert.deepEqual(await status(),result);
    assert.equal(changes(),completed);
    const evidence = (action,rev,binding) => delayed(action,rev,{evidenceConsent:true,...(binding?{binding}:{})});
    const lookup = rev => send(evidence('evidence',rev));
    const readEvidence = evidence('evidence',result.delayedRevision);
    for (const field of ['consent','delayedConsent','evidenceConsent']) {
      assert.equal((await send({...readEvidence,[field]:false})).status,400);
    }
    assert.equal((await send(readEvidence,{isLoopback:false})).status,403);
    assert.equal((await send(readEvidence,{process:{env:{}}})).status,403);
    assert.equal((await send(readEvidence,{req:{method:'POST',headers:{...headers,origin:'https://invalid'}}})).status,403);
    const eligible = (await lookup(result.delayedRevision)).result;
    assert.equal(eligible.status,'eligible');
    assert.equal(eligible.skillId,'row_gte_threshold');
    assert.equal(eligible.archivedAt,null);
    assert.match(eligible.binding,/^[a-f0-9]{32}$/);
    const archive = evidence('archive',result.delayedRevision,eligible.binding);
    for (const patch of [{skillId:'excel'},{correct:true},{external:false},{submittedAt:now},
      {token:training.token},{ids:submit.ids},{note:'private'}]) {
      assert.equal((await send({...archive,...patch})).status,400);
    }
    const mismatched = (eligible.binding[0] === 'a' ? 'b' : 'a') + eligible.binding.slice(1);
    assert.equal((await send({...archive,binding:mismatched})).status,409);
    assert.equal((await send({...archive,delayedRevision:active.delayedRevision})).status,409);
    assert.equal(changes(),completed);
    const committed = (await send(archive)).result;
    assert.equal(committed.status,'archived');
    assert.equal(committed.skillId,'row_gte_threshold');
    assert.equal(Date.parse(committed.archivedAt),now);
    const afterArchive = changes();
    assert.equal((await send(archive)).status,409);
    assert.equal((await send(delayed('enroll',committed.delayedRevision,await launchTraining()))).status,409);
    assert.equal(changes(),afterArchive);
    assert.doesNotMatch(JSON.stringify(store.getJson(key)),/skillName|fixture|rows|threshold|token|seed|private|answer|ids/i);
    restart();
    const recovered = (await lookup(committed.delayedRevision)).result;
    assert.deepEqual(recovered,committed);
    const withdraw = evidence('withdraw',committed.delayedRevision,recovered.binding);
    const removed = (await send(withdraw)).result;
    assert.equal(removed.status,'eligible');
    assert.equal(removed.archivedAt,null);
    assert.equal((await status()).correct,true);
    assert.equal((await send(withdraw)).status,409);
    assert.equal((await send(archive)).status,409);
    const rearchived = (await send(evidence('archive',removed.delayedRevision,removed.binding))).result;
    assert.equal(rearchived.status,'archived');
    const cleared = (await send(delayed('clear',rearchived.delayedRevision))).result;
    assert.deepEqual(store.getJson(key),{revision:cleared.delayedRevision});
    assert.equal((await send(archive)).status,409);
    assert.equal(cleared.status,'none');
    let revision = cleared.delayedRevision;
    for (const external of [true,false]) {
      restart();
      const training = await launchTraining();
      const wait = (await send(delayed('enroll',revision,training))).result;
      now=Date.parse(wait.dueAt);
      const exercise = (await send(delayed('launch',wait.delayedRevision))).result;
      const ids = exercise.fixture.rows.filter(r=>external === (r.value>=exercise.fixture.threshold)).map(r=>r.id);
      const attempt = (await send(delayed('submit',exercise.delayedRevision,{ids,external}))).result;
      assert.equal(attempt.correct,external);
      const beforeReject = changes();
      const denied = (await lookup(attempt.delayedRevision)).result;
      assert.equal(denied.status,'ineligible');
      assert.equal(denied.archivedAt,null);
      assert.notEqual((await send(evidence('archive',attempt.delayedRevision,eligible.binding))).status,200);
      assert.equal(changes(),beforeReject);
      revision=(await send(delayed('clear',attempt.delayedRevision))).result.delayedRevision;
    }
    restart();
    const next = (await send(delayed('enroll',revision,await launchTraining()))).result;
    assert.equal(next.status,'waiting');
    now=Date.parse(next.expiresAt);
    assert.equal((await send(delayed('status'),{STATE_DB:{
      getJson(name,fallback){if(name===key)throw Error('secret malformed');return store.getJson(name,fallback);},
    }})).status,503);
    const beforeExpiry = changes();
    const expired = await status();
    assert.equal(expired.status,'expired');
    assert.equal(expired.correct,null);
    assert.equal(expired.fixture,null);
    assert.equal((await send(delayed('launch',next.delayedRevision))).status,409);
    assert.equal(changes(),beforeExpiry);
    const erased = (await send(delayed('clear',expired.delayedRevision))).result;
    assert.equal(erased.status,'none');
    assert.deepEqual(store.getJson(key),{revision:erased.delayedRevision});
    assert.equal(store.db.prepare('SELECT COUNT(*) AS n FROM kv_store').get().n,1);
    assert.equal(readFileSync(file,'utf8'),snapshot);
  });

  await t.test('official recall shadow is a separate explicit read; agendas, identifiers and content stay local', async () => {
    const body = {consent:true,action:'compare'};
    const send = (input = body, overrides = {}) => request('evidence/recall-comparison',input,overrides);
    let reads = 0;
    const read = (name, encoding) => { reads++; assert.equal(name,file); return readFileSync(name,encoding); };
    for (const extra of [{isLoopback:false}, {process:{env:{}}},
      {req:{method:'POST',headers:{...headers,origin:'https://outside.invalid'}}}]) {
      assert.equal((await send(body,{readFileSync:read,...extra})).status,403);
    }
    for (const input of [{consent:false},{action:'write'},{url:'private'},{nowMs:1}]) {
      assert.equal((await send({...body,...input},{readFileSync:read})).status,400);
    }
    assert.equal((await request('evidence/review',{consent:true,sources:{'recall-comparison':body}},{readFileSync:read})).status,400);
    assert.equal(reads,0);
    const baseline = changes();
    const empty = await send();
    assert.equal(empty.result.status,'insufficient');
    assert.equal(empty.result.metrics,null);
    for (const broken of [()=>'{',()=> '{"recallReviewLogs":null}',()=>{throw Error('private');}]) {
      assert.equal((await send(body,{readFileSync:broken})).status,503);
    }
    const original = readFileSync(file,'utf8');
    const start = Date.UTC(2020,0,1);
    const stamp = (day,i) => new Date(start + day*86400000 + i*1000).toISOString();
    const artifacts = Array.from({length:10},(_,i)=>({id:'private-'+i,recallCount:17,lastRecalledAt:stamp(16,i),
      note:'secret',fsrs:{stability:3},nextRecallAt:stamp(27,i)}));
    const recallReviewLogs = Array.from({length:17},(_,d)=>artifacts.map(({id},i)=>({
      artifactId:id,reviewedAt:stamp(d,i),rating:i%2?3:1,actual:i%2,fsrs6Prob:0.7,
      shadowProb:0.8,predictorVersion:'exp-subday-v1',elapsedDays:1,note:'secret',
    }))).flat();
    const data = JSON.stringify({artifacts,recallReviewLogs,main:[{title:'secret'}],activeSession:{questId:'secret'}});
    writeFileSync(file,data);
    try {
      const result = (await send(body,{readFileSync:read,compareFsrs7:(input,now)=>{
        assert.doesNotMatch(JSON.stringify(input),/secret|nextRecallAt|stability/);
        return compareFsrs7(input,now);
      }})).result;
      assert.equal(reads,1);
      assert.equal(result.source,'ts-fsrs@6.0.1');
      assert.equal(result.holdout,40);
      assert.deepEqual(Object.keys(result.metrics).sort(),['expSubday','fsrs6','fsrs7']);
      assert.equal(result.scheduleChanged,false);
      assert.equal(result.recommendSwitch,false);
      assert.doesNotMatch(JSON.stringify(result),/private|secret|artifactId|lastRecalledAt/);
      assert.deepEqual((await send()).result,result);
      assert.equal(readFileSync(file,'utf8'),data);
      assert.equal(changes(),baseline);
    } finally {writeFileSync(file,original);}
  });

  await t.test('arbitration uses saved due consent only; focus vetoes both and repeated review has no effects', async t => {
    const store = openStateDb(':memory:');
    t.after(() => store.close());
    const send = (body, extra = {}) => request('evidence/knowledge',body,{STATE_DB:store,...extra});
    const pair = (extra = {}, knowledge = sources.knowledge) => request('evidence/review',
      {consent:true,sources:{knowledge}},{STATE_DB:store,...extra}).then(r=>r.result);
    const statuses = result => result.arbitration.candidates.map(c=>c.status);
    const count = () => store.db.prepare('SELECT total_changes() AS n').get().n;
    const savedStep = readFileSync(file,'utf8');
    const settings = workMode => request('attention',{...policy,workMode,
      revision:readAttentionPolicy(store).revision},{STATE_DB:store});
    assert.equal((await settings('off_work')).status,200);
    assert.equal((await send(graph)).status,200);
    const suggestion = (await send(sources.knowledge)).result;
    assert.equal(suggestion.practiceStatus,undefined);
    assert.deepEqual(statuses(await pair()),['selected','unconfirmed']);
    const confirm = {consent:true,action:'plan',decision:'confirm',revision:suggestion.revision,
      proposalId:suggestion.proposal.proposalId};
    const committed = await send(confirm);
    assert.equal(committed.status,200);
    const savedCount = count();
    const due = await pair();
    assert.equal(due.decision.reason,'confirmed_due');
    assert.equal(due.decision.nextAction,'review_practice');
    assert.equal(due.decision.permission,'review_only');
    assert.equal(due.arbitration.selected,'knowledge');
    assert.deepEqual(statuses(due),['deferred','selected']);
    assert.deepEqual((await pair()).arbitration,due.arbitration);
    assert.doesNotMatch(JSON.stringify(due),/private|proposalId|skillId|revisionOfPlan/);
    assert.equal((await request('review',undefined,{STATE_DB:store})).result.arbitration,undefined);
    let reads = 0;
    const absent = await request('evidence/review',{consent:true,sources:{twin:sources.twin}},
      {STATE_DB:store,knowledgeAction:()=>{reads++;throw Error('no consent');}});
    assert.equal(reads,0);
    assert.equal(absent.result.arbitration,undefined);
    assert.deepEqual(statuses(await pair({knowledgeAction:()=>{throw Error('unreadable');}})),['selected','unavailable']);
    assert.deepEqual(statuses(await pair({readFileSync:()=>{throw Error('unreadable');}})),['unavailable','held']);
    writeFileSync(file,JSON.stringify({...JSON.parse(savedStep),activeSession:{sessionId:'private'}}));
    const focused = await pair();
    assert.equal(focused.decision.outcome,'hold');
    assert.deepEqual(statuses(focused),['held','held']);
    writeFileSync(file,JSON.stringify({main:[]}));
    assert.deepEqual(statuses(await pair()),['missing','selected']);
    writeFileSync(file,savedStep);
    assert.deepEqual(statuses(await pair({SYS:{notify:{enabled:false}}})),['held','held']);
    assert.equal(count(),savedCount);
    assert.equal((await settings('working')).status,200);
    assert.deepEqual(statuses(await pair()),['held','held']);
    assert.equal((await settings('off_work')).status,200);
    const postponed = await send({...confirm,decision:'postpone',revision:committed.result.revision});
    assert.equal(postponed.status,200);
    assert.deepEqual(statuses(await pair()),['selected','future']);
    assert.equal(readFileSync(file,'utf8'),savedStep);
  });

  const self = { authorized: true, source: 'self', kind: 'self_report', hint: 'ease', atMs: Date.now(), confidence: 0.9 };
  const device = { mode: 'device', consent: true, signals: [self] };
  const latest = { metrics: { stress: 74 }, metricTimes: { stress: measuredAt },
    metricMeta: { stress: { measuredAt, quality: 'ok', stale: false, fromFallback: false } } };
  let watchReads = 0;
  const WATCH = { status: () => { watchReads++; return { ok: true, enabled: true, latest }; } };
  const invoke = (value, optIn) => request('evidence/review',
    { consent: true, sources: { 'personal-state': value } }, { cfg: { personalState: { watchOptIn: optIn } }, WATCH });
  const notAuthorized = (await invoke(device, false)).result;
  assert.equal(notAuthorized.decision.nextAction, 'review_saved_step');
  assert.equal(notAuthorized.attention.watchOptIn, false);
  assert.equal(notAuthorized.evidence.find(e => e.source === 'personal-state').reason, 'watch_not_authorized');
  assert.equal(watchReads, 0);
  assert.equal((await invoke({ ...device, mode: 'manual_preview' }, true)).result.decision.nextAction, 'review_saved_step');
  assert.equal(watchReads, 0);
  const watchOnly = { mode: 'device', consent: true, signals: [] };
  const only = (await request('evidence/personal-state', watchOnly, {
    cfg: { personalState: { watchOptIn: true } }, WATCH,
  })).result;
  assert.equal(only.inputMode, 'device');
  assert.deepEqual(only.sources, ['watch']);
  assert.equal(only.state, 'unknown');
  assert.equal(only.adviceAllowed, false);
  assert.deepEqual(only.reasons, ['insufficient_evidence']);
  assert.doesNotMatch(JSON.stringify(only), /self_report|stress|metricTimes/);
  assert.equal((await invoke(watchOnly, true)).result.decision.nextAction, 'review_saved_step');
  assert.equal(watchReads, 2);
  const reduced = (await invoke(device, true)).result;
  assert.equal(reduced.decision.nextAction, 'review_shorter_step');
  assert.equal(reduced.decision.permission, 'review_only');
  assert.equal(watchReads, 3);
  assert.doesNotMatch(JSON.stringify(reduced), /private|stress|metricTimes/);
  latest.metricMeta.stress.stale = true;
  const expiredDevice = (await invoke(device, true)).result;
  assert.equal(expiredDevice.decision.nextAction, 'review_saved_step');
  assert.equal(expiredDevice.evidence.find(e => e.source === 'personal-state').reason, 'watch_expired');
  const direct = (overrides = {}) => request('evidence/personal-state', device, {
    cfg: { personalState: { watchOptIn: true } }, WATCH, ...overrides,
  });
  assert.equal((await direct({ cfg: {} })).result.availability, 'watch_not_authorized');
  const expiredSample = await direct();
  assert.equal(expiredSample.status, 503);
  assert.equal(expiredSample.result.availability, 'watch_expired');
  const unsafe = await direct({ personalStateAction: () => ({ ok: false, error: 'unavailable', availability: 'private reading' }) });
  assert.equal(unsafe.result.availability, undefined);
  assert.doesNotMatch(JSON.stringify([expiredDevice, expiredSample, unsafe]), /private reading|metricTimes|stress/);
  assert.equal(changes(), saved);
  writeFileSync(file, JSON.stringify({ main: [], artifacts: [] }));
  assert.equal((await request('attention', { ...policy, revision: 1, workMode: 'working' })).status, 200);
  const blocked = (await review(sources)).result.decision;
  assert.equal(blocked.outcome, 'hold');
  assert.equal(blocked.reason, 'working');
  assert.equal((await request('attention', { ...policy, revision: 2 })).status, 200);
  system.notify = { quietStart: new Date().getHours(), quietEnd: (new Date().getHours() + 1) % 24 };
  assert.equal((await review(sources)).result.decision.reason, 'quiet');

  await t.test('completion evidence stays voluntary, same-origin, server-timed and outside joint review', async () => {
    const store = openStateDb(':memory:');
    try {
      const before = readFileSync(file, 'utf8');
      const key = 'twin-completion-v1';
      const count = () => store.db.prepare('SELECT total_changes() AS n').get().n;
      let now = Date.now();
      const clock = class extends Date { static now() { return now; } };
      let ratingReads = 0;
      const scoped = { ...store, getJson(name, fallback) {
        if (name.startsWith('twin-effort-v1:')) ratingReads++;
        else if (name !== key && name !== 'decision-settings-v1') throw Error('unrelated data read');
        return store.getJson(name, fallback);
      } };
      const send = (body, overrides = {}) => request('evidence/twin', body, {
        STATE_DB: body.action ? scoped : store, Date: clock,
        readBody: async (_, size) => size === 1024 ? body : null, ...overrides,
      });
      const list = { consent: true, action: 'completion-list' };
      const plan = { consent: true, action: 'completion-plan', revision: 0, minutes: 15, group: 'study' };
      const initial = count();
      assert.equal((await send(plan, { process: { env: {} } })).status, 403);
      assert.equal((await send(plan, { isLoopback: false })).status, 403);
      assert.equal((await send(plan, { req: { method: 'POST', headers: { ...headers, origin: 'https://invalid' } } })).status, 403);
      assert.equal((await send(plan, { req: { method: 'POST', headers: { ...headers, 'content-length': '1025' } } })).status, 400);
      for (const patch of [{ consent: false }, { nowMs: now }, { note: 'private' }, { heartRate: 70 }, { taskId: 'x' }]) {
        assert.equal((await send({ ...plan, ...patch })).status, 400);
      }
      for (const twin of [list, plan]) {
        const joint = await request('evidence/review', { consent: true, sources: { twin } }, { STATE_DB: store });
        assert.equal(joint.result.evidence.find(e => e.source === 'twin').status, 'unavailable');
      }
      assert.equal((await send(list)).result.pending, null);
      assert.equal(count(), initial);
      assert.equal(store.getJson(key), null);
      const created = (await send(plan)).result;
      assert.equal(created.scope, 'declared_plan_completion');
      assert.equal(Date.parse(created.pending.plannedAt), now);
      assert.equal(Date.parse(created.pending.dueAt), now + 15 * 60000);
      const pendingChanges = count();
      const outcome = { consent: true, action: 'completion-outcome', revision: created.revision,
        id: created.pending.id, outcome: 'finished' };
      assert.equal((await send(plan)).status, 409);
      assert.equal((await send(outcome)).status, 409);
      const legacy = (await send({ consent: true })).result;
      assert.equal(legacy.scope, 'completed_main_output_confirmation');
      assert.equal(legacy.pending, undefined);
      assert.equal(count(), pendingChanges);
      now += 15 * 60000;
      const finished = await send(outcome);
      assert.equal(finished.status, 200);
      assert.equal(finished.result.pending, null);
      const finishedChanges = count();
      assert.equal((await send(outcome)).status, 409);
      assert.equal((await send(list)).result.revision, finished.result.revision);
      assert.equal(count(), finishedChanges);
      const second = (await send({ ...plan, revision: finished.result.revision })).result;
      const pending = count();
      const begun = now;
      now--;
      assert.equal((await send(list)).status, 409);
      now = begun + (15 + 24 * 60) * 60000 + 1;
      const expired = (await send(list)).result;
      assert.equal(expired.pending, null);
      assert.equal(expired.counts.finished, 1);
      assert.equal(expired.counts.unfinished, 0);
      assert.equal(expired.counts.unknown, 1);
      assert.equal(expired.counts.unreported, 1);
      assert.equal(expired.scenarios.find(s => s.minutes === 15 && s.group === 'study').sampleCount, 1);
      assert.ok(expired.scenarios.every(s => s.estimate === null));
      assert.equal((await send({ ...outcome, revision: second.revision, id: second.pending.id })).status, 409);
      assert.equal(count(), pending);
      const effortList = { ...list, effortConsent: true };
      const ordinary = result => assert.doesNotMatch(JSON.stringify(result), /"effort/i);
      ordinary(expired);
      const initialEffort = (await send(effortList)).result;
      assert.equal(initialEffort.effortCounts.rated, 0);
      assert.equal(initialEffort.effortCounts.easy, 0);
      assert.equal(initialEffort.effortCounts.missing, 1); // only one known answer
      assert.equal(count(), pending);
      const another = (await send({ ...plan, revision: expired.revision })).result;
      const rate = { ...outcome, id: another.pending.id, revision: another.revision,
        effortConsent: true, effort: 'hard', outcome: 'unfinished' };
      const beforeRating = count();
      assert.equal((await send(rate)).status, 409);
      now += 15 * 60000;
      const { effortConsent, ...withoutConsent } = rate;
      assert.equal(effortConsent, true);
      assert.equal((await send(withoutConsent)).status, 400);
      for (const patch of [{ effortConsent: false }, { effort: 0 }, { effort: 'private free text' },
        { outcome: 'unknown' }, { outcome: 'withdrawn' }, { source: 'watch' }, { stress: 61 }]) {
        assert.equal((await send({ ...rate, ...patch })).status, 400);
      }
      assert.equal((await send(rate, { isLoopback: false })).status, 403);
      assert.equal((await send(effortList, { process: { env: {} } })).status, 403);
      let accesses = 0;
      for (const twin of [rate, effortList]) {
        const joint = await request('evidence/review', { consent: true, sources: { twin } }, {
          STATE_DB: store, twinAction() { accesses++; throw Error('unexpected read'); },
        });
        assert.equal(joint.result.evidence.find(e => e.source === 'twin').status, 'unavailable');
        ordinary(joint.result);
      }
      assert.equal(accesses, 0);
      assert.equal(count(), beforeRating);
      const rated = await send(rate);
      assert.equal(rated.status, 200);
      ordinary(rated.result);
      const afterRating = count();
      const readsBeforeList = ratingReads;
      ordinary((await send(list)).result);
      assert.equal(ratingReads, readsBeforeList);
      const visible = (await send(effortList)).result;
      assert.ok(ratingReads > readsBeforeList);
      const ratingKey = 'twin-effort-v1:' + rate.id;
      assert.equal(store.getJson(ratingKey), 'hard');
      assert.equal(visible.effortCounts.rated, 1);
      assert.equal(visible.effortCounts.hard, 1);
      assert.equal(visible.effortCounts.easy, 0);
      assert.equal(visible.effortCounts.missing, 1);
      assert.ok(visible.scenarios.every(s => s.effort.estimate === null));
      const erase = { consent: true, action: 'completion-clear-effort', revision: visible.revision };
      assert.equal((await send(erase)).status, 400);
      assert.equal((await send({ ...erase, effortConsent: true, revision: another.revision })).status, 409);
      assert.equal(count(), afterRating);
      const erased = await send({ ...erase, effortConsent: true });
      assert.equal(erased.status, 200);
      ordinary(erased.result);
      const retained = (await send(effortList)).result;
      assert.deepEqual(retained.counts, visible.counts);
      assert.equal(retained.effortCounts.rated, 0);
      assert.equal(retained.effortCounts.missing, 2);
      assert.equal(store.getJson(ratingKey), null);
      assert.deepEqual(erased.result.scenarios, rated.result.scenarios);
      assert.doesNotMatch(JSON.stringify(store.getJson(key)), /"hard"|"easy"|"moderate"/);
      const clear = { consent: true, action: 'completion-clear', revision: retained.revision };
      assert.equal((await send(clear)).status, 200);
      assert.equal((await send(plan)).status, 409);
      store.setJson(key, { revision: 'broken' });
      const unchanged = count();
      assert.equal((await send(list)).status, 503);
      assert.equal((await send(plan)).status, 503);
      assert.equal(count(), unchanged);
      assert.equal(readFileSync(file, 'utf8'), before);
      assert.equal(store.getJson('quests'), null);
    } finally {
      store.close();
    }
  });

  await t.test('manual scene review: enums never enter OCR, image processing requires its own consent', async () => {
    const initial = changes();
    const meta = { consent: true, manual: true, sensitive: false, context: 'unknown' };
    const image = { mime: 'image/png', consent: true, ocrConsent: true, visionConsent: false, base64: 'private-fixture' };
    const sample = { ...meta, image };
    const imagePath = 'evidence/multimodal-image';
    let invoked = 0, configs = 0, reads = 0;
    const context = {
      PAGE: {}, resolveT2: value => value, modelCfgOf: () => { configs++; return {}; },
      multimodalPreview: async (_, config) => {
        invoked++;
        config();
        return { ok: true, label: 'unknown', source: 'ocr' };
      },
    };
    const reqWith = extra => ({ method: 'POST', headers: { ...headers, ...extra } });
    const read = (body, bytes) => async (_, limit) => {
      reads++;
      assert.equal(limit, bytes);
      return body;
    };
    const scene = await request('evidence/multimodal', meta, { ...context, readBody: read(meta, 512) });
    assert.equal(scene.result.source, 'metadata');
    assert.equal((await request('evidence/multimodal', sample, context)).status, 400);
    assert.equal((await request('evidence/multimodal', sample, {
      ...context, req: reqWith({ 'content-length': '513' }), readBody: read(sample, 512),
    })).status, 400);
    assert.equal(reads, 1);
    const combined = await request('evidence/review', { consent: true, sources: { multimodal: sample } }, context);
    assert.equal(combined.result.evidence[3].status, 'unavailable');
    assert.equal((await request('evidence/review', { consent: true, sources: { 'multimodal-image': sample } }, context)).status, 400);
    for (const patch of [{ sensitive: true }, { manual: false }, { consent: false }, { context: 'sheet' },
      { domRole: 'grid' }, { image: { ...image, consent: false } },
      { image: { ...image, ocrConsent: false, visionConsent: true } },
      { image: { ...image, visionConsent: undefined } }, { image: { consent: true } }]) {
      assert.equal((await request(imagePath, { ...sample, ...patch }, context)).status, 400);
    }
    assert.equal((await request(imagePath, sample, { ...context, req: reqWith({ origin: 'https://invalid' }) })).status, 403);
    assert.equal((await request(imagePath, sample, { ...context, isLoopback: false })).status, 403);
    assert.equal((await request(imagePath, sample, { ...context, process: { env: {} } })).status, 403);
    assert.equal(invoked, 0);
    const malformed = await request(imagePath, { ...meta, image: { ...image, base64: 'AAAA', visionConsent: true } });
    assert.equal(malformed.status, 400);
    const ocr = await request(imagePath, sample, { ...context, readBody: read(sample, 150 * 1024) });
    assert.equal(ocr.status, 200);
    assert.equal(invoked, 1);
    assert.equal(configs, 0);
    const both = { ...meta, image: { ...image, visionConsent: true } };
    assert.equal((await request(imagePath, both, context)).status, 200);
    assert.equal(configs, 1);
    const revoked = await request(imagePath, both, { ...context, multimodalPreview: (_, config) => {
      delete env.STUDYGUARD_DECISION_SHADOW;
      config();
      return { ok: true };
    } });
    env.STUDYGUARD_DECISION_SHADOW = '1';
    assert.equal(revoked.status, 403);
    assert.equal(configs, 1);
    const failure = await request(imagePath, both, { multimodalPreview: () => { throw Error(image.base64); } });
    assert.equal(failure.status, 503);
    assert.doesNotMatch(JSON.stringify(failure), /private-fixture/);
    assert.equal(changes(), initial);
  });

  await t.test('knowledge plan: consent, linked-only snapshot, read failures vs stale evidence, no scheduling', async () => {
    system.notify = { quietStart: 0, quietEnd: 0 };
    const knowledge = (body, overrides) => request('evidence/knowledge', { consent: true, ...body }, overrides);
    const reviewGraph = { action: 'review', useArtifacts: true };
    const denied = () => { throw Object.assign(Error('private file'), { code: 'EACCES' }); };
    assert.equal((await knowledge(reviewGraph, { readFileSync: denied })).status, 200); // no links
    const linked = { ...graph, revision: listed.result.revision, useArtifacts: true,
      skills: [{ id: 'A', artifactIds: ['art_1'] }, { id: 'B', requires: ['A'] }] };
    const day = 86400000;
    const ago = n => new Date(Date.now() - n * day).toISOString();
    const row = { id: 'art_1', ts: ago(3), status: 'verified', note: 'private note',
      fsrs: { stability: 3 }, projectId: 'private-project', delayedChecks: [{ intervalDay: 1,
        dueAt: ago(2), status: 'pending', passed: null, checkedAt: '', note: 'private check' }] };
    const snapshot = () => JSON.stringify({ main: [], activeSession: null, artifacts: [
      { id: 'art_2', note: 'private other', delayedChecks: 'not requested' }, row,
    ] });
    writeFileSync(file, snapshot());
    assert.equal((await knowledge(linked)).status, 200);
    const beforePreview = changes();
    const preview = await knowledge(reviewGraph);
    assert.equal(preview.status, 200);
    assert.equal(preview.result.proposal.skillId, 'A');
    assert.equal(preview.result.proposal.canConfirm, true);
    assert.doesNotMatch(JSON.stringify(preview.result), /private|art_2|stability/);
    const confirm = { action: 'plan', useArtifacts: true, revision: preview.result.revision,
      proposalId: preview.result.proposal.proposalId, decision: 'confirm' };
    assert.equal((await knowledge(confirm, { isLoopback: false })).status, 403);
    assert.equal((await knowledge(confirm, { req: { method: 'POST', headers: { ...headers, origin: 'http://elsewhere' } } })).status, 403);
    assert.equal((await knowledge({ ...confirm, consent: false })).status, 400);
    assert.equal((await review({ knowledge: { ...confirm, consent: true } })).result.evidence[1].status, 'unavailable');
    for (const read of [denied, () => { throw Object.assign(Error('missing'), { code: 'ENOENT' }); },
      () => '{', () => '{}', () => '{"artifacts":{}}', () => JSON.stringify({ artifacts: [row, row] }),
      () => JSON.stringify({ artifacts: [{ ...row, nextRecallAt: 'broken' }] }),
      () => JSON.stringify({ artifacts: [{ ...row, delayedChecks: [{}] }] })]) {
      const failure = await knowledge(confirm, { readFileSync: read });
      assert.equal(failure.status, 503);
      assert.equal(failure.result.error, 'unavailable');
    }
    assert.equal(changes(), beforePreview);
    Object.assign(row.delayedChecks[0], { checkedAt: ago(1), passed: false, status: 'retry', assistanceLevel: 'independent' });
    writeFileSync(file, snapshot());
    assert.equal((await knowledge(confirm)).status, 409);
    assert.equal(changes(), beforePreview);
    const retry = (await knowledge(reviewGraph)).result;
    const latest = { ...confirm, proposalId: retry.proposal.proposalId };
    const savedPlan = await knowledge(latest);
    assert.equal(savedPlan.status, 200);
    assert.equal(savedPlan.result.plan.status, 'confirmed');
    const afterConfirm = changes();
    const originalEvidence = row.nextRecallAt;
    row.nextRecallAt = ago(1);
    writeFileSync(file,snapshot());
    const stale = await review({knowledge:{...reviewGraph,consent:true}});
    assert.equal(stale.result.arbitration.candidates[1].status,'stale');
    row.nextRecallAt = originalEvidence;
    writeFileSync(file,snapshot());
    const confirmed = await receipts({readFileSync:denied});
    assert.equal(confirmed.result.items[0].recovery, 'review_plan');
    assert.equal((await knowledge(latest)).status, 200);
    assert.equal((await knowledge({ ...latest, decision: 'postpone' })).status, 409);
    assert.equal(changes(), afterConfirm);
    const delayed = await knowledge({ ...latest, decision: 'postpone', revision: savedPlan.result.revision });
    assert.equal(delayed.status, 200);
    assert.equal(delayed.result.plan.status, 'postponed');
    const held = await review({ knowledge: { ...reviewGraph, consent: true } });
    assert.notEqual(held.result.decision.nextAction, 'review_practice');
    const withdrawn = await knowledge({ action: 'plan', decision: 'withdraw', revision: delayed.result.revision,
      proposalId: delayed.result.plan.proposalId }, { readFileSync: denied });
    assert.equal(withdrawn.status, 200);
    assert.equal(withdrawn.result.plan, null);
    const now = Date.now();
    const timer = {previewId:'f'.repeat(32),status:'started',createdAtMs:now-1,expiresAtMs:now+60000,revision:1,startedAtMs:now};
    db.setJson('decision-queue-v1',[timer]);
    const beforeIndex = changes();
    const index = (await receipts({readFileSync:denied})).result;
    assert.deepEqual(index.items.map(r=>r.action), ['start','withdraw','postpone','confirm']);
    assert.equal(index.items.at(-1).id,confirmed.result.items[0].id);
    assert.ok(index.items.slice(1).every(r=>r.recovery==='none' && r.status==='verified'));
    assert.ok(!JSON.stringify(index).includes(timer.previewId) && !JSON.stringify(index).includes(latest.proposalId));
    assert.deepEqual((await receipts()).result,index);
    assert.equal(changes(),beforeIndex);
    db.setJson('decision-queue-v1',[timer,timer]);
    assert.equal((await receipts()).status,503);
    db.deleteKey('decision-queue-v1');
    assert.equal(readFileSync(file, 'utf8'), snapshot());
    row.nextRecallAt = ago(1);
    writeFileSync(file, snapshot());
    const dueNow = await review({ knowledge: { ...reviewGraph, consent: true } });
    assert.equal(dueNow.result.evidence[1].reason, 'due_review');
    assert.equal(dueNow.result.arbitration.candidates[1].status, 'unconfirmed');
    assert.equal(dueNow.result.decision.permission, 'none');
    const old = (await knowledge(reviewGraph)).result;
    assert.equal((await knowledge({ ...linked, revision: old.revision, targetId: 'A' })).status, 200);
    assert.equal((await knowledge({ ...confirm, revision: old.revision, proposalId: old.proposal.proposalId })).status, 409);
    assert.equal(readFileSync(file, 'utf8'), snapshot());
  });
});

test('paired phone: local opt-in, bounded lease, shared competition, one confirmed channel report only', t => {
  const dataDir = mkdtempSync(join(tmpdir(), 'sg-lease-'));
  const db = openStateDb(':memory:');
  t.after(() => { db.close(); rmSync(dataDir, { recursive: true, force: true }); });
  const source = readFileSync(new URL('./guard.mjs', import.meta.url), 'utf8');
  const env = { STUDYGUARD_DECISION_SHADOW: '1' };
  let now = Date.now();
  const SYS = { notify: { quietStart: 0, quietEnd: 0 } };
  const scope = {
    ...decisionTools, STATE_DB: db, process: { env }, SYS, cfg: {}, path: { join }, DATA_DIR: dataDir,
    Date: class extends Date { static now() { return now; } },
    readPauseUntil: () => 0, readFocusUntil: () => 0, VALID_PATH: 'valid', readJson: () => null,
    getAttentionCoherence: () => ({ status: 'steady' }),
  };
  const helpers = source.slice(source.indexOf('function decisionContext('), source.indexOf('function currentReview('));
  const attentionGuard = runInNewContext(helpers + '\npulseAttentionGuard', scope);
  const engine = createProactiveEngine({ dataDir, stateDb: db, attentionGuard, nowFn: () => new Date(now) });
  const route = runInNewContext(helpers + '\nmobileAttention', { ...scope, PROACTIVE: engine });
  const binding = 'a'.repeat(64);
  const claim = n => route('claim', { nudgeId: 'learning_tip', requestId: 'fc93c851-a10b-443b-9c78-77a123ab13e' + n }, binding);
  const ack = (ticket, displayed, group = binding) => route('ack', { claimId: ticket.claimId, displayed }, group);
  const policy = (revision, mobileOptIn, workMode = 'off_work') => decisionTools.updateAttentionPolicy({
    revision, hourlyLimit: 1, cooldownMin: 0, workMode, mobileOptIn, dailyOptIn: true,
  }, db);
  const usage = () => engine.attentionUsage(now);
  assert.equal(route('mode'), 'legacy');
  assert.equal(claim(1).error, 'denied');
  assert.equal(policy(0, 1).error, 'invalid');
  assert.ok(policy(0, true, 'unknown').ok);
  now = Date.now();
  assert.equal(route('mode'), 'shared');
  assert.equal(claim(1).error, 'denied');
  assert.ok(policy(1, true).ok);
  now = Date.now();
  SYS.notify.enabled = false;
  assert.equal(claim(1).error, 'denied');
  SYS.notify.enabled = true;
  const ticket = claim(1);
  assert.equal(ticket.status, 'reserved');
  assert.equal(ticket.ttlMs, 15000);
  assert.equal(usage().reserved, 1);
  assert.equal(usage().used, 0);
  assert.equal(claim(1).error, 'duplicate');
  assert.equal(claim(2).error, 'denied');
  assert.equal(ack(ticket, true, 'b'.repeat(64)).error, 'expired');
  assert.equal(ack(ticket, 1).error, 'invalid');
  let writes = 0;
  const dispatch = () => { writes++; return true; };
  assert.equal(engine.gatePulse('streak_risk', 'msg', {}, { dispatch, reminder: true }).reason, 'reserved');
  assert.equal(engine.gateInbox('idle', {}, dispatch).reason, 'reserved');
  assert.equal(writes, 0);
  assert.equal(ack(ticket, false).status, 'failed');
  assert.equal(ack(ticket, true).error, 'expired');
  const stale = claim(2);
  now += 15000;
  assert.equal(ack(stale, true).error, 'expired');
  assert.equal(usage().reserved, 0);
  assert.equal(engine.dispatchSnapshot().receipts[0].status, 'expired');
  const accepted = claim(3);
  assert.equal(ack(accepted, true).status, 'channel_accepted');
  assert.equal(ack(accepted, true).error, 'expired');
  assert.equal(usage().used, 1);
  assert.equal(usage().reserved, 0);
  assert.equal(decisionTools.readAttentionPolicy(db, now).dailyEmitted, 1);
  assert.equal(engine.gateInbox('idle', {}, dispatch).reason, 'hourly_limit');
  assert.equal(claim(4).error, 'duplicate');
  assert.equal(JSON.stringify(engine.dispatchSnapshot()).includes(accepted.claimId), false);
  assert.equal(decisionTools.updateDecisionSettings({ revision: 0, setting: 'preview', enabled: false }, db, env).status, 200);
  assert.equal(decisionTools.readAttentionPolicy(db).mobileOptIn, false);
  assert.equal(route('mode'), 'legacy');
});

test('actual pulse gateway: vetoes precede dispatch; daily count needs consent and one successful write', t => {
  const dataDir = mkdtempSync(join(tmpdir(), 'studyguard-pulses-'));
  const db = openStateDb(':memory:');
  t.after(() => { db.close(); rmSync(dataDir, { recursive: true, force: true }); });
  const source = readFileSync(new URL('./guard.mjs', import.meta.url), 'utf8');
  const env = { STUDYGUARD_DECISION_SHADOW: '1' };
  const system = { notify: { quietStart: 0, quietEnd: 0 } };
  const receivers = new Set();
  let focus = false;
  let writes = 0;
  const scope = {
    ...decisionTools, STATE_DB: db, process: { env }, SSE_CLIENTS: receivers,
    SYS: system, cfg: {}, readPauseUntil: () => 0, readFocusUntil: () => 0,
    VALID_PATH: 'unused', readJson: () => null, WATCH: null,
    GROWTH: { loadQuests: () => ({ activeSession: focus ? { questId: 'private' } : null }) },
    getAttentionCoherence: () => ({ status: 'steady' }),
  };
  const attentionGuard = runInNewContext(source.slice(source.indexOf('function decisionContext('),
    source.indexOf('function currentReview(')) + '\npulseAttentionGuard', scope);
  const engine = createProactiveEngine({ dataDir, stateDb: db, attentionGuard });
  const emit = runInNewContext(source.slice(source.indexOf('function emitSystemPulse('),
    source.indexOf('let lastUltradianPulseAt')) + '\nemitSystemPulse', { ...scope, PROACTIVE: engine });
  const base = { hourlyLimit: 4, cooldownMin: 0, workMode: 'off_work' };
  const policy = (revision, patch) => decisionTools.updateAttentionPolicy({ ...base, revision, ...patch }, db);
  const today = () => decisionTools.readAttentionPolicy(db).dailyEmitted;
  assert.equal(emit('first', 'msg').reason, 'work_status_unknown');
  assert.equal(policy(0).ok, true);
  assert.equal(emit('first', 'msg').reason, 'no_receiver');
  receivers.add({ write: () => { writes++; } });
  assert.equal(emit('first', 'msg').delivered, true);
  assert.equal(today(), null);
  assert.equal(db.getJson('decision-attention-today-v1'), null);
  assert.equal(policy(1, { dailyOptIn: true }).ok, true);
  assert.equal(today(), 0);
  focus = true;
  assert.equal(emit('second', 'msg').reason, 'deep_focus');
  focus = false;
  system.notify = { quietStart: new Date().getHours(), quietEnd: (new Date().getHours() + 1) % 24 };
  assert.equal(emit('second', 'msg').reason, 'quiet');
  system.notify = { quietStart: 0, quietEnd: 0 };
  receivers.add({ write: () => { writes++; } });
  assert.equal(emit('second', 'msg').delivered, true);
  assert.equal(writes, 3);
  assert.equal(today(), 1);
  assert.equal(emit('second', 'msg').reason, 'duplicate');
  assert.equal(emit('manual', 'msg', { userInitiated: true }).delivered, true);
  assert.equal(emit('sensor_update', '').delivered, true);
  assert.equal(today(), 1);
  assert.equal(policy(2, { hourlyLimit: 2 }).ok, true);
  assert.equal(emit('third', 'msg').reason, 'hourly_limit');
  assert.equal(policy(3).ok, true);
  receivers.clear();
  receivers.add({ write: () => { throw Error('closed'); } });
  emit('third', 'msg');
  assert.equal(today(), 1);
  assert.deepEqual(Object.keys(db.getJson('decision-attention-today-v1')).sort(), ['count', 'day']);
  assert.equal(decisionTools.readAttentionPolicy(db, Date.now() + 36 * 3600000).dailyEmitted, 0);
  assert.equal(policy(4, { dailyOptIn: false }).ok, true);
  assert.equal(db.getJson('decision-attention-today-v1'), null);
  assert.equal(policy(5, { dailyOptIn: true }).ok, true);
  assert.equal(decisionTools.recordDailyEmission(db, env), true);
  assert.equal(updateDecisionSettings({ setting: 'preview', enabled: false, revision: 0 }, db, env).status, 200);
  assert.equal(db.getJson('decision-attention-today-v1'), null);
  assert.equal(decisionTools.recordDailyEmission(db, env), false);
});
