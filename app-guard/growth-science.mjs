// StudyGuard 3.0 纯科学引擎模块（零文件 I/O，纯确定性数学与认知/行为科学模型）
// 包含：FSRS 幂律遗忘曲线、Csikszentmihalyi 心流通道、Deci & Ryan SDT 内驱力、
//      Bjork 交错学习、Kahneman 规划谬误校准、Dreyfus 五阶技能模型、
//      中英双语概念提取与个人知识星图、多引擎共振增益。

export const HOST_TITLES = [
  { min: 1, name: '初醒宿主', mark: 'Ⅰ' },
  { min: 3, name: '行者', mark: 'Ⅱ' },
  { min: 6, name: '筑基者', mark: 'Ⅲ' },
  { min: 10, name: '掌控者', mark: 'Ⅳ' },
  { min: 15, name: '破界者', mark: 'Ⅴ' },
  { min: 22, name: '宗师', mark: 'Ⅵ' },
  { min: 30, name: '传奇宿主', mark: 'Ⅶ' },
];

export const MILESTONES = [
  { id: 'awakened', icon: '✦', name: '系统觉醒', desc: '完成个人专属成长系统觉醒', check: ({ profile }) => !!profile.onboarded },
  { id: 'first-verified', icon: '◆', name: '破冰推进', desc: '首次通过实测或实质成果结算', check: ({ artifacts }) => artifacts.some((a) => a.status === 'verified' && a.trustTier !== 'self_report') },
  { id: 'feynman-pass', icon: '⚡', name: '费曼大师', desc: '首次通过 30 秒系统费曼抽查', check: ({ artifacts }) => artifacts.some((a) => a.status === 'verified' && a.trustTier === 'mastery') },
  { id: 'first-recall', icon: '◈', name: '温故知新', desc: '首次完成今日间隔回忆抽查', check: ({ artifacts }) => artifacts.some((a) => (Number(a.recallCount) || 0) >= 1) },
  { id: 'honest-self', icon: '☂', name: '诚实面对', desc: '首次诚实撤回未实际完成的记录', check: ({ artifacts }) => artifacts.some((a) => a.status === 'revoked') },
  { id: 'streak-3', icon: '▣', name: '三日成势', desc: '连续 3 天留下真实成长成果', check: ({ insights }) => (insights.streak || 0) >= 3 },
  { id: 'streak-7', icon: '▤', name: '七日共振', desc: '连续 7 天留下真实成长成果', check: ({ insights }) => (insights.streak || 0) >= 7 },
  { id: 'artifacts-10', icon: '❂', name: '十份沉淀', desc: '累计留下 10 条真实成果', check: ({ insights }) => (insights.totalArtifacts || 0) >= 10 },
  { id: 'attr-lv5', icon: '⑤', name: '初窥门径', desc: '任意成长属性达到 Lv.5', check: ({ profile }) => (profile.attributes || []).some((a) => (a.level || 1) >= 5) },
  { id: 'attr-lv10', icon: '⑩', name: '独当一面', desc: '任意成长属性达到 Lv.10', check: ({ profile }) => (profile.attributes || []).some((a) => (a.level || 1) >= 10) },
];

export const PASSIVE_PERKS = [
  {
    id: 'flow-resonance',
    name: '心流共鸣',
    effect: '实测推进结算时，额外 +10% 属性经验',
    unlockHint: '任意属性达到 Lv.2 解锁',
    check: ({ profile }) => (profile.attributes || []).some((a) => (a.level || 1) >= 2),
  },
  {
    id: 'feynman-eye',
    name: '费曼之眼',
    effect: '费曼抽查高成色奖励由 120% 提升至 130%',
    unlockHint: '通过 1 次 30 秒系统费曼追问解锁',
    check: ({ artifacts }) => artifacts.some((a) => a.status === 'verified' && a.trustTier === 'mastery'),
  },
  {
    id: 'vital-shield',
    name: '元气护盾',
    effect: '低精力状态下，推进主线实测门槛降低 25%',
    unlockHint: '累计留下 2 条真实成果解锁',
    check: ({ insights }) => (insights.totalArtifacts || 0) >= 2,
  },
  {
    id: 'streak-echo',
    name: '记忆回响',
    effect: '每日间隔回忆抽查额外 +5 EXP',
    unlockHint: '连续 3 天留下真实成果解锁',
    check: ({ insights }) => (insights.streak || 0) >= 3,
  },
  {
    id: 'craft-seal',
    name: '匠心印记',
    effect: '绑定本地文件真实改动过关时，额外 +5 分钟预算',
    unlockHint: '任意属性达到 Lv.3 解锁',
    check: ({ profile }) => (profile.attributes || []).some((a) => (a.level || 1) >= 3),
  },
];

export function evaluatePerks(ctx) {
  return PASSIVE_PERKS.map((pk) => ({
    id: pk.id,
    name: pk.name,
    effect: pk.effect,
    unlockHint: pk.unlockHint,
    active: !!pk.check(ctx),
  }));
}

export function hostTitleOf(level) {
  const lv = Math.max(1, Math.round(Number(level) || 1));
  let cur = HOST_TITLES[0];
  for (const t of HOST_TITLES) if (lv >= t.min) cur = t;
  const next = HOST_TITLES.find((t) => t.min > lv) || null;
  return { ...cur, nextMin: next ? next.min : null, nextName: next ? next.name : null };
}

export function dreyfusStageOf(level) {
  const lv = Math.max(1, Math.round(Number(level) || 1));
  if (lv >= 20) return { stage: 5, name: '宗师境', en: 'Expert' };
  if (lv >= 12) return { stage: 4, name: '炉火纯青', en: 'Proficient' };
  if (lv >= 6) return { stage: 3, name: '独当一面', en: 'Competent' };
  if (lv >= 3) return { stage: 2, name: '渐入佳境', en: 'Advanced Beginner' };
  return { stage: 1, name: '初窥门径', en: 'Novice' };
}

export function attrExpNeed(level) {
  const l = Math.max(1, Math.round(Number(level) || 1));
  return Math.round(60 * Math.pow(l, 1.28));
}

export function computeAttrLevel(totalExp) {
  let e = Math.max(0, Math.round(Number(totalExp) || 0));
  let level = 1;
  while (level < 60 && e >= attrExpNeed(level)) {
    e -= attrExpNeed(level);
    level += 1;
  }
  const need = attrExpNeed(level);
  return {
    level,
    into: e,
    need,
    pct: need > 0 ? Math.min(100, Math.round((e / need) * 100)) : 100,
    exp: Math.max(0, Math.round(Number(totalExp) || 0)),
  };
}

// FSRS-6 个性化幂律遗忘曲线：R(t, S) = (1 + factor * (t / S))^-w20（满足 R(0, S) = 1 且 R(S, S) = 0.90）
export const FSRS6_DEFAULT_DECAY = 0.2;

export function fsrsRetention(daysElapsed, stabilityDays, decay = FSRS6_DEFAULT_DECAY) {
  const t = Math.max(0, Number(daysElapsed) || 0);
  const s = Math.max(0.5, Number(stabilityDays) || 2);
  const w20 = Math.max(0.1, Math.min(0.8, Number(decay) || FSRS6_DEFAULT_DECAY));
  const factor = Math.pow(0.9, -1 / w20) - 1;
  return Math.pow(1 + factor * (t / s), -w20);
}

// FSRS-6 DSR 状态转移：支持四档评分（1=Again, 2=Hard, 3=Good, 4=Easy）、难度均值回归与同日复习平滑
export function fsrsNextState({
  stability = 2,
  difficulty = 5,
  elapsedDays = 0,
  rating,
  sameDay = false,
  desiredRetention = 0.9,
  decay = FSRS6_DEFAULT_DECAY,
} = {}) {
  if (![1, 2, 3, 4].includes(rating)) {
    throw new RangeError('FSRS-6 rating must be an integer in 1..4 (1=Again, 2=Hard, 3=Good, 4=Easy)');
  }
  const s = Math.max(0.5, Number(stability) || 2);
  const d = Math.max(1, Math.min(10, Number(difficulty) || 5));
  const t = Math.max(0, Number(elapsedDays) || 0);
  const w20 = Math.max(0.1, Math.min(0.8, Number(decay) || FSRS6_DEFAULT_DECAY));
  const targetR = Math.max(0.7, Math.min(0.97, Number(desiredRetention) || 0.9));
  const r = fsrsRetention(t, s, w20);

  // 难度更新 + 轻微向默认难度 5 均值回归，防止难度锁死
  const deltaD = -0.72 * (rating - 3);
  const nextDifficulty = Math.max(1, Math.min(10, Number((d + deltaD * (10 - d) / 9 + 0.05 * (5 - d)).toFixed(3))));

  let nextStability;
  if (sameDay || t < 1) {
    // FSRS-6 同日短间隔平滑公式：S' = S * exp(w17 * (rating - 3 + w18))
    const factor = Math.exp(0.52 * (rating - 3 + 0.2));
    nextStability = Math.max(0.5, Number((s * factor).toFixed(3)));
  } else if (rating === 1) {
    // 遗忘后重学稳定度（保留部分历史记忆痕迹，不直接归零）
    nextStability = Math.max(0.5, Number((0.42 * Math.pow(nextDifficulty, -0.3) * Math.pow(s, 0.25) * Math.exp(0.8 * (1 - r))).toFixed(3)));
  } else {
    const hardPenalty = rating === 2 ? 0.65 : 1;
    const easyBonus = rating === 4 ? 1.35 : 1;
    const gain = 1 + Math.exp(0.45) * (11 - nextDifficulty) * Math.pow(s, -0.18) * (Math.exp(0.95 * (1 - r)) - 1) * hardPenalty * easyBonus;
    nextStability = Math.max(s + 0.2, Number((s * gain).toFixed(3)));
  }

  const factor = Math.pow(0.9, -1 / w20) - 1;
  const intervalDays = Math.max(1, Math.round((nextStability / factor) * (Math.pow(targetR, -1 / w20) - 1)));
  return { stability: nextStability, difficulty: nextDifficulty, retrievability: Number(r.toFixed(4)), intervalDays };
}

// StudyGuard 4.9.1 · 实验性小数间隔遗忘曲线 Shadow 预测器（5 个全部参与运算的有效参数，与 FSRS-6 并行校准）
// 参数：[0] decayBase 衰减指数, [1] sameDayGain 同日多次复习增益, [2] difficultySlope 难度敏感度,
//      [3] subDayAlpha 小数天时间指数, [4] stabilityScale 稳定度缩放
export const MEMORY_TYPES = Object.freeze(['concept', 'coding_skill', 'reasoning', 'expression', 'project_practice']);
const MEMORY_TYPE_DECAY = Object.freeze({
  concept: 1.0,
  coding_skill: 0.86,
  reasoning: 0.9,
  expression: 0.94,
  project_practice: 0.82,
});
export const SHADOW_PREDICTOR_VERSION = 'exp-subday-v1';
export const FSRS7_DEFAULT_PARAMS = Object.freeze([0.212, 0.166, 0.08, 0.92, 1.0]);

export function fsrs7Retention(
  daysElapsed,
  stabilityDays,
  { sameDayCount = 0, difficulty = 5, memoryType = 'concept', params = FSRS7_DEFAULT_PARAMS } = {},
) {
  if (typeof daysElapsed !== 'number' || !Number.isFinite(daysElapsed) || daysElapsed < 0) {
    throw new RangeError('daysElapsed must be a non-negative finite number');
  }
  if (typeof stabilityDays !== 'number' || !Number.isFinite(stabilityDays) || stabilityDays <= 0) {
    throw new RangeError('stabilityDays must be a positive finite number');
  }
  if (typeof sameDayCount !== 'number' || !Number.isInteger(sameDayCount) || sameDayCount < 0) {
    throw new RangeError('sameDayCount must be a non-negative integer');
  }
  if (typeof difficulty !== 'number' || !Number.isFinite(difficulty) || difficulty < 1 || difficulty > 10) {
    throw new RangeError('difficulty must be a finite number in 1..10');
  }
  if (!MEMORY_TYPES.includes(memoryType)) {
    throw new TypeError(`memoryType must be one of ${MEMORY_TYPES.join(', ')}`);
  }
  if (!Array.isArray(params) || params.length !== 5) {
    throw new TypeError('FSRS shadow params must be an array of exactly 5 finite numbers');
  }
  for (let i = 0; i < 5; i++) {
    if (typeof params[i] !== 'number' || !Number.isFinite(params[i])) {
      throw new TypeError(`FSRS shadow param[${i}] must be a finite number`);
    }
  }
  const [pDecay, pSameDay, pDiffSlope, pSubDayAlpha, pStabScale] = params;
  if (pDecay <= 0 || pStabScale <= 0 || pSubDayAlpha <= 0) {
    throw new RangeError('FSRS shadow decay, subDayAlpha, and stabilityScale must be positive');
  }
  if (pSameDay < 0) {
    throw new RangeError('FSRS shadow sameDayGain must be non-negative');
  }
  const diffMod = 1 + pDiffSlope * ((difficulty - 5) / 5);
  const decayBase = Math.max(0.08, Math.min(0.85, pDecay * MEMORY_TYPE_DECAY[memoryType] * Math.max(0.5, diffMod)));
  const subDayBoost = daysElapsed < 1 && sameDayCount > 0
    ? 1 + Math.min(0.5, sameDayCount * pSameDay * 0.65)
    : 1;
  const effStability = Math.max(0.25, stabilityDays * pStabScale * subDayBoost);
  const effDays = daysElapsed < 1 ? Math.pow(daysElapsed, pSubDayAlpha) : daysElapsed;
  const factor = Math.pow(0.9, -1 / decayBase) - 1;
  const raw = Math.pow(1 + factor * (effDays / effStability), -decayBase);
  return Math.max(0.001, Math.min(0.999, Number(raw.toFixed(6))));
}

// SRS Benchmark 校准指标：Log Loss + RMSE-Bins
export function computeCalibrationMetrics(samples, { bins = 10 } = {}) {
  if (!Array.isArray(samples)) throw new TypeError('samples must be an array');
  if (!Number.isInteger(bins) || bins < 2 || bins > 50) {
    throw new RangeError('bins must be an integer between 2 and 50');
  }
  if (samples.length === 0) return { count: 0, logLoss: null, rmseBins: null };
  const eps = 1e-6;
  let logLossSum = 0;
  const buckets = Array.from({ length: bins }, () => ({ n: 0, pSum: 0, ySum: 0 }));

  for (const s of samples) {
    if (!s || typeof s !== 'object') throw new TypeError('each sample must be an object');
    const p = Number(s.prob);
    const y = Number(s.actual);
    if (!Number.isFinite(p) || p < 0 || p > 1) throw new RangeError('sample.prob must be in [0, 1]');
    if (y !== 0 && y !== 1) throw new RangeError('sample.actual must be 0 or 1');
    const pc = Math.max(eps, Math.min(1 - eps, p));
    logLossSum += -(y * Math.log(pc) + (1 - y) * Math.log(1 - pc));
    const bIdx = Math.min(bins - 1, Math.floor(p * bins));
    buckets[bIdx].n += 1;
    buckets[bIdx].pSum += p;
    buckets[bIdx].ySum += y;
  }

  let weightedSqErr = 0;
  for (const b of buckets) {
    if (b.n === 0) continue;
    const meanP = b.pSum / b.n;
    const meanY = b.ySum / b.n;
    weightedSqErr += (b.n / samples.length) * Math.pow(meanP - meanY, 2);
  }
  return {
    count: samples.length,
    logLoss: Math.round((logLossSum / samples.length) * 10000) / 10000,
    rmseBins: Math.round(Math.sqrt(weightedSqErr) * 10000) / 10000,
  };
}

export function evaluateFsrsShadow(reviewLogs = [], { minSamples = 20, predictorVersion = SHADOW_PREDICTOR_VERSION } = {}) {
  if (!Array.isArray(reviewLogs)) throw new TypeError('reviewLogs must be an array');
  if (!Number.isInteger(minSamples) || minSamples < 1) {
    throw new RangeError('minSamples must be a positive integer');
  }
  const valid = reviewLogs.filter((r) => {
    if (!r || !Number.isFinite(Number(r.fsrs6Prob)) || (r.actual !== 0 && r.actual !== 1)) return false;
    const shadowProb = r.shadowProb !== undefined ? Number(r.shadowProb) : Number(r.fsrs7Prob);
    if (!Number.isFinite(shadowProb)) return false;
    if (r.predictorVersion && r.predictorVersion !== predictorVersion) return false;
    return true;
  });
  const fsrs6 = computeCalibrationMetrics(valid.map((r) => ({ prob: Number(r.fsrs6Prob), actual: r.actual })));
  const shadow = computeCalibrationMetrics(valid.map((r) => ({ prob: Number(r.shadowProb !== undefined ? r.shadowProb : r.fsrs7Prob), actual: r.actual })));
  if (valid.length < minSamples) {
    return {
      ok: true,
      predictorVersion,
      sampleCount: valid.length,
      minSamples,
      fsrs6,
      shadow,
      fsrs7: shadow,
      deltaLogLoss: null,
      winner: 'insufficient_data',
      recommendSwitch: false,
      verdict: `样本不足（已有 ${valid.length} 条真实复习记录，需至少 ${minSamples} 条后再评估实验性小数间隔曲线 ${predictorVersion}）`,
    };
  }
  const deltaLogLoss = Math.round((shadow.logLoss - fsrs6.logLoss) * 10000) / 10000;
  const recommendSwitch = deltaLogLoss <= -0.005;
  const winner = recommendSwitch ? 'shadow_experimental' : (deltaLogLoss >= 0.005 ? 'fsrs6' : 'tie');
  return {
    ok: true,
    predictorVersion,
    sampleCount: valid.length,
    minSamples,
    fsrs6,
    shadow,
    fsrs7: shadow,
    deltaLogLoss,
    winner,
    recommendSwitch,
    verdict: recommendSwitch
      ? `实验性小数间隔曲线（${predictorVersion}）在个人历史数据上 Log Loss 降低 ${Math.abs(deltaLogLoss)}，可考虑启用 Shadow 切换`
      : `FSRS-6 与实验性小数间隔曲线（${predictorVersion}）误差接近或 FSRS-6 更优（ΔLogLoss=${deltaLogLoss}），暂保持 FSRS-6`,
  };
}

export function cosineSimilarity(vecA, vecB) {
  if (!Array.isArray(vecA) || !Array.isArray(vecB) || vecA.length === 0 || vecA.length !== vecB.length) {
    throw new TypeError('cosineSimilarity requires two non-empty numeric arrays of equal length');
  }
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < vecA.length; i++) {
    const a = Number(vecA[i]);
    const b = Number(vecB[i]);
    if (!Number.isFinite(a) || !Number.isFinite(b)) throw new TypeError('Embedding vector contains non-finite numbers');
    dot += a * b;
    normA += a * a;
    normB += b * b;
  }
  if (normA === 0 || normB === 0) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

// 混合检索 RRF 融合（BM25 + 可选本地 Embedding 向量检索）
export function fuseHybridRanking(bm25Items = [], vectorItems = [], { k = 60, bm25Weight = 1, vectorWeight = 1, limit = 10 } = {}) {
  const scores = new Map();
  const addList = (items, weight) => {
    items.forEach((item, idx) => {
      if (!item || !item.id) return;
      const cur = scores.get(item.id) || { item, rrfScore: 0 };
      cur.rrfScore += weight / (k + idx + 1);
      scores.set(item.id, cur);
    });
  };
  addList(bm25Items, bm25Weight);
  addList(vectorItems, vectorWeight);
  return [...scores.values()]
    .sort((a, b) => b.rrfScore - a.rrfScore)
    .slice(0, Math.max(1, limit))
    .map(({ item, rrfScore }) => ({ ...item, rrfScore: Number(rrfScore.toFixed(6)) }));
}

export const CIRCADIAN_SLOTS = [
  { id: '00-04', label: '深夜', start: 0, end: 4 },
  { id: '04-08', label: '晨曦', start: 4, end: 8 },
  { id: '08-12', label: '上午', start: 8, end: 12 },
  { id: '12-16', label: '午后', start: 12, end: 16 },
  { id: '16-20', label: '傍晚', start: 16, end: 20 },
  { id: '20-24', label: '夜间', start: 20, end: 24 },
];

export function tokenizeText(text) {
  const s = String(text || '').toLowerCase();
  const tokens = [];
  const enWords = s.match(/[a-z0-9_]{2,}/g) || [];
  for (const w of enWords) tokens.push(w);
  const zhRuns = s.match(/[\u4e00-\u9fa5]{2,}/g) || [];
  for (const run of zhRuns) {
    for (let i = 0; i < run.length - 1; i++) {
      tokens.push(run.slice(i, i + 2));
    }
  }
  return tokens;
}

const KG_STOP = new Set([
  '完成', '推进', '记录', '学习', '任务', '今天', '今日', '一个', '使用', '实现', '进行', '问题',
  '核心', '主要', '基础', '开始', '结束', '继续', '查看', '测试', '验证', '准备', '总结', '笔记',
  'the', 'and', 'for', 'with', 'from', 'that', 'this', 'into', 'test', 'task', 'note',
]);

export function extractConcepts(text) {
  const s = String(text || '');
  const out = [];
  const seen = new Set();
  const en = s.match(/[A-Za-z][A-Za-z0-9_-]{1,17}/g) || [];
  for (const w of en) {
    const lw = w.toLowerCase();
    if (KG_STOP.has(lw) || seen.has(lw)) continue;
    seen.add(lw);
    out.push(w.length <= 5 ? w.toUpperCase() : w);
  }
  const zhSegs = s.split(/[^a-zA-Z0-9\u4e00-\u9fa5]+|的|了|在|是|和|与|把|将|用|为|给|及|并|或|从|到|中|上|下/);
  for (const seg of zhSegs) {
    const clean = seg.replace(/[A-Za-z0-9]/g, '').trim();
    if (clean.length < 2) continue;
    const term = clean.length <= 4 ? clean : clean.slice(0, 4);
    if (KG_STOP.has(term) || seen.has(term)) continue;
    seen.add(term);
    out.push(term);
  }
  return out.slice(0, 8);
}

export function computeFlowChannel(quests, vitalState, insights, genome = null) {
  const recent = (quests.artifacts || []).slice(0, 10).filter((a) => a.status !== 'revoked');
  const vCode = (vitalState && vitalState.code) || 'unavailable';
  const baseBlock = Math.max(15, Math.min(45, Math.round((genome && Number(genome.optimalBlockMin)) || 25)));
  const selfReportRatio = recent.length
    ? recent.filter((a) => a.trustTier === 'self_report').length / recent.length
    : 0;
  const masteryRatio = recent.length
    ? recent.filter((a) => a.trustTier === 'mastery').length / recent.length
    : 0;

  if (vCode === 'low-energy' || vCode === 'high-stress' || selfReportRatio >= 0.45) {
    const lowMin = Math.max(10, Math.min(20, Math.round((baseBlock * 0.6) / 5) * 5));
    return {
      zone: 'overload',
      label: '阻力偏高 · 建议降载',
      recommendedMin: lowMin,
      advice: `当前精力或任务启动阻力偏高，系统已按进化基因将下一轮主线压低至 ${lowMin} 分钟，先进入启动态。`,
    };
  }
  if (masteryRatio >= 0.5 && (insights.streak || 0) >= 3) {
    const stretchMin = Math.min(45, baseBlock + 10);
    return {
      zone: 'stretch',
      label: '势能充沛 · 可提高挑战',
      recommendedMin: stretchMin,
      advice: `连续高成色推进，系统已基于进化基因将单轮深度拉升至 ${stretchMin} 分钟，或直接攻克阶段试炼。`,
    };
  }
  return {
    zone: 'flow',
    label: '最佳心流通道',
    recommendedMin: baseBlock,
    advice: `挑战与当前能力匹配度良好，按系统进化基因保持 ${baseBlock} 分钟单轮推进与极简成果留痕节奏。`,
  };
}

export function computeSystemTelemetry(quests, profile, insights) {
  const verified = (quests.artifacts || []).filter((a) => a && a.status !== 'revoked' && a.status !== 'dismissed');
  const protocols = quests.protocols || [];
  const trials = quests.trials || [];
  const chronicle = quests.chronicle || [];
  const attrs = profile.attributes || [];

  const protoHits = protocols.reduce((s, p) => s + (Number(p.hits) || 0), 0);
  const autonomy = Math.min(
    100,
    35 + Math.min(25, protocols.length * 8) + Math.min(25, protoHits * 5) + Math.min(15, trials.length * 8)
  );

  const recent12 = verified.slice(0, 12);
  const highQuality = recent12.filter((a) => a.trustTier === 'mastery' || a.trustTier === 'verified').length;
  const hqRatio = recent12.length ? highQuality / recent12.length : 0.5;
  const recalledCount = verified.filter((a) => (Number(a.recallCount) || 0) > 0).length;
  const competence = Math.min(
    100,
    Math.round(25 + hqRatio * 35 + Math.min(25, (insights.activeDays7 || 0) * 4) + Math.min(15, recalledCount * 5))
  );

  const expVals = attrs.map((a) => Number(a.exp) || 0);
  const maxExp = Math.max(1, ...expVals);
  const minExp = Math.min(...expVals);
  const balanceRatio = attrs.length >= 2 ? (minExp + 20) / (maxExp + 20) : 1;
  const meaning = Math.min(
    100,
    Math.round(30 + balanceRatio * 30 + Math.min(20, trials.length * 10) + Math.min(20, chronicle.length * 6))
  );

  // 香农信息熵节律规整度（Wood & Neal 2016）：跨 6 个昼夜时段的分布越集中、熵值越低，习惯秩序度越高
  let entropyBonus = 0;
  const slotCounts = [0, 0, 0, 0, 0, 0];
  let datedCount = 0;
  for (const a of verified) {
    if (!a.ts) continue;
    const dt = new Date(a.ts);
    if (Number.isNaN(dt.getTime())) continue;
    slotCounts[Math.min(5, Math.floor(dt.getHours() / 4))] += 1;
    datedCount += 1;
  }
  if (datedCount >= 4) {
    let shannonH = 0;
    for (const c of slotCounts) {
      if (c <= 0) continue;
      const p = c / datedCount;
      shannonH -= p * Math.log(p);
    }
    const regularity = Math.max(0, Math.min(1, 1 - shannonH / Math.log(6)));
    entropyBonus = Math.round(regularity * 15);
  }

  const orderIndex = Math.min(
    100,
    Math.round(
      Math.min(35, (insights.activeDays7 || 0) * 5) +
      Math.min(25, (insights.streak || 0) * 4) +
      Math.min(15, protoHits * 3) +
      Math.min(10, verified.length) +
      entropyBonus
    )
  );

  const axes = [
    { key: 'autonomy', name: '自主感', score: autonomy, tip: '建议新建 1 条 If-Then 行为契约，把规则变成自己的武器。' },
    { key: 'competence', name: '胜任感', score: competence, tip: '建议用 30 秒费曼复述结算一轮主线，收获高成色掌握感。' },
    { key: 'meaning', name: '意义感', score: meaning, tip: '建议立下 1 条阶段试炼或补齐当前短板属性，建立长期主线感。' },
  ];
  const lowest = axes.slice().sort((a, b) => a.score - b.score)[0];

  return {
    sdt: { autonomy, competence, meaning },
    orderIndex,
    lowestAxis: lowest.name,
    whisper: `内驱力诊断：「${lowest.name}」当前相对偏低（${lowest.score} 分）—— ${lowest.tip}`,
  };
}

export function buildKnowledgeGraph(quests, { maxNodes = 14 } = {}) {
  const verified = (quests.artifacts || []).filter((a) => a && a.status !== 'revoked' && a.status !== 'dismissed');
  const freq = new Map();
  const attrMap = new Map();
  const edgeMap = new Map();

  for (const a of verified) {
    const terms = extractConcepts(`${a.questTitle || ''} ${a.note || ''}`);
    for (const t of terms) {
      freq.set(t, (freq.get(t) || 0) + 1);
      if (a.attrId && !attrMap.has(t)) attrMap.set(t, a.attrId);
    }
    for (let i = 0; i < terms.length; i++) {
      for (let j = i + 1; j < terms.length; j++) {
        const pair = terms[i] < terms[j] ? `${terms[i]}||${terms[j]}` : `${terms[j]}||${terms[i]}`;
        edgeMap.set(pair, (edgeMap.get(pair) || 0) + 1);
      }
    }
  }

  // 结合词频与图论度中心性（Degree Centrality）：把连接最多跨概念突触的「枢纽概念（MOC）」推至星图核心
  const degreeMap = new Map();
  for (const [pair, w] of edgeMap.entries()) {
    const [s, t] = pair.split('||');
    degreeMap.set(s, (degreeMap.get(s) || 0) + Math.min(3, w));
    degreeMap.set(t, (degreeMap.get(t) || 0) + Math.min(3, w));
  }

  const nodes = [...freq.entries()]
    .map(([label, weight]) => ({
      id: label,
      label,
      weight,
      degree: degreeMap.get(label) || 0,
      hubScore: Math.round((weight + 0.6 * (degreeMap.get(label) || 0)) * 10) / 10,
      attrId: attrMap.get(label) || '',
    }))
    .sort((a, b) => b.hubScore - a.hubScore || b.weight - a.weight)
    .slice(0, maxNodes);

  const nodeSet = new Set(nodes.map((n) => n.id));
  const edges = [];
  for (const [pair, weight] of edgeMap.entries()) {
    const [source, target] = pair.split('||');
    if (nodeSet.has(source) && nodeSet.has(target)) {
      edges.push({ source, target, weight });
    }
  }
  edges.sort((a, b) => b.weight - a.weight);

  return { nodes, edges: edges.slice(0, 24), totalArtifacts: verified.length };
}

export function computeLearningStrategy(quests, profile) {
  const verified = (quests.artifacts || []).filter((a) => a && a.status !== 'revoked' && a.status !== 'dismissed');
  const attrs = profile.attributes || [];
  const recent3 = verified.slice(0, 3);
  if (recent3.length >= 2 && recent3[0].attrId && recent3[0].attrId === recent3[1].attrId) {
    const sameAttrId = recent3[0].attrId;
    const sameAttr = attrs.find((a) => a.id === sameAttrId);
    const streakSame = recent3.filter((a) => a.attrId === sameAttrId).length;
    // Bjork 交错学习 × Arthur 技能衰减联动：优先切换至已生锈（>=7天未练）的维度，其次选短板维度
    const alt = attrs
      .filter((a) => a.id !== sameAttrId)
      .sort((a, b) => (b.rusty ? 1 : 0) - (a.rusty ? 1 : 0) || (a.exp || 0) - (b.exp || 0))[0];
    if (alt) {
      const rustyHint = alt.rusty ? `（该维度已 ${alt.daysSincePractice} 天未演练，顺手除锈）` : '';
      return {
        mode: 'interleave',
        streakSame,
        currentAttrName: (sameAttr && sameAttr.name) || sameAttrId,
        suggestedAttrId: alt.id,
        suggestedAttrName: alt.name,
        advice: `交错学习建议：已连续 ${streakSame} 轮专注「${(sameAttr && sameAttr.name) || sameAttrId}」，下一轮切换至「${alt.name}」${rustyHint}可显著提升神经迁移与长期保持率。`,
      };
    }
  }
  return {
    mode: 'deepen',
    streakSame: 0,
    currentAttrName: '',
    suggestedAttrId: '',
    suggestedAttrName: '',
    advice: '当前维度分布均衡，可继续按主线深度推进并在结束时留下一句下次接续点（消除蔡格尼克认知残留）。',
  };
}

export function computeCalibration(quests) {
  const samples = (quests.artifacts || []).filter(
    (a) => a && a.status === 'verified' && Number(a.estMin) > 0 && Number(a.durationMin) > 0
  ).slice(0, 20);
  if (!samples.length) {
    return {
      sampleCount: 0,
      biasRatio: 1,
      accuracyPct: null,
      label: '样本采集中',
      advice: '系统正在静默对比你的预估时长与实测耗时，积累样本后自动校准规划谬误。',
    };
  }
  const ratios = samples.map((a) => Math.max(0.3, Math.min(3.0, Number(a.durationMin) / Number(a.estMin))));
  const avgRatio = ratios.reduce((s, r) => s + r, 0) / ratios.length;
  const biasRatio = Math.round(avgRatio * 100) / 100;
  const accuracyPct = Math.max(20, Math.min(100, Math.round((1 - Math.abs(1 - biasRatio)) * 100)));
  const label = biasRatio > 1.2
    ? `偏乐观 (${biasRatio}×)`
    : (biasRatio < 0.8 ? `偏保守 (${biasRatio}×)` : `校准良好 (${accuracyPct}%)`);
  const advice = biasRatio > 1.2
    ? `规划谬误提醒：你实际耗时约为预估的 ${biasRatio} 倍，系统建议给新任务多留 ${Math.round((biasRatio - 1) * 100)}% 缓冲。`
    : (biasRatio < 0.8
      ? `你通常比预估更快完成（${biasRatio}×），可适度提升单轮挑战密度。`
      : `你的时间预估准确度达 ${accuracyPct}%（基于 ${samples.length} 次实测），元认知校准极佳。`);
  return { sampleCount: samples.length, biasRatio, accuracyPct, label, advice };
}

export function computeActiveBuffs({ chronobiology, attentionCoherence, readiness, flowChannel, todayAutoStats, insights }) {
  const list = [];
  if (chronobiology && chronobiology.isGoldenNow && attentionCoherence && attentionCoherence.status === 'deep') {
    list.push({ id: 'golden-flow', name: '黄金心流共振', bonusPct: 15, desc: '黄金时段 + 深度零切屏护盾' });
  }
  if (readiness && readiness.score >= 85 && flowChannel && flowChannel.zone !== 'overload') {
    list.push({ id: 'peak-readiness', name: '状态估算奖励加成', bonusPct: 10, desc: `规则估算 ${readiness.score}/100；仅增加本系统 EXP 奖励 10%` });
  }
  if (todayAutoStats && todayAutoStats.protocolHitsToday >= 1 && (insights && (insights.streak || 0) >= 3)) {
    list.push({ id: 'discipline-aura', name: '自律护盾共鸣', bonusPct: 10, desc: '践行行为契约 + 连击成势' });
  }
  const totalBonusPct = Math.min(30, list.reduce((s, b) => s + b.bonusPct, 0));
  return { list, totalBonusPct, expMultiplier: Math.round((1 + totalBonusPct / 100) * 100) / 100 };
}

// 1) Hershfield Future-Self Continuity + 反事实未来分岔沙盘（30天 / 90天三分支推演）
export function computeTrajectorySandbox({ quests, profile, hostLevel = 1, hostTitle = null, nowMs = Date.now() }) {
  const attrs = (profile && profile.attributes) || [];
  const attrCount = Math.max(1, attrs.length);
  const currentTotalExp = attrs.reduce((s, a) => s + (Number(a.exp) || 0), 0);

  // 用指数加权移动平均（EWMA）计算近 14 日真实日均 EXP 速率（越近权重越高）
  const verified = (quests && quests.artifacts ? quests.artifacts : [])
    .filter((a) => a && a.status !== 'revoked' && a.status !== 'dismissed' && a.ts);
  let weightedExp = 0;
  let weightSum = 0;
  for (let d = 0; d < 14; d++) {
    const w = Math.pow(0.86, d);
    weightSum += w;
    const startMs = nowMs - (d + 1) * 86400_000;
    const endMs = nowMs - d * 86400_000;
    let dayExp = 0;
    for (const a of verified) {
      const ms = Date.parse(a.ts);
      if (ms > startMs && ms <= endMs) dayExp += Math.max(0, Number(a.rewardExp) || 0);
    }
    weightedExp += dayExp * w;
  }
  const rawDailyExp = weightSum > 0 ? weightedExp / weightSum : 0;
  const baselineDailyExp = Math.max(12, Math.round(rawDailyExp));
  const compoundingDailyExp = baselineDailyExp + 45; // 每天多推 1 轮 25 分钟心流
  const driftDailyExp = Math.max(4, Math.round(baselineDailyExp * 0.35));

  function projectHostLevel(extraTotalExp) {
    const perAttrGain = extraTotalExp / attrCount;
    const lvSum = attrs.reduce((s, a) => s + computeAttrLevel((Number(a.exp) || 0) + perAttrGain).level, 0);
    return Math.max(1, Math.floor(lvSum / attrCount));
  }

  function daysToLevel(targetLv, dailyExp) {
    if (!targetLv || hostLevel >= targetLv) return 0;
    const rate = Math.max(1, dailyExp);
    for (let day = 1; day <= 365; day++) {
      if (projectHostLevel(rate * day) >= targetLv) return day;
    }
    return 365;
  }

  const nextRealmLv = (hostTitle && hostTitle.nextMin) || (hostLevel + 2);
  const nextRealmName = (hostTitle && hostTitle.nextName) || `Lv.${nextRealmLv}`;

  const makeBranch = (id, label, tag, dailyExp) => {
    const lv30 = projectHostLevel(dailyExp * 30);
    const lv90 = projectHostLevel(dailyExp * 90);
    const title30 = hostTitleOf(lv30);
    const title90 = hostTitleOf(lv90);
    const daysToNext = daysToLevel(nextRealmLv, dailyExp);
    return {
      id,
      label,
      tag,
      dailyExp,
      lv30,
      realm30: title30 ? title30.name : '初醒宿主',
      lv90,
      realm90: title90 ? title90.name : '初醒宿主',
      daysToNextRealm: daysToNext,
    };
  };

  const baseline = makeBranch('baseline', '保持当前节奏', '当前惯性', baselineDailyExp);
  const compounding = makeBranch('compounding', '每日 +1 轮心流', '复利跃迁', compoundingDailyExp);
  const drift = makeBranch('drift', '惯性滑坡警告', '失速预警', driftDailyExp);
  const daysSaved = Math.max(0, baseline.daysToNextRealm - compounding.daysToNextRealm);
  const sampleDays = new Set(verified.map((a) => String(a.ts || '').slice(0, 10)).filter(Boolean)).size;
  const insufficientData = sampleDays < 5 || verified.length < 5;
  const confidence = sampleDays >= 14 ? 'high' : (sampleDays >= 5 ? 'medium' : 'insufficient');
  const calibrationNote = insufficientData
    ? `数据积累中（已采样 ${sampleDays}/5 天 · ${verified.length} 条成果，当前推演仅供参考）`
    : `基于近 14 日 ${sampleDays} 天真实留痕推演`;

  return {
    currentTotalExp,
    nextRealmName,
    nextRealmLv,
    daysSaved,
    sampleDays,
    confidence,
    insufficientData,
    calibrationNote,
    headline: insufficientData
      ? `数据积累中（${sampleDays}/5 天）：继续留痕后将解锁高精度 30/90 天轨迹推演`
      : (daysSaved > 0
        ? `每天多推 1 轮 25 分钟心流，晋升「${nextRealmName}」可提前 ${daysSaved} 天`
        : `当前速率已极快，稳步推进即可跨入「${nextRealmName}」`),
    branches: [baseline, compounding, drift],
  };
}

// 2) Burt 结构洞检测 + 跨领域顿悟引擎（发现知识星图中尚未连线的跨属性高价值概念对）
export function computeEpiphanyBridges({ quests, profile, knowledgeGraph }) {
  const verified = (quests && quests.artifacts ? quests.artifacts : [])
    .filter((a) => a && a.status !== 'revoked' && a.status !== 'dismissed');
  if (verified.length < 2) return [];

  const attrMap = new Map(((profile && profile.attributes) || []).map((a) => [a.id, a.name]));
  const conceptAttrs = new Map(); // concept -> Map<attrId, count>
  for (const a of verified) {
    const attrId = a.attrId || 'craft';
    const concepts = extractConcepts(`${a.questTitle || ''} ${a.note || ''}`);
    for (const c of concepts) {
      if (!conceptAttrs.has(c)) conceptAttrs.set(c, new Map());
      const m = conceptAttrs.get(c);
      m.set(attrId, (m.get(attrId) || 0) + 1);
    }
  }

  // 每个概念归属其最高频属性
  const ranked = [];
  for (const [concept, m] of conceptAttrs.entries()) {
    let bestAttr = '';
    let bestCount = 0;
    let total = 0;
    for (const [aid, cnt] of m.entries()) {
      total += cnt;
      if (cnt > bestCount) { bestCount = cnt; bestAttr = aid; }
    }
    if (bestAttr && total >= 1) ranked.push({ concept, attrId: bestAttr, weight: total });
  }
  ranked.sort((a, b) => b.weight - a.weight);

  const edgeSet = new Set();
  for (const e of (knowledgeGraph && knowledgeGraph.edges) || []) {
    edgeSet.add(`${e.source}||${e.target}`);
    edgeSet.add(`${e.target}||${e.source}`);
  }

  const bridges = [];
  const usedConcepts = new Set();
  for (let i = 0; i < Math.min(ranked.length, 24); i++) {
    for (let j = i + 1; j < Math.min(ranked.length, 24); j++) {
      const a = ranked[i];
      const b = ranked[j];
      if (a.attrId === b.attrId) continue;
      if (usedConcepts.has(a.concept) || usedConcepts.has(b.concept)) continue;
      if (edgeSet.has(`${a.concept}||${b.concept}`)) continue;
      const attrAName = attrMap.get(a.attrId) || a.attrId;
      const attrBName = attrMap.get(b.attrId) || b.attrId;
      bridges.push({
        id: `epi_${a.concept}_${b.concept}`.slice(0, 40),
        conceptA: a.concept,
        conceptB: b.concept,
        attrA: a.attrId,
        attrB: b.attrId,
        attrAName,
        attrBName,
        score: a.weight + b.weight,
        prompt: `你在「${attrAName}」沉淀了【${a.concept}】，在「${attrBName}」沉淀了【${b.concept}】——试着用 1 句话把前者的结构迁移到后者，打通这条跨界突触。`,
      });
      usedConcepts.add(a.concept);
      usedConcepts.add(b.concept);
      if (bridges.length >= 2) return bridges;
    }
  }
  return bridges;
}

// 3) Nahum-Shani JITAI 心魔雷达：在分心破防前实时计算脆弱度风险指数（0-100），并受进化基因 focusSensitivity 闭环调制
export function computeRelapseRadar({ now = new Date(), readiness = null, attentionCoherence = null, chronobiology = null, dormancy = null, insights = null, genome = null }) {
  let hazard = 12;
  const triggers = [];
  const hour = now.getHours();
  const sens = Math.max(0.8, Math.min(1.4, Number(genome && genome.focusSensitivity) || 1));

  if (hour >= 22 || hour < 2) {
    hazard += Math.round(22 * sens);
    triggers.push('深夜自控力低谷窗');
  } else if (hour >= 20) {
    hazard += Math.round(10 * sens);
    triggers.push('晚间疲劳高发期');
  }

  if (readiness && Number.isFinite(readiness.score)) {
    if (readiness.score < 55) {
      hazard += 25;
      triggers.push(`状态规则估算偏低 (${readiness.score}/100)`);
    } else if (readiness.score < 70) {
      hazard += 10;
      triggers.push(`状态规则估算略低 (${readiness.score}/100)`);
    }
  }

  if (attentionCoherence && attentionCoherence.status === 'fragmented') {
    hazard += Math.round(28 * sens);
    triggers.push(`近 30 分切屏碎片化 (${attentionCoherence.switches30m || 0} 次)`);
  } else if (attentionCoherence && (attentionCoherence.switches30m || 0) >= 3) {
    hazard += Math.round(14 * sens);
    triggers.push(`切屏频率抬头 (${attentionCoherence.switches30m} 次)`);
  }

  if (chronobiology && chronobiology.ultradianAlert) {
    hazard += 20;
    triggers.push(`连续专注已达 ${chronobiology.continuousFocusMin || 90} 分（超日负荷）`);
  }

  if (dormancy && dormancy.dormant) {
    hazard += 18;
    triggers.push(`已连续 ${dormancy.daysIdle} 天静默休眠`);
  }

  const todayCount = insights && Array.isArray(insights.last7Days) && insights.last7Days.length
    ? (insights.last7Days[insights.last7Days.length - 1].count || 0)
    : 0;
  if (hour >= 19 && todayCount === 0 && insights && (insights.streak || 0) >= 2) {
    hazard += 12;
    triggers.push(`连击 ${insights.streak} 天尚未护签`);
  }

  const hazardScore = Math.max(5, Math.min(98, Math.round(hazard)));
  const level = hazardScore >= 68 ? 'critical' : (hazardScore >= 42 ? 'rising' : 'calm');
  const label = level === 'critical' ? '心魔高危预警' : (level === 'rising' ? '注意力波动抬头' : '心境平稳');

  let countermeasure = { action: 'none', label: '保持当前心流', reason: '当前状态稳健，无需干预' };
  if (level !== 'calm') {
    if ((chronobiology && chronobiology.ultradianAlert) || (readiness && readiness.score < 55)) {
      countermeasure = { action: 'breathing_reset', label: '立即生理叹息 60s', reason: '系统状态估算偏低，先休整再决策' };
    } else if (attentionCoherence && attentionCoherence.status === 'fragmented') {
      countermeasure = { action: 'protocol_shield', label: '启动 If-Then 契约护盾', reason: '切屏前用 10 秒行为契约阻断滑坡' };
    } else {
      countermeasure = { action: 'micro_start', label: '10 分钟微启动破冰', reason: '用极低阻力动作击穿拖延惯性' };
    }
  }

  return { hazardScore, level, label, triggers: triggers.slice(0, 3), countermeasure };
}

// 4) Goal-Gradient & 身份驱动隐藏任务生成器（根据真实上下文自动触发稀缺隐藏任务）
export function computeHiddenQuest({ profile, quests, dormancy = null, epiphanyBridges = [], chronobiology = null, today = '' }) {
  const existing = (quests && quests.events ? quests.events : []).find((e) => e && e.isHiddenQuest && e.date === today);
  if (existing) {
    return { available: false, accepted: true, eventId: existing.id, title: existing.title, status: existing.status };
  }

  const attrs = (profile && profile.attributes) || [];
  // 优先级 1：Goal-Gradient 临门突破（某属性距升级 <= 30 EXP）
  const nearAttr = attrs.find((a) => {
    const gap = Math.max(0, (Number(a.nextNeed) || 100) - (Number(a.inLevelExp) || 0));
    return (Number(a.exp) || 0) > 0 && gap > 0 && gap <= 30;
  });
  if (nearAttr) {
    const gap = Math.max(1, (Number(nearAttr.nextNeed) || 100) - (Number(nearAttr.inLevelExp) || 0));
    return {
      available: true,
      accepted: false,
      code: 'near_levelup',
      badge: '临门突破 · 隐藏任务',
      title: `破境冲刺：为「${nearAttr.name}」补齐最后 ${gap} EXP 晋升 Lv.${(nearAttr.level || 1) + 1}`,
      desc: `目标梯度窗口已打开，只需推进 15 分钟即可触发属性破境与编年史铭刻`,
      attrId: nearAttr.id,
      estMin: 15,
      rewardMin: 15,
      rewardExp: Math.max(35, gap + 10),
    };
  }

  // 优先级 2：休眠唤醒隐藏任务
  if (dormancy && dormancy.dormant) {
    const firstAttr = attrs[0] || { id: 'focus', name: '专注力' };
    return {
      available: true,
      accepted: false,
      code: 'comeback_awakening',
      badge: '重燃星火 · 隐藏任务',
      title: `破冰重启：低阻力推进 10 分钟立即唤醒全部共鸣增益`,
      desc: `不翻旧账，完成这 10 分钟即可解除 ${dormancy.daysIdle} 天休眠状态并获得双倍回归鼓舞`,
      attrId: firstAttr.id,
      estMin: 10,
      rewardMin: 15,
      rewardExp: 45,
    };
  }

  // 优先级 3：跨界顿悟隐藏任务
  if (epiphanyBridges && epiphanyBridges.length > 0) {
    const b = epiphanyBridges[0];
    return {
      available: true,
      accepted: false,
      code: 'epiphany_bridge',
      badge: '跨界顿悟 · 隐藏任务',
      title: `突触连接：将【${b.conceptA}】与【${b.conceptB}】写成 1 句跨界洞察`,
      desc: b.prompt,
      attrId: b.attrA,
      estMin: 10,
      rewardMin: 12,
      rewardExp: 45,
    };
  }

  // 优先级 4：黄金窗闪电突击
  if (chronobiology && chronobiology.isGoldenNow) {
    const weakest = attrs.slice().sort((a, b) => (a.exp || 0) - (b.exp || 0))[0] || { id: 'focus', name: '专注力' };
    return {
      available: true,
      accepted: false,
      code: 'golden_blitz',
      badge: '黄金天时 · 隐藏任务',
      title: `天时突击：趁黄金窗为短板「${weakest.name}」推进 20 分钟`,
      desc: `当前正处于你的实证黄金效率窗，此时补短板收益最高`,
      attrId: weakest.id,
      estMin: 20,
      rewardMin: 18,
      rewardExp: 50,
    };
  }

  return null;
}

// 5) Ericsson 刻意练习 + T型能力拓扑：动态宿主天命流派与三阶技能树判定
export function computeHostArchetype({ profile, quests, chronobiology = null, insights = null }) {
  const attrs = (profile && profile.attributes) || [];
  const verified = (quests && quests.artifacts ? quests.artifacts : [])
    .filter((a) => a && a.status !== 'revoked' && a.status !== 'dismissed');
  const epiphanies = verified.filter((a) => a.evidenceType === 'epiphany').length;
  const protoHits = (quests && quests.protocols ? quests.protocols : []).reduce((s, p) => s + (Number(p.hits) || 0), 0);
  const sorted = attrs.slice().sort((a, b) => (Number(b.exp) || 0) - (Number(a.exp) || 0));
  const top = sorted[0] || { id: 'focus', name: '专注力', level: 1, exp: 0 };
  const totalExp = attrs.reduce((s, a) => s + (Number(a.exp) || 0), 0);
  const activeAttrCount = attrs.filter((a) => (Number(a.exp) || 0) >= 30).length;

  // T-Shaped 指数：纵深（最高属性等级）× 广度（已激活属性占比 + 跨界顿悟加成）
  const depthScore = Math.min(100, (top.level || 1) * 18);
  const breadthScore = Math.min(100, Math.round((activeAttrCount / Math.max(1, attrs.length)) * 80) + epiphanies * 10);
  const tShapeIndex = Math.round(depthScore * 0.55 + breadthScore * 0.45);

  const goldenId = chronobiology && chronobiology.goldenSlot ? chronobiology.goldenSlot.id : '';
  let id = 'steady-runner';
  let name = '稳健长跑者';
  let aura = '持续复利 · 稳扎稳打';
  let desc = '以可持续节律积累真实成果，抗波动能力强。';

  if (epiphanies >= 2 || (activeAttrCount >= 3 && breadthScore >= 75)) {
    id = 'cross-alchemist';
    name = '跨界炼金师';
    aura = '结构洞桥接 · 融会贯通';
    desc = '擅长在不同成长维度之间打通突触，产出高杠杆跨界洞察。';
  } else if (protoHits >= 5 && (insights && (insights.streak || 0) >= 3)) {
    id = 'order-guardian';
    name = '秩序守护者';
    aura = '契约护盾 · 抗熵稳态';
    desc = '习惯用 If-Then 行为契约主动管理注意力，心境极稳。';
  } else if (goldenId === '08-12' || goldenId === '05-08') {
    id = 'dawn-architect';
    name = '晨光建筑师';
    aura = '晨间高能 · 先攻主线';
    desc = '黄金效率集中在上午高皮质醇窗口，适合一早拿下最难核心任务。';
  } else if (goldenId === '20-24') {
    id = 'night-breaker';
    name = '深夜破壁者';
    aura = '静夜深度 · 心流攻坚';
    desc = '夜间干扰最少时创造力爆发，注意搭配超日节律与睡眠护盾。';
  } else if (top.level >= 3) {
    id = 'craft-master';
    name = `${top.name}专精者`;
    aura = `单点破局 · ${top.name} Lv.${top.level}`;
    desc = `已在「${top.name}」建立明显纵深优势，可逐步横向延展形成 T 型护城河。`;
  }

  const skillTree = [
    { tier: 1, name: 'Ⅰ 筑基稳态', unlocked: verified.length >= 3, req: '累计 3 条实证成果', progress: Math.min(100, Math.round((verified.length / 3) * 100)) },
    { tier: 2, name: 'Ⅱ 跨界融通', unlocked: activeAttrCount >= 2 && (epiphanies >= 1 || totalExp >= 200), req: '激活 ≥2 维度且完成 1 次顿悟或 200 EXP', progress: Math.min(100, Math.round(((Math.min(2, activeAttrCount) / 2) * 50) + (epiphanies >= 1 ? 50 : Math.min(50, (totalExp / 200) * 50)))) },
    { tier: 3, name: 'Ⅲ 宗师心流', unlocked: top.level >= 5 && (insights && (insights.streak || 0) >= 7), req: '任一维度 Lv.5 且连击 ≥7 天', progress: Math.min(100, Math.round((Math.min(5, top.level) / 5) * 50 + (Math.min(7, (insights && insights.streak) || 0) / 7) * 50)) },
  ];

  return { id, name, aura, desc, depthScore, breadthScore, tShapeIndex, skillTree };
}

// 6) Flavell / Fleming 元认知个人法则提取器：从宿主真实历史中提炼 3 条「宿主个人使用说明书」
export function computeCognitiveFingerprint({ quests, profile, calibration = null, chronobiology = null, insights = null }) {
  const laws = [];
  const verified = (quests && quests.artifacts ? quests.artifacts : [])
    .filter((a) => a && a.status !== 'revoked' && a.status !== 'dismissed');

  // 法则 1：黄金节律法则
  if (chronobiology && chronobiology.goldenSlot && chronobiology.goldenSlot.label) {
    laws.push({
      id: 'law_circadian',
      title: '黄金认知窗法则',
      text: `你的高成色产出最集中在「${chronobiology.goldenSlot.label}」，将最难主线排在此窗口事半功倍。`,
    });
  } else {
    laws.push({
      id: 'law_circadian',
      title: '节律探索期',
      text: '系统正在采集你不同时段的心流密度，再累积 3 条成果即可锁定专属黄金认知窗。',
    });
  }

  // 法则 2：时间校准与单轮块法则
  if (calibration && calibration.sampleCount >= 2) {
    laws.push({
      id: 'law_calibration',
      title: '规划校准法则',
      text: calibration.advice || `你的时间预估准确度为 ${calibration.accuracyPct}%。`,
    });
  } else {
    const optMin = (profile && profile.genome && profile.genome.optimalBlockMin) || 25;
    laws.push({
      id: 'law_calibration',
      title: '最佳心流块法则',
      text: `当前系统基因锁定你的最佳单轮专注块为 ${optMin} 分钟，完成后顺势留 1 句成果即可形成正循环。`,
    });
  }

  // 法则 3：成色与抗脆弱法则
  const masteryCount = verified.filter((a) => a.trustTier === 'mastery' || a.evidenceType === 'epiphany').length;
  const masteryPct = verified.length ? Math.round((masteryCount / verified.length) * 100) : 0;
  const streak = (insights && insights.streak) || 0;
  laws.push({
    id: 'law_mastery',
    title: '深度输出与抗脆弱法则',
    text: verified.length >= 3
      ? `你的高成色深度输出占比达 ${masteryPct}%（当前连击 ${streak} 天）；保持「先推进 10 分钟再求完美」能最大程度维持复利。`
      : '每次推进结束用大白话写下 1 句收获，记忆留存率与费曼过关率会显著跃升。',
  });

  const insufficientData = verified.length < 5;
  const confidence = verified.length >= 15 ? 'high' : (verified.length >= 5 ? 'medium' : 'insufficient');
  const calibrationNote = insufficientData
    ? `样本积累中（已采集 ${verified.length}/5 条真实成果，暂以通用认知基线提示）`
    : `基于 ${verified.length} 条真实成长留痕归纳`;
  return { laws, sampleSize: verified.length, confidence, insufficientData, calibrationNote };
}

// 7) 奖赏刺激与专注行为估算；不测量多巴胺或其他生理指标
export function computeDopamineBaseline({ quotaSummary = null, attentionCoherence = null, todayAutoStats = null, quests = null, today = '' }) {
  let purity = 82;
  const factors = [];

  const hasQuotaData = Boolean(quotaSummary && (
    (quotaSummary.todaySpentSec != null && Number.isFinite(Number(quotaSummary.todaySpentSec)))
    || (quotaSummary.spentMin != null && Number.isFinite(Number(quotaSummary.spentMin)))
  ));
  const spentMin = quotaSummary && quotaSummary.todaySpentSec != null && Number.isFinite(Number(quotaSummary.todaySpentSec))
    ? Math.round(Number(quotaSummary.todaySpentSec) / 60)
    : (quotaSummary && quotaSummary.spentMin != null && Number.isFinite(Number(quotaSummary.spentMin)) ? Number(quotaSummary.spentMin) : 0);
  if (hasQuotaData) {
    if (spentMin > 90) {
      purity -= 24;
      factors.push(`今日娱乐消耗较高 (${spentMin} 分)`);
    } else if (spentMin > 45) {
      purity -= 10;
      factors.push(`娱乐适度 (${spentMin} 分)`);
    } else {
      purity += 6;
      factors.push('今日娱乐消耗较低');
    }
  }

  if (attentionCoherence && attentionCoherence.status === 'fragmented') {
    purity -= 22;
    factors.push(`高频切屏扰动 (${attentionCoherence.switches30m || 0} 次)`);
  } else if (attentionCoherence && attentionCoherence.status === 'deep') {
    purity += 10;
    factors.push('检测到深度专注行为');
  }

  const deepBlocks = (todayAutoStats && Number(todayAutoStats.ambientBlocks)) || 0;
  if (deepBlocks >= 2) {
    purity += 8;
    factors.push(`完成无感专注 ${deepBlocks} 轮`);
  }

  if (quests && quests.lastNeuralResetDate === today) {
    purity += 6;
    factors.push('已记录呼吸休整');
  }

  const score = Math.max(15, Math.min(100, Math.round(purity)));
  const state = score >= 80 ? 'high-sensitivity' : (score >= 55 ? 'balanced' : 'overstimulated');
  const hasObservedSignals = hasQuotaData
    || deepBlocks > 0
    || !!(attentionCoherence && ['deep', 'fragmented'].includes(attentionCoherence.status))
    || !!(quests && quests.lastNeuralResetDate === today);
  const confidence = hasObservedSignals ? 'medium' : 'insufficient';
  const insufficientData = !hasObservedSignals;
  const label = insufficientData ? '待采样' : (state === 'high-sensitivity' ? '估算偏高' : (state === 'balanced' ? '估算中等' : '估算偏低'));
  const advice = insufficientData
    ? '今日行为数据不足，暂不生成估分。'
    : (state === 'high-sensitivity'
      ? '行为估算分偏高，仅反映已采集记录；未测量多巴胺或大脑敏感度。可以尝试推进核心任务。'
      : (state === 'balanced'
        ? '按今日行为记录估算，刺激与专注节律相对平稳；这不是生理测量。保持先产出后娱乐即可。'
        : '按今日娱乐时长与切屏情况估算，刺激暴露可能偏高；这不是多巴胺测量。可先离屏休息 10 分钟，由你决定是否执行。'));
  const calibrationNote = insufficientData
    ? '今日尚无足够行为采样，暂不显示默认分数'
        : '按已采集行为记录估算，非生理测量';

  return { score, state, label, advice, factors: factors.slice(0, 3), confidence, insufficientData, calibrationNote };
}

// 8) 自然语言时间与作息约束解析器（主动智能裁决底座：支持 23:00前休息 / 6:00起 / 21点半前完成 / 睡满7小时）
export function parseTimeConstraint(title = '') {
  const raw = String(title || '').trim();
  if (!raw) return null;

  // 匹配 HH:MM / HH：MM / HH点MM / HH点半 / HH点
  const clockMatch = raw.match(/([01]?\d|2[0-3])\s*(?:[:：]\s*([0-5]\d)|点\s*(半|[0-5]?\d分?)?)/);
  if (clockMatch) {
    const hour = Number(clockMatch[1]);
    let minute = 0;
    if (clockMatch[2] != null) {
      minute = Number(clockMatch[2]);
    } else if (clockMatch[3]) {
      minute = clockMatch[3] === '半' ? 30 : Math.min(59, parseInt(clockMatch[3], 10) || 0);
    }
    const label = `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
    const isSleep = /睡|休息|入睡|熄灯|躺下|放下手机|关机|上床/.test(raw);
    const isWake = /起|早起|起床|醒|苏醒/.test(raw);
    const isDeadline = /前|之前|截止|以前|内/.test(raw);

    if (isSleep) return { kind: 'sleep_before', hour, minute, label };
    if (isWake) return { kind: 'wake_by', hour, minute, label };
    if (isDeadline) return { kind: 'deadline_before', hour, minute, label };
    // 若仅有清晨时间点（04:00-09:00）且含起/醒之外无动词，不做误判；仅明确匹配上述三类
    return null;
  }

  // 匹配纯睡眠时长约束（如「保证睡眠 7 小时」「睡满 7.5 小时」）
  const durMatch = raw.match(/(?:睡|睡眠)[^\d]{0,6}(\d(?:\.\d)?)\s*(?:小时|h|H)/);
  if (durMatch) {
    const minHours = Math.max(4, Math.min(12, Number(durMatch[1]) || 7));
    return { kind: 'sleep_duration', minHours, label: `睡眠 ≥${minHours}h` };
  }
  return null;
}

// 计算从 createdMs 开始的下一个目标截止时间戳（如晚 19:20 立下「6:00起」，截止时间为次日 06:00）
export function computeNextDeadlineMs(constraint, createdMs) {
  if (!constraint || constraint.hour == null) return 0;
  const base = new Date(Number(createdMs) || Date.now());
  const target = new Date(base.getFullYear(), base.getMonth(), base.getDate(), constraint.hour, constraint.minute || 0, 0, 0);
  if (target.getTime() <= base.getTime()) {
    target.setDate(target.getDate() + 1);
  }
  return target.getTime();
}
