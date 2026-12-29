import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createHmac, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb, enqueueCommand, pullCommands, getCommandStatus } from '../src/db.mjs';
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

async function boot(options = {}, seed) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'studyguard-relay-'));
  const file = path.join(dir, 'relay.sqlite');
  if (seed) {
    const fixture = openDb(file);
    try { seed(fixture); } finally { fixture.close(); }
  }
  const db = openDb(file);
  const server = createRelay({
    db,
    deviceTokens: new Map([[DEVICE, DEVICE_TOKEN]]),
    pcToken: PC_TOKEN,
    ...options,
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
    assert.ok(Number.isFinite(Date.parse(data.rows[0].uploadedAt)));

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

test('relay: signed health evidence survives SQLite reopen without filling in legacy times', async (t) => {
  const now = Date.now() - 1000;
  const capturedAt = new Date(now).toISOString();
  const other = 'other-device';
  const logs = [];
  const app = await boot({
    deviceTokens: new Map([[DEVICE, DEVICE_TOKEN], [other, 'other-secret']]),
    log: (...args) => logs.push(args),
  }, db => {
    db.prepare('INSERT INTO health (batch_id,device_id,captured_at,payload,received_at) VALUES (?,?,?,?,?)')
      .run('old-batch', DEVICE, new Date(now - 2000).toISOString(), '{"metrics":{"hr":65},"quota":null}', capturedAt);
  });
  t.after(() => app.close());
  const post = (data, device = DEVICE, token = DEVICE_TOKEN) => {
    const body = Buffer.from(JSON.stringify(data));
    return fetch(app.base + '/v1/health', { method: 'POST', body, headers: sign({ token, device, body }) });
  };
  const get = (device, token = PC_TOKEN) => fetch(app.base + '/v1/health?device=' + device,
    { headers: sign({ token, device }) });
  const packet = {
    batchId: 'private-batch', capturedAt,
    metrics: { hr: 68, stress: 71, spo2: 98, skinTempC: 33.5,
      bp: { available: true, systolic: 115 }, sleep: { hours: 7 } },
    metricTimes: { hr: now, stress: now - 86400000, spo2: now - 200,
      skinTempC: now - 456, bp: now - 900, sleep: now - 10000 },
    metricMeta: { hr: { source: 'private-watch', unit: 'bpm' }, spo2: { unit: '%' } },
    quota: { remainMin: 50 },
  };
  assert.equal((await post(packet, other)).status, 401);
  assert.equal((await get(DEVICE, DEVICE_TOKEN)).status, 401);
  assert.equal((await (await post(packet)).json()).accepted, 1);
  assert.equal((await (await post({ ...packet, metricTimes: { stress: now } })).json()).duplicate, true);
  const sibling = { batchId: 'sibling-batch', capturedAt, metrics: { stress: 33 }, metricTimes: { stress: now } };
  assert.equal((await post(sibling, other, 'other-secret')).status, 200);

  for (const bad of [null, [], 'bad', { missing: now }, { stress: now + 1 }, { stress: now + 60000 },
    { stress: now / 1000 }, { stress: now - 0.5 }, { stress: String(now) }, { stress: null }, { stress: 0 }]) {
    assert.equal((await post({ ...packet, batchId: randomUUID(), metricTimes: bad })).status, 400);
  }
  for (const patch of [
    { metrics: { stress: null } }, { metrics: { stress: '77' } }, { metrics: {} },
    { metricTimes: { bp: now }, metrics: { bp: { available: false, systolic: 110 } } },
    { metricMeta: { stress: { quality: 'ok' } } }, { metricMeta: { hr: { source: 'watch' } } },
    { capturedAt: new Date(now + 60000).toISOString() },
  ]) {
    assert.equal((await post({ ...sibling, batchId: randomUUID(), ...patch })).status, 400);
  }
  const { rows } = await (await get(DEVICE)).json();
  assert.equal(rows.length, 2);
  assert.equal(Object.hasOwn(rows[0], 'metricTimes'), false);
  assert.equal(Object.hasOwn(rows[0], 'metricMeta'), false);
  assert.deepEqual(rows[1], { ...packet, device: DEVICE, receivedAt: rows[1].receivedAt });
  const second = await (await get(other)).json();
  assert.equal(second.rows.length, 1);
  assert.equal(second.rows[0].batchId, sibling.batchId);
  assert.doesNotMatch(JSON.stringify(logs), /private-|stress|metricTimes|other-device|phone-test/);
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

test('relay: command pull is leased until an execution receipt is recorded', async () => {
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

    // A leased command is not redelivered immediately.
    const pull2 = await fetch(`${app.base}/v1/commands`, {
      headers: sign({ token: PC_TOKEN, device: 'pc' }),
    });
    assert.equal(pull2.status, 200);
    assert.equal((await pull2.json()).commands.length, 0);

    const receiptBody = Buffer.from(JSON.stringify({ status: 'completed', result: { message: 'executed' } }));
    const receipt = await fetch(`${app.base}/v1/command/${d1.commands[0].id}/receipt`, {
      method: 'POST',
      headers: { ...sign({ token: PC_TOKEN, device: 'pc', body: receiptBody }), 'Content-Type': 'application/json' },
      body: receiptBody,
    });
    assert.equal(receipt.status, 200);
    const pull3 = await fetch(`${app.base}/v1/commands`, {
      headers: sign({ token: PC_TOKEN, device: 'pc' }),
    });
    assert.equal((await pull3.json()).commands.length, 0);
  } finally {
    await app.close();
  }
});

test('relay: queued remote command survives restart and is re-delivered until acknowledged', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'studyguard-relay-restart-'));
  const dbFile = path.join(dir, 'relay.sqlite');
  const start = async () => {
    const db = openDb(dbFile);
    const server = createRelay({ db, deviceTokens: new Map([[DEVICE, DEVICE_TOKEN]]), pcToken: PC_TOKEN });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    return {
      base: `http://127.0.0.1:${server.address().port}`,
      db,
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
    const queuedData = await queued.json();
    const commandId = queuedData.id;
    const initialStatus = await fetch(`${app.base}/v1/command/${commandId}/status`, {
      headers: sign({ token: DEVICE_TOKEN, device: DEVICE, body: Buffer.alloc(0) }),
    });
    assert.equal((await initialStatus.json()).command.status, 'queued');
    await app.close();

    app = await start();
    const pull = async () => fetch(`${app.base}/v1/commands`, { headers: sign({ token: PC_TOKEN, device: 'pc', body: Buffer.alloc(0) }) });
    const first = await pull();
    const firstData = await first.json();
    assert.equal(first.status, 200);
    assert.equal(firstData.commands.length, 1);
    assert.equal(firstData.commands[0].action, 'restart_test');
    assert.deepEqual(firstData.commands[0].payload, { value: 7 });
    const immediateRetry = await pull();
    assert.deepEqual((await immediateRetry.json()).commands, []);
    app.db.prepare('UPDATE command_status SET delivered_at = ? WHERE id = ?')
      .run(new Date(Date.now() - 120_000).toISOString(), commandId);
    const leasedRetry = await pull();
    assert.equal((await leasedRetry.json()).commands[0].id, commandId);
    const deliveredStatus = await fetch(`${app.base}/v1/command/${commandId}/status`, {
      headers: sign({ token: DEVICE_TOKEN, device: DEVICE, body: Buffer.alloc(0) }),
    });
    assert.equal((await deliveredStatus.json()).command.status, 'delivered');
    const receiptBody = Buffer.from(JSON.stringify({ status: 'completed', result: { message: '已执行' } }));
    const receipt = await fetch(`${app.base}/v1/command/${commandId}/receipt`, {
      method: 'POST',
      headers: { ...sign({ token: PC_TOKEN, device: 'pc', body: receiptBody }), 'Content-Type': 'application/json' },
      body: receiptBody,
    });
    assert.equal(receipt.status, 200);
    const completedStatus = await fetch(`${app.base}/v1/command/${commandId}/status`, {
      headers: sign({ token: DEVICE_TOKEN, device: DEVICE, body: Buffer.alloc(0) }),
    });
    const completedData = await completedStatus.json();
    assert.equal(completedData.command.status, 'completed');
    assert.deepEqual(completedData.command.result, { message: '已执行' });

    const failedBody = Buffer.from(JSON.stringify({ action: 'will_fail', payload: {} }));
    const failedQueued = await fetch(`${app.base}/v1/command`, {
      method: 'POST',
      headers: { ...sign({ token: DEVICE_TOKEN, device: DEVICE, body: failedBody }), 'Content-Type': 'application/json' },
      body: failedBody,
    });
    const failedCommandId = (await failedQueued.json()).id;
    assert.equal((await pull()).status, 200);
    const failedReceiptBody = Buffer.from(JSON.stringify({ status: 'failed', result: { error: 'unsupported_command' } }));
    const failedReceipt = await fetch(`${app.base}/v1/command/${failedCommandId}/receipt`, {
      method: 'POST',
      headers: { ...sign({ token: PC_TOKEN, device: 'pc', body: failedReceiptBody }), 'Content-Type': 'application/json' },
      body: failedReceiptBody,
    });
    assert.equal(failedReceipt.status, 200);
    const failedStatus = await fetch(`${app.base}/v1/command/${failedCommandId}/status`, {
      headers: sign({ token: DEVICE_TOKEN, device: DEVICE, body: Buffer.alloc(0) }),
    });
    assert.equal((await failedStatus.json()).command.status, 'failed');
    const second = await pull();
    assert.deepEqual((await second.json()).commands, []);
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});


test('relay: trustProxy isolates client IPs, ignores spoofed X-Real-IP under x-forwarded-for mode, and validates header option', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-relay-proxy-'));
  const db = openDb(path.join(dir, 'relay.db'));
  assert.throws(() => createRelay({ db, deviceTokens: new Map(), pcToken: PC_TOKEN, trustProxy: true, trustProxyHeader: 'x-evil' }), /Invalid trustProxyHeader/);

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
    // Default trustProxyHeader is x-forwarded-for: spoofed leftmost X-Forwarded-For AND rotating X-Real-IP cannot bypass throttle
    const x1 = await fetch(`${base}/v1/health?device=${DEVICE}`, {
      headers: { 'x-forwarded-for': '10.0.0.1, 203.0.113.42', 'x-real-ip': '198.51.100.10' },
    });
    assert.equal(x1.status, 401);
    const x2 = await fetch(`${base}/v1/health?device=${DEVICE}`, {
      headers: { 'x-forwarded-for': '10.0.0.2, 203.0.113.42', 'x-real-ip': '198.51.100.11' },
    });
    assert.equal(x2.status, 401);
    const x3 = await fetch(`${base}/v1/health?device=${DEVICE}`, {
      headers: { 'x-forwarded-for': '10.0.0.3, 203.0.113.42', 'x-real-ip': '198.51.100.12' },
    });
    assert.equal(x3.status, 429);
    assert.equal((await x3.json()).error, 'auth_throttled');

    // Legitimate user IP behind proxy is NOT affected by attacker's throttle
    const legit = await fetch(`${base}/healthz`, { headers: { 'x-forwarded-for': '198.51.100.2' } });
    assert.equal(legit.status, 200);
  } finally {
    await new Promise((r) => server.close(r));
  }

  // Explicit trustProxyHeader: 'x-real-ip' works when proxy explicitly strips/sets X-Real-IP
  const realIpServer = createRelay({
    db,
    deviceTokens: new Map([[DEVICE, DEVICE_TOKEN]]),
    pcToken: PC_TOKEN,
    trustProxy: true,
    trustProxyHeader: 'x-real-ip',
    authFailLimit: 2,
  });
  await new Promise((r) => realIpServer.listen(0, '127.0.0.1', r));
  const realBase = `http://127.0.0.1:${realIpServer.address().port}`;
  try {
    const f1 = await fetch(`${realBase}/v1/health?device=${DEVICE}`, { headers: { 'x-real-ip': '203.0.113.9' } });
    assert.equal(f1.status, 401);
    const f2 = await fetch(`${realBase}/v1/health?device=${DEVICE}`, { headers: { 'x-real-ip': '203.0.113.9' } });
    assert.equal(f2.status, 401);
    const f3 = await fetch(`${realBase}/v1/health?device=${DEVICE}`, { headers: { 'x-real-ip': '203.0.113.9' } });
    assert.equal(f3.status, 429);
    assert.equal((await f3.json()).error, 'auth_throttled');
  } finally {
    await new Promise((r) => realIpServer.close(r));
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('queue overflow preserves leased commands', t => {
  const db = openDb(':memory:');
  t.after(() => db.close());
  const now = Date.now();
  const add = i => enqueueCommand(db, {id:String(i), cmd:'pause_30', payload:{}, deviceId:'phone', tsMs:now+i});
  const pull = () => pullCommands(db, {sinceMs:0, cutoffMs:now+60});
  add(0);
  assert.equal(pull().length, 1);
  for (let i=1; i<=51; i++) add(i);
  assert.equal(getCommandStatus(db, '1').status, 'failed');
  db.exec("UPDATE command_status SET delivered_at='2000-01-01' WHERE id='0'");
  assert.equal(pull()[0].id, '0');
});

test('relay: rejects null/array JSON payloads on command and receipt routes with 400 (not 500)', async () => {
  const app = await boot();
  try {
    const nullBody = Buffer.from('null');
    const rCmd = await fetch(`${app.base}/v1/command`, {
      method: 'POST',
      headers: { ...sign({ token: DEVICE_TOKEN, device: DEVICE, body: nullBody }), 'Content-Type': 'application/json' },
      body: nullBody,
    });
    assert.equal(rCmd.status, 400);

    const arrBody = Buffer.from('[]');
    const rReceipt = await fetch(`${app.base}/v1/command/cmd_1/receipt`, {
      method: 'POST',
      headers: { ...sign({ token: PC_TOKEN, device: 'pc', body: arrBody }), 'Content-Type': 'application/json' },
      body: arrBody,
    });
    assert.equal(rReceipt.status, 400);
  } finally {
    await app.close();
  }
});
