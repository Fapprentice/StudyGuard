import test from 'node:test';
import assert from 'node:assert/strict';
import { compareFsrs7 } from './fsrs7-shadow.mjs';

const day = 86400000, now = 18 * day;
function fixture(n=10) {
  const artifacts = [], recallReviewLogs = [];
  for (let d=1; d<=17; d++) for (let i=0; i<n; i++) {
    const id='private-'+i, reviewedAt=new Date(d*day).toISOString();
    const actual = Number(d !== 17 || i%2 !== 0);
    if (d === 17) artifacts.push({id,recallCount:d,lastRecalledAt:reviewedAt,nextRecallAt:'unchanged'});
    recallReviewLogs.push({artifactId:id,reviewedAt,elapsedDays:1,rating:actual ? 3 : 1,actual,
      fsrs6Prob:0.7,shadowProb:0.8,fsrs7Prob:0,predictorVersion:'exp-subday-v1'});
  }
  return {artifacts,recallReviewLogs};
}

test('official dual-trace predictions precede feedback; same held-out UTC dates and labels, no writes',()=>{
  const data = fixture(), before = structuredClone(data);
  const r = compareFsrs7(data,now);
  assert.equal(r.status,'ready');
  assert.equal(r.source,'ts-fsrs@6.0.1');
  assert.deepEqual([r.retained,r.eligible,r.warmup,r.holdoutDays,r.holdout,r.holdoutCards],[170,160,10,4,40,10]);
  assert.equal(r.metrics.fsrs6.brier,0.14);
  assert.equal(r.metrics.expSubday.brier,0.115);
  // Pinned upstream curve after 13..16 daily Good grades. Final-day misses
  // must receive exactly the same prediction as final-day successes.
  const p = [0.9953812468272054,0.9957291322599396,0.9960315019842019,0.9962966548002571];
  const loss = (-p.reduce((sum,x)=>sum+Math.log(x),0)+0.5*Math.log(p[3]/(1-p[3])))/4;
  const brier = (p.reduce((sum,x)=>sum+(1-x)**2,0)+0.5*(2*p[3]-1))/4;
  assert.deepEqual(r.metrics.fsrs7,{logLoss:Number(loss.toFixed(4)),brier:Number(brier.toFixed(4))});
  assert.equal(r.recommendSwitch,false);
  assert.equal(r.scheduleChanged,false);
  assert.equal(JSON.stringify(r).includes('private-'),false);
  assert.deepEqual(data,before);
  for (const row of data.recallReviewLogs.slice(0,130)) row.fsrs6Prob=0;
  assert.deepEqual(compareFsrs7(data,now),r);
});

test('bad or partial card histories never become new cards or bridge a gap',()=>{
  for (const patch of [{rating:0},{rating:1.5},{actual:0},{reviewedAt:new Date(day).toISOString()},
    {reviewedAt:new Date(now+1).toISOString()},{reviewedAt:'bad'},{elapsedDays:0.5},
    {predictorVersion:'legacy'},{shadowProb:null},{fsrs6Prob:1.1}]) {
    const data=fixture();
    Object.assign(data.recallReviewLogs[10],patch);
    const r=compareFsrs7(data,now);
    assert.deepEqual([r.excluded,r.eligible,r.warmup,r.holdoutCards],[17,144,9,9]);
  }
  const data=fixture();
  data.recallReviewLogs.splice(0,10);
  const r=compareFsrs7(data,now);
  assert.deepEqual([r.expected,r.retained,r.excluded,r.reason,r.metrics],[170,160,160,'coverage',null]);
  const missing=fixture();
  missing.artifacts[0].lastRecalledAt=null;
  missing.artifacts.splice(1,2);
  assert.equal(compareFsrs7(missing,now).reason,'coverage');
});

test('sparse, same-outcome and low-coverage samples abstain even with many valid rows',()=>{
  assert.equal(compareFsrs7(fixture(4),now).reason,'samples');
  assert.equal(compareFsrs7(fixture(0),now).metrics,null);
  const data=fixture();
  for (const row of data.recallReviewLogs) Object.assign(row,{rating:2,actual:1});
  assert.equal(compareFsrs7(data,now).reason,'outcomes');
  data.artifacts.push({id:'lost',recallCount:100});
  const r=compareFsrs7(data,now);
  assert.equal(r.coverage,170/270);
  assert.equal(r.metrics,null);
  assert.equal(r.reason,'coverage');
  assert.throws(()=>compareFsrs7({...data,artifacts:[...data.artifacts,data.artifacts[0]]},now));
});
