import { checkRecord } from './growth-lab-core.mjs';
const KEY='current';
const DB='sg-local-growth-lab-v1';
export async function openLabStore(idb) {
  if(!idb) throw new Error('本机存储不可用。');
  const db=await new Promise((ok,fail)=>{
    const req=idb.open(DB,2);
    let blocked=false;
    req.onupgradeneeded=()=>{for(const k of ['trials','archive']) if(!req.result.objectStoreNames.contains(k))req.result.createObjectStore(k);};
    req.onblocked=()=>{blocked=true;fail(new Error('请先关闭其他试验窗口后重试。'));};
    req.onsuccess=()=>blocked?req.result.close():ok(req.result);req.onerror=()=>fail(req.error);
  });
  db.onversionchange=()=>db.close();
  let damagedToken;
  function run(expected, change, writing, archive=false, recovery=false){
    return new Promise((ok,fail)=>{
      const tx=db.transaction(archive?['trials','archive']:'trials',writing?'readwrite':'readonly',writing?{durability:'strict'}:undefined);
      const store=tx.objectStore('trials');
      let value, localError;
      tx.oncomplete=()=>ok(value);
      tx.onabort=()=>fail(localError || tx.error || new Error('本机事务已中止。'));
      const read=store.get(KEY);
      read.onsuccess=()=>{
        try {
          if(recovery){
            if(!damagedToken || fingerprint(read.result)!==damagedToken)throw new Error('资料已改变，请关闭后重新读取。');
            let valid=true;try{checkRecord(read.result);}catch{valid=false;}
            if(valid||read.result===undefined)throw new Error('资料已改变，未删除。');
            store.delete(KEY);value=null;return;
          }
          let record=null;
          if(read.result!==undefined){try{record=checkRecord(read.result);}catch(err){damagedToken=fingerprint(read.result);throw err;}}
          if(!writing){value=record;return;}
          if((expected===null)!==(record===null) || (record && (expected.id!==record.id || expected.rev!==record.rev))){
            throw new Error('另一窗口已更新或删除本次试验。请关闭再打开，未覆盖任何记录。');
          }
          if(archive){
            if(!record||record.phase!=='closed')throw new Error('先结束本次试验。');
            const ar=tx.objectStore('archive');
            const count=ar.count();
            count.onsuccess=()=>{if(count.result>=8){localError=new Error('已保留 8 轮。请先在历史中删除一轮。');tx.abort();return;}
              ar.add(record,record.id);store.delete(KEY);};value=null;return;
          }
          value=change(record);
          if(value===null) store.delete(KEY);
          else store.put(checkRecord(value),KEY);
        } catch(error){localError=error;tx.abort();}
      };
    });
  }
  function fingerprint(v){
    try{return JSON.stringify(v);}catch{return undefined;}
  }
  function history() {
    return new Promise((ok,fail)=>{
      const tx=db.transaction('archive','readonly'), q=tx.objectStore('archive').getAll();
      tx.oncomplete=()=>{try{ok(q.result.map(checkRecord).sort((a,b)=>b.start-a.start));}catch(err){fail(err);}};
      tx.onabort=()=>fail(tx.error||new Error('读取历史失败。'));
    });
  }
  function removeArchive(expected){
    return new Promise((ok,fail)=>{
      const tx=db.transaction('archive','readwrite',{durability:'strict'}), ar=tx.objectStore('archive'), req=ar.get(expected.id);
      let failure;req.onsuccess=()=>{if(!req.result || req.result.rev!==expected.rev){failure=new Error('历史已改变。');tx.abort();return;}ar.delete(expected.id);};
      tx.oncomplete=()=>ok();tx.onabort=()=>fail(failure||tx.error||new Error('未能删除历史。'));
    });
  }
  return {history,removeArchive,archive:exp=>run(exp,null,true,true),
    canRecover:()=>Boolean(damagedToken),recover:()=>run(null,null,true,false,true),load:()=>run(null,null,false),change:(expected,fn)=>run(expected,fn,true),close:()=>db.close()};
}
