import http from 'node:http';
import { createSharedTaskEndpoint, taskEndpointEnv } from './shared-task-http.mjs';
import { assertContinuationTokenIsolation, continuationEnv, createContinuationEndpoint, existingContinuationMaintenance } from './continuation-http.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb, upsertUsage, recordBatch, pullUsage, rememberNonce, prune, upsertQuota, getQuota, recordHealth, pullHealth, enqueueCommand, pullCommands, getCommandStatus, recordCommandReceipt } from './db.mjs';
import { parseDeviceTokens, verifySignedRequest } from './auth.mjs';
import { validateIngest, validateDateRange, validateHealth, validateHealthRange } from './validate.mjs';

function json(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
  });
  res.end(body);
}

function readBody(req, maxBody) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBody) {
        const err = new Error('body_too_large');
        err.code = 'body_too_large';
        reject(err);
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function authStatus(code) {
  if (code === 'unauthorized') return 401;
  if (code === 'bad_request') return 400;
  return 401;
}

export function createRelay({
  db,
  deviceTokens,
  pcToken,
  clockSkewSec = 300,
  maxBody = 262144,
  rateLimitPerMin = 180,
  trustProxy = false,
  authFailLimit = 15,
  sharedTasks,
  continuations,
  log = () => {},
}) {
  const legacyTokens=[pcToken,...deviceTokens.values()];
  const otherTokens=sharedTasks?.enabled===true&&Array.isArray(sharedTasks.grants)?[...legacyTokens,...sharedTasks.grants.map(g=>g?.token)]:legacyTokens;
  assertContinuationTokenIsolation(db,otherTokens,continuations);
  const taskEndpoint=createSharedTaskEndpoint({db,options:sharedTasks,legacyTokens,clockSkewSec});
  const continuationEndpoint=createContinuationEndpoint({db,options:continuations,otherTokens,clockSkewSec});
  // Inactive fresh installations never create H1 storage. A previous pilot's
  // existing mailbox still expires on schedule if the HTTP feature is switched off.
  const expireContinuations=continuationEndpoint?.expire??existingContinuationMaintenance(db);
  if(expireContinuations)expireContinuations();
  const rateBuckets = new Map();
  const authFailBuckets = new Map();
  const resolveClientIp = (req) => {
    if (trustProxy) {
      const realIp = String(req.headers['x-real-ip'] || '').trim();
      if (realIp) return realIp.slice(0, 64);
      const xffParts = String(req.headers['x-forwarded-for'] || '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const xff = xffParts.at(-1) || '';
      if (xff) return xff.slice(0, 64);
    }
    return String((req.socket && req.socket.remoteAddress) || 'unknown');
  };
  const checkAuthThrottle = (ip) => {
    if (!authFailLimit || authFailLimit <= 0) return true;
    const b = authFailBuckets.get(ip);
    if (!b) return true;
    const now = Date.now();
    if (b.blockedUntil > now) return false;
    if (now - b.start >= 5 * 60_000) {
      authFailBuckets.delete(ip);
      return true;
    }
    return true;
  };
  const noteAuthFail = (ip) => {
    if (!authFailLimit || authFailLimit <= 0) return;
    const now = Date.now();
    if (authFailBuckets.size >= 1000 && !authFailBuckets.has(ip)) {
      for (const [k, v] of authFailBuckets) {
        if (v.blockedUntil <= now && now - v.start >= 5 * 60_000) authFailBuckets.delete(k);
      }
      if (authFailBuckets.size >= 1000) {
        const oldestKey = authFailBuckets.keys().next().value;
        if (oldestKey !== undefined) authFailBuckets.delete(oldestKey);
      }
    }
    let b = authFailBuckets.get(ip);
    if (!b || now - b.start >= 5 * 60_000) {
      b = { start: now, count: 0, blockedUntil: 0 };
      authFailBuckets.set(ip, b);
    }
    b.count += 1;
    if (b.count >= authFailLimit) b.blockedUntil = now + 60_000;
  };
  const checkRateLimit = (ip) => {
    if (!rateLimitPerMin || rateLimitPerMin <= 0) return true;
    const now = Date.now();
    let b = rateBuckets.get(ip);
    if (!b || now - b.start >= 60_000) {
      b = { start: now, count: 0 };
      rateBuckets.set(ip, b);
      if (rateBuckets.size > 1000) {
        for (const [k, v] of rateBuckets) if (now - v.start >= 60_000) rateBuckets.delete(k);
      }
    }
    b.count += 1;
    return b.count <= rateLimitPerMin;
  };
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://relay.local');
    const ip = resolveClientIp(req);
    if (!checkAuthThrottle(ip)) {
      return json(res, 429, { ok: false, error: 'auth_throttled' });
    }
    if (!checkRateLimit(ip)) {
      return json(res, 429, { ok: false, error: 'rate_limited' });
    }
    res.on('finish', () => {
      if (res.statusCode === 401) noteAuthFail(ip);
    });

    try {
      if (taskEndpoint && url.pathname === '/v1/shared-tasks') return await taskEndpoint(req,res,{readBody,json,maxBody});
      if (continuationEndpoint && url.pathname === '/v1/continuations') return await continuationEndpoint(req,res,{readBody,json,maxBody});
      if (req.method === 'GET' && url.pathname === '/healthz') {
        return json(res, 200, { ok: true, time: new Date().toISOString() });
      }

      if (req.method === 'POST' && url.pathname === '/v1/ingest') {
        const deviceId = String(req.headers['x-device-id'] || '').trim();
        const token = deviceTokens.get(deviceId);
        let body;
        try {
          body = await readBody(req, maxBody);
        } catch (e) {
          return json(res, 413, { ok: false, error: e.code || 'read_failed' });
        }
        const auth = verifySignedRequest({ req, body, token, deviceId, clockSkewSec });
        if (!auth.ok) {
          log('AUTH-FAIL', deviceId || '(no-device)', `${auth.code} token=${token ? 'configured' : 'missing'} sig=${req.headers['x-signature'] ? 'present' : 'missing'}`);
          return json(res, authStatus(auth.code), { ok: false, error: auth.code, msg: auth.msg });
        }

        let payload;
        try {
          payload = JSON.parse(body.toString('utf8'));
        } catch {
          return json(res, 400, { ok: false, error: 'bad_json' });
        }
        const valid = validateIngest(payload);
        if (!valid.ok) return json(res, 400, { ok: false, error: valid.error });

        db.exec('BEGIN IMMEDIATE');
        try {
          if (!rememberNonce(db, deviceId, auth.nonce, auth.timestamp)) {
            db.exec('ROLLBACK');
            return json(res, 401, { ok: false, error: 'nonce_reused' });
          }
          const fresh = recordBatch(db, valid.batchId, deviceId, valid.rows.length);
          if (!fresh) {
            db.exec('COMMIT');
            return json(res, 200, { ok: true, duplicate: true, accepted: 0, serverTime: new Date().toISOString() });
          }
          for (const row of valid.rows) upsertUsage(db, deviceId, valid.epoch, row);
          db.exec('COMMIT');
        } catch (e) {
          db.exec('ROLLBACK');
          throw e;
        }
        log('INGEST', deviceId, `${valid.rows.length} rows batch=${valid.batchId}`);
        return json(res, 200, {
          ok: true,
          duplicate: false,
          accepted: valid.rows.length,
          serverTime: new Date().toISOString(),
        });
      }

      if (req.method === 'POST' && url.pathname === '/v1/health') {
        const deviceId = String(req.headers['x-device-id'] || '').trim();
        const token = deviceTokens.get(deviceId);
        let body;
        try {
          body = await readBody(req, maxBody);
        } catch (e) {
          return json(res, 413, { ok: false, error: e.code || 'read_failed' });
        }
        const auth = verifySignedRequest({ req, body, token, deviceId, clockSkewSec });
        if (!auth.ok) {
          log('AUTH-FAIL', '', `health ${auth.code}`);
          return json(res, authStatus(auth.code), { ok: false, error: auth.code, msg: auth.msg });
        }
        let payload;
        try {
          payload = JSON.parse(body.toString('utf8'));
        } catch {
          return json(res, 400, { ok: false, error: 'bad_json' });
        }
        const valid = validateHealth(payload);
        if (!valid.ok) return json(res, 400, { ok: false, error: valid.error });

        db.exec('BEGIN IMMEDIATE');
        try {
          if (!rememberNonce(db, deviceId, auth.nonce, auth.timestamp)) {
            db.exec('ROLLBACK');
            return json(res, 401, { ok: false, error: 'nonce_reused' });
          }
          const fresh = recordHealth(db, {
            batchId: valid.batchId,
            deviceId,
            capturedAt: valid.capturedAt,
            payload: valid.payload,
          });
          db.exec('COMMIT');
          log('HEALTH', '', `duplicate=${!fresh}`);
          return json(res, 200, {
            ok: true,
            duplicate: !fresh,
            accepted: fresh ? 1 : 0,
            serverTime: new Date().toISOString(),
          });
        } catch (e) {
          db.exec('ROLLBACK');
          throw e;
        }
      }

      if (req.method === 'GET' && url.pathname === '/v1/health') {
        const device = String(url.searchParams.get('device') || req.headers['x-device-id'] || '').trim();
        const auth = verifySignedRequest({
          req,
          body: Buffer.alloc(0),
          token: pcToken,
          deviceId: device,
          clockSkewSec,
        });
        if (!auth.ok) {
          log('AUTH-FAIL', '', `health-read ${auth.code}`);
          return json(res, authStatus(auth.code), { ok: false, error: auth.code, msg: auth.msg });
        }
        const now = Date.now();
        const sinceRaw = String(url.searchParams.get('since') || '');
        const untilRaw = String(url.searchParams.get('until') || '');
        const since = Number.isFinite(Date.parse(sinceRaw))
          ? new Date(Date.parse(sinceRaw)).toISOString()
          : new Date(now - 7 * 86400000).toISOString();
        const until = Number.isFinite(Date.parse(untilRaw))
          ? new Date(Date.parse(untilRaw)).toISOString()
          : new Date(now + 86400000).toISOString();
        if (!validateHealthRange(since, until)) return json(res, 400, { ok: false, error: 'bad_range' });
        const limit = Math.max(1, Math.min(500, Number(url.searchParams.get('limit')) || 200));

        db.exec('BEGIN IMMEDIATE');
        try {
          if (!rememberNonce(db, 'pc', auth.nonce, auth.timestamp)) {
            db.exec('ROLLBACK');
            return json(res, 401, { ok: false, error: 'nonce_reused' });
          }
          const rows = pullHealth(db, { since, until, device: device || undefined, limit });
          db.exec('COMMIT');
          return json(res, 200, { ok: true, rows, serverTime: new Date().toISOString() });
        } catch (e) {
          db.exec('ROLLBACK');
          throw e;
        }
      }

      if (req.method === 'POST' && url.pathname === '/v1/quota') {
        const deviceId = String(req.headers['x-device-id'] || '').trim();
        let body;
        try {
          body = await readBody(req, maxBody);
        } catch (e) {
          return json(res, 413, { ok: false, error: e.code || 'read_failed' });
        }
        const auth = verifySignedRequest({ req, body, token: pcToken, deviceId, clockSkewSec });
        if (!auth.ok) {
          log('AUTH-FAIL', deviceId || '(no-device)', `quota ${auth.code}`);
          return json(res, authStatus(auth.code), { ok: false, error: auth.code, msg: auth.msg });
        }
        let payload;
        try {
          payload = JSON.parse(body.toString('utf8'));
        } catch {
          return json(res, 400, { ok: false, error: 'bad_json' });
        }
        if (!payload || typeof payload.quota !== 'object' || payload.quota === null) {
          return json(res, 400, { ok: false, error: 'bad_quota' });
        }
        db.exec('BEGIN IMMEDIATE');
        try {
          if (!rememberNonce(db, 'pc', auth.nonce, auth.timestamp)) {
            db.exec('ROLLBACK');
            return json(res, 401, { ok: false, error: 'nonce_reused' });
          }
          const updatedAt = upsertQuota(db, deviceId, payload.quota);
          db.exec('COMMIT');
          return json(res, 200, { ok: true, updatedAt, serverTime: new Date().toISOString() });
        } catch (e) {
          db.exec('ROLLBACK');
          throw e;
        }
      }

      if (req.method === 'GET' && url.pathname === '/v1/quota') {
        const device = String(url.searchParams.get('device') || req.headers['x-device-id'] || '').trim();
        const auth = verifySignedRequest({
          req,
          body: Buffer.alloc(0),
          token: deviceTokens.get(device),
          deviceId: device,
          clockSkewSec,
        });
        if (!auth.ok) {
          log('AUTH-FAIL', device || '(no-device)', `quota-read ${auth.code}`);
          return json(res, authStatus(auth.code), { ok: false, error: auth.code, msg: auth.msg });
        }
        db.exec('BEGIN IMMEDIATE');
        try {
          if (!rememberNonce(db, `device-quota:${device}`, auth.nonce, auth.timestamp)) {
            db.exec('ROLLBACK');
            return json(res, 401, { ok: false, error: 'nonce_reused' });
          }
          const state = getQuota(db, device);
          db.exec('COMMIT');
          if (!state) return json(res, 404, { ok: false, error: 'no_quota' });
          return json(res, 200, { ok: true, quota: state.quota, updatedAt: state.updatedAt, serverTime: new Date().toISOString() });
        } catch (e) {
          db.exec('ROLLBACK');
          throw e;
        }
      }

      if (req.method === 'GET' && url.pathname === '/v1/pull') {
        const since = String(url.searchParams.get('since') || '');
        const until = String(url.searchParams.get('until') || '');
        const device = String(url.searchParams.get('device') || '');
        const auth = verifySignedRequest({
          req,
          body: Buffer.alloc(0),
          token: pcToken,
          deviceId: device,
          clockSkewSec,
        });
        if (!auth.ok) {
          log('AUTH-FAIL', device || '(no-device)', `pull ${auth.code}`);
          return json(res, authStatus(auth.code), { ok: false, error: auth.code, msg: auth.msg });
        }
        if (!validateDateRange(since, until)) return json(res, 400, { ok: false, error: 'bad_range' });

        db.exec('BEGIN IMMEDIATE');
        try {
          if (!rememberNonce(db, 'pc', auth.nonce, auth.timestamp)) {
            db.exec('ROLLBACK');
            return json(res, 401, { ok: false, error: 'nonce_reused' });
          }
          const rows = pullUsage(db, { since, until, device: device || undefined });
          db.exec('COMMIT');
          return json(res, 200, { ok: true, rows, serverTime: new Date().toISOString() });
        } catch (e) {
          db.exec('ROLLBACK');
          throw e;
        }
      }

      const commandStatusMatch = url.pathname.match(/^\/v1\/command\/([a-zA-Z0-9_-]+)\/status$/);
      if (req.method === 'GET' && commandStatusMatch) {
        const device = String(req.headers['x-device-id'] || '').trim();
        const auth = verifySignedRequest({ req, body: Buffer.alloc(0), token: deviceTokens.get(device), deviceId: device, clockSkewSec });
        if (!auth.ok) return json(res, authStatus(auth.code), { ok: false, error: auth.code, msg: auth.msg });
        db.exec('BEGIN IMMEDIATE');
        try {
          if (!rememberNonce(db, device, auth.nonce, auth.timestamp)) {
            db.exec('ROLLBACK');
            return json(res, 401, { ok: false, error: 'nonce_reused' });
          }
          db.exec('COMMIT');
        } catch (error) {
          db.exec('ROLLBACK');
          throw error;
        }
        const command = getCommandStatus(db, commandStatusMatch[1]);
        if (!command || command.device !== device) return json(res, 404, { ok: false, error: 'not_found' });
        return json(res, 200, { ok: true, command });
      }

      const commandReceiptMatch = url.pathname.match(/^\/v1\/command\/([a-zA-Z0-9_-]+)\/receipt$/);
      if (req.method === 'POST' && commandReceiptMatch) {
        let rawBody;
        try {
          rawBody = await readBody(req, maxBody);
        } catch (error) {
          return json(res, 413, { ok: false, error: error.code || 'read_failed' });
        }
        const auth = verifySignedRequest({ req, body: rawBody, token: pcToken, deviceId: 'pc', clockSkewSec });
        if (!auth.ok) return json(res, authStatus(auth.code), { ok: false, error: auth.code, msg: auth.msg });
        let body;
        try { body = JSON.parse(rawBody.toString('utf8')); } catch { return json(res, 400, { ok: false, error: 'bad_json' }); }
        if (!['completed', 'failed'].includes(body.status) || !body.result || typeof body.result !== 'object' || Array.isArray(body.result)) {
          return json(res, 400, { ok: false, error: 'invalid_receipt' });
        }
        if (JSON.stringify(body.result).length > 4096) return json(res, 400, { ok: false, error: 'receipt_too_large' });
        db.exec('BEGIN IMMEDIATE');
        try {
          if (!rememberNonce(db, 'pc', auth.nonce, auth.timestamp)) {
            db.exec('ROLLBACK');
            return json(res, 401, { ok: false, error: 'nonce_reused' });
          }
          const command = recordCommandReceipt(db, { id: commandReceiptMatch[1], status: body.status, result: body.result });
          if (!command) {
            db.exec('ROLLBACK');
            return json(res, 404, { ok: false, error: 'not_found' });
          }
          db.exec('COMMIT');
          return json(res, 200, { ok: true, command });
        } catch (error) {
          db.exec('ROLLBACK');
          throw error;
        }
      }

      if (req.method === 'POST' && url.pathname === '/v1/command') {
        let rawBody;
        try {
          rawBody = await readBody(req, maxBody);
        } catch (e) {
          return json(res, 413, { ok: false, error: e.code || 'read_failed' });
        }
        const device = String(req.headers['x-device-id'] || '').trim();
        const auth = verifySignedRequest({
          req,
          body: rawBody,
          token: deviceTokens.get(device),
          deviceId: device,
          clockSkewSec,
        });
        if (!auth.ok) {
          log('AUTH-FAIL', device || '(no-device)', `command ${auth.code}`);
          return json(res, authStatus(auth.code), { ok: false, error: auth.code, msg: auth.msg });
        }
        let body;
        try { body = JSON.parse(rawBody.toString('utf8')); } catch { return json(res, 400, { ok: false, error: 'bad_json' }); }
        const action = String(body.action || '').trim();
        if (!action || action.length > 64 || !/^[a-z0-9_:-]+$/i.test(action)) {
          return json(res, 400, { ok: false, error: 'invalid_action' });
        }
        const payloadObj = body.payload && typeof body.payload === 'object' && !Array.isArray(body.payload) ? body.payload : {};
        if (JSON.stringify(payloadObj).length > 8192) {
          return json(res, 400, { ok: false, error: 'payload_too_large' });
        }
        const tsMs = Date.now();
        const id = `cmd_${tsMs.toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
        db.exec('BEGIN IMMEDIATE');
        try {
          if (!rememberNonce(db, device, auth.nonce, auth.timestamp)) {
            db.exec('ROLLBACK');
            return json(res, 401, { ok: false, error: 'nonce_reused' });
          }
          enqueueCommand(db, { id, cmd: action, payload: payloadObj, deviceId: device, tsMs });
          db.exec('COMMIT');
        } catch (error) {
          db.exec('ROLLBACK');
          throw error;
        }
        return json(res, 200, { ok: true, id, action });
      }

      if (req.method === 'GET' && url.pathname === '/v1/commands') {
        const auth = verifySignedRequest({
          req,
          body: Buffer.alloc(0),
          token: pcToken,
          deviceId: 'pc',
          clockSkewSec,
        });
        if (!auth.ok) {
          log('AUTH-FAIL', 'pc', `commands ${auth.code}`);
          return json(res, authStatus(auth.code), { ok: false, error: auth.code, msg: auth.msg });
        }
        db.exec('BEGIN IMMEDIATE');
        try {
          if (!rememberNonce(db, 'pc', auth.nonce, auth.timestamp)) {
            db.exec('ROLLBACK');
            return json(res, 401, { ok: false, error: 'nonce_reused' });
          }
          db.exec('COMMIT');
        } catch (e) {
          db.exec('ROLLBACK');
          throw e;
        }
        const commands = pullCommands(db, { sinceMs: 0, cutoffMs: Date.now() });
        return json(res, 200, { ok: true, commands, serverTime: new Date().toISOString() });
      }

      return json(res, 404, { ok: false, error: 'not_found' });
    } catch (e) {
      log('ERROR', '', e && e.message ? e.message : String(e));
      return json(res, 500, { ok: false, error: 'server_error' });
    }
  });
  server.requestTimeout = 15000;
  server.headersTimeout = 10000;
  server.keepAliveTimeout = 5000;
  if(expireContinuations){
    const cadence=Number.isSafeInteger(continuations?.maintenanceMs)&&continuations.maintenanceMs>0?continuations.maintenanceMs:60_000;
    let maintenance;
    server.on('listening',()=>{
      maintenance=setInterval(()=>{
        try{expireContinuations();}catch{log('CONTINUATION-MAINTENANCE-ERROR');}
      },cadence);
      maintenance.unref();
    });
    server.on('close',()=>clearInterval(maintenance));
  }
  return server;
}

export function relayFromEnv(env = process.env) {
  const dbFile = path.resolve(env.RELAY_DB || './data/relay.sqlite');
  const db = openDb(dbFile);
  const retentionDays = Math.max(1, Number(env.RELAY_RETENTION_DAYS) || 45);
  const clockSkewSec = Math.max(30, Number(env.RELAY_CLOCK_SKEW_SEC) || 300);
  prune(db, retentionDays, clockSkewSec);
  const deviceTokens = parseDeviceTokens(env.RELAY_DEVICE_TOKENS || '');
  const pcToken = String(env.RELAY_PC_TOKEN || '');
  const server = createRelay({
    db,
    deviceTokens,
    pcToken,
    clockSkewSec,
    sharedTasks:taskEndpointEnv(env),
    continuations:continuationEnv(env),
    maxBody: Math.max(1024, Number(env.RELAY_MAX_BODY) || 262144),
    trustProxy: env.RELAY_TRUST_PROXY === '1' || env.RELAY_TRUST_PROXY === 'true',
    log: (...a) => console.log(new Date().toISOString(), ...a),
  });
  return { server, db, port: Number(env.RELAY_PORT) || 8787, host: env.RELAY_HOST || '127.0.0.1', retentionDays, clockSkewSec };
}

function start() {
  const { server, db, port, host, retentionDays, clockSkewSec } = relayFromEnv();
  let shuttingDown = false;
  const shutdown = (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`StudyGuard relay received ${signal}, shutting down gracefully...`);
    server.close(() => {
      db.close();
      process.exit(0);
    });
    setTimeout(() => {
      db.close();
      process.exit(0);
    }, 5000).unref();
  };
  process.once('SIGTERM', () => shutdown('SIGTERM'));
  process.once('SIGINT', () => shutdown('SIGINT'));

  server.listen(port, host, () => {
    console.log(`StudyGuard relay listening on http://${host}:${port}`);
    const timer = setInterval(() => prune(db, retentionDays, clockSkewSec), 24 * 3600 * 1000);
    timer.unref();
  });
  server.on('error', (e) => {
    console.error(`relay 启动失败：${e.message}`);
    process.exit(1);
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  start();
}
