// Dedicated task-only adapter. Cookies, legacy Relay tokens, headers claiming an account,
// and task bodies cannot supply a principal. Enable only with scoped operator-issued grants.
import { createHash } from 'node:crypto';
import { isIP } from 'node:net';
import { verifySignedRequest } from './auth.mjs';
import { rememberNonce } from './db.mjs';
import { openSharedTaskLedger } from './shared-task-ledger.mjs';
const ID=/^[A-Za-z0-9_-]{1,80}$/;
function fail(code){throw Object.assign(new Error(code),{code});}
function shape(o, ks) {
  if(!o||typeof o!=='object'||Array.isArray(o)||Object.keys(o).length!==ks.length||ks.some(k=>!Object.hasOwn(o,k))) fail('invalid_fields');
}
const digest=t=>createHash('sha256').update(t).digest('hex');
function config(grants, legacy){
  if(!Array.isArray(grants)||grants.length<1||grants.length>2000) fail('invalid_shared_task_config');
  const byDevice=new Map(),tokens=new Set(legacy.filter(Boolean));
  for(const g of grants){
    shape(g,['accountId','deviceId','scopeEpoch','token']);
    if(typeof g.accountId!=='string'||!ID.test(g.accountId)||typeof g.deviceId!=='string'||!ID.test(g.deviceId)||
      !Number.isSafeInteger(g.scopeEpoch)||g.scopeEpoch<1||g.scopeEpoch%2!==1||
      typeof g.token!=='string'||!/^[a-zA-Z0-9_-]{32,160}$/.test(g.token)||tokens.has(g.token)||byDevice.has(g.deviceId)) fail('invalid_shared_task_config');
    byDevice.set(g.deviceId,Object.freeze({...g})); tokens.add(g.token);
  }
  return byDevice;
}
const invalid=new Set(['invalid_object','invalid_fields','invalid_id','invalid_integer','invalid_title','invalid_kind','invalid_due','invalid_receipt_cursor','invalid_done','empty_patch','invalid_action','invalid_limit','invalid_cursor','invalid_recurrence','invalid_timezone','invalid_civil_time','recurrence_requires_due','future_due_out_of_range']);
const conflicts=new Set(['field_conflict','op_id_reused','invalid_base','retired_id','stale_authorization','stale_operation_scope']);
const loopback=ip=>ip==='127.0.0.1'||ip==='::1'||ip==='::ffff:127.0.0.1';
export function createSharedTaskEndpoint({db, options, legacyTokens=[], clockSkewSec=300}) {
  if(options?.enabled!==true) return null;
  const grants=config(options.grants,legacyTokens);
  const pinnedProxy=options.tlsProxyIp??null;
  if(pinnedProxy!==null && (!isIP(pinnedProxy)||pinnedProxy==='0.0.0.0'||pinnedProxy==='::'))fail('invalid_shared_task_config');
  const api=openSharedTaskLedger(db,{enabled:true,now:options.now??Date.now});
  db.exec('PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS st1_task_tokens(a TEXT NOT NULL,d TEXT NOT NULL,e INTEGER NOT NULL,h TEXT NOT NULL UNIQUE,PRIMARY KEY(a,d,e))');
  db.exec('CREATE TABLE IF NOT EXISTS st1_read_acks(a TEXT NOT NULL,d TEXT NOT NULL,e INTEGER NOT NULL,sent INTEGER NOT NULL,ack INTEGER NOT NULL,PRIMARY KEY(a,d,e))');
  // Configuration is an operator-approved device list. A revoked grant never reactivates
  // on restart. Renew only after revocation and with both a new secret and a NEW generation.
  for(const g of grants.values()){
    const a=g.accountId,d=g.deviceId,e=g.scopeEpoch,h=digest(g.token);
    const existing=db.prepare('SELECT e,allowed FROM st1_devices WHERE a=? AND d=?').get(a,d);
    const pinned=db.prepare('SELECT h FROM st1_task_tokens WHERE a=? AND d=? AND e=?').get(a,d,e);
    if(pinned && pinned.h!==h) fail('invalid_shared_task_config');
    if(!pinned && db.prepare('SELECT 1 FROM st1_task_tokens WHERE h=?').get(h)) fail('invalid_shared_task_config');
    if((existing?.e??0)>e) continue; // explicitly revoked; leave it denied
    if((existing?.e??0)!==e){
      if((existing?.e??0)!==e-1||existing?.allowed===1) fail('invalid_shared_task_config');
      // Pin the secret before enrolling, so a crash cannot leave an unpinned live grant.
      if(!pinned) db.prepare('INSERT INTO st1_task_tokens VALUES(?,?,?,?)').run(a,d,e,h);
      api.setDeviceAccess(a,d,e-1,true);
    } else if(!pinned || !existing.allowed) fail('invalid_shared_task_config');
  }
  return async function handle(req,res,{readBody,json,maxBody}){
    if(req.method!=='POST'||req.url!=='/v1/shared-tasks') return json(res,404,{ok:false,error:'not_found'});
    // Existing Relay deployment is loopback behind TLS termination. Never trust an
    // arbitrary remote forwarded header. Plaintext synthetic traffic is loopback only.
    const peer=req.socket.remoteAddress??'', forwarded=req.headers['x-forwarded-proto'];
    const local=loopback(peer) && (forwarded===undefined||forwarded==='https');
    const pinned=pinnedProxy!==null && (pinnedProxy===peer||('::ffff:'+pinnedProxy)===peer) && forwarded==='https';
    if(!req.socket.encrypted && !local && !pinned) return json(res,403,{ok:false,error:'secure_transport_required'});
    if(!/^application\/json(?:\s*;|$)/i.test(String(req.headers['content-type']??''))) return json(res,415,{ok:false,error:'json_required'});
    const deviceId=String(req.headers['x-device-id']??''), grant=grants.get(deviceId);
    if(!grant) return json(res,401,{ok:false,error:'unauthorized'});
    const len=Number(req.headers['content-length']??0), cap=Math.min(maxBody,32768);
    if(len>cap) return json(res,413,{ok:false,error:'body_too_large'});
    let body;try {body=await readBody(req,cap);}catch(e){if(e.code==='body_too_large') return json(res,413,{ok:false,error:e.code});throw e;}
    const auth=verifySignedRequest({req,body,token:grant.token,deviceId,clockSkewSec});
    if(!auth.ok||!Number.isSafeInteger(auth.timestamp)||!/^[A-Za-z0-9_-]{8,100}$/.test(auth.nonce)) return json(res,401,{ok:false,error:'unauthorized'});
    const p={accountId:grant.accountId,deviceId,epoch:grant.scopeEpoch};
    let b;try{b=JSON.parse(body.toString('utf8'));}catch(e){if(e instanceof SyntaxError)return json(res,400,{ok:false,error:'bad_json'});throw e;}
    try{
      // A lost disconnect ACK may be recovered with the same pinned key and
      // previous epoch while (and only while) that exact grant is still revoked.
      if(b?.action==='disconnect'){
        shape(b,['action','scopeEpoch']);
        const row=db.prepare('SELECT e,allowed FROM st1_devices WHERE a=? AND d=?').get(p.accountId,p.deviceId);
        if(b.scopeEpoch===p.epoch && row?.e===p.epoch+1 && row.allowed===0){
          if(!rememberNonce(db,'st1:'+p.accountId+':'+deviceId,auth.nonce,auth.timestamp)) return json(res,401,{ok:false,error:'nonce_reused'});
          return json(res,200,{ok:true,scopeEpoch:row.e});
        }
      }
      api.checkDevice(p);
      if(!rememberNonce(db,'st1:'+p.accountId+':'+deviceId,auth.nonce,auth.timestamp))return json(res,401,{ok:false,error:'nonce_reused'});
      let value;
      switch(b?.action){
        case 'status': shape(b,['action']); value={protocol:1,accountId:p.accountId,deviceId,scopeEpoch:p.epoch}; break;
        case 'changes': {
          shape(b,['action','after','limit']); value=api.changes(p,b.after,b.limit);
          const current=db.prepare('SELECT sent FROM st1_read_acks WHERE a=? AND d=? AND e=?').get(p.accountId,deviceId,p.epoch)?.sent??0;
          // Only a contiguous sequence from a snapshot may become a peer receipt.
          if(b.after<=current) db.prepare('INSERT INTO st1_read_acks VALUES(?,?,?,?,0) ON CONFLICT(a,d,e) DO UPDATE SET sent=MAX(sent,excluded.sent)').run(p.accountId,deviceId,p.epoch,value.cursor);
          break;
        }
        case 'ack': {
          shape(b,['action','scopeEpoch','cursor']);
          if(b.scopeEpoch!==p.epoch) fail('stale_operation_scope');
          const read=db.prepare('SELECT sent,ack FROM st1_read_acks WHERE a=? AND d=? AND e=?').get(p.accountId,deviceId,p.epoch);
          if(!Number.isSafeInteger(b.cursor)||b.cursor<0||!read||b.cursor>read.sent) fail('invalid_receipt_cursor');
          if(b.cursor>read.ack) db.prepare('UPDATE st1_read_acks SET ack=? WHERE a=? AND d=? AND e=?').run(b.cursor,p.accountId,deviceId,p.epoch);
          value={cursor:Math.max(read.ack,b.cursor)}; break;
        }
        case 'peers':
          shape(b,['action']);
          value={peers:db.prepare('SELECT k.d AS deviceId,k.ack AS cursor FROM st1_read_acks k JOIN st1_devices v ON k.a=v.a AND k.d=v.d AND k.e=v.e WHERE k.a=? AND k.d!=? AND v.allowed=1 AND k.ack>0 ORDER BY k.d').all(p.accountId,deviceId).filter(r=>grants.get(r.deviceId)?.accountId===p.accountId)}; break;
        case 'apply': shape(b,['action','op']); value=api.apply(p,b.op); break;
        case 'grant':
        case 'revoke':
        case 'disconnect':
          shape(b,b.action==='grant'?['action','taskId','scopeEpoch']:b.action==='revoke'?['action','taskId','scopeEpoch','taskEpoch']:['action','scopeEpoch']);
          if(b.scopeEpoch!==p.epoch)fail('stale_operation_scope');
          if(b.action==='grant')value={taskEpoch:api.grantTask(p.accountId,b.taskId)};
          else if(b.action==='revoke')value=api.revokeTask(p.accountId,b.taskId,b.taskEpoch);
          else value={scopeEpoch:api.setDeviceAccess(p.accountId,deviceId,p.epoch,false)};
          break;
        default: fail('invalid_action');
      }
      return json(res,200,{ok:true,...value});
    }catch(e){
      const status=invalid.has(e.code)?400:conflicts.has(e.code)?409:e.code==='scope_denied'?403:null;
      if(status===null) throw e;
      return json(res,status,{ok:false,error:e.code,...(e.fields?{fields:e.fields}:{})});
    }
  };
}
export function taskEndpointEnv(env){
  if(env.RELAY_SHARED_TASKS_ENABLED!=='1') return undefined;
  let grants;try{grants=JSON.parse(env.RELAY_SHARED_TASK_GRANTS??'');}catch(e){if(e instanceof SyntaxError) fail('invalid_shared_task_config');throw e;}
  return {enabled:true,grants,tlsProxyIp:env.RELAY_SHARED_TASK_TLS_PROXY_IP||null};
}
