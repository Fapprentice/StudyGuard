// Agent 负责规划任务；本模块判断已有任务的证据并计算奖励。

export const TASK2_DEFAULT = {
  decay: [1, 0.7, 0.5],
  allowReject: true,
  rejectPenalty: 1 / 3,
};

export function allocateDailyProgress(totalValidMin, fixedTargetMin = 30, randomBaselineMin = 0) {
  const total = Math.max(0, Number(totalValidMin) || 0);
  const fixedTarget = Math.max(0, Number(fixedTargetMin) || 0);
  const baseline = Math.max(0, Number(randomBaselineMin) || 0);
  return {
    fixedMin: Math.min(total, fixedTarget),
    randomMin: Math.max(0, total - Math.max(fixedTarget, baseline)),
  };
}

// ctx: { validMin, entertainMin, unlocks, now }
export function judgeOne(it, ctx = {}) {
  const need = it.need || {};
  const now = ctx.now instanceof Date ? ctx.now : new Date();
  const validMin = Math.max(0, Number(ctx.validMin) || 0);

  if (it.done) return { prog: 1, met: true, why: '已结案' };

  // Keep support for older persisted all-day tasks until they settle.
  if (it.kind === 'allday') {
    const ok = (need.noEntertain ? (Number(ctx.entertainMin) || 0) === 0 : true)
      && (need.noUnlock ? (Number(ctx.unlocks) || 0) === 0 : true);
    const late = now.getHours() >= 23;
    return {
      prog: ok ? 1 : 0,
      met: ok && late,
      why: ok
        ? (late ? '全天保持住了' : '目前还干净，23 点后结算')
        : (need.noEntertain && (Number(ctx.entertainMin) || 0) > 0
          ? `已经打开过娱乐站 ${Math.round(Number(ctx.entertainMin) || 0)} 分钟`
          : `已经解锁手机 ${Number(ctx.unlocks) || 0} 次`),
      pendingLate: ok && !late,
    };
  }

  if (it.kind === 'manual') {
    const len = String(it.submitText || '').trim().length;
    const target = Math.max(1, Number(need.textLen) || 1);
    return {
      prog: Math.min(1, len / target),
      met: len >= target,
      why: len >= target ? '已提交' : `还差 ${target - len} 字`,
    };
  }

  const target = Math.max(1, Number(need.validMin) || it.est || 1);
  // Daily roles already receive their allocated minutes from allocateDailyProgress.
  const baseline = it.dailyRole || it.baselineValidMin === undefined ? 0 : it.baselineValidMin;
  if (!Number.isFinite(baseline) || baseline < 0) throw new RangeError('invalid baselineValidMin');
  const earned = validMin > baseline ? validMin - baseline : 0;
  const prog = Math.min(1, earned / target);
  const unlockOk = need.noUnlock ? (Number(ctx.unlocks) || 0) === 0 : true;
  const met = prog >= 1 && unlockOk;
  return {
    prog,
    met,
    why: met ? `有效 ${earned} 分钟，够了` : (!unlockOk ? '今天解锁过手机' : `有效 ${earned}/${target} 分钟`),
  };
}

export function decayOf(index, conf = {}) {
  const arr = Array.isArray(conf.decay) && conf.decay.length ? conf.decay : TASK2_DEFAULT.decay;
  return Number(arr[Math.min(index, arr.length - 1)]) || 1;
}

export function rewardOf(it, index, conf = {}) {
  const d = decayOf(index, conf);
  const base = it.reward || {};
  if (base.kind === 'minute') {
    return { kind: 'minute', min: Math.max(1, Math.round((Number(base.min) || 10) * d)), decay: d };
  }
  return { kind: 'item', decay: d, rare: d >= 1 };
}
