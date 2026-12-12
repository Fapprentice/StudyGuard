// StudyGuard 4.5 · 自主成长四阶段与可观测自主指标
// 评估用户是否正在逐步摆脱外部监督，实现「系统越用越安静、用户越用越自主」。

export const AUTONOMY_STAGES = Object.freeze([
  { id: 'starter', label: '启动期', role: '引导者', hourlyBudget: 4, showMicroSteps: true, defaultSilent: false },
  { id: 'builder', label: '培养期', role: '教练', hourlyBudget: 3, showMicroSteps: true, defaultSilent: false },
  { id: 'autonomous', label: '自主期', role: '助手', hourlyBudget: 2, showMicroSteps: false, defaultSilent: false },
  { id: 'advisor', label: '成熟期', role: '顾问', hourlyBudget: 1, showMicroSteps: false, defaultSilent: true },
]);

function assertNonNegativeInt(val, name) {
  if (typeof val !== 'number' || !Number.isFinite(val) || val < 0) {
    throw new RangeError(`${name} must be a non-negative finite number`);
  }
  return val;
}

export function computeAutonomyMetrics({
  totalSessions = 0,
  selfInitiatedSessions = 0,
  unforcedCompletions = 0,
  totalInterventions = 0,
  declinedInterventions = 0,
  recentOutputCount = 0,
  priorOutputCount = 0,
  prevStageId = 'starter',
} = {}) {
  const totalSess = assertNonNegativeInt(totalSessions, 'totalSessions');
  const selfSess = assertNonNegativeInt(selfInitiatedSessions, 'selfInitiatedSessions');
  const unforced = assertNonNegativeInt(unforcedCompletions, 'unforcedCompletions');
  const totalInt = assertNonNegativeInt(totalInterventions, 'totalInterventions');
  const declinedInt = assertNonNegativeInt(declinedInterventions, 'declinedInterventions');
  const recentOut = assertNonNegativeInt(recentOutputCount, 'recentOutputCount');
  const priorOut = assertNonNegativeInt(priorOutputCount, 'priorOutputCount');

  if (selfSess > totalSess) throw new RangeError('selfInitiatedSessions cannot exceed totalSessions');
  if (unforced > totalSess) throw new RangeError('unforcedCompletions cannot exceed totalSessions');
  if (declinedInt > totalInt) throw new RangeError('declinedInterventions cannot exceed totalInterventions');

  const selfInitiatedRate = totalSess > 0 ? Math.round((selfSess / totalSess) * 100) / 100 : 0;
  const unforcedCompletionRate = totalSess > 0 ? Math.round((unforced / totalSess) * 100) / 100 : 0;
  const interventionDeclineRate = totalInt > 0 ? Math.round((declinedInt / totalInt) * 100) / 100 : 0;
  const postFadeStability = priorOut > 0
    ? Math.round((recentOut / priorOut) * 100) / 100
    : (recentOut > 0 ? 1 : 0);

  let stage = AUTONOMY_STAGES[0];
  if (totalSess >= 18 && selfInitiatedRate >= 0.8 && unforcedCompletionRate >= 0.8 && postFadeStability >= 0.85) {
    stage = AUTONOMY_STAGES[3];
  } else if (totalSess >= 10 && selfInitiatedRate >= 0.65 && unforcedCompletionRate >= 0.65) {
    stage = AUTONOMY_STAGES[2];
  } else if (totalSess >= 4 && (selfInitiatedRate >= 0.4 || unforcedCompletionRate >= 0.5)) {
    stage = AUTONOMY_STAGES[1];
  }

  // 滞后防抖：若上一阶段为成熟期且近期产出保持稳定（>=0.8），避免单次波动骤降
  if (prevStageId === 'advisor' && stage.id === 'autonomous' && postFadeStability >= 0.8 && selfInitiatedRate >= 0.72) {
    stage = AUTONOMY_STAGES[3];
  }

  return {
    stage,
    metrics: {
      totalSessions: totalSess,
      selfInitiatedRate,
      unforcedCompletionRate,
      interventionDeclineRate,
      postFadeStability,
    },
  };
}
