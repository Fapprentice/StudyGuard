import path from 'node:path';
import os from 'node:os';
import https from 'node:https';
import {isIPv4} from 'node:net';
import {createHash,createHmac,randomBytes,randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {createContinuationEndpoint} from './growth-h1-lan-http.mjs';
import {growthContinuationStore} from './growth-continuation-core.mjs';
import {makeLanCertificate,isLanV4} from './growth-h1-lan-tls.mjs';
const need=(ok,msg)=>{if(!ok)throw Error(msg);};
const n=s=>s.split('.').reduce((v,b)=>(v*256)+Number(b),0)>>>0;
export function directNics(rows=os.networkInterfaces()){
 const out=[];for(const [name,refs] of Object.entries(rows)){for(const x of refs??[]){if(x.internal||x.family!=='IPv4'||!isLanV4(x.address)||!isIPv4(x.netmask))continue;
 const mask=n(x.netmask);if(!mask||(((~mask)>>>0)&(((~mask)>>>0)+1))!==0)continue;
 out.push({name,ip:x.address,mask:x.netmask});}}return out;
}
const bufferBody=async(req,cap)=>{const parts=[];let len=0;for await(const part of req){len+=part.length;if(len>cap)throw Object.assign(Error('body_too_large'),{code:'body_too_large'});parts.push(part);}return Buffer.concat(parts);};
const json=(res,code,obj)=>{if(res.destroyed||res.headersSent)return;res.writeHead(code,{'Content-Type':'application/json','Cache-Control':'no-store','Connection':'close','X-Content-Type-Options':'nosniff'});res.end(JSON.stringify(obj));};
const unique=()=>randomUUID().replaceAll('-','');
export function directHost({dataDir,secrets,interfaces=()=>directNics(),certificate=makeLanCertificate,now=Date.now,windowMs=300000,testLoopback=false}){
 let db,work,live,changing=false,timer,generation=0;const sock=new Set();
 const protectedOnly=()=>need(secrets.getMode()==='dpapi','protected_storage_required');
 function database(){if(!db){protectedOnly();db=new DatabaseSync(path.join(dataDir,'growth-lan-port.sqlite'));db.exec("PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS direct_config(k INTEGER PRIMARY KEY CHECK(k=1),box TEXT NOT NULL);CREATE TABLE IF NOT EXISTS nonces(device_id TEXT NOT NULL,nonce TEXT NOT NULL,seen_at INTEGER NOT NULL,PRIMARY KEY(device_id,nonce));");}return db;}
 function saved(){const r=database().prepare('SELECT box FROM direct_config WHERE k=1').get();if(!r)return null;protectedOnly();need(r.box.startsWith('enc:v1:'),'invalid_saved_peer');return JSON.parse(secrets.decryptString(r.box));}
 function persist(c){protectedOnly();database().prepare('INSERT OR REPLACE INTO direct_config VALUES(1,?)').run(secrets.encryptString(JSON.stringify(c)));}
 function box(){work??=growthContinuationStore(path.join(dataDir,'growth-lan-work.sqlite'),{secrets,request:localRpc});return work;}
 const state=()=>({ok:true,active:!!live,expiresAt:live?.expiresAt??0,ip:live?.nic.ip??null,interfaces:interfaces().map(({name,ip})=>({name,ip}))});
 function close(){generation++;clearTimeout(timer);const old=live;live=null;if(old){for(const s of sock)s.destroy();old.server.close();}return state();}
 function localRpc(cred,body){
  const c=saved();need(c&&cred.token===c.dt&&cred.deviceId===c.pc,'invalid_local_grant');
  // Local PC may cache work, revoke or collect a peer receipt with the LAN window closed.
  const ep=endpoint(c);const raw=Buffer.from(JSON.stringify(body));const ts=String(Math.floor(Date.now()/1000)),nonce=unique();
  const signature=createHmac('sha256',c.dt).update([ts,nonce,c.pc,createHash('sha256').update(raw).digest('hex')].join('\n')).digest('hex');
  const req={method:'POST',url:'/v1/continuations',socket:{encrypted:true},headers:{'content-type':'application/json','x-device-id':c.pc,'x-timestamp':ts,'x-nonce':nonce,'x-signature':signature,authorization:'Bearer '+c.dt}};
  return new Promise((resolve,reject)=>ep(req,{}, {maxBody:16384,readBody:async()=>raw,json:(_,status,out)=>status===200?resolve(out):reject(Error(out.error))}).catch(reject));
 }
 let cached=null;
 function endpoint(c){if(!cached)cached=createContinuationEndpoint({db:database(),options:{enabled:true,grants:[{accountId:c.a,deviceId:c.pc,scopeEpoch:1,token:c.dt},{accountId:c.a,deviceId:c.phone,scopeEpoch:1,token:c.pt}]}});return cached;}
 async function open(ip){
  need(!changing,'window_busy');changing=true;const ticket=generation;
  try{need(!live,'window_already_open');protectedOnly();const nic=interfaces().find(x=>x.ip===ip);
   need(nic&&(isLanV4(ip)||(testLoopback&&ip==='127.0.0.1')),'select_local_private_interface');
   let c=saved(),fresh=!c;if(c)need(c.ip===ip,'selected_address_changed');
   if(!c){const key=await certificate(ip);c={...key,ip,port:0,a:'lan_'+unique(),pc:'pc_'+unique(),phone:'phone_'+unique(),dt:randomBytes(32).toString('base64url'),pt:randomBytes(32).toString('base64url')};}
   need(ticket===generation,'window_canceled');let ep;const server=https.createServer({pfx:Buffer.from(c.pfx,'base64'),passphrase:c.pwd,minVersion:'TLSv1.2',requestTimeout:10000,headersTimeout:4000,maxHeaderSize:4096,handshakeTimeout:4000},async(req,res)=>{
    try{const peer=req.socket.remoteAddress; if(!live||live.server!==server||now()>=live.expiresAt||!isIPv4(peer)||((n(peer)&n(nic.mask))!==(n(nic.ip)&n(nic.mask)))||req.headers['x-device-id']!==c.phone||req.url!=='/v1/continuations'||req.method!=='POST')return json(res,403,{ok:false,error:'local_window_only'});
     await ep(req,res,{maxBody:16384,readBody:bufferBody,json});
    }catch{json(res,500,{ok:false,error:'local_exchange_failed'});}
   });
   server.maxConnections=8;server.maxRequestsPerSocket=1;server.timeout=8000;
   server.on('connection',s=>{sock.add(s);s.on('close',()=>sock.delete(s));});
   await new Promise((ok,no)=>{server.once('error',no);server.listen({host:ip,port:c.port,exclusive:true},()=>{server.removeListener('error',no);ok();});});
   if(ticket!==generation){server.close();throw Error('window_canceled');}
   live={server,nic,expiresAt:now()+windowMs};server.on('error',()=>close());timer=setTimeout(close,windowMs);timer.unref();
   try{if(fresh){c.port=server.address().port;persist(c);}ep=endpoint(c);
    const origin='https://'+c.ip+':'+c.port;if(!box().snapshot().config)await box().act({action:'configure',confirm:true,grant:{purpose:'growth-h1',endpoint:origin,accountId:c.a,deviceId:c.pc,peerId:c.phone,token:c.dt,scopeEpoch:1}});
   }catch(e){close();throw e;}need(live?.server===server&&ticket===generation,'window_canceled');return state();
  }finally{changing=false;}
 }
 return {state,open,close,invite(){need(live&&now()<live.expiresAt,'window_closed');const c=saved();
 return {purpose:'growth-h1-lan-v1',endpoint:'https://'+c.ip+':'+c.port,accountId:c.a,deviceId:c.phone,peerId:c.pc,token:c.pt,scopeEpoch:1,certDer:c.certDer};},
 resetAccess(){need(!live&&!changing,'close_window_first');if(saved()){const s=box().snapshot();need(!s.config&&!s.revocationsPending,'revoke_pair_first');database().prepare('DELETE FROM direct_config WHERE k=1').run();cached=null;}return state();},
 async action(input){need(saved(),'open_window_first');need(input.action!=='configure','separate_lan_configuration');return box().act(input);},
 shutdown(){close();work?.close();db?.close();work=undefined;db=undefined;cached=null;}};
}