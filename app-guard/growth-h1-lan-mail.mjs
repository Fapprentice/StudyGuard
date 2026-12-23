// H1 staging port. Receives a trusted, task-independent authenticated device
// principal. No task reader, legacy usage credential or health API is an H1 principal.
import {createHash} from 'node:crypto';
import {validateMeta,validateEnvelope} from './growth-continuation-codec.mjs';
const ids=/^[A-Za-z0-9_-]{1,80}$/;
const HORIZON_MS=14*86400000;
function bad(code){throw Object.assign(new Error(code),{code});}
function id(v){if(typeof v!=='string'||!ids.test(v))bad('invalid_handoff_id');return v;}
function shape(o,ks){if(!o||typeof o!=='object'||Array.isArray(o)||Object.keys(o).length!==ks.length||ks.some(k=>!Object.hasOwn(o,k)))bad('invalid_handoff_shape');}
export function openContinuationMailbox(db,{enabled=false,now=Date.now}={}){
 if(enabled!==true)bad('continuation_disabled');
 db.exec(`CREATE TABLE IF NOT EXISTS h1_dev(a TEXT NOT NULL,d TEXT NOT NULL,e INTEGER NOT NULL,onFlag INTEGER NOT NULL,PRIMARY KEY(a,d));
 CREATE TABLE IF NOT EXISTS h1_offers(a TEXT NOT NULL,h TEXT NOT NULL,attempt TEXT,src TEXT NOT NULL,dst TEXT NOT NULL,se INTEGER NOT NULL,de INTEGER NOT NULL,allowScore INTEGER NOT NULL,expires INTEGER NOT NULL,state TEXT NOT NULL,PRIMARY KEY(a,h));
 CREATE UNIQUE INDEX IF NOT EXISTS h1_active_attempt ON h1_offers(a,attempt) WHERE attempt IS NOT NULL AND state IN ('offered','accepted');
 CREATE TABLE IF NOT EXISTS h1_msg(a TEXT NOT NULL,h TEXT NOT NULL,src TEXT NOT NULL,dst TEXT NOT NULL,op TEXT NOT NULL,kind TEXT NOT NULL,body TEXT,digest TEXT,acked INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(a,h,op));
 CREATE UNIQUE INDEX IF NOT EXISTS h1_once ON h1_msg(a,h,src,kind);
 CREATE TABLE IF NOT EXISTS h1_iv(a TEXT NOT NULL,h TEXT NOT NULL,src TEXT NOT NULL,iv TEXT NOT NULL,PRIMARY KEY(a,h,src,iv));
 CREATE TABLE IF NOT EXISTS h1_cancel(a TEXT NOT NULL,d TEXT NOT NULL,e INTEGER NOT NULL,h TEXT NOT NULL,expires INTEGER NOT NULL,PRIMARY KEY(a,d,e,h));
 CREATE INDEX IF NOT EXISTS h1_cancel_expiry ON h1_cancel(expires);`);
 if(!db.prepare('PRAGMA table_info(h1_offers)').all().some(c=>c.name==='retiredUntil'))db.exec('ALTER TABLE h1_offers ADD COLUMN retiredUntil INTEGER');
 db.prepare("UPDATE h1_offers SET retiredUntil=expires+? WHERE retiredUntil IS NULL AND state IN ('expired','revoked')").run(HORIZON_MS);
 const run=(sql,...args)=>db.prepare(sql).run(...args),one=(sql,...args)=>db.prepare(sql).get(...args),all=(sql,...args)=>db.prepare(sql).all(...args);
 const tx=f=>{db.exec('BEGIN IMMEDIATE');try{const v=f();db.exec('COMMIT');return v;}catch(e){db.exec('ROLLBACK');throw e;}};
 const dev=(a,d)=>one('SELECT * FROM h1_dev WHERE a=? AND d=?',a,d);
 const offer=(a,h)=>one('SELECT * FROM h1_offers WHERE a=? AND h=?',a,h);
 function expire(){const t=now();
   tx(()=>{
     for(const o of all("SELECT a,h FROM h1_offers WHERE state IN ('offered','accepted') AND expires<=?",t))wipe(o.a,o.h,'expired');
     run('DELETE FROM h1_cancel WHERE expires<=?',t);
     run('DELETE FROM h1_offers WHERE retiredUntil<=?',t);
   });
 }
 function wipe(a,h,state){
   run('DELETE FROM h1_msg WHERE a=? AND h=?',a,h);run('DELETE FROM h1_iv WHERE a=? AND h=?',a,h);
   run('UPDATE h1_offers SET state=?,attempt=NULL,allowScore=0,retiredUntil=? WHERE a=? AND h=?',state,now()+HORIZON_MS,a,h);
 }
 function check(p){
   shape(p,['accountId','deviceId','epoch']);id(p.accountId);id(p.deviceId);
   if(!Number.isSafeInteger(p.epoch)||p.epoch<1)bad('handoff_denied');
   const d=dev(p.accountId,p.deviceId);if(!d?.onFlag||d.e!==p.epoch)bad('handoff_denied');
 }
 function owned(p,h){check(p);const o=offer(p.accountId,id(h));
   if(!o||!((o.src===p.deviceId&&o.se===p.epoch)||(o.dst===p.deviceId&&o.de===p.epoch)))bad('handoff_denied');return o;
 }
 const out=o=>({handoffId:o.h,attemptId:o.attempt,from:o.src,to:o.dst,allowRubric:!!o.allowScore,expiresAt:o.expires,state:o.state});
 return Object.freeze({
   // Trusted control plane, NOT a remote unscoped field from the call body.
   setAccess(a,d,base,allowed){
     id(a);id(d);if(!Number.isSafeInteger(base)||base<0||typeof allowed!=='boolean')bad('invalid_grant');
     return tx(()=>{const prior=dev(a,d);if((prior?.e??0)!==base)bad('stale_handoff_scope');
       if(prior&&prior.onFlag===Number(allowed))return prior.e;
       const epoch=base+1;run('INSERT INTO h1_dev VALUES(?,?,?,?) ON CONFLICT(a,d) DO UPDATE SET e=excluded.e,onFlag=excluded.onFlag',a,d,epoch,+allowed);
       if(!allowed){
         for(const o of all("SELECT h FROM h1_offers WHERE a=? AND (src=? OR dst=?) AND state IN ('offered','accepted')",a,d,d))wipe(a,o.h,'revoked');
         run('DELETE FROM h1_cancel WHERE a=? AND d=?',a,d);
       }
       return epoch;});
   },
   check, expire,
   offer(p,b){expire();return tx(()=>{check(p);shape(b,['handoffId','attemptId','to','allowRubric','expiresAt']);
     id(b.handoffId);id(b.attemptId);id(b.to);if(b.to===p.deviceId||typeof b.allowRubric!=='boolean'||!Number.isSafeInteger(b.expiresAt)||b.expiresAt<=now()||b.expiresAt>now()+HORIZON_MS)bad('invalid_offer');
     if(one('SELECT 1 FROM h1_cancel WHERE a=? AND d=? AND e=? AND h=?',p.accountId,p.deviceId,p.epoch,b.handoffId))bad('handoff_id_reserved');
     const target=dev(p.accountId,b.to);if(!target?.onFlag)bad('handoff_denied');
     const prior=offer(p.accountId,b.handoffId);
     if(prior){const match=prior.src===p.deviceId&&prior.se===p.epoch&&prior.de===target.e&&prior.dst===b.to&&prior.attempt===b.attemptId&&prior.allowScore===Number(b.allowRubric)&&prior.expires===b.expiresAt;
       if(!match)bad('handoff_id_reserved');return out(prior);}
     if(one("SELECT 1 FROM h1_offers WHERE a=? AND attempt=? AND state IN ('offered','accepted')",p.accountId,b.attemptId))bad('handoff_attempt_in_use');
     if(one("SELECT count(*) n FROM h1_offers WHERE a=? AND state IN ('offered','accepted')",p.accountId).n>=64)bad('handoff_capacity');
     run("INSERT INTO h1_offers(a,h,attempt,src,dst,se,de,allowScore,expires,state) VALUES(?,?,?,?,?,?,?,?,?,'offered')",p.accountId,b.handoffId,b.attemptId,p.deviceId,b.to,p.epoch,target.e,+b.allowRubric,b.expiresAt);
     return out(offer(p.accountId,b.handoffId));});},
   list(p){expire();check(p);return all("SELECT * FROM h1_offers WHERE a=? AND ((src=? AND se=?) OR (dst=? AND de=?)) AND state IN ('offered','accepted') ORDER BY expires",p.accountId,p.deviceId,p.epoch,p.deviceId,p.epoch).map(out);},
   inspect(p,h){expire();return out(owned(p,h));},
   accept(p,h,allowRubric){expire();return tx(()=>{const o=owned(p,h);
     if(o.dst!==p.deviceId||!['offered','accepted'].includes(o.state)||typeof allowRubric!=='boolean'||!!o.allowScore!==allowRubric)bad('handoff_denied');
     run("UPDATE h1_offers SET state='accepted' WHERE a=? AND h=?",o.a,o.h);return out(offer(o.a,o.h));});},
   revoke(p,h){expire();return tx(()=>{
     check(p);id(h);
     const row=offer(p.accountId,h);
     if(!row){
       // An offline cancellation can arrive before its offer. Reserve only under
       // this origin and authorization generation; no cross-account read/write.
       if(!one('SELECT 1 FROM h1_cancel WHERE a=? AND d=? AND e=? AND h=?',p.accountId,p.deviceId,p.epoch,h)){
         if(one('SELECT count(*) n FROM h1_cancel WHERE a=? AND d=? AND e=?',p.accountId,p.deviceId,p.epoch).n>=128)bad('handoff_capacity');
         run('INSERT INTO h1_cancel VALUES(?,?,?,?,?)',p.accountId,p.deviceId,p.epoch,h,now()+HORIZON_MS);
       }
       return {state:'revoked'};
     }
     const o=owned(p,h);
     if(o.state!=='revoked'&&o.state!=='expired')wipe(o.a,o.h,'revoked');
     return {state:offer(o.a,o.h).state};
   });},
   send(p,m,e){expire();return tx(()=>{validateMeta(m);validateEnvelope(e);const o=owned(p,m.handoffId);
     if(o.state!=='accepted'||o.attempt!==m.attemptId||m.from!==p.deviceId||m.to!==(p.deviceId===o.src?o.dst:o.src))bad('handoff_denied');
     if((m.kind==='continuation'&&m.from!==o.src)||(m.kind==='rubric'&&(!o.allowScore||m.from!==o.dst)))bad('handoff_denied');
     const body=JSON.stringify({iv:e.iv,ct:e.ct,tag:e.tag}),dg=createHash('sha256').update(body).digest('hex');
     const old=one('SELECT * FROM h1_msg WHERE a=? AND h=? AND op=?',o.a,o.h,m.opId);
     if(old){if(old.src!==m.from||old.dst!==m.to||old.kind!==m.kind||old.digest!==dg)bad('handoff_op_reused');return {duplicate:true,received:!!old.acked};}
     if(one('SELECT 1 n FROM h1_msg WHERE a=? AND h=? AND src=? AND kind=?',o.a,o.h,m.from,m.kind))bad('first_message_sealed');
     if(one('SELECT 1 n FROM h1_iv WHERE a=? AND h=? AND src=? AND iv=?',o.a,o.h,m.from,e.iv))bad('duplicate_nonce');
     run('INSERT INTO h1_iv VALUES(?,?,?,?)',o.a,o.h,m.from,e.iv);
     run('INSERT INTO h1_msg VALUES(?,?,?,?,?,?,?,?,0)',o.a,o.h,m.from,m.to,m.opId,m.kind,body,dg);
     return {duplicate:false,received:false};});},
   inbox(p,h){expire();const o=owned(p,h);if(o.state!=='accepted')bad('handoff_denied');
     return all('SELECT * FROM h1_msg WHERE a=? AND h=? AND dst=? AND acked=0 ORDER BY rowid',o.a,o.h,p.deviceId).map(r=>({meta:{v:1,handoffId:o.h,attemptId:o.attempt,from:r.src,to:r.dst,kind:r.kind,opId:r.op},envelope:JSON.parse(r.body)}));},
   ack(p,h,opId){expire();return tx(()=>{const o=owned(p,h);if(o.state!=='accepted')bad('handoff_denied');
     const r=one('SELECT * FROM h1_msg WHERE a=? AND h=? AND op=? AND dst=?',o.a,o.h,id(opId),p.deviceId);
     if(!r)bad('handoff_denied');run('UPDATE h1_msg SET acked=1,body=NULL WHERE a=? AND h=? AND op=?',o.a,o.h,r.op);return {received:true};});},
   receipts(p,h){expire();const o=owned(p,h);if(o.state!=='accepted')bad('handoff_denied');
     return {receipts:all('SELECT op AS opId,acked FROM h1_msg WHERE a=? AND h=? AND src=?',o.a,o.h,p.deviceId).map(r=>({opId:r.opId,received:!!r.acked})),
       firstConflict:one("SELECT count(*) n FROM h1_msg WHERE a=? AND h=? AND kind='first-sealed'",o.a,o.h).n===2};}
 });
}
