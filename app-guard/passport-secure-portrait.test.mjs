import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, writeFileSync, unlinkSync, rmdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { passportPortraitCall } from './shared-tasks-badge.mjs';
const target={host:'10.0.0.3',did:'0123456789ab'};
function pt(){const b=Buffer.alloc(28160);b.set([80,84,51,55,0,100,0,0]);b.fill(255,b.length-1656);return b;}
function request(bytes=pt()){return {expectedTarget:target,trustedLan:true,operation:'portrait_send',payload:{confirm:true,portrait:bytes.toString('base64'),sha256:createHash('sha256').update(bytes).digest('hex')}};}
function f(t){
 const root=mkdtempSync(join(tmpdir(),'sg-portrait-send-')), scripts=join(root,'.venv','Scripts');
 mkdirSync(scripts,{recursive:true});writeFileSync(join(scripts,'python.exe'),'fixture, never executed');writeFileSync(join(root,'studio_secure_portrait.py'),'synthetic local fixture');
 t.after(()=>{unlinkSync(join(root,'studio_secure_portrait.py'));unlinkSync(join(scripts,'python.exe'));rmdirSync(scripts);rmdirSync(join(root,'.venv'));rmdirSync(root);});
 const calls=[];let response={ok:true,version:1};
 function run(py,args,opts){let resolve;const p=new Promise(r=>{resolve=r;});p.child={stdin:{end:(txt)=>{calls.push({py,args,opts,msg:JSON.parse(txt)});resolve({stdout:JSON.stringify(response)});}}};return p;}
 return {root,run,calls,reply:v=>{response=v;}};
}
test('secure portrait: no pixels in probe; only exact approved PT37 passed to private bridge, never filenames',async t=>{
 const env=f(t),r=request();assert.deepEqual(await passportPortraitCall(target,{...r,operation:'portrait_probe',payload:{}},env),{ok:true,version:1});
 assert.deepEqual(env.calls[0].msg,{...target,operation:'probe'});assert.deepEqual(env.calls[0].args,['-I','-B',join(env.root,'studio_secure_portrait.py')]);
 env.reply({ok:true,version:1,sha256:r.payload.sha256});assert.equal((await passportPortraitCall(target,r,env)).sha256,r.payload.sha256);
 assert.deepEqual(Object.keys(env.calls[1].msg).sort(),['did','host','operation','portrait']);assert.equal(env.calls[1].msg.portrait,r.payload.portrait);
});
test('secure portrait: wrong target, no consent, malformed bitmap, checksum mismatch, wrong format or mask fail before bridge',async()=>{
 const fakes={root:null,run:()=>assert.fail('child must never run')};
 const mutations=[
   r=>r.trustedLan=false,r=>r.expectedTarget={...target,host:'10.0.0.4'},r=>r.payload.confirm=false,r=>r.payload.originalFile='photo.png',
   r=>r.payload.sha256='0'.repeat(64),r=>r.payload.portrait+='A',r=>r.payload.portrait=r.payload.portrait.replace('UFQ','###')];
 for(const mut of mutations){const r=request();mut(r);await assert.rejects(passportPortraitCall(target,r,fakes),/invalid_portrait|trusted_lan_required|portrait_target_changed/);}
 const mask=pt();mask[mask.length-1]=0;await assert.rejects(passportPortraitCall(target,request(mask),fakes),/invalid_portrait/);
 const magic=pt();magic[3]=53;await assert.rejects(passportPortraitCall(target,request(magic),fakes),/invalid_portrait/);
});
test('secure portrait: unsupported, unverified or mismatched receipt never reports success nor attempts fallback',async t=>{
 const e=f(t),r=request();
 for(const response of [{ok:true,version:2,sha256:r.payload.sha256},{ok:true,version:1,sha256:'0'.repeat(64)},{ok:false,error:'upgrade_or_unreachable'},{ok:false,error:'bad unrelated body'}]){
   e.reply(response);const n=e.calls.length;
   await assert.rejects(passportPortraitCall(target,r,e),/portrait_not_confirmed|upgrade_or_unreachable/);assert.equal(e.calls.length,n+1);assert.equal(e.calls.at(-1).msg.operation,'upload');
 }
});
