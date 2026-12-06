import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensureToken } from './agent.mjs';
import { createSecretStore } from './secret-store.mjs';
import { expectedSignature, verifySignedRequest } from '../relay/src/auth.mjs';
import { validateDateRange, validateHealth, validateHealthRange, validateIngest } from '../relay/src/validate.mjs';

const GUARD_ENTRY = fileURLToPath(new URL('./guard.mjs', import.meta.url));

test('ensureToken preserves malformed credentials and exposes file I/O errors', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-invalid-agent-'));
  const agentPath = path.join(dir, 'agent.json');
  const malformed = '{ invalid json';
  writeFileSync(agentPath, malformed);
  try {
    assert.throws(() => ensureToken(dir), SyntaxError);
    assert.equal(readFileSync(agentPath, 'utf8'), malformed);

    const filePath = path.join(dir, 'not-a-directory');
    writeFileSync(filePath, 'file');
    assert.throws(() => ensureToken(filePath), { code: 'ENOENT' });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('ensureToken adds a distinct persisted lanToken without changing existing agent credentials', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-lan-agent-'));
  const agentPath = path.join(dir, 'agent.json');
  const original = { token: 'agent-secret', profile: 'coach', custom: true };
  writeFileSync(agentPath, JSON.stringify(original));
  try {
    const agent = ensureToken(dir);
    assert.match(agent.lanToken, /^[a-f0-9]{48}$/);
    assert.notEqual(agent.lanToken, agent.token);
    assert.deepEqual(JSON.parse(readFileSync(agentPath, 'utf8')), agent);
    assert.deepEqual({ ...agent, lanToken: undefined }, { ...original, lanToken: undefined });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('decryptString rejects truncated and tampered encrypted values', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-invalid-cipher-'));
  try {
    const store = createSecretStore({ dataDir: dir, useDpapi: false });
    assert.throws(() => store.decryptString('enc:v1:AA=='), /too short/);
    const encrypted = store.encryptString('secret');
    const bytes = Buffer.from(encrypted.slice('enc:v1:'.length), 'base64');
    bytes[bytes.length - 1] ^= 0xff;
    assert.throws(() => store.decryptString(`enc:v1:${bytes.toString('base64')}`), /Failed to decrypt/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('guard startup fails on a data path that is a file instead of masking it as missing config', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-invalid-data-dir-'));
  const filePath = path.join(dir, 'data');
  writeFileSync(filePath, 'not a directory');
  try {
    const child = spawnSync(process.execPath, [GUARD_ENTRY, '--ui', '0'], {
      env: { ...process.env, GUARD_DATA_DIR: filePath },
      encoding: 'utf8',
      timeout: 5000,
      windowsHide: true,
    });
    assert.equal(child.error, undefined);
    assert.notEqual(child.status, 0);
    assert.match(child.stderr, /EEXIST|ENOTDIR/);
    assert.doesNotMatch(child.stderr, /config\.json.*ENOENT/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('fail-fast contract: createSecretStore requires explicit dataDir and must not default silently', () => {
  assert.throws(() => createSecretStore(), { name: 'TypeError' });
  assert.throws(() => createSecretStore({}), { name: 'TypeError' });
});

test('fail-fast contract: expectedSignature must throw when token is missing instead of defaulting to empty secret', () => {
  assert.throws(
    () =>
      expectedSignature({
        token: undefined,
        timestamp: '1700000000',
        nonce: 'nonce-1234',
        deviceId: 'dev-1',
        body: Buffer.from('{}'),
      }),
    { name: 'TypeError' },
  );
});

test('fail-fast contract: validateIngest rejects negative and overflowing durations instead of clamping', () => {
  const negative = validateIngest({
    batchId: 'batch-12345678',
    epoch: '1',
    rows: [
      {
        date: '2026-12-05',
        package: 'com.example.app',
        label: 'App',
        foregroundSec: -5,
        launches: 1,
        lastEventAt: '2026-12-05T10:00:00Z',
      },
    ],
  });
  assert.deepEqual(negative, { ok: false, error: 'bad_row' });

  const overflow = validateIngest({
    batchId: 'batch-12345678',
    epoch: '1',
    rows: [
      {
        date: '2026-12-05',
        package: 'com.example.app',
        label: 'App',
        foregroundSec: 999999,
        launches: 1,
        lastEventAt: '2026-12-05T10:00:00Z',
      },
    ],
  });
  assert.deepEqual(overflow, { ok: false, error: 'bad_row' });

  const emptyRows = validateIngest({
    batchId: 'batch-12345678',
    epoch: '1',
    rows: [],
  });
  assert.deepEqual(emptyRows, { ok: false, error: 'bad_rows' });
});

test('fail-fast contract: validateDateRange and validateHealthRange reject reversed or malformed ranges instead of auto-swapping', () => {
  assert.equal(validateDateRange('2026-12-10', '2026-12-05'), false);
  assert.equal(validateDateRange('2026-1-5', '2026-12-05'), false);
  assert.equal(validateHealthRange('2026-12-05T12:00:00Z', '2026-12-05T10:00:00Z'), false);
  assert.equal(validateHealthRange('not-a-date', '2026-12-05T10:00:00Z'), false);
});

test('fail-fast contract: validateHealth rejects non-object metrics and invalid capturedAt', () => {
  assert.deepEqual(
    validateHealth({
      batchId: 'health-12345678',
      capturedAt: 'invalid-ts',
      metrics: { hr: 70 },
    }),
    { ok: false, error: 'bad_captured_at' },
  );
  assert.deepEqual(
    validateHealth({
      batchId: 'health-12345678',
      capturedAt: '2026-12-05T10:00:00Z',
      metrics: [],
    }),
    { ok: false, error: 'bad_metrics' },
  );
});

test('fail-fast contract: verifySignedRequest rejects missing token or headers without silent fallback', () => {
  const noToken = verifySignedRequest({
    req: { headers: {} },
    body: Buffer.alloc(0),
    token: '',
    deviceId: 'dev-1',
  });
  assert.equal(noToken.ok, false);
  assert.equal(noToken.code, 'unauthorized');

  const missingHeaders = verifySignedRequest({
    req: { headers: { authorization: 'Bearer secret-token' } },
    body: Buffer.alloc(0),
    token: 'secret-token',
    deviceId: 'dev-1',
  });
  assert.equal(missingHeaders.ok, false);
  assert.equal(missingHeaders.code, 'bad_request');
});
