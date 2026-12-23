import {createHash} from 'node:crypto';
import {isIP} from 'node:net';
import {verifySignedRequest} from './growth-h1-lan-auth.mjs';
import {rememberNonce} from './growth-h1-lan-auth.mjs';
import {openContinuationMailbox} from './growth-h1-lan-mail.mjs';
function bad(code){throw Object.assign(new Error(code),{code});}
function shape(o,ks){if(!o||typeof o!=='object'||Array.isArray(o)||Object.keys(o).length!==ks.length||ks.some(k=>!Object.hasOwn(o,k)))bad('invalid_handoff_shape');}
export function continuationEnv(env){
 if(env.RELAY_CONTINUATIONS_ENABLED!=='1')return undefined;
 let grants;try{grants=JSON.parse(env.RELAY_CONTINUATION_GRANTS??'');}catch(e){if(e instanceof SyntaxError)bad('invalid_continuation_config');throw e;}
 return {enabled:true,grants,tlsProxyIp:env.RELAY_CONTINUATION_TLS_PROXY_IP||null};
}
const digest=t=>createHash('sha256').update(t).digest('hex');
const tableExists=(db,name)=>!!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);

export function assertContinuationTokenIsolation(db,otherTokens,options){
 const current=new Set(otherTokens.filter(Boolean));
 if(options?.enabled===true && Array.isArray(options.grants) &&
    options.grants.some(g=>current.has(g?.token)))bad('invalid_continuation_config');
 // Even retired H1 keys must never later become a task or health credential.
 if(tableExists(db,'h1_key')){
  const match=db.prepare('SELECT 1 FROM h1_key WHERE h=?');
  if([...current].some(token=>match.get(digest(token))))bad('invalid_continuation_config');
 }
}
export function existingContinuationMaintenance(db){
 return tableExists(db,'h1_offers')?openContinuationMailbox(db,{enabled:true}).expire:null;
}
export function createContinuationEndpoint({db,options,otherTokens=[],clockSkewSec=300}){
 if(options?.enabled!==true)return null;
 if(!Array.isArray(options.grants)||!options.grants.length||options.grants.length>2000)bad('invalid_continuation_config');
 assertContinuationTokenIsolation(db,otherTokens,options);
 const grants=new Map(),secrets=new Set(otherTokens.filter(Boolean));
 const proxy=options.tlsProxyIp??null;if(proxy!==null&&(!isIP(proxy)||['0.0.0.0','::'].includes(proxy)))bad('invalid_continuation_config');
 for(const g of options.grants){
  shape(g,['accountId','deviceId','token','scopeEpoch']);
  if(![g.accountId,g.deviceId].every(x=>typeof x==='string'&&/^[A-Za-z0-9_-]{1,80}$/.test(x))||!Number.isSafeInteger(g.scopeEpoch)||g.scopeEpoch<1||g.scopeEpoch>Number.MAX_SAFE_INTEGER-2||g.scopeEpoch%2!==1||
   typeof g.token!=='string'||!/^[a-zA-Z0-9_-]{32,160}$/.test(g.token)||secrets.has(g.token)||grants.has(g.deviceId))bad('invalid_continuation_config');
  grants.set(g.deviceId,Object.freeze({...g}));secrets.add(g.token);
 }
 const port=openContinuationMailbox(db,{enabled:true,now:options.now??Date.now});
 db.exec('PRAGMA synchronous=FULL;CREATE TABLE IF NOT EXISTS h1_key(a TEXT NOT NULL,d TEXT NOT NULL,e INTEGER NOT NULL,h TEXT NOT NULL UNIQUE,PRIMARY KEY(a,d,e))');
 const enroll=[];
 for(const g of grants.values()){
  const a=g.accountId,d=g.deviceId,e=g.scopeEpoch,h=digest(g.token);
  if(tableExists(db,'st1_task_tokens')&&db.prepare('SELECT 1 FROM st1_task_tokens WHERE h=?').get(h))bad('invalid_continuation_config');
  const current=db.prepare('SELECT e,onFlag FROM h1_dev WHERE a=? AND d=?').get(a,d),pin=db.prepare('SELECT h FROM h1_key WHERE a=? AND d=? AND e=?').get(a,d,e);
  if(pin&&pin.h!==h)bad('invalid_continuation_config');
  if(!pin&&db.prepare('SELECT 1 FROM h1_key WHERE h=?').get(h))bad('invalid_continuation_config');
  if((current?.e??0)>e)continue;
  if((current?.e??0)!==e){
   if((current?.e??0)!==e-1||current?.onFlag===1)bad('invalid_continuation_config');
   enroll.push({a,d,e,h,pin});
  }else if(!pin||!current.onFlag)bad('invalid_continuation_config');
 }
 // Removing an operator-authorized grant also closes its access generation and
 // immediately deletes affected pending ciphertext. Stale config cannot restore it.
 for(const {a,d,e} of db.prepare('SELECT a,d,e FROM h1_dev WHERE onFlag=1').all()){
  const configured=grants.get(d);
  if(configured?.accountId!==a||configured.scopeEpoch!==e)port.setAccess(a,d,e,false);
 }
 for(const {a,d,e,h,pin} of enroll){
  if(!pin)db.prepare('INSERT INTO h1_key VALUES(?,?,?,?)').run(a,d,e,h);
  port.setAccess(a,d,e-1,true);
 }
 async function handle(req,res,{readBody,json,maxBody}){
  if(req.method!=='POST'||req.url!=='/v1/continuations')return json(res,404,{ok:false,error:'not_found'});
  const ip=req.socket.remoteAddress,fp=req.headers['x-forwarded-proto'];
  const trustedPeer=['127.0.0.1','::1','::ffff:127.0.0.1'].includes(ip)||(proxy!==null&&(ip===proxy||ip==='::ffff:'+proxy));
  if(!req.socket.encrypted&&!(trustedPeer&&fp==='https'))return json(res,403,{ok:false,error:'secure_transport_required'});
  if(!/^application\/json(?:\s*;|$)/i.test(String(req.headers['content-type']??'')))return json(res,415,{ok:false,error:'json_required'});
  const d=String(req.headers['x-device-id']??''),g=grants.get(d);if(!g)return json(res,401,{ok:false,error:'unauthorized'});
  const cap=Math.min(16384,maxBody);if(Number(req.headers['content-length']??0)>cap)return json(res,413,{ok:false,error:'body_too_large'});
  let body;try{body=await readBody(req,cap);}catch(e){if(e.code==='body_too_large')return json(res,413,{ok:false,error:e.code});throw e;}
  const auth=verifySignedRequest({req,body,token:g.token,deviceId:d,clockSkewSec});
  if(!auth.ok||!Number.isSafeInteger(auth.timestamp)||!/^[A-Za-z0-9_-]{8,100}$/.test(auth.nonce))return json(res,401,{ok:false,error:'unauthorized'});
  const nonceKey='h1:'+g.accountId+':'+d;
  const p={accountId:g.accountId,deviceId:d,epoch:g.scopeEpoch};let b;
  try{b=JSON.parse(body.toString('utf8'));}catch(e){if(e instanceof SyntaxError)return json(res,400,{ok:false,error:'bad_json'});throw e;}
  try{
   if(b?.action==='disconnect'){
    shape(b,['action','scopeEpoch']);const row=db.prepare('SELECT e,onFlag FROM h1_dev WHERE a=? AND d=?').get(p.accountId,d);
    if(b.scopeEpoch===p.epoch&&row?.e===p.epoch+1&&!row.onFlag){
     if(!rememberNonce(db,nonceKey,auth.nonce,auth.timestamp))return json(res,401,{ok:false,error:'nonce_reused'});
     return json(res,200,{ok:true,scopeEpoch:row.e});
    }
   }
   port.check(p);
   if(!rememberNonce(db,nonceKey,auth.nonce,auth.timestamp))return json(res,401,{ok:false,error:'nonce_reused'});
   if(b?.action==='status'){shape(b,['action']);return json(res,200,{ok:true,protocol:1,accountId:g.accountId,deviceId:d,scopeEpoch:g.scopeEpoch});}
   if(b?.scopeEpoch!==p.epoch)bad('stale_handoff_scope');
   let result;
   switch(b.action){
    case 'offer': shape(b,['action','scopeEpoch','offer']);result=port.offer(p,b.offer);break;
    case 'list': shape(b,['action','scopeEpoch']);result={items:port.list(p)};break;
    case 'accept':shape(b,['action','scopeEpoch','handoffId','allowRubric']);result=port.accept(p,b.handoffId,b.allowRubric);break;
    case 'send':shape(b,['action','scopeEpoch','meta','envelope']);result=port.send(p,b.meta,b.envelope);break;
    case 'ack':shape(b,['action','scopeEpoch','handoffId','opId']);result=port.ack(p,b.handoffId,b.opId);break;
    case 'inspect': case 'inbox':case 'receipts':case 'revoke':shape(b,['action','scopeEpoch','handoffId']);
      if(b.action==='inbox')result={items:port.inbox(p,b.handoffId)};else result=port[b.action](p,b.handoffId);break;
    case 'disconnect':shape(b,['action','scopeEpoch']);result={scopeEpoch:port.setAccess(p.accountId,d,p.epoch,false)};break;
    default:bad('invalid_handoff_shape');
   }
   return json(res,200,{ok:true,...result});
  }catch(e){
    const code=e.code;
    const status=code==='handoff_denied'?403:['handoff_op_reused','handoff_id_reserved','handoff_attempt_in_use','first_message_sealed','duplicate_nonce','stale_handoff_scope'].includes(code)?409:
     code==='handoff_capacity'?429:['invalid_handoff_shape','invalid_handoff_id','invalid_handoff_metadata','invalid_offer','invalid_handoff_envelope'].includes(code)?400:null;
    if(!status)throw e;return json(res,status,{ok:false,error:code});
  }
 }
 return Object.assign(handle,{expire:port.expire});
}
