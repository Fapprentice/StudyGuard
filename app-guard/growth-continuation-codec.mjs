// E2EE message codec for an explicitly paired, explicitly accepted continuation.
// 32-byte random per-pair secret from a trusted local pairing channel; not the Relay
// token, an account password, a six-digit pairing code, a device ID or the attempt ID.
// Source/recipient keys must be stored in their platform's protected key store.
import {createCipheriv,createDecipheriv,hkdfSync,randomBytes} from 'node:crypto';
const id=/^[A-Za-z0-9_-]{1,80}$/;
const kinds=['continuation','first-sealed','rubric'];
const helps=['none','material','hint','example','external','unknown'];
function nope(code){throw Object.assign(new Error(code),{code});}
function exact(x,keys){
 if(!x||typeof x!=='object'||Array.isArray(x)||Object.keys(x).sort().join(',')!==[...keys].sort().join(','))nope('invalid_handoff_shape');
}
function label(x){if(typeof x!=='string'||!id.test(x))nope('invalid_handoff_id');}
export function validateMeta(m){
 exact(m,['v','handoffId','attemptId','from','to','opId','kind']);
 if(m.v!==1||m.from===m.to||!kinds.includes(m.kind)) nope('invalid_handoff_metadata');
 for(const x of [m.handoffId,m.attemptId,m.from,m.to,m.opId])label(x);
 return m;
}
export function validatePayload(kind,p){
 switch(kind){
 case 'continuation': exact(p,['challengeId','packVersion','help','stage']);label(p.challengeId);label(p.packVersion);
   if(!helps.includes(p.help)||!['practice','waiting','followup','reflection'].includes(p.stage))nope('invalid_handoff_payload');break;
 case 'first-sealed': exact(p,['submissionId','help']);label(p.submissionId);if(!helps.includes(p.help))nope('invalid_handoff_payload');break;
 case 'rubric': exact(p,['rubricVersion','conditions','marks']);label(p.rubricVersion);
   if(!helps.includes(p.conditions)||!Array.isArray(p.marks)||p.marks.length!==3||p.marks.some(v=>v!==null&&v!==0&&v!==1))nope('invalid_handoff_payload');break;
 default:nope('invalid_handoff_payload');
 }
 return p;
}
function key(secret,m){
 if(!Buffer.isBuffer(secret)||secret.length!==32)nope('invalid_pair_secret');
 return Buffer.from(hkdfSync('sha256',secret,Buffer.from('StudyGuard.H1.'+m.handoffId),Buffer.from('key:'+m.from+'>'+m.to),32));
}
function aad(m){validateMeta(m);return Buffer.from(['SGH1',m.handoffId,m.attemptId,m.from,m.to,m.opId,m.kind].join('\n'));}
function decode(s,min,max){
 if(typeof s!=='string'||!s||s.length>Math.ceil(max*4/3)+2||!/^[A-Za-z0-9_-]+$/.test(s))nope('invalid_handoff_envelope');
 const b=Buffer.from(s,'base64url');
 if(b.length<min||b.length>max||b.toString('base64url')!==s)nope('invalid_handoff_envelope');
 return b;
}
export function validateEnvelope(e){
 exact(e,['iv','ct','tag']);decode(e.iv,12,12);decode(e.ct,1,1536);decode(e.tag,16,16);
}
export function sealContinuation(secret,m,p){
 const ad=aad(m);validatePayload(m.kind,p);const iv=randomBytes(12), cipher=createCipheriv('aes-256-gcm',key(secret,m),iv);
 cipher.setAAD(ad);const ct=Buffer.concat([cipher.update(JSON.stringify(p),'utf8'),cipher.final()]);
 return {iv:iv.toString('base64url'),ct:ct.toString('base64url'),tag:cipher.getAuthTag().toString('base64url')};
}
export function openContinuation(secret,m,e){
 const ad=aad(m);validateEnvelope(e);const cipher=createDecipheriv('aes-256-gcm',key(secret,m),decode(e.iv,12,12));
 cipher.setAAD(ad);cipher.setAuthTag(decode(e.tag,16,16));const clear=Buffer.concat([cipher.update(decode(e.ct,1,1536)),cipher.final()]);
 return validatePayload(m.kind,JSON.parse(new TextDecoder('utf8',{fatal:true}).decode(clear)));
}
