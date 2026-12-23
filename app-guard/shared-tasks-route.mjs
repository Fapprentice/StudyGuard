import path from 'node:path';
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { openWorkspace } from './shared-tasks-workspace.mjs';
import { nextDue } from './task-recurrence.mjs';
import { openStudioTools, passportToolCall } from './shared-tasks-badge.mjs';
import { sendJson } from './http-utils.mjs';

// This reader never invokes the legacy task-list handler: that handler may settle work and generate rewards.
export function legacyTaskPreview(file){
  let info;try{info=lstatSync(file);}catch(e){if(e.code==='ENOENT')return {revision:'none',items:[]};throw e;}
  if(!info.isFile()||info.isSymbolicLink()||info.size>2097152)throw Error('invalid_legacy_source');
  const src=JSON.parse(readFileSync(file,'utf8'));if(!src||typeof src.date!=='string'||!Array.isArray(src.items)||src.items.length>500)throw Error('invalid_legacy_source');
  const hash=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
  const items=[];const ids=new Set();
  for(const x of src.items){if(typeof x?.id!=='string'||!x.id.trim()||x.id.length>120||typeof x.text!=='string'||!x.text.trim()||typeof x.done!=='boolean')continue;
    const id=hash([src.date,x.id]);if(ids.has(id))throw Error('duplicate_legacy_id');ids.add(id);
    const title=[...x.text.trim().replace(/[\x00-\x1f\x7f]+/gu,' ')].slice(0,120).join('');
    items.push({id,fields:{title,kind:x.src==='main'?'main':'none',due:null,done:x.done}});}
  return {revision:hash(items),items};
}
export function taskHttpController({dataDir,secrets,workspaceFactory=openWorkspace,deviceTool=passportToolCall}){
  let workspace,timer,lastBackgroundStatus;
  const dbFile=path.join(dataDir,'shared-tasks-v1.sqlite');
  const get=()=>workspace??=workspaceFactory(dbFile,{secrets,localNext:(doc,now,anchor)=>nextDue(anchor??doc.due,doc.due,now,doc.recurrence)});
  function schedule(){if(timer)return;let running=false;timer=setInterval(async()=>{if(running)return;running=true;try{const w=get(),cloud=w.wantsAuto(),card=w.wantsBadgeAuto();
      if(!cloud&&!card){clearInterval(timer);timer=null;return;}let ok=true;
      if(cloud){try{await w.sync();}catch{ok=false;}}
      if(card){try{await w.badgeSync();}catch{ok=false;}}
      lastBackgroundStatus=ok?'ok':'waiting';
    }catch{lastBackgroundStatus='waiting';}finally{running=false;}},90000);timer.unref?.();}
  // Do not create storage, contact any device, or start a resident worker on fresh profiles.
  if(existsSync(dbFile))schedule();
  return async function handle(req,res,{port,isLoopback,readBody}) {
    const host=req.headers.host, h={'Cache-Control':'no-store','Vary':'Origin'};
    const deny=(code,msg)=>sendJson(res,code,{ok:false,error:msg},h);
    if(!isLoopback||!['127.0.0.1:'+port,'localhost:'+port].includes(host)||req.headers.origin!=='http://'+host)return deny(403,'same_origin_required');
    if(req.method!=='POST'||!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type']||''))return deny(415,'json_post_required');
    let input;try{input=await readBody(req,524288);}catch{return deny(400,'invalid_body');}
    if(!input||typeof input!=='object'||typeof input.action!=='string')return deny(400,'invalid_body');
    try{
      if(input.action==='preview_studyguard'||input.action==='import_studyguard'){
        const p=legacyTaskPreview(path.join(dataDir,'tasks.json'));if(input.action==='preview_studyguard')return sendJson(res,200,{ok:true,...p},h);
        if(input.revision!==p.revision||!Array.isArray(input.ids)||!input.ids.length||new Set(input.ids).size!==input.ids.length||input.ids.some(id=>!p.items.some(x=>x.id===id)))throw Error('stale_legacy_preview');
        workspace=get();workspace.change({action:'import_studyguard_selected',items:p.items.filter(x=>input.ids.includes(x.id))});return sendJson(res,200,workspace.snapshot(),h);
      }
      if(input.action==='import_studyguard_selected')throw Error('use_preview_first');
      workspace=get();
      if(input.action==='device_tool')return sendJson(res,200,await deviceTool(workspace.snapshot().badge,input),h);
      if(input.action==='studio_tools'){await openStudioTools();return sendJson(res,200,workspace.snapshot(),h);}
      if(input.action==='export_transfer')return sendJson(res,200,{ok:true,backup:workspace.transfer(input.ids)},h);
      if(input.action==='export_portable')return sendJson(res,200,{ok:true,backup:workspace.portable()},h);
      if(input.action==='snapshot')return sendJson(res,200,{...workspace.snapshot(),lastBackgroundStatus},h);
      if(input.action==='connect')return sendJson(res,200,await workspace.connect(input),h);
      if(['badge_offer','badge_claim','badge_cancel'].includes(input.action))return sendJson(res,200,await workspace.badgeHandoff(input),h);
      if(input.action==='badge_sync')return sendJson(res,200,await workspace.badgeSync(),h);
      if(input.action==='sync')return sendJson(res,200,await workspace.sync(),h);
      workspace.change(input);if(workspace.wantsAuto()||workspace.wantsBadgeAuto())schedule();return sendJson(res,200,workspace.snapshot(),h);
    }catch(err){
      // API errors never echo request data, credentials, paths, or remote response bodies.
      const safe=String(err.code||err.message);
      const msg=/^[a-z][a-z0-9_]{0,70}$/.test(safe)?safe:'operation_failed';
      return deny(['stale_view','sync_busy','field_conflict','scope_changed'].includes(msg)?409:400,msg);
    }
  };
}