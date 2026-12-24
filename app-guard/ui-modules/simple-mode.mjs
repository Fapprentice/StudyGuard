import { createLogicPilot, createExpressionPilot, attachDeliveryRetest } from './logic-pilot.mjs';
import { experimentNext, directionExperimentId } from './experiment-next.mjs';
import { openSharedTasks } from './shared-tasks-ui.mjs';
import { openGrowthLab } from './growth-lab-ui.mjs';
import { openGrowthPairs } from './growth-lab-pairs.mjs';
import { openDecisionReview } from './decision-review-ui.mjs';
import { renderQrSvg } from './qrcode-svg.mjs';
import {
  CURRENT_ERA_VERSION,
  STRENGTH_CATALOG,
  STRENGTH_MICRO_STEPS,
  getMicroStepsForStrength,
  getStrengthStageIndex,
  getAutonomyMode,
  detectStagePromotion,
  applyStrengthProgressForCompletion,
  revertStrengthProgressForUndo,
  isCountableFocusArtifact,
  reconcileUnseenFocusArtifacts,
  buildStrengthHypotheses,
  timeDecayWeight,
  resolveStrengthFrontier,
  analyzeRealStrengths,
  buildTranscendenceChallenge,
} from './strength-engine.mjs';

// The browser cannot import the Node evaluation engine. Reject older cohorts:
// v3 compares assignment, not confirmed receipt or reading.
function hasAssignmentEstimate(overall) {
  return overall?.status === 'sufficient' && overall.rewardVersion === 3 &&
    (overall.estimand === undefined || overall.estimand === 'randomized_assignment') && Number.isFinite(overall.ipwLift);
}

export function assignmentComparisonText(overall) {
  if (!hasAssignmentEstimate(overall)) return overall?.rewardVersion === 3 && overall.status === 'insufficient_data'
    ? '本版可用对照样本不足' : '暂无可比的随机分组估计';
  return '按随机分配比较提醒组与静默组，包含未确认送达的分配；不能据此判断是否阅读或阅读效果。';
}

export function weightedLiftText(overall) {
  return hasAssignmentEstimate(overall)
    ? `${Math.round(overall.ipwLift * 1000) / 10} 个百分点`
    : '暂无估计';
}

export {
  CURRENT_ERA_VERSION,
  STRENGTH_CATALOG,
  STRENGTH_MICRO_STEPS,
  getMicroStepsForStrength,
  getStrengthStageIndex,
  getAutonomyMode,
  detectStagePromotion,
  applyStrengthProgressForCompletion,
  revertStrengthProgressForUndo,
  isCountableFocusArtifact,
  reconcileUnseenFocusArtifacts,
  buildStrengthHypotheses,
  timeDecayWeight,
  resolveStrengthFrontier,
  analyzeRealStrengths,
  buildTranscendenceChallenge,
};

const STORAGE_MODE_KEY = 'sg_ui_mode_v4';
const STORAGE_STRENGTH_KEY = 'sg_strength_profile_v1';
const STORAGE_CORRECTIONS_KEY = 'sg_strength_corrections_v1';
const STORAGE_VOICE_KEY = 'sg_simple_voice_v1';
const STORAGE_DURATION_KEY = 'sg_simple_duration_v1';

const SIMPLE_NAV_TABS = Object.freeze([
  { id: 'today', label: '今天' },
  { id: 'growth', label: '成长' },
  { id: 'explore', label: '探索' },
  { id: 'memory', label: '回忆' },
]);

const MEMORY_CATEGORY_LABELS = Object.freeze({
  goal: '目标',
  preference: '偏好',
  capability: '能力',
  pattern: '规律',
  episode: '经历',
});

function readStrengthCorrections() {
  try {
    const raw = localStorage.getItem(STORAGE_CORRECTIONS_KEY);
    const parsed = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch (err) {
    console.warn('[SimpleMode] strength corrections reset:', err.message);
    return {};
  }
}

function saveStrengthCorrections(corr) {
  localStorage.setItem(STORAGE_CORRECTIONS_KEY, JSON.stringify(corr || {}));
  if (typeof fetch === 'function') {
    fetch('/api/companion/strength-profile', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ corrections: corr || {} }),
    })
      .then((res) => {
        if (!res.ok) console.warn('[SimpleMode] strength corrections sync HTTP', res.status);
      })
      .catch((err) => {
        console.warn('[SimpleMode] strength corrections sync failed:', err && err.message ? err.message : err);
      });
  }
}

function readStrengthProfile() {
  try {
    const raw = localStorage.getItem(STORAGE_STRENGTH_KEY);
    if (!raw) return { primaryId: '', counts: {}, highlights: [], countedSessionIds: [] };
    const parsed = JSON.parse(raw);
    return {
      primaryId: typeof parsed.primaryId === 'string' ? parsed.primaryId : '',
      counts: parsed.counts && typeof parsed.counts === 'object' ? parsed.counts : {},
      highlights: Array.isArray(parsed.highlights) ? parsed.highlights.slice(0, 30) : [],
      countedSessionIds: Array.isArray(parsed.countedSessionIds)
        ? parsed.countedSessionIds.filter((x) => typeof x === 'string' && x.trim()).slice(-200)
        : [],
    };
  } catch (err) {
    console.warn('[SimpleMode] strength profile reset:', err.message);
    return { primaryId: '', counts: {}, highlights: [], countedSessionIds: [] };
  }
}

function saveStrengthProfile(profile) {
  localStorage.setItem(STORAGE_STRENGTH_KEY, JSON.stringify(profile));
  if (typeof fetch === 'function') {
    fetch('/api/companion/strength-profile', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(profile),
    })
      .then((res) => {
        if (!res.ok) console.warn('[SimpleMode] strength profile sync HTTP', res.status);
      })
      .catch((err) => {
        console.warn('[SimpleMode] strength profile sync failed:', err && err.message ? err.message : err);
      });
  }
}

function playGentleChime() {
  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  if (!AudioCtx) return;
  try {
    const ctx = new AudioCtx();
    const now = ctx.currentTime;
    const notes = [523.25, 659.25, 783.99];
    notes.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now + idx * 0.085);
      gain.gain.setValueAtTime(0.001, now + idx * 0.085);
      gain.gain.exponentialRampToValueAtTime(0.06, now + idx * 0.085 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.085 + 0.36);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + idx * 0.085);
      osc.stop(now + idx * 0.085 + 0.38);
    });
    setTimeout(() => {
      if (ctx.state !== 'closed') ctx.close();
    }, 900);
  } catch (err) {
    console.warn('[SimpleMode] chime skipped:', err.message);
  }
}

function speakNotice(text) {
  if (typeof window === 'undefined' || !window.speechSynthesis || typeof SpeechSynthesisUtterance === 'undefined') return;
  try {
    window.speechSynthesis.cancel();
    const utter = new SpeechSynthesisUtterance(String(text || ''));
    utter.lang = 'zh-CN';
    utter.rate = 1.0;
    utter.pitch = 1.0;
    window.speechSynthesis.speak(utter);
  } catch (err) {
    console.warn('[SimpleMode] speech skipped:', err.message);
  }
}

async function apiJson(url, opts = {}) {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json' },
    ...opts,
  });
  return res.json();
}

// Passive presentation only. Resolve against the current main list, never
// against a daily task, a fallback hero or a different project's checkpoint.
export function resolveStepPreview(dash, activeProject, now = Date.now()) {
  const p = dash?.decisionShadow;
  if (!dash?.ok || p?.mode !== 'shadow' || p.executable !== false ||
      p.action !== 'preview_resume_main' || p.freshness !== 'fresh' ||
      (p.attentionVeto !== null && p.attentionVeto !== 'work_status_unknown') ||
      typeof p.previewId !== 'string' || !/^[a-f0-9]{32}$/.test(p.previewId) ||
      !Number.isInteger(p.mainIndex) || p.mainIndex < 0 || !Number.isFinite(now) ||
      !Number.isSafeInteger(p.expiresAtMs) || now >= p.expiresAtMs ||
      dash.activeSession || dash.attentionCoherence?.status === 'deep') return null;
  const main = dash.quests?.main;
  const task = Array.isArray(main) && main[p.mainIndex];
  if (!task || task.status !== 'active' || task.doneToday ||
      typeof task.id !== 'string' || !task.id.trim() || main.filter(q => q?.id === task.id).length !== 1 ||
      typeof task.title !== 'string' || !task.title.trim() || typeof task.nextStep !== 'string') return null;
  const stamp = Date.parse(task.nextStepUpdatedAt);
  if (stamp > now || stamp + 86400000 !== p.expiresAtMs) return null;
  const bound = p.reason === 'active_project_step';
  if (bound ? !activeProject?.projectId || activeProject.projectId !== task.projectId ||
      (task.milestoneId && task.milestoneId !== activeProject.milestoneId)
    : p.reason !== 'recent_main_step' || task.projectId || task.milestoneId || activeProject) return null;
  const step = task.nextStep.trim();
  // This small surface accepts only short, single-line plain language.
  if (!step || step.length > 90 || /[\\/@<>\u0000-\u001f]|(?:https?|file|mailto|data):|www\./i.test(step)) return null;
  return { id: p.previewId, task, step,
    reason: bound ? '当前项目有最近保存的主线断点。' : '这条未完成的主线最近保存了下一步。' };
}

// The click-time endpoint returns a signed decision only. Never navigate with
// an index from a different snapshot, even if the same task moved.
export function recheckStepPreview(dash, activeProject, response, now = Date.now()) {
  const initial = resolveStepPreview(dash, activeProject, now);
  if (!initial || response?.ok !== true ||
      response.decisionShadow?.mainIndex !== dash.decisionShadow.mainIndex ||
      response.decisionShadow?.previewId !== initial.id ||
      response.decisionShadow?.reason !== dash.decisionShadow.reason) return null;
  return resolveStepPreview({ ...dash, decisionShadow: response.decisionShadow }, activeProject, now);
}

// A queue read grants no right to execute; even navigation requires a fresh decision.
export function validStepQueue(body) {
  const isId = id => typeof id === 'string' && /^[a-f0-9]{32}$/.test(id);
  return body?.ok === true && Array.isArray(body.items) && body.items.length <= 10 &&
    (body.blockedPreviewId == null || isId(body.blockedPreviewId)) &&
    new Set(body.items.map(i => i?.previewId)).size === body.items.length &&
    body.items.every(i => isId(i?.previewId) && ['ready', 'paused'].includes(i.status) &&
      Number.isSafeInteger(i.revision) && i.revision > 0 &&
      Number.isSafeInteger(i.createdAtMs) && i.createdAtMs > 0 &&
      Number.isSafeInteger(i.expiresAtMs) && i.expiresAtMs > i.createdAtMs &&
      typeof i.available === 'boolean' &&
      (!i.available || (Number.isInteger(i.mainIndex) && i.mainIndex >= 0)));
}

export function queueAllowsStep(queue, shadow, revision, now = Date.now()) {
  if (!validStepQueue(queue) || !shadow?.previewId || queue.blockedPreviewId === shadow.previewId) return false;
  const item = queue.items.find(i => i.previewId === shadow.previewId);
  if (!item) return revision === undefined;
  return item.revision === revision && item.status === 'ready' && item.available &&
    item.mainIndex === shadow.mainIndex && item.expiresAtMs === shadow.expiresAtMs && item.expiresAtMs > now;
}

export function validDecisionSettings(value) {
  return value?.ok === true && Number.isSafeInteger(value.revision) && value.revision >= 0 &&
    ['environment', 'default', 'local'].includes(value.source) &&
    (value.source === 'local') === (value.revision > 0) &&
    typeof value.previewEnabled === 'boolean' && typeof value.startEnabled === 'boolean' &&
    (!value.startEnabled || value.previewEnabled) && (value.source !== 'default' || !value.previewEnabled);
}

export function settingsChangeConfirmed(value, change) {
  if (!validDecisionSettings(value) || value.source !== 'local' ||
      value.revision !== change.revision + 1 || typeof change.enabled !== 'boolean') return false;
  return change.setting === 'preview'
    ? value.previewEnabled === change.enabled && !value.startEnabled
    : change.setting === 'start' && value.previewEnabled && value.startEnabled === change.enabled;
}

// No generic session fallback: this affordance requires a separately enabled, saved step.
export function queueTimerOffer(queue, shadow, preview, now = Date.now()) {
  if (queue?.startEnabled !== true || !preview || shadow?.previewId !== preview.id || !validStepQueue(queue)) return null;
  const item = queue.items.find(i => i.previewId === preview.id);
  const title = preview.task?.title;
  if (item?.startAllowed !== true || !queueAllowsStep(queue, shadow, item.revision, now) ||
      typeof title !== 'string' || !title.trim() || title.length > 90 ||
      /[\\/@<>\u0000-\u001f\u2028-\u202e\u2066-\u2069]|(?:https?|file|mailto|data):|www\./i.test(title)) return null;
  return { title, questId: preview.task.id, previewId: preview.id, revision: item.revision, durationMin: 5 };
}

export function queueTimerResult(status, body, offer, session) {
  const r = body?.receipt;
  if (status === 200 && body?.ok === true && typeof body.replayed === 'boolean' &&
      r?.previewId === offer.previewId && r.durationMin === 5 && Number.isSafeInteger(r.startedAtMs) && r.startedAtMs > 0) {
    if (body.replayed) return '此前已启动，本次未重复启动。当前状态以计时器为准。';
    return session?.decisionTimerOnly === true && session.questId === offer.questId && session.estMin === 5 && Date.parse(session.startedAt) === r.startedAtMs
      ? '已核对本次 5 分钟计时的启动回执。' : '已收到启动回执，但当前计时状态不匹配。请刷新核对，不要重复启动。';
  }
  if (status === 503 && body?.error === 'unavailable') return '本机计时服务暂不可用，请刷新后核对。';
  if (status === 403) return '计时入口已关闭或无权启动。';
  if (status === 409 && body?.error === 'active') return '已有计时在进行，本次未启动。';
  if (status === 409 && body?.error === 'conflict') return '待行动已暂停、取消或更新，本次未启动。';
  if (status === 409 && body?.error === 'stale') return '任务已变化、建议已过期或当前不可启动。';
  if (status === 400) return '启动请求无效，请刷新清单。';
  return '启动结果不确定。请先核对当前计时器，不要重复启动。';
}

// Only a matching server receipt can confirm a choice. The navigation itself
// never implies that a task was started, completed or learned.
export function stepFeedbackMessage(status, body, choice) {
  if (status === 200 && body?.ok === true && ['helpful', 'not_helpful'].includes(choice) &&
      body.receipt?.feedback === choice && Number.isSafeInteger(body.receipt.savedAtMs) && body.receipt.savedAtMs > 0) {
    return choice === 'helpful' ? '已在本机保存：有帮助。' : '已在本机保存：不适合当前。';
  }
  if (status === 409 && body?.error === 'duplicate') return '这条建议已有反馈，未重复保存。';
  if (status === 409 && body?.error === 'stale') return '建议已更新或过期，本次未保存。';
  if (status === 503 && body?.error === 'unavailable') return '本机服务暂不可用，无法确认反馈保存结果。未自动重试。';
  if (status === 403) return '本机反馈不可用，本次未保存。';
  return '无法确认保存结果，未自动重试。';
}

export function selectArchiveStrength(discovery, current, corrections) {
  return [current, discovery.topDiscovered, ...STRENGTH_CATALOG]
    .find((s) => s && corrections[s.id]?.action !== 'not_my_strength');
}

export function snapFocusDuration(recommendedMin) {
  const m = Number(recommendedMin);
  if (!Number.isFinite(m) || m <= 0) return 25;
  if (m <= 18) return 15;
  if (m <= 34) return 25;
  return 45;
}

export function quickTask(text, minutes) {
  if (typeof text !== 'string' || !text.trim() || !Number.isInteger(minutes) || minutes < 5 || minutes > 180) {
    throw new TypeError('invalid quick task');
  }
  const command = /^(开始专注|立即开始|主线|每天|每日)[：:\s]*/u.exec(text.trim());
  const body = text.trim().slice(command ? command[0].length : 0);
  const duration = /(?:^|[^\d.负+-])(\d+)\s*(?:分钟|min)\s*[。！!]?$/i.exec(body);
  const estMin = duration ? Number(duration[1]) : minutes;
  if (estMin < 5 || estMin > 180) throw new RangeError('专注时长应为 5 至 180 分钟');
  const title = duration ? body.slice(0, duration.index + duration[0].indexOf(duration[1])).replace(/[，,\s]+$/u, '') : body;
  if (!title.trim()) throw new TypeError('请写下要做的事');
  const start = command?.[1] === '开始专注' || command?.[1] === '立即开始';
  return { title: title.trim(), kind: start || command?.[1] === '主线' ? 'main' : 'daily', estMin, start };
}

export function focusChoice(dash, project) {
  const main = (dash?.quests?.main || []).filter(q => !q.doneToday && (!q.status || q.status === 'active'));
  const daily = (dash?.quests?.daily || []).filter(q => !q.doneToday && q.status !== 'done');
  const plan = dash?.focusPlan;
  const matched = plan && main.find(q => q.id === plan.questId);
  if (plan && (!matched || !['url','title','only'].includes(plan.basis) ||
      !Number.isInteger(plan.durationMin) || plan.durationMin < 1 || plan.durationMin > 180)) {
    throw new TypeError('invalid dashboard focus plan');
  }
  const tasks = matched ? [matched, ...main.filter(q => q !== matched), ...daily] : [...main, ...daily];
  const resume = project?.nextConcreteStep && (!matched || plan.basis === 'only') ? project : null;
  return { tasks: tasks.slice(0, 4), resume, plan: resume ? null : plan };
}

export function dueReview(dash, dismissedId) {
  const card = dash?.recallCard;
  if (dash?.autopilot?.enabled !== true || dash.autopilot.reviewAllowed !== true ||
      dash.activeSession || dash.chronobiology?.ultradianAlert ||
      dash.attentionCoherence?.status === 'deep' || dash.nextBestAction?.action === 'breathing_reset' ||
      !card?.artifactId || card.artifactId === dismissedId || !card.note ||
      !Number.isFinite(card.retentionPct) || card.retentionPct < 0 || card.retentionPct > 82) return null;
  return card;
}

export function computeProactiveDecision(dash, proactive, strength, count = 0, highlights = []) {
  const d = dash || {};
  const pr = proactive || {};
  const auto = d.autopilot || {};
  const ch = d.chronobiology || {};
  const fl = d.flowChannel || {};
  const recommendedDuration = snapFocusDuration(fl.recommendedMin);

  // 1) Fatigue protection takes highest priority
  if (ch.ultradianAlert) {
    return {
      kind: 'suggest-break',
      badge: '✦ 主动护航 · 建议休整',
      reason: '你已连续专注较长时间，先休息 5 分钟恢复精力，效率会更高。',
      recommendedDuration,
      autopilotPct: 0,
    };
  }

  // 2) Return-to-desk resume cue from proactive engine
  const resumeCue = pr.returnResume || (Array.isArray(pr.pulses) && pr.pulses.find((p) => p && p.kind === 'return-resume'));
  if (resumeCue && (resumeCue.title || resumeCue.message)) {
    return {
      kind: 'resume',
      badge: '✦ 欢迎回来 · 一键接续',
      reason: String(resumeCue.message || resumeCue.title),
      recommendedDuration,
      autopilotPct: Number(auto.progressPct) || 0,
    };
  }

  // 3) Live passive autopilot progress (user is already studying without clicking Start!)
  if (auto.enabled && Number(auto.progressPct) > 0) {
    return {
      kind: 'autopilot-live',
      badge: `● 自动感知专注中 · ${Math.round(Number(auto.progressPct))}%`,
      reason: '无需手动点击开始，系统正在后台自动为你累计本轮专注，满一轮将自动入账。',
      recommendedDuration,
      autopilotPct: Math.min(100, Math.round(Number(auto.progressPct))),
    };
  }

  // 4) Default proactive ready state with strength guidance
  const challenge = strength ? buildTranscendenceChallenge(strength, count, highlights) : null;
  return {
    kind: 'ready',
    badge: '✦ 已为你选好下一步',
    reason: strength
      ? `已自动匹配 ${recommendedDuration} 分钟节奏，继续推进「${strength.name}」（${challenge.stageLabel}）。`
      : `已自动匹配 ${recommendedDuration} 分钟节奏，点一下即可开始。`,
    recommendedDuration,
    autopilotPct: 0,
  };
}

function exportStrengthCardPng(primary, discovery, strengthProfile) {
  const canvas = document.createElement('canvas');
  const dpr = 2;
  const W = 760;
  const H = 920;
  canvas.width = W * dpr;
  canvas.height = H * dpr;
  const ctx = canvas.getContext('2d');
  if (!ctx) return false;
  ctx.scale(dpr, dpr);

  // Obsidian ceremonial card background
  const bg = ctx.createLinearGradient(0, 0, W, H);
  bg.addColorStop(0, '#14151a');
  bg.addColorStop(1, '#0c0d10');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);

  // Subtle brass frame
  ctx.strokeStyle = 'rgba(217, 179, 108, 0.35)';
  ctx.lineWidth = 1.5;
  ctx.strokeRect(24, 24, W - 48, H - 48);

  // Decorative astrolabe rings (top-right corner)
  ctx.save();
  ctx.strokeStyle = 'rgba(217, 179, 108, 0.16)';
  ctx.lineWidth = 1;
  ctx.beginPath(); ctx.arc(W - 110, 120, 74, 0, Math.PI * 2); ctx.stroke();
  ctx.beginPath(); ctx.arc(W - 110, 120, 52, 0, Math.PI * 2); ctx.stroke();
  ctx.restore();

  // Header
  ctx.fillStyle = '#d9b36c';
  ctx.font = '600 14px ui-monospace, Menlo, Consolas, monospace';
  ctx.fillText('STUDYGUARD · STRENGTH ARCHIVE', 56, 76);

  const count = (strengthProfile.counts && strengthProfile.counts[primary.id]) || 0;
  const challenge = buildTranscendenceChallenge(primary, count, strengthProfile.highlights);

  ctx.fillStyle = '#f4f2ec';
  ctx.font = '700 38px "Microsoft YaHei", "PingFang SC", sans-serif';
  ctx.fillText(`核心优势 · ${primary.name}`, 56, 134);

  ctx.fillStyle = '#a8a69f';
  ctx.font = '400 18px "Microsoft YaHei", "PingFang SC", sans-serif';
  ctx.fillText(`当前阶段：${challenge.stageLabel}  ·  累计专注 ${count} 轮`, 56, 172);

  // Divider
  ctx.strokeStyle = 'rgba(217, 179, 108, 0.28)';
  ctx.beginPath(); ctx.moveTo(56, 204); ctx.lineTo(W - 56, 204); ctx.stroke();

  // 6-dimension strength bars
  ctx.fillStyle = '#d9b36c';
  ctx.font = '600 16px "Microsoft YaHei", "PingFang SC", sans-serif';
  ctx.fillText('六维优势能量分布', 56, 246);

  const maxScore = Math.max(1, ...STRENGTH_CATALOG.map((s) => discovery.scores[s.id] || 0));
  STRENGTH_CATALOG.forEach((s, idx) => {
    const y = 286 + idx * 46;
    const sc = discovery.scores[s.id] || 0;
    const pct = sc > 0 ? Math.max(0.1, sc / maxScore) : 0.04;
    const isTop = s.id === primary.id;
    ctx.fillStyle = isTop ? '#f4f2ec' : '#a8a69f';
    ctx.font = `${isTop ? '700' : '400'} 16px "Microsoft YaHei", sans-serif`;
    ctx.fillText(s.name, 56, y);

    const barX = 186;
    const barW = 468;
    ctx.fillStyle = 'rgba(255,255,255,0.08)';
    ctx.fillRect(barX, y - 13, barW, 12);
    ctx.fillStyle = isTop ? '#d9b36c' : 'rgba(217, 179, 108, 0.55)';
    ctx.fillRect(barX, y - 13, Math.round(barW * pct), 12);

    ctx.fillStyle = '#d9b36c';
    ctx.font = '600 15px ui-monospace, Menlo, monospace';
    ctx.fillText(String(sc), barX + barW + 18, y);
  });

  // Highlights section
  ctx.fillStyle = '#d9b36c';
  ctx.font = '600 16px "Microsoft YaHei", "PingFang SC", sans-serif';
  ctx.fillText('近期高光突破', 56, 596);

  const highlights = Array.isArray(strengthProfile.highlights) ? strengthProfile.highlights.slice(0, 4) : [];
  if (highlights.length) {
    highlights.forEach((h, idx) => {
      const y = 638 + idx * 44;
      ctx.fillStyle = 'rgba(217, 179, 108, 0.14)';
      ctx.fillRect(56, y - 22, W - 112, 34);
      ctx.fillStyle = '#d9b36c';
      ctx.font = '700 15px "Microsoft YaHei", sans-serif';
      ctx.fillText(h.tag, 70, y);
      ctx.fillStyle = '#e5e3dc';
      ctx.font = '400 15px "Microsoft YaHei", sans-serif';
      const title = String(h.title || '').slice(0, 28);
      ctx.fillText(title, 190, y);
    });
  } else {
    ctx.fillStyle = '#8b8a92';
    ctx.font = '400 15px "Microsoft YaHei", sans-serif';
    ctx.fillText('持续专注并点选突破标签，记录你的每一次进阶证据。', 56, 642);
  }

  // Footer
  const today = new Date().toISOString().slice(0, 10);
  ctx.fillStyle = '#8b8a92';
  ctx.font = '400 13px ui-monospace, Menlo, monospace';
  ctx.fillText(`GENERATED ${today} · FOCUS & STRENGTHS`, 56, H - 52);

  const link = document.createElement('a');
  link.download = `StudyGuard-优势名片-${today}.png`;
  link.href = canvas.toDataURL('image/png');
  link.click();
  return true;
}

function escText(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

const DRAFT_PAUSE_KEY='sg_direction_pause_v1';
const DRAFT_PAUSE_MS=7*86400000;

export function directionPauses(storage, now=Date.now()) {
  const raw=JSON.parse(storage.getItem(DRAFT_PAUSE_KEY) || '{}');
  if (!raw || typeof raw!=='object' || Array.isArray(raw)) return {};
  return Object.fromEntries(STRENGTH_CATALOG.map(s=>[s.id,raw[s.id]])
    .filter(([,end])=>Number.isSafeInteger(end) && end>now && end<=now+DRAFT_PAUSE_MS));
}

export function changeDirectionPause(storage,id,pause,now=Date.now()) {
  if (!STRENGTH_CATALOG.some(s=>s.id===id)) return false;
  try {
    const records=directionPauses(storage,now);
    if (pause && records[id]) return false;
    if (pause) records[id]=now+DRAFT_PAUSE_MS;
    else if (!Object.hasOwn(records,id)) return false;
    else delete records[id];
    storage.setItem(DRAFT_PAUSE_KEY,JSON.stringify(records));
    return true;
  } catch { return false; }
}

export function experimentAdvice(project, artifacts, now) {
  const advice=experimentNext(project,artifacts,now);
  return advice ? '<div class="simple-card-sub" data-experiment-advice><strong>实验阶段建议（不更改当前主线）</strong><br>'+
    escText(advice.reason)+' '+escText(advice.step)+'</div>' : '';
}

export function explorationDraft(pack,dash,projects,currentId,paused={}) {
  if (!dash?.ok || dash.activeSession || activeMobileFocusInfo(dash) || projects?.activeResume ||
      !Array.isArray(projects?.projects) || projects.projects.some(p=>p.status==='active') ||
      !Array.isArray(dash.quests?.main) || dash.quests.main.some(q=>(!q.status || q.status==='active') &&
        !(q.id==='main_default_1' && !q.progressCount && !q.nextStep))) return null;
  const candidates=Object.values(pack?.hypotheses || {}).filter(h=>!Object.hasOwn(paused,h.id) && h.draft && h.status!=='rejected_by_user' &&
    h.userCorrection?.action!=='not_my_strength' && h.signals &&
    [h.signals.interest,h.signals.outputs,h.signals.transfer].some(n=>n>0));
  const pick=candidates.find(h=>h.id===currentId) || candidates.sort((a,b)=>b.signals.transfer-a.signals.transfer ||
    b.signals.outputs-a.signals.outputs || b.signals.interest-a.signals.interest)[0];
  if (!pick) return null;
  const {reason,step,check}=pick.draft;
  if (step?.length>100 || ![step,reason,check].every(s=>typeof s==='string' && s.trim())) return null;
  return {title:'7 天验证 · '+pick.name,strengthId:pick.id,firstStep:step,reason,check,signals:pick.signals};
}

function signalLine(s) {
  return s ? '兴趣线索 '+s.interest+' · 可核验产出 '+s.outputs+' · 陌生例独立尝试（外援自报） '+s.transfer : '暂无可核对的记录';
}

function draftCard(d) {
  return `<section class="simple-card" data-direction-draft>
    <h3>${escText(d.title)}（草案）</h3>
    <p>${escText(d.reason)}</p><p class="simple-card-sub">${escText(signalLine(d.signals))}。未记录不代表没有能力。</p>
    <p>交付：${escText(d.firstStep)}</p><p>验收：${escText(d.check)}</p>
    <p>换例验证：换一组没见过的材料，先不看提示再做一次，单独注明用过的帮助。</p>
    <small>本机规则模板，不是 AI 评定。确认后才创建项目和首个 25 分钟主线任务，不启动计时。</small>
    <p><button type="button" class="simple-btn-soft" data-draft-action="accept">核对并立项…</button>
    <button type="button" class="simple-link-btn" data-draft-action="skip">本次不建议</button>
    <button type="button" class="simple-link-btn" data-draft-action="pause">暂缓此方向草案 7 天…</button></p>
  </section>`;
}

export function draftLaunchBody({title,strengthId,firstStep}) {
  return {draft:true,confirmed:true,title,strengthId,firstStep};
}

export function activeMobileFocusInfo(dash, nowMs = Date.now()) {
  if (!Number.isFinite(nowMs)) throw new TypeError('invalid mobile focus clock');
  const mf = dash && dash.mobileFocus;
  if (!mf || typeof mf !== 'object' || !Number.isFinite(mf.untilMs) || mf.untilMs <= nowMs) return null;
  return {
    title: String(mf.title || '随身专注').trim() || '随身专注',
    remainMin: Math.max(1, Math.ceil((mf.untilMs - nowMs) / 60_000)),
  };
}

export function postRoundPlan(round, hasDueReview = false) {
  const sug = round && round.nextSuggestion && typeof round.nextSuggestion === 'object'
    ? round.nextSuggestion
    : null;
  if (sug && sug.action === 'rest') {
    return {
      tip: sug.label || '连续专注时间较长，建议离屏休息 10 分钟固化记忆。',
      primaryAct: 'start-break-10',
      primaryLabel: '🌿 休息 10 分钟',
      secondaryAct: 'dismiss-finished',
      secondaryLabel: '▶ 趁热再推一轮',
    };
  }
  if (((sug && sug.action === 'review') || (!sug && hasDueReview)) && hasDueReview) {
    return {
      tip: (sug && sug.label) || '有到期知识卡片，趁记忆清晰快速巩固一轮。',
      primaryAct: 'start-post-review',
      primaryLabel: '🧠 趁热复习卡片',
      secondaryAct: 'start-break-5',
      secondaryLabel: '🌿 休息 5 分钟',
    };
  }
  if (sug && sug.action === 'next_task') {
    return {
      tip: sug.label || '状态良好，可直接衔接下一项主线。',
      primaryAct: 'dismiss-finished',
      primaryLabel: '▶ 衔接下一项',
      secondaryAct: 'start-break-5',
      secondaryLabel: '🌿 休息 5 分钟',
    };
  }
  return {
    tip: (sug && sug.label) || '建议休息 5 分钟恢复专注力；如果状态正好，也可以直接继续。',
    primaryAct: 'start-break-5',
    primaryLabel: '🌿 休息 5 分钟',
    secondaryAct: 'dismiss-finished',
    secondaryLabel: '▶ 趁热再推一轮',
  };
}

export function describeCrossDevicePulse(payload) {
  if (!payload || typeof payload !== 'object') return null;
  const kind = String(payload.kind || '');
  const message = String(payload.message || '').trim();
  const meta = payload.meta && typeof payload.meta === 'object' ? payload.meta : {};
  if (kind === 'session_settled') {
    const title = String(meta.title || '').trim();
    if (!title) return null;
    return {
      notice: message || `已完成专注会话结算：${title}`,
      settledRound: meta.verified === false ? null : {
        title,
        rewardMin: Number(meta.rewardMin || 0),
        nextSuggestion: meta.nextSuggestion && typeof meta.nextSuggestion === 'object' ? meta.nextSuggestion : null,
      },
    };
  }
  if (['mobile_handoff', 'mobile_study_review', 'auto_focus'].includes(kind) && message) {
    return { notice: message, settledRound: null };
  }
  return null;
}

function renderStrengthIconSvg(id, compact = false) {
  const cls = `simple-str-icon icon-${id}${compact ? ' compact' : ''}`;
  if (id === 'create') {
    return `<svg class="${cls}" viewBox="0 0 44 44" aria-hidden="true">
      <g fill="none" stroke-linecap="round" stroke-linejoin="round">
        <polygon class="str-base" points="22,26 34,20 34,31 22,37 10,31 10,20" stroke="currentColor" stroke-width="1.5"/>
        <polyline class="str-base" points="10,20 22,26 34,20" stroke="currentColor" stroke-width="1.3" opacity="0.65"/>
        <line class="str-base" x1="22" y1="26" x2="22" y2="37" stroke="currentColor" stroke-width="1.3" opacity="0.65"/>
        <g class="str-create-top">
          <polygon points="22,8 32,13 22,18 12,13" stroke="var(--gold)" stroke-width="1.6" fill="var(--gold-soft)"/>
          <polyline points="12,13 12,18 22,23 32,18 32,13" stroke="var(--gold)" stroke-width="1.5"/>
        </g>
        <circle class="str-create-spark" cx="35" cy="11" r="2" fill="var(--gold)"/>
      </g>
    </svg>`;
  }
  if (id === 'logic') {
    return `<svg class="${cls}" viewBox="0 0 44 44" aria-hidden="true">
      <g fill="none" stroke-linecap="round" stroke-linejoin="round">
        <path class="str-logic-path" d="M10,30 L18,16 L28,26 L35,12" stroke="var(--gold)" stroke-width="1.7" stroke-dasharray="48"/>
        <line x1="10" y1="30" x2="28" y2="26" stroke="currentColor" stroke-width="1.1" opacity="0.35"/>
        <line x1="18" y1="16" x2="35" y2="12" stroke="currentColor" stroke-width="1.1" opacity="0.35"/>
        <circle cx="10" cy="30" r="2.6" fill="var(--bg)" stroke="currentColor" stroke-width="1.5"/>
        <circle cx="18" cy="16" r="2.6" fill="var(--bg)" stroke="currentColor" stroke-width="1.5"/>
        <circle cx="28" cy="26" r="2.6" fill="var(--bg)" stroke="currentColor" stroke-width="1.5"/>
        <polygon class="str-logic-goal" points="35,8.5 38.5,12 35,15.5 31.5,12" fill="var(--gold)"/>
      </g>
    </svg>`;
  }
  if (id === 'visual') {
    return `<svg class="${cls}" viewBox="0 0 44 44" aria-hidden="true">
      <g fill="none" stroke-linecap="round" stroke-linejoin="round">
        <path class="str-visual-curve" d="M9,31 C13,11 31,33 35,13" stroke="var(--gold)" stroke-width="1.8" stroke-dasharray="52"/>
        <g class="str-visual-handle">
          <line x1="13" y1="11" x2="31" y2="11" stroke="currentColor" stroke-width="1.1" opacity="0.55"/>
          <circle cx="13" cy="11" r="2.1" fill="var(--gold)"/>
          <circle cx="31" cy="11" r="2.1" fill="var(--bg)" stroke="var(--gold)" stroke-width="1.4"/>
        </g>
        <rect x="7" y="29" width="4.4" height="4.4" rx="1" fill="var(--bg)" stroke="currentColor" stroke-width="1.4"/>
        <rect x="32.6" y="10.8" width="4.4" height="4.4" rx="1" fill="var(--bg)" stroke="currentColor" stroke-width="1.4"/>
      </g>
    </svg>`;
  }
  if (id === 'express') {
    return `<svg class="${cls}" viewBox="0 0 44 44" aria-hidden="true">
      <g fill="none" stroke-linecap="round" stroke-linejoin="round">
        <line class="str-exp-l1" x1="9" y1="15" x2="27" y2="15" stroke="currentColor" stroke-width="1.6" stroke-dasharray="20"/>
        <line class="str-exp-l2" x1="9" y1="22" x2="31" y2="22" stroke="var(--gold)" stroke-width="1.7" stroke-dasharray="24"/>
        <line class="str-exp-l3" x1="9" y1="29" x2="23" y2="29" stroke="currentColor" stroke-width="1.6" stroke-dasharray="16" opacity="0.72"/>
        <path class="str-exp-wave1" d="M32,16 A6,6 0 0 1 32,28" stroke="var(--gold)" stroke-width="1.4"/>
        <path class="str-exp-wave2" d="M35.5,12.5 A10.5,10.5 0 0 1 35.5,31.5" stroke="var(--gold)" stroke-width="1.2" opacity="0.65"/>
      </g>
    </svg>`;
  }
  if (id === 'explore') {
    return `<svg class="${cls}" viewBox="0 0 44 44" aria-hidden="true">
      <g fill="none" stroke-linecap="round" stroke-linejoin="round">
        <path d="M22,33 C18,30.5 13,30 8.5,31 L8.5,17 C13,16 18,16.5 22,19" stroke="currentColor" stroke-width="1.5"/>
        <path d="M22,33 C26,30.5 31,30 35.5,31 L35.5,17 C31,16 26,16.5 22,19" stroke="currentColor" stroke-width="1.5"/>
        <path class="str-explore-page" d="M22,19 C25.5,15 30,14.5 33.5,15.5 L33.5,28.5 C29.5,27.5 25.5,28.5 22,33 Z" stroke="var(--gold)" stroke-width="1.5" fill="var(--gold-soft)"/>
        <path class="str-explore-star" d="M22,6 L23.4,10.2 L27.6,11.6 L23.4,13 L22,17.2 L20.6,13 L16.4,11.6 L20.6,10.2 Z" fill="var(--gold)"/>
      </g>
    </svg>`;
  }
  return `<svg class="${cls}" viewBox="0 0 44 44" aria-hidden="true">
    <g fill="none" stroke-linecap="round" stroke-linejoin="round">
      <circle class="str-body-ring" cx="22" cy="22" r="14.5" stroke="currentColor" stroke-width="1.3" opacity="0.38"/>
      <polyline class="str-body-pulse" points="8.5,22 14.5,22 17.5,14 21.5,30 25.5,17.5 28.5,22 35.5,22" stroke="var(--gold)" stroke-width="1.9" stroke-dasharray="48"/>
    </g>
  </svg>`;
}

export function initSimpleMode() {
  if (typeof window === 'undefined' || typeof document === 'undefined') return null;

  let mode = localStorage.getItem(STORAGE_MODE_KEY) || 'simple';
  let voiceOn = localStorage.getItem(STORAGE_VOICE_KEY) === '1';
  let listening = false;
  let activeRecognizer = null;
  let strengthProfile = readStrengthProfile();
  let pickingStrength = false;
  let selectedMinutes = Number(localStorage.getItem(STORAGE_DURATION_KEY)) || 0;
  if (selectedMinutes && ![15, 25, 45].includes(selectedMinutes)) selectedMinutes = 25;
  let userPickedDuration = Boolean(selectedMinutes);

  // Start with the live plan. The three-step guide remains available from the menu.
  let onboardStep = 0;
  let dismissedReview = '';
  let revealedReview = '';
  let savingReview = false;
  let qrModal = null; // { loading, uri, configured, copied }
  let archiveModalOpen = false;
  let archiveSelection = null;
  let menuOpen = false;
  let activeFocusSteps = []; // auto-shown 3 micro-steps during active focus
  let breakUntilMs = 0;
  let breakTotalSec = 0;
  let lastDashboard = null;
  let draftReady=false, draftHidden=false, draftNotice='', shownDraft=null;
  let queue = null, queueBusy = false, queueEpoch = 0, queueNotice = '';
  const queueUrl = '/api/growth/decision-queue';
  async function readQueue() {
    const res = await fetch(queueUrl, { cache: 'no-store', mode: 'same-origin', redirect: 'error', signal: AbortSignal.timeout(4000) });
    const body = res.ok && await res.json();
    return validStepQueue(body) ? body : null;
  }

  async function refreshQueue() {
    if (queueBusy) return;
    const epoch = ++queueEpoch;
    const next = lastDashboard?.decisionShadow ? await readQueue().catch(() => null) : null;
    if (epoch !== queueEpoch) return;
    queue = next;
    queueNotice = '';
  }

  let timerNotice = '';
  const uncertainStarts = new Set();
  async function startQueuedTimer(target, previewId) {
    const preview = resolveStepPreview(lastDashboard, projectsState.activeResume);
    const offer = queueTimerOffer(queue, lastDashboard.decisionShadow, preview);
    if (!offer || offer.previewId !== previewId || target.disabled || uncertainStarts.has(previewId) ||
        breakUntilMs > Date.now() || restDayActive || skippedSteps.has(previewId)) {
      timerNotice = '建议或状态已变化，请刷新清单。';
      render();
      return;
    }
    if (!window.confirm(`现在为「${offer.title}」启动 5 分钟计时？\n下一步：${preview.step}\n仅在本机计时，不自动完成任务或发放奖励。本次将使用这条待行动。`)) return;
    queueBusy = true;
    justFinishedRound = null;
    ++queueEpoch;
    target.disabled = true;
    timerNotice = '正在核对计时状态…';
    queueNotice = '';
    let status = 0, body;
    const previous = lastDashboard;
    try {
      const response = await fetch('/api/growth/decision-start', {
        method: 'POST', mode: 'same-origin', redirect: 'error', signal: AbortSignal.timeout(5000),
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ previewId, revision: offer.revision, confirm: true, durationMin: offer.durationMin })
      });
      status = response.status;
      body = await response.json();
    } catch { /* The response may be lost after the timer was started. Never retry. */ }
    if (![400, 403, 409].includes(status) && !(status === 503 && body?.error === 'unavailable')) {
      uncertainStarts.add(previewId);
    }
    queue = null;
    try {
      await loadAndRender();
    } finally {
      queueBusy = false;
      timerNotice = queueTimerResult(status, body, offer, lastDashboard !== previous ? lastDashboard?.activeSession : null);
      if (lastDashboard !== previous) await refreshQueue();
      render();
    }
  }

  function queueView(preview) {
    if (!lastDashboard?.decisionShadow) return '';
    if (!queue) return `<div class="simple-card" role="status">${escText(queueNotice || '待行动暂不可用，请检查本机连接或设置。')}
      <button type="button" class="simple-link-btn" data-queue-action="refresh">重新读取</button></div>`;
    if (!queue.items.length && !queueNotice) return '';
    return `<aside class="simple-card" aria-label="本机待行动">
      ${queueNotice ? `<p role="status">${escText(queueNotice)}</p>` : ''}
      ${queue.items.length ? '<strong>本机待行动</strong><p class="simple-card-sub">恢复不会启动计时。取消不删除任务，同一版本不能再保存。</p>' : ''}
      ${queue.items.map(i => {
        const expired = i.expiresAtMs <= Date.now();
        const current = !expired && i.available && i.previewId === preview?.id &&
          i.mainIndex === lastDashboard.decisionShadow.mainIndex && i.expiresAtMs === lastDashboard.decisionShadow.expiresAtMs;
        const paused = i.status === 'paused';
        const label = expired ? '已过期' : !current ? (paused ? '已暂停 · 暂不可用' : '暂不可用') : paused ? '已暂停' : '待行动';
        return `<div class="simple-chip-row" data-queue-id="${i.previewId}">
          <span>${label} · ${escText(new Date(i.createdAtMs).toLocaleString())}${current ? ' · ' + escText(preview.step) : ''}</span>
          ${current ? `<button type="button" class="simple-btn-soft" data-queue-action="${paused ? 'resume' : 'pause'}">${paused ? '恢复' : '暂停'}</button>` : ''}
          ${current && !paused && !uncertainStarts.has(i.previewId) && !skippedSteps.has(i.previewId) &&
            queueTimerOffer(queue, lastDashboard.decisionShadow, preview)
            ? `<button type="button" class="simple-btn-soft" data-queue-action="start" ${queueBusy ? 'disabled' : ''}>启动计时…</button>` : ''}
          <button type="button" class="simple-link-btn" data-queue-action="cancel">取消待行动</button>
        </div>`;
      }).join('')}
    </aside>`;
  }

  async function changeQueue(target, action) {
    if (queueBusy || !target.isConnected || mode !== 'simple' || activeTab !== 'today' || !lastDashboard?.decisionShadow) return;
    if (action === 'refresh') { await refreshQueue(); render(); return; }
    const previewId = target.closest('[data-queue-id]')?.dataset.queueId || target.closest('[data-shadow-preview]')?.dataset.shadowPreview;
    if (action === 'start') return startQueuedTimer(target, previewId);
    const item = queue?.items.find(i => i.previewId === previewId);
    if (!queue || !previewId || !['save', 'pause', 'resume', 'cancel'].includes(action)) return;
    if (action !== 'cancel' && resolveStepPreview(lastDashboard, projectsState.activeResume)?.id !== previewId) {
      queueNotice = '建议已变化，请刷新清单。';
      render();
      return;
    }
    if (action === 'save') {
      if (item || !window.confirm('保存为待行动？仅本机记录建议标识、时间和状态，最多 10 条，不随应用备份导出。不会自动执行、提醒或开始计时。')) return;
    } else if (!item || (action === 'cancel' && !window.confirm('取消此待行动？不会删除任务，但同一版本无法再次保存。'))) return;
    queueBusy = true;
    ++queueEpoch;
    target.disabled = true;
    try {
      const response = await fetch(queueUrl, {
        method: 'POST', mode: 'same-origin', redirect: 'error', signal: AbortSignal.timeout(5000),
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, previewId, revision: item?.revision })
      });
      const body = await response.json();
      if (!response.ok || !validStepQueue(body)) {
        queue = null;
        queueNotice = response.status === 503 && body?.error === 'unavailable' ? '待行动服务暂不可用，请重新读取后核对。'
          : response.status === 403 ? '功能未开启或不可用。' : body?.error === 'full' ? '待行动已满，请重新读取并取消旧项。'
          : response.status === 409 ? '建议或状态已变化，未重复操作。请重新读取。' : '无法确认操作结果，请重新读取。';
      } else {
        queue = body;
        queueNotice = { save: '已保存为待行动。', pause: '已暂停。', resume: '已恢复，可手动定位。', cancel: '已取消待行动，任务未变。' }[action];
        if (openStep === previewId && action !== 'save') openStep = '';
      }
    } catch {
      queue = null;
      queueNotice = '无法确认操作结果，请检查本机连接并重新读取。';
    } finally {
      queueBusy = false;
      render();
    }
  }

  const skippedSteps = new Set();
  let openStep = '';
  // Session-local only. The same preview cannot post again after a redraw.
  const feedbackByStep = new Map();
  function navigationReceipt(id) {
    const message = feedbackByStep.get(id);
    return `<div data-step-receipt="${id}" role="status">
      <p class="simple-card-sub">已定位到这一步。本次没有启动计时或标记完成。</p>
      ${message ? `<p class="simple-card-sub">${escText(message)}</p>` : `
        <p class="simple-card-sub">点选即保存有用性反馈。仅本机保留最近 100 条，不随应用备份导出，不用于训练，不计完成或掌握。</p>
        <div class="simple-chip-row">
          <button type="button" class="simple-btn-soft" data-step-vote="helpful">这条建议有帮助</button>
          <button type="button" class="simple-btn-soft" data-step-vote="not_helpful">不适合当前</button>
          <button type="button" class="simple-link-btn" data-step-vote="dismiss">这次不反馈</button>
        </div>`}
    </div>`;
  }

  function updateFeedback(id, message) {
    feedbackByStep.set(id, message);
    const receipt = root.querySelector('[data-step-receipt]');
    if (receipt?.dataset.stepReceipt === id) receipt.outerHTML = navigationReceipt(id);
  }
  let lastProactive = null;
  let frontierState = null; // persisted era-frontier pack from /api/growth/strength-frontier
  let frontierRefreshing = false;
  let localAiRuntime = { label: '正在检测本地 AI' };
  const deskAi = document.getElementById("deskAi");
  let aiCheck = 0;
  function updateLocalAiPillInPlace() {
    const btn = root.querySelector('[data-simple-act="open-local-ai"]');
    if (!btn) return;
    const color = localAiRuntime.busy ? '#f59e0b' : (localAiRuntime.running ? '#22c55e' : '#94a3b8');
    const dot = document.createElement('span');
    dot.style.cssText = `display:inline-block;width:7px;height:7px;border-radius:50%;margin-right:5px;vertical-align:1px;background:${color};`;
    btn.replaceChildren(dot, document.createTextNode(String(localAiRuntime.label || '')));
  }
  async function fetchLocalAiRuntime() {
    if (document.hidden) return;
    const check = ++aiCheck;
    let model = '';
    try {
      const res = await fetch('/api/ai/runtime/status', { cache:'no-store' });
      const data = await res.json();
      if (check !== aiCheck) return;
      if (!res.ok || !data.ok || typeof data.reachable !== 'boolean' || typeof data.managed !== 'boolean') throw Error(data.error || '无法读取模型状态');
      model = data.configuredModel;
      deskAi.dataset.localTitle = [model,'查看本地 AI 模型和启停控制'].filter(Boolean).join(' · ');
      localAiRuntime = {
        running: data.reachable,
        busy: data.managed && !data.reachable,
        label: data.reachable ? '本地 AI 在线' : data.managed ? '等待模型就绪' : '本地 AI 离线'
      };
    } catch (err) {
      if (check !== aiCheck) return;
      deskAi.dataset.localTitle = '查看本地 AI 模型和启停控制';
      localAiRuntime = { label:'本地 AI 状态未知' };
      console.warn('[SimpleMode] AI status', err);
    }
    updateLocalAiPillInPlace();
    if (deskAi.dataset.remote) return;
    deskAi.title = deskAi.dataset.localTitle;
    deskAi.textContent = localAiRuntime.label+(model ? ' · '+model.slice(0,12) : '');
    deskAi.dataset.state = localAiRuntime.running ? 'online' : localAiRuntime.busy ? 'waiting' :
      localAiRuntime.running === false ? 'offline' : 'unknown';
  }
  window.addEventListener('sg:ai-refresh',fetchLocalAiRuntime);
  fetchLocalAiRuntime();
  const localAiPollTimer = setInterval(fetchLocalAiRuntime, 15000);
  window.addEventListener('pagehide', () => {
    clearInterval(localAiPollTimer);
  }, { once: true });
  let qualitySummary = null; // 4.2 four-layer real growth summary
  let autonomyState = null; // 4.5 autonomy stage & metrics
  let projectsState = { projects: [], activeResume: null }; // 4.4 real-world projects
  let memoryState = { items: [], neverRecordTopics: [] }; // 4.3 five-category long-term memory
  let companionBrief = null; // 5.0 unified companion partner brief
  let twinState = null; // 4.8 personal growth digital twin
  let savingFeedback = false;
  let evalSummary = null; // 4.6 local AI self-eval summary
  let projectCoachState = null; // 4.9 project coach gap & next action
  let lastLoggedHeroKey = ''; // dedup recommendation 'shown' telemetry
  let companionChat = []; // 5.0 AI partner conversation history
  let companionSending = false;
  let discoverResult = null; // 5.0 3-question direction discovery result
  let syncedProfileOnce = false;
  let strengthCorrections = readStrengthCorrections();
  const pilots = { logic: createLogicPilot(), express: createExpressionPilot() };
  const savedPilotProjects = new Map();
  let pilotProjectId = '';
  let activeTab = 'today'; // 'today' | 'growth' | 'explore' | 'memory'
  let restDayActive = false;
  let lastRenderedChallenge = null; // { strengthId, challenge } so claim matches displayed challenge
  let dismissedProactiveKind = '';
  let justFinishedRound = null; // { title, rewardMin } — consent-first break offer
  let autoSettlingQuestId = null;
  let lastSeenArtifactId = null; // track newest artifact ID (works even when recentArtifacts is capped at 8)
  let sseSource = null;
  let sseDebounce = null;
  let pollTimer = null;
  let tickTimer = null;
  let undoTimer = null;
  let lastUndo = null; // { message, artifactId, title, strengthId, sessionId, counted, tagged }

  const root = document.createElement('section');
  root.id = 'simpleModeRoot';
  root.className = 'simple-shell';
  root.setAttribute('aria-label', '极简专注与优势界面');
  const desk = document.getElementById('aurora');
  desk.after(root);
  desk.addEventListener('desk-pro', () => {
    if (mode === 'simple') {
      mode = 'pro';
      applyModeClass();
      window.refresh();
    }
  });
  desk.addEventListener('desk-tasks', () => {
    const preferred = localStorage.getItem(STORAGE_MODE_KEY) || 'simple';
    activeTab = 'today';
    if (mode !== preferred) setMode(preferred);
    else if (mode === 'simple') render();
  });

  const proTopRight = document.querySelector('.topbar-right');
  if (proTopRight && !document.getElementById('enterSimpleModeBtn')) {
    const backBtn = document.createElement('button');
    backBtn.id = 'enterSimpleModeBtn';
    backBtn.type = 'button';
    backBtn.className = 'ghost';
    backBtn.textContent = '✦ 简洁模式';
    backBtn.title = '切换回简洁主界面';
    backBtn.addEventListener('click', () => setMode('simple'));
    proTopRight.insertBefore(backBtn, proTopRight.firstChild);
  }

  let pulseSubscribed = false;
  let deferredRender = false;
  function isEditingInRoot() {
    const active = document.activeElement;
    return Boolean(active && root.contains(active) && typeof active.matches === 'function' && active.matches('input, textarea, select'));
  }
  root.addEventListener('focusout', () => {
    if (!deferredRender) return;
    setTimeout(() => {
      if (deferredRender && !isEditingInRoot()) {
        deferredRender = false;
        render();
      }
    }, 0);
  });

  function onSharedPulse(ev) {
    if (mode !== 'simple' || document.hidden) return;
    const parsed = ev && ev.detail && typeof ev.detail === 'object' ? ev.detail : null;
    if (parsed) {
      const info = describeCrossDevicePulse(parsed);
      if (info) {
        if (info.notice) timerNotice = info.notice;
        if (info.settledRound) justFinishedRound = info.settledRound;
      }
    }
    if (sseDebounce) clearTimeout(sseDebounce);
    sseDebounce = setTimeout(() => {
      sseDebounce = null;
      loadAndRender({ background: true });
    }, 320);
  }

  function connectRealtimeStream() {
    if (pulseSubscribed) return;
    window.addEventListener('sg:pulse', onSharedPulse);
    pulseSubscribed = true;
  }

  function disconnectRealtimeStream() {
    if (sseDebounce) {
      clearTimeout(sseDebounce);
      sseDebounce = null;
    }
    if (pulseSubscribed) {
      window.removeEventListener('sg:pulse', onSharedPulse);
      pulseSubscribed = false;
    }
    if (sseSource) {
      sseSource.close();
      sseSource = null;
    }
  }

  document.addEventListener('visibilitychange', () => {
    if (mode === 'simple' && !document.hidden) {
      loadAndRender({ background: true });
    }
  });

  function applyModeClass() {
    const isSimple = mode === 'simple';
    document.body.classList.toggle('simple-mode', isSimple);
    root.style.display = isSimple ? 'block' : 'none';
    if (isSimple) {
      connectRealtimeStream();
      if (!pollTimer) {
        pollTimer = setInterval(() => {
          if (mode === 'simple' && !document.hidden) {
            loadAndRender({ background: true });
          }
        }, 60000);
      }
    } else {
      disconnectRealtimeStream();
      if (pollTimer) {
        clearInterval(pollTimer);
        pollTimer = null;
      }
    }
  }

  function setMode(nextMode) {
    mode = nextMode === 'pro' ? 'pro' : 'simple';
    localStorage.setItem(STORAGE_MODE_KEY, mode);
    applyModeClass();
    if (mode === 'simple') {
      loadAndRender();
    } else if (typeof window.refresh === 'function') {
      window.refresh();
    }
  }

  function triggerCelebration(label, subtitle, spokenText) {
    playGentleChime();
    if (voiceOn && spokenText) {
      speakNotice(spokenText);
    }
    if (window.StudyGuardAstrolabeCeremony && typeof window.StudyGuardAstrolabeCeremony.play === 'function') {
      window.StudyGuardAstrolabeCeremony.play({ label, subtitle });
    }
  }

  function showUndoNotice(message, artifactId, meta = {}) {
    if (undoTimer) {
      clearTimeout(undoTimer);
      undoTimer = null;
    }
    lastUndo = {
      message,
      artifactId,
      title: meta.title || '',
      strengthId: meta.strengthId || '',
      sessionId: meta.sessionId || '',
      counted: meta.counted !== false,
      tagged: false,
    };
    render();
    undoTimer = setTimeout(() => {
      lastUndo = null;
      render();
    }, 9000);
  }

  function recordHighlightTag(tag) {
    if (!lastUndo || lastUndo.tagged) return;
    const list = Array.isArray(strengthProfile.highlights) ? strengthProfile.highlights : [];
    list.unshift({
      strengthId: lastUndo.strengthId || strengthProfile.primaryId,
      title: lastUndo.title || '专注完成',
      tag,
      at: new Date().toISOString(),
    });
    strengthProfile.highlights = list.slice(0, 30);
    saveStrengthProfile(strengthProfile);
    const tagToFriction = {
      忘我投入: 'flow',
      例行应付: 'duty',
      卡住了: 'stuck',
      累了: 'tired',
      没兴趣: 'bored',
    };
    const frictionKey = tagToFriction[tag] || (tag === '突破进步' || tag === '有了新创意' ? 'flow' : '');
    if (frictionKey) {
      apiJson('/api/growth/friction-tag', {
        method: 'POST',
        body: JSON.stringify({
          tag: frictionKey,
          artifactId: lastUndo.artifactId || '',
          sessionId: lastUndo.sessionId || '',
          note: lastUndo.title || '',
        }),
      }).catch((err) => console.warn('[SimpleMode] friction tag skipped:', err.message));
    }
    lastUndo.tagged = true;
    render();
  }

  function prepareActiveFocusSteps(strength) {
    const base = getMicroStepsForStrength(strength ? strength.id : 'create');
    activeFocusSteps = base.map((text) => ({ text, done: false }));
  }

  function startVoiceTaskCapture(onText) {
    const Rec = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!Rec) return;
    if (listening && activeRecognizer) {
      activeRecognizer.stop();
      listening = false;
      activeRecognizer = null;
      render();
      return;
    }
    try {
      const rec = new Rec();
      rec.lang = 'zh-CN';
      rec.interimResults = false;
      rec.maxAlternatives = 1;
      activeRecognizer = rec;
      listening = true;
      render();
      rec.onresult = async (ev) => {
        const transcript = ev.results && ev.results[0] && ev.results[0][0] ? ev.results[0][0].transcript : '';
        listening = false;
        activeRecognizer = null;
        if (transcript && transcript.trim()) {
          if (onText) await onText(transcript.trim());
          else await addSimpleTask(transcript.trim());
        } else {
          render();
        }
      };
      rec.onerror = () => {
        listening = false;
        activeRecognizer = null;
        render();
      };
      rec.onend = () => {
        if (listening) {
          listening = false;
          activeRecognizer = null;
          render();
        }
      };
      rec.start();
    } catch (err) {
      console.warn('[SimpleMode] voice capture failed:', err.message);
      listening = false;
      activeRecognizer = null;
      render();
    }
  }

  function getActiveSessionInfo(dash) {
    const sess = dash && dash.activeSession;
    if (!sess || !sess.questId || !sess.startedAt) return null;
    const startedMs = Date.parse(sess.startedAt) || Date.now();
    const pausedAtMs = sess.pausedAt ? Date.parse(sess.pausedAt) : 0;
    const isPaused = Number.isFinite(pausedAtMs) && pausedAtMs > 0;
    const pausedMs = Math.max(0, Number(sess.pausedMs) || 0);
    const refNow = isPaused ? pausedAtMs : Date.now();
    const durationMin = Math.max(5, Number(sess.durationMin || sess.estMin) || selectedMinutes);
    const elapsedSec = Math.max(0, Math.floor((refNow - startedMs - pausedMs) / 1000));
    const remainSec = Math.max(0, durationMin * 60 - elapsedSec);
    const pct = Math.min(100, Math.round((elapsedSec / (durationMin * 60)) * 100));
    return {
      decisionTimerOnly: sess.decisionTimerOnly === true,
      sessionId: sess.sessionId || '',
      questId: sess.questId,
      title: sess.title || '当前专注',
      durationMin,
      remainSec,
      pct,
      paused: isPaused,
    };
  }

  function formatMMSS(sec) {
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }

  function pickTopTasks(dash) {
    return focusChoice(dash, projectsState.activeResume).tasks;
  }

  function getCurrentStrength() {
    if (!strengthProfile.primaryId || strengthCorrections[strengthProfile.primaryId]?.action === 'not_my_strength') return null;
    return STRENGTH_CATALOG.find((s) => s.id === strengthProfile.primaryId) || null;
  }

  async function startFocusTask(quest, minutes, recommendation = null) {
    const curStrength = getCurrentStrength();
    prepareActiveFocusSteps(curStrength);
    let targetId = quest && quest.id;
    if (!targetId) {
      if (curStrength) {
        return acceptStrengthChallenge(curStrength);
      }
      const created = await apiJson('/api/growth/quests', {
        method: 'POST',
        body: JSON.stringify({
          kind: 'main',
          title: '专注完成眼前这一件事',
          estMin: minutes,
          rewardMin: 15,
          rewardExp: 30,
        }),
      });
      targetId = created && ((created.item && created.item.id) || (created.quest && created.quest.id));
    }
    if (!targetId) throw new Error('无法建立专注任务');
    const result = await apiJson('/api/growth/session/start', {
      method: 'POST',
      body: JSON.stringify({ id: targetId, durationMin: minutes }),
    });
    if (result.ok && recommendation) {
      apiJson('/api/eval/recommendation', {
        method:'POST', body:JSON.stringify({ ...recommendation, event:'accepted', sessionId:result.session.sessionId }),
      }).catch(error => console.warn('[SimpleMode] eval accept failed:',error.message));
    }
    if (!result.ok) timerNotice = result.error === 'active_session' ? '已有专注在进行，未覆盖。' : '启动失败：' + result.error;
    await loadAndRender();
    return result.ok;
  }

  async function stopFocusSession() {
    const result = await apiJson('/api/growth/session/stop', {
      method: 'POST', body: JSON.stringify({sessionId:lastDashboard.activeSession.sessionId}),
    });
    if (!result.ok) timerNotice = '计时状态已变化，未停止其他任务。';
    await loadAndRender();
  }

  function recordCompletedRound(result, title, sessionId = '') {
    if (!result.ok) {
      timerNotice = '结算未完成，请刷新后重试。';
      return;
    }
    if (result.alreadySettled || result.alreadyDone) return;
    activeFocusSteps = [];
    const artifactId = result.artifact?.id;
    if (!isCountableFocusArtifact(result.artifact)) {
      const message = result.pendingReview ? '已提交，等待核对。' : '已记录本次进展，缺少有效学时或可核验成果，未增加自由时间。';
      showUndoNotice(message, artifactId, { title, sessionId, counted: false });
      justFinishedRound = null;
      return;
    }
    const safeReward = result.creditedMin;
    if (!Number.isFinite(safeReward) || safeReward < 0) throw new Error('无效的额度到账回执');
    sessionId = result.sessionId || result.artifact.sessionId || sessionId;
    const curStrength = getCurrentStrength();
    const progress = applyStrengthProgressForCompletion(strengthProfile, curStrength, {
      sessionId,
      artifactId: artifactId || '',
    });
    if (progress.incremented) {
      saveStrengthProfile(strengthProfile);
    }
    const safeTitle = String(title || '本轮专注');
    const credit = safeReward > 0 ? `自由时间 +${safeReward} 分钟` : '本次未增加自由时间';
    const strengthNote = curStrength && progress.incremented
      ? (progress.promoted ? ` · 晋升「${progress.stageLabel}」阶段！` : ` · ${curStrength.name} +1`)
      : '';
    const spoken = `已完成${safeTitle}，${credit}${strengthNote}。`;
    const cerSub = progress.promoted && curStrength
      ? `晋升 · ${progress.stageLabel}`
      : (curStrength && progress.incremented ? `${curStrength.name} · +1` : 'ORDER · ALIGNED');
    window.dispatchEvent(new Event('sg:reward'));
    triggerCelebration(progress.promoted ? '破壁' : '已证', cerSub, spoken);
    showUndoNotice(`已完成「${safeTitle}」· ${credit}${strengthNote}`, artifactId, {
      title: safeTitle,
      strengthId: curStrength ? curStrength.id : '',
      sessionId: sessionId || '',
      counted: progress.incremented,
    });
    if (sessionId) justFinishedRound = { title: safeTitle, rewardMin: safeReward, nextSuggestion: result.nextSuggestion };
  }

  async function completeTask(quest) {
    if (!quest || !quest.id) return;
    const res = await apiJson('/api/growth/quests/complete', {
      method: 'POST',
      body: JSON.stringify({ id: quest.id, evidenceType: 'process' }),
    });
    recordCompletedRound(res, quest.title);
    const check = [...root.querySelectorAll('[data-simple-done]')].find(el=>el.dataset.simpleDone===quest.id);
    if (res.ok && check && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      check.animate([{scale:1},{scale:1.27,background:'#74d8b7'},{scale:1}],200);
      await check.closest('.simple-task-item').animate([{opacity:1},{opacity:.35,translate:'8px 0'}],240).finished;
    }
    await loadAndRender();
  }

  async function undoLastCompletion() {
    if (!lastUndo || !lastUndo.artifactId) {
      lastUndo = null;
      render();
      return;
    }
    const targetUndo = lastUndo;
    const res = await apiJson('/api/growth/quests/revoke', {
      method: 'POST',
      body: JSON.stringify({ artifactId: targetUndo.artifactId }),
    });
    if (res && res.ok && targetUndo.strengthId && targetUndo.counted !== false) {
      const rev = revertStrengthProgressForUndo(strengthProfile, targetUndo.strengthId, {
        sessionId: targetUndo.sessionId || '',
        artifactId: targetUndo.artifactId || '',
      });
      if (rev.reverted) saveStrengthProfile(strengthProfile);
    }
    lastUndo = null;
    if (undoTimer) {
      clearTimeout(undoTimer);
      undoTimer = null;
    }
    await loadAndRender();
  }

  async function acceptStrengthChallenge(strength, explicitChallenge = null) {
    prepareActiveFocusSteps(strength);
    const count = strengthProfile.counts[strength.id] || 0;
    const frontierDirs = frontierState && frontierState.directions ? frontierState.directions : null;
    const recentArtifacts = (lastDashboard && lastDashboard.recentArtifacts) || [];
    const challenge = explicitChallenge
      || (lastRenderedChallenge && lastRenderedChallenge.strengthId === strength.id ? lastRenderedChallenge.challenge : null)
      || buildTranscendenceChallenge(strength, count, strengthProfile.highlights, recentArtifacts, frontierDirs);
    const created = await apiJson('/api/growth/quests', {
      method: 'POST',
      body: JSON.stringify({
        kind: 'main',
        title: `【${strength.name}】${challenge.goal}`,
        estMin: selectedMinutes,
        rewardMin: 15,
        rewardExp: 40,
      }),
    });
    const q = created && (created.item || created.quest);
    if (!q?.id) throw new Error('无法建立练习任务');
    return startFocusTask(q, selectedMinutes);
  }

  let addingTask = false;
  async function addSimpleTask(rawTitle) {
    if (addingTask) return;
    addingTask = true;
    try {
      const { title, kind, estMin, start } = quickTask(rawTitle, selectedMinutes);
      const quests = lastDashboard.quests;
      const matches = [...quests.main, ...quests.daily].filter(q => q.title === title && q.status === 'active' && (start || q.kind === kind));
      if (matches.length > 1) throw new Error('有多个同名任务，请从清单中选择。');
      if (start && lastDashboard.activeSession) throw new Error('已有专注在进行，请先结束本轮。');
      let item = matches[0];
      if (!item) {
        const result = await apiJson('/api/growth/quests', {
          method: 'POST',
          body: JSON.stringify({ kind, title, estMin, rewardMin: 15, rewardExp: 30 }),
        });
        if (!result.ok || !result.item?.id) throw new Error(result.error || '未确认添加成功');
        item = result.item;
      }
      if (start) await startFocusTask(item, estMin);
      else {
        timerNotice = matches.length ? '清单中已有同名任务，未重复添加。' : '已添加' + (kind === 'main' ? '主线' : '日常') + ' · ' + estMin + ' 分钟';
        await loadAndRender();
      }
    } catch (error) {
      window.alert(error.message);
    } finally {
      addingTask = false;
    }
  }

  async function openQrSyncModal() {
    qrModal = { loading: true, uri: '', configured: false, copied: false };
    render();
    try {
      const pair = await apiJson('/api/growth/pairing');
      const uri = (pair && pair.pairUri) ? String(pair.pairUri) : window.location.href;
      qrModal = { loading: false, uri, configured: Boolean(pair && pair.configured), copied: false };
    } catch (err) {
      console.warn('[SimpleMode] pairing load failed:', err.message);
      qrModal = { loading: false, uri: window.location.href, configured: false, copied: false };
    }
    render();
  }

  function finishOnboarding() {
    onboardStep = 0;
    render();
  }

  function startBreakTimer(minutes = 5) {
    breakTotalSec = Math.max(60, minutes * 60);
    breakUntilMs = Date.now() + breakTotalSec * 1000;
    if (typeof window.syncOrbState === 'function') window.syncOrbState();
    render();
  }

  function stopBreakTimer() {
    breakUntilMs = 0;
    breakTotalSec = 0;
    if (typeof window.syncOrbState === 'function') window.syncOrbState();
    render();
  }

  function syncCountdownTimer() {
    if (tickTimer) {
      clearInterval(tickTimer);
      tickTimer = null;
    }
    const sess = getActiveSessionInfo(lastDashboard);
    const onBreak = breakUntilMs > Date.now();
    if (mode === 'simple' && (sess || onBreak)) {
      tickTimer = setInterval(() => {
        if (mode !== 'simple') {
          clearInterval(tickTimer);
          tickTimer = null;
          return;
        }
        if (breakUntilMs > 0) {
          const left = Math.max(0, Math.ceil((breakUntilMs - Date.now()) / 1000));
          const timerEl = root.querySelector('#simpleBreakCountdown');
          const arcEl = root.querySelector('#simpleBreakArc');
          if (left <= 0) {
            breakUntilMs = 0;
            if (typeof window.syncOrbState === 'function') window.syncOrbState();
            playGentleChime();
            if (voiceOn) speakNotice('休息结束，随时可以开始下一轮专注。');
            render();
            return;
          }
          if (timerEl) timerEl.textContent = formatMMSS(left);
          if (arcEl && breakTotalSec > 0) {
            const pct = Math.min(1, (breakTotalSec - left) / breakTotalSec);
            arcEl.setAttribute('stroke-dashoffset', (440 * (1 - pct)).toFixed(1));
          }
          return;
        }
        const live = getActiveSessionInfo(lastDashboard);
        const timerEl = root.querySelector('#simpleCountdown');
        const arcEl = root.querySelector('#simpleFocusArc');
        if (!live || !timerEl) return;
        if (live.decisionTimerOnly && live.remainSec <= 0) {
          timerEl.textContent = '00:00';
          clearInterval(tickTimer);
          tickTimer = null;
          if (sess.remainSec > 0) {
            timerNotice = '倒计时已结束，不自动完成任务。';
            loadAndRender();
          }
          return;
        }
        // Autonomous auto-settle when countdown reaches 00:00 — single idempotent backend settle!
        if (live.remainSec <= 0 && autoSettlingQuestId !== (live.sessionId || live.questId)) {
          autoSettlingQuestId = live.sessionId || live.questId;
          const all = ((lastDashboard && lastDashboard.quests && lastDashboard.quests.main) || [])
            .concat((lastDashboard && lastDashboard.quests && lastDashboard.quests.daily) || []);
          const q = all.find((x) => x.id === live.questId) || { id: live.questId, title: live.title, rewardMin: 15 };
          apiJson('/api/growth/session/settle', {
            method: 'POST',
            body: JSON.stringify({ sessionId: live.sessionId, questId: live.questId }),
          })
            .then(async (settled) => {
              autoSettlingQuestId = null;
              recordCompletedRound(settled, q.title, live.sessionId);
              await loadAndRender();
            })
            .catch((err) => {
              console.warn('[SimpleMode] auto-settle failed:', err.message);
              autoSettlingQuestId = null;
            });
          return;
        }
        timerEl.textContent = formatMMSS(live.remainSec);
        if (arcEl) {
          arcEl.setAttribute('stroke-dashoffset', (440 * (1 - live.pct / 100)).toFixed(1));
        }
      }, 1000);
    }
  }

  function renderOnboarding(discovery, hasSpeechRec) {
    const chosen = getCurrentStrength();
    const stepDots = [1, 2, 3].map((n) => `<span class="simple-ob-dot ${onboardStep >= n ? 'on' : ''}"></span>`).join('');
    let bodyHtml = '';

    if (onboardStep === 1) {
      const tip = discovery.topDiscovered
        ? `根据近期记录，你在「${discovery.topDiscovered.name}」投入较多，已为你标出。`
        : '选一个你最容易投入、最想持续精进的方向，随时可以更换。';
      bodyHtml = `
        <h2 class="simple-hero-title">哪一类事情，最容易让你进入状态？</h2>
        <p class="simple-hero-tip">${escText(tip)}</p>
        <div class="simple-strength-grid">
          ${STRENGTH_CATALOG.map((s) => {
            const isAutoTop = discovery.topDiscovered && discovery.topDiscovered.id === s.id;
            return `
            <button type="button" class="simple-strength-tile ${chosen && chosen.id === s.id ? 'selected' : ''} ${isAutoTop ? 'recommended' : ''}" data-ob-strength="${s.id}">
              <div class="simple-strength-tile-head">
                ${renderStrengthIconSvg(s.id)}
                <div class="simple-strength-tile-meta">
                  <div class="simple-strength-tile-top">
                    <strong>${escText(s.name)}</strong>
                    ${isAutoTop ? '<span class="simple-auto-tag">★ 发现潜力</span>' : ''}
                  </div>
                  <span>${escText(s.tagline)}</span>
                </div>
              </div>
            </button>`;
          }).join('')}
        </div>`;
    } else if (onboardStep === 2) {
      const options = [
        { min: 15, title: '15 分钟 · 轻量起步', desc: '快速进入状态，适合短时练习与轻松启动' },
        { min: 25, title: '25 分钟 · 经典节奏', desc: '专注与休息平衡，适合绝大多数日常事项' },
        { min: 45, title: '45 分钟 · 深度投入', desc: '适合复杂创作、解题与深度学习' },
      ];
      bodyHtml = `
        <h2 class="simple-hero-title">选择你习惯的单轮专注时长</h2>
        <p class="simple-hero-tip">之后在主界面随时可以一键切换。</p>
        <div class="simple-ob-rhythm-list">
          ${options.map((o) => `
            <button type="button" class="simple-strength-tile ${selectedMinutes === o.min ? 'selected' : ''}" data-ob-dur="${o.min}">
              <strong>${escText(o.title)}</strong>
              <span>${escText(o.desc)}</span>
            </button>
          `).join('')}
        </div>`;
    } else {
      const ideas = chosen ? chosen.quickIdeas : ['专注阅读 15 分钟', '推进今天最重要的一件事'];
      bodyHtml = `
        <h2 class="simple-hero-title">定下今天的第一件小事</h2>
        <p class="simple-hero-tip">直接点选下方建议，或输入/说出你的目标即可开始。</p>
        <div class="simple-chip-row" style="justify-content:center;">
          ${ideas.map((idea) => `
            <button type="button" class="simple-idea-chip" data-ob-idea="${escText(idea)}">▶ ${escText(idea)}</button>
          `).join('')}
        </div>
        <div class="simple-input-row" style="width:min(460px, 100%);">
          <input type="text" id="simpleObInput" class="simple-input" placeholder="输入第一件事，回车开始…" maxlength="60" />
          ${hasSpeechRec ? `<button type="button" class="simple-btn-soft ${listening ? 'is-listening' : ''}" data-simple-act="ob-voice">${listening ? '正在听…' : '🎤 说话'}</button>` : ''}
          <button type="button" class="simple-btn-primary" data-simple-act="ob-finish">开始</button>
        </div>`;
    }

    return `
      <div class="simple-card simple-onboard-card">
        <div class="simple-ob-top">
          <div class="simple-ob-steps">${stepDots}<span class="simple-ob-label">第 ${onboardStep} / 3 步</span></div>
          <button type="button" class="simple-link-btn" data-simple-act="ob-skip">跳过引导</button>
        </div>
        <div class="simple-ob-body">${bodyHtml}</div>
      </div>`;
  }

  function renderArchiveOverlay(discovery) {
    if (!archiveModalOpen) return '';
    const maxScore = Math.max(1, ...STRENGTH_CATALOG.map((s) => discovery.scores[s.id] || 0));
    const highlights = Array.isArray(strengthProfile.highlights) ? strengthProfile.highlights.slice(0, 6) : [];
    const primary = selectArchiveStrength(discovery, getCurrentStrength(), strengthCorrections);
    archiveSelection = primary ? { primary, discovery } : null;
    if (!primary) return '<div class="simple-modal-backdrop"><div class="simple-modal-card" role="dialog">暂无可推荐的优势。可在优势假设中重新确认方向。<button type="button" data-simple-act="close-archive">关闭</button></div></div>';
    const pCount = strengthProfile.counts[primary.id] || 0;
    const frontierDirs = frontierState && frontierState.directions ? frontierState.directions : null;
    const pFrontier = resolveStrengthFrontier(primary, frontierDirs);
    const pChallenge = buildTranscendenceChallenge(primary, pCount, strengthProfile.highlights, (lastDashboard && lastDashboard.recentArtifacts) || [], frontierDirs);
    const pSub = (discovery.subNiches && discovery.subNiches[primary.id]) || '';
    const updatedDay = frontierState && frontierState.updatedAt ? String(frontierState.updatedAt).slice(0, 10) : '';
    return `
      <div class="simple-modal-backdrop" data-simple-act="close-archive">
        <div class="simple-modal-card simple-archive-card" role="dialog" aria-modal="true" aria-label="优势成长档案">
          <div class="simple-card-head">
            <div>
              <h3>优势成长档案 · ${escText(discovery.confidence || '初步发现')}</h3>
              <p class="simple-card-sub">30 天衰减加权 + 真实体感校准（已过滤例行应付）${pSub ? ` · 细分专长：${escText(pSub)}` : ''}</p>
            </div>
            <button type="button" class="simple-link-btn" data-simple-act="close-archive">关闭</button>
          </div>
          <div class="simple-frontier-box">
            <div class="simple-card-head">
              <span class="simple-challenge-tag">${escText(pFrontier.era)} · 时代前沿方向${updatedDay ? `（${escText(updatedDay)}）` : ''}</span>
              <button type="button" class="simple-link-btn" data-simple-act="refresh-frontier">${frontierRefreshing ? '更新中…' : '刷新前沿'}</button>
            </div>
            <strong>${escText(pFrontier.direction)}</strong>
            <p>${escText(pFrontier.why)}</p>
          </div>
          <div class="simple-archive-bars">
            ${STRENGTH_CATALOG.map((s) => {
              const sc = discovery.scores[s.id] || 0;
              const pct = sc > 0 ? Math.max(12, Math.round((sc / maxScore) * 100)) : 4;
              const isTop = primary && primary.id === s.id;
              return `
                <div class="simple-bar-row ${isTop ? 'is-top' : ''}">
                  <span class="simple-bar-label">${escText(s.name)}</span>
                  <div class="simple-bar-track"><div class="simple-bar-fill" style="width:${pct}%"></div></div>
                  <span class="simple-bar-val">${sc}</span>
                </div>`;
            }).join('')}
          </div>
          <div class="simple-challenge-box">
            <div class="simple-challenge-text">
              <span class="simple-challenge-tag">当前优势超越建议 · ${escText(primary.name)}（${escText(pChallenge.stageLabel)}）</span>
              <strong>${escText(pChallenge.goal)}</strong>
            </div>
            <button type="button" class="simple-btn-accent" data-simple-act="archive-challenge">立刻挑战</button>
          </div>
          <div class="simple-archive-highlights">
            <div class="simple-challenge-tag">近期高光突破记录</div>
            ${highlights.length ? highlights.map((h) => {
              const st = STRENGTH_CATALOG.find((x) => x.id === h.strengthId);
              return `<div class="simple-hl-item"><strong>${escText(h.tag)}</strong><span>${escText(h.title)}${st ? ` · ${escText(st.name)}` : ''}</span></div>`;
            }).join('') : '<div class="simple-empty">完成任意一项专注后，点一下突破标签，你的高光证据就会沉淀在这里。</div>'}
          </div>
          <div class="simple-hero-actions">
            <button type="button" class="simple-btn-soft" data-simple-act="export-archive-card">导出成长名片 PNG</button>
            <button type="button" class="simple-btn-primary" data-simple-act="close-archive">关闭</button>
          </div>
        </div>
      </div>`;
  }

  function renderQrOverlay() {
    if (!qrModal) return '';
    const svgMarkup = qrModal.loading
      ? '<div class="simple-empty">正在生成连接二维码…</div>'
      : `<div class="simple-qr-frame">${renderQrSvg(qrModal.uri, { pixelSize: 204, fg: '#18181b', bg: '#ffffff' })}</div>`;
    const note = qrModal.configured
      ? '用手机端扫码即可同步专注进度与自由时间，无需手动填写端口或密钥。'
      : '同一 Wi-Fi 下手机扫码可直接打开本页；若需跨网同步，可在专业版开启远程中继。';
    return `
      <div class="simple-modal-backdrop" data-simple-act="close-qr">
        <div class="simple-modal-card" role="dialog" aria-modal="true" aria-label="连接手机">
          <div class="simple-card-head">
            <div>
              <h3>连接手机</h3>
              <p class="simple-card-sub">${escText(note)}</p>
            </div>
            <button type="button" class="simple-link-btn" data-simple-act="close-qr">关闭</button>
          </div>
          ${svgMarkup}
          <div class="simple-hero-actions">
            <button type="button" class="simple-btn-soft" data-simple-act="copy-qr">${qrModal.copied ? '已复制连接码' : '复制连接码'}</button>
            <button type="button" class="simple-btn-primary" data-simple-act="close-qr">完成</button>
          </div>
        </div>
      </div>`;
  }

  function render() {
    if (mode !== 'simple') return;
    const dash = lastDashboard || {};
    const remainMin = dash.quota && dash.quota.remainMin != null ? Math.round(Number(dash.quota.remainMin)) : 0;
    const activeSess = getActiveSessionInfo(dash);
    const { tasks, resume: activeResumeNow, plan } = focusChoice(dash, projectsState.activeResume);
    const primaryTask = tasks[0] || null;
    const discovery = analyzeRealStrengths(dash, strengthProfile, Date.now(), { corrections: strengthCorrections });
    if (strengthProfile.primaryId && strengthCorrections[strengthProfile.primaryId]?.action === 'not_my_strength') {
      strengthProfile.primaryId = discovery.topDiscovered ? discovery.topDiscovered.id : '';
      saveStrengthProfile(strengthProfile);
    }
    if (!strengthProfile.primaryId && onboardStep === 0 && discovery.topDiscovered) {
      strengthProfile.primaryId = discovery.topDiscovered.id;
      saveStrengthProfile(strengthProfile);
    }
    const strength = getCurrentStrength();
    const curCount = strength ? (strengthProfile.counts[strength.id] || 0) : 0;
    const hypPack = buildStrengthHypotheses(dash, strengthProfile, { corrections: strengthCorrections,
      trials:[pilots.logic.currentTrial(),pilots.express.currentTrial()].filter(Boolean) });
    const autonomy = getAutonomyMode(curCount,hypPack.hypotheses[strength?.id]?.signals);
    const rawProactive = computeProactiveDecision(dash, lastProactive, strength, curCount, strengthProfile.highlights);
    const proactiveDecision = (dismissedProactiveKind && rawProactive.kind === dismissedProactiveKind)
      ? {
          kind: 'ready',
          badge: '✦ 此刻专注',
          reason: strength
            ? `已按你的节奏就绪，继续推进「${strength.name}」。`
            : '一次只做一件事，随时开始。',
          recommendedDuration: rawProactive.recommendedDuration,
          autopilotPct: rawProactive.autopilotPct,
        }
      : rawProactive;
    if (!userPickedDuration) {
      selectedMinutes = plan ? plan.durationMin : proactiveDecision.recommendedDuration;
    }
    const effectiveMinutes = selectedMinutes || proactiveDecision.recommendedDuration || 25;
    const hasSpeechRec = Boolean(window.SpeechRecognition || window.webkitSpeechRecognition);
    if (activeSess && autonomy.showMicroSteps && !activeFocusSteps.length) {
      prepareActiveFocusSteps(strength);
    }

    if (onboardStep > 0) {
      root.innerHTML = `
        <header class="simple-topbar">
          <div class="simple-brand">
            <span class="simple-brand-dot"></span>
            <strong>StudyGuard</strong>
            <button class="simple-link-btn" data-click="deskHome">返回工作台</button>
          </div>
          <div class="simple-topbar-actions">
            <button type="button" class="simple-icon-btn" data-simple-act="toggle-theme" title="切换明暗主题">☀/🌙</button>
            <button type="button" class="simple-icon-btn" data-simple-act="open-pro" title="切换至专业版">专业版</button>
          </div>
        </header>
        <main class="simple-main">
          ${renderOnboarding(discovery, hasSpeechRec)}
        </main>
        ${renderQrOverlay()}
      `;
      return;
    }

    let heroHtml = '';
    const onBreak = breakUntilMs > Date.now();
    const isImmersed = Boolean(onBreak || activeSess);
    if (onBreak) {
      const leftSec = Math.max(0, Math.ceil((breakUntilMs - Date.now()) / 1000));
      const bRatio = breakTotalSec > 0 ? Math.min(1, (breakTotalSec - leftSec) / breakTotalSec) : 0;
      const bDash = (440 * (1 - bRatio)).toFixed(1);
      heroHtml = `
        <div class="simple-hero is-break">
          <div class="simple-status-badge running">● 安心休息中</div>
          <h2 class="simple-hero-title">离开屏幕活动一下，恢复状态</h2>
          <div class="simple-ring-stage">
            <svg class="simple-ring-svg" viewBox="0 0 168 168" aria-hidden="true">
              <circle cx="84" cy="84" r="76" fill="none" stroke="var(--hairline-strong)" stroke-width="1" stroke-dasharray="2 6"/>
              <circle cx="84" cy="84" r="70" fill="none" stroke="var(--hairline-strong)" stroke-width="4"/>
              <circle id="simpleBreakArc" class="simple-ring-arc is-break" cx="84" cy="84" r="70" fill="none" stroke-width="4.5" stroke-linecap="round" stroke-dasharray="440" stroke-dashoffset="${bDash}"/>
            </svg>
            <div class="simple-ring-center">
              <div class="simple-countdown" id="simpleBreakCountdown">${formatMMSS(leftSec)}</div>
              <span class="simple-ring-sub">休息倒计时</span>
            </div>
          </div>
          <div class="simple-hero-actions">
            <button type="button" class="simple-btn-primary" data-simple-act="stop-break">结束休息，回到专注</button>
          </div>
        </div>`;
    } else if (activeSess) {
      const fDash = (440 * (1 - activeSess.pct / 100)).toFixed(1);
      heroHtml = `
        <div class="simple-hero is-running">
          <div class="simple-status-badge running">${activeSess.decisionTimerOnly
            ? (activeSess.remainSec > 0 ? '● 仅计时，不自动完成任务' : '计时已到点，等待刷新')
            : dash.activeSession.automatic ? '● 已根据有效学习自动开始' : '● 专注进行中'}</div>
          <h2 class="simple-hero-title">${escText(activeSess.title)}</h2>
          <div class="simple-ring-stage">
            <svg class="simple-ring-svg" viewBox="0 0 168 168" aria-hidden="true">
              <circle cx="84" cy="84" r="76" fill="none" stroke="var(--hairline-strong)" stroke-width="1" stroke-dasharray="2 6"/>
              <circle cx="84" cy="84" r="70" fill="none" stroke="var(--hairline-strong)" stroke-width="4"/>
              <circle id="simpleFocusArc" class="simple-ring-arc" cx="84" cy="84" r="70" fill="none" stroke-width="4.5" stroke-linecap="round" stroke-dasharray="440" stroke-dashoffset="${fDash}"/>
            </svg>
            <div class="simple-ring-center">
              <div class="simple-countdown" id="simpleCountdown">${formatMMSS(activeSess.remainSec)}</div>
              <span class="simple-ring-sub">沉浸专注</span>
            </div>
          </div>
          ${!activeSess.decisionTimerOnly && autonomy.showMicroSteps && activeFocusSteps.length ? `
            <div class="simple-micro-box simple-focus-steps">
              ${activeFocusSteps.map((st, idx) => `
                <button type="button" class="simple-micro-step ${st.done ? 'done' : ''}" data-focus-step="${idx}">
                  <span class="simple-micro-num">${st.done ? '✓' : (idx + 1)}</span>
                  <span>${escText(st.text)}</span>
                </button>
              `).join('')}
            </div>` : ''}
          <div class="simple-hero-actions">
            ${activeSess.decisionTimerOnly ? '<button type="button" class="simple-btn-soft" data-simple-act="stop-timer">停止计时</button>' : `
              <button type="button" class="simple-btn-primary" data-simple-act="finish-active">✓ 完成本轮</button>
              <button type="button" class="simple-btn-soft" data-simple-act="stop-active">暂停</button>`}
          </div>
        </div>`;
    } else if (justFinishedRound) {
      const roundPlan = postRoundPlan(justFinishedRound, Boolean(dueReview(dash, dismissedReview)));
      heroHtml = `
        <div class="simple-hero is-break">
          <div class="simple-status-badge running">✓ 本轮已结算 · ${justFinishedRound.rewardMin > 0 ? `自由时间 +${justFinishedRound.rewardMin} 分钟` : "未增加自由时间"}</div>
          <h2 class="simple-hero-title">已完成「${escText(justFinishedRound.title)}」</h2>
          <p class="simple-hero-tip">${escText(roundPlan.tip)}</p>
          <div class="simple-hero-actions">
            <button type="button" class="simple-btn-primary" data-simple-act="${roundPlan.primaryAct}">${escText(roundPlan.primaryLabel)}</button>
            <button type="button" class="simple-btn-soft" data-simple-act="${roundPlan.secondaryAct}">${escText(roundPlan.secondaryLabel)}</button>
          </div>
        </div>`;
    } else {
      const mobileFocusNow = activeMobileFocusInfo(dash);
      const blockerText = activeResumeNow && activeResumeNow.currentBlocker ? String(activeResumeNow.currentBlocker).trim() : '';
      const autoGoal = strength
        ? buildTranscendenceChallenge(strength, curCount, strengthProfile.highlights).goal
        : '选一件重要的事，开始专注';
      const isBreakCue = proactiveDecision.kind === 'suggest-break';
      const heroBadge = isBreakCue || proactiveDecision.kind === 'autopilot-live'
        ? proactiveDecision.badge
        : `✦ ${(companionBrief && companionBrief.greeting) || '5.0 成长伙伴'}${activeResumeNow ? ` · 项目 ${activeResumeNow.milestoneProgress}` : ''}`;
      const heroTitle = isBreakCue
        ? '先休息 5 分钟，让精力回满'
        : ((activeResumeNow && activeResumeNow.nextConcreteStep)
          || (primaryTask && primaryTask.title)
          || (companionBrief && companionBrief.nextBestStep && companionBrief.nextBestStep.title)
          || autoGoal);
      const heroTip = isBreakCue
        ? proactiveDecision.reason
        : plan ? [
          {url:'当前页面与任务链接一致',title:'当前页面标题匹配这条主线',only:'当前只有一条待办主线'}[plan.basis],
          userPickedDuration ? '沿用你选的时长' : '按任务用时和当前状态安排 ' + effectiveMinutes + ' 分钟',
        ].filter(Boolean).join(' · ')
        : ((companionBrief && companionBrief.opening)
          ? `${companionBrief.opening}${companionBrief.memoryHint ? ` · ${companionBrief.memoryHint}` : ''}`
          : `已为你匹配 ${effectiveMinutes} 分钟专注节奏，一次只推进一件有真实产出的事。`);
      const primaryAct = isBreakCue ? 'start-break-5' : 'start-hero';
      const primaryLabel = isBreakCue
        ? '🌿 立刻休息 5 分钟'
        : (primaryTask || activeResumeNow ? `▶ 开始专注 ${effectiveMinutes} 分钟` : `▶ 开始优势练习 ${effectiveMinutes} 分钟`);
      const canDismissCue = isBreakCue || proactiveDecision.kind === 'resume';
      const autoBarHtml = proactiveDecision.autopilotPct > 0 ? `
        <div class="simple-autopilot-bar" title="后台无感专注正在自动累计，满 100% 将自动入账">
          <div class="simple-autopilot-fill" style="width:${proactiveDecision.autopilotPct}%"></div>
        </div>` : '';
      heroHtml = `
        <div class="simple-hero ${isBreakCue ? 'is-break' : ''}">
          <div class="simple-badge-row">
            <div class="simple-status-badge ${proactiveDecision.kind === 'autopilot-live' || isBreakCue ? 'running' : ''}">${escText(heroBadge)}</div>
            ${canDismissCue ? `<button type="button" class="simple-link-btn" data-dismiss-cue="${proactiveDecision.kind}">暂不需要</button>` : ''}
          </div>
          <h2 class="simple-hero-title">${escText(heroTitle)}</h2>
          <p class="simple-hero-tip">${escText(heroTip)}</p>
          ${!isBreakCue && dash.guidance?.advice ? `<p class="simple-card-sub">${escText(dash.guidance.advice)}</p>` : ''}
          ${dash.guidance?.alerts?.length ? `<details class="simple-card-sub"><summary>采集提示 · ${dash.guidance.alerts.length} 项</summary>${dash.guidance.alerts.map(escText).join('<br>')}</details>` : ''}
          ${mobileFocusNow ? `<p class="simple-card-sub" data-mobile-focus-banner>📱 手机正在随身专注「${escText(mobileFocusNow.title)}」（约剩 ${mobileFocusNow.remainMin} 分钟）· 桌面已自动礼让</p>` : ''}
          ${blockerText ? `<p class="simple-card-sub" data-blocker-banner>⚠ 待解卡点：${escText(blockerText)} <button type="button" class="simple-link-btn" data-simple-act="clear-blocker" data-project-id="${escText(activeResumeNow.projectId || '')}">✓ 卡点已解决</button></p>` : ''}
          ${autoBarHtml}
          <div class="simple-duration-row" role="group" aria-label="选择专注时长">
            <button type="button" class="simple-dur-pill ${!userPickedDuration ? 'active' : ''}" data-simple-dur="auto" aria-pressed="${!userPickedDuration}">自动</button>
            ${[15, 25, 45].map((m) => `
              <button type="button" class="simple-dur-pill ${userPickedDuration && effectiveMinutes === m ? 'active' : ''}" data-simple-dur="${m}" aria-pressed="${userPickedDuration && effectiveMinutes === m}">${m} 分钟</button>
            `).join('')}
          </div>
          <div class="simple-hero-actions">
            <button type="button" class="simple-btn-primary" data-simple-act="${primaryAct}">${escText(primaryLabel)}</button>
            ${(primaryTask || activeResumeNow?.nextConcreteStep) && !isBreakCue ? '<button type="button" class="simple-btn-soft" data-simple-act="done-hero">✓ 标记已完成</button>' : ''}
          </div>
        </div>`;
    }

    let strengthHtml = '';
    if (!strength || pickingStrength) {
      const autoTip = discovery.topDiscovered
        ? `从近期记录中发现你在「${discovery.topDiscovered.name}」投入较多，可先用作品验证。`
        : '选一个你最容易投入的方向，系统会循序渐进引导你把优势发挥到极致。';
      strengthHtml = `
        <div class="simple-card simple-strength-card">
          <div class="simple-card-head">
            <div>
              <h3>✨ 发掘你的优势</h3>
              <p class="simple-card-sub">${escText(autoTip)}</p>
            </div>
            ${strength ? '<button type="button" class="simple-link-btn" data-simple-act="cancel-pick">返回</button>' : ''}
          </div>
          <div class="simple-strength-grid">
            ${STRENGTH_CATALOG.map((s) => {
              const isAutoTop = discovery.topDiscovered && discovery.topDiscovered.id === s.id;
              return `
              <button type="button" class="simple-strength-tile ${strength && strength.id === s.id ? 'selected' : ''} ${isAutoTop ? 'recommended' : ''}" data-simple-strength="${s.id}">
                <div class="simple-strength-tile-head">
                  ${renderStrengthIconSvg(s.id)}
                  <div class="simple-strength-tile-meta">
                    <div class="simple-strength-tile-top">
                      <strong>${escText(s.name)}</strong>
                      ${isAutoTop ? '<span class="simple-auto-tag">★ 发现潜力</span>' : ''}
                    </div>
                    <span>${escText(s.tagline)}</span>
                  </div>
                </div>
              </button>`;
            }).join('')}
          </div>
        </div>`;
    } else {
      const count = strengthProfile.counts[strength.id] || 0;
      const stageIdx = getStrengthStageIndex(count);
      const frontierDirs = frontierState && frontierState.directions ? frontierState.directions : null;
      const activeFrontier = resolveStrengthFrontier(strength, frontierDirs);
      const challenge = buildTranscendenceChallenge(strength, count, strengthProfile.highlights, (dash && dash.recentArtifacts) || [], frontierDirs);
      lastRenderedChallenge = { strengthId: strength.id, challenge };
      const activeSubNiche = (discovery.subNiches && discovery.subNiches[strength.id]) || '';
      const hiddenSpark = discovery.topDiscovered && discovery.topDiscovered.id !== strength.id
        ? discovery.topDiscovered
        : (discovery.secondDiscovered && discovery.secondDiscovered.id !== strength.id ? discovery.secondDiscovered : null);
      strengthHtml = `
        <div class="simple-card simple-strength-card">
          <div class="simple-card-head">
            <div class="simple-strength-active-head">
              ${renderStrengthIconSvg(strength.id, true)}
              <div>
                <h3>当前探索方向：${escText(strength.name)} <span class="simple-mode-pill">${escText(autonomy.label)}</span>${challenge.isBeyond ? ' <span class="simple-auto-tag">★ 突破边界</span>' : ''}</h3>
                <p class="simple-card-sub">已累计专注 ${count} 轮 · 「${escText(challenge.stageLabel)}」阶段${activeSubNiche ? ` · 细分方向：${escText(activeSubNiche)}` : ''}</p>
              </div>
            </div>
            <div class="simple-head-links">
              <button type="button" class="simple-link-btn" data-simple-act="open-archive">优势档案</button>
              <button type="button" class="simple-link-btn" data-simple-act="repick-strength">切换方向</button>
            </div>
          </div>
          <div class="simple-frontier-line">
            <span>${escText(activeFrontier.era)}前沿：</span>
            <strong>${escText(activeFrontier.direction)}</strong>
          </div>
          <div class="simple-ladder">
            ${strength.ladder.map((lv, idx) => `
              <div class="simple-ladder-step ${idx <= stageIdx ? 'reached' : ''} ${idx === stageIdx ? 'current' : ''}">
                <span class="simple-ladder-dot"></span>
                <span>${escText(lv.stage)}</span>
              </div>
            `).join('')}
          </div>
          ${autonomy.allowSelfAuthored ? `
            <div class="simple-challenge-box is-autonomous">
              <div class="simple-challenge-text">
                <span class="simple-challenge-tag">自主超越 · 由你立下本轮突破命题</span>
                <div class="simple-input-row" style="margin-top:6px;">
                  <input type="text" id="simpleSelfPropInput" class="simple-input" placeholder="${escText(challenge.goal)}" maxlength="80" />
                  <button type="button" class="simple-btn-accent" data-simple-act="start-self-prop">立题开练</button>
                </div>
              </div>
            </div>` : `
            <div class="simple-challenge-box">
              <div class="simple-challenge-text">
                <span class="simple-challenge-tag">下一阶段进阶练习</span>
                <strong>${escText(challenge.goal)}</strong>
              </div>
              <button type="button" class="simple-btn-accent" data-simple-act="accept-challenge">开始练习</button>
            </div>`}
          ${hiddenSpark ? `<div class="simple-hidden-spark">补充发现：近期记录显示你在「${escText(hiddenSpark.name)}」同样具备潜力，可随时切换探索。</div>` : ''}
        </div>`;
    }

    const undoHtml = lastUndo ? `
      <div class="simple-undo-wrap" role="status">
        <div class="simple-undo-bar">
          <span>${escText(lastUndo.message)}</span>
          ${lastUndo.artifactId ? '<button type="button" class="simple-undo-btn" data-simple-act="undo-last">撤销</button>' : ''}
        </div>
        ${!lastUndo.tagged ? `
          <div class="simple-hl-prompt">
            <span>这次真实体感（帮系统更准发掘特长）：</span>
            ${['忘我投入', '突破进步', '例行应付'].map((tag) => `
              <button type="button" class="simple-hl-chip" data-hl-tag="${tag}">+ ${tag}</button>
            `).join('')}
          </div>` : '<div class="simple-hl-prompt"><span>✓ 已实时校准特长画像并收入「优势成长档案」</span></div>'}
      </div>` : '';

    const quickChips = strength
      ? strength.quickIdeas
      : ['专注阅读 15 分钟', '完成今天最关键的一件事', '专注运动 15 分钟'];

    const decision = !isImmersed && activeTab === 'today' && !restDayActive && proactiveDecision.kind !== 'suggest-break'
      ? resolveStepPreview(dash, projectsState.activeResume) : null;
    // No visible matching row means there is nowhere safe to navigate.
    const visible = decision && tasks.includes(decision.task) ? decision : null;
    const queued = queue?.items.find(i => i.previewId === visible?.id);
    const preview = visible && !skippedSteps.has(visible.id) && queueAllowsStep(queue, dash.decisionShadow, queued?.revision) ? visible : null;
    const queueHtml = !isImmersed && activeTab === 'today' ? queueView(visible) : '';
    const previewHtml = preview && preview.id !== openStep ? `
      <aside class="simple-card" data-shadow-preview="${preview.id}" aria-label="下一步预览">
        <strong>下一步：${escText(preview.step)}</strong>
        <p class="simple-card-sub">${preview.reason}只定位到清单，不启动计时。</p>
        <div class="simple-chip-row">
          <button type="button" class="simple-btn-soft" data-shadow-choice="open">去下一步</button>
          ${queued ? '' : '<button type="button" class="simple-btn-soft" data-queue-action="save">保存为待行动</button>'}
          <button type="button" class="simple-link-btn" data-shadow-choice="skip">这次跳过</button>
        </div>
      </aside>` : '';
    const tasksHtml = `
      <div class="simple-card">
        <div class="simple-card-head">
          <div>
            <h3>今日清单</h3>
            <p class="simple-card-sub">输入「主线」或「每天」添加任务，用「开始专注」直接计时。</p>
          </div>
          <button type="button" class="simple-link-btn" data-simple-act="reopen-ob">重新引导</button>
        </div>
        <div class="simple-task-list">
          ${tasks.length ? tasks.map((q) => `
            <div class="simple-task-item">
              <button type="button" class="simple-check-btn" data-simple-done="${escText(q.id)}" aria-label="完成：${escText(q.title)}">✓</button>
              <div class="simple-task-body"${preview?.task === q ? ' data-shadow-target tabindex="-1"' : ''}>
                <strong>${escText(q.title)}</strong>
                ${preview?.task === q ? `<div data-shadow-step ${openStep === preview.id ? '' : 'hidden'}>接着做：${escText(preview.step)}</div>` : ''}
                ${preview?.task === q && openStep === preview.id ? navigationReceipt(preview.id) : ''}
                <span>核验后按实际额度结算 · 基础 ${Number(q.rewardMin)} 分钟</span>
              </div>
              <button type="button" class="simple-task-go" data-simple-go="${escText(q.id)}">专注</button>
            </div>
          `).join('') : '<div class="simple-empty">今日安排已全部完成。可以放心休息，或接受上方的进阶练习。</div>'}
        </div>
        <div class="simple-quick-add">
          <div class="simple-chip-row">
            ${quickChips.map((idea) => `
              <button type="button" class="simple-idea-chip" data-simple-idea="${escText(idea)}">+ ${escText(idea)}</button>
            `).join('')}
          </div>
          <div class="simple-input-row">
            <input type="text" id="simpleNewTaskInput" class="simple-input" aria-label="添加日常、主线或立即开始专注" placeholder="例如：开始专注 整理错题 20分钟" maxlength="60" />
            ${hasSpeechRec ? `<button type="button" class="simple-btn-soft ${listening ? 'is-listening' : ''}" data-simple-act="voice-add">${listening ? '正在听…' : '🎤 说话'}</button>` : ''}
            <button type="button" class="simple-btn-soft" data-simple-act="add-task">添加</button>
          </div>
        </div>
      </div>`;

    const navTabsHtml = isImmersed ? '' : `
      <nav class="simple-nav-tabs" aria-label="极简主导航">
        ${SIMPLE_NAV_TABS.map((t) => `
          <button type="button" class="simple-nav-tab ${activeTab === t.id ? 'active' : ''}" data-simple-tab="${t.id}">${t.label}</button>
        `).join('')}
      </nav>`;

    const qCounts = (qualitySummary && qualitySummary.counts) || { input_only: 0, output: 0, mastery: 0, transfer: 0 };
    const realCount = (qCounts.output || 0) + (qCounts.mastery || 0) + (qCounts.transfer || 0);
    const autoStageLabel = (autonomyState && autonomyState.stage && autonomyState.stage.label) || autonomy.label;

    const twinEnergy = twinState && twinState.energyState;
    const twinCap = twinState && twinState.capabilityState;
    const reminder = !isImmersed && !restDayActive && twinState?.behaviorState?.reminderFeedback;
    const dueDelayed = (twinCap && Array.isArray(twinCap.pendingDelayedChecks) ? twinCap.pendingDelayedChecks : []).slice(0, 2);
    const coachAction = projectCoachState && projectCoachState.nextCoachAction;
    const todayCockpitHtml = (twinEnergy || twinCap) ? `
      <div class="simple-card">
        <div class="simple-card-head">
          <div>
            <h3>个人成长驾驶舱</h3>
            <p class="simple-card-sub">${escText((twinEnergy && twinEnergy.evidence && twinEnergy.evidence[0]) || '基于近期真实产出与行为节律')}</p>
          </div>
        </div>
        <div class="simple-metric-grid">
          <div class="simple-metric-cell"><strong>${twinEnergy ? `${twinEnergy.score}%` : '--'}</strong><span>今日精力</span></div>
          <div class="simple-metric-cell"><strong>${twinCap ? twinCap.independentCount : realCount}</strong><span>独立能力</span></div>
          <div class="simple-metric-cell"><strong>${twinCap ? twinCap.crossSceneCount : 0}</strong><span>跨场景验证</span></div>
          <div class="simple-metric-cell"><strong>${twinCap ? twinCap.dueCheckCount : '—'}</strong><span>到期复测</span></div>
        </div>
        ${reminder ? `<div style="margin-top:12px">
          <strong>${escText(new Date(reminder.dispatchedAtMs).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit'}))}「${escText(reminder.actionName)}」提醒后，你做了什么？</strong>
          <p class="simple-card-sub">可选反馈，用于调整提醒，不计入学习时长。</p>
          <div style="display:flex;gap:6px;flex-wrap:wrap">
            ${[['继续学习','continued_study'],['按计划休息','planned_rest'],['只完成产出','output_only'],['拒绝提醒','declined_reminder']].map(([label,value]) =>
              `<button type="button" class="simple-btn-soft" data-reminder-id="${escText(reminder.id)}" data-response="${value}">${label}</button>`).join('')}
          </div>
        </div>` : ''}
        ${coachAction ? `
          <div style="margin-top:10px;padding-top:10px;border-top:1px solid var(--hairline);display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:12px;">
            <div><strong>项目教练建议：</strong>${escText(coachAction.title)}<div class="simple-card-sub" style="margin:2px 0 0;">${escText(coachAction.reason)}</div></div>
            <button type="button" class="simple-btn-soft" data-simple-act="start-coach">▶ 立即推进</button>
          </div>` : ''}
        ${dueDelayed.length ? `
          <div style="margin-top:10px;display:flex;flex-direction:column;gap:6px;">
            <p class="simple-card-sub">收起资料和 AI 提示，独立复述或重做后再记录。未通过可以重试。</p>
            ${dueDelayed.map((d) => `
              <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:12px;">
                <span>第 ${d.intervalDay} 天${d.retry ? '重试' : '复测'}：<strong>${escText(d.title)}</strong></span>
                <button type="button" class="simple-btn-soft" data-delayed-pass="${escText(d.artifactId)}" data-delayed-day="${d.intervalDay}">✓ 独立通过</button>
                <button type="button" class="simple-btn-soft" data-delayed-fail="${escText(d.artifactId)}" data-delayed-day="${d.intervalDay}">未通过</button>
              </div>
            `).join('')}
          </div>` : ''}
      </div>` : '';

    const todayFooterHtml = `
      ${todayCockpitHtml}
      <div class="simple-footer-summary">
        近 30 天真实产出/掌握/迁移 <strong>${realCount}</strong> 项 · 当前自主阶段：<strong>${escText(autoStageLabel)}</strong>
        · <button type="button" class="simple-link-btn" data-simple-act="toggle-rest-day">${restDayActive ? '已开启今日静默休息（点击取消）' : '今天想休息'}</button>
        ${dash.autopilot ? `· <button type="button" class="simple-link-btn" data-simple-act="toggle-autopilot" aria-pressed="${dash.autopilot.enabled}">${dash.autopilot.enabled ? '关闭自动托管' : dash.profile?.rules?.autopilotResumeAt ? '恢复自动托管' : '开启自动托管'}</button>` : ''}
      </div>`;

    const evalCausal = evalSummary && evalSummary.causalLift && evalSummary.causalLift.overall;
    const fsrsShadow = twinState && twinState.fsrsShadow;
    const evalCardHtml = evalSummary ? `
      <div class="simple-card">
        <div class="simple-card-head">
          <div>
            <h3>建议分组对照与复习评估</h3>
            ${evalSummary.recommendations?.matched ? `<p class="simple-card-sub">近 ${evalSummary.days} 天按建议去重 · 展示 ${evalSummary.recommendations.matched.shown} · 采纳 ${evalSummary.recommendations.matched.started} · 采纳后完成 ${evalSummary.recommendations.matched.finished}</p>` : ''}
            <p class="simple-card-sub">${assignmentComparisonText(evalCausal)} · ${escText((fsrsShadow && fsrsShadow.verdict) || '实验性遗忘曲线 Shadow 采样中')}</p>
          </div>
        </div>
        <div class="simple-metric-grid">
          <div class="simple-metric-cell"><strong>${weightedLiftText(evalCausal)}</strong><span>随机分组加权差值</span></div>
          <div class="simple-metric-cell"><strong>${fsrsShadow ? fsrsShadow.sampleCount : 0}</strong><span>FSRS 样本</span></div>
          <div class="simple-metric-cell"><strong>${evalSummary.safety ? `${Math.round(evalSummary.safety.revokeRate * 100)}%` : '0%'}</strong><span>撤销率</span></div>
          <div class="simple-metric-cell"><strong>${evalSummary.inference && evalSummary.inference.count > 0 ? `${evalSummary.inference.avgMs}ms` : '暂无数据'}</strong><span>平均推理</span></div>
        </div>
      </div>` : '';

    const wr = companionBrief && companionBrief.weeklyReview;
    const weeklyReviewHtml = wr ? `
      <div class="simple-card">
        <div class="simple-card-head">
          <div>
            <h3>5.0 伙伴周报（近 7 天真实成长）</h3>
            <p class="simple-card-sub">完成 ${wr.artifactCount} 项记录 · 真实产出 ${wr.shippedCount} 项 · 现实反馈 ${wr.realFeedbackWins} 项</p>
          </div>
        </div>
        ${wr.shippedTitles && wr.shippedTitles.length ? `
          <div style="margin-bottom:8px;">
            ${wr.shippedTitles.map((t) => `<span class="simple-tag-pill">${escText(t)}</span>`).join('')}
          </div>` : ''}
        <p class="simple-card-sub" style="margin:0;"><strong>下周建议：</strong>${escText(wr.nextWeekAdvice)}</p>
      </div>` : '';

    const localLabCard = '<section class="simple-card" data-local-growth-card><h3>本机成长试验</h3><p class="simple-card-sub">选一个想试的方向，再换情境复测。不用 AI、账号或工牌，不计奖励。</p><button class="simple-btn-soft" type="button" data-shared-tasks>只管待办</button> <button class="simple-btn-soft" type="button" data-local-growth>试一个方向 / 继续上次</button> <button class="simple-link-btn" type="button" data-local-pairs>两周自愿对照试点</button></section>';
    const growthTabHtml = `
      ${localLabCard}
      ${weeklyReviewHtml}
      ${evalCardHtml}
      <div class="simple-card">
        <div class="simple-card-head">
          <div>
            <h3>四层真实成长评价（近 30 天）</h3>
            <p class="simple-card-sub">真实成长转化率 ${qualitySummary ? qualitySummary.realGrowthRatePct : 0}% · 综合均分 ${qualitySummary ? qualitySummary.avgScore : 0}</p>
          </div>
        </div>
        <div class="simple-metric-grid">
          <div class="simple-metric-cell"><strong>${qCounts.input_only || 0}</strong><span>仅投入</span></div>
          <div class="simple-metric-cell"><strong>${qCounts.output || 0}</strong><span>有产出</span></div>
          <div class="simple-metric-cell"><strong>${qCounts.mastery || 0}</strong><span>已掌握</span></div>
          <div class="simple-metric-cell"><strong>${qCounts.transfer || 0}</strong><span>已迁移</span></div>
        </div>
      </div>
      <div class="simple-card">
        <div class="simple-card-head">
          <div>
            <h3>自主成长阶段：${escText(autoStageLabel)}</h3>
            <p class="simple-card-sub">系统角色：${escText((autonomyState && autonomyState.stage && autonomyState.stage.role) || '引导者')} · 越自主，系统越安静</p>
          </div>
        </div>
        <div class="simple-metric-grid">
          <div class="simple-metric-cell"><strong>${Math.round(((autonomyState && autonomyState.metrics && autonomyState.metrics.selfInitiatedRate) || 0) * 100)}%</strong><span>自主启动</span></div>
          <div class="simple-metric-cell"><strong>${Math.round(((autonomyState && autonomyState.metrics && autonomyState.metrics.unforcedCompletionRate) || 0) * 100)}%</strong><span>无强制完成</span></div>
          <div class="simple-metric-cell"><strong>${Math.round(((autonomyState && autonomyState.metrics && autonomyState.metrics.interventionDeclineRate) || 0) * 100)}%</strong><span>提醒拒绝率</span></div>
          <div class="simple-metric-cell"><strong>${Math.round(((autonomyState && autonomyState.metrics && autonomyState.metrics.postFadeStability) || 0) * 100)}%</strong><span>降干预稳态</span></div>
        </div>
      </div>
      <div class="simple-card">
        <div class="simple-card-head">
          <div>
            <h3>现实世界项目制成长</h3>
            <p class="simple-card-sub">用跨周/跨月项目串联每日专注与可展示作品</p>
          </div>
        </div>
        ${(projectsState.projects || []).length ? (projectsState.projects || []).filter((p, index) => index < 4 || p.id === pilotProjectId || p.logicTrialRef || (p.status==='active' && p.directionId===directionExperimentId)).map((p) => {
          const activeMs = (p.milestones || []).find((m) => m.status === 'active');
          const doneMs = (p.milestones || []).filter((m) => m.status === 'done').length;
          return `
            <div class="simple-list-row" ${p.id === pilotProjectId ? 'data-logic-project' : ''}>
              <div>
                <strong>${escText(p.title)}</strong>
                ${p.logicTrialRef ? `<span class="simple-tag-pill is-muted">来自${String(p.logicTrialRef).startsWith('express-guide:') ? '表达' : '逻辑'}小试 · ${escText(({ active: '进行中', paused: '已暂停', shipped: '已交付', archived: '已归档' })[p.status] || '')}</span>` : ''}
                <span class="simple-tag-pill is-muted">${doneMs}/${(p.milestones || []).length}</span>
                ${experimentAdvice(p,dash.recentArtifacts)}
                <div class="simple-card-sub">${escText((p.contextCheckpoint && p.contextCheckpoint.nextConcreteStep) || (activeMs ? activeMs.title : '已完成全部里程碑'))}</div>
              </div>
              ${p.logicTrialRef ? `<button type="button" class="simple-btn-soft" data-review-project="${escText(p.id)}">作品自检</button>` : ''}
              <button type="button" class="simple-link-btn" data-export-project="${escText(p.id)}">导出作品集</button>
              ${activeMs ? `<button type="button" class="simple-btn-soft" data-proj-ms-pid="${escText(p.id)}" data-proj-ms-mid="${escText(activeMs.id)}">完成当前阶段</button>` : '<span class="simple-tag-pill">已交付</span>'}
            </div>`;
        }).join('') : '<p class="simple-card-sub">还没有长期项目，先立一个你想真正做出来的现实项目吧。</p>'}
        <div class="simple-input-row" style="margin-top:10px;">
          <input type="text" id="simpleNewProjectInput" class="simple-input" placeholder="新建现实项目（如：独立发布一个小工具）…" maxlength="80" />
          <button type="button" class="simple-btn-soft" data-simple-act="add-project">立项</button>
        </div>
      </div>`;


    const hypCardsHtml = Object.values(hypPack.hypotheses || {})
      .sort((a, b) => b.score - a.score)
      .slice(0, 4)
      .map((h) => `
        <div class="simple-list-row">
          <div>
            <strong>${escText(h.name)}</strong>
            <span class="simple-tag-pill ${h.status === 'rejected_by_user' ? 'is-muted' : ''}">${h.status === 'rejected_by_user' ? '已忽略' : '待验证'}</span>
            <div class="simple-card-sub">${escText(signalLine(h.signals))}${h.subNiche ? ` · ${escText(h.subNiche)}` : ''}</div>
          </div>
          <div style="display:flex;gap:6px;">
            <button type="button" class="simple-link-btn" data-corr-id="${escText(h.id)}" data-corr-act="confirm">确认</button>
            <button type="button" class="simple-link-btn" data-corr-id="${escText(h.id)}" data-corr-act="not_my_strength">非优势</button>
          </div>
        </div>`).join('');

    let pausedDirections={};
    try { pausedDirections=directionPauses(localStorage); } catch { /* no storage support */ }
    const pausedHtml=Object.entries(pausedDirections).map(([id,end])=>
      '<p>「'+escText(STRENGTH_CATALOG.find(s=>s.id===id)?.name)+'」的自动草案暂缓至 '+
      escText(new Date(end).toLocaleString())+'。 <button type="button" class="simple-link-btn" data-draft-action="unpause" data-direction-id="'+
      escText(id)+'">撤销暂缓</button></p>').join('');
    shownDraft = activeTab==='explore' && draftReady && !draftHidden && !onboardStep && !isImmersed &&
      !restDayActive && !dismissedProactiveKind && rawProactive.kind!=='suggest-break' && !queue?.items?.length
      ? explorationDraft(hypPack,dash,projectsState,strength?.id,pausedDirections) : null;
    const experimentsHtml = (companionBrief && Array.isArray(companionBrief.directionExperiments) && companionBrief.directionExperiments.length) ? `
      <div class="simple-card">
        <div class="simple-card-head">
          <div>
            <h3>7 天方向验证实验（5.0 方向罗盘）</h3>
            <p class="simple-card-sub">把猜测变成现实小实验，一键立项为跨天项目 + 首轮专注</p>
          </div>
        </div>
        ${companionBrief.directionExperiments.map((ex, idx) => `
          <div class="simple-list-row">
            <div>
              <span class="simple-tag-pill ${ex.kind === 'explore' ? 'is-muted' : ''}">${ex.kind === 'explore' ? '陌生探索' : '优势深化'}</span>
              <strong>${escText(ex.title)}</strong>
              <div class="simple-card-sub">${escText(ex.why)}</div>
            </div>
            <button type="button" class="simple-btn-soft" data-launch-exp="${idx}">立项验证</button>
          </div>`).join('')}
      </div>` : '';

    const fq = companionBrief && companionBrief.fiveQuestions;
    const fiveQuestionsHtml = fq ? `
      <div class="simple-card">
        <div class="simple-card-head">
          <div>
            <h3>真正懂你 · 五个自我认知问题</h3>
            <p class="simple-card-sub">基于你的真实行为、心流标签与成果证据持续演化</p>
          </div>
        </div>
        <div class="simple-list-row"><div><span class="simple-tag-pill">最投入</span>${escText(fq.enjoyMost.statement)}</div></div>
        <div class="simple-list-row"><div><span class="simple-tag-pill">进步最快</span>${escText(fq.fastestGrowth.statement)}</div></div>
        <div class="simple-list-row"><div><span class="simple-tag-pill is-muted">例行应付</span>${escText(fq.likelyDuty.statement)}</div></div>
        <div class="simple-list-row"><div><span class="simple-tag-pill">复合潜力</span>${escText(fq.comboPotential.statement)}</div></div>
        <div class="simple-list-row"><div><span class="simple-tag-pill">下一步探索</span>${escText(fq.nextWorthExploring.statement)}</div></div>
      </div>` : '';

    const discoverFormHtml = `
      <div class="simple-card">
        <div class="simple-card-head">
          <div>
            <h3>还不知道方向？3 问生成专属 7 天实验</h3>
            <p class="simple-card-sub">回答会存入你确认的长期记忆，随时可修改或遗忘</p>
          </div>
        </div>
        <div style="display:flex;flex-direction:column;gap:8px;">
          <input type="text" id="simpleDiscEnjoy" class="simple-input" placeholder="1. 最近做过什么让你觉得挺有意思、容易忘了时间的小事？" maxlength="160" />
          <input type="text" id="simpleDiscAvoid" class="simple-input" placeholder="2. 哪些事情你做起来特别抗拒或只是应付？（选填）" maxlength="160" />
          <input type="text" id="simpleDiscDream" class="simple-input" placeholder="3. 如果 3 个月后能做出一件让自己骄傲的事，希望是什么？" maxlength="160" />
          <div>
            <button type="button" class="simple-btn-primary" data-simple-act="run-discover">生成我的方向实验</button>
          </div>
        </div>
        ${discoverResult && discoverResult.experiments && discoverResult.experiments.length ? `
          <div class="simple-list-row" style="margin-top:10px;">
            <div>
              <span class="simple-tag-pill">已匹配：${escText(discoverResult.matchedStrength.name)}</span>
              <strong>${escText(discoverResult.experiments[0].title)}</strong>
              <div class="simple-card-sub">${escText(discoverResult.experiments[0].why)}</div>
            </div>
            <button type="button" class="simple-btn-soft" data-simple-act="launch-discovered">一键立项</button>
          </div>` : ''}
      </div>`;

    const companionChatHtml = `
      <div class="simple-card">
        <div class="simple-card-head">
          <div>
            <h3>5.0 深度伙伴对话（本地优先 · 云端需授权）</h3>
            <p class="simple-card-sub">结合你的长期记忆、近期真实产出与卡点，陪你理清下一步</p>
          </div>
          ${companionChat.length ? '<button type="button" class="simple-link-btn" data-simple-act="clear-chat">清空对话</button>' : ''}
        </div>
        <div style="display:flex;flex-direction:column;gap:8px;max-height:240px;overflow-y:auto;margin-bottom:10px;">
          ${companionChat.length ? companionChat.slice(-10).map((m) => `
            <div style="padding:8px 12px;border-radius:12px;font-size:13px;line-height:1.55;${m.role === 'user' ? 'background:var(--gold-soft);align-self:flex-end;max-width:85%;' : 'background:color-mix(in srgb, var(--surface) 75%, var(--bg));border:1px solid var(--hairline-strong);max-width:92%;'}">
              ${m.role === 'assistant' ? `<span class="simple-tag-pill ${m.source === 'offline_partner' ? 'is-muted' : ''}">${m.source === 'local_ai' ? '本地 AI' : (m.source === 'cloud_ai' ? '云端 AI' : '离线伙伴')}</span>` : ''}
              <span>${escText(m.text)}</span>
            </div>`).join('') : '<p class="simple-card-sub">可以直接问我：最近为什么容易卡住、这周真实成长如何、或接下来值得探索什么方向。</p>'}
        </div>
        <div class="simple-idea-chips" style="margin-bottom:8px;">
          <button type="button" class="simple-idea-chip" data-chat-prompt="帮我复盘这周的真实成长和下周重点">复盘本周成长</button>
          <button type="button" class="simple-idea-chip" data-chat-prompt="结合我的优势和记忆，推荐一个 7 天方向实验">推荐方向实验</button>
          <button type="button" class="simple-idea-chip" data-chat-prompt="我最近容易卡住或分心，帮我拆一个 15 分钟最小切口">帮我破卡点</button>
        </div>
        <div class="simple-input-row">
          <input type="text" id="simpleChatInput" class="simple-input" placeholder="和你的成长伙伴聊聊…" maxlength="400" ${companionSending ? 'disabled' : ''} />
          <button type="button" class="simple-btn-primary" data-simple-act="send-chat" ${companionSending ? 'disabled' : ''}>${companionSending ? '思考中…' : '发送'}</button>
        </div>
      </div>`;

    const exploreTabHtml = `
      ${draftNotice ? '<p role="status">'+escText(draftNotice)+'</p>' : ''}
      ${shownDraft ? draftCard(shownDraft) : ''}
      ${pausedHtml}
      <div data-logic-slot data-pilot-topic="logic" style="display:contents">${pilots.logic.render(hypPack.hypotheses.logic)}</div>
      <div data-pilot-topic="express" style="display:contents">${pilots.express.render(hypPack.hypotheses.express)}</div>
      ${companionChatHtml}
      ${fiveQuestionsHtml}
      ${shownDraft || draftHidden ? (experimentsHtml ? '<details><summary>其他方向实验</summary>'+experimentsHtml+'</details>' : '') : experimentsHtml}
      ${discoverFormHtml}
      ${strengthHtml}
      <div class="simple-card">
        <div class="simple-card-head">
          <div>
            <h3>优势假设与纠偏（非固定标签）</h3>
            <p class="simple-card-sub">每项判断附带真实行为证据，你随时可以纠正系统画像</p>
          </div>
        </div>
        ${hypCardsHtml}
        ${!shownDraft && !draftHidden && hypPack.shouldOfferExploration && hypPack.exploreSuggestion ? `
          <div class="simple-hidden-spark" style="margin-top:10px;">
            反茧房微探索：你最近专注集中在既有方向，不妨花 25 分钟尝试「${escText(hypPack.exploreSuggestion.name)}」微实验，验证新的可能性。
          </div>` : ''}
      </div>`;

    const memoryTabHtml = `
      <div class="simple-card">
        <div class="simple-card-head">
          <div>
            <h3>五类长期记忆（可查看 · 可修改 · 可遗忘）</h3>
            <p class="simple-card-sub">严格区分「用户确认事实」与「系统观察假设」</p>
          </div>
        </div>
        ${(memoryState.items || []).length ? (memoryState.items || []).slice(0, 12).map((m) => `
          <div class="simple-list-row">
            <div>
              <span class="simple-tag-pill">${escText(MEMORY_CATEGORY_LABELS[m.category] || m.category)}</span>
              <span class="simple-tag-pill ${m.provenance === 'user_confirmed' ? '' : 'is-muted'}">${m.provenance === 'user_confirmed' ? '用户确认' : (m.provenance === 'evidence_verified' ? '成果验证' : '系统假设')}</span>
              <span>${escText(m.summary)}</span>
            </div>
            <div style="display:flex;gap:6px;flex-shrink:0;">
              ${m.provenance !== 'user_confirmed' ? `<button type="button" class="simple-link-btn" data-mem-confirm="${escText(m.id)}">确认</button>` : ''}
              <button type="button" class="simple-link-btn" data-mem-forget="${escText(m.id)}">遗忘</button>
            </div>
          </div>`).join('') : '<p class="simple-card-sub">暂无长期记忆，可以记下你的目标、偏好或有效方法。</p>'}
        <div class="simple-input-row" style="margin-top:10px;">
          <select id="simpleNewMemCat" class="simple-input" style="max-width:96px;">
            <option value="goal">目标</option>
            <option value="preference">偏好</option>
            <option value="pattern">规律</option>
            <option value="episode">经历</option>
          </select>
          <input type="text" id="simpleNewMemInput" class="simple-input" placeholder="记下一条由你确认的长期记忆…" maxlength="160" />
          <button type="button" class="simple-btn-soft" data-simple-act="add-memory">记下</button>
        </div>
      </div>
      <div class="simple-card">
        <div class="simple-card-head">
          <div>
            <h3>近期真实成果</h3>
            <p class="simple-card-sub">按时间记录你实际完成的作品与验证里程碑</p>
          </div>
        </div>
        ${((dash && dash.recentArtifacts) || []).length ? ((dash && dash.recentArtifacts) || []).map((a) => `
          <div class="simple-list-row">
            <div>
              <strong>${escText(a.title || a.questTitle || '未命名成果')}</strong>
              <span class="simple-tag-pill is-muted">${escText((a.receipt && a.receipt.growthScore && a.receipt.growthScore.tier) || a.trustTier || '')}</span>
              ${a.realWorldFeedback ? `<span class="simple-tag-pill">${escText(a.realWorldFeedback.label)}</span>` : ''}
              ${a.receipt && a.receipt.output && a.receipt.output.diffSummary ? `<div class="simple-card-sub">${escText(a.receipt.output.diffSummary)}</div>` : ''}
            </div>
            <div style="display:flex;gap:6px;align-items:center;flex-shrink:0;">
              ${!a.realWorldFeedback && a.id ? `
                <button type="button" class="simple-link-btn" data-rw-art="${escText(a.id)}" data-rw-outcome="self_used">已自用</button>
                <button type="button" class="simple-link-btn" data-rw-art="${escText(a.id)}" data-rw-outcome="used_by_others">有人用</button>
                <button type="button" class="simple-link-btn" data-rw-art="${escText(a.id)}" data-rw-outcome="passed_exam">过考核</button>
              ` : `<span class="simple-card-sub">${escText(String(a.at || a.ts || '').slice(0, 10))}</span>`}
            </div>
          </div>`).join('') : '<p class="simple-card-sub">完成第一轮专注后，这里会沉淀你的真实成果记录。</p>'}
      </div>`;

    let mainBodyHtml = '';
    if (isImmersed || activeTab === 'today') {
      const review = !isImmersed && !restDayActive && !justFinishedRound && dueReview(dash, dismissedReview);
      const reviewHtml = review ? `
        <section class="simple-card" data-review-id="${escText(review.artifactId)}">
          <div class="simple-card-head">
            <h3>今日回想 · ${escText(review.questTitle)}</h3>
            <button type="button" class="simple-link-btn" data-review="later">稍后再说</button>
          </div>
          <p class="simple-card-sub">预计记忆保持率 ${review.retentionPct}%。先不看笔记，试着说出关键步骤。</p>
          ${revealedReview === review.artifactId ? `
            <p>${escText(review.note)}</p>
            <p>对照前，你想起了多少？</p>
            <div class="simple-hero-actions">
              ${['没想起','有些吃力','独立想起','很轻松'].map((label,i)=>
                `<button type="button" class="simple-btn-soft" data-review="${i+1}" ${savingReview ? 'disabled' : ''}>${label}</button>`).join('')}
            </div>` : '<button type="button" class="simple-btn-soft" data-review="reveal">对照笔记</button>'}
        </section>` : '';
      mainBodyHtml = `
        ${undoHtml}
        ${timerNotice ? `<p class="simple-card-sub" role="status" data-timer-notice>${escText(timerNotice)}
          <button type="button" class="simple-link-btn" data-simple-act="dismiss-timer-notice">知道了</button></p>` : ''}
        ${heroHtml}
        <div class="simple-secondary-stack">
          ${reviewHtml}
          ${previewHtml}
          ${queueHtml}
          ${tasksHtml}
          ${!isImmersed && !restDayActive ? localLabCard : ''}
          ${todayFooterHtml}
        </div>`;
    } else if (activeTab === 'growth') {
      mainBodyHtml = `${undoHtml}${growthTabHtml}`;
    } else if (activeTab === 'explore') {
      mainBodyHtml = `${undoHtml}${exploreTabHtml}`;
    } else {
      mainBodyHtml = `${undoHtml}${memoryTabHtml}`;
    }

    root.innerHTML = `
      <header class="simple-topbar">
        <div class="simple-brand">
          <span class="simple-brand-dot"></span>
          <strong>StudyGuard</strong>
          <button class="simple-link-btn" data-click="deskHome">返回工作台 ↑</button>
        </div>
        <div class="simple-topbar-actions">
          <button type="button" class="simple-play-pill" data-simple-act="open-local-ai" title="查看模型、资源与启停控制"><span style="display:inline-block;width:7px;height:7px;border-radius:50%;margin-right:5px;vertical-align:1px;background:${localAiRuntime.busy ? '#f59e0b' : (localAiRuntime.running ? '#22c55e' : '#94a3b8')};"></span>${localAiRuntime.label}</button>
          <button type="button" class="simple-play-pill" data-simple-act="wallet" title="查看时间钱包、兑换与休息">自由时间 <strong>${remainMin}</strong> 分钟 ›</button>
          <button type="button" class="simple-icon-btn" data-simple-act="toggle-theme" title="切换明暗护眼主题">☀/🌙</button>
          <div class="simple-menu-wrap">
            <button type="button" class="simple-icon-btn ${menuOpen ? 'active' : ''}" data-simple-act="toggle-menu" aria-expanded="${menuOpen ? 'true' : 'false'}" title="更多选项">⋯</button>
            ${menuOpen ? `
              <div class="simple-menu-pop" role="menu">
                <button type="button" class="simple-menu-item" data-simple-act="decision-settings" aria-haspopup="dialog">下一步建议与计时</button>
                <button type="button" class="simple-menu-item" data-simple-act="open-health" aria-haspopup="dialog">功能运行状态</button>
                <button type="button" class="simple-menu-item" data-simple-act="open-qr">连接手机（扫码）</button>
                <button type="button" class="simple-menu-item" data-simple-act="toggle-voice">${voiceOn ? '关闭语音播报' : '开启语音播报'}</button>
                <button type="button" class="simple-menu-item" data-simple-act="reopen-ob">重新 3 步引导</button>
                <button type="button" class="simple-menu-item" data-simple-act="open-pro">切换专业版</button>
              </div>` : ''}
          </div>
        </div>
      </header>
      ${navTabsHtml}
      <main class="simple-main ${isImmersed ? 'is-immersed' : ''}" data-section="${activeTab}">
        ${mainBodyHtml}
      </main>
      ${renderQrOverlay()}
      ${renderArchiveOverlay(discovery)}
    `;

    const heroKey = activeResumeNow?.projectId || primaryTask?.id;
    if (heroKey && heroKey !== lastLoggedHeroKey && !document.hidden && root.querySelector('[data-simple-act="start-hero"]')) {
      lastLoggedHeroKey = heroKey;
      apiJson('/api/eval/recommendation', {
        method: 'POST', body: JSON.stringify({ kind: 'hero', event: 'shown', itemId: heroKey }),
      }).catch(error => {
        if (lastLoggedHeroKey === heroKey) lastLoggedHeroKey = '';
        console.warn('[SimpleMode] eval shown failed:', error.message);
      });
    }
    syncCountdownTimer();
  }

  // Keep the controls independent of dashboard redraws, including during a running timer.
  function openDecisionSettings() {
    if (document.querySelector('[data-decision-settings]')) return;
    const box = document.createElement('dialog');
    box.dataset.decisionSettings = '';
    box.setAttribute('aria-label', '下一步建议与计时');
    box.style.cssText = 'width:min(420px,88vw);max-height:85vh;overflow:auto;background:var(--surface);color:var(--ink);border:1px solid var(--hairline-strong);border-radius:16px;padding:20px';
    box.innerHTML = `
      <div class="simple-card-head"><strong>下一步建议与计时</strong>
        <button type="button" class="simple-link-btn" data-close autofocus>关闭</button></div>
      <p class="simple-card-sub">只在本机保存设置。开启预览不会启动计时或自动保存建议。提醒回执仅在本机内存保留各来源最新一条，关闭预览或重启后清空。</p>
      <div data-switches></div>
      <p><button type="button" class="simple-btn-soft" data-open-review disabled>成长建议复盘</button>
        <small>开启预览后，可选择练习、记忆和场景等参考信息。</small></p>
      <p class="simple-card-sub">关闭预览会同时关闭计时入口。关闭开关不会中断正在运行的计时，也不会删除待行动。</p>
      <div role="status"></div>
      <button type="button" class="simple-link-btn" data-reload>重新读取</button>`;
    document.body.appendChild(box);
    const controls = box.querySelector('[data-switches]');
    const message = box.querySelector('[role=status]');
    const reload = box.querySelector('[data-reload]');
    const close = box.querySelector('[data-close]');
    let current = null, busy = false;
    function draw() {
      box.querySelector('[data-open-review]').disabled = current?.previewEnabled !== true;
      controls.innerHTML = current ? `
        ${current.source === 'environment' ? '<p>当前沿用启动环境设置。手动修改后以本机选择为准。</p>' : ''}
        <button type="button" class="simple-btn-soft" data-setting="preview" aria-pressed="${current.previewEnabled}">
          ${current.previewEnabled ? '关闭' : '开启'}下一步预览</button>
        <p class="simple-card-sub">开启计时入口后，只有当前可用的待行动能显示启动按钮。每次仍需单独确认任务与 5 分钟时长。</p>
        <button type="button" class="simple-btn-soft" data-setting="start" aria-pressed="${current.startEnabled}" ${current.previewEnabled ? '' : 'disabled'}>
          ${current.startEnabled ? '关闭' : '开启'}5 分钟计时入口</button>
        ${current.previewEnabled ? '' : '<small>请先开启预览</small>'}` : '';
    }
    async function request(change) {
      if (busy) return;
      busy = true;
      reload.disabled = true;
      close.disabled = Boolean(change);
      box.querySelector('[data-open-review]').disabled = true;
      controls.replaceChildren();
      message.textContent = change ? '正在保存…' : '正在读取…';
      try {
        const result = await fetch('/api/growth/decision-settings', {
          cache: 'no-store', mode: 'same-origin', redirect: 'error', signal: AbortSignal.timeout(5000),
          ...(change ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(change) } : {})
        });
        const data = await result.json();
        if (!box.open) return;
        if (!result.ok || !(change ? settingsChangeConfirmed(data, change) : validDecisionSettings(data))) {
          current = null;
          message.textContent = result.status === 409 ? '设置已在别处更改，未覆盖。请重新读取。'
            : '无法确认本机设置，请重新读取。';
        } else {
          current = data;
          message.textContent = change ? '已保存到本机。' : '';
        }
      } catch {
        current = null;
        message.textContent = '无法确认本机设置，请检查连接并重新读取。';
      } finally {
        busy = false;
        reload.disabled = close.disabled = false;
        draw();
        if (change) {
          ++queueEpoch;
          queue = null;
          openStep = '';
          if (lastDashboard) lastDashboard = { ...lastDashboard, decisionShadow: undefined };
          render();
          loadAndRender();
        }
      }
    }
    close.onclick = () => box.close();
    box.oncancel = e => { if (close.disabled) e.preventDefault(); };
    box.onclose = () => {
      box.remove();
      root.querySelector('[data-simple-act="toggle-menu"]')?.focus({ preventScroll: true });
    };
    box.querySelector('[data-open-review]').onclick = () => {
      if (!busy && current?.previewEnabled === true) openDecisionReview();
    };
    reload.onclick = () => request();
    controls.onclick = e => {
      const button = e.target.closest('[data-setting]');
      if (!button?.isConnected || button.disabled || busy || !current) return;
      const setting = button.dataset.setting;
      const enabled = setting === 'preview' ? !current.previewEnabled : !current.startEnabled;
      request({ revision: current.revision, setting, enabled });
    };
    box.showModal();
    request();
  }

  // Keep the dialog outside the periodically replaced dashboard DOM. Drafts
  // live only here and cannot follow a different project or milestone.
  async function openPilotReview(project) {
    if (!project?.logicTrialRef || document.querySelector('[data-pilot-review]')) return;
    const box = document.createElement('dialog');
    box.dataset.pilotReview = project.id;
    box.setAttribute('aria-label', '作品自检');
    box.style.cssText = 'width:min(480px,90vw);max-height:85vh;overflow:auto;border:1px solid #89998e;border-radius:16px;padding:20px';
    box.innerHTML = `
      <strong>${escText(project.title)} · 作品自检</strong>
      <p>个人自报，不代表系统验证。不读文件，不计分，不自动完成阶段。</p>
      <div data-history style="overflow-wrap:anywhere"></div>
      <section hidden>
        <label>作品简述或自定代号（勿填敏感信息）
          <textarea maxlength="200" rows="3" style="display:block;width:100%" placeholder="例如：配送表第二版，修正了边界误报"></textarea>
        </label>
        <p>只勾选本次已核对的项目。未勾选也可保存。</p>
        <div data-criteria></div>
        <p>仅保留本项目最近两次，随本地项目备份。关闭会丢弃未保存的内容。</p>
        <button type="button" class="simple-btn-soft" data-save>保存本次自检</button>
      </section>
      <p role="status">正在读取本项目的自检…</p>
      <div data-retest-slot></div>
      <button type="button" class="simple-link-btn" data-close>关闭</button>`;
    document.body.appendChild(box);
    const form = box.querySelector('section');
    const note = box.querySelector('textarea');
    const save = box.querySelector('[data-save]');
    const status = box.querySelector('[role=status]');
    const history = box.querySelector('[data-history]');
    const fields = box.querySelector('[data-criteria]');
    let latest = null;
    let busy = false;
    const request = body => apiJson('/api/projects/pilot-review', {
      method: 'POST', body: JSON.stringify({ projectId: project.id, ref: project.logicTrialRef, ...body })
    });
    const dirty = () => note.value || fields.querySelector('input:checked');
    const close = () => {
      if (!busy && (!dirty() || window.confirm('放弃未保存的自检内容？'))) box.close();
    };
    box.addEventListener('cancel', event => { event.preventDefault(); close(); });
    box.addEventListener('close', () => box.remove(), { once: true });
    box.querySelector('[data-close]').onclick = close;
    box.showModal();

    function show(snapshot) {
      latest = snapshot;
      if (project.logicTrialRef === 'logic-bounds:v1:transfer') {
        const saveReceipt = async payload => {
          if (busy || snapshot !== latest) return { ok: false, error: 'stale_review' };
          busy = save.disabled = true;
          try {
            const result = await request({
              action: 'save-delivery', confirmed: true, milestoneId: snapshot.milestoneId,
              previousId: snapshot.reviews[0]?.id || '', ...payload
            });
            // Do not call show() here: the self-report draft is unrelated.
            if (result.ok) snapshot.batches = result.batches;
            return result;
          } finally {
            busy = save.disabled = false;
          }
        };
        attachDeliveryRetest(box.querySelector('[data-retest-slot]'), snapshot.batches, snapshot.writable ? saveReceipt : null);
      }
      history.innerHTML = snapshot.reviews.map((item, i) => {
        const done = snapshot.criteria.filter((_, index) => item.checked[index]);
        return `<p><strong>${i ? '上次' : '最近一次'} · 自报</strong> ${escText(item.note)}<br>
          已核对：${escText(done.join('；') || '尚未勾选')}<br>
          ${i ? '当时建议' : '下一步'}：${escText(item.next)}</p>`;
      }).join('');
      form.hidden = !snapshot.writable;
      if (!fields.childElementCount) {
        fields.innerHTML = snapshot.criteria.map(label =>
          `<label style="display:block"><input type="checkbox"> ${escText(label)}</label>`).join('');
      }
      status.textContent = snapshot.writable ? '' : '当前项目或阶段不可编辑，仅查看记录。';
    }

    save.onclick = async () => {
      if (busy || !latest?.writable) return;
      if (!note.value.trim()) {
        status.textContent = '先填一个作品代号或简述。';
        note.focus();
        return;
      }
      busy = save.disabled = note.disabled = true;
      const inputs = Array.from(fields.querySelectorAll('input'));
      inputs.forEach(el => { el.disabled = true; });
      status.textContent = '正在保存…';
      try {
        const result = await request({
          action: 'save', confirmed: true, milestoneId: latest.milestoneId,
          previousId: latest.reviews[0]?.id || '', note: note.value, checked: inputs.map(el => el.checked)
        });
        if (result.ok) {
          note.value = '';
          inputs.forEach(el => { el.checked = false; });
          show(result);
          status.textContent = '已保存自检。按建议改一处后，可以再记一版。';
        } else if (result.error === 'stale_review') {
          const fresh = await request({ action: 'view' });
          if (fresh.ok && fresh.writable && fresh.milestoneId === latest.milestoneId) {
            show(fresh);
            status.textContent = '已有新记录。草稿仍在，请对照最新建议后再决定是否保存。';
          } else status.textContent = '进度已变化。请先复制草稿，再重新打开。';
        } else status.textContent = '未保存，请复制草稿后重新核对项目和阶段。';
      } catch {
        status.textContent = '未能确认结果，草稿仍在，可重试。';
      } finally {
        busy = save.disabled = note.disabled = false;
        inputs.forEach(el => { el.disabled = false; });
      }
    };
    try {
      const snapshot = await request({ action: 'view' });
      if (snapshot.ok) show(snapshot);
      else status.textContent = '未找到对应小试项目，请刷新。';
    } catch {
      status.textContent = '未能读取记录，请稍后再试。';
    }
  }

  root.addEventListener('click', async (e) => {
    // Clicking backdrop closes QR or Archive modal
    if (e.target && e.target.classList && e.target.classList.contains('simple-modal-backdrop')) {
      qrModal = null;
      archiveModalOpen = false;
      render();
      return;
    }
    const target = e.target.closest('button');
    if (!target) return;

    if (target.hasAttribute('data-shared-tasks')) return openSharedTasks();
    if (target.hasAttribute('data-local-growth')) return openGrowthLab();
    if (target.hasAttribute('data-local-pairs')) return openGrowthPairs();
    if (target.dataset.queueAction) return changeQueue(target, target.dataset.queueAction);
    const vote = target.getAttribute('data-step-vote');
    if (vote) {
      const id = target.closest('[data-step-receipt]')?.dataset.stepReceipt;
      if (!id || id !== openStep || feedbackByStep.has(id) || !target.isConnected) return;
      if (vote === 'dismiss') return updateFeedback(id, '本次不记录反馈。');
      if (vote !== 'helpful' && vote !== 'not_helpful') return;
      if (mode !== 'simple' || activeTab !== 'today' || restDayActive || breakUntilMs > Date.now() ||
          resolveStepPreview(lastDashboard, projectsState.activeResume)?.id !== id) {
        return updateFeedback(id, '建议已更新或过期，本次未保存。');
      }
      updateFeedback(id, '正在保存到本机…');
      try {
        const response = await fetch('/api/growth/decision-feedback', {
          method: 'POST', mode: 'same-origin', redirect: 'error', cache: 'no-store',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ previewId: id, feedback: vote })
        });
        updateFeedback(id, stepFeedbackMessage(response.status, await response.json(), vote));
      } catch {
        updateFeedback(id, '无法确认保存结果，未自动重试。');
      }
      return;
    }

    const choice = target.getAttribute('data-shadow-choice');
    if (choice) {
      const card = target.closest('[data-shadow-preview]');
      if (!card || activeTab !== 'today' || mode !== 'simple') return;
      const id = card.dataset.shadowPreview;
      if (choice === 'skip') {
        skippedSteps.add(id);
        card.remove();
        return;
      }
      if (choice !== 'open' || target.disabled || queueBusy) return;
      const revision = queue?.items.find(i => i.previewId === id)?.revision;
      const epoch = queueEpoch;
      const current = () => resolveStepPreview(lastDashboard, projectsState.activeResume);
      const before = current();
      const unavailable = () => { card.textContent = '暂时无法确认这一步，请以最新清单为准。'; };
      if (before?.id !== id || skippedSteps.has(id)) return unavailable();
      target.disabled = true;
      let fresh;
      try {
        // Full dashboard reads can reconcile milestones. Use only the inert decision route.
        const [response, latest] = await Promise.all([
          fetch('/api/growth/decision-preview', { cache: 'no-store', signal: AbortSignal.timeout(4000) }),
          readQueue()
        ]);
        if (response.status === 503 && card.isConnected) {
          card.textContent = '本机服务暂不可用，无法核对这一步。请稍后刷新。';
          return;
        }
        if (response.ok && queueAllowsStep(latest, lastDashboard.decisionShadow, revision)) {
          fresh = recheckStepPreview(lastDashboard, projectsState.activeResume, await response.json());
        }
      } catch { /* Fail closed without switching to another task. */ }
      if (!card.isConnected || activeTab !== 'today' || skippedSteps.has(id) || mode !== 'simple') return;
      const row = root.querySelector('[data-shadow-target]');
      if (queueBusy || epoch !== queueEpoch || !row || fresh?.id !== id || current()?.id !== id || fresh.task.id !== before.task.id ||
          fresh.step !== before.step || fresh.task.projectId !== before.task.projectId ||
          fresh.task.milestoneId !== before.task.milestoneId || fresh.task.title !== before.task.title ||
          breakUntilMs > Date.now() || restDayActive) return unavailable();
      row.focus({ preventScroll: true });
      if (document.activeElement !== row) return unavailable();
      openStep = id;
      card.remove();
      const step = row.querySelector('[data-shadow-step]');
      step.hidden = false;
      step.insertAdjacentHTML('afterend', navigationReceipt(id));
      row.scrollIntoView({ block: 'center' });
      return;
    }

    const tabId = target.getAttribute('data-simple-tab');
    if (tabId && SIMPLE_NAV_TABS.some((t) => t.id === tabId)) {
      activeTab = tabId;
      render();
      return;
    }

    const pilotAction = target.getAttribute('data-pilot');
    const slot = target.closest('[data-pilot-topic]');
    if (pilotAction && slot && activeTab === 'explore') {
      const { hypotheses } = buildStrengthHypotheses(lastDashboard || {}, strengthProfile, { corrections: strengthCorrections });
      const topic = slot.dataset.pilotTopic;
      if (!Object.hasOwn(pilots, topic)) return;
      const pilot = pilots[topic];
      const h = hypotheses[topic];
      if (!pilot.render(h)) {
        slot.innerHTML = '';
        return;
      }
      if (pilotAction === 'view-project') {
        pilotProjectId = savedPilotProjects.get(topic);
        if (!pilotProjectId) return;
        activeTab = 'growth';
        render();
        root.querySelector('[data-logic-project]')?.scrollIntoView({ block: 'center' });
        return;
      }
      const request = pilot.click(pilotAction);
      slot.innerHTML = pilot.render(h);
      if (request?.logicTrial) {
        let saved = null;
        try {
          saved = await apiJson('/api/projects', { method: 'POST', body: JSON.stringify(request) });
        } catch { /* An ambiguous response is retried using the same reference. */ }
        pilot.projectResult(saved);
        if (saved?.ok && saved.project?.logicTrialRef === request.logicTrial.ref) {
          savedPilotProjects.set(topic, saved.project.id);
          const others = projectsState.projects.filter(p => p.id !== saved.project.id);
          projectsState.projects = [saved.project, ...others];
          // Refresh only the existing local project store, never the AI brief.
          try {
            const snapshot = await apiJson('/api/projects');
            if (snapshot?.ok) projectsState = snapshot;
          } catch { /* A subsequent dashboard refresh will also reconcile. */ }
        }
        render();
        return;
      }
      const controls = Array.from(slot.querySelectorAll('button'));
      (controls.find(b => b.dataset.pilot === pilotAction) || controls[0] ||
        root.querySelector('[data-simple-tab="explore"]'))?.focus({ preventScroll: true });
      return;
    }

    const corrId = target.getAttribute('data-corr-id');
    const corrAct = target.getAttribute('data-corr-act');
    if (corrId && corrAct) {
      strengthCorrections[corrId] = { action: corrAct, at: new Date().toISOString() };
      saveStrengthCorrections(strengthCorrections);
      render();
      return;
    }

    const reviewId = target.getAttribute('data-review-project');
    if (reviewId) {
      await openPilotReview(projectsState.projects.find(p => p.id === reviewId));
      return;
    }

    const exportId = target.getAttribute('data-export-project');
    if (exportId) {
      const result = await apiJson('/api/projects/export?id=' + encodeURIComponent(exportId));
      if (!result.ok) return window.alert(result.error);
      const link = document.createElement('a');
      link.href = URL.createObjectURL(new Blob([result.markdown], { type: 'text/markdown;charset=utf-8' }));
      link.download = result.filename;
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 1000);
      return;
    }
    const projPid = target.getAttribute('data-proj-ms-pid');
    const projMid = target.getAttribute('data-proj-ms-mid');
    if (projPid && projMid) {
      await apiJson('/api/projects/milestone/complete', {
        method: 'POST',
        body: JSON.stringify({ projectId: projPid, milestoneId: projMid }),
      });
      await loadAndRender();
      return;
    }

    const memConfirmId = target.getAttribute('data-mem-confirm');
    if (memConfirmId) {
      await apiJson('/api/memory/confirm', {
        method: 'POST',
        body: JSON.stringify({ id: memConfirmId }),
      });
      await loadAndRender();
      return;
    }

    const memForgetId = target.getAttribute('data-mem-forget');
    if (memForgetId) {
      await apiJson('/api/memory/forget', {
        method: 'POST',
        body: JSON.stringify({ id: memForgetId }),
      });
      await loadAndRender();
      return;
    }

    const chatChip = target.getAttribute('data-chat-prompt');
    if (chatChip && !companionSending) {
      await sendCompanionChat(chatChip);
      return;
    }

    const draftAction=target.dataset.draftAction;
    if (draftAction) {
      if (draftAction==='unpause' && activeTab==='explore' && root.contains(target)) {
        draftNotice=changeDirectionPause(localStorage,target.dataset.directionId,false) ?
          '已撤销。符合条件时，此方向草案可再次出现。' : '未能撤销：暂缓可能已过期或本机存储不可用。';
        render();return;
      }
      if (!shownDraft || !draftReady || draftHidden || !root.contains(target)) return;
      const d=shownDraft;
      if (draftAction==='pause') {
        if (!window.confirm('暂缓「'+d.title+'」所属方向的自动草案 7 天？只在本机当前应用档案中生效，可随时撤销。不暂停任务，不安排提醒。')) return;
        draftNotice=changeDirectionPause(localStorage,d.strengthId,true) ?
          '已暂缓此方向的自动草案。' : '暂缓未保存。该草案可能仍会显示。';
        render();return;
      }
      if (draftAction==='skip') { draftHidden=true;render();return; }
      if (draftAction!=='accept' || !window.confirm(d.title+'\n首步：'+d.firstStep+'\n确认创建当前项目和首个 25 分钟主线任务？不启动计时。')) return;
      draftHidden=true;
      draftNotice='正在核对立项…';
      render();
      try {
        const r=await apiJson('/api/companion/experiment/launch',{method:'POST',body:JSON.stringify(draftLaunchBody(d))});
        if (r.ok && r.project?.id && r.quest?.id) {
          draftNotice='';
          activeTab='growth';
          await loadAndRender();
          return;
        }
        draftNotice=r.error==='active'?'已有项目、主线或计时，先回到成长页核对。':r.error==='partial'?'项目已创建，首任务未确认。请到成长页打开项目核对，不要重复立项。':'未确认完整立项，请先查看成长页，避免重复创建。';
      } catch { draftNotice='无法核对结果，请先查看成长页，避免重复创建。'; }
      render();
      return;
    }

    const expIdx = target.getAttribute('data-launch-exp');
    if (expIdx !== null && companionBrief && Array.isArray(companionBrief.directionExperiments)) {
      const ex = companionBrief.directionExperiments[Number(expIdx)];
      if (ex) {
        await apiJson('/api/companion/experiment/launch', {
          method: 'POST',
          body: JSON.stringify({ title: ex.title, strengthId: ex.strengthId, firstStep: ex.firstStep }),
        });
        activeTab = 'growth';
        await loadAndRender();
      }
      return;
    }

    const rwArtId = target.getAttribute('data-rw-art');
    const rwOutcome = target.getAttribute('data-rw-outcome');
    if (rwArtId && rwOutcome) {
      await apiJson('/api/growth/artifacts/feedback', {
        method: 'POST',
        body: JSON.stringify({ artifactId: rwArtId, outcome: rwOutcome }),
      });
      await loadAndRender();
      return;
    }

    const hlTag = target.getAttribute('data-hl-tag');
    if (hlTag) {
      recordHighlightTag(hlTag);
      return;
    }

    const delayedPassId = target.getAttribute('data-delayed-pass') || target.getAttribute('data-delayed-fail');
    const episodeId = target.dataset.reminderId;
    if (delayedPassId || episodeId) {
      if (savingFeedback || !target.isConnected || target.disabled) return;
      savingFeedback = true;
      target.disabled = true;
      try {
        const passed = target.hasAttribute('data-delayed-pass');
        const payload = episodeId ? { episodeId, response: target.dataset.response } : {
          artifactId: delayedPassId, intervalDay: Number(target.dataset.delayedDay), passed, assistanceLevel: 'independent',
        };
        const result = await apiJson(episodeId ? '/api/evolution/experience' : '/api/growth/capabilities/check', {
          method: 'POST', body: JSON.stringify(payload), signal: AbortSignal.timeout(8000),
        });
        if (!result.ok) throw new Error(result.error || result.msg || '提交失败');
        if (episodeId) timerNotice = result.alreadyRecorded ? '这次提醒已有反馈，保留原记录。' : '已记录提醒反馈，不会增加学时。';
        else timerNotice = result.alreadyPassed ? '这项复测已通过。' : (passed ? '已记录独立通过。' : '已记录未通过，可稍后重试。');
        await loadAndRender();
      } catch (error) {
        timerNotice = '请刷新核对反馈结果。' + error.message;
      } finally {
        savingFeedback = false;
        target.disabled = false;
        render();
      }
      return;
    }

    const dismissCue = target.getAttribute('data-dismiss-cue');
    if (dismissCue) {
      dismissedProactiveKind = dismissCue;
      apiJson('/api/proactive/decline', { method: 'POST', body: '{}' }).catch((err) => {
        console.warn('[SimpleMode] proactive decline failed:', err && err.message ? err.message : err);
      });
      render();
      return;
    }

    const focusStepIdx = target.getAttribute('data-focus-step');
    if (focusStepIdx !== null && activeFocusSteps[Number(focusStepIdx)]) {
      activeFocusSteps[Number(focusStepIdx)].done = !activeFocusSteps[Number(focusStepIdx)].done;
      render();
      return;
    }

    const obStrength = target.getAttribute('data-ob-strength');
    if (obStrength) {
      strengthProfile.primaryId = obStrength;
      saveStrengthProfile(strengthProfile);
      onboardStep = 2;
      render();
      return;
    }

    const obDur = target.getAttribute('data-ob-dur');
    if (obDur) {
      selectedMinutes = Number(obDur) || 25;
      userPickedDuration = true;
      localStorage.setItem(STORAGE_DURATION_KEY, String(selectedMinutes));
      onboardStep = 3;
      render();
      return;
    }

    const obIdea = target.getAttribute('data-ob-idea');
    if (obIdea) {
      await addSimpleTask(obIdea);
      finishOnboarding();
      return;
    }

    const review = target.getAttribute('data-review');
    if (review) {
      const id = target.closest('[data-review-id]')?.dataset.reviewId;
      if (savingReview || !id || dueReview(lastDashboard, dismissedReview)?.artifactId !== id ||
          restDayActive || breakUntilMs > Date.now()) return;
      if (review === 'later') dismissedReview = id;
      else if (review === 'reveal') revealedReview = id;
      else if (revealedReview === id && /^[1-4]$/.test(review)) {
        savingReview = true;
        try {
          const result = await apiJson('/api/growth/recall', {
            method: 'POST', body: JSON.stringify({ artifactId: id, rating: Number(review), remembered: review !== '1' }),
          });
          if (!result.ok) throw new Error(result.error || result.msg || '复习未保存');
          dismissedReview = id;
          timerNotice = result.alreadyDone ? '今天已记录回忆，未重复计分。' : '回忆已记录，下次复习时间已自动安排。';
          await loadAndRender();
        } catch (error) {
          timerNotice = '无法确认复习结果，请刷新核对。' + error.message;
        } finally {
          savingReview = false;
        }
      }
      render();
      return;
    }
    const dur = target.getAttribute('data-simple-dur');
    if (dur === 'auto') {
      userPickedDuration = false;
      localStorage.removeItem(STORAGE_DURATION_KEY);
      render();
      return;
    }
    if (dur) {
      selectedMinutes = Number(dur) || 25;
      userPickedDuration = true;
      localStorage.setItem(STORAGE_DURATION_KEY, String(selectedMinutes));
      render();
      return;
    }

    const strengthId = target.getAttribute('data-simple-strength');
    if (strengthId) {
      strengthProfile.primaryId = strengthId;
      pickingStrength = false;
      saveStrengthProfile(strengthProfile);
      render();
      return;
    }

    const doneId = target.getAttribute('data-simple-done');
    if (doneId) {
      const q = pickTopTasks(lastDashboard).find((x) => x.id === doneId);
      if (q) await completeTask(q);
      return;
    }

    const goId = target.getAttribute('data-simple-go');
    if (goId) {
      const q = pickTopTasks(lastDashboard).find((x) => x.id === goId);
      if (q) await startFocusTask(q, selectedMinutes);
      return;
    }

    const idea = target.getAttribute('data-simple-idea');
    if (idea) {
      await addSimpleTask(idea);
      return;
    }

    const act = target.getAttribute('data-simple-act');
    if (act === 'toggle-menu') {
      menuOpen = !menuOpen;
      render();
      return;
    }
    if (menuOpen && act) {
      menuOpen = false;
    }
    if (act === 'toggle-autopilot') {
      target.disabled = true;
      const autopilot = !lastDashboard.autopilot.enabled;
      try {
        const result = await apiJson('/api/growth/profile', {
          method: 'POST', body: JSON.stringify({ rules: { autopilot } }),
        });
        if (!result.ok || result.profile?.rules?.autopilot !== autopilot) throw new Error('设置未生效');
        timerNotice = autopilot ? '已开启自动托管。学习时会自动匹配主线、计时和记账。' : '已关闭自动托管，保留已有记录。';
      } catch (error) {
        timerNotice = '无法确认托管设置：' + error.message;
      }
      await loadAndRender();
    } else if (act === 'open-health') {
      render();
      await window.openHealthModal();
    } else if (act === 'decision-settings') {
      render();
      openDecisionSettings();
    } else if (act === 'open-pro') {
      setMode('pro');
    } else if (act === 'open-qr') {
      await openQrSyncModal();
    } else if (act === 'close-qr') {
      qrModal = null;
      render();
    } else if (act === 'copy-qr' && qrModal && qrModal.uri) {
      try {
        if (navigator.clipboard) await navigator.clipboard.writeText(qrModal.uri);
        qrModal.copied = true;
        render();
      } catch (err) {
        console.warn('[SimpleMode] clipboard copy failed:', err.message);
      }
    } else if (act === 'ob-skip') {
      finishOnboarding();
    } else if (act === 'reopen-ob') {
      onboardStep = 1;
      render();
    } else if (act === 'ob-voice') {
      startVoiceTaskCapture(async (text) => {
        await addSimpleTask(text);
        finishOnboarding();
      });
    } else if (act === 'ob-finish') {
      const inp = root.querySelector('#simpleObInput');
      if (inp && inp.value.trim()) {
        await addSimpleTask(inp.value.trim());
      }
      finishOnboarding();
    } else if (act === 'toggle-voice') {
      voiceOn = !voiceOn;
      localStorage.setItem(STORAGE_VOICE_KEY, voiceOn ? '1' : '0');
      if (voiceOn) speakNotice('语音播报已开启。');
      render();
    } else if (act === 'voice-add') {
      startVoiceTaskCapture();
    } else if (act === 'open-local-ai') {
      window.openLocalAiHub();
    } else if (act === 'wallet') {
      document.getElementById('budgetBox').click();
    } else if (act === 'toggle-theme') {
      const btn = document.getElementById('themeBtn');
      if (btn) btn.click();
    } else if (act === 'start-coach') {
      const coachAction = projectCoachState && projectCoachState.nextCoachAction;
      if (coachAction && coachAction.projectId) {
        const estMin = Number(coachAction.durationMin) || selectedMinutes || 25;
        const result = await apiJson('/api/projects/resume-task', {
          method: 'POST',
          body: JSON.stringify({
            projectId: coachAction.projectId,
            milestoneId: coachAction.milestoneId || '',
            nextConcreteStep: coachAction.title,
            estMin,
          }),
        });
        if (!result.ok) {
          window.alert(result.error);
          await loadAndRender();
          return;
        }
        if (!await startFocusTask(result.item, estMin)) return;
        apiJson('/api/eval/recommendation', {
          method: 'POST',
          body: JSON.stringify({ kind: 'coach', event: 'accepted', itemId: coachAction.projectId }),
        }).catch((err) => console.warn('[SimpleMode] eval coach accept skipped:', err.message));
      }
    } else if (act === 'start-hero' || act === 'done-hero') {
      const { resume } = focusChoice(lastDashboard, projectsState.activeResume);
      let heroTask = pickTopTasks(lastDashboard)[0];
      const evalItemId = (resume && resume.projectId) || (heroTask && heroTask.id) || '';
      if (resume && resume.nextConcreteStep) {
        const { projectId, milestoneId, nextConcreteStep } = resume;
        const result = await apiJson('/api/projects/resume-task', {
          method: 'POST',
          body: JSON.stringify({ projectId, milestoneId, nextConcreteStep, estMin: selectedMinutes }),
        });
        if (!result.ok) {
          window.alert(result.error);
          await loadAndRender();
          return;
        }
        heroTask = result.item;
      }
      if (act === 'start-hero') {
        await startFocusTask(heroTask, selectedMinutes || 25, evalItemId ? { kind:'hero', itemId:evalItemId } : null);
      } else if (heroTask) {
        await completeTask(heroTask);
      }
    } else if (act === 'dismiss-timer-notice') {
      timerNotice = '';
      render();
    } else if (act === 'stop-timer') {
      const active = getActiveSessionInfo(lastDashboard);
      if (active?.decisionTimerOnly && active.sessionId && !target.disabled) {
        target.disabled = true;
        const stopped = await apiJson('/api/growth/session/stop', {
          method: 'POST', mode: 'same-origin', redirect: 'error', signal: AbortSignal.timeout(5000),
          body: JSON.stringify({ sessionId: active.sessionId })
        }).catch(() => null);
        timerNotice = stopped?.ok === true ? '已停止本次计时。' : '无法确认停止结果，请核对当前计时器。';
        await loadAndRender();
      }
    } else if (act === 'finish-active') {
      const activeSess = getActiveSessionInfo(lastDashboard);
      if (activeSess && !activeSess.decisionTimerOnly) {
        const settled = await apiJson('/api/growth/session/settle', {
          method: 'POST',
          body: JSON.stringify({ sessionId: activeSess.sessionId, questId: activeSess.questId }),
        });
        recordCompletedRound(settled, activeSess.title, activeSess.sessionId);
        await loadAndRender();
      }
    } else if (act === 'stop-active') {
      await stopFocusSession();
    } else if (act === 'repick-strength') {
      pickingStrength = true;
      render();
    } else if (act === 'cancel-pick') {
      pickingStrength = false;
      render();
    } else if (act === 'start-break-5') {
      justFinishedRound = null;
      startBreakTimer(5);
    } else if (act === 'start-break-10') {
      justFinishedRound = null;
      startBreakTimer(10);
    } else if (act === 'start-post-review') {
      justFinishedRound = null;
      dismissedReview = '';
      render();
      const revEl = root.querySelector('[data-review-id]');
      if (revEl && typeof revEl.scrollIntoView === 'function') revEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
    } else if (act === 'clear-blocker') {
      const pid = target.getAttribute('data-project-id') || projectsState.activeResume?.projectId || '';
      if (pid) {
        const res = await apiJson('/api/projects/checkpoint', {
          method: 'POST',
          body: JSON.stringify({ projectId: pid, currentBlocker: '' }),
        });
        if (res && res.ok) timerNotice = '已标记当前卡点为已解决。';
        await loadAndRender();
      }
    } else if (act === 'dismiss-finished') {
      justFinishedRound = null;
      render();
    } else if (act === 'start-self-prop') {
      const s = getCurrentStrength();
      const inp = root.querySelector('#simpleSelfPropInput');
      const customGoal = inp && inp.value.trim() ? inp.value.trim() : '';
      if (customGoal && s) {
        const created = await apiJson('/api/growth/quests', {
          method: 'POST',
          body: JSON.stringify({
            kind: 'main',
            title: `【${s.name}·自命题】${customGoal}`,
            estMin: selectedMinutes || 25,
            rewardMin: 15,
            rewardExp: 45,
          }),
        });
        const q = created && (created.item || created.quest);
        if (q && q.id) await startFocusTask(q, selectedMinutes || 25);
      } else if (s) {
        await acceptStrengthChallenge(s);
      }
    } else if (act === 'stop-break') {
      stopBreakTimer();
    } else if (act === 'refresh-frontier') {
      if (!frontierRefreshing) {
        frontierRefreshing = true;
        render();
        try {
          let r = await apiJson('/api/growth/strength-frontier/refresh', {
            method: 'POST',
            body: JSON.stringify({ force: true }),
          });
          if (r && !r.ok && r.code === 'CLOUD_CONSENT_REQUIRED') {
            const agreed = typeof confirm === 'function'
              && confirm('当前配置为云端模型，刷新时代前沿方向会将最多 6 条近期成果标题发送至云端。是否授权本次发送？');
            if (agreed) {
              r = await apiJson('/api/growth/strength-frontier/refresh', {
                method: 'POST',
                body: JSON.stringify({ force: true, cloudConsent: true }),
              });
            }
          }
          if (r && r.ok && r.state) frontierState = r.state;
        } catch (err) {
          console.warn('[SimpleMode] frontier refresh failed:', err.message);
        }
        frontierRefreshing = false;
        render();
      }
    } else if (act === 'export-archive-card') {
      if (archiveSelection) exportStrengthCardPng(archiveSelection.primary, archiveSelection.discovery, strengthProfile);
    } else if (act === 'open-archive') {
      archiveModalOpen = true;
      render();
    } else if (act === 'close-archive') {
      archiveModalOpen = false;
      render();
    } else if (act === 'archive-challenge') {
      archiveModalOpen = false;
      if (archiveSelection) await acceptStrengthChallenge(archiveSelection.primary);
    } else if (act === 'accept-challenge') {
      const s = getCurrentStrength();
      if (s) await acceptStrengthChallenge(s);
    } else if (act === 'undo-last') {
      await undoLastCompletion();
    } else if (act === 'send-chat') {
      const inp = root.querySelector('#simpleChatInput');
      if (inp && inp.value.trim() && !companionSending) {
        const text = inp.value.trim();
        inp.value = '';
        await sendCompanionChat(text);
      }
    } else if (act === 'clear-chat') {
      await apiJson('/api/companion/chat/clear', { method: 'POST', body: '{}' });
      companionChat = [];
      render();
    } else if (act === 'run-discover') {
      const enjoy = (root.querySelector('#simpleDiscEnjoy') && root.querySelector('#simpleDiscEnjoy').value) || '';
      const avoid = (root.querySelector('#simpleDiscAvoid') && root.querySelector('#simpleDiscAvoid').value) || '';
      const dream = (root.querySelector('#simpleDiscDream') && root.querySelector('#simpleDiscDream').value) || '';
      if (enjoy.trim() || dream.trim()) {
        const res = await apiJson('/api/companion/discover', {
          method: 'POST',
          body: JSON.stringify({ enjoy, avoid, dream }),
        });
        if (res && res.ok) {
          discoverResult = res;
          await loadAndRender();
        }
      }
    } else if (act === 'launch-discovered') {
      const ex = discoverResult && discoverResult.experiments && discoverResult.experiments[0];
      if (ex) {
        await apiJson('/api/companion/experiment/launch', {
          method: 'POST',
          body: JSON.stringify({ title: ex.title, strengthId: ex.strengthId, firstStep: ex.firstStep }),
        });
        discoverResult = null;
        activeTab = 'growth';
        await loadAndRender();
      }
    } else if (act === 'toggle-rest-day') {
      const result = await apiJson('/api/proactive/rest-day', {
        method: 'POST',
        body: JSON.stringify({ enabled: !restDayActive }),
      });
      if (!result.ok) return window.alert(result.error);
      restDayActive = Boolean(result.restDayDate);
      render();
    } else if (act === 'add-project') {
      const inp = root.querySelector('#simpleNewProjectInput');
      if (inp && inp.value.trim()) {
        await apiJson('/api/projects', {
          method: 'POST',
          body: JSON.stringify({
            title: inp.value.trim(),
            milestones: ['明确核心需求', '完成可运行原型', '交付与复盘'],
          }),
        });
        await loadAndRender();
      }
    } else if (act === 'add-memory') {
      const inp = root.querySelector('#simpleNewMemInput');
      const catEl = root.querySelector('#simpleNewMemCat');
      if (inp && inp.value.trim()) {
        await apiJson('/api/memory/add', {
          method: 'POST',
          body: JSON.stringify({
            category: (catEl && catEl.value) || 'goal',
            provenance: 'user_confirmed',
            summary: inp.value.trim(),
          }),
        });
        await loadAndRender();
      }
    } else if (act === 'add-task') {
      const inp = root.querySelector('#simpleNewTaskInput');
      if (inp && inp.value.trim()) {
        await addSimpleTask(inp.value.trim());
      }
    }
  });

  root.addEventListener('keydown', async (e) => {
    if (e.key === 'Enter' && e.target) {
      if (e.target.id === 'simpleNewTaskInput' && e.target.value.trim()) {
        e.preventDefault();
        await addSimpleTask(e.target.value.trim());
      } else if (e.target.id === 'simpleChatInput' && e.target.value.trim() && !companionSending) {
        e.preventDefault();
        const text = e.target.value.trim();
        e.target.value = '';
        await sendCompanionChat(text);
      } else if (e.target.id === 'simpleObInput') {
        e.preventDefault();
        if (e.target.value.trim()) await addSimpleTask(e.target.value.trim());
        finishOnboarding();
      }
    } else if (e.key === 'Escape' && (qrModal || archiveModalOpen)) {
      qrModal = null;
      archiveModalOpen = false;
      render();
    }
  });

  async function sendCompanionChat(text) {
    if (!text || companionSending) return;
    companionSending = true;
    render();
    try {
      let r = await apiJson('/api/companion/chat', {
        method: 'POST',
        body: JSON.stringify({ message: text }),
      });
      if (r && !r.ok && r.code === 'CLOUD_CONSENT_REQUIRED') {
        const agreed = typeof confirm === 'function'
          && confirm('当前配置为云端模型，深度伙伴对话会将你的长期记忆摘要与近期成果上下文发送至云端。是否授权本次发送？');
        if (agreed) {
          r = await apiJson('/api/companion/chat', {
            method: 'POST',
            body: JSON.stringify({ message: text, cloudConsent: true }),
          });
        }
      }
      if (r && r.ok && Array.isArray(r.history)) {
        companionChat = r.history;
      }
    } catch (err) {
      console.warn('[SimpleMode] companion chat failed:', err.message);
    }
    companionSending = false;
    render();
  }

  async function loadAndRender({ background = false } = {}) {
    draftReady=false;
    try {
      const [dash, pr, fr, qs, au, pj, mm, sp, cb, ch, tw, ev] = await Promise.all([
        apiJson('/api/growth/dashboard'),
        apiJson('/api/proactive/state').catch((err) => {
          console.warn('[SimpleMode] proactive state skipped:', err.message);
          return null;
        }),
        apiJson('/api/growth/strength-frontier').catch((err) => {
          console.warn('[SimpleMode] frontier fetch skipped:', err.message);
          return null;
        }),
        apiJson('/api/growth/quality-summary?days=30').catch((err) => {
          console.warn('[SimpleMode] quality summary skipped:', err.message);
          return null;
        }),
        apiJson('/api/growth/autonomy').catch((err) => {
          console.warn('[SimpleMode] autonomy state skipped:', err.message);
          return null;
        }),
        apiJson('/api/projects').catch((err) => {
          console.warn('[SimpleMode] projects skipped:', err.message);
          return null;
        }),
        apiJson('/api/memory/list').catch((err) => {
          console.warn('[SimpleMode] memory list skipped:', err.message);
          return null;
        }),
        apiJson('/api/companion/strength-profile').catch((err) => {
          console.warn('[SimpleMode] strength profile sync skipped:', err.message);
          return null;
        }),
        apiJson('/api/companion/brief').catch((err) => {
          console.warn('[SimpleMode] companion brief skipped:', err.message);
          return null;
        }),
        apiJson('/api/companion/chat').catch((err) => {
          console.warn('[SimpleMode] companion chat history skipped:', err.message);
          return null;
        }),
        apiJson('/api/twin/state').catch((err) => {
          console.warn('[SimpleMode] twin state skipped:', err.message);
          return null;
        }),
        apiJson('/api/eval/summary').catch((err) => {
          console.warn('[SimpleMode] eval summary skipped:', err.message);
          return null;
        }),
      ]);
      twinState = tw?.ok ? tw : null;
      if (ev && ev.ok) evalSummary = ev;
      if (pj && pj.ok && pj.activeResume && pj.activeResume.projectId) {
        apiJson(`/api/projects/coach?id=${encodeURIComponent(pj.activeResume.projectId)}`)
          .then((coached) => {
            if (coached && coached.ok) {
              projectCoachState = coached;
              render();
            }
          })
          .catch((err) => console.warn('[SimpleMode] project coach skipped:', err.message));
      } else {
        projectCoachState = null;
      }
      if (qs && qs.ok) qualitySummary = qs;
      if (au && au.ok) {
        autonomyState = au;
        restDayActive = au.restDayActive;
      }
      if (pj && pj.ok) projectsState = { projects: pj.projects || [], activeResume: pj.activeResume || null };
      if (mm && mm.ok) memoryState = { items: mm.items || [], neverRecordTopics: mm.neverRecordTopics || [] };
      if (ch && ch.ok && Array.isArray(ch.history)) companionChat = ch.history;
      if (sp && sp.ok && sp.profile) {
        if (sp.profile.corrections) {
          strengthCorrections = { ...strengthCorrections, ...sp.profile.corrections };
          localStorage.setItem(STORAGE_CORRECTIONS_KEY, JSON.stringify(strengthCorrections));
        }
        if (sp.profile.primaryId) {
          strengthProfile = {
            ...strengthProfile,
            primaryId: sp.profile.primaryId,
            counts: { ...strengthProfile.counts, ...(sp.profile.counts || {}) },
            highlights: Array.isArray(sp.profile.highlights) && sp.profile.highlights.length ? sp.profile.highlights : strengthProfile.highlights,
            countedSessionIds: [...new Set([...(strengthProfile.countedSessionIds || []), ...(sp.profile.countedSessionIds || [])])].slice(-200),
          };
          localStorage.setItem(STORAGE_STRENGTH_KEY, JSON.stringify(strengthProfile));
        } else if (!syncedProfileOnce && (strengthProfile.primaryId || Object.keys(strengthProfile.counts || {}).length)) {
          syncedProfileOnce = true;
          apiJson('/api/companion/strength-profile', {
            method: 'POST',
            body: JSON.stringify({ ...strengthProfile, corrections: strengthCorrections }),
          }).then(() => apiJson('/api/companion/brief')).then((refreshedBrief) => {
            if (refreshedBrief && refreshedBrief.ok) {
              companionBrief = refreshedBrief;
              render();
            }
          }).catch((err) => console.warn('[SimpleMode] initial strength profile push skipped:', err.message));
        }
      }
      if (cb && cb.ok) companionBrief = cb;
      if (fr && fr.ok && fr.state) {
        frontierState = fr.state;
        // Stale-while-revalidate: silently refresh expired/cross-year frontier pack in background
        if (fr.state.stale && !frontierRefreshing) {
          frontierRefreshing = true;
          apiJson('/api/growth/strength-frontier/refresh', { method: 'POST', body: '{}' })
            .then((refreshed) => {
              if (refreshed && refreshed.ok && refreshed.state) {
                frontierState = refreshed.state;
                render();
              }
            })
            .catch((err) => console.warn('[SimpleMode] background frontier SWR skipped:', err.message))
            .finally(() => { frontierRefreshing = false; });
        }
      }
      if (dash && dash.ok) {
        const arts = Array.isArray(dash.recentArtifacts) ? dash.recentArtifacts : [];
        const newest = arts[0] || null;
        const newestId = newest && newest.id ? String(newest.id) : '';
        const prevSeenId = lastSeenArtifactId;
        lastDashboard = dash;
        if (mode === 'simple') window.syncDesk(dash);
        draftReady=Boolean(pj?.ok && Array.isArray(pj.projects) && au?.ok && sp?.ok && pr?.ok && pr.enabled!==false);
        lastSeenArtifactId = newestId;
        // Reconcile ALL unseen valid focus artifacts (works even when page was closed or multiple sessions finished!)
        const curStrength = getCurrentStrength();
        const rec = reconcileUnseenFocusArtifacts(strengthProfile, curStrength, arts);
        if (rec.reconciledCount > 0) {
          saveStrengthProfile(strengthProfile);
          if (prevSeenId !== null) {
            const latestNew = rec.newlyCounted[rec.newlyCounted.length - 1];
            const latestTitle = (latestNew && (latestNew.title || latestNew.questTitle)) || '本轮专注';
            const spoken = rec.lastPromo.promoted && curStrength
              ? `恭喜，你的${curStrength.name}已晋升至${rec.lastPromo.stageLabel}阶段。`
              : `系统已为你记入 ${rec.reconciledCount} 轮专注：${latestTitle}`;
            triggerCelebration(rec.lastPromo.promoted ? '破壁' : '已证', rec.lastPromo.promoted ? `晋升 · ${rec.lastPromo.stageLabel}` : '自动专注已入账', spoken);
            showUndoNotice(`后台已自动完成记账：「${latestTitle}」`, latestNew.id || null, {
              title: latestTitle,
              strengthId: curStrength ? curStrength.id : '',
              sessionId: latestNew.sessionId || '',
              counted: true,
            });
          }
        }
      }
      if (pr && pr.ok) {
        lastProactive = pr;
      }
      if (dash?.ok) await refreshQueue();
      else queue = null;
    } catch (err) {
      queue = null;
      console.warn('[SimpleMode] dashboard fetch failed:', err.message);
    }
    if (background && isEditingInRoot()) {
      deferredRender = true;
    } else {
      deferredRender = false;
      render();
    }
  }

  applyModeClass();
  if (mode === 'simple') {
    loadAndRender();
  }

  const controller = {
    getMode: () => mode,
    breakEnd: () => breakUntilMs,
    openSharedTasks,
    rest(minutes) {
      activeTab = 'today';
      if (mode !== 'simple') {
        mode = 'simple';
        applyModeClass();
        loadAndRender();
      }
      justFinishedRound = null;
      startBreakTimer(minutes);
    },
    setMode,
    openOnboarding: () => { onboardStep = 1; render(); },
    openDecisionSettings,
    openQrSync: openQrSyncModal,
    toggleVoice: () => {
      voiceOn = !voiceOn;
      localStorage.setItem(STORAGE_VOICE_KEY, voiceOn ? '1' : '0');
      if (voiceOn) speakNotice('语音播报已开启。');
      return voiceOn;
    },
    openArchive: () => { archiveModalOpen = true; render(); },
    refresh: loadAndRender,
  };
  window.StudyGuardSimpleMode = controller;
  return controller;
}

if (typeof window !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => initSimpleMode(), { once: true });
  } else {
    initSimpleMode();
  }
}
