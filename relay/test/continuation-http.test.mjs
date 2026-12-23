import test from 'node:test';import assert from 'node:assert/strict';import http from 'node:http';import {randomBytes,randomUUID} from 'node:crypto';
import {mkdtempSync, rmdirSync, unlinkSync, existsSync} from 'node:fs';
import {tmpdir} from 'node:os';import {join} from 'node:path';
import {setTimeout as pause} from 'node:timers/promises';
import {createRelay,relayFromEnv}from'../src/server.mjs';
import {openDb}from'../src/db.mjs';import{expectedSignature}from'../src/auth.mjs';
import{createContinuationEndpoint}from'../src/continuation-http.mjs';import{openContinuation,sealContinuation}from'../src/continuation-codec.mjs';
test('frozen cross-language AES-GCM/HKDF vector (test keys only)',()=>{
 const key=Buffer.from('000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f','hex');
 const meta={v:1,handoffId:'sample_h1',attemptId:'a_17',from:'phone',to:'desktop',opId:'o_1',kind:'continuation'};
 const e={iv:'-eQAIos__9goaX3z',ct:'cBjTvTa13b9ST0qqtvJLA7sKNxMVsTVMbu1nnlDM1O2D-T-sPUIZ4aJ4mJ7e7yKToHfxzZFhb2x4JaAiaCfZlakxZ1sy4BuTl4PhwfjPaQ',tag:'doa6TPjY4fM1iZmJLh_MUg'};
 assert.deepEqual(openContinuation(key,meta,e),{challengeId:'fixture17',packVersion:'v1',stage:'practice',help:'none'});
});
test('staged signed loopback port only: disjoint scopes, offer/accept, encrypted transfer and receiver durable acknowledgement',async t=>{
 const db=openDb(':memory:');const task='synthetic_already_used_for_tasks_only_012345';
 assert.equal(createContinuationEndpoint({db}),null);
 const grants=['pc','phone'].map(d=>({deviceId:d,accountId:'F',token:'dedicated_synthetic_handoff_only_01234567_'+d,scopeEpoch:1}));
 assert.throws(()=>createContinuationEndpoint({db,options:{enabled:true,grants},otherTokens:[grants[0].token]}),/invalid_continuation_config/);
 const fn=createContinuationEndpoint({db,options:{enabled:true,grants},otherTokens:[task]});
 const server=http.createServer(async(req,res)=>fn(req,res,{maxBody:16384,readBody:async r=>{const chunks=[];for await(const ch of r)chunks.push(ch);return Buffer.concat(chunks);},
   json:(r,status,b)=>{r.writeHead(status,{'content-type':'application/json'});r.end(JSON.stringify(b));}}));
 await new Promise((res,rej)=>{server.once('error',rej);server.listen(0,'127.0.0.1',res);});t.after(async()=>{await new Promise(res=>server.close(res));db.close();});
 const rpc=async(deviceId,data,key)=>{const token=key??grants.find(g=>g.deviceId===deviceId).token,body=Buffer.from(JSON.stringify(data));
 const timestamp=String(Math.floor(Date.now()/1000)),nonce=randomUUID(),sig=expectedSignature({token,timestamp,nonce,deviceId,body});
 const r=await fetch('http://127.0.0.1:'+server.address().port+'/v1/continuations',{method:'POST',body,headers:{'content-type':'application/json','authorization':'Bearer '+token,
 'x-device-id':deviceId,'x-timestamp':timestamp,'x-nonce':nonce,'x-signature':sig,'x-forwarded-proto':'https'}});return {status:r.status,...await r.json()};};
 assert.equal((await rpc('pc',{action:'status'},task)).status,401);assert.equal((await rpc('pc',{action:'status'})).protocol,1);
 const scopeEpoch=1,handoffId='try1',k=randomBytes(32),offer={handoffId,attemptId:'id1',to:'phone',allowRubric:false,expiresAt:Date.now()+600000};
 const meta={v:1,handoffId,attemptId:'id1',from:'pc',to:'phone',opId:'nonce1',kind:'continuation'};
 const payload={challengeId:'c7',packVersion:'v1',help:'hint',stage:'followup'},envelope=sealContinuation(k,meta,payload);
 assert.equal((await rpc('pc',{action:'offer',scopeEpoch,offer})).state,'offered');
 assert.equal((await rpc('pc',{action:'send',scopeEpoch,meta,envelope})).status,403);
 assert.equal((await rpc('phone',{action:'accept',scopeEpoch,handoffId,allowRubric:false})).state,'accepted');
 assert.equal((await rpc('pc',{action:'send',scopeEpoch,meta,envelope})).received,false);
 const items=(await rpc('phone',{action:'inbox',scopeEpoch,handoffId})).items;
 assert.deepEqual(openContinuation(k,items[0].meta,items[0].envelope),payload);
 assert.equal((await rpc('pc',{action:'receipts',scopeEpoch,handoffId})).receipts[0].received,false);
 assert.equal((await rpc('phone',{action:'ack',scopeEpoch,handoffId,opId:meta.opId})).received,true);
 assert.equal((await rpc('pc',{action:'receipts',scopeEpoch,handoffId})).receipts[0].received,true);
 assert.equal((await rpc('phone',{action:'disconnect',scopeEpoch})).scopeEpoch,2);
 assert.equal((await rpc('phone',{action:'disconnect',scopeEpoch})).scopeEpoch,2);
 assert.equal((await rpc('pc',{action:'inspect',scopeEpoch,handoffId})).state,'revoked');
});

const taskToken='task_fixture_independent_token_012345678';
const legacyToken='health_fixture_independent_token_0123456';
const pcToken='controller_fixture_non_handoff_token_01';
const h1Grants=['desk','phone','unrelated'].map((deviceId,i)=>({deviceId,accountId:i===2?'G':'F',scopeEpoch:1,token:'handoff_fixture_independent_token_'+i}));
const sharedTasks={enabled:true,grants:[{deviceId:'desk',accountId:'F',scopeEpoch:1,token:taskToken}]};
const h1={enabled:true,grants:h1Grants};
const cfg={deviceTokens:new Map([['desk',legacyToken]]),pcToken,sharedTasks,authFailLimit:0};
async function listen(server){await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});}
async function close(server){await new Promise((resolve,reject)=>server.close(e=>e?reject(e):resolve()));}
async function rpc(server,d,data,{token=h1Grants.find(g=>g.deviceId===d).token,proto='https',route='/v1/continuations'}={}){
 const body=Buffer.from(JSON.stringify(data)),nonce=randomUUID(),timestamp=String(Math.floor(Date.now()/1000));
 const headers={'content-type':'application/json',authorization:'Bearer '+token,'x-device-id':d,'x-timestamp':timestamp,'x-nonce':nonce,
   'x-signature':expectedSignature({token,timestamp,nonce,deviceId:d,body})};
 if(proto!==null)headers['x-forwarded-proto']=proto;
 const r=await fetch('http://127.0.0.1:'+server.address().port+route,{method:'POST',body,headers});
 return {status:r.status,...await r.json()};
}
test('normal Relay defaults off; enabled H1 requires scoped key and TLS proxy, no task/health delegation',async t=>{
 const db=openDb(':memory:');t.after(()=>db.close());
 const disabled=createRelay({db,...cfg});await listen(disabled);
 try{
  assert.equal((await rpc(disabled,'desk',{action:'status'})).status,404);
  assert.equal(db.prepare("SELECT count(*) n FROM sqlite_master WHERE name LIKE 'h1_%'").get().n,0);
  assert.equal((await rpc(disabled,'desk',{action:'status'},{token:taskToken,route:'/v1/shared-tasks'})).protocol,1);
 }finally{await close(disabled);}
 assert.throws(()=>createRelay({db,...cfg,continuations:{...h1,tlsProxyIp:'0.0.0.0'}}),/invalid_continuation_config/);
 for(const token of [taskToken,legacyToken,pcToken]){
  assert.throws(()=>createRelay({db,...cfg,continuations:{enabled:true,grants:[{...h1Grants[0],token}]}}),/invalid_continuation_config/);
 }
 const server=createRelay({db,...cfg,continuations:h1});await listen(server);
 try{
  assert.equal((await rpc(server,'desk',{action:'status'},{proto:null})).error,'secure_transport_required');
  assert.equal((await rpc(server,'desk',{action:'status'},{proto:'http'})).status,403);
  for(const token of [taskToken,legacyToken,pcToken])assert.equal((await rpc(server,'desk',{action:'status'},{token})).status,401);
  assert.equal((await rpc(server,'desk',{action:'status'},{route:'/v1/shared-tasks'})).status,401);
  assert.deepEqual(await rpc(server,'desk',{action:'status'}),{status:200,ok:true,protocol:1,accountId:'F',deviceId:'desk',scopeEpoch:1});
 }finally{await close(server);}
 assert.throws(()=>createRelay({db,...cfg,pcToken:h1Grants[0].token}),/invalid_continuation_config/);
});
test('authorized cancellation before an offline offer prevents late upload and is not a cross-device/account grant',async t=>{
 const db=openDb(':memory:');t.after(()=>db.close());const server=createRelay({db,...cfg,continuations:h1});await listen(server);
 try{
  const scopeEpoch=1,handoffId='queuedBeforeOffline',offer={handoffId,attemptId:'attempt_cancel',to:'phone',allowRubric:false,expiresAt:Date.now()+600000};
  const cancel={action:'revoke',scopeEpoch,handoffId};
  for(let i=0;i<2;i++)assert.deepEqual(await rpc(server,'desk',cancel),{status:200,ok:true,state:'revoked'});
  assert.equal((await rpc(server,'desk',{action:'offer',scopeEpoch,offer})).error,'handoff_id_reserved');
  assert.equal((await rpc(server,'phone',{action:'inspect',scopeEpoch,handoffId})).status,403);
  const reverse={action:'offer',scopeEpoch,offer:{...offer,to:'desk'}};
  assert.equal((await rpc(server,'phone',reverse)).state,'offered');
  assert.equal((await rpc(server,'unrelated',cancel)).state,'revoked');
  assert.equal((await rpc(server,'phone',{action:'inspect',scopeEpoch,handoffId})).state,'offered');
  assert.equal((await rpc(server,'desk',{...cancel,scopeEpoch:3})).status,409);
 }finally{await close(server);}
});
test('real env/reopen: disconnect receipt cannot reactivate old grant; operator omission purges ciphertext',async t=>{
 const dir=mkdtempSync(join(tmpdir(),'studyguard-h1-fixture-')),file=join(dir,'relay.sqlite');
 t.after(()=>{for(const suffix of ['', '-wal','-shm'])if(existsSync(file+suffix))unlinkSync(file+suffix);rmdirSync(dir);});
 const before={RELAY_DB:file,RELAY_CONTINUATION_GRANTS:JSON.stringify(h1Grants)};
 const disabled=relayFromEnv(before);
 await listen(disabled.server);
 try{assert.equal((await rpc(disabled.server,'desk',{action:'status'})).status,404);}
 finally{await close(disabled.server);disabled.db.close();}
 const env={...before,RELAY_CONTINUATIONS_ENABLED:'1'};
 const begin=relayFromEnv(env);await listen(begin.server);
 const scopeEpoch=1,handoffId='disk_retry',b={handoffId,attemptId:'disk_local_ref',to:'phone',allowRubric:false,expiresAt:Date.now()+600000};
 const meta={v:1,handoffId,attemptId:b.attemptId,from:'desk',to:'phone',opId:'transfer_disk',kind:'continuation'};
 const envelope=sealContinuation(randomBytes(32),meta,{challengeId:'fixture',packVersion:'v1',stage:'practice',help:'none'});
 try{
  assert.equal((await rpc(begin.server,'desk',{action:'offer',scopeEpoch,offer:b})).state,'offered');
  assert.equal((await rpc(begin.server,'phone',{action:'accept',scopeEpoch,handoffId,allowRubric:false})).state,'accepted');
  assert.equal((await rpc(begin.server,'desk',{action:'send',scopeEpoch,meta,envelope})).status,200);
  assert.equal(begin.db.prepare('SELECT count(*) n FROM h1_msg WHERE body IS NOT NULL').get().n,1);
 }finally{await close(begin.server);begin.db.close();}
 const omission=relayFromEnv({...env,RELAY_CONTINUATION_GRANTS:JSON.stringify([h1Grants[0],h1Grants[2]])});
 await listen(omission.server);
 try{
  assert.equal((await rpc(omission.server,'phone',{action:'status'})).status,401);
  assert.equal((await rpc(omission.server,'desk',{action:'inspect',scopeEpoch,handoffId})).state,'revoked');
  assert.equal(omission.db.prepare('SELECT count(*) n FROM h1_msg').get().n,0);
 }finally{await close(omission.server);omission.db.close();}
 const again=relayFromEnv(env);await listen(again.server);
 try{
  assert.equal((await rpc(again.server,'phone',{action:'status'})).status,403);
  assert.equal((await rpc(again.server,'phone',{action:'disconnect',scopeEpoch})).scopeEpoch,2);
  assert.equal((await rpc(again.server,'desk',{action:'offer',scopeEpoch,offer:{...b,handoffId:'again'}})).status,403);
 }finally{await close(again.server);again.db.close();}
});
test('normal Relay maintenance expires and deletes queued ciphertext without HTTP traffic',async t=>{
 const db=openDb(':memory:');t.after(()=>db.close());let now=Date.now();
 const server=createRelay({db,...cfg,continuations:{...h1,now:()=>now,maintenanceMs:5}});await listen(server);
 try{
  const scopeEpoch=1,handoffId='timed_purge',attemptId='timed_attempt',offer={handoffId,attemptId,to:'phone',allowRubric:false,expiresAt:now+1000};
  const meta={v:1,handoffId,attemptId,from:'desk',to:'phone',opId:'timed_message',kind:'continuation'};
  const envelope=sealContinuation(randomBytes(32),meta,{challengeId:'fixture',packVersion:'v1',stage:'practice',help:'none'});
  await rpc(server,'desk',{action:'offer',scopeEpoch,offer});
  await rpc(server,'phone',{action:'accept',scopeEpoch,handoffId,allowRubric:false});
  await rpc(server,'desk',{action:'send',scopeEpoch,meta,envelope});
  const count=()=>db.prepare('SELECT count(*) n FROM h1_msg').get().n;
  assert.equal(count(),1);
  now+=1000;
  for(let i=0;i<30&&count();i++)await pause(10);
  assert.equal(count(),0);
  assert.deepEqual({...db.prepare('SELECT attempt,state FROM h1_offers WHERE h=?').get(handoffId)},{attempt:null,state:'expired'});
 }finally{await close(server);}
});
