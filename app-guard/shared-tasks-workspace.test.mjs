import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync,rmSync,readFileSync,writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { openWorkspace } from './shared-tasks-workspace.mjs';
import { checkedFields,checkedEndpoint } from './shared-tasks-wire.mjs';
import {legacyTaskPreview} from './shared-tasks-route.mjs';
import { badgeIdentity } from './shared-tasks-badge.mjs';
import { openSharedTaskLedger } from '../relay/src/shared-task-ledger.mjs';
import { nextDue } from './task-recurrence.mjs';
const doc=(title)=>({title,done:false,due:null,kind:'none'});
const sec={getMode:()=>'dpapi',encryptString:x=>'enc:v1:'+x,decryptString:x=>x.slice(7)};
const config={deviceId:'win',token:'x'.repeat(32),endpoint:'https://desktop.invalid'};
function make(){
 const db=new DatabaseSync(':memory:'),l=openSharedTaskLedger(db,{enabled:true}),accountId='fixture';
 const ids=['win','phone'];for(const id of ids)l.setDeviceAccess(accountId,id,0,true);
 const calls=[];const peer={};
 async function request(c,p){calls.push(structuredClone(p));const user={accountId,deviceId:c.deviceId,epoch:1};
 if(p.action==='status')return {ok:true,protocol:1,accountId,deviceId:c.deviceId,scopeEpoch:1};
 if(p.action==='grant')return {ok:true,taskEpoch:l.grantTask(accountId,p.taskId)};
 if(p.action==='revoke')return {ok:true,...l.revokeTask(accountId,p.taskId,p.taskEpoch)};
 if(p.action==='apply')return {ok:true,...l.apply(user,p.op)};
 if(p.action==='changes')return {ok:true,...l.changes(user,p.after,p.limit)};
 if(p.action==='ack'){peer[c.deviceId]=p.cursor;return {ok:true,cursor:p.cursor};}
 if(p.action==='peers')return {ok:true,peers:Object.entries(peer).filter(([x])=>x!==c.deviceId).map(([deviceId,cursor])=>({deviceId,cursor}))};
 throw Error('unexpected');}
 return {request,calls,db};}
const options=(request)=>({secrets:sec,request,localNext:(d,now,anchor)=>nextDue(anchor||d.due,d.due,now,d.recurrence)});
function entry(w,id,a,x={}){const r=w.snapshot().rows.find(r=>r.id===id);return w.change({action:a,id,ver:r.ver,...x});}
test('local and cloud grants are independent; peer receipts separate; same-field after an unrelated own edit conflicts',async()=>{
 const {request,calls,db}=make(),w=openWorkspace(':memory:',options(request)),p=openWorkspace(':memory:',options(request));
 try{await w.connect(config);await p.connect({...config,deviceId:'phone'});const id=w.change({action:'create',doc:doc('original'),card:'卡'});
 await w.sync();assert(!calls.some(x=>x.action==='grant'));entry(w,id,'share');await w.sync();assert.equal(w.snapshot().rows[0].status,'cloud_received');
 await p.sync();await w.sync();assert.equal(w.snapshot().rows[0].status,'peer_received');
 const pid=p.snapshot().rows[0].id;entry(w,id,'edit',{doc:{...doc('original'),kind:'main'}});entry(w,id,'edit',{doc:{...doc('Windows'),kind:'main'}});
 entry(p,pid,'edit',{doc:doc('Android')});await p.sync();await w.sync();let r=w.snapshot().rows[0];assert.equal(r.status,'conflict');assert.equal(r.conflict.remote.fields.title,'Android');assert.equal(r.conflict.local.title,'Windows');
 entry(w,id,'resolve',{choice:'remote'});assert.equal(w.snapshot().rows[0].doc.title,'Android');entry(w,id,'withdraw');await w.sync();await p.sync();assert.equal(p.snapshot().rows.length,0);assert.equal(w.snapshot().rows[0].status,'local');
 }finally{w.close();p.close();db.close();}});
test('local future occurrence is once only even after successor deleted; completed local repeating item cannot implicitly spawn cloud twin',async()=>{
 const {db,request}=make(),w=openWorkspace(':memory:',{...options(request),now:()=>Date.UTC(2030,0,1)});
 try{await w.connect(config);const a={...doc('周'),due:Date.UTC(2030,0,2,10),recurrence:{frequency:'weekly',timeZone:'Asia/Shanghai'}};
 const id=w.change({action:'create',doc:a});entry(w,id,'edit',{doc:{...a,done:true}});assert.equal(w.snapshot().rows.length,2);
 assert.throws(()=>entry(w,id,'share'),/share_active/);const child=w.snapshot().rows.find(x=>x.id!==id).id;entry(w,child,'delete');entry(w,id,'edit',{doc:a});entry(w,id,'edit',{doc:{...a,done:true}});assert.equal(w.snapshot().rows.length,1);
 }finally{w.close();db.close();}});
test('encrypted v3 bridge commits inbox+local state before ACK, retries lost response without another completion or cloud send',async()=>{
 const dir=mkdtempSync(path.join(tmpdir(),'sg-work-test-')),file=path.join(dir,'t.sqlite');let w,rev=0,seq=0,changes=[],lost=false;const calls=[];
 const bridge=async q=>{calls.push(q.operation);if(q.operation==='push'){assert.equal(q.payload.base,rev);assert.deepEqual(q.payload.expect,changes);rev=q.payload.rev;changes=[];if(lost){lost=false;throw Error('synthetic_lost_ack');}}return {ok:true,v:3,enrolled:true,rev,seq,epoch:7,changes};};
 const opt={secrets:sec,badgeCall:bridge,request:()=>{throw Error('unexpected cloud');}};
 try{w=openWorkspace(file,opt);const id=w.change({action:'create',doc:doc('local'),card:'short'});w.change({action:'configure_badge',host:'192.168.1.10',did:'123456abcdef',confirm:true});await w.badgeSync();assert.equal(w.snapshot().rows[0].cardAck,'badge_received');
  seq=1;changes=[{id:1,op:1,done:true}];lost=true;await assert.rejects(w.badgeSync(),/synthetic_lost_ack/);assert(w.snapshot().rows[0].doc.done);w.close();w=openWorkspace(file,opt);await w.badgeSync();const r=w.snapshot().rows[0];assert.equal(r.id,id);assert.equal(r.status,'local');assert.equal(r.cardAck,'badge_received');assert.equal(calls.filter(x=>x==='push').length,2);
 }finally{w?.close();rmSync(dir,{recursive:true,force:true});}});
test('card constraints apply only to projection; an undelivered old snapshot is superseded with a distinct receipt revision',async()=>{
 const seen=[];let fail=true;const badgeCall=async q=>{const snap={ok:true,v:3,enrolled:true,epoch:1,seq:0,rev:0,changes:[]};
 if(q.operation==='push'){seen.push(q.payload);if(fail){fail=false;throw Error('synthetic_fail_before_write');}return {...snap,rev:q.payload.rev};}return snap;};
 const w=openWorkspace(':memory:',{badgeCall});try{w.change({action:'configure_badge',host:'192.168.1.10',did:'123456abcdef',confirm:true});
 const id=w.change({action:'create',doc:doc('🌱🪴')});assert.throws(()=>entry(w,id,'card',{shortTitle:'old✨'}),/short_title/);entry(w,id,'card',{shortTitle:'old'});
 assert.throws(()=>entry(w,id,'edit',{doc:{...doc('🌱🪴'),due:1}}),/due_out/);
 await assert.rejects(w.badgeSync(),/fail_before/);entry(w,id,'card',{shortTitle:'new'});await w.badgeSync();assert.deepEqual(seen.map(x=>[x.items[0].text,x.rev]),[['old',1],['new',2]]);assert.equal(w.snapshot().rows[0].cardAck,'badge_received');
 entry(w,id,'card',{shortTitle:null});entry(w,id,'edit',{doc:{...doc('🌱🪴'),due:1}});assert.equal(w.snapshot().rows[0].doc.due,1);
 }finally{w.close();}});
test('explicit legacy owner proposal requires exact retained version, waits for physical acceptance and new empty generation',async()=>{
 const base={ok:true,v:3,enrolled:false,epoch:0,seq:0,rev:0,changes:[],legacy:{rev:7,count:2,pending:0}},seen=[];
 let phys=false;const badgeCall=async q=>{seen.push(q);if(q.operation==='claim'){if(!phys)throw Error('confirm_on_badge');return {...base,enrolled:true,epoch:1};}return base;};
 const w=openWorkspace(':memory:',{badgeCall});try{w.change({action:'configure_badge',host:'192.168.1.10',did:'123456abcdef',confirm:true});
 await assert.rejects(w.badgeHandoff({action:'badge_offer',target:'self',confirm:true,legacyBase:6}),/legacy_backup_required/);
 await w.badgeHandoff({action:'badge_offer',target:'self',confirm:true,legacyBase:7});assert.equal(seen.at(-1).payload.legacyBase,7);assert.equal(w.snapshot().badge.offer.epoch,0);
 await assert.rejects(w.badgeSync(),/handoff_in_progress/);
 await assert.rejects(w.badgeHandoff({action:'badge_claim',epoch:0,confirm:true}),/confirm_on_badge/);phys=true;
 await w.badgeHandoff({action:'badge_claim',epoch:0,confirm:true});assert.equal(w.snapshot().badge.epoch,1);assert.equal(w.snapshot().badge.offer,null);
 }finally{w.close();}});
test('portable backup round trip restores local task fields without grants and never resurrects a locally deleted task',()=>{
 const w=openWorkspace(':memory:',{}),dst=openWorkspace(':memory:',{});try{const a=w.change({action:'create',doc:doc('相同标题'),card:'独立卡'}),b=w.change({action:'create',doc:doc('相同标题')});const backup=w.portable();dst.change({action:'restore_portable',data:backup});dst.change({action:'restore_portable',data:backup});assert.equal(dst.snapshot().rows.length,2);
 assert(dst.snapshot().rows.every(r=>!r.card&&!r.sharing&&r.status==='local'));entry(dst,a,'delete');dst.change({action:'restore_portable',data:backup});assert.deepEqual(dst.snapshot().rows.map(r=>r.id),[b]);
 }finally{w.close();dst.close();}});
test('an out-of-range remote date holds only its previously valid card while another card syncs; LAN automation cannot enable cloud',async()=>{
 const {request,db}=make();let rev=0;const pushed=[];const bridge=async q=>{if(q.operation==='push'){rev=q.payload.rev;pushed.push(q.payload.items);}return {ok:true,v:3,enrolled:true,epoch:7,seq:0,rev,changes:[]};};
 const w=openWorkspace(':memory:',{...options(request),badgeCall:bridge}),p=openWorkspace(':memory:',options(request));
 try{await w.connect(config);await p.connect({...config,deviceId:'phone'});w.change({action:'configure_badge',host:'192.168.1.10',did:'123456abcdef',confirm:true});
 assert.throws(()=>w.change({action:'badge_autosync',enabled:true}),/enroll_v3/);const a=w.change({action:'create',doc:doc('one'),card:'卡一'});const b=w.change({action:'create',doc:doc('two'),card:'卡二'});
 await w.badgeSync();w.change({action:'badge_autosync',enabled:true});assert(w.wantsBadgeAuto());assert(!w.wantsAuto());entry(w,a,'share');await w.sync();await p.sync();const r=p.snapshot().rows[0];entry(p,r.id,'edit',{doc:{...r.doc,due:1}});await p.sync();await w.sync();
 entry(w,b,'card',{shortTitle:'新二'});await w.badgeSync();assert.equal(w.snapshot().rows.find(x=>x.id===a).cardError,'badge_due_out_of_range');assert(!w.snapshot().rows.find(x=>x.id===a).cardAck);assert.deepEqual(pushed.at(-1).map(x=>[x.text,x.due]),[['卡一',0],['新二',0]]);
 }finally{w.close();p.close();db.close();}});
test('portable Windows/Android file moves only selected local fields; same names survive while repeated imports and local deletion do not resurrect',()=>{
 const a=openWorkspace(':memory:'),b=openWorkspace(':memory:');try{const k=a.change({action:'create',doc:doc('X'),card:'X'});a.change({action:'create',doc:doc('untouched')});b.change({action:'create',doc:doc('X')});const data=a.transfer([k]);assert.match(data.sourceId,/^[0-9a-f-]{36}$/);assert.equal(data.items.length,1);assert.deepEqual(Object.keys(data.items[0].fields).sort(),['done','due','kind','title']);
 b.change({action:'import_transfer',data});b.change({action:'import_transfer',data});assert.equal(b.snapshot().rows.length,2);assert(b.snapshot().rows.every(r=>r.doc.title==='X'&&!r.card&&!r.sharing));const imported=b.snapshot().rows[1].id;entry(b,imported,'delete');b.change({action:'import_transfer',data});assert.equal(b.snapshot().rows.length,1);assert.equal(a.transfer([k]).sourceId,data.sourceId);
 }finally{a.close();b.close();}});
test('legacy StudyGuard read-only preview contains stable allowed fields only, no scoring or title-based merge',()=>{
 const dir=mkdtempSync(path.join(tmpdir(),'sg-legacy-fixture-')),f=path.join(dir,'tasks.json'),w=openWorkspace(':memory:');
 try{const original=JSON.stringify({date:'2026-12-18',items:[{id:'first',text:'same',src:'main',done:false,submitText:'SECRET_WORK',why:'PRIVATE_NOTE'},{id:'second',text:'same',src:'daily',done:true}]});writeFileSync(f,original);const p=legacyTaskPreview(f);
 assert.equal(p.items.length,2);assert.notEqual(p.items[0].id,p.items[1].id);assert.doesNotMatch(JSON.stringify(p),/SECRET_WORK|PRIVATE_NOTE/);
 w.change({action:'import_studyguard_selected',items:p.items});w.change({action:'import_studyguard_selected',items:p.items});assert.equal(w.snapshot().rows.length,2);assert.equal(readFileSync(f,'utf8'),original);assert(w.snapshot().rows.every(r=>r.status==='local'&&!r.card));
 }finally{w.close();rmSync(dir,{recursive:true,force:true});}});
test('withdrawal scrubs receiver SQL, preserves only source copy and accounts for offline device that held an older revision',async()=>{
 const dir=mkdtempSync(path.join(tmpdir(),'sg-withdraw-')),f=path.join(dir,'mobile.sqlite'),{db,request,calls}=make(),w=openWorkspace(':memory:',options(request)),p=openWorkspace(f,options(request));let inspect;
 try{await w.connect(config);await p.connect({...config,deviceId:'phone'});const a=w.change({action:'create',doc:doc('OLD_FIXTURE_8642'),share:true});await w.sync();await p.sync();await w.sync();
 entry(w,a,'edit',{doc:doc('NEW_FIXTURE_8642')});await w.sync();entry(w,a,'withdraw');await w.sync();let r=w.snapshot().clearReceipts[0];assert.deepEqual([r.server,r.known,r.acked],[true,1,0]);await p.sync();inspect=new DatabaseSync(f);assert.doesNotMatch(inspect.prepare('select v from ws1').get().v,/OLD_FIXTURE_8642|NEW_FIXTURE_8642/);
 await w.sync();assert.equal(w.snapshot().clearReceipts[0].acked,1);assert.equal(w.snapshot().rows[0].doc.title,'NEW_FIXTURE_8642');
 const never=w.change({action:'create',doc:doc('NEVER_SENT_4871'),share:true});entry(w,never,'delete');await w.sync();assert.doesNotMatch(JSON.stringify(calls),/NEVER_SENT_4871/);
 }finally{inspect?.close();w.close();p.close();db.close();rmSync(dir,{recursive:true,force:true});}});
test('disconnect erases managed inbound copies; separately requested private copy survives without former permission',async()=>{
 const {request,db}=make(),owner=openWorkspace(':memory:',options(request)),peer=openWorkspace(':memory:',options(request));try{await owner.connect(config);await peer.connect({...config,deviceId:'phone'});
 owner.change({action:'create',doc:doc('retained by choice'),share:true});owner.change({action:'create',doc:doc('remove managed copy'),share:true});await owner.sync();await peer.sync();const got=peer.snapshot().rows;entry(peer,got.find(r=>r.doc.title==='retained by choice').id,'copy_local');peer.change({action:'disconnect'});const rows=peer.snapshot().rows;assert.equal(rows.length,1);assert.equal(rows[0].doc.title,'retained by choice');assert(!rows[0].sharing&&!rows[0].receivedOnly); }finally{owner.close();peer.close();db.close();}});
test('fallback mode may neither send a credential check nor store/decrypt/reuse a grant',async()=>{let mode='fallback',calls=0;const w=openWorkspace(':memory:',{secrets:{...sec,getMode:()=>mode},request:async()=>{calls++;return {ok:true,protocol:1,scopeEpoch:1,accountId:'test',deviceId:'win'};}});try{await assert.rejects(w.connect(config),/protected_storage/);assert.equal(calls,0);assert.equal(w.snapshot().config,null);mode='dpapi';await w.connect(config);mode='fallback';await assert.rejects(w.sync(),/protected_storage/);assert.equal(calls,1);w.change({action:'create',doc:doc('still local')});assert.equal(w.snapshot().rows[0].status,'local');}finally{w.close();}});
test('no implicit source migration/link, stale edit or card eviction',()=>{
 const w=openWorkspace(':memory:',{secrets:sec});try{const source='1'.repeat(64);const imp={action:'import_legacy',source,rows:[{legacyId:2,doc:doc('same')}]};w.change(imp);w.change(imp);w.change({action:'import_legacy',source:'9'.repeat(64),rows:imp.rows});assert.equal(w.snapshot().rows.length,2);
 for(let i=0;i<6;i++)w.change({action:'create',doc:doc('卡'+i),card:'卡'+i});assert.throws(()=>w.change({action:'create',doc:doc('overflow'),card:'oops'}),/six_cards_full/);assert.equal(w.snapshot().rows.length,8);
 const id=w.snapshot().rows[0].id;assert.throws(()=>w.change({action:'delete',id,ver:0}),/stale_view/);assert.throws(()=>checkedFields({...doc('x'),evidence:'hidden'}),/invalid_fields/);assert.throws(()=>badgeIdentity('8.8.8.8','123456abcdef'));assert.throws(()=>checkedEndpoint('http://remote.invalid'));}finally{w.close();}});
