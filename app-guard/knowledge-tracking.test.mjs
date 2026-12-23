import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openStateDb } from './state-db.mjs';
import { knowledgeAction, bktStep, readKnowledgeReceipts } from './knowledge-tracking.mjs';

const day=86400000;
const context={nowMs:day*500};
const base={consent:true,action:'review',skills:[{id:'A',name:'边界判断'},{id:'B',requires:['A']}],targetId:'B'};
const event=(n,patch={})=>({id:'e'+n,skillId:'A',kind:'retrieval',atMs:day*n,assistanceLevel:'independent',passed:true,...patch});
const read=(patch={}, options=context)=>knowledgeAction({getJson:(_,v)=>v},{...base,...patch},options);

test('standard BKT posterior, then learning transition, never a score without evidence',()=>{
  const first=bktStep(.2,true);
  assert.ok(Math.abs(first.probability-.37)<1e-12);
  assert.ok(Math.abs(first.next-(.17/.37*.9+.1))<1e-12);
  assert.ok(Math.abs(bktStep(.2,false).next-(.03/.63*.9+.1))<1e-12);
  const report=read();
  assert.equal(report.skills[0].retrievalProbability,null);
  assert.equal(report.calibration.model.logLoss,null);
  assert.deepEqual(report.nextPractice,{skillId:'A',reason:'first_probe',prerequisite:true});
  assert.equal(report.scheduleChanged,false);
});

test('aided and unknown are separate, no transfer credit from same-day, assisted or incomparable practice',()=>{
  const transfer={kind:'transfer',unfamiliar:true,comparable:true};
  const events=[event(1,{assistanceLevel:'ai_hint'}),event(2,{assistanceLevel:'unknown'})];
  assert.equal(read({events}).skills[0].retrievalProbability,null);
  assert.equal(read({events}).nextPractice.reason,'without_aid');
  events.push(event(3),event(4,{...transfer,atMs:3*day+1}),event(5,{...transfer,comparable:false}));
  assert.equal(read({events}).skills[0].evidence.delayedTransfer,0);
  events.push(event(6,transfer));
  const report=read({events});
  assert.equal(report.nextPractice.skillId,'B');
  assert.deepEqual(report.skills[0].evidence,{independent:3,passed:3,aided:1,unknown:1,incomparable:1,delayedTransfer:1});
  assert.equal(read({events:[...events,event(7,{passed:false})]}).nextPractice.reason,'retry');
});

test('graph rejects unknown requirements, disconnected cycles, duplicate references, replay and future observations',()=>{
  for (const patch of [
    {consent:false},{skills:[{id:'B',requires:['unknown']}]},
    {skills:[...base.skills,{id:'C',requires:['D']},{id:'D',requires:['C']}]},
    {skills:[{id:'A',artifactIds:['art']},{id:'B',artifactIds:['art']}]},
    {events:[event(1),event(1)]},{events:[event(1),event(2,{atMs:day})]},
    {events:[event(501)]},{events:[event(1,{durationMin:50})]},{events:[event(1,{note:'text'})]}
  ]) assert.deepEqual(read(patch),{ok:false,error:'invalid'});
});

test('FSRS dates remain distinct; opt-in only, no score from time, note or pending checks',()=>{
  const iso=n=>new Date(day*n).toISOString();
  const a={id:'art',status:'verified',ts:iso(1),nextRecallAt:iso(12),durationMin:150,note:'unrelated secret',
    delayedChecks:[{intervalDay:1,dueAt:iso(2),checkedAt:iso(2),passed:true,status:'passed',assistanceLevel:'independent'},
      {intervalDay:7,dueAt:iso(8),checkedAt:iso(3),passed:true,status:'passed',assistanceLevel:'independent'}]};
  const patch={skills:[{id:'B',artifactIds:['art']}]};
  const options={...context,quests:{artifacts:[a]}};
  assert.equal(read(patch,options).skills[0].nextRecallAt,null);
  const report=read({...patch,useArtifacts:true},options);
  assert.equal(report.skills[0].nextRecallAt,a.nextRecallAt);
  assert.equal(report.skills[0].evidence.independent,1);
  assert.equal(report.skills[0].evidence.delayedTransfer,0);
  assert.ok(!JSON.stringify(report).includes('unrelated secret'));
  assert.equal(a.nextRecallAt,iso(12));
  a.status='revoked';
  assert.equal(read({...patch,useArtifacts:true},options).skills[0].retrievalProbability,null);
});

test('frozen chronological holdout: no future labels in training; cold-start and insufficient are explicit',()=>{
  const events=Array.from({length:80},(_,i)=>event(i+1,{passed:i<60}));
  const report=read({events}).calibration;
  assert.equal(report.trainingCount,60);
  assert.equal(report.heldOutCount,20);
  assert.equal(report.status,'evaluated');
  assert.equal(report.baselineName,'pooled_beta_2_2');
  assert.ok(Math.abs(report.baseline.logLoss+Math.log(2/64))<.0001);
  assert.deepEqual(read({events:[...events].reverse()}).calibration,report);
  events[79].skillId='B';
  assert.equal(read({events}).calibration.coldStartCount,1);
  assert.equal(read({events}).calibration.status,'insufficient');
});

test('only explicit replace or clear persists in local SQLite, correction after restart and stale revision guarded',t=>{
  const dir=mkdtempSync(join(tmpdir(),'sg-knowledge-test-'));
  const file=join(dir,'state.sqlite');
  let db=openStateDb(file);
  t.after(()=>{ db.close();rmSync(dir,{recursive:true,force:true}); });
  const act=body=>knowledgeAction(db,{consent:true,...body},context);
  const save={...base,action:'save',events:[event(1)],revision:0};
  assert.equal(act({...save,consent:false}).ok,false);
  assert.equal(act(base).ok,true);
  assert.equal(act({action:'list'}).revision,0);
  assert.equal(act(save).revision,1);
  db.close();db=openStateDb(file);
  const record=act({action:'list'});
  assert.equal(record.events.length,1);
  assert.ok(!JSON.stringify(record).includes('retrievalProbability'));
  assert.equal(act(save).error,'conflict');
  assert.equal(act({...save,revision:1,events:[event(1,{passed:false})]}).nextPractice.reason,'retry');
  assert.equal(act({action:'review'}).nextPractice.reason,'retry');
  assert.equal(act({action:'clear',revision:1}).error,'conflict');
  assert.equal(act({action:'clear',revision:2}).revision,3);
  assert.equal(act({action:'list'}).events.length,0);
});

function practiceStore(t) {
  const dir=mkdtempSync(join(tmpdir(),'sg-practice-test-'));
  const file=join(dir,'state.sqlite');
  let db=openStateDb(file);
  t.after(()=>{ db.close(); rmSync(dir,{recursive:true,force:true}); });
  return {
    restart(){ db.close(); db=openStateDb(file); },
    act(body,ctx=context){return knowledgeAction(db,{consent:true,...body},ctx);},
  };
}

test('practice chooses a weak prerequisite or unassisted check before transfer, not elapsed time',()=>{
  const wrong=read({events:[event(2,{passed:false}),event(4,{skillId:'B'})]});
  assert.deepEqual(wrong.nextPractice,{skillId:'A',prerequisite:true,reason:'retry'});
  assert.equal(wrong.proposal.uncertainty,'limited');
  assert.equal(wrong.proposal.evidence.passed,0);
  assert.equal(wrong.proposal.canConfirm,false);
  const aid=read({events:[event(1),event(2),event(3,{assistanceLevel:'ai_hint'})]});
  assert.equal(aid.proposal.skillId,'A');
  assert.equal(aid.proposal.reason,'without_aid');
  assert.equal(aid.proposal.evidence.independent,2);
  const ready=read({events:[event(1),event(2),event(499,{skillId:'B'}),event(500,{skillId:'B'})]});
  assert.equal(ready.proposal.reason,'delayed_transfer');
  assert.equal(Date.parse(ready.proposal.dueAt),day*501);
  assert.equal(read().proposal.uncertainty,'no_independent_data');
});

test('one user plan survives restart; idempotent confirmation, postpone and withdrawal cannot replay stale writes',t=>{
  const {act,restart}=practiceStore(t);
  const save={...base,action:'save',revision:0};
  const {revision,proposal}=act(save);
  const plan={action:'plan',decision:'confirm',revision,proposalId:proposal.proposalId};
  assert.equal(proposal.canConfirm,true);
  assert.equal(act({action:'review'},{nowMs:context.nowMs+5000}).proposal.proposalId,proposal.proposalId);
  assert.equal(act({...plan,decision:'postpone'}).error,'conflict');
  assert.equal(act({...plan,dueAt:new Date(day*499).toISOString()}).error,'invalid');
  assert.equal(act({...plan,dueAt:new Date(day*531).toISOString()}).error,'invalid');
  assert.equal(act({...plan,consent:false}).error,'invalid');
  assert.equal(act({...plan,reward:1}).error,'invalid');
  assert.equal(act({...plan,proposalId:'a'.repeat(32)}).error,'conflict');
  const confirm={...plan,dueAt:new Date(day*502).toISOString()};
  const saved=act(confirm);
  assert.equal(saved.plan.status,'confirmed');
  assert.equal(saved.scheduleChanged,false);
  restart();
  assert.deepEqual(act(confirm),saved);
  assert.deepEqual(act({action:'list'}).plan,saved.plan);
  const postpone={...plan,decision:'postpone',revision:saved.revision};
  const delayed=act(postpone);
  assert.equal(delayed.plan.status,'postponed');
  assert.equal(Date.parse(delayed.plan.dueAt),day*503);
  assert.deepEqual(act(postpone),delayed);
  assert.equal(act(confirm).error,'conflict');
  const withdraw={...plan,decision:'withdraw',revision:delayed.revision};
  const cleared=act(withdraw);
  assert.equal(cleared.plan,null);
  assert.deepEqual(act(withdraw),cleared);
  const next=act({...save,revision:cleared.revision,events:[event(2)]});
  assert.equal(act({...plan,revision:next.revision}).error,'conflict');
  assert.equal(act({action:'list'}).plan,null);
});

test('linked recall date is opt-in evidence only, stale and unavailable evidence cannot confirm',t=>{
  const {act}=practiceStore(t);
  const date=n=>new Date(day*n).toISOString();
  const row={id:'linked',ts:date(1),status:'verified',nextRecallAt:date(499),delayedChecks:[]};
  const snapshot=structuredClone(row);
  let reads=0;
  const opts={...context,readArtifacts(ids){reads++;assert.deepEqual(ids,['linked']);return [row];}};
  const save={...base,action:'save',revision:0,skills:[{id:'B',artifactIds:['linked']}],useArtifacts:true};
  const {revision,proposal}=act(save,opts);
  assert.equal(proposal.reason,'due_review');
  assert.equal(proposal.evidence.nextRecallAt,date(499));
  assert.equal(proposal.evidence.independent,0);
  assert.equal(act({action:'review'},opts).proposal.reason,'first_probe');
  assert.equal(reads,1);
  const request={action:'plan',decision:'confirm',revision,proposalId:proposal.proposalId,useArtifacts:true};
  assert.equal(act(request).error,'unavailable');
  assert.equal(act({...request,useArtifacts:false},opts).error,'conflict');
  row.nextRecallAt=date(498);
  assert.equal(act(request,opts).error,'conflict');
  row.nextRecallAt=date(499);
  const saved=act(request,opts);
  assert.equal(saved.plan.status,'confirmed');
  assert.deepEqual(row,snapshot);
  assert.equal(act({action:'review'},opts).planStale,true);
  assert.equal(act({action:'review',useArtifacts:true},opts).planStale,false);
  const combined={...opts,combined:true};
  const before=reads;
  assert.equal(act({action:'review'},combined).practiceStatus,'unavailable');
  assert.equal(reads,before);
  assert.equal(act({action:'review',useArtifacts:true},combined).practiceStatus,'due');
  assert.equal(reads,before+1);
  row.nextRecallAt=date(501);
  assert.equal(act({action:'review',useArtifacts:true},combined).practiceStatus,'stale');
  assert.equal(act({action:'review',useArtifacts:true},opts).planStale,true);
  assert.equal(act({...request,revision:saved.revision,decision:'postpone'},opts).error,'conflict');
  assert.equal(act({...request,revision:saved.revision,decision:'withdraw'}).plan,null);
});

test('linked access is restricted to target path; even ungraded reference revocation changes proposal',t=>{
  const {act}=practiceStore(t);
  const row={id:'allowed',status:'verified',ts:new Date(day).toISOString()};
  const ctx={...context,readArtifacts(ids){assert.deepEqual(ids,['allowed']);return [row];}};
  const skills=[{id:'A',artifactIds:['allowed']},{id:'B',requires:['A']},{id:'C',artifactIds:['not_requested']}];
  const save=act({...base,skills,action:'save',revision:0,useArtifacts:true},ctx);
  assert.equal(save.ok,true);
  row.status='revoked';
  const confirm={action:'plan',consent:true,decision:'confirm',revision:save.revision,
    useArtifacts:true,proposalId:save.proposal.proposalId};
  assert.equal(act(confirm,ctx).error,'conflict');
  assert.equal(act({action:'list'}).plan,null);
});

test('plan receipts persist once per change; no grade, names, identifiers or replay successes', t=>{
  const dir=mkdtempSync(join(tmpdir(),'sg-practice-receipts-'));
  let db=openStateDb(join(dir,'state.sqlite'));
  t.after(()=>{db.close();rmSync(dir,{recursive:true,force:true});});
  const act=(body,nowMs=context.nowMs)=>knowledgeAction(db,{consent:true,...body},{nowMs});
  const get=()=>readKnowledgeReceipts(db,context.nowMs);
  const changes=()=>db.db.prepare('SELECT total_changes() AS n').get().n;
  assert.deepEqual(get(),[]);
  const graph={action:'save',revision:0,skills:[{id:'privateSkill',name:'Private name'}],targetId:'privateSkill'};
  const saved=act(graph);
  assert.deepEqual(get(),[]);
  const confirm={action:'plan',decision:'confirm',revision:saved.revision,proposalId:saved.proposal.proposalId};
  assert.equal(act(confirm,context.nowMs-1).error,'conflict');
  assert.equal(act({...confirm,proposalId:'0'.repeat(32)}).error,'conflict');
  assert.equal(act({...confirm,atMs:42}).error,'invalid');
  assert.deepEqual(get(),[]);
  const confirmed=act(confirm);
  const writes=changes();
  assert.deepEqual(act(confirm),confirmed);
  assert.equal(act(confirm,context.nowMs-1).error,'conflict');
  assert.equal(act({action:'review'}).scheduleChanged,false);
  assert.equal(act({action:'list'}).receipts,undefined);
  const [first]=get();
  assert.equal(first.current,true);
  assert.deepEqual(Object.keys(first).sort(),['atMs','current','decision','id']);
  assert.equal(changes(),writes);
  assert.throws(()=>readKnowledgeReceipts(db,context.nowMs-1),/unavailable/);
  db.close();db=openStateDb(join(dir,'state.sqlite'));
  assert.deepEqual(get(),[first]);
  const postpone={...confirm,decision:'postpone',revision:confirmed.revision};
  const delayed=act(postpone);
  assert.deepEqual(act(postpone),delayed);
  assert.equal(act(confirm).error,'conflict');
  assert.deepEqual(get().map(r=>[r.decision,r.current]),[['postpone',true],['confirm',false]]);
  const withdraw={...confirm,decision:'withdraw',revision:delayed.revision};
  const released=act(withdraw);
  assert.deepEqual(act(withdraw),released);
  assert.equal(get().length,3);
  assert.ok(get().every(r=>!r.current));
  const raw=db.getJson('knowledge-tracking-v1').receipts;
  assert.deepEqual(raw.map(r=>[r.source,r.reason,r.outcome,r.revision]),[
    ['knowledge','first_probe','confirmed',2],['knowledge','user_request','postponed',3],
    ['knowledge','user_request','withdrawn',4],
  ]);
  assert.equal(JSON.stringify(raw).includes(confirm.proposalId),false);
  assert.doesNotMatch(JSON.stringify(raw),/privateSkill|Private name|artifact|passed|grade|title|dueAt/);
  assert.equal(act({action:'clear',revision:released.revision}).ok,true);
  assert.deepEqual(get(),[]);
  assert.equal(db.getJson('knowledge-tracking-v1').receipts,undefined);
});

test('receipt history is bounded; SQLite rollback and malformed history never fabricate confirmation',t=>{
  const dir=mkdtempSync(join(tmpdir(),'sg-receipt-rollbacks-'));
  const db=openStateDb(join(dir,'state.sqlite'));
  t.after(()=>{db.close();rmSync(dir,{recursive:true,force:true});});
  const act=(body,store=db)=>knowledgeAction(store,{consent:true,...body},context);
  const saved=act({...base,action:'save',revision:0});
  const intent={action:'plan',decision:'confirm',proposalId:saved.proposal.proposalId,revision:saved.revision};
  const broken={...db,setJson(k,value){db.setJson(k,value);throw Error('synthetic write failure');}};
  assert.equal(act(intent,broken).error,'unavailable');
  assert.deepEqual(readKnowledgeReceipts(db),[]);
  assert.equal(act({action:'list'}).plan,null);
  for (let i=0;i<22;i++){
    const result=act({...intent,revision:i+1,dueAt:new Date(context.nowMs+1000*(i+1)).toISOString()});
    assert.equal(result.revision,i+2);
  }
  const rows=readKnowledgeReceipts(db);
  assert.equal(rows.length,20);
  assert.equal(rows.filter(r=>r.current).length,1);
  const key='knowledge-tracking-v1';
  const record=db.getJson(key);
  delete record.receipts;
  assert.deepEqual(readKnowledgeReceipts({getJson:()=>record}),[]);
  const corrupt={getJson:()=>({...record,receipts:[{...rows[0],reason:'private'}]})};
  assert.throws(()=>readKnowledgeReceipts(corrupt),/unavailable/);
  const changed=act({...base,action:'save',revision:23});
  assert.equal(changed.plan,null);
  assert.ok(readKnowledgeReceipts(db).every(r=>!r.current));
});

test('combined knowledge arbitration uses a confirmed date, not an inline or immediately due suggestion',t=>{
  const {act,restart}=practiceStore(t);
  const {revision,proposal}=act({...base,action:'save',revision:0});
  const status=(nowMs=context.nowMs,body={action:'review'})=>act(body,{combined:true,nowMs}).practiceStatus;
  assert.equal(status(),'unconfirmed');
  const plan={action:'plan',proposalId:proposal.proposalId,revision,decision:'confirm'};
  const saved=act(plan);
  assert.equal(status(),'due');
  assert.equal(status(context.nowMs-1),'unavailable');
  assert.equal(status(context.nowMs,base),'unconfirmed');
  assert.equal('practiceStatus' in act({action:'review'}),false);
  const delayed=act({...plan,revision:saved.revision,decision:'postpone'});
  restart();
  const snapshot=act({action:'list'});
  const cutoff=Date.parse(delayed.plan.dueAt);
  assert.equal(status(cutoff-1),'future');
  assert.equal(status(cutoff),'due');
  assert.deepEqual(act({action:'list'}),snapshot);
  assert.equal(act({...plan,revision:delayed.revision,decision:'withdraw'}).ok,true);
  assert.equal(status(),'unconfirmed');
});
