import { badgeIdentity, studioBadgeCall } from './shared-tasks-badge.mjs';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { checkedFields, checkedEndpoint, validId, createTaskTransport } from './shared-tasks-wire.mjs';

const newid=()=>randomUUID().replaceAll('-','');
const int=(n)=>Number.isSafeInteger(n)&&n>=0;
const clone=(s)=>structuredClone(s);
const eq=(x,y)=>JSON.stringify(x??null)===JSON.stringify(y??null);
function need(b,code){if(!b)throw new Error(code);}
function trimDoc(f){const {title,kind,due,done,recurrence}=f;return checkedFields({title,kind,due,done,recurrence});}
function fresh(id,doc){return {id,doc,localOrigin:true,ver:1,remoteId:null,remoteRev:0,taskEpoch:0,sharing:false,remote:null,previousId:null,queue:[],conflict:null,deleted:false,card:null,ack:null};}
export function openWorkspace(file,{secrets,request=createTaskTransport(),allowLoopback=false,now=Date.now,localNext=null,badgeCall=studioBadgeCall}={}){
  const db=new DatabaseSync(file);
  db.exec("PRAGMA journal_mode=WAL;PRAGMA synchronous=FULL;PRAGMA busy_timeout=5000;CREATE TABLE IF NOT EXISTS ws1(k INTEGER PRIMARY KEY CHECK(k=1),v TEXT NOT NULL)");
  const read=()=>JSON.parse(db.prepare('SELECT v FROM ws1 WHERE k=1').get()?.v??'{"rows":{},"config":null,"cursor":0,"serial":0,"ackLog":{}}');
  function tx(fn){db.exec('BEGIN IMMEDIATE');try{const s=read(),result=fn(s);s.serial++;db.prepare('INSERT OR REPLACE INTO ws1 VALUES(1,?)').run(JSON.stringify(s));db.exec('COMMIT');return result;}catch(e){db.exec('ROLLBACK');throw e;}}
  function current(s,id,v){need(validId(id)&&Object.hasOwn(s.rows,id),'not_found');const r=s.rows[id];if(v!==undefined)need(r.ver===v,'stale_view');return r;}
  function cfg(s){const c=s.config;need(c&&!c.disconnect,'not_connected');return c;}
  function addOp(s,r,action,patch,preimage=null){const c=cfg(s),pred=r.queue.at(-1);
    const op={opId:newid(),originDeviceId:c.deviceId,scopeEpoch:c.scopeEpoch,taskId:r.remoteId,taskEpoch:r.taskEpoch,baseRev:r.remoteRev,action};
    if(patch)op.patch=clone(patch);
    r.queue.push({op,afterOp:pred?.op.opId??null,preimage:preimage?Object.fromEntries(Object.keys(patch||{}).map(k=>[k,clone(preimage[k]??null)])):null,prepared:false});
  }
  function share(s,r){cfg(s);need(!(r.doc.done&&r.doc.recurrence),'share_active_occurrence_instead');need(!r.sharing&&!r.remoteId&&!r.deleted,'not_shareable');r.remoteId=newid();r.remoteStartRev=0;r.knownHolders=[];r.sharing=true;r.taskEpoch=1;addOp(s,r,'create',r.doc);}
  function applyDoc(s,r,doc){need(!r.deleted&&!r.conflict,'resolve_conflict_first');if(r.card&&doc.due!==r.doc.due)cardFields(r.card.title,doc.due);const before=r.doc;const p={};for(const k of ['title','kind','due','done','recurrence'])if(!eq(doc[k],before[k]))p[k]=doc[k]??null;
    if(!Object.keys(p).length)return;r.doc=doc;r.ver++;if(r.sharing)addOp(s,r,'edit',p,before);
    if(!r.sharing && !before.done && doc.done && doc.recurrence && localNext && !r.spawned && !Object.values(s.rows).some(t=>t.previousId===r.id)){
      const nextDue=localNext(doc,now(),r.anchor??doc.due);if(nextDue!=null){const next=fresh(newid(),{...clone(doc),due:nextDue,done:false});r.spawned=true;next.previousId=r.id;next.anchor=r.anchor??doc.due;s.rows[next.id]=next;}
    }
  }
  function clearing(s,r,kind,rev=0){
    if(!s.config||!r.remoteId)return;s.clearReceipts??={};const key=identity(s.config)+':'+r.remoteId;
    const proof=s.clearReceipts[key]??={scope:identity(s.config),label:r.id.slice(-6),kind,rev:0,known:[],acked:[]};
    for(const peer of r.knownHolders||[])if(!proof.known.includes(peer))proof.known.push(peer);const first=r.remoteStartRev||r.remoteRev;for(const [peer,cursor] of Object.entries(s.peers||{}))if(first>0&&cursor>=first&&!proof.known.includes(peer))proof.known.push(peer);
    if(rev>proof.rev)proof.rev=rev;
  }
  function scrubBadge(s,r){
    const d=s.badge;if(!d)return;const ids=new Set(Object.entries(d.mapping||{}).filter(([,local])=>local===r.id).map(([key])=>+key));
    if(!ids.size)return;const strip=a=>(a||[]).filter(i=>!ids.has(i.id));
    if((d.lastItems||[]).some(i=>ids.has(i.id))){d.lastItems=strip(d.lastItems);d.needsRefresh=true;}
    for(const f of [d.flight,...(d.superseded||[])])if(f?.items?.some(i=>ids.has(i.id))){f.items=strip(f.items);f.meta=(f.meta||[]).filter(m=>m.id!==r.id);f.scrubbed=true;d.needsRefresh=true;}
    if(d.flight?.scrubbed){(d.superseded??=[]).push(d.flight);d.flight=null;}
  }
  function retire(s,r){scrubBadge(s,r);(s.retired??={})[r.id]=true;delete s.rows[r.id];}
  function detach(s,r){clearing(s,r,r.deleted?'delete':'withdraw');need(r.remoteId,'not_shared');if(r.localOrigin===false){scrubBadge(s,r);r.deleted=true;r.card=null;r.remote=null;r.doc={title:'已撤回事项',kind:'none',due:null,done:false};r.cleanKind='withdraw';}r.sharing=false;r.conflict=null;r.queue=[];r.blocked=null;r.revoke=true;r.ver++;if(s.config?.disconnect)r.revoke=true;}
  function cardFields(title,due){
    need(typeof title==='string'&&title.trim()===title&&/^[ -~\u4e00-\u9fff]{1,16}$/u.test(title),'short_title_1_to_16');
    need(due===null||(int(due)&&due>=1577836800000&&due<=4102444799999),'badge_due_out_of_range');
  }
  function projectionIssue(r){if(!r.card)return null;try{cardFields(r.card.title,r.doc.due);return null;}catch(e){return e.message;}}
  function projection(s,r,title){cardFields(title,r.doc.due);
    need(!r.deleted,'not_found');if(!r.card)need(Object.values(s.rows).filter(x=>!x.deleted&&x.card).length<6,'six_cards_full');
    r.card={title};r.ver++;
  }
  function snapshot(){const s=read(),c=s.config;return {ok:true,clearReceipts:Object.values(s.clearReceipts||{}).map(p=>({label:p.label,kind:p.kind,server:p.rev>0,known:p.known.length,acked:p.acked.length})),badge:s.badge?{did:s.badge.did,host:s.badge.host,epoch:s.badge.epoch,rev:s.badge.rev,flight:!!s.badge.flight,offer:s.badge.ticket??null,auto:s.badge.auto===true}:null,serial:s.serial,unconfirmedRemote:s.unconfirmedRemote===true,config:c?{endpoint:c.endpoint,deviceId:c.deviceId,scopeEpoch:c.scopeEpoch,disconnect:c.disconnect===true,auto:c.auto===true}:null,rows:Object.values(s.rows).filter(r=>!r.deleted||r.conflict||r.revoke||r.queue.length).map(r=>({id:r.id,ver:r.ver,doc:r.doc,deleted:r.deleted,sharing:r.sharing,receivedOnly:r.localOrigin===false,status:r.conflict?'conflict':r.blocked?'blocked':r.revoke?'revocation_pending':r.queue.length?'pending':r.sharing?(Object.values(s.peers||{}).some(cursor=>cursor>=r.remoteRev)&&r.remoteRev>0?'peer_received':'cloud_received'):'local',error:r.blocked||null,conflict:r.conflict,card:r.card,cardError:projectionIssue(r),cardAck:r.card&&!projectionIssue(r)&&r.ack?.ver===r.ver?'badge_received':null}))};}
  function portable(){const s=read();const data={format:'studyguard-local-tasks/1',exportedAt:new Date(now()).toISOString(),rows:Object.values(s.rows).filter(r=>!r.deleted).map(r=>({id:r.id,doc:clone(r.doc),previousId:r.previousId??null,spawned:r.spawned===true,anchor:r.anchor??null}))};need(data.rows.length<=2000&&Buffer.byteLength(JSON.stringify(data),'utf8')<=500000,'backup_too_large');return data;}
  function transfer(ids){return tx(s=>{need(Array.isArray(ids)&&ids.length>0&&ids.length<=2000&&new Set(ids).size===ids.length,'invalid_transfer_selection');
    s.sourceId??=randomUUID();const data={format:'studyguard-task-transfer-v1',sourceId:s.sourceId,items:ids.map(id=>{const r=current(s,id);need(!r.deleted,'not_found');return {id:r.id,fields:clone(r.doc)};})};need(Buffer.byteLength(JSON.stringify(data),'utf8')<=500000,'backup_too_large');return data;});}
  function change(input){return tx(s=>{
    const a=input.action;
    if(a==='autosync'){need(s.config&&!s.config.disconnect&&typeof input.enabled==='boolean','not_connected');s.config.auto=input.enabled;return;}
    if(a==='badge_autosync'){need(s.badge?.epoch>0&&!s.badge.ticket&&typeof input.enabled==='boolean','enroll_v3_required');s.badge.auto=input.enabled;return;}
    if(a==='import_transfer'){
      const t=input.data;need(t?.format==='studyguard-task-transfer-v1'&&typeof t.sourceId==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(t.sourceId)&&Array.isArray(t.items)&&t.items.length>0&&t.items.length<=2000&&new Set(t.items.map(x=>x?.id)).size===t.items.length,'invalid_transfer');
      s.importMap??={};for(const item of t.items){need(validId(item.id),'invalid_transfer');const d=checkedFields(item.fields);if(t.sourceId===s.sourceId)continue;const key='transfer:'+t.sourceId.toLowerCase()+':'+item.id;if(s.importMap[key])continue;const r=fresh(newid(),d);s.rows[r.id]=r;s.importMap[key]=r.id;}return;
    }
    if(a==='restore_portable'){
      const rows=input.data?.rows;need(input.data?.format==='studyguard-local-tasks/1'&&Array.isArray(rows)&&rows.length<=2000&&new Set(rows.map(r=>r?.id)).size===rows.length,'invalid_backup');
      for(const x of rows){need(x&&validId(x.id)&&!['constructor','prototype','__proto__'].includes(x.id)&&typeof x.spawned==='boolean'&&(x.anchor===null||int(x.anchor))&&(x.previousId===null||validId(x.previousId)),'invalid_backup');const doc=checkedFields(x.doc);if(Object.hasOwn(s.rows,x.id)||s.retired?.[x.id])continue;const r=fresh(x.id,doc);r.spawned=x.spawned;r.anchor=x.anchor;r.previousId=x.previousId;s.rows[r.id]=r;}return;}
    if(a==='import_studyguard_selected'){
      need(Array.isArray(input.items)&&input.items.length>0&&input.items.length<=500,'invalid_import');s.importMap??={};for(const x of input.items){need(/^[a-f0-9]{64}$/.test(x.id),'invalid_import');const key='studyguard:'+x.id;if(s.importMap[key])continue;const r=fresh(newid(),checkedFields(x.fields));s.rows[r.id]=r;s.importMap[key]=r.id;}return;
    }
    if(a==='import_legacy'){
      need(Array.isArray(input.rows)&&input.rows.length>=1&&input.rows.length<=6&&/^[a-f0-9]{64}$/.test(input.source),'invalid_import');
      s.importMap??={};for(const row of input.rows){
        need(Number.isSafeInteger(row.legacyId)&&row.legacyId>0&&row.legacyId<=2147483647,'invalid_import');
        const key=input.source+':'+row.legacyId;if(s.importMap[key])continue;
        const r=fresh(newid(),checkedFields(row.doc));r.legacy={source:input.source,id:row.legacyId};s.rows[r.id]=r;s.importMap[key]=r.id;
      }return;}
    if(a==='configure_badge'){const d=badgeIdentity(input.host,input.did);
      need(input.confirm===true,'confirm_badge');if(s.badge&&s.badge.did!==d.did)throw new Error('previous_badge_bound');s.badge??={...d,epoch:null,rev:0,nextId:1,mapping:{},flight:null};s.badge.host=d.host;return;}
    if(a==='create'){const r=fresh(newid(),checkedFields(input.doc));s.rows[r.id]=r;if(input.share===true)share(s,r);if(input.card!=null)projection(s,r,input.card);return r.id;}
    if(a==='forget'){
      need(s.config?.disconnect===true,'stop_sharing_first');for(const r of Object.values(s.rows)){if(r.remoteId){r.remoteId=null;r.remoteRev=0;r.taskEpoch=0;r.revoke=false;r.sharing=false;r.queue=[];r.conflict=null;r.remote=null;r.ver++;}}
      s.config=null;s.peers={};s.cursor=0;s.unconfirmedRemote=true;return;}
    if(a==='disconnect'){const c=cfg(s);c.disconnect=true;for(const r of Object.values(s.rows)){if(!r.remoteId)continue;if(r.localOrigin===false){retire(s,r);continue;}r.sharing=false;r.queue=[];r.conflict=null;r.remote=null;r.blocked=null;r.ver++;}return;}
    const r=current(s,input.id,input.ver);need(int(input.ver),'invalid_revision');
    if(a==='edit'){applyDoc(s,r,checkedFields(input.doc));return;}
    if(a==='copy_local'){need(r.sharing&&!r.deleted&&r.localOrigin===false,'not_shareable');const n=fresh(newid(),clone(r.doc));s.rows[n.id]=n;return;}
    if(a==='share'){share(s,r);r.ver++;return;}
    if(a==='withdraw'){const series=r.seriesId??r.remoteId;detach(s,r);for(const other of Object.values(s.rows))if(other!==r&&other.sharing&&other.seriesId===series)detach(s,other);return;}
    if(a==='delete'){need(!r.deleted,'not_found');r.deleted=true;r.card=null;r.ver++;
      if(r.sharing){clearing(s,r,'delete');r.conflict=null;r.queue=[];r.blocked=null;if(!r.remoteRev)detach(s,r);else addOp(s,r,'delete');}
      else if(!r.remoteId){s.retired??={};s.retired[r.id]=true;delete s.rows[r.id];}return;}
    if(a==='card'){if(input.shortTitle===null){r.card=null;r.ver++;}else projection(s,r,input.shortTitle);return;}
    if(a==='resolve'){need(r.conflict&&!r.revoke,'no_conflict');need(['remote','local','copy'].includes(input.choice),'invalid_choice');
      const rf=r.conflict.remote;const local=clone(r.doc),removed=r.deleted;r.queue=[];r.blocked=null;r.conflict=null;r.ver++;
      if(input.choice==='copy'){const n=fresh(newid(),local);s.rows[n.id]=n;}
      if(rf.state!=='live'){need(input.choice!=='local','copy_as_new');r.deleted=true;r.card=null;r.sharing=false;return;}
      r.remoteRev=rf.rev;r.doc=trimDoc(rf.fields);r.deleted=false;
      if(input.choice==='local'){if(removed){addOp(s,r,'delete');r.deleted=true;r.card=null;}else applyDoc(s,r,local);}return;}
    throw new Error('unknown_action');
  });}
  let busy=false;
  async function exclusive(fn){need(!busy,'sync_busy');busy=true;try{return await fn();}finally{busy=false;}}
  const identity=(c)=>[c.endpoint,c.accountId,c.deviceId,c.scopeEpoch].join('/');
  function protectedMode(){need(secrets?.getMode?.()==='dpapi','protected_storage_required');}
  function creds(c){protectedMode();need(typeof c.secret==='string'&&c.secret.startsWith('enc:v1:'),'protected_storage_required');return {...c,token:secrets.decryptString(c.secret)};}
  async function connect(input){return exclusive(async()=>{need(!read().config,'disconnect_previous_first');const endpoint=checkedEndpoint(input.endpoint,allowLoopback);need(validId(input.deviceId)&&typeof input.token==='string'&&/^[a-zA-Z0-9_-]{32,256}$/.test(input.token),'invalid_dedicated_grant');
    protectedMode();const reply=await request({endpoint,deviceId:input.deviceId,token:input.token},{action:'status'});
    need(reply.protocol===1&&reply.deviceId===input.deviceId&&validId(reply.accountId)&&int(reply.scopeEpoch)&&reply.scopeEpoch>0,'unsupported_service');
    protectedMode();const secret=secrets.encryptString(input.token);need(typeof secret==='string'&&secret.startsWith('enc:v1:')&&secret!==input.token,'protected_storage_required');
    tx(s=>{need(!s.config,'disconnect_previous_first');s.cursor=0;s.peers={};s.config={endpoint,deviceId:input.deviceId,accountId:reply.accountId,scopeEpoch:reply.scopeEpoch,secret,disconnect:false};});return snapshot();});}
  function reconcile(s,item){
    need(validId(item.taskId)&&int(item.rev)&&int(item.taskEpoch)&&['live','deleted','revoked'].includes(item.state),'invalid_change');
    let r=Object.values(s.rows).find(x=>x.remoteId===item.taskId);
    if(!r){if(item.state!=='live')return;r=fresh(newid(),trimDoc(item.fields));r.localOrigin=false;r.remoteId=item.taskId;r.remoteStartRev=item.rev;r.knownHolders=[];r.sharing=true;r.taskEpoch=item.taskEpoch;s.rows[r.id]=r;}
    if(r.revoke||item.rev<r.remoteRev)return;if(item.state!=='live'){if(r.deleted)clearing(s,r,'delete',item.rev);retire(s,r);return;}if(item.state==='live'&&validId(item.fields?.seriesId))r.seriesId=item.fields.seriesId;
    const remote=item.state==='live'?{state:'live',rev:item.rev,fields:trimDoc(item.fields)}:{state:item.state,rev:item.rev};
    if(r.queue.length||r.conflict){r.remote=remote;if(r.blocked||r.conflict||item.state!=='live'){r.conflict={local:clone(r.doc),remote};r.ver++;}return;}
    if(item.state==='live'){r.doc=remote.fields;r.deleted=false;}else{r.deleted=true;r.card=null;r.sharing=false;}
    r.remoteRev=item.rev;r.remote=remote;r.ver++;
  }
  async function sync(){return exclusive(async()=>{
    const c=read().config;need(c,'not_connected');const key=identity(c);
    const same=s=>s.config&&identity(s.config)===key;
    function validLocal(r,op){const s=read(),cur=s.rows[r.id];return same(s)&&!s.config.disconnect&&cur?.sharing&&!cur.revoke&&!cur.conflict&&cur.queue[0]?.op.opId===op.opId;}
    const call=(command)=>request(creds(c),command);
    async function findRemote(id,since){
      let after=Math.max(0,since-1);for(let n=0;n<1024;n++){const page=await call({action:'changes',after,limit:128});
        need(Array.isArray(page.items)&&int(page.cursor)&&page.cursor>=after,'bad_receipt');
        const hit=page.items.find(x=>x.taskId===id);if(hit)return hit;
        if(!page.more)return null;need(page.cursor>after,'invalid_cursor');after=page.cursor;
      }throw new Error('sync_page_limit');
    }
    if(c.disconnect){await call({action:'disconnect',scopeEpoch:c.scopeEpoch});tx(s=>{need(same(s),'scope_changed');for(const r of Object.values(s.rows))if(r.remoteId){r.remoteId=null;r.remoteRev=0;r.taskEpoch=0;r.revoke=false;r.sharing=false;r.queue=[];r.conflict=null;r.remote=null;r.ver++;}s.config=null;s.peers={};s.cursor=0;});return snapshot();}
    const status=await call({action:'status'});need(status.protocol===1&&status.accountId===c.accountId&&status.deviceId===c.deviceId&&status.scopeEpoch===c.scopeEpoch,'scope_changed');
    for(const id of Object.keys(read().rows)){
      for(let n=0;n<64;n++){const s=read(),r=s.rows[id];if(!same(s)||s.config.disconnect)break;
        if(r?.revoke){const ack=await call({action:'revoke',taskId:r.remoteId,taskEpoch:r.taskEpoch,scopeEpoch:c.scopeEpoch});need(int(ack.rev)&&ack.rev>0&&ack.epoch===r.taskEpoch+1,'missing_revocation_receipt');
          tx(t=>{const x=t.rows[id];if(!same(t)||!x?.revoke||x.remoteId!==r.remoteId)return;clearing(t,x,x.cleanKind||(x.deleted?'delete':'withdraw'),ack.rev);if(x.deleted){retire(t,x);return;}x.remoteId=null;x.revoke=false;x.remote=null;x.remoteRev=0;x.taskEpoch=0;x.ver++;});break;}
        let q=r?.queue[0],op=q?.op;if(!op||!validLocal(r,op))break;
        if(op.action==='edit'&&!q.prepared){
          const remote=await findRemote(op.taskId,op.baseRev);
          if(!validLocal(r,op))break;
          const current=remote?.state==='live'?trimDoc(remote.fields):null;
          if(!current||Object.keys(op.patch).some(k=>!eq(current[k],q.preimage?.[k])&&!eq(current[k],op.patch[k]))){
            tx(t=>{const x=t.rows[id];if(!same(t)||x?.queue[0]?.op.opId!==op.opId)return;x.conflict={local:clone(x.doc),remote:current?{rev:remote.rev,state:'live',fields:current}:{rev:remote?.rev??x.remoteRev,state:remote?.state??'deleted'}};x.blocked='field_conflict';x.ver++;});break;
          }
          tx(t=>{const x=t.rows[id];if(!same(t)||x?.queue[0]?.op.opId!==op.opId)return;x.queue[0].op.baseRev=remote.rev;x.queue[0].prepared=true;});
          q=read().rows[id]?.queue[0];if(q?.op.opId!==op.opId)break;op=q.op;
        }
        try{
          if(op.action==='create'){const g=await call({action:'grant',taskId:op.taskId,scopeEpoch:c.scopeEpoch});need(g.taskEpoch===op.taskEpoch,'scope_changed');}
          if(!validLocal(r,op))break;
          const reply=await call({action:'apply',op});need(int(reply.rev)&&reply.rev>0,'bad_receipt');
          tx(t=>{const x=t.rows[id];if(!same(t)||!x?.sharing||x.queue[0]?.op.opId!==op.opId)return;if(op.action==='delete'){clearing(t,x,'delete',reply.rev);retire(t,x);return;}if(op.action==='create')x.remoteStartRev=reply.rev;x.queue.shift();x.remoteRev=reply.rev;x.blocked=null;x.ver++;
            if(x.queue[0]?.afterOp===op.opId){x.queue[0].op.baseRev=reply.rev;x.queue[0].afterOp=null;}
          });
        }catch(e){if(!['field_conflict','retired_id','invalid_base','scope_denied','stale_operation_scope'].includes(e.code))throw e;
          tx(t=>{const x=t.rows[id];if(!x||!same(t)||x.queue[0]?.op.opId!==op.opId)return;x.blocked=e.code;if(x.remote)x.conflict={local:clone(x.doc),remote:x.remote};x.ver++;});break;}
      }
    }
    let pages=0;while(pages++<128){const s=read();if(!same(s)||s.config.disconnect)break;const p=await call({action:'changes',after:s.cursor,limit:64});
      need(Array.isArray(p.items)&&int(p.cursor)&&p.cursor>=s.cursor&&(!p.more||p.cursor>s.cursor),'invalid_cursor');
      tx(t=>{if(!same(t)||t.config.disconnect)return;need(t.cursor===s.cursor,'stale_cursor');for(const x of p.items)reconcile(t,x);t.cursor=p.cursor;});if(p.more!==true)break;
    }
    const final=read();if(same(final)&&!final.config.disconnect){await call({action:'ack',scopeEpoch:c.scopeEpoch,cursor:final.cursor});const data=await call({action:'peers'});need(Array.isArray(data.peers),'invalid_receipt');tx(t=>{if(!same(t)||t.config.disconnect)return;t.peers=Object.fromEntries(data.peers.filter(p=>validId(p.deviceId)&&p.deviceId!==c.deviceId&&int(p.cursor)).map(p=>[p.deviceId,p.cursor]));for(const r of Object.values(t.rows)){if(!r.remoteId||!(r.remoteStartRev||r.remoteRev))continue;r.knownHolders??=[];for(const [peer,cursor] of Object.entries(t.peers))if(cursor>=(r.remoteStartRev||r.remoteRev)&&!r.knownHolders.includes(peer))r.knownHolders.push(peer);}for(const receipt of Object.values(t.clearReceipts||{})){if(receipt.scope!==identity(t.config)||!receipt.rev)continue;for(const peer of receipt.known)if((t.peers[peer]??-1)>=receipt.rev&&!receipt.acked.includes(peer))receipt.acked.push(peer);}});}
    return snapshot();});}
  async function badgeHandoff(input){return exclusive(async()=>{
    need(input.confirm===true,'confirm_badge');const b=read().badge;need(b,'configure_badge_first');
    need(!b.flight&&!b.superseded?.length,'handoff_pending_receipt');
    const call=(operation,payload)=>badgeCall({host:b.host,did:b.did,operation,payload});
    if(input.action==='badge_offer'){
      const target=input.target??'self';need(target==='self'||/^[a-f0-9]{16}$/.test(target),'invalid_target');
      const p=await call('pull',{});need(p?.ok&&p.v===3&&int(p.epoch)&&int(p.rev)&&int(p.seq)&&Array.isArray(p.changes)&&!p.changes.length,'handoff_pending_receipt');
      const legacy=!!p.legacy?.count||!!p.legacy?.rev;
      const args={target,epoch:p.epoch,seq:p.seq};if(legacy){need(!p.enrolled&&target==='self'&&p.legacy.pending===0&&int(input.legacyBase)&&input.legacyBase>0&&input.legacyBase===p.legacy.rev,'legacy_backup_required');args.legacyBase=input.legacyBase;}
      else need(input.legacyBase==null,'legacy_backup_mismatch');
      if(p.enrolled){need(b.epoch===p.epoch&&b.rev===p.rev&&Array.isArray(b.lastItems)&&b.lastItems.length===0,'clear_owned_projection_first');}
      tx(s=>{need(s.badge?.did===b.did,'badge_changed');s.badge.ticket={target,epoch:p.epoch};s.badge.auto=false;});
      const result=await call('offer',args);need(result?.ok&&result.v===3&&result.epoch===p.epoch,'handoff_offer_unconfirmed');
      return snapshot();
    }
    if(input.action==='badge_cancel'){tx(s=>{need(s.badge?.did===b.did,'badge_changed');s.badge.ticket=null;});return snapshot();}
    need(input.action==='badge_claim','invalid_badge_operation');const epoch=input.epoch;
    need(int(epoch)&&epoch<2147483647&&(!b.ticket||(b.ticket.epoch===epoch&&b.ticket.target==='self')),'invalid_handoff_epoch');
    // If an accepted claim lost its reply, only an authenticated empty snapshot at
    // the exact new generation is acceptable. No observations at a later generation apply.
    let r;try{r=await call('claim',{epoch});}catch(err){const p=await call('pull',{}).catch(()=>null);if(!p||p.epoch!==epoch+1||!p.enrolled)throw err;r=p;}
    need(r.ok&&r.v===3&&r.enrolled===true&&r.epoch===epoch+1&&r.rev===0&&r.seq===0&&Array.isArray(r.changes)&&!r.changes.length,'handoff_claim_unconfirmed');
    tx(s=>{const d=s.badge;need(d&&d.did===b.did&&!d.flight,'badge_changed');Object.assign(d,{epoch:r.epoch,rev:0,highRev:0,mapping:{},nextId:1,lastItems:[],superseded:[],flight:null,ticket:null,auto:false});
      for(const row of Object.values(s.rows))row.ack=null;
    });return snapshot();});}
  async function badgeSync(){return exclusive(async()=>{
    const b=read().badge;need(b,'configure_badge_first');need(!b.ticket,'handoff_in_progress');
    const callB=(operation,payload)=>badgeCall({host:b.host,did:b.did,operation,payload});
    const p=await callB('pull',{});
    need(p.v===3&&p.enrolled===true&&int(p.epoch)&&int(p.seq)&&int(p.rev)&&Array.isArray(p.changes),'enroll_v3_required');
    tx(s=>{const d=s.badge;need(d&&d.did===b.did,'badge_changed');
      if(d.epoch===null){need(p.rev===0&&!p.changes.length,'existing_board_must_migrate');d.epoch=p.epoch;d.rev=0;}
      need(d.epoch===p.epoch,'ownership_changed');
      const matched=[d.flight,...(d.superseded||[])].find(f=>f?.rev===p.rev&&f.epoch===d.epoch);
      if(matched){
        // Exact persisted flight + device identity/epoch and previous monotonic rev.
        for(const a of matched.meta){const r=s.rows[a.id];if(r?.card&&r.ver===a.ver)r.ack={ver:a.ver};}
        d.rev=p.rev;d.lastItems=matched.items;if(matched.scrubbed)d.needsRefresh=true;if(d.flight?.rev===p.rev)d.flight=null;d.superseded=(d.superseded||[]).filter(f=>f.rev>p.rev);
      }
      need(p.rev===d.rev,'badge_revision_changed');
      for(const evt of p.changes){need(int(evt.id)&&evt.id>0&&int(evt.op)&&evt.op>0&&typeof evt.done==='boolean','invalid_badge_event');
        const id=d.mapping[evt.id],r=id&&s.rows[id];need(id,'unmapped_badge_event');
        const key=[d.did,d.epoch,evt.op].join(':');const receipt=s.ackLog[key];
        if(receipt){need(receipt.id===id&&receipt.done===evt.done,'badge_event_reused');continue;}
        if(r&&!r.deleted){need(!r.conflict,'resolve_conflict_first');applyDoc(s,r,{...r.doc,done:evt.done});}
        s.ackLog[key]={id,done:evt.done};
      }
      const old=d.flight;
      // New device operations supersede an unacknowledged unsent snapshot at the same base.
      const cards=Object.values(s.rows).filter(r=>r.card&&!r.deleted);need(cards.length<=6,'six_cards_full');
      const ready=cards.filter(r=>!projectionIssue(r));const items=cards.map(r=>{let i=Object.keys(d.mapping).find(i=>d.mapping[i]===r.id);
        if(projectionIssue(r))return (d.lastItems||[]).find(item=>item.id===Number(i))||null;
        if(!i){need(d.nextId<=2147483647,'badge_id_exhausted');i=d.nextId++;d.mapping[i]=r.id;}
        return {id:Number(i),text:r.card.title,kind:r.doc.kind==='none'?'':r.doc.kind,due:r.doc.due===null?0:Math.floor(r.doc.due/1000),done:r.doc.done};}).filter(Boolean);
      if(old&&old.base===p.rev&&old.seq===p.seq&&eq(old.expect,p.changes)&&eq(old.items,items))return;
      if(!d.needsRefresh&&!old&&!p.changes.length&&eq(d.lastItems,items)){for(const r of ready)r.ack={ver:r.ver};return;}
      if(old&&old.rev>p.rev){d.superseded??=[];need(d.superseded.length<32,'badge_confirmation_backlog');d.superseded.push(old);}
      const rev=Math.max(p.rev,d.highRev||0,old?.rev||0)+1;need(rev<=2147483647,'badge_revision_exhausted');d.highRev=rev;
      d.flight={base:p.rev,rev,seq:p.seq,epoch:p.epoch,items,expect:clone(p.changes),meta:ready.map(r=>({id:r.id,ver:r.ver}))};
    });
    const f=read().badge.flight;if(!f)return snapshot();
    const {meta,...payload}=f;const reply=await callB('push',{...payload,durable:true});
    need(reply.ok&&reply.v===3&&reply.epoch===f.epoch&&reply.seq===f.seq&&reply.rev===f.rev&&Array.isArray(reply.changes)&&!reply.changes.length,'invalid_badge_ack');
    tx(s=>{const d=s.badge;need(d?.flight?.rev===f.rev&&d.epoch===f.epoch,'badge_changed');d.rev=f.rev;d.lastItems=f.items;d.flight=null;d.superseded=[];d.needsRefresh=false;
      for(const m of meta){const r=s.rows[m.id];if(r?.ver===m.ver)r.ack={ver:r.ver};}
    });return snapshot();});}
  return {snapshot,portable,transfer,change,connect,sync,badgeSync,badgeHandoff,wantsBadgeAuto:()=>{const s=read(),d=s.badge;return !!(d?.auto&&d.epoch>0&&!d.ticket&&(d.needsRefresh||d.flight||d.lastItems?.length||Object.values(s.rows).some(r=>r.card&&!r.deleted)));},wantsAuto:()=>{const c=read().config;return !!(c?.auto||c?.disconnect);},close:()=>db.close()};
}