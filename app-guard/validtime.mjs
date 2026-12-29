// 有效分钟：不靠弹窗确认的防挂机判定
//
// 思路：不要求你「回答我在」，只要求「你自然就在」。
// 一个自然分钟要被计为有效，必须同时满足：
//   1. 该分钟处在学习上下文（学习页前台 或 专注模式）
//   2. 该分钟至少有 minInputsPerMin 次有效输入（滚轮/点击/按键，鼠标移动不算）
//   3. 该分钟累计活跃时间 ≥ 30 秒
// 另加两条被动机制：连续 45 分钟强制休息 5 分钟；输入过于均匀（疑似脚本）降权。
//
// 这个模块只算「有效秒」，不碰额度。兑换由 guard.mjs 调 quota2.addEarned 完成。

import { readFileSync, writeFileSync, renameSync, unlinkSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

export function dayOf(d = new Date()) {
  const dt = d instanceof Date ? d : new Date(d);
  return dt.getFullYear() + '-' + String(dt.getMonth() + 1).padStart(2, '0') + '-' + String(dt.getDate()).padStart(2, '0');
}

function empty(day) {
  return {
    day,
    bucket: null,
    minutes: [],        // 最近 240 个分钟桶
    pendingSec: 0,      // 已判定有效、尚未结算成额度
    settledSec: 0,      // 今日已结算成额度的有效秒
    frontSec: 0,        // 今日学习上下文前台秒（对照用）
    sessionSec: 0,      // 当前连续学习秒
    restUntil: 0,       // 强制休息截止（epoch ms）
    restCount: 0,
    focusSec: 0,
    suspectSec: 0,      // 被判可疑而降权的秒
    updatedAt: new Date().toISOString(),
  };
}

export function createValidTime({ file, archive, cfg = {}, log = () => {} }) {
  mkdirSync(path.dirname(file), { recursive: true });

  const conf = () => {
    const root = typeof cfg === 'function' ? cfg() : cfg;
    return { ...((root && root.quota2 && root.quota2.validMinute) || {}) };
  };
  const C = () => ({ minInputsPerMin: 2, sessionMaxMin: 45, sessionRestMin: 5, varianceCheck: true, requirePageActive: true, enabled: true, ...conf() });

  let st = null;
  let lastSampleAt = null;
  let focusSince = null;
  let unreadableDay = null;

  // Process-local only. Minute validity is adjudicated as a whole; we cannot
  // split a still-active bucket across a decision boundary. A null point is
  // an ambiguous endpoint, not an interruption of otherwise continuous ticks.
  const timeline = [];
  let sampleGapMs = 9000;

  function recordPoint() {
    const now = Date.now();
    const last = timeline.at(-1);
    if (sampleGapMs <= 0 || lastSampleAt === null || lastSampleAt > now || now - lastSampleAt > sampleGapMs
      || unreadableDay === st.day || st.restUntil > now || st.day !== dayOf(now)
      || ![st.settledSec, st.pendingSec].every((sec) => Number.isSafeInteger(sec) && sec >= 0)
      || st.settledSec + st.pendingSec > 86400) {
      timeline.length = 0;
      return;
    }
    const total = st.settledSec + st.pendingSec;
    if (last && (now < last.atMs || now - last.atMs > sampleGapMs || total < last.total)) timeline.length = 0;
    const point = { atMs: now, total, open: !!st.bucket?.activeSec };
    if (timeline.at(-1)?.atMs === now) timeline.pop();
    timeline.push(point);
    while (timeline.length > 1024 || timeline[0].atMs < now - 15 * 60_000) timeline.shift();
  }

  function studyObservationAt(asOfMs, startedAtMs, maxGapMs = 9000) {
    const now = Date.now();
    if (![asOfMs, startedAtMs].every(Number.isSafeInteger)
      || startedAtMs > asOfMs || asOfMs > now || dayOf(startedAtMs) !== dayOf(now)
      || !Number.isFinite(maxGapMs) || maxGapMs <= 0
      || !timeline.length || timeline[0].atMs > startedAtMs
      || studySecToday(Math.min(maxGapMs, sampleGapMs)) === null) return null;
    function atBoundary(ms) {
      const i = timeline.findLastIndex((p) => p.atMs <= ms);
      const point = timeline[i];
      if (!point || ms - point.atMs > maxGapMs) return null;
      // If the next tick is active, its sampled interval may straddle ms.
      if (point.atMs < ms && timeline[i + 1]?.open) return null;
      return point.open ? (point.confirmedTotal ?? null) : point.total;
    }
    // A late poll must not substitute its current total for an earlier cutoff.
    const baseline = atBoundary(startedAtMs);
    if (baseline === null || (asOfMs > startedAtMs && timeline.at(-1).atMs < asOfMs)) return null;
    const exact = atBoundary(asOfMs);
    if (exact !== null) return { kind: 'exact', seconds: exact, throughMs: asOfMs };

    // Only the endpoint may be ambiguous. A bucket still active at the
    // cutoff cannot erase earlier closed buckets, but no part of it can be
    // counted until adjudicated. Never backfill from the poll-time total.
    const index = timeline.findLastIndex((point) => point.atMs <= asOfMs);
    const point = timeline[index];
    if (!point || asOfMs - point.atMs > maxGapMs || point.total < baseline) return null;
    let first = index;
    while (first > 0 && timeline[first - 1].total === point.total) first--;
    return {
      kind: 'lower_bound', seconds: point.total,
      throughMs: Math.max(startedAtMs, timeline[first].atMs),
    };
  }

  function studySecAt(asOfMs, startedAtMs = asOfMs, maxGapMs = 9000) {
    const result = studyObservationAt(asOfMs, startedAtMs, maxGapMs);
    return result?.kind === 'exact' ? result.seconds : null;
  }


  function load() {
    try {
      return JSON.parse(readFileSync(file, 'utf8'));
    } catch (err) {
      if (err.code !== 'ENOENT') {
        unreadableDay = dayOf();
        log('VALID-READ', '', err.message);
        return { ...empty(dayOf()), unreadable: true };
      }
      return empty(dayOf());
    }
  }

  function save() {
    if (!st) return;
    recordPoint();
    st.updatedAt = new Date().toISOString();
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
    try {
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(tmp, JSON.stringify(st, null, 2));
      renameSync(tmp, file);
    } catch (e) {
      try { unlinkSync(tmp); } catch (cleanupError) {
        if (cleanupError.code !== 'ENOENT') throw cleanupError;
      }
      log('VALID-WRITE', '', e.message);
      throw e;
    }
  }

  function ensure() {
    if (!st) st = load();
    if (st.unreadable) unreadableDay = st.day;
    const today = dayOf();
    if (st.day !== today) {
      if (st.bucket) { closeBucket(st.bucket); st.bucket = null; }
      if (unreadableDay !== st.day) archive?.(st);
      st = { ...empty(today), prevDay: st.day, prevValidSec: st.settledSec + st.pendingSec };
      save();
    }
    return st;
  }

  // 结算一个分钟桶：判定 ok 与否，把有效秒进 pending
  function closeBucket(b) {
    if (!b) return;
    const c = C();
    const requiredInputs = Math.max(1, Number(c.minInputsPerMin) || 2);
    const enoughInputs = b.inputs >= requiredInputs;
    const enoughActive = b.activeSec >= 30;
    let weight = 1;
    let suspect = false;

    // 输入过于均匀：每一轮都有输入，连续 12 个桶都这样，更像脚本而不是人
    if (c.varianceCheck && st.minutes.length >= 12) {
      const last = st.minutes.slice(-12);
      const dense = last.filter((m) => m.ticks > 0 && m.inputs / m.ticks >= 0.98).length;
      if (dense >= 12 && b.ticks > 0 && b.inputs / b.ticks >= 0.98) {
        weight = 0.7;
        suspect = true;
      }
    }

    const ok = enoughInputs && enoughActive;
    const validSec = ok ? Math.round(b.activeSec * weight) : 0;
    const focusSec = ok && b.focusSec ? Math.round(b.focusSec * weight) : 0;
    if (st.focusSec !== undefined) st.focusSec += focusSec;
    if (ok && suspect) st.suspectSec += b.activeSec - validSec;

    st.minutes.push({
      m: b.key, at: new Date(b.key * 60000).toISOString(),
      inputs: b.inputs, ticks: b.ticks, activeSec: Math.round(b.activeSec),
      ok, validSec, focusSec, suspect,
      ...(focusSec && !suspect && b.project && b.project.inputs >= requiredInputs && b.project.activeMs >= 30000 && !b.mixed ? {project:b.project} : {}),
    });
    if (st.minutes.length > 240) {
      const old = st.minutes.shift();
      if (!st.priorHours) st.priorHours = Array(24).fill(0);
      st.priorHours[new Date(old.at).getHours()] += old.validSec;
    }
    st.pendingSec += validSec;
    log('VALID-MINUTE', '', `输入 ${b.inputs} 次 · 活跃 ${Math.round(b.activeSec)} 秒 · 有效 ${validSec} 秒${suspect ? ' · 降权' : ''}`);
  }

  // 每轮调用。dtSec 本轮秒数；hasInput 本轮是否有新输入；pageActive 页面是否可见活跃
  function tick({ dtSec = 0, maxGapMs = 9000, hasInput = false, pageActive = true, learning = false, inSession = false, project = null } = {}) {
    const s = ensure();
    const c = C();
    const now = Date.now();

    const priorSampleAt = lastSampleAt;
    sampleGapMs = Number.isFinite(maxGapMs) && maxGapMs > 0 ? Math.min(maxGapMs, 60_000) : 0;
    if (lastSampleAt === null || now < lastSampleAt || now - lastSampleAt > sampleGapMs
      || dayOf(lastSampleAt) !== dayOf(now)) {
      timeline.length = 0;
      focusSince = null;
    }
    if (!inSession || !learning || !c.enabled || dtSec <= 0 || s.restUntil > now) focusSince = null;
    else if (focusSince === null) focusSince = now - Math.round(dtSec * 1000);
    lastSampleAt = c.enabled && Number.isFinite(dtSec) && dtSec > 0 ? now : null;
    if (!c.enabled || !learning || dtSec <= 0) {
      // 离开学习上下文：连续会话清零（这样「离开一会儿」等于休息）
      let dirty = false;
      if (!learning && s.sessionSec !== 0) {
        s.sessionSec = 0;
        dirty = true;
      }
      if (!learning && s.bucket) {
        closeBucket(s.bucket);
        s.bucket = null;
        dirty = true;
        // An idle close contributes no additional active time. Only the last
        // point is known to contain the entire bucket; never prorate it.
        const last = timeline.at(-1);
        if (last?.open) last.confirmedTotal = s.settledSec + s.pendingSec;
      }
      if (dirty) save();
      else recordPoint();
      return { counting: false, valid: false, reason: learning ? '未启用' : '不在学习上下文' };
    }

    s.frontSec += dtSec;

    // 强制休息
    if (s.restUntil > now) {
      save();
      return { counting: false, valid: false, resting: true, restLeftSec: Math.ceil((s.restUntil - now) / 1000) };
    }

    s.sessionSec += dtSec;
    if (s.sessionSec >= Math.max(5, Number(c.sessionMaxMin) || 45) * 60) {
      s.sessionSec = 0;
      focusSince = null;
      s.restUntil = now + Math.max(1, Number(c.sessionRestMin) || 5) * 60000;
      s.restCount += 1;
      log('VALID-REST', '', `连续 ${c.sessionMaxMin} 分钟，强制休息 ${c.sessionRestMin} 分钟`);
      save();
      return { counting: false, resting: true, restLeftSec: Math.round(((s.restUntil - now) / 1000)) };
    }

    const key = Math.floor(now / 60000);
    if (!s.bucket || s.bucket.key !== key) {
      closeBucket(s.bucket);
      s.bucket = { key, focusSec: 0, inputs: 0, activeSec: 0, ticks: 0 };
    }
    s.bucket.ticks += 1;
    if (hasInput) s.bucket.inputs += 1;
    // 页面不可见时只有输入才算活跃，避免「开着页面挂机」
    if (hasInput || (!c.requirePageActive || pageActive)) {
      s.bucket.activeSec += dtSec;
      if (inSession && s.bucket.focusSec !== undefined) s.bucket.focusSec += dtSec;
      if (project && inSession && priorSampleAt !== null && now > priorSampleAt && now - priorSampleAt <= sampleGapMs) {
        const from = Math.max(priorSampleAt, now - Math.floor(dtSec * 1000), project.since, key * 60000);
        if (from < now) {
          const bucket = s.bucket;
          if (!bucket.project) bucket.project = {...project, inputs:0, activeMs:0, ranges:[]};
          if (bucket.project.sessionId !== project.sessionId || bucket.project.version !== project.version) bucket.mixed = true;
          else {
            if (hasInput) bucket.project.inputs++;
            bucket.project.activeMs += now - from;
            bucket.project.ranges.push([from, now]);
          }
        }
      }
    }

    save();
    return {
      counting: true,
      valid: true,
      sessionSec: Math.round(s.sessionSec),
      bucketInputs: s.bucket.inputs,
      pendingSec: Math.round(s.pendingSec),
    };
  }

  // 把 pending 结算掉（guard 拿到秒数后乘比例兑换）
  function settle({ forceClose = false, wholeMinutes = false, credit } = {}) {
    const s = ensure();
    const currentKey = Math.floor(Date.now() / 60000);
    if (s.bucket && (forceClose || s.bucket.key < currentKey)) {
      closeBucket(s.bucket);
      s.bucket = null;
    }
    if (!Number.isSafeInteger(s.pendingSec) || s.pendingSec < 0) throw new RangeError('invalid pendingSec');
    let sec = wholeMinutes ? s.pendingSec - s.pendingSec % 60 : s.pendingSec;
    // 先保存本批秒数和事件 ID，避免额度已写入、学习记录尚未写入时重启重复兑换。
    if (s.creditBatch !== undefined) {
      if (!s.creditBatch || typeof credit !== 'function' || !Number.isSafeInteger(s.creditBatch.sec)
          || s.creditBatch.sec <= 0 || s.creditBatch.sec > sec || typeof s.creditBatch.id !== 'string' || !s.creditBatch.id) {
        throw new TypeError('invalid pending study credit');
      }
      sec = s.creditBatch.sec;
    }
    if (sec && credit !== undefined) {
      if (typeof credit !== 'function') throw new TypeError('credit must be a function');
      if (!s.creditBatch) s.creditBatch = { sec, id: 'study:' + randomUUID() };
      save();
      const credited = credit(sec, s.creditBatch.id);
      if (typeof credited !== 'boolean') throw new TypeError('credit must return a boolean');
      delete s.creditBatch;
      if (!credited) {
        save();
        return 0;
      }
    }
    s.pendingSec -= sec;
    s.settledSec += sec;
    save();
    return sec;
  }

  function summary() {
    const s = ensure();
    return {
      day: s.day,
      frontSec: Math.round(s.frontSec),
      validSec: Math.round(s.settledSec + s.pendingSec),
      settledSec: Math.round(s.settledSec),
      pendingSec: Math.round(s.pendingSec),
      suspectSec: Math.round(s.suspectSec),
      sessionSec: Math.round(s.sessionSec),
      resting: s.restUntil > Date.now(),
      restLeftSec: s.restUntil > Date.now() ? Math.ceil((s.restUntil - Date.now()) / 1000) : 0,
      restCount: s.restCount || 0,
      minutes: s.minutes.slice(-30).map(m => { const copy = {...m}; delete copy.project; return copy; }),
    };
  }

  // 事后剔除：把某个分钟从有效里去掉，扣掉已结算的部分
  function dropMinute(m) {
    const s = ensure();
    if (s.creditBatch) return { ok: false, msg: '请先完成待处理的学习兑换' };
    const key = Number(m);
    const idx = s.minutes.findIndex((x) => x.m === key);
    if (idx < 0) return { ok: false, msg: '找不到这一分钟' };
    const item = s.minutes[idx];
    if (!item.ok) return { ok: false, msg: '这一分钟本来就没算' };
    timeline.length = 0;
    const back = item.validSec;
    if (!Number.isSafeInteger(back) || back <= 0 || back > s.pendingSec + s.settledSec) {
      throw new RangeError('invalid minute credit');
    }
    item.ok = false;
    item.validSec = 0;
    if (item.focusSec && s.focusSec !== undefined) s.focusSec -= item.focusSec;
    const unredeemed = Math.min(back, s.pendingSec);
    s.pendingSec -= unredeemed;
    s.settledSec -= back - unredeemed;
    save();
    if (unreadableDay !== s.day) archive?.(s);
    return { ok: true, droppedSec: back };
  }

  // An idle sample is real zero progress; an absent or stale sensor is not.
  function studySecToday(maxAgeMs) {
    const now = Date.now();
    if (!C().enabled || lastSampleAt === null || !Number.isFinite(maxAgeMs)
      || lastSampleAt > now || now - lastSampleAt > maxAgeMs
      || dayOf(lastSampleAt) !== dayOf(now) || unreadableDay === dayOf(now)) return null;
    const { day, validSec, resting } = summary();
    if (day !== dayOf(now) || resting || ![st.settledSec, st.pendingSec, validSec]
      .every((sec) => Number.isSafeInteger(sec) && sec >= 0 && sec <= 86400)) return null;
    return validSec;
  }

  // Only adjudicated, uninterrupted session minutes count. Exclude partial boundary buckets.
  function continuousFocusSec(sinceMs) {
    if (!Number.isSafeInteger(sinceMs)) throw new TypeError('invalid focus start');
    if (focusSince === null || studySecToday(sampleGapMs) === null) return null;
    const start = Math.ceil(Math.max(sinceMs, focusSince) / 60000);
    let expected = Math.floor(Date.now() / 60000) - 1;
    let sec = 0;
    for (let i = st.minutes.length - 1; i >= 0 && expected >= start; i--, expected--) {
      const m = st.minutes[i];
      if (m.m !== expected || !m.ok || !m.focusSec) break;
      if (!Number.isSafeInteger(m.focusSec) || m.focusSec < 0 || m.focusSec > m.validSec) {
        throw new RangeError('invalid measured focus');
      }
      sec += m.focusSec;
    }
    return sec;
  }

  function reload() {
    timeline.length = 0;
    lastSampleAt = null;
    focusSince = null;
    unreadableDay = null;
    st = null;
    return summary();
  }

  function measurement() {
    const state = ensure();
    return C().enabled && unreadableDay !== state.day ? state : null;
  }

  return { tick, settle, summary, measurement, continuousFocusSec, studySecToday, studySecAt, studyObservationAt, dropMinute, reload, state: () => ensure() };
}
