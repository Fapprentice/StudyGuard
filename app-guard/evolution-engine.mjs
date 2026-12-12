// StudyGuard 4.0 自主进化核心引擎（纯本地、零依赖、可验证、可回滚）
// 架构依据：
//   1. ACL 2025 LLM + Thompson Sampling (TS) 混合型 JITAI：
//      为每个 (精力×时段) 上下文维护 5 大干预动作臂的 Beta(alpha, beta) 后验胜率分布，
//      通过 10 分钟后的客观有效学习秒数增量自动结算 Reward ∈ {0, 1}，彻底杜绝自我确认偏误。
//   2. Life-Context Memory（生活事件记忆层）：
//      记住带 TTL 的阶段性状态（生病/出差/赶 DDL），自动过滤高压干预、防止错误归因。
//   3. 分级自主执行 + 演化审计日志（evolution-log.jsonl）+ 一键回滚：
//      低风险微调（心流 ±5min / 策略权重更新）全自动生效并留存 before/after 快照，支持随时撤销。

import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export const ACTION_ARMS = [
  { id: 'icebreaker_2m', name: '2分钟破冰微步', intensity: 'low', desc: '给出一个极低摩擦的 2 分钟起步微动作' },
  { id: 'feynman_unlock', name: '30秒费曼换娱乐', intensity: 'medium', desc: '用 1 道贴合进度的费曼回忆换取 10 分钟放行' },
  { id: 'breath_60s', name: '60秒生理叹息重置', intensity: 'low', desc: '两次吸气一次长呼，快速平复冲动与焦虑' },
  { id: 'contract_nudge', name: 'If-Then 契约提醒', intensity: 'medium', desc: '弹出你亲手铸造的行为契约并记录践行' },
  { id: 'silent_observe', name: '静默观察防脱敏', intensity: 'none', desc: '本次不打扰，避免高频提醒引发习惯性忽略' },
];

const ARM_MAP = new Map(ACTION_ARMS.map((a) => [a.id, a]));
const EXPERIENCE_RESPONSES = ['continued_study', 'planned_rest', 'output_only', 'declined_reminder'];

// 标准正态采样（Box-Muller）
function sampleNormal(rng = Math.random) {
  let u = 0;
  let v = 0;
  while (u <= 1e-12) u = rng();
  while (v <= 1e-12) v = rng();
  return Math.sqrt(-2.0 * Math.log(u)) * Math.cos(2.0 * Math.PI * v);
}

// Marsaglia & Tsang Gamma(shape, 1) 采样
function sampleGamma(shape, rng = Math.random) {
  const k = Math.max(0.05, Number(shape) || 1);
  if (k < 1) {
    let u = rng();
    while (u <= 1e-12) u = rng();
    return sampleGamma(k + 1, rng) * Math.pow(u, 1 / k);
  }
  const d = k - 1 / 3;
  const c = 1 / Math.sqrt(9 * d);
  for (let i = 0; i < 64; i++) {
    let x = sampleNormal(rng);
    let v = 1 + c * x;
    if (v <= 0) continue;
    v = v * v * v;
    const u = rng();
    if (u < 1 - 0.0331 * (x * x) * (x * x)) return d * v;
    if (Math.log(Math.max(1e-12, u)) < 0.5 * x * x + d * (1 - v + Math.log(v))) return d * v;
  }
  return d;
}

export function sampleBeta(alpha, beta, rng = Math.random) {
  const x = sampleGamma(alpha, rng);
  const y = sampleGamma(beta, rng);
  const sum = x + y;
  return sum > 0 ? x / sum : 0.5;
}

export function deriveContextKey({ vitalState = 'steady', hour = new Date().getHours() } = {}) {
  const v = ['optimal', 'high'].includes(vitalState)
    ? 'high'
    : (['low-energy', 'high-stress', 'low'].includes(vitalState) ? 'low' : 'steady');
  const h = Number(hour);
  const slot = h < 12 ? 'morning' : (h < 19 ? 'afternoon' : 'evening');
  return `${v}_${slot}`;
}

export function createEvolutionEngine({
  dataDir,
  GROWTH = null,
  getStudySecToday = () => 0,
  emitSystemPulse = () => {},
  rng = Math.random,
} = {}) {
  const stateFile = path.join(dataDir, 'evolution-state.json');
  const logFile = path.join(dataDir, 'evolution-log.jsonl');
  let state = loadState();

  function defaultState() {
    return {
      version: 2,
      bandits: {}, // { [contextKey]: { [armId]: { alpha, beta, pulls, rewards } } }
      pendingEpisodes: [], // [{ id, contextKey, armId, startedAtMs, baselineStudySec, evaluateAfterMs }]
      settledEpisodes: [],
      claimedArtifactIds: [],
      delayedEvaluations: [], // 4.2 延迟真实成长评价队列（产出/掌握/迁移）
      experienceFeedback: [],
      lifeContexts: [], // [{ id, label, mode: 'gentle_override'|'sprint'|'note', expiresAtMs, createdAt }]
      skills: [], // Voyager 高胜率个人技能库 [{ id, name, kind, winRatePct, pulls, promotedAt }]
      historyCount: 0,
      updatedAt: '',
    };
  }

  function loadState() {
    if (existsSync(stateFile)) {
      const parsed = JSON.parse(readFileSync(stateFile, 'utf8'));
      if (parsed && typeof parsed === 'object') {
        return { ...defaultState(), ...parsed };
      }
    }
    return defaultState();
  }

  function saveState() {
    mkdirSync(path.dirname(stateFile), { recursive: true });
    state.updatedAt = new Date().toISOString();
    const tmp = `${stateFile}.tmp.${process.pid}.${Date.now()}`;
    writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf8');
    renameSync(tmp, stateFile);
  }

  function appendLog(entry) {
    mkdirSync(path.dirname(logFile), { recursive: true });
    const full = {
      id: `evo_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      ts: new Date().toISOString(),
      rolledBack: false,
      ...entry,
    };
    appendFileSync(logFile, JSON.stringify(full) + '\n', 'utf8');
    return full;
  }

  function readLogs(limit = 30) {
    if (!existsSync(logFile)) return [];
    try {
      const lines = readFileSync(logFile, 'utf8').trim().split('\n').filter(Boolean);
      return lines.slice(-limit).reverse().map((l) => {
        try { return JSON.parse(l); } catch { return null; }
      }).filter(Boolean);
    } catch {
      return [];
    }
  }

  function ensureContextArms(contextKey) {
    if (!state.bandits[contextKey]) state.bandits[contextKey] = {};
    for (const arm of ACTION_ARMS) {
      if (!state.bandits[contextKey][arm.id]) {
        state.bandits[contextKey][arm.id] = { alpha: 1.5, beta: 1.5, pulls: 0, rewards: 0 };
      }
    }
    return state.bandits[contextKey];
  }

  function activeLifeContexts(nowMs = Date.now()) {
    const before = state.lifeContexts.length;
    state.lifeContexts = (state.lifeContexts || []).filter((c) => c && Number(c.expiresAtMs || 0) > nowMs);
    if (state.lifeContexts.length !== before) saveState();
    return state.lifeContexts;
  }

  function addLifeContext({ label = '', mode = 'gentle_override', ttlDays = 3, nowMs = Date.now() } = {}) {
    const clean = String(label || '').trim().slice(0, 60);
    if (!clean) return { ok: false, error: '生活事件描述不能为空' };
    const safeMode = ['gentle_override', 'sprint', 'note'].includes(mode) ? mode : 'gentle_override';
    const days = Math.max(1, Math.min(30, Number(ttlDays) || 3));
    const item = {
      id: `lc_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      label: clean,
      mode: safeMode,
      ttlDays: days,
      createdAt: new Date(nowMs).toISOString(),
      expiresAtMs: nowMs + days * 86400000,
      expiresAt: new Date(nowMs + days * 86400000).toISOString(),
    };
    activeLifeContexts(nowMs);
    state.lifeContexts.unshift(item);
    state.lifeContexts = state.lifeContexts.slice(0, 12);
    saveState();
    appendLog({
      kind: 'life_context_add',
      summary: `记录生活事件记忆「${clean}」（${days} 天有效 · 模式 ${safeMode}）`,
      after: item,
    });
    return { ok: true, item };
  }

  function removeLifeContext(id) {
    const prev = state.lifeContexts.length;
    state.lifeContexts = (state.lifeContexts || []).filter((c) => c.id !== id);
    if (state.lifeContexts.length !== prev) saveState();
    return { ok: true, removed: prev - state.lifeContexts.length };
  }

  // 核心决策：Contextual Thompson Sampling + 生活事件语义过滤
  function selectAction({
    vitalState = 'steady',
    hour = new Date().getHours(),
    nowMs = Date.now(),
    recordEpisode = true,
  } = {}) {
    const contextKey = deriveContextKey({ vitalState, hour });
    const arms = ensureContextArms(contextKey);
    const activeLC = activeLifeContexts(nowMs);
    const gentleOverride = activeLC.some((c) => c.mode === 'gentle_override');

    let bestArm = ACTION_ARMS[0];
    let bestScore = -1;
    const candidates = [];
    const eligibleArms = ACTION_ARMS.filter((arm) => !(gentleOverride && arm.intensity === 'medium'));

    // StudyGuard 4.9.1 · 严格 MRT 两阶段分组：
    //   1) 若允许干预且存在静默对照臂，先以精确 25% 概率分配到 silent_observe（记录 propensity = 0.25）
    //   2) 其余 75% 仅在主动干预臂中做 Thompson Sampling（记录 propensity = 0.75），彻底消除静默重复抽样偏差
    const MRT_CONTROL_PROB = 0.25;
    const silentArm = eligibleArms.find((a) => a.id === 'silent_observe') || null;
    const activeArms = eligibleArms.filter((a) => a.id !== 'silent_observe');
    let propensity = 1;
    let mrtForcedControl = false;

    if (silentArm && activeArms.length > 0) {
      if (rng() < MRT_CONTROL_PROB) {
        bestArm = silentArm;
        propensity = MRT_CONTROL_PROB;
        mrtForcedControl = true;
      } else {
        for (const arm of activeArms) {
          const stats = arms[arm.id];
          const draw = sampleBeta(stats.alpha, stats.beta, rng);
          const meanRate = stats.alpha / (stats.alpha + stats.beta);
          candidates.push({
            id: arm.id,
            name: arm.name,
            draw: Math.round(draw * 1000) / 1000,
            meanRate: Math.round(meanRate * 1000) / 1000,
            pulls: stats.pulls,
          });
          if (draw > bestScore) {
            bestScore = draw;
            bestArm = arm;
          }
        }
        propensity = 1 - MRT_CONTROL_PROB;
      }
    } else {
      for (const arm of eligibleArms) {
        const stats = arms[arm.id];
        const draw = sampleBeta(stats.alpha, stats.beta, rng);
        const meanRate = stats.alpha / (stats.alpha + stats.beta);
        candidates.push({
          id: arm.id,
          name: arm.name,
          draw: Math.round(draw * 1000) / 1000,
          meanRate: Math.round(meanRate * 1000) / 1000,
          pulls: stats.pulls,
        });
        if (draw > bestScore) {
          bestScore = draw;
          bestArm = arm;
        }
      }
    }
    const isControl = bestArm.id === 'silent_observe';

    let episodeId = '';
    if (recordEpisode && !(state.pendingEpisodes || []).some((ep) => nowMs < Number(ep.evaluateAfterMs || 0))) {
      episodeId = `ep_${nowMs}_${Math.random().toString(36).slice(2, 6)}`;
      state.pendingEpisodes.push({
        id: episodeId,
        contextKey,
        armId: bestArm.id,
        isControl,
        propensity: Math.round(propensity * 1000) / 1000,
        mrtForcedControl,
        startedAtMs: nowMs,
        evaluateAfterMs: nowMs + 10 * 60 * 1000, // 10 分钟客观观察窗口
        baselineStudySec: Number(getStudySecToday() || 0),
      });
      if (state.pendingEpisodes.length > 40) state.pendingEpisodes = state.pendingEpisodes.slice(-40);
      saveState();
    }

    return {
      ok: true,
      contextKey,
      gentleOverride,
      activeLifeContexts: activeLC,
      selected: bestArm,
      isControl,
      propensity: Math.round(propensity * 1000) / 1000,
      episodeId,
      candidates,
    };
  }

  function applyReward({ contextKey, armId, reward, reason = '' }) {
    if (!ARM_MAP.has(armId)) return { ok: false, error: '未知动作臂' };
    const arms = ensureContextArms(contextKey);
    const s = arms[armId];
    const r = reward ? 1 : 0;
    s.pulls += 1;
    if (r === 1) {
      s.alpha += 1;
      s.rewards += 1;
    } else {
      s.beta += 1;
    }
    state.historyCount += 1;
    saveState();
    appendLog({
      kind: 'bandit_update',
      contextKey,
      armId,
      reward: r,
      summary: `客观验收 [${contextKey}] ${ARM_MAP.get(armId).name} → ${r ? '有效回流 (+α)' : '未响应 (+β)'}${reason ? `（${reason}）` : ''}`,
      after: { alpha: s.alpha, beta: s.beta, pulls: s.pulls },
    });
    return { ok: true, stats: { ...s } };
  }

  // 立即以客观事件（如用户完成费曼解锁/点击回流）提前结算某个 episode
  function recordFeedback({ episodeId = '', contextKey = '', armId = '', reward = 1, reason = '即时回流' } = {}) {
    if (episodeId) {
      const idx = state.pendingEpisodes.findIndex((e) => e.id === episodeId);
      if (idx >= 0) {
        const ep = state.pendingEpisodes.splice(idx, 1)[0];
        return applyReward({ contextKey: ep.contextKey, armId: ep.armId, reward, reason });
      }
    }
    // Trusted in-process callers may report verified events without a pending study episode.
    if (contextKey && armId) return applyReward({ contextKey, armId, reward, reason });
    return { ok: false, error: '缺少有效 episodeId 或 contextKey+armId' };
  }

  function recordExperience({ episodeId = '', response = '' } = {}) {
    if (typeof episodeId !== 'string' || !episodeId.trim()) throw new TypeError('episodeId is required');
    if (!EXPERIENCE_RESPONSES.includes(response)) throw new TypeError(`response must be one of ${EXPERIENCE_RESPONSES.join(', ')}`);
    const ep = state.pendingEpisodes.find((item) => item.id === episodeId)
      || state.settledEpisodes.find((item) => item.id === episodeId);
    if (!ep) return { ok: false, error: 'episode not found' };
    if (ep.experienceResponse) return { ok: true, alreadyRecorded: true, response: ep.experienceResponse };
    const lateNeutral = ep.settledAt && ['planned_rest', 'output_only', 'declined_reminder'].includes(response);
    if (lateNeutral) {
      const arm = ensureContextArms(ep.contextKey)[ep.armId];
      arm.pulls = Math.max(0, arm.pulls - 1);
      state.historyCount = Math.max(0, state.historyCount - 1);
      if (ep.reward) {
        arm.alpha = Math.max(1.5, arm.alpha - 1);
        arm.rewards = Math.max(0, arm.rewards - 1);
      } else {
        arm.beta = Math.max(1.5, arm.beta - 1);
      }
    }
    ep.experienceResponse = response;
    ep.experienceRecordedAt = new Date().toISOString();
    const feedback = { episodeId, contextKey: ep.contextKey, armId: ep.armId, response, recordedAt: ep.experienceRecordedAt };
    state.experienceFeedback.unshift(feedback);
    state.experienceFeedback = state.experienceFeedback.slice(0, 120);
    saveState();
    appendLog({
      kind: lateNeutral ? 'experience_feedback_reconciled' : 'experience_feedback',
      summary: lateNeutral
        ? `补记「${response}」并撤销该 episode 的客观胜负样本`
        : `记录干预反馈「${response}」；该选择不直接计为有效或无效`,
      after: feedback,
    });
    return { ok: true, feedback, reconciled: Boolean(lateNeutral) };
  }

  // 定时客观结算：检查满 10 分钟的 pendingEpisodes，读取真实 OS 有效学习秒数增量打分
  function settlePendingEpisodes(nowMs = Date.now()) {
    const due = [];
    const remain = [];
    for (const ep of state.pendingEpisodes || []) {
      if (nowMs >= Number(ep.evaluateAfterMs || 0)) due.push(ep);
      else remain.push(ep);
    }
    if (!due.length) return { ok: true, settled: 0 };

    state.pendingEpisodes = remain;
    const curStudySec = Number(getStudySecToday() || 0);
    let settled = 0;
    let neutral = 0;
    for (const ep of due) {
      if (['planned_rest', 'output_only', 'declined_reminder'].includes(ep.experienceResponse)) {
        appendLog({
          kind: 'episode_neutral',
          summary: `干预结果标记为「${ep.experienceResponse}」，不更新策略胜负统计`,
          after: { episodeId: ep.id, contextKey: ep.contextKey, armId: ep.armId, response: ep.experienceResponse },
        });
        neutral++;
        settled++;
        continue;
      }
      const gainedSec = Math.max(0, curStudySec - Number(ep.baselineStudySec || 0));
      const reward = gainedSec >= 180 ? 1 : 0; // 10 分钟内产生 >= 3 分钟有效学习判定为有效回流
      state.settledEpisodes.unshift({ ...ep, reward, settledAt: new Date(nowMs).toISOString() });
      state.settledEpisodes = state.settledEpisodes.slice(0, 120);
      applyReward({
        contextKey: ep.contextKey,
        armId: ep.armId,
        reward,
        reason: `10分钟内实测有效学习 +${Math.round(gainedSec / 60)} 分钟`,
      });
      // 4.2 排入延迟真实成长评价队列（6 小时后核验是否产生真实产出/掌握/迁移，避免纯刷时长误导策略学习）
      if (!Array.isArray(state.delayedEvaluations)) state.delayedEvaluations = [];
      state.delayedEvaluations.push({
        id: `delay_${ep.id}`,
        episodeId: ep.id,
        contextKey: ep.contextKey,
        armId: ep.armId,
        shortTermReward: reward,
        startedAtMs: ep.startedAtMs,
        evaluateAfterMs: ep.startedAtMs + 6 * 3600_000,
      });
      state.delayedEvaluations = state.delayedEvaluations.slice(-120);
      settled++;
    }
    saveState();
    return { ok: true, settled, neutral };
  }

  function settleDelayedGrowthEvaluations({ nowMs = Date.now(), hasRealGrowth = null } = {}) {
    if (!Number.isFinite(nowMs)) throw new TypeError('nowMs must be a finite timestamp');
    const queue = Array.isArray(state.delayedEvaluations) ? state.delayedEvaluations : [];
    const due = [];
    const remain = [];
    for (const item of queue) {
      if (nowMs >= Number(item.evaluateAfterMs || 0)) due.push(item);
      else remain.push(item);
    }
    if (!due.length) return { ok: true, evaluated: 0, rewarded: 0 };
    if (hasRealGrowth !== null && typeof hasRealGrowth !== 'function') throw new TypeError('hasRealGrowth must be a function');
    const claimedArtifactIds = new Set(state.claimedArtifactIds);
    const artifacts = !hasRealGrowth && GROWTH ? GROWTH.loadQuests().artifacts : [];
    if (!Array.isArray(artifacts)) throw new TypeError('growth artifacts must be an array');
    const defaultCheck = (entry) => {
      const startMs = entry.startedAtMs;
      const endMs = startMs + 6 * 3600_000;
      const matched = artifacts.find((a) => {
        if (!a || !a.id || a.status !== 'verified' || claimedArtifactIds.has(a.id)) return false;
        const ts = Date.parse(a.ts || '');
        if (!Number.isFinite(ts) || ts < startMs || ts > endMs) return false;
        // 较近的干预尚未到期时，为它保留窗口重叠的成果。
        if (remain.some((later) => later.startedAtMs > startMs && later.startedAtMs <= ts)) return false;
        const tier = a.receipt && a.receipt.growthScore && a.receipt.growthScore.tier;
        return tier === 'output' || tier === 'mastery' || tier === 'transfer' || a.trustTier === 'mastery';
      });
      if (!matched) return false;
      claimedArtifactIds.add(matched.id);
      return true;
    };
    const checker = typeof hasRealGrowth === 'function' ? hasRealGrowth : defaultCheck;
    // 按发生时间倒序复核：若窗口内仅有一条真实成果，归因给最近的一次有效干预，禁止一条成果重复归功于多条历史策略
    due.sort((a, b) => Number(b.startedAtMs || 0) - Number(a.startedAtMs || 0));
    let rewarded = 0;
    for (const entry of due) {
      const achieved = Boolean(checker(entry));
      const arm = ensureContextArms(entry.contextKey)[entry.armId];
      if (achieved) {
        arm.alpha = Math.round((arm.alpha + 1.3) * 100) / 100;
        arm.rewards += 1;
        rewarded += 1;
      } else if (entry.shortTermReward === 1) {
        // 短期虽有学习时长，但 6 小时内零真实产出/掌握：温和回调 beta，防止「假努力」霸榜
        arm.beta = Math.round((arm.beta + 0.65) * 100) / 100;
      }
      appendLog({
        kind: 'delayed_growth_eval',
        summary: achieved
          ? `延迟成长复核通过（真实产出/掌握达成）· 强化策略 ${entry.armId}`
          : `延迟成长复核未见真实产出 · 温和校准策略 ${entry.armId}`,
        after: { episodeId: entry.episodeId, armId: entry.armId, achieved },
      });
    }
    state.delayedEvaluations = remain;
    // 仅保留仍在成果库中的归因，跨巡检和重启去重。
    if (!hasRealGrowth && GROWTH) {
      state.claimedArtifactIds = artifacts.filter((a) => a && claimedArtifactIds.has(a.id)).map((a) => a.id);
    }
    saveState();
    return { ok: true, evaluated: due.length, rewarded };
  }

  // L4 分级低风险自动演化：仅允许 ±5 分钟心流微调并保留完整 before 快照供一键回滚
  function autoEvolveFlow({ targetFlowMin, rationale = '' } = {}) {
    if (!GROWTH || typeof GROWTH.getProfile !== 'function' || typeof GROWTH.updateProfile !== 'function') {
      return { ok: false, error: 'GROWTH 引擎未挂载' };
    }
    const profile = GROWTH.getProfile();
    const prevFlow = Number((profile.rules && profile.rules.recommendedFlowMin) || 25) || 25;
    const desired = Math.max(15, Math.min(45, Math.round(Number(targetFlowMin) || prevFlow)));
    // 安全护栏：单次自动演化最大步长 ±5 分钟
    const delta = Math.max(-5, Math.min(5, desired - prevFlow));
    const nextFlow = Math.max(15, Math.min(45, prevFlow + delta));
    if (nextFlow === prevFlow) {
      return { ok: true, changed: false, prevFlow, nextFlow };
    }

    GROWTH.updateProfile({
      rules: {
        ...(profile.rules || {}),
        recommendedFlowMin: nextFlow,
      },
    });
    const entry = appendLog({
      kind: 'auto_evolve_flow',
      reversible: true,
      summary: `低风险自动演化：单轮心流时长 ${prevFlow} 分 → ${nextFlow} 分${rationale ? `（${rationale}）` : ''}`,
      before: { recommendedFlowMin: prevFlow },
      after: { recommendedFlowMin: nextFlow },
    });
    emitSystemPulse('evolution_auto', `🧬 系统自主演化：已将单轮心流微调为 ${nextFlow} 分钟（随时可一键回滚）`, { priority: 'low' });
    return { ok: true, changed: true, entry, prevFlow, nextFlow };
  }

  function rollbackEvolution(entryId) {
    const logs = readLogs(200);
    const target = logs.find((l) => l && l.id === entryId);
    if (!target) return { ok: false, error: '未找到对应的演化记录' };
    if (!target.reversible || !target.before) return { ok: false, error: '该条记录不支持回滚' };

    if (target.kind === 'auto_evolve_flow' && GROWTH && typeof GROWTH.updateProfile === 'function') {
      const profile = GROWTH.getProfile();
      const prevFlow = Number(target.before.recommendedFlowMin) || 25;
      GROWTH.updateProfile({
        rules: {
          ...(profile.rules || {}),
          recommendedFlowMin: prevFlow,
        },
      });
      const rb = appendLog({
        kind: 'rollback',
        targetId: entryId,
        summary: `一键回滚演化「${entryId}」：单轮心流时长已还原为 ${prevFlow} 分钟`,
        after: { recommendedFlowMin: prevFlow },
      });
      return { ok: true, rolledBackTo: target.before, entry: rb };
    }
    return { ok: false, error: '暂不支持该类型的回滚' };
  }

  // Voyager 个人高胜率技能库晋升 + 失效 If-Then 契约自动归档淘汰
  function evolveSkillsAndContracts(nowMs = Date.now()) {
    const snap = getSnapshot(nowMs);
    const promoted = [];
    const existingIds = new Set((state.skills || []).map((s) => s.id));

    for (const arm of snap.globalArms || []) {
      if (arm.pulls >= 3 && arm.winRatePct >= 65 && !existingIds.has(arm.id)) {
        const sk = {
          id: arm.id,
          name: arm.name,
          kind: 'intervention_policy',
          winRatePct: arm.winRatePct,
          pulls: arm.pulls,
          promotedAt: new Date(nowMs).toISOString(),
        };
        state.skills.unshift(sk);
        promoted.push(sk);
      } else if (existingIds.has(arm.id)) {
        const cur = state.skills.find((s) => s.id === arm.id);
        if (cur) {
          cur.winRatePct = arm.winRatePct;
          cur.pulls = arm.pulls;
        }
      }
    }

    let archivedContracts = 0;
    if (GROWTH && typeof GROWTH.loadQuests === 'function' && typeof GROWTH.saveQuests === 'function') {
      try {
        const q = GROWTH.loadQuests();
        const list = Array.isArray(q.contracts) ? q.contracts : [];
        let changed = false;
        for (const c of list) {
          if (!c || c.archived) continue;
          const createdMs = Date.parse(c.createdAt || '');
          const ageDays = Number.isFinite(createdMs) ? (nowMs - createdMs) / 86400000 : 0;
          if (ageDays >= 14 && (Number(c.hits || 0) === 0)) {
            c.archived = true;
            c.archivedAt = new Date(nowMs).toISOString();
            archivedContracts += 1;
            changed = true;
          }
        }
        if (changed) GROWTH.saveQuests(q);
      } catch (error) {
        console.warn('[evolution-contract-archive]', error.message || String(error));
      }
    }

    if (promoted.length > 0 || archivedContracts > 0) {
      saveState();
      appendLog({
        kind: 'skill_evolution',
        summary: `Voyager 技能演化：晋升 ${promoted.length} 项高胜率技能，归档 ${archivedContracts} 条 14 天零触发旧契约`,
        after: { promoted: promoted.map((p) => p.name), archivedContracts },
      });
    }
    return { ok: true, promoted, archivedContracts, totalSkills: (state.skills || []).length };
  }

  // 自然语言意图抽取：供副脑自动识别并写入生活事件记忆
  function detectLifeContextFromText(text = '', nowMs = Date.now()) {
    const t = String(text || '').trim();
    if (!t) return null;
    const daysMatch = t.match(/(\d+)\s*天/);
    const ttlDays = daysMatch ? Math.max(1, Math.min(30, Number(daysMatch[1]))) : 3;

    if (/(感冒|发烧|生病|不舒服|咳嗽|头疼|失眠|累惨|身体虚|生理期)/.test(t)) {
      return addLifeContext({ label: t.slice(0, 36), mode: 'gentle_override', ttlDays, nowMs });
    }
    if (/(出差|旅行|旅游|回家|探亲|外地)/.test(t)) {
      return addLifeContext({ label: t.slice(0, 36), mode: 'gentle_override', ttlDays: daysMatch ? ttlDays : 4, nowMs });
    }
    if (/(冲刺|ddl|截稿|考试周|考前|答辩|上线前)/i.test(t)) {
      return addLifeContext({ label: t.slice(0, 36), mode: 'sprint', ttlDays: daysMatch ? ttlDays : 5, nowMs });
    }
    return null;
  }

  function getSnapshot(nowMs = Date.now()) {
    const activeLC = activeLifeContexts(nowMs);
    const ranking = {};
    for (const [ctxKey, arms] of Object.entries(state.bandits || {})) {
      ranking[ctxKey] = ACTION_ARMS.map((a) => {
        const s = arms[a.id] || { alpha: 1.5, beta: 1.5, pulls: 0, rewards: 0 };
        const rate = Math.round((s.alpha / (s.alpha + s.beta)) * 100);
        return {
          id: a.id,
          name: a.name,
          winRatePct: rate,
          pulls: s.pulls,
          rewards: s.rewards,
        };
      }).sort((x, y) => y.winRatePct - x.winRatePct);
    }

    // 聚合全局各动作胜率（便于前端直观展示总榜）
    const globalArms = ACTION_ARMS.map((a) => {
      let alpha = 1.5;
      let beta = 1.5;
      let pulls = 0;
      let rewards = 0;
      for (const arms of Object.values(state.bandits || {})) {
        const s = arms[a.id];
        if (!s) continue;
        alpha += (s.alpha - 1.5);
        beta += (s.beta - 1.5);
        pulls += s.pulls;
        rewards += s.rewards;
      }
      return {
        id: a.id,
        name: a.name,
        desc: a.desc,
        intensity: a.intensity,
        winRatePct: Math.round((alpha / (alpha + beta)) * 100),
        pulls,
        rewards,
      };
    }).sort((x, y) => y.winRatePct - x.winRatePct);

    const feedbackPendingEpisodes = [
      ...(state.pendingEpisodes || []).map((episode) => ({ ...episode, settlement: 'pending' })),
      ...(state.settledEpisodes || []).filter((episode) => !episode.experienceResponse)
        .map((episode) => ({ ...episode, settlement: 'objective_settled' })),
    ].filter((episode) => !episode.experienceResponse).map((episode) => ({
      id: episode.id,
      contextKey: episode.contextKey,
      armId: episode.armId,
      actionName: ARM_MAP.get(episode.armId).name,
      settlement: episode.settlement,
      evaluateAfterMs: episode.evaluateAfterMs,
      settledAt: episode.settledAt || '',
    }));
    return {
      ok: true,
      historyCount: state.historyCount,
      pendingCount: (state.pendingEpisodes || []).length,
      feedbackPendingEpisodes,
      lifeContexts: activeLC,
      skills: state.skills || [],
      experienceFeedback: state.experienceFeedback.slice(0, 20),
      globalArms,
      byContext: ranking,
      logs: readLogs(20),
    };
  }

  // StudyGuard 4.6 · MRT 因果增益评估（提醒回流率 vs 静默对照回流率 + IPW 逆概率加权估计）
  function computeCausalLift({ contextKey = '', minSamplesPerArm = 3 } = {}) {
    if (!Number.isInteger(minSamplesPerArm) || minSamplesPerArm < 1) {
      throw new RangeError('minSamplesPerArm must be a positive integer');
    }
    const cleanCtx = typeof contextKey === 'string' ? contextKey.trim() : '';
    const validEpisodes = (state.settledEpisodes || []).filter((ep) => {
      if (!ep) return false;
      if (['planned_rest', 'output_only', 'declined_reminder'].includes(ep.experienceResponse)) return false;
      if (cleanCtx && ep.contextKey !== cleanCtx) return false;
      return true;
    });

    const summarizeBucket = (episodes) => {
      const treated = episodes.filter((e) => e.armId !== 'silent_observe');
      const control = episodes.filter((e) => e.armId === 'silent_observe');
      const tCount = treated.length;
      const cCount = control.length;
      const tRate = tCount > 0 ? Math.round((treated.filter((e) => e.reward === 1).length / tCount) * 1000) / 1000 : null;
      const cRate = cCount > 0 ? Math.round((control.filter((e) => e.reward === 1).length / cCount) * 1000) / 1000 : null;
      if (tCount < minSamplesPerArm || cCount < minSamplesPerArm) {
        return {
          status: 'insufficient_data',
          treatmentCount: tCount,
          controlCount: cCount,
          treatmentRate: tRate,
          controlRate: cRate,
          netLift: null,
          ipwLift: null,
          verdict: `样本不足（干预 ${tCount} / 静默对照 ${cCount}，每组需至少 ${minSamplesPerArm} 条）`,
        };
      }
      const netLift = Math.round((tRate - cRate) * 1000) / 1000;
      const ipwMean = (arr, fallbackProp) => {
        let wSum = 0;
        let wySum = 0;
        for (const e of arr) {
          const p = (Number.isFinite(Number(e.propensity)) && Number(e.propensity) > 0 && Number(e.propensity) <= 1)
            ? Number(e.propensity)
            : fallbackProp;
          const w = 1 / p;
          wSum += w;
          wySum += w * (e.reward ? 1 : 0);
        }
        return wSum > 0 ? wySum / wSum : 0;
      };
      const ipwLift = Math.round((ipwMean(treated, 0.75) - ipwMean(control, 0.25)) * 1000) / 1000;
      const verdict = netLift >= 0.05
        ? 'positive_lift'
        : (netLift <= -0.05 ? 'negative_lift' : 'no_clear_lift');
      return {
        status: 'sufficient',
        treatmentCount: tCount,
        controlCount: cCount,
        treatmentRate: tRate,
        controlRate: cRate,
        netLift,
        ipwLift,
        verdict,
      };
    };

    const byContext = {};
    const ctxKeys = [...new Set(validEpisodes.map((e) => e.contextKey).filter(Boolean))];
    for (const k of ctxKeys) {
      byContext[k] = summarizeBucket(validEpisodes.filter((e) => e.contextKey === k));
    }
    return {
      ok: true,
      minSamplesPerArm,
      overall: summarizeBucket(validEpisodes),
      byContext,
    };
  }

  function reload() {
    state = loadState();
    return getSnapshot();
  }

  return {
    addLifeContext,
    removeLifeContext,
    detectLifeContextFromText,
    selectAction,
    recordFeedback,
    recordExperience,
    settlePendingEpisodes,
    settleDelayedGrowthEvaluations,
    computeCausalLift,
    autoEvolveFlow,
    evolveSkillsAndContracts,
    rollbackEvolution,
    getSnapshot,
    reload,
  };
}
