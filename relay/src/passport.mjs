// Isolated, opt-in HTTPS service; never opens the legacy relay database.
import { createServer } from 'node:https';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

const ttl = 300;
const digest = token => createHash('sha256').update(token).digest();
const fields = ['version','remainingMinutes','focusMinutes','completedTasks','focusState','asOf'];
const tokenPattern = /^[A-Za-z0-9_-]{43}$/;
function valid(x, now) {
  const count=(v,max)=>v===null || Number.isInteger(v) && v>=0 && v<=max;
  return x && typeof x==='object' && !Array.isArray(x) && Object.keys(x).length===fields.length &&
    fields.every(k=>Object.hasOwn(x,k)) && x.version===1 &&
    count(x.remainingMinutes,1000000) && count(x.focusMinutes,1440) && count(x.completedTasks,10000) &&
    ['idle','focused','unknown'].includes(x.focusState) &&
    Number.isSafeInteger(x.asOf) && x.asOf>now-ttl && x.asOf<=now;
}

export function openPassport({filename,clock=()=>Math.floor(Date.now()/1000)}) {
  if (typeof filename!=='string' || !filename) throw new TypeError('Dedicated database required');
  const db=new DatabaseSync(filename);
  db.exec('PRAGMA secure_delete=ON; PRAGMA journal_mode=DELETE; CREATE TABLE IF NOT EXISTS passport_pairs (id TEXT PRIMARY KEY, reader BLOB NOT NULL, writer BLOB NOT NULL, expires INTEGER NOT NULL, asof INTEGER NOT NULL DEFAULT 0, summary TEXT)');
  const get=db.prepare('SELECT * FROM passport_pairs WHERE id=?');
  const insert=db.prepare('INSERT INTO passport_pairs(id,reader,writer,expires) VALUES(?,?,?,?)');
  const write=db.prepare('UPDATE passport_pairs SET asof=?,summary=? WHERE id=? AND asof<? AND expires>?');
  const drop=db.prepare('DELETE FROM passport_pairs WHERE id=?');
  const purge=db.prepare('UPDATE passport_pairs SET summary=NULL WHERE summary IS NOT NULL AND asof<=?');
  const expired=db.prepare('DELETE FROM passport_pairs WHERE expires<=?');
  function sweep() {
    const now=clock();
    expired.run(now);
    purge.run(now-ttl);
  }
  // Provisioning/revocation are operator-only functions, not HTTP endpoints.
  function provision(lifetime=30*86400) {
    if (!Number.isInteger(lifetime) || lifetime<1 || lifetime>30*86400) throw new RangeError('Invalid lifetime');
    const pairId=randomBytes(16).toString('hex');
    const reader=randomBytes(32).toString('base64url'), writer=randomBytes(32).toString('base64url');
    insert.run(pairId,digest(reader),digest(writer),clock()+lifetime);
    return {pairId,reader,writer};
  }
  function authorize(pairId,method,header) {
    const token=typeof header==='string' && header.startsWith('Bearer ') ? header.slice(7) : '';
    const scope=method==='GET'?'reader':method==='PUT'?'writer':null;
    if (!scope || !tokenPattern.test(token)) return false;
    const row=get.get(pairId);
    return !!row && row.expires>clock() && timingSafeEqual(digest(token),row[scope]);
  }
  function request({pairId,method,authorization,body}) {
    if (!authorize(pairId,method,authorization)) return [401,{ok:false,error:'unauthorized'}];
    const now=clock();
    if (method==='GET') {
      const row=get.get(pairId);
      if (!row.summary || row.asof<=now-ttl || row.asof>now) return [404,{ok:false,error:'unavailable'}];
      return [200,{ok:true,...JSON.parse(row.summary)}];
    }
    if (!valid(body,now)) return [400,{ok:false,error:'invalid'}];
    const summary=Object.fromEntries(fields.map(k=>[k,body[k]]));
    const result=write.run(body.asOf,JSON.stringify(summary),pairId,body.asOf,now);
    return result.changes ? [200,{ok:true}] : [409,{ok:false,error:'stale'}];
  }
  return {provision,revoke:pairId=>drop.run(pairId),request,authorize,sweep,close:()=>db.close()};
}

export function createPassportServer(store,tls) {
  if (!tls?.key || !tls?.cert) throw new TypeError('TLS key and certificate required');
  const server=createServer({...tls,minVersion:'TLSv1.2',requestTimeout:5000,headersTimeout:5000},async(req,res)=>{
    const reply=(status,body)=>res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store'}).end(JSON.stringify(body));
    const pairId=/^\/v1\/passport\/([0-9a-f]{32})\/latest$/.exec(req.url)?.[1];
    if (!pairId) return reply(404,{ok:false,error:'unavailable'});
    const {method,headers:{authorization}}=req;
    try {
      if (!store.authorize(pairId,method,authorization)) return reply(401,{ok:false,error:'unauthorized'});
      let body;
      if (method==='PUT') {
        if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type']||'')) return reply(400,{ok:false,error:'invalid'});
        const chunks=[];
        let size=0;
        for await (const chunk of req) {
          size+=chunk.length;
          if (size>512) return reply(413,{ok:false,error:'invalid'});
          chunks.push(chunk);
        }
        try { body=JSON.parse(Buffer.concat(chunks).toString('utf8')); }
        catch { return reply(400,{ok:false,error:'invalid'}); }
      }
      const [status,value]=store.request({pairId,method,authorization,body});
      return reply(status,value);
    } catch { return reply(503,{ok:false,error:'unavailable'}); }
  });
  const cleanup=setInterval(()=>{try { store.sweep(); } catch { /* authorization and read TTL remain enforced */ }},30_000);
  cleanup.unref();
  server.once('close',()=>clearInterval(cleanup));
  return server;
}
