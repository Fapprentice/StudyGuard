// 月度额度池：P0 可信账本引擎（v3 升级版，向后兼容 v2 API）
//
// 核心不变量：
//   1. 内部时间金额一律使用整数秒，展示层再换算分钟，避免四舍五入漂移。
//   2. 每条外部/结算事件可携带 eventId，重放不重复结算（幂等）。
//   3. 每次 resetPool 递增账本代次 epoch，旧代次的延迟补传不得污染新代次。
//   4. 暂停是带生效区间的持久化状态（pauseIntervals），不是易失内存布尔值。
//   5. 更正走补偿事件（adjustment），不篡改历史流水。
//   6. 持久化使用原子写入（tmp + rename），失败明确暴露，不返回假成功。

import { readFileSync, writeFileSync, renameSync, appendFileSync, mkdirSync, unlinkSync, statSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { dayOf } from './validtime.mjs';

export const FEYNMAN_LIMIT = 4;

export const QUOTA2_DEFAULT = {
  monthlyMinutes: 100,     // 每自然月基础额度
  carryOver: false,        // 上月余额不结转
  dayCapMinutes: 0,        // 0 = 单日消费不封顶
  workTracked: false,      // 工作时段完全不监控（不计时、不统计、不扣额度）
  exchangeRatio: 2,        // 学习 1 分钟 → 2 分钟额度
  ratioMax: 4,             // 道具加成后的比例上限
  validMinute: {
    enabled: true,
    minInputsPerMin: 2,    // 每分钟至少几次有效输入（滚轮/点击/按键，鼠标移动不算）
    requirePageActive: true,
    sessionMaxMin: 45,     // 连续上限，到了强制休息
    sessionRestMin: 5,
    varianceCheck: true,
  },
  punish: {
    ratioDropTo: 0.5,      // 降比例：1:2 → 1:0.5
    ratioDropDays: 2,
    quotaCutMinutes: 20,   // 压额度：月度池 −20
    weight: { ratio: 55, quota: 45 },
    maxPerDay: 1,
    doubleAfterMissDays: 3,
  },
};

const MAX_SEEN_EVENTS = 2000;
const MAX_PAUSE_HISTORY = 100;

export function monthKeyOf(d = new Date()) {
  const dt = d instanceof Date ? d : new Date(d);
  return dt.getFullYear() + '-' + String(dt.getMonth() + 1).padStart(2, '0');
}

function toIntSec(v) {
  const n = Number(v);
  return Number.isFinite(n) ? Math.round(n) : 0;
}

function toMs(v) {
  if (v instanceof Date) return v.getTime();
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  const ms = Date.parse(String(v || ''));
  return Number.isFinite(ms) ? ms : Date.now();
}

function emptyPool(monthKey, base, epoch = 1) {
  const baseMin = Math.max(0, Math.round(Number(base) || 0));
  const nowIso = new Date().toISOString();
  return {
    version: 3,
    monthKey,
    epoch: Math.max(1, Math.round(Number(epoch) || 1)),
    base: baseMin,
    baseSec: baseMin * 60,
    earned: 0,          // 兼容字段：分钟
    earnedSec: 0,       // 权威字段：整数秒
    used: 0,            // 加权用量（PC + Mobile），含超出余额的部分
    overrunSec: 0,      // 余额归零后未能扣除的用量或扣减，不抵消未来奖励
    usedMobile: 0,      // 权威字段：整数秒（仅 Mobile）
    penalty: 0,         // 兼容字段：分钟
    penaltySec: 0,      // 权威字段：整数秒
    bonus: 0,           // 兼容字段：分钟
    bonusSec: 0,        // 权威字段：整数秒
    carry: 0,           // 兼容字段：分钟
    carrySec: 0,        // 权威字段：整数秒
    adjustmentSec: 0,   // 补偿更正累计（整数秒，可正可负）
    seenEventIds: [],
    feynman: null,
    pauseIntervals: [],
    history: [],
    createdAt: nowIso,
    updatedAt: nowIso,
  };
}

// 兼容升级 v2 老格式 monthly.json → v3 字段补齐
function trimPauseHistory(list, nowMs = Date.now()) {
  const open = [];
  const closed = [];
  for (const it of list || []) {
    if (!it) continue;
    const isOpen = it.endAt == null || toMs(it.endAt) > nowMs;
    if (isOpen) open.push(it);
    else closed.push(it);
  }
  const keepClosed = Math.max(0, MAX_PAUSE_HISTORY - open.length);
  const keptClosed = keepClosed > 0 ? closed.slice(-keepClosed) : [];
  return [...keptClosed, ...open];
}

function normalizePool(raw, nowMs) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)
      || typeof raw.monthKey !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(raw.monthKey)
      || (raw.version !== undefined && ![2, 3].includes(raw.version))
      || (raw.base === undefined && raw.baseSec === undefined)) {
    throw new TypeError('invalid monthly ledger');
  }
  for (const key of ['base','earned','bonus','penalty','carry','baseSec','earnedSec','bonusSec','penaltySec','carrySec','used','usedMobile','overrunSec','adjustmentSec','epoch']) {
    const n = raw[key];
    if (n === undefined) continue;
    if (!Number.isFinite(n) || (key !== 'adjustmentSec' && n < 0)
        || ((key.endsWith('Sec') || key === 'epoch') && !Number.isSafeInteger(n))
        || (key === 'epoch' && n < 1)) throw new TypeError('invalid monthly ledger: ' + key);
  }
  for (const key of ['seenEventIds','pauseIntervals','history']) {
    if (key in raw && !Array.isArray(raw[key])) throw new TypeError('invalid monthly ledger: ' + key);
  }
  if (raw.feynman !== undefined && raw.feynman !== null) {
    const { day, count } = raw.feynman;
    if (typeof day !== 'string' || dayOf(day + 'T12:00:00') !== day
        || !Number.isInteger(count) || count < 0 || count > FEYNMAN_LIMIT) throw new TypeError('invalid feynman counter');
  }
  if (raw.seenEventIds?.some(id => typeof id !== 'string') || raw.pauseIntervals?.some(it => !it || typeof it !== 'object' || !Number.isFinite(Date.parse(it.startAt)) || (it.endAt != null && !Number.isFinite(Date.parse(it.endAt))))) {
    throw new TypeError('invalid monthly ledger events or pauses');
  }
  const earnedSec = raw.earnedSec != null ? toIntSec(raw.earnedSec) : toIntSec((Number(raw.earned) || 0) * 60);
  const bonusSec = raw.bonusSec != null ? toIntSec(raw.bonusSec) : toIntSec((Number(raw.bonus) || 0) * 60);
  const penaltySec = raw.penaltySec != null ? toIntSec(raw.penaltySec) : toIntSec((Number(raw.penalty) || 0) * 60);
  const carrySec = raw.carrySec != null ? toIntSec(raw.carrySec) : toIntSec((Number(raw.carry) || 0) * 60);
  const baseSec = raw.baseSec != null ? raw.baseSec : Math.round(raw.base) * 60;
  const used = toIntSec(raw.used);
  const usedMobile = toIntSec(raw.usedMobile);
  const adjustmentSec = toIntSec(raw.adjustmentSec);

  return {
    version: 3,
    monthKey: raw.monthKey,
    epoch: raw.epoch === undefined ? 1 : raw.epoch,
    base: Math.round(baseSec / 60),
    baseSec,
    earned: Math.round((earnedSec / 60) * 10) / 10,
    earnedSec,
    used,
    usedMobile,
    overrunSec: raw.overrunSec === undefined ? 0 : raw.overrunSec,
    penalty: Math.round((penaltySec / 60) * 10) / 10,
    penaltySec,
    bonus: Math.round((bonusSec / 60) * 10) / 10,
    bonusSec,
    carry: Math.round((carrySec / 60) * 10) / 10,
    carrySec,
    adjustmentSec,
    feynman: raw.feynman,
    seenEventIds: Array.isArray(raw.seenEventIds) ? raw.seenEventIds.slice(-MAX_SEEN_EVENTS) : [],
    pauseIntervals: Array.isArray(raw.pauseIntervals) ? trimPauseHistory(raw.pauseIntervals, nowMs) : [],
    history: Array.isArray(raw.history) ? raw.history.slice(0, 12) : [],
    createdAt: raw.createdAt || new Date().toISOString(),
    updatedAt: raw.updatedAt || new Date().toISOString(),
  };
}

function syncLegacyMinutes(q) {
  q.base = Math.round(q.baseSec / 60);
  q.earned = Math.round((q.earnedSec / 60) * 10) / 10;
  q.bonus = Math.round((q.bonusSec / 60) * 10) / 10;
  q.penalty = Math.round((q.penaltySec / 60) * 10) / 10;
  q.carry = Math.round((q.carrySec / 60) * 10) / 10;
}

export function createQuota2({
  file,
  eventsFile = null,
  cfg = {},
  log = () => {},
  nowFn = () => new Date(),
  writeFileImpl = writeFileSync,
  renameImpl = renameSync,
}) {
  mkdirSync(path.dirname(file), { recursive: true });
  const ledgerEventsPath = eventsFile || path.join(path.dirname(file), 'ledger-events.jsonl');

  // cfg 既可以是对象，也可以是 getter —— guard 会热重载配置，传对象会拿到旧值
  const conf = () => {
    const root = typeof cfg === 'function' ? cfg() : cfg;
    const c = (root && root.quota2) || {};
    return {
      ...QUOTA2_DEFAULT,
      ...c,
      validMinute: { ...QUOTA2_DEFAULT.validMinute, ...(c.validMinute || {}) },
      punish: {
        ...QUOTA2_DEFAULT.punish,
        ...(c.punish || {}),
        weight: { ...QUOTA2_DEFAULT.punish.weight, ...((c.punish || {}).weight || {}) },
      },
    };
  };

  let pool = null;
  let lastWriteError = '';
  let pendingConsumeFracSec = 0;
  let eventLogAppendCount = 0;
  const MAX_EVENT_LOG_BYTES = 2 * 1024 * 1024;
  const KEEP_EVENT_LOG_LINES = 4000;

  function readRaw() {
    let text;
    try {
      text = readFileSync(file, 'utf8');
    } catch (error) {
      if (error.code === 'ENOENT') return null;
      throw error;
    }
    const now = nowFn();
    const q = normalizePool(JSON.parse(text), now.getTime());
    // 旧账本仅在升级时从已有事件恢复当日次数，之后与余额一起持久化。
    if (q.feynman === undefined) {
      const day = dayOf(now);
      const ids = new Set(q.seenEventIds.filter(id => id.startsWith('feynman_unlock:') && id.includes(':' + day + ':')));
      for (const line of eventLines()) {
        if (!line.includes('feynman_unlock')) continue;
        const e = JSON.parse(line);
        if (e.source === 'feynman_unlock' && e.type === 'earn' && dayOf(e.ts) === day) ids.add(e.eventId);
      }
      q.feynman = { day, count: ids.size > FEYNMAN_LIMIT ? FEYNMAN_LIMIT : ids.size };
    }
    return q;
  }

  function feynmanCount() {
    const counter = p().feynman;
    return counter && counter.day === dayOf(nowFn()) ? counter.count : 0;
  }

  function write({ strict = false } = {}) {
    if (!pool) return { ok: true };
    syncLegacyMinutes(pool);
    pool.updatedAt = nowFn().toISOString();
    const tmp = `${file}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`;
    try {
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileImpl(tmp, JSON.stringify(pool, null, 2), 'utf8');
      renameImpl(tmp, file);
      lastWriteError = '';
      return { ok: true };
    } catch (e) {
      try { unlinkSync(tmp); } catch (cleanupError) {
        if (cleanupError.code !== 'ENOENT') throw cleanupError;
      }
      lastWriteError = e.message || String(e);
      log('QUOTA2-WRITE', '', lastWriteError);
      if (strict) throw e;
      return { ok: false, error: lastWriteError };
    }
  }

  function appendEventLog(record) {
    try {
      mkdirSync(path.dirname(ledgerEventsPath), { recursive: true });
      appendFileSync(ledgerEventsPath, JSON.stringify(record) + '\n', 'utf8');
      eventLogAppendCount += 1;
      if (eventLogAppendCount % 100 === 0) {
        try {
          const st = statSync(ledgerEventsPath);
          if (st.size > MAX_EVENT_LOG_BYTES) {
            const lines = readFileSync(ledgerEventsPath, 'utf8').trim().split('\n');
            const trimmed = lines.slice(-KEEP_EVENT_LOG_LINES).join('\n') + '\n';
            const tmp = `${ledgerEventsPath}.${process.pid}.${Date.now()}.tmp`;
            writeFileSync(tmp, trimmed, 'utf8');
            renameSync(tmp, ledgerEventsPath);
          }
        } catch (error) {
          log('QUOTA2-EVENT-LOG-PRUNE', '', error.message || String(error));
        }
      }
    } catch (e) {
      log('QUOTA2-EVENT-LOG', '', e.message || String(e));
    }
  }

  function totalAvailableSec(q) {
    return q.baseSec + q.carrySec + q.earnedSec + q.bonusSec + q.adjustmentSec - q.penaltySec;
  }

  // 超出余额的部分只累计一次。保留原始用量、惩罚和更正，后续入账从零开始。
  function balance(q) {
    const sec = totalAvailableSec(q) + q.overrunSec - q.used;
    if (!Number.isSafeInteger(sec)) throw new RangeError('invalid monthly balance');
    return sec;
  }

  function separateOverrun(q) {
    const sec = balance(q);
    if (sec < 0) q.overrunSec -= sec;
  }

  // 跨月：把上个月封存进 history，开新池（保留跨月仍未结束的暂停区间）
  function rollIfNeeded(force = false) {
    const now = nowFn();
    const key = monthKeyOf(now);
    const c = conf();
    if (!pool) pool = readRaw();
    if (!pool || pool.monthKey !== key || force) {
      const prev = pool;
      const nextEpoch = prev ? (prev.epoch + 1) : 1;
      const next = emptyPool(key, c.monthlyMinutes, nextEpoch);
      if (prev && c.carryOver) {
        const leftSec = Math.max(0, balance(prev));
        next.carrySec = Math.round(leftSec);
        next.carry = Math.round((next.carrySec / 60) * 10) / 10;
      }
      if (prev && Array.isArray(prev.pauseIntervals)) {
        const nowMs = now.getTime();
        next.pauseIntervals = prev.pauseIntervals.filter((it) => !it.endAt || toMs(it.endAt) > nowMs);
      }
      if (prev && Array.isArray(prev.seenEventIds)) {
        next.seenEventIds = prev.seenEventIds.slice(-MAX_SEEN_EVENTS);
      }
      pool = next;
      pendingConsumeFracSec = 0;
      pool.history = (prev && Array.isArray(prev.history) ? prev.history : []);
      if (prev && prev.monthKey !== key) {
        pool.history.unshift({
          monthKey: prev.monthKey,
          epoch: prev.epoch,
          base: prev.base,
          earned: prev.earned,
          usedMin: Math.round(prev.used / 60),
          overrunSec: prev.overrunSec,
          penalty: prev.penalty,
          bonus: prev.bonus,
          adjustmentMin: Math.round((prev.adjustmentSec / 60) * 10) / 10,
          closedAt: now.toISOString(),
        });
        pool.history = pool.history.slice(0, 12);
        log('QUOTA2-MONTH', prev.monthKey, `月度账单：基础 ${prev.base} + 兑换 ${prev.earned} + 加时 ${prev.bonus} − 已用 ${Math.round(prev.used / 60)} − 惩罚 ${prev.penalty}`);
      }
      write();
    }
    const targetBaseSec = Math.max(0, Math.round(Number(c.monthlyMinutes) || 0)) * 60;
    if (pool.baseSec !== targetBaseSec || balance(pool) < 0) {
      pool.baseSec = targetBaseSec;
      pool.base = Math.round(targetBaseSec / 60);
      separateOverrun(pool);
      write({ strict: true });
    }
    return pool;
  }

  function p() { return rollIfNeeded(); }

  function activePauses(at = nowFn()) {
    const q = p();
    const atMs = toMs(at);
    return (q.pauseIntervals || []).filter((it) => {
      const startMs = toMs(it.startAt);
      const endMs = it.endAt == null ? Infinity : toMs(it.endAt);
      return atMs >= startMs && atMs < endMs;
    });
  }

  function isPaused({ scope = 'consume', at = nowFn() } = {}) {
    const list = activePauses(at);
    return list.some((it) => it.scope === 'all' || it.scope === scope);
  }

  function startPause({ durationMin = 0, scope = 'consume', reason = '', allowOverlap = false, now = nowFn() } = {}) {
    const q = p();
    const start = now instanceof Date ? now : new Date(now);
    const dur = Number(durationMin) || 0;
    const targetScope = scope === 'all' ? 'all' : 'consume';
    const reasonStr = String(reason || '');
    if (reasonStr === 'dev_pause') {
      const existingDev = activePauses(start).find((it) => it && it.reason === 'dev_pause' && it.scope === targetScope);
      if (existingDev) {
        return { ok: true, pause: existingDev, alreadyActive: true };
      }
    }
    if (!allowOverlap && reasonStr !== 'dev_pause') {
      const overlapping = activePauses(start).some((it) => (
        it
        && it.reason !== 'dev_pause'
        && (it.scope === 'all' || targetScope === 'all' || it.scope === targetScope)
      ));
      if (overlapping) {
        return { ok: false, error: 'pause_already_active' };
      }
    }
    const endAt = dur > 0 ? new Date(start.getTime() + dur * 60_000).toISOString() : null;
    const item = {
      id: 'pause_' + randomUUID().replace(/-/g, '').slice(0, 12),
      startAt: start.toISOString(),
      endAt,
      scope: targetScope,
      reason: reasonStr,
      epoch: q.epoch,
    };
    const prevPauses = (q.pauseIntervals || []).map((it) => ({ ...it }));
    q.pauseIntervals = trimPauseHistory([...(q.pauseIntervals || []), item], start.getTime());
    const wr = write();
    if (!wr.ok) {
      q.pauseIntervals = prevPauses;
      return { ok: false, error: wr.error };
    }
    appendEventLog({
      ts: start.toISOString(),
      type: 'pause_start',
      epoch: q.epoch,
      pause: item,
    });
    return { ok: true, pause: item };
  }

  function endPause({ id = null, scope = null, reason = null, excludeReason = null, now = nowFn() } = {}) {
    const q = p();
    const endIso = (now instanceof Date ? now : new Date(now)).toISOString();
    const endMs = toMs(endIso);
    const prevPauses = (q.pauseIntervals || []).map((it) => ({ ...it }));
    let closed = 0;
    const closedPauses = [];
    for (const it of q.pauseIntervals || []) {
      const isOpen = it.endAt == null || toMs(it.endAt) > endMs;
      if (!isOpen) continue;
      if (id && it.id !== id) continue;
      if (scope && it.scope !== scope) continue;
      if (reason && it.reason !== reason) continue;
      if (excludeReason && it.reason === excludeReason) continue;
      closedPauses.push({ ...it });
      it.endAt = endIso;
      closed++;
    }
    if (!closed) return { ok: true, closed: 0, closedPauses: [] };
    const wr = write();
    if (!wr.ok) {
      q.pauseIntervals = prevPauses;
      return { ok: false, error: wr.error, closed: 0, closedPauses: [] };
    }
    appendEventLog({
      ts: endIso,
      type: 'pause_end',
      epoch: q.epoch,
      closed,
      id,
      scope,
    });
    return { ok: true, closed, closedPauses };
  }

  function restorePauses(pauses = []) {
    if (!Array.isArray(pauses) || !pauses.length) return { ok: true, restored: 0 };
    const q = p();
    const prevPauses = (q.pauseIntervals || []).map((it) => ({ ...it }));
    let restored = 0;
    for (const orig of pauses) {
      if (!orig || !orig.id) continue;
      const existing = (q.pauseIntervals || []).find((it) => it && it.id === orig.id);
      if (existing) {
        existing.endAt = orig.endAt ?? null;
        restored += 1;
      } else {
        q.pauseIntervals = trimPauseHistory([...(q.pauseIntervals || []), { ...orig }]);
        restored += 1;
      }
    }
    if (!restored) return { ok: true, restored: 0 };
    const wr = write();
    if (!wr.ok) {
      q.pauseIntervals = prevPauses;
      return { ok: false, error: wr.error, restored: 0 };
    }
    return { ok: true, restored };
  }

  function hasEventId(eventId) {
    if (!eventId) return false;
    return p().seenEventIds.includes(String(eventId));
  }

  function remainSec() {
    return balance(p());
  }

  // 剩余分钟（保留一位小数，界面用）
  function remainMin() {
    return Math.round((remainSec() / 60) * 10) / 10;
  }

  // P0 统一事件结算入口
  function applyEvent(evt = {}, { persist = true, strict = false } = {}) {
    const q = p();
    const now = nowFn();
    const type = String(evt.type || '');
    const eventId = evt.eventId ? String(evt.eventId) : '';
    const deltaSec = toIntSec(evt.deltaSec);
    const occurredAt = evt.occurredAt ? new Date(toMs(evt.occurredAt)).toISOString() : now.toISOString();

    if (eventId && q.seenEventIds.includes(eventId)) {
      return { ok: true, duplicate: true, appliedSec: 0, epoch: q.epoch, remainSec: remainSec() };
    }
    if (evt.epoch != null && Number(evt.epoch) !== q.epoch) {
      appendEventLog({
        ts: now.toISOString(),
        type: 'stale_epoch_ignored',
        eventId,
        eventType: type,
        eventEpoch: Number(evt.epoch),
        currentEpoch: q.epoch,
        deltaSec,
        source: evt.source || '',
      });
      return { ok: true, staleEpoch: true, appliedSec: 0, epoch: q.epoch, remainSec: remainSec() };
    }

    const isConsume = type === 'consume_pc' || type === 'consume_mobile';
    if (isConsume && !evt.ignorePause && isPaused({ scope: 'consume', at: occurredAt })) {
      return { ok: true, paused: true, appliedSec: 0, epoch: q.epoch, remainSec: remainSec() };
    }

    if (deltaSec === 0) {
      return { ok: true, appliedSec: 0, epoch: q.epoch, remainSec: remainSec() };
    }
    if (type !== 'adjustment' && deltaSec < 0) {
      return { ok: false, error: `deltaSec must be positive for ${type}`, appliedSec: 0, epoch: q.epoch, remainSec: remainSec() };
    }

    const beforeSec = balance(q);
    const prevSnapshot = {
      earnedSec: q.earnedSec,
      bonusSec: q.bonusSec,
      penaltySec: q.penaltySec,
      used: q.used,
      usedMobile: q.usedMobile,
      overrunSec: q.overrunSec,
      adjustmentSec: q.adjustmentSec,
      seenEventIds: q.seenEventIds.slice(),
      feynman: q.feynman,
    };

    if (type === 'earn' && evt.source === 'feynman_unlock') {
      const count = feynmanCount();
      if (!persist || count >= FEYNMAN_LIMIT) return { ok: false, error: 'feynman_limit' };
      q.feynman = { day: dayOf(now), count: count + 1 };
    }
    switch (type) {
      case 'earn':
        q.earnedSec += deltaSec;
        break;
      case 'bonus':
        q.bonusSec += deltaSec;
        break;
      case 'penalty':
        q.penaltySec += deltaSec;
        break;
      case 'consume_pc':
        q.used += deltaSec;
        break;
      case 'consume_mobile':
        q.used += deltaSec;
        q.usedMobile += deltaSec;
        break;
      case 'adjustment':
        q.adjustmentSec += deltaSec;
        break;
      default:
        return { ok: false, error: `unknown event type: ${type}` };
    }

    separateOverrun(q);
    if (eventId) {
      q.seenEventIds.push(eventId);
      if (q.seenEventIds.length > MAX_SEEN_EVENTS) {
        q.seenEventIds = q.seenEventIds.slice(-MAX_SEEN_EVENTS);
      }
    }

    if (persist) {
      const wr = write();
      if (!wr.ok) {
        // 写入失败回滚内存状态，保证内存与磁盘一致
        q.earnedSec = prevSnapshot.earnedSec;
        q.bonusSec = prevSnapshot.bonusSec;
        q.penaltySec = prevSnapshot.penaltySec;
        q.used = prevSnapshot.used;
        q.usedMobile = prevSnapshot.usedMobile;
        q.overrunSec = prevSnapshot.overrunSec;
        q.adjustmentSec = prevSnapshot.adjustmentSec;
        q.seenEventIds = prevSnapshot.seenEventIds;
        q.feynman = prevSnapshot.feynman;
        syncLegacyMinutes(q);
        if (strict) throw new Error(wr.error);
        return { ok: false, error: wr.error, appliedSec: 0, epoch: q.epoch, remainSec: remainSec() };
      }
      appendEventLog({
        ts: now.toISOString(),
        occurredAt,
        eventId: eventId || undefined,
        type,
        epoch: q.epoch,
        deltaSec,
        source: evt.source || '',
        meta: evt.meta || undefined,
        beforeSec,
        overrunSec: q.overrunSec - prevSnapshot.overrunSec,
        remainSec: remainSec(),
      });
    } else {
      syncLegacyMinutes(q);
    }

    return { ok: true, appliedSec: deltaSec, epoch: q.epoch, remainSec: remainSec() };
  }

  function addEarned(min, opts = {}) {
    const sec = Math.round((Number(min) || 0) * 60);
    if (sec <= 0) return 0;
    const r = applyEvent({
      eventId: opts.eventId,
      type: 'earn',
      deltaSec: sec,
      source: opts.source || 'study',
      epoch: opts.epoch,
      meta: opts.meta,
    });
    return r.ok && r.appliedSec > 0 ? Math.round((r.appliedSec / 60) * 10) / 10 : 0;
  }

  function addBonusMin(min, opts = {}) {
    const sec = Math.round((Number(min) || 0) * 60);
    if (sec <= 0) return 0;
    const r = applyEvent({
      eventId: opts.eventId,
      type: 'bonus',
      deltaSec: sec,
      source: opts.source || 'bonus',
      epoch: opts.epoch,
      meta: opts.meta,
    });
    return r.ok && r.appliedSec > 0 ? Math.round((r.appliedSec / 60) * 10) / 10 : 0;
  }

  function addPenaltyMin(min, opts = {}) {
    const sec = Math.max(0, Math.round((Number(min) || 0) * 60));
    if (!sec) return 0;
    const r = applyEvent({
      eventId: opts.eventId,
      type: 'penalty',
      deltaSec: sec,
      source: opts.source || 'penalty',
      epoch: opts.epoch,
      meta: opts.meta,
    });
    return r.ok && r.appliedSec > 0 ? Math.round((r.appliedSec / 60) * 10) / 10 : 0;
  }

  function addAdjustmentSec(sec, reason = '', opts = {}) {
    const s = toIntSec(sec);
    if (!s) return { ok: true, appliedSec: 0 };
    return applyEvent({
      eventId: opts.eventId,
      type: 'adjustment',
      deltaSec: s,
      source: opts.source || 'adjustment',
      epoch: opts.epoch,
      meta: { reason, ...(opts.meta || {}) },
    });
  }

  // 消费：秒。计时循环每轮调用，写入节流由调用方决定（opts.persist 默认 false，保持原有高频调用性能）。
  // opts.mobile=true 时同时记入 usedMobile，用于单独对账手机用量。
  function consumeSec(sec, opts = {}) {
    const raw = Number(sec);
    if (!Number.isFinite(raw) || raw <= 0) return 0;
    let s;
    if (opts.mobile || opts.eventId) {
      s = Math.round(raw);
    } else {
      pendingConsumeFracSec += raw;
      s = Math.floor(pendingConsumeFracSec);
      pendingConsumeFracSec -= s;
    }
    if (s <= 0) return 0;
    const r = applyEvent({
      eventId: opts.eventId,
      type: opts.mobile ? 'consume_mobile' : 'consume_pc',
      deltaSec: s,
      source: opts.source || (opts.mobile ? 'mobile' : 'pc'),
      epoch: opts.epoch,
      occurredAt: opts.occurredAt,
      ignorePause: !!opts.ignorePause,
      meta: opts.meta,
    }, { persist: !!opts.persist });
    return r.ok ? r.appliedSec : 0;
  }

  // 重置月度池：递增 epoch 代次，清空本月计数与已见事件表，阻断旧代次延迟补传污染。
  function resetPool({ reason = 'manual_reset' } = {}) {
    const q = p();
    const c = conf();
    const prevSnapshot = {
      epoch: q.epoch,
      baseSec: q.baseSec,
      carrySec: q.carrySec,
      earnedSec: q.earnedSec,
      bonusSec: q.bonusSec,
      penaltySec: q.penaltySec,
      adjustmentSec: q.adjustmentSec,
      used: q.used,
      usedMobile: q.usedMobile,
      overrunSec: q.overrunSec,
      seenEventIds: q.seenEventIds.slice(),
    };
    const prevEpoch = q.epoch;
    q.epoch = prevEpoch + 1;
    q.baseSec = Math.max(0, Math.round(Number(c.monthlyMinutes) || 0)) * 60;
    q.carrySec = 0;
    q.earnedSec = 0;
    q.bonusSec = 0;
    q.penaltySec = 0;
    q.adjustmentSec = 0;
    q.used = 0;
    q.usedMobile = 0;
    q.overrunSec = 0;
    q.seenEventIds = [];
    syncLegacyMinutes(q);
    const wr = write();
    if (!wr.ok) {
      Object.assign(q, prevSnapshot);
      syncLegacyMinutes(q);
      return { ...summary(), ok: false, error: wr.error };
    }
    pendingConsumeFracSec = 0;
    appendEventLog({
      ts: nowFn().toISOString(),
      type: 'reset_pool',
      prevEpoch,
      epoch: q.epoch,
      reason,
      remainSec: remainSec(),
    });
    return summary();
  }

  function flush({ strict = false } = {}) { return write({ strict }); }

  function reload() {
    pool = null;
    pendingConsumeFracSec = 0;
    lastWriteError = '';
    return summary();
  }

  function summary() {
    const q = p();
    const c = conf();
    const totalSec = totalAvailableSec(q);
    const totalMin = totalSec / 60;
    const pauses = activePauses();
    return {
      version: q.version,
      monthKey: q.monthKey,
      epoch: q.epoch,
      baseMin: q.base,
      carryMin: q.carry,
      earnedMin: q.earned,
      bonusMin: q.bonus,
      penaltyMin: q.penalty,
      adjustmentSec: q.adjustmentSec,
      adjustmentMin: Math.round((q.adjustmentSec / 60) * 10) / 10,
      netSec: totalSec,
      overrunSec: q.overrunSec,
      usedMin: Math.round(q.used / 60),
      usedSec: Math.round(q.used),
      usedMobileSec: Math.round(Number(q.usedMobile) || 0),
      usedMobileMin: Math.round((Number(q.usedMobile) || 0) / 60),
      usedPcSec: Math.round(q.used - (Number(q.usedMobile) || 0)),
      totalMin: Math.max(0, Math.round(totalMin * 10) / 10),
      totalSec: Math.max(0, Math.round(totalSec)),
      remainMin: remainMin(),
      remainSec: remainSec(),
      paused: pauses.length > 0,
      activePauses: pauses,
      monthlyMinutes: c.monthlyMinutes,
      carryOver: !!c.carryOver,
      dayCapMinutes: c.dayCapMinutes,
      workTracked: !!c.workTracked,
      exchangeRatio: c.exchangeRatio,
      ratioMax: c.ratioMax,
      lastWriteError,
      history: (q.history || []).slice(0, 6),
    };
  }

  function eventLines() {
    try {
      return readFileSync(ledgerEventsPath, 'utf8').split('\n');
    } catch (error) {
      if (error.code === 'ENOENT') return [];
      throw error;
    }
  }

  function listEvents(limit = 500) {
    const lim = Math.max(1, Math.min(2000, Number(limit) || 500));
    try {
      const lines = eventLines().filter(Boolean).slice(-lim);
      const out = [];
      for (const line of lines) {
        if (!line.trim()) continue;
        try {
          out.push(JSON.parse(line));
        } catch (err) {
          log('QUOTA2-EVENT-PARSE', '', err.message || String(err));
        }
      }
      return out;
    } catch (err) {
      if (err && err.code === 'ENOENT') return [];
      log('QUOTA2-EVENT-READ', '', err.message || String(err));
      return [];
    }
  }

  return {
    conf, rollIfNeeded, remainSec, remainMin,
    applyEvent, addEarned, addBonusMin, addPenaltyMin, addAdjustmentSec, consumeSec, hasEventId,
    startPause, endPause, restorePauses, isPaused, activePauses,
    flush, reload, summary, resetPool, listEvents, feynmanCount,
    state: () => p(),
  };
}
