import test from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openStateDb } from './state-db.mjs';
import assert from 'node:assert/strict';
import { createTutorPractice } from './tutor-practice.mjs';

const now=1000000;
const start={action:'start',consent:true};
const request=({token,revision},action,extra={})=>({consent:true,token,revision,action,...extra});
const select=({fixture:{rows,threshold}},match=(a,b)=>a>=b)=>rows.filter(r=>match(r.value,threshold)).map(r=>r.id);
const submit=(s,ids=select(s),external=false)=>request(s,'submit',{ids,external});

test('two distinct wrong attempts, one adaptive hint, explicit solution, then one unprompted transfer',()=>{
  const tutor=createTutorPractice();
  const s=tutor(start,now);
  assert.equal(s.attempts,0);
  assert.equal(s.external,null);
  for (const a of ['hint','solution','transfer']) assert.equal(tutor(request(s,a),now).error,'conflict');
  const strict=select(s,(a,b)=>a>b);
  const first=tutor(submit(s,strict),now);
  assert.equal(first.correct,false);
  assert.equal(first.canHint,true);
  assert.equal(tutor(request(first,'solution'),now).error,'conflict');
  const hint=tutor(request(first,'hint'),now);
  assert.match(hint.hint,/边界/);
  assert.equal(hint.helped,true);
  assert.equal(hint.solution,null);
  assert.equal(tutor(request(hint,'hint'),now).error,'conflict');
  assert.equal(tutor(submit(hint,[...strict].reverse(),true),now).error,'conflict');
  assert.deepEqual(tutor(start,now),hint);
  const second=tutor(submit(hint,select(s,(a,b)=>a<b),true),now);
  assert.equal(second.canSolution,true);
  assert.equal(second.solution,null);
  assert.equal(tutor(submit(second),now).error,'conflict');
  const solved=tutor(request(second,'solution'),now);
  assert.ok(solved.solution.includes(select(s).join('、')));
  assert.equal(solved.correct,false);
  assert.equal(tutor(request(solved,'solution'),now).error,'conflict');
  const transfer=tutor(request(solved,'transfer'),now);
  assert.deepEqual(transfer.practice,{correct:false,external:true,helped:true});
  assert.notEqual(transfer.fixture.field,s.fixture.field);
  assert.notEqual(transfer.fixture.threshold,s.fixture.threshold);
  assert.notEqual(select(transfer).length,select(s).length);
  assert.equal(transfer.attempts,0);
  assert.equal(transfer.solution,null);
  assert.equal(transfer.hint,null);
  assert.equal(transfer.correct,null);
  assert.equal(transfer.helped,false);
  assert.equal(transfer.external,null);
  for (const action of ['hint','solution','transfer']) assert.equal(tutor(request(transfer,action),now).error,'conflict');
  assert.equal(tutor(submit(transfer,select(s)),now).error,'invalid');
  const done=tutor(submit(transfer,select(transfer).reverse()),now);
  assert.equal(done.stage,'done');
  assert.equal(done.correct,true);
  assert.equal(done.external,false);
  assert.equal(done.canSubmit,false);
  assert.equal(tutor(submit(done),now).error,'conflict');
  assert.deepEqual(tutor(request(done,'end'),now),{ok:true,stage:'ended'});
});

test('first success skips wrong guesses; transfer support is separate, wrong result remains wrong',()=>{
  const tutor=createTutorPractice();
  const s=tutor(start,now);
  const pass=tutor(submit(s),now);
  assert.equal(pass.canTransfer,true);
  assert.equal(pass.canHint,false);
  assert.equal(pass.canSolution,false);
  const transfer=tutor(request(pass,'transfer'),now);
  assert.deepEqual(transfer.practice,{correct:true,helped:false,external:false});
  const done=tutor(submit(transfer,select(transfer).slice(1),true),now);
  assert.equal(done.correct,false);
  assert.equal(done.external,true);
  assert.equal(done.helped,false);
  assert.equal(done.stage,'done');
  tutor.clear();
});

test('false positives and omissions produce different clues; external aid sticks across attempts',()=>{
  const tutor=createTutorPractice();
  for (const [fn,re] of [[(a,b)=>a<b,/低于/],[(a,b)=>a===b,/漏掉/]]) {
    const s=tutor(start,now);
    const wrong=tutor(submit(s,select(s,fn)),now);
    assert.match(tutor(request(wrong,'hint'),now).hint,re);
    tutor.clear();
  }
  const s=tutor(start,now);
  const wrong=tutor(submit(s,select(s).slice(1),true),now);
  assert.equal(tutor(request(wrong,'hint'),now).error,'conflict');
  const corrected=tutor(submit(wrong),now);
  assert.equal(corrected.external,true);
  assert.equal(corrected.correct,true);
  assert.equal(corrected.helped,false);
  tutor.clear();
});

test('malformed, duplicate, stale and expired actions cannot advance or reset the single bounded session',()=>{
  const tutor=createTutorPractice();
  const s=tutor(start,now);
  const valid=submit(s);
  for (const extra of [{consent:false},{ids:[]},{ids:['O1','O1']},{ids:['O9']},{ids:['=1+1']},
    {ids:[null]},{external:undefined},{external:1},{message:'text'},{revision:0.5},{action:'read'}]) {
    assert.equal(tutor({...valid,...extra},now).error,'invalid');
  }
  s.fixture.rows.length=0;
  assert.equal(tutor(start,now).fixture.rows.length,6);
  const pass=tutor(valid,now+1);
  assert.equal(pass.correct,true);
  assert.equal(tutor(valid,now+2).error,'conflict');
  assert.equal(tutor(request(pass,'end'),now).error,'conflict');
  assert.deepEqual(tutor(start,now+899999),pass);
  assert.equal(tutor(request(pass,'transfer'),now+900000).error,'conflict');
  const next=tutor(start,now+900000);
  assert.notEqual(next.token,s.token);
  tutor.clear();
  assert.equal(tutor(submit(next),now+900001).error,'conflict');
  assert.equal(createTutorPractice()(valid,now+1).error,'conflict');
});

const day=86400000, key='tutor-delayed-v1';
const delayed=(verb,view,extra={})=>({consent:true,delayedConsent:true,action:'delayed-'+verb,
  ...(view?{delayedRevision:view.delayedRevision}:{}),...extra});
function store(t) {
  const dir=mkdtempSync(join(tmpdir(),'sg-tutor-'));
  const file=join(dir,'test.sqlite');
  let db=openStateDb(file), tutor=createTutorPractice();
  t.after(()=>{tutor.clear();db.close();rmSync(dir,{recursive:true,force:true});});
  return {
    restart(){tutor.clear();db.close();db=openStateDb(file);tutor=createTutorPractice();},
    raw:()=>db.getJson(key),
    set:value=>db.setJson(key,value),
    act:(body,at=now)=>tutor(body,at,db),
    fail:(body,at=now)=>tutor(body,at,{...db,setJson(k,v){db.setJson(k,v);throw new Error('write failed');}}),
  };
}
function enrollRequest(act) {
  const first=act(start);
  const transfer=act(request(act(submit(first)),'transfer'));
  const done=act(submit(transfer));
  assert.equal(done.stage,'done');
  return delayed('enroll',act(delayed('status')),{token:done.token,revision:done.revision});
}

test('delayed opt-in requires completed transfer, trusted time and CAS; rolls back failed writes',t=>{
  const {act,raw,fail}=store(t);
  const first=act(start);
  const status=act(delayed('status'));
  assert.equal(status.status,'none');
  assert.equal(act(delayed('enroll',status,{token:first.token,revision:first.revision})).error,'conflict');
  const body=enrollRequest(act);
  for (const patch of [{delayedConsent:false},{consent:false},{saved:0},{prompt:'text'},{ids:['O1']}]) {
    assert.equal(act({...body,...patch}).error,'invalid');
  }
  assert.equal(raw(),null);
  assert.equal(fail(body).error,'unavailable');
  assert.equal(raw(),null);
  const saved=act(body);
  assert.deepEqual(raw(),{revision:1,saved:now});
  assert.equal(saved.status,'waiting');
  assert.equal(saved.correct,null);
  assert.equal(Date.parse(saved.dueAt),now+day);
  assert.equal(Date.parse(saved.expiresAt),now+14*day);
  assert.equal(act(body).error,'conflict');
  assert.equal(act(delayed('launch',saved),now+day-1).error,'conflict');
  assert.equal(act(delayed('status'),now-1).error,'conflict');
  const erased=act(delayed('clear',saved));
  assert.equal(erased.status,'none');
  assert.equal(erased.correct,null);
  assert.deepEqual(raw(),{revision:2});
  assert.equal(act({...body,delayedRevision:2}).error,'conflict');
});

test('delayed challenge resumes exactly once across SQLite restart; grades only selected IDs and stores no answers',t=>{
  const {act,restart,raw}=store(t);
  const saved=act(enrollRequest(act));
  restart();
  const at=now+day;
  const due=act(delayed('status'),at);
  assert.equal(due.status,'due');
  assert.equal(due.fixture,null);
  assert.equal(due.delayedRevision,saved.delayedRevision);
  const active=act(delayed('launch',due),at);
  assert.equal(active.status,'active');
  assert.ok(active.fixture.threshold>=320);
  assert.ok(active.fixture.rows.every(r=>r.id.startsWith('D')));
  assert.equal('hint' in active || 'solution' in active,false);
  assert.deepEqual(Object.keys(raw()).sort(),['launched','revision','saved','seed']);
  restart();
  assert.equal(act(delayed('status'),at-1).error,'conflict');
  assert.deepEqual(act(delayed('status'),at),active);
  assert.equal(act(delayed('launch',active),at).error,'conflict');
  const body=delayed('submit',active,{ids:select(active).reverse(),external:true});
  for (const ids of [[],['O1'],[body.ids[0],body.ids[0]],['=SUM()']]) {
    assert.equal(act({...body,ids},at).error,'invalid');
  }
  assert.equal(act({...body,external:'yes'},at).error,'invalid');
  const done=act(body,at+1);
  assert.equal(done.status,'done');
  assert.equal(done.correct,true);
  assert.equal(done.external,true);
  assert.equal(done.fixture,null);
  const {attempt,...result}=raw();
  assert.match(attempt,/^[0-9a-f]{32}$/);
  assert.deepEqual(result,{revision:3,saved:now,launched:at,submitted:at+1,correct:true,external:true});
  restart();
  assert.deepEqual(act(delayed('status'),at+2),done);
  assert.equal(act(body,at+2).error,'conflict');
  assert.equal(act({...body,delayedRevision:3},at+2).error,'conflict');
  assert.equal(act(delayed('clear',saved),at+2).error,'conflict');
  assert.equal(act(delayed('clear',done),at+2).status,'none');
  assert.deepEqual(raw(),{revision:4});
});

test('expiration is ungraded, no write on read; corrupt timestamps fail closed',t=>{
  const {act,raw,set}=store(t);
  const saved=act(enrollRequest(act));
  const active=act(delayed('launch',saved),now+day);
  const snapshot=raw();
  const end=now+14*day;
  const expired=act(delayed('status'),end);
  assert.equal(expired.status,'expired');
  assert.equal(expired.correct,null);
  assert.equal(expired.fixture,null);
  const body=delayed('submit',active,{ids:select(active),external:false});
  assert.equal(act(body,end).error,'conflict');
  assert.equal(act(body,end-1).error,'conflict');
  assert.deepEqual(raw(),snapshot);
  set({...snapshot,launched:now});
  assert.equal(act(delayed('status'),end).error,'unavailable');
});

test('incorrect unsupported delayed example stays separate from unattempted',t=>{
  const {act}=store(t);
  const saved=act(enrollRequest(act));
  const active=act(delayed('launch',saved),now+day);
  const miss=act(delayed('submit',active,{ids:select(active,(a,b)=>a>b),external:false}),now+14*day-1);
  assert.equal(miss.correct,false);
  assert.equal(miss.external,false);
  assert.equal(miss.status,'done');
});

const evidence=(view,verb='evidence')=>delayed(verb,view,
  verb==='evidence'?{evidenceConsent:true}:{evidenceConsent:true,binding:view.binding});
const gradedAt=now+day+100;
function graded(t,correct=true,external=false) {
  const db=store(t);
  const saved=db.act(enrollRequest(db.act));
  const active=db.act(delayed('launch',saved),now+day);
  const ids=correct?select(active):select(active,(a,b)=>a>b);
  const done=db.act(delayed('submit',active,{ids,external}),gradedAt);
  assert.equal(done.status,'done');
  return {...db,done};
}

test('evidence is explicit, scoped to one built-in predicate and removed atomically with its source',t=>{
  const {act,raw,done,restart}=graded(t);
  const before=raw();
  assert.equal('archived' in before,false);
  const view=act(evidence(done),gradedAt);
  assert.equal(view.status,'eligible');
  assert.equal(view.skillId,'row_gte_threshold');
  assert.equal(view.skillName,'按数值大于或等于阈值选行');
  assert.equal(view.archivedAt,null);
  assert.equal(view.submittedAt,new Date(gradedAt).toISOString());
  assert.match(view.binding,/^[a-f0-9]{32}$/);
  assert.equal(JSON.stringify(view).includes(before.attempt),false);
  assert.deepEqual(raw(),before);
  const body=evidence(view,'archive');
  for (const patch of [{consent:false},{delayedConsent:false},{evidenceConsent:false},{binding:null},
    {skillId:'row_gte_threshold'},{skillName:'other'},{correct:true},{external:false},{ids:['O1']},{now:0}]) {
    assert.equal(act({...body,...patch},gradedAt).error,'invalid');
  }
  assert.equal(act({...evidence(done),evidenceConsent:false},gradedAt).error,'invalid');
  assert.equal(act(body,gradedAt-1).error,'conflict');
  const saved=act(body,gradedAt+1);
  assert.equal(saved.status,'archived');
  assert.equal(saved.archivedAt,new Date(gradedAt+1).toISOString());
  assert.deepEqual(raw(),{...before,revision:4,archived:gradedAt+1});
  assert.notEqual(view.binding,saved.binding);
  assert.equal(act(body,gradedAt+1).error,'conflict');
  assert.equal(act(evidence(saved,'archive'),gradedAt+1).error,'conflict');
  assert.equal(act(delayed('clear',done),gradedAt+1).error,'conflict');
  restart();
  assert.deepEqual(act(evidence(saved),gradedAt+2),saved);
  assert.equal(act(evidence(saved),gradedAt).error,'conflict');
  const withdrawn=act(evidence(saved,'withdraw'),gradedAt+3);
  assert.equal(withdrawn.status,'eligible');
  assert.deepEqual(raw(),{...before,revision:5});
  assert.equal(act({...body,delayedRevision:5},gradedAt+3).error,'conflict');
  const again=act(evidence(withdrawn,'archive'),gradedAt+3);
  assert.equal(again.status,'archived');
  assert.equal(act(delayed('clear',again),gradedAt+4).status,'none');
  assert.deepEqual(raw(),{revision:7});
  assert.equal(act(evidence(again),gradedAt+4).error,'conflict');
});

test('cross-attempt, assisted, wrong, legacy, corrupt and expired results cannot be archived',t=>{
  const first=graded(t);
  const eligible=first.act(evidence(first.done),gradedAt);
  const body=evidence(eligible,'archive');
  const other=graded(t);
  assert.equal(other.act(body,gradedAt).error,'conflict');
  for (const [correct,external] of [[true,true],[false,false],[false,true]]) {
    const {act,raw,done}=graded(t,correct,external);
    const view=act(evidence(done),gradedAt);
    assert.equal(view.status,'ineligible');
    assert.equal(view.binding,null);
    assert.equal(act(body,gradedAt).error,'conflict');
    assert.equal('archived' in raw(),false);
  }
  const legacy=other.raw();
  delete legacy.attempt;
  other.set(legacy);
  assert.equal(other.act(evidence(other.done),gradedAt).status,'unavailable');
  assert.equal(other.act(body,gradedAt).error,'conflict');
  other.set({...legacy,archived:gradedAt});
  assert.equal(other.act(evidence(other.done),gradedAt).error,'unavailable');
  const expiry=now+14*day;
  assert.equal(first.act(body,expiry).error,'conflict');
  assert.equal(first.act(evidence(first.done),expiry).status,'expired');
  assert.equal(first.act(body,expiry-1).error,'conflict');
});

test('archive fails atomically; expiry blocks a new archive, not withdrawal',t=>{
  const {act,done,raw,fail}=graded(t);
  const body=evidence(act(evidence(done),gradedAt),'archive');
  const before=raw();
  assert.equal(fail(body,gradedAt).error,'unavailable');
  assert.deepEqual(raw(),before);
  const saved=act(body,gradedAt);
  const later=now+15*day;
  assert.equal(act(evidence(saved),later).status,'archived');
  const withdrawn=act(evidence(saved,'withdraw'),later);
  assert.equal(withdrawn.status,'expired');
  assert.equal(withdrawn.binding,null);
  assert.equal('archived' in raw(),false);
});
