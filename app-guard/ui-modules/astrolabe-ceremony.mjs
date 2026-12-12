const SVG_NS = 'http://www.w3.org/2000/svg';

export const ASTROLABE_PRESETS = Object.freeze({
  破壁: Object.freeze({ label: '破壁', subtitle: 'BREAKTHROUGH · ALIGNED', accent: 'gold' }),
  已证: Object.freeze({ label: '已证', subtitle: 'VERIFIED · CRYSTALLIZED', accent: 'gold' }),
  契成: Object.freeze({ label: '契成', subtitle: 'COVENANT · SEALED', accent: 'cinnabar' }),
});

export const ASTROLABE_CEREMONY_CONFIG = Object.freeze({
  totalDurationMs: 2100,
  lockAtMs: 580,
  fadeOutStartMs: 1620,
  stardustCount: 20,
  outerTicks: 72,
  easing: Object.freeze({
    align: 'cubic-bezier(0.16, 1, 0.3, 1)',
    settle: 'cubic-bezier(0.22, 1, 0.36, 1)',
    exit: 'cubic-bezier(0.4, 0, 0.2, 1)',
  }),
});

function svgEl(tag, attrs = {}) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    el.setAttribute(k, String(v));
  }
  return el;
}

function buildAstrolabeSvg(preset) {
  const cx = 180;
  const cy = 180;
  const svg = svgEl('svg', {
    viewBox: '0 0 360 360',
    class: `astrolabe-ceremony-svg accent-${preset.accent}`,
    'aria-hidden': 'true',
  });

  // 1) Outer Vernier Degree Ring (72 precision ticks + hairline perimeter)
  const outerRing = svgEl('g', { class: 'astro-ring astro-ring-outer' });
  outerRing.appendChild(svgEl('circle', {
    cx, cy, r: 152, fill: 'none', class: 'astro-stroke-faint', 'stroke-width': 0.8,
  }));
  outerRing.appendChild(svgEl('circle', {
    cx, cy, r: 142, fill: 'none', class: 'astro-stroke-mid', 'stroke-width': 1.1,
  }));

  for (let i = 0; i < ASTROLABE_CEREMONY_CONFIG.outerTicks; i++) {
    const deg = (i * 360) / ASTROLABE_CEREMONY_CONFIG.outerTicks;
    const rad = (deg * Math.PI) / 180;
    const isCardinal = i % 18 === 0;
    const isMajor = i % 6 === 0;
    const rInner = isCardinal ? 131 : (isMajor ? 136 : 139);
    const rOuter = isCardinal ? 156 : 144;
    outerRing.appendChild(svgEl('line', {
      x1: (cx + Math.cos(rad) * rInner).toFixed(2),
      y1: (cy + Math.sin(rad) * rInner).toFixed(2),
      x2: (cx + Math.cos(rad) * rOuter).toFixed(2),
      y2: (cy + Math.sin(rad) * rOuter).toFixed(2),
      class: isCardinal ? 'astro-tick-cardinal' : (isMajor ? 'astro-tick-major' : 'astro-tick-minor'),
    }));
  }
  svg.appendChild(outerRing);

  // 2) Middle Orbital Reticle Ring (segmented precision arc + opposing brass index nodes)
  const midRing = svgEl('g', { class: 'astro-ring astro-ring-mid' });
  midRing.appendChild(svgEl('circle', {
    cx, cy, r: 116, fill: 'none', class: 'astro-stroke-bright',
    'stroke-width': 1.35, 'stroke-dasharray': '54 14 10 14',
  }));
  midRing.appendChild(svgEl('circle', {
    cx, cy, r: 106, fill: 'none', class: 'astro-stroke-faint', 'stroke-width': 0.75,
  }));
  midRing.appendChild(svgEl('circle', { cx: cx + 116, cy, r: 2.8, class: 'astro-node-gold' }));
  midRing.appendChild(svgEl('circle', { cx: cx - 116, cy, r: 2.8, class: 'astro-node-gold' }));
  midRing.appendChild(svgEl('circle', { cx, cy: cy - 116, r: 2.2, class: 'astro-node-accent' }));
  midRing.appendChild(svgEl('circle', { cx, cy: cy + 116, r: 2.2, class: 'astro-node-accent' }));
  svg.appendChild(midRing);

  // 3) Inner Gimbal Ring + Sculpted Compass Star Needles
  const innerRing = svgEl('g', { class: 'astro-ring astro-ring-inner' });
  innerRing.appendChild(svgEl('circle', {
    cx, cy, r: 80, fill: 'none', class: 'astro-stroke-mid',
    'stroke-width': 1.0, 'stroke-dasharray': '24 10',
  }));
  // North & South precision diamond pointers
  innerRing.appendChild(svgEl('polygon', {
    points: `${cx},${cy - 92} ${cx + 4},${cy - 80} ${cx},${cy - 73} ${cx - 4},${cy - 80}`,
    class: 'astro-pointer-gold',
  }));
  innerRing.appendChild(svgEl('polygon', {
    points: `${cx},${cy + 92} ${cx + 4},${cy + 80} ${cx},${cy + 73} ${cx - 4},${cy + 80}`,
    class: 'astro-pointer-gold',
  }));
  // Subtle cardinal calibration hairlines
  innerRing.appendChild(svgEl('line', { x1: cx - 96, y1: cy, x2: cx - 74, y2: cy, class: 'astro-stroke-faint', 'stroke-width': 0.9 }));
  innerRing.appendChild(svgEl('line', { x1: cx + 74, y1: cy, x2: cx + 96, y2: cy, class: 'astro-stroke-faint', 'stroke-width': 0.9 }));
  svg.appendChild(innerRing);

  // 4) Single restrained lock-in pulse ring
  const pulseRing = svgEl('circle', {
    cx, cy, r: 116, fill: 'none', class: 'astro-pulse-ring', 'stroke-width': 1.4,
  });
  svg.appendChild(pulseRing);

  // 5) 20 ultra-fine order stardust specks released on alignment lock
  const dustGroup = svgEl('g', { class: 'astro-dust-group' });
  const dustNodes = [];
  for (let i = 0; i < ASTROLABE_CEREMONY_CONFIG.stardustCount; i++) {
    const angle = (i * Math.PI * 2) / ASTROLABE_CEREMONY_CONFIG.stardustCount + (i % 2 === 0 ? 0.08 : -0.06);
    const startR = 108 + (i % 3) * 14;
    const endR = startR + 22 + (i % 4) * 7;
    const dot = svgEl('circle', {
      cx: (cx + Math.cos(angle) * startR).toFixed(2),
      cy: (cy + Math.sin(angle) * startR).toFixed(2),
      r: (i % 5 === 0 ? 1.8 : 1.15).toFixed(2),
      class: i % 5 === 0 ? 'astro-dust-accent' : 'astro-dust-gold',
    });
    dustGroup.appendChild(dot);
    dustNodes.push({
      el: dot,
      dx: Math.cos(angle) * (endR - startR),
      dy: Math.sin(angle) * (endR - startR),
      delay: (i % 5) * 28,
    });
  }
  svg.appendChild(dustGroup);

  return { svg, outerRing, midRing, innerRing, pulseRing, dustNodes };
}

export function createAstrolabeCeremony() {
  let active = null;

  function cleanup(session) {
    if (!session || session.disposed) return;
    session.disposed = true;
    if (session.timerId !== null) {
      clearTimeout(session.timerId);
      session.timerId = null;
    }
    for (const anim of session.animations) {
      anim.cancel();
    }
    session.animations.length = 0;
    if (session.rootEl && session.rootEl.parentNode) {
      session.rootEl.parentNode.removeChild(session.rootEl);
    }
    if (active === session) {
      active = null;
    }
  }

  function cancel() {
    if (active) cleanup(active);
  }

  function play(options = {}) {
    if (typeof window === 'undefined' || typeof document === 'undefined') return false;
    if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      return false;
    }

    cancel();

    const rawLabel = String(options.label || '破壁').trim();
    const preset = ASTROLABE_PRESETS[rawLabel] || {
      label: rawLabel || '已证',
      subtitle: options.subtitle || 'ORDER · ALIGNED',
      accent: options.gold ? 'gold' : 'cinnabar',
    };
    const subtitle = options.subtitle || preset.subtitle;

    const rootEl = document.createElement('div');
    rootEl.className = 'astrolabe-ceremony-backdrop';
    rootEl.setAttribute('aria-hidden', 'true');

    const stageEl = document.createElement('div');
    stageEl.className = 'astrolabe-ceremony-stage';

    const { svg, outerRing, midRing, innerRing, pulseRing, dustNodes } = buildAstrolabeSvg(preset);
    stageEl.appendChild(svg);

    const plaqueEl = document.createElement('div');
    plaqueEl.className = 'astrolabe-ceremony-plaque';
    const titleEl = document.createElement('div');
    titleEl.className = 'astrolabe-ceremony-title';
    titleEl.textContent = preset.label;
    const ruleEl = document.createElement('div');
    ruleEl.className = 'astrolabe-ceremony-rule';
    const subEl = document.createElement('div');
    subEl.className = 'astrolabe-ceremony-sub';
    subEl.textContent = subtitle;
    plaqueEl.append(titleEl, ruleEl, subEl);
    stageEl.appendChild(plaqueEl);

    rootEl.appendChild(stageEl);
    document.body.appendChild(rootEl);

    const cfg = ASTROLABE_CEREMONY_CONFIG;
    const animations = [];
    const track = (el, keyframes, opts) => {
      if (el && typeof el.animate === 'function') {
        animations.push(el.animate(keyframes, opts));
      }
    };

    // Backdrop gentle atmospheric dim & release
    track(rootEl, [
      { opacity: 0 },
      { opacity: 1, offset: 0.14 },
      { opacity: 1, offset: 0.78 },
      { opacity: 0 },
    ], { duration: cfg.totalDurationMs, easing: cfg.easing.exit, fill: 'forwards' });

    // Whole stage subtle settle & graceful exit
    track(stageEl, [
      { opacity: 0, transform: 'scale(0.92)' },
      { opacity: 1, transform: 'scale(1)', offset: 0.24 },
      { opacity: 1, transform: 'scale(1)', offset: 0.78 },
      { opacity: 0, transform: 'scale(1.03)' },
    ], { duration: cfg.totalDurationMs, easing: cfg.easing.settle, fill: 'forwards' });

    // Act 1: 3-ring counter-rotating precision alignment -> mechanical 0deg lock at 580ms
    track(outerRing, [
      { transform: 'rotate(-56deg)' },
      { transform: 'rotate(0deg)' },
    ], { duration: cfg.lockAtMs, easing: cfg.easing.align, fill: 'forwards' });

    track(midRing, [
      { transform: 'rotate(74deg)' },
      { transform: 'rotate(0deg)' },
    ], { duration: cfg.lockAtMs, easing: cfg.easing.align, fill: 'forwards' });

    track(innerRing, [
      { transform: 'rotate(-88deg) scale(0.92)' },
      { transform: 'rotate(0deg) scale(1.05)', offset: 0.88 },
      { transform: 'rotate(0deg) scale(1)' },
    ], { duration: cfg.lockAtMs + 110, easing: cfg.easing.align, fill: 'forwards' });

    // Act 2: Single restrained brass pulse ring on exact lock-in
    track(pulseRing, [
      { opacity: 0, transform: 'scale(0.92)' },
      { opacity: 0.72, transform: 'scale(1.0)', offset: 0.14 },
      { opacity: 0, transform: 'scale(1.38)' },
    ], { delay: cfg.lockAtMs - 20, duration: 760, easing: cfg.easing.settle, fill: 'forwards' });

    // Order stardust gentle outward drift
    for (const d of dustNodes) {
      track(d.el, [
        { opacity: 0, transform: 'translate(0px, 0px) scale(0.5)' },
        { opacity: 0.88, transform: `translate(${(d.dx * 0.35).toFixed(1)}px, ${(d.dy * 0.35).toFixed(1)}px) scale(1)`, offset: 0.22 },
        { opacity: 0, transform: `translate(${d.dx.toFixed(1)}px, ${d.dy.toFixed(1)}px) scale(0.4)` },
      ], {
        delay: cfg.lockAtMs - 10 + d.delay,
        duration: 980,
        easing: cfg.easing.settle,
        fill: 'forwards',
      });
    }

    // Center typographic inscription & hairline rule
    track(titleEl, [
      { opacity: 0, transform: 'translateY(6px)', letterSpacing: '0.30em' },
      { opacity: 1, transform: 'translateY(0px)', letterSpacing: '0.16em' },
    ], { delay: cfg.lockAtMs - 40, duration: 420, easing: cfg.easing.settle, fill: 'forwards' });

    track(ruleEl, [
      { opacity: 0, transform: 'scaleX(0)' },
      { opacity: 0.85, transform: 'scaleX(1)' },
    ], { delay: cfg.lockAtMs + 40, duration: 360, easing: cfg.easing.settle, fill: 'forwards' });

    track(subEl, [
      { opacity: 0, transform: 'translateY(4px)' },
      { opacity: 0.78, transform: 'translateY(0px)' },
    ], { delay: cfg.lockAtMs + 90, duration: 360, easing: cfg.easing.settle, fill: 'forwards' });

    const session = {
      disposed: false,
      rootEl,
      animations,
      timerId: setTimeout(() => cleanup(session), cfg.totalDurationMs + 40),
    };
    active = session;
    return true;
  }

  return {
    play,
    cancel,
    isRunning: () => Boolean(active && !active.disposed),
    destroy: () => cancel(),
  };
}

if (typeof window !== 'undefined') {
  window.StudyGuardAstrolabeCeremony = createAstrolabeCeremony();
}
