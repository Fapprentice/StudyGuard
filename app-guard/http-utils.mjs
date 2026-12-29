import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';

let atomicSeq = 0;

export function writeFileAtomicUtf8(filePath, content) {
  mkdirSync(path.dirname(filePath), { recursive: true });
  atomicSeq += 1;
  const tmp = `${filePath}.${process.pid}.${Date.now()}.${atomicSeq}.tmp`;
  writeFileSync(tmp, content, 'utf8');
  renameSync(tmp, filePath);
}

export function isAllowedLoopbackHost(rawHost, port) {
  const host = String(rawHost || '').trim().toLowerCase();
  if (!host) return false;
  if (host === `127.0.0.1:${port}` || host === `localhost:${port}` || host === `[::1]:${port}`) {
    return true;
  }
  return Number(port) === 80 && (host === '127.0.0.1' || host === 'localhost' || host === '[::1]');
}

export function sendJson(res, status, obj, cors = {}) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
  res.end(JSON.stringify(obj));
  return true;
}

export function readJsonBody(req, maxBytes = 512 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let totalBytes = 0;
    let settled = false;
    const finishOk = (val) => {
      if (settled) return;
      settled = true;
      resolve(val);
    };
    const finishErr = (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    };
    req.on('data', (chunk) => {
      if (settled) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8');
      totalBytes += buf.length;
      if (totalBytes > maxBytes) {
        const err = new Error(`request body exceeds ${maxBytes} bytes`);
        err.statusCode = 413;
        err.code = 'PAYLOAD_TOO_LARGE';
        finishErr(err);
        if (typeof req.destroy === 'function') req.destroy();
        return;
      }
      chunks.push(buf);
    });
    req.on('end', () => {
      if (settled) return;
      const trimmed = Buffer.concat(chunks, totalBytes).toString('utf8').trim();
      if (!trimmed) return finishOk({});
      try {
        finishOk(JSON.parse(trimmed));
      } catch (parseErr) {
        const err = new SyntaxError(`invalid JSON body: ${parseErr.message}`);
        err.statusCode = 400;
        err.code = 'INVALID_JSON';
        finishErr(err);
      }
    });
    req.on('error', (readErr) => {
      const err = new Error(`request body read failed: ${(readErr && readErr.message) || String(readErr)}`);
      err.statusCode = 400;
      err.code = 'REQUEST_READ_ERROR';
      finishErr(err);
    });
    req.on('aborted', () => {
      const err = new Error('request aborted before body completed');
      err.statusCode = 400;
      err.code = 'REQUEST_ABORTED';
      finishErr(err);
    });
  });
}
