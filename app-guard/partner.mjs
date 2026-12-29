import { createDebate } from './partner-debate.mjs';
import { createSchedule } from './partner-schedule.mjs';
import { randomUUID } from 'node:crypto';
import { dayOf } from './validtime.mjs';
import { duration, union, verifiedOutput, validInterval } from './daily-activity.mjs';
import { available, clock, nextSlot, validateSlots } from './day-plan.mjs';

function text(value, label) {
  if (typeof value !== 'string' || !value.trim() || value.length > 300) throw new TypeError('请填写' + label + '（最多 300 字）');
  return value.trim();
}

export function tasksFor(ids, main) {
  if (!Array.isArray(ids) || !ids.length || new Set(ids).size !== ids.length) throw new TypeError('请选择关联主线');
  const tasks = ids.map(id => main.find(t => t.id === id && available(t)));
  if (tasks.some(t => !t)) throw new RangeError('主线已变化，请刷新');
  const projects = new Set(tasks.map(t => t.projectId).filter(Boolean));
  if (projects.size > 1) throw new RangeError('不能合并不同项目的主线');
  return tasks;
}

function confirmCard(input, main, now, version) {
  const {taskIds, values, primary, budgetMin, rest, review, expires} = input;
  const tasks = tasksFor(taskIds, main);
  if (!Array.isArray(values) || !values.includes(primary) || new Set(values).size !== values.length ||
      !values.every(v => ['自用','兴趣','学习','作品','收入'].includes(v))) throw new TypeError('请选择项目价值及其中最重要的一项');
  if (!Number.isSafeInteger(budgetMin) || budgetMin < 1) throw new RangeError('请填写正整数分钟预算');
  if (!Array.isArray(rest) || rest.some(r => clock(dayOf(now),r.start) >= clock(dayOf(now),r.end))) throw new RangeError('请核对保护时段');
  for (const date of [review,expires]) {
    if (typeof date !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(date) || clock(date,'23:59') < now) throw new RangeError('请核对复查和截止日期');
  }
  if (review > expires) throw new RangeError('复查日期不能晚于截止日');
  return {
    version, since:now, until:clock(expires,'23:59') + 60000, review, expires, taskIds,
    sources:tasks.map(t => ({id:t.id, title:t.title, projectId:t.projectId || ''})),
    projectId:tasks.find(t => t.projectId)?.projectId || randomUUID(),
    values, primary, budgetMin, rest:rest.map(({start,end}) => ({start,end})),
    title:text(input.title,'项目名'), goal:text(input.goal,'一周结果'), measure:text(input.measure,'验收方式'),
    decision:text(input.decision,'继续、缩小或暂停的判断条件'), exceptions:text(input.exceptions,'例外条件'),
  };
}

function current(card, quests, now) {
  return !!card && now >= card.since && now < card.until && card.sources.every(s =>
    quests.main.some(t => t.id === s.id && t.title === s.title && (t.projectId || '') === s.projectId));
}

function evidence(card, records, quests, now) {
  const rows = Object.values(records.entries);
  for (const a of quests.artifacts) {
    const at = Date.parse(a.ts || a.createdAt);
    if (a.id && card.taskIds.includes(a.questId) && (!a.projectId || a.projectId === card.projectId) &&
        at >= card.since && at <= now && at < card.until && a.assistanceLevel !== 'ai_generated' && verifiedOutput(a)) {
      rows.push({id:'receipt:'+a.id, kind:'receipt', taskId:a.questId, at});
    }
  }
  const items = rows.map(r => ({...r, excluded:records.excluded.includes(r.id)})).sort((a,b) => b.at - a.at);
  const included = items.filter(r => !r.excluded);
  const ranges = kind => union(included.filter(r => r.kind === kind).flatMap(r => r.ranges));
  const measured = ranges('measured');
  const manual = ranges('manual');
  const measuredSec = Math.floor(duration(measured));
  const manualSec = Math.floor(duration(manual));
  const usedSec = Math.floor(duration(union([...measured,...manual])));
  return {items, measuredSec, manualSec, usedSec, receipts:included.filter(r => r.kind === 'receipt').length};
}

export function createPartner(store, nowFn = Date.now) {
  const read = () => store.getJson('partner', {version:0, revision:0, card:null});
  const ledger = () => store.getJson('partner:records', {entries:{}, excluded:[]});
  const planKey = day => 'partner:day:' + day;
  function planFor(card, day) {
    const p = store.getJson(planKey(day));
    return p && p.version === card.version && p.projectId === card.projectId ? p :
      {day, version:card.version, projectId:card.projectId, slots:[], choice:null};
  }
  function next(quests) {
    const now = nowFn();
    const {card,revision} = read();
    if (!current(card, quests, now)) return null;
    const day = dayOf(now);
    const plan = planFor(card, day);
    return {revision, day, selected:nextSlot(plan,quests.main,now), rest:card.rest.some(r =>
      clock(day,r.start) <= now && clock(day,r.end) > now)};
  }
  function binding(quests) {
    const s = quests.activeSession;
    const now = nowFn();
    if (!s?.sessionId || s.pausedAt || s.automatic || s.decisionTimerOnly || !(now < Date.parse(s.endAt)) ||
        !quests.sessionStarts.some(r => r.source === 'user' && r.manualTaskId === s.questId && r.sessionId === s.sessionId && r.startedAt === s.startedAt)) return null;
    const {card} = read();
    if (!current(card, quests, now) || !card.taskIds.includes(s.questId) || !(Date.parse(s.startedAt) >= card.since)) return null;
    const since = Date.parse(s.resumedAt || s.startedAt);
    if (!Number.isFinite(since) || since < card.since || since > now) throw new RangeError('无效的会话起点');
    return {version:card.version, taskId:s.questId, sessionId:s.sessionId, since};
  }

  // Closed samples only. Replaying the persisted minute after a restart is idempotent.
  let lastMinute;
  function observe(state, force = false) {
    if (!state) return;
    const latest = state.minutes.at(-1);
    if (!force && latest === lastMinute) return;
    const tagged = state.minutes.filter(m => m.project);
    if (tagged.length) store.transaction(() => {
      const {card} = read();
      if (!card) return;
      const records = ledger();
      let changed = false;
      for (const m of tagged) {
        const {version,taskId,sessionId,ranges} = m.project;
        if (version !== card.version || !card.taskIds.includes(taskId)) continue;
        const at = ranges[0][0];
        const id = 'sample:' + sessionId + ':' + at;
        if (!m.ok) {
          if (Object.hasOwn(records.entries,id)) { delete records.entries[id]; changed = true; }
          continue;
        }
        if (Object.hasOwn(records.entries,id)) continue;
        if (!ranges.every(([a,b]) => validInterval(a,b,nowFn()) && a >= card.since && b <= card.until && Math.floor(a/60000) === m.m && b <= (m.m+1)*60000)
            || !Number.isSafeInteger(m.focusSec) || m.focusSec <= 0 || m.focusSec > m.validSec ||
            Math.round(duration(union(ranges))) > m.focusSec) throw new RangeError('项目实测与有效分钟不一致');
        records.entries[id] = {id, kind:'measured', at, taskId, sessionId, ranges:union(ranges)};
        changed = true;
      }
      if (changed) store.setJson('partner:records',records);
    });
    lastMinute = latest;
  }

  function view(quests) {
    const now = nowFn();
    const day = dayOf(now);
    const info = read();
    const {card} = info;
    const active = current(card,quests,now);
    const activity = store.getJson('activity:'+day);
    const lastAt = activity?.observed.at(-1)?.[1];
    const locked = activity?.plan?.ids || [];
    const tasks = quests.main.filter(available).map(({id,title,projectId,nextStep}) => ({id,title,projectId,nextStep}));
    const base = {...info, day, active, tasks, locked, lastAt, versions:activity?.versions || []};
    if (!active) return base;
    const proof = evidence(card,ledger(),quests,now);
    const plan = planFor(card,day);
    const start = Math.max(card.since,clock(day,'00:00'));
    const observed = activity ? activity.observed.filter(([a,b]) => b > start && a < now)
      .map(([a,b]) => [Math.max(start,a),Math.min(now,b)]) : [];
    const unknownSec = Math.floor((now-start-Math.round(duration(observed)*1000))/1000);
    const session = quests.activeSession;
    const sessionStatus = !session ? '没有进行中的专注' : session.pausedAt ? '专注已暂停' :
      binding(quests) ? '本人启动且已绑定，等待有效采样结算' : '当前会话未绑定或非本人直接启动';
    const measured = proof.measuredSec ? '实测投入 '+proof.measuredSec+' 秒' : '暂无可计入的实测记录';
    const explanation = '本人确认 · '+card.title+' v'+card.version+'（'+dayOf(card.since)+' 至 '+card.expires+'）以'+card.primary+'为主。目标为'+card.goal+
      '，验收方式为'+card.measure+'。'+measured+'，线下确认 '+proof.manualSec+' 秒，去重后可确认至少 '+proof.usedSec+
      ' 秒，预算 '+card.budgetMin+' 分钟。交付回执 '+proof.receipts+' 条。今日项目生效后未观测 '+unknownSec+' 秒，实际投入未知。'+sessionStatus+'。暂停、未绑定与自动提交均不计时。';
    return {...base, proof, plan, explanation, unknownSec, sessionStatus};
  }

  function commitSlots(day, card, slots) {
    const info = read();
    const plan = planFor(card, day);
    plan.slots = slots;
    plan.choice = null;
    if (info.planDay && info.planDay !== day) store.deleteKey(planKey(info.planDay));
    info.planDay = day;
    info.revision++;
    store.setJson(planKey(day), plan);
    store.setJson('partner', info);
    return info.revision;
  }

  let schedule;
  const debate = createDebate(store,view,nowFn,reason => schedule?.invalidatePending(reason));
  schedule = createSchedule(store,view,debate,{commitSlots},nowFn);
  function update(body, loadQuests) {
    return store.transaction(() => {
      const now = nowFn();
      const {day, action, revision} = body;
      const info = read();
      if (revision !== info.revision || day !== dayOf(now)) throw new RangeError('项目、计划或日期已变化，请刷新后再操作');
      const quests = loadQuests();
      const {card} = info;
      if (action === 'confirm' || action === 'forget') {
        if (action === 'forget' && !card) throw new RangeError('没有可删除的项目');
        info.version++;
        info.card = action === 'confirm' ? confirmCard(body.card,quests.main,now,info.version) : null;
        debate.reset();
        schedule.reset(action === 'forget');
        store.deleteKey('partner:records');
        if (info.planDay) store.deleteKey(planKey(info.planDay));
        delete info.planDay;
      } else {
        if (!current(card,quests,now)) throw new RangeError('请先确认有效的项目卡');
        if (action === 'plan' || action === 'choose') {
          const plan = planFor(card,day);
          if (action === 'plan') {
            const locked = store.getJson('activity:'+day)?.plan?.ids || [];
            const slots = validateSlots(body.slots,plan.slots,card,quests,locked,now);
            debate.move(plan.slots,slots);
            plan.slots = slots;
            plan.choice = null;
          } else {
            if (quests.activeSession || (body.taskId !== null && !quests.main.some(t => available(t) && t.id === body.taskId))) throw new RangeError('无法切换当前主线');
            plan.choice = body.taskId;
          }
          schedule.invalidatePending(action);
          if (info.planDay && info.planDay !== day) store.deleteKey(planKey(info.planDay));
          info.planDay = day;
          store.setJson(planKey(day),plan);
        } else {
          const records = ledger();
          if (action === 'manual') {
            const {start,end,taskId} = body;
            if (!card.taskIds.includes(taskId) || !validInterval(start,end,now) || start < card.since || dayOf(start) !== dayOf(end)) throw new RangeError('请填写项目确认后、同一天内已结束的线下时段');
            const id = 'manual:'+randomUUID();
            records.entries[id] = {id, kind:'manual', taskId, at:start, ranges:[[start,end]], note:text(body.note,'线下投入说明')};
          } else if (action === 'correct') {
            const row = evidence(card,records,quests,now).items.find(i => i.id === body.id);
            if (!row || typeof body.exclude !== 'boolean' || row.excluded === body.exclude) throw new RangeError('证据已变化，请重新核对');
            records.excluded = body.exclude ? [...records.excluded,body.id] : records.excluded.filter(id => id !== body.id);
            schedule.invalidatePending('correct');
          } else throw new TypeError('未知项目操作');
          store.setJson('partner:records',records);
        }
      }
      info.revision++;
      store.setJson('partner',info);
      store.appendEvent('partner.'+action,{day,version:info.version,revision:info.revision});
      return view(quests);
    });
  }
  return {view,update,binding,observe,next,debate,schedule};
}
