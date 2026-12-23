import { createHash, createHmac, randomBytes } from 'node:crypto';

// A preview never writes. Only the first explicit save persists a random key
// so replay detection survives restart without storing task identifiers.
let previewKey;
function previewToken(task, project, savedKey) {
  if (savedKey != null && (typeof savedKey !== 'string' || !/^[a-f0-9]{64}$/.test(savedKey))) {
    throw new Error('invalid preview key');
  }
  const key = savedKey ? Buffer.from(savedKey, 'hex') : (previewKey ??= randomBytes(32));
  const identity = [task.id, task.title, task.projectId, task.milestoneId, task.nextStep,
    task.nextStepUpdatedAt, project?.milestoneId, project?.nextConcreteStep];
  return createHmac('sha256', key).update(JSON.stringify(identity)).digest('hex').slice(0, 32);
}

// One saved local decision always takes priority over environment defaults.
// No migrations on read: a damaged value must not re-enable a permission.
const SETTINGS_KEY = 'decision-settings-v1';
const noSettings = Symbol('no-settings');
export function decisionSettings(db, env) {
  try {
    const saved = db.getJson(SETTINGS_KEY, noSettings);
    if (saved === noSettings) {
      const previewEnabled = env.STUDYGUARD_DECISION_SHADOW === '1';
      const startEnabled = previewEnabled && env.STUDYGUARD_DECISION_START === '1';
      return { ok: true, source: previewEnabled ? 'environment' : 'default',
        revision: 0, previewEnabled, startEnabled };
    }
    if (saved && Object.keys(saved).length === 3 && Number.isSafeInteger(saved.revision) &&
        saved.revision > 0 && typeof saved.previewEnabled === 'boolean' &&
        typeof saved.startEnabled === 'boolean' && (!saved.startEnabled || saved.previewEnabled)) {
      return { ok: true, source: 'local', ...saved };
    }
  } catch {
    // An unreadable settings store has neither permission.
  }
  return { ok: false, error: 'unavailable', previewEnabled: false, startEnabled: false };
}

export function updateDecisionSettings(body, db, env) {
  const fail = (status, error) => ({ status, body: { ok: false, error } });
  if (!body || typeof body !== 'object' || Array.isArray(body) ||
      Object.keys(body).sort().join(',') !== 'enabled,revision,setting' ||
      !Number.isSafeInteger(body.revision) || body.revision < 0 ||
      !['preview', 'start'].includes(body.setting) || typeof body.enabled !== 'boolean') {
    return fail(400, 'invalid');
  }
  try {
    return db.transaction(() => {
      const current = decisionSettings(db, env);
      if (!current.ok || current.revision === Number.MAX_SAFE_INTEGER) return fail(503, 'unavailable');
      if (current.revision !== body.revision ||
          (body.setting === 'start' && body.enabled && !current.previewEnabled)) return fail(409, 'conflict');
      const saved = {
        revision: current.revision + 1,
        previewEnabled: body.setting === 'preview' ? body.enabled : current.previewEnabled,
        startEnabled: body.setting === 'start' && body.enabled,
      };
      if (!saved.previewEnabled) {
        const policy = db.getJson(ATTENTION_KEY, null);
        if (policy?.dailyOptIn === true || policy?.mobileOptIn === true) {
          db.setJson(ATTENTION_KEY, { ...policy, dailyOptIn: false, mobileOptIn: false, revision: policy.revision + 1 });
          db.deleteKey(DAILY_KEY);
        }
      }
      db.setJson(SETTINGS_KEY, saved);
      return { status: 200, body: { ok: true, source: 'local', ...saved } };
    });
  } catch {
    return fail(503, 'unavailable');
  }
}

// The existing proactive engine remains the only publisher. This policy
// narrows its autonomous channel, never authorizes delivery or execution.
const ATTENTION_KEY = 'decision-attention-v1';
const defaultPolicy = { revision: 0, hourlyLimit: 2, cooldownMin: 15, workMode: 'unknown', dailyOptIn: false, mobileOptIn: false, dailyEmitted: null };
const DAILY_KEY = 'decision-attention-today-v1';

function localDay(nowMs) {
  const d = new Date(nowMs);
  return [d.getFullYear(), d.getMonth() + 1, d.getDate()].join('-');
}

function todayCount(db, nowMs) {
  const record = db.getJson(DAILY_KEY, null);
  if (record?.day !== localDay(nowMs)) return 0;
  if (!Number.isSafeInteger(record.count) || record.count < 0) throw new Error('invalid count');
  return record.count;
}

// Only after channel acceptance (including a handset's explicit report). One counter
// per local day, not per client. It does not measure reading or behavior.
export function recordDailyEmission(db, env, nowMs = Date.now()) {
  try {
    if (!decisionSettings(db, env).previewEnabled || !readAttentionPolicy(db, nowMs).dailyOptIn) return false;
    return db.transaction(() => {
      if (!decisionSettings(db, env).previewEnabled || !readAttentionPolicy(db, nowMs).dailyOptIn) return false;
      db.setJson(DAILY_KEY, { day: localDay(nowMs), count: todayCount(db, nowMs) + 1 });
      return true;
    });
  } catch {
    return false;
  }
}

function validPolicy(input) {
  return input && Number.isSafeInteger(input.revision) && input.revision >= 0 &&
    Number.isInteger(input.hourlyLimit) && input.hourlyLimit >= 0 && input.hourlyLimit <= 4 &&
    Number.isInteger(input.cooldownMin) && input.cooldownMin >= 0 && input.cooldownMin <= 120 &&
    ['unknown', 'working', 'off_work'].includes(input.workMode);
}

export function readAttentionPolicy(db, nowMs = Date.now()) {
  try {
    const value = db.getJson(ATTENTION_KEY, noSettings);
    if (value === noSettings) return { ...defaultPolicy };
    if (validPolicy(value) && Number.isSafeInteger(value.changedAtMs)) {
      const { revision, hourlyLimit, cooldownMin } = value;
      const expired = value.changedAtMs > nowMs || nowMs - value.changedAtMs >= 8 * 3600_000;
      const workMode = expired && value.workMode === 'off_work' ? 'unknown' : value.workMode;
      const dailyOptIn = value.dailyOptIn === true;
      return { revision, hourlyLimit, cooldownMin, workMode, dailyOptIn, mobileOptIn: value.mobileOptIn === true,
        dailyEmitted: dailyOptIn ? todayCount(db, nowMs) : null };
    }
  } catch {
    // Never fall back to a permissive state.
  }
  return { ...defaultPolicy, hourlyLimit: 0, unavailable: true };
}

export function updateAttentionPolicy(body, db) {
  if (!validPolicy(body) || ('dailyOptIn' in body && typeof body.dailyOptIn !== 'boolean') ||
      ('mobileOptIn' in body && typeof body.mobileOptIn !== 'boolean') ||
      Object.keys(body).some(key => !['cooldownMin','hourlyLimit','revision','workMode','dailyOptIn','mobileOptIn'].includes(key))) {
    return { ok: false, error: 'invalid' };
  }
  try {
    return db.transaction(() => {
      const current = readAttentionPolicy(db);
      if (current.unavailable || current.revision === Number.MAX_SAFE_INTEGER) return { ok: false, error: 'unavailable' };
      if (current.revision !== body.revision) return { ok: false, error: 'conflict' };
      const dailyOptIn = body.dailyOptIn ?? current.dailyOptIn;
      if (dailyOptIn !== current.dailyOptIn) db.deleteKey(DAILY_KEY);
      db.setJson(ATTENTION_KEY, { ...body, dailyOptIn, mobileOptIn: body.mobileOptIn ?? current.mobileOptIn, revision: body.revision + 1, changedAtMs: Date.now() });
      return { ok: true };
    });
  } catch {
    return { ok: false, error: 'unavailable' };
  }
}

export function attentionBudget(policy, usage, nowMs = Date.now()) {
  const effectiveLimit = Math.min(policy.hourlyLimit, usage.hourlyBudget);
  const reserved = usage.reserved === 1 ? 1 : 0;
  const remaining = Math.max(0, effectiveLimit - usage.used - reserved);
  const nextAt = Math.max(usage.declinedUntil, usage.lastAt ? usage.lastAt + policy.cooldownMin * 60000 : 0);
  const cooldownRemainingSec = Math.max(0, Math.ceil((nextAt - nowMs) / 1000));
  return { ...policy, used: usage.used, reserved, effectiveLimit, remaining, cooldownRemainingSec,
    measurement: 'engine_emissions_60m', longTermEffect: 'unverified' };
}

export function attentionVeto(attention, context) {
  if (!attention || attention.unavailable) return 'unavailable';
  if (context.quiet) return 'quiet';
  if (context.paused) return 'break';
  if (context.focused) return 'deep_focus';
  if (attention.workMode !== 'off_work') return attention.workMode === 'working' ? 'working' : 'work_status_unknown';
  if (attention.reserved) return 'reserved';
  if (attention.remaining <= 0) return 'hourly_limit';
  if (attention.cooldownRemainingSec > 0) return 'cooldown';
  return null;
}

const sourceNames = ['memory', 'knowledge', 'twin', 'multimodal', 'personal-state'];

// Share reason codes, never sensor values, timestamps or diagnostic strings.
export function watchAvailability(result) {
  if (result?.error === 'watch_not_authorized') return 'watch_not_authorized';
  return result?.error === 'unavailable' && ['watch_time_unknown', 'watch_expired',
    'watch_no_reading', 'watch_not_configured', 'watch_no_signal'].includes(result.availability)
    ? result.availability : null;
}

// Only on an explicit combined request. An available skill suggestion is not
// a saved plan. The preview also carries the existing focus/interruption
// gates; a missing step is not equivalent to a failed or vetoed preview.
function rankReview(preview, knowledge, veto) {
  const fresh = preview?.action === 'preview_resume_main' && preview.freshness === 'fresh';
  const empty = ['no_step', 'no_fresh_step'].includes(preview?.reason);
  const canReview = (fresh || empty) &&
    (!veto || ['work_status_unknown', 'cooldown', 'hourly_limit'].includes(veto));
  const plan = knowledge?.ok === true &&
    ['due', 'future', 'stale', 'unconfirmed'].includes(knowledge.practiceStatus)
    ? knowledge.practiceStatus : 'unavailable';
  const selected = !canReview ? 'none' : plan === 'due' ? 'knowledge' : fresh ? 'main' : 'none';
  let main = 'held';
  if (!preview || preview.reason === 'unavailable' || veto === 'unavailable') main = 'unavailable';
  else if (empty) main = preview.freshness === 'stale' ? 'stale' :
    preview.freshness === 'invalid' ? 'unavailable' : 'missing';
  else if (selected === 'knowledge') main = 'deferred';
  else if (selected === 'main') main = 'selected';
  const practice = plan !== 'due' ? plan : selected === 'knowledge' ? 'selected' : 'held';
  return { selected, candidates: [{ source: 'main', status: main }, { source: 'knowledge', status: practice }] };
}

// Combined review admits only read-only handlers. Raw content is returned only
// by a separately requested source operation, never by this shared envelope.
export function decisionReview(preview, attention, results = {}, context = {}) {
  const evidence = sourceNames.map(source => {
    const r = results[source];
    const result = (status, reason) => ({ source, status, reason });
    if (!r) return result('not_requested', 'no_consent');
    if (!r.ok) return result('unavailable', (source === 'personal-state' && watchAvailability(r)) || 'no_reliable_data');
    switch (source) {
      case 'memory':
        return r.items?.length ? result('available', 'confirmed_context') : result('insufficient', 'no_matches');
      case 'knowledge': {
        const reason = r.nextPractice?.reason;
        return ['first_probe', 'without_aid', 'retry', 'repeat', 'delayed_transfer', 'maintain', 'due_review'].includes(reason)
          ? result('available', reason) : result('insufficient', 'no_practice');
      }
      case 'twin':
        return r.status === 'sufficient' ? result('available', 'compare_scenarios') : result('insufficient', 'insufficient_data');
      case 'multimodal':
        return ['spreadsheet', 'coding', 'reading'].includes(r.label)
          ? result('tentative', r.label) : result('insufficient', 'clarify_context');
      case 'personal-state':
        return r.inputMode === 'device' && r.adviceAllowed && r.state === 'ease' ? result('tentative', 'offer_shorter_step')
          : result(r.state === 'steady' ? 'available' : 'insufficient', 'no_adjustment');
    }
    return result('unavailable', 'no_reliable_data');
  });
  const veto = attentionVeto(attention, context);
  const decision = {
    source: 'coordinator', outcome: 'hold', nextAction: 'none', permission: 'none',
    reason: preview?.reason || 'unavailable', attentionVeto: veto, freshness: preview?.freshness || 'unchecked',
  };
  const offer = (source, reason, nextAction) => Object.assign(decision, {
    source, reason, nextAction, outcome: 'proposal', permission: 'review_only',
  });
  const has = (source, reason) => evidence.some(e => e.source === source && e.reason === reason);
  const manual = !veto || veto === 'work_status_unknown' || veto === 'cooldown' || veto === 'hourly_limit';
  const arbitration = Object.hasOwn(results, 'knowledge') ? rankReview(preview, results.knowledge, veto) : null;
  if (!manual) decision.reason = veto;
  else if (arbitration?.selected === 'knowledge') {
    offer('knowledge', 'confirmed_due', 'review_practice');
    decision.freshness = 'fresh';
  }
  else if (preview?.action === 'preview_resume_main' && preview.freshness === 'fresh') {
    offer('main', preview.reason, 'review_saved_step');
    if (has('personal-state', 'offer_shorter_step')) offer('personal-state', 'offer_shorter_step', 'review_shorter_step');
  } else if (['no_step', 'no_fresh_step'].includes(preview?.reason)) {
    if (has('memory', 'confirmed_context')) offer('memory', 'confirmed_context', 'review_context');
    else if (has('twin', 'compare_scenarios')) offer('twin', 'compare_scenarios', 'review_scenarios');
    else if (evidence.some(e => e.source === 'multimodal' && e.status === 'tentative')) {
      offer('multimodal', 'confirm_context', 'clarify_context');
    }
  }
  return { ok: true, decision, attention, evidence, ...(arbitration ? { arbitration } : {}) };
}

const MAX_STEP_AGE_MS = 24 * 60 * 60 * 1000;

export function decisionShadow(flag, readContext) {
  if (flag !== '1') return undefined;
  const hold = (reason, freshness = 'unchecked') =>
    ({ mode: 'shadow', executable: false, action: 'hold', reason, freshness });
  try {
    const { nowMs, dash, system, paused, focused, working, project, arbitrate, savedKey } = readContext();
    const activeProjectId = project?.projectId;
    if (project != null && (typeof activeProjectId !== 'string' || !activeProjectId.trim())) return hold('invalid_project');
    const notify = system.notify || {};
    if (system.enabled === false || notify.enabled === false ||
        dash.profile?.rules?.autopilot === false) return hold('disabled');
    if (working === true) return hold('working');
    if (paused) return hold('break');
    if (focused || dash.activeSession || dash.attentionCoherence?.status === 'deep') return hold('deep_focus');
    const start = Number(notify.quietStart ?? 23);
    const end = Number(notify.quietEnd ?? 7);
    const hour = new Date(nowMs).getHours();
    if (![start, end, hour].every(h => Number.isInteger(h) && h >= 0 && h < 24) ||
        !Number.isFinite(nowMs) || !dash.attentionCoherence) return hold('unknown_context');
    if (start > end ? hour >= start || hour < end : hour >= start && hour < end) return hold('quiet');

    const gate = arbitrate({ kind: 'resume_main', priority: 'normal', userInitiated: false },
      { nowMs, attentionCoherence: dash.attentionCoherence, activeSession: dash.activeSession });
    if (gate.decision !== 'deliver') {
      const known = ['rest_day_respected', 'deep_focus_protection', 'consecutive_decline_cooldown', 'advisor_stage_quiet_default'];
      return hold(known.includes(gate.reason) ? gate.reason : 'attention_veto');
    }

    const main = dash.quests?.main;
    if (!Array.isArray(main)) return hold('no_step', 'missing');
    let best = -1;
    let bestTime = -Infinity;
    let freshness = 'missing';
    for (const [index, task] of main.entries()) {
      if (task?.status !== 'active' || task.doneToday || (task.projectId ?? '') !== (activeProjectId ?? '')) continue;
      if (task.milestoneId && task.milestoneId !== project?.milestoneId) continue;
      if (typeof task.id !== 'string' || !task.id.trim() || typeof task.title !== 'string' || !task.title.trim()) continue;
      if (typeof task.nextStep !== 'string' || !task.nextStep.trim()) continue;
      const stamp = Date.parse(task.nextStepUpdatedAt);
      if (!Number.isFinite(stamp) || stamp > nowMs || new Date(stamp).toISOString() !== task.nextStepUpdatedAt) {
        freshness = 'invalid';
        continue;
      }
      if (nowMs - stamp >= MAX_STEP_AGE_MS) {
        if (freshness === 'missing') freshness = 'stale';
        continue;
      }
      if (stamp > bestTime) {
        best = index;
        bestTime = stamp;
      }
    }
    if (best === -1) return hold('no_fresh_step', freshness);
    // Work tracking is deliberately unavailable in current guard. Unknown is
    // never permission to interrupt, even if a useful candidate exists.
    return {
      mode: 'shadow', executable: false, action: 'preview_resume_main', mainIndex: best,
      previewId: previewToken(main[best], project, savedKey), expiresAtMs: bestTime + MAX_STEP_AGE_MS,
      freshness: 'fresh', reason: activeProjectId ? 'active_project_step' : 'recent_main_step',
      attentionVeto: working === false ? null : 'work_status_unknown',
    };
  } catch {
    return hold('unavailable');
  }
}

// Explicit evaluation of a suggestion only. Neither the action nor the reason
// is an achievement. The local SQLite keys are outside backup-diagnostics'
// export whitelist; the last 100 receipts are not coaching or reward inputs.
const FEEDBACK_KEY = 'decision-feedback-v1';
const validId = value => typeof value === 'string' && /^[a-f0-9]{32}$/.test(value);
const validChoice = value => value === 'helpful' || value === 'not_helpful';

// A failed read is not an empty or outdated recommendation. Both raw I/O
// exceptions and the sanitized shadow failure use the same retryable result.
function readDecisionSource(read) {
  try {
    return read();
  } catch {
    return { reason: 'unavailable' };
  }
}

export function saveDecisionFeedback(body, db, readCurrent) {
  const fail = (status, error) => ({ status, body: { ok: false, error } });
  if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length !== 2 ||
      !Object.hasOwn(body, 'previewId') || !Object.hasOwn(body, 'feedback') ||
      !validId(body.previewId) || !validChoice(body.feedback)) return fail(400, 'invalid');
  try {
    return db.transaction(() => {
      const current = readDecisionSource(readCurrent);
      if (current?.reason === 'unavailable') return fail(503, 'unavailable');
      const savedAtMs = Date.now();
      if (current?.mode !== 'shadow' || current.executable !== false ||
          current.action !== 'preview_resume_main' || current.freshness !== 'fresh' ||
          current.previewId !== body.previewId || !Number.isSafeInteger(current.expiresAtMs) ||
          current.expiresAtMs <= savedAtMs) return fail(409, 'stale');
      const rows = db.getJson(FEEDBACK_KEY, []);
      if (!Array.isArray(rows) || rows.length > 100 || !rows.every(row => row &&
          validId(row.previewId) && validChoice(row.feedback) && Number.isSafeInteger(row.savedAtMs) &&
          Object.keys(row).length === 3)) return fail(503, 'unavailable');
      if (rows.some(row => row.previewId === current.previewId)) return fail(409, 'duplicate');
      const key = db.getJson('decision-preview-key-v1', null);
      if (key === null) {
        if (!previewKey || rows.length) return fail(503, 'unavailable');
        db.setJson('decision-preview-key-v1', previewKey.toString('hex'));
      }
      const receipt = { feedback: body.feedback, savedAtMs };
      db.setJson(FEEDBACK_KEY, [...rows.slice(-99), { previewId: current.previewId, ...receipt }]);
      return { status: 200, body: { ok: true, receipt } };
    });
  } catch {
    return fail(503, 'unavailable');
  }
}

// A manual bookmark, not a job. Only the exact current recommendation may be
// opened. Other unexpired versions remain cancellable without reading notes.
const QUEUE_KEY = 'decision-queue-v1';
const queueLimit = 10;

function validQueueRow(row) {
  if (!row || !validId(row.previewId) || !Number.isSafeInteger(row.expiresAtMs)) return false;
  if (row.status === 'cancelled') return Object.keys(row).length === 3;
  const started = row.status === 'started';
  const linked = row.status === 'claimed' && validId(row.claimNonce);
  return Object.keys(row).length === (started || linked ? 6 : 5) &&
    (started ? Number.isSafeInteger(row.startedAtMs) : ['ready', 'paused', 'claimed'].includes(row.status)) &&
    Number.isSafeInteger(row.revision) && row.revision >= 1 && row.revision < Number.MAX_SAFE_INTEGER &&
    Number.isSafeInteger(row.createdAtMs) && row.createdAtMs < row.expiresAtMs &&
    row.expiresAtMs - row.createdAtMs <= MAX_STEP_AGE_MS;
}

// Bind a backend-only nonce to this precise queue version, not to task names,
// timestamps or matching durations. Only the digest of the result reaches disk
// outside the queue, in the same quests write as the active session.
function timerClaimId(row) {
  return createHmac('sha256', Buffer.from(row.claimNonce, 'hex'))
    .update(JSON.stringify([row.previewId, row.revision, row.createdAtMs, row.expiresAtMs]))
    .digest('hex').slice(0, 32);
}

export function verifiedTimerStart(claimId, history, sessionId) {
  if (!validId(claimId)) return null;
  if (!Array.isArray(history) || !history.length || history.length > 10000) return null;
  const hash = createHash('sha256').update(claimId).digest('hex');
  const matches = history.filter(entry => entry?.decisionClaimHash === hash);
  if (matches.length !== 1) return null;
  const [entry] = matches;
  if (sessionId !== undefined && entry.sessionId !== sessionId) return null;
  if (entry.source !== 'user' || entry.decisionTimerOnly !== true || entry.estMin !== 5 ||
      typeof entry.sessionId !== 'string' || !/^sess_[a-f0-9]{10}$/.test(entry.sessionId) ||
      history.filter(other => other?.sessionId === entry.sessionId).length !== 1 ||
      typeof entry.startedAt !== 'string') return null;
  const at = Date.parse(entry.startedAt);
  return Number.isSafeInteger(at) && new Date(at).toISOString() === entry.startedAt ? at : null;
}

// Deliberately not an execution or undo API. Legacy claims have no timestamp:
// queued-at is not evidence of when (or whether) a timer actually started.
export function decisionReceipts(db, readKnowledgeReceipts, nowMs = Date.now(), readStarts) {
  const unavailable = { ok: false, error: 'unavailable' };
  const items = [];
  function add(source, key, action, atMs, expiresAtMs, recovery, recovered = false) {
    const id = createHash('sha256').update('action-v1:' + source + ':' + key).digest('hex');
    items.push({ id, source, action, atMs, expiresAtMs, recovery,
      reason: source === 'timer' ? 'queued_step' : 'practice_plan',
      permission: 'explicit', risk: 'local', status: atMs === null ? 'uncertain' : recovered ? 'verified_started' : 'verified' });
  }
  try {
    const queue = db.getJson(QUEUE_KEY, []);
    if (!Array.isArray(queue) || queue.length > 100 || !queue.every(validQueueRow) ||
        new Set(queue.map(row => row.previewId)).size !== queue.length) return unavailable;
    let history;
    for (const row of queue) {
      if (row.expiresAtMs <= nowMs || !['started', 'claimed'].includes(row.status)) continue;
      const at = row.status === 'started' ? row.startedAtMs : null;
      if (row.createdAtMs <= 0 || row.createdAtMs > nowMs ||
          (at !== null && (at < row.createdAtMs || at > nowMs))) return unavailable;
      let recovered = null;
      if (row.status === 'claimed' && row.claimNonce && readStarts) {
        if (history === undefined) {
          history = readStarts() ?? null;
        }
        const observed = verifiedTimerStart(timerClaimId(row), history);
        if (observed !== null && observed >= row.createdAtMs && observed < row.expiresAtMs && observed <= nowMs) {
          recovered = observed;
        }
      }
      add('timer', row.previewId, 'start', at ?? recovered, row.expiresAtMs, 'check_timer', recovered !== null);
    }
    const plans = readKnowledgeReceipts(db, nowMs);
    if (!Array.isArray(plans) || plans.length > 20 ||
        new Set(plans.map(row => row.id)).size !== plans.length) return unavailable;
    for (const row of plans) {
      if (typeof row.id !== 'string' || !row.id || typeof row.current !== 'boolean' ||
          !['confirm', 'postpone', 'withdraw'].includes(row.decision) ||
          !Number.isSafeInteger(row.atMs) || row.atMs <= 0 || row.atMs > nowMs) return unavailable;
      add('knowledge', row.id, row.decision, row.atMs, null,
        row.current && row.decision !== 'withdraw' ? 'review_plan' : 'none');
    }
    items.sort((a, b) => (b.atMs ?? Infinity) - (a.atMs ?? Infinity));
    return { ok: true, items };
  } catch { return unavailable; }
}

export function decisionQueue(body, db, readCurrent) {
  const fail = (status, error) => ({ status, body: { ok: false, error } });
  const reading = body === null;
  const saving = body?.action === 'save';
  if (!reading && (!body || typeof body !== 'object' || Array.isArray(body) ||
      !Object.hasOwn(body, 'action') || !Object.hasOwn(body, 'previewId') || !validId(body.previewId) ||
      Object.keys(body).length !== (saving ? 2 : 3) ||
      (!saving && (!['pause', 'resume', 'cancel'].includes(body.action) ||
        !Object.hasOwn(body, 'revision') || !Number.isSafeInteger(body.revision) || body.revision < 1)))) {
    return fail(400, 'invalid');
  }

  function evaluate() {
    const entries = db.getJson(QUEUE_KEY, []);
    if (!Array.isArray(entries) || entries.length > 100 || !entries.every(validQueueRow) ||
        new Set(entries.map(row => row.previewId)).size !== entries.length) return fail(503, 'unavailable');
    const current = readDecisionSource(readCurrent);
    // Pausing and cancelling a stored ID must still work during an outage.
    if (current?.reason === 'unavailable' && (reading || saving || body.action === 'resume')) {
      return fail(503, 'unavailable');
    }
    const now = Date.now();
    const rows = entries.filter(row => row.expiresAtMs > now);
    const visible = row => row.status === 'ready' || row.status === 'paused';
    const live = rows.filter(visible);
    if (live.length > queueLimit) return fail(503, 'unavailable');
    const matches = row => current?.mode === 'shadow' && current.executable === false &&
      current.action === 'preview_resume_main' && current.freshness === 'fresh' &&
      (current.attentionVeto === null || current.attentionVeto === 'work_status_unknown') &&
      Number.isSafeInteger(current.mainIndex) && current.mainIndex >= 0 &&
      current.previewId === row.previewId && row.expiresAtMs === current.expiresAtMs;
    if (saving) {
      const item = { previewId: body.previewId, status: 'ready', revision: 1,
        createdAtMs: now, expiresAtMs: current?.expiresAtMs };
      if (!validQueueRow(item) || !matches(item)) return fail(409, 'stale');
      if (rows.some(row => row.previewId === body.previewId)) return fail(409, 'duplicate');
      if (live.length >= queueLimit || rows.length >= 100) return fail(409, 'full');
      if (db.getJson('decision-preview-key-v1', null) === null) {
        if (!previewKey || rows.length) return fail(503, 'unavailable');
        db.setJson('decision-preview-key-v1', previewKey.toString('hex'));
      }
      rows.unshift(item);
    } else if (!reading) {
      const index = rows.findIndex(row => row.previewId === body.previewId);
      const item = rows[index];
      if (!item || !visible(item) || item.revision !== body.revision) return fail(409, 'conflict');
      if (body.action === 'cancel') {
        // Keep only a bounded replay guard. Expired entries disappear on read
        // and are physically pruned on the next successful explicit change.
        rows[index] = { previewId: item.previewId, status: 'cancelled', expiresAtMs: item.expiresAtMs };
      } else {
        const resume = body.action === 'resume';
        if (item.status !== (resume ? 'paused' : 'ready')) return fail(409, 'conflict');
        if (resume && !matches(item)) return fail(409, 'stale');
        rows[index] = { ...item, status: resume ? 'ready' : 'paused', revision: item.revision + 1 };
      }
    }
    if (!reading) db.setJson(QUEUE_KEY, rows);
    const items = rows.filter(visible).map(row => matches(row)
      ? { ...row, available: true, mainIndex: current.mainIndex, startAllowed: row.status === 'ready' && current.startAllowed === true } : { ...row, available: false });
    const blocked = rows.find(row => !visible(row) && matches(row));
    return { status: 200, body: { ok: true, items, ...(blocked ? { blockedPreviewId: blocked.previewId } : {}) } };
  }
  try { return reading ? evaluate() : db.transaction(evaluate); }
  catch { return fail(503, 'unavailable'); }
}

// Start is a one-shot claim, not a distributed transaction. The durable
// reservation precedes the JSON session write. Any ambiguous outcome stays
// consumed, never automatically retried, even after a process restart.
export function startQueuedTimer(body, db, readCandidate, startConfirmed) {
  const fail = (status, error) => ({ status, body: { ok: false, error } });
  if (!body || typeof body !== 'object' || Array.isArray(body) ||
      Object.keys(body).sort().join(',') !== 'confirm,durationMin,previewId,revision' ||
      !validId(body.previewId) || !Number.isSafeInteger(body.revision) || body.revision < 1 ||
      body.confirm !== true || body.durationMin !== 5) return fail(400, 'invalid');
  const success = (row, replayed) => ({ status: 200, body: { ok: true, replayed,
    receipt: { previewId: row.previewId, durationMin: 5, startedAtMs: row.startedAtMs } } });
  try {
    const claim = db.transaction(() => {
      const rows = db.getJson(QUEUE_KEY, []);
      if (!Array.isArray(rows) || rows.length > 100 || !rows.every(validQueueRow) ||
          new Set(rows.map(row => row.previewId)).size !== rows.length) return fail(503, 'unavailable');
      const item = rows.find(row => row.previewId === body.previewId);
      if (!item || item.revision !== body.revision) return fail(409, 'conflict');
      if (item.status === 'started') return success(item, true);
      if (item.status === 'claimed') return fail(503, 'uncertain');
      if (item.status !== 'ready') return fail(409, 'conflict');
      const current = readDecisionSource(readCandidate);
      if (current?.reason === 'unavailable') return fail(503, 'unavailable');
      if (current.active) return fail(409, 'active');
      if (!current.startAllowed || current.previewId !== item.previewId ||
          current.expiresAtMs !== item.expiresAtMs || item.expiresAtMs <= Date.now()) return fail(409, 'stale');
      item.status = 'claimed';
      item.claimNonce = randomBytes(16).toString('hex');
      db.setJson(QUEUE_KEY, rows);
      return { target: current.target, link: timerClaimId(item) };
    });
    if (claim.status) return claim;
    const startedAtMs = startConfirmed(claim.target, body.previewId, claim.link);
    if (!Number.isSafeInteger(startedAtMs) || startedAtMs <= 0) return fail(503, 'uncertain');
    return db.transaction(() => {
      const rows = db.getJson(QUEUE_KEY, []);
      const item = rows.find(row => row.previewId === body.previewId);
      if (!item || item.status !== 'claimed' || item.revision !== body.revision) return fail(503, 'uncertain');
      if (!validId(item.claimNonce) || timerClaimId(item) !== claim.link) return fail(503, 'uncertain');
      delete item.claimNonce;
      item.status = 'started';
      item.startedAtMs = startedAtMs;
      db.setJson(QUEUE_KEY, rows);
      return success(item, false);
    });
  } catch {
    return fail(503, 'uncertain');
  }
}
