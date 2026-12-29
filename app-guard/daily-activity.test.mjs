import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { openStateDb } from './state-db.mjs';
import { createDailyActivity } from './daily-activity.mjs';
import { createValidTime } from './validtime.mjs';
import { evaluateStudyContext } from './guard-app-classifier.mjs';

function fixture(t) {
  const root = mkdtempSync(path.join(tmpdir(), 'sg-activity-'));
  const file = path.join(root, 'valid.json');
  const now = new Date(2026, 11, 25, 23, 59, 50).getTime();
  t.mock.timers.enable({apis:['Date'], now});
  const db = openStateDb(path.join(root, 'state.sqlite'));
  t.after(() => { db.close(); rmSync(root, {recursive:true,force:true}); });
  const activity = createDailyActivity(db);
  const timer = () => createValidTime({file, archive:activity.archive});
  return {now, activity, timer};
}

test('daily archive closes yesterday’s open bucket once, including on cold restart', t => {
  const {timer, activity} = fixture(t);
  const vt = timer();
  for (let i=0;i<10;i++) vt.tick({dtSec:4,hasInput:true,learning:true,inSession:i<6});
  t.mock.timers.tick(20000);
  const restarted = timer();
  assert.equal(restarted.summary().validSec, 0);
  assert.equal(restarted.settle(), 0);
  assert.equal(timer().settle(), 0);
  const [today, yesterday] = activity.recent(2);
  assert.equal(today.validSec, null);
  assert.equal(yesterday.validSec, 40);
  assert.equal(yesterday.focusSec, 24);
  assert.equal(yesterday.studyHours[23], 40);
  assert.equal(yesterday.entertainSec, null);
  for (let i=0;i<8;i++) restarted.tick({dtSec:4,hasInput:true,learning:true});
  t.mock.timers.tick(86400000);
  assert.equal(restarted.summary().validSec, 0);
  assert.equal(activity.recent(2)[1].validSec, 32);
});

test('replay, overlap, late mobile interval and missing days stay separate from quota', t => {
  const {now, timer, activity} = fixture(t);
  const vt = timer();
  const sample = {start:now-30000,end:now,entertainment:true,state:vt.state(),
    quota:{epoch:1,monthKey:'2026-12',usedSec:60,remainSec:100},
    artifacts:[{ts:new Date(now).toISOString(),status:'verified',autoSettled:true},
      {ts:new Date(now).toISOString(),status:'verified',trustTier:'verified',receipt:{output:{confirmed:true}}}]};
  activity.sample(sample);
  activity.sample(sample);
  assert.equal(activity.recent(1)[0].mobileSec, null);
  const at = new Date(now).toISOString();
  activity.release(at);
  activity.release(at);
  t.mock.timers.tick(30000);
  for (let i=0;i<2;i++) activity.mobile(now-10000,now+17000);
  const [today, yesterday, missing] = activity.recent(3);
  assert.equal(today.mobileSec,7);
  assert.equal(today.validSec,null);
  assert.equal(today.pcSec,null);
  assert.equal(yesterday.validSec,0);
  assert.equal(yesterday.pcSec,30);
  assert.equal(yesterday.observedSec,30);
  assert.equal(yesterday.mobileSec,20);
  assert.equal(yesterday.entertainSec,40);
  assert.equal(yesterday.entertainHours[23],40);
  assert.equal(yesterday.quota.usedSec,60);
  assert.equal(yesterday.verifiedOutputs,1);
  assert.equal(yesterday.autoArtifacts,1);
  assert.equal(yesterday.releaseCount,1);
  assert.equal(missing.entertainSec,null);
  assert.equal(missing.validSec,null);
  for (const end of [null, now, now-100, now+31000, NaN, '123']) {
    assert.throws(()=>activity.mobile(now,end), /interval/);
  }
  assert.throws(()=>activity.sample({...sample,end:now+12000}), /sample/);
  assert.throws(()=>activity.archive({...sample.state,pendingSec:-1}), /seconds/);
  assert.throws(()=>activity.recent(0), /day count/);
  assert.throws(()=>activity.sleep(now,25), /sleep/);
});

test('paused session is not learning evidence and settled minutes cannot pay twice', t => {
  const {now, timer, activity} = fixture(t);
  const activeSession = {questId:'x',endAt:new Date(now+60000).toISOString(),pausedAt:new Date(now).toISOString()};
  assert.equal(evaluateStudyContext({rows:[{name:'other',fg:true}],activeSession}).learning,false);
  const vt = timer();
  for (let i=0;i<15;i++) vt.tick({dtSec:4,learning:true,inSession:true,hasInput:true});
  assert.equal(vt.settle({forceClose:true}),60);
  const restarted = timer();
  assert.equal(restarted.settle({forceClose:true}),0);
  assert.equal(restarted.dropMinute(restarted.summary().minutes[0].m).droppedSec,60);
  assert.equal(activity.recent(1)[0].validSec,0);
  assert.equal(activity.recent(1)[0].focusSec,0);
});

test('core plan locks once per local day, ignores prior and automatic output and counts each quest once', t => {
  const {activity,now,timer} = fixture(t);
  const main = [{id:'a'},{id:'b'},{id:'c',status:'done'}];
  for (const ids of [[],['a','a'],['x'],['c'],null]) assert.equal(activity.lockPlan(ids,main).ok,false);
  assert.equal(activity.lockPlan(['a','b'],main).ok,true);
  assert.equal(activity.lockPlan(['a'],main).ok,false);
  t.mock.timers.tick(5000);
  const output = {questId:'a',status:'verified',trustTier:'verified',receipt:{output:{confirmed:true}},ts:new Date(now+1000).toISOString()};
  const sample = {start:now,end:now+5000,entertainment:false,state:timer().state(),
    quota:{epoch:1,monthKey:'2026-12',usedSec:0,remainSec:60},
    artifacts:[output,output,{...output,questId:'b',ts:new Date(now-1).toISOString()},
      {...output,questId:'b',autoSettled:true},{...output,questId:'b',trustTier:'self_report'}]};
  activity.sample(sample);
  const [row] = activity.recent(1);
  assert.equal(row.planned,2);
  assert.equal(row.completed,1);
  assert.throws(()=>activity.sample({...sample,quota:{usedSec:-1}}),/snapshot/);
  assert.throws(()=>activity.sample({...sample,state:{...sample.state,focusSec:2}}),/focus/);
  t.mock.timers.tick(10000);
  assert.equal(activity.lockPlan(['a'],main).ok,true);

  assert.throws(() => createDailyActivity(null), /store/);
  assert.throws(() => activity.release('not-a-date'), /invalid release time/);
  assert.throws(() => activity.release(new Date(Date.now() + 60_000).toISOString()), /invalid release time/);
});

test('PC charge details separate elapsed time, weighted usage and actual debits once per sample', t => {
  const {activity,now}=fixture(t);
  const charge = {app:'game',kind:'app',mult:2,usedSec:8,debitedSec:3};
  const sample = {start:now-4000,end:now,entertainment:true,artifacts:[],charge,
    quota:{epoch:1,monthKey:'2026-12',usedSec:8,remainSec:0}};
  activity.sample(sample);
  activity.sample(sample);
  assert.deepEqual(activity.todayCharges().charges,[{...charge,hour:23,epoch:1,durationMs:4000}]);
  assert.equal(activity.recent(1)[0].pcSec,4);
  assert.throws(()=>activity.sample({...sample,entertainment:false}),/invalid PC charge/);
  assert.throws(()=>activity.sample({...sample,charge:{...charge,debitedSec:9}}),/invalid PC charge/);
  t.mock.timers.tick(4000);
  activity.sample({...sample,start:now,end:now+4000,charge:null,entertainment:false,unknownPage:true});
  assert.equal(activity.todayCharges().unknownPageSec,4);
  assert.equal(activity.recent(1)[0].pcSec,4);
});
