// 「系统」模块：成长曲线（等级 / 经验 / 称号 / 成就）+ 随机性（暴击 / 开箱 / 随机惩罚）+ 消息队列
//
// 这个模块只管算法与数据，不碰进程、不碰额度。额度怎么加减由 guard.mjs 决定，
// 这里只负责回答三件事：
//   1. 这件事值多少经验、会不会升级
//   2. 抽一次奖 / 抽一次惩罚，抽到什么
//   3. 系统要说什么话，说过没有
//
// 单独成文件是为了让 guard.mjs 别再长胖，同时也方便单独跑用例（node system.mjs --case）。

import { readFileSync, writeFileSync, renameSync, unlinkSync, mkdirSync, existsSync } from 'node:fs';
import { randomInt } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// ---------- 成长曲线 ----------

// 升级所需经验：越往后越陡，但不会陡到绝望
// lv1→2 需要 80，lv10→11 约 1700，lv30→31 约 7500
export function expNeed(level) {
  const l = Math.max(1, Math.round(Number(level) || 1));
  return Math.round(80 * Math.pow(l, 1.34));
}

// 从 1 级升到 level 级一共要多少经验
export function expTotal(level) {
  let sum = 0;
  for (let i = 1; i < Math.max(1, Math.round(Number(level) || 1)); i++) sum += expNeed(i);
  return sum;
}

// 累计经验 → 等级信息
export function levelFromExp(exp) {
  let e = Math.max(0, Math.round(Number(exp) || 0));
  let level = 1;
  // 30 级封顶，再往上只加「溢出经验」，不给新等级，避免无限膨胀
  while (level < 60 && e >= expNeed(level)) {
    e -= expNeed(level);
    level += 1;
  }
  const need = expNeed(level);
  return {
    level,
    into: e,
    need,
    pct: need > 0 ? Math.min(100, (e / need) * 100) : 100,
    total: expTotal(level) + e,
  };
}

// 称号：按等级段给，名字尽量像「系统」而不是游戏
export const TITLES = [
  { min: 1, name: '见习者', mark: 'Ⅰ' },
  { min: 3, name: '学徒', mark: 'Ⅱ' },
  { min: 6, name: '熟练工', mark: 'Ⅲ' },
  { min: 10, name: '匠人', mark: 'Ⅳ' },
  { min: 15, name: '专家', mark: 'Ⅴ' },
  { min: 20, name: '大师', mark: 'Ⅵ' },
  { min: 25, name: '宗师', mark: 'Ⅶ' },
  { min: 30, name: '传奇', mark: 'Ⅷ' },
];

export function titleOf(level) {
  let cur = TITLES[0];
  for (const t of TITLES) if (level >= t.min) cur = t;
  const next = TITLES.find((t) => t.min > level) || null;
  return { ...cur, nextMin: next ? next.min : null, nextName: next ? next.name : null };
}

// ---------- 成就 ----------

// need(stats) 返回 true 即达成。stats 由 guard 每次结算时喂进来。
export const ACHIEVEMENTS = [
  { id: 'first-met', name: '初次记录', desc: '第一次留下有效学习记录', icon: '◆', need: (s) => s.metDays >= 1 },
  { id: 'streak-3', name: '三日不辍', desc: '连续 3 天留下学习记录', icon: '▣', need: (s) => s.bestStreak >= 3 },
  { id: 'streak-7', name: '七日之约', desc: '连续 7 天留下学习记录', icon: '▤', need: (s) => s.bestStreak >= 7 },
  { id: 'streak-14', name: '半月不断', desc: '连续 14 天留下学习记录', icon: '▥', need: (s) => s.bestStreak >= 14 },
  { id: 'streak-30', name: '月满', desc: '连续 30 天留下学习记录', icon: '▦', need: (s) => s.bestStreak >= 30 },
  { id: 'total-10h', name: '十小时', desc: '累计学习 10 小时', icon: '◈', need: (s) => s.totalStudyMin >= 600 },
  { id: 'total-50h', name: '五十小时', desc: '累计学习 50 小时', icon: '◉', need: (s) => s.totalStudyMin >= 3000 },
  { id: 'total-100h', name: '一百小时', desc: '累计学习 100 小时', icon: '❂', need: (s) => s.totalStudyMin >= 6000 },
  { id: 'tasks-10', name: '开始跑起来', desc: '累计完成 10 条任务', icon: '✓', need: (s) => s.tasksDone >= 10 },
  { id: 'tasks-50', name: '习惯成形', desc: '累计完成 50 条任务', icon: '✔', need: (s) => s.tasksDone >= 50 },
  { id: 'day-120', name: '一天四小时', desc: '单日学习满 120 分钟', icon: '☀', need: (s) => s.bestDayMin >= 120 },
  { id: 'perfect', name: '满分日', desc: '当天留下学习记录且任务全清', icon: '★', need: (s) => s.perfectDays >= 1 },
  { id: 'box-10', name: '手气不错', desc: '累计开箱 10 次', icon: '⬢', need: (s) => s.boxesOpened >= 10 },
  { id: 'crit', name: '暴击', desc: '第一次任务奖励暴击', icon: '⚡', need: (s) => s.crits >= 1 },
  { id: 'shield-used', name: '用掉了', desc: '第一次消耗免罚券', icon: '☂', need: (s) => s.shieldsUsed >= 1 },
  { id: 'level-5', name: '五级', desc: '等级达到 5', icon: '⑤', need: (s) => s.level >= 5 },
  { id: 'level-10', name: '十级', desc: '等级达到 10', icon: '⑩', need: (s) => s.level >= 10 },
  { id: 'level-20', name: '二十级', desc: '等级达到 20', icon: '⑳', need: (s) => s.level >= 20 },
];

// ---------- 默认规则 ----------

export const DEFAULT_SYS = {
  enabled: true,
  exp: {
    perStudyMin: 2,      // 每学习 1 分钟
    perTaskDone: 30,     // 每完成一条任务
    perDayMet: 60,       // 当天首次留下学习记录
    perStreakDay: 10,    // 每多一天连击的额外奖励
    dailyCap: 900,       // 单日经验上限，防止刷时长
  },
  crit: {
    chance: 0.15,        // 任务奖励暴击概率
    mult: 2,             // 暴击倍数
  },
  boxEvery: 3,           // 每完成 N 条任务自动开一次箱（0 = 关闭）
  // 抽奖池 v2：全部围绕「比例 / 时长 / 欠账」三件事，不再是清一色的额度券
  // kind: minute=直接给额度  item=进背包  none=空箱
  loot: [
    { key: 'mult1', name: '倍率卡（比例 +1，30 分钟）', w: 26, kind: 'item', item: 'mult1' },
    { key: 'shield', name: '免罚券 ×1', w: 18, kind: 'item', item: 'shield' },
    { key: 'guard', name: '比例保护券 ×1', w: 14, kind: 'item', item: 'guard' },
    { key: 'store', name: '时间存单（有效学时 +30 分钟）', w: 14, kind: 'item', item: 'store' },
    { key: 'min10', name: '额度卡（月度池 +10 分钟）', w: 10, kind: 'item', item: 'min10' },
    { key: 'mult2', name: '强效倍率卡（比例 +2，15 分钟）', w: 10, kind: 'item', item: 'mult2' },
    { key: 'reroll', name: '抽奖券 ×1', w: 6, kind: 'item', item: 'reroll' },
    { key: 'freeday', name: '免罚日（传说）', w: 2, kind: 'item', item: 'freeday' },
  ],
  // 未完成任务的惩罚池 v2：只罚两件事 —— 未来的兑换比例，或现在的额度
  punish: [
    { key: 'ratio', name: '降比例', w: 55, kind: 'ratio', dropTo: 0.5, days: 2 },
    { key: 'quota', name: '压额度', w: 45, kind: 'quota', min: 20 },
  ],
  notify: {
    enabled: true,
    morningHour: 10,      // 10 点还没开始就提醒
    noonHour: 14,         // 14 点仍未开始，语气加重
    eveningHour: 20,      // 20 点任务没动
    lateHour: 22,         // 22 点还没有学习记录
    entertainWarnMin: 25, // 娱乐页累计超过这个数提醒
    entertainRepeatMin: 30,
    quotaWarnPct: 15,     // 剩余低于这个百分比提醒
    quietStart: 23,       // 静默时段（不打扰睡觉）
    quietEnd: 7,
    taunt: true,          // 随机吐槽
    tauntEveryMin: 45,    // 至少隔这么久才吐槽一次
  },
};

// ---------- 存储 ----------

const EMPTY = () => ({
  exp: 0,
  level: 1,
  items: {},
  achieved: {},
  counters: {
    studyMin: 0,
    tasksDone: 0,
    metDays: 0,
    boxesOpened: 0,
    crits: 0,
    shieldsUsed: 0,
    perfectDays: 0,
    bestDayMin: 0,
    bestStreak: 0,
    dayExp: 0,
    dayKey: '',
  },
  inbox: [],
  seq: 0,
  seen: {},
  boost: null,
  lastTaunt: 0,
  lastBoxDone: 0,
  createdAt: new Date().toISOString(),
});

export function sysPath(dir) {
  return path.join(dir, 'system.json');
}

export function readSys(dir) {
  const p = sysPath(dir);
  let raw = null;
  try { raw = JSON.parse(readFileSync(p, 'utf8')); } catch { return EMPTY(); }
  if (!raw || typeof raw !== 'object') return EMPTY();
  const base = EMPTY();
  const out = { ...base, ...raw };
  out.counters = { ...base.counters, ...(raw.counters || {}) };
  out.items = { ...(raw.items || {}) };
  out.achieved = { ...(raw.achieved || {}) };
  out.inbox = Array.isArray(raw.inbox) ? raw.inbox.slice(-80) : [];
  out.seen = { ...(raw.seen || {}) };
  return out;
}

export function writeSys(dir, s) {
  const p = sysPath(dir);
  const tmp = `${p}.${process.pid}.${Date.now()}.tmp`;
  try {
    mkdirSync(path.dirname(p), { recursive: true });
    writeFileSync(tmp, JSON.stringify(s, null, 2));
    renameSync(tmp, p);
    return true;
  } catch (error) {
    try { unlinkSync(tmp); } catch (cleanupError) {
      if (cleanupError.code !== 'ENOENT') throw cleanupError;
    }
    throw error;
  }
}

export function resetSys(dir) {
  const s = EMPTY();
  writeSys(dir, s);
  return s;
}

// ---------- 道具 ----------

// 目前只有一种可用道具：经验加成卡。手动点，点完开始倒计时
export const BOOST_KEY = 'exp2';
export const BOOST_MINUTES = 30;
export const BOOST_MULT = 2;

// 当前的加成状态。boost 存在 system.json 的 s.boost 上
export function boostState(s, now = Date.now()) {
  const b = s && s.boost;
  if (!b || !b.until) return { active: false, mult: 1, msLeft: 0, gained: 0, base: 0, until: null, startedAt: null };
  const untilMs = new Date(b.until).getTime();
  const left = untilMs - now;
  return {
    active: left > 0,
    mult: left > 0 ? (Number(b.mult) || BOOST_MULT) : 1,
    msLeft: Math.max(0, left),
    gained: Number(b.gained) || 0,
    base: Number(b.base) || 0,
    until: b.until,
    startedAt: b.startedAt || null,
  };
}

// 用一个道具。返回 {ok,msg}，调用方负责写盘与播报
// ---------- 道具 v2 ----------
//
// 全部围绕三个变量设计：兑换比例、有效时长、欠账。
// 只有「比例保护券 / 免罚券 / 免罚日」是自动生效的，其余都要你主动点。

export const ITEM_META = {
  mult1: { name: '倍率卡', desc: '30 分钟内兑换比例 +1（1:2 → 1:3）', rarity: 'common', icon: '◆', use: true },
  mult2: { name: '强效倍率卡', desc: '15 分钟内兑换比例 +2（1:2 → 1:4）', rarity: 'rare', icon: '◈', use: true },
  guard: { name: '比例保护券', desc: '抽到降比例时自动抵消一次', rarity: 'rare', icon: '▣', use: false },
  shield: { name: '免罚券', desc: '跳过一天任务惩罚', rarity: 'common', icon: '☂', use: false },
  store: { name: '时间存单', desc: '立即折算 30 分钟有效学时', rarity: 'common', icon: '▤', use: true },
  min10: { name: '额度卡', desc: '月度额度池 +10 分钟', rarity: 'common', icon: '＋', use: true },
  reroll: { name: '抽奖券', desc: '立刻再开一次箱', rarity: 'common', icon: '⟳', use: true },
  freeday: { name: '免罚日', desc: '当天任务全免、比例不降', rarity: 'legend', icon: '★', use: true },
};

export const RARITY_NAME = { common: '普通', rare: '稀有', legend: '传说' };

// 当前倍率加成（道具）
export function ratioBoostOf(s, now = Date.now()) {
  const b = s && s.ratioBoost;
  if (!b || !b.until) return { active: false, add: 0, msLeft: 0, until: null };
  const left = new Date(b.until).getTime() - now;
  return {
    active: left > 0,
    add: left > 0 ? Number(b.add) || 0 : 0,
    msLeft: Math.max(0, left),
    until: b.until,
  };
}

// 用一个道具。hooks: { addEarned(min), openBox() -> {name, ...} }
// 调用方负责写盘与播报
export function useItem(s, key, now = Date.now(), hooks = {}) {
  const meta = ITEM_META[key];
  if (!meta) return { ok: false, msg: '不认识这个道具' };
  const have = Number((s.items || {})[key] || 0);
  if (have <= 0) return { ok: false, msg: `背包里没有${meta.name}` };
  if (!meta.use) return { ok: false, msg: `${meta.name}不用手动用，触发时会自动生效` };

  if (key === 'mult1' || key === 'mult2') {
    const cur = ratioBoostOf(s, now);
    if (cur.active) return { ok: false, msg: `倍率加成还在跑，还剩 ${Math.ceil(cur.msLeft / 60000)} 分钟` };
    const add = key === 'mult2' ? 2 : 1;
    const minutes = key === 'mult2' ? 15 : 30;
    s.items[key] = have - 1;
    s.ratioBoost = {
      add,
      until: new Date(now + minutes * 60000).toISOString(),
      startedAt: new Date(now).toISOString(),
    };
    return { ok: true, msg: `${meta.name}生效：${minutes} 分钟内兑换比例 +${add}` };
  }

  if (key === 'store') {
    s.items[key] = have - 1;
    // 时间存单是「有效学时」，走学习兑换口径（按当前比例折算），不是直接加额度
    const got = typeof hooks.addStudyMin === 'function' ? hooks.addStudyMin(30) : 0;
    return { ok: true, msg: `时间存单已兑现：有效学时 +30 分钟${got ? `（额度 +${got} 分钟）` : ''}`, addMin: got };
  }

  if (key === 'min10') {
    s.items[key] = have - 1;
    const got = typeof hooks.addEarned === 'function' ? hooks.addEarned(10) : 0;
    return { ok: true, msg: `额度卡已使用：月度池 +${got || 10} 分钟`, addMin: got || 10 };
  }

  if (key === 'reroll') {
    const box = typeof hooks.openBox === 'function' ? hooks.openBox() : null;
    if (!box || !box._consumedItem) s.items[key] = have - 1;
    return { ok: true, msg: box ? `再抽一次：${box.name}` : '抽奖券已用掉', box };
  }

  if (key === 'freeday') {
    s.items[key] = have - 1;
    const d = new Date(now);
    const day = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
    s.freeDay = day;
    return { ok: true, msg: '免罚日已开启：今天任务不计失败，惩罚也免了', freeDay: day };
  }

  // 兼容旧的 exp2（背包里可能还有存货）
  if (key === BOOST_KEY) {
    const cur = boostState(s, now);
    if (cur.active) return { ok: false, msg: `已经有一张在跑了，还剩 ${Math.ceil(cur.msLeft / 60000)} 分钟` };
    s.items[key] = have - 1;
    s.boost = {
      until: new Date(now + BOOST_MINUTES * 60000).toISOString(),
      startedAt: new Date(now).toISOString(),
      mult: BOOST_MULT, gained: 0, base: 0,
    };
    return { ok: true, msg: `双倍经验已开启，${BOOST_MINUTES} 分钟` };
  }

  return { ok: false, msg: '这个道具暂时没有使用效果' };
}

// 到期结算：返回到期信息（null 表示还在跑或本来就没有），调用方负责播报
export function settleBoost(s, now = Date.now()) {
  const b = s && s.boost;
  if (!b || !b.until) return null;
  if (new Date(b.until).getTime() > now) return null;
  const out = {
    gained: Number(b.gained) || 0,
    base: Number(b.base) || 0,
    startedAt: b.startedAt || null,
    until: b.until,
  };
  s.boost = null;
  return out;
}

// ---------- 经验 ----------

// 当天经验配额：日期变了就清零
function rollExpDay(s, today) {
  if (s.counters.dayKey !== today) {
    s.counters.dayKey = today;
    s.counters.dayExp = 0;
  }
}

// 加经验，返回升级信息。静默失败（超过日上限就一点不加）
export function addExp(s, n, today, sysCfg = DEFAULT_SYS) {
  rollExpDay(s, today);
  const cap = Math.max(0, Number(sysCfg.exp?.dailyCap) || 0);
  const left = Math.max(0, cap - s.counters.dayExp);
  const gained = Math.max(0, Math.min(Math.round(Number(n) || 0), left));
  if (!gained) return { gained: 0, levelUp: false, level: s.level };

  const before = levelFromExp(s.exp).level;
  s.exp += gained;
  s.counters.dayExp += gained;
  const after = levelFromExp(s.exp);
  const levelUp = after.level > before;
  s.level = after.level;
  if (after.level > (s.counters.bestLevel || 0)) s.counters.bestLevel = after.level;

  return {
    gained,
    levelUp,
    level: after.level,
    from: before,
    into: after.into,
    need: after.need,
    pct: after.pct,
  };
}

// ---------- 随机 ----------

function pickWeighted(list) {
  const pool = (list || []).filter((x) => x && Number(x.w) > 0);
  if (!pool.length) return null;
  const total = pool.reduce((a, x) => a + Number(x.w), 0);
  let r = randomInt(0, Math.max(1, Math.round(total * 1000))) / 1000;
  for (const item of pool) {
    r -= Number(item.w);
    if (r <= 0) return item;
  }
  return pool[pool.length - 1];
}

// 抽一次箱
export function rollLoot(sysCfg = DEFAULT_SYS) {
  const item = pickWeighted(sysCfg.loot);
  return item ? { ...item } : { key: 'none', name: '空箱', kind: 'none' };
}

// 抽一次惩罚
export function rollPunish(sysCfg = DEFAULT_SYS) {
  const item = pickWeighted(sysCfg.punish);
  return item ? { ...item } : { key: 'none', name: '不罚', kind: 'none' };
}

// 暴击判定
export function rollCrit(sysCfg = DEFAULT_SYS) {
  const chance = Math.max(0, Math.min(1, Number(sysCfg.crit?.chance) || 0));
  if (chance <= 0) return { crit: false, mult: 1 };
  const crit = randomInt(0, 10000) / 10000 < chance;
  return { crit, mult: crit ? Math.max(1, Number(sysCfg.crit?.mult) || 2) : 1 };
}

// ---------- 消息 ----------

export const TONES = ['info', 'good', 'warn', 'bad', 'sys'];

// 往消息流里塞一条。dedupe 不为空时，同一个 key 只出现一次（key 里通常带日期）
export function pushMsg(s, { kind = 'sys', title = '', body = '', tone = 'info', dedupe = '' }) {
  if (dedupe) {
    if (s.seen[dedupe]) return null;
    s.seen[dedupe] = true;
  }
  s.seq = (Number(s.seq) || 0) + 1;
  const item = {
    id: s.seq,
    at: new Date().toISOString(),
    kind,
    title: String(title).slice(0, 40),
    body: String(body).slice(0, 220),
    tone: TONES.includes(tone) ? tone : 'info',
  };
  s.inbox.push(item);
  if (s.inbox.length > 80) s.inbox = s.inbox.slice(-80);
  return item;
}

// 清理过期的去重键：只保留最近三天的，否则 seen 会无限涨
export function pruneSeen(s) {
  const keys = Object.keys(s.seen);
  if (keys.length < 400) return;
  const keep = {};
  const today = new Date();
  const cut = new Date(today.getTime() - 3 * 864e5).toLocaleDateString('sv-SE');
  for (const k of keys) {
    // key 形如 "morning:2026-11-24"，取日期部分比较
    const m = k.match(/(\d{4}-\d{2}-\d{2})/);
    if (!m) { keep[k] = true; continue; }
    if (m[1] >= cut) keep[k] = true;
  }
  s.seen = keep;
}

// ---------- 成就 ----------

export function evalAchievements(s) {
  const stats = {
    metDays: s.counters.metDays || 0,
    bestStreak: s.counters.bestStreak || 0,
    totalStudyMin: s.counters.studyMin || 0,
    tasksDone: s.counters.tasksDone || 0,
    bestDayMin: s.counters.bestDayMin || 0,
    perfectDays: s.counters.perfectDays || 0,
    boxesOpened: s.counters.boxesOpened || 0,
    crits: s.counters.crits || 0,
    shieldsUsed: s.counters.shieldsUsed || 0,
    level: s.level || 1,
  };
  const fresh = [];
  for (const a of ACHIEVEMENTS) {
    if (s.achieved[a.id]) continue;
    let ok = false;
    try { ok = !!a.need(stats); } catch { ok = false; }
    if (!ok) continue;
    s.achieved[a.id] = new Date().toISOString();
    fresh.push(a);
  }
  return fresh;
}

// ---------- 对外汇总 ----------

export function summaryOf(s, sysCfg = DEFAULT_SYS) {
  const lv = levelFromExp(s.exp);
  const t = titleOf(lv.level);
  const stats = {
    metDays: s.counters.metDays || 0,
    bestStreak: s.counters.bestStreak || 0,
    studyMin: s.counters.studyMin || 0,
    totalStudyMin: s.counters.studyMin || 0,
    tasksDone: s.counters.tasksDone || 0,
    bestDayMin: s.counters.bestDayMin || 0,
    perfectDays: s.counters.perfectDays || 0,
    boxesOpened: s.counters.boxesOpened || 0,
    crits: s.counters.crits || 0,
    shieldsUsed: s.counters.shieldsUsed || 0,
    level: lv.level,
  };
  return {
    level: lv.level,
    title: t.name,
    mark: t.mark,
    nextMin: t.nextMin,
    nextName: t.nextName,
    exp: lv.into,
    need: lv.need,
    pct: lv.pct,
    totalExp: lv.total,
    todayExp: s.counters.dayExp || 0,
    expCap: Number(sysCfg.exp?.dailyCap) || 0,
    items: { ...(s.items || {}) },
    boost: boostState(s),
    counters: { ...stats },
    lastBoxDone: s.lastBoxDone || 0,
    boxEvery: Number(sysCfg.boxEvery) || 0,
    achievements: ACHIEVEMENTS.map((a) => ({
      id: a.id,
      name: a.name,
      desc: a.desc,
      icon: a.icon,
      done: !!s.achieved[a.id],
      at: s.achieved[a.id] || null,
    })),
    inbox: s.inbox.slice(-40).reverse(),
    seq: s.seq,
  };
}

// ---------- 自测 ----------

if (process.argv[1] && path.basename(process.argv[1]) === 'system.mjs') {
  const args = process.argv.slice(2);
  if (args.includes('--case')) {
    let pass = 0, fail = 0;
    const ok = (c, msg) => { c ? pass++ : (fail++, console.log('× ' + msg)); };

    ok(expNeed(1) === 80, '1 级需要 80 经验');
    ok(levelFromExp(0).level === 1, '0 经验 = 1 级');
    ok(levelFromExp(expNeed(1)).level === 2, '80 经验 = 2 级');
    ok(levelFromExp(expTotal(10)).level === 10, '累计经验能回到 10 级');
    ok(titleOf(1).name === '见习者', '1 级称号');
    ok(titleOf(12).name === '匠人', '12 级称号');
    ok(titleOf(40).name === '传奇', '40 级称号');

    // 抽 2000 次，看每个奖品都出得来
    const hit = {};
    for (let i = 0; i < 2000; i++) { const x = rollLoot(DEFAULT_SYS); hit[x.key] = (hit[x.key] || 0) + 1; }
    ok(Object.keys(hit).length === DEFAULT_SYS.loot.length, '抽奖池每个都能抽到：' + JSON.stringify(hit));
    ok((hit.shield || 0) > 200 && (hit.shield || 0) < 500, '权重生效（免罚券应占约 20%）：' + hit.shield);

    const s = EMPTY();
    const r1 = addExp(s, 50, '2026-11-24');
    ok(r1.gained === 50 && !r1.levelUp, '加经验');
    const r2 = addExp(s, 100, '2026-11-24');
    ok(r2.gained === 100 && r2.levelUp, '升级触发');
    const r3 = addExp(s, 99999, '2026-11-24');
    ok(r3.gained === 750, '日上限只补到 900：' + r3.gained);
    ok(addExp(s, 100, '2026-11-24').gained === 0, '上限已满时一点不加');

    pushMsg(s, { title: 'a', body: 'b', dedupe: 'k:2026-11-24' });
    const dup = pushMsg(s, { title: 'a', body: 'b', dedupe: 'k:2026-11-24' });
    ok(dup === null, '去重生效');
    ok(s.inbox.length === 1 && s.seq === 1, '消息队列长度');

    s.counters.studyMin = 601; s.counters.tasksDone = 12;
    const fresh = evalAchievements(s);
    ok(fresh.length === 2, '成就解锁：' + fresh.map((x) => x.name).join('、'));
    ok(evalAchievements(s).length === 0, '成就不会重复解锁');

    console.log(`\n${pass} 通过 / ${fail} 失败`);
    process.exit(fail ? 1 : 0);
  }
  console.log('用法：node system.mjs --case');
}
