// In a disposable project copy, add the pilot and this file under app-guard.
// node --test app-guard/potential-trials.contract.test.mjs
// Only the hypothesis and receipt engines are imported from StudyGuard.
// Fixed data below simulate the dashboard; no learner files or services.
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildStrengthHypotheses, getAutonomyMode, analyzeRealStrengths } from './ui-modules/strength-engine.mjs';
import { computeGrowthLayers, ASSISTANCE_LEVELS } from './growth-evidence.mjs';
import { offerTrial, advanceTrial } from './ui-modules/potential-trials.mjs';

const pair = {
  reason: '你在库存表用过条件公式，愿意换张表试试边界判断吗？',
  challenge: 'Excel 库存表：找出库存量超出 [10, 20] 的货号。',
  transfer: 'Excel 质检表：找出实测值超出 [91, 97] 的批号。',
  criterion: '找齐两个越界编号，保留等于边界的记录，不误报。'
};
function sample(id, questTitle, assistanceLevel, links = []) {
  assert.ok(Object.hasOwn(ASSISTANCE_LEVELS, assistanceLevel));
  const receipt = { output: { confirmed: true }, transfer: { linkedArtifactIds: links } };
  receipt.growthScore = computeGrowthLayers(receipt);
  return { id, questTitle, assistanceLevel, status: 'verified', receipt, ts: '2026-12-01T00:00:00Z' };
}
function context(corrections = {}) {
  const old = sample('old', '库存条件公式', 'unknown');
  const dash = { recentArtifacts: [{ ...old, title: old.questTitle, at: old.ts }] };
  const pack = buildStrengthHypotheses(dash, { counts: {}, highlights: [] },
    { corrections, nowMs: Date.parse('2026-12-02T00:00:00Z') });
  return { consent: true, hypothesis: pack.hypotheses.logic };
}
// The evaluator is specific to these synthetic tasks. Provenance of hints and
// previous exposure must be captured independently; never infer it from a tier.
function evaluate(art, chosenIds, hintsUsed) {
  const specs = {
    [pair.challenge]: [10, 20, [['a', 10], ['b', 9], ['c', 15], ['d', 20], ['e', 21]]],
    [pair.transfer]: [91, 97, [['s', 98], ['t', 97], ['u', 91], ['v', 90], ['w', 95]]]
  };
  const [lo, hi, rows] = specs[art.questTitle];
  const expected = rows.filter(([, n]) => n < lo || n > hi).map(([id]) => id);
  const passed = chosenIds.length === expected.length && expected.every(id => chosenIds.includes(id));
  return { artifactId: art.id, task: art.questTitle, criterion: pair.criterion,
    passed, hintsUsed, unfamiliar: art.questTitle === pair.transfer, comparable: true };
}
function flow(chosen, assistance = 'independent', hints = false) {
  const ctx = context();
  const step = (s, action, opts = {}) => advanceTrial(s, { ...ctx, action, ...opts });
  const offered = offerTrial({ ...ctx, ...pair });
  assert.deepEqual(offered.sourceIds, ['old']);
  const first = sample('inventory', pair.challenge, 'ai_hint');
  const review = step(step(offered, 'try'), 'record',
    { artifact: first, check: evaluate(first, ['b', 'e'], true) });
  assert.equal(review.support, 'candidate');
  assert.equal(review.attempts[0].independent, false);
  const qa = sample('qa', pair.transfer, assistance, ['inventory']);
  assert.equal(qa.receipt.growthScore.tier, 'transfer');
  return step(step(review, 'try_transfer'), 'record',
    { artifact: qa, check: evaluate(qa, chosen, hints) });
}

test('real hypothesis and receipt contracts → guided Excel → new independent QA', () => {
  const result = flow(['v', 's']);
  assert.equal(result.support, 'supported');
  assert.equal(result.wantsMore, null);
  assert.equal(result.reason, pair.reason);
  assert.deepEqual(result.attempts.map(a => a.artifactId), ['inventory', 'qa']);
});
test('legacy transfer tier cannot rescue a boundary error, hidden hint or missing provenance', () => {
  assert.equal(flow(['s', 'u']).support, 'candidate');
  assert.equal(flow(['s', 'v'], 'independent', true).support, 'candidate');
  assert.equal(flow(['s', 'v'], 'unknown').support, 'candidate');
});
test('existing correction blocks the offer even with relevant prior output', () => {
  const ctx = context({ logic: { action: 'not_my_strength' } });
  assert.equal(offerTrial({ ...ctx, ...pair }), null);
});


test('rounds, engagement, confirmed output and narrow independent transfer remain distinct',()=>{
  const profile={counts:{logic:200},highlights:[{strengthId:'logic',tag:'突破进步'}]};
  const dash={recentArtifacts:[]};
  const read=(opts={})=>buildStrengthHypotheses(dash,profile,opts).hypotheses.logic;
  assert.equal(read().status,'exploring');
  assert.equal(read().draft.kind,'explore');
  assert.equal(read().confidence,null);
  assert.equal(getAutonomyMode(200).showMicroSteps,true);
  assert.notEqual(analyzeRealStrengths(dash,profile).confidence,'高置信');
  profile.highlights.push({strengthId:'logic',tag:'忘我投入'});
  assert.equal(read().draft.kind,'output');
  const work=sample('test','库存条件公式','ai_hint');
  dash.recentArtifacts.push({...work,status:'pending'});
  assert.equal(read().signals.outputs,0);
  dash.recentArtifacts=[work,work];
  assert.equal(read().draft.kind,'transfer');
  assert.deepEqual(read().signals,{rounds:200,interest:1,outputs:1,transfer:0});
  const trial=advanceTrial(flow(['s','v']),{...context(),action:'continue'});
  assert.equal(read({trial}).draft.kind,'replicate');
  assert.equal(read({trial}).signals.transfer,1);
  assert.equal(read({trial:{...trial,wantsMore:false}}).signals.transfer,0);
  trial.attempts[1].hintsUsed=true;
  assert.equal(read({trial}).signals.transfer,0);
  for(const action of ['not_my_strength','downgrade']){
    profile.corrections={logic:{action}};
    assert.equal(read().draft,null);
    assert.equal(read().nextExperiment,'');
    assert.notEqual(buildStrengthHypotheses(dash,profile).topActive?.id,'logic');
  }
});
