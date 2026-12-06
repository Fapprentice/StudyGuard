import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createHmac, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb } from '../src/db.mjs';
import { createRelay } from '../src/server.mjs';

const DEVICE = 'phone-test';
const DEVICE_TOKEN = 'device-secret';
const PC_TOKEN = 'pc-secret';

function sign({ token, device, body, timestamp = Math.floor(Date.now() / 1000), nonce = randomUUID() }) {
  const bodyHash = createHash('sha256').update(body || Buffer.alloc(0)).digest('hex');
  const signature = createHmac('sha256', token)
    .update(`${timestamp}\n${nonce}\n${device}\n${bodyHash}`)
    .digest('hex');
  return {
    Authorization: `Bearer ${token}`,
    'X-Device-Id': device,
    'X-Timestamp': String(timestamp),
    'X-Nonce': nonce,
    'X-Signature': signature,
  };
}

async function boot() {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'studyguard-relay-'));
  const db = openDb(path.join(dir, 'relay.sqlite'));
  const server = createRelay({
    db,
    deviceTokens: new Map([[DEVICE, DEVICE_TOKEN]]),
    pcToken: PC_TOKEN,
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    base,
    async close() {
      await new Promise((resolve) => server.close(resolve));
      db.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

test('relay: signed ingest, idempotency and pull', async () => {
  const app = await boot();
  try {
    const health = await fetch(`${app.base}/healthz`);
    assert.equal(health.status, 200);

    const payload = {
      batchId: 'batch-0001-aaaa',
      epoch: 'epoch-1',
      tz: 'Asia/Shanghai',
      rows: [
        { date: '2026-11-28', package: 'com.ss.android.ugc.aweme', label: '抖音', foregroundSec: 1800, launches: 4, lastEventAt: '2026-11-28T12:00:00+08:00' },
        { date: '2026-11-28', package: 'com.tencent.tmgp.sgame', label: '王者荣耀', foregroundSec: 600, launches: 1, lastEventAt: '2026-11-28T12:10:00+08:00' },
      ],
    };
    const body = Buffer.from(JSON.stringify(payload));

    const noAuth = await fetch(`${app.base}/v1/ingest`, { method: 'POST', body });
    assert.equal(noAuth.status, 401);

    const headers = sign({ token: DEVICE_TOKEN, device: DEVICE, body });
    const first = await fetch(`${app.base}/v1/ingest`, { method: 'POST', headers, body });
    assert.equal(first.status, 200);
    assert.equal((await first.json()).accepted, 2);

    const dupHeaders = sign({ token: DEVICE_TOKEN, device: DEVICE, body });
    const dup = await fetch(`${app.base}/v1/ingest`, { method: 'POST', headers: dupHeaders, body });
    assert.equal(dup.status, 200);
    assert.equal((await dup.json()).duplicate, true);

    const pullHeaders = sign({ token: PC_TOKEN, device: DEVICE });
    const pullUrl = `${app.base}/v1/pull?since=2026-11-27&until=2026-11-28&device=${DEVICE}`;
    const pull = await fetch(pullUrl, { headers: pullHeaders });
    assert.equal(pull.status, 200);
    const data = await pull.json();
    assert.equal(data.rows.length, 2);
    assert.equal(data.rows[0].foregroundSec, 1800);

    const next = JSON.parse(JSON.stringify(payload));
    next.batchId = 'batch-0002-bbbb';
    next.rows[0].foregroundSec = 1860;
    const nextBody = Buffer.from(JSON.stringify(next));
    const nextRes = await fetch(`${app.base}/v1/ingest`, {
      method: 'POST',
      headers: sign({ token: DEVICE_TOKEN, device: DEVICE, body: nextBody }),
      body: nextBody,
    });
    assert.equal(nextRes.status, 200);

    const pulled = await (await fetch(pullUrl, { headers: sign({ token: PC_TOKEN, device: DEVICE }) })).json();
    assert.equal(pulled.rows.find((r) => r.package === 'com.ss.android.ugc.aweme').foregroundSec, 1860);
  } finally {
    await app.close();
  }
});

test('relay: publishes and reads quota snapshot', async () => {
  const app = await boot();
  try {
    const payload = {
      device: DEVICE,
      quota: {
        monthKey: '2026-11',
        baseMin: 100,
        carryMin: 0,
        earnedMin: 20,
        bonusMin: 0,
        penaltyMin: 0,
        usedMin: 78,
        usedMobileMin: 12,
        usedMobileSec: 720,
        totalMin: 120,
        remainMin: 42,
      },
    };
    const body = Buffer.from(JSON.stringify(payload));
    const push = await fetch(`${app.base}/v1/quota`, {
      method: 'POST',
      headers: { ...sign({ token: PC_TOKEN, device: DEVICE, body }), 'Content-Type': 'application/json' },
      body,
    });
    assert.equal(push.status, 200);

    const headers = sign({ token: DEVICE_TOKEN, device: DEVICE });
    const read = await fetch(`${app.base}/v1/quota?device=${DEVICE}`, { headers });
    assert.equal(read.status, 200);
    const data = await read.json();
    assert.equal(data.quota.remainMin, 42);
    assert.equal(data.quota.usedMobileMin, 12);

    const noAuth = await fetch(`${app.base}/v1/quota?device=${DEVICE}`);
    assert.equal(noAuth.status, 401);
  } finally {
    await app.close();
  }
});

test('relay: publishes and reads health snapshots', async () => {
  const app = await boot();
  try {
    const payload = {
      batchId: 'health-0001-aaaa',
      capturedAt: '2026-11-28T15:30:00.000Z',
      metrics: {
        hr: 72,
        spo2: 96,
        stress: 27,
        skinTempC: 34.0,
        sleep: { hours: 8.15, score: 73, state: 4 },
        bp: { systolic: null, diastolic: null, available: false },
      },
      quota: { remainMin: 92, totalMin: 99 },
    };
    const body = Buffer.from(JSON.stringify(payload));
    const push = await fetch(`${app.base}/v1/health`, {
      method: 'POST',
      headers: { ...sign({ token: DEVICE_TOKEN, device: DEVICE, body }), 'Content-Type': 'application/json' },
      body,
    });
    assert.equal(push.status, 200);
    assert.equal((await push.json()).accepted, 1);

    const dupHeaders = sign({ token: DEVICE_TOKEN, device: DEVICE, body });
    const dup = await fetch(`${app.base}/v1/health`, { method: 'POST', headers: dupHeaders, body });
    assert.equal(dup.status, 200);
    assert.equal((await dup.json()).duplicate, true);

    const readHeaders = sign({ token: PC_TOKEN, device: DEVICE });
    const read = await fetch(
      `${app.base}/v1/health?device=${DEVICE}&since=2026-11-28T00:00:00.000Z&until=2026-11-29T00:00:00.000Z`,
      { headers: readHeaders },
    );
    assert.equal(read.status, 200);
    const data = await read.json();
    assert.equal(data.rows.length, 1);
    assert.equal(data.rows[0].metrics.hr, 72);
    assert.equal(data.rows[0].quota.remainMin, 92);

    const noAuth = await fetch(`${app.base}/v1/health?device=${DEVICE}`);
    assert.equal(noAuth.status, 401);
  } finally {
    await app.close();
  }
});

test('relay: rejects clock skew and replayed nonce', async () => {
  const app = await boot();
  try {
    const payload = { batchId: 'batch-skew-01', epoch: 'e1', rows: [{ date: '2026-11-28', package: 'a.b', foregroundSec: 1, launches: 0 }] };
    const body = Buffer.from(JSON.stringify(payload));
    const old = sign({ token: DEVICE_TOKEN, device: DEVICE, body, timestamp: Math.floor(Date.now() / 1000) - 3600 });
    const skew = await fetch(`${app.base}/v1/ingest`, { method: 'POST', headers: old, body });
    assert.equal(skew.status, 401);
    assert.equal((await skew.json()).error, 'clock_skew');

    const headers = sign({ token: DEVICE_TOKEN, device: DEVICE, body });
    const ok = await fetch(`${app.base}/v1/ingest`, { method: 'POST', headers, body });
    assert.equal(ok.status, 200);
    const replay = await fetch(`${app.base}/v1/ingest`, { method: 'POST', headers, body });
    assert.equal(replay.status, 401);
    assert.equal((await replay.json()).error, 'nonce_reused');
  } finally {
    await app.close();
  }
});

test('relay: bidirectional /v1/command enqueue and single-consume /v1/commands pull', async () => {
  const app = await boot();
  try {
    const body = Buffer.from(JSON.stringify({ action: 'hit_protocol', payload: { source: 'phone' } }));
    const send = await fetch(`${app.base}/v1/command`, {
      method: 'POST',
      headers: { ...sign({ token: DEVICE_TOKEN, device: DEVICE, body }), 'Content-Type': 'application/json' },
      body,
    });
    assert.equal(send.status, 200);
    const sent = await send.json();
    assert.equal(sent.ok, true);
    assert.equal(sent.action, 'hit_protocol');

    const pull1 = await fetch(`${app.base}/v1/commands`, {
      headers: sign({ token: PC_TOKEN, device: 'pc' }),
    });
    assert.equal(pull1.status, 200);
    const d1 = await pull1.json();
    assert.equal(d1.commands.length, 1);
    assert.equal(d1.commands[0].action, 'hit_protocol');

    // 第二次拉取应为空（单次消费，防止重复执行）
    const pull2 = await fetch(`${app.base}/v1/commands`, {
      headers: sign({ token: PC_TOKEN, device: 'pc' }),
    });
    assert.equal(pull2.status, 200);
    const d2 = await pull2.json();
    assert.equal(d2.commands.length, 0);
  } finally {
    await app.close();
  }
});

test('relay: queued remote command survives relay restart and is consumed once', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'studyguard-relay-restart-'));
  const dbFile = path.join(dir, 'relay.sqlite');
  const start = async () => {
    const db = openDb(dbFile);
    const server = createRelay({ db, deviceTokens: new Map([[DEVICE, DEVICE_TOKEN]]), pcToken: PC_TOKEN });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    return {
      base: `http://127.0.0.1:${server.address().port}`,
      async close() {
        await new Promise((resolve) => server.close(resolve));
        db.close();
      },
    };
  };
  let app = await start();
  try {
    const body = Buffer.from(JSON.stringify({ action: 'restart_test', payload: { value: 7 } }));
    const queued = await fetch(`${app.base}/v1/command`, {
      method: 'POST', headers: { ...sign({ token: DEVICE_TOKEN, device: DEVICE, body }), 'Content-Type': 'application/json' }, body,
    });
    assert.equal(queued.status, 200);
    await app.close();

    app = await start();
    const pull = async () => fetch(`${app.base}/v1/commands`, { headers: sign({ token: PC_TOKEN, device: 'pc', body: Buffer.alloc(0) }) });
    const first = await pull();
    const firstData = await first.json();
    assert.equal(first.status, 200);
    assert.equal(firstData.commands.length, 1);
    assert.equal(firstData.commands[0].action, 'restart_test');
    assert.deepEqual(firstData.commands[0].payload, { value: 7 });
    const second = await pull();
    assert.deepEqual((await second.json()).commands, []);
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});


test('relay: trustProxy isolates client IPs and authFailLimit throttles brute-force scanners', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-relay-proxy-'));
  const db = openDb(path.join(dir, 'relay.db'));
  const server = createRelay({
    db,
    deviceTokens: new Map([[DEVICE, DEVICE_TOKEN]]),
    pcToken: PC_TOKEN,
    trustProxy: true,
    authFailLimit: 2,
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    // Attacker IP triggers 2 auth failures -> 3rd request gets 429 auth_throttled
    const f1 = await fetch(`${base}/v1/health?device=${DEVICE}`, { headers: { 'x-real-ip': '203.0.113.9' } });
    assert.equal(f1.status, 401);
    const f2 = await fetch(`${base}/v1/health?device=${DEVICE}`, { headers: { 'x-real-ip': '203.0.113.9' } });
    assert.equal(f2.status, 401);
    const f3 = await fetch(`${base}/v1/health?device=${DEVICE}`, { headers: { 'x-real-ip': '203.0.113.9' } });
    assert.equal(f3.status, 429);
    assert.equal((await f3.json()).error, 'auth_throttled');

    // Legitimate user IP behind proxy is NOT affected by attacker's throttle
    const legit = await fetch(`${base}/healthz`, { headers: { 'x-real-ip': '198.51.100.2' } });
    assert.equal(legit.status, 200);
  } finally {
    await new Promise((r) => server.close(r));
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
