import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { openDb } from '../src/db.mjs';
import { createRelay } from '../src/server.mjs';
import { expectedSignature } from '../src/auth.mjs';
import { nextDue } from '../src/task-recurrence.mjs';
import { taskEndpointEnv } from '../src/shared-task-http.mjs';
const key=i=>'synthetic_task_token_only_not_production_'+i;
const legacy=key('legacy');
const grants=['phone','desktop','other'].map((deviceId,i)=>({accountId:i===2?'bob':'alice',deviceId,token:key(deviceId),scopeEpoch:1}));
const clock=Date.parse('2026-12-18T03:00:00Z');
async function launch(t,opts={}){
 const db=opts.db??openDb(':memory:');
 const server=createRelay({db,deviceTokens:new Map([['phone',legacy]]),pcToken:legacy,authFailLimit:0,rateLimitPerMin:0,
   sharedTasks:opts.disabled?undefined:{enabled:true,grants:opts.grants??grants,now:()=>clock}});
 await new Promise((res,rej)=>{server.once('error',rej);server.listen(0,'127.0.0.1',res);});
 t.after(async()=>{await new Promise(resolve=>server.close(resolve));if(!opts.db)db.close();});
 const url='http://127.0.0.1:'+server.address().port;
 const rpc=async(deviceId,b,over={})=>{
   const body=Buffer.from(JSON.stringify(b)),nonce=over.nonce??randomUUID(),timestamp=String(Math.floor(Date.now()/1000));
   const tok=over.token??key(deviceId);
   const signature=expectedSignature({token:tok,timestamp,nonce,deviceId,body});
   const response=await fetch(url+'/v1/shared-tasks',{method:'POST',headers:{'Content-Type':'application/json',
     Authorization:'Bearer '+tok,'x-device-id':deviceId,'x-timestamp':timestamp,'x-nonce':nonce,'x-signature':signature,...over.headers},body});
   return {status:response.status,...await response.json()};
 };
 return {db,rpc,url};
}
const grant=(taskId='A')=>({action:'grant',taskId,scopeEpoch:1});
const op=(action,deviceId,taskId,baseRev,patch,extra={})=>({action:'apply',op:{action,opId:randomUUID(),taskId,taskEpoch:1,originDeviceId:deviceId,scopeEpoch:1,baseRev,...(action==='delete'?{}:{patch}),...extra}});
const create=(taskId='A',fields={})=>op('create','phone',taskId,0,{title:'fixture only',kind:'none',done:false,due:null,...fields});
const changes=(after=0)=>({action:'changes',after,limit:100});
test('default off, strong distinct dedicated grants, secure boundary and no plaintext fallback',async t=>{
 const off=await launch(t,{disabled:true});
 assert.equal((await off.rpc('phone',{action:'status'})).status,404);
 assert.equal(off.db.prepare("select count(*) n from sqlite_master where name like 'st1_%'").get().n,0);
 assert.equal(taskEndpointEnv({}),undefined);
 assert.throws(()=>taskEndpointEnv({RELAY_SHARED_TASKS_ENABLED:'1',RELAY_SHARED_TASK_GRANTS:'not-json'}),/invalid_shared_task_config/);
 const db=openDb(':memory:');try{
   assert.throws(()=>createRelay({db,deviceTokens:new Map(),pcToken:legacy,sharedTasks:{enabled:true,grants:[{...grants[0],token:legacy}]}}),/invalid_shared_task_config/);
 }finally{db.close();}
 const {rpc}=await launch(t);
 assert.equal((await rpc('phone',{action:'status'},{token:legacy})).status,401);
 assert.equal((await rpc('phone',{action:'status'},{headers:{'x-forwarded-proto':'http'}})).status,403);
 const nonce=randomUUID();assert.equal((await rpc('phone',{action:'status'},{nonce})).scopeEpoch,1);
 assert.equal((await rpc('phone',{action:'status'},{nonce})).status,401);
});
test('grant/changes CRUD, field conflicts, no excluded fields, account isolation and device revocation over wire',async t=>{
 const {rpc}=await launch(t);
 assert.equal((await rpc('phone',create())).status,403);
 assert.equal((await rpc('phone',grant())).taskEpoch,1);
 assert.equal((await rpc('phone',create('A',{health:'excluded'}))).status,400);
 const c=create();assert.equal((await rpc('phone',c)).rev,1);
 assert.equal((await rpc('phone',c)).duplicate,true);
 assert.deepEqual((await rpc('other',changes())).items,[]);
 assert.equal((await rpc('desktop',changes())).items[0].fields.title,'fixture only');
 assert.equal((await rpc('desktop',op('edit','desktop','A',1,{kind:'main'}))).rev,2);
 const conflict=await rpc('phone',op('edit','phone','A',1,{kind:'side'}));
 assert.equal(conflict.status,409); assert.deepEqual(conflict.fields,['kind']);
 assert.equal((await rpc('phone',op('edit','phone','A',1,{title:'new fixture'}))).rev,3);
 assert.equal((await rpc('desktop',op('delete','desktop','A',3))).rev,4);
 const tomb=(await rpc('phone',changes())).items[0]; assert.equal(tomb.state,'deleted');assert.equal(tomb.fields,undefined);
 const delayed=op('edit','phone','A',1,{done:true});
 assert.equal((await rpc('phone',{action:'disconnect',scopeEpoch:1})).scopeEpoch,2);
 assert.equal((await rpc('phone',delayed)).status,403);
 assert.equal((await rpc('phone',changes())).status,403);
});
test('due in original time zone, full receipt transaction, no backlog and instance-level undo',async t=>{
 const {rpc,db}=await launch(t);
 await rpc('phone',grant());
 const c=create('A',{due:Date.parse('2026-12-04T10:00:00Z'),recurrence:{frequency:'weekly',timeZone:'Asia/Shanghai'}});
 assert.equal((await rpc('phone',c)).status,200);
 const finished=op('edit','desktop','A',1,{done:true});
 assert.equal((await rpc('desktop',finished)).status,200);
 for(let i=0;i<100;i++) assert.equal((await rpc('desktop',finished)).duplicate,true);
 assert.equal((await rpc('phone',op('edit','phone','A',1,{done:true}))).status,200);
 let data=(await rpc('phone',changes())).items;
 assert.equal(data.length,2);
 const child=data.find(x=>x.taskId!=='A');
 assert.equal(child.fields.due,Date.parse('2026-12-18T10:00:00Z'));assert.equal(child.fields.previousId,'A');
 assert.equal((await rpc('phone',op('edit','phone',child.taskId,child.rev,{title:'edited successor'}))).status,200);
 const undo=await rpc('phone',op('edit','phone','A',2,{done:false}));assert.equal(undo.status,200);
 assert.equal((await rpc('phone',op('edit','phone','A',undo.rev,{done:true}))).status,200);
 data=(await rpc('phone',changes())).items;assert.equal(data.length,2);
 assert.equal(data.find(x=>x.taskId===child.taskId).fields.title,'edited successor');
 const revoked={action:'revoke',taskId:child.taskId,taskEpoch:1,scopeEpoch:1};assert.equal((await rpc('desktop',revoked)).status,200);
 assert.ok((await rpc('phone',changes())).items.every(x=>x.state==='revoked'&&x.fields===undefined));
 assert.equal(db.prepare("SELECT count(*) n FROM st1_tasks WHERE doc IS NOT NULL").get().n,0);
 assert.equal((await rpc('phone',c)).status,403);
});
test('DST: compatible spring gap, original wall time retained afterwards, earlier fall overlap, weekdays skip weekend',()=>{
 const next=(a,c,n,f,z)=>new Date(nextDue(Date.parse(a),Date.parse(c),Date.parse(n),{frequency:f,timeZone:z})).toISOString();
 const a='2025-03-08T07:30:00Z',gap='2025-03-09T07:30:00Z';
 assert.equal(next(a,a,a,'daily','America/New_York'),new Date(gap).toISOString());
 assert.equal(next(a,gap,gap,'daily','America/New_York'),'2025-03-10T06:30:00.000Z');
 const b='2025-11-01T05:30:00Z';
 assert.equal(next(b,b,b,'daily','America/New_York'),'2025-11-02T05:30:00.000Z');
 const fri='2026-12-18T08:00:00Z';
 assert.equal(next(fri,fri,fri,'weekdays','Asia/Shanghai'),'2026-12-21T08:00:00.000Z');
});

test('withdrawal before first grant reserves an empty tombstone; device lost ACK only discloses its exact obsolete revoke',async t=>{
 const {rpc}=await launch(t);
 const withdraw={action:'revoke',taskId:'never-published',scopeEpoch:1,taskEpoch:1};
 const first=await rpc('phone',withdraw);assert.equal(first.epoch,2);
 assert.deepEqual(await rpc('phone',withdraw),first);
 assert.equal((await rpc('phone',grant('never-published'))).status,409);
 assert.equal((await rpc('phone',create('never-published'))).status,403);
 const del={action:'disconnect',scopeEpoch:1};
 const ended=await rpc('phone',del);
 assert.deepEqual(await rpc('phone',del),ended);
 assert.equal((await rpc('phone',{action:'disconnect',scopeEpoch:3})).status,403);
 assert.equal((await rpc('phone',changes())).status,403);
 assert.equal((await rpc('phone',withdraw)).status,403);
 assert.equal((await rpc('desktop',changes())).items[0].state,'revoked');
});
test('durable peer ACK is separate from download, cannot skip a gap or leak across accounts',async t=>{
 const {rpc}=await launch(t);
 for(const k of ['A','B']){await rpc('phone',grant(k));await rpc('phone',create(k));}
 const ack=cursor=>({action:'ack',scopeEpoch:1,cursor});
 const peers=async who=>(await rpc(who,{action:'peers'})).peers;
 assert.equal((await rpc('desktop',ack(2))).status,400);
 await rpc('desktop',changes(1)); assert.equal((await rpc('desktop',ack(2))).status,400);
 const page=await rpc('desktop',{action:'changes',after:0,limit:1});
 assert.equal(page.more,true);assert.deepEqual(await peers('phone'),[]);
 assert.equal((await rpc('desktop',ack(page.cursor))).cursor,1);
 assert.deepEqual(await peers('phone'),[{deviceId:'desktop',cursor:1}]);assert.deepEqual(await peers('other'),[]);
 const tail=await rpc('desktop',changes(page.cursor));assert.equal((await rpc('desktop',ack(tail.cursor))).cursor,2);
 assert.equal((await rpc('desktop',ack(1))).cursor,2);
 await rpc('desktop',{action:'disconnect',scopeEpoch:1});assert.deepEqual(await peers('phone'),[]);
});

test('configured TLS proxy must be one specific valid IP, not a prefix or wildcard; revoked configuration cannot revive on restart',async t=>{
 const db=openDb(':memory:');t.after(()=>db.close());
 for(const proxy of ['0.0.0.0','::','*','172.16.0.0/12','https://localhost'])assert.throws(()=>createRelay({
 db,deviceTokens:new Map(),pcToken:legacy,sharedTasks:{enabled:true,grants,tlsProxyIp:proxy}}),/invalid_shared_task_config/);
 const first=await launch(t,{db});
 assert.equal((await first.rpc('phone',{action:'disconnect',scopeEpoch:1})).status,200);
 const restarted=await launch(t,{db});assert.equal((await restarted.rpc('phone',{action:'status'})).status,403);
 assert.equal((await restarted.rpc('phone',{action:'disconnect',scopeEpoch:1})).status,200);
 const refreshed=[{...grants[0],scopeEpoch:3,token:key('rotated')},...grants.slice(1)];
 const next=await launch(t,{db,grants:refreshed});
 assert.equal((await next.rpc('phone',{action:'status'})).status,401);
 assert.equal((await next.rpc('phone',{action:'status'},{token:key('rotated')})).scopeEpoch,3);
});
