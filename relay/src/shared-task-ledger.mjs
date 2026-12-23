// Internal, opt-in SQLite shadow port. No HTTP listener or environment switch.
// Control methods are trusted local calls; principal is bound by a future auth adapter,
// NEVER constructed from a remote request body. Do not use legacy health/quota tokens.
import { validateRecurrence, nextDue } from './task-recurrence.mjs';
import { createHash, randomUUID } from 'node:crypto';

function fail(code, fields) {
  const error = new Error(code);
  error.code = code;
  if (fields) error.fields = fields;
  throw error;
}
function object(x) {
  if (x === null || typeof x !== 'object' || ![Object.prototype, null].includes(Object.getPrototypeOf(x))) fail('invalid_object');
  return x;
}
function keys(x, allowed, required = allowed) {
  object(x);
  const names = Object.keys(x);
  if (names.some(k => !allowed.includes(k)) || required.some(k => !Object.hasOwn(x, k))) fail('invalid_fields');
}
function id(x) {
  if (typeof x !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(x)) fail('invalid_id');
  return x;
}
function integer(n) {
  if (!Number.isSafeInteger(n) || n < 0) fail('invalid_integer');
  return n;
}
function identity(p) {
  keys(p, ['accountId', 'deviceId', 'epoch']);
  id(p.accountId); id(p.deviceId); integer(p.epoch);
}
const mandatory = ['title', 'kind', 'due', 'done'];
const columns = [...mandatory, 'recurrence'];
function patchOf(patch, create) {
  keys(patch, columns, create ? mandatory : []);
  const p = {};
  for (const k of columns) {
    if (!Object.hasOwn(patch, k)) continue;
    const v = patch[k];
    if (k === 'title' && (typeof v !== 'string' || !v.trim() || [...v].length > 160 || /[\u0000-\u001f\u007f]/u.test(v))) fail('invalid_title');
    if (k === 'kind' && !['none','main','side'].includes(v)) fail('invalid_kind');
    if (k === 'due' && v !== null && (!Number.isSafeInteger(v) || v < 0 || v > 4102444799999)) fail('invalid_due');
    if (k === 'done' && typeof v !== 'boolean') fail('invalid_done');
    p[k] = k === 'recurrence' ? validateRecurrence(v) : v;
  }
  if (!Object.keys(p).length) fail('empty_patch');
  return p;
}
function checkedOperation(o) {
  const base = ['opId','taskId','taskEpoch','baseRev','action','originDeviceId','scopeEpoch'];
  object(o);
  if (!['create','edit','delete'].includes(o.action)) fail('invalid_action');
  keys(o, o.action === 'delete' ? base : [...base, 'patch']);
  id(o.opId); id(o.taskId); integer(o.taskEpoch); integer(o.baseRev); id(o.originDeviceId); integer(o.scopeEpoch);
  return [o.opId,o.taskId,o.taskEpoch,o.baseRev,o.action,o.action === 'delete' ? null : patchOf(o.patch, o.action === 'create'),o.originDeviceId,o.scopeEpoch];
}

export function openSharedTaskLedger(db, { enabled = false, now = Date.now } = {}) {
  if (enabled !== true) fail('shared_tasks_disabled');
  // Separate tables; nothing is created by importing this module or starting the old relay.
  db.exec(`
    CREATE TABLE IF NOT EXISTS st1_accounts(a TEXT PRIMARY KEY, rev INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS st1_devices(a TEXT NOT NULL, d TEXT NOT NULL, e INTEGER NOT NULL, allowed INTEGER NOT NULL, PRIMARY KEY(a,d));
    CREATE TABLE IF NOT EXISTS st1_tasks(a TEXT NOT NULL, t TEXT NOT NULL, e INTEGER NOT NULL, state TEXT NOT NULL,
      first_rev INTEGER NOT NULL DEFAULT 0, rev INTEGER NOT NULL DEFAULT 0, doc TEXT, clocks TEXT, PRIMARY KEY(a,t));
    CREATE INDEX IF NOT EXISTS st1_revision ON st1_tasks(a,rev);
    CREATE TABLE IF NOT EXISTS st1_receipts(a TEXT NOT NULL, op TEXT NOT NULL, t TEXT NOT NULL, digest TEXT NOT NULL, rev INTEGER NOT NULL, PRIMARY KEY(a,op));
    CREATE TABLE IF NOT EXISTS st1_series(a TEXT NOT NULL,t TEXT NOT NULL,series TEXT NOT NULL,prev TEXT,anchor INTEGER NOT NULL,PRIMARY KEY(a,t),UNIQUE(a,prev));
    CREATE INDEX IF NOT EXISTS st1_series_members ON st1_series(a,series);
    CREATE INDEX IF NOT EXISTS st1_receipts_task ON st1_receipts(a,t);
  `);
  const run = (sql,...args) => db.prepare(sql).run(...args);
  const get = (sql,...args) => db.prepare(sql).get(...args);
  function tx(fn) {
    db.exec('BEGIN IMMEDIATE');
    try { const result = fn(); db.exec('COMMIT'); return result; }
    catch (error) { db.exec('ROLLBACK'); throw error; }
  }
  function permitted(p) {
    identity(p);
    const row = get('SELECT e,allowed FROM st1_devices WHERE a=? AND d=?',p.accountId,p.deviceId);
    if (!row || row.allowed !== 1 || row.e !== p.epoch) fail('scope_denied');
  }
  function next(a) {
    return get('INSERT INTO st1_accounts(a,rev) VALUES(?,1) ON CONFLICT(a) DO UPDATE SET rev=rev+1 RETURNING rev',a).rev;
  }
  function row(a,t) {
    return get('SELECT * FROM st1_tasks WHERE a=? AND t=?',a,t);
  }
  function scrub(a,t,e,state) {
    const rev = next(a);
    run('UPDATE st1_tasks SET e=?,state=?,rev=?,doc=NULL,clocks=NULL WHERE a=? AND t=?',e,state,rev,a,t);
    run('UPDATE st1_series SET anchor=0 WHERE a=? AND t=?',a,t);
    // Keep opaque op keys reserved across tasks, but clear content-derived digests.
    run("UPDATE st1_receipts SET digest='retired' WHERE a=? AND t=?",a,t);
    return rev;
  }
  const meta=(a,t)=>get('SELECT series,prev,anchor FROM st1_series WHERE a=? AND t=?',a,t);
  function checkSchedule(doc) {
    if (doc.recurrence && doc.due===null) fail('recurrence_requires_due');
  }
  function link(a,t,doc,reset=false) {
    if (!doc.recurrence) return;
    const m=meta(a,t);
    if (!m) run('INSERT INTO st1_series VALUES(?,?,?,?,?)',a,t,t,null,doc.due);
    else if(reset) run('UPDATE st1_series SET anchor=? WHERE a=? AND t=?',doc.due,a,t);
  }
  function advance(a,t,doc) {
    if (!doc.recurrence || !doc.done || get('SELECT 1 FROM st1_series WHERE a=? AND prev=?',a,t)) return;
    const m=meta(a,t);
    const due=nextDue(m.anchor,doc.due,now(),doc.recurrence);
    const child=randomUUID(), rev=next(a);
    const fields={...doc,done:false,due};
    run("INSERT INTO st1_tasks(a,t,e,state,first_rev,rev,doc,clocks) VALUES(?,?,1,'live',?,?,?,?)",
      a,child,rev,rev,JSON.stringify(fields),JSON.stringify(Object.fromEntries(columns.map(k=>[k,rev]))));
    run('INSERT INTO st1_series VALUES(?,?,?,?,?)',a,child,m.series,t,m.anchor);
  }
  return Object.freeze({
    // Trusted control plane only. CAS generations prevent stale authorization changes.
    setDeviceAccess(account, device, expectedEpoch, allowed) {
      id(account); id(device); integer(expectedEpoch);
      if (typeof allowed !== 'boolean') fail('invalid_permission');
      return tx(() => {
        const old = get('SELECT e,allowed FROM st1_devices WHERE a=? AND d=?',account,device);
        if ((old?.e ?? 0) !== expectedEpoch) fail('stale_authorization');
        if (old && old.allowed === Number(allowed)) return old.e;
        const e = expectedEpoch + 1;
        run('INSERT INTO st1_devices VALUES(?,?,?,?) ON CONFLICT(a,d) DO UPDATE SET e=excluded.e,allowed=excluded.allowed',account,device,e,Number(allowed));
        return e;
      });
    },
    // A distinct per-task opt-in. A removed task ID cannot be implicitly reused.
    grantTask(account, task) {
      id(account); id(task);
      return tx(() => {
        const r = row(account,task);
        if (r) {
          if (r.state === 'pending' || r.state === 'live') return r.e;
          fail('retired_id');
        }
        run("INSERT INTO st1_tasks(a,t,e,state) VALUES(?,?,1,'pending')",account,task);
        return 1;
      });
    },
    revokeTask(account, task, expectedEpoch) {
      id(account); id(task); integer(expectedEpoch);
      return tx(() => {
        const r = row(account,task);
        if (!r) {
          if(expectedEpoch!==1) fail('stale_authorization');
          const rev=next(account);
          run("INSERT INTO st1_tasks(a,t,e,state,rev) VALUES(?,?,2,'revoked',?)",account,task,rev);
          return {rev,epoch:2};
        }
        if (r.state === 'revoked' && r.e === expectedEpoch + 1) return {rev:r.rev,epoch:r.e};
        if (r.e !== expectedEpoch || r.state === 'revoked') fail('stale_authorization');
        const series = meta(account,task);
        if (series) {
          // The user's opt-in for a recurring series covers its future instances.
          // Withdrawing it withdraws all past/present descendants, atomically.
          const members=db.prepare("SELECT t.t,t.e FROM st1_tasks t JOIN st1_series s ON t.a=s.a AND t.t=s.t WHERE s.a=? AND s.series=? AND t.t<>? AND t.state!='revoked'").all(account,series.series,task);
          for(const member of members) scrub(account,member.t,member.e+1,'revoked');
        }
        return {rev:scrub(account,task,expectedEpoch+1,'revoked'),epoch:expectedEpoch+1};
      });
    },
    apply(p, op) {
      identity(p);
      return tx(() => {
        permitted(p);
        const [opId,t,e,base,action,patch,originDeviceId,scopeEpoch] = checkedOperation(op);
        // An offline outbox entry belongs to the device grant under which it was created.
        // Reject stale and relayed envelopes before inspecting deduplication receipts.
        if (originDeviceId !== p.deviceId || scopeEpoch !== p.epoch) fail('stale_operation_scope');
        const a = p.accountId;
        const r = row(a,t);
        if (!r || r.e !== e || r.state === 'revoked') fail('scope_denied');
        const digest = createHash('sha256').update(JSON.stringify([originDeviceId,scopeEpoch,t,e,base,action,patch])).digest('hex');
        const old = get('SELECT digest,rev FROM st1_receipts WHERE a=? AND op=?',a,opId);
        if (old) {
          if (old.digest !== digest) fail('op_id_reused');
          return {rev:old.rev,duplicate:true};
        }
        if (r.state === 'deleted') fail('retired_id');
        let rev;
        if (action === 'delete') {
          if (r.state !== 'live' || base < r.first_rev || base > r.rev) fail('invalid_base');
          rev = scrub(a,t,e,'deleted');
        } else if (action === 'create') {
          if (r.state !== 'pending' || base !== 0) fail('invalid_base');
          checkSchedule(patch);
          rev = next(a);
          const clocks = Object.fromEntries(columns.map(k => [k,rev]));
          run("UPDATE st1_tasks SET state='live',first_rev=?,rev=?,doc=?,clocks=? WHERE a=? AND t=?",rev,rev,JSON.stringify(patch),JSON.stringify(clocks),a,t);
          link(a,t,patch); advance(a,t,patch);
        } else {
          if (r.state !== 'live' || base < r.first_rev || base > r.rev) fail('invalid_base');
          const doc = JSON.parse(r.doc), clocks = JSON.parse(r.clocks);
          const fields = Object.keys(patch).filter(k => JSON.stringify(doc[k] ?? null) !== JSON.stringify(patch[k] ?? null));
          const conflict = fields.filter(k => clocks[k] > base);
          if (conflict.length) fail('field_conflict', conflict);
          rev = fields.length ? next(a) : r.rev;
          for (const k of fields) { doc[k] = patch[k]; clocks[k] = rev; }
          checkSchedule(doc);
          link(a,t,doc,fields.includes('due') || fields.includes('recurrence'));
          if (fields.length) run('UPDATE st1_tasks SET rev=?,doc=?,clocks=? WHERE a=? AND t=?',rev,JSON.stringify(doc),JSON.stringify(clocks),a,t);
          if (fields.includes('done') && doc.done) advance(a,t,doc);
        }
        run('INSERT INTO st1_receipts VALUES(?,?,?,?,?)',a,opId,t,digest,rev);
        return {rev,duplicate:false};
      });
    },
    checkDevice(p) { permitted(p); },
    // Latest projections, not an activity log: old titles are never returned from a delta.
    changes(p, after = 0, limit = 100) {
      identity(p); integer(after); integer(limit);
      if (limit < 1 || limit > 256) fail('invalid_limit');
      return tx(() => {
        permitted(p);
        const head = get('SELECT rev FROM st1_accounts WHERE a=?',p.accountId)?.rev ?? 0;
        if (after > head) fail('invalid_cursor');
        const rows = db.prepare('SELECT t,e,state,rev,doc FROM st1_tasks WHERE a=? AND rev>? ORDER BY rev LIMIT ?').all(p.accountId,after,limit+1);
        const page = rows.slice(0,limit);
        const items = page.map(r => r.state === 'live'
          ? {taskId:r.t,taskEpoch:r.e,rev:r.rev,state:r.state,fields:(()=>{const doc=JSON.parse(r.doc), m=meta(p.accountId,r.t); return m ? {...doc,seriesId:m.series,previousId:m.prev} : doc;})()}
          : {taskId:r.t,taskEpoch:r.e,rev:r.rev,state:r.state});
        return {items,cursor:page.at(-1)?.rev ?? after,more:rows.length>limit};
      });
    },
  });
}
