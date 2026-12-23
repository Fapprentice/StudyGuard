import { spawn, execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { isAbsolute, join, dirname } from 'node:path';
import { existsSync } from 'node:fs';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
const exec=promisify(execFile);
export function badgeIdentity(host,did){
  const addr=String(host).split('.').map(x=>/^\d{1,3}$/.test(x)?Number(x):-1);
  if(addr.length!==4||addr.some(x=>x<0||x>255)||(addr[0]!==10&&!(addr[0]===192&&addr[1]===168)&&!(addr[0]===172&&addr[1]>=16&&addr[1]<=31))||addr.join('.')!==host||!/^([0-9a-f]{12})$/.test(did))throw new Error('invalid_private_badge');
  return {host,did};
}
function studioRoot(){
  if(process.env.STUDYGUARD_PASSPORT_STUDIO_HOME)return process.env.STUDYGUARD_PASSPORT_STUDIO_HOME;
  const dev=join(process.env.USERPROFILE||'.','.gemini','antigravity','scratch','ai-passport','ai-passport','delivery-studyguard-os','companion-sync-modes-staged');
  return isAbsolute(dev)&&existsSync(join(dev,'studio_app.py'))?dev:null;
}
export async function openStudioTools({root=studioRoot(),launch=spawn}={}){
  if(!root||!isAbsolute(root))throw new Error('studio_bridge_not_configured');
  const py=[join(root,'.venv','Scripts','pythonw.exe'),join(dirname(root),'companion','.venv','Scripts','pythonw.exe')].find(existsSync);
  const app=join(root,'studio_app.py');if(!py||!existsSync(app))throw new Error('studio_bridge_not_installed');
  await new Promise((resolve,reject)=>{const child=launch(py,[app],{cwd:root,windowsHide:true,stdio:'ignore',detached:true,shell:false});
    child.once('error',reject);child.once('spawn',()=>{child.unref();resolve();});
  });}
// This adapter only invokes the separately installed paired portrait-v1 bridge.
// It neither handles pairing keys nor calls the legacy unencrypted upload path.
export async function passportPortraitCall(b,req,{root=studioRoot(),run=exec}={}){
  if(!b||req.trustedLan!==true)throw Error('trusted_lan_required');
  badgeIdentity(b.host,b.did);
  if(req.expectedTarget?.did!==b.did||req.expectedTarget?.host!==b.host)throw Error('portrait_target_changed');
  const probe=req.operation==='portrait_probe',p=req.payload;
  if(!probe&&req.operation!=='portrait_send')throw Error('invalid_operation');
  if(!p||typeof p!=='object'||Array.isArray(p))throw Error('invalid_portrait');
  const msg={host:b.host,did:b.did,operation:probe?'probe':'upload'};
  if(probe){if(Object.keys(p).length)throw Error('invalid_portrait');}
  else{
    if(p.confirm!==true||Object.keys(p).sort().join(',')!=='confirm,portrait,sha256'||typeof p.portrait!=='string'||p.portrait.length!==37548||typeof p.sha256!=='string'||!/^[a-f0-9]{64}$/.test(p.sha256))throw Error('invalid_portrait');
    const raw=Buffer.from(p.portrait,'base64');
    if(raw.length!==28160||raw.toString('base64')!==p.portrait||!raw.subarray(0,8).equals(Buffer.from([80,84,51,55,0,100,0,0]))||!raw.subarray(-1656).every(v=>v===255)||createHash('sha256').update(raw).digest('hex')!==p.sha256)throw Error('invalid_portrait');
    msg.portrait=p.portrait;
  }
  if(!root||!isAbsolute(root))throw Error('studio_bridge_not_configured');
  const py=[join(root,'.venv','Scripts','python.exe'),join(dirname(root),'companion','.venv','Scripts','python.exe')].find(existsSync);
  const script=join(root,'studio_secure_portrait.py');if(!py||!existsSync(script))throw Error('secure_portrait_bridge_missing');
  const child=run(py,['-I','-B',script],{cwd:root,windowsHide:true,timeout:22000,maxBuffer:16384,encoding:'utf8'});
  child.child.stdin.end(JSON.stringify(msg),'utf8');const res=JSON.parse((await child).stdout);
  if(res?.ok!==true){const errors=['upgrade_or_unreachable','pair_first','badge_busy','storage_unavailable','not_confirmed','invalid_portrait','invalid_request'];throw Error(errors.includes(res?.error)?res.error:'portrait_not_confirmed');}
  if(res.version!==1||(!probe&&res.sha256!==p.sha256))throw Error('portrait_not_confirmed');
  return probe?{ok:true,version:1}:{ok:true,version:1,sha256:p.sha256};
}
export async function passportToolCall(b,req,{root=studioRoot(),run=exec}={}){
  if(['portrait_probe','portrait_send'].includes(req.operation))return passportPortraitCall(b,req,{root,run});
  if(!b||req.trustedLan!==true)throw new Error('trusted_lan_required');badgeIdentity(b.host,b.did);
  if(['profile_read','profile_save'].includes(req.operation)&&(req.expectedTarget?.host!==b.host||req.expectedTarget?.did!==b.did))throw new Error('profile_target_changed');
  if(!['keys_read','keys_save','pomo','open','screen','profile_read','profile_save'].includes(req.operation))throw new Error('invalid_operation');
  if(!root||!isAbsolute(root))throw new Error('studio_bridge_not_configured');
  const py=[join(root,'.venv','Scripts','python.exe'),join(dirname(root),'companion','.venv','Scripts','python.exe')].find(existsSync);
  const script=fileURLToPath(new URL('./passport-tools.py',import.meta.url));if(!py||!existsSync(script))throw new Error('studio_bridge_not_installed');
  const child=run(py,['-I','-B',script,root],{cwd:root,windowsHide:true,timeout:15000,maxBuffer:524288,encoding:'utf8'});
  child.child.stdin.end(JSON.stringify({did:b.did,host:b.host,operation:req.operation,payload:req.payload,trustedLan:true}),'utf8');
  const result=JSON.parse((await child).stdout);if(result?.ok!==true)throw new Error(/^[a-z_]{1,65}$/.test(result?.error)?result.error:'device_unconfirmed');return result;
}
export async function studioBadgeCall(req,{root=studioRoot(),run=exec}={}){
  badgeIdentity(req.host,req.did);
  if(!['pull','push','offer','claim'].includes(req.operation))throw new Error('invalid_badge_operation');
  if(!root||!isAbsolute(root))throw new Error('studio_bridge_not_configured');
  const script=join(root,'studio_todo_v3.py');
  const py=[join(root,'.venv','Scripts','python.exe'),join(dirname(root),'companion','.venv','Scripts','python.exe')].find(existsSync);
  if(!py||!existsSync(script))throw new Error('studio_bridge_not_installed');
  // Operator-selected capability, never accept executable, script, cwd or arguments from HTTP.
  const child=run(py,[script],{cwd:root,windowsHide:true,timeout:14000,maxBuffer:65536,encoding:'utf8',env:{...process.env,PYTHONUTF8:'1'}});
  child.child.stdin.end(JSON.stringify(req),'utf8');
  const out=await child;
  const r=JSON.parse(out.stdout);
  if(r.ok!==true)throw new Error(/^[a-z0-9_]{1,65}$/.test(r.error)?r.error:'badge_rejected');
  if(r.v!==3||![r.epoch,r.seq,r.rev].every(x=>Number.isSafeInteger(x)&&x>=0)||!Array.isArray(r.changes))throw new Error('invalid_badge_reply');
  return r;
}
