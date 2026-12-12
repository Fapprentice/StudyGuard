// StudyGuard 4.6 · 本地 AI 自评测与安全进化基线引擎
// 统一聚合：因果净增益（MRT）、推荐采纳/完成率、独立能力成长、撤销率、无效打扰与模型推理延迟

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';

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

  function recordRecommendationOutcome({ kind = 'task', event, itemId = '' } = {}) {
    if (typeof event !== 'string' || !VALID_REC_EVENTS.has(event)) {
      throw new TypeError(`event must be one of ${[...VALID_REC_EVENTS].join(', ')}`);
    }
    const cleanKind = typeof kind === 'string' && kind.trim() ? kind.trim().slice(0, 40) : 'task';
    const entry = {
      kind: cleanKind,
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
    const recentRecs = state.recommendations.filter((r) => (Date.parse(r.at || '') || 0) >= cutoff);
    const shown = recentRecs.filter((r) => r.event === 'shown').length;
    const accepted = recentRecs.filter((r) => r.event === 'accepted').length;
    const completed = recentRecs.filter((r) => r.event === 'completed').length;
    const dismissed = recentRecs.filter((r) => r.event === 'dismissed').length;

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
        acceptanceRate: shown > 0 ? Math.round((accepted / shown) * 1000) / 1000 : null,
        completionRate: accepted > 0 ? Math.round((completed / accepted) * 1000) / 1000 : null,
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

  function reload() {
    state = loadState();
    return getEvalSummary();
  }

  return {
    recordRecommendationOutcome,
    recordInferenceLatency,
    getEvalSummary,
    reload,
    filePath,
  };
}
