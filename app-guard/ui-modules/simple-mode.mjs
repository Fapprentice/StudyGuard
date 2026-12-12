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
  timeDecayWeight,
  resolveStrengthFrontier,
  analyzeRealStrengths,
  buildTranscendenceChallenge,
};

const STORAGE_MODE_KEY = 'sg_ui_mode_v4';
const STORAGE_STRENGTH_KEY = 'sg_strength_profile_v1';
const STORAGE_VOICE_KEY = 'sg_simple_voice_v1';
const STORAGE_ONBOARD_KEY = 'sg_simple_onboard_v1';
const STORAGE_DURATION_KEY = 'sg_simple_duration_v1';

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
  let menuOpen = false;
  let activeFocusSteps = []; // auto-shown 3 micro-steps during active focus
  let breakUntilMs = 0;
  let breakTotalSec = 0;
  let lastDashboard = null;
  let lastProactive = null;
  let frontierState = null; // persisted era-frontier pack from /api/growth/strength-frontier
  let frontierRefreshing = false;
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
      strengthId: lastUndo.strengthId || strengthProfile.primaryId || 'create',
      title: lastUndo.title || '专注完成',
      tag,
      at: new Date().toISOString(),
    });
    strengthProfile.highlights = list.slice(0, 30);
    saveStrengthProfile(strengthProfile);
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
    if (!strengthProfile.primaryId) return null;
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
    const primary = getCurrentStrength() || discovery.topDiscovered || STRENGTH_CATALOG[0];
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
    const discovery = analyzeRealStrengths(dash, strengthProfile);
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
      const heroTitle = proactiveDecision.kind === 'suggest-break'
        ? '先休息 5 分钟，让精力回满'
        : (primaryTask ? primaryTask.title : autoGoal);
      const heroTip = proactiveDecision.reason;
      const primaryAct = proactiveDecision.kind === 'suggest-break' ? 'start-break-5' : 'start-hero';
      const primaryLabel = proactiveDecision.kind === 'suggest-break'
        ? '🌿 立刻休息 5 分钟'
        : (primaryTask ? `▶ 开始专注 ${effectiveMinutes} 分钟` : `▶ 开始优势练习 ${effectiveMinutes} 分钟`);
      const canDismissCue = proactiveDecision.kind === 'suggest-break' || proactiveDecision.kind === 'resume';
      const autoBarHtml = proactiveDecision.autopilotPct > 0 ? `
        <div class="simple-autopilot-bar" title="后台无感专注正在自动累计，满 100% 将自动入账">
          <div class="simple-autopilot-fill" style="width:${proactiveDecision.autopilotPct}%"></div>
        </div>` : '';
      heroHtml = `
        <div class="simple-hero ${proactiveDecision.kind === 'suggest-break' ? 'is-break' : ''}">
          <div class="simple-badge-row">
            <div class="simple-status-badge ${proactiveDecision.kind === 'autopilot-live' || proactiveDecision.kind === 'suggest-break' ? 'running' : ''}">${escText(proactiveDecision.badge)}</div>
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
            ${primaryTask && proactiveDecision.kind !== 'suggest-break' ? '<button type="button" class="simple-btn-soft" data-simple-act="done-hero">✓ 标记已完成</button>' : ''}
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

    root.innerHTML = `
      <header class="simple-topbar">
        <div class="simple-brand">
          <span class="simple-brand-dot"></span>
          <strong>StudyGuard</strong>
          <span class="simple-brand-sub">专注与优势</span>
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
      <main class="simple-main ${isImmersed ? 'is-immersed' : ''}">
        ${undoHtml}
        ${heroHtml}
        <div class="simple-secondary-stack">
          ${strengthHtml}
          ${tasksHtml}
        </div>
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

    const hlTag = target.getAttribute('data-hl-tag');
    if (hlTag) {
      recordHighlightTag(hlTag);
      return;
    }

    const dismissCue = target.getAttribute('data-dismiss-cue');
    if (dismissCue) {
      dismissedProactiveKind = dismissCue;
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
    } else if (act === 'start-hero') {
      const top = pickTopTasks(lastDashboard)[0] || null;
      await startFocusTask(top, selectedMinutes || 25);
    } else if (act === 'done-hero') {
      const top = pickTopTasks(lastDashboard)[0] || null;
      if (top) await completeTask(top);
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
      const discovery = analyzeRealStrengths(lastDashboard, strengthProfile);
      const primary = getCurrentStrength() || discovery.topDiscovered || STRENGTH_CATALOG[0];
      exportStrengthCardPng(primary, discovery, strengthProfile);
    } else if (act === 'open-archive') {
      archiveModalOpen = true;
      render();
    } else if (act === 'close-archive') {
      archiveModalOpen = false;
      render();
    } else if (act === 'archive-challenge') {
      const discovery = analyzeRealStrengths(lastDashboard, strengthProfile);
      const s = getCurrentStrength() || discovery.topDiscovered || STRENGTH_CATALOG[0];
      archiveModalOpen = false;
      if (s) await acceptStrengthChallenge(s);
    } else if (act === 'accept-challenge') {
      const s = getCurrentStrength();
      if (s) await acceptStrengthChallenge(s);
    } else if (act === 'undo-last') {
      await undoLastCompletion();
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

  async function loadAndRender() {
    try {
      const [dash, pr, fr] = await Promise.all([
        apiJson('/api/growth/dashboard'),
        apiJson('/api/proactive/state').catch((err) => {
          console.warn('[SimpleMode] proactive state skipped:', err.message);
          return null;
        }),
        apiJson('/api/growth/strength-frontier').catch((err) => {
          console.warn('[SimpleMode] frontier fetch skipped:', err.message);
          return null;
        }),
      ]);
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
