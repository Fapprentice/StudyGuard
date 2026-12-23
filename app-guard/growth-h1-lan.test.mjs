import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import https from 'node:https';
import {X509Certificate,randomBytes} from 'node:crypto';
import {isLanV4,makeLanCertificate} from './growth-h1-lan-tls.mjs';
import {directNics,directHost} from './growth-h1-lan-host.mjs';
import {handoffWire} from './growth-continuation-wire.mjs';
import {growthContinuationStore} from './growth-continuation-core.mjs';
const loop=()=>[{name:'isolated fixture',ip:'127.0.0.1',mask:'255.0.0.0'}];
const synthetic={getMode:()=>'dpapi',encryptString:s=>'enc:v1:'+Buffer.from(s).toString('base64'),decryptString:s=>Buffer.from(s.slice(7),'base64').toString('utf8')};
const read=p=>fs.readFileSync(new URL(p,import.meta.url),'utf8').replaceAll('\r\n','\n').trim();
function workspace(t){const dir=fs.mkdtempSync(path.join(os.tmpdir(),'sg-h1-test-'));t.after(()=>fs.rmSync(dir,{force:true,recursive:true}));return dir;}
async function certificate(dir,ip){
 if(process.platform==='win32')return makeLanCertificate(ip);
 const key=path.join(dir,'qa-key.pem'),leaf=path.join(dir,'qa-pin.pem'),out=path.join(dir,'qa-cert.pfx'),pwd=randomBytes(16).toString('hex');
 execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=isolated-QA','-addext','subjectAltName=IP:'+ip,'-keyout',key,'-out',leaf],{stdio:'ignore'});
 execFileSync('openssl',['pkcs12','-export','-out',out,'-inkey',key,'-in',leaf,'-passout','pass:'+pwd],{stdio:'ignore'});
 return {certDer:new X509Certificate(fs.readFileSync(leaf)).raw.toString('base64'),pfx:fs.readFileSync(out).toString('base64'),pwd};
}
test('LAN handset admission: concrete RFC1918 only, no wildcard, DNS, public IPv4, link-local, IPv6 or malformed netmask',()=>{
 for(const ip of ['10.1.2.3','192.168.1.2','172.16.1.1','172.31.255.254'])assert.ok(isLanV4(ip));
 for(const ip of ['127.0.0.1','0.0.0.0','169.254.4.1','172.32.1.1','172.15.1.1','8.8.8.8','::1','localhost','10.1.2.300'])assert.equal(isLanV4(ip),false);
 const opt={family:'IPv4',internal:false,address:'10.1.1.2',netmask:'255.255.255.0'};
 assert.deepEqual(directNics({selected:[opt,{...opt,internal:true},{...opt,netmask:'0.0.0.0'},{...opt,netmask:'255.0.255.0'},{...opt,address:'127.0.0.1'}]}),[{name:'selected',ip:'10.1.1.2',mask:'255.255.255.0'}]);
});
test('neutral transport shares the exact reviewed H1 mailbox, scope logic, authenticator and replay check',()=>{
 assert.equal(read('growth-h1-lan-mail.mjs'),read('../relay/src/continuation-mailbox.mjs').replace('./continuation-codec.mjs','./growth-continuation-codec.mjs'));
 assert.equal(read('growth-h1-lan-http.mjs'),read('../relay/src/continuation-http.mjs').replace('./auth.mjs','./growth-h1-lan-auth.mjs').replace('./db.mjs','./growth-h1-lan-auth.mjs').replace('./continuation-mailbox.mjs','./growth-h1-lan-mail.mjs'));
 const nonce=read('../relay/src/db.mjs').match(/export function rememberNonce\([^]*?\n}/)[0];
 assert.equal(read('growth-h1-lan-auth.mjs'),read('../relay/src/auth.mjs')+'\n'+nonce);
});
test('no implicit enrollment; no plaintext fallback; cancel during generation cannot resurrect a listening window',async t=>{
 const dataDir=workspace(t),prod=directHost({dataDir,secrets:synthetic,interfaces:loop});assert.equal(prod.state().active,false);assert.deepEqual(fs.readdirSync(dataDir),[]);
 assert.throws(()=>prod.invite(),/window_closed/);await assert.rejects(prod.open('127.0.0.1'),/select_local/);prod.shutdown();
 const unprotected=directHost({dataDir,secrets:{getMode:()=>'fallback'},interfaces:loop});await assert.rejects(unprotected.open('127.0.0.1'),/protected_storage_required/);unprotected.shutdown();
 let resume;const h=directHost({dataDir,secrets:synthetic,testLoopback:true,interfaces:loop,certificate:()=>new Promise(r=>{resume=r;})});const opening=h.open('127.0.0.1');
 await assert.rejects(h.open('127.0.0.1'),/window_busy/);h.close();resume({});await assert.rejects(opening,/window_canceled/);
 assert.equal(h.state().active,false);assert.throws(()=>h.invite(),/window_closed/);h.shutdown();
});
test('real pinned HTTPS on isolated loopback needs both user consents; closed window denies sends, reopens same attempt, scope and pin',async t=>{
 const dataDir=workspace(t);const h=directHost({dataDir,secrets:synthetic,testLoopback:true,interfaces:loop,certificate:ip=>certificate(dataDir,ip)});
 let phone;try{
 await h.open('127.0.0.1');const grant=h.invite(),ca=new X509Certificate(Buffer.from(grant.certDer,'base64')).toString(),events=[];
 const get=(url,i,pin=ca)=>new Promise((resolve,reject)=>{const q=https.request(url,{method:'POST',agent:false,ca:pin,rejectUnauthorized:true,headers:i.headers},r=>{const parts=[];r.on('data',x=>parts.push(x));r.on('end',()=>resolve(new Response(Buffer.concat(parts),{status:r.statusCode})));});q.on('error',reject);q.end(i.body);});
 const route=handoffWire({fetcher:(url,i)=>{assert.equal(new URL(url).origin,grant.endpoint);events.push(i.body);return get(url,i);}});const c={...grant,purpose:'growth-h1'};
 await assert.rejects(get(grant.endpoint+'/v1/continuations',{headers:{},body:'{}'},[]));
 await assert.rejects(route({...c,token:randomBytes(32).toString('hex')},{action:'status'}),/unauthorized/);
 const outsider=await get(grant.endpoint+'/v1/tasks',{headers:{},body:'{}'});assert.equal(outsider.status,403);
 phone=growthContinuationStore(path.join(dataDir,'fixture-client.sqlite'),{secrets:synthetic,request:route});
 const pc=(action,rest={})=>h.action({action,...rest}),mob=(action,rest={})=>phone.act({action,...rest});
 const mb=(await mob('configure',{confirm:true,grant:c})).config,dc=(await pc('snapshot')).config;
 const pkey=(await pc('peer-key',{publicKey:mb.pub})).config,mkey=(await mob('peer-key',{publicKey:dc.pub})).config;
 assert.equal(pkey.sas,mkey.sas);await assert.rejects(mob('verify',{confirm:true,code:'0000'}),/confirm_fingerprint/);
 await pc('verify',{confirm:true,code:pkey.sas});await mob('verify',{confirm:true,code:mkey.sas});
 const seed=(await pc('offer',{confirm:true,allowRubric:false,challengeId:'source-count',help:'none',stage:'practice'})).attempts[0].seed;
 const {handoffId,attemptId}=seed;await pc('sync');assert.equal((await mob('sync')).offers[0].attemptId,attemptId);assert.equal(phone.snapshot().attempts.length,0);
 await assert.rejects(mob('accept',{confirm:true,allowRubric:true,handoffId}),/wrong_recipient_or_scope/);
 await mob('accept',{confirm:true,allowRubric:false,handoffId});await mob('sync');await pc('sync');assert.equal((await mob('sync')).attempts[0].remoteMark.challengeId,'source-count');
 h.close();await mob('seal',{confirm:true,handoffId,help:'none',answer:'SYNTHETIC_LOCAL_ONLY',keep:true});await assert.rejects(mob('sync'));assert.equal(phone.snapshot().attempts[0].pending,1);
 await h.open('127.0.0.1');assert.deepEqual(h.invite(),grant);await mob('sync');const received=(await pc('sync')).attempts[0];assert.equal(received.seed.attemptId,attemptId);assert.ok(received.peerFirst);assert.equal(received.ownFirst,null);
 assert.ok(events.every(x=>!x.includes('SYNTHETIC_LOCAL_ONLY')&&!x.includes('source-count')));await pc('revoke',{handoffId});await pc('sync');assert.equal((await mob('sync')).attempts[0].blocked,'revoked');
 }finally{phone?.close();h.shutdown();}
});
