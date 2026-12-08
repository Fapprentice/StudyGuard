let STATE = null;
let PROACTIVE = null;
let audioCtx = null;
let audioOn = false;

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
    if (arc && sess.startedAt) {
      const total = Math.max(60, (Date.parse(sess.endAt) - sess.startedAt) / 1000);
      const ratio = Math.max(0, Math.min(1, ((Date.now() - sess.startedAt) / 1000) / total));
      arc.setAttribute('stroke-dashoffset', String((106.8 * (1 - ratio)).toFixed(1)));
      arc.setAttribute('stroke', diff < 0 ? '#4ade80' : '#d9b36c');
    }
  } else {
    const rem = STATE.quota && STATE.quota.remainMin != null ? Math.round(STATE.quota.remainMin) : '--';
    num.textContent = String(rem);
    unit.textContent = '余量';
    const mainTop = STATE.quests && STATE.quests.main && STATE.quests.main[0];
    title.textContent = mainTop ? mainTop.title : `${(STATE.profile && STATE.profile.hostName) || '宿主'} · Lv.${STATE.hostLevel || 1}`;
    startBtn.style.display = mainTop ? 'inline-flex' : 'none';
    if (arc) {
      const pct = (STATE.autopilot && STATE.autopilot.enabled) ? Number(STATE.autopilot.progressPct || 0) : 0;
      arc.setAttribute('stroke-dashoffset', String((106.8 * (1 - pct / 100)).toFixed(1)));
      arc.setAttribute('stroke', '#d9b36c');
    }
  }

  const parts = [];
  const rel = STATE.relapseRadar;
  const dopa = STATE.dopamineBaseline;
  const hudBox = document.querySelector('.hud');
  if (hudBox) {
    const shielded = !!(PROACTIVE && PROACTIVE.interruptibility && PROACTIVE.interruptibility.allowImmediate === false);
    hudBox.classList.toggle('shield', shielded);
    hudBox.style.borderColor = (rel && rel.level === 'critical')
      ? 'rgba(217, 119, 6, 0.88)'
      : (shielded ? 'rgba(74, 222, 128, 0.55)' : 'rgba(217, 179, 108, 0.52)');
  }
  if (PROACTIVE && PROACTIVE.deferredCount > 0) {
    parts.push(`待阅 ${PROACTIVE.deferredCount} 条`);
  } else if (PROACTIVE && PROACTIVE.interruptibility && PROACTIVE.interruptibility.allowImmediate === false) {
    parts.push('心流静默保护');
  }
  if (rel && rel.level !== 'calm') {
    parts.push(`⚠ 心魔 ${rel.hazardScore}%`);
  } else if (STATE.autopilot && STATE.autopilot.enabled && !sess) {
    parts.push(`无感托管 ${STATE.autopilot.progressPct}%`);
  } else if (STATE.readiness && STATE.readiness.score != null) {
    parts.push(`状态估算 ${STATE.readiness.score}`);
  }
  if (STATE.coins != null) parts.push(`◈ ${STATE.coins}币`);
  if (dopa) parts.push(dopa.insufficientData ? '节律待采样' : `行为估分 ${dopa.score}/100`);
  if (ch && ch.ultradianAlert) parts.push('⚡ 超日休整');
  else if (STATE.activeBuffs && STATE.activeBuffs.totalBonusPct > 0) parts.push(`✦ 共鸣 +${STATE.activeBuffs.totalBonusPct}%`);
  else if (fl && fl.label) parts.push(fl.label);
  if (coh && coh.label) parts.push(coh.label);

  const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  sub.innerHTML = parts.length ? parts.map((x, i) => (i === 0 ? `<b>${esc(x)}</b>` : esc(x))).join(' · ') : '系统静默守望中';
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

document.getElementById('hudStart').addEventListener('click', async () => {
  const mainTop = STATE && STATE.quests && STATE.quests.main && STATE.quests.main[0];
  if (!mainTop) return;
  try {
    await fetch('/api/growth/session/start', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: mainTop.id }),
    });
    await load();
  } catch (err) {
    console.warn('[hud] start session failed:', err);
  }
});

document.getElementById('hudAudio').addEventListener('click', () => {
  const btn = document.getElementById('hudAudio');
  if (audioOn && audioCtx) {
    try { audioCtx.close(); } catch (err) { console.warn('[hud] audio close failed:', err); }
    audioCtx = null;
    audioOn = false;
    btn.classList.remove('on');
    return;
  }
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    audioCtx = new AC();
    const oscL = audioCtx.createOscillator();
    const oscR = audioCtx.createOscillator();
    const g = audioCtx.createGain();
    oscL.frequency.value = 200;
    oscR.frequency.value = 240;
    g.gain.value = 0.02;
    if (audioCtx.createStereoPanner) {
      const pL = audioCtx.createStereoPanner();
      const pR = audioCtx.createStereoPanner();
      pL.pan.value = -0.9;
      pR.pan.value = 0.9;
      oscL.connect(pL);
      pL.connect(g);
      oscR.connect(pR);
      pR.connect(g);
    } else {
      oscL.connect(g);
      oscR.connect(g);
    }
    g.connect(audioCtx.destination);
    oscL.start();
    oscR.start();
    audioOn = true;
    btn.classList.add('on');
  } catch (err) {
    console.warn('[hud] audio init failed:', err);
  }
});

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
