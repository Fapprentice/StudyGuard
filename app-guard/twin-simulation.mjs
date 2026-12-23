import { randomUUID } from 'node:crypto';

// Read-only local analogs. The archive contains completions, NOT failed attempts.
// Output confirmation is recorded on the original receipt; later mastery and
// reviews must never become labels or predictors of an earlier event.
const MIN_TRAIN = 6;
const MIN_TEST = 4;
const round = (x) => Math.round(x * 1000) / 1000;
const rate = (rows) => rows.reduce((sum, row) => sum + row.output, 0) / rows.length;
const validMinutes = (x) => Number.isInteger(x) && x >= 5 && x <= 180;
const validKey = (x) => typeof x === 'string' && x.trim().length > 0;
const dayCount = (rows) => new Set(rows.map((row) => row.day)).size;

function completedRows(archive, task, nowMs) {
  const rows = [];
  const seen = new Set();
  const sessions = new Set();
  for (const a of archive) {
    if (a?.kind !== 'main' || a.attrId !== task.attrId || a.status !== 'verified'
      || a.trustTier === 'pending_review' || a.receipt?.mastery?.status === 'pending_review'
      || (a.projectId ?? '') !== (task.projectId ?? '')
      || (a.milestoneId ?? '') !== (task.milestoneId ?? '')
      || !validKey(a.id) || !validMinutes(a.estMin) || a.receipt?.version !== 2
      || typeof a.receipt.output?.confirmed !== 'boolean') continue;
    if (typeof a.ts !== 'string' || typeof a.receipt.recordedAt !== 'string') continue;
    const ts = Date.parse(a.ts);
    const recorded = Date.parse(a.receipt.recordedAt);
    if (!Number.isFinite(ts) || !Number.isFinite(recorded) || Math.max(ts, recorded) >= nowMs
      || Math.abs(ts - recorded) > 60_000) continue;
    if (seen.has(a.id) || (validKey(a.sessionId) && sessions.has(a.sessionId))) continue;
    seen.add(a.id);
    if (validKey(a.sessionId)) sessions.add(a.sessionId);
    const at = Math.max(ts, recorded);
    rows.push({ at, day: new Date(at).toDateString(), minutes: a.estMin, output: Number(a.receipt.output.confirmed) });
  }
  return rows.sort((a, b) => a.at - b.at);
}

function scenario(minutes, train, test) {
  const tolerance = Math.min(2, Math.floor(minutes / 10));
  const nearby = (row) => Math.abs(row.minutes - minutes) <= tolerance;
  const earlier = train.filter(nearby);
  const later = test.filter(nearby);
  const all = [...earlier, ...later];
  const base = {
    minutes, tolerance, sampleCount: all.length, trainCount: earlier.length, holdoutCount: later.length,
    coverage: train.length + test.length ? round(all.length / (train.length + test.length)) : 0,
    estimate: null, confidence: 'unavailable', status: 'insufficient_data',
  };
  if (earlier.length < MIN_TRAIN || dayCount(earlier) < 3 || later.length < MIN_TEST || dayCount(later) < 2) {
    return { ...base, reason: train.length && !earlier.length ? 'out_of_distribution' : 'sparse_history' };
  }
  // Frozen chronological fit. Test rows cannot influence these two predictions.
  const prediction = rate(earlier);
  const baseline = rate(train);
  const observed = rate(later);
  const brier = (p) => later.reduce((sum, r) => sum + (p - r.output) ** 2, 0) / later.length;
  const error = brier(prediction);
  const referenceError = brier(baseline);
  const calibration = {
    prediction: round(prediction), baseline: round(baseline), observed: round(observed),
    brier: round(error), baselineBrier: round(referenceError), absoluteGap: round(Math.abs(observed - prediction)),
  };
  if (error > referenceError + 1e-12 || Math.abs(observed - prediction) > 0.25) {
    return { ...base, calibration, reason: 'poor_holdout' };
  }
  // Refit on all prior matches only after testing. Confidence describes
  // historical support, not a probability of a person's future performance.
  const confidence = earlier.length >= 20 && later.length >= 8 && dayCount(all) >= 10
    && error < referenceError && Math.abs(prediction - observed) <= 0.1 ? 'moderate' : 'low';
  return { ...base, status: 'sufficient', estimate: round(rate(all)), confidence, calibration };
}

export function twinAction(db, body, nowMs = Date.now()) {
  if (body && Object.hasOwn(body, 'action')) return completionAction(db, body, nowMs);
  const minutes = body?.minutes === undefined ? [15, 25, 35] : body.minutes;
  if (body?.consent !== true || Object.keys(body).some((key) => !['consent', 'minutes'].includes(key))
    || !Array.isArray(minutes) || minutes.length < 2 || minutes.length > 4
    || !minutes.every(validMinutes) || new Set(minutes).size !== minutes.length || !Number.isFinite(nowMs)) {
    return { ok: false, error: 'invalid' };
  }
  let quests;
  try { quests = db.getJson('quests', null); } catch { return { ok: false, error: 'unavailable' }; }
  if (quests != null && (!Array.isArray(quests.main) || !Array.isArray(quests.artifacts))) {
    return { ok: false, error: 'unavailable' };
  }
  const task = quests?.main.find((item) => item?.status === 'active');
  const usable = task?.kind === 'main' && validKey(task.attrId)
    && (((task.projectId ?? '') === '' && (task.milestoneId ?? '') === '')
      || (validKey(task.projectId) && validKey(task.milestoneId)));
  const rows = usable ? completedRows(quests.artifacts, task, nowMs) : [];
  // Split by whole local days; never split tied timestamps across the cutoff.
  const days = [...new Set(rows.map((r) => r.day))];
  const cutoff = days[Math.floor(days.length * 0.75)];
  const split = rows.findIndex((r) => r.day === cutoff);
  const train = rows.slice(0, Math.max(0, split));
  const test = rows.slice(Math.max(0, split));
  const scenarios = minutes.map((m) => scenario(m, train, test));
  const supported = scenarios.filter((s) => s.estimate !== null);
  const comparable = supported.some((a) => supported.some((b) =>
    Math.abs(a.minutes - b.minutes) > a.tolerance + b.tolerance));
  const summary = comparable
    ? '同类已完成主线中，用户确认有产出的比例：' + supported.map((s) =>
      s.minutes + ' 分钟约 ' + Math.round(s.estimate * 100) + '%（' + s.sampleCount + ' 条）').join('；') + '。仅为历史关联。'
    : '缺少两组通过时间留出校验的相似记录，暂不比较时长。';
  return {
    ok: true, status: comparable ? 'sufficient' : 'insufficient_data',
    ...(!usable ? { reason: 'missing_active_context' } : {}),
    sampleCount: rows.length, trainCount: train.length, holdoutCount: test.length,
    scope: 'completed_main_output_confirmation', scenarios, summary,
    assumptions: '按同一成长维度与项目阶段、相近预计时长匹配。仅含已完成记录，不代表完成概率、能力掌握或调整时长的因果效果。最近约四分之一记录日用于校验。',
  };
}

// Separate opt-in denominator: a declared intention is not a completed quest.
// Store only local clock times, coarse group, duration and the user's answer.
const LEDGER = 'twin-completion-v1';
const LIMIT = 240;
const DAY_MS = 86400_000;
const groups = ['study', 'project'];
const durations = [15, 25, 35];
const answers = ['finished', 'unfinished', 'unknown', 'withdrawn'];
// Separate keys: ordinary completion reads never fetch effort ratings.
const effortKey = (id) => 'twin-effort-v1:' + id;
const ratings = ['easy', 'moderate', 'hard'];
const validTime = (ms) => Number.isSafeInteger(ms) && ms > 0 && ms < 8.64e15 - 2 * DAY_MS;
const planId = (id) => typeof id === 'string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(id);
const due = (r) => r.startedMs + r.minutes * 60_000;
const expiry = (r) => due(r) + DAY_MS;
const known = (r) => r.outcome === 'finished' || r.outcome === 'unfinished';
const shape = (value, keys) => value && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).length === keys.length && keys.every((k) => Object.hasOwn(value, k));

function validLedger(state) {
  if (!shape(state, ['revision', 'updatedMs', 'rows']) || !Number.isSafeInteger(state.revision)
    || state.revision < 0 || !Array.isArray(state.rows) || state.rows.length > LIMIT
    || !(state.revision ? validTime(state.updatedMs) : !state.rows.length && state.updatedMs === 0)) return false;
  const ids = new Set();
  let availableMs = 0;
  for (const row of state.rows) {
    if (!shape(row, ['id', 'group', 'minutes', 'startedMs', 'outcome', 'reportedMs'])
      || !planId(row.id) || ids.has(row.id) || !groups.includes(row.group) || !durations.includes(row.minutes)
      || !validTime(row.startedMs) || row.startedMs < availableMs || row.startedMs > state.updatedMs) return false;
    ids.add(row.id);
    if (row.outcome === null) {
      if (row.reportedMs !== null) return false;
      availableMs = expiry(row) + 1;
    } else {
      if (!answers.includes(row.outcome) || !validTime(row.reportedMs)
        || row.reportedMs < (known(row) ? due(row) : row.startedMs)
        || row.reportedMs > Math.min(expiry(row), state.updatedMs)) return false;
      availableMs = row.reportedMs;
    }
  }
  return true;
}

function wilson(p, n) {
  const z = 1.96;
  const denominator = 1 + z * z / n;
  const center = (p + z * z / (2 * n)) / denominator;
  const radius = z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / denominator;
  return [round(Math.max(0, center - radius)), round(Math.min(1, center + radius))];
}

function validatedShare(group, minutes, rows, observedLabel, positive) {
  // One chronological split per activity group, fixed independently of answers.
  const days = [...new Set(rows.map((r) => new Date(r.startedMs).toDateString()))];
  const splitDay = days[Math.floor(days.length * 0.75)];
  const cutoff = rows.find((r) => new Date(r.startedMs).toDateString() === splitDay)?.startedMs ?? Infinity;
  const matches = rows.filter((r) => r.minutes === minutes);
  const before = matches.filter((r) => r.startedMs < cutoff);
  const after = matches.filter((r) => r.startedMs >= cutoff);
  const trainingPool = rows.filter((r) => observedLabel(r) && r.reportedMs < cutoff);
  const training = trainingPool.filter((r) => r.minutes === minutes);
  const held = after.filter(observedLabel);
  const all = matches.filter(observedLabel);
  const base = {
    group, minutes, status: 'insufficient_data', estimate: null, uncertainty: null,
    sampleCount: all.length, trainCount: training.length, holdoutCount: held.length,
    coverage: matches.length ? round(all.length / matches.length) : null,
  };
  const distinctDays = (sample) => new Set(sample.map((r) => new Date(r.startedMs).toDateString())).size;
  if (training.length < 8 || held.length < 4 || days.length < 8
    || distinctDays(training) < 4 || distinctDays(held) < 2) return { ...base, reason: 'sparse_history' };
  if (training.length < before.length * 0.8 || held.length < after.length * 0.8) {
    return { ...base, reason: 'low_coverage' };
  }
  const success = (r) => Number(positive(r));
  const mean = (set) => set.reduce((sum, row) => sum + success(row), 0) / set.length;
  const prediction = mean(training);
  const baseline = mean(trainingPool);
  const observed = mean(held);
  if ([prediction, observed].some((p) => p === 0 || p === 1)) return { ...base, reason: 'one_sided' };
  const brier = (p) => held.reduce((sum, row) => sum + (success(row) - p) ** 2, 0) / held.length;
  const calibration = {
    prediction: round(prediction), baseline: round(baseline), observed: round(observed),
    brier: round(brier(prediction)), baselineBrier: round(brier(baseline)),
  };
  if (brier(prediction) > brier(baseline) + 1e-12 || Math.abs(prediction - observed) > 0.25) {
    return { ...base, reason: 'poor_holdout', calibration };
  }
  const p = mean(all);
  return { ...base, status: 'sufficient', estimate: round(p), uncertainty: wilson(p, all.length), calibration };
}

function completionReport(state, nowMs, effortDb = null) {
  const last = state.rows.at(-1);
  const open = last && last.outcome === null && nowMs <= expiry(last);
  const closed = open ? state.rows.slice(0, -1) : state.rows;
  const counts = { total: state.rows.length, finished: 0, unfinished: 0, unknown: 0,
    unreported: 0, withdrawn: 0, pending: Number(Boolean(open)) };
  for (const row of closed) {
    counts[row.outcome ?? 'unknown']++;
    if (row.outcome === null) counts.unreported++;
  }
  const pending = open ? {
    id: last.id, group: last.group, minutes: last.minutes, canReport: nowMs >= due(last),
    plannedAt: new Date(last.startedMs).toISOString(), dueAt: new Date(due(last)).toISOString(),
    reportUntil: new Date(expiry(last)).toISOString(),
  } : null;
  // Both axes share the same chronological cutoff but have independent
  // labels, support, coverage and validation. Missing is never "easy".
  const byId = new Map();
  const effortCounts = { easy: 0, moderate: 0, hard: 0, rated: 0, missing: 0 };
  if (effortDb) for (const row of closed.filter(known)) {
    const rating = effortDb.getJson(effortKey(row.id), null);
    if (rating === null) {
      effortCounts.missing++;
      continue;
    }
    if (!ratings.includes(rating)) throw new Error('invalid effort rating');
    effortCounts[rating]++;
    effortCounts.rated++;
    byId.set(row.id, rating);
  }
  const scenarios = groups.flatMap((group) => {
    const rows = closed.filter((r) => r.group === group);
    return durations.map((minutes) => {
      const completion = validatedShare(group, minutes, rows, known, (r) => r.outcome === 'finished');
      if (effortDb) {
        completion.effort = validatedShare(group, minutes, rows,
          (r) => byId.has(r.id), (r) => byId.get(r.id) === 'hard');
      }
      return completion;
    });
  });
  const supported = scenarios.filter((s) => s.estimate !== null);
  return {
    ok: true, scope: 'declared_plan_completion', revision: state.revision, pending, counts, scenarios,
    ...(effortDb ? {
      effortCounts,
      effortAssumptions: '较费力占比只统计主动评价的同类计划；未评价不算轻松。覆盖率按全部已结束计划计算。自报有选择偏差，两项分别校验，不证明因果关系。',
    } : {}),
    status: supported.length ? 'sufficient' : 'insufficient_data',
    summary: supported.length ? '仅统计事先登记并主动回报的同类计划，不代表改变时长后的效果。'
      : '暂无可靠的完成率估计。下一次可先登记意向，时间到后如实回报完成或未完成。',
    assumptions: '统计是否在预定时长内完成。过期未报、未知和撤回不算失败。自选登记及事后自报有偏差。区间仅描述已回报样本，不证明因果关系。',
  };
}

function completionAction(db, body, nowMs) {
  const fail = (error) => ({ ok: false, error });
  const list = body.action === 'completion-list';
  const start = body.action === 'completion-plan';
  const outcome = body.action === 'completion-outcome';
  const eraseEffort = body.action === 'completion-clear-effort';
  const rate = outcome && Object.hasOwn(body, 'effort');
  const readEffort = list && body.effortConsent === true;
  const fields = ['consent', 'action'];
  if (rate || readEffort || eraseEffort) fields.push('effortConsent');
  if (rate) fields.push('effort');
  if (!list) fields.push('revision');
  if (start) fields.push('group', 'minutes');
  if (outcome) fields.push('id', 'outcome');
  if (body.consent !== true || !validTime(nowMs) || !shape(body, fields)
    || (!list && (!Number.isSafeInteger(body.revision) || body.revision < 0))
    || (start && (!groups.includes(body.group) || !durations.includes(body.minutes)))
    || (outcome && (!planId(body.id) || !answers.includes(body.outcome)))
    || ((rate || eraseEffort) && body.effortConsent !== true)
    || (rate && (!known(body) || !ratings.includes(body.effort)))
    || !(list || start || outcome || eraseEffort || body.action === 'completion-clear')) return fail('invalid');

  const run = () => {
    const state = db.getJson(LEDGER, { revision: 0, updatedMs: 0, rows: [] });
    if (!validLedger(state)) return fail('unavailable');
    if (nowMs < state.updatedMs) return fail('conflict');
    if (list) return completionReport(state, nowMs, readEffort ? db : null);
    if (body.revision !== state.revision || !Number.isSafeInteger(state.revision + 1)) return fail('conflict');
    const last = state.rows.at(-1);
    const open = last && last.outcome === null && nowMs <= expiry(last);
    let rows;
    if (start) {
      if (open) return fail('conflict');
      if (state.rows.length === LIMIT && known(state.rows[0])) db.deleteKey(effortKey(state.rows[0].id));
      rows = [...state.rows.slice(1 - LIMIT), { id: randomUUID(), group: body.group, minutes: body.minutes,
        startedMs: nowMs, outcome: null, reportedMs: null }];
    } else if (outcome) {
      if (!open || body.id !== last.id || (known(body) && nowMs < due(last))) return fail('conflict');
      if (rate) db.setJson(effortKey(last.id), body.effort);
      rows = [...state.rows.slice(0, -1), { ...last, outcome: body.outcome, reportedMs: nowMs }];
    } else {
      for (const row of state.rows.filter(known)) db.deleteKey(effortKey(row.id));
      rows = eraseEffort ? state.rows : [];
    }
    const next = { revision: state.revision + 1, updatedMs: nowMs, rows };
    db.setJson(LEDGER, next);
    return completionReport(next, nowMs);
  };
  try { return list && !readEffort ? run() : db.transaction(run); } catch { return fail('unavailable'); }
}
