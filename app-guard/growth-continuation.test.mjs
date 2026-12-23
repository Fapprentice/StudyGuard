import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {createCipheriv,createDecipheriv,randomBytes} from 'node:crypto';
import {mkdtempSync,rmSync,readFileSync} from 'node:fs';
import os from 'node:os';import path from 'node:path';
import {growthContinuationStore,PACK,CASES} from './growth-continuation-core.mjs';
import {handoffWire} from './growth-continuation-wire.mjs';
import {openContinuation} from './growth-continuation-codec.mjs';
import {openDb} from '../relay/src/db.mjs';
import {createContinuationEndpoint} from '../relay/src/continuation-http.mjs';
function fakeProtectedStore(){const key=randomBytes(32);return{getMode:()=>'dpapi',encryptString(s){const iv=randomBytes(12),c=createCipheriv('aes-256-gcm',key,iv),bytes=Buffer.concat([c.update(s),c.final()]);return 'enc:v1:'+Buffer.concat([iv,c.getAuthTag(),bytes]).toString('base64');},decryptString(x){const b=Buffer.from(x.slice(7),'base64'),c=createDecipheriv('aes-256-gcm',key,b.subarray(0,12));c.setAuthTag(b.subarray(12,28));return Buffer.concat([c.update(b.subarray(28)),c.final()]).toString();}};}
import {ordinarySeed,ordinaryText,ordinaryValid} from './ui-modules/growth-h1-ordinary.mjs';
import {startLab,caseCard} from './ui-modules/growth-lab-core.mjs';
test('ordinary bridge references exact started case and stage and refuses private/blinded inputs',()=>{for(const route of ['counter','rule'])for(const seed of [0,0xffffffff,0x179e23ed]){const s=startLab({id:'localtest-of-same-case',seed,route,mode:'list',delay:2,retest:true,goal:'PRIVATE_SELF_GOAL'},10);const x=ordinarySeed(s,20),c=caseCard(s,'practice'),text=ordinaryText(x);assert.equal(x.attemptId,s.id);assert(text.includes(c.ask));assert(text.includes(c.probes[1].join(' · ')));assert(!JSON.stringify(x).includes(s.goal));assert(!text.includes(c.review));}assert(!ordinaryValid({packVersion:'pocket-local-1',challengeId:'prule-a'}));assert.equal(ordinaryText({packVersion:'pocket-local-1',challengeId:'rule-a',stage:'waiting'}).includes('模拟包装'),false);});
test('H1 Windows: frozen traffic interoperates; rejects wrong key',()=>{
 const k=Buffer.from('000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f','hex'),m={v:1,handoffId:'sample_h1',attemptId:'a_17',from:'phone',to:'desktop',opId:'o_1',kind:'continuation'},e={iv:'-eQAIos__9goaX3z',ct:'cBjTvTa13b9ST0qqtvJLA7sKNxMVsTVMbu1nnlDM1O2D-T-sPUIZ4aJ4mJ7e7yKToHfxzZFhb2x4JaAiaCfZlakxZ1sy4BuTl4PhwfjPaQ',tag:'doa6TPjY4fM1iZmJLh_MUg'};
 assert.equal(openContinuation(k,m,e).challengeId,'fixture17');assert.throws(()=>openContinuation(randomBytes(32),m,e));assert.deepEqual(Object.keys(CASES),['source-count','route-plan','compare-cost']);
});
test('H1 real signed local HTTP + encrypted local caches: pair, two consents, local work offline, ack-after-durable, lost ACK, dual first conflict, revocation without erasing independent work',async t=>{
 const tmp=mkdtempSync(path.join(os.tmpdir(),'sg-h1-client-')),db=openDb(':memory:'),events=[],grants=['windows','phone'].map(deviceId=>({accountId:'demo',deviceId,scopeEpoch:1,token:'H1dedicatedGrantTo_'+deviceId+'_00001111222233334444'}));const ep=createContinuationEndpoint({db,options:{enabled:true,grants}});
 // The fixture listener binds only 127.0.0.1; emulate TLS already terminated on this exact trusted proxy.
 const fixtureTls=(req)=>{req.headers['x-forwarded-proto']='https';return req;};
 const server=http.createServer((req,res)=>ep(fixtureTls(req),res,{maxBody:16384,readBody:async r=>{const a=[];for await(const b of r)a.push(b);const bytes=Buffer.concat(a);events.push(bytes.toString());return bytes;},json:(r,s,b)=>{r.writeHead(s,{'content-type':'application/json'});r.end(JSON.stringify(b));}}));
 await new Promise((a,b)=>{server.once('error',b);server.listen(0,'127.0.0.1',a);});
 const endpoint='http://127.0.0.1:'+server.address().port,stores=grants.map(()=>fakeProtectedStore()),files=grants.map(g=>path.join(tmp,g.deviceId+'.sqlite')),network=handoffWire({allowLoopback:true});
 let offline=false,loseAck=false;
 const factory=i=>growthContinuationStore(files[i],{secrets:stores[i],allowLoopback:true,request:async(c,b)=>{if(offline)throw Error('test_offline');if(loseAck&&i===1&&b.action==='ack'){loseAck=false;throw Error('test_ack_lost');}return network(c,b);}});
 const all=[factory(0),factory(1)];t.after(async()=>{all.forEach(a=>a.close());await new Promise(r=>server.close(r));db.close();rmSync(tmp,{recursive:true,force:true});});
 const go=(i,action,rest={})=>all[i].act({action,...rest});
 for(let i=0;i<2;i++)await go(i,'configure',{grant:{...grants[i],endpoint,purpose:'growth-h1',peerId:grants[1-i].deviceId},confirm:true});
 for(let i=0;i<2;i++)await go(i,'peer-key',{publicKey:all[1-i].snapshot().config.pub});
 const sas=all[0].snapshot().config.sas;assert.equal(all[1].snapshot().config.sas,sas);
 await assert.rejects(go(0,'verify',{code:'123',confirm:true}),/confirm_fingerprint/);
 for(let i=0;i<2;i++)await go(i,'verify',{code:sas,confirm:true});
 await go(0,'offer',{challengeId:'source-count',stage:'practice',help:'none',allowRubric:true,confirm:true});
 await go(0,'sync');assert.equal(events.some(s=>JSON.parse(s).action==='send'),false);
 await go(1,'sync');const {handoffId}=all[1].snapshot().offers[0];
 await assert.rejects(go(1,'accept',{handoffId,allowRubric:false,confirm:true}),/wrong_recipient/);
 await go(1,'accept',{handoffId,allowRubric:true,confirm:true});await go(1,'sync');await go(0,'sync');
 loseAck=true;await assert.rejects(go(1,'sync'),/ack_lost/);all[1].close();all[1]=factory(1);
 assert.equal(all[1].snapshot().attempts[0].remoteMark.packVersion,PACK);offline=true;
 for(let i=0;i<2;i++)await go(i,'seal',{handoffId,help:'material',answer:'SYNTHETIC_DO_NOT_TRANSMIT_'+String(i),keep:true,confirm:true});
 await assert.rejects(go(0,'seal',{handoffId,help:'none',answer:'second',keep:true,confirm:true}),/first_answer_required/);
 await go(1,'rubric',{handoffId,marks:[1,0,null],confirm:true});
 offline=false;await go(1,'sync');await go(0,'sync');await go(1,'sync');
 assert.ok(all.every(x=>x.snapshot().attempts[0].conflict));assert.deepEqual(all[0].snapshot().attempts[0].review.marks,[1,0,null]);
 for(const b of events){assert.doesNotMatch(b,/SYNTHETIC_DO_NOT_TRANSMIT|source-count|conditions|rubricVersion/);}
 for(const p of files){assert.equal(readFileSync(p).includes(Buffer.from('SYNTHETIC_DO_NOT_TRANSMIT')),false);}
 offline=true;await go(0,'revoke',{handoffId});assert.equal(all[0].snapshot().attempts[0].review,null);await assert.rejects(go(0,'sync'),/test_offline/);offline=false;await go(0,'sync');await go(1,'sync');
 for(let i=0;i<2;i++){const h=all[i].snapshot().attempts[0];assert.equal(h.blocked,'revoked');assert.ok(h.ownFirst.answer);await go(i,'purge',{handoffId});}
 await go(0,'offer-ordinary',{attemptId:'original-session-id',packVersion:'win-rule-lab-v1',challengeId:'wr1_c_00000004',stage:'practice',help:'hint',allowRubric:false,confirm:true});
 const original=all[0].snapshot().attempts[0];assert.equal(original.seed.attemptId,'original-session-id');
 await go(0,'sync');await go(1,'sync');await go(1,'accept',{handoffId:original.seed.handoffId,allowRubric:false,confirm:true});await go(0,'sync');await go(1,'sync');await go(0,'sync');await go(1,'sync');
 await assert.rejects(go(0,'offer-ordinary',{attemptId:'original-session-id',packVersion:'win-rule-lab-v1',challengeId:'wr1_c_00000004',stage:'followup',help:'unknown',allowRubric:false,confirm:true}),/close_previous_stage_first/);
 const remote=all[1].snapshot().attempts[0];assert.equal(remote.seed.attemptId,original.seed.attemptId);assert.equal(ordinaryText(remote.remoteMark),ordinaryText(original.remoteMark));
 await assert.rejects(go(0,'seal',{handoffId:original.seed.handoffId,answer:'private',help:'hint',keep:false,confirm:true}),/use_original_practice/);
 await go(0,'source-first',{attemptId:'original-session-id',stage:'practice',help:'hint'});await go(0,'source-first',{attemptId:'original-session-id',stage:'practice',help:'hint'});await go(0,'sync');await go(1,'sync');assert(all[1].snapshot().attempts[0].peerFirst);
 await go(0,'revoke',{handoffId:original.seed.handoffId});await assert.rejects(go(0,'offer-ordinary',{attemptId:'original-session-id',packVersion:'win-rule-lab-v1',challengeId:'wr1_c_00000004',stage:'followup',help:'unknown',allowRubric:false,confirm:true}),/close_previous_stage_first/);await go(0,'sync');await go(1,'sync');
 for(let i=0;i<2;i++)await go(i,'purge',{handoffId:original.seed.handoffId});
 // A request lost before reaching the service must not wedge unrelated attempts or claim remote success.
 await go(0,'offer',{challengeId:'compare-cost',stage:'practice',help:'none',allowRubric:false,confirm:true});
 const lost=all[0].snapshot().attempts[0].seed.handoffId;
 let dropOffer=true,denyRevoke=true;
 all[0].close();all[0]=growthContinuationStore(files[0],{secrets:stores[0],allowLoopback:true,request:(c,b)=>{if(b.action==='revoke'&&denyRevoke)throw Error('handoff_denied');if(b.action==='offer'&&dropOffer){dropOffer=false;throw Error('synthetic_drop_before_wire');}return network(c,b);}});
 await assert.rejects(go(0,'sync'),/synthetic_drop_before_wire/);await go(0,'revoke',{handoffId:lost});await go(0,'sync');
 assert.equal(all[0].snapshot().attempts[0].blocked,null);
 await go(0,'purge',{handoffId:lost});assert.equal(all[0].snapshot().revocationsPending,1);
 await go(0,'offer',{challengeId:'route-plan',stage:'practice',help:'none',allowRubric:false,confirm:true});await go(0,'sync');await go(1,'sync');
 assert.equal(all[1].snapshot().offers.length,1);assert.notEqual(all[1].snapshot().offers[0].handoffId,lost);
 // A genuine scope denial left the receipt pending. Only the later positive tombstone reservation closes it.
 denyRevoke=false;await go(0,'sync');assert.equal(all[0].snapshot().revocationsPending,0);
});