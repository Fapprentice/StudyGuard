// StudyGuard 3.0 本机凭据加密存储（Windows DPAPI 包装主密钥 + AES-256-GCM 透明加解密）
// - 首次启动生成 32 字节随机主密钥，通过 Windows DPAPI (CurrentUser) 加密写入 .master.dpapi
// - 运行期主密钥常驻内存，加解密纯 Node crypto 毫秒级完成，零子进程开销
// - 自动兼容旧版明文凭据（读取明文无缝迁移，下次写入自动密文落盘）
// - 非 Windows 或无 DPAPI 环境下回退到机器绑定密钥，保证单元测试与跨平台不崩溃

import { execFileSync } from 'node:child_process';
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const PREFIX = 'enc:v1:';

function dpapiProtectWin32(rawBuf) {
  const b64 = rawBuf.toString('base64');
  const script = [
    'Add-Type -AssemblyName System.Security;',
    `$b = [Convert]::FromBase64String('${b64}');`,
    '$p = [System.Security.Cryptography.ProtectedData]::Protect($b, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser);',
    '[Convert]::ToBase64String($p)',
  ].join(' ');
  const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8',
    timeout: 15000,
    windowsHide: true,
  }).trim();
  if (!out) throw new Error('DPAPI protect returned empty');
  return out;
}

function dpapiUnprotectWin32(protectedB64) {
  const clean = String(protectedB64 || '').replace(/[^A-Za-z0-9+/=]/g, '');
  if (!clean) throw new Error('Invalid DPAPI payload');
  const script = [
    'Add-Type -AssemblyName System.Security;',
    `$p = [Convert]::FromBase64String('${clean}');`,
    '$b = [System.Security.Cryptography.ProtectedData]::Unprotect($p, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser);',
    '[Convert]::ToBase64String($b)',
  ].join(' ');
  const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8',
    timeout: 15000,
    windowsHide: true,
  }).trim();
  const buf = Buffer.from(out, 'base64');
  if (buf.length !== 32) throw new Error('Invalid unwrapped master key length');
  return buf;
}

function fallbackMachineKey(dataDir) {
  return createHash('sha256')
    .update(`studyguard-v3:${os.hostname()}:${os.userInfo().username}:${path.resolve(dataDir)}`)
    .digest();
}

export function createSecretStore({ dataDir, useDpapi = process.platform === 'win32' } = {}) {
  const keyFile = path.join(dataDir, '.master.dpapi');
  let masterKey = null;
  let mode = 'fallback';

  function loadOrInitMasterKey() {
    if (masterKey) return masterKey;
    if (useDpapi && process.platform === 'win32') {
      try {
        if (existsSync(keyFile)) {
          const wrapped = readFileSync(keyFile, 'utf8').trim();
          masterKey = dpapiUnprotectWin32(wrapped);
          mode = 'dpapi';
          return masterKey;
        }
        const fresh = randomBytes(32);
        const wrapped = dpapiProtectWin32(fresh);
        mkdirSync(dataDir, { recursive: true });
        const tmp = `${keyFile}.tmp.${process.pid}`;
        writeFileSync(tmp, wrapped, 'utf8');
        renameSync(tmp, keyFile);
        masterKey = fresh;
        mode = 'dpapi';
        return masterKey;
      } catch (error) {
        throw new Error(`DPAPI secret storage unavailable: ${error.message}`);
      }
    }
    masterKey = fallbackMachineKey(dataDir);
    mode = 'fallback';
    return masterKey;
  }

  function encryptString(plain) {
    const text = String(plain ?? '');
    if (!text) return '';
    if (text.startsWith(PREFIX)) return text;
    const key = loadOrInitMasterKey();
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    const enc = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return PREFIX + Buffer.concat([iv, tag, enc]).toString('base64');
  }

  function decryptString(value) {
    const text = String(value ?? '');
    if (!text) return '';
    if (!text.startsWith(PREFIX)) return text; // 自动兼容旧版明文
    const raw = Buffer.from(text.slice(PREFIX.length), 'base64');
    if (raw.length < 28) throw new Error('Invalid enc:v1: ciphertext: too short');
    try {
      const key = loadOrInitMasterKey();
      const iv = raw.subarray(0, 12);
      const tag = raw.subarray(12, 28);
      const enc = raw.subarray(28);
      const decipher = createDecipheriv('aes-256-gcm', key, iv);
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(enc), decipher.final()]).toString('utf8');
    } catch (error) {
      throw new Error(`Failed to decrypt enc:v1: value: ${error.message}`, { cause: error });
    }
  }

  function protectFields(obj, fields = []) {
    if (!obj || typeof obj !== 'object') return obj;
    const out = { ...obj };
    for (const f of fields) {
      if (typeof out[f] === 'string' && out[f]) out[f] = encryptString(out[f]);
    }
    return out;
  }

  function unprotectFields(obj, fields = []) {
    if (!obj || typeof obj !== 'object') return obj;
    const out = { ...obj };
    for (const f of fields) {
      if (typeof out[f] === 'string' && out[f]) out[f] = decryptString(out[f]);
    }
    return out;
  }

  function getMode() {
    loadOrInitMasterKey();
    return mode;
  }

  return {
    encryptString,
    decryptString,
    protectFields,
    unprotectFields,
    getMode,
  };
}

export function isRawSecretKey(v) {
  const s = String(v || '').trim();
  return !!(s && !s.startsWith(PREFIX) && !/^\$\{[A-Z0-9_]+\}$/.test(s));
}

export function secretKeyHolders(obj) {
  if (!obj || typeof obj !== 'object') return [];
  const holders = [obj.brain, obj.system && obj.system.brain, obj.cloud, obj.page && obj.page.t2];
  if (obj.page && obj.page.t2 && Array.isArray(obj.page.t2.backups)) {
    for (const b of obj.page.t2.backups) holders.push(b);
  }
  return holders.filter((h) => h && typeof h === 'object');
}

export function unprotectConfigSecrets(obj, secretStore) {
  if (!obj || typeof obj !== 'object') return false;
  let hadPlain = false;
  for (const holder of secretKeyHolders(obj)) {
    if (typeof holder.apiKey === 'string' && holder.apiKey) {
      if (isRawSecretKey(holder.apiKey)) hadPlain = true;
      else if (holder.apiKey.startsWith(PREFIX)) holder.apiKey = secretStore.decryptString(holder.apiKey);
    }
  }
  return hadPlain;
}

export function protectConfigJsonText(jsonText, secretStore) {
  const obj = JSON.parse(jsonText);
  for (const holder of secretKeyHolders(obj)) {
    if (isRawSecretKey(holder.apiKey)) {
      holder.apiKey = secretStore.encryptString(holder.apiKey);
    }
  }
  return JSON.stringify(obj, null, 2);
}
