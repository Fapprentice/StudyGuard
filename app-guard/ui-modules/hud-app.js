import { focusLoop } from './focus-audio.mjs';
import { applyOrbState, drawOrbFilaments, orbProfile, readOrbSignal, resolveOrbState, subscribeOrbSignal } from './orb-state.mjs';

let STATE = null;
let hudConnected = true;
let hudErrorUntil = 0;
let sharedOrb = readOrbSignal();
let lastOrbState = 'idle';

function renderOrb(now = Date.now()) {
  const hudBox = document.querySelector('.hud');
  const metric = document.querySelector('.metric');
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  sharedOrb = readOrbSignal(now);
  const orbState = resolveOrbState({
    now,
    voice: sharedOrb.voice,
    thinking: sharedOrb.thinking,
    connected: hudConnected && (STATE === null || STATE.ok !== false),
    errorUntil: Math.max(hudErrorUntil, sharedOrb.errorUntil),
    breakUntil: sharedOrb.breakUntil,
    focusing: Boolean(STATE?.activeSession && STATE.activeSession.endAt && !STATE.activeSession.pausedAt),
  });
  applyOrbState([document.documentElement, hudBox], orbState);
  if (orbState === 'focus' && lastOrbState !== 'focus' && metric && !reduced && typeof metric.animate === 'function') {
    metric.animate([{ scale: 1 }, { scale: .89 }, { scale: 1.08 }, { scale: 1 }], 760);
  }
  lastOrbState = orbState;
  return orbState;
}

function fmtMMSS(sec) {
  const s = Math.max(0, Math.floor(sec));
  return String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0');
}

function render() {
  const orbState = renderOrb();
  if (!STATE) return;
  const num = document.getElementById('hudNum');
  const unit = document.getElementById('hudUnit');
  const title = document.getElementById('hudTitle');
  const sub = document.getElementById('hudSub');
  const startBtn = document.getElementById('hudStart');
  const pauseBtn = document.getElementById('hudPause');
  const cancelBtn = document.getElementById('hudCancel');
  const sess = STATE.activeSession;
  const lastTitle = title.textContent;
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const fl = STATE.flowChannel;
  const ch = STATE.chronobiology;

  const arc = document.getElementById('hudRingArc');
  num.classList.toggle('timing', Boolean(sess && sess.endAt));
  if (sess && sess.endAt) {
    const pausedAtMs = sess.pausedAt ? Date.parse(sess.pausedAt) : NaN;
    const isPaused = Number.isFinite(pausedAtMs);
    const refNow = isPaused ? pausedAtMs : Date.now();
    const diff = Math.ceil((Date.parse(sess.endAt) - refNow) / 1000);
    num.textContent = diff > 0 ? fmtMMSS(diff) : '+' + fmtMMSS(-diff);
    unit.textContent = isPaused ? '暂停' : (diff > 0 ? '专注' : '冲刺');
    title.textContent = sess.title || '推进主线中';
    startBtn.hidden = true;
    startBtn.style.display = 'none';
    if (pauseBtn) {
      pauseBtn.hidden = false;
      pauseBtn.textContent = isPaused ? '▶' : '⏸';
      pauseBtn.title = isPaused ? '继续专注' : '暂停专注';
      pauseBtn.setAttribute('aria-label', pauseBtn.title);
      pauseBtn.setAttribute('aria-pressed', String(isPaused));
      pauseBtn.classList.toggle('paused', isPaused);
    }
    if (cancelBtn) cancelBtn.hidden = false;
    if (!isPaused && diff <= 0 && title.dataset.finished !== sess.sessionId) {
      title.dataset.finished = sess.sessionId;
      if (!reduced) document.querySelector('.hud').animate([{filter:'brightness(1)'},{filter:'brightness(1.35)'},{filter:'brightness(1)'}],750);
    }
    if (arc && sess.startedAt) {
      const startMs = Date.parse(sess.startedAt);
      if (!Number.isFinite(startMs)) throw TypeError('专注开始时间无效');
      const pausedMs = Math.max(0, Number(sess.pausedMs) || 0);
      const total = Math.max(60, (Date.parse(sess.endAt) - startMs - pausedMs) / 1000);
      const ratio = Math.max(0, Math.min(1, ((refNow - startMs - pausedMs) / 1000) / total));
      arc.setAttribute('stroke-dashoffset', String((106.8 * (1 - ratio)).toFixed(1)));
      arc.setAttribute('stroke', isPaused ? '#f59e0b' : (diff <= 0 ? '#4ade80' : '#38a8ff'));
    }
  } else {
    const rem = STATE.quota && STATE.quota.remainMin != null ? Math.round(STATE.quota.remainMin) : '--';
    num.textContent = String(rem);
    unit.textContent = '自由';
    const mainTop = STATE.quests?.main?.find(t => t.id === STATE.quests.nextTaskId) || STATE.quests?.main?.[0];
    title.textContent = mainTop ? mainTop.title : `${(STATE.profile && STATE.profile.hostName) || 'StudyGuard'} · Lv.${STATE.hostLevel || 1}`;
    startBtn.hidden = !mainTop;
    startBtn.style.display = mainTop ? 'inline-flex' : 'none';
    if (pauseBtn) pauseBtn.hidden = true;
    if (cancelBtn) cancelBtn.hidden = true;
    if (arc) {
      const pct = (STATE.autopilot && STATE.autopilot.enabled) ? Number(STATE.autopilot.progressPct || 0) : 0;
      arc.setAttribute('stroke-dashoffset', String((106.8 * (1 - pct / 100)).toFixed(1)));
      arc.setAttribute('stroke', '#a5baff');
    }
  }

  const parts = [];
  const rel = STATE.relapseRadar;
  const studyLive = STATE.studyLive || null;
  const quickRec = STATE.quickRecharge || null;
  const shopAff = STATE.shopAffordable || null;
  const remMin = STATE.quota && STATE.quota.remainMin != null ? Math.round(STATE.quota.remainMin) : null;
  const hudBox = document.querySelector('.hud');
  if (title.textContent !== lastTitle && !reduced) title.animate([{opacity:.15,translate:'0 4px'},{opacity:1,translate:'0 0'}],250);
  const chargeFill = document.getElementById('hudChargeFill');
  const charging = Boolean(studyLive && studyLive.learning);
  if (hudBox) {
    hudBox.classList.toggle('shield', false);
    hudBox.classList.toggle('charging', charging);
    const expanded = hudBox.classList.contains('expanded');
    hudBox.style.borderColor = !expanded ? '' : orbState === 'error'
      ? 'rgba(248, 113, 113, 0.78)'
      : (rel && rel.level === 'critical')
        ? 'rgba(217, 119, 6, 0.88)'
        : orbState === 'focus'
          ? 'rgba(56, 168, 255, 0.78)'
          : orbState === 'thinking'
            ? 'rgba(176, 114, 255, 0.74)'
            : orbState === 'listening'
              ? 'rgba(96, 165, 250, 0.78)'
              : (orbState === 'rest' || charging)
                ? 'rgba(74, 222, 128, 0.65)'
                : '';
  }
  if (chargeFill) {
    const pct = charging
      ? Math.max(8, Math.min(100, Math.round(((Number(studyLive.pendingSec) || 0) / 300) * 100)))
      : (STATE.autopilot && STATE.autopilot.enabled ? Number(STATE.autopilot.progressPct || 0) : 0);
    chargeFill.style.width = `${pct}%`;
  }
  if (arc && charging && !sess) {
    const cRatio = Math.max(0.08, Math.min(1, (Number(studyLive.pendingSec) || 0) / 300));
    arc.setAttribute('stroke-dashoffset', String((106.8 * (1 - cRatio)).toFixed(1)));
    arc.setAttribute('stroke', '#4ade80');
  }
  if (charging) {
    const srcMap = { study_page: '学习页', focus_session: '专注', study_app: studyLive.fgApp || '学习应用', physical_desk: '书桌在座' };
    const srcLabel = srcMap[studyLive.source] || '学习中';
    parts.push(`⚡ 充电中(${srcLabel})`);
    if (Number(studyLive.todayEarnedMin) > 0) {
      parts.push(`今日已赚 +${studyLive.todayEarnedMin}分`);
    } else {
      const ratioTxt = Number(studyLive.exchangeRatio || 2).toFixed(1).replace(/\.0$/, '');
      parts.push(`1:${ratioTxt} 兑换中`);
    }
  } else {
    if (rel && rel.level !== 'calm') {
      parts.push('专注度下降');
    } else if (remMin !== null && remMin <= 15 && quickRec && quickRec.remainingToday > 0) {
      parts.push('⚡ 可用 2 分钟速充 +10分');
    } else if (shopAff) {
      parts.push(`🎁 ${STATE.coins || 0}币可兑${String(shopAff.title || '').slice(0, 10)}`);
    } else if (STATE.autopilot && STATE.autopilot.enabled && !sess) {
      parts.push(`自动计时 ${STATE.autopilot.progressPct}%`);
    }
    if (ch && ch.ultradianAlert && parts.length < 2) parts.push('建议休息 5 分钟');
    else if (fl && fl.label && parts.length < 2) parts.push('状态平稳');
  }

  const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  sub.innerHTML = parts.length ? parts.slice(0, 2).map((x, i) => (i === 0 ? `<b>${esc(x)}</b>` : esc(x))).join(' · ') : '运行正常';
}

let dashboardRequest = 0;
async function load() {
  const request = ++dashboardRequest;
  try {
    const r = await fetch('/api/growth/dashboard');
    const dashboard = await r.json();
    if (request !== dashboardRequest) return;
    hudConnected = Boolean(r.ok && dashboard && dashboard.ok !== false);
    if (!hudConnected) hudErrorUntil = Date.now() + 5000;
    STATE = dashboard;
    render();
  } catch (err) {
    console.warn('[hud] dashboard load failed:', err);
    hudConnected = false;
    hudErrorUntil = Date.now() + 5000;
    renderOrb();
  }
}

const picker = document.getElementById('focusPicker');
const choice = document.getElementById('focusTask');
const notice = picker.querySelector('[role=alert]');
const minutes = document.getElementById('focusMinutes');
function focusDuration(index) {
  const durations = [undefined, 15, 25, 45];
  if (!Number.isInteger(index) || index < 0 || index >= durations.length) throw RangeError('专注时长档位无效');
  return durations[index];
}
function updateDuration() {
  const duration = focusDuration(minutes.valueAsNumber);
  const label = duration === undefined ? '任务默认' : duration + ' 分';
  document.getElementById('focusDuration').value = label;
  minutes.setAttribute('aria-valuetext', label);
}
minutes.oninput = updateDuration;
const prevTask = document.getElementById('prevTask');
const nextTask = document.getElementById('nextTask');
function selectTask(step) {
  const tasks = Array.isArray(STATE?.quests?.main) ? STATE.quests.main : [];
  const current = tasks.findIndex(task => task.id === choice.dataset.id);
  const task = tasks[current < 0 ? 0 : (current + step + tasks.length) % tasks.length];
  prevTask.hidden = nextTask.hidden = tasks.length < 2;
  picker.querySelector('[type=submit]').disabled = !task || picker.hasAttribute('aria-busy');
  choice.value = choice.title = task ? task.title : '暂无主线任务';
  if (task) choice.dataset.id = task.id;
  else delete choice.dataset.id;
  notice.textContent = '';
}
prevTask.onclick = () => selectTask(-1);
nextTask.onclick = () => selectTask(1);
document.getElementById('hudStart').onclick = () => {
  choice.dataset.id = STATE.quests.nextTaskId || '';
  selectTask(0);
  updateDuration();
  picker.showModal();
};
document.getElementById('cancelFocus').onclick = () => picker.close();
picker.querySelector('form').onsubmit = async event => {
  event.preventDefault();
  const durationMin = focusDuration(minutes.valueAsNumber);
  const id = choice.dataset.id;
  const mains = Array.isArray(STATE?.quests?.main) ? STATE.quests.main : [];
  if (STATE?.activeSession || !mains.some(m => m.id === id)) {
    selectTask(0);
    notice.textContent = '任务已变化，请重新选择';
    return;
  }
  const submit = event.submitter;
  picker.setAttribute('aria-busy', 'true');
  submit.disabled = true;
  try {
    const response = await fetch('/api/growth/session/start', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, durationMin }),
    });
    const result = await response.json();
    if (!response.ok || !result.ok) throw Error(result.error || response.statusText);
    picker.close();
    await load();
  } catch (err) {
    notice.textContent = err.message;
  } finally {
    picker.removeAttribute('aria-busy');
    submit.disabled = !choice.dataset.id;
  }
};

const play = document.getElementById('hudAudio');
const sound = document.getElementById('sound');
const volume = document.getElementById('volume');
const level = document.getElementById('level');
let ctx, gain, source;

function switchLoop() {
  const next = ctx.createBufferSource();
  next.buffer = focusLoop(ctx, sound.value);
  next.loop = true;
  next.connect(gain);
  next.start();
  source?.stop();
  source = next;
}

function updateVolume() {
  level.value = volume.value + '%';
  if (source) gain.gain.setTargetAtTime(volume.valueAsNumber / 100, ctx.currentTime, .02);
}

function reportAudio(error) {
  console.error('[hud] audio', error);
  play.title = '音频错误：' + error.message;
  level.value = '错误';
}

try {
  const saved = localStorage.getItem('hud.sound');
  const percent = localStorage.getItem('hud.volume');
  if (saved !== null) {
    if (![...sound.options].some(o => o.value === saved)) throw new Error('无效音源');
    sound.value = saved;
  }
  if (percent !== null) {
    if (!/^(100|[1-9]?\d)$/.test(percent)) throw new Error('无效音量');
    volume.value = percent;
  }
  updateVolume();
} catch (error) { reportAudio(error); }

volume.oninput = updateVolume;
volume.onchange = () => {
  try { localStorage.setItem('hud.volume', volume.value); }
  catch (error) { reportAudio(error); }
};
sound.onchange = () => {
  try {
    if (source) switchLoop();
    localStorage.setItem('hud.sound', sound.value);
  } catch (error) { reportAudio(error); }
};

play.onclick = async () => {
  play.disabled = true;
  try {
    if (source) {
      source.stop();
      source = null;
      await ctx.suspend();
    } else {
      if (!ctx) {
        ctx = new window.AudioContext();
        gain = ctx.createGain();
        gain.connect(ctx.destination);
      }
      gain.gain.cancelScheduledValues(0);
      gain.gain.value = volume.valueAsNumber / 100;
      await ctx.resume();
      switchLoop();
    }
    play.title = source ? '停止专注音乐' : '播放专注音乐';
    updateVolume();
  } catch (error) { reportAudio(error); }
  finally {
    play.disabled = false;
    play.classList.toggle('on', Boolean(source));
    play.setAttribute('aria-pressed', String(Boolean(source)));
    play.textContent = source ? '■' : '♪';
  }
};

document.getElementById('hudClose').addEventListener('click', () => window.close());
const hudPauseBtn = document.getElementById('hudPause');
const hudCancelBtn = document.getElementById('hudCancel');
let sessionControlBusy = false;
async function mutateSession(endpoint) {
  const sessionId = STATE?.activeSession?.sessionId;
  if (!sessionId || sessionControlBusy) return;
  sessionControlBusy = true;
  if (hudPauseBtn) hudPauseBtn.disabled = true;
  if (hudCancelBtn) hudCancelBtn.disabled = true;
  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId }),
    });
    const data = await res.json();
    if (!res.ok || !data.ok) throw Error(data.error || res.statusText);
    await load();
  } catch (err) {
    console.warn('[hud] session action failed:', err);
    await load();
  } finally {
    sessionControlBusy = false;
    if (hudPauseBtn) hudPauseBtn.disabled = false;
    if (hudCancelBtn) hudCancelBtn.disabled = false;
  }
}
if (hudPauseBtn) {
  hudPauseBtn.addEventListener('click', () => {
    const paused = Boolean(STATE?.activeSession?.pausedAt);
    void mutateSession(paused ? '/api/growth/session/resume' : '/api/growth/session/pause');
  });
}
if (hudCancelBtn) {
  hudCancelBtn.addEventListener('click', () => {
    void mutateSession('/api/growth/session/stop');
  });
}
subscribeOrbSignal((next) => {
  sharedOrb = next;
  render();
});
renderOrb();
load();
const renderTimer = setInterval(() => { if (!document.hidden) render(); }, 1000);
const loadTimer = setInterval(() => { if (!document.hidden) load(); }, 30000);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) {
    render();
    load();
  }
});

(function connectHudPulse() {
  if (typeof EventSource === 'undefined') return;
  let es = null;
  let retryMs = 2000;
  let timer = null;
  function closeStream() {
    clearTimeout(timer);
    timer = null;
    if (es) {
      try { es.close(); } catch (err) { console.warn('[hud] sse close failed:', err); }
      es = null;
    }
  }
  function open() {
    closeStream();
    try {
      es = new EventSource('/api/growth/stream');
      es.onopen = () => { retryMs = 2000; };
      es.addEventListener('pulse', () => { retryMs = 2000; load(); });
      es.onerror = () => {
        closeStream();
        timer = setTimeout(open, retryMs);
        retryMs = Math.min(30000, Math.round(retryMs * 1.8));
      };
    } catch (err) {
      console.warn('[hud] sse open failed:', err);
    }
  }
  open();
  window.addEventListener('pagehide', () => {
    clearInterval(renderTimer);
    clearInterval(loadTimer);
    closeStream();
  }, { once: true });
})();

// Hover-to-expand floating orb mode (OS cursor-tracked in Electron, DOM hover fallback in browser)
(function initHudHoverExpand() {
  const hudBox = document.querySelector('.hud');
  const metric = document.querySelector('.metric');
  if (!hudBox || !metric) return;
  let expanded = false;
  let pinned = false;
  let pointerDown = false;
  let soundMenuOpen = false;
  let fallbackTimer = null;

  const applyExpanded = (next) => {
    if (expanded === next) return;
    expanded = next;
    hudBox.classList.toggle('expanded', next);
    if (next) render();
    else hudBox.style.borderColor = '';
  };

  const syncPin = () => {
    const next = Boolean(picker.open || pointerDown || soundMenuOpen);
    if (pinned === next) return;
    pinned = next;
    window.dispatchEvent(new Event(next ? 'sg-hud-pin-on' : 'sg-hud-pin-off'));
  };

  window.addEventListener('sg-hud-expand', () => applyExpanded(true));
  window.addEventListener('sg-hud-collapse', () => applyExpanded(false));

  // Keep expanded while modal dialog, slider drag, or native select popup is active
  const origShowModal = picker.showModal.bind(picker);
  picker.showModal = () => { origShowModal(); syncPin(); };
  picker.addEventListener('close', syncPin);

  volume.addEventListener('pointerdown', () => { pointerDown = true; syncPin(); });
  window.addEventListener('pointerup', () => { if (pointerDown) { pointerDown = false; syncPin(); } });
  window.addEventListener('pointercancel', () => { if (pointerDown) { pointerDown = false; syncPin(); } });

  sound.addEventListener('mousedown', () => { soundMenuOpen = true; syncPin(); });
  sound.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape') {
      soundMenuOpen = false;
      sound.blur();
      syncPin();
    } else if (ev.key === ' ' || ev.key === 'Enter' || ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
      soundMenuOpen = true;
      syncPin();
    }
  });
  sound.addEventListener('change', () => {
    soundMenuOpen = false;
    sound.blur();
    syncPin();
  });
  sound.addEventListener('blur', () => {
    if (soundMenuOpen) { soundMenuOpen = false; syncPin(); }
  });
  hudBox.addEventListener('pointermove', () => {
    if (soundMenuOpen) { soundMenuOpen = false; syncPin(); }
  });
  window.addEventListener('blur', () => {
    if (pointerDown || soundMenuOpen) {
      pointerDown = false;
      soundMenuOpen = false;
      syncPin();
    }
  });

  // Fallback for direct browser preview (non-Electron)
  if (!/Electron/i.test(navigator.userAgent)) {
    const enter = () => { clearTimeout(fallbackTimer); applyExpanded(true); };
    const leave = () => {
      clearTimeout(fallbackTimer);
      fallbackTimer = setTimeout(() => { if (!pinned) applyExpanded(false); }, 800);
    };
    hudBox.addEventListener('pointerenter', enter);
    hudBox.addEventListener('pointerleave', leave);
    picker.addEventListener('close', leave);
  }
})();

// Live 3D ribbon-filament canvas matching the Home Aurora orb
(function initHudOrbCanvas() {
  const canvas = document.getElementById('hudOrbCanvas');
  if (!canvas || typeof canvas.getContext !== 'function') return;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  let rafId = 0;
  let last = 0;
  let phase = 0;

  const drawFrame = (now) => {
    if (now - last >= 1000 / 30) {
      const profile = orbProfile(lastOrbState);
      phase += Math.min(80, Math.max(0, now - last)) * profile.speed;
      last = now;
      drawOrbFilaments(ctx, phase, 0, profile.hue, { size: canvas.width, step: 4 });
    }
    rafId = requestAnimationFrame(drawFrame);
  };

  const syncLoop = () => {
    cancelAnimationFrame(rafId);
    rafId = 0;
    if (document.hidden) return;
    if (reduceMotion.matches) {
      const profile = orbProfile(lastOrbState);
      drawOrbFilaments(ctx, phase, 0, profile.hue, { size: canvas.width, step: 4 });
      return;
    }
    last = performance.now();
    rafId = requestAnimationFrame(drawFrame);
  };

  syncLoop();
  document.addEventListener('visibilitychange', syncLoop);
  reduceMotion.addEventListener('change', syncLoop);
  window.addEventListener('pagehide', () => cancelAnimationFrame(rafId), { once: true });
})();
