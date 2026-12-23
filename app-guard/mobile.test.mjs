import test from 'node:test';
import { deviceTask, deviceSession } from './growth.mjs';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { runInNewContext } from 'node:vm';
import { tokenOk } from './agent.mjs';
import { handleIntegrationRoutes, isAllowedLanRequest } from './routes-integration.mjs';
import { createProactiveEngine } from './proactive-engine.mjs';
import { openStateDb } from './state-db.mjs';
import * as decisionTools from './decision-coordinator.mjs';
import os from 'node:os';
import path from 'node:path';
import { createMobileSync } from './mobile.mjs';
import { createQuota2 } from './quota2.mjs';

test('paired mobile attention: policy polling is free, claim and ack are authenticated, scoped and expiring', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-mobile-lease-'));
  const db = openStateDb(':memory:');
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  let now = Date.now();
  const guard = readFileSync(new URL('./guard.mjs', import.meta.url), 'utf8');
  const section = (a, b) => guard.slice(guard.indexOf(a), guard.indexOf(b, guard.indexOf(a)));
  const helpers = section('function readJson(p, def,', 'const WATCH = createWatchSync(') +
    section('function decisionContext(', 'function currentReview(');
  const ctx = {
    ...decisionTools, STATE_DB: db, process: { env: { STUDYGUARD_DECISION_SHADOW: '1' } },
    SYS: { notify: { quietStart: 0, quietEnd: 0 } }, cfg: {}, path, DATA_DIR: dir,
    Date: class extends Date { static now() { return now; } },
    getAttentionCoherence: () => ({ status: 'steady' }), VALID_PATH: 'valid',
    readPauseUntil: () => 0, readFocusUntil: () => 0,
    readFileSync: name => name === 'valid' ? '{"restUntil":0}' : '{"main":[]}',
  };
  const engine = createProactiveEngine({ dataDir: dir, nowFn: () => new Date(now),
    attentionGuard: runInNewContext(helpers + '\npulseAttentionGuard', ctx) });
  const mobileAttention = runInNewContext(helpers + '\nmobileAttention', { ...ctx, PROACTIVE: engine });
  const agent = { lanToken: 'paired-fixture' };
  const pickCalls = [];
  async function route(action, body, opts = {}) {
    const polling = action === 'policy';
    const url = '/api/mobile/' + (polling ? 'jitai-policy' : 'attention/' + action);
    const req = { url, method: polling ? 'GET' : 'POST', headers: {
      authorization: 'Bearer ' + (opts.token ?? agent.lanToken), host: 'fixture', 'content-type': 'application/json', ...opts.headers,
    } };
    let code, result;
    const res = { writeHead(status, headers) {
      code = status;
      if (!polling) assert.equal(headers['Cache-Control'], 'no-store');
    }, end(raw) { result = JSON.parse(raw); } };
    assert.equal(isAllowedLanRequest({ url, req, method: req.method, lanToken: agent.lanToken, tokenOk }), !opts.token);
    await handleIntegrationRoutes(req, res, { url, AGENT: agent, cors: {}, tokenOk, originOk: () => true,
      mobileAttention, readBody: async (_, max) => { assert.equal(max, 512); return body; },
      GROWTH: { loadQuests: () => ({}) }, QUOTA2: { summary: () => ({}) },
      EVOLUTION: { selectAction: args => {
        pickCalls.push(args); return { ok: true, selected: { id: 'icebreaker_2m' }, isControl: false };
      } },
    });
    return { code, ...result };
  }
  const claim = () => ({ nudgeId: 'learning_tip', requestId: randomUUID() });
  assert.equal((await route('policy')).attentionMode, 'legacy');
  assert.equal((await route('claim', claim())).code, 403);
  assert.equal(decisionTools.updateAttentionPolicy({
    revision: 0, hourlyLimit: 2, cooldownMin: 0, workMode: 'off_work', mobileOptIn: true,
  }, db).ok, true);
  now = Date.now(); // The virtual permit clock must not precede the policy commit.
  for (let i = 0; i < 3; i++) {
    const policy = await route('policy');
    assert.equal(policy.attentionMode, 'shared');
    assert.equal(policy.interventionAllowed, true);
    assert.equal(policy.claimId, undefined);
  }
  const base = claim();
  assert.equal((await route('claim', base, { token: 'other' })).code, 403);
  assert.equal((await route('claim', base, { headers: { origin: 'http://localhost' } })).code, 403);
  assert.equal((await route('claim', base, { headers: { 'content-type': 'text/plain' } })).code, 400);
  for (const bad of [null, [], { ...base, note: 'private' }, { ...base, nudgeId: 'other' }, { ...base, requestId: 'x' }]) {
    assert.equal((await route('claim', bad)).code, 400);
  }
  assert.equal(engine.attentionUsage(now).reserved, 0);
  const first = await route('claim', base);
  assert.equal(first.code, 200);
  assert.match(first.claimId, /^[a-f0-9]{32}$/);
  assert.equal(first.ttlMs, 15000);
  assert.equal((await route('claim', base)).code, 409);
  assert.equal((await route('claim', claim())).code, 403);
  assert.equal(engine.attentionUsage(now).used, 0);
  assert.equal(engine.attentionUsage(now).reserved, 1);
  const ack = { claimId: first.claimId, displayed: true };
  assert.equal((await route('ack', ack, { token: 'wrong' })).code, 403);
  assert.equal((await route('ack', { ...ack, displayed: 1 })).code, 400);
  assert.equal((await route('ack', { ...ack, comment: 'private' })).code, 400);
  assert.equal((await route('ack', { ...ack, claimId: '0'.repeat(32) })).code, 410);
  agent.lanToken = 'rotated-fixture';
  assert.equal((await route('ack', ack)).code, 410);
  assert.equal(engine.attentionUsage(now).used, 0);
  agent.lanToken = 'paired-fixture';
  now += 15000;
  assert.equal((await route('ack', ack)).code, 410);
  const second = await route('claim', claim());
  assert.equal((await route('ack', { claimId: second.claimId, displayed: false })).status, 'failed');
  assert.equal(engine.attentionUsage(now).used, 0);
  const third = await route('claim', claim());
  const accepted = { claimId: third.claimId, displayed: true };
  assert.deepEqual(await route('ack', accepted), { code: 200, ok: true, status: 'channel_accepted' });
  assert.equal((await route('ack', accepted)).code, 410);
  assert.equal(engine.attentionUsage(now).used, 1);
  assert.equal(engine.attentionUsage(now).reserved, 0);
  assert.equal(pickCalls.length, 4);
  assert.ok(pickCalls.every(opts => opts.recordEpisode === false));
  assert.doesNotMatch(JSON.stringify(engine.dispatchSnapshot()), /claimId|requestId|fixture|binding/);
});

function ymd(d = new Date()) {
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' +
    String(d.getDate()).padStart(2, '0');
}

function setup({ command404 = false, onRemoteCommand = null, commands = [], receiptFailures = 0, malformedReceipts = 0 } = {}) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'studyguard-mobile-'));
  process.env.STUDYGUARD_MOBILE_PC_TOKEN = 'pc-token';
  const config = {
    mobile: {
      enabled: true,
      relayBaseUrl: 'https://relay.example.test',
      device: 'phone-test',
      lookbackDays: 2,
      categories: {
        default: 'entertainment',
        multipliers: { study: 0, video: 2, game: 3, entertainment: 1 },
        overrides: {},
        rules: [
          { category: 'video', exact: true, match: ['com.video.app'] },
          { category: 'study', exact: true, match: ['com.study.app'] },
        ],
      },
    },
  };
  const quotaState = { used: 0, usedMobileSec: 0 };
  const quota = {
    summary() {
      return { usedSec: quotaState.used, usedMobileSec: quotaState.usedMobileSec };
    },
    consumeSec(sec, opts) {
      quotaState.used += sec;
      if (opts && opts.mobile) quotaState.usedMobileSec += sec;
    },
    flush() {},
  };
  const audits = [];
  const requests = [];
  const audit = (kind, minutes, note, meta) => audits.push({ kind, minutes, note, meta });
  let rows = [];
  let pendingCommands = [...commands];
  let commandPulls = 0;
  let published = 0;
  const fetchImpl = async (input, options = {}) => {
    const url = new URL(input);
    if (url.pathname === '/v1/quota') published++;
    if (url.pathname === '/v1/commands') {
      if (command404) return { ok:false, status:404 };
      commandPulls++;
      if (config.mobile.timeoutMs === 10 && commandPulls === 1) {
        await new Promise((resolve,reject) => {
          const timer = setTimeout(resolve, 500);
          options.signal.addEventListener('abort', () => { clearTimeout(timer); reject(options.signal.reason); });
        });
      }
      const pulledCommands = pendingCommands;
      pendingCommands = [];
      return { ok: true, status: 200, json: async () => ({ ok: true, commands: pulledCommands }) };
    }
    if (/\/v1\/command\/[^/]+\/receipt$/.test(url.pathname)) {
      requests.push({ url: url.toString(), options });
      if (receiptFailures > 0) {
        receiptFailures--;
        return { ok: false, status: 503, json: async () => ({ ok: false, error: 'temporary_failure' }) };
      }
      if (malformedReceipts > 0) {
        malformedReceipts--;
        return { ok: true, status: 200, json: async () => { throw new SyntaxError('invalid JSON'); } };
      }
      return { ok: true, status: 200, json: async () => ({ ok: true, command: { status: 'completed' } }) };
    }
    return { ok: true, status: 200, json: async () => ({ ok: true, rows }) };
  };
  const mobile = createMobileSync({
    dataDir: dir,
    getConfig: () => config,
    quota,
    audit,
    log: () => {},
    fetchImpl,
    onRemoteCommand,
  });
  return {
    dir, config, quotaState, audits, requests, mobile,
    get published() { return published; },
    get commandPulls() { return commandPulls; },
    setRows(next) { rows = next; },
    reopen() {
      return createMobileSync({ dataDir: dir, getConfig: () => config, quota, audit, log: () => {}, fetchImpl, onRemoteCommand });
    },
    close() { rmSync(dir, { recursive: true, force: true }); delete process.env.STUDYGUARD_MOBILE_PC_TOKEN; },
  };
}

test('mobile sync: baseline, delta, idempotency and category', async () => {
  const t = setup();
  try {
    const date = ymd();
    t.setRows([{ device: 'phone-test', date, package: 'com.video.app', label: '视频', epoch: 'e1', foregroundSec: 100, launches: 2 }]);

    let r = await t.mobile.sync();
    assert.equal(r.ok, true);
    assert.equal(t.quotaState.usedMobileSec, 0); // 首次建立基线

    r = await t.mobile.sync();
    assert.equal(r.ok, true);
    assert.equal(t.quotaState.usedMobileSec, 0);

    t.setRows([{ device: 'phone-test', date, package: 'com.video.app', label: '视频', epoch: 'e1', foregroundSec: 160, launches: 3 }]);
    r = await t.mobile.sync();
    assert.equal(r.ok, true);
    assert.equal(t.quotaState.usedMobileSec, 120);
    assert.equal(t.audits.length, 1);
    assert.equal(t.audits[0].kind, 'consume_mobile');

    // 只变启动次数，不再扣费
    t.setRows([{ device: 'phone-test', date, package: 'com.video.app', label: '视频', epoch: 'e1', foregroundSec: 160, launches: 9 }]);
    await t.mobile.sync();
    assert.equal(t.quotaState.usedMobileSec, 120);

    // 改分类后只影响后续增量
    t.config.mobile.categories.overrides['com.video.app'] = 'study';
    t.setRows([{ device: 'phone-test', date, package: 'com.video.app', label: '视频', epoch: 'e1', foregroundSec: 220, launches: 9 }]);
    await t.mobile.sync();
    assert.equal(t.quotaState.usedMobileSec, 120);

    const status = t.mobile.status();
    assert.equal(status.today.apps[0].category, 'study');
    assert.equal(status.today.launches, 9);
  } finally {
    t.close();
  }
});

test('mobile sync: crash between state and pool only backfills once; restart does not double charge', async () => {
  const t = setup();
  try {
    const date = ymd();
    t.setRows([{ device: 'phone-test', date, package: 'com.video.app', label: '视频', epoch: 'e1', foregroundSec: 100, launches: 1 }]);
    await t.mobile.sync(); // baseline
    t.setRows([{ device: 'phone-test', date, package: 'com.video.app', label: '视频', epoch: 'e1', foregroundSec: 160, launches: 1 }]);
    await t.mobile.sync();
    assert.equal(t.quotaState.usedMobileSec, 120);

    // 模拟 state 已落盘、池子丢了这次扣费
    t.quotaState.usedMobileSec = 0;
    await t.mobile.sync();
    assert.equal(t.quotaState.usedMobileSec, 120);

    // 新实例（模拟重启）重复拉取不重复扣
    const reopened = t.reopen();
    await reopened.sync();
    assert.equal(t.quotaState.usedMobileSec, 120);
  } finally {
    t.close();
  }
});

test('mobile sync + quota2 v3: resetPool epoch bump blocks old mobile backfill and pause skips charging', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-mobile-q2-'));
  try {
    writeFileSync(path.join(dir, 'mobile.json'), JSON.stringify({ pcToken: 'pc-tok' }));
    const config = {
      quota2: { monthlyMinutes: 100 },
      mobile: {
        enabled: true,
        relayBaseUrl: 'http://relay.local',
        device: 'phone-test',
        lookbackDays: 2,
        categories: {
          default: 'entertainment',
          multipliers: { study: 0, video: 2, game: 3, entertainment: 1 },
          overrides: {},
          rules: [{ category: 'video', exact: true, match: ['com.video.app'] }],
        },
      },
    };
    const quota = createQuota2({ file: path.join(dir, 'monthly.json'), cfg: () => config });
    let rows = [];
    const fetchImpl = async (url, init) => {
      if (String(url).includes('/v1/quota') && init?.method === 'POST') {
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      return new Response(JSON.stringify({ ok: true, rows }), { status: 200 });
    };
    const mobile = createMobileSync({ dataDir: dir, getConfig: () => config, quota, fetchImpl });
    const date = ymd();

    // Baseline + charge 120s
    rows = [{ device: 'phone-test', date, package: 'com.video.app', label: '视频', epoch: 'e1', foregroundSec: 100, launches: 1 }];
    await mobile.sync();
    rows = [{ device: 'phone-test', date, package: 'com.video.app', label: '视频', epoch: 'e1', foregroundSec: 160, launches: 1 }];
    await mobile.sync();
    assert.equal(quota.summary().usedMobileSec, 120);

    // Reset pool without calling mobile.resetAccounting: epoch bump alone must prevent resurrecting old 120s
    quota.resetPool({ reason: 'test' });
    assert.equal(quota.summary().epoch, 2);
    assert.equal(quota.summary().usedMobileSec, 0);

    await mobile.sync();
    assert.equal(quota.summary().usedMobileSec, 0);

    // Pause consumption via quota2 persistent interval -> new mobile delta is skipped
    quota.startPause({ durationMin: 30, scope: 'consume', reason: 'test_pause' });
    rows = [{ device: 'phone-test', date, package: 'com.video.app', label: '视频', epoch: 'e1', foregroundSec: 220, launches: 2 }];
    const pausedRes = await mobile.sync();
    assert.equal(pausedRes.paused, true);
    assert.equal(quota.summary().usedMobileSec, 0);

    // Resume -> subsequent delta charges normally
    quota.endPause({ scope: 'consume' });
    rows = [{ device: 'phone-test', date, package: 'com.video.app', label: '视频', epoch: 'e1', foregroundSec: 250, launches: 2 }];
    await mobile.sync();
    assert.equal(quota.summary().usedMobileSec, 60);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('mobile sync records explicit completed and failed receipts for consumed remote commands', async () => {
  const commands = [
    { id: 'cmd_success', action: 'pause_30', payload: {} },
    { id: 'cmd_failure', action: 'unknown_action', payload: {} },
  ];
  const t = setup({
    commands,
    onRemoteCommand: async (command) => command.action === 'pause_30'
      ? { ok: true, message: '已暂停' }
      : { ok: false, error: 'unsupported_command' },
  });
  try {
    const result = await t.mobile.sync();
    assert.equal(result.ok, true);
    assert.equal(t.requests.length, 2);
    const receipts = t.requests.map((request) => JSON.parse(Buffer.from(request.options.body).toString('utf8')));
    assert.deepEqual(receipts, [
      { status: 'completed', result: { message: '已暂停' } },
      { status: 'failed', result: { error: 'unsupported_command' } },
    ]);
    assert.match(t.requests[0].url, /cmd_success\/receipt$/);
    assert.match(t.requests[1].url, /cmd_failure\/receipt$/);
    assert.equal(t.requests[0].options.headers['X-Device-Id'], 'pc');
  } finally {
    t.close();
  }
});

test('mobile sync retries persisted remote command receipts without re-executing the command', async () => {
  let executions = 0;
  const t = setup({
    commands: [{ id: 'cmd_retry', action: 'pause_30', payload: {} }],
    receiptFailures: 1,
    onRemoteCommand: async () => {
      executions++;
      return { ok: true, message: '已暂停' };
    },
  });
  try {
    await t.mobile.sync();
    assert.equal(executions, 1);
    assert.equal(t.requests.length, 1);
    await t.mobile.sync();
    assert.equal(executions, 1);
    assert.equal(t.requests.length, 2);
    assert.equal(t.requests[0].url, t.requests[1].url);
    assert.equal(JSON.stringify(t.requests[0].options.body), JSON.stringify(t.requests[1].options.body));
  } finally {
    t.close();
  }
});

test('mobile sync does not consume new commands while old receipts remain unacknowledged', async () => {
  let executions = 0;
  const t = setup({
    commands: [
      { id: 'cmd_first', action: 'pause_30', payload: {} },
      { id: 'cmd_second', action: 'roll_encounter', payload: {} },
    ],
    receiptFailures: 4,
    onRemoteCommand: async () => {
      executions++;
      return { ok: true, message: 'done' };
    },
  });
  try {
    await t.mobile.sync();
    assert.equal(executions, 2);
    assert.equal(t.commandPulls, 1);
    await t.mobile.sync();
    assert.equal(t.commandPulls, 1);
    await t.mobile.sync();
    assert.equal(executions, 2);
    assert.equal(t.commandPulls, 2);
  } finally {
    t.close();
  }
});

test('mobile sync reports an interrupted in-flight command instead of replaying its side effect', async () => {
  let executions = 0;
  const t = setup({
    onRemoteCommand: async () => {
      executions++;
      return { ok: true, message: 'must not replay' };
    },
  });
  try {
    writeFileSync(path.join(t.dir, 'mobile-state.json'), JSON.stringify({
      version: 1,
      ledgerEpoch: 0,
      rows: {},
      pausedByMonth: {},
      pendingCommandReceipts: [{ id: 'cmd_interrupted', status: 'processing', result: {} }],
    }));
    await t.mobile.sync();
    assert.equal(executions, 0);
    assert.equal(t.requests.length, 1);
    const receipt = JSON.parse(Buffer.from(t.requests[0].options.body).toString('utf8'));
    assert.deepEqual(receipt, { status: 'failed', result: { error: 'command_execution_interrupted' } });
  } finally {
    t.close();
  }
});

test('mobile sync keeps receipts pending when relay returns malformed success JSON', async () => {
  const t = setup({
    commands: [{ id: 'cmd_bad_receipt', action: 'pause_30', payload: {} }],
    malformedReceipts: 1,
    onRemoteCommand: async () => ({ ok: true, message: 'done' }),
  });
  try {
    await t.mobile.sync();
    assert.equal(t.requests.length, 1);
    await t.mobile.sync();
    assert.equal(t.requests.length, 2);
    assert.equal(t.requests[0].url, t.requests[1].url);
  } finally {
    t.close();
  }
});

test('跨端任务按有效计时、学习页、项目接续，拒绝过期和非法计时', () => {
  const q = { main: [{ id: 'a', title: '已完成', doneToday: true }, { id: 'b', title: '数据库原理', resumeTarget: 'https://study/' }], daily: [] };
  const project = { projectId: 'p', title: '项目', nextConcreteStep: '写报告' };
  const page = { url: 'https://study/', title: '课程' };
  const now = Date.now();
  assert.equal(deviceTask(q, project, null, now).projectId, 'p');
  const matched = deviceTask(q, project, page, now);
  assert.equal(matched.title, '数据库原理');
  assert.equal(matched.projectId, '');
  assert.equal(matched.todayQuests[0].done, true);
  q.activeSession = { questId: 'c', title: '计时', startedAt: new Date(now).toISOString(), endAt: new Date(now + 1000).toISOString(), startResumeTarget: 'private' };
  const live = deviceTask(q, project, page, now);
  assert.equal(live.nextConcreteStep, '计时');
  assert.equal(live.activeSession.startResumeTarget, undefined);
  assert.equal(deviceTask(q, project, page, now + 1000).title, matched.title);
  assert.equal(deviceSession(q.activeSession, now - 1), null);
  assert.equal(deviceSession({ ...q.activeSession, endAt: 'bad' }, now), null);
  assert.throws(() => deviceSession(q.activeSession, NaN), /invalid session clock/);
});

test('daily first usage and offline pre-reset backlog', async t => {
  const f = setup();
  t.after(() => f.close());
  const row = (date, foregroundSec, lastEventAt) => ({date, package:'fun', foregroundSec, lastEventAt});
  f.setRows([row(ymd(new Date(Date.now()-86400000)), 100)]);
  await f.mobile.sync();
  f.setRows([row(ymd(),3600)]);
  assert.equal((await f.mobile.sync()).deficitSec,3600);
  f.quotaState.usedMobileSec = 0;
  f.mobile.resetAccounting();
  f.setRows([row(ymd(),3600,'2000-01-01T00:00:00Z')]);
  await f.mobile.sync();
  f.setRows([{...row(ymd(),3600), uploadedAt:'2000-01-01T00:00:00Z'}]);
  assert.equal((await f.mobile.sync()).deficitSec,0);
  f.setRows([row(ymd(),3800,new Date().toISOString())]);
  assert.equal((await f.reopen().sync()).deficitSec,0);
  f.setRows([row(ymd(),3810,new Date().toISOString())]);
  assert.equal((await f.mobile.sync()).deficitSec,10);
});
test('legacy relay command 404 leaves usage and quota independent', async t => {
  const f = setup({command404:true,onRemoteCommand:()=>assert.fail('no commands')});
  t.after(()=>f.close());
  const r = await f.mobile.sync();
  assert.equal(r.ok,false);
  assert.equal(r.usageSynced,true);
  assert.equal(f.published,1);
  const status = f.reopen().status();
  assert.equal(status.commandError,'relay commands HTTP 404');
  assert.equal(status.lastError,'');
  assert.equal(status.quotaError,'');
});

test('command timeout releases sync lock', async t => {
  const f = setup({onRemoteCommand:()=>({ok:true})});
  t.after(() => f.close());
  f.config.mobile.timeoutMs = -1;
  assert.equal((await f.mobile.sync()).msg,'invalid mobile timeoutMs');
  f.config.mobile.timeoutMs = 10;
  assert.match((await f.mobile.sync()).msg,/timeout/i);
  assert.equal(f.published,1);
  assert.match(f.mobile.status().commandError,/timeout/i);
  assert.equal((await f.mobile.sync()).ok,true);
});
