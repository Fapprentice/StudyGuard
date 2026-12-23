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

// v3 uses as-of boundaries, preserves randomized assignment and distinguishes
// dispatch acceptance from user response. Never consume a "latest" counter.
export const REWARD_VERSION = 3;
const WINDOW_MS = 600_000;
const SUCCESS_SEC = 180;
const POLL_GRACE_MS = 75_000; // Allow for scheduler delays.
const validSeconds = (value) => Number.isInteger(value) && value >= 0 && value <= 86400;
const neutralResponses = ['planned_rest', 'output_only', 'declined_reminder'];

function dispatched(ep) {
  const d = ep.delivery;
  return ep.isControl === false && d?.delivered === true && d.reason === 'dispatch_accepted'
    && Number.isFinite(d.atMs) && d.atMs >= ep.startedAtMs && d.atMs < ep.evaluateAfterMs;
}

// Assignment-level ITT among measured windows. Do not condition this comparison
// on dispatch or a user response, both of which occur after randomization.
export function eligibleMrt(ep) {
  if (!ep || ep.rewardVersion !== REWARD_VERSION || !ARM_MAP.has(ep.armId)
      || !ep.contextKey || ![0, 1].includes(ep.reward)
      || !validSeconds(ep.gainedSec) || ep.gainedSec > WINDOW_MS / 1000
      || ep.reward !== Number(ep.gainedSec >= SUCCESS_SEC)) return false;
  // Earlier v3 observations were exact. A bound can establish a positive
  // binary endpoint, never a negative one or an exact duration.
  if (ep.measurementKind === 'lower_bound') {
    if (ep.reward !== 1 || !Number.isSafeInteger(ep.throughMs)
      || !(ep.throughMs <= ep.evaluateAfterMs && ep.throughMs >= ep.startedAtMs + ep.gainedSec * 1000)) return false;
  } else if (ep.measurementKind !== undefined && ep.measurementKind !== 'exact') return false;
  const control = ep.armId === 'silent_observe';
  // Propensity is P(assigned group), not P(specific Thompson arm).
  return ep.isControl === control && ep.mrtForcedControl === control
    && Number.isFinite(ep.propensity) && ep.propensity >= 0.05 && ep.propensity <= 0.95;
}

function weightedGroup(rows) {
  let sum = 0, squares = 0, wins = 0;
  for (const row of rows) {
    const weight = 1 / row.propensity;
    sum += weight;
    squares += weight * weight;
    wins += weight * row.reward;
  }
  return { mean: sum ? wins / sum : null, ess: squares ? sum * sum / squares : 0 };
}

export function createEvolutionEngine({
  dataDir,
  GROWTH = null,
  getStudySecAt = () => null,
  getStudyObservationAt = null,
  emitSystemPulse = () => {},
  rng = Math.random,
} = {}) {
  const stateFile = path.join(dataDir, 'evolution-state.json');
  const logFile = path.join(dataDir, 'evolution-log.jsonl');
  let state = loadState();

  // Null alone represents a missing observation. A broken provider must reach
  // the scheduler's health boundary, not consume a retry or become a verdict.
  function invalidObservation(field) {
    throw Object.assign(new TypeError('Invalid study observation: ' + field), { code: 'ERR_STUDY_OBSERVATION' });
  }

  function readSeconds(asOfMs, startedAtMs = asOfMs) {
    const seconds = getStudySecAt(asOfMs, startedAtMs);
    if (seconds !== null && !validSeconds(seconds)) invalidObservation('seconds');
    return seconds;
  }

  function readEndpoint(ep) {
    const { evaluateAfterMs: cutoff, startedAtMs: start, baselineStudySec } = ep;
    let observation;
    if (getStudyObservationAt === null) {
      const seconds = readSeconds(cutoff, start);
      if (seconds === null) return null;
      observation = { kind: 'exact', seconds, throughMs: cutoff };
    } else {
      observation = getStudyObservationAt(cutoff, start);
      if (observation === null) return null;
    }
    if (typeof observation !== 'object' || Array.isArray(observation)
      || !['kind', 'throughMs', 'seconds'].every((key) => Object.hasOwn(observation, key))) {
      invalidObservation('shape');
    }
    const { kind, throughMs, seconds } = observation;
    if (kind !== 'exact' && kind !== 'lower_bound') invalidObservation('kind');
    if (!validSeconds(seconds)) invalidObservation('seconds');
    if (!Number.isSafeInteger(throughMs) || throughMs < start || throughMs > cutoff
      || (kind === 'exact' && throughMs !== cutoff)) invalidObservation('throughMs');
    const delta = seconds - baselineStudySec;
    if (delta < 0 || delta * 1000 > throughMs - start) invalidObservation('coverage');
    return { measurementKind: kind, throughMs, gainedSec: delta };
  }

  function defaultState() {
    return {
      version: 3,
      learnerVersion: REWARD_VERSION,
      archivedLearners: [],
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
        const current = { ...defaultState(), ...parsed };
        if (parsed.learnerVersion !== REWARD_VERSION) {
          // Keep the full old cohort for audit, but never seed decisions, exposure
          // fatigue, pending evaluations or promotions from incompatible counters.
          const { archivedLearners, ...previous } = current;
          return {
            ...defaultState(),
            lifeContexts: current.lifeContexts,
            archivedLearners: [...archivedLearners, {
              ...previous, learnerVersion: parsed.learnerVersion ?? null, version: parsed.version ?? null,
            }],
          };
        }
        return current;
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

  function ensureContextArms(contextKey, persist = true) {
    const arms = persist ? (state.bandits[contextKey] ??= {}) : { ...state.bandits[contextKey] };
    for (const arm of ACTION_ARMS) {
      arms[arm.id] ??= { alpha: 1.5, beta: 1.5, pulls: 0, rewards: 0 };
    }
    return arms;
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

  // StudyGuard 5.0 · 干预疲劳度（Habituation / Fatigue）建模：
  // 结合近期窗口内主动干预频次与拒绝率，动态调节静默保护概率，防止提示麻木
  function computeInterventionFatigue({ nowMs = Date.now(), windowMs = 6 * 3600_000 } = {}) {
    if (typeof windowMs !== 'number' || !Number.isFinite(windowMs) || windowMs <= 0) {
      throw new RangeError('windowMs must be a positive finite number');
    }
    const cutoff = nowMs - windowMs;
    const allRecent = [
      ...(state.settledEpisodes || []),
      ...(state.pendingEpisodes || []),
    ].filter((ep) => ep?.rewardVersion === REWARD_VERSION && dispatched(ep) && ep.startedAtMs >= cutoff && ep.startedAtMs <= nowMs);

    const recentActiveCount = allRecent.length;
    const recentSettledActive = (state.settledEpisodes || [])
      .filter((ep) => ep?.rewardVersion === REWARD_VERSION && dispatched(ep))
      .slice(0, 12);
    const declinedCount = recentSettledActive.filter((ep) => ep.experienceResponse === 'declined_reminder').length;
    const declineRate = recentSettledActive.length > 0 ? declinedCount / recentSettledActive.length : 0;

    const freqTerm = Math.min(1, recentActiveCount / 5);
    const score = Math.min(1, Math.round((0.6 * freqTerm + 0.4 * declineRate) * 1000) / 1000);
    const level = score >= 0.7 ? 'high' : (score >= 0.35 ? 'moderate' : 'low');
    const controlProb = level === 'high' ? 0.7 : 0.25;

    return {
      score,
      level,
      recentActiveCount,
      declinedCount,
      declineRate: Math.round(declineRate * 1000) / 1000,
      controlProb,
    };
  }

  function autoExperimentReadyAt() {
    let latest = null;
    for (const ep of [...state.pendingEpisodes, ...state.settledEpisodes]) {
      if (ep.rewardVersion !== REWARD_VERSION) continue;
      if (!Number.isSafeInteger(ep.startedAtMs) || ep.startedAtMs < 0) {
        throw new TypeError('invalid experiment startedAtMs');
      }
      if (latest === null || ep.startedAtMs > latest) latest = ep.startedAtMs;
    }
    return latest === null ? null : latest + 15 * 60_000;
  }

  // 核心决策：Contextual Thompson Sampling + 生活事件语义过滤 + 干预疲劳度保护
  function selectAction({
    vitalState = 'steady',
    hour = new Date().getHours(),
    nowMs = Date.now(),
    recordEpisode = true, trigger = 'browser', requireBaseline = false,
  } = {}) {
    if (!['browser','desktop'].includes(trigger)) throw new TypeError('invalid experiment trigger');
    // Provider faults must not leave an assignment or initialize learner state.
    const recording = recordEpisode && !state.pendingEpisodes.some((ep) => nowMs < Number(ep.evaluateAfterMs || 0));
    const baselineStudySec = recording ? readSeconds(nowMs) : null;
    if (recording && state.pendingEpisodes.length) settlePendingEpisodes(nowMs, false);
    if (requireBaseline && (!recording || baselineStudySec === null ||
        new Date(nowMs).toDateString() !== new Date(nowMs + WINDOW_MS).toDateString())) {
      return { ok: false, error: 'observation_unavailable' };
    }
    const contextKey = (trigger === 'desktop' ? 'desktop_' : '') + deriveContextKey({ vitalState, hour });
    const arms = ensureContextArms(contextKey, recordEpisode);
    const activeLC = recordEpisode ? activeLifeContexts(nowMs)
      : state.lifeContexts.filter((c) => c && Number(c.expiresAtMs || 0) > nowMs);
    const gentleOverride = activeLC.some((c) => c.mode === 'gentle_override');
    const fatigue = computeInterventionFatigue({ nowMs });
    const suppressMedium = gentleOverride || fatigue.level === 'high';

    let bestArm = ACTION_ARMS[0];
    let bestScore = -1;
    const candidates = [];
    const eligibleArms = ACTION_ARMS.filter((arm) => !(suppressMedium && arm.intensity === 'medium'));

    // StudyGuard 4.9.1 / 5.0 · 严格 MRT 两阶段分组（融合疲劳度自适应静默概率）：
    //   1) 若允许干预且存在静默对照臂，先以精确 controlProb 概率分配到 silent_observe（记录精确 propensity）
    //   2) 其余 (1 - controlProb) 仅在主动干预臂中做 Thompson Sampling，彻底消除静默重复抽样偏差
    const MRT_CONTROL_PROB = fatigue.controlProb;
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
    if (recording) {
      episodeId = `ep_${nowMs}_${Math.random().toString(36).slice(2, 6)}`;
      state.pendingEpisodes.push({
        id: episodeId, trigger,
        contextKey,
        armId: bestArm.id,
        isControl,
        propensity: Math.round(propensity * 1000) / 1000,
        mrtForcedControl,
        startedAtMs: nowMs,
        evaluateAfterMs: nowMs + WINDOW_MS, // 10 分钟客观观察窗口
        rewardVersion: REWARD_VERSION,
        delivery: null,
        baselineStudySec,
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
  function recordFeedback({ episodeId = '', contextKey = '', armId = '', reward = 1 } = {}) {
    // A separate verified event (e.g. Feynman pass) cannot close an assignment
    // or update the ten-minute learner. Keep it as a distinct audit record.
    if (episodeId || !contextKey || !ARM_MAP.has(armId)) return { ok: false, error: 'not_an_assignment_outcome' };
    appendLog({ kind: 'independent_feedback', contextKey, armId, reward: Number(Boolean(reward)) });
    return { ok: true, trained: false };
  }

  function recordDelivery({ episodeId, delivered, reason, nowMs = Date.now() } = {}) {
    const ep = state.pendingEpisodes.find((row) => row.id === episodeId);
    if (!ep || ep.rewardVersion !== REWARD_VERSION || ep.isControl || ep.delivery
      || !Number.isFinite(nowMs) || nowMs < ep.startedAtMs || nowMs >= ep.evaluateAfterMs
      || typeof delivered !== 'boolean' || (delivered ? reason !== 'dispatch_accepted'
        : !['no_receiver', 'dispatch_failed', 'attention_veto'].includes(reason))) {
      return { ok: false, error: 'invalid_delivery' };
    }
    ep.delivery = { delivered, reason, atMs: nowMs };
    saveState();
    return { ok: true };
  }

  function recordExperience({ episodeId = '', response = '' } = {}) {
    if (typeof episodeId !== 'string' || !episodeId.trim()) throw new TypeError('episodeId is required');
    if (!EXPERIENCE_RESPONSES.includes(response)) throw new TypeError(`response must be one of ${EXPERIENCE_RESPONSES.join(', ')}`);
    const ep = state.pendingEpisodes.find((item) => item.id === episodeId)
      || state.settledEpisodes.find((item) => item.id === episodeId);
    if (!ep || ep.rewardVersion !== REWARD_VERSION || !dispatched(ep)) return { ok: false, error: 'episode not found' };
    if (ep.experienceResponse) return { ok: true, alreadyRecorded: true, response: ep.experienceResponse };
    const lateNeutral = ep.trained && neutralResponses.includes(response);
    if (lateNeutral) {
      ep.trained = false;
      state.delayedEvaluations = state.delayedEvaluations.filter((row) => row.episodeId !== ep.id);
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
  function settlePendingEpisodes(nowMs = Date.now(), allowRetry = true) {
    if (!Number.isFinite(nowMs)) throw new TypeError('invalid settlement time');
    const due = [];
    const remain = [];
    for (const ep of state.pendingEpisodes || []) {
      if (nowMs >= Number(ep.evaluateAfterMs || 0)) due.push(ep);
      else remain.push(ep);
    }
    if (!due.length) return { ok: true, settled: 0 };

    const single = due.length === 1 && !remain.length;
    let settled = 0;
    let neutral = 0;
    for (const ep of due) {
      const validWindow = single && ep.rewardVersion === REWARD_VERSION && validSeconds(ep.baselineStudySec)
        && Number.isFinite(ep.startedAtMs) && ep.evaluateAfterMs === ep.startedAtMs + WINDOW_MS
        && nowMs <= ep.evaluateAfterMs + POLL_GRACE_MS
        && new Date(ep.startedAtMs).toDateString() === new Date(ep.evaluateAfterMs).toDateString();
      // Only a single unambiguous window can call the provider. Read it before
      // detaching anything: a thrown read remains retryable at the next poll.
      const endpoint = validWindow ? readEndpoint(ep) : null;
      state.pendingEpisodes = remain;
      if (validWindow && endpoint === null && allowRetry && !ep.retryRequested
          && nowMs - ep.evaluateAfterMs <= POLL_GRACE_MS - 60_000) {
        ep.retryRequested = true;
        remain.push(ep);
        continue;
      }
      if (!endpoint || (endpoint.measurementKind === 'lower_bound' && endpoint.gainedSec < SUCCESS_SEC)) {
        // Retain assignment and dispatch audit even if the endpoint is unknown.
        state.settledEpisodes.unshift({ ...ep, reward: null, trained: false, gainedSec: null,
          measurementKind: endpoint?.measurementKind ?? 'unavailable', throughMs: endpoint?.throughMs ?? null,
          windowStatus: 'unavailable', settledAt: new Date(nowMs).toISOString() });
        state.settledEpisodes = state.settledEpisodes.slice(0, 120);
        appendLog({
          kind: 'episode_neutral',
          summary: `干预结果标记为「${ep.experienceResponse || 'unavailable_window'}」，不更新策略胜负统计`,
          after: { episodeId: ep.id, contextKey: ep.contextKey, armId: ep.armId, response: ep.experienceResponse || "unavailable_window", rewardVersion: ep.rewardVersion ?? null },
        });
        neutral++;
        settled++;
        continue;
      }
      const { gainedSec, measurementKind, throughMs } = endpoint;
      const reward = gainedSec >= SUCCESS_SEC ? 1 : 0; // 10 分钟内产生 >= 3 分钟有效学习判定为有效回流
      const outcome = { ...ep, measurementKind, throughMs, gainedSec, reward, windowStatus: 'measured', settledAt: new Date(nowMs).toISOString() };
      outcome.trained = eligibleMrt(outcome) && (ep.isControl || dispatched(ep))
        && !neutralResponses.includes(ep.experienceResponse);
      state.settledEpisodes.unshift(outcome);
      state.settledEpisodes = state.settledEpisodes.slice(0, 120);
      if (!outcome.trained) {
        neutral++;
        settled++;
        continue;
      }
      applyReward({
        contextKey: ep.contextKey,
        armId: ep.armId,
        reward,
        reason: measurementKind === 'lower_bound' ? 'valid seconds >= ' + gainedSec : 'valid seconds = ' + gainedSec,
      });
      // 4.2 排入延迟真实成长评价队列（6 小时后核验是否产生真实产出/掌握/迁移，避免纯刷时长误导策略学习）
      if (!Array.isArray(state.delayedEvaluations)) state.delayedEvaluations = [];
      state.delayedEvaluations.push({
        id: `delay_${ep.id}`,
        episodeId: ep.id,
        contextKey: ep.contextKey,
        armId: ep.armId,
        rewardVersion: ep.rewardVersion,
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
      const source = state.settledEpisodes.find((ep) => ep.id === item.episodeId);
      if (item.rewardVersion !== REWARD_VERSION || !source?.trained || !eligibleMrt(source)
        || source.contextKey !== item.contextKey || source.armId !== item.armId
        || (!source.isControl && !dispatched(source)) || neutralResponses.includes(source.experienceResponse)) continue;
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
    const existingIds = new Set(snap.skills.map((s) => s.id));

    // The randomized comparison gates promotion; it does not identify an arm effect.
    const lift = computeCausalLift();
    const completeDispatch = !state.settledEpisodes.some((ep) =>
      ep?.rewardVersion === REWARD_VERSION && !ep.isControl && !dispatched(ep));
    const observations = state.settledEpisodes.filter((ep) => eligibleMrt(ep) && dispatched(ep)
      && ep.trained === true && !neutralResponses.includes(ep.experienceResponse));
    for (const arm of snap.globalArms || []) {
      if (arm.id === 'silent_observe') continue;
      const rows = observations.filter((ep) => ep.armId === arm.id
        && lift.byContext[ep.contextKey]?.verdict === 'positive_lift');
      const evidence = weightedGroup(rows);
      // Do not let a natural resume after a failed dispatch tip the group gate.
      if (completeDispatch && lift.overall.verdict === 'positive_lift' && evidence.ess + 1e-9 >= lift.minSamplesPerArm
          && evidence.mean >= 0.65 && !existingIds.has(arm.id)) {
        const sk = {
          id: arm.id,
          name: arm.name,
          kind: 'intervention_policy',
          rewardVersion: REWARD_VERSION,
          winRatePct: Math.round(evidence.mean * 100),
          pulls: rows.length,
          promotedAt: new Date(nowMs).toISOString(),
        };
        state.skills.unshift(sk);
        promoted.push(sk);
      } else if (existingIds.has(arm.id)) {
        const cur = snap.skills.find((s) => s.id === arm.id);
        if (cur?.rewardVersion === REWARD_VERSION && evidence.ess + 1e-9 >= lift.minSamplesPerArm) {
          cur.winRatePct = Math.round(evidence.mean * 100);
          cur.pulls = rows.length;
        }
      }
    }

    let archivedContracts = 0;
    if (GROWTH && typeof GROWTH.loadQuests === 'function' && typeof GROWTH.saveQuests === 'function') {
      try {
        const q = GROWTH.loadQuests();
        const list = Array.isArray(q.protocols) ? q.protocols : (Array.isArray(q.contracts) ? q.contracts : []);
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
    return { ok: true, promoted, archivedContracts, totalSkills: state.skills.filter((skill) => skill?.rewardVersion === REWARD_VERSION).length };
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

  function trainingBlocker(ep) {
    if (!ep || ep.trained) return '';
    if (neutralResponses.includes(ep.experienceResponse)) return '反馈标记为中性';
    if (!ep.isControl && !dispatched(ep)) {
      if (ep.delivery?.reason === 'attention_veto') return '提醒被打扰限制拦截';
      if (ep.delivery?.reason === 'no_receiver') return '没有在线接收端';
      return '未确认提醒送达';
    }
    if (!validSeconds(ep.baselineStudySec)) return '缺少起始学习记录';
    if (Date.parse(ep.settledAt) > ep.evaluateAfterMs + POLL_GRACE_MS) return '结算超出观测时限';
    if (ep.measurementKind === 'lower_bound') return '已确认的时长不足以判定结果';
    if (ep.windowStatus === 'unavailable') return '缺少连续学习记录';
    return '未满足训练条件';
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

    return {
      ok: true,
      learnerVersion: REWARD_VERSION,
      archivedLearners: state.archivedLearners.map((old) => ({
        learnerVersion: old.learnerVersion, historyCount: old.historyCount, skillsCount: old.skills.length,
        settledCount: old.settledEpisodes.length, pendingCount: old.pendingEpisodes.length,
      })),
      historyCount: state.historyCount,
      lastTrainingBlocker: trainingBlocker(state.settledEpisodes[0]),
      lastTrainedAt: state.settledEpisodes.find((ep) => ep.trained)?.settledAt,
      unavailableCount: state.settledEpisodes.filter((ep) => ep.windowStatus === 'unavailable').length,
      delayedCount: state.delayedEvaluations.length,
      feedbackCount: state.experienceFeedback.length,
      pendingCount: (state.pendingEpisodes || []).length,
      observationEndsAtMs: state.pendingEpisodes[0]?.evaluateAfterMs,
      autoExperimentReadyAtMs: autoExperimentReadyAt(),
      feedbackPendingEpisodes: pendingFeedback(),
      lifeContexts: activeLC,
      skills: state.skills.filter((skill) => skill?.rewardVersion === REWARD_VERSION),
      experienceFeedback: state.experienceFeedback.slice(0, 20),
      globalArms,
      byContext: ranking,
      logs: readLogs(20),
    };
  }

  function pendingFeedback() {
    return [
      ...(state.pendingEpisodes || []).map((episode) => ({ ...episode, settlement: 'pending' })),
      ...(state.settledEpisodes || []).filter((episode) => !episode.experienceResponse)
        .map((episode) => ({ ...episode, settlement: 'objective_settled' })),
    ].filter((episode) => episode.rewardVersion === REWARD_VERSION && dispatched(episode) && !episode.experienceResponse).map((episode) => ({
      id: episode.id,
      contextKey: episode.contextKey,
      armId: episode.armId,
      actionName: ARM_MAP.get(episode.armId).name,
      dispatchedAtMs: episode.delivery.atMs,
      settlement: episode.settlement,
      evaluateAfterMs: episode.evaluateAfterMs,
      settledAt: episode.settledAt || '',
    }));
  }

  // StudyGuard 4.6 · MRT 因果增益评估（提醒回流率 vs 静默对照回流率 + IPW 逆概率加权估计）
  function computeCausalLift({ contextKey = '', minSamplesPerArm = 3 } = {}) {
    if (!Number.isInteger(minSamplesPerArm) || minSamplesPerArm < 1) {
      throw new RangeError('minSamplesPerArm must be a positive integer');
    }
    const cleanCtx = typeof contextKey === 'string' ? contextKey.trim() : '';
    const unavailable = state.settledEpisodes.filter((ep) =>
      ep?.rewardVersion === REWARD_VERSION && ep.windowStatus === 'unavailable' && (!cleanCtx || ep.contextKey === cleanCtx));
    const validEpisodes = state.settledEpisodes.filter((ep) =>
      eligibleMrt(ep) && (!cleanCtx || ep.contextKey === cleanCtx));
    const round = (x) => Math.round(x * 1000) / 1000;
    const raw = (rows) => rows.length ? rows.filter((ep) => ep.reward === 1).length / rows.length : null;
    const summarizeBucket = (episodes, missing = unavailable) => {
      const treated = episodes.filter((ep) => !ep.isControl);
      const control = episodes.filter((ep) => ep.isControl);
      const t = weightedGroup(treated);
      const c = weightedGroup(control);
      const provenance = (group, controlGroup) => ({
        exact: group.filter((ep) => ep.measurementKind !== 'lower_bound').length,
        lowerBoundSuccess: group.filter((ep) => ep.measurementKind === 'lower_bound').length,
        unresolved: missing.filter((ep) => ep.isControl === controlGroup).length,
        unresolvedLowerBound: missing.filter((ep) => ep.isControl === controlGroup && ep.measurementKind === 'lower_bound').length,
      });
      const diagnostics = {
        rewardVersion: REWARD_VERSION,
        measurement: { treatment: provenance(treated, false), control: provenance(control, true),
          interpretation: 'observed_windows_only_selection_bias_possible' },
        verdictBasis: 'self_normalized_ipw',
        estimand: 'randomized_assignment',
        dispatchMeaning: 'channel_accepted_not_seen',
        unavailableTreatmentCount: missing.filter((ep) => !ep.isControl).length,
        unavailableControlCount: missing.filter((ep) => ep.isControl).length,
        dispatchAcceptedCount: treated.filter(dispatched).length,
        deliveryUnconfirmedCount: treated.filter((ep) => !dispatched(ep)).length,
        maxAllowedWeight: 20,
        treatmentCount: treated.length,
        controlCount: control.length,
        treatmentESS: round(t.ess),
        controlESS: round(c.ess),
      };
      if (Math.min(t.ess, c.ess) + 1e-9 < minSamplesPerArm) {
        return {
          ...diagnostics,
          status: 'insufficient_data',
          treatmentRate: null, controlRate: null, netLift: null, ipwLift: null, verdict: null,
        };
      }
      const tRate = raw(treated);
      const cRate = raw(control);
      // Descriptive threshold, not a significance test. Round only for display.
      const difference = t.mean - c.mean;
      return {
        ...diagnostics,
        status: 'sufficient',
        treatmentRate: round(tRate),
        controlRate: round(cRate),
        netLift: round(tRate - cRate),
        ipwLift: round(difference),
        verdict: difference >= 0.05 - 1e-12 ? 'positive_lift'
          : (difference <= -0.05 + 1e-12 ? 'negative_lift' : 'no_clear_lift'),
      };
    };

    const byContext = {};
    const ctxKeys = [...new Set([...validEpisodes, ...unavailable].map((e) => e.contextKey).filter(Boolean))];
    for (const k of ctxKeys) {
      byContext[k] = summarizeBucket(validEpisodes.filter((e) => e.contextKey === k), unavailable.filter((e) => e.contextKey === k));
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
    autoExperimentReadyAt,
    computeInterventionFatigue,
    getSettledEpisodes: () => structuredClone(state.settledEpisodes),
    getLearningArchive: () => structuredClone(state.archivedLearners),
    recordDelivery,
    recordFeedback,
    recordExperience,
    pendingFeedback,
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
