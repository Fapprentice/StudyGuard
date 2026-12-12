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
const STORAGE_ONBOARD_KEY = 'sg_simple_onboard_v1';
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

  // 3-step welcome guide (only shown on first run if no strength chosen yet, or manually opened)
  let onboardStep = (localStorage.getItem(STORAGE_ONBOARD_KEY) === '1' || strengthProfile.primaryId) ? 0 : 1;
  let qrModal = null; // { loading, uri, configured, copied }
  let archiveModalOpen = false;
  let archiveSelection = null;
  let menuOpen = false;
  let activeFocusSteps = []; // auto-shown 3 micro-steps during active focus
  let breakUntilMs = 0;
  let breakTotalSec = 0;
  let lastDashboard = null;
  let lastProactive = null;
  let frontierState = null; // persisted era-frontier pack from /api/growth/strength-frontier
  let frontierRefreshing = false;
  let qualitySummary = null; // 4.2 four-layer real growth summary
  let autonomyState = null; // 4.5 autonomy stage & metrics
  let projectsState = { projects: [], activeResume: null }; // 4.4 real-world projects
  let memoryState = { items: [], neverRecordTopics: [] }; // 4.3 five-category long-term memory
  let companionBrief = null; // 5.0 unified companion partner brief
  let twinState = null; // 4.8 personal growth digital twin
  let evalSummary = null; // 4.6 local AI self-eval summary
  let projectCoachState = null; // 4.9 project coach gap & next action
  let lastLoggedHeroKey = ''; // dedup recommendation 'shown' telemetry
  let companionChat = []; // 5.0 AI partner conversation history
  let companionSending = false;
  let discoverResult = null; // 5.0 3-question direction discovery result
  let syncedProfileOnce = false;
  let strengthCorrections = readStrengthCorrections();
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
  document.body.insertBefore(root, document.body.firstChild);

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

  function connectRealtimeStream() {
    if (sseSource || typeof EventSource === 'undefined') return;
    try {
      const es = new EventSource('/api/growth/stream');
      const scheduleSync = () => {
        if (mode !== 'simple' || document.hidden) return;
        if (sseDebounce) clearTimeout(sseDebounce);
        sseDebounce = setTimeout(() => {
          sseDebounce = null;
          loadAndRender();
        }, 320);
      };
      es.onmessage = scheduleSync;
      es.addEventListener('pulse', scheduleSync);
      es.addEventListener('update', scheduleSync);
      es.addEventListener('session', scheduleSync);
      sseSource = es;
    } catch (err) {
      console.warn('[SimpleMode] SSE unavailable, using fallback poll:', err.message);
    }
  }

  function disconnectRealtimeStream() {
    if (sseDebounce) {
      clearTimeout(sseDebounce);
      sseDebounce = null;
    }
    if (sseSource) {
      sseSource.close();
      sseSource = null;
    }
  }

  document.addEventListener('visibilitychange', () => {
    if (mode === 'simple' && !document.hidden) {
      loadAndRender();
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
            loadAndRender();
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
    const durationMin = Math.max(5, Number(sess.durationMin || sess.estMin) || selectedMinutes);
    const elapsedSec = Math.max(0, Math.floor((Date.now() - startedMs) / 1000));
    const remainSec = Math.max(0, durationMin * 60 - elapsedSec);
    const pct = Math.min(100, Math.round((elapsedSec / (durationMin * 60)) * 100));
    return {
      sessionId: sess.sessionId || '',
      questId: sess.questId,
      title: sess.title || '当前专注',
      durationMin,
      remainSec,
      pct,
    };
  }

  function formatMMSS(sec) {
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }

  function pickTopTasks(dash) {
    const main = (dash && dash.quests && dash.quests.main) || [];
    const daily = (dash && dash.quests && dash.quests.daily) || [];
    const activeMain = main.filter((q) => !q.doneToday);
    const activeDaily = daily.filter((q) => !q.doneToday);
    return [...activeMain, ...activeDaily].slice(0, 4);
  }

  function getCurrentStrength() {
    if (!strengthProfile.primaryId || strengthCorrections[strengthProfile.primaryId]?.action === 'not_my_strength') return null;
    return STRENGTH_CATALOG.find((s) => s.id === strengthProfile.primaryId) || null;
  }

  async function startFocusTask(quest, minutes) {
    const curStrength = getCurrentStrength();
    prepareActiveFocusSteps(curStrength);
    let targetId = quest && quest.id;
    if (!targetId) {
      if (curStrength) {
        await acceptStrengthChallenge(curStrength);
        return;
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
    if (!targetId) return;
    await apiJson('/api/growth/session/start', {
      method: 'POST',
      body: JSON.stringify({ id: targetId, durationMin: minutes }),
    });
    await loadAndRender();
  }

  async function stopFocusSession() {
    await apiJson('/api/growth/session/stop', { method: 'POST', body: '{}' });
    await loadAndRender();
  }

  function recordCompletedRound({ title, rewardMin = 15, artifactId = null, sessionId = '' }) {
    const curStrength = getCurrentStrength();
    const progress = applyStrengthProgressForCompletion(strengthProfile, curStrength, {
      sessionId,
      artifactId: artifactId || '',
    });
    if (progress.incremented) {
      saveStrengthProfile(strengthProfile);
    }
    const safeTitle = String(title || '本轮专注');
    const safeReward = Number(rewardMin || 0);
    const strengthNote = curStrength && progress.incremented
      ? (progress.promoted ? ` · 晋升「${progress.stageLabel}」阶段！` : ` · ${curStrength.name} +1`)
      : '';
    const spoken = progress.promoted && curStrength
      ? `恭喜，你的${curStrength.name}已晋升至${progress.stageLabel}阶段，增加${safeReward}分钟自由时间。`
      : (curStrength && progress.incremented
        ? `已完成${safeTitle}，${curStrength.name}再进一步，增加${safeReward}分钟自由时间。`
        : `已完成${safeTitle}，增加${safeReward}分钟自由时间。`);
    const cerSub = progress.promoted && curStrength
      ? `晋升 · ${progress.stageLabel}`
      : (curStrength && progress.incremented ? `${curStrength.name} · +1` : 'ORDER · ALIGNED');
    triggerCelebration(progress.promoted ? '破壁' : '已证', cerSub, spoken);
    activeFocusSteps = [];
    showUndoNotice(`已完成「${safeTitle}」· +${safeReward} 分钟自由时间${strengthNote}`, artifactId, {
      title: safeTitle,
      strengthId: curStrength ? curStrength.id : '',
      sessionId: sessionId || '',
      counted: progress.incremented,
    });
    return progress;
  }

  async function completeTask(quest) {
    if (!quest || !quest.id) return;
    const res = await apiJson('/api/growth/quests/complete', {
      method: 'POST',
      body: JSON.stringify({ id: quest.id, evidenceType: 'process' }),
    });
    if (res && res.ok && !res.alreadyDone) {
      const artId = res.artifact && res.artifact.id ? res.artifact.id : null;
      recordCompletedRound({
        title: quest.title,
        rewardMin: Number(res.rewardMin ?? quest.rewardMin ?? 15),
        artifactId: artId,
      });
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
    if (q && q.id) {
      await apiJson('/api/growth/session/start', {
        method: 'POST',
        body: JSON.stringify({ id: q.id, durationMin: selectedMinutes }),
      });
    }
    await loadAndRender();
  }

  async function addSimpleTask(rawTitle) {
    const title = String(rawTitle || '').trim();
    if (!title) return;
    await apiJson('/api/growth/quests', {
      method: 'POST',
      body: JSON.stringify({
        kind: 'daily',
        title,
        estMin: selectedMinutes,
        rewardMin: 15,
        rewardExp: 30,
      }),
    });
    await loadAndRender();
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
    localStorage.setItem(STORAGE_ONBOARD_KEY, '1');
    render();
  }

  function startBreakTimer(minutes = 5) {
    breakTotalSec = Math.max(60, minutes * 60);
    breakUntilMs = Date.now() + breakTotalSec * 1000;
    render();
  }

  function stopBreakTimer() {
    breakUntilMs = 0;
    breakTotalSec = 0;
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
              if (settled && settled.ok && !settled.alreadySettled) {
                const rewardMin = Number(settled.rewardMin ?? q.rewardMin ?? 15);
                recordCompletedRound({
                  title: q.title,
                  rewardMin,
                  artifactId: settled.artifact && settled.artifact.id ? settled.artifact.id : null,
                  sessionId: settled.sessionId || live.sessionId || '',
                });
                justFinishedRound = { title: q.title, rewardMin };
              }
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
    const tasks = pickTopTasks(dash);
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
    const autonomy = getAutonomyMode(curCount);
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
      selectedMinutes = proactiveDecision.recommendedDuration;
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
            <span class="simple-brand-sub">专注与优势</span>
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
          <div class="simple-status-badge running">● 专注进行中</div>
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
          ${autonomy.showMicroSteps && activeFocusSteps.length ? `
            <div class="simple-micro-box simple-focus-steps">
              ${activeFocusSteps.map((st, idx) => `
                <button type="button" class="simple-micro-step ${st.done ? 'done' : ''}" data-focus-step="${idx}">
                  <span class="simple-micro-num">${st.done ? '✓' : (idx + 1)}</span>
                  <span>${escText(st.text)}</span>
                </button>
              `).join('')}
            </div>` : ''}
          <div class="simple-hero-actions">
            <button type="button" class="simple-btn-primary" data-simple-act="finish-active">✓ 完成本轮</button>
            <button type="button" class="simple-btn-soft" data-simple-act="stop-active">暂停</button>
          </div>
        </div>`;
    } else if (justFinishedRound) {
      heroHtml = `
        <div class="simple-hero is-break">
          <div class="simple-status-badge running">✓ 本轮已自动结算 · +${justFinishedRound.rewardMin} 分钟自由时间</div>
          <h2 class="simple-hero-title">已完成「${escText(justFinishedRound.title)}」</h2>
          <p class="simple-hero-tip">建议休息 5 分钟恢复专注力；如果状态正好，也可以直接继续。</p>
          <div class="simple-hero-actions">
            <button type="button" class="simple-btn-primary" data-simple-act="start-break-5">🌿 休息 5 分钟</button>
            <button type="button" class="simple-btn-soft" data-simple-act="dismiss-finished">▶ 趁热再推一轮</button>
          </div>
        </div>`;
    } else {
      const autoGoal = strength
        ? buildTranscendenceChallenge(strength, curCount, strengthProfile.highlights).goal
        : '选一件重要的事，开始专注';
      const activeResumeNow = projectsState && projectsState.activeResume;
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
          ${autoBarHtml}
          <div class="simple-duration-row" role="group" aria-label="选择专注时长">
            ${[15, 25, 45].map((m) => `
              <button type="button" class="simple-dur-pill ${effectiveMinutes === m ? 'active' : ''}" data-simple-dur="${m}">${m} 分钟</button>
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
        ? `从近期记录中发现你在「${discovery.topDiscovered.name}」投入突出，建议优先放大这一优势。`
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
                <h3>核心优势：${escText(strength.name)} <span class="simple-mode-pill">${escText(autonomy.label)}</span>${challenge.isBeyond ? ' <span class="simple-auto-tag">★ 突破边界</span>' : ''}</h3>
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

    const tasksHtml = `
      <div class="simple-card">
        <div class="simple-card-head">
          <div>
            <h3>今日清单</h3>
            <p class="simple-card-sub">点击左侧圆圈即可完成，自动累积自由时间</p>
          </div>
          <button type="button" class="simple-link-btn" data-simple-act="reopen-ob">重新引导</button>
        </div>
        <div class="simple-task-list">
          ${tasks.length ? tasks.map((q) => `
            <div class="simple-task-item">
              <button type="button" class="simple-check-btn" data-simple-done="${escText(q.id)}" aria-label="完成：${escText(q.title)}">✓</button>
              <div class="simple-task-body">
                <strong>${escText(q.title)}</strong>
                <span>完成后 +${Number(q.rewardMin || 15)} 分钟自由时间</span>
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
            <input type="text" id="simpleNewTaskInput" class="simple-input" placeholder="输入想做的事，回车添加…" maxlength="60" />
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
          <div class="simple-metric-cell"><strong>${twinCap ? twinCap.aiAssistedCount : 0}</strong><span>待独立复测</span></div>
        </div>
        ${coachAction ? `
          <div style="margin-top:10px;padding-top:10px;border-top:1px solid var(--hairline);display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:12px;">
            <div><strong>项目教练建议：</strong>${escText(coachAction.title)}<div class="simple-card-sub" style="margin:2px 0 0;">${escText(coachAction.reason)}</div></div>
            <button type="button" class="simple-btn-soft" data-simple-act="start-hero">▶ 立即推进</button>
          </div>` : ''}
        ${dueDelayed.length ? `
          <div style="margin-top:10px;display:flex;flex-direction:column;gap:6px;">
            ${dueDelayed.map((d) => `
              <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:12px;">
                <span>第 ${d.intervalDay} 天延迟复测：<strong>${escText(d.title)}</strong></span>
                <button type="button" class="simple-btn-soft" data-delayed-pass="${escText(d.artifactId)}" data-delayed-day="${d.intervalDay}">✓ 独立通过</button>
              </div>
            `).join('')}
          </div>` : ''}
      </div>` : '';

    const todayFooterHtml = `
      ${todayCockpitHtml}
      <div class="simple-footer-summary">
        近 30 天真实产出/掌握/迁移 <strong>${realCount}</strong> 项 · 当前自主阶段：<strong>${escText(autoStageLabel)}</strong>
        · <button type="button" class="simple-link-btn" data-simple-act="toggle-rest-day">${restDayActive ? '已开启今日静默休息（点击取消）' : '今天想休息'}</button>
      </div>`;

    const evalCausal = evalSummary && evalSummary.causalLift && evalSummary.causalLift.overall;
    const fsrsShadow = twinState && twinState.fsrsShadow;
    const evalCardHtml = evalSummary ? `
      <div class="simple-card">
        <div class="simple-card-head">
          <div>
            <h3>AI 自评测与因果校准（4.6 / 4.8）</h3>
            <p class="simple-card-sub">${escText((evalCausal && evalCausal.verdict) || '对照样本积累中')} · ${escText((fsrsShadow && fsrsShadow.verdict) || 'FSRS-7 Shadow 采样中')}</p>
          </div>
        </div>
        <div class="simple-metric-grid">
          <div class="simple-metric-cell"><strong>${evalCausal && evalCausal.netLift != null ? `${Math.round(evalCausal.netLift * 100)}%` : '--'}</strong><span>干预净增益</span></div>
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

    const growthTabHtml = `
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
        ${(projectsState.projects || []).length ? (projectsState.projects || []).slice(0, 4).map((p) => {
          const activeMs = (p.milestones || []).find((m) => m.status === 'active');
          const doneMs = (p.milestones || []).filter((m) => m.status === 'done').length;
          return `
            <div class="simple-list-row">
              <div>
                <strong>${escText(p.title)}</strong>
                <span class="simple-tag-pill is-muted">${doneMs}/${(p.milestones || []).length}</span>
                <div class="simple-card-sub">${escText((p.contextCheckpoint && p.contextCheckpoint.nextConcreteStep) || (activeMs ? activeMs.title : '已完成全部里程碑'))}</div>
              </div>
              <button type="button" class="simple-link-btn" data-export-project="${escText(p.id)}">导出作品集</button>
              ${activeMs ? `<button type="button" class="simple-btn-soft" data-proj-ms-pid="${escText(p.id)}" data-proj-ms-mid="${escText(activeMs.id)}">完成当前阶段</button>` : '<span class="simple-tag-pill">已交付</span>'}
            </div>`;
        }).join('') : '<p class="simple-card-sub">还没有长期项目，先立一个你想真正做出来的现实项目吧。</p>'}
        <div class="simple-input-row" style="margin-top:10px;">
          <input type="text" id="simpleNewProjectInput" class="simple-input" placeholder="新建现实项目（如：独立发布一个小工具）…" maxlength="80" />
          <button type="button" class="simple-btn-soft" data-simple-act="add-project">立项</button>
        </div>
      </div>`;

    const hypPack = buildStrengthHypotheses(dash, strengthProfile, { corrections: strengthCorrections });
    const hypCardsHtml = Object.values(hypPack.hypotheses || {})
      .sort((a, b) => b.score - a.score)
      .slice(0, 4)
      .map((h) => `
        <div class="simple-list-row">
          <div>
            <strong>${escText(h.name)}</strong>
            <span class="simple-tag-pill ${h.status === 'rejected_by_user' ? 'is-muted' : ''}">${h.status === 'rejected_by_user' ? '已忽略' : `可信度 ${Math.round(h.confidence * 100)}%`}</span>
            <div class="simple-card-sub">证据 ${h.evidence.length} 项${h.flowRatio != null ? ` · 心流比 ${Math.round(h.flowRatio * 100)}%` : ''}${h.subNiche ? ` · ${escText(h.subNiche)}` : ''}</div>
          </div>
          <div style="display:flex;gap:6px;">
            <button type="button" class="simple-link-btn" data-corr-id="${escText(h.id)}" data-corr-act="confirm">确认</button>
            <button type="button" class="simple-link-btn" data-corr-id="${escText(h.id)}" data-corr-act="not_my_strength">非优势</button>
          </div>
        </div>`).join('');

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
      ${companionChatHtml}
      ${fiveQuestionsHtml}
      ${experimentsHtml}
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
        ${hypPack.shouldOfferExploration && hypPack.exploreSuggestion ? `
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
      mainBodyHtml = `
        ${undoHtml}
        ${heroHtml}
        <div class="simple-secondary-stack">
          ${tasksHtml}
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
          <span class="simple-brand-sub">个人成长伙伴</span>
        </div>
        <div class="simple-topbar-actions">
          <button type="button" class="simple-play-pill" data-simple-act="start-break-5" title="点击开始 5 分钟安心休息倒计时">自由时间 <strong>${remainMin}</strong> 分钟 · 休 5 分</button>
          <button type="button" class="simple-icon-btn" data-simple-act="toggle-theme" title="切换明暗护眼主题">☀/🌙</button>
          <div class="simple-menu-wrap">
            <button type="button" class="simple-icon-btn ${menuOpen ? 'active' : ''}" data-simple-act="toggle-menu" aria-expanded="${menuOpen ? 'true' : 'false'}" title="更多选项">⋯</button>
            ${menuOpen ? `
              <div class="simple-menu-pop" role="menu">
                <button type="button" class="simple-menu-item" data-simple-act="open-qr">连接手机（扫码）</button>
                <button type="button" class="simple-menu-item" data-simple-act="toggle-voice">${voiceOn ? '关闭语音播报' : '开启语音播报'}</button>
                <button type="button" class="simple-menu-item" data-simple-act="reopen-ob">重新 3 步引导</button>
                <button type="button" class="simple-menu-item" data-simple-act="open-pro">切换专业版</button>
              </div>` : ''}
          </div>
        </div>
      </header>
      ${navTabsHtml}
      <main class="simple-main ${isImmersed ? 'is-immersed' : ''}">
        ${mainBodyHtml}
      </main>
      ${renderQrOverlay()}
      ${renderArchiveOverlay(discovery)}
    `;

    syncCountdownTimer();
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

    const tabId = target.getAttribute('data-simple-tab');
    if (tabId && SIMPLE_NAV_TABS.some((t) => t.id === tabId)) {
      activeTab = tabId;
      render();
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

    const delayedPassId = target.getAttribute('data-delayed-pass');
    if (delayedPassId) {
      const intervalDay = Number(target.getAttribute('data-delayed-day')) || 1;
      await apiJson('/api/growth/capabilities/check', {
        method: 'POST',
        body: JSON.stringify({ artifactId: delayedPassId, intervalDay, passed: true, assistanceLevel: 'independent' }),
      });
      await loadAndRender();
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

    const dur = target.getAttribute('data-simple-dur');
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
    if (act === 'open-pro') {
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
    } else if (act === 'toggle-theme') {
      const btn = document.getElementById('themeBtn');
      if (btn) btn.click();
    } else if (act === 'start-hero' || act === 'done-hero') {
      const resume = projectsState.activeResume;
      let heroTask = pickTopTasks(lastDashboard)[0];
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
        apiJson('/api/eval/recommendation', {
          method: 'POST',
          body: JSON.stringify({ kind: 'hero', event: 'accepted', itemId: (heroTask && heroTask.id) || '' }),
        }).catch((err) => console.warn('[SimpleMode] eval accept skipped:', err.message));
        await startFocusTask(heroTask, selectedMinutes || 25);
      } else if (heroTask) {
        apiJson('/api/eval/recommendation', {
          method: 'POST',
          body: JSON.stringify({ kind: 'hero', event: 'completed', itemId: heroTask.id }),
        }).catch((err) => console.warn('[SimpleMode] eval complete skipped:', err.message));
        await completeTask(heroTask);
      }
    } else if (act === 'finish-active') {
      const activeSess = getActiveSessionInfo(lastDashboard);
      if (activeSess) {
        const settled = await apiJson('/api/growth/session/settle', {
          method: 'POST',
          body: JSON.stringify({ sessionId: activeSess.sessionId, questId: activeSess.questId }),
        });
        if (settled && settled.ok && !settled.alreadySettled) {
          const rewardMin = Number(settled.rewardMin ?? 15);
          recordCompletedRound({
            title: activeSess.title,
            rewardMin,
            artifactId: settled.artifact && settled.artifact.id ? settled.artifact.id : null,
            sessionId: settled.sessionId || activeSess.sessionId || '',
          });
          justFinishedRound = { title: activeSess.title, rewardMin };
        }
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

  async function loadAndRender() {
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
      if (tw && tw.ok) twinState = tw;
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
      const heroKey = (pj && pj.activeResume && pj.activeResume.nextConcreteStep) || (dash && dash.quests && dash.quests.main && dash.quests.main[0] && dash.quests.main[0].title) || '';
      if (heroKey && heroKey !== lastLoggedHeroKey) {
        lastLoggedHeroKey = heroKey;
        apiJson('/api/eval/recommendation', {
          method: 'POST',
          body: JSON.stringify({ kind: 'hero', event: 'shown', itemId: heroKey.slice(0, 60) }),
        }).catch((err) => console.warn('[SimpleMode] eval shown skipped:', err.message));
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
    } catch (err) {
      console.warn('[SimpleMode] dashboard fetch failed:', err.message);
    }
    render();
  }

  applyModeClass();
  if (mode === 'simple') {
    loadAndRender();
  }

  const controller = {
    getMode: () => mode,
    setMode,
    openOnboarding: () => { onboardStep = 1; render(); },
    openQrSync: openQrSyncModal,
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
