// Read-only replay. FSRS-6 and exp-subday are the deployed pre-rating
// forecasts, not new fits. Never feed exp-subday's old fsrs7Prob alias
// into the official dual-trace model, or synthesize a first grade.
import { FSRS7Algorithm, FSRS7_DEFAULT_WEIGHTS, FSRS7_MODEL_BOUNDS } from './vendor/ts-fsrs-6.0.1/models/fsrs-7.mjs';
import { computeCalibrationMetrics } from './growth-science.mjs';

const day = 86400000;
const probability = p => Number.isFinite(p) && p >= 0 && p <= 1;
const validId = id => typeof id === 'string' && id.trim().length > 0;

function replay(model, rows, nowMs) {
  let state = null, previous = 0;
  const scored = [];
  for (const row of rows) {
    const { reviewedAt, rating, actual, elapsedDays, fsrs6Prob, shadowProb } = row;
    const at = typeof reviewedAt === 'string' ? Date.parse(reviewedAt) : NaN;
    if (!(at > previous && at <= nowMs) || new Date(at).toISOString() !== reviewedAt ||
        !Number.isInteger(rating) || rating < 1 || rating > 4 || actual !== Number(rating >= 2) ||
        !Number.isFinite(elapsedDays) || elapsedDays < 0 ||
        !probability(fsrs6Prob) || !probability(shadowProb) || row.predictorVersion !== 'exp-subday-v1') return null;
    const elapsed = state ? (at - previous) / day : 0;
    if (state) {
      if (elapsedDays !== Math.round(elapsed * 1000) / 1000) return null;
      const fsrs7 = model.curve(elapsed,state).retrievability;
      if (!probability(fsrs7)) throw new Error('invalid FSRS-7 prediction');
      scored.push({day:Math.floor(at / day), card:row.artifactId, actual, fsrs7, fsrs6:fsrs6Prob, expSubday:shadowProb});
    }
    state = model.next_state(state,elapsed,rating);
    previous = at;
  }
  return scored;
}

function losses(rows, key) {
  const { logLoss } = computeCalibrationMetrics(rows.map(r => ({prob:r[key],actual:r.actual})));
  const brier = rows.reduce((sum,r) => sum + (r[key]-r.actual)**2,0) / rows.length;
  return {logLoss,brier:Number(brier.toFixed(4))};
}

export function compareFsrs7({recallReviewLogs, artifacts}, nowMs = Date.now()) {
  if (!Array.isArray(recallReviewLogs) || recallReviewLogs.length > 1000 || !Array.isArray(artifacts) ||
      !Number.isSafeInteger(nowMs) || nowMs <= 0) throw new TypeError('invalid recall snapshot');
  const model = new FSRS7Algorithm(FSRS7_DEFAULT_WEIGHTS,FSRS7_MODEL_BOUNDS);
  const groups = new Map();
  for (const row of recallReviewLogs) {
    if (!validId(row?.artifactId)) continue;
    if (!groups.has(row.artifactId)) groups.set(row.artifactId,[]);
    groups.get(row.artifactId).push(row);
  }
  // The FIFO log is bounded. Counts and final timestamp must independently
  // agree with the card; never silently initialize from a truncated suffix.
  const retained = recallReviewLogs.length;
  let expected = retained, warmup = 0;
  const seen = new Set(), all = [];
  for (const card of artifacts) {
    if (!validId(card?.id) || seen.has(card.id)) throw new TypeError('invalid card identity');
    seen.add(card.id);
    const rows = groups.get(card.id) ?? [];
    const n = card.recallCount ?? 0;
    if (!Number.isSafeInteger(n) || n < 0) throw new TypeError('invalid recall count');
    expected += Math.max(0,n - rows.length);
    if (!Number.isSafeInteger(expected)) throw new TypeError('invalid history size');
    if (!n || n !== rows.length || card.lastRecalledAt !== rows.at(-1).reviewedAt) continue;
    const scored = replay(model,rows,nowMs);
    if (scored) { warmup++; all.push(...scored); }
  }
  // Fixed defaults. Prequential scoring allows earlier feedback to update
  // only later predictions; split by complete UTC dates, never random rows.
  const eligible = all.length, accepted = eligible + warmup;
  const coverage = expected ? accepted / expected : 0;
  const days = [...new Set(all.map(r => r.day))].sort((a,b)=>a-b);
  const holdoutDays = Math.floor(days.length / 4);
  const cutoff = days[days.length - holdoutDays] ?? Infinity;
  const test = all.filter(r=>r.day >= cutoff);
  const holdoutCards = new Set(test.map(r=>r.card)).size;
  const positives = test.filter(r=>r.actual).length;
  const reason = expected && coverage < 0.8 ? 'coverage' :
    test.length < 30 || holdoutCards < 5 || holdoutDays < 3 ? 'samples' :
    Math.min(positives,test.length - positives) < 5 ? 'outcomes' : 'ready';
  return {
    ok:true, source:'ts-fsrs@6.0.1', status:reason === 'ready' ? 'ready' : 'insufficient', reason,
    retained, expected, eligible, warmup, excluded:retained-accepted, coverage,
    holdout:test.length,holdoutCards,holdoutDays,
    metrics:reason === 'ready' ? Object.fromEntries(['fsrs6','expSubday','fsrs7'].map(k=>[k,losses(test,k)])) : null,
    scheduleChanged:false, recommendSwitch:false,
  };
}
