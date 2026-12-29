// Shared copilot orb state machine, profiles, and same-origin cross-window sync.
export const ORB_STATES = Object.freeze(['idle', 'focus', 'rest', 'thinking', 'listening', 'error']);
export const ORB_SIGNAL_KEY = 'sg.orb.signal.v1';
export const ORB_CHANNEL = 'sg-orb-state';
export const ORB_LEASE_MS = 90_000;

export const ORB_PROFILE = Object.freeze({
  idle: Object.freeze({ speed: 0.00115, hue: 0, label: '待命' }),
  focus: Object.freeze({ speed: 0.00145, hue: -14, label: '专注中' }),
  rest: Object.freeze({ speed: 0.00055, hue: -18, label: '休息中' }),
  thinking: Object.freeze({ speed: 0.0025, hue: 24, label: '思考中' }),
  listening: Object.freeze({ speed: 0.002, hue: 10, label: '聆听中' }),
  error: Object.freeze({ speed: 0.0008, hue: -28, label: '连接异常' }),
});

function assertVoice(voice) {
  if (voice !== '' && voice !== 'listening' && voice !== 'thinking') {
    throw new RangeError('未知语音光球状态: ' + String(voice));
  }
}

function assertBoolean(value, name) {
  if (typeof value !== 'boolean') {
    throw new TypeError(`光球状态字段 ${name} 必须是布尔值`);
  }
}

function assertFinite(value, name) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new TypeError(`光球状态字段 ${name} 必须是有限数值`);
  }
}

export function orbProfile(state) {
  if (typeof state !== 'string' || !Object.hasOwn(ORB_PROFILE, state)) {
    throw new RangeError('未知光球状态: ' + String(state));
  }
  return ORB_PROFILE[state];
}

export function resolveOrbState(input) {
  if (!input || typeof input !== 'object') {
    throw new TypeError('光球状态输入必须是对象');
  }
  const {
    now = Date.now(),
    voice = '',
    thinking = false,
    connected = true,
    errorUntil = 0,
    breakUntil = 0,
    focusing = false,
  } = input;
  assertFinite(now, 'now');
  assertVoice(voice);
  assertBoolean(thinking, 'thinking');
  assertBoolean(connected, 'connected');
  assertFinite(errorUntil, 'errorUntil');
  assertFinite(breakUntil, 'breakUntil');
  assertBoolean(focusing, 'focusing');

  if (voice) return voice;
  if (thinking) return 'thinking';
  if (!connected || errorUntil > now) return 'error';
  if (breakUntil > now) return 'rest';
  if (focusing) return 'focus';
  return 'idle';
}

export function encodeOrbSignal(signal, now = Date.now()) {
  if (!signal || typeof signal !== 'object') {
    throw new TypeError('光球共享信号必须是对象');
  }
  const {
    voice = '',
    thinking = false,
    errorUntil = 0,
    breakUntil = 0,
  } = signal;
  assertFinite(now, 'now');
  assertVoice(voice);
  assertBoolean(thinking, 'thinking');
  assertFinite(errorUntil, 'errorUntil');
  assertFinite(breakUntil, 'breakUntil');
  return {
    v: 1,
    voice,
    thinking,
    errorUntil: Math.max(0, errorUntil),
    breakUntil: Math.max(0, breakUntil),
    leaseUntil: (voice || thinking) ? now + ORB_LEASE_MS : 0,
    updatedAt: now,
  };
}

export function decodeOrbSignal(raw, now = Date.now()) {
  assertFinite(now, 'now');
  if (raw == null || raw === '') {
    return { voice: '', thinking: false, errorUntil: 0, breakUntil: 0 };
  }
  const data = typeof raw === 'string' ? JSON.parse(raw) : raw;
  if (!data || typeof data !== 'object' || data.v !== 1) {
    throw new TypeError('光球共享信号格式无效');
  }
  assertVoice(data.voice);
  assertBoolean(data.thinking, 'thinking');
  assertFinite(data.errorUntil, 'errorUntil');
  assertFinite(data.breakUntil, 'breakUntil');
  assertFinite(data.leaseUntil, 'leaseUntil');
  const activeLease = data.leaseUntil > now;
  return {
    voice: activeLease ? data.voice : '',
    thinking: activeLease ? data.thinking : false,
    errorUntil: data.errorUntil > now ? data.errorUntil : 0,
    breakUntil: data.breakUntil > now ? data.breakUntil : 0,
  };
}

export function applyOrbState(targets, state) {
  orbProfile(state);
  const list = Array.isArray(targets) ? targets : [targets];
  let changed = false;
  for (const el of list) {
    if (!el || !el.dataset) continue;
    if (el.dataset.orb !== state) {
      el.dataset.orb = state;
      changed = true;
    }
  }
  return changed;
}

let sharedChannel = null;
function getOrbChannel() {
  if (sharedChannel || typeof window === 'undefined' || typeof window.BroadcastChannel !== 'function') {
    return sharedChannel;
  }
  sharedChannel = new window.BroadcastChannel(ORB_CHANNEL);
  return sharedChannel;
}

let lastPublishedKey = '';
export function publishOrbSignal(signal, now = Date.now(), force = false) {
  const payload = encodeOrbSignal(signal, now);
  const stableKey = `${payload.voice}|${payload.thinking ? 1 : 0}|${payload.errorUntil}|${payload.breakUntil}`;
  if (!force && stableKey === lastPublishedKey) return payload;
  lastPublishedKey = stableKey;
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(ORB_SIGNAL_KEY, JSON.stringify(payload));
    } catch (err) {
      console.warn('[orb] publish storage failed:', err);
    }
  }
  const ch = getOrbChannel();
  if (ch) {
    try {
      ch.postMessage(payload);
    } catch (err) {
      console.warn('[orb] publish channel failed:', err);
    }
  }
  return payload;
}

export function readOrbSignal(now = Date.now()) {
  if (typeof localStorage === 'undefined') {
    return { voice: '', thinking: false, errorUntil: 0, breakUntil: 0 };
  }
  try {
    return decodeOrbSignal(localStorage.getItem(ORB_SIGNAL_KEY), now);
  } catch (err) {
    console.warn('[orb] invalid shared signal ignored:', err);
    return { voice: '', thinking: false, errorUntil: 0, breakUntil: 0 };
  }
}

export function subscribeOrbSignal(onChange) {
  if (typeof onChange !== 'function') {
    throw new TypeError('光球订阅回调必须是函数');
  }
  const onStorage = (event) => {
    if (event.key === null || event.key === ORB_SIGNAL_KEY) {
      onChange(readOrbSignal());
    }
  };
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('storage', onStorage);
  }
  const ch = getOrbChannel();
  const onMessage = (event) => {
    try {
      onChange(decodeOrbSignal(event.data));
    } catch (err) {
      console.warn('[orb] invalid broadcast signal ignored:', err);
    }
  };
  if (ch) ch.addEventListener('message', onMessage);
  return () => {
    if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
      window.removeEventListener('storage', onStorage);
    }
    if (ch) ch.removeEventListener('message', onMessage);
  };
}

export function drawOrbFilaments(ctx, time, tilt, hue, opts = {}) {
  if (!ctx || typeof ctx.clearRect !== 'function') {
    throw new TypeError('光球画布上下文无效');
  }
  if (![time, tilt, hue].every(Number.isFinite)) {
    throw new TypeError('光球动画参数必须是有限数值');
  }
  const size = opts.size === undefined ? 800 : opts.size;
  const step = opts.step === undefined ? 2 : opts.step;
  if (typeof size !== 'number' || !Number.isFinite(size) || size <= 0) {
    throw new RangeError('光球画布尺寸必须是正数');
  }
  if (!Number.isInteger(step) || step <= 0) {
    throw new RangeError('光球步长必须是正整数');
  }
  const scale = size / 800;
  const half = size / 2;
  const { sin, cos, PI } = Math;
  ctx.save();
  ctx.setTransform(scale, 0, 0, scale, half, half);
  ctx.clearRect(-400, -400, 800, 800);
  const angle = 0.52 + 0.34 * sin(time * 0.53) + tilt;
  const ca = cos(angle), sa = sin(angle);
  const samples = [];
  const sampleCount = step >= 4 ? 72 : 120;
  for (let j = 0; j <= sampleCount; j++) {
    const a = 2 * PI * j / sampleCount;
    samples.push([cos(a), sin(a), sin(3 * a + time), cos(3 * a + time), sin(5 * a - time * 1.4)]);
  }
  const lineBoost = step >= 4 ? 1.55 : 1;
  for (let i = -132; i <= 132; i += step) {
    const b = i * PI / 266;
    const r = cos(b), z = sin(b);
    const fold = 4 * b + 0.8 * sin(2 * b - time);
    const u = sin(fold), v = cos(fold);
    const light = 0.5 + 0.5 * cos(12 * b + time * 2);
    ctx.strokeStyle = `hsla(${229 + hue + 54 * sin(3 * b + time * 0.7)}, 98%, ${68 + 30 * light}%, .64)`;
    ctx.lineWidth = (1.4 + light) * lineBoost;
    ctx.beginPath();
    for (const [x, y, s, c, w] of samples) {
      const wave = s * v + c * u;
      const radius = 334 * r * (1 + r * (0.116 * wave + 0.055 * w));
      const depth = 332 * z + 77 * r * wave;
      ctx.lineTo(radius * x * ca - depth * sa, radius * y + 32 * r * c);
    }
    ctx.closePath();
    ctx.stroke();
  }
  ctx.restore();
}

export const StudyGuardOrb = Object.freeze({
  ORB_STATES,
  ORB_SIGNAL_KEY,
  ORB_CHANNEL,
  ORB_LEASE_MS,
  ORB_PROFILE,
  orbProfile,
  resolveOrbState,
  encodeOrbSignal,
  decodeOrbSignal,
  applyOrbState,
  publishOrbSignal,
  readOrbSignal,
  subscribeOrbSignal,
  drawOrbFilaments,
});

if (typeof window !== 'undefined') {
  window.StudyGuardOrb = StudyGuardOrb;
  if (typeof window.syncOrbState === 'function') {
    window.syncOrbState();
  }
}
