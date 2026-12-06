// StudyGuard 3.1 一键备份/恢复与脱敏诊断包引擎（零外部依赖）
// - 备份：收集白名单数据文件，支持可选口令加密（PBKDF2-SHA256 + AES-256-GCM）与 SHA-256 校验
// - 恢复：白名单防路径穿越，恢复前自动留存 pre-restore 快照，原子写入
// - 诊断包：自动脱敏 Token / API Key / 凭据 / Windows 用户名路径，安全用于反馈排障

import {
  createCipheriv,
  createDecipheriv,
  createHash,
  pbkdf2Sync,
  randomBytes,
} from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const BACKUP_WHITELIST = [
  'profile.json',
  'quests.json',
  'monthly.json',
  'ledger-events.jsonl',
  'quota-audit.jsonl',
  'system.json',
  'study.json',
  'tasks.json',
  'validtime.json',
  'config.json',
  'pageoverride.json',
  'devices.json',
  'obsidian-bridge.json',
  'evolution-state.json',
  'evolution-log.jsonl',
  'learning-path.json',
  'ai-autopilot.json',
];

const SECRET_KEY_RE = /(token|secret|apikey|api_key|password|passphrase|cookie|ssecurity|bindkey|authorization)/i;

function atomicWriteUtf8(filePath, content) {
  mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp.${process.pid}.${Date.now()}`;
  writeFileSync(tmp, content, 'utf8');
  renameSync(tmp, filePath);
}

function sha256Hex(text) {
  return createHash('sha256').update(String(text || ''), 'utf8').digest('hex');
}

export function sanitizeValue(val, depth = 0) {
  if (depth > 8) return '[truncated]';
  if (val === null || val === undefined) return val;
  if (typeof val === 'string') {
    // 隐藏 Windows/macOS 用户名路径
    return val
      .replace(/([A-Za-z]:\\Users\\)[^\\/\s]+/g, '$1<USER>')
      .replace(/(\/Users\/|\/home\/)[^/\s]+/g, '$1<USER>')
      .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer <REDACTED>')
      .replace(/sk-[A-Za-z0-9_-]{12,}/g, 'sk-<REDACTED>');
  }
  if (Array.isArray(val)) return val.map((x) => sanitizeValue(x, depth + 1));
  if (typeof val === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(val)) {
      if (SECRET_KEY_RE.test(k) && v) {
        out[k] = '<REDACTED>';
      } else {
        out[k] = sanitizeValue(v, depth + 1);
      }
    }
    return out;
  }
  return val;
}

function sanitizeConfigForBackup(rawText) {
  try {
    const obj = JSON.parse(rawText);
    return JSON.stringify(sanitizeValue(obj), null, 2);
  } catch {
    throw new Error('config.json 无法解析，拒绝生成标记为脱敏的备份');
  }
}

export function exportBackupArchive({
  dataDir,
  passphrase = '',
  includeSecrets = false,
  appVersion = '4.0.0',
} = {}) {
  if (!dataDir) throw new Error('dataDir 不能为空');
  const files = {};
  let totalBytes = 0;

  for (const rel of BACKUP_WHITELIST) {
    const abs = path.join(dataDir, rel);
    if (!existsSync(abs)) continue;
    let raw = readFileSync(abs, 'utf8');
    if (!includeSecrets && rel === 'config.json') {
      raw = sanitizeConfigForBackup(raw);
    }
    files[rel] = raw;
    totalBytes += Buffer.byteLength(raw, 'utf8');
  }

  const payload = {
    schema: 'studyguard-backup-v1',
    appVersion,
    exportedAt: new Date().toISOString(),
    sanitized: !includeSecrets,
    fileCount: Object.keys(files).length,
    totalBytes,
    files,
  };
  const plainJson = JSON.stringify(payload);
  const checksum = sha256Hex(plainJson);

  const pass = String(passphrase || '').trim();
  if (pass) {
    const salt = randomBytes(16);
    const iv = randomBytes(12);
    const key = pbkdf2Sync(pass, salt, 120000, 32, 'sha256');
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    const enc = Buffer.concat([cipher.update(plainJson, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return {
      ok: true,
      encrypted: true,
      filename: `studyguard-backup-${new Date().toISOString().slice(0, 10)}.enc.json`,
      archive: {
        schema: 'studyguard-backup-v1',
        encrypted: true,
        kdf: 'pbkdf2-sha256-120000',
        alg: 'aes-256-gcm',
        salt: salt.toString('base64'),
        iv: iv.toString('base64'),
        tag: tag.toString('base64'),
        ciphertext: enc.toString('base64'),
        checksum,
        exportedAt: payload.exportedAt,
        fileCount: payload.fileCount,
      },
    };
  }

  return {
    ok: true,
    encrypted: false,
    filename: `studyguard-backup-${new Date().toISOString().slice(0, 10)}.json`,
    archive: {
      ...payload,
      encrypted: false,
      checksum,
    },
  };
}

export function restoreBackupArchive({
  dataDir,
  archive,
  passphrase = '',
} = {}) {
  if (!dataDir) return { ok: false, error: 'dataDir 不能为空' };
  if (!archive || typeof archive !== 'object') return { ok: false, error: '备份文件内容无效' };
  if (archive.schema !== 'studyguard-backup-v1') return { ok: false, error: '不支持的备份格式版本' };

  let payload = null;
  if (archive.encrypted) {
    const pass = String(passphrase || '').trim();
    if (!pass) return { ok: false, error: '该备份已加密，请输入恢复口令' };
    try {
      const salt = Buffer.from(String(archive.salt || ''), 'base64');
      const iv = Buffer.from(String(archive.iv || ''), 'base64');
      const tag = Buffer.from(String(archive.tag || ''), 'base64');
      const ciphertext = Buffer.from(String(archive.ciphertext || ''), 'base64');
      const key = pbkdf2Sync(pass, salt, 120000, 32, 'sha256');
      const decipher = createDecipheriv('aes-256-gcm', key, iv);
      decipher.setAuthTag(tag);
      const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
      if (archive.checksum && sha256Hex(plain) !== archive.checksum) {
        return { ok: false, error: '备份校验和不匹配，文件可能已损坏' };
      }
      payload = JSON.parse(plain);
    } catch {
      return { ok: false, error: '口令错误或密文已损坏，无法解密备份' };
    }
  } else {
    const { encrypted, checksum, ...rest } = archive;
    const plain = JSON.stringify(rest);
    if (checksum && sha256Hex(plain) !== checksum) {
      return { ok: false, error: '备份校验和不匹配，文件可能已被篡改' };
    }
    payload = rest;
  }

  if (!payload || !payload.files || typeof payload.files !== 'object') {
    return { ok: false, error: '备份缺少 files 数据段' };
  }

  // 恢复前留存一份本地防误删快照
  const snapshotDir = path.join(dataDir, 'backups', `pre-restore-${Date.now()}`);
  try {
    const pre = exportBackupArchive({ dataDir, includeSecrets: false });
    if (pre.ok) {
      atomicWriteUtf8(path.join(snapshotDir, 'snapshot.json'), JSON.stringify(pre.archive, null, 2));
    }
  } catch (error) {
    return { ok: false, error: `无法创建恢复前快照：${error.message || String(error)}` };
  }

  const allowed = new Set(BACKUP_WHITELIST);
  const restored = [];
  const skipped = [];

  for (const [name, content] of Object.entries(payload.files)) {
    if (!allowed.has(name) || name.includes('..') || name.includes('/') || name.includes('\\')) {
      skipped.push(name);
      continue;
    }
    if (typeof content !== 'string') {
      skipped.push(name);
      continue;
    }
    atomicWriteUtf8(path.join(dataDir, name), content);
    restored.push(name);
  }

  return {
    ok: true,
    restored,
    skipped,
    preRestoreDir: snapshotDir,
    exportedAt: payload.exportedAt || '',
  };
}

export function buildDiagnosticBundle({
  appVersion = '3.1.0',
  healthSnapshot = null,
  quotaSummary = null,
  mobileStatus = null,
  watchStatus = null,
  mijiaStatus = null,
  obsidianStatus = null,
  sensorMesh = null,
  secretStoreMode = 'unknown',
  profile = null,
} = {}) {
  const raw = {
    schema: 'studyguard-diagnostics-v1',
    generatedAt: new Date().toISOString(),
    appVersion,
    runtime: {
      node: process.version,
      platform: process.platform,
      arch: process.arch,
      osRelease: os.release(),
      uptimeSec: Math.round(process.uptime()),
      secretStoreMode,
    },
    profileSummary: profile ? {
      onboarded: !!profile.onboarded,
      templateId: profile.templateId || '',
      constraintLevel: profile.rules && profile.rules.constraintLevel,
      personaStyle: profile.persona && profile.persona.style,
      attributeCount: Array.isArray(profile.attributes) ? profile.attributes.length : 0,
    } : null,
    health: healthSnapshot,
    quota: quotaSummary ? {
      remainMin: quotaSummary.remainMin,
      baseMin: quotaSummary.baseMin,
      earnedMin: quotaSummary.earnedMin,
      usedMin: quotaSummary.usedMin,
      paused: !!quotaSummary.paused,
      epoch: quotaSummary.epoch,
    } : null,
    mobile: mobileStatus,
    watch: watchStatus,
    mijia: mijiaStatus,
    obsidian: obsidianStatus,
    sensorMesh: sensorMesh ? {
      online: sensorMesh.online,
      total: sensorMesh.total,
      devices: Array.isArray(sensorMesh.devices)
        ? sensorMesh.devices.map((d) => ({
            deviceId: d.deviceId,
            deviceType: d.deviceType,
            online: d.online,
            capabilities: d.capabilities,
            lastSeenAt: d.lastSeenAt,
          }))
        : [],
    } : null,
  };
  return sanitizeValue(raw);
}
