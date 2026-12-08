// StudyGuard 4.0 · 试点验收统计引擎
// 汇总断点恢复率、三层证据与试炼匹配纠错率、进化体验反馈分布与学习掌握度。
// 所有比率均保留显式分母，样本不足时返回 null 而非虚假百分比。

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function ratioOrNull(numerator, denominator) {
  if (!Number.isFinite(denominator) || denominator <= 0) return null;
  return Number((numerator / denominator).toFixed(4));
}

export function computePilotReport({
  growthDashboard,
  learningState,
  evolutionStatus = null,
  now = new Date(),
} = {}) {
  if (!isPlainObject(growthDashboard)) {
    throw new TypeError('computePilotReport requires a growthDashboard object');
  }
  if (!isPlainObject(learningState)) {
    throw new TypeError('computePilotReport requires a learningState object');
  }
  if (evolutionStatus !== null && !isPlainObject(evolutionStatus)) {
    throw new TypeError('evolutionStatus must be an object or null');
  }
  const timestamp = now instanceof Date ? now : new Date(now);
  if (Number.isNaN(timestamp.getTime())) {
    throw new TypeError('now must be a valid Date or timestamp');
  }

  // 1. 主线断点与接续统计
  const mainQuests = Array.isArray(growthDashboard.quests?.main) ? growthDashboard.quests.main : [];
  const savedBreakpoints = mainQuests.filter((q) => q && (String(q.nextStep || '').trim() || String(q.resumeTarget || '').trim()));
  const resumedBreakpoints = savedBreakpoints.filter((q) => Number(q.actualMin || 0) > 0 || q.status === 'done' || q.status === 'active');
  const reentryQuests = mainQuests.filter((q) => q && Boolean(q.reentryDate));

  // 2. 作品证据与试炼候选匹配纠错率
  const artifacts = Array.isArray(growthDashboard.artifacts) ? growthDashboard.artifacts : [];
  const verifiedArtifacts = artifacts.filter((a) => a && a.status === 'verified').length;
  const pendingReviewArtifacts = artifacts.filter((a) => a && a.status === 'pending_review').length;

  const trialMatches = Array.isArray(growthDashboard.trialMatchesHistory)
    ? growthDashboard.trialMatchesHistory
    : (Array.isArray(growthDashboard.trialMatches) ? growthDashboard.trialMatches : []);
  const tmCounts = { pending: 0, confirmed: 0, corrected: 0, rejected: 0 };
  for (const match of trialMatches) {
    if (match && Object.hasOwn(tmCounts, match.status)) tmCounts[match.status] += 1;
  }
  const resolvedMatches = tmCounts.confirmed + tmCounts.corrected + tmCounts.rejected;

  // 3. 自主进化体验反馈分布
  const feedbackList = Array.isArray(evolutionStatus?.experienceFeedback) ? evolutionStatus.experienceFeedback : [];
  const feedbackCounts = {
    continued_study: 0,
    planned_rest: 0,
    output_only: 0,
    declined_reminder: 0,
  };
  for (const item of feedbackList) {
    if (item && Object.hasOwn(feedbackCounts, item.response)) {
      feedbackCounts[item.response] += 1;
    }
  }
  const totalFeedback = feedbackList.length;
  const neutralFeedback = feedbackCounts.planned_rest + feedbackCounts.output_only + feedbackCounts.declined_reminder;

  // 4. 自适应学习任务结果、辅助条件与掌握度
  const outcomes = Array.isArray(learningState.outcomes) ? learningState.outcomes : [];
  const resultCounts = { completed: 0, partial: 0, blocked: 0, skipped: 0 };
  const assistCounts = { independent: 0, reference: 0, ai_assisted: 0, unobserved: 0 };
  const masteryCounts = { pending: 0, guided: 0, independent_pass: 0, transfer_pass: 0 };
  for (const out of outcomes) {
    if (!out) continue;
    if (Object.hasOwn(resultCounts, out.result)) resultCounts[out.result] += 1;
    if (Object.hasOwn(assistCounts, out.assistMode)) assistCounts[out.assistMode] += 1;
    if (Object.hasOwn(masteryCounts, out.masteryState)) masteryCounts[out.masteryState] += 1;
  }
  const nonSkippedOutcomes = outcomes.length - resultCounts.skipped;
  const passedMastery = masteryCounts.independent_pass + masteryCounts.transfer_pass;
  const completedComparisons = (Array.isArray(learningState.comparisons) ? learningState.comparisons : [])
    .filter((c) => c && c.status === 'completed').length;

  const evidenceCount = Array.isArray(learningState.evidenceItems) ? learningState.evidenceItems.length : 0;
  const sampleTotal = outcomes.length + artifacts.length + totalFeedback;
  const hasEnoughSamples = outcomes.length >= 3 || artifacts.length >= 3;

  return {
    generatedAt: timestamp.toISOString(),
    hasEnoughSamples,
    sampleTotal,
    breakpoints: {
      mainQuestCount: mainQuests.length,
      savedCount: savedBreakpoints.length,
      resumedCount: resumedBreakpoints.length,
      resumeRate: ratioOrNull(resumedBreakpoints.length, savedBreakpoints.length),
      reentryCount: reentryQuests.length,
    },
    evidence: {
      totalArtifacts: artifacts.length,
      verifiedArtifacts,
      pendingReviewArtifacts,
      verifiedRate: ratioOrNull(verifiedArtifacts, artifacts.length),
      aggregatedLocalEvidence: evidenceCount,
    },
    trialMatches: {
      ...tmCounts,
      resolvedCount: resolvedMatches,
      correctionRate: ratioOrNull(tmCounts.corrected + tmCounts.rejected, resolvedMatches),
    },
    evolutionFeedback: {
      ...feedbackCounts,
      total: totalFeedback,
      neutralRate: ratioOrNull(neutralFeedback, totalFeedback),
      declinedRate: ratioOrNull(feedbackCounts.declined_reminder, totalFeedback),
    },
    learning: {
      totalOutcomes: outcomes.length,
      nonSkippedOutcomes,
      results: resultCounts,
      assistModes: assistCounts,
      mastery: masteryCounts,
      independentMasteryRate: ratioOrNull(passedMastery, nonSkippedOutcomes),
      completedComparisons,
      directionRevision: Number(learningState.direction?.revision || 0),
      hasRollbackSnapshot: Boolean(learningState.previousDirection),
    },
  };
}
