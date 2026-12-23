import {sendJson} from './http-utils.mjs';
import {directHost} from './growth-h1-lan-host.mjs';
import {CASES} from './growth-continuation-core.mjs';
export function growthH1LanHttp(options){
 const host=directHost(options),h={'Cache-Control':'no-store','Vary':'Origin'};return async(req,res,{port,isLoopback,readBody})=>{
 const origin=req.headers.host;if(!isLoopback||!['127.0.0.1:'+port,'localhost:'+port].includes(origin)||req.headers.origin!=='http://'+origin)return sendJson(res,403,{ok:false,error:'same_origin_required'},h);
 if(req.method!=='POST'||!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type']||''))return sendJson(res,415,{ok:false,error:'json_required'},h);
 try{const b=await readBody(req,16384);let out;
  switch(b.action){
   case 'state':out=host.state();break;
   case 'open-window':if(b.confirm!==true)throw Error('confirm_required');out=await host.open(b.ip);break;
   case 'close-window':out=host.close();break;
   case 'reset-transport':if(b.confirm!==true)throw Error('confirm_required');out=host.resetAccess();break;
   case 'show-invite':if(b.confirm!==true)throw Error('confirm_required');out={ok:true,invitation:host.invite()};break;
   case 'workspace':if(!b.command||typeof b.command!=='object')throw Error('invalid_command');out={...(await host.action(b.command)),cases:CASES};break;
   default:throw Error('invalid_command');
  }return sendJson(res,200,out,h);
 }catch(e){const msg=String(e?.code||e?.message);return sendJson(res,400,{ok:false,error:/^[a-z][a-z_0-9]{1,64}$/.test(msg)?msg:'local_exchange_failed'},h);}
 };}
