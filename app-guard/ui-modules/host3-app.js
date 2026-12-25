    let STATE = null;
    let activeQuestId = null;
    let editorMode = { id: null, kind: 'main' };
    let runningSession = null;
    let timerHandle = null;
    let feynmanState = { question: '', passed: false, token: '', title: '' };
    let lastAiSuggestions = [];

    async function api(url, opts = {}) {
      const res = await fetch(url, { headers: { 'Content-Type': 'application/json' }, ...opts });
      return res.json();
    }
    function esc(s) {
      return String(s || '').replace(/[&<>"']/g, (c) => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c]));
    }
    function fmtTime(iso) {
      if (!iso) return '';
      const d = new Date(iso);
      return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
    }
    function fmtClock(sec) {
      const s = Math.max(0, Math.floor(sec));
      return String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0');
    }
    // 顶部通知单槽位管理器：无论何种通知，同一时间严格只显示 1 条
    let activeToastTimer = null;
    function mountSingleToast(el, ms = 1800) {
      const host = document.getElementById('toastHost');
      if (!host) return null;
      if (activeToastTimer) {
        clearTimeout(activeToastTimer);
        activeToastTimer = null;
      }
      host.replaceChildren(el);
      const dismiss = () => {
        if (activeToastTimer) {
          clearTimeout(activeToastTimer);
          activeToastTimer = null;
        }
        if (el.parentNode === host) el.remove();
      };
      const schedule = (delay) => {
        if (activeToastTimer) clearTimeout(activeToastTimer);
        activeToastTimer = setTimeout(dismiss, delay);
      };
      schedule(ms);
      const hasActionControls = Boolean(el.querySelector && el.querySelector('button, a, input, select, textarea'));
      if (hasActionControls) {
        function pause() {
          clearTimeout(activeToastTimer);
          activeToastTimer = null;
        }
        function resume() {
          if (el.parentNode === host && !el.matches(':hover,:focus-within')) schedule(Math.min(ms, 1500));
        }
        el.addEventListener('mouseenter', pause);
        el.addEventListener('focusin', pause);
        el.addEventListener('mouseleave', resume);
        el.addEventListener('focusout', () => window.queueMicrotask(resume));
      } else {
        el.addEventListener('click', dismiss, { once: true });
      }
      return host;
    }

    // Smooth numeric counter interpolation (respects prefers-reduced-motion)
    function tweenNumberText(el, targetNum, fmt) {
      if (!el) return;
      if (!Number.isFinite(targetNum)) { el.textContent = fmt('--'); return; }
      const reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      const prev = Number(el.dataset.numVal);
      el.dataset.numVal = String(targetNum);
      if (reduced || !Number.isFinite(prev) || prev === targetNum) {
        el.textContent = fmt(targetNum);
        return;
      }
      if (el.id === 'coinsBox' && targetNum > prev) motion(el,[{scale:1},{scale:1.15,color:'#cf911e'},{scale:1}],500);
      const start = performance.now();
      const dur = 450;
      const step = (now) => {
        if (Number(el.dataset.numVal) !== targetNum) return;
        const p = Math.min(1, (now - start) / dur);
        const eased = 1 - ((1 - p) ** 3);
        el.textContent = fmt(Math.round(prev + (targetNum - prev) * eased));
        if (p < 1) requestAnimationFrame(step);
      };
      requestAnimationFrame(step);
    }

    // Global delegated pointer-aware sheen & subtle 3D tilt (1 passive listener + rAF throttle for all static & dynamic cards)
    const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
    (function initGlobalCardSheen() {
      const SEL = '.card, .briefing, .quest-main, .realm-banner, .desk-growth, .growth-week, .library article, #deskAnswer';
      let rafId = 0;
      let pendingEv = null;
      let activeCard = null;
      function resetTilt(el) {
        if (!el) return;
        el.style.setProperty('--tilt-x', '0deg');
        el.style.setProperty('--tilt-y', '0deg');
      }
      document.addEventListener('pointermove', (ev) => {
        if (reduceMotion.matches || ev.pointerType === 'touch') return;
        pendingEv = ev;
        if (rafId) return;
        rafId = requestAnimationFrame(() => {
          rafId = 0;
          const e = pendingEv;
          if (!e || !e.target || typeof e.target.closest !== 'function') return;
          const card = e.target.closest(SEL);
          if (activeCard && activeCard !== card) resetTilt(activeCard);
          activeCard = card;
          if (!card) return;
          const rect = card.getBoundingClientRect();
          if (rect.width <= 0 || rect.height <= 0) return;
          const x = e.clientX - rect.left;
          const y = e.clientY - rect.top;
          card.style.setProperty('--mx', `${Math.round(x)}px`);
          card.style.setProperty('--my', `${Math.round(y)}px`);
          const nx = Math.max(-1, Math.min(1, (x / rect.width) * 2 - 1));
          const ny = Math.max(-1, Math.min(1, (y / rect.height) * 2 - 1));
          card.style.setProperty('--tilt-x', `${(nx * 2.2).toFixed(2)}deg`);
          card.style.setProperty('--tilt-y', `${(-ny * 2.2).toFixed(2)}deg`);
        });
      }, { passive: true });
      document.addEventListener('pointerleave', () => {
        resetTilt(activeCard);
        activeCard = null;
      });
    })();

    // Simey / Linxiang 风格 3D 弹簧全息镭射奖励卡片交互引擎（仅激活中卡片运行 rAF，静止零消耗）
    (function initRewardHoloCards() {
      const springInteract = { stiffness: 0.066, damping: 0.25 };
      const springReturn = { stiffness: 0.01, damping: 0.06 };
      const controllers = new WeakMap();

      function createSpring(initial) {
        const current = { ...initial };
        const target = { ...initial };
        const velocity = {};
        for (const k of Object.keys(initial)) velocity[k] = 0;
        return {
          current,
          target,
          velocity,
          set(next) {
            for (const k of Object.keys(next)) target[k] = next[k];
          },
          step(cfg, dtScale) {
            let moving = false;
            const stepDt = Math.min(2.2, Math.max(0.35, dtScale));
            for (const k of Object.keys(current)) {
              const delta = target[k] - current[k];
              velocity[k] = (velocity[k] + delta * cfg.stiffness * stepDt) * Math.pow(1 - cfg.damping, stepDt);
              current[k] += velocity[k] * stepDt;
              if (Math.abs(delta) > 0.01 || Math.abs(velocity[k]) > 0.01) {
                moving = true;
              } else {
                current[k] = target[k];
                velocity[k] = 0;
              }
            }
            return moving;
          },
        };
      }

      function getController(card) {
        let ctrl = controllers.get(card);
        if (ctrl) return ctrl;
        const rotator = card.querySelector('.reward-holo__rotator');
        if (!rotator) return null;
        const rotation = createSpring({ x: 0, y: 0 });
        const background = createSpring({ x: 50, y: 50 });
        const pointer = createSpring({ x: 50, y: 50, intensity: 0, scale: 1 });
        let rafId = 0;
        let lastTs = 0;
        let cfg = springInteract;

        function applyVisuals() {
          const rx = rotation.current.x;
          const ry = rotation.current.y;
          const px = pointer.current.x;
          const py = pointer.current.y;
          const dist = Math.min(1, Math.hypot((px - 50) / 50, (py - 50) / 50));
          rotator.style.setProperty('--tilt-lr', `${rx.toFixed(2)}deg`);
          rotator.style.setProperty('--tilt-ud', `${ry.toFixed(2)}deg`);
          rotator.style.setProperty('--tilt-lr-num', rx.toFixed(2));
          rotator.style.setProperty('--tilt-ud-num', ry.toFixed(2));
          rotator.style.setProperty('--bg-x', `${background.current.x.toFixed(2)}%`);
          rotator.style.setProperty('--bg-y', `${background.current.y.toFixed(2)}%`);
          rotator.style.setProperty('--pointer-x', `${px.toFixed(2)}%`);
          rotator.style.setProperty('--pointer-y', `${py.toFixed(2)}%`);
          rotator.style.setProperty('--pointer-from-center', dist.toFixed(3));
          rotator.style.setProperty('--pointer-from-left', (px / 100).toFixed(3));
          rotator.style.setProperty('--pointer-from-top', (py / 100).toFixed(3));
          rotator.style.setProperty('--card-opacity', Math.max(0, Math.min(1, pointer.current.intensity)).toFixed(3));
          rotator.style.setProperty('--holo-scale', pointer.current.scale.toFixed(4));
        }

        function tick(ts) {
          if (!card.isConnected) {
            rafId = 0;
            return;
          }
          const dtScale = lastTs ? (ts - lastTs) / 16.667 : 1;
          lastTs = ts;
          const m1 = rotation.step(cfg, dtScale);
          const m2 = background.step(cfg, dtScale);
          const m3 = pointer.step(cfg, dtScale);
          applyVisuals();
          if (m1 || m2 || m3) {
            rafId = requestAnimationFrame(tick);
          } else {
            rafId = 0;
            lastTs = 0;
            if (pointer.target.intensity === 0) card.removeAttribute('data-holo-active');
          }
        }

        function ensureLoop() {
          if (!rafId) {
            lastTs = 0;
            rafId = requestAnimationFrame(tick);
          }
        }

        ctrl = {
          interact(clientX, clientY) {
            if (reduceMotion.matches) return;
            const rect = card.getBoundingClientRect();
            if (rect.width <= 0 || rect.height <= 0) return;
            const px = Math.max(0, Math.min(100, ((clientX - rect.left) / rect.width) * 100));
            const py = Math.max(0, Math.min(100, ((clientY - rect.top) / rect.height) * 100));
            const cx = px - 50;
            const cy = py - 50;
            cfg = springInteract;
            card.setAttribute('data-holo-active', 'true');
            rotation.set({ x: -(cx / 3.2), y: cy / 3.4 });
            background.set({ x: 50 + cx * 0.48, y: 50 + cy * 0.48 });
            pointer.set({ x: px, y: py, intensity: 1, scale: 1.032 });
            ensureLoop();
          },
          leave() {
            cfg = springReturn;
            rotation.set({ x: 0, y: 0 });
            background.set({ x: 50, y: 50 });
            pointer.set({ x: 50, y: 50, intensity: 0, scale: 1 });
            ensureLoop();
          },
        };
        controllers.set(card, ctrl);
        return ctrl;
      }

      let hoveredCard = null;
      document.addEventListener('pointermove', (ev) => {
        if (reduceMotion.matches || ev.pointerType === 'touch') return;
        const card = ev.target && typeof ev.target.closest === 'function' ? ev.target.closest('.reward-holo') : null;
        if (hoveredCard && hoveredCard !== card) {
          const prevCtrl = getController(hoveredCard);
          if (prevCtrl) prevCtrl.leave();
        }
        hoveredCard = card;
        if (!card) return;
        const ctrl = getController(card);
        if (ctrl) ctrl.interact(ev.clientX, ev.clientY);
      }, { passive: true });
      document.addEventListener('pointerleave', () => {
        if (hoveredCard) {
          const prevCtrl = getController(hoveredCard);
          if (prevCtrl) prevCtrl.leave();
          hoveredCard = null;
        }
      });
      document.addEventListener('pointercancel', () => {
        if (hoveredCard) {
          const prevCtrl = getController(hoveredCard);
          if (prevCtrl) prevCtrl.leave();
          hoveredCard = null;
        }
      });
    })();

    function showSealStampOverlay() {
      pulseElement(document.getElementById('coinsBox'));
    }

    // Web Animations API (WAAPI) micro-celebration spring pulse (respects prefers-reduced-motion)
    function pulseElement(el, accent = 'rgba(217, 179, 108, 0.55)') {
      if (!el || typeof el.animate !== 'function') return;
      if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
      el.animate([
        { transform: 'scale(1)', boxShadow: `0 0 0 0 ${accent}` },
        { transform: 'scale(1.06)', boxShadow: `0 0 0 6px transparent` },
        { transform: 'scale(1)', boxShadow: '0 0 0 0 transparent' },
      ], { duration: 420, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' });
    }

    function showToast(text, ms = 1800) {
      const el = document.createElement('div');
      el.className = 'toast-item';
      el.textContent = text;
      inspect(el, () => panel('系统提示', [text],
        /摄像头|视觉/.test(text) ? {视觉感知: () => document.getElementById('deskVision')?.click()} :
        /托管/.test(text) ? {托管设置: () => deskEl('Status').click()} :
        /成果|知识/.test(text) ? {成果库: () => window.switchView('kb')} :
        /任务|主线|专注/.test(text) ? {今日任务: window.showTasks} :
        {成长档案: () => window.switchView('growth')}));
      mountSingleToast(el, ms);
    }
    window.showToast = showToast;

    function resolvePulseAction(pulse, state) {
      if (!pulse || typeof pulse !== 'object') throw new TypeError('pulse must be a non-null object');
      const kind = typeof pulse.kind === 'string' ? pulse.kind.trim() : '';
      const msg = typeof pulse.message === 'string' ? pulse.message : '';
      if (kind === 'relapse_warning' || kind === 'ultradian_rest' || kind === 'cognitive_overload' || kind === 'camera_care' || kind === 'neural_reset') {
        return { type: 'breathing_reset', hint: '正在打开 60 秒神经重置舱' };
      }
      if (kind === 'auto_encounter' || kind === 'hidden_quest') {
        if (state?.hiddenQuest && !state.hiddenQuest.accepted) {
          return { type: 'accept_hidden_quest', hint: '正在接取隐藏奇遇任务' };
        }
        return { type: 'tasks', hint: '已打开任务清单' };
      }
      if ([
        'auto_focus', 'auto_quest', 'auto_daily', 'auto_rescue', 'deadline_warning',
        'streak_guard', 'auto_adjudicate_pass', 'auto_adjudicate_fail',
        'trial_step', 'trial_clear', 'session_settled', 'copilot_action',
      ].includes(kind)) {
        return { type: 'tasks', hint: '已定位到今日任务' };
      }
      if (kind === 'passive_study' || kind === 'obsidian_sync') {
        return { type: 'kb', hint: '已打开知识库' };
      }
      if (kind === 'auto_chronicle' || kind === 'chronicle' || kind === 'git_commit') {
        return { type: 'growth', section: 'history', hint: '已打开成长编年史' };
      }
      if (kind === 'remote_pause') {
        return { type: 'autopilot', hint: '已打开托管控制面板' };
      }
      if (/生理叹息|深呼吸|神经重置|休整|护眼|离屏/.test(msg)) return { type: 'breathing_reset', hint: '正在打开 60 秒神经重置舱' };
      if (/知识|笔记|星图|Obsidian|萃取/.test(msg)) return { type: 'kb', hint: '已打开知识库' };
      if (/编年史|成长|复盘/.test(msg)) return { type: 'growth', section: 'overview', hint: '已打开成长中心' };
      return { type: 'tasks', hint: '已定位到今日任务' };
    }

    async function executePulseAction(pulse) {
      const plan = resolvePulseAction(pulse, STATE);
      if (plan.type === 'breathing_reset') { window.openBreathingReset(); return plan; }
      if (plan.type === 'accept_hidden_quest') { await window.acceptHiddenQuestUi(); return plan; }
      if (plan.type === 'kb') { window.switchView('kb'); if (typeof loadKbList === 'function') loadKbList(); return plan; }
      if (plan.type === 'growth') { window.switchView('growth', plan.section || 'overview'); return plan; }
      if (plan.type === 'autopilot') { deskEl('Status')?.click(); return plan; }
      window.showTasks();
      return plan;
    }

    function showProactiveToast(pulse) {
      if (!pulse || !pulse.message) return;
      const el = document.createElement('div');
      el.className = 'toast-item';
      const msgRow = document.createElement('div');
      msgRow.className = 'toast-row';
      const span = document.createElement('span');
      span.textContent = `✦ ${pulse.message}`;
      msgRow.appendChild(span);
      el.appendChild(msgRow);
      if (pulse.kind) {
        const planPreview = resolvePulseAction(pulse, STATE);
        const actions = document.createElement('div');
        actions.className = 'toast-actions';
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'toast-btn accept';
        btn.textContent = '查看';
        btn.title = planPreview.hint;
        btn.addEventListener('click', () => {
          el.remove();
          void executePulseAction(pulse);
        });
        actions.appendChild(btn);
        el.appendChild(actions);
      }
      mountSingleToast(el, 6000);
    }

    // 纯 Web Audio 清脆系统双音泛音提示（叮！C5 → G5）
    function playSystemChime() {
      try {
        const AC = window.AudioContext || window.webkitAudioContext;
        const ctx = new AC();
        const now = ctx.currentTime;
        [523.25, 783.99].forEach((freq, idx) => {
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.type = 'sine';
          osc.frequency.value = freq;
          gain.gain.setValueAtTime(0.0001, now + idx * 0.09);
          gain.gain.exponentialRampToValueAtTime(0.08, now + idx * 0.09 + 0.02);
          gain.gain.exponentialRampToValueAtTime(0.0001, now + idx * 0.09 + 0.55);
          osc.connect(gain);
          gain.connect(ctx.destination);
          osc.start(now + idx * 0.09);
          osc.stop(now + idx * 0.09 + 0.6);
        });
        setTimeout(() => { try { ctx.close(); } catch (err) { console.warn('[host3]', err); } }, 900);
      } catch (err) { console.warn('[host3]', err); }
    }

    let ceremonyTimer = null;
    function showCeremony(tag, title, sub) {
      playSystemChime();
      const mask = document.getElementById('ceremonyMask');
      document.getElementById('cerTag').textContent = tag || 'SYSTEM NOTICE';
      document.getElementById('cerTitle').textContent = title || '系统突破';
      document.getElementById('cerSub').textContent = sub || '';
      mask.style.display = 'grid';
      const card = mask.querySelector('.ceremony-card');
      const reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      if (card && !reduced && typeof card.animate === 'function') {
        card.animate([
          { opacity: 0, transform: 'translateY(16px) scale(0.92)', boxShadow: '0 0 0 0 rgba(217,179,108,0.55)' },
          { opacity: 1, transform: 'translateY(-2px) scale(1.02)', boxShadow: '0 24px 60px rgba(0,0,0,0.38), 0 0 0 8px transparent' },
          { opacity: 1, transform: 'none', boxShadow: '0 24px 60px rgba(0,0,0,0.36)' },
        ], { duration: 420, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' });
      }
      if (ceremonyTimer) clearTimeout(ceremonyTimer);
      ceremonyTimer = setTimeout(() => { mask.style.display = 'none'; }, 3600);
    }

    // Native View Transitions API helper (graceful fallback + respects prefers-reduced-motion)
    function runViewTransition(updateFn) {
      const reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      if (!reduced && typeof document.startViewTransition === 'function') {
        document.startViewTransition(updateFn);
      } else {
        updateFn();
      }
    }

    // View Switching (Pure Aurora Multi-View)
    const VIEW_TITLES = { today: '今日任务', growth: '成长', kb: '知识库' };
    const desk = document.getElementById('aurora');
    const auroraViews = document.getElementById('auroraViews');
    const deskEl = key => document.getElementById('desk' + key);
    window.deskHome = () => {
      document.body.classList.add('at-desk');
      if (auroraViews) auroraViews.hidden = true;
      markDeskTab(0);
      window.scrollTo(0, 0);
      deskEl('Today').focus({ preventScroll: true });
    };
    // Project animated latitude curves of a rippling sphere.
    function drawFilaments(ctx, time, tilt, hue) {
      if (![time, tilt, hue].every(Number.isFinite)) throw new TypeError('光球动画参数必须是有限数值');
      const { sin, cos, PI } = Math;
      ctx.clearRect(-400, -400, 800, 800);
      const angle = .52 + .34 * sin(time * .53) + tilt;
      const ca = cos(angle), sa = sin(angle);
      const samples = [];
      for (let j = 0; j <= 120; j++) {
        const a = 2 * PI * j / 120;
        samples.push([cos(a), sin(a), sin(3*a + time), cos(3*a + time), sin(5*a - time*1.4)]);
      }
      for (let i = -132; i <= 132; i += 2) {
        const b = i * PI / 266;
        const r = cos(b), z = sin(b);
        const fold = 4*b + .8*sin(2*b - time);
        const u = sin(fold), v = cos(fold);
        const light = .5 + .5*cos(12*b + time*2);
        ctx.strokeStyle = `hsla(${229 + hue + 54*sin(3*b + time*.7)}, 98%, ${68+30*light}%, .64)`;
        ctx.lineWidth = 1.4 + light;
        ctx.beginPath();
        for (const [x,y,s,c,w] of samples) {
          const wave = s*v + c*u;
          const radius = 334 * r * (1 + r*(.116*wave + .055*w));
          const depth = 332*z + 77*r*wave;
          ctx.lineTo(radius*x*ca - depth*sa, radius*y + 32*r*c);
        }
        ctx.closePath();
        ctx.stroke();
      }
    }
    let errorUntil = 0;
    function orbError() {
      errorUntil = Date.now()+5000;
      if (typeof window !== 'undefined' && typeof window.syncOrbState === 'function') window.syncOrbState();
    }
    function motion(el,frames,duration=260) {
      if (!el || reduceMotion.matches || document.hidden || !el.getClientRects().length) return;
      return el.animate(frames,{duration,easing:'cubic-bezier(.2,.78,.24,1)'});
    }
    function collectReward(origin) {
      if (reduceMotion.matches || document.hidden) return;
      const core = desk.querySelector('.desk-core');
      const target = core.offsetWidth ? core : document.getElementById('coinsBox');
      if (!target.offsetWidth) return;
      const end = target.getBoundingClientRect();
      const start = origin?.getBoundingClientRect();
      const x = start?.width ? start.x+start.width/2 : window.innerWidth/2;
      const y = start?.height ? start.y+start.height/2 : window.innerHeight*.64;
      for (let i=0;i<10;i++) {
        const dot = document.createElement('i');
        dot.className = 'reward-mote';
        dot.setAttribute('aria-hidden','true');
        document.body.append(dot);
        const dx = end.x+end.width/2, dy = end.y+end.height/2;
        const flight = dot.animate([
          {transform:'translate('+x+'px,'+y+'px) scale(.4)',opacity:0},
          {transform:'translate('+(x+Math.sin(i*2)*74)+'px,'+(y-38-i*6)+'px)',opacity:1,offset:.32},
          {transform:'translate('+dx+'px,'+dy+'px) scale(.25)',opacity:0}
        ],{duration:640+i*29,easing:'ease-in-out'});
        flight.oncancel = flight.onfinish = () => dot.remove();
      }
    }
    function motionPaused() {
      return document.hidden || reduceMotion.matches || Boolean(document.querySelector('dialog[open]'));
    }
    function initDeskOrb() {
      window.addEventListener('sg:reward',()=>collectReward(document.activeElement));
      const core = desk.querySelector('.desk-core');
      core.onclick = () => deskEl('Input').focus();
      const canvas = core.querySelector('canvas');
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        console.warn('无法绘制副脑光球，使用静态图像');
        return;
      }
      ctx.translate(400,400);
      const miniCanvas = document.getElementById('deskMiniOrb');
      const miniCtx = miniCanvas && typeof miniCanvas.getContext === 'function' ? miniCanvas.getContext('2d') : null;
      const answerEl = document.getElementById('deskAnswer');
      let visible = false, answerVisible = Boolean(answerEl && !answerEl.hidden), frame = 0, last = 0, phase = 0, pointer = 0, tilt = 0;
      let orbExpiryTimer = null, orbLeaseTimer = null;
      let currentOrbState = 'idle';
      function paintStaticOrb(state) {
        const orbApi = window.StudyGuardOrb;
        const hue = orbApi ? orbApi.orbProfile(state).hue : 0;
        drawFilaments(ctx, phase, tilt, hue);
        if (miniCtx && answerVisible) {
          miniCtx.clearRect(0, 0, miniCanvas.width, miniCanvas.height);
          miniCtx.drawImage(canvas, 0, 0, miniCanvas.width, miniCanvas.height);
        }
      }
      function syncOrbState(forcePublish = false) {
        const orbApi = window.StudyGuardOrb;
        if (!orbApi) return currentOrbState;
        const now = Date.now();
        const thinking = Boolean(copilotPending);
        const rawVoice = desk.dataset.voice || '';
        const voice = rawVoice === 'listening' || rawVoice === 'thinking' ? rawVoice : '';
        const breakUntil = 0;
        const connected = STATE === null ? true : Boolean(STATE.ok);
        const state = orbApi.resolveOrbState({
          now,
          voice,
          thinking,
          connected,
          errorUntil,
          breakUntil,
          focusing: Boolean(runningSession && !runningSession.pausedAt),
        });
        const changed = orbApi.applyOrbState([document.documentElement, desk], state);
        currentOrbState = state;
        orbApi.publishOrbSignal({ voice, thinking, errorUntil, breakUntil }, now, forcePublish);
        clearTimeout(orbExpiryTimer);
        orbExpiryTimer = null;
        if (errorUntil > now) {
          orbExpiryTimer = setTimeout(() => syncOrbState(true), errorUntil - now + 60);
        }
        if (voice || thinking) {
          if (!orbLeaseTimer) {
            orbLeaseTimer = setInterval(() => syncOrbState(true), 20_000);
          }
        } else if (orbLeaseTimer) {
          clearInterval(orbLeaseTimer);
          orbLeaseTimer = null;
        }
        if (changed && motionPaused()) paintStaticOrb(state);
        return state;
      }
      window.syncOrbState = syncOrbState;
      window.addEventListener('pagehide', () => {
        const orbApi = window.StudyGuardOrb;
        if (!orbApi) return;
        orbApi.publishOrbSignal({ voice: '', thinking: false, errorUntil, breakUntil: 0 }, Date.now(), true);
      });
      core.onpointermove = e => {
        const box = core.getBoundingClientRect();
        pointer = (e.clientX - box.left) / box.width - .5;
      };
      core.onpointerleave = () => { pointer = 0; };
      function animate(now) {
        if (now - last >= 1000/30) {
          const state = syncOrbState();
          const orbApi = window.StudyGuardOrb;
          const profile = orbApi ? orbApi.orbProfile(state) : { speed: .00115, hue: 0 };
          phase += (now-last) * profile.speed;
          last = now;
          tilt += (pointer-tilt)*.12;
          drawFilaments(ctx, phase, tilt, profile.hue);
          if (miniCtx && answerVisible) {
            miniCtx.clearRect(0, 0, miniCanvas.width, miniCanvas.height);
            miniCtx.drawImage(canvas, 0, 0, miniCanvas.width, miniCanvas.height);
          }
        }
        frame = requestAnimationFrame(animate);
      }
      function syncAnimation() {
        cancelAnimationFrame(frame);
        answerVisible = Boolean(answerEl && !answerEl.hidden);
        const state = syncOrbState();
        const play = (visible || answerVisible) && !motionPaused();
        core.classList.toggle('live', play);
        if (play) {
          last = performance.now();
          frame = requestAnimationFrame(animate);
        } else if (answerVisible) {
          paintStaticOrb(state);
        }
      }
      new IntersectionObserver(([entry]) => {
        visible = entry.isIntersecting;
        syncAnimation();
      }).observe(core);
      if (answerEl) {
        new window.MutationObserver(() => syncAnimation()).observe(answerEl, { attributes: true, attributeFilter: ['hidden'] });
      }
      const overlays = new window.MutationObserver(() => {
        syncAnimation();
        window.dispatchEvent(new Event('sg:overlays'));
      });
      for (const dlg of document.querySelectorAll('dialog')) overlays.observe(dlg,{attributes:true,attributeFilter:['open']});
      reduceMotion.addEventListener('change', syncAnimation);
      document.addEventListener('visibilitychange', syncAnimation);
    }
    initDeskOrb();
    window.showTasks = () => {
      desk.dispatchEvent(new Event('desk-tasks'));
      window.switchView('today');
    };
    deskEl('More').onclick = window.showTasks;
    deskEl('Settings').onclick = event => {
      if (event.target.closest('button')) deskEl('Settings').hidePopover();
    };
    deskEl('Keys').onclick = () => document.getElementById('shortcutsDlg').showModal();
    // Keep delegated actions intact, including buttons inserted by the renderers.
    document.addEventListener('pointerdown', event => {
      if (event.button !== 0 || reduceMotion.matches) return;
      const button = event.target.closest('button:enabled');
      if (!button) return;
      const rect = button.getBoundingClientRect();
      button.style.setProperty('--press-x', (event.clientX - rect.left) + 'px');
      button.style.setProperty('--press-y', (event.clientY - rect.top) + 'px');
    }, { passive:true });
    const deskTabs = desk.querySelectorAll('nav button');
    function alignTabTrace(previous, next) {
      if (reduceMotion.matches || previous === next || !previous || !previous.offsetWidth) return;
      const start = previous.getBoundingClientRect();
      const end = next.getBoundingClientRect();
      const offset = start.left - end.left + (start.width - end.width) / 2;
      next.style.setProperty('--trace-from', offset + 'px');
    }
    function markDeskTab(index) {
      alignTabTrace(desk.querySelector('nav [aria-current="page"]'), deskTabs[index]);
      deskTabs.forEach((button, i) => {
        if (i === index) button.setAttribute('aria-current', 'page');
        else button.removeAttribute('aria-current');
      });
    }
    deskEl('Today').onclick = () => {
      if (document.body.classList.contains('at-desk')) deskEl('Start').focus();
      else window.deskHome();
    };
    function showDeskReply(open) {
      deskEl('Answer').hidden = !open;
      deskEl('Recall').hidden = open;
      if (open) deskEl('Recall').classList.remove('unread');
    }
    deskEl('Dismiss').onclick = () => {
      showDeskReply(false);
      deskEl('Input').focus({ preventScroll: true });
    };
    deskEl('Recall').onclick = () => {
      showDeskReply(true);
      deskEl('Dismiss').focus({ preventScroll: true });
    };
    desk.addEventListener('keydown', event => {
      if (event.key !== 'Escape' || event.isComposing || deskEl('Answer').hidden) return;
      if (!event.target.closest('#deskAsk,#deskAnswer')) return;
      event.preventDefault();
      deskEl('Dismiss').click();
    });
    function clearDeskConfirmCards() {
      const answerEl = deskEl('Answer');
      if (answerEl && typeof answerEl.querySelectorAll === 'function') {
        for (const old of answerEl.querySelectorAll('.copilot-confirm-card')) old.remove();
      }
    }
    function createConfirmActionCard(pendingAction, onDone) {
      const card = document.createElement('div');
      card.className = 'copilot-confirm-card';
      const title = document.createElement('strong');
      title.textContent = '⚠️ 需确认执行：' + pendingAction.label;
      const desc = document.createElement('p');
      desc.textContent = pendingAction.impact || '';
      const row = document.createElement('div');
      row.className = 'copilot-confirm-actions';
      const yesBtn = document.createElement('button');
      yesBtn.type = 'button';
      yesBtn.className = 'copilot-confirm-yes';
      yesBtn.textContent = '确认执行';
      const noBtn = document.createElement('button');
      noBtn.type = 'button';
      noBtn.className = 'copilot-confirm-no';
      noBtn.textContent = '取消';
      const status = document.createElement('small');
      status.className = 'copilot-confirm-status';

      async function handle(decision) {
        yesBtn.disabled = noBtn.disabled = true;
        status.textContent = decision === 'confirm' ? '正在执行操作…' : '正在取消…';
        try {
          const res = await api('/api/growth/copilot/confirm', {
            method: 'POST',
            body: JSON.stringify({ token: pendingAction.token, decision }),
          });
          if (!res || res.ok === false) throw Error(res?.error || '操作失败');
          row.remove();
          status.textContent = res.executed ? '✓ ' + (res.reply || '已执行') : (res.reply || '已取消，数据未变动');
          if (res.executed) {
            playSystemChime();
            showToast(res.actionTaken?.label || '操作已执行');
            await refresh();
            if (res.actionTaken?.openOnboarding && typeof window.openAwaken === 'function') {
              showDeskReply(false);
              window.openAwaken();
            }
            if (res.actionTaken?.uiEffect && typeof runCopilotUiEffect === 'function') {
              void runCopilotUiEffect(res.actionTaken.uiEffect);
            }
          }
          if (typeof onDone === 'function') onDone(res);
        } catch (err) {
          status.textContent = '执行失败：' + err.message;
        }
      }
      yesBtn.onclick = () => void handle('confirm');
      noBtn.onclick = () => void handle('cancel');
      row.append(yesBtn, noBtn);
      card.append(title, desc, row, status);
      return card;
    }
    let deskThinkingTimer = null;
    let deskThinkingStartedAt = 0;
    function stopDeskThinkingTimer() {
      if (deskThinkingTimer && typeof clearInterval === 'function') clearInterval(deskThinkingTimer);
      deskThinkingTimer = null;
    }
    function deskReply(text, pendingAction = null, meta = null) {
      clearDeskConfirmCards();
      deskEl('Reply').textContent = text;
      const answerEl = deskEl('Answer');
      const statusEl = deskEl('AnswerStatus');
      const thinkingEl = deskEl('AnswerThinking');
      const badgeEl = deskEl('ActionBadge');
      const footEl = deskEl('AnswerFoot');
      const chipTextEl = deskEl('AnswerChipText');
      if (copilotPending) {
        if (statusEl) statusEl.textContent = text;
      } else {
        if (thinkingEl) thinkingEl.hidden = true;
        if (deskEl('Reply')) deskEl('Reply').hidden = false;
        if (badgeEl) {
          const actionLabel = meta && meta.actionLabel ? String(meta.actionLabel) : '';
          badgeEl.hidden = !actionLabel;
          badgeEl.textContent = actionLabel ? '✓ ' + actionLabel : '';
        }
        if (footEl) footEl.hidden = false;
        if (chipTextEl) {
          if (pendingAction && pendingAction.token) chipTextEl.textContent = '待确认执行';
          else if (meta && meta.sourceLabel) chipTextEl.textContent = meta.sourceLabel;
          else chipTextEl.textContent = '已回复';
        }
        if (answerEl && answerEl.dataset) {
          answerEl.dataset.state = pendingAction && pendingAction.token ? 'confirm' : 'answered';
        }
      }
      if (pendingAction && pendingAction.token) {
        const host = (answerEl && typeof answerEl.querySelector === 'function' && answerEl.querySelector('.reply-body')) || answerEl;
        host.append(createConfirmActionCard(pendingAction));
      }
      deskEl('Answer').scrollTop = 0;
      if (deskEl('Answer').hidden) deskEl('Recall').classList.add('unread');
    }
    function setCopilotPending(pending) {
      copilotPending = pending;
      deskEl('Send').disabled = pending;
      deskEl('Send').setAttribute('aria-label', pending ? '正在等待副脑回复' : '发送');
      deskEl('Ask').setAttribute('aria-busy', String(pending));
      deskEl('Recall').textContent = pending ? '思考中' : '查看回复';
      const answerEl = deskEl('Answer');
      const thinkingEl = deskEl('AnswerThinking');
      const replyEl = deskEl('Reply');
      const badgeEl = deskEl('ActionBadge');
      const footEl = deskEl('AnswerFoot');
      const chipTextEl = deskEl('AnswerChipText');
      const timerEl = deskEl('AnswerTimer');
      stopDeskThinkingTimer();
      if (pending) {
        if (answerEl && answerEl.dataset) answerEl.dataset.state = 'thinking';
        if (thinkingEl) thinkingEl.hidden = false;
        if (replyEl) replyEl.hidden = true;
        if (badgeEl) badgeEl.hidden = true;
        if (footEl) footEl.hidden = true;
        if (chipTextEl) {
          const aiBadge = typeof document !== 'undefined' ? document.getElementById('deskAi') : null;
          const aiTxt = aiBadge && aiBadge.textContent ? aiBadge.textContent.trim().split('·').slice(0, 2).join('·').trim() : '';
          chipTextEl.textContent = aiTxt ? `${aiTxt} 思考中` : '思考中';
        }
        if (timerEl && typeof setInterval === 'function') {
          deskThinkingStartedAt = Date.now();
          timerEl.textContent = '0.0s';
          deskThinkingTimer = setInterval(() => {
            timerEl.textContent = ((Date.now() - deskThinkingStartedAt) / 1000).toFixed(1) + 's';
          }, 100);
        }
      } else {
        if (thinkingEl) thinkingEl.hidden = true;
        if (replyEl) replyEl.hidden = false;
        if (answerEl && answerEl.dataset && answerEl.dataset.state === 'thinking') {
          answerEl.dataset.state = 'answered';
        }
      }
      if (typeof window !== 'undefined' && typeof window.syncOrbState === 'function') window.syncOrbState();
    }
    deskEl('Now').onclick = () => showToast('正在同步当前任务');
    function showDeskChat() {
      deskEl('Input').focus();
    }
    const detail = document.getElementById('detailDlg');
    function panel(title, lines, actions = {}) {
      document.getElementById('detailTitle').textContent = title;
      const body = document.getElementById('detailContent');
      body.replaceChildren();
      for (const line of lines) {
        const row = document.createElement('p');
        row.textContent = line;
        body.append(row);
      }
      const bar = document.getElementById('detailActions');
      bar.replaceChildren();
      for (const [label, run] of Object.entries(actions)) {
        const button = document.createElement('button');
        button.textContent = label;
        button.onclick = () => { detail.close(); run(); };
        bar.append(button);
      }
      if (!detail.open) detail.showModal();
      body.scrollTop = 0;
      return body;
    }
    function inspect(el, run) {
      el.setAttribute('role','button');
      el.tabIndex = 0;
      el.onclick = run;
      el.onkeydown = e => {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); el.click(); }
      };
    }
    function recordLine(a) {
      return [new Date(a.ts).toLocaleString(), a.questTitle, a.durationMin && a.durationMin + ' 分钟', a.note].filter(Boolean).join(' · ');
    }
    async function historyPanel(title, lines, actions, filter) {
      const body = panel(title, lines, actions);
      const history = document.createElement('div');
      history.textContent = '正在读取成果…';
      body.append(history);
      let result;
      try {
        result = await api('/api/growth/artifacts?limit=200&' + new URLSearchParams(filter));
      } catch (err) {
        history.textContent = '读取失败 · ' + err.message;
        return;
      }
      if (!result?.ok) { history.textContent = '读取失败，请重新打开'; return; }
      history.textContent = '学习成果 · ' + result.total + (result.total > 200 ? ' 条（最近 200 条）' : ' 条');
      for (const a of result.items) {
        const row = document.createElement('p');
        row.textContent = recordLine(a);
        history.append(row);
      }
    }
    function taskPanel(task) {
      if (!task) return deskEl('Start').click();
      const session = runningSession?.questId === task.id ? runningSession : null;
      const lines = ['预计 ' + (session ? session.targetMin : task.estMin) + ' 分钟'];
      if (task.lastReceipt?.input?.summary) lines.push('上次投入 · ' + task.lastReceipt.input.summary);
      if (task.nextStep) lines.push(task.nextStep);
      if (session) {
        const elapsed = Math.floor((Date.now()-session.startedAt)/1000);
        const left = session.targetMin*60-elapsed;
        lines.push('本轮已投入 ' + fmtClock(elapsed) + (left > 0 ? ' · 剩余 ' + fmtClock(left) : ' · 已达目标'));
      }
      const action = session ? {查看本轮: () => {
        if (session.sessionId !== runningSession?.sessionId) return showToast('本轮专注已结束或切换');
        deskEl('Start').click();
      }} : runningSession ? {} : {开始专注: () => window.startQuest(task.id)};
      historyPanel(task.title, lines, {
        ...action,
        编辑任务: () => window.openQuestEditor('main',task.id),
        全部任务: window.showTasks
      }, {questId:task.id});
    }
    window.inspectQuest = id => {
      const task = STATE.quests.main.find(m => m.id === id);
      if (!task) return showToast('该任务已不在当前列表中');
      taskPanel(task);
    };
    function profilePanel() {
      if (!STATE?.ok) return openProfileDlg();
      panel(STATE.profile.hostName || '成长档案', [
        'Lv.' + STATE.hostLevel + ' · ' + (STATE.hostTitle?.name || '成长档案'),
        '近七天活跃 ' + STATE.insights.activeDays7 + ' 天 · 成长币 ' + STATE.coins,
        ...STATE.profile.attributes.map(a => a.name + ' · ' + a.exp + ' EXP')
      ], {成长档案: () => window.switchView('growth'), 个人设置: openProfileDlg});
    }
    inspect(deskEl('Hello'), profilePanel);
    inspect(deskEl('Time'), () => deskEl('Now').click());
    inspect(deskEl('Title'), () => deskEl('Now').click());
    inspect(desk.querySelector('.desk-meter'), () => deskEl('Now').click());
    deskEl('Past').onclick = () => {
      const a = STATE?.recentArtifacts?.find(item => item.status === 'verified');
      if (!a) return window.switchView('kb');
      panel(a.questTitle, [recordLine(a), [a.rewardExp && a.rewardExp+' EXP', a.rewardCoins && a.rewardCoins+' 币'].filter(Boolean).join(' · ')], {
        在成果库查看: () => {
          document.getElementById('kbQuery').value = '';
          document.getElementById('kbAttr').value = '';
          requestedNote = a.id;
          window.switchView('kb');
        }
      });
    };
    for (const chart of [deskEl('Chart'),document.getElementById('weekTrend')]) {
      const hint = document.createElement('div');
      hint.className = 'day-hint';
      hint.hidden = true;
      document.body.append(hint);
      chart.onpointerover = chart.onfocusin = e => {
        const g = e.target.closest('[data-day]');
        if (!g) return;
        const rect = g.getBoundingClientRect();
        hint.textContent = g.getAttribute('aria-label');
        hint.hidden = false;
        hint.style.left = (rect.left+rect.width/2)+'px';
        hint.style.top = rect.top+'px';
      };
      chart.onfocusout = chart.onpointerleave = () => {hint.hidden=true;};
      window.addEventListener('scroll',chart.onpointerleave,{passive:true});
      chart.onclick = e => {
        hint.hidden = true;
        const point = e.target.closest('[data-day]');
        if (!point) return;
        e.stopPropagation();
        const day = point.dataset.day;
        historyPanel(day + ' · 学习记录', [], {成果库: () => window.switchView('kb')}, {day});
      };
      chart.onkeydown = e => {
        if (e.target.dataset.day && ['Enter',' '].includes(e.key)) {
          e.preventDefault();
          e.target.dispatchEvent(new window.MouseEvent('click',{bubbles:true}));
        }
      };
    }
    document.getElementById('coinsBox').onclick = () => {
      if (!STATE?.ok) return showToast('成长币尚未同步');
      const earned = STATE.recentArtifacts.filter(a => a.rewardCoins > 0 && a.status === 'verified');
      panel('成长币 · ' + STATE.coins, [
        '学习成果与娱乐余量溢出可获得成长币',
        ...earned.map(a => new Date(a.ts).toLocaleString() + ' · ' + a.questTitle + ' +' + a.rewardCoins),
        '近期兑换 · ' + STATE.shopLog.length + ' 条',
        ...STATE.shopLog.map(l => new Date(l.ts).toLocaleString() + ' · ' + l.title + ' −' + l.costCoins)
      ], {奖励商店: () => window.switchView('growth','shop')});
    };
    const ledger = document.getElementById('ledgerDlg');
    document.getElementById('exchangeTime').onclick = () => {
      ledger.close();
      window.openFeynmanUnlock?.();
    };
    for (const minutes of [5, 10]) {
      document.getElementById('rest' + minutes).onclick = async () => {
        ledger.close();
        await api('/api/action', { method: 'POST', body: JSON.stringify({ type: 'pause', minutes }) });
        showToast(`已开启 ${minutes} 分钟无计费休整`);
        await refresh();
      };
    }
    deskEl('Ask').onsubmit = ev => {
      ev.preventDefault();
      const input = deskEl('Input');
      if (input.readOnly || (!input.value.trim() && !copilotImageDataUrl) || copilotPending) return;
      showDeskReply(true);
      deskReply(activeRemoteSelection() ? (agentSelection && !cloudSelection ? '等待本机 Agent 回复…' : '等待云端回复…') : '正在思考…');
      sendCopilot(input.value, true, cloudSelection, agentSelection);
      input.value = '';
    };
    function renderDeskTrend(days) {
      if (days.length !== 7 || days.some(d => !Number.isSafeInteger(d.count) || d.count < 0)) {
        document.getElementById('weekTrend').replaceChildren();
        document.getElementById('weekTotal').textContent = '成果数据异常';
        deskEl('Chart').replaceChildren();
        deskEl('Total').textContent = '成果数据异常';
        return;
      }
      const peak = Math.max(...days.map(d => d.count));
      const marker = (i,x,width) => `<g tabindex="0" role="button" data-day="${esc(days[i].date)}" aria-label="${esc(days[i].label)} · ${days[i].count} 条"><title>${esc(days[i].label)} · ${days[i].count} 条</title><rect x="${x-width/2}" width="${width}" height="140" fill="transparent" stroke="none"/></g>`;
      const points = days.map((d,i) => [12+i*32, peak ? 112-80*d.count/peak : 112]);
      const orbit = points.map(([x,y],i) => i ? `C${x-16} ${points[i-1][1]} ${x-16} ${y} ${x} ${y}` : `M${x} ${y}`).join(' ');
      deskEl('Chart').innerHTML = `
        <defs>
          <linearGradient id="starTrail">
            <stop stop-color="#709aff"/><stop offset=".55" stop-color="#8460ff"/><stop offset="1" stop-color="#c184f8"/>
          </linearGradient>
          <radialGradient id="crystal" cx=".32" cy=".23" r=".8">
            <stop stop-color="white"/><stop offset=".38" stop-color="#c9dcff"/><stop offset=".76" stop-color="#8663ee"/><stop offset="1" stop-color="#d2baff"/>
          </radialGradient>
          <radialGradient id="sunstone" cx=".34" cy=".24" r=".8">
            <stop stop-color="white"/><stop offset=".4" stop-color="#ffe4b9"/><stop offset=".78" stop-color="#ff95af"/><stop offset="1" stop-color="#b58bff"/>
          </radialGradient>
          <path id="deskSpark" d="M0 -5 Q.6 -.6 4 0 Q.6 .6 0 5 Q-.6 .6 -4 0 Q-.6 -.6 0 -5" fill="currentColor" stroke="none"/>
        </defs>
        <g color="#a391ff" opacity=".65">
          <path d="M2 91 Q80 5 217 20 M32 116 Q98 32 209 39" stroke="currentColor" stroke-dasharray="1 5" opacity=".55"/>
          <use href="#deskSpark" x="44" y="49"/><use href="#deskSpark" x="112" y="21"/><use href="#deskSpark" x="138" y="74"/>
        </g>
        <path d="${orbit}" stroke="url(#starTrail)" stroke-width="5" opacity=".16"/>
        <path d="${orbit}" stroke="url(#starTrail)" stroke-width="2.4"/>
        <path d="${orbit}" stroke="white" transform="translate(0 -.5)" opacity=".65"/>
        <g class="desk-comet" stroke="#aff6ff" stroke-width="2.4" opacity="0" pointer-events="none">
          ${[16,12,9,6,4,2,1].map((length,i) =>
            `<path d="${orbit}" pathLength="100" stroke-dasharray="${length} 125" stroke-dashoffset="${length}" stroke-opacity="${(i+1)/16}"/>`).join('')}
          <path d="${orbit}" pathLength="100" stroke="white" stroke-width="3.6" stroke-dasharray=".1 125"/>
        </g>
      ` + points.map(([x,y],i) => {
        const bright = peak > 0 && days[i].count === peak;
        return (bright ? `<g class="desk-peak" transform="translate(${x} ${y})">
          <ellipse rx="14" ry="4" transform="rotate(-24)" stroke="#b699ff"/>
          <use href="#deskSpark" x="9" y="-10" color="#ffaf81"/>
        </g>` : '') +
          `<circle cx="${x}" cy="${y}" r="${bright ? 7 : 4.5}" fill="url(#${bright ? 'sunstone' : 'crystal'})"/>` +
          (i%3 ? '' : `<text x="${x}" y="140">${esc(days[i].label)}</text>`) + marker(i,x,32);
      }).join('');
      const weekPoints = points.map(([x,y]) => [24 + (x-12)*2.875, y]);
      document.getElementById('weekTrend').innerHTML =
        '<polyline fill="none" stroke="currentColor" stroke-width="2" points="' + weekPoints.join(' ') + '"/>' +
        weekPoints.map(([x,y], i) => `<circle fill="currentColor" stroke="var(--surface)" stroke-width="3" cx="${x}" cy="${y}" r="6"/>
          <text x="${x}" y="${y-14}">${days[i].count}</text><text x="${x}" y="151">${esc(days[i].label)}</text>` + marker(i,x,80)).join('');
      deskEl('Total').textContent = days.reduce((sum,d) => sum+d.count,0) + ' 条 · ' + STATE.insights.activeDays7 + ' 天';
      document.getElementById('weekTotal').textContent = deskEl('Total').textContent;
    }
    let chosenMain;
    function renderDesk() {
      const hour = new Date().getHours();
      const greeting = hour < 6 ? '夜深了' : hour < 12 ? '早上好' : hour < 18 ? '下午好' : '晚上好';
      const sunEl = deskEl('Sun');
      if (sunEl) sunEl.dataset.period = hour < 6 || hour >= 18 ? 'night' : 'day';
      deskEl('Hello').textContent = greeting + (STATE.profile?.hostName ? '，' + STATE.profile.hostName : '');
      const mains = STATE.quests.main;
      const next = STATE.nextBestAction;
      const selected = mains.find(m => m.id === chosenMain);
      if (!selected || runningSession) chosenMain = undefined;
      const task = runningSession ? mains.find(m => m.id === runningSession.questId)
        : selected || (next?.action === 'start_main' && mains.find(m => m.id === next.targetId)) || mains[0];
      const title = runningSession?.title || task?.title || '添加第一条主线';
      if (deskEl('Title').textContent !== title) {
        motion(deskEl('Title'),[{translate:'0 9px',opacity:.1},{translate:'0 0',opacity:1}]);
      }
      deskEl('Title').textContent = deskEl('Title').title = title;
      deskEl('Now').textContent = title;
      deskEl('Now').onclick = () => taskPanel(task);
      deskEl('Past').textContent = STATE.recentArtifacts?.find(a => a.status === 'verified')?.questTitle || '近期成果';
      const upcoming = mains.length > 1 ? mains[(mains.indexOf(task)+1) % mains.length] : null;
      deskEl('Next').textContent = upcoming?.title || '今日安排';
      deskEl('Next').title = upcoming && !runningSession ? '切换主线 · ' + upcoming.title : '查看今日任务';
      deskEl('Next').onclick = upcoming && !runningSession ? () => {
        chosenMain = upcoming.id;
        renderDesk();
      } : window.showTasks;
      deskEl('Advice').textContent = deskEl('Advice').title = task?.nextStep || (runningSession ? '专注进行中，按自己的节奏继续。' : '从今天最重要的一件事开始。');
      const auto = STATE.autopilot;
      renderPilot();
      if (runningSession && !desk.classList.contains('focusing')) {
        motion(desk.querySelector('.desk-core'),[{scale:1},{scale:.89},{scale:1.06},{scale:1}],760);
      }
      desk.classList.toggle('focusing', Boolean(runningSession));
      deskEl('SessionActions').hidden = !runningSession;
      deskEl('SessionLabel').textContent = runningSession ? '专注进行中' : '当前主线';
      const start = deskEl('Start');
      start.disabled = false;
      start.textContent = runningSession ? '查看本轮' : task ? '▶　开始专注' : '＋　新主线';
      start.onclick = () => {
        if (runningSession) {
          window.switchView('today');
          desk.dispatchEvent(new Event('desk-pro'));
          document.getElementById('activeSessionBar').scrollIntoView({block:'center'});
        } else if (task) window.startQuest(task.id);
        else document.getElementById('newMainBtn').click();
      };
      if (!runningSession) {
        deskEl('Time').textContent = task ? '◷　' + task.estMin + ' 分钟' : '';
        deskEl('Progress').value = auto?.enabled ? auto.progressPct : 0;
        deskEl('Value').textContent = auto?.enabled ? '托管 ' + auto.progressPct + '%' : task ? '手动专注' : '待开始';
        deskEl('Progress').hidden = !auto?.enabled;
      } else {
        deskEl('Progress').hidden = false;
      }
      renderDeskTrend(STATE.insights.last7Days);
    }
    window.growthPage = key => {
      const tabs = [...document.querySelectorAll('.growth-links button')];
      if (!tabs.some(tab => tab.dataset.a0 === key)) throw new RangeError('未知成长分区');
      alignTabTrace(tabs.find(tab => tab.getAttribute('aria-pressed') === 'true'), tabs.find(tab => tab.dataset.a0 === key));
      for (const tab of tabs) tab.setAttribute('aria-pressed', String(tab.dataset.a0 === key));
      for (const panel of document.querySelectorAll('[data-growth]')) panel.hidden = panel.dataset.growth !== key;
    };
    window.growthPage('overview');
    window.switchView = (name, section) => {
      if (!Object.hasOwn(VIEW_TITLES, name)) throw new RangeError('未知工作区视图');
      markDeskTab(Object.keys(VIEW_TITLES).indexOf(name) + 1);
      const fromDesk = document.body.classList.contains('at-desk');
      if (name === 'growth') window.growthPage(section === undefined ? 'overview' : section);
      const focusedView = document.activeElement && document.activeElement.closest ? document.activeElement.closest('.view') : null;
      const changed = document.querySelector('.view.active')?.id !== `view-${name}`;
      document.body.classList.remove('at-desk');
      if (auroraViews) auroraViews.hidden = false;
      if (changed || fromDesk || section) window.scrollTo(0, 0);
      document.querySelectorAll('.view').forEach((v) => v.classList.toggle('active', v.id === 'view-' + name));
      const heading = document.getElementById('viewHeading');
      if (heading) {
        heading.textContent = VIEW_TITLES[name];
        if (focusedView && focusedView.id !== `view-${name}`) heading.focus({ preventScroll: true });
      }
      if (name === 'kb') loadKbList();
    };

    // Session Timer Bar + Live Tab Title + Screen Wake Lock API
    const BASE_DOC_TITLE = document.title;
    let wakeLockSentinel = null;
    async function syncWakeLock(active) {
      if (!navigator.wakeLock || typeof navigator.wakeLock.request !== 'function') return;
      if (active && !document.hidden) {
        if (!wakeLockSentinel) {
          try { wakeLockSentinel = await navigator.wakeLock.request('screen'); } catch (err) { console.warn('[wakelock]', err); }
        }
      } else if (!active && wakeLockSentinel) {
        try { await wakeLockSentinel.release(); } catch (err) { console.warn('[wakelock]', err); }
        wakeLockSentinel = null;
      }
    }
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && runningSession) syncWakeLock(true);
    });
    function saveSession(s) {
      runningSession = s;
      if (typeof window.syncOrbState === 'function') window.syncOrbState();
      renderSessionBar();
    }
    function renderSessionBar() {
      if (STATE?.ok) renderDesk();
      const bar = document.getElementById('activeSessionBar');
      if (timerHandle) { clearInterval(timerHandle); timerHandle = null; }
      if (!runningSession) {
        bar.style.display = 'none';
        document.title = BASE_DOC_TITLE;
        syncWakeLock(false);
        return;
      }
      const q = STATE && STATE.quests && (STATE.quests.main || []).find((x) => x.id === runningSession.questId);
      bar.style.display = 'flex';
      const sessLabel = (q && q.title) || runningSession.title || '推进中';
      document.getElementById('sessTitle').textContent = sessLabel;
      syncWakeLock(true);
      const target = (q && q.resumeTarget) || '';
      const openBtn = document.getElementById('sessOpenBtn');
      if (/^https?:\/\//i.test(target)) {
        openBtn.style.display = 'inline-block';
        openBtn.onclick = () => window.open(target, '_blank');
      } else {
        openBtn.style.display = 'none';
      }
      const tick = () => {
        const isPaused = Number.isFinite(runningSession.pausedAt) && runningSession.pausedAt > 0;
        const refNow = isPaused ? runningSession.pausedAt : Date.now();
        const pausedMs = Math.max(0, Number(runningSession.pausedMs) || 0);
        const elapsedSec = Math.max(0, (refNow - runningSession.startedAt - pausedMs) / 1000);
        const targetSec = runningSession.targetMin * 60;
        const overtime = elapsedSec >= targetSec;
        const clock = overtime ? `+${fmtClock(elapsedSec - targetSec)}` : fmtClock(Math.ceil(targetSec - elapsedSec));
        document.getElementById('sessTimer').textContent = clock;
        deskEl('SessionLabel').textContent = isPaused ? '专注已暂停' : (overtime ? '已达标 · 冲刺中' : '专注进行中');
        deskEl('Time').textContent = (isPaused ? '已暂停 ' : (overtime ? '超时 ' : '剩余 ')) + clock;
        deskEl('Progress').value = 100 * elapsedSec / targetSec;
        deskEl('Value').textContent = Math.floor(elapsedSec / 60) + ' / ' + targetSec / 60 + ' 分钟';
        const deskPauseBtn = deskEl('Pause');
        if (deskPauseBtn) deskPauseBtn.textContent = isPaused ? '继续专注' : '暂停';
        bar.classList.toggle('overtime', overtime);
        const stLbl = document.getElementById('sessStateLabel');
        if (stLbl) stLbl.textContent = isPaused ? '专注已暂停' : (overtime ? '已达标 · 破壁冲刺中' : '正在推进主线');
        document.title = `${isPaused ? '⏸' : '▶'} ${clock} · ${sessLabel.slice(0, 18)} — StudyGuard`;
        const progEl = document.getElementById('sessProgressBar');
        if (progEl) {
          const pct = Math.min(100, Math.round((elapsedSec / targetSec) * 100));
          progEl.style.width = `${pct}%`;
        }
      };
      tick();
      timerHandle = setInterval(tick, 1000);
    }

    // SVG Attribute Radar Chart
    function renderAttrRadar(attrs) {
      const wrap = document.getElementById('attrRadarWrap');
      if (!wrap) return;
      if (!attrs || attrs.length < 3) { wrap.innerHTML = '<div class="muted">至少配置 3 个属性即可生成星图</div>'; return; }
      const size = 216, cx = size / 2, cy = size / 2, maxR = 70;
      const n = attrs.length;
      const maxLv = Math.max(5, ...attrs.map((a) => (a.level || 1) + ((a.pct || 0) / 100)));
      const pt = (i, ratio) => {
        const ang = (Math.PI * 2 * i) / n - Math.PI / 2;
        return [cx + Math.cos(ang) * maxR * ratio, cy + Math.sin(ang) * maxR * ratio];
      };
      const rings = [0.33, 0.66, 1].map((r) => {
        const d = attrs.map((_, i) => pt(i, r).map((v) => v.toFixed(1)).join(',')).join(' ');
        return `<polygon points="${d}" fill="none" stroke="rgba(24,24,27,0.12)" stroke-width="1" stroke-dasharray="${r < 1 ? '3 3' : ''}"/>`;
      }).join('');
      const axes = attrs.map((_, i) => {
        const [x, y] = pt(i, 1);
        return `<line x1="${cx}" y1="${cy}" x2="${x.toFixed(1)}" y2="${y.toFixed(1)}" stroke="rgba(24,24,27,0.1)" stroke-width="1"/>`;
      }).join('');
      const dataPts = attrs.map((a, i) => {
        const score = ((a.level || 1) + (a.pct || 0) / 100) / maxLv;
        return pt(i, Math.max(0.2, Math.min(1, score)));
      });
      const poly = dataPts.map((p) => p.map((v) => v.toFixed(1)).join(',')).join(' ');
      const dots = dataPts.map(([x, y]) => `<circle class="sg-radar-dot" cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="3.5" fill="var(--gold)" stroke="var(--surface)" stroke-width="1.4"/>`).join('');
      const labels = attrs.map((a, i) => {
        const [x, y] = pt(i, 1.24);
        return `<text x="${x.toFixed(1)}" y="${(y + 4).toFixed(1)}" text-anchor="middle" font-size="11" font-weight="500" fill="var(--ink-2)">${esc(a.name)}</text>`;
      }).join('');
      const chartLabel = `属性星图：${attrs.map((a) => `${a.name} Lv.${a.level || 1}，本级进度 ${a.pct || 0}%`).join('；')}`;
      wrap.innerHTML = `<svg role="img" aria-label="${esc(chartLabel)}" focusable="false" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">${rings}${axes}<polygon class="sg-radar-poly" points="${poly}" fill="var(--gold-soft)" stroke="var(--gold)" stroke-width="1.7"/>${dots}${labels}</svg>`;
    }

    // Web Audio 专注声场引擎：关 -> 棕噪专注（书房雨声） -> 40Hz 伽马双耳节拍（Gamma Acoustic Entrainment）
    let noiseCtx = null, noiseGain = null, noiseMode = 'off';
    function stopFocusNoise() {
      if (noiseGain && noiseCtx) {
        try { noiseGain.gain.setTargetAtTime(0.0001, noiseCtx.currentTime, 0.12); } catch (err) { console.warn('[host3]', err); }
        const ctxRef = noiseCtx;
        setTimeout(() => { try { ctxRef && ctxRef.close(); } catch (err) { console.warn('[host3]', err); } }, 220);
      }
      noiseCtx = null; noiseGain = null; noiseMode = 'off';
    }
    function setNoiseBtnUi(label, active) {
      const txt = document.getElementById('sessNoiseText');
      const bars = document.getElementById('sessSoundBars');
      const btn = document.getElementById('sessNoiseBtn');
      if (txt) txt.textContent = label;
      else if (btn) btn.textContent = label;
      if (bars) bars.classList.toggle('on', Boolean(active));
    }
    function toggleFocusNoise(forceOff = false) {
      const nextMode = forceOff ? 'off' : (noiseMode === 'off' ? 'brown' : (noiseMode === 'brown' ? 'gamma40' : 'off'));
      stopFocusNoise();
      if (nextMode === 'off') {
        setNoiseBtnUi('声场：关', false);
        return;
      }
      try {
        const AC = window.AudioContext || window.webkitAudioContext;
        noiseCtx = new AC();
        const bufSize = noiseCtx.sampleRate * 3;
        const buf = noiseCtx.createBuffer(1, bufSize, noiseCtx.sampleRate);
        const data = buf.getChannelData(0);
        let lastOut = 0;
        for (let i = 0; i < bufSize; i++) {
          const white = Math.random() * 2 - 1;
          data[i] = (lastOut + 0.02 * white) / 1.02;
          lastOut = data[i];
          data[i] *= 2.8;
        }
        const src = noiseCtx.createBufferSource();
        src.buffer = buf; src.loop = true;
        const filter = noiseCtx.createBiquadFilter();
        filter.type = 'lowpass'; filter.frequency.value = 420;
        noiseGain = noiseCtx.createGain();
        noiseGain.gain.value = nextMode === 'gamma40' ? 0.045 : 0.06;
        src.connect(filter); filter.connect(noiseGain); noiseGain.connect(noiseCtx.destination);
        src.start();

        if (nextMode === 'gamma40') {
          // 40Hz 伽马双耳节拍（左耳 200Hz / 右耳 240Hz，极轻柔音量辅助注意力耦合）
          const oscL = noiseCtx.createOscillator();
          const oscR = noiseCtx.createOscillator();
          const panL = noiseCtx.createStereoPanner ? noiseCtx.createStereoPanner() : null;
          const panR = noiseCtx.createStereoPanner ? noiseCtx.createStereoPanner() : null;
          const bGain = noiseCtx.createGain();
          oscL.type = 'sine'; oscR.type = 'sine';
          oscL.frequency.value = 200; oscR.frequency.value = 240;
          bGain.gain.value = 0.018;
          if (panL && panR) {
            panL.pan.value = -0.9; panR.pan.value = 0.9;
            oscL.connect(panL); panL.connect(bGain);
            oscR.connect(panR); panR.connect(bGain);
          } else {
            oscL.connect(bGain); oscR.connect(bGain);
          }
          bGain.connect(noiseCtx.destination);
          oscL.start(); oscR.start();
        }

        noiseMode = nextMode;
        setNoiseBtnUi(nextMode === 'gamma40' ? '声场：40Hz 伽马' : '声场：棕噪', true);
        showToast(nextMode === 'gamma40' ? '已切换至 40Hz 伽马双耳节拍心流声场（建议佩戴耳机）' : '已开启书房雨声棕噪专注声场');
      } catch { showToast('当前环境不支持 Web Audio'); }
    }
    document.getElementById('sessNoiseBtn').onclick = () => toggleFocusNoise(false);

    // Main Refresh
    let refreshPromise = null;
    let refreshRequested = false;
    function refresh() {
      if (refreshPromise) {
        refreshRequested = true;
        return refreshPromise;
      }

      const refreshRun = (async () => {
        do {
          refreshRequested = false;
          await refreshDashboard();
        } while (refreshRequested);
      })();
      refreshPromise = refreshRun.finally(async () => {
        refreshPromise = null;
        if (refreshRequested) {
          refreshRequested = false;
          await refresh();
        }
      });
      return refreshPromise;
    }

    async function refreshDashboard() {
      const dashboard = await api('/api/growth/dashboard');
      syncSession(dashboard);
      if (STATE?.ok) renderDashboard();
    }
    window.refreshDashboardNow = refresh;
    window.syncDesk = dashboard => {
      syncSession(dashboard);
      renderSessionBar();
    };
    function syncSession(dashboard) {
      STATE = dashboard;
      if (!STATE?.ok) {
        orbError();
        deskEl('Start').disabled = true;
        renderPilot();
        deskEl('Advice').textContent = '暂时无法获取主线，请检查连接。';
        return;
      }
      if (STATE.activeSession && STATE.activeSession.questId && STATE.activeSession.startedAt) {
        const pausedAtMs = STATE.activeSession.pausedAt ? Date.parse(STATE.activeSession.pausedAt) : 0;
        runningSession = {
          sessionId: STATE.activeSession.sessionId || '',
          questId: STATE.activeSession.questId,
          title: STATE.activeSession.title,
          targetMin: Number(STATE.activeSession.estMin) || 25,
          startedAt: Date.parse(STATE.activeSession.startedAt) || Date.now(),
          pausedAt: Number.isFinite(pausedAtMs) ? pausedAtMs : 0,
          pausedMs: Math.max(0, Number(STATE.activeSession.pausedMs) || 0),
        };
      } else {
        runningSession = null;
      }
      if (typeof window.syncOrbState === 'function') window.syncOrbState();
    }
    function renderDashboard() {
      const p = STATE.profile || {};
      const v = STATE.vitalState || {};
      const q = STATE.quota || {};
      const ins = STATE.insights || {};

      const vitalEl = document.getElementById('vitalPill');
      if (vitalEl) {
        document.getElementById('vitalPillText').textContent = `${v.label || '未接入体征'}${v.reason ? ' · ' + v.reason : ''}`;
        vitalEl.className = 'pill ' + (v.code === 'optimal' ? 'ok' : (v.code === 'low-energy' || v.code === 'high-stress' ? 'warn' : ''));
      }

      const budgetEl = document.getElementById('budgetBox');
      tweenNumberText(
        budgetEl,
        q.remainMin != null ? Number(q.remainMin) : NaN,
        (v) => `余量 ${v} 分${q.paused ? '（暂停）' : ''}`
      );
      if (budgetEl && q.remainMin != null) {
        const cap = Math.max(60, Number(q.monthlyMinutes || q.softCapMin || 180));
        const ratio = Math.max(0, Math.min(1, Number(q.remainMin) / cap));
        budgetEl.style.setProperty('--level', `${Math.round(ratio * 100)}%`);
        budgetEl.classList.toggle('empty', Number(q.remainMin) <= 0);
        budgetEl.classList.toggle('low', Number(q.remainMin) > 0 && ratio <= 0.2);
      }
      const coinsVal = Number(STATE.coins) || 0;
      tweenNumberText(document.getElementById('coinsBox'), coinsVal, (v) => `◈ ${v} 币`);
      const pauseBtn = document.getElementById('pauseBtn');
      if (pauseBtn) {
        pauseBtn.textContent = q.paused ? '恢复计费' : '暂停计费 30 分';
        pauseBtn.title = q.paused ? '恢复娱乐额度计费' : '暂停娱乐额度计费 30 分钟';
      }
      const settingsPauseBtn = document.getElementById('settingsPauseBtn');
      if (settingsPauseBtn) settingsPauseBtn.textContent = q.paused ? '恢复娱乐计费' : '暂停计费 30 分钟';
      document.getElementById('awakenBanner').style.display = p.onboarded ? 'none' : 'flex';

      const br = STATE.dailyBriefing;
      if (br) {
        const bb = document.getElementById('briefBody');
        if (bb) bb.textContent = br.body || '';
      }
      const fl = STATE.flowChannel;
      if (fl) {
        const fp = document.getElementById('flowPill');
        if (fp) {
          fp.textContent = `${fl.label} · 建议专注 ${fl.recommendedMin} 分`;
          fp.title = fl.advice || '';
          fp.className = 'pill ' + (fl.zone === 'overload' ? 'warn' : (fl.zone === 'stretch' ? 'ok' : ''));
        }
      }
      const coh = STATE.attentionCoherence;
      const cohEl = document.getElementById('coherencePill');
      if (coh && cohEl) {
        if (coh.status === 'deep' || coh.status === 'fragmented') {
          cohEl.style.display = 'inline-flex';
          cohEl.className = 'pill ' + (coh.status === 'deep' ? 'ok' : 'warn');
          cohEl.textContent = coh.label;
          cohEl.title = coh.advice || '';
        } else {
          cohEl.style.display = 'none';
        }
      }
      const rd = STATE.readiness;
      if (rd) {
        const kr = document.getElementById('kpiReadiness');
        if (kr) {
          kr.textContent = `${rd.score}/100`;
          kr.title = `规则估算，更新于 ${rd.computedAt ? fmtTime(rd.computedAt) : '未知时间'}`;
        }
      }
      if (STATE.telemetry) {
        const ko = document.getElementById('kpiOrder');
        if (ko) ko.textContent = `${STATE.telemetry.orderIndex}/100`;
      }
      if (fl) {
        const kf = document.getElementById('kpiFlow');
        if (kf) kf.textContent = `${fl.label} · ${fl.recommendedMin}分`;
      }
      if (STATE.forecast) {
        const kp = document.getElementById('kpiPace');
        const cal = STATE.calibration;
        if (kp) {
          kp.textContent = `+${STATE.forecast.expPerDay || 0} EXP/天`;
          if (cal && cal.label) kp.title = `时间预估校准：${cal.label} — ${cal.advice || ''}`;
        }
      }
      // 现实奖励商店与成长币面板渲染
      const shopCoinPill = document.getElementById('shopCoinPill');
      if (shopCoinPill) shopCoinPill.textContent = `◈ ${coinsVal} 币`;
      // 30 秒唯一极速下一步激励卡片（债务清零 / 2分钟速充 / 成长币可兑 / 实时充电）
      renderQuickLoopCard(STATE);
      const shopCapHint = document.getElementById('shopCapHint');
      if (shopCapHint) {
        const cap = STATE.budgetSoftCapMin || 180;
        shopCapHint.textContent = `真实推进、无感结算与 Git 提交都会累积成长币；娱乐余量满 ${cap} 分后，超出分钟按 1:2 自动转为成长币，避免通胀。`;
      }
      const rulesDetail = document.getElementById('rewardRulesDetail');
      const rewardRules = STATE.rewardRules;
      if (rulesDetail && rewardRules) {
        rulesDetail.innerHTML = `
          <div>已验证成果：预算 ×${rewardRules.verifiedBudgetMultiplier}、经验 ×1；掌握证据：预算 ×${rewardRules.masteryBudgetMultiplier}、经验 ×${rewardRules.masteryExpMultiplier}。</div>
          <div>口头自报：预算 ×${rewardRules.selfReport.budgetMultiplier}、经验 ×${rewardRules.selfReport.expMultiplier}；巅峰窗口 ×${rewardRules.optimalWindowExpMultiplier}；非口头自报成果当前共鸣 ×${rewardRules.flowExpMultiplier}。</div>
          <div>满足条件（掌握证据，或验证成果处于巅峰窗口）时暴击概率 ${Math.round(rewardRules.critical.chance * 100)}%，经验 ×${rewardRules.critical.expMultiplier}、额外 ${rewardRules.critical.bonusCoins} 币；余额超过 ${rewardRules.budgetSoftCapMin} 分后，每溢出 1 分转 ${rewardRules.overflowCoinsPerMinute} 币。</div>
          <div>状态准备度是规则估算，不是生理测量；生理数据见设备面板的设备来源与测量时间。</div>`;
      }
      const shopListEl = document.getElementById('shopList');
      if (shopListEl) {
        const items = STATE.shop || [];
        const pickRewardMeta = (it) => {
          const cost = Math.max(1, Number(it.costCoins) || 0);
          const grant = Math.max(0, Number(it.grantMinutes) || 0);
          const text = `${it.title || ''} ${it.note || ''}`;
          const tier = cost >= 200
            ? { code: 'LR', name: '幻彩秘藏', cls: 'tier-lr' }
            : cost >= 120
              ? { code: 'UR', name: '星穹珍藏', cls: 'tier-ur' }
              : cost >= 60
                ? { code: 'SSR', name: '鎏金犒赏', cls: 'tier-ssr' }
                : { code: 'SR', name: grant > 0 ? '极光通行' : '流光礼券', cls: 'tier-sr' };
          let iconSvg = '<svg viewBox="0 0 48 48" aria-hidden="true"><path d="M24 6l4.6 11.4L40 22l-11.4 4.6L24 38l-4.6-11.4L8 22l11.4-4.6z"/><circle cx="24" cy="22" r="3.4" class="emblem-core"/></svg>';
          if (/游戏|开玩|额度|免责|通行|电竞|主机/.test(text) || grant > 0) {
            iconSvg = '<svg viewBox="0 0 48 48" aria-hidden="true"><rect x="7" y="15" width="34" height="20" rx="10"/><path d="M16 21v8M12 25h8"/><circle cx="31" cy="23" r="1.8" class="emblem-core"/><circle cx="35" cy="27" r="1.8" class="emblem-core"/><path d="M24 8v5" opacity=".65"/></svg>';
          } else if (/咖啡|手冲|奶茶|甜品|喝|吃|大餐|茶/.test(text)) {
            iconSvg = '<svg viewBox="0 0 48 48" aria-hidden="true"><path d="M11 21h20v9a9 9 0 0 1-9 9h-2a9 9 0 0 1-9-9z"/><path d="M31 23h4a4 4 0 0 1 0 8h-4"/><path d="M16 15c0-2.5 2-2.5 2-5M22 15c0-2.5 2-2.5 2-5M28 15c0-2.5 2-2.5 2-5" opacity=".8"/></svg>';
          } else if (/书|课程|知识|学习|买|装备|硬件/.test(text)) {
            iconSvg = '<svg viewBox="0 0 48 48" aria-hidden="true"><path d="M10 13c5 0 10 1.4 14 4.2 4-2.8 9-4.2 14-4.2v22c-5 0-10 1.4-14 4.2-4-2.8-9-4.2-14-4.2z"/><path d="M24 17.2v22"/><circle cx="24" cy="10" r="2.2" class="emblem-core"/></svg>';
          } else if (/放空|周末|休假|充电|电影|睡|旅行|散步/.test(text)) {
            iconSvg = '<svg viewBox="0 0 48 48" aria-hidden="true"><path d="M31.5 29.8A13 13 0 0 1 18.2 16.5a13 13 0 0 1 3.6-8.9A14.5 14.5 0 1 0 38.4 28.2a13 13 0 0 1-6.9 1.6z"/><path d="M33 11l1.2 3 3 1.2-3 1.2-1.2 3-1.2-3-3-1.2 3-1.2z" class="emblem-core"/></svg>';
          }
          return { cost, grant, tier, iconSvg };
        };
        shopListEl.innerHTML = items.map((it, idx) => {
          const { cost, grant, tier, iconSvg } = pickRewardMeta(it);
          const canAfford = coinsVal >= cost;
          const pct = Math.max(0, Math.min(100, Math.round((coinsVal / cost) * 100)));
          const missing = Math.max(1, cost - coinsVal);
          const serial = String(idx + 1).padStart(3, '0') + '/' + String(Math.max(items.length, 4)).padStart(3, '0');
          return `
            <div class="reward-holo ${tier.cls}${canAfford ? ' is-affordable' : ''}">
              <div class="reward-holo__rotator">
                <div class="reward-holo__front">
                  <div class="reward-holo__vortex" aria-hidden="true"></div>
                  <div class="reward-holo__pattern" aria-hidden="true"></div>
                  <div class="reward-holo__sparkles" aria-hidden="true"></div>
                  <div class="reward-holo__top">
                    <div class="reward-holo__head-left">
                      <span class="reward-holo__rarity">${tier.code}</span>
                      <h3 class="reward-holo__title">${esc(it.title)}</h3>
                    </div>
                    <div class="reward-holo__top-right">
                      <span class="reward-holo__cost"><small>◈</small><b>${cost}</b><i class="reward-holo__orb" aria-hidden="true"></i></span>
                      <button type="button" class="reward-holo__del" data-click="deleteShopItemUi" data-a0="${esc(it.id)}" data-a1="${esc(it.title)}" title="移除此奖励" aria-label="移除奖励 ${esc(it.title)}">×</button>
                    </div>
                  </div>
                  <div class="reward-holo__stage">
                    <div class="reward-holo__halo" aria-hidden="true"></div>
                    <div class="reward-holo__ring" aria-hidden="true"></div>
                    <div class="reward-holo__ring ring-2" aria-hidden="true"></div>
                    <div class="reward-holo__emblem">${iconSvg}</div>
                  </div>
                  <div class="reward-holo__bottom">
                    <div class="reward-holo__move">
                      <span class="reward-holo__move-tag">${grant > 0 ? `⚡ +${grant} 分钟自由额度` : `✦ ${tier.name}`}</span>
                      <span class="reward-holo__move-val">${canAfford ? 'READY' : `${pct}%`}</span>
                    </div>
                    <p class="reward-holo__note">${esc(it.note || '无罪恶感犒劳自己的真实成长奖励')}</p>
                    <div class="reward-holo__meter">
                      <div class="reward-holo__track"><i style="width:${pct}%"></i></div>
                    </div>
                    <button type="button" class="reward-holo__btn ${canAfford ? 'primary' : 'ghost'}" ${canAfford ? '' : 'disabled'} data-click="redeemShopItemUi" data-a0="${esc(it.id)}" data-a1="${esc(it.title)}" data-n2="${cost}">
                      ${canAfford ? '✦ 立即兑换奖励' : `差 ${missing} 成长币解锁`}
                    </button>
                    <div class="reward-holo__foot">
                      <span class="reward-holo__serial">SG · ${serial} ★</span>
                      <span class="reward-holo__rule">${canAfford ? '可立即触发' : `◈ ${Math.min(coinsVal, cost)}/${cost}`}</span>
                    </div>
                  </div>
                  <div class="reward-holo__shine" aria-hidden="true"></div>
                  <div class="reward-holo__glare" aria-hidden="true"></div>
                </div>
              </div>
            </div>
          `;
        }).join('') || '<div class="muted" style="font-size:12.5px;">暂无自定义奖励，点右上角「+ 自定义奖励」添加你想犒劳自己的现实奖励。</div>';
      }
      const shopLogEl = document.getElementById('shopLogList');
      if (shopLogEl) {
        const logs = (STATE.shopLog || []).slice(0, 5);
        shopLogEl.innerHTML = logs.length
          ? `<div class="muted" style="font-size:11.5px; margin-bottom:4px;">近期兑换记录</div>` + logs.map((lg) => `
              <div class="feed-item" style="padding:6px 0;">
                <span class="ts">${esc((lg.ts || '').slice(5, 16).replace('T', ' '))}</span>
                <span>兑换「<strong>${esc(lg.title)}</strong>」· -${lg.costCoins} 币</span>
              </div>
            `).join('')
          : '';
      }

      const reentryBtn = document.getElementById('reentryBtn');
      if (reentryBtn) reentryBtn.style.display = STATE.reentry?.available ? 'inline-flex' : 'none';
      // 隐藏任务横幅
      const hqEl = document.getElementById('hiddenQuestBanner');
      const hq = STATE.hiddenQuest;
      if (hqEl) {
        if (hq && hq.available) {
          hqEl.style.display = 'flex';
          hqEl.style.justifyContent = 'space-between';
          hqEl.style.alignItems = 'center';
          hqEl.style.gap = '10px';
          hqEl.innerHTML = `
            <div>
              <div style="font-size:11px; font-weight:600; color:var(--warn);">✦ ${esc(hq.badge || '隐藏任务')}</div>
              <div style="font-size:13px; font-weight:600; color:var(--ink); margin-top:2px;">${esc(hq.title)}</div>
              <div class="muted" style="font-size:11.5px; margin-top:2px;">${esc(hq.desc || '')}</div>
            </div>
            <button class="primary" style="white-space:nowrap; padding:6px 12px; font-size:12px;" data-click="acceptHiddenQuestUi">接取任务</button>
          `;
        } else {
          hqEl.style.display = 'none';
        }
      }
      const ch = STATE.chronobiology;
      const cp = document.getElementById('chronoPill');
      if (ch && cp) {
        if (ch.ultradianAlert) {
          cp.style.display = 'inline-flex';
          cp.className = 'pill warn';
          cp.textContent = `超日节律 · 已连续 ${ch.continuousFocusMin} 分，建议休 10 分`;
          cp.title = ch.advice || '';
        } else if (ch.isGoldenNow) {
          cp.style.display = 'inline-flex';
          cp.className = 'pill ok';
          cp.textContent = `黄金高产窗 · ${ch.currentSlotLabel}`;
          cp.title = ch.advice || '';
        } else {
          cp.style.display = 'none';
        }
      }

      // 未来推演（下一境界预计天数 + 晚间护签预警）
      const fc = STATE.forecast;
      if (fc) {
        const rf = document.getElementById('realmForecast');
        if (rf) rf.textContent = fc.summary || '';
        const srp = document.getElementById('streakRiskPill');
        if (srp) {
          if (fc.streakRisk && fc.streakRisk.level === 'high') {
            srp.style.display = 'inline-flex';
            srp.textContent = `🛡 ${fc.streakRisk.label}`;
            srp.title = fc.streakRisk.message || '';
          } else {
            srp.style.display = 'none';
          }
        }
      }

      // 个人知识星图 SVG（发光星云星轨概念图谱，点击节点自动筛选知识库）
      const kg = STATE.knowledgeGraph;
      const kgWrap = document.getElementById('kgWrap');
      if (kg && kgWrap) {
        const nodes = kg.nodes || [];
        const edges = kg.edges || [];
        const km = document.getElementById('kgMeta');
        if (km) km.textContent = nodes.length ? `已萃取 ${nodes.length} 个核心概念 · 悬停高亮关联，点击筛选笔记` : '留下更多带笔记的成果后自动织网';
        if (!nodes.length) {
          kgWrap.innerHTML = '<div class="muted" style="padding:10px 0;">暂无足够概念节点，完成带笔记的主线后将自动生成你的知识星图。</div>';
        } else {
          const W = 760, H = 330, cx = W / 2, cy = H / 2;
          const pos = {};
          const maxW = Math.max(1, ...nodes.map((n) => n.weight || 1));
          const ring1Count = Math.min(6, Math.max(0, nodes.length - 1));
          const ring2Count = Math.max(0, nodes.length - 7);
          nodes.forEach((n, idx) => {
            if (idx === 0) {
              pos[n.id] = { x: cx, y: cy, ring: 0 };
            } else {
              const ring = idx <= 6 ? 1 : 2;
              const ringCount = ring === 1 ? ring1Count : Math.max(1, ring2Count);
              const localIdx = ring === 1 ? (idx - 1) : (idx - 7);
              const angle = (Math.PI * 2 * localIdx) / ringCount - Math.PI / 2 + (ring === 2 ? Math.PI / Math.max(4, ringCount) : 0.14);
              const rx = ring === 1 ? 168 : 302;
              const ry = ring === 1 ? 82 : 122;
              pos[n.id] = {
                x: Math.round(cx + Math.cos(angle) * rx),
                y: Math.round(cy + Math.sin(angle) * ry),
                ring,
              };
            }
          });
          const dustSeeds = [
            [64, 48, 1.4], [142, 26, 1.1], [238, 44, 1.2], [534, 34, 1.5], [648, 52, 1.2], [708, 96, 1.3],
            [52, 246, 1.2], [116, 294, 1.4], [254, 304, 1.1], [506, 298, 1.3], [656, 278, 1.5], [718, 224, 1.1],
            [184, 152, 1.0], [588, 168, 1.1],
          ];
          const dustSvg = dustSeeds.map(([dx, dy, dr], i) => `<circle class="sg-kg-dust" cx="${dx}" cy="${dy}" r="${dr}" style="animation-delay:${(i * 0.35).toFixed(2)}s" />`).join('');
          const orbitSvg = `
            <ellipse class="sg-kg-orbit" cx="${cx}" cy="${cy}" rx="168" ry="82" />
            <ellipse class="sg-kg-orbit outer" cx="${cx}" cy="${cy}" rx="302" ry="122" />
          `;
          const edgeSvg = edges.map((e, idx) => {
            const a = pos[e.source], b = pos[e.target];
            if (!a || !b) return '';
            const mx = (a.x + b.x) / 2;
            const my = (a.y + b.y) / 2;
            const dx = b.x - a.x;
            const dy = b.y - a.y;
            const len = Math.hypot(dx, dy) || 1;
            const bend = (idx % 2 === 0 ? 1 : -1) * Math.min(22, len * 0.09);
            const qx = (mx - (dy / len) * bend).toFixed(1);
            const qy = (my + (dx / len) * bend).toFixed(1);
            const sw = Math.min(2.4, 0.9 + (e.weight || 1) * 0.38).toFixed(2);
            return `<path class="sg-kg-edge" data-source="${esc(e.source)}" data-target="${esc(e.target)}" d="M${a.x} ${a.y} Q${qx} ${qy} ${b.x} ${b.y}" stroke-width="${sw}" />`;
          }).join('');
          const measureLabelWidth = (text) => {
            let units = 0;
            for (const ch of text) units += ch.charCodeAt(0) > 127 ? 11.4 : 6.8;
            return Math.max(46, Math.round(units + 18));
          };
          const nodeSvg = nodes.map((n, idx) => {
            const p = pos[n.id];
            const ratio = (n.weight || 1) / maxW;
            const r = idx === 0 ? 17 : (p.ring === 1 ? Math.round(8.5 + ratio * 4) : Math.round(6.5 + ratio * 3.5));
            const tier = idx === 0 ? 'core' : (p.ring === 1 ? 'inner' : 'outer');
            const fullLabel = String(n.label || '');
            const displayLabel = fullLabel.length > 10 ? `${fullLabel.slice(0, 9)}…` : fullLabel;
            const pillW = measureLabelWidth(displayLabel);
            const pillH = idx === 0 ? 24 : 21;
            const labelY = p.y + r + (idx === 0 ? 18 : 15);
            return `
              <g class="sg-kg-node tier-${tier}" data-node="${esc(n.id)}" role="button" tabindex="0" style="animation-delay:${Math.min(300, idx * 28)}ms;" data-click="filterKbByConcept" data-a0="${esc(fullLabel)}">
                <title>${esc(fullLabel)} · 关联度 ${n.weight || 1}（点击筛选笔记）</title>
                <circle class="kg-halo" cx="${p.x}" cy="${p.y}" r="${r + (idx === 0 ? 13 : 8)}" />
                ${idx === 0 ? `<circle class="kg-ring" cx="${p.x}" cy="${p.y}" r="${r + 6}" />` : ''}
                <circle class="kg-star" cx="${p.x}" cy="${p.y}" r="${r}" fill="url(#sgKgGrad-${tier})" />
                <circle class="kg-glint" cx="${(p.x - r * 0.28).toFixed(1)}" cy="${(p.y - r * 0.28).toFixed(1)}" r="${Math.max(1.8, r * 0.24).toFixed(1)}" />
                <rect class="kg-pill" x="${Math.round(p.x - pillW / 2)}" y="${Math.round(labelY - pillH / 2)}" width="${pillW}" height="${pillH}" rx="${Math.round(pillH / 2)}" />
                <text class="kg-label" x="${p.x}" y="${labelY + 4}" text-anchor="middle">${esc(displayLabel)}</text>
              </g>
            `;
          }).join('');
          kgWrap.innerHTML = `<div class="kg-stage"><svg class="kg-svg" viewBox="0 0 ${W} ${H}" aria-label="个人知识星图"><defs><radialGradient id="sgKgNebula" cx="50%" cy="50%" r="54%"><stop offset="0%" stop-color="#6b85ff" stop-opacity=".22"/><stop offset="52%" stop-color="#9e7bff" stop-opacity=".08"/><stop offset="100%" stop-color="#6b85ff" stop-opacity="0"/></radialGradient><radialGradient id="sgKgGrad-core" cx="35%" cy="32%" r="70%"><stop offset="0%" stop-color="#ffffff"/><stop offset="46%" stop-color="#a8c3ff"/><stop offset="100%" stop-color="#5d76ff"/></radialGradient><radialGradient id="sgKgGrad-inner" cx="35%" cy="32%" r="70%"><stop offset="0%" stop-color="#f0f5ff"/><stop offset="52%" stop-color="#8daeff"/><stop offset="100%" stop-color="#7c63f6"/></radialGradient><radialGradient id="sgKgGrad-outer" cx="35%" cy="32%" r="70%"><stop offset="0%" stop-color="#eef7ff"/><stop offset="55%" stop-color="#7dd3fc"/><stop offset="100%" stop-color="#6b7ff5"/></radialGradient></defs><ellipse cx="${cx}" cy="${cy}" rx="310" ry="135" fill="url(#sgKgNebula)" />${dustSvg}${orbitSvg}<g class="sg-kg-edges">${edgeSvg}</g><g class="sg-kg-nodes">${nodeSvg}</g></svg></div>`;
        }
      }

      if (STATE.hostTitle && STATE.hostTitle.name) {
        if (window.__seenRealmName && window.__seenRealmName !== STATE.hostTitle.name) {
          showCeremony('REALM BREAKTHROUGH', `境界突破：${STATE.hostTitle.mark} ${STATE.hostTitle.name}`, `宿主综合等级已达 Lv.${STATE.hostLevel}，已自动铭刻编年史`);
          window.speakSystem(`恭喜宿主突破至${STATE.hostTitle.name}境界，当前等级${STATE.hostLevel}级。`);
        }
        window.__seenRealmName = STATE.hostTitle.name;
      }

      // 7-day strip + Earned Streak Freeze Shield
      const shieldTxt = ins.freezeShields && ins.freezeShields.available > 0 ? ` · 🛡${ins.freezeShields.available}` : '';
      document.getElementById('streakPill').textContent = `连击 ${ins.streak || 0} 天 · ${ins.activeDays7 || 0}/7${shieldTxt}`;
      const todayYmd = (STATE.quests && STATE.quests.date) || '';
      document.getElementById('dayStrip').innerHTML = (ins.last7Days || []).map((d) => `
        <div class="day-cell ${d.met ? 'met' : ''} ${d.date === todayYmd ? 'today' : ''}" title="${esc(d.date)}：${d.count} 条成果">
          <div class="day-week">${d.date === todayYmd ? '今天' : '周' + '日一二三四五六'[new Date(d.date + 'T12:00:00').getDay()]}</div>
          <div>${esc(d.label)}</div>
          <span class="day-seal-dot" aria-hidden="true"></span>
        </div>
      `).join('');
      document.getElementById('reviewNote').textContent = ins.reviewNote || '';

      // Recall Card (FSRS Power-Law Retention)
      const rc = STATE.recallCard;
      const rcSec = document.getElementById('recallSection');
      if (rc) {
        rcSec.style.display = 'block';
        document.getElementById('recallDate').textContent =
          rc.retentionPct != null ? `FSRS 保持率 ${rc.retentionPct}%` : (rc.date || '');
        document.getElementById('recallPrompt').textContent = `还记得在「${rc.questTitle}」里留下的核心结论吗？先回想 5 秒`;
        const ansBox = document.getElementById('recallAnswerBox');
        ansBox.style.display = 'none';
        ansBox.textContent = rc.note || '';
        document.getElementById('recallActions').innerHTML = `<button class="primary" data-click="revealRecall" data-a0="${esc(rc.artifactId)}">揭晓原话</button>`;
      } else {
        rcSec.style.display = 'none';
      }

      // Main Quests
      const expandedReceipts = new Set(Array.from(document.querySelectorAll('#mainList details[open]'), el => el.dataset.quest));
      const attrMap = Object.fromEntries((p.attributes || []).map((a) => [a.id, a]));
      document.getElementById('mainList').innerHTML = (STATE.quests.main || []).map((m) => {
        const isRun = runningSession && runningSession.questId === m.id;
        const isRecommended = !isRun && STATE.nextBestAction?.action === 'start_main' && STATE.nextBestAction.targetId === m.id;
        const attr = attrMap[m.attrId];
        const attrTag = attr ? attr.name : m.attrId;
        const resumeHtml = /^https?:\/\//i.test(m.resumeTarget || '')
          ? `<a href="${esc(m.resumeTarget)}" target="_blank" style="color:var(--ink);">${esc(m.resumeTarget)}</a>`
          : esc(m.resumeTarget || '');
        return `
        <div data-task="${esc(m.id)}" class="quest-main ${isRun ? 'running' : ''}">
          <div class="quest-head">
            <div>
              <div class="quest-title"><button class="task-grip" draggable="true" data-move="${esc(m.id)}" data-click="moveMain" data-a0="${esc(m.id)}" aria-label="调整主线顺序" title="拖动排序，或点击调整顺序">⠿</button> ${esc(m.title)}</div>
              ${m.nextStep ? `<div style="font-size:12.5px; color:var(--ink); margin-top:3px;"><strong>下次先做：</strong>${esc(m.nextStep)}</div>` : ''}
              ${resumeHtml || m.lastNote ? `<div class="quest-note">${[resumeHtml, esc(m.lastNote || '')].filter(Boolean).join(' · ')}</div>` : ''}
            </div>
            <div style="display:flex; gap:5px; flex-shrink:0;">
              <button class="icon-btn" aria-label="编辑主线：${esc(m.title)}" data-click="openQuestEditor" data-a0="main" data-a1="${esc(m.id)}">编辑</button>
              <button class="icon-btn danger" aria-label="删除主线：${esc(m.title)}" data-click="removeQuest" data-a0="${esc(m.id)}">删除</button>
            </div>
          </div>
          <div class="quest-meta">
            <span>${esc(attrTag)} +${m.rewardExp} EXP</span>
            ${m.rewardMin > 0 ? `<span>+${m.rewardMin} 分钟自由时间</span>` : ''}
            <button class="icon-btn" data-click="inspectQuest" data-a0="${esc(m.id)}">已推进 ${m.progressCount || 0} 轮 · 查看记录</button>
          </div>
          ${m.lastReceipt ? `<details class="quest-receipt" data-quest="${esc(m.id)}" ${expandedReceipts.has(String(m.id)) ? 'open' : ''}>
            <summary>最近回执</summary>
            <div>投入 · ${esc(m.lastReceipt.input?.summary || '暂无记录')}</div>
            <div>产出 · ${esc(m.lastReceipt.output?.summary || '暂无记录')}</div>
            <div>掌握 · ${esc(m.lastReceipt.mastery?.summary || '待验证')}</div>
          </details>` : ''}
          <div class="row">
            ${isRun
              ? `<button class="primary" aria-label="结束并结算主线：${esc(m.title)}" data-click="finishRunning">结束并结算</button>`
              : `<button class="${isRecommended ? 'ghost' : 'primary'}" aria-label="开始推进主线：${esc(m.title)}，任务计时预估 ${m.estMin || 25} 分钟" title="按该主线的预估时长开启计时" data-click="startQuest" data-a0="${esc(m.id)}">开始推进 · ${m.estMin || 25} 分钟</button>
                 <button class="ghost" aria-label="直接结算主线：${esc(m.title)}" data-click="openComplete" data-a0="${esc(m.id)}">直接结算</button>`}
          </div>
        </div>`;
      }).join('') || '<div class="muted">暂无主线，点击右上角新建或让 AI 帮你拆解第一步。</div>';

      // Events & Daily
      document.getElementById('eventList').innerHTML = (STATE.quests.events || []).map((e) => `
        <div class="item-row">
          <div>
            <strong>${esc(e.title)}</strong>
            <div class="muted">${esc(e.desc || '')}</div>
          </div>
          ${e.status === 'done'
            ? '<span class="pill ok">已完成</span>'
            : `<button aria-label="完成状态事件：${esc(e.title)}，奖励 ${e.rewardMin} 分钟" data-click="quickComplete" data-a0="${esc(e.id)}">完成 · +${e.rewardMin}分</button>`}
        </div>
      `).join('');

      document.getElementById('dailyList').innerHTML = (STATE.quests.daily || []).map((d) => `
        <div class="item-row">
          <div>
            <strong>${esc(d.title)}</strong>
            <div class="muted">+${d.rewardExp} EXP · +${d.rewardMin} 分</div>
          </div>
          <div style="display:flex; gap:6px; align-items:center;">
            ${d.status === 'done'
              ? '<span class="pill ok">今日已达成</span>'
              : `<button aria-label="结算日常支线：${esc(d.title)}" data-click="openComplete" data-a0="${esc(d.id)}" data-n1="0" data-a2="daily">结算</button>`}
            <button class="icon-btn danger" aria-label="删除日常支线：${esc(d.title)}" data-click="removeQuest" data-a0="${esc(d.id)}">×</button>
          </div>
        </div>
      `).join('') || '<div class="muted">暂无日常支线</div>';

      // Host Realm Overview
      const ov = STATE.hostOverview || {};
      const realmBar = document.getElementById('realmProgressBar');
      if (realmBar) {
        const lvPct = Math.max(4, Math.min(100, Number(STATE.hostLevelPct || (((STATE.hostLevel || 1) % 5) * 20) || 20)));
        realmBar.style.width = `${lvPct}%`;
      }
      document.getElementById('realmMark').textContent = ov.realmMark || 'Ⅰ';
      document.getElementById('realmTitle').textContent = `${ov.realm || '初醒宿主'} · Lv.${STATE.hostLevel || 1}`;
      document.getElementById('realmSub').textContent =
        `累计 ${ov.totalExp || 0} EXP · 成果 ${ov.totalArtifacts || 0} 条${ov.nextRealm ? ` · 距「${ov.nextRealm}」还差 ${ov.nextRealmGap} 级` : ' · 已达最高境界'}`;
      document.getElementById('realmBalance').innerHTML =
        (ov.strongest ? `优势：${esc(ov.strongest.name)} Lv.${ov.strongest.level}` : '') +
        (ov.weakest && ov.strongest && ov.weakest.id !== ov.strongest.id ? `<br>待补强：${esc(ov.weakest.name)} Lv.${ov.weakest.level}` : '');

      // Radar & Attributes
      renderAttrRadar(p.attributes || []);
      const oldExp = new Map([...document.querySelectorAll('#attrList [data-exp]')].map(el=>[el.dataset.exp,el.dataset.numVal]));
      document.getElementById('attrList').innerHTML = (p.attributes || []).map((a) => `
        <div class="attr-row">
          <div class="attr-head">
            <span><strong>${esc(a.name)}</strong> <span class="kbd" style="margin-left:4px;">Lv.${a.level}</span>${a.dreyfusStage ? `<span class="muted" style="font-size:11px; margin-left:6px;">${esc(a.dreyfusStage.name)}</span>` : ''}${a.rusty ? `<span class="pill warn" style="margin-left:6px; padding:1px 6px; font-size:10.5px;">需温习 · ${a.daysSincePractice}天</span>` : ''}</span>
            <span style="display:flex; align-items:center; gap:6px;">
              <span class="muted" data-exp="${esc(a.id)}" style="font-family:var(--mono);">${a.into}/${a.need}</span>
              <button class="icon-btn" style="padding:2px 7px; font-size:11px;" aria-label="重命名成长属性：${esc(a.name)}" data-click="renameAttr" data-a0="${esc(a.id)}">改名</button>
              ${(p.attributes || []).length > 1 ? `<button class="icon-btn danger" style="padding:2px 7px; font-size:11px;" aria-label="删除成长属性：${esc(a.name)}" data-click="removeAttr" data-a0="${esc(a.id)}">×</button>` : ''}
            </span>
          </div>
          <div class="bar"><i style="width:${a.pct || 0}%"></i></div>
        </div>
      `).join('');
      document.querySelectorAll('#attrList [data-exp]').forEach((el,i)=>{
        const attr = p.attributes[i];
        if (oldExp.has(attr.id)) el.dataset.numVal = oldExp.get(attr.id);
        tweenNumberText(el,attr.into,value=>value+'/'+attr.need);
      });

      // Milestones
      const ms = STATE.milestones || [];
      document.getElementById('milestoneCount').textContent = `${ms.filter((x) => x.unlocked).length}/${ms.length}`;
      document.getElementById('milestoneGrid').innerHTML = ms.map((m) => `
        <div class="m-badge ${m.unlocked ? 'on' : ''}">
          <div><strong>${esc(m.name)}</strong></div>
          <div class="muted" style="font-size:11px; margin-top:2px;">${esc(m.desc)}</div>
        </div>
      `).join('');

      // Trial title matches are suggestions only until the user confirms them.
      const trials = STATE.trials || [];
      const trialMatches = STATE.trialMatches || [];
      document.getElementById('trialMatchList').innerHTML = trialMatches.map((match) => {
        const targets = trials.flatMap((trial) => (trial.steps || [])
          .filter((step) => !step.done && !step.failed && trial.status !== 'cleared')
          .map((step) => ({ trialId: trial.id, trialTitle: trial.title, stepId: step.id, stepTitle: step.title })));
        const options = targets.map((target) => `<option value="${esc(target.trialId)}|${esc(target.stepId)}" ${target.trialId === match.selectedTrialId && target.stepId === match.selectedStepId ? 'selected' : ''}>${esc(target.trialTitle)} · ${esc(target.stepTitle)}</option>`).join('');
        return `<div class="feed-item" style="border:1px dashed var(--gold);margin-bottom:8px;">
          <div><strong>待确认试炼关联</strong> <span class="muted">${esc(match.sourceTitle)}</span></div>
          <div class="muted" style="font-size:11px;margin:4px 0;">标题只用于提出候选，不会自动推进或证明掌握。</div>
          <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
            <select id="trialMatchTarget-${esc(match.id)}" aria-label="选择试炼关联目标">${options}</select>
            <button data-click="resolveTrialMatchUi" data-a0="${esc(match.id)}" data-a1="confirm">确认候选</button>
            <button data-click="resolveTrialMatchUi" data-a0="${esc(match.id)}" data-a1="correct">改为所选节点</button>
            <button class="ghost" data-click="resolveTrialMatchUi" data-a0="${esc(match.id)}" data-a1="reject">不相关</button>
          </div>
        </div>`;
      }).join('');
      document.getElementById('trialList').innerHTML = trials.map((t) => {
        const total = (t.steps || []).length || 1;
        const doneCnt = (t.steps || []).filter((s) => s.done).length;
        const pct = Math.round((doneCnt / total) * 100);
        return `
        <div class="quest-main" style="margin-bottom:10px;">
          <div class="quest-head">
            <div>
              <div class="quest-title">${esc(t.title)} ${t.status === 'cleared' ? '<span class="pill ok" style="margin-left:6px;">已通关</span>' : ''}</div>
              <div class="muted">进度 ${doneCnt}/${total}（${pct}%）· 通关奖励 +${t.rewardExp} EXP / +${t.rewardMin} 分</div>
            </div>
            <button class="icon-btn danger" aria-label="删除阶段试炼：${esc(t.title)}" data-click="removeTrial" data-a0="${esc(t.id)}">×</button>
          </div>
          <div class="bar" style="margin:8px 0 10px;"><i style="width:${pct}%; background:${t.status === 'cleared' ? 'var(--ok)' : 'var(--gold)'};"></i></div>
          <div class="trial-stepper">
            ${(t.steps || []).map((s, sIdx, arr) => {
              const firstTodo = arr.findIndex((x) => !x.done && !x.failed);
              const cls = s.done ? 'done' : (s.failed ? 'failed' : (sIdx === firstTodo ? 'current' : ''));
              return `
              <div class="trial-step ${cls}">
                <span class="trial-node" aria-hidden="true"></span>
                <div style="min-width:0; flex:1;">
                  <span style="${s.done ? 'text-decoration:line-through; color:var(--muted);' : (s.failed ? 'color:var(--warn);' : '')}">${esc(s.title)}</span>
                  ${s.failed && s.failReason ? `<div class="muted" style="font-size:11px; color:var(--warn); margin-top:2px;">${esc(s.failReason)}</div>` : ''}
                  ${s.done && s.autoVerified && s.note ? `<div class="muted" style="font-size:11px; margin-top:2px;">${esc(s.note)}</div>` : ''}
                </div>
                ${s.done
                  ? `<span class="muted" style="font-size:11px; white-space:nowrap;">${s.autoVerified ? '自动攻克' : '已攻克'}</span>`
                  : (s.failed
                    ? `<div style="display:flex; align-items:center; gap:6px; flex-shrink:0;"><span class="pill warn" style="font-size:10.5px;">已超时失败</span><button class="icon-btn" aria-label="重置试炼「${esc(t.title)}」节点：${esc(s.title)}" data-click="resetTrialStepUi" data-a0="${esc(t.id)}" data-a1="${esc(s.id)}">重置再战</button></div>`
                    : `<button class="icon-btn" aria-label="攻克试炼「${esc(t.title)}」节点：${esc(s.title)}" data-click="clearTrialStep" data-a0="${esc(t.id)}" data-a1="${esc(s.id)}">攻克节点</button>`)}
              </div>`;
            }).join('')}
          </div>
        </div>`;
      }).join('') || '<div class="muted">暂无进行中的阶段试炼，点右上角「立下试炼」挑战中长期硬骨头。</div>';

      // Chronicle Timeline (宣纸纵轴时间线)
      const chrs = STATE.chronicle || [];
      document.getElementById('chronicleList').innerHTML = chrs.length
        ? `<div class="chronicle-timeline">${chrs.map((c) => {
            const isMile = /突破|通关|进化|铭刻|里程碑/.test(String(c.title || ''));
            return `
            <div class="chronicle-item ${isMile ? 'milestone' : ''}">
              <span class="chronicle-dot" aria-hidden="true"></span>
              <span class="ts">${esc(c.date)}</span>
              <strong>${esc(c.title)}</strong>
              ${c.detail ? `<div class="muted">${esc(c.detail)}</div>` : ''}
            </div>`;
          }).join('')}</div>`
        : '<div class="muted">完成属性突破或通关阶段试炼后，这里将铭刻你的成长编年史。</div>';

      // Artifacts
      document.getElementById('artifactList').innerHTML = (STATE.recentArtifacts || []).slice(0, 5).map((a) => {
        const isRevoked = a.status === 'revoked';
        const isDismissed = a.status === 'dismissed';
        const tierClass = isDismissed || isRevoked || a.trustTier === 'self_report'
          ? 'warn'
          : (a.trustTier === 'mastery' ? 'ok' : '');
        const tierLabel = isRevoked ? '已诚实撤回' : (isDismissed ? '已退回' : (a.trustLabel || a.evidenceType));
        const sealHtml = (!isRevoked && !isDismissed && a.status === 'verified')
          ? `<span class="seal-stamp ${a.trustTier === 'mastery' ? 'mastery' : ''}" title="客观证据已留痕">${a.trustTier === 'mastery' ? '破壁' : '已证'}</span>`
          : '';
        return `
        <div class="feed-item" style="${isRevoked || isDismissed ? 'opacity:.5;' : ''}">
          <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap;">
            <div>
              <span class="ts">${fmtTime(a.ts)}</span>
              <strong>${esc(a.questTitle)}</strong>
              <span class="pill ${tierClass}" style="margin-left:4px;">${esc(tierLabel)}</span>${sealHtml}
            </div>
            ${(!isRevoked && a.status === 'verified')
              ? `<button class="icon-btn danger" style="font-size:11px; padding:2px 7px;" aria-label="撤回成果：${esc(a.questTitle)}" data-click="revokeArt" data-a0="${esc(a.id)}">撤回</button>`
              : ''}
          </div>
          ${!isDismissed ? `<div class="muted">${esc(a.note || '')}${!isRevoked && a.rewardMin ? ` · +${a.rewardMin}分 / +${a.rewardExp} EXP` : ''}</div>` : ''}
          ${a.status === 'pending_review'
            ? `<div class="row"><button aria-label="确认结算成果：${esc(a.questTitle)}" data-click="resolveArt" data-a0="${esc(a.id)}" data-b1="true">确认结算</button><button class="ghost" aria-label="退回成果：${esc(a.questTitle)}" data-click="resolveArt" data-a0="${esc(a.id)}" data-b1="false">退回</button></div>`
            : ''}
        </div>`;
      }).join('') || '<div class="muted">完成一次推进后，你的成果会留在这里。</div>';

      // If-Then Protocols (Implementation Intentions)
      const todayKey = (STATE.quests && STATE.quests.date) || '';
      document.getElementById('protocolList').innerHTML = (STATE.protocols || []).map((pr) => {
        const hitToday = pr.lastHitDate === todayKey;
        return `
        <div class="item-row">
          <div style="flex:1; padding-right:8px;">
            <div style="font-size:13px;"><strong>如果</strong> ${esc(pr.ifTrigger)}${pr.autoForged ? '<span class="pill" style="margin-left:6px; padding:1px 6px; font-size:10px;">自动进化</span>' : ''}</div>
            <div class="muted"><strong>就</strong> ${esc(pr.thenAction)} · 累计践行 ${pr.hits || 0} 次</div>
          </div>
          <div style="display:flex; gap:5px; align-items:center; flex-shrink:0;">
            ${hitToday
              ? '<span class="pill ok">今日已践行</span>'
              : `<button class="icon-btn" data-click="hitProtocol" data-a0="${esc(pr.id)}">践行 +15</button>`}
            <button class="icon-btn danger" aria-label="删除行为契约：如果 ${esc(pr.ifTrigger)}，就 ${esc(pr.thenAction)}" data-click="removeProtocol" data-a0="${esc(pr.id)}">×</button>
          </div>
        </div>`;
      }).join('') || '<div class="muted">写下你的「如果…就…」触发契约，把对抗冲动变成条件反射。</div>';

      // Update KB filter options
      const kbSel = document.getElementById('kbAttr');
      if (kbSel) {
        const curVal = kbSel.value;
        kbSel.innerHTML = '<option value="">全部属性</option>' + (p.attributes || []).map((a) => `<option value="${esc(a.id)}">${esc(a.name)}</option>`).join('');
        kbSel.value = curVal;
      }

      renderSessionBar();
    }

    // Command Palette (Ctrl+K)
    let cmdItems = [];
    let cmdIdx = 0;
    function buildCommands() {
      const mainTop = STATE && STATE.quests && STATE.quests.main && STATE.quests.main[0];
      return [
        ...(mainTop ? [{ label: `开始推进：${mainTop.title}`, sub: '主线倒计时并同步手表', run: () => window.startQuest(mainTop.id) }] : []),
        { label: '返回今日工作台（Aurora）', sub: '快捷键 0 · 专注核心与副脑', run: () => window.deskHome() },
        { label: '本地 AI 运行时设置', sub: 'Ollama / LM Studio / llama.cpp 启停与检测', run: () => window.openLocalAiHub?.() },
        { label: '云端 AI 与本机 Agent 设置', sub: '切换本地 / 云端 / 本机 CLI Agent', run: () => window.openCloudHub?.() },
        { label: '费曼考题换娱乐', sub: '基于成果与 Obsidian 笔记答题解锁自由时间', run: () => window.openFeynmanUnlock?.() },
        { label: '加密备份与安全恢复', sub: 'PBKDF2 + AES-256-GCM 备份与诊断包导出', run: () => window.openBackupModal?.() },
        { label: '查看键盘快捷键速查表', sub: '快捷键 ? · 视图切换与全局呼出', run: () => document.getElementById('shortcutsDlg')?.showModal() },
        { label: 'AI 拆解新目标', sub: '结合体征拆出今天最小一步', run: () => document.getElementById('aiDecomposeBtn').click() },
        { label: '探测今日限定奇遇', sub: '针对短板属性生成 2 小时限时奇遇', run: () => window.triggerEncounter() },
        { label: '立下新的阶段试炼', sub: '多节点 Boss 战役与编年史铭刻', run: () => window.openTrialDlg() },
        { label: '新建主线任务', sub: '添加新的长期目标', run: () => window.openQuestEditor('main') },
        { label: '新建日常支线', sub: '添加习惯或体能项', run: () => window.openQuestEditor('daily') },
        { label: '切换日间晴空 / 深墨护眼主题', sub: 'Morning Aurora · Midnight Obsidian', run: () => window.toggleTheme() },
        { label: '系统全域自检与即时备份', sub: '校验 P0 账本、AI 副脑与本地 7 日快照', run: () => window.runSelfCheck() },
        { label: '神经重置舱（斯坦福生理叹息 60 秒）', sub: '清除注意力残留 +15 EXP', run: () => window.openBreathingReset() },
        { label: '切换系统语音播报（Web Speech TTS）', sub: '突破与高优先级脉冲语音提示', run: () => window.toggleSystemTts() },
        { label: '切换专注底噪（书房雨声）', sub: 'Web Audio 环境音', run: () => toggleFocusNoise(false) },
        { label: '生成今日战报卡', sub: '导出高清 PNG 海报', run: () => window.openShareCard() },
        { label: '查看时间钱包与账本流水', sub: 'P0 事件账本', run: () => window.openLedgerModal() },
        { label: '打开应用白名单与手表体征', sub: '应用白名单 / 小米手表体征', run: () => window.openDevices('apps') },
        { label: '应急放行 15 分钟', sub: '登记原因临时放行', run: () => document.getElementById('emergencyBtn').click() },
        { label: '定制系统配置', sub: '称呼 / 人格 / 约束强度 / 补偿', run: () => openProfileDlg() },
        { label: '导出我的系统剧本', sub: '脱敏分享个人系统模板', run: () => window.exportSystemTemplate() },
      ];
    }
    window.openCmdPalette = () => {
      cmdItems = buildCommands();
      cmdIdx = 0;
      const inp = document.getElementById('cmdInput');
      inp.value = '';
      renderCmdList('');
      document.getElementById('cmdDlg').showModal();
      inp.focus();
    };
    function fuzzyScore(text, query) {
      if (!query) return 1;
      const t = text.toLowerCase();
      const idx = t.indexOf(query);
      if (idx >= 0) return 100 - idx;
      let qi = 0;
      let streak = 0;
      let score = 0;
      for (let i = 0; i < t.length && qi < query.length; i++) {
        if (t[i] === query[qi]) {
          qi++;
          streak++;
          score += 2 + streak;
        } else {
          streak = 0;
        }
      }
      return qi === query.length ? score : 0;
    }
    function highlightMatch(text, query) {
      const safe = esc(text);
      if (!query) return safe;
      const idx = text.toLowerCase().indexOf(query);
      if (idx < 0) return safe;
      return esc(text.slice(0, idx))
        + `<mark class="cmd-hit">${esc(text.slice(idx, idx + query.length))}</mark>`
        + esc(text.slice(idx + query.length));
    }
    function getRecentCmds() {
      try { return JSON.parse(localStorage.getItem('sg3_cmd_recent') || '[]'); } catch { return []; }
    }
    function recordRecentCmd(label) {
      try {
        const next = [label, ...getRecentCmds().filter((x) => x !== label)].slice(0, 6);
        localStorage.setItem('sg3_cmd_recent', JSON.stringify(next));
      } catch (err) { console.warn('[cmd-recent]', err); }
    }
    function executeCmdItem(item) {
      document.getElementById('cmdDlg').close();
      recordRecentCmd(item.label);
      item.run();
    }
    function renderCmdList(q) {
      const kw = q.trim().toLowerCase();
      const recent = getRecentCmds();
      const filtered = cmdItems
        .map((c) => {
          const s1 = fuzzyScore(c.label, kw) * 2;
          const s2 = fuzzyScore(c.sub, kw);
          const recIdx = recent.indexOf(c.label);
          const recBoost = !kw && recIdx >= 0 ? (20 - recIdx * 2) : 0;
          return { c, score: Math.max(s1, s2) + recBoost, recent: !kw && recIdx >= 0 };
        })
        .filter((x) => !kw || x.score > 0)
        .sort((a, b) => b.score - a.score);
      if (cmdIdx >= filtered.length) cmdIdx = 0;
      const box = document.getElementById('cmdList');
      box.innerHTML = filtered.map((x, i) => {
        const lbl = x.c.label || '';
        const dotCls = /主动|记忆|延迟/.test(lbl) ? 'proactive' : (/主线|奇遇|试炼|拆解/.test(lbl) ? 'quest' : '');
        return `
        <button class="cmd-item ${i === cmdIdx ? 'sel' : ''}" data-i="${i}">
          <span><span class="cmd-dot ${dotCls}" aria-hidden="true"></span>${highlightMatch(lbl, kw)}${x.recent ? ' <span class="kbd">最近</span>' : ''}</span>
          <span class="cmd-sub">${highlightMatch(x.c.sub, kw)}</span>
        </button>
      `;
      }).join('') || '<div class="muted" style="padding:12px;">没有匹配的命令</div>';
      box.querySelectorAll('.cmd-item').forEach((btn) => {
        btn.onclick = () => executeCmdItem(filtered[Number(btn.dataset.i)].c);
      });
      box._filtered = filtered.map((x) => x.c);
    }
    document.getElementById('cmdInput').oninput = (e) => { cmdIdx = 0; renderCmdList(e.target.value); };
    document.getElementById('cmdInput').onkeydown = (e) => {
      const filtered = document.getElementById('cmdList')._filtered || [];
      if (e.key === 'ArrowDown') { e.preventDefault(); cmdIdx = (cmdIdx + 1) % Math.max(1, filtered.length); renderCmdList(e.target.value); }
      if (e.key === 'ArrowUp') { e.preventDefault(); cmdIdx = (cmdIdx - 1 + filtered.length) % Math.max(1, filtered.length); renderCmdList(e.target.value); }
      if (e.key === 'Enter' && filtered[cmdIdx]) { e.preventDefault(); executeCmdItem(filtered[cmdIdx]); }
    };
    document.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        window.openCmdPalette();
      }
    });

    // Quest Actions
    window.startQuest = async (id, durationMin) => {
      const m = (STATE.quests.main || []).find((x) => x.id === id);
      if (!m) return;
      const started = await api('/api/growth/session/start', { method: 'POST', body: JSON.stringify({ id: m.id, durationMin }) });
      if (!started.ok) {
        showToast(started.error === 'active_session' ? '已有专注在进行，请先结束本轮。' : '启动失败：' + started.error);
        return refresh();
      }
      if (/^https?:\/\//i.test(m.resumeTarget || '')) window.open(m.resumeTarget, '_blank');
      showToast('已开始专注');
      await refresh();
    };
    window.finishRunning = () => {
      if (!runningSession) return;
      const elapsedMin = Math.max(1, Math.round((Date.now() - runningSession.startedAt) / 60000));
      window.openComplete(runningSession.questId, elapsedMin);
    };
    document.getElementById('sessFinishBtn').onclick = () => window.finishRunning();
    deskEl('Finish').onclick = () => window.finishRunning();
    deskEl('Pause').onclick = async () => {
      if (!runningSession?.sessionId) return refresh();
      const endpoint = runningSession.pausedAt ? '/api/growth/session/resume' : '/api/growth/session/pause';
      const r = await api(endpoint, { method: 'POST', body: JSON.stringify({ sessionId: runningSession.sessionId }) });
      if (!r.ok) showToast('专注状态已变化，请重试。');
      await refresh();
    };
    deskEl('Cancel').onclick = () => document.getElementById('sessCancelBtn').click();
    document.getElementById('sessCancelBtn').onclick = async () => {
      if (!runningSession?.sessionId) return refresh();
      const stopped = await api('/api/growth/session/stop', { method: 'POST', body: JSON.stringify({ sessionId: runningSession.sessionId }) });
      if (stopped.ok) toggleFocusNoise(true);
      else showToast('专注状态已变化，未停止其他任务。');
      await refresh();
    };

    window.openComplete = (id, elapsedMin = 0, kind = 'main') => {
      activeQuestId = id;
      const list = kind === 'daily' ? (STATE.quests.daily || []) : (STATE.quests.main || []);
      const m = list.find((x) => x.id === id);
      feynmanState = { question: '', passed: false, token: '', title: (m && m.title) || '' };
      if (document.getElementById('cmpEvidence').value === 'check') document.getElementById('cmpEvidence').value = 'artifact';
      document.getElementById('cmpTitle').textContent = m
        ? `结算：${m.title}${elapsedMin ? `（${elapsedMin} 分）` : ''}`
        : '结算本次推进';
      document.getElementById('cmpNote').value = '';
      document.getElementById('cmpNextStep').value = (m && m.nextStep) || '';
      document.getElementById('cmpResume').value = (m && m.resumeTarget) || '';
      document.getElementById('cmpResumeWrap').style.display = kind === 'main' ? 'block' : 'none';
      document.getElementById('feynmanBox').style.display = 'none';
      document.getElementById('feynmanAnswer').value = '';
      document.getElementById('feynmanStatus').textContent = '';
      document.getElementById('completeDlg').dataset.durationMin = String(elapsedMin || 0);
      document.getElementById('completeDlg').showModal();
    };

    document.getElementById('feynmanAskBtn').onclick = async () => {
      const box = document.getElementById('feynmanBox');
      const qEl = document.getElementById('feynmanQuestion');
      const stEl = document.getElementById('feynmanStatus');
      box.style.display = 'block';
      qEl.textContent = '系统正在生成费曼追问…';
      stEl.textContent = '';
      feynmanState.passed = false;
      feynmanState.token = '';
      const r = await api('/api/growth/feynman/ask', {
        method: 'POST',
        body: JSON.stringify({ questId: activeQuestId, title: feynmanState.title, note: document.getElementById('cmpNote').value }),
      });
      feynmanState.question = (r && r.question) || '用一句大白话说说今天最核心的收获是什么？';
      qEl.textContent = feynmanState.question;
    };

    document.getElementById('feynmanVerifyBtn').onclick = async () => {
      const answerEl = document.getElementById('feynmanAnswer');
      const verifyBtn = document.getElementById('feynmanVerifyBtn');
      const ans = answerEl.value.trim();
      const stEl = document.getElementById('feynmanStatus');
      feynmanState.passed = false;
      feynmanState.token = '';
      verifyBtn.disabled = true;
      stEl.textContent = '核验中…';
      try {
        const r = await api('/api/growth/feynman/verify', {
          method: 'POST',
          body: JSON.stringify({ questId: activeQuestId, title: feynmanState.title, question: feynmanState.question, answer: ans }),
        });
        if (ans === answerEl.value.trim() && r && r.verdict === 'pass') {
          feynmanState.passed = true;
          feynmanState.token = String(r.feynmanToken || '');
          stEl.textContent = r.offline ? '离线核验通过 · 解锁 120% 奖励' : '已通过 · 解锁 120% 奖励';
          stEl.style.color = 'var(--ok)';
          if (!document.getElementById('cmpNote').value.trim()) document.getElementById('cmpNote').value = ans;
          document.getElementById('cmpEvidence').value = 'check';
          return;
        }
        if (document.getElementById('cmpEvidence').value === 'check') document.getElementById('cmpEvidence').value = 'process';
        stEl.textContent = ans === answerEl.value.trim() ? (r && r.feedback) || '请再具体说一句' : '答案已修改，请重新提交核验；额外奖励未解锁。';
        stEl.style.color = 'var(--warn)';
      } catch (error) {
        feynmanState.passed = false;
        feynmanState.token = '';
        if (document.getElementById('cmpEvidence').value === 'check') document.getElementById('cmpEvidence').value = 'process';
        stEl.textContent = `核验未完成：${error.message}；未解锁额外奖励。`;
        stEl.style.color = 'var(--warn)';
      } finally {
        verifyBtn.disabled = false;
      }
    };
    document.getElementById('feynmanAnswer').addEventListener('input', () => {
      if (!feynmanState.passed && !feynmanState.token) return;
      feynmanState.passed = false;
      feynmanState.token = '';
      if (document.getElementById('cmpEvidence').value === 'check') document.getElementById('cmpEvidence').value = 'process';
      const stEl = document.getElementById('feynmanStatus');
      stEl.textContent = '答案已修改，请重新提交核验；额外奖励未解锁。';
      stEl.style.color = 'var(--warn)';
    });

    document.getElementById('cmpSubmit').onclick = async () => {
      if (!activeQuestId) return;
      const dur = Number(document.getElementById('completeDlg').dataset.durationMin) || 0;
      const settlingRunning = Boolean(runningSession && runningSession.questId === activeQuestId && runningSession.sessionId);
      const endpoint = settlingRunning ? '/api/growth/session/settle' : '/api/growth/quests/complete';
      const payload = {
        id: activeQuestId,
        questId: activeQuestId,
        ...(settlingRunning ? { sessionId: runningSession.sessionId } : {}),
        evidenceType: document.getElementById('cmpEvidence').value,
        note: document.getElementById('cmpNote').value,
        nextStep: document.getElementById('cmpNextStep').value,
        resumeTarget: document.getElementById('cmpResume').value,
        durationMin: dur,
        feynmanPassed: !!feynmanState.passed,
        feynmanToken: feynmanState.passed ? (feynmanState.token || '') : '',
      };
      const res = await api(endpoint, {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        showToast('结算失败，已保留填写内容。请核对当前专注状态后重试。');
        return;
      }
      if (runningSession && runningSession.questId === activeQuestId) {
        toggleFocusNoise(true);
        saveSession(null);
      }
      document.getElementById('completeDlg').close();
      if (!res.alreadyDone && !res.alreadySettled && !res.pendingReview) {
        collectReward([...mainList.querySelectorAll('[data-task]')].find(el=>el.dataset.task===activeQuestId));
      }
      await refresh();
      if (res.alreadyDone || res.alreadySettled) {
        showToast('本轮已结算，未重复发放。');
      } else if (res.pendingReview) {
        showToast('已提交，等待核对。');
      } else if (res.trustTier === 'self_report') {
        showToast('口头勾选已记录（无实测/成果，娱乐预算 +0 分）', 5000);
      } else if (res.receipt) {
        showToast(`进展回执｜投入：${res.receipt.input.summary}；产出：${res.receipt.output.summary}；掌握：${res.receipt.mastery.summary} · 自由时间到账 ${res.creditedMin} 分钟`, 6000);
      } else if (res && res.ok) {
        const coinTxt = res.rewardCoins ? ` · +${res.rewardCoins} 成长币` : '';
        const ovTxt = res.overflowMin > 0 ? `（${res.overflowMin}分满额已转币）` : '';
        if (res.crit) {
          showCeremony('FLOW CRIT · 灵感暴击 ×1.5', `心流暴击触发！`, `+${res.rewardExp} EXP · +${res.creditedMin} 分预算${coinTxt}${ovTxt}`);
        } else if (res.attrResult && res.attrResult.leveledUp) {
          const a = res.attrResult.attr;
          showCeremony('ATTRIBUTE LEVEL UP', `${a.name} 突破至 Lv.${a.level}`, `本次结算 +${res.rewardExp} EXP · +${res.creditedMin} 分预算${coinTxt}${ovTxt}`);
        } else if (res.trustTier === 'mastery') {
          showCeremony('MASTERY VERIFIED · 120%', `高成色成果结算`, `+${res.rewardExp} EXP · +${res.creditedMin} 分预算${coinTxt}${ovTxt}`);
        } else {
          showToast(`${res.trustLabel || '已结算'}：+${res.rewardExp || 0} EXP · +${res.creditedMin} 分${coinTxt}${ovTxt}`);
        }
      }
    };

    window.addShopItemUi = async () => {
      const title = await sysPrompt('例如：一杯精品手冲 / 买一本心仪的书 / 周末看场电影', '', '新增现实奖励');
      if (!title || !title.trim()) return;
      const costStr = await sysPrompt('建议：小犒劳 50-80 币，中奖励 120-200 币，大休假 240+ 币', '80', '设定所需成长币');
      const costCoins = Math.max(5, Math.round(Number(costStr) || 80));
      const res = await api('/api/growth/shop/add', {
        method: 'POST',
        body: JSON.stringify({ title: title.trim(), costCoins }),
      });
      if (res && res.ok) {
        await refresh();
        showToast(`已上架奖励「${res.item.title}」（${res.item.costCoins} 币）`);
      } else {
        showToast((res && res.error) || '上架失败');
      }
    };

    window.redeemShopItemUi = async (id, title, costCoins) => {
      const ok = await sysConfirm(`确认消耗 ${costCoins} 成长币兑换「${title}」吗？兑换后请无罪恶感地享受这份真实奖赏。`, '兑换现实奖励');
      if (!ok) return;
      const res = await api('/api/growth/shop/redeem', {
        method: 'POST',
        body: JSON.stringify({ id }),
      });
      if (res && res.ok) {
        await refresh();
        const quotaTxt = res.creditedMin > 0 ? ` · +${res.creditedMin} 分自由额度已到账` : '';
        showCeremony('REWARD REDEEMED', `已兑换：${title}`, `消耗 ${costCoins} 成长币${quotaTxt} · 当前余额 ${res.coins} 币`);
      } else {
        showToast((res && res.error) || '兑换失败');
      }
    };

    function renderQuickLoopCard(st) {
      const box = document.getElementById('quickLoopBanner');
      if (!box || !st) return;
      const tagEl = document.getElementById('quickLoopTag');
      const titleEl = document.getElementById('quickLoopTitle');
      const descEl = document.getElementById('quickLoopDesc');
      const priBtn = document.getElementById('quickLoopPrimaryBtn');
      const secBtn = document.getElementById('quickLoopSecondaryBtn');
      const debt = st.debtStatus || {};
      const live = st.studyLive || {};
      const qr = st.quickRecharge || { remainingToday: 0 };
      const aff = st.shopAffordable || null;
      const rc = st.recallCard || null;
      const remMin = st.quota && st.quota.remainMin != null ? Math.round(st.quota.remainMin) : 0;

      secBtn.style.display = 'none';
      secBtn.onclick = null;

      if (debt.canFreshStart) {
        box.style.display = 'flex';
        tagEl.textContent = '🌱 新周期重启';
        titleEl.textContent = debt.missDays >= 2
          ? `历史断档 ${debt.missDays} 天已翻篇，一键清零旧惩罚`
          : '今日从 0 负罪感重新起步';
        descEl.textContent = '清零历史断档连坐扣分与兑换降权，并赠送起步自由额度至 15 分钟，今天轻装上阵。';
        priBtn.textContent = '一键清零并领 +15 分';
        priBtn.onclick = () => window.triggerFreshStartUi();
        return;
      }

      if (live.learning) {
        box.style.display = 'flex';
        tagEl.textContent = '⚡ 实时充电中';
        const srcMap = { study_page: '学习网页', focus_session: '专注会话', study_app: live.fgApp || '学习应用', physical_desk: '书桌在座' };
        titleEl.textContent = `已识别你在「${srcMap[live.source] || '学习场景'}」持续学习`;
        descEl.textContent = `今日有效学习 ${live.todayValidMin || 0} 分钟 · 已赚 +${live.todayEarnedMin || 0} 分自由额度 · 当前 1:${Number(live.exchangeRatio || 2).toFixed(1).replace(/\.0$/, '')} 实时兑换中。`;
        priBtn.textContent = aff ? `兑换「${String(aff.title || '').slice(0, 10)}」` : '查看成长商城';
        priBtn.onclick = () => {
          if (aff) window.redeemShopItemUi(aff.id, aff.title, aff.costCoins);
          else window.switchView('growth', 'shop');
        };
        return;
      }

      if (rc && qr.remainingToday > 0) {
        box.style.display = 'flex';
        tagEl.textContent = '⚡ 2 分钟速充';
        titleEl.textContent = `刷 1 张到期复习卡「${String(rc.questTitle || '').slice(0, 22)}」，立刻领 +10 分自由额度`;
        descEl.textContent = `无需开长专注，30 秒巩固旧知识即可当场到账自由时间（今日还可速充 ${qr.remainingToday} 次）。`;
        priBtn.textContent = '去刷卡领 +10 分';
        priBtn.onclick = () => {
          const sec = document.getElementById('recallSection');
          if (sec) sec.scrollIntoView({ behavior: 'smooth', block: 'center' });
          window.revealRecall(rc.artifactId);
        };
        secBtn.style.display = 'inline-flex';
        secBtn.textContent = '费曼速充 +12 分';
        secBtn.onclick = () => window.openQuickFeynmanDlg();
        return;
      }

      if (remMin <= 15 && qr.remainingToday > 0) {
        box.style.display = 'flex';
        tagEl.textContent = '⚡ 2 分钟速充';
        titleEl.textContent = '娱乐余量偏低：用 1 句大白话复述，立刻领 +12 分自由额度';
        descEl.textContent = `写 1 句你最近学到的核心要点或代码理解，无需等长计时，通过即刻到账（今日剩余 ${qr.remainingToday} 次）。`;
        priBtn.textContent = '1 句话速充 +12 分';
        priBtn.onclick = () => window.openQuickFeynmanDlg();
        if (aff) {
          secBtn.style.display = 'inline-flex';
          secBtn.textContent = `花 ${aff.costCoins} 币兑「${String(aff.title || '').slice(0, 8)}」`;
          secBtn.onclick = () => window.redeemShopItemUi(aff.id, aff.title, aff.costCoins);
        }
        return;
      }

      if (aff) {
        box.style.display = 'flex';
        tagEl.textContent = '🎁 成长币可兑换';
        titleEl.textContent = `你有 ${Number(st.coins || 0)} 成长币，已够兑换「${aff.title}」`;
        descEl.textContent = aff.grantMinutes > 0
          ? `消耗 ${aff.costCoins} 币即可当场到账 +${aff.grantMinutes} 分钟无罪恶感自由额度。`
          : `消耗 ${aff.costCoins} 币兑换真实犒劳，别让努力攒下的币一直躺在账上。`;
        priBtn.textContent = `立即兑换 (${aff.costCoins} 币)`;
        priBtn.onclick = () => window.redeemShopItemUi(aff.id, aff.title, aff.costCoins);
        if (qr.remainingToday > 0) {
          secBtn.style.display = 'inline-flex';
          secBtn.textContent = '⚡ 费曼速充 +12 分';
          secBtn.onclick = () => window.openQuickFeynmanDlg();
        }
        return;
      }

      const topMain = (st.quests && st.quests.main && st.quests.main[0]) || null;
      if (topMain && !st.activeSession) {
        box.style.display = 'flex';
        tagEl.textContent = '30 秒极速步';
        titleEl.textContent = `先推进 10 分钟「${String(topMain.title || '').slice(0, 24)}」`;
        descEl.textContent = '不用一开始就憋大招，点一下开始，满 1 分钟即自动累计有效学习并按 1:2 兑换自由额度。';
        priBtn.textContent = '▶ 10 分钟微推进';
        priBtn.onclick = () => window.startQuest(topMain.id, 10);
        return;
      }

      box.style.display = 'none';
    }

    window.triggerFreshStartUi = async () => {
      const res = await api('/api/growth/fresh-start', { method: 'POST', body: '{}' });
      if (res && res.ok) {
        await refresh();
        if (res.alreadyDone) showToast('今天已经开启过新周期啦');
        else showCeremony('FRESH START', '新周期已开启', `历史断档惩罚已清零${res.creditedMin > 0 ? ` · +${res.creditedMin} 分自由额度已到账` : ''}`);
      } else {
        showToast((res && res.error) || '新周期重置失败');
      }
    };

    window.openQuickFeynmanDlg = () => {
      const dlg = document.getElementById('quickRechargeDlg');
      if (!dlg) return;
      const topMain = STATE && STATE.quests && STATE.quests.main && STATE.quests.main[0];
      document.getElementById('qrTitleInput').value = (topMain && topMain.title) || '';
      document.getElementById('qrAnswerInput').value = '';
      document.getElementById('qrStatusText').textContent = '';
      dlg.showModal();
    };

    window.submitQuickFeynmanRecharge = async () => {
      const btn = document.getElementById('qrSubmitBtn');
      const stEl = document.getElementById('qrStatusText');
      const title = document.getElementById('qrTitleInput').value.trim() || '今日关键收获';
      const answer = document.getElementById('qrAnswerInput').value.trim();
      btn.disabled = true;
      stEl.textContent = '正在核验…';
      try {
        const res = await api('/api/growth/quick-recharge', {
          method: 'POST',
          body: JSON.stringify({ kind: 'feynman', title, answer }),
        });
        if (res && res.ok) {
          document.getElementById('quickRechargeDlg').close();
          await refresh();
          showCeremony('QUICK RECHARGE', `+${res.creditedMin} 分钟自由额度已到账`, `${res.feedback || '费曼速充通过'} · +${res.rewardCoins || 10} 成长币`);
        } else {
          stEl.textContent = (res && res.error) || '未通过，请再具体写一句';
          stEl.style.color = 'var(--warn)';
        }
      } catch (err) {
        stEl.textContent = err.message || '提交失败';
        stEl.style.color = 'var(--warn)';
      } finally {
        btn.disabled = false;
      }
    };

    window.resetTrialStepUi = async (trialId, stepId) => {
      const res = await api('/api/growth/trials/reset-step', {
        method: 'POST',
        body: JSON.stringify({ trialId, stepId }),
      });
      if (res && res.ok) {
        await refresh();
        showToast('已重置节点，下一周期重新开始自动监测');
      }
    };
    window.resolveTrialMatchUi = async (matchId, action) => {
      const target = document.getElementById(`trialMatchTarget-${matchId}`)?.value || '';
      const [trialId = '', stepId = ''] = target.split('|');
      const res = await api('/api/growth/trials/match', {
        method: 'POST',
        body: JSON.stringify({ matchId, action, trialId, stepId }),
      });
      if (!res || !res.ok) return showToast(res?.error || '试炼关联未能更新');
      await refresh();
      showToast(action === 'reject' ? '已标记为不相关' : '已确认试炼节点关联；这不代表技能已掌握');
    };

    window.deleteShopItemUi = async (id, title) => {
      const ok = await sysConfirm(`确定从商店移除「${title}」吗？`, '移除奖励项');
      if (!ok) return;
      const res = await api('/api/growth/shop/delete', {
        method: 'POST',
        body: JSON.stringify({ id }),
      });
      if (res && res.ok) {
        await refresh();
        showToast(`已移除「${title}」`);
      }
    };

    window.acceptHiddenQuestUi = async () => {
      const res = await api('/api/growth/hidden-quest/accept', { method: 'POST', body: '{}' });
      if (res && res.ok) {
        await refresh();
        showToast(`✦ 已接取隐藏任务「${res.event.title}」`);
      } else {
        showToast((res && res.error) || '接取失败');
      }
    };

    window.triggerRelapseCountermeasure = async () => {
      const cm = STATE && STATE.relapseRadar && STATE.relapseRadar.countermeasure;
      if (!cm) return;
      if (cm.action === 'breathing_reset') {
        window.openBreathingReset();
      } else if (cm.action === 'protocol_shield') {
        const firstProto = (STATE.protocols || [])[0];
        if (firstProto) {
          const ok = await sysConfirm(`如果「${firstProto.ifTrigger}」，那么立刻「${firstProto.thenAction}」。现在践行一次吗？`, '启动 If-Then 行为护盾');
          if (ok) {
            await api('/api/growth/protocols/hit', { method: 'POST', body: JSON.stringify({ id: firstProto.id }) });
            await refresh();
            showToast('🛡 契约护盾已生效 · +15 EXP');
          }
        } else {
          window.openBreathingReset();
        }
      } else {
        const firstMain = (STATE.quests && STATE.quests.main || [])[0];
        if (firstMain) await window.startQuest(firstMain.id);
        else window.openBreathingReset();
      }
    };

    // 统一墨纸异步确认/输入弹窗，彻底取代原生 confirm/prompt
    function openSysModal({ title = '系统提示', msg = '', mode = 'confirm', defaultValue = '' } = {}) {
      return new Promise((resolve) => {
        const dlg = document.getElementById('sysModal');
        const t = document.getElementById('sysModalTitle');
        const m = document.getElementById('sysModalMsg');
        const inp = document.getElementById('sysModalInput');
        const okBtn = document.getElementById('sysModalOk');
        const cancelBtn = document.getElementById('sysModalCancel');
        t.textContent = title;
        m.textContent = msg;
        if (mode === 'prompt') {
          inp.style.display = 'block';
          inp.value = defaultValue || '';
        } else {
          inp.style.display = 'none';
        }
        let settled = false;
        const onClose = () => finish(mode === 'prompt' ? null : false);
        const finish = (val) => {
          if (settled) return;
          settled = true;
          okBtn.onclick = null;
          cancelBtn.onclick = null;
          inp.onkeydown = null;
          dlg.oncancel = null;
          dlg.removeEventListener('close', onClose);
          if (dlg.open) dlg.close();
          resolve(val);
        };
        okBtn.onclick = () => finish(mode === 'prompt' ? inp.value : true);
        cancelBtn.onclick = () => finish(mode === 'prompt' ? null : false);
        dlg.oncancel = (e) => { e.preventDefault(); finish(mode === 'prompt' ? null : false); };
        dlg.addEventListener('close', onClose, { once: true });
        inp.onkeydown = (e) => { if (e.key === 'Enter') finish(inp.value); };
        dlg.showModal();
        if (mode === 'prompt') setTimeout(() => { inp.focus(); inp.select(); }, 30);
      });
    }
    const sysConfirm = (msg, title = '系统确认') => openSysModal({ title, msg, mode: 'confirm' });
    const sysPrompt = (msg, defaultValue = '', title = '系统输入') => openSysModal({ title, msg, mode: 'prompt', defaultValue });

    window.quickComplete = async (id) => {
      await api('/api/growth/quests/complete', { method: 'POST', body: JSON.stringify({ id, evidenceType: 'process' }) });
      await refresh();
    };
    const mainList = document.getElementById('mainList');
    let dragging;
    function clearDrop() {
      mainList.querySelectorAll('.drop-before,.drop-after').forEach(el => el.classList.remove('drop-before','drop-after'));
    }
    mainList.ondragstart = e => {
      const grip = e.target.closest('[data-move]');
      if (!grip) return;
      dragging = grip.dataset.move;
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain',dragging);
    };
    mainList.ondragend = () => { dragging = null; clearDrop(); };
    mainList.ondragover = e => {
      const card = e.target.closest('[data-task]');
      if (!card || !dragging) return;
      e.preventDefault();
      clearDrop();
      const rect = card.getBoundingClientRect();
      card.classList.add(e.clientY < rect.top+rect.height/2 ? 'drop-before' : 'drop-after');
    };
    mainList.ondrop = e => {
      const card = e.target.closest('[data-task]');
      if (!card || !dragging) return;
      e.preventDefault();
      if (card.dataset.task !== dragging) {
        const ids = STATE.quests.main.map(m => m.id).filter(id => id !== dragging);
        const pos = ids.indexOf(card.dataset.task);
        if (pos !== -1) {
          ids.splice(pos + Number(card.classList.contains('drop-after')),0,dragging);
          void saveOrder(ids);
        }
      }
      mainList.ondragend();
    };
    async function saveOrder(ids) {
      const r = await api('/api/growth/quests/reorder',{method:'POST',body:JSON.stringify({ids})}).catch(err=>({ok:false,error:err.message}));
      if (!r.ok) showToast(r.error);
      await refresh();
    }
    window.moveMain = id => {
      const ids = STATE.quests.main.map(m => m.id);
      const i = ids.indexOf(id);
      if (i < 0) return;
      function move(to) {
        ids.splice(i,1);
        ids.splice(to,0,id);
        return saveOrder(ids);
      }
      panel('调整主线顺序',[STATE.quests.main[i].title],{
        ...(i > 0 ? {上移:()=>move(i-1)} : {}),
        ...(i < ids.length-1 ? {下移:()=>move(i+1)} : {})
      });
    };
    window.removeQuest = async id => {
      const active = runningSession?.questId === id;
      if (!(await sysConfirm(active ? '删除会结束本轮专注，撤销只恢复任务。继续吗？' : '确认删除这条任务吗？','删除任务'))) return;
      const result = await api('/api/growth/quests/delete',{method:'POST',body:JSON.stringify({id,allowUndo:true})}).catch(err=>({ok:false,error:err.message}));
      if (!result.ok) return showToast(result.error);
      if (active) { toggleFocusNoise(true); saveSession(null); }
      const card = [...document.querySelectorAll('[data-click=removeQuest]')].find(b=>b.dataset.a0===id)?.closest('[data-task],.item-row');
      const otherCards = [...mainList.querySelectorAll('[data-task]')];
      const positions = new Map(otherCards.map(c=>[c.dataset.task,c.getBoundingClientRect().top]));
      await motion(card,[{opacity:1},{opacity:0,translate:'-16px 0'}],180)?.finished;
      await refresh();
      for (const c of mainList.querySelectorAll('[data-task]')) {
        if (!positions.has(c.dataset.task)) continue;
        const dy = positions.get(c.dataset.task)-c.getBoundingClientRect().top;
        if (dy) motion(c,[{translate:'0 '+dy+'px'},{translate:'0 0'}]);
      }
      if (!result.undoToken) return showToast('任务已删除，当前服务版本不支持撤销');
      const toast = document.createElement('div');
      toast.className = 'toast-item';
      toast.textContent = '已删除任务　';
      const undo = document.createElement('button');
      undo.textContent = '撤销';
      undo.onclick = async () => {
        undo.disabled = true;
        const restored = await api('/api/growth/quests/restore',{method:'POST',body:JSON.stringify({token:result.undoToken})}).catch(err=>({ok:false,error:err.message}));
        showToast(restored.ok ? '已恢复任务' : restored.error);
        await refresh();
      };
      toast.append(undo);
      mountSingleToast(toast,10000);
    };
    window.revokeArt = async (artifactId) => {
      if (!(await sysConfirm('确认撤回这条未实际完成的结算？将精确扣回本次发放的预算与 EXP。', '诚实撤回'))) return;
      await api('/api/growth/quests/revoke', { method: 'POST', body: JSON.stringify({ artifactId }) });
      showToast('已诚实撤回并回滚预算');
      await refresh();
    };
    window.resolveArt = async (artifactId, accept) => {
      await api('/api/growth/quests/review', { method: 'POST', body: JSON.stringify({ artifactId, accept }) });
      await refresh();
    };

    // Quest Editor
    window.openQuestEditor = (kind, id = null) => {
      editorMode = { id, kind };
      const attrs = (STATE && STATE.profile && STATE.profile.attributes) || [];
      const sel = document.getElementById('qeAttr');
      sel.innerHTML = attrs.map((a) => `<option value="${esc(a.id)}">${esc(a.name)}</option>`).join('');
      const existing = id ? ((STATE.quests.main || []).concat(STATE.quests.daily || [])).find((x) => x.id === id) : null;
      document.getElementById('qeHeading').textContent = existing ? '编辑任务' : (kind === 'daily' ? '新建日常支线' : '新建主线任务');
      document.getElementById('qeTitle').value = existing ? existing.title : '';
      document.getElementById('qeAttr').value = (existing && existing.attrId) || (attrs[0] ? attrs[0].id : 'craft');
      document.getElementById('qeEst').value = existing ? (existing.estMin || 25) : (kind === 'daily' ? 15 : 25);
      document.getElementById('qeRewardMin').value = existing ? (existing.rewardMin ?? 15) : (kind === 'daily' ? 10 : 20);
      document.getElementById('qeRewardExp').value = existing ? (existing.rewardExp ?? 30) : (kind === 'daily' ? 25 : 40);
      document.getElementById('qeResume').value = existing ? (existing.resumeTarget || '') : '';
      document.getElementById('qeResumeWrap').style.display = kind === 'main' ? 'block' : 'none';
      document.getElementById('questEditorDlg').showModal();
    };
    document.getElementById('qeSave').onclick = async () => {
      const title = document.getElementById('qeTitle').value.trim();
      if (!title) { document.getElementById('qeTitle').focus(); return; }
      const saved = await api(editorMode.id ? '/api/growth/quests/update' : '/api/growth/quests', {
        method: 'POST',
        body: JSON.stringify({
          id: editorMode.id, kind: editorMode.kind, title,
          attrId: document.getElementById('qeAttr').value,
          estMin: Number(document.getElementById('qeEst').value) || 25,
          rewardMin: Number(document.getElementById('qeRewardMin').value) || 0,
          rewardExp: Number(document.getElementById('qeRewardExp').value) || 30,
          resumeTarget: document.getElementById('qeResume').value.trim(),
        }),
      });
      if (!saved.ok) return panel('任务保存失败',[saved.error || '请检查任务信息']);
      document.getElementById('questEditorDlg').close();
      await refresh();
      if (saved.item) {
        const card = [...document.querySelectorAll('[data-click=removeQuest]')].find(b=>b.dataset.a0===saved.item.id)?.closest('[data-task],.item-row');
        motion(card,[{opacity:.15,translate:'0 -12px',clipPath:'inset(0 0 90% 0)'},{opacity:1,translate:'0 0',clipPath:'inset(0)'}]);
      }
    };
    document.getElementById('newMainBtn').onclick = () => window.openQuestEditor('main');
    document.getElementById('newDailyBtn').onclick = () => window.openQuestEditor('daily');

    // Profile, Awaken, Pause, Emergency, Ledger
    function openProfileDlg() {
      if (!STATE?.ok) return showToast('个人配置尚未同步');
      const p = STATE.profile || {};
      document.getElementById('pfName').value = p.hostName || '宿主';
      document.getElementById('pfPersona').value = (p.persona && p.persona.style) || 'calm-copilot';
      document.getElementById('pfConstraint').value = (p.rules && p.rules.constraintLevel) || 'balanced';
      document.getElementById('pfWatchRepo').value = (p.sensors && p.sensors.watchRepo) || '';
      profileBaseline = profileValues();
      profileTabs[0].click();
      document.getElementById('profileDlg').showModal();
    }
    const profileDialog = document.getElementById('profileDlg');
    const profileFields = ['pfName','pfPersona','pfConstraint','pfWatchRepo'];
    const profileValues = () => JSON.stringify(profileFields.map(id=>document.getElementById(id).value));
    let profileBaseline;
    async function requestProfileClose(e) {
      if (profileValues() === profileBaseline) return;
      e.preventDefault();
      e.stopPropagation();
      if (await sysConfirm('放弃未保存的修改并关闭？','配置尚未保存')) profileDialog.close();
    }
    profileDialog.addEventListener('cancel',requestProfileClose);
    profileDialog.querySelector('[data-a0="profileDlg"]').addEventListener('click',requestProfileClose);
    const profileTabs = document.querySelectorAll('#profileDlg .settings-index button');
    function updateProfilePreview() {
      const describe = id => {
        const [option] = document.getElementById(id).selectedOptions;
        return option ? option.textContent.split('（')[0] : '未选择';
      };
      document.getElementById('personaPreview').textContent = describe('pfPersona');
      document.getElementById('constraintPreview').textContent = describe('pfConstraint');
      document.getElementById('repoPreview').textContent = document.getElementById('pfWatchRepo').value.trim() ? '已配置' : '未配置';
    }
    for (const link of document.querySelectorAll('#profileDlg .profile-links button')) {
      link.onclick = () => {
        const panel = document.getElementById(link.getAttribute('aria-controls'));
        document.querySelector('#profileDlg .settings-index [aria-controls="' + panel.id + '"]').click();
        panel.querySelector('select,input').focus();
      };
    }
    profileTabs.forEach(tab => {
      tab.onclick = () => {
        if (tab === profileTabs[0]) updateProfilePreview();
        alignTabTrace([...profileTabs].find(option=>option.getAttribute('aria-pressed')==='true'),tab);
        for (const option of profileTabs) {
          option.setAttribute('aria-pressed', String(option === tab));
          document.getElementById(option.getAttribute('aria-controls')).hidden = option !== tab;
        }
      };
    });
    for (const group of document.querySelectorAll('.settings-index,.growth-links,#aurora header nav,#deskSettings')) {
      group.addEventListener('keydown', event => {
        if (event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
        const buttons = [...group.querySelectorAll('button:enabled')];
        const current = buttons.indexOf(event.target);
        if (current < 0) return;
        const vertical = group.matches('#deskSettings,.settings-index');
        const previous = vertical ? 'ArrowUp' : 'ArrowLeft';
        const next = vertical ? 'ArrowDown' : 'ArrowRight';
        let index;
        if (event.key === previous) index = (current + buttons.length - 1) % buttons.length;
        else if (event.key === next) index = (current + 1) % buttons.length;
        else if (event.key === 'Home') index = 0;
        else if (event.key === 'End') index = buttons.length - 1;
        else return;
        event.preventDefault();
        buttons[index].focus();
      });
    }
    window.customizeHost = openProfileDlg;
    document.getElementById('pfSave').onclick = async () => {
      const submitted = profileValues();
      const saveBtn = document.getElementById('pfSave');
      saveBtn.disabled = true;
      const saved = await api('/api/growth/profile', {
        method: 'POST',
        body: JSON.stringify({
          hostName: document.getElementById('pfName').value,
          persona: { style: document.getElementById('pfPersona').value },
          rules: { constraintLevel: document.getElementById('pfConstraint').value },
          sensors: { ...(STATE && STATE.profile && STATE.profile.sensors || {}), watchRepo: document.getElementById('pfWatchRepo').value.trim() },
        }),
      }).catch(err=>({ok:false,error:err.message}));
      saveBtn.disabled = false;
      if (!saved.ok) return panel('未能保存',[saved.error || '请检查配置']);
      profileBaseline = submitted;
      if (submitted === profileValues() && profileDialog.open) {
        saveBtn.textContent = '✓ 已保存';
        saveBtn.disabled = true;
        await motion(saveBtn,[{scale:.94},{scale:1}],280)?.finished;
        saveBtn.textContent = '保存配置';
        saveBtn.disabled = false;
        if (submitted === profileValues() && profileDialog.open) profileDialog.close();
      }
      showToast('✓ 系统配置已更新');
      await refresh();
    };
    document.getElementById('adjBtn').onclick = async () => {
      const minutes = Number(document.getElementById('adjMin').value);
      const reason = document.getElementById('adjReason').value.trim() || '手动补偿更正';
      if (!Number.isFinite(minutes) || minutes === 0) return;
      await api('/api/ledger/adjust', { method: 'POST', body: JSON.stringify({ minutes, reason }) });
      document.getElementById('adjMin').value = '';
      document.getElementById('adjReason').value = '';
      showToast(`已记录账本补偿 ${minutes > 0 ? '+' : ''}${minutes} 分`);
      await refresh();
    };

    window.togglePauseQuota = async () => {
      const paused = STATE && STATE.quota && STATE.quota.paused;
      await api('/api/action', { method: 'POST', body: JSON.stringify(paused ? { type: 'resume' } : { type: 'pause', minutes: 30 }) });
      await refresh();
    };
    document.getElementById('pauseBtn').onclick = window.togglePauseQuota;
    document.getElementById('emergencyBtn').onclick = async () => {
      const reason = await sysPrompt('遇到紧急事务？请简短登记原因（放行 15 分钟并记入账本流水）：', '临时处理紧急事务', '应急放行');
      if (!reason || !reason.trim()) return;
      await api('/api/ledger/emergency', { method: 'POST', body: JSON.stringify({ minutes: 15, reason: reason.trim() }) });
      showToast('已开启 15 分钟应急放行');
      await refresh();
    };

    window.openLedgerModal = async () => {
      const r = await api('/api/ledger/events?limit=30').catch(err => ({ ok: false, error: err.message }));
      if (!r?.quota) {
        document.getElementById('ledgerMeta').textContent = r?.error || '账本暂时无法读取';
        document.getElementById('ledgerEvents').replaceChildren();
        ledger.showModal();
        return;
      }
      const q = r.quota;
      document.getElementById('ledgerMeta').textContent =
        `${q.monthKey || '--'} · epoch ${q.epoch || 1} · 基础 ${q.baseMin || 0} + 兑换 ${q.earnedMin || 0} + 加时 ${q.bonusMin || 0} + 补偿 ${q.adjustmentMin || 0} − 已用 ${q.usedMin || 0} ＝ 剩余 ${q.remainMin ?? '--'} 分`;
      const typeMap = {
        earn: '学习/任务兑换', bonus: '加时', penalty: '惩罚',
        consume_pc: 'PC 消费', adjustment: '补偿更正',
        pause_start: '开始暂停', pause_end: '结束暂停', reset_pool: '重置账本',
        stale_epoch_ignored: '拦截旧代次事件',
      };
      document.getElementById('ledgerEvents').innerHTML = (r && r.events || []).map((e) => `
        <div class="feed-item">
          <span class="ts">${fmtTime(e.ts)}</span>
          <strong>${esc(typeMap[e.type] || e.type || '事件')}</strong>
          ${e.deltaSec != null ? `<span class="pill" style="margin-left:4px;">${e.deltaSec >= 0 ? '+' : ''}${Math.round(e.deltaSec / 60 * 10) / 10} 分</span>` : ''}
          <span class="muted" style="margin-left:6px;">epoch ${e.epoch || '-'} ${e.source ? '· ' + esc(e.source) : ''}</span>
        </div>
      `).join('') || '<div class="muted">暂无事件流水</div>';
      document.getElementById('ledgerDlg').showModal();
    };
    document.getElementById('budgetBox').onclick = window.openLedgerModal;

    // Awaken & Templates
    window.openAwaken = () => {
      const p = (STATE && STATE.profile) || {};
      document.getElementById('awName').value = p.hostName || '宿主';
      document.getElementById('awPersona').value = (p.persona && p.persona.style) || 'calm-copilot';
      document.getElementById('awConstraint').value = (p.rules && p.rules.constraintLevel) || 'balanced';
      document.getElementById('awMain').value = '';
      document.getElementById('awakenDlg').showModal();
    };
    document.getElementById('awSubmit').onclick = async () => {
      await api('/api/growth/awaken', {
        method: 'POST',
        body: JSON.stringify({
          hostName: document.getElementById('awName').value,
          templateId: document.getElementById('awTemplate').value,
          mainTitle: document.getElementById('awMain').value,
          personaStyle: document.getElementById('awPersona').value,
          constraintLevel: document.getElementById('awConstraint').value,
        }),
      });
      document.getElementById('awakenDlg').close();
      showToast('专属个人成长系统已觉醒');
      await refresh();
    };
    window.exportSystemTemplate = () => { location.href = '/api/growth/template/export'; };
    window.importSystemTemplate = async () => {
      const raw = await sysPrompt('请粘贴系统剧本 JSON（studyguard-system-template-v1）：', '', '导入系统剧本');
      if (!raw || !raw.trim()) return;
      try {
        const r = await api('/api/growth/template/import', { method: 'POST', body: JSON.stringify(JSON.parse(raw)) });
        if (!r.ok) { showToast('导入失败：' + (r.error || '格式不正确')); return; }
        document.getElementById('awakenDlg').close();
        showToast('已载入系统剧本');
        await refresh();
      } catch (e) { showToast('JSON 解析失败：' + (e.message || e)); }
    };

    // Attributes CRUD
    window.renameAttr = async (id) => {
      const cur = (STATE.profile.attributes || []).find((a) => a.id === id);
      if (!cur) return;
      const next = await sysPrompt('修改该成长维度名称：', cur.name, '修改属性名');
      if (!next || !next.trim()) return;
      const attrs = (STATE.profile.attributes || []).map((a) => ({ id: a.id, name: a.id === id ? next.trim() : a.name, icon: a.icon, exp: a.exp }));
      await api('/api/growth/profile', { method: 'POST', body: JSON.stringify({ attributes: attrs }) });
      await refresh();
    };
    window.removeAttr = async (id) => {
      if ((STATE.profile.attributes || []).length <= 1 || !(await sysConfirm('确认删除这个成长维度吗？', '删除成长维度'))) return;
      const attrs = (STATE.profile.attributes || []).filter((a) => a.id !== id).map((a) => ({ id: a.id, name: a.name, icon: a.icon, exp: a.exp }));
      await api('/api/growth/profile', { method: 'POST', body: JSON.stringify({ attributes: attrs }) });
      await refresh();
    };
    document.getElementById('addAttrBtn').onclick = async () => {
      const name = await sysPrompt('新增一个你想长期追踪的成长维度（如：英语、体能、写作）：', '', '新增成长维度');
      if (!name || !name.trim()) return;
      const attrs = (STATE.profile.attributes || []).map((a) => ({ id: a.id, name: a.name, icon: a.icon, exp: a.exp }));
      attrs.push({ id: 'attr_' + Date.now().toString(36), name: name.trim(), icon: '◆', exp: 0 });
      await api('/api/growth/profile', { method: 'POST', body: JSON.stringify({ attributes: attrs }) });
      await refresh();
    };

    // FSRS-6 4-Grade Active Recall
    window.revealRecall = (artifactId) => {
      document.getElementById('recallAnswerBox').style.display = 'block';
      document.getElementById('recallActions').innerHTML = `
        <div class="fsrs-grid">
          <button class="fsrs-btn r1" data-click="submitRecall" data-a0="${esc(artifactId)}" data-n1="1">忘了<small>1 · 重学 +15</small></button>
          <button class="fsrs-btn r2" data-click="submitRecall" data-a0="${esc(artifactId)}" data-n1="2">模糊<small>2 · 加固 +15</small></button>
          <button class="fsrs-btn r3" data-click="submitRecall" data-a0="${esc(artifactId)}" data-n1="3">记得<small>3 · 稳定 +10</small></button>
          <button class="fsrs-btn r4" data-click="submitRecall" data-a0="${esc(artifactId)}" data-n1="4">熟练<small>4 · 跃迁 +10</small></button>
        </div>
      `;
    };
    window.submitRecall = async (artifactId, ratingOrBool) => {
      const rating = typeof ratingOrBool === 'number'
        ? ratingOrBool
        : (ratingOrBool ? 3 : 2);
      const canQuick = Boolean(STATE && STATE.quickRecharge && STATE.quickRecharge.remainingToday > 0);
      const r = canQuick
        ? await api('/api/growth/quick-recharge', {
            method: 'POST',
            body: JSON.stringify({ kind: 'recall', artifactId, rating, remembered: rating >= 3 }),
          })
        : await api('/api/growth/recall', {
            method: 'POST',
            body: JSON.stringify({ artifactId, rating, remembered: rating >= 3 }),
          });
      if (r && r.ok) {
        const recallObj = r.recall || r;
        const stab = Number(recallObj.memoryStability);
        const stabText = Number.isFinite(stab) && stab > 0 ? ` · 记忆稳定性 ${stab.toFixed(1)} 天` : '';
        const quotaText = r.creditedMin > 0 ? ` · ⚡ +${r.creditedMin} 分自由额度` : '';
        pulseElement(document.getElementById('coinsBox'));
        pulseElement(document.getElementById('budgetBox'));
        showSealStampOverlay(rating >= 4 ? '破壁' : '已证', rating >= 4);
        showToast(`✦ FSRS-6 已巩固：+${r.rewardExp || 0} EXP${quotaText}${stabText}`);
      } else if (r && r.error) {
        showToast(r.error);
      }
      await refresh();
    };

    // Devices & Whitelist Control Center
    document.getElementById('vitalPill').onclick = () => window.openDevices('watch');
    window.openDevices = async (tab = 'apps') => {
      document.getElementById('devicesDlg').showModal();
      await window.switchDevTab(tab);
    };
    window.switchDevTab = async (tab) => {
      const safeTab = tab === 'watch' ? 'watch' : 'apps';
      for (const k of ['apps', 'watch']) {
        document.getElementById('devTab' + k[0].toUpperCase() + k.slice(1)).style.display = (k === safeTab ? 'block' : 'none');
        const btn = document.getElementById('tab' + k[0].toUpperCase() + k.slice(1) + 'Btn');
        btn.style.background = k === safeTab ? 'var(--ink)' : 'var(--surface)';
        btn.style.color = k === safeTab ? '#fff' : 'var(--ink-2)';
      }
      if (safeTab === 'apps') await loadAppsTab();
      if (safeTab === 'watch') await loadWatchTab();
    };
    async function loadAppsTab() {
      const box = document.getElementById('devTabApps');
      box.innerHTML = '<div class="muted">正在读取运行中应用…</div>';
      const st = await api('/api/snapshot');
      const apps = (st && (st.groups || st.apps)) || [];
      const q = STATE?.quota;
      box.innerHTML = apps.map((a) => `
        <div class="item-row">
          <div>
            <strong>${esc(a.label || a.name || a.key)}</strong>
            <div class="muted">${esc(a.key || '')} · ${a.state === 'whitelist' ? '白名单（不扣额度）' : (a.state === 'system' ? '系统应用' : '计额度')}</div>
          </div>
          ${a.state === 'system'
            ? '<span class="pill">系统</span>'
            : `<button class="icon-btn" data-click="toggleWhitelist" data-a0="${esc(a.key)}" data-b1="${a.state !== 'whitelist'}">${a.state === 'whitelist' ? '移出白名单' : '加入白名单'}</button>`}
        </div>
      `).join('') || '<div class="muted">未检测到窗口应用</div>';
      const summary = document.createElement('p');
      summary.textContent = Number.isFinite(q?.usedPcSec) ? (q.paused ? '计费暂停' : '守护计费中') + ' · 本月电脑扣时 ' + Math.round(q.usedPcSec/60) + ' 分钟' : '额度状态未同步';
      box.prepend(summary);
    }
    window.toggleWhitelist = async (key, allow) => {
      await api('/api/action', { method: 'POST', body: JSON.stringify({ type: allow ? 'allow' : 'deny', key }) });
      await loadAppsTab();
    };
    async function loadWatchTab() {
      const box = document.getElementById('devTabWatch');
      box.innerHTML = '<div class="muted">加载手表体征中…</div>';
      const w = await api('/api/watch/status');
      const latest = (w && w.latest) || null;
      const m = (latest && latest.metrics) || {};
      const meta = (latest && latest.metricMeta) || {};
      const vs = (w && w.hostVitalState) || {};
      const items = [
        ['心率', m.hr != null ? `${m.hr} bpm` : '—', meta.hr],
        ['睡眠', m.sleep && m.sleep.hours ? `${Number(m.sleep.hours).toFixed(1)} 小时${m.sleep.score ? '（评分 ' + m.sleep.score + '）' : ''}` : '—', meta.sleep],
        ['压力', m.stress != null ? `${m.stress}` : '—', meta.stress],
        ['血氧', m.spo2 != null ? `${m.spo2}%` : '—', meta.spo2],
        ['皮温', m.skinTempC != null ? `${Number(m.skinTempC).toFixed(1)} °C` : '—', meta.skinTempC],
        ['血压', m.bp && m.bp.systolic ? `${m.bp.systolic}/${m.bp.diastolic || '-'}` : '设备未提供 / 暂不支持', meta.bp],
      ];
      box.innerHTML = `
        <div class="item-row">
          <div>
            <strong>${esc(vs.label || '未接入体征')}</strong>
            <div class="muted">${esc(vs.reason || '')}${vs.suggestion ? ' · ' + esc(vs.suggestion) : ''}</div>
          </div>
          <button data-click="syncWatchNow">立即同步</button>
        </div>
        <p>${esc(w.lastError || (w.sourceConfigured ? '已配置同步' : '尚未连接'))} · 上次同步 ${w.lastSyncAt ? esc(new Date(w.lastSyncAt).toLocaleString()) : '暂无'}</p>
        <p>近期心率（bpm）</p>
        <div class="heartSamples">${w.heartTrend?.map(([ts,hr]) => `<span title="${esc(new Date(ts).toLocaleString())}">${esc(hr)}</span>`).join(' → ') || '暂无带测量时间的样本'}</div>
        ${latest ? `<div class="muted" style="font-size:11px;padding:3px 0 7px;">快照来源设备 ${esc(latest.device || '未知')} · 收到于 ${esc(latest.receivedAt ? new Date(latest.receivedAt).toLocaleString() : '未知时间')}；各指标按自己的测量时间展示，历史回退保留原测量时间。</div>` : ''}
        ${items.map(([name, val, mt]) => {
          const t = mt && mt.measuredAt ? fmtTime(mt.measuredAt) : '无记录';
          const tag = !mt ? '' : (mt.quality === 'unsupported' ? '不支持' : (mt.stale ? '已过期' : (mt.fromFallback ? '历史回退' : '新鲜')));
          return `<div class="item-row"><div><strong>${name}</strong> <span class="muted" style="margin-left:8px;">测量 ${esc(t)}</span></div><div><strong>${esc(val)}</strong> ${tag ? `<span class="pill" style="margin-left:6px;">${tag}</span>` : ''}</div></div>`;
        }).join('')}
      `;
    }
    async function syncDevice(button,device,reload) {
      button.disabled = true;
      button.textContent = '同步中…';
      button.setAttribute('aria-busy','true');
      try {
        const result = await api('/api/'+device+'/sync',{method:'POST',body:'{}'});
        if (!result.ok) throw Error(result.error || result.msg || '同步未完成，请检查连接');
        const parent = button.closest('[id^=devTab]');
        await reload();
        const info = document.createElement('p');
        info.setAttribute('role','status');
        info.textContent = '✓ 已同步 · ' + new Date().toLocaleTimeString();
        parent.prepend(info);
        await refresh();
      } catch (err) {
        button.title = err.message;
        button.textContent = '同步失败 · 重试';
        button.disabled = false;
        motion(button,[{translate:'-4px'},{translate:'4px'},{translate:'0'}],190);
      } finally {
        button.removeAttribute('aria-busy');
      }
    }
    window.syncWatchNow = function() { return syncDevice(this,'watch',loadWatchTab); };

    // AI Decomposer
    document.getElementById('aiDecomposeBtn').onclick = () => {
      const v = (STATE && STATE.vitalState) || {};
      document.getElementById('aiVitalHint').textContent = `当前体征：${v.label || '未接入'}${v.reason ? '（' + v.reason + '）' : ''} · 系统将自动匹配合适时长。`;
      document.getElementById('aiGoalInput').value = '';
      document.getElementById('aiSuggestList').innerHTML = '';
      document.getElementById('aiDecomposeDlg').showModal();
    };
    document.getElementById('aiRunBtn').onclick = async () => {
      const goal = document.getElementById('aiGoalInput').value.trim();
      if (!goal) return;
      const box = document.getElementById('aiSuggestList');
      box.innerHTML = '<div class="muted">系统大脑拆解中…</div>';
      const r = await api('/api/growth/ai/decompose', { method: 'POST', body: JSON.stringify({ goal }) });
      lastAiSuggestions = (r && r.suggestions) || [];
      window.__lastAiWoop = (r && r.woop) || null;
      const listHtml = lastAiSuggestions.map((s, idx) => `
        <div class="item-row">
          <div>
            <strong>${esc(s.title)}</strong>
            <div class="muted">约 ${s.estMin} 分 · +${s.rewardExp} EXP / +${s.rewardMin} 分${s.why ? ' · ' + esc(s.why) : ''}</div>
          </div>
          <button data-click="adoptAiQuest" data-n0="${idx}" data-self1="1">加入主线</button>
        </div>
      `).join('');
      const woopHtml = window.__lastAiWoop ? `
        <div style="margin-top:10px; padding:10px 12px; border:1px dashed var(--line-strong); border-radius:10px; background:var(--surface-2);">
          <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; margin-bottom:4px;">
            <strong style="font-size:12.5px;">WOOP 障碍预判与反制</strong>
            <button style="padding:4px 9px; font-size:11.5px;" data-click="forgeWoopProtocol" data-self0="1">铸造为 If-Then 契约</button>
          </div>
          <div class="muted" style="font-size:12px;">可能阻力：${esc(window.__lastAiWoop.obstacle)}</div>
          <div style="font-size:12.5px; margin-top:3px; color:var(--ink);">反制策略：${esc(window.__lastAiWoop.plan)}</div>
        </div>
      ` : '';
      box.innerHTML = (listHtml + woopHtml) || '<div class="muted">未能生成建议，请换个描述再试。</div>';
    };
    window.forgeWoopProtocol = async (btn) => {
      const w = window.__lastAiWoop;
      if (!w) return;
      const r = await api('/api/growth/protocols', {
        method: 'POST',
        body: JSON.stringify({ ifTrigger: w.obstacle, thenAction: w.plan, attrId: 'focus' }),
      });
      if (r && r.ok) {
        if (btn) { btn.textContent = '已铸造契约'; btn.disabled = true; }
        await refresh();
      }
    };
    window.adoptAiQuest = async (idx, btn) => {
      const s = lastAiSuggestions[idx];
      if (!s) return;
      await api('/api/growth/quests', {
        method: 'POST',
        body: JSON.stringify({ kind: 'main', title: s.title, attrId: s.attrId, estMin: s.estMin, rewardMin: s.rewardMin, rewardExp: s.rewardExp, lastNote: s.why || 'AI 拆解生成' }),
      });
      if (btn) { btn.textContent = '已加入'; btn.disabled = true; }
      await refresh();
    };

    // Knowledge Base View & Health Diagnostics
    async function refreshHealthPill() {
      let h;
      try {
        h = await api('/api/system/health');
        if (!h?.ok) throw new Error(h?.error || '未返回健康数据');
      } catch (error) {
        document.getElementById('healthSecurityMeta').textContent = '检测失败，请刷新重试。' + error.message;
        document.getElementById('healthNodeList').replaceChildren();
        document.getElementById('healthErrWrap').style.display = 'none';
        return null;
      }
      return h;
    }
    window.refreshHealthModal = async () => {
      const h = await refreshHealthPill();
      const meta = document.getElementById('healthSecurityMeta');
      const list = document.getElementById('healthNodeList');
      const errWrap = document.getElementById('healthErrWrap');
      const errList = document.getElementById('healthErrList');
      if (!h || !h.ok || !list) return;
      const encTxt = h.security && h.security.secretStoreMode === 'dpapi'
        ? 'Windows DPAPI + AES-256-GCM 密文保护'
        : '本机绑定加密存储';
      meta.textContent = `凭据加密：${encTxt} · 局域网零信任隔离已启用 · 检测时间 ${new Date(h.checkedAt).toLocaleTimeString('zh-CN', { hour12: false })}`;
      const fmtTs = (iso) => {
        if (!iso) return '暂无';
        const d = new Date(iso);
        if (!Number.isFinite(d.getTime())) return '暂无';
        const mm = String(d.getMonth() + 1).padStart(2, '0');
        const dd = String(d.getDate()).padStart(2, '0');
        const hh = String(d.getHours()).padStart(2, '0');
        const mi = String(d.getMinutes()).padStart(2, '0');
        const ss = String(d.getSeconds()).padStart(2, '0');
        return `${mm}-${dd} ${hh}:${mi}:${ss}`;
      };
      const badgeMap = { ok: '<span class="pill ok">正常</span>', warn: '<span class="pill">提醒</span>', error: '<span class="pill warn">异常</span>', idle: '<span class="pill">待激活</span>' };
      const rows = Array.isArray(h.modules) && h.modules.length
        ? h.modules
        : (h.nodes || []).map((n) => ({
          name: n.label || n.name,
          status: n.status,
          lastSuccessAt: n.lastOkAt || '',
          lastErrorAt: n.lastErrorAt || '',
          errorReason: n.lastError || '',
          detail: n.detail || '等待首次心跳',
        }));
      const priority = { error: 0, warn: 1, ok: 2, idle: 3 };
      rows.sort((a, b) => priority[a.status] - priority[b.status]);
      list.innerHTML = rows.map((m) => {
        const okTs = fmtTs(m.lastSuccessAt);
        const errTs = m.lastErrorAt ? `（${fmtTs(m.lastErrorAt)}）` : '';
        const errHtml = m.errorReason
          ? `<div style="font-size:11.5px; margin-top:3px; color:var(--warn);">异常原因：${esc(m.errorReason)}${esc(errTs)}</div>`
          : '';
        return `
          <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:10px; padding:9px 11px; border:1px solid var(--line); border-radius:8px; background:var(--surface-2);">
            <div style="min-width:0; flex:1;">
              <div style="font-size:13px; font-weight:600;">${esc(m.name)} ${badgeMap[m.status] || ''}</div>
              <div class="muted" style="font-size:11.5px; margin-top:2px;">${esc(m.detail || '')}</div>
              ${errHtml}
            </div>
            <div class="muted" style="font-size:11px; white-space:nowrap; text-align:right;">最后成功<br>${esc(okTs)}</div>
          </div>
        `;
      }).join('');
      if (h.recentErrors && h.recentErrors.length) {
        errWrap.style.display = 'block';
        errList.innerHTML = h.recentErrors.map((e) => `<div><code>${esc(e.ts.slice(11, 19))}</code> [${esc(e.label)}] ${esc(e.message)}</div>`).join('');
      } else {
        errWrap.style.display = 'none';
      }
    };
    window.openHealthModal = async () => {
      const dlg = document.getElementById('healthDlg');
      if (!dlg) return;
      dlg.showModal();
      await window.refreshHealthModal();
    };
    const refreshHealthWhenVisible = () => {
      if (document.hidden) return;
      if (document.getElementById('healthDlg').open) void window.refreshHealthModal();
      else void refreshHealthPill();
    };
    setTimeout(refreshHealthWhenVisible, 1800);
    setInterval(refreshHealthWhenVisible, 45_000);
    document.addEventListener('visibilitychange', refreshHealthWhenVisible);

    let OBSIDIAN_STATE = null;
    async function loadObsidianStatus() {
      const r = await api('/api/obsidian/status');
      if (!r || !r.ok) return;
      OBSIDIAN_STATE = r;
      const pill = document.getElementById('obsidianStatusPill');
      const meta = document.getElementById('obsidianMetaText');
      if (!pill || !meta) return;
      const dirMap = { bidirectional: '双向同步', push: '仅推送', pull: '仅吸收' };
      if (r.enabled && r.vaultPath) {
        pill.className = 'pill ok';
        pill.textContent = `Obsidian ${dirMap[r.direction] || '双向同步'} · ${r.vaultName || '已绑定'}`;
        const tsTxt = r.lastSyncAt ? new Date(r.lastSyncAt).toLocaleTimeString('zh-CN', { hour12: false }) : '待同步';
        const linked = (r.stats && r.stats.totalLinked) || 0;
        meta.textContent = `${r.vaultPath} · 已关联 ${linked} 篇 · 上次同步 ${tsTxt}${r.watching ? ' · 实时监听中' : ''}`;
      } else {
        pill.className = 'pill';
        pill.textContent = 'Obsidian 未绑定';
        meta.textContent = '点击「绑定设置」选择本机 Obsidian 仓库目录';
      }
    }
    window.syncObsidianNow = async () => {
      showToast('正在执行 Obsidian 双向同步…');
      const r = await api('/api/obsidian/sync', { method: 'POST', body: '{}' }).catch(err=>({ok:false,error:err.message}));
      if (r && r.ok) {
        showToast(`Obsidian 同步完成：吸收 ${r.pulled || 0} 篇 / 推送 ${r.pushed || 0} 篇（共 ${r.totalLinked || 0} 篇）`);
        await loadObsidianStatus();
        await loadKbList();
        await refresh();
      } else {
        panel('Obsidian 同步失败',[r.error || '请检查仓库连接'],{重试:window.syncObsidianNow});
      }
    };
    window.openObsidianConfig = async () => {
      await loadObsidianStatus();
      const dlg = document.getElementById('obsidianDlg');
      const sel = document.getElementById('obsVaultSelect');
      const inp = document.getElementById('obsVaultPathInput');
      const dir = document.getElementById('obsDirectionSelect');
      if (!dlg || !sel || !inp || !dir) return;
      const vaults = (OBSIDIAN_STATE && OBSIDIAN_STATE.discoveredVaults) || [];
      sel.innerHTML = `<option value="">-- 自定义路径或从本机仓库选择 --</option>` + vaults.map((v) =>
        `<option value="${esc(v.path)}">${esc(v.name)}${v.open ? '（当前打开）' : ''} — ${esc(v.path)}</option>`
      ).join('');
      sel.onchange = () => { if (sel.value) inp.value = sel.value; };
      inp.value = (OBSIDIAN_STATE && OBSIDIAN_STATE.vaultPath) || '';
      dir.value = (OBSIDIAN_STATE && OBSIDIAN_STATE.direction) || 'bidirectional';
      dlg.showModal();
    };
    window.saveObsidianConfig = async () => {
      const vaultPath = document.getElementById('obsVaultPathInput').value.trim();
      const direction = document.getElementById('obsDirectionSelect').value;
      const r = await api('/api/obsidian/config', {
        method: 'POST',
        body: JSON.stringify({ vaultPath, enabled: !!vaultPath, direction }),
      });
      document.getElementById('obsidianDlg').close();
      if (r && r.ok) {
        const s = r.sync || {};
        showToast(`已绑定 Obsidian：吸收 ${s.pulled || 0} 篇 / 推送 ${s.pushed || 0} 篇`);
        await loadObsidianStatus();
        await loadKbList();
        await refresh();
      } else {
        showToast((r && r.error) || '保存失败');
      }
    };
    window.openObsidianFolder = async () => {
      const r = await api('/api/obsidian/open', { method: 'POST', body: JSON.stringify({ mode: 'folder' }) });
      if (!r?.ok) showToast(r?.error || '无法打开 Obsidian 目录');
    };
    window.openInObsidian = async (relPath) => {
      const r = await api('/api/obsidian/open', { method: 'POST', body: JSON.stringify({ relPath }) });
      if (!r?.ok) showToast(r?.error || '无法拉起 Obsidian，请确认仓库路径有效');
    };

    let kbRequest = 0;
    let requestedNote;
    const library = document.getElementById('kbList');
    function selectArtifact(id) {
      const entries = [...library.querySelectorAll('[data-note]')];
      if (!entries.some(entry => entry.dataset.note === id)) throw new RangeError('成果不在筛选结果中');
      for (const entry of entries) entry.setAttribute('aria-current', String(entry.dataset.note === id));
      for (const article of library.querySelectorAll('[data-reader]')) article.hidden = article.dataset.reader !== id;
    }
    async function loadKbList() {
      const request = ++kbRequest;
      loadObsidianStatus();
      // 若用户正在选中复制知识库文字，暂缓重绘避免打断交互
      const selTxt = window.getSelection ? String(window.getSelection() || '').trim() : '';
      if (selTxt && document.getElementById('kbList')?.contains(window.getSelection().anchorNode)) return;
      const oldReader = library.querySelector('article:not([hidden])');
      const oldScroll = oldReader?.scrollTop;
      const oldNav = library.querySelector('nav')?.scrollTop;
      const q = document.getElementById('kbQuery').value.trim();
      const attrId = document.getElementById('kbAttr').value;
      const clrBtn = document.getElementById('kbClearBtn');
      if (clrBtn) clrBtn.style.display = (q || attrId) ? 'inline-flex' : 'none';
      const r = await api(`/api/growth/artifacts?q=${encodeURIComponent(q)}&attrId=${encodeURIComponent(attrId)}&limit=80`);
      if (request !== kbRequest) return;
      const items = (r && r.items) || [];
      const metaEl = document.getElementById('kbMeta');
      if (metaEl) {
        metaEl.textContent = (q || attrId)
          ? `筛选命中 ${items.length} 条成果`
          : `共沉淀 ${items.length} 条真实成长成果`;
      }
      const requested = requestedNote;
      requestedNote = undefined;
      const previous = requested || library.querySelector('[data-note][aria-current=true]')?.dataset.note;
      if (!items.length) {
        library.textContent = '没有找到匹配的成果记录。';
        if (q || attrId) {
          const clear = document.createElement('button');
          clear.textContent = '清空筛选';
          clear.onclick = window.clearKbQuery;
          library.append(clear);
        }
        library.classList.remove('reading');
        return;
      }
      const keep = items.some(a => a.id === previous);
      if (!keep) library.classList.remove('reading');
      library.innerHTML = '<nav aria-label="成果索引">' + items.map(a => `
        <button data-note="${esc(a.id)}">
          <small>${esc((a.ts || '').slice(0,10))}</small>
          <strong>${esc(a.questTitle)}</strong>
          <span>${esc((a.note || '').slice(0,80))}</span>
        </button>`).join('') + '</nav>' + items.map((a) => `
        <article data-reader="${esc(a.id)}" tabindex="-1" hidden>
          <button class="library-back">← 返回列表</button>
          <div style="display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap;">
            <div>
              <span class="ts">${esc((a.ts || '').slice(0, 10))} ${fmtTime(a.ts)}</span>
              <strong>${esc(a.questTitle)}</strong>
              <span class="pill" style="margin-left:4px;">${esc(a.trustLabel || a.evidenceType)}</span>
              ${a.recallCount ? `<span class="pill ok" style="margin-left:4px;">已回忆 ${a.recallCount} 次</span>` : ''}
            </div>
            <div style="display:flex; gap:5px; align-items:center;">
              <button class="ghost feynman-quiz-btn" style="padding:2px 8px; font-size:11.5px;" data-feynman-id="${esc(a.id)}" data-feynman-title="${esc(a.questTitle)}">AI 抽考</button>
              ${a.obsidianRelPath ? `<button class="ghost obs-open-btn" style="padding:2px 8px; font-size:11.5px;" data-obs-rel="${esc(a.obsidianRelPath)}">Obsidian ↗</button>` : ''}
            </div>
          </div>
          <div class="note-body">${esc(a.note || '')}</div>
        </article>
      `).join('');
      selectArtifact(keep ? previous : items[0].id);
      if (keep && !requested && oldReader) {
        library.querySelector('article:not([hidden])').scrollTop = oldScroll;
        library.querySelector('nav').scrollTop = oldNav;
      }
      if (q) {
        const needle = q.toLowerCase();
        for (const el of library.querySelectorAll('[data-note] strong,[data-note] span,.note-body')) {
          const text = el.textContent;
          const lower = text.toLowerCase();
          let start = 0;
          let at = lower.indexOf(needle);
          if (at === -1) continue;
          el.replaceChildren();
          while (at !== -1) {
            const mark = document.createElement('mark');
            mark.textContent = text.slice(at,at+q.length);
            el.append(text.slice(start,at),mark);
            start = at+q.length;
            at = lower.indexOf(needle,start);
          }
          el.append(text.slice(start));
        }
      }
      if (requested && keep) library.classList.add('reading');
      if (requested && !keep) showToast('这条成果已不在当前列表中');
    }
    window.clearKbQuery = () => {
      const inp = document.getElementById('kbQuery');
      const sel = document.getElementById('kbAttr');
      if (inp) inp.value = '';
      if (sel) sel.value = '';
      loadKbList();
      inp?.focus();
    };
    let kbDebounceTimer = null;
    document.getElementById('kbQuery')?.addEventListener('input', () => {
      clearTimeout(kbDebounceTimer);
      kbDebounceTimer = setTimeout(loadKbList, 220);
    });
    document.getElementById('kbAttr')?.addEventListener('change', loadKbList);

    library.addEventListener('click', (e) => {
      const note = e.target.closest('[data-note]');
      if (note) {
        selectArtifact(note.dataset.note);
        library.classList.add('reading');
        const reader = library.querySelector('article:not([hidden])');
        const nav = library.querySelector('nav');
        const last = nav.querySelector('.reading-line');
        const line = last || document.createElement('i');
        line.className = 'reading-line';
        if (!last) nav.append(line);
        line.style.translate = '0 '+note.offsetTop+'px';
        line.style.height = note.offsetHeight+'px';
        reader.focus({preventScroll:true});
        if (library.querySelector('nav').offsetWidth === 0) library.scrollIntoView({block:'start'});
        return;
      }
      if (e.target.closest('.library-back')) {
        library.classList.remove('reading');
        library.querySelector('[aria-current=true]').focus();
        return;
      }
      const obsBtn = e.target && e.target.closest ? e.target.closest('.obs-open-btn') : null;
      if (obsBtn && obsBtn.dataset && obsBtn.dataset.obsRel) {
        window.openInObsidian(obsBtn.dataset.obsRel);
        return;
      }
      const fBtn = e.target && e.target.closest ? e.target.closest('.feynman-quiz-btn') : null;
      if (fBtn && fBtn.dataset && fBtn.dataset.feynmanId) {
        window.openFeynmanAiModal(fBtn.dataset.feynmanId, fBtn.dataset.feynmanTitle || '');
      }
    });

    // 本地多模态识图入库交互
    let visionImageDataUrl = '';
    function setVisionPreview(dataUrl) {
      visionImageDataUrl = dataUrl || '';
      const img = document.getElementById('visionPreviewImg');
      const hint = document.getElementById('visionDropHint');
      if (visionImageDataUrl) {
        img.src = visionImageDataUrl;
        img.style.display = 'block';
        hint.textContent = '图片已就绪（可重新粘贴或点击更换）';
      } else {
        img.style.display = 'none';
        hint.textContent = '点击选择图片 / 拖拽至此 / 直接 Ctrl+V 粘贴截图';
      }
    }
    function readImageFileToVision(file) {
      if (!file || !file.type || !file.type.startsWith('image/')) return;
      const fr = new FileReader();
      fr.onload = () => setVisionPreview(String(fr.result || ''));
      fr.readAsDataURL(file);
    }
    document.getElementById('visionFileInput').onchange = (e) => {
      if (e.target && e.target.files && e.target.files[0]) readImageFileToVision(e.target.files[0]);
    };
    const vDrop = document.getElementById('visionDropZone');
    vDrop.ondragover = (e) => { e.preventDefault(); };
    vDrop.ondrop = (e) => {
      e.preventDefault();
      if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0]) readImageFileToVision(e.dataTransfer.files[0]);
    };
    window.addEventListener('paste', (e) => {
      const dlg = document.getElementById('visionNoteDlg');
      if (!dlg || !dlg.open) return;
      const items = (e.clipboardData && e.clipboardData.items) || [];
      for (const it of items) {
        if (it.type && it.type.startsWith('image/')) {
          readImageFileToVision(it.getAsFile());
          break;
        }
      }
    });
    window.openVisionNoteModal = () => {
      setVisionPreview('');
      document.getElementById('visionHintInput').value = '';
      const st = document.getElementById('visionStatusBox');
      st.style.display = 'none';
      st.textContent = '';
      document.getElementById('visionNoteDlg').showModal();
    };
    window.submitVisionNote = async () => {
      if (!visionImageDataUrl) { showToast('请先粘贴截图或选择一张照片'); return; }
      const btn = document.getElementById('visionSubmitBtn');
      const st = document.getElementById('visionStatusBox');
      btn.disabled = true;
      st.style.display = 'block';
      st.textContent = '本地 STRATA 多模态模型正在识图并整理 Markdown…';
      const r = await api('/api/ai/vision-note', {
        method: 'POST',
        body: JSON.stringify({
          imageDataUrl: visionImageDataUrl,
          hint: document.getElementById('visionHintInput').value.trim(),
          folder: document.getElementById('visionFolderInput').value.trim() || '视觉摘录',
        }),
      });
      btn.disabled = false;
      if (r && r.ok && r.note) {
        st.textContent = `✓ 已提炼「${r.note.title}」并写入 Obsidian（${(r.written && r.written.relPath) || '知识库'}）\n摘要：${r.note.summary}\n自动生成考题：${r.note.quizQuestion}`;
        showToast(`📷 识图沉淀成功：「${r.note.title}」(+30 EXP · +10 分)`);
        await loadKbList();
        await refresh();
      } else {
        st.textContent = `识图失败：${(r && r.error) || '请确认本地 STRATA 服务已启动'}`;
      }
    };

    // 本地 AI 费曼考官交互
    let activeFeynmanId = '';
    let activeFeynmanQuestion = '';
    async function loadFeynmanQuiz(force = false) {
      const qBox = document.getElementById('feynmanAiQuestion');
      const gBox = document.getElementById('feynmanAiGradeBox');
      gBox.style.display = 'none';
      qBox.textContent = '正在用本地 STRATA 生成主动回忆考题…';
      const r = await api('/api/ai/feynman/quiz', {
        method: 'POST',
        body: JSON.stringify({ artifactId: activeFeynmanId, force }),
      });
      if (r && r.ok) {
        activeFeynmanQuestion = r.question || '';
        qBox.innerHTML = `<div><strong>考题：</strong>${esc(r.question)}</div>${r.cached ? '<div class="muted" style="font-size:11px; margin-top:4px;">已复用缓存考题（点「换一题」可重新出题）</div>' : ''}`;
      } else {
        qBox.textContent = (r && r.error) || '出题失败，请确认本地 STRATA 已启动';
      }
    }
    window.openFeynmanAiModal = async (artifactId, title) => {
      activeFeynmanId = artifactId;
      activeFeynmanQuestion = '';
      document.getElementById('feynmanAiTitle').textContent = `🧠 AI 费曼考官 · ${title || '知识抽考'}`;
      document.getElementById('feynmanAiAnswer').value = '';
      document.getElementById('feynmanAiDlg').showModal();
      await loadFeynmanQuiz(false);
    };
    window.regenFeynmanQuiz = () => loadFeynmanQuiz(true);
    window.submitFeynmanGrade = async () => {
      const ans = document.getElementById('feynmanAiAnswer').value.trim();
      if (ans.length < 4) { showToast('请至少写一句自己的理解'); return; }
      const btn = document.getElementById('feynmanGradeBtn');
      const gBox = document.getElementById('feynmanAiGradeBox');
      btn.disabled = true;
      gBox.style.display = 'block';
      gBox.textContent = '本地 STRATA 正在对照原笔记语义批改…';
      const r = await api('/api/ai/feynman/grade', {
        method: 'POST',
        body: JSON.stringify({ artifactId: activeFeynmanId, question: activeFeynmanQuestion, answer: ans }),
      });
      btn.disabled = false;
      if (r && r.ok && r.grade) {
        const g = r.grade;
        const cov = (g.covered && g.covered.length) ? `<div>✓ 命中要点：${esc(g.covered.join('、'))}</div>` : '';
        const mis = (g.missing && g.missing.length) ? `<div style="color:var(--warn);">⚠ 遗漏要点：${esc(g.missing.join('、'))}</div>` : '';
        gBox.innerHTML = `
          <div><strong>${g.passed ? '✓ 判定通过' : '✗ 需再巩固'} · 得分 ${g.score}/100</strong></div>
          <div>${esc(g.feedback)}</div>
          ${cov}${mis}
          <div class="muted" style="font-size:11.5px; margin-top:4px;">已同步更新 FSRS-4.5 遗忘曲线稳定度</div>
        `;
        await loadKbList();
        await refresh();
      } else {
        gBox.textContent = (r && r.error) || '批改失败';
      }
    };

    // Aurora Copilot (unified across all Aurora views)
    let copilotPending = false;
    let requestController;
    deskEl('Stop').onclick = () => requestController?.abort();
    deskEl('Copy').onclick = async () => {
      const button = deskEl('Copy');
      try {
        await navigator.clipboard.writeText(button.dataset.reply || '');
        button.textContent = '✓ 已复制';
        setTimeout(() => { button.textContent = '复制'; }, 1400);
      } catch (err) { showToast('无法复制 · ' + err.message); }
    };
    deskEl('Retry').onclick = async () => {
      const msg = deskEl('Retry').dataset.question;
      if (!msg || copilotPending) return;
      const revision = deskEl('Retry').dataset.cloudRevision || '';
      const aRev = deskEl('Retry').dataset.agentRevision || '';
      if (!await sysConfirm((revision || aRev) ? '重试可能重复执行指令或消耗调用额度，确定继续？' : '重新发送可能重复执行指令。确认再次发送？', msg.slice(0, 80))) return;
      deskReply('正在思考…');
      await sendCopilot(msg, true, revision, aRev);
    };
    let copilotImageDataUrl = '';
    function setCopilotImage(dataUrl) {
      copilotImageDataUrl = typeof dataUrl === 'string' && dataUrl.startsWith('data:image/') ? dataUrl : '';
      const preview = document.getElementById('deskImagePreview');
      const thumb = document.getElementById('deskImageThumb');
      if (preview && thumb) {
        if (copilotImageDataUrl) {
          thumb.src = copilotImageDataUrl;
          preview.hidden = false;
        } else {
          thumb.removeAttribute('src');
          preview.hidden = true;
        }
      }
      updateSend();
    }
    async function compressCopilotImage(fileOrBlob) {
      if (!fileOrBlob || !String(fileOrBlob.type || '').startsWith('image/')) {
        throw new Error('仅支持 PNG / JPEG / WebP 图片');
      }
      const rawUrl = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(reader.error || new Error('图片读取失败'));
        reader.readAsDataURL(fileOrBlob);
      });
      const img = await new Promise((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error('图片解码失败'));
        el.src = rawUrl;
      });
      const maxEdge = 1024;
      const scale = Math.min(1, maxEdge / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
      const w = Math.max(1, Math.round((img.naturalWidth || 1) * scale));
      const h = Math.max(1, Math.round((img.naturalHeight || 1) * scale));
      const c = document.createElement('canvas');
      c.width = w;
      c.height = h;
      const g = c.getContext('2d');
      g.drawImage(img, 0, 0, w, h);
      const out = c.toDataURL('image/jpeg', 0.84);
      if (out.length > 5 * 1024 * 1024) throw new Error('图片体积过大，请选择更小的图片');
      return out;
    }
    async function handleCopilotPasteImage(ev) {
      const items = ev.clipboardData && ev.clipboardData.items ? Array.from(ev.clipboardData.items) : [];
      const imgItem = items.find((it) => it && it.kind === 'file' && String(it.type || '').startsWith('image/'));
      if (!imgItem) return;
      const file = imgItem.getAsFile();
      if (!file) return;
      ev.preventDefault();
      try {
        const url = await compressCopilotImage(file);
        setCopilotImage(url);
        showToast('已粘贴截图，输入问题或直接发送给副脑');
      } catch (err) {
        showToast('图片处理失败：' + err.message);
      }
    }
    const deskImageBtn = document.getElementById('deskImageBtn');
    const deskImageFile = document.getElementById('deskImageFile');
    const deskImageClear = document.getElementById('deskImageClear');
    const deskCamSnapBtn = document.getElementById('deskCamSnapBtn');
    if (deskImageBtn && deskImageFile) {
      deskImageBtn.onclick = () => { if (!copilotPending) deskImageFile.click(); };
      deskImageFile.onchange = async () => {
        const file = deskImageFile.files && deskImageFile.files[0];
        deskImageFile.value = '';
        if (!file) return;
        try {
          const url = await compressCopilotImage(file);
          setCopilotImage(url);
          deskEl('Input').focus({ preventScroll: true });
        } catch (err) {
          showToast('图片读取失败：' + err.message);
        }
      };
    }
    if (deskImageClear) {
      deskImageClear.onclick = () => setCopilotImage('');
    }
    if (deskCamSnapBtn) {
      deskCamSnapBtn.onclick = () => {
        if (copilotPending) return;
        const frame = typeof window.__captureVisionFrame === 'function' ? window.__captureVisionFrame() : null;
        if (!frame) {
          document.getElementById('deskVision')?.click();
          showToast('请先开启视觉感知，再点击抓拍单帧给副脑');
          return;
        }
        setCopilotImage(frame);
        showToast('已抓拍当前单帧画面，输入问题或直接发送');
        deskEl('Input').focus({ preventScroll: true });
      };
    }
    deskEl('Input').addEventListener('paste', handleCopilotPasteImage);

    function updateSend() {
      deskEl('Send').disabled = copilotPending || deskEl('Input').readOnly || (!deskEl('Input').value.trim() && !copilotImageDataUrl);
      deskEl('Cloud').disabled = copilotPending || deskEl('Input').readOnly;
    }
    let cloudSelection = '';
    let agentSelection = '';
    let cloudSettings;
    let cliAgentSettings;
    function activeRemoteSelection() {
      return Boolean(cloudSelection || agentSelection);
    }

    const modeNames = {local:'本地',cloud:'云端',hybrid:'混合',agent:'Agent'};
    const shortAgentNames = {codex:'Codex',claude:'Claude',gemini:'Gemini',agy:'Agy',dsh:'DSH',opencode:'OpenCode',qwen:'Qwen',copilot:'Copilot'};
    function currentModeInfo() {
      if (cliAgentSettings?.ready && cliAgentSettings.routeMode === 'agent') {
        const short = shortAgentNames[cliAgentSettings.activeAgent] || (cliAgentSettings.activeName || cliAgentSettings.activeAgent || '').slice(0, 10);
        return { mode: 'agent', label: cliAgentSettings.activeName || cliAgentSettings.activeAgent, shortLabel: short, hub: 'openCliAgentHub' };
      }
      if (cloudSelection && cloudSettings) {
        return { mode: cloudSettings.mode, label: cloudSettings.model, shortLabel: String(cloudSettings.model || '').slice(0, 10), hub: 'openCloudHub' };
      }
      if (cliAgentSettings?.ready && cliAgentSettings.routeMode === 'hybrid') {
        const short = shortAgentNames[cliAgentSettings.activeAgent] || (cliAgentSettings.activeName || cliAgentSettings.activeAgent || '').slice(0, 10);
        return { mode: 'hybrid', label: cliAgentSettings.activeName || cliAgentSettings.activeAgent, shortLabel: short, hub: 'openCliAgentHub' };
      }
      return { mode: 'local', label: '', shortLabel: '', hub: 'openLocalAiHub' };
    }
    function syncSelections() {
      const cliAgentActive = Boolean(cliAgentSettings?.ready && cliAgentSettings.routeMode === 'agent');
      const cliHybridActive = Boolean(cliAgentSettings?.ready && cliAgentSettings.routeMode === 'hybrid');
      agentSelection = (cliAgentActive || cliHybridActive) ? cliAgentSettings.revision : '';
      cloudSelection = (!cliAgentActive && cloudSettings?.enabled && cloudSettings.mode !== 'local') ? cloudSettings.revision : '';
    }
    function paintMode(status='待命',state='unknown') {
      const info = currentModeInfo();
      const mode = info.mode;
      const badge = deskEl('Ai');
      if (mode !== 'local') {
        badge.dataset.remote = mode;
        badge.dataset.click = info.hub;
        badge.title = modeNames[mode]+' · '+info.label+' · '+status;
        const showStatus = status && status !== '待命' && status !== '已回复';
        badge.textContent = modeNames[mode]+' · '+info.shortLabel+(showStatus ? ' · '+status : '');
        badge.dataset.state = state;
      } else if (badge.dataset.remote) {
        delete badge.dataset.remote;
        badge.dataset.click = 'openLocalAiHub';
        badge.textContent = '检测本地 AI…';
        window.dispatchEvent(new window.Event('sg:ai-refresh'));
      }
      const button = deskEl('Cloud');
      if (button) {
        button.textContent = modeNames[mode] + ' ⇄';
        button.setAttribute('aria-pressed', String(mode !== 'local'));
        button.title = mode !== 'local'
          ? '切换 AI 模式 · 当前：' + modeNames[mode] + '（' + info.label + '）'
          : (cloudSettings?.enabled || cliAgentSettings?.ready ? '选择副脑模式' : '配置本机 Agent 或云端 AI');
      }
      updateSend();
    }
    window.refreshLocalAiBadge = async () => {
      const badge = deskEl('Ai');
      if (!badge || badge.dataset.remote) return;
      try {
        const st = await api('/api/ai/runtime/status');
        if (badge.dataset.remote) return;
        const on = Boolean(st?.reachable || st?.running);
        const model = String(st?.activeModel || st?.configuredModel || '').split(':')[0].slice(0, 14);
        badge.dataset.state = on ? 'online' : 'offline';
        badge.textContent = on ? `本地 · ${model || '就绪'}` : '本地 AI 未启动';
        badge.title = on ? `本地 AI 在线：${st.activeModel || st.configuredModel || ''}` : '点击启动或配置本地 AI 运行时';
      } catch {
        if (!badge.dataset.remote) {
          badge.dataset.state = 'offline';
          badge.textContent = '本地 AI 离线';
        }
      }
    };
    window.refreshCloudBadge = async () => {
      try {
        const [cl, ag] = await Promise.all([
          api('/api/ai/cloud-chat').catch(() => null),
          api('/api/ai/cli-agents').catch(() => null),
        ]);
        if (cl && cl.ok !== false) cloudSettings = cl;
        if (ag && ag.ok !== false) cliAgentSettings = ag;
        syncSelections();
        paintMode();
      } catch (err) {
        console.warn('[ai-badge]', err);
      }
    };
    window.addEventListener('sg:ai-refresh', () => { void window.refreshLocalAiBadge(); });
    window.addEventListener('sg:cloud-change', e => {
      cloudSettings = e.detail;
      syncSelections();
      paintMode();
    });
    window.addEventListener('sg:cli-agents-change', e => {
      cliAgentSettings = e.detail;
      syncSelections();
      paintMode();
    });
    async function selectMode(mode) {
      try {
        if (mode === 'agent') {
          const r = await api('/api/ai/cli-agents', { method: 'POST', body: JSON.stringify({ action: 'mode', routeMode: 'agent', revision: cliAgentSettings.revision }) });
          if (!r.ok) throw Error(r.error);
          window.dispatchEvent(new window.CustomEvent('sg:cli-agents-change', { detail: r }));
          showToast('已切换至本机 Agent：' + r.activeName);
          return;
        }
        if (cloudSettings?.enabled) {
          const result = await api('/api/ai/cloud-chat', { method: 'POST', body: JSON.stringify({ action: 'mode', mode, revision: cloudSettings.revision }) });
          if (!result.ok) throw Error(result.error);
          window.dispatchEvent(new window.CustomEvent('sg:cloud-change', { detail: result }));
        }
        if (cliAgentSettings?.ready) {
          const nextCliMode = mode === 'hybrid' ? 'hybrid' : 'local';
          if (cliAgentSettings.routeMode !== nextCliMode) {
            const r = await api('/api/ai/cli-agents', { method: 'POST', body: JSON.stringify({ action: 'mode', routeMode: nextCliMode, revision: cliAgentSettings.revision }) });
            if (r.ok) window.dispatchEvent(new window.CustomEvent('sg:cli-agents-change', { detail: r }));
          }
        }
        showToast('已切换至' + modeNames[mode] + '模式');
      } catch (error) { showToast(error.message); }
    }
    async function switchActiveCliAgent(agentId) {
      try {
        const r = await api('/api/ai/cli-agents', { method: 'POST', body: JSON.stringify({ action: 'select', activeAgent: agentId, revision: cliAgentSettings.revision }) });
        if (!r.ok) throw Error(r.error);
        window.dispatchEvent(new window.CustomEvent('sg:cli-agents-change', { detail: r }));
        showToast('本机 Agent 已切换为：' + r.activeName);
      } catch (error) { showToast(error.message); }
    }
    deskEl('Cloud').onclick = () => {
      if (!cloudSettings?.enabled && !cliAgentSettings?.ready) {
        return panel('选择 AI 引擎', [
          cliAgentSettings?.installedCount > 0
            ? `已在本机探测到 ${cliAgentSettings.installedCount} 个已安装 CLI Agent，可直接复用登录态（无需 API Key）。`
            : '尚未启用云端 API 或本机 CLI Agent。',
          '也可接入任意 OpenAI 兼容的云端接口。'
        ], {
          '复用本机 Agent': () => window.openCliAgentHub(),
          '配置云端 AI': () => window.openCloudHub(),
        });
      }
      const info = currentModeInfo();
      const lines = [];
      if (cliAgentSettings?.ready) {
        const aUsage = cliAgentSettings.usage || { requests: 0 };
        const aCap = cliAgentSettings.dailyLimit > 0 ? '/' + cliAgentSettings.dailyLimit : '（不限）';
        lines.push('本机 Agent · ' + cliAgentSettings.activeName + '（已启用 ' + cliAgentSettings.enabledAgents.length + ' 个 · 今日 ' + aUsage.requests + aCap + ' 次）');
      }
      if (cloudSettings?.enabled) {
        const usage = cloudSettings.usage || { requests: 0, tokens: 0 };
        const reqCap = cloudSettings.dailyLimit > 0 ? '/' + cloudSettings.dailyLimit : '（不限）';
        const tokCap = cloudSettings.dailyTokenLimit > 0 ? '/' + cloudSettings.dailyTokenLimit.toLocaleString() : '';
        lines.push('云端模型 · ' + cloudSettings.model + ' · 今日 ' + usage.requests + reqCap + ' 次 · ' + usage.tokens.toLocaleString() + tokCap + ' tokens');
      }
      lines.push('智能混合：日常监督与敏感内容走本机，深度分析/长期规划在预算内优先走云端或本机 Agent，离线自动补位。任务指令始终由本机执行。');
      const actions = { '本地': () => selectMode('local') };
      if (cliAgentSettings?.ready) actions['本机 Agent · ' + cliAgentSettings.activeName] = () => selectMode('agent');
      if (cloudSettings?.enabled) actions['云端'] = () => selectMode('cloud');
      actions['智能混合'] = () => selectMode('hybrid');
      if (cliAgentSettings?.ready && cliAgentSettings.enabledAgents.length > 1) {
        for (const id of cliAgentSettings.enabledAgents) {
          if (id === cliAgentSettings.activeAgent) continue;
          const meta = (cliAgentSettings.agents || []).find((a) => a.id === id);
          actions['切到 ' + (meta ? meta.name : id)] = () => switchActiveCliAgent(id);
        }
      }
      actions['本机 Agent 设置'] = () => window.openCliAgentHub();
      actions['云端与预算'] = () => window.openCloudHub();
      panel('副脑模式 · ' + modeNames[info.mode], lines, actions);
    };
    deskEl('Input').addEventListener('input', updateSend);
    paintMode();

    async function runCopilotUiEffect(effect) {
      if (!effect || typeof effect !== 'object') return;
      try {
        if (effect.type === 'open_breathing') {
          if (typeof window.openBreathingReset === 'function') window.openBreathingReset();
          return;
        }
        if (effect.type === 'navigate') {
          if (effect.view === 'home') { window.deskHome?.(); return; }
          if (effect.view === 'tasks') { window.switchView?.('today'); return; }
          if (effect.view === 'growth') { window.switchView?.('growth', effect.section || 'overview'); return; }
          if (effect.view === 'kb') { window.switchView?.('kb'); return; }
          return;
        }
        if (effect.type === 'set_theme') {
          const isDark = document.body.classList.contains('dark-theme');
          if (effect.mode === 'dark' && !isDark) window.toggleTheme?.();
          else if (effect.mode === 'light' && isDark) window.toggleTheme?.();
          else if (effect.mode === 'toggle') window.toggleTheme?.();
          return;
        }
        if (effect.type === 'search_kb') {
          window.switchView?.('kb');
          const kbQ = document.getElementById('kbQuery');
          if (kbQ) kbQ.value = String(effect.query || '');
          if (typeof loadKbList === 'function') await loadKbList();
          return;
        }
        if (effect.type === 'feynman_quiz') {
          window.switchView?.('kb');
          const kbQ = document.getElementById('kbQuery');
          if (kbQ) kbQ.value = String(effect.topic || '');
          if (typeof loadKbList === 'function') await loadKbList();
          let quizBtn = document.querySelector('#kbList .feynman-quiz-btn');
          if (!quizBtn && kbQ && kbQ.value) {
            kbQ.value = '';
            if (typeof loadKbList === 'function') await loadKbList();
            quizBtn = document.querySelector('#kbList .feynman-quiz-btn');
          }
          if (quizBtn) quizBtn.click();
          else showToast('知识库暂无可抽考的成果，先沉淀一条笔记即可发起抽考');
          return;
        }
        if (effect.type === 'decompose_goal') {
          const openBtn = document.getElementById('aiDecomposeBtn');
          if (openBtn) openBtn.click();
          const goalInput = document.getElementById('aiGoalInput');
          const runBtn = document.getElementById('aiRunBtn');
          if (goalInput && effect.goal) {
            goalInput.value = String(effect.goal);
            if (runBtn) runBtn.click();
          }
          return;
        }
        if (effect.type === 'open_panel') {
          const p = effect.panel;
          if (p === 'devices') window.openDevices?.('apps');
          else if (p === 'vision') document.getElementById('deskVision')?.click();
          else if (p === 'wallet') window.openLedgerModal?.();
          else if (p === 'autopilot') deskEl('Status')?.click();
          else if (p === 'ai' || p === 'hub') window.openLocalAiHub?.();
          else if (p === 'cloud') window.openCloudHub?.();
          else if (p === 'agents') window.openCliAgentsHub?.();
          else if (p === 'profile') window.customizeHost?.();
          else if (p === 'health') await window.openHealthModal?.();
          else if (p === 'weekly') await window.openWeeklyReview?.();
          else if (p === 'knowledge_map') {
            window.switchView?.('kb');
            const mapDetails = document.querySelector('#view-kb .knowledge-map');
            if (mapDetails) mapDetails.open = true;
          }
          return;
        }
        if (effect.type === 'sync_devices') {
          const target = effect.target || 'all';
          const calls = [];
          if (target === 'watch' || target === 'all') calls.push(api('/api/watch/sync', { method: 'POST', body: '{}' }));
          if (target === 'obsidian' || target === 'all') calls.push(api('/api/obsidian/sync', { method: 'POST', body: '{}' }));
          const results = await Promise.allSettled(calls);
          const okCount = results.filter((item) => item.status === 'fulfilled' && item.value && item.value.ok !== false).length;
          await refresh();
          showToast(okCount > 0 ? `同步完成（${okCount}/${calls.length} 项成功）` : '同步请求已发送，部分终端当前离线');
          return;
        }
        if (effect.type === 'capture_vision') {
          const frame = typeof window.__captureVisionFrame === 'function' ? window.__captureVisionFrame() : null;
          if (!frame) {
            document.getElementById('deskVision')?.click();
            deskReply('视觉感知尚未开启。请先在弹出的面板中开启视觉感知，再让我观察画面（或直接点输入框旁的图标上传/粘贴截图）。');
            return;
          }
          const q = effect.question || '请根据刚抓拍的这一帧摄像头画面，简要描述我的学习环境、光线与当前状态，并给一条简短实用的护眼或专注建议。';
          setTimeout(() => {
            showDeskReply(true);
            deskReply('已抓拍单帧画面，正在进行视觉分析…');
            void sendCopilot(q, true, cloudSelection, agentSelection, frame);
          }, 80);
        }
      } catch (err) {
        showToast('界面联动执行失败：' + err.message);
      }
    }

    async function sendCopilot(presetMsg = '', _fromDesk = true, cloudRevision = '', agentRevision = '', explicitImage = '') {
      if (copilotPending) return;
      const field = deskEl('Input');
      const attachedImage = explicitImage || copilotImageDataUrl || '';
      const rawText = String(presetMsg || '').trim();
      const msg = rawText || (attachedImage ? '请帮我分析这张图片的内容，并结合我的学习目标给出具体建议。' : '');
      if (!msg) return;
      if (!explicitImage && copilotImageDataUrl) setCopilotImage('');
      setCopilotPending(true);
      const remoteActive = Boolean(cloudRevision || agentRevision);
      requestController = new window.AbortController();
      deskEl('Retry').dataset.question = msg;
      deskEl('Retry').dataset.cloudRevision = cloudRevision;
      deskEl('Retry').dataset.agentRevision = agentRevision;
      deskEl('Retry').hidden = deskEl('Copy').hidden = true;
      deskEl('Stop').hidden = false;
      updateSend();
      if (typeof window.syncOrbState === 'function') window.syncOrbState();

      let r;
      try {
        if (remoteActive) paintMode('处理中', 'waiting');
        const payload = remoteActive
          ? { ...(cloudRevision ? { cloudRevision } : {}), ...(agentRevision ? { agentRevision } : {}), message: msg, ...(attachedImage ? { imageDataUrl: attachedImage } : {}) }
          : { message: msg, localOnly: true, ...(attachedImage ? { imageDataUrl: attachedImage } : {}) };
        r = await api('/api/growth/chat', {
          method: 'POST', signal: requestController.signal, body: JSON.stringify(payload),
        });
        if (!r?.reply || r.ok === false) throw Error(r?.error || '未收到回复');
      } catch (error) {
        if (!field.value && rawText) field.value = rawText;
        if (!copilotImageDataUrl && attachedImage && !explicitImage) setCopilotImage(attachedImage);
        if (remoteActive) {
          if (!requestController.signal.aborted) orbError();
          paintMode(requestController.signal.aborted ? '已停止' : '请求失败', requestController.signal.aborted ? 'unknown' : 'offline');
          const warning = requestController.signal.aborted ? '已停止等待，请核对指令结果，已发请求仍可能消耗额度。' : '副脑请求失败 · ' + error.message;
          deskReply(warning);
          return;
        }
        if (requestController.signal.aborted) {
          deskReply('已停止等待，后台指令仍可能执行，请先核对结果。');
          return;
        }
        console.error('副脑指令请求失败', error);
        orbError();
        deskReply('未收到副脑确认，请检查本地 AI 服务状态后再试。');
        showToast('副脑暂时无法连接，请检查本地 AI 状态');
        return;
      } finally {
        deskEl('Stop').hidden = true;
        deskEl('Retry').hidden = false;
        setCopilotPending(false);
        if (typeof window.syncOrbState === 'function') window.syncOrbState();
        updateSend();
      }

      const routeTags = {
        privacy_local: '隐私留本地',
        depth_cloud: '深度推理',
        depth_agent: 'Agent深度',
        budget_local: '预算留本地',
        hybrid_fallback: '云端补位',
        hybrid_agent_fallback: 'Agent补位',
        cloud_fallback_local: '本地补位',
        agent_fallback_local: '本地补位',
      };
      if (r.usage && cloudSettings) cloudSettings = { ...cloudSettings, usage: r.usage };
      if (r.agentUsage && cliAgentSettings) cliAgentSettings = { ...cliAgentSettings, usage: r.agentUsage };
      const routeTag = routeTags[r.routeReason] ? '（' + routeTags[r.routeReason] + '）' : '';
      const baseSource = r.agentName ? (shortAgentNames[r.agentId] || r.agentName) : (r.source || '本地');
      const source = r.actionTaken ? '本机指令' : baseSource + routeTag;
      if (remoteActive) paintMode('已回复', (r.source === '云端' || r.source === '本机Agent') ? 'online' : 'unknown');
      const replyText = remoteActive ? source + ' · ' + r.reply : (r && r.reply) || '系统暂时离线，先专注推进手头最小一步。';
      deskEl('Copy').dataset.reply = replyText;
      deskEl('Copy').hidden = false;
      const pendingAction = r && r.pendingAction ? r.pendingAction : null;
      deskReply(replyText, pendingAction, {
        sourceLabel: source,
        actionLabel: r && r.actionTaken && r.actionTaken.label ? r.actionTaken.label : '',
      });
      motion(deskEl('Reply'), [{ opacity: .2, translate: '0 5px' }, { opacity: 1, translate: '0 0' }]);

      if (r && r.actionTaken) {
        playSystemChime();
        await refresh();
        if (r.actionTaken.uiEffect) {
          void runCopilotUiEffect(r.actionTaken.uiEffect);
        }
      }
    }

    (function initVoiceLink() {
      const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
      const hasMediaRec = Boolean(navigator.mediaDevices && navigator.mediaDevices.getUserMedia && window.MediaRecorder);
      const home = deskEl('Mic');
      if ((!SR && !hasMediaRec) || !home) return;
      home.hidden = false;
      const input = deskEl('Input');
      const hint = input.placeholder;
      let recorder, stream, speech, audio, meter, samples, recordingClock;
      let busy = false;
      const reset = () => {
        stream?.getTracks().forEach(track => track.stop());
        if (audio) void audio.close();
        stream = recorder = speech = audio = meter = null;
        busy = false;
        home.title = '语音输入';
        home.setAttribute('aria-pressed', 'false');
        input.readOnly = false;
        updateSend();
        clearInterval(recordingClock);
        document.getElementById('voiceTime').hidden = true;
        input.placeholder = hint;
        desk.dataset.voice = '';
        desk.style.removeProperty('--voice-scale');
        if (typeof window.syncOrbState === 'function') window.syncOrbState();
      };
      function fail(message) {
        reset();
        orbError();
        showToast(message);
      }
      async function transcribe(blob) {
        const audioBase64 = await new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(reader.result);
          reader.onerror = () => reject(reader.error);
          reader.readAsDataURL(blob);
        });
        const r = await api('/api/ai/transcribe', {
          method: 'POST',
          body: JSON.stringify({ audioBase64, mimeType: blob.type, filename: 'copilot.webm', language: 'zh' }),
        });
        if (!r.ok) throw Error(r.error || r.msg || '转写失败');
        return r.text;
      }
      function listen() {
        home.title = '再次点击结束录音';
        home.setAttribute('aria-pressed', 'true');
        desk.dataset.voice = 'listening';
        if (typeof window.syncOrbState === 'function') window.syncOrbState();
        updateSend();
        const clock = document.getElementById('voiceTime');
        clock.hidden = false;
        const started = Date.now();
        const tick = () => { clock.textContent = fmtClock((Date.now() - started) / 1000); };
        tick();
        recordingClock = setInterval(tick, 1000);
        input.placeholder = '正在聆听 · 再点麦克风结束';
      }
      function levels() {
        if (!meter || desk.dataset.voice !== 'listening') return;
        meter.getByteTimeDomainData(samples);
        const peak = samples.reduce((max, v) => Math.max(max, Math.abs(v - 128)), 0);
        desk.style.setProperty('--voice-scale', String(1 + peak / 720));
        desk.style.setProperty('--voice-height', String(.35 + peak / 90));
        requestAnimationFrame(levels);
      }
      async function voice() {
        if (busy) {
          if (recorder?.state === 'recording') recorder.stop();
          else if (speech) speech.stop();
          return;
        }
        busy = true;
        const draft = input.value;
        input.readOnly = true;
        function accept(text) {
          input.value = draft + text;
          input.scrollLeft = input.scrollWidth;
        }
        if (hasMediaRec) {
          try {
            stream = await navigator.mediaDevices.getUserMedia({ audio: true });
            const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus') ? 'audio/webm;codecs=opus' : 'audio/webm';
            recorder = new MediaRecorder(stream, { mimeType });
            const chunks = [];
            let preview;
            recorder.ondataavailable = ev => {
              if (!ev.data.size) return;
              chunks.push(ev.data);
              if (recorder.state === 'recording' && !preview && chunks.length <= 10) {
                preview = transcribe(new Blob(chunks, { type: mimeType })).then(text => {
                  if (text && recorder.state === 'recording') accept(text);
                }, err => { home.title = '预览失败，结束后重试 · ' + err.message; })
                  .finally(() => { preview = null; });
              }
            };
            recorder.onstop = async () => {
              stream.getTracks().forEach(track => track.stop());
              clearInterval(recordingClock);
              desk.dataset.voice = 'thinking';
              if (typeof window.syncOrbState === 'function') window.syncOrbState();
              home.title = input.placeholder = '正在转写…';
              try {
                await preview;
                const text = await transcribe(new Blob(chunks, { type: mimeType }));
                if (!text) throw Error('未识别到语音');
                accept(text);
                reset();
              } catch (err) { fail(err.message); }
            };
            if (window.AudioContext && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
              audio = new window.AudioContext();
              meter = audio.createAnalyser();
              meter.fftSize = 256;
              samples = new Uint8Array(meter.fftSize);
              audio.createMediaStreamSource(stream).connect(meter);
            }
            recorder.start(4000);
            listen();
            levels();
            return;
          } catch (err) {
            if (!SR) return fail(err.message);
            console.warn('[host3] MediaRecorder:', err);
            reset();
            busy = true;
          }
        }
        try {
          speech = new SR();
          speech.lang = 'zh-CN';
          speech.interimResults = true;
          speech.onresult = e => accept(e.results[0][0].transcript);
          speech.onerror = e => { orbError(); showToast('语音识别失败 · ' + e.error); };
          speech.onend = reset;
          speech.start();
          listen();
        } catch (err) { fail(err.message); }
      }
      let acknowledged = false;
      home.onclick = () => {
        if (busy || acknowledged) return voice();
        panel('语音输入', [hasMediaRec ? '录音将发往已配置的语音服务。前 40 秒分段预览，结束后完整转写。' : '将使用浏览器语音服务，可能联网。', '再次点击麦克风结束。文字会添加到草稿，确认后再发送。'], {
          开始录音: () => { acknowledged = true; voice(); },
        });
      };
    })();

    // Growth Card PNG
    function drawGrowthCard() {
      const canvas = document.getElementById('cardCanvas');
      const ctx = canvas.getContext('2d');
      const W = canvas.width, H = canvas.height;
      const p = STATE.profile || {};
      const ins = STATE.insights || {};
      const titleName = (STATE.hostTitle && STATE.hostTitle.name) || '初醒宿主';
      const quote = document.getElementById('cardQuote').value.trim() || '正事有进展，娱乐有边界。';

      ctx.fillStyle = '#F6F5F0'; ctx.fillRect(0, 0, W, H);
      ctx.strokeStyle = '#18181B'; ctx.lineWidth = 3; ctx.strokeRect(24, 24, W - 48, H - 48);
      ctx.fillStyle = '#18181B'; ctx.fillRect(44, 44, W - 88, 128);
      ctx.strokeStyle = '#F6F5F0'; ctx.lineWidth = 4;
      ctx.beginPath(); ctx.arc(96, 108, 22, -0.7, 4.1); ctx.stroke();
      ctx.fillStyle = '#D9B36C'; ctx.beginPath(); ctx.arc(112, 92, 4.5, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#F6F5F0'; ctx.font = '600 24px "Microsoft YaHei", sans-serif';
      ctx.fillText('STUDYGUARD 4.0', 138, 100);
      ctx.fillStyle = '#D4D4D8'; ctx.font = '14px "Microsoft YaHei", sans-serif';
      ctx.fillText(`个人成长系统战报 · ${new Date().toLocaleDateString('zh-CN')}`, 138, 130);

      ctx.fillStyle = '#18181B'; ctx.font = '600 28px "Microsoft YaHei", sans-serif';
      ctx.fillText(`${p.hostName || '宿主'} · Lv.${STATE.hostLevel || 1} ${titleName}`, 48, 220);
      ctx.fillStyle = '#52525B'; ctx.font = '15px "Microsoft YaHei", sans-serif';
      ctx.fillText(`连续推进 ${ins.streak || 0} 天 · 近 7 日成果密度 ${ins.activeDays7 || 0} / 7 天`, 48, 250);

      ctx.fillStyle = '#FFFFFF'; ctx.fillRect(48, 276, W - 96, 120);
      ctx.strokeStyle = 'rgba(24,24,27,0.18)'; ctx.lineWidth = 1.5; ctx.strokeRect(48, 276, W - 96, 120);
      ctx.fillStyle = '#76767F'; ctx.font = '13px "Microsoft YaHei", sans-serif';
      ctx.fillText('今日真实进展', 68, 306);
      ctx.fillStyle = '#18181B'; ctx.font = '600 20px "Microsoft YaHei", sans-serif';
      const l1 = quote.slice(0, 22), l2 = quote.slice(22, 44);
      ctx.fillText(`「${l1}${l2 ? '' : '」'}`, 68, 344);
      if (l2) ctx.fillText(`${l2}」`, 84, 376);

      ctx.fillStyle = '#18181B'; ctx.font = '600 16px "Microsoft YaHei", sans-serif';
      ctx.fillText('成长属性面板', 48, 440);
      (p.attributes || []).slice(0, 4).forEach((a, idx) => {
        const y = 466 + idx * 54;
        ctx.fillStyle = '#18181B'; ctx.font = '15px "Microsoft YaHei", sans-serif';
        ctx.fillText(`${a.name} · Lv.${a.level}`, 48, y + 16);
        ctx.fillStyle = '#76767F'; ctx.font = '13px monospace';
        ctx.fillText(`${a.pct || 0}%`, W - 92, y + 16);
        ctx.fillStyle = 'rgba(24,24,27,0.1)'; ctx.fillRect(48, y + 26, W - 96, 8);
        ctx.fillStyle = '#18181B'; ctx.fillRect(48, y + 26, Math.max(8, ((W - 96) * (a.pct || 0)) / 100), 8);
      });

      ctx.strokeStyle = 'rgba(24,24,27,0.14)'; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(48, H - 108); ctx.lineTo(W - 48, H - 108); ctx.stroke();
      ctx.fillStyle = '#18181B'; ctx.font = '600 16px "Microsoft YaHei", sans-serif';
      ctx.fillText('正事有进展，娱乐有边界', 48, H - 74);
      ctx.fillStyle = '#76767F'; ctx.font = '13.5px "Microsoft YaHei", sans-serif';
      ctx.fillText('明天一起把下一节推进完？ · StudyGuard 4.0', 48, H - 48);
    }
    window.openShareCard = () => {
      const latest = (STATE && STATE.recentArtifacts && STATE.recentArtifacts[0]) || null;
      document.getElementById('cardQuote').value = (latest && latest.note) || '今天推进了核心主线，今晚按约定放心休息。';
      document.getElementById('shareCardDlg').showModal();
      drawGrowthCard();
    };
    document.getElementById('cardQuote').oninput = () => drawGrowthCard();
    document.getElementById('cardDownloadBtn').onclick = () => {
      drawGrowthCard();
      const a = document.createElement('a');
      a.download = `studyguard-card-${new Date().toISOString().slice(0, 10)}.png`;
      a.href = document.getElementById('cardCanvas').toDataURL('image/png');
      a.click();
    };

    window.triggerEncounter = async () => {
      const r = await api('/api/growth/encounter', { method: 'POST', body: '{}' });
      if (r && r.ok && r.event) {
        if (r.alreadyTriggered) {
          showToast('今日限定奇遇已激活，请在事件列表中查看');
        } else {
          showCeremony('DAILY ENCOUNTER', r.event.title, `${r.event.desc}（+${r.event.rewardExp} EXP / +${r.event.rewardMin} 分）`);
        }
        await refresh();
      }
    };
    document.getElementById('encounterBtn').onclick = () => window.triggerEncounter();

    window.openTrialDlg = () => {
      const attrs = (STATE && STATE.profile && STATE.profile.attributes) || [];
      document.getElementById('trAttr').innerHTML = attrs.map((a) => `<option value="${esc(a.id)}">${esc(a.name)}</option>`).join('');
      document.getElementById('trTitle').value = '';
      document.getElementById('trSteps').value = '';
      document.getElementById('trialDlg').showModal();
    };
    document.getElementById('newTrialBtn').onclick = () => window.openTrialDlg();
    document.getElementById('trSave').onclick = async () => {
      const title = document.getElementById('trTitle').value.trim();
      if (!title) return;
      const steps = document.getElementById('trSteps').value.split('\n').map((s) => s.trim()).filter(Boolean);
      const r = await api('/api/growth/trials', {
        method: 'POST',
        body: JSON.stringify({ title, attrId: document.getElementById('trAttr').value, steps }),
      });
      document.getElementById('trialDlg').close();
      if (r && r.ok) showCeremony('TRIAL ESTABLISHED', `试炼立誓：${title}`, '逐一攻克节点，通关将永久铭刻宿主编年史');
      await refresh();
    };
    window.clearTrialStep = async (trialId, stepId) => {
      const r = await api('/api/growth/trials/step', { method: 'POST', body: JSON.stringify({ trialId, stepId }) });
      if (r && r.ok) {
        if (r.cleared) {
          showCeremony('TRIAL CLEARED', `试炼通关：${r.trial.title}`, `获得 +${r.rewardExp} EXP · +${r.rewardMin} 分钟预算，已铭刻编年史`);
        } else {
          showToast(`节点已攻克：+${r.rewardExp} EXP`);
        }
        await refresh();
      }
    };
    window.startReentryQuest = async () => {
      const result = await api('/api/growth/reentry', { method: 'POST', body: '{}' });
      if (!result || !result.ok) return showToast((result && result.error) || '复归任务未创建');
      await refresh();
      showToast('已创建 10 分钟复归小步；不用补赶缺席的天数');
    };
    window.removeTrial = async (trialId) => {
      if (!(await sysConfirm('确认移除这条阶段试炼吗？', '移除试炼'))) return;
      await api('/api/growth/trials/delete', { method: 'POST', body: JSON.stringify({ trialId }) });
      await refresh();
    };

    window.hitProtocol = async (id) => {
      const r = await api('/api/growth/protocols/hit', { method: 'POST', body: JSON.stringify({ id }) });
      if (r && r.ok && !r.alreadyHitToday) {
        playSystemChime();
        showSealStampOverlay('契成', true);
        showToast(`契约已践行（累计 ${r.protocol.hits} 次）· +${r.rewardExp} 专注力 EXP`);
      }
      await refresh();
    };
    window.removeProtocol = async (id) => {
      await api('/api/growth/protocols/delete', { method: 'POST', body: JSON.stringify({ id }) });
      await refresh();
    };
    document.getElementById('newProtoBtn').onclick = async () => {
      const ifTrigger = await sysPrompt('触发条件（如果……）：', '学完一节想摸鱼刷短视频', '新建 If-Then 契约 · 第 1 步');
      if (!ifTrigger || !ifTrigger.trim()) return;
      const thenAction = await sysPrompt('立刻执行的微动作（就……）：', '先站起来喝口水再看一眼主线进度', '新建 If-Then 契约 · 第 2 步');
      if (!thenAction || !thenAction.trim()) return;
      await api('/api/growth/protocols', {
        method: 'POST',
        body: JSON.stringify({ ifTrigger: ifTrigger.trim(), thenAction: thenAction.trim(), attrId: 'focus' }),
      });
      await refresh();
    };

    // 神经重置舱（斯坦福生理叹息 6 轮：2s 深吸 -> 1s 补吸 -> 6s 慢呼）
    let breathTimer = null;
    function stopBreathingLoop() {
      if (breathTimer) { clearTimeout(breathTimer); breathTimer = null; }
      const orb = document.getElementById('breathOrb');
      const stage = document.getElementById('breathStage');
      if (stage) stage.classList.remove('phase-inhale', 'phase-topup', 'phase-exhale');
      if (orb) { orb.style.transform = 'scale(1)'; orb.textContent = '准备'; }
    }
    window.openBreathingReset = () => {
      stopBreathingLoop();
      document.getElementById('breathPhase').textContent = '点击下方开始 6 轮生理叹息';
      document.getElementById('breathSub').textContent = '完成后自动清除注意力残留并奖励 +15 精力 EXP';
      const sb = document.getElementById('breathStartBtn');
      sb.disabled = false; sb.textContent = '开始重置（54 秒）';
      document.getElementById('breathDlg').showModal();
    };
    document.getElementById('breathCloseBtn').onclick = () => {
      stopBreathingLoop();
      document.getElementById('breathDlg').close();
    };
    document.getElementById('breathDlg').addEventListener('close', stopBreathingLoop);
    document.getElementById('breathStartBtn').onclick = () => {
      stopBreathingLoop();
      const sb = document.getElementById('breathStartBtn');
      const orb = document.getElementById('breathOrb');
      const ph = document.getElementById('breathPhase');
      const sub = document.getElementById('breathSub');
      sb.disabled = true; sb.textContent = '重置进行中…';
      let cycle = 1;
      const totalCycles = 6;
      function runCycle() {
        const stage = document.getElementById('breathStage');
        if (cycle > totalCycles) {
          if (stage) stage.classList.remove('phase-inhale', 'phase-topup', 'phase-exhale');
          orb.style.transform = 'scale(1)';
          orb.textContent = '完成';
          ph.textContent = '神经重置完成 · 专注上下文已清空';
          playSystemChime();
          api('/api/growth/reset/complete', { method: 'POST', body: JSON.stringify({ method: 'physiological_sigh', durationSec: 54 }) })
            .then((r) => {
              sub.textContent = (r && r.rewardExp > 0) ? `已入账 +${r.rewardExp} 精力 EXP，注意力残留已清除` : '注意力残留已清除（今日 EXP 已领过）';
              sb.disabled = false; sb.textContent = '再来一轮';
              refresh();
            });
          return;
        }
        sub.textContent = `第 ${cycle} / ${totalCycles} 轮`;
        ph.textContent = '鼻子深吸气…';
        if (stage) { stage.classList.remove('phase-topup', 'phase-exhale'); stage.classList.add('phase-inhale'); }
        orb.style.transition = 'transform 2s ease-out';
        orb.style.transform = 'scale(1.36)';
        orb.textContent = '吸气';
        breathTimer = setTimeout(() => {
          ph.textContent = '再补吸一小口至肺满…';
          if (stage) { stage.classList.remove('phase-inhale'); stage.classList.add('phase-topup'); }
          orb.style.transition = 'transform 0.9s ease-out';
          orb.style.transform = 'scale(1.52)';
          orb.textContent = '补吸';
          breathTimer = setTimeout(() => {
            ph.textContent = '嘴部极其缓慢地长呼气…';
            if (stage) { stage.classList.remove('phase-topup'); stage.classList.add('phase-exhale'); }
            orb.style.transition = 'transform 5.8s ease-in-out';
            orb.style.transform = 'scale(0.9)';
            orb.textContent = '长呼';
            breathTimer = setTimeout(() => {
              cycle++;
              runCycle();
            }, 6000);
          }, 1000);
        }, 2000);
      }
      runCycle();
    };

    window.openWeeklyReview = async () => {
      const dlg = document.getElementById('weeklyDlg');
      const body = document.getElementById('weeklyBody');
      const adoptBtn = document.getElementById('weeklyAdoptBtn');
      body.innerHTML = '<div class="muted">系统正在综合近 7 日遥测推演…</div>';
      adoptBtn.style.display = 'none';
      dlg.showModal();
      const r = await api('/api/growth/weekly/review', { method: 'POST', body: '{}' });
      if (!r || !r.ok) {
        body.innerHTML = '<div class="muted">诊断暂时不可用，请稍后再试。</div>';
        return;
      }
      body.innerHTML = `
        <div style="padding:10px 12px; border-radius:8px; background:var(--surface-2); border:1px solid var(--line);">
          <div style="font-size:11.5px; color:var(--ok); font-weight:600; margin-bottom:3px;">✦ 亮点突破</div>
          <div style="font-size:13px;">${esc(r.highlight)}</div>
        </div>
        <div style="padding:10px 12px; border-radius:8px; background:var(--surface-2); border:1px solid var(--line);">
          <div style="font-size:11.5px; color:#b88a3e; font-weight:600; margin-bottom:3px;">◈ 结构短板</div>
          <div style="font-size:13px;">${esc(r.bottleneck)}</div>
        </div>
        <div style="padding:10px 12px; border-radius:8px; background:var(--ink); color:#f6f5f0;">
          <div style="font-size:11.5px; color:#d9b36c; font-weight:600; margin-bottom:3px;">⚡ 下周唯一高杠杆动作</div>
          <div style="font-size:13px;">${esc(r.nextLeverage)}</div>
        </div>
      `;
      if (r.suggestedQuest && r.suggestedQuest.title) {
        adoptBtn.style.display = 'inline-flex';
        adoptBtn.disabled = false;
        adoptBtn.textContent = '采纳杠杆为主线';
        adoptBtn.onclick = async () => {
          adoptBtn.disabled = true;
          await api('/api/growth/quests', {
            method: 'POST',
            body: JSON.stringify({
              kind: 'main',
              title: r.suggestedQuest.title,
              attrId: r.suggestedQuest.attrId || 'focus',
              estMin: r.suggestedQuest.estMin || 25,
              rewardMin: 15,
              rewardExp: 40,
              lastNote: '由系统战略周报诊断立项',
            }),
          });
          playSystemChime();
          adoptBtn.textContent = '已加入今日主线';
          await refresh();
        };
      }
    };

    function applyThemeDom(dark) {
      document.body.classList.toggle('dark-theme', dark);
      // Leave the native theme on system until the user explicitly chooses a mode.
      const mode = localStorage.getItem('sg3_theme') ? (dark ? 'dark' : 'light') : 'system';
      window.dispatchEvent(new CustomEvent('sg-theme', { detail: mode }));
      const dt = document.getElementById('deskThemeToggle');
      if (dt) {
        dt.setAttribute('aria-checked', String(dark));
        dt.setAttribute('aria-label', dark ? '切换至日间浅色模式' : '切换至深墨夜间模式');
        dt.dataset.dark = dark ? 'true' : 'false';
      }
    }
    window.toggleTheme = () => {
      const nextDark = !document.body.classList.contains('dark-theme');
      runViewTransition(() => {
        localStorage.setItem('sg3_theme', nextDark ? 'dark' : 'light');
        applyThemeDom(nextDark);
      });
      showToast(nextDark ? '已切换至深墨护眼夜间模式' : '已切换至晴空日间模式');
    };
    const deskThemeToggleBtn = document.getElementById('deskThemeToggle');
    if (deskThemeToggleBtn) deskThemeToggleBtn.onclick = () => window.toggleTheme();
    const savedTheme = localStorage.getItem('sg3_theme');
    const osDarkQuery = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
    applyThemeDom(savedTheme === 'dark' || (!savedTheme && Boolean(osDarkQuery?.matches)));
    if (osDarkQuery && typeof osDarkQuery.addEventListener === 'function') {
      osDarkQuery.addEventListener('change', (ev) => {
        if (!localStorage.getItem('sg3_theme')) {
          runViewTransition(() => applyThemeDom(ev.matches));
        }
      });
    }

    const pilotDialog = document.getElementById('pilotDialog');
    const pilotMain = document.getElementById('pilotMain');
    const pilotManual = document.getElementById('pilotManual');
    const pilotError = document.getElementById('pilotError');
    let pilotSaving = false;
    let pilotTimer;
    function pilotTime(timestamp) {
      return new Date(timestamp).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
    }
    function renderPilot() {
      const ap = STATE?.ok && STATE.autopilot;
      const ready = typeof ap?.enabled === 'boolean';
      const resumeAt = STATE?.profile?.rules?.autopilotResumeAt;
      const mode = !ready ? 'offline' : ap.enabled ? 'auto' : resumeAt ? 'paused' : 'manual';
      const paused = mode === 'paused';
      const label = { offline: '未同步', auto: '托管中', paused: '已暂停', manual: '手动模式' }[mode];
      const status = deskEl('Status');
      status.textContent = label;
      status.classList.toggle('on', mode === 'auto');
      status.classList.toggle('paused', paused);
      pilotDialog.dataset.mode = mode;
      document.getElementById('pilotState').textContent = label;
      document.getElementById('pilotHint').textContent = !ready ? '无法读取托管状态，请重试或查看系统诊断。'
        : paused ? pilotTime(resumeAt) + ' 自动恢复，也可以随时提前恢复。'
        : ap.enabled ? '自动匹配主线，满一轮后自动结算。' : '由你手动发起专注，托管不会自行开启。';
      const meter = document.getElementById('pilotMeter');
      meter.hidden = !ready || mode === 'manual';
      if (!meter.hidden) {
        document.getElementById('pilotPercent').textContent = ap.progressPct + '%';
        document.getElementById('pilotProgress').value = ap.progressPct;
        document.getElementById('pilotBlock').textContent = '每轮 ' + ap.blockMin + ' 分钟';
        document.getElementById('pilotRemaining').textContent = '本轮还需 ' + ap.remainingMin + ' 分钟';
      }
      const note = document.getElementById('pilotNote');
      note.textContent = !ready ? '' : mode === 'manual' ? '开启自动托管后，会根据有效学习时长结算经验和娱乐额度。'
        : (runningSession ? '当前专注单独结算。' : '') +
          '暂停只影响自动托管，专注和计费照常。暂停期间的有效学习会在恢复后参与结算。';
      pilotMain.textContent = { auto: '暂停托管 30 分钟', paused: '立即恢复托管', manual: '开启自动托管', offline: '重新同步' }[mode];
      pilotManual.hidden = !ready || mode === 'manual';
      pilotMain.disabled = pilotManual.disabled = pilotSaving;
      clearTimeout(pilotTimer);
      if (paused && resumeAt > Date.now()) {
        pilotTimer = setTimeout(syncPilot, resumeAt - Date.now() + 150);
      }
    }
    function reportPilotError(error) {
      pilotError.textContent = '无法确认托管状态，请重新打开面板同步。' + error.message;
      pilotError.hidden = false;
      if (!pilotDialog.open) showToast(pilotError.textContent);
    }
    async function syncPilot() {
      try {
        await refresh();
        if (!STATE?.ok || typeof STATE.autopilot?.enabled !== 'boolean') throw new Error('托管状态未同步');
        renderPilot();
        pilotError.hidden = true;
      } catch (error) {
        reportPilotError(error);
      }
    }
    async function changePilot(action) {
      if (pilotSaving) return;
      if (!['pause', 'manual', 'enable'].includes(action)) throw new RangeError('未知托管操作');
      const pause = action === 'pause';
      const enabled = action === 'enable';
      const patch = pause ? { pauseAutopilotMin: 30 } : { rules: { autopilot: enabled } };
      pilotSaving = true;
      pilotError.hidden = true;
      pilotMain.disabled = pilotManual.disabled = true;
      try {
        const result = await api('/api/growth/profile', { method: 'POST', body: JSON.stringify(patch) });
        const rules = result.profile?.rules;
        if (!result.ok || rules?.autopilot !== enabled ||
            (pause ? !Number.isSafeInteger(rules.autopilotResumeAt) : Object.hasOwn(rules, 'autopilotResumeAt'))) {
          throw new Error(result.msg || result.error || '服务未返回预期的托管设置');
        }
        await syncPilot();
        if (!pilotError.hidden) return;
        if (STATE.autopilot.enabled !== enabled || STATE.profile.rules.autopilotResumeAt !== rules.autopilotResumeAt) {
          throw new Error('托管状态已发生变化');
        }
        if (!pilotDialog.open) showToast(pause ? '已暂停托管 30 分钟' : enabled ? '已开启自动托管' : '已切换手动模式');
      } catch (error) {
        reportPilotError(error);
      } finally {
        pilotSaving = false;
        renderPilot();
      }
    }
    deskEl('Status').onclick = () => {
      pilotError.hidden = true;
      renderPilot();
      pilotDialog.showModal();
      void syncPilot();
    };
    pilotMain.onclick = () => {
      const mode = pilotDialog.dataset.mode;
      if (mode === 'offline') return syncPilot();
      return changePilot(mode === 'auto' ? 'pause' : 'enable');
    };
    pilotManual.onclick = () => changePilot('manual');
    document.getElementById('pilotHealth').onclick = () => {
      pilotDialog.close();
      return window.openHealthModal();
    };

    document.getElementById('synthChronicleBtn').onclick = async () => {
      const btn = document.getElementById('synthChronicleBtn');
      btn.disabled = true;
      btn.textContent = '史官执笔中…';
      try {
        const r = await api('/api/growth/chronicle/synthesize', { method: 'POST', body: '{}' });
        if (r && r.ok) {
          playSystemChime();
          showToast('史官已将今日修行纪要铭刻至编年史');
          await refresh();
        }
      } finally {
        btn.disabled = false;
        btn.textContent = '史官撰写今日纪要';
      }
    };

    window.runSelfCheck = async () => {
      const r = await api('/api/growth/selfcheck');
      if (r && r.ok && r.checks) {
        const c = r.checks;
        showToast(`自检通过｜账本代次 #${c.ledger.epoch} · 成果 ${c.growth.artifacts} 条 · AI ${c.aiBrain.model} · 已备份 ${c.backup.copied} 份核心文件`);
      }
    };

    window.openLocalVault = async () => {
      const r = await api('/api/growth/vault/open', { method: 'POST', body: '{}' });
      if (!r?.ok) return showToast(r?.error || '无法打开本地年鉴库');
      showToast(`已同步最新年鉴并打开目录：${r.filename}`);
    };

    const graph = document.getElementById('kgWrap');
    function highlightEdges(e) {
      const active = e.target.closest('[data-node]')?.dataset.node;
      const svg = graph.querySelector('.kg-svg');
      if (svg) svg.classList.toggle('has-focus', Boolean(active));
      const linked = new Set(active ? [active] : []);
      for (const edge of graph.querySelectorAll('.sg-kg-edge')) {
        const hit = Boolean(active && (edge.dataset.source === active || edge.dataset.target === active));
        edge.classList.toggle('related', hit);
        if (hit) {
          linked.add(edge.dataset.source);
          linked.add(edge.dataset.target);
        }
      }
      for (const node of graph.querySelectorAll('.sg-kg-node')) {
        node.classList.toggle('active-node', Boolean(active && node.dataset.node === active));
        node.classList.toggle('related-node', Boolean(active && linked.has(node.dataset.node)));
      }
    }
    graph.onpointerover = graph.onfocusin = highlightEdges;
    graph.onpointerleave = () => highlightEdges({target:graph});
    graph.onfocusout = graph.onpointerleave;
    graph.onkeydown = e => {
      if (e.target.dataset.node && ['Enter',' '].includes(e.key)) {
        e.preventDefault();
        window.filterKbByConcept(e.target.dataset.a0);
      }
    };
    window.filterKbByConcept = (concept) => {
      const inp = document.getElementById('kbQuery');
      if (inp) {
        inp.value = concept || '';
        document.querySelector('.knowledge-map').open = false;
        inp.focus();
        loadKbList();
      }
    };

    // 可选系统语音播报（Web Speech Synthesis API，默认关闭，开启后在突破/高优先级脉冲时轻声播报）
    window.speakSystem = (text) => {
      if (localStorage.getItem('sg3_tts') !== '1') return;
      if (typeof window.speechSynthesis === 'undefined' || !text) return;
      try {
        window.speechSynthesis.cancel();
        const u = new SpeechSynthesisUtterance(String(text).replace(/[✦⚡🛡]/g, '').slice(0, 80));
        u.lang = 'zh-CN';
        u.rate = 1.04;
        u.volume = 0.85;
        window.speechSynthesis.speak(u);
      } catch (err) { console.warn('[host3]', err); }
    };
    window.toggleSystemTts = () => {
      const next = localStorage.getItem('sg3_tts') === '1' ? '0' : '1';
      localStorage.setItem('sg3_tts', next);
      showToast(next === '1' ? '系统语音播报已开启（Web Speech TTS）' : '系统语音播报已关闭');
      if (next === '1') window.speakSystem('系统语音播报已就绪。');
    };

    // 实时系统脉冲 SSE 订阅（带指数退避自愈重连与切回窗口即时刷新，永不断联）
    (function connectSystemPulse() {
      if (typeof EventSource === 'undefined') return;
      let es = null;
      let retryMs = 2000;
      let retryTimer = null;

      function openStream() {
        if (es) { try { es.close(); } catch (err) { console.warn('[host3]', err); } es = null; }
        try {
          if (typeof Notification !== 'undefined' && Notification.permission === 'default') {
            Notification.requestPermission().catch(() => {});
          }
          es = new EventSource('/api/growth/stream');
          es.onopen = () => {
            const wasOffline = document.getElementById('connPill')?.classList.contains('on');
            document.getElementById('connPill')?.classList.remove('on');
            retryMs = 2000;
            if (wasOffline) {
              showToast('✦ 守护连接已恢复');
              refresh();
            }
          };
          es.addEventListener('pulse', (ev) => {
            retryMs = 2000;
            try {
              const d = JSON.parse(ev.data || '{}');
              window.dispatchEvent(new CustomEvent('sg:pulse', { detail: d }));
              if (d && d.kind === 'camera_disabled') {
                window.dispatchEvent(new CustomEvent('sg:camera-force-stop'));
                return;
              }
              if (d && d.message) {
                if (d.meta && (d.meta.fromExt || d.meta.priority === 'high')) {
                  playSystemChime();
                  window.speakSystem(d.message);
                }
                if (d.kind) showProactiveToast(d);
                else showToast(`✦ ${d.message}`);
                if (document.hidden && d.meta && d.meta.priority === 'high' && typeof Notification !== 'undefined' && Notification.permission === 'granted') {
                  new Notification('StudyGuard 系统提示', { body: d.message });
                }
              }
              if (!document.hidden) {
                refresh();
              }
            } catch (err) { console.warn('[host3]', err); }
          });
          es.onerror = () => {
            document.getElementById('connPill')?.classList.add('on');
            if (es) { try { es.close(); } catch (err) { console.warn('[host3]', err); } es = null; }
            clearTimeout(retryTimer);
            retryTimer = setTimeout(openStream, retryMs);
            retryMs = Math.min(30000, Math.round(retryMs * 1.8));
          };
        } catch (err) { console.warn('[host3]', err); }
      }

      document.addEventListener('visibilitychange', () => {
        if (!document.hidden) {
          refresh();
          if (!es || es.readyState === 2) {
            retryMs = 2000;
            openStream();
          }
        }
      });
      window.addEventListener('pagehide', () => {
        clearTimeout(retryTimer);
        if (es) { try { es.close(); } catch (err) { console.warn('[host3]', err); } es = null; }
      }, { once: true });
      openStream();
    })();

    // 纯本地零上传摄像头视觉感知引擎（160×120 离屏采样，绝不存图或上传网络）
    (function initLocalCameraVision() {
      const deskVisionBtn = document.getElementById('deskVision');
      if (!deskVisionBtn) return;
      let visionStatusText = '◉ 视觉感知：关';
      function syncDeskVision(mode, label) {
        visionStatusText = label;
        deskVisionBtn.dataset.vision = mode;
        deskVisionBtn.setAttribute('aria-pressed', String(mode !== 'off'));
        deskVisionBtn.setAttribute('aria-label', label);
      }
      let stream = null;
      let video = null;
      let canvas = null;
      let ctx = null;
      let timer = null;
      let firstSampleTimer = null;
      let bootTimer = null;
      let wantCam = false;
      let starting = false;
      let prevFrame = null;
      let lastPresentAt = Date.now();
      let faceDet = null;
      try {
        if (typeof FaceDetector !== 'undefined') faceDet = new FaceDetector({ fastMode: true, maxDetectedFaces: 1 });
      } catch (err) { console.warn('[host3]', err); }

      async function sampleFrame() {
        if (!video || !ctx || video.readyState < 2) return;
        ctx.drawImage(video, 0, 0, 160, 120);
        const img = ctx.getImageData(0, 0, 160, 120).data;

        let lumaSum = 0;
        let diffSum = 0;
        let centerCount = 0;
        let darkSkinOrFg = 0;
        const curGray = new Uint8Array(160 * 120);
        for (let y = 0; y < 120; y++) {
          for (let x = 0; x < 160; x++) {
            const idx = (y * 160 + x) * 4;
            const g = Math.round(img[idx] * 0.299 + img[idx + 1] * 0.587 + img[idx + 2] * 0.114);
            curGray[y * 160 + x] = g;
            lumaSum += g;
            if (x >= 35 && x <= 125 && y >= 15 && y <= 110) {
              centerCount++;
              if (prevFrame) diffSum += Math.abs(g - prevFrame[y * 160 + x]);
              const r = img[idx], gr = img[idx + 1], b = img[idx + 2];
              if (r > 70 && gr > 40 && b > 25 && r > gr && r > b && (r - Math.min(gr, b)) > 15) {
                darkSkinOrFg++;
              }
            }
          }
        }
        const ambientLuma = Math.round(lumaSum / (160 * 120));
        const avgDiff = prevFrame && centerCount ? diffSum / centerCount : 0;
        const fgRatio = centerCount ? darkSkinOrFg / centerCount : 0;
        prevFrame = curGray;

        let present = avgDiff > 3.2 || fgRatio > 0.06;
        let postureHint = ambientLuma < 28 ? 'dark_room' : 'normal';
        if (faceDet) {
          try {
            const faces = await faceDet.detect(canvas);
            if (faces && faces.length > 0) {
              present = true;
              const box = faces[0].boundingBox;
              if (box && box.width / 160 > 0.44) postureHint = 'too_close';
            } else if (avgDiff < 2.2) {
              present = false;
            }
          } catch (err) { console.warn('[host3]', err); }
        }

        const now = Date.now();
        if (present) lastPresentAt = now;
        const awaySec = present ? 0 : Math.max(0, Math.round((now - lastPresentAt) / 1000));

        syncDeskVision(
          present ? 'on' : 'away',
          present
            ? `视觉感知：在座 · 光照 ${ambientLuma}`
            : `视觉感知：离座 ${awaySec >= 60 ? Math.floor(awaySec / 60) + '分' : awaySec + '秒'}`
        );

        try {
          await api('/api/camera/pulse', {
            method: 'POST',
            body: JSON.stringify({ enabled: true, present, awaySec, ambientLuma, postureHint }),
          });
        } catch (err) { console.warn('[host3]', err); }
      }

      async function stopCam(silent = false) {
        wantCam = false;
        starting = false;
        clearInterval(timer);
        clearTimeout(firstSampleTimer);
        clearTimeout(bootTimer);
        timer = null;
        firstSampleTimer = null;
        bootTimer = null;
        if (video) {
          try { video.pause(); } catch (err) { console.warn('[host3]', err); }
          try { video.srcObject = null; } catch (err) { console.warn('[host3]', err); }
          video = null;
        }
        if (stream) {
          stream.getTracks().forEach((t) => { try { t.stop(); } catch (err) { console.warn('[host3]', err); } });
          stream = null;
        }
        prevFrame = null;
        localStorage.setItem('sg3_cam_on', '0');
        syncDeskVision('off', '视觉感知：已关闭');
        if (!silent) {
          try {
            await api('/api/camera/pulse', { method: 'POST', body: JSON.stringify({ enabled: false }) });
          } catch (err) { console.warn('[host3]', err); }
        }
      }

      async function startCam() {
        if (starting || stream) return;
        if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
          showToast('当前环境不支持摄像头接口');
          return;
        }
        wantCam = true;
        starting = true;
        syncDeskVision('starting', '视觉感知：正在启动…');
        try {
          const acquired = await navigator.mediaDevices.getUserMedia({
            video: { width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 2, max: 5 } },
            audio: false,
          });
          if (!wantCam) {
            acquired.getTracks().forEach((t) => { try { t.stop(); } catch (err) { console.warn('[host3]', err); } });
            starting = false;
            return;
          }
          stream = acquired;
          video = document.createElement('video');
          video.srcObject = stream;
          video.muted = true;
          video.playsInline = true;
          await video.play();
          if (!wantCam) {
            await stopCam(true);
            return;
          }
          canvas = document.createElement('canvas');
          canvas.width = 160;
          canvas.height = 120;
          ctx = canvas.getContext('2d', { willReadFrequently: true });
          lastPresentAt = Date.now();
          starting = false;
          localStorage.setItem('sg3_cam_on', '1');
          syncDeskVision('on', '视觉感知：已开启（本地离线分析）');
          timer = setInterval(sampleFrame, 5000);
          firstSampleTimer = setTimeout(sampleFrame, 800);
          showToast('◉ 本地视觉感知已开启（纯离线内存分析，绝不存图或上传）');
        } catch (e) {
          starting = false;
          const reason = e && e.name === 'NotFoundError'
            ? '没有检测到摄像头，请检查设备连接后重试'
            : (e && e.name === 'NotAllowedError'
              ? '没有摄像头访问权限，请在系统设置中允许后重试'
              : (e && e.name === 'NotReadableError'
                ? '摄像头无法读取，可能正被其他应用占用'
                : '摄像头启动失败，请检查设备和系统权限'));
          showToast(`${reason}；视觉感知保持关闭`);
          await stopCam(true);
        }
      }

      deskVisionBtn.onclick = () => {
        const active = Boolean(stream || starting || wantCam);
        const body = panel('视觉感知', [visionStatusText, '本机分析在座状态、环境光与距离。只提交检测结果，不存储或上传画面。'], {
          [active ? '关闭感知' : '开启感知']: () => (active ? stopCam(false) : startCam()),
        });
        const permission = document.createElement('p');
        body.append(permission);
        permission.textContent = '摄像头权限 · 系统未提供查询';
        if (navigator.permissions) navigator.permissions.query({ name: 'camera' }).then(p => {
          permission.textContent = '摄像头权限 · ' + ({ granted: '已授权', denied: '已拒绝', prompt: '开启时询问' })[p.state];
        }, err => { permission.textContent = '权限查询失败 · ' + err.message; });
      };
      window.__captureVisionFrame = () => {
        if (!stream || !video || video.readyState < 2) return null;
        const vw = video.videoWidth || 320;
        const vh = video.videoHeight || 240;
        const scale = Math.min(1, 640 / Math.max(vw, vh));
        const snap = document.createElement('canvas');
        snap.width = Math.max(1, Math.round(vw * scale));
        snap.height = Math.max(1, Math.round(vh * scale));
        const snapCtx = snap.getContext('2d');
        snapCtx.drawImage(video, 0, 0, snap.width, snap.height);
        return snap.toDataURL('image/jpeg', 0.82);
      };
      syncDeskVision('off', '视觉感知：已关闭');
      window.addEventListener('sg:camera-force-stop', () => { stopCam(true); });
      window.addEventListener('storage', (ev) => {
        if (ev.key === 'sg3_cam_on' && ev.newValue === '0') stopCam(true);
      });
      window.addEventListener('pagehide', () => { stopCam(true); });
      window.addEventListener('beforeunload', () => { stopCam(true); });
      localStorage.setItem('sg3_cam_on', '0');
    })();

    // 严格 CSP（零 unsafe-inline）统一事件委托调度器
    (function setupActionDelegation() {
      function parseArgs(el) {
        const out = [];
        for (let i = 0; i < 8; i++) {
          if (el.hasAttribute(`data-self${i}`)) {
            out.push(el);
          } else if (el.hasAttribute(`data-n${i}`)) {
            out.push(Number(el.getAttribute(`data-n${i}`)));
          } else if (el.hasAttribute(`data-b${i}`)) {
            out.push(el.getAttribute(`data-b${i}`) === 'true');
          } else if (el.hasAttribute(`data-a${i}`)) {
            out.push(el.getAttribute(`data-a${i}`));
          } else {
            break;
          }
        }
        return out;
      }

      const builtins = {
        __hideSelf: (el) => { el.style.display = 'none'; },
        __openShop: () => {
          window.switchView('growth', 'shop');
        },
        __triggerClick: (_el, _ev, id) => { document.getElementById(id)?.click(); },
        __keyTriggerClick: (_el, ev, id) => {
          if (ev && (ev.key === 'Enter' || ev.key === ' ')) {
            ev.preventDefault();
            document.getElementById(id)?.click();
          }
        },
        __navigate: (_el, _ev, href) => { location.href = href; },
        __closeDialog: (_el, _ev, id) => { document.getElementById(id)?.close(); },
      };

      function dispatch(evType, ev) {
        const attr = `data-${evType}`;
        const target = ev.target && typeof ev.target.closest === 'function' ? ev.target.closest(`[${attr}]`) : null;
        if (!target) return;
        const action = target.getAttribute(attr);
        if (!action) return;
        const args = parseArgs(target);
        if (builtins[action]) {
          builtins[action](target, ev, ...args);
          return;
        }
        const fn = window[action];
        if (typeof fn === 'function') {
          fn.apply(target, args);
        }
      }

      for (const evType of ['click', 'change', 'input', 'keydown']) {
        document.addEventListener(evType, (ev) => dispatch(evType, ev));
      }
    })();

    // 全站 <dialog> 点击遮罩层自动关闭（派发可取消的 cancel 事件，保留未保存提醒与弹窗回调清理）
    document.querySelectorAll('dialog').forEach((dlg) => {
      dlg.addEventListener('click', (ev) => {
        if (ev.target !== dlg) return;
        const rect = dlg.getBoundingClientRect();
        const inside = ev.clientX >= rect.left && ev.clientX <= rect.right && ev.clientY >= rect.top && ev.clientY <= rect.bottom;
        if (!inside && dlg.dispatchEvent(new Event('cancel', { cancelable: true }))) {
          dlg.close();
        }
      });
    });

    // 键盘高效导航：Alt+I 聚焦副脑、0/1/2/3 切换工作台视图、/ 知识库搜索、? 快捷键速查
    document.addEventListener('keydown', (ev) => {
      if (document.querySelector('dialog[open]') || ev.isComposing) return;
      if (ev.altKey && !ev.ctrlKey && !ev.metaKey && (ev.key === 'i' || ev.key === 'I')) {
        ev.preventDefault();
        showDeskChat();
        return;
      }
      if (ev.altKey || ev.ctrlKey || ev.metaKey) return;
      const tag = (ev.target && ev.target.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || (ev.target && ev.target.isContentEditable)) return;
      const fsrsGrid = document.querySelector('#recallActions .fsrs-grid');
      if (fsrsGrid && (ev.key === '1' || ev.key === '2' || ev.key === '3' || ev.key === '4')) {
        const targetBtn = fsrsGrid.querySelector(`.fsrs-btn.r${ev.key}`);
        if (targetBtn) {
          ev.preventDefault();
          targetBtn.click();
          return;
        }
      }
      if (ev.key === '0') window.deskHome();
      else if (ev.key === '1') window.switchView('today');
      else if (ev.key === '2') window.switchView('growth');
      else if (ev.key === '3') window.switchView('kb');
      else if (ev.key === '/') {
        ev.preventDefault();
        window.switchView('kb');
        setTimeout(() => document.getElementById('kbQuery')?.focus(), 40);
      } else if (ev.key === '?') {
        ev.preventDefault();
        document.getElementById('shortcutsDlg')?.showModal();
      }
    });

    // Living Order Stardust Canvas: 专注/心流越深，星尘越有序收敛成同心星轨；空闲时松散漂移
    (function initOrderStardust() {
      const canvas = document.getElementById('ambientCanvas');
      if (!canvas || !canvas.getContext) return;
      const ctx = canvas.getContext('2d');
      let W = 0, H = 0, dpr = 1;
      const mouse = { x: -9999, y: -9999 };
      const N = 30;
      const particles = Array.from({ length: N }, (_, i) => ({
        x: Math.random() * 1200,
        y: Math.random() * 800,
        vx: (Math.random() - 0.5) * 0.22,
        vy: (Math.random() - 0.5) * 0.22,
        r: 1 + (i % 3) * 0.55,
        angle: (Math.PI * 2 * i) / N,
        ring: 140 + (i % 3) * 75,
        speed: 0.0022 + (i % 4) * 0.0005,
      }));

      function resize() {
        dpr = Math.min(2, window.devicePixelRatio || 1);
        W = window.innerWidth;
        H = window.innerHeight;
        canvas.width = Math.round(W * dpr);
        canvas.height = Math.round(H * dpr);
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      }
      resize();
      window.addEventListener('resize', resize);
      window.addEventListener('pointermove', (ev) => { mouse.x = ev.clientX; mouse.y = ev.clientY; });
      window.addEventListener('pointerleave', () => { mouse.x = -9999; mouse.y = -9999; });

      let lastFrameMs = 0;
      let focusBlend = 0;
      function frame(nowMs) {
        // 节能限帧 ~30fps（每 32ms 一帧），肉眼平滑且 CPU/GPU 占用减半；切后台彻底零计算
        if (!document.hidden && nowMs - lastFrameMs >= 32) {
          lastFrameMs = nowMs;
          ctx.clearRect(0, 0, W, H);
          const dark = document.body.classList.contains('dark-theme');
          const focused = Boolean(runningSession);
          focusBlend += ((focused ? 1 : 0) - focusBlend) * 0.06;
          const cx = W * 0.54;
          const cy = H * 0.36;
          const dotColor = dark ? 'rgba(165, 192, 255, 0.32)' : 'rgba(84, 112, 228, 0.19)';
          const dotAccent = dark ? 'rgba(216, 180, 254, 0.36)' : 'rgba(156, 112, 238, 0.18)';
          const lineColor = dark ? 'rgba(148, 178, 255, 0.085)' : 'rgba(92, 120, 232, 0.055)';

          // 专注/心流态渐显极淡星轨同心参考环，与浑天心流仪呼应
          if (focusBlend > 0.02) {
            ctx.save();
            ctx.strokeStyle = dark
              ? `rgba(165, 192, 255, ${(0.11 * focusBlend).toFixed(3)})`
              : `rgba(84, 112, 228, ${(0.08 * focusBlend).toFixed(3)})`;
            ctx.setLineDash([3, 7]);
            ctx.lineWidth = 0.9;
            for (const rad of [140, 215, 290]) {
              ctx.beginPath();
              ctx.ellipse(cx, cy, rad, rad * 0.62, 0, 0, Math.PI * 2);
              ctx.stroke();
            }
            ctx.restore();
          }

          for (const p of particles) {
            if (focused) {
              p.angle += p.speed * 1.6;
              const tx = cx + Math.cos(p.angle) * p.ring;
              const ty = cy + Math.sin(p.angle) * (p.ring * 0.62);
              p.x += (tx - p.x) * 0.045;
              p.y += (ty - p.y) * 0.045;
            } else {
              p.x += p.vx * 1.6;
              p.y += p.vy * 1.6;
              if (p.x < 0) p.x = W;
              if (p.x > W) p.x = 0;
              if (p.y < 0) p.y = H;
              if (p.y > H) p.y = 0;
            }
            const dx = p.x - mouse.x;
            const dy = p.y - mouse.y;
            const dist2 = dx * dx + dy * dy;
            if (dist2 < 14000 && dist2 > 4) {
              const dist = Math.sqrt(dist2);
              const f = (1 - dist / 118) * 0.85;
              p.x += (dx / dist) * f;
              p.y += (dy / dist) * f;
            }
          }

          ctx.strokeStyle = lineColor;
          ctx.lineWidth = 0.8;
          for (let i = 0; i < N; i++) {
            for (let j = i + 1; j < N; j++) {
              const dx = particles[i].x - particles[j].x;
              const dy = particles[i].y - particles[j].y;
              if (dx * dx + dy * dy < 14400) {
                ctx.beginPath();
                ctx.moveTo(particles[i].x, particles[i].y);
                ctx.lineTo(particles[j].x, particles[j].y);
                ctx.stroke();
              }
            }
          }

          for (let i = 0; i < N; i++) {
            const p = particles[i];
            const twinkle = 0.72 + 0.28 * Math.sin(nowMs * 0.002 + i * 1.3);
            ctx.globalAlpha = twinkle;
            ctx.fillStyle = i % 3 === 0 ? dotAccent : dotColor;
            ctx.beginPath();
            ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
            ctx.fill();
          }
          ctx.globalAlpha = 1;
        }
        ambientFrame = requestAnimationFrame(frame);
      }
      let ambientFrame;
      function syncAmbient() {
        cancelAnimationFrame(ambientFrame);
        if (!motionPaused()) ambientFrame = requestAnimationFrame(frame);
        if (reduceMotion.matches) ctx.clearRect(0,0,W,H);
      }
      document.addEventListener('visibilitychange',syncAmbient);
      reduceMotion.addEventListener('change',syncAmbient);
      window.addEventListener('sg:overlays',syncAmbient);
      syncAmbient();
    })();

    refresh();
    void window.refreshCloudBadge();
    void window.refreshLocalAiBadge();
