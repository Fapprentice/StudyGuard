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
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { resolveT2 } from './pagebrain.mjs';

export const BACKUP_WHITELIST = [
  'profile.json',
  'quests.json',
  'monthly.json',
  'ledger-events.jsonl',
  'quota-audit.jsonl',
  'system.json',
  'study.json',
  'tasks.json',
  'task-plan.json',
  'task-dispatch.json',
  'validtime.json',
  'config.json',
  'pageoverride.json',
  'devices.json',
  'obsidian-bridge.json',
  'evolution-state.json',
  'evolution-log.jsonl',
  'learning-path.json',
  'ai-autopilot.json',
  'proactive-state.json',
  'strength-frontier.json',
  'memory-store.json',
  'projects.json',
  'strength-profile.json',
  'companion-chat.json',
  'eval-metrics.json',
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

function isRedactedPlaceholder(str) {
  return str === '<REDACTED>' || str === 'Bearer <REDACTED>' || str === 'sk-<REDACTED>' || /<REDACTED>|<USER>/.test(str);
}

function normalizeEndpointStr(raw) {
  return typeof raw === 'string' ? raw.trim().replace(/\/+$/, '').toLowerCase() : '';
}

function isModelConfigLike(obj) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return false;
  return Boolean(obj.provider || obj.protocol || obj.kind || obj.baseUrl || Array.isArray(obj.baseUrls) || obj.model);
}

function endpointIdentity(obj, peerLooksLikeModel = false) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
  const provider = normalizeEndpointStr(obj.provider);
  const urls = new Set();
  const baseUrl = normalizeEndpointStr(obj.baseUrl);
  const url = normalizeEndpointStr(obj.url);
  const host = normalizeEndpointStr(obj.host);
  if (baseUrl) urls.add(baseUrl);
  if (url) urls.add(url);
  if (host) urls.add(host);
  if (Array.isArray(obj.baseUrls)) {
    for (const item of obj.baseUrls) {
      const norm = normalizeEndpointStr(item);
      if (norm) urls.add(norm);
    }
  }
  if (isModelConfigLike(obj) || peerLooksLikeModel) {
    const resolved = resolveT2({ t2: obj });
    for (const b of resolved.bases || []) {
      const norm = normalizeEndpointStr(b);
      if (norm) urls.add(norm);
    }
  }
  if (!provider && urls.size === 0) return null;
  return { provider, urls };
}

function endpointsConflict(incObj, extObj) {
  const peerModel = isModelConfigLike(incObj) || isModelConfigLike(extObj);
  const a = endpointIdentity(incObj, peerModel);
  const b = endpointIdentity(extObj, peerModel);
  if (!a || !b) return false;
  if (a.provider && b.provider && a.provider !== b.provider) return true;
  for (const targetUrl of a.urls) {
    if (!b.urls.has(targetUrl)) return true;
  }
  return false;
}

function containsSecretValue(val, depth = 0) {
  if (depth > 8 || !val || typeof val !== 'object') return false;
  if (Array.isArray(val)) return val.some((item) => containsSecretValue(item, depth + 1));
  for (const [k, v] of Object.entries(val)) {
    if (SECRET_KEY_RE.test(k) && typeof v === 'string' && v.length > 0 && !isRedactedPlaceholder(v)) {
      return true;
    }
    if (v && typeof v === 'object' && containsSecretValue(v, depth + 1)) {
      return true;
    }
  }
  return false;
}

function restoreSanitizedSecrets(incoming, existing, stats = { preservedCount: 0, unboundCount: 0 }, depth = 0) {
  if (depth > 8 || incoming === null || incoming === undefined) return incoming;
  if (typeof incoming === 'string') {
    if (isRedactedPlaceholder(incoming)) {
      if (typeof existing === 'string' && existing.length > 0 && !isRedactedPlaceholder(existing)) {
        stats.preservedCount += 1;
        return existing;
      }
      if (incoming === '<REDACTED>' || incoming === 'Bearer <REDACTED>' || incoming === 'sk-<REDACTED>') return '';
    }
    return incoming;
  }
  if (Array.isArray(incoming)) {
    return incoming.map((item, idx) => restoreSanitizedSecrets(item, Array.isArray(existing) ? existing[idx] : undefined, stats, depth + 1));
  }
  if (typeof incoming === 'object') {
    const out = {};
    const existingObj = existing && typeof existing === 'object' && !Array.isArray(existing) ? existing : null;
    const endpointChanged = existingObj ? endpointsConflict(incoming, existingObj) : false;
    for (const [k, v] of Object.entries(incoming)) {
      const prevVal = existingObj ? existingObj[k] : undefined;
      if (SECRET_KEY_RE.test(k)) {
        const hasPrev = typeof prevVal === 'string' && prevVal.length > 0 && !isRedactedPlaceholder(prevVal);
        const incomingEmptyOrRedacted = v === '' || v === null || v === undefined || (typeof v === 'string' && isRedactedPlaceholder(v));
        if (incomingEmptyOrRedacted) {
          if (hasPrev && !endpointChanged) {
            out[k] = prevVal;
            stats.preservedCount += 1;
          } else {
            out[k] = '';
            if (hasPrev && endpointChanged) stats.unboundCount += 1;
          }
        } else {
          out[k] = restoreSanitizedSecrets(v, endpointChanged ? undefined : prevVal, stats, depth + 1);
        }
      } else {
        out[k] = restoreSanitizedSecrets(v, endpointChanged ? undefined : prevVal, stats, depth + 1);
      }
    }
    if (existingObj && !endpointChanged) {
      for (const [k, prevVal] of Object.entries(existingObj)) {
        if (k in out) continue;
        if (SECRET_KEY_RE.test(k) && typeof prevVal === 'string' && prevVal.length > 0 && !isRedactedPlaceholder(prevVal)) {
          out[k] = prevVal;
          stats.preservedCount += 1;
        } else if (prevVal && typeof prevVal === 'object' && !Array.isArray(prevVal) && containsSecretValue(prevVal, depth + 1)) {
          out[k] = structuredClone(prevVal);
          stats.preservedCount += 1;
        }
      }
    }
    return out;
  }
  return incoming;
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
  dataDir, behavior,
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

  if (behavior) {
    files['behavior-v1.json'] = JSON.stringify(behavior.snapshot());
    totalBytes += Buffer.byteLength(files['behavior-v1.json']);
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
  dataDir, behavior,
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

  const allowed = new Set(BACKUP_WHITELIST);
  const prepared = [];
  const behaviorFile = 'behavior-v1.json';
  if (Object.hasOwn(payload.files, behaviorFile) && !behavior) return { ok: false, error: '行为档案服务不可用' };
  let snapshot;
  const skipped = [];
  let secretsPreserved = false;
  let secretsUnbound = 0;

  for (const [name, content] of Object.entries(payload.files)) {
    if (name === behaviorFile) {
      snapshot = JSON.parse(content);
      continue;
    }
    if (!allowed.has(name) || name.includes('..') || name.includes('/') || name.includes('\\')) {
      skipped.push(name);
      continue;
    }
    if (typeof content !== 'string') {
      skipped.push(name);
      continue;
    }
    let finalContent = content;
    if (name.endsWith('.json')) {
      let parsed;
      try {
        parsed = JSON.parse(content);
      } catch {
        return { ok: false, error: `备份中的 ${name} 不是合法 JSON，已中止恢复` };
      }
      if (name === 'config.json') {
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          return { ok: false, error: '备份中的 config.json 必须是 JSON 对象，已中止恢复' };
        }
        if (payload.sanitized !== false || /<REDACTED>|<USER>/.test(content)) {
          const existingPath = path.join(dataDir, 'config.json');
          let existingObj = null;
          if (existsSync(existingPath)) {
            try {
              existingObj = JSON.parse(readFileSync(existingPath, 'utf8'));
            } catch {
              return { ok: false, error: '当前 config.json 无法解析，无法安全保留本机凭据，已中止恢复' };
            }
          }
          const stats = { preservedCount: 0, unboundCount: 0 };
          const merged = restoreSanitizedSecrets(parsed, existingObj, stats);
          finalContent = JSON.stringify(merged, null, 2);
          secretsPreserved = stats.preservedCount > 0;
          secretsUnbound = stats.unboundCount;
        }
      }
    }
    prepared.push([name, finalContent]);
  }

  // 恢复前留存一份本地完整防误删快照（含本机凭据，仅存本机 backups 目录）
  const backupsRoot = path.join(dataDir, 'backups');
  const snapshotDir = path.join(backupsRoot, `pre-restore-${Date.now()}`);
  try {
    const pre = exportBackupArchive({ dataDir, behavior, includeSecrets: true });
    if (pre.ok) {
      atomicWriteUtf8(path.join(snapshotDir, 'snapshot.json'), JSON.stringify(pre.archive, null, 2));
    }
  } catch (error) {
    return { ok: false, error: `无法创建恢复前快照：${error.message || String(error)}` };
  }

  // 独立清理旧自动快照：损坏的历史快照保留并记录警告，不阻断当前正常恢复
  const pruneWarnings = [];
  try {
    const autoSnapDirs = readdirSync(backupsRoot)
      .filter((name) => /^pre-restore-\d{13}$/.test(name))
      .sort();
    for (const oldDir of autoSnapDirs.slice(0, Math.max(0, autoSnapDirs.length - 5))) {
      const dirPath = path.join(backupsRoot, oldDir);
      try {
        const entries = readdirSync(dirPath);
        if (entries.length !== 1 || entries[0] !== 'snapshot.json') continue;
        const snapRaw = JSON.parse(readFileSync(path.join(dirPath, 'snapshot.json'), 'utf8'));
        if (snapRaw && snapRaw.schema === 'studyguard-backup-v1') {
          rmSync(dirPath, { recursive: true, force: true });
        }
      } catch (pruneErr) {
        pruneWarnings.push(`${oldDir}: ${pruneErr.message || String(pruneErr)}`);
      }
    }
  } catch (listErr) {
    pruneWarnings.push(`backups: ${listErr.message || String(listErr)}`);
  }

  const restored = [];
  function writeFiles() {
    for (const [name, finalContent] of prepared) {
      atomicWriteUtf8(path.join(dataDir, name), finalContent);
      restored.push(name);
    }
  }
  if (snapshot !== undefined) {
    behavior.restore(snapshot, writeFiles);
    restored.push(behaviorFile);
  } else writeFiles();

  return {
    ok: true,
    restored,
    skipped,
    secretsPreserved,
    secretsUnbound,
    pruneWarnings,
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
