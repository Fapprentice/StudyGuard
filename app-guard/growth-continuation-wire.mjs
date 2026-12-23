import {createHash,createHmac,randomUUID} from 'node:crypto';
import {checkedEndpoint,validId} from './shared-tasks-wire.mjs';
export function handoffWire({fetcher=fetch,allowLoopback=false}={}){
 return async(c,b)=>{
  const url=checkedEndpoint(c.endpoint,allowLoopback)+'/v1/continuations',body=JSON.stringify(b),ts=String(Math.floor(Date.now()/1000)),nonce=randomUUID();
  const sig=createHmac('sha256',c.token).update([ts,nonce,c.deviceId,createHash('sha256').update(body).digest('hex')].join('\n')).digest('hex');
  const r=await fetcher(url,{method:'POST',redirect:'error',cache:'no-store',signal:AbortSignal.timeout(7000),body,headers:{'Content-Type':'application/json','Authorization':'Bearer '+c.token,'X-Device-Id':c.deviceId,'X-Timestamp':ts,'X-Nonce':nonce,'X-Signature':sig}});
  const reader=r.body.getReader(),parts=[];let size=0;try{for(;;){const p=await reader.read();if(p.done)break;size+=p.value.length;if(size>131072)throw Error('reply_too_large');parts.push(p.value);}}finally{await reader.cancel();}
  let out;try{out=JSON.parse(Buffer.concat(parts).toString('utf8'));}catch(e){if(e instanceof SyntaxError)throw Error('service_unavailable');throw e;}
  if(!r.ok||out.ok!==true)throw Error(validId(out.error)?out.error:'h1_unavailable');return out;
 };
}
