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

function setup() {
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
  const audit = (kind, minutes, note, meta) => audits.push({ kind, minutes, note, meta });
  let rows = [];
  const fetchImpl = async () => ({ ok: true, status: 200, json: async () => ({ ok: true, rows }) });
  const mobile = createMobileSync({
    dataDir: dir,
    getConfig: () => config,
    quota,
    audit,
    log: () => {},
    fetchImpl,
  });
  return {
    dir, config, quotaState, audits, mobile,
    setRows(next) { rows = next; },
    reopen() {
      return createMobileSync({ dataDir: dir, getConfig: () => config, quota, audit, log: () => {}, fetchImpl });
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
