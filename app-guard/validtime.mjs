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

function dayOf(d = new Date()) {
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
    suspectSec: 0,      // 被判可疑而降权的秒
    updatedAt: new Date().toISOString(),
  };
}

export function createValidTime({ file, cfg = {}, log = () => {} }) {
  mkdirSync(path.dirname(file), { recursive: true });

  const conf = () => {
    const root = typeof cfg === 'function' ? cfg() : cfg;
    return { ...((root && root.quota2 && root.quota2.validMinute) || {}) };
  };
  const C = () => ({ minInputsPerMin: 2, sessionMaxMin: 45, sessionRestMin: 5, varianceCheck: true, requirePageActive: true, enabled: true, ...conf() });

  let st = null;

  function load() {
    try {
      const j = JSON.parse(readFileSync(file, 'utf8'));
      if (j && j.day === dayOf()) return j;
      // 跨天：历史由 guard 归档，这里只留一个日切痕迹
      return { ...empty(dayOf()), prevDay: j && j.day, prevValidSec: j && (j.settledSec + j.pendingSec) };
    } catch { return empty(dayOf()); }
  }

  function save() {
    if (!st) return;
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
    }
  }

  function ensure() {
    if (!st) {
      st = load();
    } else {
      const today = dayOf();
      if (st.day !== today) {
        if (st.bucket) { closeBucket(st.bucket); st.bucket = null; }
        st = { ...empty(today), prevDay: st.day, prevValidSec: st.settledSec + st.pendingSec };
        save();
      }
    }
    return st;
  }

  // 结算一个分钟桶：判定 ok 与否，把有效秒进 pending
  function closeBucket(b) {
    if (!b) return;
    const c = C();
    const enoughInputs = b.inputs >= Math.max(1, Number(c.minInputsPerMin) || 2);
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
    if (ok && suspect) st.suspectSec += b.activeSec - validSec;

    st.minutes.push({
      m: b.key, at: new Date(b.key * 60000).toISOString(),
      inputs: b.inputs, ticks: b.ticks, activeSec: Math.round(b.activeSec),
      ok, validSec, suspect,
    });
    if (st.minutes.length > 240) st.minutes = st.minutes.slice(-240);
    st.pendingSec += validSec;
    log('VALID-MINUTE', '', `输入 ${b.inputs} 次 · 活跃 ${Math.round(b.activeSec)} 秒 · 有效 ${validSec} 秒${suspect ? ' · 降权' : ''}`);
  }

  // 每轮调用。dtSec 本轮秒数；hasInput 本轮是否有新输入；pageActive 页面是否可见活跃
  function tick({ dtSec = 0, hasInput = false, pageActive = true, learning = false } = {}) {
    const s = ensure();
    const c = C();
    const now = Date.now();

    if (!c.enabled || !learning || dtSec <= 0) {
      // 离开学习上下文：连续会话清零（这样「离开一会儿」等于休息）
      if (!learning) s.sessionSec = 0;
      if (!learning && s.bucket) { closeBucket(s.bucket); s.bucket = null; }
      save();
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
      s.restUntil = now + Math.max(1, Number(c.sessionRestMin) || 5) * 60000;
      s.restCount += 1;
      log('VALID-REST', '', `连续 ${c.sessionMaxMin} 分钟，强制休息 ${c.sessionRestMin} 分钟`);
      save();
      return { counting: false, resting: true, restLeftSec: Math.round(((s.restUntil - now) / 1000)) };
    }

    const key = Math.floor(now / 60000);
    if (!s.bucket || s.bucket.key !== key) {
      closeBucket(s.bucket);
      s.bucket = { key, inputs: 0, activeSec: 0, ticks: 0 };
    }
    s.bucket.ticks += 1;
    if (hasInput) s.bucket.inputs += 1;
    // 页面不可见时只有输入才算活跃，避免「开着页面挂机」
    if (hasInput || (!c.requirePageActive || pageActive)) s.bucket.activeSec += dtSec;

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
  function settle({ forceClose = false } = {}) {
    const s = ensure();
    const currentKey = Math.floor(Date.now() / 60000);
    if (s.bucket && (forceClose || s.bucket.key < currentKey)) {
      closeBucket(s.bucket);
      s.bucket = null;
    }
    const sec = Math.max(0, Math.round(s.pendingSec));
    s.pendingSec = 0;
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
      minutes: s.minutes.slice(-30),
    };
  }

  // 事后剔除：把某个分钟从有效里去掉，扣掉已结算的部分
  function dropMinute(m) {
    const s = ensure();
    const key = Number(m);
    const idx = s.minutes.findIndex((x) => x.m === key);
    if (idx < 0) return { ok: false, msg: '找不到这一分钟' };
    const item = s.minutes[idx];
    if (!item.ok) return { ok: false, msg: '这一分钟本来就没算' };
    const back = item.validSec;
    item.ok = false;
    item.validSec = 0;
    s.settledSec = Math.max(0, s.settledSec - back);
    save();
    return { ok: true, droppedSec: back };
  }

  function reload() {
    st = null;
    return summary();
  }

  return { tick, settle, summary, dropMinute, reload, state: () => ensure() };
}
