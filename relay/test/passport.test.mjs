import test from 'node:test';
import assert from 'node:assert/strict';
import { openPassport, createPassportServer } from '../src/passport.mjs';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('dedicated SQLite survives restart, authenticates scopes and pairs, and cannot roll back data',()=>{
  const filename=join(mkdtempSync(join(tmpdir(),'passport-synthetic-')),'passport.sqlite');
  let now=10000;
  const clock=()=>now;
  let db=openPassport({filename,clock});
  const p=db.provision(1000), other=db.provision();
  const body={version:1,remainingMinutes:null,focusMinutes:15,completedTasks:1,focusState:'focused',asOf:now};
  const call=(method,token,payload,id=p.pairId)=>db.request({method,authorization:'Bearer '+token,body:payload,pairId:id});
  try {
    assert.equal(call('GET',p.reader)[0],404);
    assert.equal(call('PUT',p.reader,body)[0],401);
    assert.equal(call('GET',p.writer)[0],401);
    assert.equal(call('GET',other.reader)[0],401);
    assert.equal(call('PUT',p.writer,body,other.pairId)[0],401);
    assert.equal(call('PUT',p.writer,{...body,task:'private'})[0],400);
    assert.equal(call('PUT',p.writer,{...body,asOf:now+1})[0],400);
    assert.equal(call('PUT',p.writer,body)[0],200);
    assert.deepEqual(call('GET',p.reader),[200,{ok:true,...body}]);
    db.close();
    db=openPassport({filename,clock});
    assert.equal(call('PUT',p.writer,{...body,asOf:now-1})[0],409);
    assert.equal(call('PUT',p.writer,body)[0],409);
    now+=300;
    db.sweep();
    assert.equal(call('GET',p.reader)[0],404);
    now-=1;
    assert.equal(call('GET',p.reader)[0],404);
    assert.equal(call('PUT',p.writer,body)[0],409);
    assert.equal(call('PUT',p.writer,{...body,asOf:now})[0],200);
    db.revoke(p.pairId);
    assert.equal(call('GET',p.reader)[0],401);
    assert.equal(call('PUT',p.writer,{...body,asOf:now})[0],401);
    now+=30*86400;
    assert.equal(call('GET',other.reader,undefined,other.pairId)[0],401);
    assert.throws(()=>createPassportServer(db,{}),/TLS/);
  } finally { db.close(); }
});
