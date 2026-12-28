// StudyGuard 3.0 通用即插即用设备感知总线（Universal Multi-Device Sensor Mesh）
//
// 设计原则：
//   1. 零配置自动接入：任何新设备（iPad / 智能戒指 / 毫米波在座雷达 / 护眼台灯 / Home Assistant / 第二台电脑）
//      只需向 POST /api/devices/ingest 推送标准化信号，即自动完成注册、能力发现与心跳维护。
//   2. 置信度加权多源融合（Confidence-Weighted Sensor Fusion）：
//      对在座/离座、睡眠/体征、环境光/坐姿、跨端专注与娱乐进行多源仲裁，单点传感器故障自动平滑降级。
//   3. 严格鲁棒性：所有数值做物理边界钳位、TTL 自动过期防僵尸数据、设备数量上限防内存膨胀、绝不抛未捕获异常。

import { readFileSync, writeFileSync, renameSync, mkdirSync } from 'node:fs';
import { createDecipheriv } from 'node:crypto';
import path from 'node:path';

// 纯本地 Xiaomi MiBeacon (0xFE95) 广播包解析器（支持明文与 AES-128-CCM 加密包，零云端）
export function decodeMiBeacon(macHex = '', serviceDataHex = '', bindKeyHex = '') {
  try {
    let hex = String(serviceDataHex || '').replace(/[^0-9a-fA-F]/g, '');
    if (hex.length < 10) return null;
    // 若包含前导 95FE（Service UUID 小端），先剥离
    if (hex.toLowerCase().startsWith('95fe')) hex = hex.slice(4);
    const buf = Buffer.from(hex, 'hex');
    if (buf.length < 5) return null;

    const frameCtrl = buf.readUInt16LE(0);
    const isEncrypted = !!(frameCtrl & 0x0008);
    const hasMac = !!(frameCtrl & 0x0010);
    const hasCap = !!(frameCtrl & 0x0020);
    const hasObject = !!(frameCtrl & 0x0040);
    const version = (frameCtrl >> 12) & 0x0f;
    const productId = buf.readUInt16LE(2);
    const frameCnt = buf[4];

    let offset = 5;
    let macBytes = null;
    if (hasMac && buf.length >= offset + 6) {
      macBytes = buf.subarray(offset, offset + 6); // little-endian in packet
      offset += 6;
    } else if (macHex) {
      const cleanMac = String(macHex).replace(/[^0-9a-fA-F]/g, '');
      if (cleanMac.length === 12) {
        macBytes = Buffer.from(cleanMac, 'hex').reverse();
      }
    }
    if (hasCap && buf.length >= offset + 1) {
      const cap = buf[offset++];
      if ((cap & 0x20) && buf.length >= offset + 1) offset += 1;
    }
    if (!hasObject || offset >= buf.length) {
      return { productId, version, encrypted: isEncrypted, signals: {} };
    }

    let objBuf = buf.subarray(offset);
    if (isEncrypted) {
      const cleanKey = String(bindKeyHex || '').replace(/[^0-9a-fA-F]/g, '');
      if (cleanKey.length !== 32 || !macBytes || objBuf.length < 8) {
        return { productId, version, encrypted: true, needsBindKey: true, signals: {} };
      }
      // MiBeacon v4/v5 AES-128-CCM: nonce = mac(6 LE) + productId(2 LE) + frameCnt(1) + extCnt(3 LE), tag = last 4 bytes, aad = 0x11
      const cipherLen = objBuf.length - 7;
      if (cipherLen <= 0) return { productId, version, encrypted: true, signals: {} };
      const cipherText = objBuf.subarray(0, cipherLen);
      const extCnt = objBuf.subarray(cipherLen, cipherLen + 3);
      const authTag = objBuf.subarray(cipherLen + 3, cipherLen + 7);
      const nonce = Buffer.concat([macBytes, buf.subarray(2, 5), extCnt]);
      const decipher = createDecipheriv('aes-128-ccm', Buffer.from(cleanKey, 'hex'), nonce, { authTagLength: 4 });
      decipher.setAAD(Buffer.from([0x11]), { plaintextLength: cipherText.length });
      decipher.setAuthTag(authTag);
      objBuf = Buffer.concat([decipher.update(cipherText), decipher.final()]);
    }

    // 解析 MIoT / MiBeacon TLV 对象（领普 ES3BB：0x1017/0x4A01 人体存在，0x1007/0x4A08 光照度）
    const signals = {};
    let pos = 0;
    while (pos + 3 <= objBuf.length) {
      const objId = objBuf.readUInt16LE(pos);
      const len = objBuf[pos + 2];
      pos += 3;
      if (pos + len > objBuf.length) break;
      const val = objBuf.subarray(pos, pos + len);
      pos += len;

      if (objId === 0x1017 || objId === 0x000F || objId === 0x4A01) {
        const v = len >= 4 ? val.readUInt32LE(0) : (len >= 1 ? val[0] : 0);
        // 0x1017 = no-one seconds (0 means someone present, >0 means away seconds)
        if (objId === 0x1017) {
          signals.present = v === 0;
          signals.awaySec = v;
        } else {
          signals.present = v >= 1;
          if (signals.present) signals.awaySec = 0;
        }
      } else if (objId === 0x1007 || objId === 0x4A08) {
        const lux = len >= 3 ? (val[0] | (val[1] << 8) | (val[2] << 16)) : (len >= 2 ? val.readUInt16LE(0) : val[0]);
        signals.ambientLuma = Math.max(0, Math.min(255, Math.round(Math.sqrt(Math.max(0, lux)) * 10)));
      }
    }
    return { productId, version, encrypted: isEncrypted, signals };
  } catch {
    return null;
  }
}

const MAX_DEVICES = 64;

export const DEVICE_SIGNAL_SCHEMA = {
  schemaVersion: 'studyguard-sensor-mesh-v1',
  endpoint: 'POST /api/devices/ingest',
  auth: 'Localhost Origin OR Authorization: Bearer <agent.json token>',
  fields: {
    deviceId: 'string (required, unique ID, max 64 chars)',
    deviceName: 'string (optional display name)',
    entertainmentInterval: 'phone only, optional {startMs, endMs}, Unix ms, max 24h, no future time',
    deviceType: 'pc | phone | watch | camera | ring | tablet | radar | lamp | generic',
    capabilities: 'string[] (presence | sleep | vital | activity | environment | focus)',
    confidence: 'number 0.1..1.0 (default 0.85)',
    ttlSec: 'number 15..86400 (default 180)',
    signals: {
      present: 'boolean',
      awaySec: 'number (0..604800)',
      sleepHours: 'number (0.1..24)',
      sleepScore: 'number (0..100)',
      sleepBedMs: 'epoch ms',
      sleepWakeMs: 'epoch ms',
      hr: 'number (25..240)',
      stress: 'number (0..100)',
      ambientLuma: 'number (0..255)',
      postureHint: 'normal | too_close | dark_room | slouch',
      entertainSec: 'number (0..86400)',
      studySec: 'number (0..86400)',
    },
  },
};

function clamp(v, min, max) {
  const n = Number(v);
  if (!Number.isFinite(n)) return null;
  return Math.max(min, Math.min(max, n));
}

function sanitizeSignals(raw = {}) {
  if (!raw || typeof raw !== 'object') return {};
  const out = {};
  if (typeof raw.present === 'boolean') out.present = raw.present;
  const awaySec = clamp(raw.awaySec, 0, 86400 * 7);
  if (awaySec !== null) out.awaySec = Math.round(awaySec);

  const sleepHours = clamp(raw.sleepHours, 0.1, 24);
  if (sleepHours !== null) out.sleepHours = Math.round(sleepHours * 100) / 100;
  const sleepScore = clamp(raw.sleepScore, 0, 100);
  if (sleepScore !== null) out.sleepScore = Math.round(sleepScore);
  const sleepBedMs = clamp(raw.sleepBedMs, 946684800000, 4102444800000);
  if (sleepBedMs !== null) out.sleepBedMs = Math.round(sleepBedMs);
  const sleepWakeMs = clamp(raw.sleepWakeMs, 946684800000, 4102444800000);
  if (sleepWakeMs !== null) out.sleepWakeMs = Math.round(sleepWakeMs);

  const hr = clamp(raw.hr, 25, 240);
  if (hr !== null) out.hr = Math.round(hr);
  const stress = clamp(raw.stress, 0, 100);
  if (stress !== null) out.stress = Math.round(stress);

  const ambientLuma = clamp(raw.ambientLuma, 0, 255);
  if (ambientLuma !== null) out.ambientLuma = Math.round(ambientLuma);
  if (typeof raw.postureHint === 'string' && ['normal', 'too_close', 'dark_room', 'slouch'].includes(raw.postureHint)) {
    out.postureHint = raw.postureHint;
  }

  const entertainSec = clamp(raw.entertainSec, 0, 86400);
  if (entertainSec !== null) out.entertainSec = Math.round(entertainSec);
  const studySec = clamp(raw.studySec, 0, 86400);
  if (studySec !== null) out.studySec = Math.round(studySec);
  return out;
}

export function createSensorBus({ dataDir = '', nowFn = () => Date.now() } = {}) {
  const devices = new Map();
  const storePath = dataDir ? path.join(dataDir, 'devices.json') : '';

  function loadPersisted() {
    if (!storePath) return;
    try {
      const raw = JSON.parse(readFileSync(storePath, 'utf8'));
      const list = Array.isArray(raw && raw.devices) ? raw.devices : [];
      for (const d of list.slice(0, MAX_DEVICES)) {
        if (!d || !d.deviceId) continue;
        devices.set(String(d.deviceId), {
          deviceId: String(d.deviceId).slice(0, 64),
          deviceName: String(d.deviceName || d.deviceId).slice(0, 48),
          deviceType: String(d.deviceType || 'generic').slice(0, 32),
          capabilities: Array.isArray(d.capabilities) ? d.capabilities.slice(0, 12) : [],
          ttlSec: Math.max(15, Math.min(86400, Math.round(Number(d.ttlSec) || 180))),
          confidence: Math.max(0.1, Math.min(1.0, Number(d.confidence) || 0.85)),
          signals: sanitizeSignals(d.signals || {}),
          firstSeenAt: Number(d.firstSeenAt) || 0,
          lastSeenAt: Number(d.lastSeenAt) || 0,
          ingestCount: Math.max(0, Number(d.ingestCount) || 0),
        });
      }
    } catch {
      // 坏盘或首次启动自动优雅恢复为空网格，绝不阻塞启动
    }
  }

  let lastSavedAt = 0;
  function persist(force = false) {
    if (!storePath) return;
    const t = Date.now();
    if (!force && t - lastSavedAt < 5000) return;
    lastSavedAt = t;
    mkdirSync(path.dirname(storePath), { recursive: true });
    const tmp = `${storePath}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify({ version: 1, devices: [...devices.values()] }, null, 2), 'utf8');
    renameSync(tmp, storePath);
  }

  loadPersisted();

  function nowMs() {
    const v = nowFn();
    return v instanceof Date ? v.getTime() : Number(v);
  }

  // 即插即用信号接入：自动注册新设备或更新已有设备心跳与信号
  function ingest(payload = {}) {
    if (!payload || typeof payload !== 'object') {
      return { ok: false, error: 'invalid payload' };
    }
    const deviceId = String(payload.deviceId || '').trim().slice(0, 64);
    if (!deviceId) return { ok: false, error: 'deviceId is required' };

    const ts = nowMs();
    const existing = devices.get(deviceId);
    if (!existing && devices.size >= MAX_DEVICES) {
      // 淘汰最久未活跃的离线设备，保证内存有界
      let oldestId = '';
      let oldestTs = Infinity;
      for (const [id, d] of devices.entries()) {
        if (d.lastSeenAt < oldestTs) { oldestTs = d.lastSeenAt; oldestId = id; }
      }
      if (oldestId) devices.delete(oldestId);
    }

    let rawSignals = { ...(payload.signals || {}) };
    if (payload.serviceDataHex) {
      const dec = decodeMiBeacon(payload.bleMac || '', payload.serviceDataHex, payload.bindKey || '');
      if (dec && dec.signals) rawSignals = { ...dec.signals, ...rawSignals };
    }
    const signals = sanitizeSignals(rawSignals);
    const capabilities = Array.isArray(payload.capabilities)
      ? [...new Set(payload.capabilities.map((c) => String(c || '').trim().slice(0, 32)).filter(Boolean))].slice(0, 12)
      : (existing ? existing.capabilities : Object.keys(signals));
    const ttlSec = Math.max(15, Math.min(86400, Math.round(Number(payload.ttlSec) || (existing ? existing.ttlSec : 180))));
    const confidence = Math.max(0.1, Math.min(1.0, Number(payload.confidence) || (existing ? existing.confidence : 0.85)));

    const rec = {
      deviceId,
      deviceName: String(payload.deviceName || (existing && existing.deviceName) || deviceId).trim().slice(0, 48),
      deviceType: String(payload.deviceType || (existing && existing.deviceType) || 'generic').trim().slice(0, 32),
      capabilities,
      ttlSec,
      confidence,
      signals: { ...(existing ? existing.signals : {}), ...signals },
      firstSeenAt: existing ? existing.firstSeenAt : ts,
      lastSeenAt: ts,
      ingestCount: (existing ? existing.ingestCount : 0) + 1,
    };
    devices.set(deviceId, rec);
    persist(!existing);
    return { ok: true, autoRegistered: !existing, device: snapshotDevice(rec, ts) };
  }

  function snapshotDevice(rec, ts) {
    const ageSec = Math.max(0, Math.round((ts - rec.lastSeenAt) / 1000));
    const status = ageSec <= rec.ttlSec ? 'online' : (ageSec <= rec.ttlSec * 3 ? 'stale' : 'offline');
    return {
      deviceId: rec.deviceId,
      deviceName: rec.deviceName,
      deviceType: rec.deviceType,
      capabilities: rec.capabilities,
      confidence: rec.confidence,
      ttlSec: rec.ttlSec,
      ageSec,
      status,
      ingestCount: rec.ingestCount,
      lastSeenAt: new Date(rec.lastSeenAt).toISOString(),
      signals: rec.signals,
    };
  }

  function listDevices() {
    const ts = nowMs();
    const list = [...devices.values()]
      .map((d) => snapshotDevice(d, ts))
      .sort((a, b) => (a.status === 'online' ? 0 : 1) - (b.status === 'online' ? 0 : 1) || a.ageSec - b.ageSec);
    return {
      total: list.length,
      online: list.filter((d) => d.status === 'online').length,
      devices: list,
    };
  }

  // 多源置信度加权融合：所有在线且未过期的设备自动参与实时现实仲裁
  function fuse() {
    const ts = nowMs();
    const live = [...devices.values()].filter((d) => (ts - d.lastSeenAt) <= d.ttlSec * 1000);

    // 1) 在座与离座融合（任一高置信传感器检测到在座 -> 在座；离座取各在座传感器中最保守最小值，防单点误判）
    const presenceDevs = live.filter((d) => typeof d.signals.present === 'boolean' || d.signals.awaySec != null);
    let present = null;
    let awaySec = 0;
    const presenceSources = [];
    if (presenceDevs.length) {
      present = presenceDevs.some((d) => d.signals.present === true);
      if (present) {
        awaySec = 0;
      } else {
        const aways = presenceDevs
          .map((d) => Number(d.signals.awaySec))
          .filter((n) => Number.isFinite(n) && n >= 0);
        awaySec = aways.length ? Math.min(...aways) : 0;
      }
      for (const d of presenceDevs) presenceSources.push(d.deviceId);
    }

    // 2) 睡眠与体征融合（按 confidence * 新鲜度权重挑选最可信源）
    const pickBest = (pred) => {
      let best = null;
      let bestScore = -1;
      for (const d of live) {
        if (!pred(d.signals)) continue;
        const ageRatio = Math.max(0, 1 - (ts - d.lastSeenAt) / (d.ttlSec * 1000));
        const sc = d.confidence * (0.5 + 0.5 * ageRatio);
        if (sc > bestScore) { bestScore = sc; best = d; }
      }
      return best;
    };

    const sleepDev = pickBest((s) => s.sleepHours != null);
    const vitalDev = pickBest((s) => s.stress != null || s.hr != null);
    const envDev = pickBest((s) => s.ambientLuma != null || s.postureHint != null);

    // 3) 跨设备娱乐与专注聚合（手机 + 平板 + 其他终端）
    let mobileEntertainSec = 0;
    let crossDeviceStudySec = 0;
    for (const d of live) {
      if (d.signals.entertainSec != null && d.deviceType !== 'pc') {
        mobileEntertainSec += d.signals.entertainSec;
      }
      if (d.signals.studySec != null && d.deviceType !== 'pc') {
        crossDeviceStudySec += d.signals.studySec;
      }
    }

    return {
      ts: new Date(ts).toISOString(),
      onlineCount: live.length,
      presence: { present, awaySec, sources: presenceSources },
      sleep: sleepDev ? {
        hours: sleepDev.signals.sleepHours,
        score: sleepDev.signals.sleepScore ?? null,
        bedMs: sleepDev.signals.sleepBedMs ?? null,
        wakeMs: sleepDev.signals.sleepWakeMs ?? null,
        source: sleepDev.deviceId,
        confidence: sleepDev.confidence,
      } : null,
      vitals: vitalDev ? {
        hr: vitalDev.signals.hr ?? null,
        stress: vitalDev.signals.stress ?? null,
        source: vitalDev.deviceId,
      } : null,
      environment: envDev ? {
        ambientLuma: envDev.signals.ambientLuma ?? null,
        postureHint: envDev.signals.postureHint ?? 'normal',
        source: envDev.deviceId,
      } : null,
      mobileEntertainSec,
      crossDeviceStudySec,
    };
  }

  function reload() {
    devices.clear();
    loadPersisted();
    return listDevices();
  }

  function removeDevice(deviceId) {
    const key = String(deviceId || '').trim();
    if (!key) return false;
    const removed = devices.delete(key);
    if (removed) persist(true);
    return removed;
  }

  return {
    ingest,
    listDevices,
    fuse,
    reload,
    removeDevice,
    schema: () => DEVICE_SIGNAL_SCHEMA,
  };
}
