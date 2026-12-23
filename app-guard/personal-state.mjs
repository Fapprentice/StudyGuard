// Ephemeral preview only. A sensor-bus device heartbeat is not a measurement
// timestamp: partial updates may retain older fields. Accept coarse hints only.
const MAX_AGE = new Map([
  ['sleep', 12 * 3600_000], ['self_report', 30 * 60_000],
  ['stress', 5 * 60_000], ['heart', 5 * 60_000], ['activity', 5 * 60_000],
]);
const SOURCES = new Set(['watch', 'ring', 'phone', 'pc', 'self']);
const FIELDS = new Set(['authorized', 'source', 'kind', 'hint', 'atMs', 'confidence']);
const invalid = () => ({ ok: false, error: 'invalid' });

const unavailable = () => ({ ok: false, error: 'unavailable' });

// Read the local watch cache only. Never request a sync or substitute the last
// packet's arrival time for a measurement. Bounds mirror watch.mjs; these
// hints cannot by themselves unlock advice or increase task difficulty.
function watchHints(status, now) {
  const latest = status?.latest;
  if (status?.ok !== true) return { hints: [] };
  if (status.enabled !== true || status.sourceConfigured === false) {
    return { hints: [], availability: 'watch_not_configured' };
  }
  if (!latest) return { hints: [], availability: 'watch_no_reading' };
  const hints = [];
  let unverified = false;
  let expired = false;
  let fresh = false;
  for (const key of ['sleep', 'stress', 'hr']) {
    const meta = latest.metricMeta?.[key];
    const time = latest.metricTimes?.[key];
    const value = latest.metrics?.[key];
    if (value == null || meta?.fromFallback === true) continue;
    const atMs = typeof time === 'string' ? Date.parse(time) : NaN;
    const kind = key === 'hr' ? 'heart' : key;
    if (meta?.quality !== 'ok' || meta.fromFallback !== false || time !== meta.measuredAt
      || !Number.isFinite(atMs) || atMs > now) {
      unverified = true;
      continue;
    }
    if (meta.stale !== false || now - atMs > MAX_AGE.get(kind)) {
      expired = true;
      continue;
    }
    fresh = true;
    let hint;
    if (key === 'sleep' && Number.isFinite(value?.hours) && value.hours > 0 && value.hours <= 24) {
      if (value.hours < 6) hint = 'ease';
      else if (value.hours >= 7 && Number.isFinite(value.score) && value.score >= 60 && value.score <= 100) hint = 'steady';
    }
    if (key === 'stress' && Number.isFinite(value) && value > 0 && value <= 100) {
      if (value >= 60) hint = 'ease';
      else if (value < 45) hint = 'steady';
    }
    if (key === 'hr' && Number.isFinite(value) && value >= 100 && value <= 220) hint = 'ease';
    if (hint) hints.push({ source: 'watch', kind, hint, confidence: 0.65 });
  }
  // Return one coarse explanation, never the metric name, value or time.
  const availability = fresh ? 'watch_no_signal' : unverified ? 'watch_time_unknown'
    : expired ? 'watch_expired' : 'watch_no_reading';
  return { hints, availability };
}

export function personalStateAction(body, context = {}) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return invalid();
  if (body.consent !== true) return unavailable();
  const inputMode = body.mode === undefined ? 'manual_preview' : body.mode;
  if (!['manual_preview', 'device'].includes(inputMode)) return invalid();
  const device = inputMode === 'device';
  const unknown = (reason, sources = []) => ({
    ok: true, version: 1, inputMode, state: 'unknown', confidence: 0, sources, reasons: [reason],
    adviceAllowed: false, recommendation: 'none',
  });
  if (context.work === true || body.work === true) return unknown('work');
  if (context.quiet === true || body.quiet === true) return unknown('quiet');
  const gate = device || 'work' in context || 'quiet' in context ? context : body;
  if (gate.work !== false || gate.quiet !== false) return unknown('context_unconfirmed');
  if (device && context.watchOptIn !== true) return unavailable();
  if (device && typeof context.readWatch !== 'function') return { ...unavailable(), availability: 'watch_not_configured' };
  const signals = device && body.signals === undefined ? [] : body.signals;
  if (!Array.isArray(signals) || signals.length > (device ? 1 : 24)) return invalid();

  const now = Date.now();
  const fresh = [];
  for (const sample of signals) {
    if (!sample || typeof sample !== 'object' || Array.isArray(sample)) return invalid();
    if (device && sample.source !== 'self') return invalid();
    if (sample.authorized !== true) continue;
    const { source, kind, hint, atMs, confidence } = sample;
    if (Object.keys(sample).some((field) => !FIELDS.has(field))
      || !SOURCES.has(source) || !MAX_AGE.has(kind)
      || (source === 'self') !== (kind === 'self_report')
      || !['ease', 'steady'].includes(hint)
      || !Number.isSafeInteger(atMs) || atMs <= 0
      || !Number.isFinite(confidence) || confidence < 0 || confidence > 1) return invalid();
    if (atMs > now || now - atMs > MAX_AGE.get(kind) || confidence < 0.6) continue;
    fresh.push(sample);
  }
  if (device) {
    let watch;
    try { watch = watchHints(context.readWatch(), now); }
    catch { return unavailable(); }
    if (!watch.hints.length) return watch.availability ? { ...unavailable(), availability: watch.availability } : unavailable();
    fresh.push(...watch.hints);
  }
  const sources = [...new Set(fresh.map((s) => s.source))].sort();
  if (!fresh.length) return unknown('no_recent_reliable_hints');
  const state = fresh[0].hint;
  if (fresh.some((s) => s.hint !== state)) return unknown('conflicting_hints', sources);
  // Repeated samples and derived stress/heart hints are not separate evidence.
  const groups = new Set(fresh.map((s) => s.kind === 'heart' ? 'stress' : s.kind));
  if (sources.length < 2 || groups.size < 2) return unknown('insufficient_evidence', sources);
  return {
    ok: true, version: 1, inputMode, state, sources, reasons: ['corroborated_hints'],
    // A capped input-quality bound, not a calibrated probability.
    confidence: Math.min(0.8, ...fresh.map((s) => s.confidence)),
    adviceAllowed: true,
    recommendation: state === 'ease' ? 'offer_shorter_step' : 'keep_current_plan',
  };
}
