import { dayOf } from './validtime.mjs';

export function clock(day, time) {
  if (typeof time !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) throw new TypeError('请填写有效的时分');
  const ms = Date.parse(day + 'T' + time);
  if (!Number.isFinite(ms) || dayOf(ms) !== day) throw new RangeError('无效日期');
  return ms;
}

export function available(t) {
  return !t.doneToday && (!t.status || t.status === 'active');
}

export function validateSlots(input, previous, card, quests, locked, now) {
  if (!Array.isArray(input) || input.length > 2) throw new TypeError('今天最多安排两个时段');
  const slots = input.map(({id, taskId, start, end, fixed}) => {
    if (![1,2].includes(id) || typeof fixed !== 'boolean' || !card.taskIds.includes(taskId)) throw new TypeError('时段或关联主线无效');
    const from = clock(dayOf(now), start);
    const until = clock(dayOf(now), end);
    if (from >= until || until > card.until || card.rest.some(r => start < r.end && end > r.start)) {
      throw new RangeError('请核对起止时间、项目有效期与保护时段');
    }
    return {id, taskId, start, end, fixed, from, until};
  }).sort((a,b) => a.from - b.from);
  if (slots.length === 2 && (slots[0].id === slots[1].id || slots[0].until > slots[1].from)) {
    throw new RangeError('两个时段不能重复或重叠');
  }
  const same = slot => previous.some(p => p.id === slot.id && JSON.stringify(p) === JSON.stringify(slot));
  for (const old of previous) {
    if (slots.some(s => s.id === old.id && same(s))) continue;
    if (old.fixed || old.from <= now || locked.includes(old.taskId) || quests.activeSession?.questId === old.taskId) {
      throw new RangeError('固定、已开始、核心锁定或正在专注的时段不能移动');
    }
  }
  for (const slot of slots.filter(s => !same(s))) {
    if (slot.from <= now || quests.activeSession?.questId === slot.taskId ||
        !quests.main.some(t => t.id === slot.taskId && available(t))) throw new RangeError('只能为未开始的可用主线安排未来时段');
  }
  return slots;
}

export function nextSlot(plan, main, now) {
  const task = id => main.find(t => t.id === id && available(t));
  if (plan.choice && task(plan.choice)) return {task:task(plan.choice), basis:'choice'};
  const slot = plan.slots.find(s => now < s.until && task(s.taskId));
  if (slot) return {task:task(slot.taskId), basis:now < slot.from ? 'upcoming' : 'slot', slot};
  return null;
}

const DAY_MS = 86400000;

export function validateScheduleAuth(input, card, now) {
  if (!input || typeof input !== 'object') throw new TypeError('请提供有效的排程授权配置');
  if (!card) throw new RangeError('请先确认有效的项目卡');
  const {enabled, mode, fromTaskId, toTaskId, windowStart, windowEnd, maxShiftMin, maxPerDay, expires} = input;
  if (typeof enabled !== 'boolean') throw new TypeError('请明确指定是否启用排程授权');
  if (mode !== 'confirm' && mode !== 'auto') throw new TypeError('排程模式仅支持单次确认（confirm）或限权自动交换（auto）');
  if (typeof fromTaskId !== 'string' || typeof toTaskId !== 'string' ||
      !card.taskIds.includes(fromTaskId) || !card.taskIds.includes(toTaskId) || fromTaskId === toTaskId) {
    throw new RangeError('请选择同一项目内的两条不同主线作为顺延与提前对象');
  }
  const day = dayOf(now);
  const wStart = clock(day, windowStart);
  const wEnd = clock(day, windowEnd);
  if (wStart >= wEnd) throw new RangeError('授权时间窗口的开始必须早于结束');
  if (!Number.isSafeInteger(maxShiftMin) || maxShiftMin < 1 || maxShiftMin > 30) {
    throw new RangeError('单时段最大移动分钟须为 1–30 的整数');
  }
  if (maxPerDay !== 1) throw new RangeError('首版每天至多自动调整 1 次');
  if (typeof expires !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(expires)) {
    throw new TypeError('请填写有效的授权到期日（YYYY-MM-DD）');
  }
  const expEnd = clock(expires, '23:59');
  if (expEnd < now || expires > card.expires) {
    throw new RangeError('授权到期日须在今天至项目有效期之间');
  }
  if (clock(expires, '00:00') > clock(day, '00:00') + 7 * DAY_MS) {
    throw new RangeError('首版单次授权最长不超过 7 天');
  }
  return {enabled, mode, fromTaskId, toTaskId, windowStart, windowEnd, maxShiftMin, maxPerDay: 1, expires};
}

export function planSwap({plan, card, quests, locked = [], auth, proof, now, debateFrozen = false, todayReceipts = [], blockedSignatures = []}) {
  const deny = (code, reason) => ({feasible: false, code, reason});
  if (!card || now < card.since || now >= card.until) return deny('card_inactive', '项目卡已过期或未生效');
  if (!auth) return deny('no_auth', '尚未配置计划调整授权');
  if (auth.revokedAt) return deny('revoked', '排程授权已撤回');
  const day = dayOf(now);
  if (auth.pausedDay === day) return deny('paused_today', '今日已暂停自动排程');
  if (day > auth.expires) return deny('expired', '排程授权已到期');
  if (quests.activeSession) return deny('focusing', '专注会话进行中，不调整计划');
  if (card.rest.some(r => clock(day, r.start) <= now && now < clock(day, r.end))) {
    return deny('rest_window', '当前处于保护休息时段，不调整计划');
  }
  if (debateFrozen) return deny('debate_frozen', '当前处于讨论中或已明确坚持原计划，排程提案已冻结');
  if (todayReceipts.length >= auth.maxPerDay) return deny('daily_limit', '今日自动调整次数已达上限（1 次/天）');
  if (!proof || proof.usedSec < card.budgetMin * 60) {
    return deny('budget_not_exhausted', '可核对投入尚未达到项目预算上限');
  }
  if (proof.receipts > 0) return deny('receipt_present', '已有交付回执，无需触发预算交换');
  if (plan.choice) return deny('manual_choice', '首页已手动指定主线，保留本人选择');
  if (!Array.isArray(plan.slots) || plan.slots.length !== 2) {
    return deny('need_two_slots', '今日需要安排两个同项目弹性时段才能执行交换');
  }
  const [s1, s2] = [...plan.slots].sort((a, b) => a.from - b.from);
  if (s1.taskId === auth.toTaskId && s2.taskId === auth.fromTaskId) {
    return deny('already_prioritized', '优先验收任务已排在更早时段');
  }
  if (s1.taskId !== auth.fromTaskId || s2.taskId !== auth.toTaskId) {
    return deny('task_mismatch', '今日两个时段的主线与授权规则不匹配');
  }
  if (s1.fixed || s2.fixed) return deny('slot_fixed', '存在固定时段，不能移动');
  if (s1.from <= now || s2.from <= now) return deny('slot_started', '时段已开始或已过时，不能移动');
  if (locked.includes(s1.taskId) || locked.includes(s2.taskId)) {
    return deny('slot_locked', '核心锁定任务不可自动交换');
  }
  const t1 = quests.main.find(t => t.id === s1.taskId && available(t));
  const t2 = quests.main.find(t => t.id === s2.taskId && available(t));
  if (!t1 || !t2) return deny('task_unavailable', '关联主线已完成或不可用');
  const wEnd = clock(day, auth.windowEnd);
  if (now >= wEnd || s1.start < auth.windowStart || s2.end > auth.windowEnd) {
    return deny('outside_window', `时段超出授权窗口（${auth.windowStart}–${auth.windowEnd}）`);
  }
  if (card.rest.some(r => (s1.start < r.end && s1.end > r.start) || (s2.start < r.end && s2.end > r.start))) {
    return deny('rest_overlap', '时段与保护休息时间重叠，禁止移动');
  }
  if ((s1.until - s1.from) !== (s2.until - s2.from)) {
    return deny('unequal_duration', '仅允许交换等长时段，不得拉长或压缩工时');
  }
  const shiftMs = s2.from - s1.from;
  const shiftMin = Math.round(shiftMs / 60000);
  if (shiftMs <= 0 || shiftMin > auth.maxShiftMin || shiftMin > 30) {
    return deny('shift_too_large', `时段需移动 ${shiftMin} 分钟，超过授权上限 ${auth.maxShiftMin} 分钟`);
  }
  const signature = [day, card.version, s1.taskId, s1.start, s1.end, s2.taskId, s2.start, s2.end].join('|');
  if (blockedSignatures.includes(signature)) {
    return deny('already_undone', '该交换方案今日已撤销或已忽略，不再重复排程');
  }
  const after = [
    {...s1, taskId: s2.taskId},
    {...s2, taskId: s1.taskId},
  ];
  validateSlots(after, plan.slots, card, quests, locked, now);
  return {
    feasible: true,
    code: 'ok',
    signature,
    shiftMin,
    before: [s1, s2],
    after,
    fromTitle: t1.title,
    toTitle: t2.title,
    summary: `将「${t2.title}」提前至 ${s1.start}–${s1.end}，「${t1.title}」顺延至 ${s2.start}–${s2.end}（移动 ${shiftMin} 分钟，总工时与休息不变）`,
  };
}

export function inspectUndo({receipt, plan, info, quests, locked = [], now}) {
  if (!receipt || receipt.status !== 'applied') {
    return {canUndo: false, mode: 'done', restorableIds: [], reason: '该调整已撤销或无需恢复'};
  }
  const day = dayOf(now);
  if (receipt.day !== day) {
    return {canUndo: false, mode: 'expired', restorableIds: [], reason: '跨日记录不能撤销'};
  }
  if (!info.card || receipt.cardVersion !== info.card.version) {
    return {canUndo: false, mode: 'version_changed', restorableIds: [], reason: '项目版本已变更，不能撤销旧版排程'};
  }
  if (quests.activeSession) {
    return {canUndo: false, mode: 'focusing', restorableIds: [], reason: '专注会话进行中，暂不能撤销'};
  }
  const restorableIds = [];
  for (const afterSlot of receipt.after) {
    const cur = plan.slots.find(s => s.id === afterSlot.id);
    const untouched = cur && cur.taskId === afterSlot.taskId && cur.start === afterSlot.start &&
      cur.end === afterSlot.end && cur.fixed === afterSlot.fixed;
    if (untouched && !cur.fixed && cur.from > now && !locked.includes(cur.taskId) &&
        quests.main.some(t => t.id === cur.taskId && available(t))) {
      restorableIds.push(cur.id);
    }
  }
  if (info.revision !== receipt.afterRevision || plan.choice !== null) {
    return {
      canUndo: false,
      mode: restorableIds.length ? 'partial' : 'blocked',
      restorableIds,
      reason: '你在调整后已手动修改计划，为避免覆盖最新安排，已禁止一键覆盖恢复',
    };
  }
  if (restorableIds.length !== receipt.after.length) {
    return {
      canUndo: false,
      mode: restorableIds.length ? 'partial' : 'blocked',
      restorableIds,
      reason: '部分时段已开始、固定或锁定，仅未开始的时段可手动改回',
    };
  }
  return {canUndo: true, mode: 'full', restorableIds, reason: '尚未开始且版本未变，可一键恢复原计划'};
}
