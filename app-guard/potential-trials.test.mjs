import test from 'node:test';
import assert from 'node:assert/strict';
import { offerTrial, advanceTrial } from './ui-modules/potential-trials.mjs';

const hypothesis = { id: 'data', status: 'exploring', evidence: [{ id: 'old' }] };
const context = { consent: true, hypothesis };
const pair = {
  ...context, reason: '上次库存核对中你发现了一处漏检，想试试换一份表吗？',
  challenge: '标出库存表中的异常数量。', transfer: '换成质检批次表，找出异常读数。',
  criterion: '准确标出两个越界值，说明为什么等于上下限时不算越界。'
};
const step = (s, action, extra = {}) => advanceTrial(s, { ...context, action, ...extra });
const start = () => step(offerTrial(pair), 'try');
function record(s, id, assistanceLevel, overrides = {}) {
  return step(s, 'record', {
    artifact: { id, status: 'verified', assistanceLevel },
    check: { artifactId: id, criterion: pair.criterion, task: pair[s.phase],
      passed: true, hintsUsed: false, unfamiliar: true, comparable: true, ...overrides }
  });
}
const review = () => record(start(), 'inventory', 'ai_hint', { hintsUsed: true });
const transfer = () => step(review(), 'try_transfer');

test('opt in on every transition; correction and withdrawal supersede prior consent', () => {
  for (const consent of [false, undefined, 'true', 1]) {
    assert.equal(offerTrial({ ...pair, consent }), null);
    assert.equal(step(review(), 'try_transfer', { consent }), null);
  }
  assert.equal(offerTrial({ ...pair, hypothesis: { ...hypothesis, status: 'rejected_by_user' } }), null);
  assert.equal(step(review(), 'try_transfer', { hypothesis: { ...hypothesis, id: 'other' } }), null);
});
test('cold start and high confidence alone give no evidence', () => {
  const cold = offerTrial({ ...pair, reason: '自选方向', hypothesis: { ...hypothesis, confidence: 1, evidence: [] } });
  assert.equal(cold.support, 'no_evidence');
  assert.equal(record(step(cold, 'try'), 'a', 'ai_generated').support, 'no_evidence');
  assert.equal(record(step(cold, 'try'), 'b', 'independent', { passed: false }).support, 'no_evidence');
});
test('offer does not accept itself; skip closes without inferring preference', () => {
  const offered = offerTrial(pair);
  assert.throws(() => step(offered, 'record'));
  const closed = step(offered, 'skip');
  assert.equal(closed.wantsMore, null);
  assert.throws(() => step(closed, 'try'));
});
test('guided success offers but does not start transfer', () => {
  const s = review();
  assert.equal(s.attempts[0].independent, false);
  assert.equal(s.support, 'candidate');
  assert.equal(s.suggestion, pair.transfer);
  assert.throws(() => step(s, 'record'));
  assert.equal(step(s, 'stop').suggestion, null);
});
test('criterion-specific support survives serialization, independent of preference', () => {
  const s = record(JSON.parse(JSON.stringify(transfer())), 'qa', 'independent');
  assert.equal(s.reason, pair.reason);
  assert.deepEqual(s.sourceIds, ['old']);
  assert.deepEqual(s.attempts.map(a => a.artifactId), ['inventory', 'qa']);
  assert.equal(s.support, 'supported');
  assert.equal(s.wantsMore, null);
  assert.equal(step(s, 'stop').support, 'supported');
  assert.equal(step(s, 'stop').wantsMore, false);
  assert.equal(step(s, 'continue').wantsMore, true);
});
test('insufficient transfer does not demote or declare aptitude', () => {
  for (const level of ['ai_hint', 'ai_collab', 'ai_generated', undefined, 'invalid']) {
    assert.equal(record(transfer(), 'qa', level).support, 'candidate');
  }
  for (const check of [{ hintsUsed: true }, { hintsUsed: undefined }, { passed: false },
    { comparable: false }, { unfamiliar: false }, { unfamiliar: undefined }]) {
    assert.equal(record(transfer(), 'qa', 'independent', check).support, 'candidate');
  }
});
test('reject reused artifacts, mismatched evaluations and a mere transfer link', () => {
  for (const id of ['old', 'inventory', ' ']) assert.throws(() => record(transfer(), id, 'independent'));
  for (const check of [{ task: pair.challenge }, { artifactId: 'other' }, { criterion: '' }, { passed: 1 }]) {
    assert.throws(() => record(transfer(), 'qa', 'independent', check));
  }
  assert.throws(() => step(transfer(), 'record', {
    artifact: { id: 'qa', status: 'verified', receipt: { transfer: { passed: true } } }
  }));
  assert.equal(offerTrial({ ...pair, transfer: pair.challenge }), null);
});

