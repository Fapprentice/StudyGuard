import { dayOf } from './validtime.mjs';

// Half-open intervals. Replays, late arrivals and simultaneous devices share one time axis.
function union(ranges) {
  const result = [];
  for (const [start, end] of [...ranges].sort((a, b) => a[0] - b[0])) {
    const last = result.at(-1);
    if (!last || start > last[1]) result.push([start, end]);
    else if (end > last[1]) last[1] = end;
  }
  return result;
}

function duration(ranges) {
  return ranges.reduce((ms, [a, b]) => ms + b - a, 0) / 1000;
}

function hours(ranges) {
  const totals = Array(24).fill(0);
  for (const [start, end] of ranges) {
    for (let t = start; t < end;) {
      const hour = new Date(t);
      const boundary = Math.min(end, new Date(t).setMinutes(60, 0, 0));
      totals[hour.getHours()] += (boundary - t) / 1000;
      t = boundary;
    }
  }
  return totals;
}

export function validInterval(start, end, now) {
  return Number.isSafeInteger(start) && start > 0 && Number.isSafeInteger(end)
    && end > start && end <= now && end - start <= 86400000;
}

export function createDailyActivity(store) {
  if (!store || typeof store.getJson !== 'function' || typeof store.setJson !== 'function' || typeof store.transaction !== 'function') {
    throw new TypeError('createDailyActivity requires a store with getJson, setJson, and transaction');
  }
  function update(day, change) {
    const key = 'activity:' + day;
    const stored = store.getJson(key);
    const row = stored === null ? {
      day, observed: [], pc: [], mobile: [], validSec: null, studyHours: null,
      sleepHours: null, quota: null, focusSec: null, emergencyReleases: [], plan: null,
    } : stored;
    change(row);
    store.setJson(key, row);
  }

  function study(row, state) {
    const total = state.settledSec + state.pendingSec;
    if (![state.settledSec, state.pendingSec, total].every(n => Number.isSafeInteger(n) && n >= 0 && n <= 86400)) {
      throw new RangeError('invalid daily study seconds');
    }
    const hourly = state.priorHours ? [...state.priorHours] : Array(24).fill(0);
    for (const m of state.minutes) hourly[new Date(m.at).getHours()] += m.validSec;
    row.validSec = total;
    if (state.focusSec !== undefined) {
      if (!Number.isSafeInteger(state.focusSec) || state.focusSec < 0 || state.focusSec > total) throw new RangeError('invalid focus seconds');
      row.focusSec = state.focusSec;
    }
    // Older files only retained the last 240 buckets. Never invent missing hours.
    row.studyHours = hourly.reduce((a, b) => a + b, 0) === total ? hourly : null;
  }

  function archive(state) {
    if (state.minutes.length || state.pendingSec !== 0 || state.settledSec !== 0) update(state.day, row => study(row, state));
  }

  function lockPlan(ids, main) {
    if (!Array.isArray(ids) || ids.length < 1 || ids.length > 3 || new Set(ids).size !== ids.length
        || !ids.every(id => typeof id === 'string' && id.trim() && main.some(m => m.id === id && m.status !== 'done'))) {
      return {ok:false, error:'请选择 1 至 3 条不同的未完成主线'};
    }
    const now = Date.now();
    const day = dayOf(now);
    return store.transaction(() => {
      if (store.getJson('activity:' + day)?.plan) return {ok:false, error:'今日核心任务已锁定'};
      update(day, row => { row.plan = {ids, at:now}; });
      return {ok:true, day, total:ids.length};
    });
  }

  function sample({start, end, entertainment, artifacts, state, quota}) {
    if (!Array.isArray(artifacts) || ![quota.epoch,quota.usedSec,quota.remainSec].every(n => Number.isSafeInteger(n) && n >= 0)) throw new RangeError('invalid activity snapshot');
    if (!validInterval(start, end, Date.now()) || dayOf(start) !== dayOf(end)
      || typeof entertainment !== 'boolean' || (state && state.day !== dayOf(end))) {
      throw new RangeError('invalid PC sample');
    }
    update(dayOf(end), row => {
      row.observed = union([...row.observed, [start, end]]);
      if (entertainment) row.pc = union([...row.pc, [start, end]]);
      if (state) study(row, state);
      const today = artifacts.filter(a => a.status === 'verified' && dayOf(a.ts || a.createdAt) === row.day);
      row.autoArtifacts = today.filter(a => a.autoSettled || a.evidenceType === 'ambient_auto').length;
      const outputs = today.filter(a => !a.autoSettled && a.evidenceType !== 'ambient_auto'
        && a.trustTier !== 'self_report' && (a.receipt?.output?.confirmed || a.receipt?.mastery?.feynmanPassed));
      row.verifiedOutputs = outputs.length;
      if (row.plan) {
        const completed = new Set(outputs.filter(a => Date.parse(a.ts || a.createdAt) > row.plan.at).map(a => a.questId));
        row.completed = row.plan.ids.filter(id => completed.has(id)).length;
      }
      row.quota = {epoch: quota.epoch, monthKey: quota.monthKey, usedSec: quota.usedSec, remainSec: quota.remainSec};
    });
  }

  function mobile(start, end) {
    if (!validInterval(start, end, Date.now())) throw new RangeError('invalid mobile interval');
    store.transaction(() => {
      for (let t = start; t < end;) {
        const stop = Math.min(new Date(t).setHours(24, 0, 0, 0), end);
        update(dayOf(t), row => { row.mobile = union([...row.mobile, [t, stop]]); });
        t = stop;
      }
    });
  }

  function release(at) {
    if (!Number.isFinite(Date.parse(at)) || Date.parse(at) > Date.now()) throw new RangeError('invalid release time');
    update(dayOf(at), row => {
      if (!row.emergencyReleases.includes(at)) row.emergencyReleases.push(at);
    });
  }

  function sleep(at, value) {
    if (!Number.isFinite(at) || at <= 0 || at > Date.now() || !Number.isFinite(value) || value <= 0 || value > 24) {
      throw new RangeError('invalid sleep observation');
    }
    update(dayOf(at), row => { row.sleepHours = value; });
  }

  function recent(count) {
    if (!Number.isInteger(count) || count < 1 || count > 366) throw new RangeError('invalid day count');
    const date = new Date();
    const days = [];
    for (let i = 0; i < count; i++, date.setDate(date.getDate() - 1)) {
      const day = dayOf(date);
      const row = store.getJson('activity:' + day);
      if (row === null) {
        days.push({day, status: 'missing', validSec: null, entertainSec: null});
        continue;
      }
      const {observed, pc, mobile, emergencyReleases, plan, ...summary} = row;
      const combined = union([...pc, ...mobile]);
      const available = observed.length > 0 || mobile.length > 0;
      const observedSec = duration(observed);
      const midnight = new Date(date).setHours(0, 0, 0, 0);
      const span = ((i ? new Date(date).setHours(24, 0, 0, 0) : date.getTime()) - midnight) / 1000;
      days.push({...summary, planned:plan ? plan.ids.length : null, releaseCount: emergencyReleases.length, status: 'partial', observedSec, lastPcAt: observed.length ? observed.at(-1)[1] : null,
        pcDayCoverage: span > 0 ? observedSec / span : null,
        pcSec: observed.length ? duration(pc) : null, mobileSec: mobile.length ? duration(mobile) : null,
        entertainSec: available ? duration(combined) : null, entertainHours: available ? hours(combined) : null});
    }
    return days;
  }

  return {archive, sample, mobile, sleep, recent, release, lockPlan};
}
