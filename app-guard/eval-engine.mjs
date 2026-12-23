// StudyGuard 4.6 · 本地 AI 自评测与安全进化基线引擎
// 统一聚合：因果净增益（MRT）、推荐采纳/完成率、独立能力成长、撤销率、无效打扰与模型推理延迟

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { eligibleMrt, REWARD_VERSION } from './evolution-engine.mjs';

const VALID_REC_EVENTS = new Set(['shown', 'accepted', 'completed', 'dismissed']);
const MAX_SAMPLES = 400;

function defaultState() {
  return {
    version: 1,
    recommendations: [],
    inferences: [],
    updatedAt: '',
  };
}

function percentile(sortedNums, p) {
  if (!sortedNums.length) return 0;
  const idx = Math.min(sortedNums.length - 1, Math.max(0, Math.ceil(sortedNums.length * p) - 1));
  return sortedNums[idx];
}

// StudyGuard 5.0 · 离线反事实策略评估（OPE: IPS / SNIPS / Doubly Robust）
export function evaluateOfflinePolicy(episodes, targetPolicyFn, { minSamples = 3, clipWeight = 10 } = {}) {
  if (!Array.isArray(episodes)) {
    throw new TypeError('episodes must be an array');
  }
  if (typeof targetPolicyFn !== 'function') {
    throw new TypeError('targetPolicyFn must be a function');
  }
  if (!Number.isInteger(minSamples) || minSamples < 1) {
    throw new RangeError('minSamples must be a positive integer');
  }
  if (typeof clipWeight !== 'number' || !Number.isFinite(clipWeight) || clipWeight <= 0) {
    throw new RangeError('clipWeight must be a positive finite number');
  }

  const valid = [];
  for (const ep of episodes) {
    if (!ep || typeof ep !== 'object') {
      throw new TypeError('each episode must be an object');
    }
    if (typeof ep.propensity !== 'number' || !Number.isFinite(ep.propensity) || ep.propensity <= 0 || ep.propensity > 1) {
      throw new RangeError('episode.propensity must be a finite number in (0, 1]');
    }
    if (typeof ep.reward !== 'number' || !Number.isFinite(ep.reward)) {
      throw new TypeError('episode.reward must be a finite number');
    }
    const targetProb = targetPolicyFn(ep);
    if (typeof targetProb !== 'number' || !Number.isFinite(targetProb) || targetProb < 0 || targetProb > 1) {
      throw new RangeError('targetPolicyFn must return a finite probability in [0, 1]');
    }
    valid.push({ ep, targetProb });
  }

  const n = valid.length;
  if (n < minSamples) {
    return {
      ok: true,
      status: 'insufficient_data',
      sampleCount: n,
      loggedMeanReward: n > 0 ? Math.round((valid.reduce((s, x) => s + x.ep.reward, 0) / n) * 1000) / 1000 : null,
      ipsEstimate: null,
      snipsEstimate: null,
      drEstimate: null,
      estimatedLift: null,
      effectiveSampleSize: 0,
    };
  }

  // In-sample, finite-action diagnostic only. A logged-action callback can
  // identify the direct term only if its probabilities are stable within each
  // (context, action) and exhaust the target distribution on observed actions.
  const contexts = new Map();
  let drUnavailableReason = null;
  let totalReward = 0;
  for (const { ep, targetProb } of valid) {
    totalReward += ep.reward;
    const ctx = String(ep.contextKey || 'default');
    const action = String(ep.armId || '');
    const actions = contexts.get(ctx) || new Map();
    const bucket = actions.get(action) || { sum: 0, count: 0, targetProb };
    if (Math.abs(bucket.targetProb - targetProb) > 1e-12) drUnavailableReason = 'inconsistent_target_policy';
    bucket.sum += ep.reward;
    bucket.count++;
    actions.set(action, bucket);
    contexts.set(ctx, actions);
  }
  const globalMean = totalReward / n;
  const direct = new Map();
  for (const [ctx, actions] of contexts) {
    let mass = 0;
    let value = 0;
    for (const bucket of actions.values()) {
      mass += bucket.targetProb;
      value += bucket.targetProb * (bucket.sum / bucket.count);
    }
    if (Math.abs(mass - 1) > 1e-9) drUnavailableReason ||= 'unsupported_target_distribution';
    direct.set(ctx, value);
  }

  let ipsSum = 0;
  let drSum = 0;
  let wSum = 0;
  let wSqSum = 0;

  for (const { ep, targetProb } of valid) {
    const ctx = String(ep.contextKey || 'default');
    const bucket = contexts.get(ctx).get(String(ep.armId || ''));
    const qHat = bucket.sum / bucket.count;

    const rawW = targetProb / ep.propensity;
    const w = Math.min(clipWeight, rawW);
    wSum += w;
    wSqSum += w * w;
    ipsSum += w * ep.reward;

    drSum += direct.get(ctx) + w * (ep.reward - qHat);
  }

  const loggedMeanReward = Math.round(globalMean * 1000) / 1000;
  const ipsEstimate = Math.round((ipsSum / n) * 1000) / 1000;
  const snipsEstimate = wSum > 0 ? Math.round((ipsSum / wSum) * 1000) / 1000 : 0;
  const drEstimate = drUnavailableReason ? null : Math.round((drSum / n) * 1000) / 1000;
  const estimatedLift = drUnavailableReason ? null : Math.round((drSum / n - globalMean) * 1000) / 1000;
  const effectiveSampleSize = wSqSum > 0 ? Math.round(((wSum * wSum) / wSqSum) * 100) / 100 : 0;

  return {
    ok: true,
    status: 'sufficient',
    sampleCount: n,
    loggedMeanReward,
    ipsEstimate,
    snipsEstimate,
    drEstimate,
    ...(drUnavailableReason ? { drUnavailableReason } : {}),
    estimatedLift,
    effectiveSampleSize,
  };
}

export function createEvalEngine({
  dataDir,
  GROWTH = null,
  EVOLUTION = null,
  PROACTIVE = null,
  nowFn = () => new Date(),
} = {}) {
  if (typeof dataDir !== 'string' || !dataDir.trim()) {
    throw new TypeError('createEvalEngine requires a non-empty dataDir');
  }
  const filePath = path.join(dataDir, 'eval-metrics.json');

  function loadState() {
    if (!existsSync(filePath)) return defaultState();
    const parsed = JSON.parse(readFileSync(filePath, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('corrupted eval-metrics.json');
    }
    return {
      ...defaultState(),
      ...parsed,
      recommendations: Array.isArray(parsed.recommendations) ? parsed.recommendations : [],
      inferences: Array.isArray(parsed.inferences) ? parsed.inferences : [],
    };
  }

  let state = loadState();

  function saveState() {
    mkdirSync(path.dirname(filePath), { recursive: true });
    state.updatedAt = nowFn().toISOString();
    const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
    writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf8');
    renameSync(tmp, filePath);
  }

  function recordRecommendationOutcome({ kind = 'task', event, itemId = '', sessionId } = {}) {
    if (typeof event !== 'string' || !VALID_REC_EVENTS.has(event)) {
      throw new TypeError(`event must be one of ${[...VALID_REC_EVENTS].join(', ')}`);
    }
    if (sessionId !== undefined && (event !== 'accepted' || typeof sessionId !== 'string' || !/^sess_[a-f0-9]{10}$/.test(sessionId)))
      throw new TypeError('invalid recommendation sessionId');
    const cleanKind = typeof kind === 'string' && kind.trim() ? kind.trim().slice(0, 40) : 'task';
    const entry = {
      kind: cleanKind,
      ...(sessionId === undefined ? {} : { sessionId }),
      event,
      itemId: typeof itemId === 'string' ? itemId.trim().slice(0, 80) : '',
      at: nowFn().toISOString(),
    };
    state.recommendations.push(entry);
    if (state.recommendations.length > MAX_SAMPLES) {
      state.recommendations = state.recommendations.slice(-MAX_SAMPLES);
    }
    saveState();
    return { ok: true, entry };
  }

  function recordCompletedIfAccepted({ itemId = '', sessionId = '' } = {}) {
    if (typeof itemId !== 'string') throw new TypeError('itemId must be a string');
    if (typeof sessionId !== 'string') throw new TypeError('sessionId must be a string');
    const cleanItem = itemId.trim().slice(0, 80);
    const cleanSess = sessionId.trim();
    if (!cleanItem && !cleanSess) return { ok: true, recorded: false };
    let matchIdx = -1;
    for (let i = state.recommendations.length - 1; i >= 0; i -= 1) {
      const rec = state.recommendations[i];
      if (!rec || rec.event !== 'accepted') continue;
      if (rec.sessionId && rec.sessionId !== cleanSess) continue;
      if (cleanItem && rec.itemId !== cleanItem) continue;
      if (rec.sessionId || cleanItem) { matchIdx = i; break; }
    }
    if (matchIdx < 0) return { ok: true, recorded: false };
    const accepted = state.recommendations[matchIdx];
    const alreadyCompleted = state.recommendations.slice(matchIdx + 1).some(
      (rec) => rec && rec.event === 'completed' && rec.kind === accepted.kind && rec.itemId === accepted.itemId,
    );
    if (alreadyCompleted) return { ok: true, recorded: false };
    const out = recordRecommendationOutcome({
      kind: accepted.kind,
      event: 'completed',
      itemId: accepted.itemId,
    });
    return { ok: true, recorded: true, entry: out.entry };
  }

  function recordInferenceLatency({ route = '', model = '', local = true, latencyMs, ok = true } = {}) {
    if (typeof latencyMs !== 'number' || !Number.isFinite(latencyMs) || latencyMs < 0) {
      throw new RangeError('latencyMs must be a non-negative finite number');
    }
    if (typeof ok !== 'boolean') {
      throw new TypeError('ok must be a boolean');
    }
    const entry = {
      route: typeof route === 'string' ? route.trim().slice(0, 64) : '',
      model: typeof model === 'string' ? model.trim().slice(0, 64) : '',
      local: Boolean(local),
      latencyMs: Math.round(latencyMs),
      ok,
      at: nowFn().toISOString(),
    };
    state.inferences.push(entry);
    if (state.inferences.length > MAX_SAMPLES) {
      state.inferences = state.inferences.slice(-MAX_SAMPLES);
    }
    saveState();
    return { ok: true, entry };
  }

  function getEvalSummary({ days = 30, minSamplesPerArm = 3 } = {}) {
    if (typeof days !== 'number' || !Number.isFinite(days) || days <= 0) {
      throw new RangeError('days must be a positive finite number');
    }
    const cutoff = nowFn().getTime() - days * 86_400_000;
    const recentRecs = state.recommendations.filter(r => Date.parse(r.at) >= cutoff && Date.parse(r.at) <= cutoff + days * 86400000);
    const seenItems = new Set(), starts = new Set(), finishes = new Set(), sessions = new Map();
    for (const rec of recentRecs) {
      if (!rec.itemId) continue;
      const key = JSON.stringify([rec.kind, rec.itemId]);
      if (rec.event === 'shown') seenItems.add(key);
      if (rec.event === 'accepted' && seenItems.has(key)) {
        starts.add(key);
        if (rec.sessionId) sessions.set(rec.sessionId, key);
      }
      if (rec.event === 'completed' && starts.has(key)) finishes.add(key);
    }
    const countDistinctEvent = (eventName) => {
      const seen = new Set();
      let anon = 0;
      for (const r of recentRecs) {
        if (r.event !== eventName) continue;
        const id = typeof r.itemId === 'string' ? r.itemId.trim() : '';
        if (id) seen.add(`${r.kind || ''}:${id}`);
        else anon += 1;
      }
      return seen.size + anon;
    };
    const shown = countDistinctEvent('shown');
    const accepted = countDistinctEvent('accepted');
    const completed = countDistinctEvent('completed');
    const dismissed = countDistinctEvent('dismissed');

    const recentInf = state.inferences.filter((i) => (Date.parse(i.at || '') || 0) >= cutoff);
    const latencies = recentInf.map((i) => i.latencyMs).sort((a, b) => a - b);
    const avgMs = latencies.length > 0
      ? Math.round(latencies.reduce((s, v) => s + v, 0) / latencies.length)
      : 0;

    let revokedCount = 0;
    let totalArtifacts = 0;
    let growthQuality = null;
    let capabilitySummary = null;
    if (GROWTH) {
      if (typeof GROWTH.loadQuests === 'function') {
        const q = GROWTH.loadQuests();
        const arts = (q.artifacts || []).filter((a) => a && (Date.parse(a.ts || '') || 0) >= cutoff);
        for (const art of arts) {
          if (art.status === 'verified' && art.trustTier !== 'self_report' && sessions.has(art.sessionId)) finishes.add(sessions.get(art.sessionId));
        }
        totalArtifacts = arts.length;
        revokedCount = arts.filter((a) => a.status === 'revoked').length;
      }
      if (typeof GROWTH.getGrowthQualitySummary === 'function') {
        growthQuality = GROWTH.getGrowthQualitySummary({ days });
      }
      if (typeof GROWTH.getCapabilitySummary === 'function') {
        capabilitySummary = GROWTH.getCapabilitySummary({ days });
      }
    }

    const causalLift = EVOLUTION && typeof EVOLUTION.computeCausalLift === 'function'
      ? EVOLUTION.computeCausalLift({ minSamplesPerArm })
      : null;

    const quietStats = PROACTIVE && typeof PROACTIVE.getQuietStats === 'function'
      ? PROACTIVE.getQuietStats()
      : null;
    const delivered = Number((quietStats && quietStats.deliveredInterventions) || 0);
    const declined = Number((quietStats && quietStats.declinedInterventions) || 0);

    return {
      ok: true,
      days,
      generatedAt: nowFn().toISOString(),
      causalLift,
      capabilitySummary,
      growthQuality,
      recommendations: {
        shown,
        accepted,
        completed,
        dismissed,
        matched: { shown: seenItems.size, started: starts.size, finished: finishes.size },
        acceptanceRate: seenItems.size ? Math.round(starts.size / seenItems.size * 1000) / 1000 : null,
        completionRate: starts.size ? Math.round(finishes.size / starts.size * 1000) / 1000 : null,
      },
      safety: {
        totalArtifacts,
        revokedCount,
        revokeRate: totalArtifacts > 0 ? Math.round((revokedCount / totalArtifacts) * 1000) / 1000 : 0,
        deliveredInterventions: delivered,
        declinedInterventions: declined,
        unwantedDisturbanceRate: delivered > 0 ? Math.round((Math.min(declined, delivered) / delivered) * 1000) / 1000 : 0,
      },
      inference: {
        count: recentInf.length,
        localCount: recentInf.filter((i) => i.local).length,
        cloudCount: recentInf.filter((i) => !i.local).length,
        errorCount: recentInf.filter((i) => !i.ok).length,
        avgMs,
        p95Ms: percentile(latencies, 0.95),
      },
    };
  }

  function evaluateCandidatePolicy(targetPolicyFn, { minSamples = 3, clipWeight = 10, policyScope = 'action' } = {}) {
    if (!EVOLUTION || typeof EVOLUTION.getSettledEpisodes !== 'function') {
      throw new Error('EVOLUTION.getSettledEpisodes is required for offline policy evaluation');
    }
    // MRT logs the probability of assignment to the group, not the chosen
    // Thompson arm. Keep the generic evaluator independent of this log schema.
    const history = EVOLUTION.getSettledEpisodes();
    const episodes = history.filter(eligibleMrt).map(({ contextKey, isControl, propensity, reward }) => ({
      contextKey, isControl, propensity, reward,
      armId: isControl ? 'silent_observe' : 'active_intervention',
    }));
    const controlCount = episodes.filter((ep) => ep.isControl).length;
    const diagnostics = {
      rewardVersion: REWARD_VERSION,
      propensityScope: 'assignment_group',
      estimand: 'randomized_assignment',
      excludedCount: history.length - episodes.length,
      controlCount,
      treatmentCount: episodes.length - controlCount,
    };
    if (typeof targetPolicyFn !== 'function') throw new TypeError('targetPolicyFn must be a function');
    // Never silently reinterpret an existing concrete-action policy as a group policy.
    const groupPolicy = policyScope === 'assignment_group';
    const report = evaluateOfflinePolicy(groupPolicy ? episodes : [], targetPolicyFn, { minSamples, clipWeight });
    if (!groupPolicy) {
      return {
        ...report, ...diagnostics, reason: 'action_propensities_unavailable',
        excludedCount: history.length,
      };
    }
    const reason = episodes.length < minSamples ? 'too_few_eligible_samples'
      : controlCount === 0 || controlCount === episodes.length ? 'missing_assignment_group'
        : report.effectiveSampleSize === 0 ? 'no_target_support' : null;
    if (reason) {
      return {
        ...report, ...diagnostics, status: 'insufficient_data', reason,
        ipsEstimate: null, snipsEstimate: null, drEstimate: null, estimatedLift: null,
      };
    }
    return { ...report, ...diagnostics };
  }

  function reload() {
    state = loadState();
    return getEvalSummary();
  }

  return {
    recordRecommendationOutcome,
    recordCompletedIfAccepted,
    recordInferenceLatency,
    getEvalSummary,
    evaluateCandidatePolicy,
    reload,
    filePath,
  };
}
