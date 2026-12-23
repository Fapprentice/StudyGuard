const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const PACKAGE_RE = /^[A-Za-z0-9._:-]{1,200}$/;

function str(v, max) {
  return typeof v === 'string' ? v.slice(0, max) : '';
}

function int(v, min, max) {
  const n = Number(v);
  if (!Number.isFinite(n)) return null;
  const r = Math.round(n);
  if (r < min || r > max) return null;
  return r;
}

export function validateIngest(payload) {
  if (!payload || typeof payload !== 'object') return { ok: false, error: 'bad_json' };
  const batchId = str(payload.batchId, 100);
  const epoch = str(payload.epoch, 100);
  if (batchId.length < 8 || !epoch) return { ok: false, error: 'bad_batch' };
  if (!Array.isArray(payload.rows) || payload.rows.length < 1 || payload.rows.length > 200) {
    return { ok: false, error: 'bad_rows' };
  }

  const rows = [];
  for (const r of payload.rows) {
    if (!r || typeof r !== 'object') return { ok: false, error: 'bad_row' };
    const date = str(r.date, 10);
    const pkg = str(r.package, 200);
    const label = str(r.label, 100);
    const lastEventAt = str(r.lastEventAt, 40);
    const foregroundSec = int(r.foregroundSec, 0, 86400);
    const launches = int(r.launches, 0, 10000);
    if (!DATE_RE.test(date) || !PACKAGE_RE.test(pkg) || foregroundSec === null || launches === null) {
      return { ok: false, error: 'bad_row' };
    }
    rows.push({ date, package: pkg, label, foregroundSec, launches, lastEventAt });
  }

  return { ok: true, batchId, epoch, rows };
}

export function validateDateRange(since, until) {
  if (!DATE_RE.test(String(since || '')) || !DATE_RE.test(String(until || ''))) return false;
  if (since > until) return false;
  return true;
}

// Timestamps belong to individual readings, never to receipt or packet time.
// Historical readings stay historical: freshness for a decision is checked at use.
function hasReading(metrics, key) {
  const value = metrics[key];
  switch (key) {
    case 'sleep': return Number.isFinite(value?.hours) && value.hours > 0;
    case 'bp': return value?.available !== false && Number.isFinite(value?.systolic) && value.systolic > 0;
    case 'hr': case 'spo2': case 'stress': case 'skinTempC': return Number.isFinite(value);
    default: return false;
  }
}

function isMap(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function validLabels(labels) {
  return isMap(labels) && Object.keys(labels).length > 0 &&
    Object.entries(labels).every(([name, text]) =>
      (name === 'unit' || name === 'source') && typeof text === 'string' && /^[A-Za-z0-9._:/%°-]{1,48}$/.test(text));
}

export function validateHealth(payload) {
  if (!payload || typeof payload !== 'object') return { ok: false, error: 'bad_json' };
  const batchId = str(payload.batchId, 100);
  const capturedRaw = str(payload.capturedAt, 40);
  const capturedMs = Date.parse(capturedRaw);
  if (batchId.length < 8) return { ok: false, error: 'bad_batch' };
  if (!Number.isFinite(capturedMs)) return { ok: false, error: 'bad_captured_at' };
  const metrics = payload.metrics;
  if (!metrics || typeof metrics !== 'object' || Array.isArray(metrics)) {
    return { ok: false, error: 'bad_metrics' };
  }
  if (JSON.stringify(metrics).length > 32768) return { ok: false, error: 'metrics_too_large' };
  const quota = payload.quota && typeof payload.quota === 'object' && !Array.isArray(payload.quota)
    ? payload.quota
    : null;
  const snapshot = { metrics, quota };
  const { metricTimes, metricMeta } = payload;
  if (metricTimes !== undefined) {
    const now = Date.now();
    if (!isMap(metricTimes) || Object.entries(metricTimes).some(([key, time]) =>
      !hasReading(metrics, key) || !Number.isSafeInteger(time) ||
      time < Date.UTC(2000, 0, 1) || time >= Date.UTC(2100, 0, 1) ||
      time > capturedMs || time > now || capturedMs > now)) {
      return { ok: false, error: 'bad_metric_times' };
    }
    if (Object.keys(metricTimes).length) snapshot.metricTimes = metricTimes;
  }
  if (metricMeta !== undefined) {
    if (!isMap(metricMeta) || Object.entries(metricMeta).some(([key, labels]) =>
      !hasReading(metrics, key) || !validLabels(labels))) {
      return { ok: false, error: 'bad_metric_meta' };
    }
    if (Object.keys(metricMeta).length) snapshot.metricMeta = metricMeta;
  }
  return {
    ok: true,
    batchId,
    capturedAt: new Date(capturedMs).toISOString(),
    metrics,
    quota,
    payload: snapshot,
  };
}

export function validateHealthRange(since, until) {
  const a = Date.parse(String(since || ''));
  const b = Date.parse(String(until || ''));
  return Number.isFinite(a) && Number.isFinite(b) && a <= b;
}
