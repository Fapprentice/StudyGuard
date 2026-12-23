import test from 'node:test';
import assert from 'node:assert/strict';
import {startPairs,checkPairs,recordPair,pairState,pairResult,forgetPairBody} from './ui-modules/growth-lab-pairs.mjs';

const D=86400000,A=2000000000000;
const seed=()=>startPairs({direction:'检验例外',minutes:15,days:2,now:A,draw:()=>0,id:'synthetic'});
const event=(r,type,i,at,props={})=>recordPair(r,{type,i,at,...props});
function packet(overrides={}){
  let r=seed();let t=A;
  for(let i=0;i<4;i++){
    r=event(r,'show',i,++t);
    if(overrides.hint===i)r=event(r,'help',i,++t);
    r=event(r,'practice',i,++t,{support:'none',wait:null,burden:0,...overrides.practice?.[i]});
  }
  t+=2*D;
  for(let i=0;i<4;i++){
    r=event(r,'hold',i,++t);
    r=event(r,'answer',i,++t,{body:'合成样本：根据日期划分，遇例外则补查标签。',support:'none',conditions:'same',allowReview:true,...overrides.answer?.[i]});
  }
  for(const i of r.blindOrder){
    if(!pairState(r).rounds[i].answer?.allowReview||overrides.noRate===i)continue;
    const q=pairState(r).rounds[i],marks=q.arm==='挑战'?[1,1,0]:[1,0,0];
    r=event(r,'rate',i,++t,{marks,reasons:['点出判断条件','给出了或欠缺反例','没有指明证据来源'],role:'independent-blind',...overrides.ratings?.[i]});
  }
  return event(r,'choice',-1,++t,{value:'yes'});
}
test('freezes time budget, counterbalanced order, separate held-out items and blinded order',()=>{
  for(const b of [0,1,57,255]){
    const r=startPairs({direction:'方向',minutes:15,days:3,now:A,draw:()=>b,id:'t'});
    const arms=pairState(r).rounds.map(x=>x.arm);
    assert.notEqual(arms[0],arms[1]);assert.equal(arms[1],arms[2]);assert.equal(arms[0],arms[3]);
    assert.equal(new Set(r.order).size,4);assert.equal(new Set(r.blindOrder).size,4);
  }
  assert.throws(()=>checkPairs({...seed(),order:[0,1,0,1]}));
  assert.throws(()=>checkPairs({...seed(),days:0}));
  assert.throws(()=>event(seed(),'show',1,A+1));
});
test('delayed first answer is sealed before third-party review; blanks, self-review and rewriting rejected',()=>{
  let r=seed();const e=(op,i,t,x)=>event(r,op,i,t,x);
  r=e('show',0,A);r=e('practice',0,A,{support:'none',wait:null,burden:0});
  assert.throws(()=>e('hold',0,A+2*D-1));r=e('hold',0,A+2*D);
  assert.throws(()=>e('answer',0,A+2*D,{body:null,allowReview:true,support:'none',conditions:'same'}));
  r=e('answer',0,A+2*D,{body:'观察',allowReview:true,support:'none',conditions:'same'});
  assert.throws(()=>e('answer',0,A+2*D,{body:'后来答案',allowReview:true,support:'none',conditions:'same'}));
  assert.throws(()=>e('rate',0,A+2*D,{marks:[1,1,1],reasons:['1','2','3'],role:'independent-blind'}));
  for(let i=1;i<4;i++)r=e('skip',i,A+2*D);
  assert.throws(()=>e('rate',0,A+2*D,{marks:[1,1,1],reasons:['1','2','3'],role:'self'}));
  assert.throws(()=>e('rate',0,A+2*D,{marks:[1,1,1],reasons:['','2','3'],role:'independent-blind'}));
  assert.equal(pairResult(r).matchedRule,false);assert.equal(pairResult(r).unknown,4);
});
test('candidate signal is narrow; both pairs required, raw pass needs executable branch',()=>{
  const r=packet();assert.equal(pairResult(r).comparable,2);assert.equal(pairResult(r).matchedRule,true);assert.equal(pairResult(r).eligibleToExpand,false);
  assert.equal(pairResult(packet({ratings:{1:{marks:[0,1,1]}}})).comparisons[0].guided.pass,false);
  const same=packet({ratings:{0:{marks:[1,1,0]},3:{marks:[1,1,0]}}});
  assert.equal(pairResult(same).matchedRule,false);
  assert.equal(pairResult(event(r,'choice',-1,r.events.at(-1).at+1,{value:'no'})).matchedRule,false);
});
test('missing or contaminated evidence stays unknown, no zero for refusals',()=>{
  for(const x of [{answer:{2:{body:null,allowReview:false}}},{answer:{2:{support:'help'}}},{answer:{2:{support:'seen'}}},{answer:{2:{conditions:'different'}}},{practice:{2:{support:'outside'}}},{practice:{2:{burden:null}}},{ratings:{2:{marks:[1,null,0]}}},{noRate:2},{hint:2}]){
    const result=pairResult(packet(x));assert.equal(result.comparable,1);assert.equal(result.comparisons[1],null);assert.equal(result.matchedRule,false);
  }
  const r=packet({practice:{2:{burden:3}}});assert.equal(pairResult(r).matchedRule,false);
});
test('withdraw deletes local answer and reasons without erasing other rounds; stale references cannot remain in derived status',()=>{
  const r=packet(),n=forgetPairBody(r,1),q=pairState(n).rounds[1];
  assert.equal(q.answer.body,null);assert.equal(q.answer.allowReview,false);assert.equal(q.rating,null);
  assert.equal(n.events.some(e=>e.i===1&&e.type==='rate'),false);
  assert.equal(pairResult(n).matchedRule,false);assert.equal(pairResult(n).comparable,1);
  assert.throws(()=>forgetPairBody(n,1));assert.equal(pairResult(r).matchedRule,true);
  assert.equal(pairResult(event(r,'dispute',1,r.events.at(-1).at+1)).matchedRule,false);
});
test('stop prevents further edits but enables withdrawal and time cannot move backwards',()=>{
  let r=packet();assert.throws(()=>event(r,'stop',-1,A-1));
  r=event(r,'stop',-1,r.events.at(-1).at+1);assert.equal(pairResult(r).matchedRule,false);
  assert.throws(()=>event(r,'choice',-1,r.events.at(-1).at,{value:'yes'}));assert.equal(pairState(forgetPairBody(r,2)).stopped,true);
});
test('holding an open transfer over budget before resuming is unjudgeable even if the final submission lag matches',()=>{
 const r=packet(),i=0,events=r.events.map(e=>({...e}));
 const ix=events.findIndex(e=>e.i===i&&e.type==='hold');
 for(let j=ix+1;j<events.length;j++)events[j].at+=60000*16;
 const late=checkPairs({...r,events});const result=pairResult(late);
 assert.equal(result.comparable,1);assert.equal(result.unknown,1);assert.equal(result.comparisons[0],null);assert.equal(result.matchedRule,false);
});
