// 手表健康快照 → 云端 Relay → PC 本地缓存
// 只做证据留存和状态展示，不参与额度扣费。

import { createHash, createHmac, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export const WATCH_DEFAULT = {
  enabled: true,
  device: 'watch-grasslte',
  pollSec: 60,
  lookbackDays: 7,
  timeoutMs: 10000,
};

export function verifiedWatchSleepHours(watchSt, nowMs = Date.now()) {
  if (!Number.isFinite(nowMs)) throw new TypeError('invalid watch clock');
  if (!watchSt || typeof watchSt !== 'object' || !watchSt.latest || typeof watchSt.latest !== 'object') {
    return null;
  }
  const latest = watchSt.latest;
  if (latest.metrics && typeof latest.metrics === 'object') {
    if (watchSt.enabled !== true) return null;
    const meta = latest.metricMeta && latest.metricMeta.sleep;
    const stamp = latest.metricTimes && latest.metricTimes.sleep;
    if (!meta || meta.quality !== 'ok' || meta.stale !== false || meta.fromFallback !== false) return null;
    if (typeof stamp !== 'string' || stamp !== meta.measuredAt || !(Date.parse(stamp) <= nowMs)) return null;
    const raw = Number(latest.metrics.sleep && latest.metrics.sleep.hours);
    return Number.isFinite(raw) && raw > 0 && raw <= 24 ? Math.round(raw * 10) / 10 : null;
  }
  if (latest.sleepHours !== undefined && latest.sleepHours !== null) {
    const raw = Number(latest.sleepHours);
    return Number.isFinite(raw) && raw > 0 && raw <= 24 ? Math.round(raw * 10) / 10 : null;
  }
  return null;
}

function signatureHeaders({ token, device, body }) {
  const timestamp = Math.floor(Date.now() / 1000);
  const nonce = randomUUID().replace(/-/g, '');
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

export function createWatchSync({
  dataDir,
  getConfig,
  secretStore = null,
  log = () => {},
  fetchImpl = globalThis.fetch,
  nowFn = () => Date.now(),
}) {
  const statePath = path.join(dataDir, 'watch-state.json');
  const tokenPath = path.join(dataDir, 'mobile.json');
  let busy = false;
  let state = loadState();

  function loadState() {
    try {
      const raw = JSON.parse(readFileSync(statePath, 'utf8'));
      return {
        lastCapturedAt: typeof raw.lastCapturedAt === 'string' ? raw.lastCapturedAt : '',
        lastSyncAt: Number(raw.lastSyncAt) || 0,
        lanSyncedAt: Number(raw.lanSyncedAt) || 0,
        lastError: typeof raw.lastError === 'string' ? raw.lastError : '',
        snapshots: Array.isArray(raw.snapshots) ? raw.snapshots : [],
      };
    } catch {
      return { lastCapturedAt: '', lastSyncAt: 0, lanSyncedAt: 0, lastError: '', snapshots: [] };
    }
  }

  function saveState() {
    try {
      mkdirSync(path.dirname(statePath), { recursive: true });
      const tmp = statePath + '.tmp';
      writeFileSync(tmp, JSON.stringify(state), 'utf8');
      renameSync(tmp, statePath);
    } catch (e) {
      log('WATCH-STATE', '', e.message || String(e));
    }
  }

  function watchCfg() {
    const root = getConfig() || {};
    return { ...WATCH_DEFAULT, ...(root.watch || {}) };
  }

  function relayBase(cfg) {
    return String(cfg.relayBaseUrl || (getConfig() || {}).mobile?.relayBaseUrl || '')
      .replace(/\/+$/, '');
  }

  function loadPcToken() {
    try {
      const j = JSON.parse(readFileSync(tokenPath, 'utf8'));
      const val = String((j && j.pcToken) || '');
      if (!val) return '';
      return secretStore ? secretStore.decryptString(val) : val;
    } catch {
      return '';
    }
  }

  async function sync() {
    if (busy) return { ok: false, msg: '同步进行中' };
    const cfg = watchCfg();
    if (!cfg.enabled) return { ok: false, msg: '手表同步未启用' };
    const base = relayBase(cfg);
    const token = loadPcToken();
    const device = String(cfg.device || '').trim();
    if (!base) return { ok: false, skipped: true, msg: '云端 Relay 未配置（可使用局域网同步）' };
    if (!token || !device) return { ok: false, msg: '手表同步未配置 relay 或 PC token' };

    const currentNowMs = () => {
      const v = nowFn();
      return v instanceof Date ? v.getTime() : Number(v);
    };
    busy = true;
    try {
      const now = currentNowMs();
      const since = state.lastCapturedAt
        ? new Date(Math.max(0, Date.parse(state.lastCapturedAt) - 3600_000)).toISOString()
        : new Date(now - Math.max(1, Number(cfg.lookbackDays) || 7) * 86400000).toISOString();
      const until = new Date(now + 3600_000).toISOString();
      const u = new URL(base + '/v1/health');
      u.searchParams.set('device', device);
      u.searchParams.set('since', since);
      u.searchParams.set('until', until);
      u.searchParams.set('limit', '500');
      const headers = signatureHeaders({ token, device, body: Buffer.alloc(0) });
      const res = await fetchImpl(u, {
        headers,
        signal: AbortSignal.timeout(Math.max(1000, Number(cfg.timeoutMs) || 10000)),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data.ok === false) {
        throw new Error(`relay ${res.status}: ${data.error || data.msg || '请求失败'}`);
      }
      const rows = Array.isArray(data.rows) ? data.rows : [];
      const map = new Map(state.snapshots.map((s) => [s.batchId, s]));
      for (const row of rows) {
        if (row?.batchId && (!row.device || row.device === device) && Date.parse(row.capturedAt) <= currentNowMs()) map.set(row.batchId, row);
      }
      const tsOf = (s) => {
        const ms = Date.parse(String((s && s.capturedAt) || ''));
        return Number.isFinite(ms) ? ms : 0;
      };
      const cutoffMs = now - 14 * 86400_000;
      const merged = [...map.values()]
        .filter((s) => tsOf(s) >= cutoffMs)
        .sort((a, b) => tsOf(a) - tsOf(b))
        .slice(-160);
      state.snapshots = merged;
      const newest = merged.length ? String(merged[merged.length - 1].capturedAt || '') : '';
      if (newest && (!state.lastCapturedAt || (Date.parse(newest) || 0) > (Date.parse(state.lastCapturedAt) || 0))) {
        state.lastCapturedAt = newest;
      }
      state.lastSyncAt = currentNowMs();
      state.lastError = '';
      saveState();
      if (rows.length) log('WATCH-SYNC', device, `${rows.length} snapshots`);
      return { ok: true, rows: rows.length, latest: mergeLatest() };
    } catch (e) {
      state.lastError = e.message || String(e);
      state.lastSyncAt = currentNowMs();
      saveState();
      log('WATCH-ERR', '', state.lastError);
      return { ok: false, msg: state.lastError };
    } finally {
      busy = false;
    }
  }

  function sleepValid(s) {
    if (!s) return false;
    const h = Number(s.hours);
    return Number.isFinite(h) && h >= 0.1 && h <= 24;
  }

  function metricValid(key, v) {
    if (v == null) return false;
    if (key === 'sleep') return sleepValid(v);
    if (key === 'hr') return Number.isFinite(Number(v)) && Number(v) > 20 && Number(v) < 240;
    if (key === 'spo2') return Number.isFinite(Number(v)) && Number(v) >= 50 && Number(v) <= 100;
    if (key === 'stress') return Number.isFinite(Number(v)) && Number(v) > 0 && Number(v) <= 100;
    if (key === 'skinTempC') return Number.isFinite(Number(v)) && Number(v) >= 20 && Number(v) <= 45;
    if (key === 'bp') {
      return typeof v === 'object'
        && Number.isFinite(Number(v.systolic)) && Number(v.systolic) > 40
        && Number.isFinite(Number(v.diastolic)) && Number(v.diastolic) > 20;
    }
    return true;
  }

  const STALE_MIN = {
    hr: 180,
    spo2: 180,
    stress: 180,
    skinTempC: 180,
    sleep: 1440,
    bp: 720,
  };

  function buildVitalState(latest) {
    if (!latest) {
      return {
        code: 'unavailable',
        label: '未接入体征',
        reason: '尚未收到手表健康快照',
        suggestion: '按常规节奏推进主线',
        confidence: 'none',
        updatedAt: '',
      };
    }
    const m = latest.metrics || {};
    const meta = latest.metricMeta || {};
    const fresh = (k) => meta[k] && meta[k].quality === 'ok' && !meta[k].stale;

    const sleepHours = fresh('sleep') ? Number(m.sleep && m.sleep.hours) : NaN;
    const sleepScore = fresh('sleep') ? Number(m.sleep && m.sleep.score) : NaN;
    const stress = fresh('stress') ? Number(m.stress) : NaN;
    const hr = fresh('hr') ? Number(m.hr) : NaN;

    const mostRecent = ['sleep', 'stress', 'hr'].filter(fresh).map((k) => meta[k].measuredAt).sort().at(-1) || '';
    const anyFresh = ['sleep', 'stress', 'hr'].some(fresh);
    if (!anyFresh) {
      return {
        code: 'unavailable',
        label: '体征数据已过期',
        reason: '所有指标均超过有效新鲜度窗口',
        suggestion: '可点击同步刷新体征，不影响主线与奖励',
        confidence: 'stale',
        updatedAt: '',
      };
    }
    if (Number.isFinite(sleepHours) && sleepHours < 6) {
      return {
        code: 'low-energy',
        label: '精力偏低',
        reason: `最近睡眠仅 ${sleepHours.toFixed(1)} 小时`,
        suggestion: '建议开启低耗模式：缩短单次专注时长，优先完成一个轻量主线并早点休息',
        confidence: 'high',
        updatedAt: meta.sleep.measuredAt,
      };
    }
    if (Number.isFinite(sleepScore) && sleepScore > 0 && sleepScore < 60) {
      return {
        code: 'low-energy',
        label: '精力偏低',
        reason: `睡眠评分偏低（${sleepScore}）`,
        suggestion: '建议优先推进低阻力任务，避免高强度透支',
        confidence: 'medium',
        updatedAt: meta.sleep.measuredAt,
      };
    }
    if (Number.isFinite(stress) && stress >= 60) {
      return {
        code: 'high-stress',
        label: '压力偏高',
        reason: `当前压力值 ${stress}`,
        suggestion: '建议先做 5 分钟放松或散步支线，再回到主线',
        confidence: 'medium',
        updatedAt: meta.stress.measuredAt,
      };
    }
    if (Number.isFinite(hr) && hr >= 100) {
      return {
        code: 'high-stress',
        label: '心率偏高',
        reason: `当前心率 ${hr} bpm`,
        suggestion: '若非运动后，建议短暂休整后再继续专注',
        confidence: 'medium',
        updatedAt: meta.hr.measuredAt,
      };
    }
    if (Number.isFinite(sleepHours) && sleepHours >= 7 && (!Number.isFinite(stress) || stress < 45)) {
      return {
        code: 'optimal',
        label: '状态充沛',
        reason: `睡眠 ${sleepHours.toFixed(1)} 小时，压力平稳`,
        suggestion: '适合攻坚高价值主线任务',
        confidence: 'high',
        updatedAt: meta.sleep.measuredAt,
      };
    }
    return {
      code: 'steady',
      label: '状态平稳',
      reason: '体征读数处于常规区间',
      suggestion: '按计划稳步推进主线',
      confidence: 'medium',
      updatedAt: mostRecent,
    };
  }

  function studyState(latest) {
    if (!latest) return '等待手表数据';
    const m = latest.metrics || {};
    const meta = latest.metricMeta || {};
    const fresh = (k) => !meta[k] ? true : (meta[k].quality === 'ok' && !meta[k].stale);
    const hasMeta = Object.keys(meta).length > 0;
    if (hasMeta && !['sleep', 'stress', 'hr'].some((k) => meta[k] && meta[k].quality === 'ok' && !meta[k].stale)) {
      return '体征已过期';
    }
    const sleepHours = fresh('sleep') ? Number(m.sleep && m.sleep.hours) : NaN;
    const sleepScore = fresh('sleep') ? Number(m.sleep && m.sleep.score) : NaN;
    const stress = fresh('stress') ? Number(m.stress) : NaN;
    const hr = fresh('hr') ? Number(m.hr) : NaN;
    if (Number.isFinite(sleepHours) && sleepHours >= 0.1 && sleepHours < 6) return '睡眠不足';
    if (Number.isFinite(stress) && stress >= 60) return '压力偏高';
    if (Number.isFinite(hr) && hr >= 100) return '心率偏高';
    if (Number.isFinite(sleepScore) && sleepScore > 0 && sleepScore < 60) return '睡眠质量偏低';
    return '状态平稳';
  }

  function measuredTime(row, key, device, nowMs) {
    const raw = row.metricTimes?.[key];
    const captured = Date.parse(row.capturedAt);
    return device && row.device === device && Number.isSafeInteger(raw)
      && raw >= 946684800000 && raw <= captured && captured <= nowMs;
  }

  function status() {
    const cfg = watchCfg();
    const latest = mergeLatest();
    const hostVitalState = buildVitalState(latest);
    const device = String(cfg.device || "").trim();
    const nowMs = Number(nowFn());
    return {
      ok: true,
      enabled: !!cfg.enabled,
      sourceConfigured: !!(String(cfg.device || '').trim() && (relayBase(cfg) || state.lanSyncedAt > 0)),
      device: cfg.device || '',
      lastSyncAt: state.lastSyncAt,
      lanSyncedAt: state.lanSyncedAt || 0,
      lastError: state.lastError,
      count: state.snapshots.length,
      heartTrend: [...new Map(state.snapshots
        .filter(row => metricValid('hr', row.metrics?.hr) && measuredTime(row, 'hr', device, nowMs))
        .map(row => [row.metricTimes.hr, row.metrics.hr]))].sort(([a],[b]) => a-b).slice(-8),
      latest,
      studyState: studyState(latest),
      hostVitalState,
    };
  }

  function ingestSnapshot(packet) {
    if (!packet || typeof packet !== 'object' || Array.isArray(packet)) {
      throw new TypeError('watch snapshot must be an object');
    }
    if (!packet.metrics || typeof packet.metrics !== 'object' || Array.isArray(packet.metrics)) {
      throw new TypeError('watch snapshot metrics must be an object');
    }
    const cfg = watchCfg();
    const nowRaw = nowFn();
    const now = nowRaw instanceof Date ? nowRaw.getTime() : Number(nowRaw);
    if (!Number.isFinite(now)) throw new TypeError('invalid watch clock');

    const rawCapturedAt = typeof packet.capturedAt === 'string' ? packet.capturedAt.trim() : '';
    const captureMs = Date.parse(rawCapturedAt);
    if (!rawCapturedAt || !Number.isFinite(captureMs)) {
      throw new TypeError('watch snapshot capturedAt must be a valid ISO timestamp');
    }
    if (captureMs > now + 60_000) {
      throw new RangeError('watch snapshot capturedAt cannot be in the future');
    }
    const device = String(packet.device || cfg.device || '').trim();
    if (!device) throw new TypeError('watch snapshot device is required');
    const configuredDevice = String(cfg.device || '').trim();
    if (configuredDevice && device !== configuredDevice) {
      throw new RangeError('watch snapshot device does not match configured watch device');
    }

    const batchId = String(packet.batchId || '').trim() || randomUUID();
    const metricTimes = {};
    if (packet.metricTimes && typeof packet.metricTimes === 'object' && !Array.isArray(packet.metricTimes)) {
      for (const [k, v] of Object.entries(packet.metricTimes)) {
        const ms = typeof v === 'number' ? v : (typeof v === 'string' ? Date.parse(v) : NaN);
        if (Number.isSafeInteger(ms) && ms >= 946684800000 && ms <= captureMs) {
          metricTimes[k] = ms;
        }
      }
    }
    const row = {
      device,
      batchId,
      capturedAt: new Date(captureMs).toISOString(),
      receivedAt: new Date(now).toISOString(),
      transport: 'lan',
      metrics: packet.metrics,
      ...(Object.keys(metricTimes).length ? { metricTimes } : {}),
      ...(packet.metricMeta && typeof packet.metricMeta === 'object' && !Array.isArray(packet.metricMeta) ? { metricMeta: packet.metricMeta } : {}),
      ...(packet.quota && typeof packet.quota === 'object' && !Array.isArray(packet.quota) ? { quota: packet.quota } : {}),
    };

    const map = new Map(state.snapshots.map((s) => [s.batchId, s]));
    map.set(batchId, row);
    const tsOf = (s) => {
      const ms = Date.parse(String((s && s.capturedAt) || ''));
      return Number.isFinite(ms) ? ms : 0;
    };
    const cutoffMs = now - 14 * 86400_000;
    const merged = [...map.values()]
      .filter((s) => tsOf(s) >= cutoffMs)
      .sort((a, b) => tsOf(a) - tsOf(b))
      .slice(-160);
    state.snapshots = merged;
    const newest = merged.length ? String(merged[merged.length - 1].capturedAt || '') : '';
    if (newest && (!state.lastCapturedAt || (Date.parse(newest) || 0) > (Date.parse(state.lastCapturedAt) || 0))) {
      state.lastCapturedAt = newest;
    }
    state.lastSyncAt = now;
    state.lanSyncedAt = now;
    state.lastError = '';
    saveState();
    log('WATCH-LAN-SYNC', device, `batch=${batchId}`);
    return { ok: true, accepted: 1, batchId, latest: mergeLatest() };
  }

  function mergeLatest() {
    const device = String(watchCfg().device || '').trim();
    const snapshots = state.snapshots.filter((row) => row && (!row.device || row.device === device));
    if (!snapshots.length) return null;
    const nowMs = Number(nowFn());
    const latest = snapshots.at(-1);
    const metrics = {};
    const metricTimes = {};
    const metricMeta = {};

    for (const key of Object.keys(STALE_MIN)) {
      // Match value, measurement time and metadata to one packet. A newer
      // reading without its own timestamp must not inherit an older timestamp.
      const owner = snapshots.findLast((row) => metricValid(key, row.metrics?.[key]));
      if (!owner) {
        metricMeta[key] = {
          measuredAt: '', fromFallback: false, ageMin: null, stale: true,
          quality: key === 'bp' ? 'unsupported' : 'missing',
        };
        continue;
      }
      metrics[key] = owner.metrics[key];
      const raw = owner.metricTimes?.[key];
      const measured = measuredTime(owner, key, device, nowMs);
      const measuredAt = measured ? new Date(raw).toISOString() : '';
      if (measured) metricTimes[key] = measuredAt;
      const info = owner.metricMeta?.[key];
      metricMeta[key] = {
        measuredAt,
        fromFallback: owner !== latest,
        ageMin: measured ? Math.round((nowMs - raw) / 60000) : null,
        stale: !measured || nowMs - raw > STALE_MIN[key] * 60000,
        quality: measured ? 'ok' : 'unverified',
      };
      for (const field of ['unit', 'source']) {
        const label = info?.[field];
        if (measured && typeof label === 'string' && /^[A-Za-z0-9._:/%\u00b0-]{1,48}$/.test(label)) {
          metricMeta[key][field] = label;
        }
      }
    }
    return { ...latest, metrics, metricTimes, metricMeta };
  }

  async function publishQuota(quota, getExtraQuota = null) {
    const cfg = watchCfg();
    const base = relayBase(cfg);
    const token = loadPcToken();
    const device = String(cfg.device || '').trim();
    if (!cfg.enabled || !base || !device || !token || !quota || typeof quota.summary !== 'function') return false;
    const q = quota.summary();
    let extra = {};
    if (typeof getExtraQuota === 'function') {
      try {
        const e = getExtraQuota();
        if (e && typeof e === 'object') extra = e;
      } catch (error) {
        log('WATCH-QUOTA-READ', '', error.message || String(error));
      }
    }
    const body = Buffer.from(JSON.stringify({
      device,
      quota: {
        monthKey: q.monthKey,
        baseMin: q.baseMin,
        carryMin: q.carryMin,
        earnedMin: q.earnedMin,
        bonusMin: q.bonusMin,
        penaltyMin: q.penaltyMin,
        usedMin: q.usedMin,
        totalMin: q.totalMin,
        remainMin: q.remainMin,
        ...extra,
        updatedAt: new Date().toISOString(),
      },
    }));
    const headers = {
      ...signatureHeaders({ token, device, body }),
      'Content-Type': 'application/json',
    };
    const res = await fetchImpl(base + '/v1/quota', {
      method: 'POST',
      headers,
      body,
      signal: AbortSignal.timeout(Math.max(1000, Number(cfg.timeoutMs) || 10000)),
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new Error(`watch quota publish ${device} ${res.status}: ${data.error || data.msg || '失败'}`);
    }
    return true;
  }

  return { sync, ingestSnapshot, publishQuota, status };
}
