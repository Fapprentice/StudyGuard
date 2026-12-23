// StudyGuard 4.0 · 主动智能决策引擎（Proactive Intelligence Engine）
// 整合 5 项前沿主动智能能力：
//   1. 可打断性门控（Interruptibility Gate）+ 60 分钟注意力预算 + 延迟收件箱（Deferred Inbox）
//   2. 微行为隐式反馈闭环（Implicit-Feedback Contextual Bandit：engaged / dismissed / ignored / snoozed）
//   3. Sleep-Time Compute 空闲期记忆整合（Episodic → Semantic Core Memory）
//   4. 零摩擦回座接续卡（Return-to-Desk Resume Card）
//   5. 跨端联合状态迁移推理（离桌刷手机陷阱 / 认知过载降阻 / 回座自然边界）

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { AUTONOMY_STAGES } from './autonomy-metrics.mjs';

const VALID_FEEDBACK_ACTIONS = new Set(['engaged', 'accepted', 'dismissed', 'ignored', 'snoozed']);
const USER_INITIATED_KINDS = new Set([
  'session_settled',
  'quest_done',
  'frontier-updated',
  'chronicle',
  'vision_note',
  'learning_feedback',
  'task_created',
]);

const MAX_DEFERRED = 20;

function localDateStr(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function defaultState() {
  return {
    version: 1,
    // Beta 后验参数（按 kind 或 contextKey 追踪打断接受率）
    kindArms: {},
    contextArms: {},
    deferredInbox: [],
    recentPulseTimes: [],
    semanticMemory: null,
    lastResumeCard: null,
    lastCompositeEvents: {},
    lastPresence: null,
    lastConsolidationAt: '',
    restDayDate: '',
    consecutiveDeclines: 0,
    silenceCooldownUntilMs: 0,
    deliveredInterventions: 0,
    declinedInterventions: 0,
    lastAutonomyStageId: '',
    updatedAt: '',
  };
}

export function isSleepWindow({ idleSec = 0, hour = 12, activeSession = null } = {}) {
  if (activeSession) return false;
  const idle = Math.max(0, Number(idleSec) || 0);
  const h = Number(hour);
  if (idle >= 600) return true;
  if (Number.isFinite(h) && (h >= 22 || h < 6) && idle >= 120) return true;
  return false;
}

export function createProactiveEngine({
  dataDir,
  stateDb = null,
  attentionGuard = null,
  nowFn = () => new Date(),
  log = () => {},
} = {}) {
  if (typeof dataDir !== 'string' || !dataDir.trim()) {
    throw new TypeError('createProactiveEngine requires a non-empty dataDir');
  }

  const stateFile = path.join(dataDir, 'proactive-state.json');
  let state = loadState();

  function loadState() {
    if (stateDb && typeof stateDb.getJson === 'function') {
      const fromDb = stateDb.getJson('proactive_state', null);
      if (fromDb && typeof fromDb === 'object') return { ...defaultState(), ...fromDb };
    }
    if (existsSync(stateFile)) {
      const parsed = JSON.parse(readFileSync(stateFile, 'utf8'));
      if (parsed && typeof parsed === 'object') return { ...defaultState(), ...parsed };
    }
    return defaultState();
  }

  function saveState() {
    state.updatedAt = nowFn().toISOString();
    state.deferredInbox = (state.deferredInbox || []).slice(-MAX_DEFERRED);
    const cutoff = nowFn().getTime() - 2 * 3600_000;
    state.recentPulseTimes = (state.recentPulseTimes || []).filter((t) => t >= cutoff).slice(-40);
    if (stateDb && typeof stateDb.setJson === 'function') {
      try { stateDb.setJson('proactive_state', state); } catch (err) { log('PROACTIVE-DB', err.message || String(err)); }
    }
    mkdirSync(path.dirname(stateFile), { recursive: true });
    const tmp = `${stateFile}.tmp.${process.pid}.${Date.now()}`;
    writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf8');
    renameSync(tmp, stateFile);
  }

  function armMean(arm) {
    if (!arm) return 0.6;
    const a = Math.max(0.5, Number(arm.alpha) || 2);
    const b = Math.max(0.5, Number(arm.beta) || 1.5);
    return a / (a + b);
  }

  // 1) 可打断性评分（Interruptibility Prediction）+ 注意力预算
  function currentStage() {
    if (state.lastAutonomyStageId === '') return AUTONOMY_STAGES[0];
    const stage = AUTONOMY_STAGES.find((item) => item.id === state.lastAutonomyStageId);
    if (!stage) throw new RangeError('invalid autonomy stage');
    return stage;
  }

  function evaluateInterruptibility({
    autonomyStage = currentStage(),
    kind = 'generic',
    priority = 'normal',
    contextKey = '',
    attentionCoherence = null,
    activeSession = null,
    vitalState = null,
    nowMs = nowFn().getTime(),
  } = {}) {
    const hourCutoff = nowMs - 3600_000;
    const recentCount = (state.recentPulseTimes || []).filter((t) => t >= hourCutoff).length;
    const budgetRemaining = Math.max(0, autonomyStage.hourlyBudget - recentCount);

    let score = 0.72;
    const reasons = [];

    const cleanMin = Number((attentionCoherence && attentionCoherence.cleanMin) || 0);
    const switches = Number((attentionCoherence && attentionCoherence.switchesPerMin) || 0);
    if (cleanMin >= 12 && switches < 2) {
      score -= 0.42;
      reasons.push(`深度心流已连续 ${cleanMin} 分钟`);
    } else if (activeSession) {
      score -= 0.25;
      reasons.push('正在推进主线倒计时');
    }

    if (vitalState && (vitalState.level === 'high_stress' || vitalState.stressHigh)) {
      score -= 0.15;
      reasons.push('生理压力偏高');
    }

    if (budgetRemaining === 0) {
      score -= 0.35;
      reasons.push('近 60 分钟通知预算已用尽');
    }

    // 融入隐式反馈学到的个体打断偏好
    const kindRate = armMean(state.kindArms[kind]);
    const ctxRate = contextKey ? armMean(state.contextArms[contextKey]) : 0.6;
    const learnedAdjust = ((kindRate + ctxRate) / 2 - 0.6) * 0.45;
    score = clamp(score + learnedAdjust, 0.05, 0.98);

    const isCritical = priority === 'critical';
    const isHigh = priority === 'high';
    const threshold = isHigh ? 0.32 : 0.52;
    const allowImmediate = isCritical || (score >= threshold && (budgetRemaining > 0 || isHigh));

    return {
      score: Math.round(score * 100) / 100,
      threshold,
      allowImmediate,
      budgetRemaining,
      recentCount,
      reasons,
    };
  }

  // 门控入口：统一走 arbitrateIntervention（休息日/深度专注/连拒冷静期/成熟期安静门控 + 可打断性评分）
  // Count engine emissions, not acknowledgements. Reuse the existing timestamp
  // window; duplicate protection retains kind only, never message contents.
  const recentKinds = new Map();
  function attentionUsage(nowMs = nowFn().getTime()) {
    const recent = (state.recentPulseTimes || []).filter(t => Number.isFinite(t) && t <= nowMs);
    return {
      reserved: livePermit(nowMs) ? 1 : 0,
      used: recent.filter(t => t > nowMs - 3600000).length,
      lastAt: Math.max(0, ...recent.slice(-40)),
      hourlyBudget: currentStage().hourlyBudget,
      declinedUntil: Number(state.silenceCooldownUntilMs) || 0,
    };
  }

  function guardFor(nowMs, context) {
    if (!attentionGuard) return null;
    try { return attentionGuard(attentionUsage(nowMs), nowMs, context); }
    catch { return { veto: 'unavailable' }; }
  }

  // Local diagnostics only: no payloads, IDs, timestamps or receipt history.
  const receipts = new Map();
  function dispatchSnapshot() {
    return { scope: 'process', receipts: [...receipts.values()].reverse().map(row => ({ ...row })) };
  }
  function clearDispatch() {
    clearMobilePermit();
    receipts.clear();
    recentKinds.clear();
  }
  function remember(source, status, reason = status) {
    if (!source) return;
    const safe = ['quiet', 'working', 'work_status_unknown', 'break', 'deep_focus', 'hourly_limit',
      'cooldown', 'disabled', 'unavailable', 'attention_veto', 'duplicate', 'no_receiver', 'failed', 'channel_accepted', 'reserved', 'expired'];
    receipts.delete(source);
    receipts.set(source, { source, channel: source === 'phone' ? 'phone' : source === 'notifier' ? 'inbox' : 'sse',
      status, reason: safe.includes(reason) ? reason : 'attention_veto' });
  }
  // Fixed equivalence classes, independent of wording or personal identifiers.
  function eventFamily(kind) {
    if (['streak_guard', 'streak_risk'].includes(kind)) return 'streak_risk';
    if (['evolution_nudge', 'entertain', 'offdesk_phone_trap'].includes(kind)) return 'entertain';
    if (['morning_awaken', 'not_start'].includes(kind)) return 'not_start';
    return kind;
  }

  function deliver(dispatch, gate, source) {
    if (!dispatch) return gate;
    let outcome;
    try { outcome = dispatch(gate); } catch { outcome = false; }
    if (outcome === true) {
      remember(source, 'channel_accepted');
      return { ...gate, dispatchAccepted: true };
    }
    const status = ['duplicate', 'no_receiver'].includes(outcome) ? outcome : 'failed';
    remember(source, status);
    return { delivered: false, deferred: false, reason: status === 'failed' ? 'dispatch_failed' : status };
  }

  // A single process-local lease serializes ordinary prompts across both
  // channels. No pairing hash, claim ID or request ID is ever serialized.
  let permit = null;
  const seenRequests = new Map();
  function clearMobilePermit() {
    permit = null;
    receipts.delete('phone');
  }
  function livePermit(nowMs) {
    if (permit && (nowMs < permit.issued || nowMs >= permit.issued + 15000)) {
      permit = null;
      remember('phone', 'expired');
    }
    return permit;
  }
  function mobilePermit(action, body, binding, context = {}) {
    const fail = error => ({ ok: false, error });
    if (typeof binding !== 'string' || !/^[a-f0-9]{64}$/.test(binding) ||
        !body || typeof body !== 'object' || Array.isArray(body)) return fail('invalid');
    const nowMs = context.nowMs ?? nowFn().getTime();
    const active = livePermit(nowMs);
    const keys = Object.keys(body).sort().join(',');
    if (action === 'ack') {
      if (keys !== 'claimId,displayed' || typeof body.displayed !== 'boolean' ||
          typeof body.claimId !== 'string' || !/^[a-f0-9]{32}$/.test(body.claimId)) return fail('invalid');
      if (!active || active.binding !== binding || active.claimId !== body.claimId) return fail('expired');
      permit = null;
      const status = body.displayed ? 'channel_accepted' : 'failed';
      remember('phone', status);
      if (body.displayed) {
        recentKinds.set('learning_tip', nowMs);
        state.recentPulseTimes.push(nowMs);
        try { saveState(); } catch { log('PROACTIVE-STATE', 'post-dispatch persistence failed'); }
      }
      return { ok: true, status };
    }
    if (action !== 'claim' || keys !== 'nudgeId,requestId' || body.nudgeId !== 'learning_tip' ||
        typeof body.requestId !== 'string' ||
        !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(body.requestId)) return fail('invalid');
    for (const [id, at] of seenRequests) if (nowMs - at >= 3600000) seenRequests.delete(id);
    if (seenRequests.has(body.requestId)) return fail('duplicate');
    if (active || seenRequests.size >= 128) return fail('denied');
    const check = { nowMs, reminder: true, attentionCoherence: context.attentionCoherence, inspectOnly: true };
    if (!attentionGuard) return fail('unavailable');
    const gate = gatePulse('learning_tip', 'inspect', {}, { ...check, phone: true });
    if (!gate.inspected) return fail(gate.reason === 'duplicate' ? 'duplicate' : 'denied');
    const claimId = randomBytes(16).toString('hex');
    permit = { binding, claimId, issued: nowMs };
    seenRequests.set(body.requestId, nowMs);
    remember('phone', 'reserved');
    return { ok: true, claimId, ttlMs: 15000, status: 'reserved' };
  }

  function gateInbox(kind, context, dispatch) {
    return gatePulse(kind || 'idle', 'inbox', {}, {
      ...context, inbox: true, hasReceiver: true, inspectOnly: !dispatch, dispatch,
    });
  }

  function gatePulse(kind, message, meta = {}, context = {}) {
    if (typeof kind !== 'string' || !kind.trim()) {
      throw new TypeError('gatePulse requires a non-empty kind');
    }
    const nowMs = Number(context.nowMs) || nowFn().getTime();
    const priority = String((meta && meta.priority) || 'normal');
    // 传感器心跳或静默状态同步不消耗注意力预算，直接透传
    if (kind === 'sensor_update' || !String(message || '').trim()) {
      return deliver(context.dispatch, { delivered: true, deferred: false, bypass: true, pulseId: '' }, null);
    }
    const pulseId = `p_${nowMs}_${Math.random().toString(36).slice(2, 7)}`;
    const userInitiated = Boolean((meta && meta.userInitiated === true) || USER_INITIATED_KINDS.has(kind));
    const policy = !userInitiated && priority !== 'critical' ? guardFor(nowMs, context) : null;
    if (context.phone && !policy) return { delivered: false, reason: 'disabled' };
    const source = policy && (context.phone ? 'phone' : context.inbox ? 'notifier' : kind === 'evolution_nudge' ? 'evolution' :
      context.reminder ? 'proactive' : null);
    const event = eventFamily(kind);
    if (context.inbox && !policy && !context.disabled && !context.unavailable) {
      // With the feature off, keep the existing notifier's own checks only.
      return deliver(context.dispatch, { delivered: true, deferred: false }, null);
    }
    const reject = reason => {
      const status = ['duplicate', 'no_receiver'].includes(reason) ? reason : 'veto';
      remember(source, status, reason);
      return { delivered: false, deferred: false, silent: true, reason, pulseId: '' };
    };
    if (context.unavailable) return reject('unavailable');
    if (context.disabled) return reject('disabled');
    if (policy) {
      for (const [key, at] of recentKinds) if (nowMs - at >= 60_000) recentKinds.delete(key);
      if (recentKinds.has(event)) return reject('duplicate');
      if (policy.veto) return reject(policy.veto);
    }
    if (context.hasReceiver === false && !userInitiated && priority !== 'critical') return reject('no_receiver');
    const arb = arbitrateIntervention({ kind, priority, userInitiated }, { ...context, nowMs });

    if (arb.decision !== 'deliver' && (source || kind === 'evolution_nudge')) return reject(arb.reason);
    if (arb.decision === 'silent') {
      return {
        delivered: false,
        deferred: false,
        silent: true,
        reason: arb.reason,
        pulseId,
        interruptibility: arb.interruptibility || null,
      };
    }

    if (arb.decision === 'deliver') {
      if (context.inspectOnly) return { delivered: true, inspected: true };
      const result = deliver(context.dispatch, {
        delivered: true, deferred: false, reason: arb.reason, pulseId,
        ...(policy ? { countable: true } : {}),
        interruptibility: arb.interruptibility || null,
      }, source);
      if (!result.delivered) return result;
      if (!userInitiated) {
        if (policy) recentKinds.set(event, nowMs);
        state.recentPulseTimes.push(nowMs);
        state.deliveredInterventions = (Number(state.deliveredInterventions) || 0) + 1;
      }
      // A downstream bookkeeping error must not retry an accepted message.
      try { saveState(); } catch { log('PROACTIVE-STATE', 'post-dispatch persistence failed'); }
      return result;
    }

    // 去重：同类延迟脉冲更新为最新一条，避免收件箱刷屏
    state.deferredInbox = (state.deferredInbox || []).filter((item) => item.kind !== kind);
    state.deferredInbox.push({
      pulseId,
      kind,
      message: String(message),
      meta,
      queuedAt: new Date(nowMs).toISOString(),
      reason: arb.reason || '心流保护暂缓投递',
    });
    saveState();
    return {
      delivered: false,
      deferred: true,
      reason: arb.reason,
      pulseId,
      interruptibility: arb.interruptibility || null,
    };
  }

  // 自然任务边界（专注结束 / 回座 / 切窗口）时批量释放延迟脉冲
  function flushDeferred({ maxItems = 3, nowMs = nowFn().getTime() } = {}) {
    const inbox = state.deferredInbox || [];
    if (!inbox.length) return [];
    const policy = guardFor(nowMs, {});
    if (policy?.veto) return [];
    const lim = policy ? 1 : Math.max(1, Math.min(10, Number(maxItems) || 3));
    const released = inbox.slice(-lim);
    state.deferredInbox = inbox.slice(0, Math.max(0, inbox.length - lim));
    state.recentPulseTimes.push(nowMs);
    saveState();
    return released;
  }

  // StudyGuard 4.5 · 统一主动干预安静门控（集中仲裁深度专注保护、休息日、连拒冷静期与自主成熟度预算）
  function setRestDay(dateStr = '') {
    const clean = typeof dateStr === 'string' ? dateStr.trim() : '';
    state.restDayDate = clean;
    saveState();
    return { ok: true, restDayDate: state.restDayDate };
  }

  function recordInterventionDecline(nowMs = nowFn().getTime()) {
    state.consecutiveDeclines = (Number(state.consecutiveDeclines) || 0) + 1;
    state.declinedInterventions = (Number(state.declinedInterventions) || 0) + 1;
    if (state.consecutiveDeclines >= 2) {
      state.silenceCooldownUntilMs = Math.max(Number(state.silenceCooldownUntilMs) || 0, nowMs + 2 * 3600_000);
    }
    saveState();
    return {
      ok: true,
      consecutiveDeclines: state.consecutiveDeclines,
      declinedInterventions: state.declinedInterventions,
      silenceCooldownUntilMs: state.silenceCooldownUntilMs,
    };
  }

  function arbitrateIntervention(candidate = {}, context = {}) {
    if (!candidate || typeof candidate !== 'object' || typeof candidate.kind !== 'string' || !candidate.kind.trim()) {
      throw new TypeError('arbitrateIntervention requires candidate.kind');
    }
    const nowMs = Number(context.nowMs) || nowFn().getTime();
    const today = localDateStr(nowMs);
    const priority = String(candidate.priority || 'normal');
    if (priority === 'critical' || candidate.userInitiated === true) {
      return { decision: 'deliver', reason: 'critical_or_user_initiated' };
    }
    if (state.restDayDate && state.restDayDate === today) {
      return { decision: 'silent', reason: 'rest_day_respected' };
    }
    if (context.activeSession && context.activeSession.questId) {
      return { decision: 'silent', reason: 'deep_focus_protection' };
    }
    if (Number(state.silenceCooldownUntilMs) > nowMs) {
      return { decision: 'silent', reason: 'consecutive_decline_cooldown' };
    }
    const autonomyStage = context.autonomyStage === undefined ? currentStage() : context.autonomyStage;
    if (autonomyStage.defaultSilent && priority !== 'high') {
      return { decision: 'defer', reason: 'advisor_stage_quiet_default' };
    }
    const evalRes = evaluateInterruptibility({
      autonomyStage,
      kind: candidate.kind,
      priority,
      contextKey: String(context.contextKey || ''),
      attentionCoherence: context.attentionCoherence || null,
      activeSession: context.activeSession || null,
      vitalState: context.vitalState || null,
      nowMs,
    });
    if (evalRes.allowImmediate) {
      return { decision: 'deliver', reason: 'interruptibility_ok', interruptibility: evalRes };
    }
    return { decision: 'defer', reason: evalRes.reasons[0] || 'low_interruptibility', interruptibility: evalRes };
  }

  // 2) 微行为隐式反馈闭环（Implicit-Feedback Contextual Bandit）
  function recordInteractionFeedback({
    pulseId = '',
    kind,
    action,
    contextKey = '',
    latencyMs = null,
    nowMs = nowFn().getTime(),
  } = {}) {
    if (typeof kind !== 'string' || !kind.trim()) {
      throw new TypeError('recordInteractionFeedback requires a non-empty kind');
    }
    if (!VALID_FEEDBACK_ACTIONS.has(action)) {
      throw new RangeError(`Invalid feedback action: ${action}`);
    }
    const cleanKind = kind.trim();
    const cleanCtx = String(contextKey || '').trim();
    const fastDismiss = action === 'dismissed' && Number.isFinite(Number(latencyMs)) && Number(latencyMs) < 5000;

    let dAlpha = 0;
    let dBeta = 0;
    if (action === 'engaged' || action === 'accepted') {
      dAlpha = 1.5;
    } else if (fastDismiss) {
      dBeta = 1.6;
    } else if (action === 'dismissed') {
      dBeta = 1.0;
    } else if (action === 'snoozed') {
      dBeta = 0.5;
    } else if (action === 'ignored') {
      dBeta = 0.35;
    }

    function updateArm(bucket, key) {
      const cur = bucket[key] || { alpha: 2, beta: 1.5, count: 0 };
      // 温和衰减避免旧偏好僵化
      bucket[key] = {
        alpha: Math.round((cur.alpha * 0.96 + dAlpha) * 100) / 100,
        beta: Math.round((cur.beta * 0.96 + dBeta) * 100) / 100,
        count: (cur.count || 0) + 1,
        lastAction: action,
        updatedAt: new Date(nowMs).toISOString(),
      };
      return bucket[key];
    }

    const kindArm = updateArm(state.kindArms, cleanKind);
    const contextArm = cleanCtx ? updateArm(state.contextArms, cleanCtx) : null;
    if (action === 'dismissed' || action === 'snoozed') {
      state.consecutiveDeclines = (Number(state.consecutiveDeclines) || 0) + 1;
      state.declinedInterventions = (Number(state.declinedInterventions) || 0) + 1;
      if (state.consecutiveDeclines >= 2) {
        state.silenceCooldownUntilMs = Math.max(Number(state.silenceCooldownUntilMs) || 0, nowMs + 2 * 3600_000);
      }
    } else if (action === 'engaged' || action === 'accepted') {
      state.consecutiveDeclines = 0;
    }
    if (stateDb && typeof stateDb.appendEvent === 'function') {
      try {
        stateDb.appendEvent('proactive_feedback', { pulseId, kind: cleanKind, action, contextKey: cleanCtx, latencyMs });
      } catch (err) {
        log('PROACTIVE-EVENT', err.message || String(err));
      }
    }
    saveState();
    return {
      ok: true,
      kind: cleanKind,
      action,
      kindAcceptanceRate: Math.round(armMean(kindArm) * 100) / 100,
      contextAcceptanceRate: contextArm ? Math.round(armMean(contextArm) * 100) / 100 : null,
    };
  }

  // 3) Sleep-Time Compute：Episodic → Semantic 长期认知画像蒸馏
  function consolidateSemanticMemory({
    artifacts = [],
    ledgerEvents = [],
    lifeEvents = [],
    nowMs = nowFn().getTime(),
  } = {}) {
    const windowCutoff = nowMs - 14 * 86400_000;
    const recentArts = (artifacts || []).filter((a) => {
      if (!a || a.status === 'revoked' || a.status === 'dismissed') return false;
      const ts = Date.parse(a.ts || '');
      return !Number.isFinite(ts) || ts >= windowCutoff;
    });

    // 统计最佳攻坚时段
    const studyHourBuckets = new Map();
    const attrCounts = new Map();
    const missedCounts = new Map();
    for (const a of recentArts) {
      const ts = Date.parse(a.ts || '');
      if (Number.isFinite(ts)) {
        const h = new Date(ts).getHours();
        studyHourBuckets.set(h, (studyHourBuckets.get(h) || 0) + 1);
      }
      if (a.attrId) attrCounts.set(a.attrId, (attrCounts.get(a.attrId) || 0) + 1);
      if (Array.isArray(a.missedCheckpoints)) {
        for (const m of a.missedCheckpoints) {
          const clean = String(m || '').trim();
          if (clean) missedCounts.set(clean, (missedCounts.get(clean) || 0) + 1);
        }
      }
    }

    // 统计高频分心源与高风险时段
    const distractHosts = new Map();
    const distractHours = new Map();
    for (const ev of ledgerEvents || []) {
      const isConsume = Boolean(ev && (ev.kind === 'consume' || (typeof ev.type === 'string' && ev.type.startsWith('consume'))));
      if (!isConsume) continue;
      const ts = Date.parse(ev.at || ev.ts || ev.occurredAt || '');
      if (Number.isFinite(ts) && ts < windowCutoff) continue;
      const src = String(ev.app || (ev.meta && (ev.meta.pkg || ev.meta.device)) || ev.source || ev.host || '').trim();
      if (src) distractHosts.set(src, (distractHosts.get(src) || 0) + Math.max(1, Number(ev.deltaSec || 60)));
      if (Number.isFinite(ts)) {
        const h = new Date(ts).getHours();
        distractHours.set(h, (distractHours.get(h) || 0) + Math.max(1, Number(ev.deltaSec || 60)));
      }
    }

    const topN = (map, n = 3) => [...map.entries()].sort((a, b) => b[1] - a[1]).slice(0, n).map(([k]) => k);
    const peakStudyHours = topN(studyHourBuckets, 3);
    const topDistractionSources = topN(distractHosts, 3);
    const highRiskHours = topN(distractHours, 3);
    const recurringBlindspots = topN(missedCounts, 5);
    const dominantAttrs = topN(attrCounts, 3);
    const activeLifeContexts = (lifeEvents || [])
      .filter((e) => e && (!e.untilMs || e.untilMs >= nowMs))
      .slice(0, 4)
      .map((e) => String(e.label || e.kind || '').trim())
      .filter(Boolean);

    const summaryLines = [];
    if (peakStudyHours.length) summaryLines.push(`近 14 天高效产出集中在 ${peakStudyHours.map((h) => `${h}:00`).join(' / ')}`);
    if (topDistractionSources.length) summaryLines.push(`主要分心诱因：${topDistractionSources.join('、')}`);
    if (recurringBlindspots.length) summaryLines.push(`反复遗漏知识点：${recurringBlindspots.slice(0, 3).join('；')}`);
    if (activeLifeContexts.length) summaryLines.push(`当前生活节律：${activeLifeContexts.join('、')}`);

    const memory = {
      version: 1,
      consolidatedAt: new Date(nowMs).toISOString(),
      sampleArtifacts: recentArts.length,
      peakStudyHours,
      topDistractionSources,
      highRiskHours,
      recurringBlindspots,
      dominantAttrs,
      activeLifeContexts,
      briefSummary: summaryLines.join('；') || '样本积累中，待形成稳定个体认知画像',
    };

    state.semanticMemory = memory;
    state.lastConsolidationAt = memory.consolidatedAt;
    if (stateDb && typeof stateDb.setJson === 'function') {
      try { stateDb.setJson('semantic_memory', memory); } catch (err) { log('PROACTIVE-SEMANTIC', err.message || String(err)); }
    }
    saveState();
    return memory;
  }

  // 4) 零摩擦回座接续卡（Return-to-Desk Resume Card）
  function buildResumeCard({
    activeMain = null,
    artifacts = [],
    awayMin = 0,
    nowMs = nowFn().getTime(),
  } = {}) {
    const title = String((activeMain && activeMain.title) || '').trim();
    const lastTrace = String((activeMain && activeMain.lastTrace) || '').trim();
    const query = `${title} ${lastTrace}`.trim();

    let relatedNotes = [];
    if (query && stateDb && typeof stateDb.searchDocs === 'function') {
      relatedNotes = stateDb.searchDocs(query, { limit: 2 }).map((d) => ({
        id: d.id,
        title: d.title,
        snippet: String(d.body || '').slice(0, 90),
      }));
    }
    if (!relatedNotes.length && artifacts.length) {
      relatedNotes = artifacts
        .filter((a) => a && a.status !== 'revoked' && a.status !== 'dismissed')
        .slice(0, 2)
        .map((a) => ({
          id: a.id,
          title: a.questTitle || '',
          snippet: String(a.note || '').slice(0, 90),
        }));
    }

    const card = {
      generatedAt: new Date(nowMs).toISOString(),
      awayMin: Math.max(0, Math.round(Number(awayMin) || 0)),
      headline: title ? `欢迎回座：直接续接「${title}」` : '欢迎回座：先用 5 分钟微步热身',
      lastTrace: lastTrace || '上次未留断点，建议先写一句 20 字目标再开始',
      nextMicroStep: title ? `打开「${title}」相关资料，只推进 5 分钟最小一步` : '挑选今日第一条主线启动 10 分钟专注',
      relatedNotes,
      oneClickAction: activeMain && activeMain.id
        ? { type: 'start_quest', questId: activeMain.id, durationMin: 15, label: '一键续接 15 分钟' }
        : { type: 'open_today', label: '打开今日面板' },
    };

    state.lastResumeCard = card;
    saveState();
    return card;
  }

  // 5) 跨端联合状态迁移推理（雷达 + 手机 + 手表 + 桌面心流）
  function evaluateCompositeTransitions({
    radarPresent = null,
    radarAwayMin = 0,
    mobileEntertainDeltaSec = 0,
    watchStressHigh = false,
    attentionCoherence = null,
    activeMain = null,
    artifacts = [],
    nowMs = nowFn().getTime(),
  } = {}) {
    const triggers = [];
    const cooldownOk = (key, ms) => (nowMs - (Number(state.lastCompositeEvents[key]) || 0)) >= ms;

    // 场景 A：离桌刷手机陷阱（雷达离座 >= 20 分钟 + 手机娱乐增量 >= 3 分钟）
    if (radarPresent === false && radarAwayMin >= 20 && mobileEntertainDeltaSec >= 180 && cooldownOk('offdesk_phone_trap', 45 * 60_000)) {
      state.lastCompositeEvents.offdesk_phone_trap = nowMs;
      triggers.push({
        kind: 'offdesk_phone_trap',
        priority: 'high',
        targetChannel: 'mobile',
        message: `离桌已 ${Math.round(radarAwayMin)} 分钟且手机娱乐新增 ${Math.round(mobileEntertainDeltaSec / 60)} 分钟，建议放下手机回桌走 5 分钟微步`,
      });
    }

    // 场景 B：认知过载/卡死（手表高压力 + 桌面高频切窗口 >= 4 次/分）
    const switches = Number((attentionCoherence && attentionCoherence.switchesPerMin) || 0);
    if (watchStressHigh && switches >= 4 && cooldownOk('cognitive_overload', 30 * 60_000)) {
      state.lastCompositeEvents.cognitive_overload = nowMs;
      triggers.push({
        kind: 'cognitive_overload',
        priority: 'high',
        targetChannel: 'desktop',
        message: `检测到生理压力偏高且切屏频次达 ${switches.toFixed(1)}/分（疑似卡壳），建议降阻为 5 分钟微步或做 60 秒呼吸重置`,
        recommendedAction: 'breathing_reset',
      });
    }

    // 场景 C：离座 → 回座自然任务边界（释放延迟收件箱 + 生成回座接续卡）
    if (state.lastPresence === false && radarPresent === true && radarAwayMin >= 8 && cooldownOk('desk_return', 15 * 60_000)) {
      state.lastCompositeEvents.desk_return = nowMs;
      const resumeCard = buildResumeCard({ activeMain, artifacts, awayMin: radarAwayMin, nowMs });
      const released = guardFor(nowMs, { attentionCoherence }) ? [] : flushDeferred({ maxItems: 3, nowMs });
      triggers.push({
        kind: 'desk_return',
        priority: 'normal',
        targetChannel: 'desktop',
        message: resumeCard.headline,
        resumeCard,
        releasedDeferred: released,
      });
    }

    if (typeof radarPresent === 'boolean') {
      state.lastPresence = radarPresent;
    }
    if (triggers.length > 0 || typeof radarPresent === 'boolean') {
      saveState();
    }
    return triggers;
  }

  function snapshot() {
    return {
      ok: true,
      deferredCount: (state.deferredInbox || []).length,
      deferredInbox: (state.deferredInbox || []).slice(-10),
      hourlyBudget: currentStage().hourlyBudget,
      recentPulsesInHour: (state.recentPulseTimes || []).filter((t) => t >= nowFn().getTime() - 3600_000).length,
      kindArms: state.kindArms,
      semanticMemory: state.semanticMemory,
      lastResumeCard: state.lastResumeCard,
      lastConsolidationAt: state.lastConsolidationAt,
    };
  }

  function reload() {
    if (existsSync(stateFile)) {
      const parsed = JSON.parse(readFileSync(stateFile, 'utf8'));
      state = parsed && typeof parsed === 'object' ? { ...defaultState(), ...parsed } : defaultState();
    } else {
      state = defaultState();
    }
    if (stateDb && typeof stateDb.setJson === 'function') {
      stateDb.setJson('proactive_state', state);
    }
    return snapshot();
  }

  function getQuietStats() {
    return {
      restDayDate: state.restDayDate || '',
      consecutiveDeclines: Number(state.consecutiveDeclines) || 0,
      silenceCooldownUntilMs: Number(state.silenceCooldownUntilMs) || 0,
      deliveredInterventions: Number(state.deliveredInterventions) || 0,
      declinedInterventions: Number(state.declinedInterventions) || 0,
      lastAutonomyStageId: typeof state.lastAutonomyStageId === 'string' ? state.lastAutonomyStageId : '',
    };
  }

  function setLastAutonomyStageId(stageId) {
    const clean = typeof stageId === 'string' ? stageId.trim() : '';
    if (!AUTONOMY_STAGES.some((stage) => stage.id === clean)) throw new RangeError('invalid autonomy stage');
    if (clean !== state.lastAutonomyStageId) {
      state.lastAutonomyStageId = clean;
      saveState();
    }
    return { ok: true, lastAutonomyStageId: state.lastAutonomyStageId };
  }

  return {
    evaluateInterruptibility,
    attentionUsage,
    mobilePermit,
    clearMobilePermit,
    dispatchSnapshot,
    clearDispatch,
    gateInbox,
    gatePulse,
    arbitrateIntervention,
    setRestDay,
    recordInterventionDecline,
    getQuietStats,
    setLastAutonomyStageId,
    flushDeferred,
    recordInteractionFeedback,
    consolidateSemanticMemory,
    buildResumeCard,
    evaluateCompositeTransitions,
    isSleepWindow,
    snapshot,
    reload,
  };
}
