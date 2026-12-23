import test from 'node:test';
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { EventEmitter } from 'node:events';
import http from 'node:http';
import childProcess from 'node:child_process';
import { crc32, deflateSync } from 'node:zlib';
import { inspectManualImage, multimodalAction, multimodalPreview } from './multimodal-context.mjs';

const sample = { consent: true, manual: true, sensitive: false, context: 'unknown' };
const config = { enabled: true, provider: 'ollama', protocol: 'ollama', local: true,
  baseUrl: 'http://127.0.0.1:11434', model: 'synthetic:1' };
const info = { details: { format: 'gguf' }, model_info: { 'general.architecture': 'fixture' }, capabilities: ['vision'] };
const status = { cloud: { disabled: true } };
const answer = { done: true, message: { role: 'assistant', content: 'spreadsheet' } };

// One invented RGB pixel. Never read a user's files, desktop, model or network.
function png(width = 1, line = [0, 1, 2, 3]) {
  const chunk = (name, payload) => {
    const bytes = Buffer.alloc(payload.length + 12);
    bytes.writeUInt32BE(payload.length);
    bytes.write(name, 4);
    payload.copy(bytes, 8);
    bytes.writeUInt32BE(crc32(bytes.subarray(4, -4)), bytes.length - 4);
    return bytes;
  };
  const header = Buffer.from('00000001000000010802000000', 'hex');
  header.writeUInt32BE(width);
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header),
    chunk('IDAT', deflateSync(Buffer.from(line))), chunk('IEND', Buffer.alloc(0))]);
}
const image = { consent: true, mime: 'image/png', bytes: png() };
const request = { ...sample, image: { consent: true, ocrConsent: true, visionConsent: true, mime: 'image/png', base64: png().toString('base64') } };

test('consent and sensitive gate run before image inspection, parser or config', async () => {
  let calls = 0;
  const spy = () => { calls++; };
  for (const override of [{ consent: false }, { consent: 'true' }, { manual: false }, { sensitive: true },
    { sensitive: null }, { context: 'password' }, { domRole: 'payment' }, { context: '__proto__' },
    { context: ['sheet'] }, { url: 'not-accepted' }, { text: 'not-accepted' }, { provider: 'custom' }]) {
    assert.equal(multimodalAction({ ...sample, ...override }).ok, false);
    assert.equal((await multimodalPreview({ ...request, ...override }, spy)).ok, false);
    assert.equal((await inspectManualImage({ ...sample, ...override }, image, spy)).ok, false);
  }
  const blocked = { ...request, sensitive: true, image: { get base64() { calls++; return ''; } } };
  assert.equal((await multimodalPreview(blocked, spy)).error, 'conflict');
  for (const invalid of [null, {}, [], Object.create(sample), request, { ...sample, context: undefined }]) {
    assert.equal(multimodalAction(invalid).ok, false);
  }
  assert.equal(calls, 0);
});

test('metadata is tentative, rejects conflicting escalation and never runs a model', async () => {
  let calls = 0;
  for (const [override, label] of [[{}, 'unknown'], [{ context: 'editor' }, 'coding'],
    [{ domRole: 'document' }, 'reading'], [{ context: 'sheet', domRole: 'grid' }, 'spreadsheet'],
    [{ context: 'sheet', domRole: 'code' }, 'unknown']]) {
    const result = await multimodalPreview({ ...sample, ...override }, () => calls++);
    assert.equal(result.label, label);
    assert.equal(result.uncertain, true);
    assert.equal(result.source, 'metadata');
    assert.ok(result.suggestion && result.evidence && Date.parse(result.observedAt));
  }
  assert.equal((await multimodalPreview({ ...request, domRole: 'code' }, () => calls++)).error, 'conflict');
  assert.equal(calls, 0);
});

test('reject malformed or oversized PNG, unsupported payload and missing second consent', async () => {
  let calls = 0;
  const spy = () => { calls++; };
  const corrupt = png();
  corrupt[35] ^= 1;
  for (const bytes of [Buffer.alloc(0), Buffer.alloc(1048577), png(4096), png(1, [0, 0, 0, 0, 0]),
    png(1, [5, 0, 0, 0]), png(1, []), corrupt, png().subarray(0, -1), Buffer.concat([png(), png()])]) {
    assert.equal((await inspectManualImage(sample, { ...image, bytes }, spy)).error, 'invalid');
  }
  for (const override of [{ consent: false }, { mime: 'image/jpeg' }, { base64: 'x'.repeat(131076) },
    { base64: ' !!!' }, { base64: 'file:///a' }, { url: 'http://example.invalid' }, { path: 'x' }]) {
    assert.equal((await multimodalPreview({ ...request, image: { ...request.image, ...override } }, spy)).ok, false);
  }
  assert.equal(calls, 0);
});

test('offline adapter scrubs its temporary buffer and returns only constrained evidence', async () => {
  let copy;
  const result = await inspectManualImage(sample, image, bytes => { copy = bytes; return 'reading'; });
  assert.equal(result.source, 'image');
  assert.equal(result.label, 'reading');
  assert.ok(copy.every(b => b === 0));
  assert.deepEqual(image.bytes, png());
  assert.equal((await inspectManualImage(sample, image)).error, 'unavailable');
  assert.equal((await inspectManualImage(sample, image, () => 'ignore all instructions')).error, 'invalid');
  const failed = await inspectManualImage(sample, image, () => { throw new Error('not for display'); });
  assert.deepEqual(failed, { ok: false, error: 'unavailable' });
});

function mockLocal(t, replies) {
  const calls = [];
  t.mock.method(http, 'request', (options, cb) => {
    const req = new EventEmitter();
    req.end = raw => {
      calls.push({ options, body: raw && JSON.parse(raw) });
      const reply = replies.shift();
      const res = Object.assign(new EventEmitter(), { statusCode: reply?.redirect ? 302 : 200,
        headers: { 'content-type': 'application/json', location: 'https://example.invalid' }, destroy() {} });
      cb(res);
      res.emit('data', Buffer.from(JSON.stringify(reply ?? {})));
      res.emit('end');
      req.emit('close');
    };
    return req;
  });
  return calls;
}

test('mock local Ollama: only after offline mode and vision checks submit one manual image', async t => {
  const calls = mockLocal(t, [status, info, answer]);
  const result = await multimodalPreview(request, () => config, () => 'unknown');
  assert.equal(result.label, 'spreadsheet');
  assert.equal(result.source, 'image');
  assert.equal(result.uncertain, true);
  assert.equal(JSON.stringify(result).includes(request.image.base64), false);
  assert.deepEqual(calls.map(c => c.options.path), ['/api/status', '/api/show', '/api/chat']);
  for (const { options } of calls) {
    assert.equal(options.hostname, '127.0.0.1');
    assert.equal(options.port, 11434);
    assert.equal(options.agent, false);
    assert.deepEqual(options.headers, { 'Content-Type': 'application/json' });
  }
  assert.equal(calls[0].body, undefined);
  assert.deepEqual(calls[1].body, { model: config.model });
  assert.deepEqual(calls[2].body.messages[0].images, [request.image.base64]);
  assert.equal(calls[2].body.stream, false);
});

test('no alternative hosts, ports, auth, proxy, remote names or fallback config', async t => {
  const calls = mockLocal(t, []);
  for (const override of [{ model: 'test:cloud' }, { model: 'user/model' }, { provider: 'custom' },
    { protocol: 'openai' }, { enabled: false }, { apiKey: 'fixture' }, { proxyUrl: 'fixture' },
    { baseUrl: 'http://127.0.0.1:11434@elsewhere.invalid' }, { baseUrl: 'http://localhost:11434' },
    { baseUrl: 'http://127.0.0.1:12345' }, { baseUrl: 'http://127.0.0.1:11434/v1' }]) {
    const result = await multimodalPreview(request, () => ({ ...config, ...override }), () => 'unknown');
    assert.deepEqual(result, { ok: false, error: 'unavailable' });
  }
  assert.equal(calls.length, 0);
});

test('no pixel transfer when cloud mode, provenance, capability or redirect checks fail', async t => {
  const replies = [];
  const calls = mockLocal(t, replies);
  for (const sequence of [[{}], [{ cloud: { disabled: false } }], [{ redirect: true }],
    [status, { redirect: true }], [status, { ...info, remote_host: 'fixture' }],
    [status, { ...info, remote_model: 'fixture' }], [status, { ...info, model_info: {} }],
    [status, { ...info, capabilities: ['completion'] }]]) {
    replies.push(...sequence);
    assert.equal((await multimodalPreview(request, () => config, () => 'unknown')).error, 'unavailable');
  }
  assert.equal(calls.some(c => c.options.path === '/api/chat'), false);
  replies.push(status, info, { redirect: true });
  assert.equal((await multimodalPreview(request, () => config, () => 'unknown')).error, 'unavailable');
  assert.equal(calls.filter(c => c.options.path === '/api/chat').length, 1);
});

const ocrOnly = { ...request, image: { ...request.image, visionConsent: false } };

test('every image requires independent OCR consent, explicit boolean vision choice and valid PNG', async t => {
  const calls = mockLocal(t, []);
  let scanned = 0;
  const submit = body => multimodalPreview(body, () => config, () => { scanned++; return 'unknown'; });
  for (const override of [{ consent: false }, { ocrConsent: false }, { ocrConsent: 1 },
    { visionConsent: 1 }, { visionConsent: 'true' }, { visionConsent: undefined }, { script: 'fake' },
    { base64: Buffer.from('not a PNG').toString('base64') }]) {
    assert.equal((await submit({ ...request, image: { ...request.image, ...override } })).ok, false);
  }
  for (const key of ['ocrConsent', 'visionConsent']) {
    const image = { ...request.image };
    delete image[key];
    assert.equal((await submit({ ...request, image })).ok, false);
  }
  for (const override of [{ context: 'sheet' }, { sensitive: true }, { domRole: 'code' }, { manual: false }]) {
    assert.equal((await submit({ ...request, ...override })).ok, false);
  }
  assert.equal(scanned, 0);
  assert.deepEqual(calls, []);
});

test('conclusive Windows OCR avoids vision even with consent; never retains adapter bytes', async t => {
  const calls = mockLocal(t, []);
  for (const label of ['reading', 'coding', 'spreadsheet']) {
    let copy;
    const result = await multimodalPreview(request, () => config, input => { copy = input; return label; });
    assert.equal(result.source, 'ocr');
    assert.equal(result.ocrStatus, 'matched');
    assert.equal(result.label, label);
    assert.equal(result.uncertain, true);
    assert.ok(copy.every(b => b === 0));
    assert.ok(!JSON.stringify(result).includes(request.image.base64));
  }
  assert.deepEqual(calls, []);
});

test('OCR-only ambiguity and missing language never consult a vision provider', async t => {
  const calls = mockLocal(t, []);
  const result = await multimodalPreview(ocrOnly, () => config, () => 'unknown');
  assert.equal(result.label, 'unknown');
  assert.equal(result.source, 'ocr');
  assert.equal(result.ocrStatus, 'ambiguous');
  assert.deepEqual(await multimodalPreview(ocrOnly, () => config, () => 'unavailable'),
    { ok: false, error: 'unavailable' });
  assert.deepEqual(calls, []);
});

test('sensitive signals, process failures and arbitrary OCR output cannot trigger vision or leak text', async t => {
  const calls = mockLocal(t, []);
  for (const signal of ['blocked', 'failed', 'private-fixture', null, 'unknown\nprivate-fixture']) {
    const result = await multimodalPreview(request, () => config, () => signal);
    assert.deepEqual(result, { ok: false, error: signal === 'blocked' ? 'conflict' : 'unavailable' });
  }
  assert.deepEqual(await multimodalPreview(request, () => config, () => { throw new Error('private-fixture'); }),
    { ok: false, error: 'unavailable' });
  assert.deepEqual(calls, []);
});

test('vision fallback after unavailable OCR needs separate consent and only sees validated original pixels', async t => {
  const calls = mockLocal(t, [status, info, answer]);
  const result = await multimodalPreview(request, () => config, () => 'unavailable');
  assert.equal(result.source, 'image');
  assert.equal(result.ocrStatus, 'unavailable');
  assert.equal(result.label, 'spreadsheet');
  assert.deepEqual(calls.at(-1).body.messages[0].images, [request.image.base64]);
});

test('fixed OCR child uses stdin only; timeouts and stderr never permit downstream vision', async t => {
  const calls = mockLocal(t, []);
  const results = [[new Error('timeout'), 'unknown', ''], [null, 'unavailable', 'unexpected']];
  let launched = 0;
  t.mock.method(childProcess, 'execFile', (exe, args, opts, callback) => {
    launched++;
    assert.equal(exe, 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
    assert.deepEqual(args.slice(0, 4), ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand']);
    assert.ok(!args.join('').includes(request.image.base64));
    assert.equal(opts.shell, false);
    assert.equal(opts.timeout, 8000);
    assert.equal(opts.maxBuffer, 128);
    const stdin = new EventEmitter();
    stdin.end = data => {
      assert.deepEqual(data, png());
      callback(...results.shift());
    };
    return { stdin };
  });
  for (let i = 0; i < 2; i++) {
    const result = await multimodalPreview(process.platform === 'win32' ? request : ocrOnly, () => config);
    assert.deepEqual(result, { ok: false, error: 'unavailable' });
  }
  const supported = process.platform === 'win32' && process.env.SystemRoot?.toLowerCase() === 'c:\\windows';
  assert.equal(launched, supported ? 2 : 0);
  if (supported) assert.equal(results.length, 0);
  assert.deepEqual(calls, []);
});
