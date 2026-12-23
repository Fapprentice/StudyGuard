import test from 'node:test';
import assert from 'node:assert/strict';
import { experimentNext, directionExperimentId } from './ui-modules/experiment-next.mjs';

const created=Date.parse('2026-12-12T00:00:00Z'), iso=n=>new Date(n).toISOString();
const now=created+3000;
const project={id:'proj-A',directionId:directionExperimentId,status:'active',createdAt:iso(created),
  milestones:[{id:'ms-A',status:'active'},{id:'ms-B',status:'pending'}]};
const work={id:'art-A',projectId:'proj-A',milestoneId:'ms-A',ts:iso(created+1),
  status:'verified',receipt:{output:{confirmed:true}}};
const variant={...work,id:'art-B',milestoneId:'ms-B',ts:iso(created+2)};
const advanced={...project,milestones:[{id:'ms-A',status:'done'},{id:'ms-B',status:'active'}]};
const read=(p,a,t=now)=>experimentNext(p,a,t)?.kind;

test('marked experiment progresses from output to variant to user review without writes',()=>{
  const states=[project,advanced,work,variant], before=structuredClone(states);
  assert.equal(read(project,[]),'output');
  assert.equal(read(advanced,[work]),'variant');
  assert.equal(read(advanced,[work,variant]),'review');
  assert.match(experimentNext(advanced,[work,variant],now).reason,/尚不能.*独立迁移/);
  assert.deepEqual(states,before);
});

test('stale and mismatched evidence cannot complete the same experiment',()=>{
  for (const patch of [{projectId:'proj-Z'},{ts:iso(created-1)},{ts:iso(now+1)},
    {status:'pending_review'},{milestoneId:'wrong'},
    {receipt:{output:{confirmed:false},transfer:{passed:true}}}]) {
    assert.equal(read(advanced,[{...work,...patch},variant]),'resume');
  }
  assert.equal(read(advanced,[work,{...variant,ts:work.ts}]),'variant');
  assert.equal(read(advanced,[work,{...variant,id:work.id}]),'variant');
  assert.equal(read({...project,directionId:''},[work]),undefined);
  assert.equal(read({...project,status:'paused'},[work]),undefined);
  assert.equal(read(advanced,[work,variant],created+7*86400000),'resume');
  assert.equal(read(advanced,null),'resume');
});
