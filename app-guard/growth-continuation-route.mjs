import path from 'node:path';
import {existsSync} from 'node:fs';
import {sendJson} from './http-utils.mjs';
import {growthContinuationStore,CASES} from './growth-continuation-core.mjs';
export function growthContinuationHttp({dataDir,secrets,workspaceFactory=growthContinuationStore}){
 const file=path.join(dataDir,'growth-continuation-v1.sqlite');let ws;
 return async(req,res,{port,isLoopback,readBody})=>{
 const h={'Cache-Control':'no-store','Vary':'Origin'},host=req.headers.host;
 const fail=(code,error)=>sendJson(res,code,{ok:false,error},h);
 if(!isLoopback||!['127.0.0.1:'+port,'localhost:'+port].includes(host)||req.headers.origin!=='http://'+host)return fail(403,'same_origin_required');
 if(req.method!=='POST'||!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type']||''))return fail(415,'json_post_required');
 let p;try{p=await readBody(req,12288);}catch{return fail(400,'invalid_body');}
 if(!p||typeof p!=='object'||typeof p.action!=='string')return fail(400,'invalid_body');
 if(!ws&&!existsSync(file)&&p.action==='source-first')return sendJson(res,200,{ok:true},h);
 if(!ws&&!existsSync(file)&&p.action==='snapshot')return sendJson(res,200,{ok:true,config:null,attempts:[],offers:[],cases:CASES},h);
 try{ws??=workspaceFactory(file,{secrets});const state=await ws.act(p);if(p.action==='source-first')return sendJson(res,200,{ok:true},h);return sendJson(res,200,{...state,cases:CASES},h);}
 catch(e){const code=String(e.code||e.message);return fail(400,/^[a-z][a-z0-9_]{0,64}$/.test(code)?code:'h1_operation_failed');}
 };
}
