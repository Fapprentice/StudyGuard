import { focusLoop } from './focus-audio.mjs';

let STATE = null;
let PROACTIVE = null;

function fmtMMSS(sec) {
  const s = Math.max(0, Math.floor(sec));
  return String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0');
}

function render() {
  if (!STATE) return;
  const num = document.getElementById('hudNum');
  const unit = document.getElementById('hudUnit');
  const title = document.getElementById('hudTitle');
  const sub = document.getElementById('hudSub');
  const startBtn = document.getElementById('hudStart');
  const sess = STATE.activeSession;
  const lastTitle = title.textContent;
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const coh = STATE.attentionCoherence;
  const fl = STATE.flowChannel;
  const ch = STATE.chronobiology;

  const arc = document.getElementById('hudRingArc');
  if (sess && sess.endAt) {
    const diff = Math.round((Date.parse(sess.endAt) - Date.now()) / 1000);
    num.textContent = diff >= 0 ? fmtMMSS(diff) : '+' + fmtMMSS(-diff);
    unit.textContent = diff >= 0 ? '专注' : '冲刺';
    title.textContent = sess.title || '推进主线中';
    startBtn.style.display = 'none';
    if (diff <= 0 && title.dataset.finished !== sess.sessionId) {
      title.dataset.finished = sess.sessionId;
      if (!reduced) document.querySelector('.hud').animate([{filter:'brightness(1)'},{filter:'brightness(1.35)'},{filter:'brightness(1)'}],750);
    }
    if (arc && sess.startedAt) {
      const startMs = Date.parse(sess.startedAt);
      if (!Number.isFinite(startMs)) throw TypeError('专注开始时间无效');
      const total = Math.max(60, (Date.parse(sess.endAt) - startMs) / 1000);
      const ratio = Math.max(0, Math.min(1, ((Date.now() - startMs) / 1000) / total));
      arc.setAttribute('stroke-dashoffset', String((106.8 * (1 - ratio)).toFixed(1)));
      arc.setAttribute('stroke', diff < 0 ? '#4ade80' : '#a5baff');
    }
  } else {
    const rem = STATE.quota && STATE.quota.remainMin != null ? Math.round(STATE.quota.remainMin) : '--';
    num.textContent = String(rem);
    unit.textContent = '自由';
    const mainTop = STATE.quests && STATE.quests.main && STATE.quests.main[0];
    title.textContent = mainTop ? mainTop.title : `${(STATE.profile && STATE.profile.hostName) || 'StudyGuard'} · Lv.${STATE.hostLevel || 1}`;
    startBtn.style.display = mainTop ? 'inline-flex' : 'none';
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
    const shielded = !!(PROACTIVE && PROACTIVE.interruptibility && PROACTIVE.interruptibility.allowImmediate === false);
    hudBox.classList.toggle('shield', shielded);
    hudBox.classList.toggle('charging', charging);
    hudBox.style.borderColor = (rel && rel.level === 'critical')
      ? 'rgba(217, 119, 6, 0.88)'
      : (charging || shielded ? 'rgba(74, 222, 128, 0.65)' : 'rgba(153, 179, 255, 0.52)');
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
    if (PROACTIVE && PROACTIVE.deferredCount > 0) {
      parts.push(`${PROACTIVE.deferredCount} 条待看提醒`);
    } else if (PROACTIVE && PROACTIVE.interruptibility && PROACTIVE.interruptibility.allowImmediate === false) {
      parts.push('专注免打扰');
    }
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

async function load() {
  try {
    const [r, pr] = await Promise.all([
      fetch('/api/growth/dashboard'),
      fetch('/api/proactive/state').catch(() => null),
    ]);
    STATE = await r.json();
    if (pr && pr.ok) PROACTIVE = await pr.json();
    render();
  } catch (err) {
    console.warn('[hud] dashboard load failed:', err);
  }
}

const picker = document.getElementById('focusPicker');
const choice = document.getElementById('focusTask');
const notice = picker.querySelector('[role=alert]');
document.getElementById('hudStart').onclick = () => {
  notice.textContent = '';
  choice.replaceChildren(new window.Option('选择专注任务', ''), ...STATE.quests.main.map(m => new window.Option(m.title, m.id)));
  picker.showModal();
};
document.getElementById('cancelFocus').onclick = () => picker.close();
picker.querySelector('form').onsubmit = async event => {
  event.preventDefault();
  const duration = document.getElementById('focusMinutes').value;
  if (STATE.activeSession || !STATE.quests.main.some(m => m.id === choice.value)) {
    notice.textContent = '任务已变化，请重新选择';
    return;
  }
  const submit = event.submitter;
  submit.disabled = true;
  try {
    const response = await fetch('/api/growth/session/start', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: choice.value, durationMin: duration ? Number(duration) : undefined }),
    });
    const result = await response.json();
    if (!response.ok || !result.ok) throw Error(result.error || response.statusText);
    picker.close();
    await load();
  } catch (err) {
    notice.textContent = err.message;
  } finally {
    submit.disabled = false;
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
load();
setInterval(render, 1000);
setInterval(load, 30000);

(function connectHudPulse() {
  if (typeof EventSource === 'undefined') return;
  let es = null;
  let retryMs = 2000;
  let timer = null;
  function open() {
    if (es) {
      try { es.close(); } catch (err) { console.warn('[hud] sse close failed:', err); }
      es = null;
    }
    try {
      es = new EventSource('/api/growth/stream');
      es.onopen = () => { retryMs = 2000; };
      es.addEventListener('pulse', () => { retryMs = 2000; load(); });
      es.onerror = () => {
        if (es) {
          try { es.close(); } catch (err) { console.warn('[hud] sse close on error failed:', err); }
          es = null;
        }
        clearTimeout(timer);
        timer = setTimeout(open, retryMs);
        retryMs = Math.min(30000, Math.round(retryMs * 1.8));
      };
    } catch (err) {
      console.warn('[hud] sse open failed:', err);
    }
  }
  open();
})();
