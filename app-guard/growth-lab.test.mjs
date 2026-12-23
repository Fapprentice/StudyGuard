import test from 'node:test';
import assert from 'node:assert/strict';
import {startLab, checkRecord, advanceLab,caseCard,provenance,DAY} from './ui-modules/growth-lab-core.mjs';
const begin=(o={})=>startLab({id:'synthetic-01',seed:312,route:'rule',mode:'guided',delay:2,retest:true,goal:'可执行的分支',...o},100);
const save=(s,at=110,o={})=>advanceLab(s,{type:'submit',keep:true,answer:'用不同批次复验',help:'none',seen:'new',...o},at);
test('local opt in: practice and wait never contain the held-out card; exact deadline gates',()=>{
 const s=begin();assert.throws(()=>caseCard(s,'transfer'));assert.equal(s.due,null);
 const first=save(s);assert.equal(first.due,110+2*DAY);assert.throws(()=>advanceLab(first,{type:'unlock'},first.due-1));
 const next=advanceLab(first,{type:'unlock'},first.due);
 const one=caseCard(s,'practice'),two=caseCard(next,'transfer');
 assert.notEqual(two.heading,one.heading);assert.notEqual(two.ask,one.ask);assert.notEqual(two.hint,one.hint);
 assert.notEqual(two.rows.length,one.rows.length);assert.ok(two.rows.some(r=>r[3]==='样本矛盾'));
 assert.throws(()=>save(next,first.due-1));const end=save(next,first.due);
 assert.deepEqual(end.practice,first.practice);assert.throws(()=>save(end,first.due));
 assert.match(provenance(end.transfer),/尚未独立评阅/);
});
test('reference exposure, real help and unknown are not equivalent to proof',()=>{
 const one=advanceLab(begin(),{type:'hint'},102);const saved=save(one);
 assert.equal(saved.practice.hint,true);assert.match(provenance(saved.practice),/使用过帮助/);
 for(const cond of [{help:'outside'},{seen:'seen'},{help:'unknown'},{seen:'unknown'}]){
 const saved=save(begin(),110,cond);assert.doesNotMatch(provenance(saved.practice),/自述未见、未用帮助/);
 }
});
test('no-artifact choice and selective deletion physically strip raw text; corrections never rewrite originals',()=>{
 const first=save(begin(),111,{keep:false,answer:'DO NOT PERSIST'});assert.doesNotMatch(JSON.stringify(first),/DO NOT PERSIST/);
 assert.match(provenance(first.practice),/未知/);
 const saved=save(begin());const corrected=advanceLab(saved,{type:'correct',note:'这个方向不适合我'},112);assert.deepEqual(saved.practice,corrected.practice);
 const erased=advanceLab(corrected,{type:'forget',stage:'practice'},113);assert.equal(erased.practice.answer,'');
 assert.equal(erased.practice.material,false);assert.equal(erased.correction,corrected.correction);
 assert.throws(()=>checkRecord({...erased,practice:{...erased.practice,answer:'SECRET'}}));
 assert.throws(()=>checkRecord({...erased,practice:{...erased.practice,material:true}}));
});
test('ordinary-list and non-retest flows do not grant points, start clocks or create the next attempt',()=>{
 const s=begin({mode:'list',retest:false});assert.throws(()=>advanceLab(s,{type:'hint'},103));
 const saved=save(s);assert.equal(saved.phase,'reflect');assert.equal(saved.due,null);assert.throws(()=>caseCard(saved,'transfer'));
 for(const choice of ['continue','change','stop']){const done=advanceLab(saved,{type:'choose',choice},123);assert.equal(done.choice,choice);assert.equal(done.phase,'closed');assert.equal(done.transfer,null);}
 const skip=advanceLab(s,{type:'stop'},123);assert.equal(skip.choice,'stop');assert.equal(skip.practice,null);
});
test('invalid state and unsupported action fail fast',()=>{
 for(const o of [{delay:1},{mode:'foo'},{route:'foo'},{goal:' '},{seed:-2}])assert.throws(()=>begin(o));
 assert.throws(()=>advanceLab(begin(), {type:'whatever'},101));assert.throws(()=>save(begin(),90));
 for(const o of [{help:'invented'},{keep:1},{seen:'X'},{answer:'x'.repeat(1210)}])assert.throws(()=>save(begin(),110,o));
});

