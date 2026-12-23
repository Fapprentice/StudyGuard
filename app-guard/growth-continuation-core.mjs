import {DatabaseSync} from 'node:sqlite';
import {ordinaryValid,canAnswer,WIN_PACK} from './ui-modules/growth-h1-ordinary.mjs';
import {createHash,createPrivateKey,createPublicKey,diffieHellman,generateKeyPairSync,randomUUID} from 'node:crypto';
import {checkedEndpoint,validId} from './shared-tasks-wire.mjs';
import {handoffWire} from './growth-continuation-wire.mjs';
import {openContinuation,sealContinuation,validatePayload} from './growth-continuation-codec.mjs';
export const PACK='h1-transfer-v1';
export const CASES=Object.freeze({
 'source-count':'相同的两张活动海报来自同一投稿人，第三张由场馆独立发布。哪些能独立确认日期？',
 'route-plan':'A需10分钟、B需20分钟且等A；C独立需15分钟。两人如何安排？',
 'compare-cost':'两组价格分别是2件12元、3件15元；还需要什么信息才能判断适合谁？'
});
const id=()=>randomUUID().replaceAll('-','');
const need=(condition,error)=>{if(!condition)throw Error(error);};
const fingerprint=(acc,a,ap,b,bp)=>createHash('sha256').update(['SGH1PAIR1',acc,...[a+'='+ap,b+'='+bp].sort()].join('\n')).digest('hex').slice(0,16);
export function checkedPublic(x){need(typeof x==='string'&&/^[A-Za-z0-9_-]{43}$/.test(x)&&Buffer.from(x,'base64url').toString('base64url')===x,'invalid_public_key');return x;}
const includes=(o,k)=>Object.hasOwn(o,k);
function redact(h){const {seed,active,logs,remoteMark,ownFirst,peerFirst,review,received,blocked,revoked,lastSync,conflict}=h;return {seed,active,remoteMark,ownFirst:ownFirst?{help:ownFirst.help,answer:ownFirst.answer}:null,peerFirst:!!peerFirst,review,received,blocked,revoked,lastSync,conflict,pending:logs.filter(r=>!r.sent).length,deviceConfirmed:logs.filter(r=>r.received).length};}
export function growthContinuationStore(file,{secrets,request=handoffWire(),allowLoopback=false,clock=Date.now}={}){
 const db=new DatabaseSync(file);db.exec('PRAGMA journal_mode=WAL;PRAGMA synchronous=FULL;CREATE TABLE IF NOT EXISTS growth_h1(k INTEGER PRIMARY KEY CHECK(k=1),data TEXT NOT NULL)');
 const blank=()=>({config:null,attempts:{},offers:[]});
 function protect(value){need(secrets.getMode()==='dpapi','protected_storage_required');return secrets.encryptString(JSON.stringify(value));}
 function read(){const row=db.prepare('SELECT data FROM growth_h1 WHERE k=1').get();if(!row)return blank();need(row.data.startsWith('enc:v1:')&&secrets.getMode()==='dpapi','protected_storage_required');return JSON.parse(secrets.decryptString(row.data));}
 function tx(fn){db.exec('BEGIN IMMEDIATE');try{const s=read();const value=fn(s);db.prepare('INSERT OR REPLACE INTO growth_h1 VALUES(1,?)').run(protect(s));db.exec('COMMIT');return value;}catch(e){db.exec('ROLLBACK');throw e;}}
 function publicState(){const s=read(),c=s.config;return {ok:true,config:c?{endpoint:c.endpoint,accountId:c.accountId,deviceId:c.deviceId,peerId:c.peerId,pub:c.pub,sas:c.sas,verified:c.verified,disconnecting:!!c.disconnecting}:null,attempts:Object.values(s.attempts).filter(a=>!a.hidden).map(redact),revocationsPending:Object.values(s.attempts).filter(a=>a.hidden&&!a.blocked).length,offers:s.offers};}
 const rawKey=(c)=>diffieHellman({privateKey:createPrivateKey({key:Buffer.from(c.pk,'base64'),type:'pkcs8',format:'der'}),publicKey:createPublicKey({key:{kty:'OKP',crv:'X25519',x:checkedPublic(c.peerPub)},format:'jwk'})});
 const cert=(c)=>{need(c?.verified&&!c.disconnecting,'physical_confirmation_required');return c;};
 const rpc=(c,action,rest={})=>request(c,action==='status'?{action}:{action,scopeEpoch:c.scopeEpoch,...rest});
 function match(c,z){need(z&&validId(z.handoffId)&&validId(z.attemptId)&&typeof z.allowRubric==='boolean'&&Number.isSafeInteger(z.expiresAt)&&
  ((z.from===c.deviceId&&z.to===c.peerId)||(z.from===c.peerId&&z.to===c.deviceId))&&['offered','accepted'].includes(z.state),'unexpected_offer');return z;}
 function hnew(seed){return {seed,active:seed.state==='accepted',logs:[],inbox:{},remoteMark:null,ownFirst:null,peerFirst:null,review:null,received:[],blocked:null,revoked:false,lastSync:null,conflict:false};}
 function cutoff(h){h.active=false;h.logs=[];h.inbox={};h.remoteMark=null;h.peerFirst=null;h.review=null;h.received=[];h.conflict=false;}
 function one(s,hid){need(validId(hid)&&includes(s.attempts,hid),'attempt_not_found');return s.attempts[hid];}
 function current(c,h){need(!h.revoked&&!h.blocked&&h.seed.expiresAt>clock(),'attempt_closed');cert(c);}
 function queue(c,h,kind,payload){current(c,h);need(!h.logs.some(l=>l.kind===kind),'already_sealed');
  const m={v:1,handoffId:h.seed.handoffId,attemptId:h.seed.attemptId,from:c.deviceId,to:c.peerId,opId:id(),kind};
  h.logs.push({kind,meta:m,envelope:sealContinuation(rawKey(c),m,payload),sent:false,received:false});}
 const allowed=(x)=>{need((x.packVersion===PACK&&includes(CASES,x.challengeId))||ordinaryValid(x),'unsupported_pack');};
 async function configure(input){const g=input.grant;need(!read().config&&input.confirm===true&&g&&g.purpose==='growth-h1'&&validId(g.accountId)&&validId(g.deviceId)&&validId(g.peerId)&&g.peerId!==g.deviceId&&
  typeof g.token==='string'&&/^[A-Za-z0-9_-]{32,160}$/.test(g.token)&&Number.isSafeInteger(g.scopeEpoch)&&g.scopeEpoch>0,'independent_grant_required');
  const {accountId,deviceId,peerId,token,scopeEpoch}=g,c={endpoint:checkedEndpoint(g.endpoint,allowLoopback),accountId,deviceId,peerId,token,scopeEpoch};need(secrets.getMode()==='dpapi','protected_storage_required');
  const data=await rpc(c,'status');need(data.accountId===accountId&&data.deviceId===deviceId&&data.scopeEpoch===scopeEpoch&&data.protocol===1,'wrong_grant');
  const kp=generateKeyPairSync('x25519');c.pub=kp.publicKey.export({format:'jwk'}).x;c.pk=kp.privateKey.export({type:'pkcs8',format:'der'}).toString('base64');
  tx(s=>{need(!s.config,'already_configured');s.config=c;});}
 async function update(input){
  const s=read(),c=s.config;need(c,'h1_not_configured');
  if(input.action==='disconnect')tx(q=>{q.config.disconnecting=true;q.offers=[];for(const h of Object.values(q.attempts)){cutoff(h);h.revoked=true;}});
  if(read().config.disconnecting){const ack=await rpc(c,'disconnect');need(ack.scopeEpoch===c.scopeEpoch+1,'disconnect_unconfirmed');
   tx(q=>{q.config=null;q.offers=[];for(const h of Object.values(q.attempts)){h.blocked='disconnected';}});return;}
  if(input.action==='peer-key'){
   const peerPub=checkedPublic(input.publicKey);need(!c.verified,'already_verified');need(peerPub!==c.pub,'invalid_public_key');rawKey({...c,peerPub});
   tx(q=>{q.config.peerPub=peerPub;q.config.sas=fingerprint(c.accountId,c.deviceId,c.pub,c.peerId,peerPub);});return;}
  if(input.action==='verify'){
   need(c.sas&&input.confirm===true&&String(input.code).replace(/[-\s]/g,'').toLowerCase()===c.sas,'confirm_fingerprint_in_person');
   tx(q=>{q.config.verified=true;});return;}
  cert(c);
  if(input.action==='source-first'){
   need(validId(input.attemptId)&&canAnswer(input.stage),'invalid_local_source');const first=validatePayload('first-sealed',{submissionId:id(),help:input.help});
   tx(q=>{for(const h of Object.values(q.attempts))if(h.seed.attemptId===input.attemptId&&h.seed.from===c.deviceId&&h.remoteMark?.packVersion===WIN_PACK&&h.remoteMark.stage===input.stage&&!h.ownFirst&&!h.revoked&&!h.blocked&&h.seed.expiresAt>clock()){
     // Only a sealed marker, scoped to this exact local stage; never copy the native answer.
     queue(c,h,'first-sealed',first);h.ownFirst={...first,answer:null};
   }});return;
  }
  if(input.action==='offer'||input.action==='offer-ordinary'){
   need(input.confirm===true&&typeof input.allowRubric==='boolean','consent_required');
   const native=input.action==='offer-ordinary';if(native)need(input.packVersion===WIN_PACK&&canAnswer(input.stage)&&validId(input.attemptId),'invalid_local_source');
   const p=validatePayload('continuation',{challengeId:input.challengeId,packVersion:native?input.packVersion:PACK,help:input.help,stage:input.stage});allowed(p);
   tx(q=>{if(native){const prior=Object.values(q.attempts).find(h=>!h.blocked&&h.seed.attemptId===input.attemptId&&h.seed.expiresAt>clock()&&!(h.revoked&&h.neverOffered));if(prior){need(!prior.revoked&&prior.remoteMark?.stage===input.stage,'close_previous_stage_first');need(prior.seed.allowRubric===input.allowRubric&&prior.remoteMark.challengeId===p.challengeId,'attempt_already_linked');return;}}need(Object.keys(q.attempts).length<64,'local_capacity');const seed={handoffId:id(),attemptId:native?input.attemptId:id(),from:c.deviceId,to:c.peerId,allowRubric:input.allowRubric,expiresAt:clock()+7*86400000,state:'local'};
    const h=hnew(seed);h.remoteMark=p;q.attempts[seed.handoffId]=h;queue(c,h,'continuation',p);});return;}
  if(input.action==='accept'){
   need(input.confirm===true,'consent_required');const z=match(c,await rpc(c,'inspect',{handoffId:input.handoffId}));need(z.to===c.deviceId&&z.expiresAt>clock()&&input.allowRubric===z.allowRubric,'wrong_recipient_or_scope');
   tx(q=>{const old=q.attempts[z.handoffId];if(old)current(c,old);else{need(Object.keys(q.attempts).length<64,'local_capacity');q.attempts[z.handoffId]=hnew(z);}q.attempts[z.handoffId].consent=true;});return;}
  if(input.action==='seal'||input.action==='rubric'){
   tx(q=>{const h=one(q,input.handoffId);current(c,h);need(h.remoteMark&&input.confirm===true,'no_cached_challenge');
    if(input.action==='seal'){need(canAnswer(h.remoteMark.stage)&&!(h.remoteMark.packVersion===WIN_PACK&&h.seed.from===c.deviceId),'use_original_practice');need(!h.peerFirst,'peer_already_first');need(!h.ownFirst&&typeof input.answer==='string'&&input.answer.trim().length>=1&&input.answer.length<=1200,'first_answer_required');
     need(typeof input.keep==='boolean','consent_required');const first=validatePayload('first-sealed',{submissionId:id(),help:input.help});queue(c,h,'first-sealed',first);h.ownFirst={...first,answer:input.keep?input.answer:null};}
    else{need(h.seed.to===c.deviceId&&h.seed.allowRubric&&h.ownFirst?.answer,'rubric_not_authorized');const payload=validatePayload('rubric',{rubricVersion:'h1-public-1',conditions:h.ownFirst.help,marks:input.marks});queue(c,h,'rubric',payload);}
   });return;}
  if(input.action==='forget'){tx(q=>{const h=one(q,input.handoffId);need(h.ownFirst,'no_local_answer');h.ownFirst.answer=null;});return;}
  if(input.action==='revoke'){tx(q=>{const h=one(q,input.handoffId);h.neverOffered=!h.offerTried&&h.seed.state==='local';h.revoked=true;cutoff(h);});return;}
  if(input.action==='purge'){tx(q=>{const h=one(q,input.handoffId);need(h.revoked||h.blocked||h.neverOffered,'remote_revocation_pending');if(h.revoked&&!h.blocked&&!h.neverOffered){h.hidden=true;h.ownFirst=null;}else delete q.attempts[input.handoffId];});return;}
  need(input.action==='sync','unknown_action');
  let list=await rpc(c,'list');need(Array.isArray(list.items),'bad_h1_reply');
  const inv=list.items.filter(o=>o.from===c.peerId&&o.to===c.deviceId).map(o=>match(c,o));
  tx(q=>{q.offers=inv.filter(o=>!includes(q.attempts,o.handoffId));});
  for(const original of Object.values(read().attempts)){
   const hid=original.seed.handoffId,h=original,z=h.seed;
   if(h.blocked)continue;
   if(h.revoked){
    if(!h.neverOffered&&z.expiresAt>clock()){try{const r=await rpc(c,'revoke',{handoffId:hid});need(['expired','revoked'].includes(r.state),'revocation_unconfirmed');}catch(e){if(e.message!=='handoff_denied')throw e;continue;}}
    tx(q=>{if(h.hidden)delete q.attempts[hid];else one(q,hid).blocked=z.expiresAt<=clock()?'expired':'revoked';});continue;}
   if(z.expiresAt<=clock()){tx(q=>{const a=one(q,hid);cutoff(a);a.blocked='expired';});continue;}
   if(z.from===c.deviceId&&z.state==='local'){
    tx(q=>{one(q,hid).offerTried=true;});let res;try{res=await rpc(c,'offer',{offer:{handoffId:hid,attemptId:z.attemptId,to:z.to,allowRubric:z.allowRubric,expiresAt:z.expiresAt}});}catch(err){if(err.message!=='handoff_attempt_in_use')throw err;tx(q=>{const bad=one(q,hid);cutoff(bad);bad.blocked='another_stage_active';});continue;}match(c,res);tx(q=>{one(q,hid).seed.state=res.state;});}
   let info=await rpc(c,'inspect',{handoffId:hid});
   if(info.state==='revoked'||info.state==='expired'){tx(q=>{const a=one(q,hid);cutoff(a);a.blocked=info.state;});continue;}
   match(c,info);need(z.attemptId===info.attemptId&&z.from===info.from&&z.to===info.to&&z.allowRubric===info.allowRubric,'unexpected_offer');
   if(info.state==='offered'&&h.consent)info=await rpc(c,'accept',{handoffId:hid,allowRubric:z.allowRubric});
   if(info.state!=='accepted')continue;
   tx(q=>{const a=one(q,hid);a.active=true;a.seed.state='accepted';});
   for(const op of h.logs.filter(l=>!l.sent)){const send=await rpc(c,'send',{meta:op.meta,envelope:op.envelope});
    need(typeof send.received==='boolean','send_unconfirmed');tx(q=>{const p=one(q,hid).logs.find(x=>x.meta.opId===op.meta.opId);p.sent=true;p.received=send.received;});}
   const box=await rpc(c,'inbox',{handoffId:hid});need(Array.isArray(box.items),'bad_h1_reply');
   for(const {meta:m,envelope} of box.items){
    need(m.handoffId===hid&&m.attemptId===z.attemptId&&m.from===c.peerId&&m.to===c.deviceId,'unexpected_envelope');
    const p=openContinuation(rawKey(c),m,envelope);
    if(m.kind==='continuation'){allowed(p);need(m.from===z.from,'unexpected_envelope');}
    if(m.kind==='rubric')need(z.allowRubric&&m.from===z.to,'rubric_not_authorized');
    // First store authenticated minimal payload in a FULL synchronous transaction; ACK is separate and retryable.
    tx(q=>{const a=one(q,hid);if(!a.received.includes(m.opId)){if(m.kind==='continuation')a.remoteMark=p;else if(m.kind==='first-sealed')a.peerFirst=p;else a.review=p;a.received.push(m.opId);}});
    const ack=await rpc(c,'ack',{handoffId:hid,opId:m.opId});need(ack.received===true,'ack_unconfirmed');
   }
   const receipt=await rpc(c,'receipts',{handoffId:hid});need(Array.isArray(receipt.receipts)&&typeof receipt.firstConflict==='boolean','bad_receipts');
   tx(q=>{const a=one(q,hid);for(const l of a.logs)if(receipt.receipts.some(v=>v.opId===l.meta.opId&&v.received===true)){l.received=true;delete l.envelope;}
    a.conflict=receipt.firstConflict;a.lastSync=clock();});
  }
 }
 let busy=false;return {close:()=>db.close(),snapshot:publicState,async act(input){
  if(input.action==='snapshot')return publicState();need(!busy,'operation_busy');busy=true;try{if(input.action==='configure')await configure(input);
  else if(input.action==='purge'&&!read().config){tx(q=>{const h=one(q,input.handoffId);need(h.blocked,'attempt_not_closed');delete q.attempts[input.handoffId];});}
  else if(input.action==='source-first'){const s=read();if(s.config?.verified&&!s.config.disconnecting&&Object.values(s.attempts).some(h=>!h.ownFirst&&!h.revoked&&!h.blocked&&h.seed.from===s.config.deviceId&&h.seed.attemptId===input.attemptId&&h.remoteMark?.packVersion===WIN_PACK&&h.remoteMark.stage===input.stage))await update(input);}
  else await update(input);return publicState();}finally{busy=false;}}
 };
}
