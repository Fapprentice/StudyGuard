import test from 'node:test';
import assert from 'node:assert/strict';
import { personalStateAction } from './personal-state.mjs';

function preview(signals, context = {}) {
  return personalStateAction({ consent: true, quiet: false, work: false, signals, ...context });
}

function hint(source, kind, extra = {}) {
  return { authorized: true, source, kind, atMs: Date.now(), confidence: 0.9, hint: 'ease', ...extra };
}

test('personal state: consent and quiet/work context fail closed before reading signals', () => {
  const body = { get signals() { throw Error('not authorized to inspect'); } };
  assert.deepEqual(personalStateAction(body), { ok: false, error: 'unavailable' });
  for (const context of [{ work: true }, { quiet: true }, { work: undefined }, { quiet: 0 }]) {
    const result = preview(null, context);
    assert.equal(result.adviceAllowed, false);
    assert.deepEqual(result.sources, []);
    assert.equal(result.recommendation, 'none');
  }
});

test('personal state: independent coarse hints yield a bounded suggestion without raw data', () => {
  for (const mode of ['steady', 'ease']) {
    const signals = [hint('phone', 'sleep', { hint: mode }), hint('watch', 'stress', { hint: mode })];
    const result = preview(signals);
    assert.deepEqual(result, {
      ok: true, version: 1, inputMode: 'manual_preview', state: mode, confidence: 0.8, sources: ['phone', 'watch'],
      reasons: ['corroborated_hints'], adviceAllowed: true,
      recommendation: mode === 'ease' ? 'offer_shorter_step' : 'keep_current_plan',
    });
    assert.deepEqual(result, preview(signals.reverse()));
    assert.equal(preview([]).state, 'unknown');
  }
});

test('personal state: stale, future, unauthorized and correlated evidence cannot create agreement', () => {
  const a = hint('watch', 'heart');
  for (const b of [
    a, hint('watch', 'sleep'), hint('ring', 'stress'), hint('phone', 'sleep', { authorized: false }),
    hint('phone', 'sleep', { atMs: Date.now() - 13 * 3600_000 }),
    hint('phone', 'activity', { atMs: Date.now() - 6 * 60_000 }),
    hint('phone', 'activity', { confidence: 0.59 }), hint('phone', 'activity', { atMs: Date.now() + 60_000 }),
  ]) {
    const output = preview([a, b]);
    assert.equal(output.state, 'unknown');
    assert.equal(output.confidence, 0);
    assert.equal(output.adviceAllowed, false);
  }
  const conflict = preview([a, hint('phone', 'sleep'), hint('self', 'self_report', { hint: 'steady' })]);
  assert.deepEqual(conflict.reasons, ['conflicting_hints']);
  assert.equal(conflict.adviceAllowed, false);
});

test('personal state: rejects malformed, raw, identifying or oversized signal payloads', () => {
  const a = hint('watch', 'stress');
  const bad = { ok: false, error: 'invalid' };
  for (const patch of [
    { confidence: NaN }, { confidence: '1' }, { confidence: 1.01 }, { atMs: null },
    { kind: 'diagnosis' }, { hr: 100 }, { source: 'private-id' }, { hint: 'push_harder' },
    { kind: 'self_report' },
  ]) assert.deepEqual(preview([{ ...a, ...patch }]), bad);
  assert.deepEqual(preview(Array(25).fill(a)), bad);
  assert.deepEqual(preview([null]), bad);
  assert.deepEqual(preview('bad'), bad);
});

test('device preview: requires owner permission and rejects spoofed readings or missing trusted context', () => {
  const body = { mode: 'device', consent: true, watchOptIn: true, work: false, quiet: false };
  let reads = 0;
  const ctx = { work: false, quiet: false, readWatch() { reads++; throw Error('unavailable'); } };
  assert.equal(personalStateAction(body, ctx).error, 'unavailable');
  ctx.watchOptIn = true;
  assert.equal(personalStateAction(body, { ...ctx, work: true }).state, 'unknown');
  assert.equal(personalStateAction(body, { ...ctx, quiet: undefined }).state, 'unknown');
  assert.equal(personalStateAction({ ...body, signals: [hint('watch', 'stress')] }, ctx).error, 'invalid');
  assert.equal(reads, 0);
  assert.deepEqual(personalStateAction(body, ctx), { ok: false, error: 'unavailable' });
  assert.equal(reads, 1);
});

test('device preview: only direct per-metric timestamps and corroboration enable advice', () => {
  const measuredAt = new Date().toISOString();
  const latest = {
    metrics: { stress: 74 }, metricTimes: { stress: measuredAt },
    metricMeta: { stress: { measuredAt, quality: 'ok', stale: false, fromFallback: false } },
  };
  const ctx = { work: false, quiet: false, watchOptIn: true, readWatch: () => ({ ok: true, enabled: true, latest }) };
  const body = { mode: 'device', consent: true };
  assert.equal(personalStateAction(body, ctx).state, 'unknown');
  body.signals = [hint('self', 'self_report')];
  const result = personalStateAction(body, ctx);
  assert.equal(result.inputMode, 'device');
  assert.equal(result.recommendation, 'offer_shorter_step');
  assert.equal(result.confidence, 0.65);
  assert.equal(JSON.stringify(result).includes(measuredAt), false);
  assert.equal(JSON.stringify(result).includes('74'), false);
  latest.metricMeta.stress.fromFallback = true;
  assert.equal(personalStateAction(body, ctx).error, 'unavailable');
  latest.metricMeta.stress.fromFallback = false;
  latest.metricTimes = {};
  assert.equal(personalStateAction(body, ctx).error, 'unavailable');
});

test('watch availability is disclosed only after owner consent and context gates', () => {
  let reads = 0;
  const latest = { metrics: { stress: 74 }, receivedAt: new Date().toISOString(),
    metricMeta: { stress: { quality: 'unverified', stale: true, fromFallback: false } } };
  const ctx = { work: false, quiet: false, watchOptIn: true, readWatch() {
    reads++;
    return { ok: true, enabled: true, latest };
  } };
  const body = { mode: 'device', consent: true };
  for (const patch of [{ work: true }, { quiet: true }, { work: undefined }, { watchOptIn: false }]) {
    assert.equal(personalStateAction(body, { ...ctx, ...patch }).availability, undefined);
  }
  assert.equal(personalStateAction({ ...body, consent: false }, ctx).availability, undefined);
  assert.equal(reads, 0);
  assert.deepEqual(personalStateAction(body, ctx), {
    ok: false, error: 'unavailable', availability: 'watch_time_unknown',
  });
  assert.equal(reads, 1);
});
