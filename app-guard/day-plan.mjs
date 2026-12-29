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
