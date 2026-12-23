// StudyGuard 4.8 · 个人成长数字孪生状态模型（Personal Growth Digital Twin）
// 聚合精力状态、能力画像、行为习惯与长期项目，每条判断均附证据来源、置信度与更新时间。

import { REWARD_VERSION } from './evolution-engine.mjs';

export function buildDigitalTwinSnapshot({
  GROWTH = null,
  MEMORY_STORE = null,
  PROJECTS = null,
  WATCH = null,
  EVOLUTION = null,
  PROACTIVE = null,
  nowMs = Date.now(),
} = {}) {
  if (!Number.isFinite(nowMs)) throw new TypeError('nowMs must be a finite timestamp');
  const updatedAt = new Date(nowMs).toISOString();
  const latest = EVOLUTION?.pendingFeedback?.()
    .filter(ep => ep.dispatchedAtMs <= nowMs && nowMs - ep.dispatchedAtMs < 86_400_000)
    .sort((a,b) => b.dispatchedAtMs - a.dispatchedAtMs)[0];
  const watchStatus = WATCH && typeof WATCH.status === 'function' ? WATCH.status() : {};
  const vitalState = watchStatus.hostVitalState || { code: 'unavailable', label: '未接入体征' };

  const dash = GROWTH && typeof GROWTH.getDashboard === 'function'
    ? GROWTH.getDashboard({ vitalState })
    : {};
  const capSummary = GROWTH && typeof GROWTH.getCapabilitySummary === 'function'
    ? GROWTH.getCapabilitySummary({ days: 30 })
    : { total: 0, independentCount: 0, crossSceneCount: 0, aiAssistedCount: 0, pendingDelayedChecks: [], dueCheckCount: 0, byLevel: {} };
  const growthQuality = GROWTH && typeof GROWTH.getGrowthQualitySummary === 'function'
    ? GROWTH.getGrowthQualitySummary({ days: 30 })
    : { total: 0, realGrowthRatePct: 0, avgScore: 0, counts: {} };
  const fsrsShadow = GROWTH && typeof GROWTH.getFsrsShadowReport === 'function'
    ? GROWTH.getFsrsShadowReport()
    : null;

  const activeProject = PROJECTS && typeof PROJECTS.getActiveResumeContext === 'function'
    ? PROJECTS.getActiveResumeContext()
    : null;
  const confirmedGoals = MEMORY_STORE && typeof MEMORY_STORE.listMemories === 'function'
    ? (MEMORY_STORE.listMemories({ category: 'goal', provenance: 'user_confirmed' }).items || []).slice(0, 5)
    : [];
  const causalLift = EVOLUTION && typeof EVOLUTION.computeCausalLift === 'function'
    ? EVOLUTION.computeCausalLift()
    : null;
  const quietStats = PROACTIVE && typeof PROACTIVE.getQuietStats === 'function'
    ? PROACTIVE.getQuietStats()
    : null;

  // 1) 精力与状态估计（融合手表睡眠/体征 + 节律黄金窗 + 负荷估算）
  const readiness = dash.readiness || {};
  const chrono = dash.chronobiology || {};
  const sleepHours = Number(watchStatus?.latest?.metrics?.sleep?.hours);
  const hasRealSleep = Number.isFinite(sleepHours) && sleepHours > 0;
  let energyScore = Number.isFinite(Number(readiness.score)) ? Number(readiness.score) : 65;
  const energyEvidence = [];
  if (hasRealSleep) {
    energyEvidence.push(`手表记录睡眠 ${sleepHours.toFixed(1)} 小时`);
    if (sleepHours < 6) energyScore = Math.min(energyScore, 48);
    else if (sleepHours >= 7.5) energyScore = Math.min(100, energyScore + 8);
  }
  if (chrono.isGoldenNow) {
    energyEvidence.push(`当前处于个人高产黄金时段（${(chrono.goldenSlot && chrono.goldenSlot.label) || '黄金窗'}）`);
    energyScore = Math.min(100, energyScore + 6);
  }
  if (!energyEvidence.length) energyEvidence.push('基于近 7 日本地行为节律估算（未接入实时睡眠）');
  const energyLevel = energyScore >= 75 ? 'high' : (energyScore >= 55 ? 'steady' : 'conserve');
  const recommendedBlockMin = energyLevel === 'high' ? 35 : (energyLevel === 'steady' ? 25 : 15);
  const energyConfidence = hasRealSleep ? 0.85 : (growthQuality.total >= 5 ? 0.65 : 0.45);

  // 2) 能力画像与待验证缺口
  const attrs = ((dash.profile && dash.profile.attributes) || []).slice(0, 6).map((a) => ({
    id: a.id,
    name: a.name,
    level: a.level || 1,
    rusty: Boolean(a.rusty),
    daysSincePractice: Number(a.daysSincePractice || 0),
  }));
  const capabilityConfidence = capSummary.total >= 5 ? 0.85 : (capSummary.total >= 2 ? 0.65 : 0.4);

  // 3) 行为习惯与干预灵敏度
  const ins = dash.insights || {};
  const overall = causalLift?.overall;
  const behaviorEvidence = [
    `近 7 日活跃 ${ins.activeDays7 || 0}/7 天，连击 ${ins.streak || 0} 天`,
    overall?.status === 'sufficient' && overall.rewardVersion === REWARD_VERSION && Number.isFinite(overall.ipwLift)
      ? `分配至干预组与静默组的加权差值：${Math.round(overall.ipwLift * 1000) / 10} 个百分点（不代表实际阅读或干预效果）`
      : '加权差值：暂无估计（可用对照样本不足）',
  ];

  // 4) 下一步行动推演（严格附证据、置信度与更新时间）
  const dueCheck = (capSummary.pendingDelayedChecks || [])[0] || null;
  let recommendedPlan;
  if (energyLevel === 'conserve') {
    recommendedPlan = {
      kind: 'low_friction_step',
      title: activeProject ? `低阻力推进「${activeProject.title}」最小一步` : '先做 15 分钟低阻力启动，不强求长时攻坚',
      durationMin: 15,
      rationale: hasRealSleep && sleepHours < 6
        ? `昨晚睡眠偏短（${sleepHours.toFixed(1)}h），已自动降低单轮连续专注要求。`
        : '当前估算精力偏低，先用 15 分钟保底推进避免透支。',
      evidence: energyEvidence,
      confidence: energyConfidence,
      updatedAt,
    };
  } else if (dueCheck) {
    recommendedPlan = {
      kind: 'delayed_retest',
      title: `独立复测（第 ${dueCheck.intervalDay} 天）：${dueCheck.title}`,
      artifactId: dueCheck.artifactId,
      durationMin: 10,
      rationale: `已到第 ${dueCheck.intervalDay} 天。请先收起资料和 AI 提示，独立复述或重做，再记录结果。`,
      evidence: [`待验证成果 ${dueCheck.artifactId}`, `到期时间 ${dueCheck.dueAt}`],
      confidence: 0.9,
      updatedAt,
    };
  } else if (activeProject) {
    recommendedPlan = {
      kind: 'project_push',
      title: activeProject.nextConcreteStep || `推进项目「${activeProject.title}」`,
      projectId: activeProject.projectId,
      durationMin: recommendedBlockMin,
      rationale: activeProject.currentBlocker
        ? `上次停在卡点「${activeProject.currentBlocker}」，趁当前状态先独立攻克 ${recommendedBlockMin} 分钟。`
        : `项目进度 ${activeProject.milestoneProgress}，适合趁当前节奏连续推进 ${recommendedBlockMin} 分钟。`,
      evidence: [
        `活跃项目：${activeProject.title}（${activeProject.milestoneProgress}）`,
        ...energyEvidence,
      ],
      confidence: Math.round(((energyConfidence + capabilityConfidence) / 2) * 100) / 100,
      updatedAt,
    };
  } else {
    recommendedPlan = {
      kind: 'independent_build',
      title: '挑选一件能产生真实产出的任务独立完成',
      durationMin: recommendedBlockMin,
      rationale: '当前无进行中长期项目，建议立项一个 1–2 周可交付的小项目作为能力沉淀锚点。',
      evidence: energyEvidence,
      confidence: energyConfidence,
      updatedAt,
    };
  }

  return {
    ok: true,
    updatedAt,
    energyState: {
      score: Math.round(energyScore),
      level: energyLevel,
      recommendedBlockMin,
      confidence: energyConfidence,
      evidence: energyEvidence,
      updatedAt,
    },
    capabilityState: {
      independentCount: capSummary.independentCount,
      crossSceneCount: capSummary.crossSceneCount,
      aiAssistedCount: capSummary.aiAssistedCount,
      byLevel: capSummary.byLevel,
      realGrowthRatePct: growthQuality.realGrowthRatePct,
      pendingDelayedChecks: capSummary.pendingDelayedChecks || [],
      dueCheckCount: capSummary.dueCheckCount,
      attributes: attrs,
      confidence: capabilityConfidence,
      updatedAt,
    },
    behaviorState: {
      reminderFeedback: latest ? { id: latest.id, actionName: latest.actionName, dispatchedAtMs: latest.dispatchedAtMs } : null,
      streakDays: ins.streak || 0,
      activeDays7: ins.activeDays7 || 0,
      goldenSlot: chrono.goldenSlot || null,
      causalLift: causalLift ? causalLift.overall : null,
      quietStats,
      evidence: behaviorEvidence,
      updatedAt,
    },
    projectAlignment: {
      activeProject,
      confirmedGoals: confirmedGoals.map((g) => ({ id: g.id, summary: g.summary, updatedAt: g.updatedAt })),
    },
    fsrsShadow,
    recommendedPlan,
  };
}
