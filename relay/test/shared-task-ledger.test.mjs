import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { openSharedTaskLedger } from '../src/shared-task-ledger.mjs';

function harness(t) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const api = openSharedTaskLedger(db,{enabled:true});
  const identity = (accountId,deviceId) => ({accountId,deviceId,epoch:api.setDeviceAccess(accountId,deviceId,0,true)});
  const phone=identity('alice','phone'), pc=identity('alice','pc'), other=identity('bob','pc');
  const fields={title:'Synthetic title',kind:'main',due:null,done:false};
  const create=(taskId='taskA',opId='c',patch=fields,deviceId='phone',scopeEpoch=1) => ({opId,taskId,taskEpoch:1,baseRev:0,action:'create',patch,originDeviceId:deviceId,scopeEpoch});
  const edit=(opId,baseRev,patch,deviceId='phone',scopeEpoch=1) => ({opId,taskId:'taskA',taskEpoch:1,baseRev,action:'edit',patch,originDeviceId:deviceId,scopeEpoch});
  return {db,api,phone,pc,other,fields,create,edit};
}
const err=code=>e=>e.code===code;

test('disabled import and invalid flags cannot alter schema or inherit legacy identity',t=>{
  const db = new DatabaseSync(':memory:'); t.after(()=>db.close());
  for(const cfg of [undefined,{}, {enabled:false},{enabled:'true'},{enabled:1}]) {
    assert.throws(()=>openSharedTaskLedger(db,cfg),err('shared_tasks_disabled'));
  }
  assert.equal(db.prepare("SELECT count(*) AS n FROM sqlite_master WHERE name LIKE 'st1_%'").get().n,0);
  const api = openSharedTaskLedger(db,{enabled:true});
  assert.throws(()=>api.changes({accountId:'legacy',deviceId:'quota',epoch:1}),err('scope_denied'));
});
test('per-device and per-task consent are both required; cursors and identities stay scoped',t=>{
  const {api,phone,pc,other,create}=harness(t);
  assert.throws(()=>api.apply(phone,create()),err('scope_denied'));
  api.grantTask('alice','taskA');
  assert.throws(()=>api.apply(other,create('taskA','c',undefined,'pc')),err('scope_denied'));
  assert.deepEqual(api.apply(phone,create()),{rev:1,duplicate:false});
  assert.equal(api.changes(pc).items[0].fields.title,'Synthetic title');
  assert.deepEqual(api.changes(other),{items:[],cursor:0,more:false});
  assert.throws(()=>api.changes(other,1),err('invalid_cursor'));
  api.grantTask('bob','taskA');
  assert.equal(api.apply(other,create('taskA','c',{title:'Other',kind:'side',due:0,done:true},'pc')).rev,1);
  assert.notEqual(api.changes(pc).items[0].fields.title,api.changes(other).items[0].fields.title);
});
test('identical create and edit retries after lost acknowledgement commit once',t=>{
  const {api,phone,create,edit}=harness(t); api.grantTask('alice','taskA');
  api.apply(phone,create());
  for(let i=0;i<100;i++) assert.deepEqual(api.apply(phone,create()),{rev:1,duplicate:true});
  const op=edit('toggle',1,{done:true});
  assert.deepEqual(api.apply(phone,op),{rev:2,duplicate:false});
  for(let i=0;i<100;i++) assert.deepEqual(api.apply(phone,op),{rev:2,duplicate:true});
  assert.equal(api.changes(phone).cursor,2);
  assert.throws(()=>api.apply(phone,edit('toggle',1,{done:false})),err('op_id_reused'));
});
test('disjoint edits merge; atomic same-field conflict leaves the losing outbox proposal to the caller',t=>{
  const {api,phone,pc,create,edit}=harness(t); api.grantTask('alice','taskA'); api.apply(phone,create());
  api.apply(phone,edit('writeTitle',1,{title:'Renamed'}));
  assert.equal(api.apply(pc,edit('writeKind',1,{kind:'side'},'pc')).rev,3);
  assert.throws(()=>api.apply(pc,edit('collides',1,{title:'Other title',done:true},'pc')),
    e=>e.code==='field_conflict' && JSON.stringify(e.fields)==='["title"]');
  const v=api.changes(pc);
  assert.equal(v.cursor,3); assert.equal(v.items[0].fields.done,false); assert.equal(v.items[0].fields.kind,'side');
  assert.equal(api.apply(pc,edit('resolve',3,{title:'Other title',done:true},'pc')).rev,4);
  assert.throws(()=>api.apply(pc,edit('future',5,{done:true},'pc')),err('invalid_base'));
});
test('tombstones dominate concurrent completion; no retained content in visible delta or receipt digest',t=>{
  const {db,api,phone,pc,create,edit}=harness(t);
  api.grantTask('alice','taskA'); api.apply(phone,create()); api.apply(pc,edit('done',1,{done:true},'pc'));
  const del={opId:'del',taskId:'taskA',taskEpoch:1,baseRev:1,action:'delete',originDeviceId:'phone',scopeEpoch:1};
  assert.equal(api.apply(phone,del).rev,3);
  assert.deepEqual(api.apply(phone,del),{rev:3,duplicate:true});
  assert.deepEqual(api.changes(pc,1).items,[{taskId:'taskA',taskEpoch:1,rev:3,state:'deleted'}]);
  assert.throws(()=>api.apply(pc,edit('late',2,{done:false},'pc')),err('retired_id'));
  assert.throws(()=>api.grantTask('alice','taskA'),err('retired_id'));
  assert.equal(db.prepare("SELECT doc FROM st1_tasks WHERE t='taskA'").get().doc,null);
  assert.equal(db.prepare("SELECT digest FROM st1_receipts WHERE op='c'").get().digest,'retired');
  api.grantTask('alice','taskB');
  assert.throws(()=>api.apply(phone,create('taskB','c')),err('op_id_reused'));
});
test('task consent withdrawn blocks previous retry and returns identifier-only revocation',t=>{
  const {api,phone,create,edit}=harness(t); api.grantTask('alice','taskA'); api.apply(phone,create());
  assert.deepEqual(api.revokeTask('alice','taskA',1),{rev:2,epoch:2});
  assert.deepEqual(api.revokeTask('alice','taskA',1),{rev:2,epoch:2});
  assert.throws(()=>api.apply(phone,create()),err('scope_denied'));
  assert.throws(()=>api.apply(phone,{...edit('late',1,{done:true}),taskEpoch:2}),err('scope_denied'));
  assert.deepEqual(api.changes(phone).items,[{taskId:'taskA',taskEpoch:2,rev:2,state:'revoked'}]);
});
test('revoked device cannot fetch or swallow old ACK, stale control cannot re-enable it',t=>{
  const {api,phone,create}=harness(t); api.grantTask('alice','taskA'); api.apply(phone,create());
  assert.equal(api.setDeviceAccess('alice','phone',1,false),2);
  assert.throws(()=>api.changes(phone),err('scope_denied'));
  assert.throws(()=>api.apply(phone,create()),err('scope_denied'));
  assert.throws(()=>api.setDeviceAccess('alice','phone',1,true),err('stale_authorization'));
  assert.equal(api.setDeviceAccess('alice','phone',2,true),3);
  assert.throws(()=>api.changes(phone),err('scope_denied'));
  assert.equal(api.changes({...phone,epoch:3}).cursor,1);
});
test('strict finite schema: evidence and health cannot be inserted as fields, invalid input rolls back',t=>{
  const {api,phone,create,fields,edit}=harness(t); api.grantTask('alice','taskA');
  for(const bad of [{...fields,evidence:'private'},{...fields,kind:'daily'},{...fields,title:''},{...fields,due:1.5},{...fields,done:'true'},null]) {
    assert.throws(()=>api.apply(phone,create('taskA','bad',bad))); assert.equal(api.changes(phone).cursor,0);
  }
  assert.throws(()=>api.apply(phone,{...create(),patient:'none'}),err('invalid_fields'));
  api.apply(phone,create());
  assert.throws(()=>api.apply(phone,edit('empty',1,{})),err('empty_patch'));
  assert.throws(()=>api.changes(phone,-1),err('invalid_integer'));
  assert.throws(()=>api.changes(phone,0,257),err('invalid_limit'));
});
test('bounded incremental pages and reopen on the same SQLite handle preserve state and receipts',t=>{
  const {db,api,phone,create}=harness(t);
  api.grantTask('alice','taskA'); api.apply(phone,create());
  api.grantTask('alice','taskB'); api.apply(phone,create('taskB','b'));
  const page=api.changes(phone,0,1); assert.deepEqual([page.items.length,page.cursor,page.more],[1,1,true]);
  const reopened=openSharedTaskLedger(db,{enabled:true});
  assert.deepEqual(reopened.changes(phone,1,1).items.map(x=>x.taskId),['taskB']);
  assert.deepEqual(reopened.apply(phone,create()),{rev:1,duplicate:true});
});

test('withdrawn device outbox entries cannot be replayed under the new scope grant',t=>{
  const {api,phone,pc,create,edit}=harness(t); api.grantTask('alice','taskA');
  const landed=create();
  api.apply(phone,landed);
  const waiting=edit('queued_before_revocation',1,{title:'Not newly authorized'});
  assert.throws(()=>api.apply(pc,waiting),err('stale_operation_scope'));
  api.setDeviceAccess('alice','phone',1,false);
  assert.throws(()=>api.apply(phone,waiting),err('scope_denied'));
  assert.throws(()=>api.apply(phone,landed),err('scope_denied'));
  const renewed={...phone,epoch:api.setDeviceAccess('alice','phone',2,true)};
  assert.throws(()=>api.apply(renewed,waiting),err('stale_operation_scope'));
  assert.throws(()=>api.apply(renewed,landed),err('stale_operation_scope'));
  assert.throws(()=>api.apply(renewed,{...landed,scopeEpoch:renewed.epoch}),err('op_id_reused'));
  assert.equal(api.changes(pc).cursor,1);
  assert.deepEqual(api.apply(renewed,edit('newly_confirmed',1,{title:'New edit'},'phone',renewed.epoch)),{rev:2,duplicate:false});
});