import { createHmac, createHash, randomUUID } from 'node:crypto';
const SAFEID = /^[A-Za-z0-9_-]{1,80}$/;
export function validId(x) { return typeof x === 'string' && SAFEID.test(x); }
export function checkedEndpoint(input, allowLoopback = false) {
  const u = new URL(input);
  if (u.username || u.password || u.hash || u.search || u.pathname !== '/' ||
      (u.protocol !== 'https:' && !(allowLoopback && u.protocol === 'http:' && ['127.0.0.1','[::1]'].includes(u.hostname)))) throw new Error('invalid_endpoint');
  return u.origin;
}
export function checkedFields(f){
  if(!f || typeof f!=='object' || Array.isArray(f) || Object.keys(f).some(x=>!['title','kind','due','done','recurrence'].includes(x))) throw new Error('invalid_fields');
  if(typeof f.title!=='string'||!f.title.trim()||[...f.title].length>160||/[\u0000-\u001f\u007f]/u.test(f.title))throw new Error('invalid_title');
  if(!['none','main','side'].includes(f.kind)||typeof f.done!=='boolean')throw new Error('invalid_fields');
  if(f.due!==null && (!Number.isSafeInteger(f.due)||f.due<0||f.due>4102444799999))throw new Error('invalid_due');
  const doc={title:f.title,kind:f.kind,due:f.due,done:f.done};
  if(f.recurrence!=null){
    const r=f.recurrence;
    if(!f.due || typeof r!=='object'||Object.keys(r).some(k=>!['frequency','timeZone'].includes(k)) || !['daily','weekdays','weekly'].includes(r.frequency)||typeof r.timeZone!=='string'||!r.timeZone.length||r.timeZone.length>96)throw new Error('invalid_recurrence');
    new Intl.DateTimeFormat('en',{timeZone:r.timeZone}).format(f.due);
    doc.recurrence={frequency:r.frequency,timeZone:r.timeZone};
  }
  return doc;
}
export class RelayError extends Error { constructor(code, fields, status){super(code);this.code=code;this.fields=fields;this.status=status;} }
export function createTaskTransport({fetchImpl=fetch,allowLoopback=false}={}){
  return async function request(c,command) {
    const endpoint=checkedEndpoint(c.endpoint,allowLoopback);
    if(!validId(c.deviceId)||typeof c.token!=='string'||!/^[a-zA-Z0-9_-]{32,256}$/.test(c.token))throw new Error('invalid_dedicated_grant');
    const body=JSON.stringify(command),ts=String(Math.floor(Date.now()/1000)),nonce=randomUUID().replaceAll('-','');
    const sig=createHmac('sha256',c.token).update([ts,nonce,c.deviceId,createHash('sha256').update(body).digest('hex')].join('\n')).digest('hex');
    const res=await fetchImpl(endpoint+'/v1/shared-tasks',{method:'POST',redirect:'error',cache:'no-store',signal:AbortSignal.timeout(8000),body,headers:{'Content-Type':'application/json','Authorization':'Bearer '+c.token,'X-Device-Id':c.deviceId,'X-Timestamp':ts,'X-Nonce':nonce,'X-Signature':sig}});
    if(Number(res.headers.get('content-length'))>524288)throw new Error('relay_response_too_large');
    const reader=res.body.getReader(); let size=0;const parts=[];
    try{for(;;){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>524288)throw new Error('relay_response_too_large');parts.push(value);}}finally{await reader.cancel();}
    let result;try{result=JSON.parse(Buffer.concat(parts).toString('utf8'));}catch{throw new RelayError('service_unavailable',[],res.status);}
    if(!res.ok||result.ok!==true)throw new RelayError(validId(result.error)?result.error:'service_unavailable',Array.isArray(result.fields)?result.fields.filter(k=>['title','kind','due','done','recurrence'].includes(k)):[],res.status);
    return result;
  };
}