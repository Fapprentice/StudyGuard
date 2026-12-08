import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createMobileSync } from './mobile.mjs';
import { createQuota2 } from './quota2.mjs';

function ymd(d = new Date()) {
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' +
    String(d.getDate()).padStart(2, '0');
}

function setup({ onRemoteCommand = null, commands = [], receiptFailures = 0, malformedReceipts = 0 } = {}) {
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
  const fetchImpl = async (input, options = {}) => {
    const url = new URL(input);
    if (url.pathname === '/v1/commands') {
      commandPulls++;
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
