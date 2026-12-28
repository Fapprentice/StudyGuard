// Aurora 交互物理引擎：玻璃卡片光晕微倾、3D VMAX 全息闪卡弹簧物理与有序星尘背景

function initAuroraFx() {
  const core = window.__sgCore;
  if (!core) return;
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

  // 1) Global delegated pointer-aware sheen & subtle 3D tilt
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

  // 2) 3D Full-Art VMAX Holo Reward Card Spring Physics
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

  // 3) Living Order Stardust Canvas (30fps cap, zero work when hidden)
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
      if (!document.hidden && nowMs - lastFrameMs >= 32) {
        lastFrameMs = nowMs;
        ctx.clearRect(0, 0, W, H);
        const dark = document.body.classList.contains('dark-theme');
        const focused = core.isFocusing();
        focusBlend += ((focused ? 1 : 0) - focusBlend) * 0.06;
        const cx = W * 0.54;
        const cy = H * 0.36;
        const dotColor = dark ? 'rgba(165, 192, 255, 0.32)' : 'rgba(84, 112, 228, 0.19)';
        const dotAccent = dark ? 'rgba(216, 180, 254, 0.36)' : 'rgba(156, 112, 238, 0.18)';
        const lineColor = dark ? 'rgba(148, 178, 255, 0.085)' : 'rgba(92, 120, 232, 0.055)';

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
      if (!core.motionPaused()) ambientFrame = requestAnimationFrame(frame);
      if (reduceMotion.matches) ctx.clearRect(0, 0, W, H);
    }
    document.addEventListener('visibilitychange', syncAmbient);
    reduceMotion.addEventListener('change', syncAmbient);
    window.addEventListener('sg:overlays', syncAmbient);
    syncAmbient();
  })();
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initAuroraFx, { once: true });
} else {
  initAuroraFx();
}
