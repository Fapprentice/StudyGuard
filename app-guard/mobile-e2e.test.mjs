import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createHmac, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { openDb } from '../relay/src/db.mjs';
import { createRelay } from '../relay/src/server.mjs';

const DEVICE = 'phone-e2e';
const DEVICE_TOKEN = 'device-secret';
const PC_TOKEN = 'pc-secret';
const ROOT = path.resolve(import.meta.dirname, '..');

function ymd(d = new Date()) {
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' +
    String(d.getDate()).padStart(2, '0');
}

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

function freePort() {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => {
      const port = s.address().port;
      s.close(() => resolve(port));
    });
  });
}

async function waitFor(url, timeoutMs = 15000) {
  const end = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < end) {
    try {
      const r = await fetch(url);
      if (r.ok) return;
      lastError = new Error(`HTTP ${r.status} waiting for ${url}`);
    } catch (error) {
      lastError = error;
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error('timeout waiting for ' + url, { cause: lastError });
}

async function stopChild(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, 'exit');
  child.kill();
  await exited;
}

test('e2e: phone report to relay charges the PC monthly pool once', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'studyguard-e2e-'));
  const relayDb = openDb(path.join(dir, 'relay.sqlite'));
  const relay = createRelay({
    db: relayDb,
    deviceTokens: new Map([[DEVICE, DEVICE_TOKEN]]),
    pcToken: PC_TOKEN,
  });
  await new Promise((resolve) => relay.listen(0, '127.0.0.1', resolve));
  const relayPort = relay.address().port;

  const guardDir = path.join(dir, 'guard');
  const guardPort = await freePort();
  const child = spawn(process.execPath, ['app-guard/guard.mjs', '--ui', String(guardPort)], {
    cwd: ROOT,
    env: { ...process.env, GUARD_DATA_DIR: guardDir, GUARD_NO_OPEN: '1', STUDYGUARD_SHOT: '' },
    stdio: 'ignore',
  });

  const guardBase = `http://127.0.0.1:${guardPort}`;
  try {
    await waitFor(`${guardBase}/api/study`);

    let res = await fetch(`${guardBase}/api/mobile/config`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        enabled: true,
        relayBaseUrl: `http://127.0.0.1:${relayPort}`,
        device: DEVICE,
        token: PC_TOKEN,
        pollSec: 15,
      }),
    });
    assert.equal(res.status, 200);

    const date = ymd();
    const batch = (id, sec, launches) => Buffer.from(JSON.stringify({
      batchId: id,
      epoch: 'e1',
      tz: 'Asia/Shanghai',
      rows: [{ date, package: 'com.ss.android.ugc.aweme', label: '视频', foregroundSec: sec, launches }],
    }));

    const b1 = batch('e2e-batch-0001', 100, 1);
    res = await fetch(`http://127.0.0.1:${relayPort}/v1/ingest`, {
      method: 'POST',
      headers: sign({ token: DEVICE_TOKEN, device: DEVICE, body: b1 }),
      body: b1,
    });
    assert.equal(res.status, 200);

    let sync = await (await fetch(`${guardBase}/api/mobile/sync`, { method: 'POST' })).json();
    assert.equal(sync.ok, true, JSON.stringify(sync));
    let study = await (await fetch(`${guardBase}/api/study`)).json();
    assert.equal(study.quota2.usedMobileSec, 0); // 首次基线

    const b2 = batch('e2e-batch-0002', 160, 2);
    res = await fetch(`http://127.0.0.1:${relayPort}/v1/ingest`, {
      method: 'POST',
      headers: sign({ token: DEVICE_TOKEN, device: DEVICE, body: b2 }),
      body: b2,
    });
    assert.equal(res.status, 200);

    sync = await (await fetch(`${guardBase}/api/mobile/sync`, { method: 'POST' })).json();
    assert.equal(sync.ok, true, JSON.stringify(sync));
    assert.equal(sync.deficitSec, 120); // 60s × 视频 2

    study = await (await fetch(`${guardBase}/api/study`)).json();
    assert.equal(study.quota2.usedMobileSec, 120);
    assert.equal(study.quota2.usedMobileMin, 2);

    const audit = await (await fetch(`${guardBase}/api/quota/audit?limit=10`)).json();
    assert.equal(audit.entries.filter((e) => e.kind === 'consume_mobile').length, 1);

    sync = await (await fetch(`${guardBase}/api/mobile/sync`, { method: 'POST' })).json();
    assert.equal(sync.deficitSec, 0);
    const audit2 = await (await fetch(`${guardBase}/api/quota/audit?limit=10`)).json();
    assert.equal(audit2.entries.filter((e) => e.kind === 'consume_mobile').length, 1);
  } finally {
    await stopChild(child);
    await new Promise((resolve) => relay.close(resolve));
    relayDb.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
