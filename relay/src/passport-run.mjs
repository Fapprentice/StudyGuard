import { isAbsolute } from 'node:path';
import { readFileSync, writeFileSync, realpathSync } from 'node:fs';
import { createSecureContext } from 'node:tls';
import { openPassport, createPassportServer } from './passport.mjs';

process.umask(0o077);
let db;
try {
  const [mode='serve',arg,extra] = process.argv.slice(2);
  const filename=process.env.PASSPORT_DB;
  if (!filename || !isAbsolute(filename) || extra) throw new Error();
  if (mode==='serve' && !arg) {
    const port=Number(process.env.PASSPORT_PORT || '8788');
    const keyPath=process.env.PASSPORT_TLS_KEY, certPath=process.env.PASSPORT_TLS_CERT;
    if (!Number.isInteger(port) || port<1024 || port>65535 ||
        !keyPath || !certPath || !isAbsolute(keyPath) || !isAbsolute(certPath)) throw new Error();
    const tls={key:readFileSync(keyPath),cert:readFileSync(certPath)};
    createSecureContext(tls);
    db=openPassport({filename});
    db.sweep();
    const server=createPassportServer(db,tls);
    for (const signal of ['SIGINT','SIGTERM']) {
      process.once(signal,()=>server.close(()=>db.close()));
    }
    server.once('error',()=>{ console.error('Passport listen failed'); db.close(); process.exitCode=1; });
    server.listen(port,'127.0.0.1',()=>console.log('Passport listening on loopback'));
  } else if (mode==='provision' && arg && isAbsolute(arg)) {
    // An exclusive output file avoids accidental secret disclosure/overwrite.
    db=openPassport({filename});
    try {
      const pair=db.provision();
      try { writeFileSync(arg,JSON.stringify(pair)+'\n',{flag:'wx',mode:0o600}); }
      catch (err) { db.revoke(pair.pairId); throw err; }
    } finally { db.close(); db=undefined; }
  } else if (mode==='revoke' && /^[a-f0-9]{32}$/.test(arg||'')) {
    db=openPassport({filename:realpathSync(filename)});
    db.revoke(arg);
    db.close();
    db=undefined;
  } else throw new Error();
} catch {
  db?.close();
  console.error('Passport startup or administration failed; review private settings.');
  process.exitCode=1;
}
