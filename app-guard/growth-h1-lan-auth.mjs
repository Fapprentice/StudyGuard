import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

export function parseDeviceTokens(raw = '') {
  const out = new Map();
  for (const part of String(raw).split(',')) {
    const s = part.trim();
    if (!s) continue;
    const i = s.indexOf(':');
    if (i <= 0) continue;
    out.set(s.slice(0, i), s.slice(i + 1));
  }
  return out;
}

function eq(a, b) {
  const x = createHash('sha256').update(String(a)).digest();
  const y = createHash('sha256').update(String(b)).digest();
  return timingSafeEqual(x, y);
}

function sha256Hex(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

export function expectedSignature({ token, timestamp, nonce, deviceId, body }) {
  const bodyHash = sha256Hex(body || Buffer.alloc(0));
  return createHmac('sha256', token)
    .update(`${timestamp}\n${nonce}\n${deviceId}\n${bodyHash}`)
    .digest('hex');
}

// 校验 Bearer + 时间戳 + nonce 头 + HMAC。nonce 是否重复由调用方用数据库判断。
export function verifySignedRequest({ req, body, token, deviceId, clockSkewSec = 300 }) {
  if (!token) return { ok: false, code: 'unauthorized', msg: '设备或 PC token 未配置' };
  const auth = String(req.headers.authorization || '');
  const gotToken = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
  if (!eq(gotToken, token)) return { ok: false, code: 'unauthorized', msg: 'token 不匹配' };

  const timestamp = String(req.headers['x-timestamp'] || '');
  const nonce = String(req.headers['x-nonce'] || '');
  const signature = String(req.headers['x-signature'] || '');
  if (!timestamp || !nonce || !signature || !deviceId) {
    return { ok: false, code: 'bad_request', msg: '缺少签名头或设备标识' };
  }
  const ts = Number(timestamp);
  if (!Number.isFinite(ts) || Math.abs(Date.now() / 1000 - ts) > clockSkewSec) {
    return { ok: false, code: 'clock_skew', msg: '请求时间偏差过大' };
  }
  const want = expectedSignature({ token, timestamp, nonce, deviceId, body });
  if (!eq(signature, want)) return { ok: false, code: 'bad_signature', msg: '签名不匹配' };

  return { ok: true, timestamp: ts, nonce };
}
export function rememberNonce(db, deviceId, nonce, seenAt) {
  const r = db.prepare(
    'INSERT OR IGNORE INTO nonces (device_id, nonce, seen_at) VALUES (?, ?, ?)'
  ).run(deviceId, nonce, seenAt);
  return Number(r.changes) > 0;
}