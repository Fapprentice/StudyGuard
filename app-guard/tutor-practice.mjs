// A single ephemeral local exercise. No task, gradebook or recall-system writes.
// The transfer tests application of the same predicate, not mastery.
import { createHash, randomBytes, randomInt } from 'node:crypto';

const ttl = 15 * 60 * 1000;
const invalid = () => ({ok:false,error:'invalid'});
const conflict = () => ({ok:false,error:'conflict'});

function exercise(transfer) {
  const threshold = transfer ? randomInt(70,91) : randomInt(120,181);
  const offsets = transfer ? [-1,0,3,-6,6,1] : [-4,1,0,-1,7,-9];
  for (let i=offsets.length-1;i>0;i--) {
    const j=randomInt(i+1);
    [offsets[i],offsets[j]]=[offsets[j],offsets[i]];
  }
  const rows=offsets.map((offset,i)=>({id:(transfer?'Q':'O')+(i+1),value:threshold+offset}));
  return {
    fixture:{field:transfer?'质检得分（分）':'月订单量（单）',threshold,rows},
    attempts:[],correct:null,external:null,hint:null,solution:null,
  };
}

function answer({rows,threshold}) {
  return rows.filter(r=>r.value>=threshold).map(r=>r.id);
}

function clue({rows,threshold}, selection) {
  if (rows.some(r=>r.value<threshold && selection.includes(r.id))) {
    return '先反过来检查已选行：有没有数值低于阈值，却被你选进来了？';
  }
  if (rows.some(r=>r.value===threshold && !selection.includes(r.id))) {
    return '检查边界：“大于”和“大于或等于”对恰好达标的行有何区别？';
  }
  return '再逐行看一遍未选区域，有没有超过阈值的行被漏掉了？';
}

function snapshot(s) {
  const {token,revision,stage,fixture,hint,solution,correct,external,practice}=s;
  const attempts=s.attempts.length;
  const training=stage==='practice';
  return structuredClone({
    ok:true,token,revision,stage,expiresAt:new Date(s.deadline).toISOString(),
    fixture,attempts,hint,solution,correct,external,practice,helped:Boolean(hint||solution),
    canSubmit:training ? !correct && attempts<2 : stage==='transfer',
    canHint:training && attempts===1 && !correct && !hint && !external,
    canSolution:training && attempts===2 && !correct && !solution,
    canTransfer:training && (correct===true || attempts===2),
  });
}

// Explicit delayed practice is separate from the 15-minute session.
// The key versions this template: use a new version before changing replay.
const delayedKey='tutor-delayed-v1';
const day=86400000, lifetime=14*day;
const clock=n=>Number.isSafeInteger(n) && n>0 && n<=8640000000000000;
const revisionOk=n=>Number.isSafeInteger(n) && n>=0;
const exactFields=(obj,fields)=>Object.keys(obj).length===fields.length && fields.every(k=>Object.hasOwn(obj,k));
const unavailable=()=>({ok:false,error:'unavailable'});

function delayedFixture(seed) {
  const bytes=Buffer.from(seed,'hex');
  const threshold=320+bytes[0];
  const offsets=[0,-1,1,-14,21,-8];
  for (let i=5;i>0;i--) {
    const j=bytes[i]%(i+1);
    [offsets[i],offsets[j]]=[offsets[j],offsets[i]];
  }
  const rows=offsets.map((n,i)=>({id:'D'+seed.slice(-4)+'-'+(i+1),value:threshold+n}));
  return {field:'仓库库存（件）',threshold,rows};
}

function validDelayed(s) {
  if (!s || !revisionOk(s.revision)) return false;
  if (exactFields(s,['revision'])) return true;
  const fields=['revision','saved'];
  if (!s.revision || !clock(s.saved) || !clock(s.saved+lifetime)) return false;
  if (exactFields(s,fields)) return true;
  if (!clock(s.launched) || s.launched<s.saved+day || s.launched>=s.saved+lifetime) return false;
  fields.push('launched');
  if (exactFields(s,[...fields,'seed'])) return typeof s.seed==='string' && /^[0-9a-f]{24}$/.test(s.seed);
  if (Object.hasOwn(s,'attempt')) {
    if (!opaque(s.attempt)) return false;
    fields.push('attempt');
    if (Object.hasOwn(s,'archived')) {
      if (s.correct!==true || s.external!==false || !clock(s.archived) ||
          s.archived<s.submitted || s.archived>=s.saved+lifetime) return false;
      fields.push('archived');
    }
  }
  return exactFields(s,[...fields,'submitted','correct','external']) &&
    clock(s.submitted) && s.submitted>=s.launched && s.submitted<s.saved+lifetime &&
    typeof s.external==='boolean' && typeof s.correct==='boolean';
}

function delayedSnapshot(s,now) {
  const due=s.saved+day, expiry=s.saved+lifetime;
  const status=!s.saved?'none':s.submitted?'done':now>=expiry?'expired':
    s.launched?'active':now>=due?'due':'waiting';
  return {ok:true,stage:'delayed',delayedRevision:s.revision,status,
    dueAt:s.saved?new Date(due).toISOString():null,expiresAt:s.saved?new Date(expiry).toISOString():null,
    fixture:status==='active'?delayedFixture(s.seed):null,
    correct:s.correct??null,external:s.external??null};
}

// This built-in topic is not a user-named skill or a BKT observation.
// The attempt nonce belongs to this local result; neither a label supplied
// by the caller nor a matching revision from another store identifies it.
const skillId='row_gte_threshold';
const opaque=value=>typeof value==='string' && /^[a-f0-9]{32}$/.test(value);
function evidenceView(s,now) {
  const status=!s.attempt?'unavailable':s.archived?'archived':
    !s.correct || s.external?'ineligible':now>=s.saved+lifetime?'expired':'eligible';
  const binding=status==='eligible'||status==='archived'
    ? createHash('sha256').update(JSON.stringify([skillId,s.attempt,s.saved,s.launched,s.submitted,
      s.correct,s.external,s.revision,s.archived])).digest('hex').slice(0,32) : null;
  return {ok:true,stage:'evidence',delayedRevision:s.revision,binding,skillId,
    skillName:'按数值大于或等于阈值选行',status,
    submittedAt:s.submitted?new Date(s.submitted).toISOString():null,
    archivedAt:s.archived?new Date(s.archived).toISOString():null};
}

function evidence(body,now,db,observed) {
  const read=body.action==='delayed-evidence', archive=body.action==='delayed-archive';
  const fields=['action','consent','delayedConsent','evidenceConsent','delayedRevision'];
  if (!read) fields.push('binding');
  if (!exactFields(body,fields) || body.delayedConsent!==true || body.evidenceConsent!==true ||
      !revisionOk(body.delayedRevision) || (!read && !opaque(body.binding))) return invalid();
  if (!clock(now)) return unavailable();
  const run=()=>{
    const s=db.getJson(delayedKey,{revision:0});
    if (!validDelayed(s)) return unavailable();
    if (s.revision!==body.delayedRevision ||
        now<Math.max(observed,s.archived??s.submitted??s.launched??s.saved??0)) return conflict();
    const view=evidenceView(s,now);
    if (read) return view;
    if (view.binding!==body.binding || view.status!==(archive?'eligible':'archived')) return conflict();
    const next={...s,revision:s.revision+1};
    if (archive) next.archived=now;
    else delete next.archived;
    if (!validDelayed(next)) return unavailable();
    db.setJson(delayedKey,next);
    return evidenceView(next,now);
  };
  try { return read?run():db.transaction(run); }
  catch { return unavailable(); }
}

function delayed(body,now,db,session,observed) {
  if (['delayed-evidence','delayed-archive','delayed-withdraw'].includes(body.action)) {
    return evidence(body,now,db,observed);
  }
  const {action,token,revision,delayedRevision,ids,external}=body;
  const fields=['consent','action','delayedConsent'];
  const read=action==='delayed-status', enroll=action==='delayed-enroll';
  if (body.delayedConsent!==true) return invalid();
  if (!read) {
    if (!revisionOk(delayedRevision)) return invalid();
    fields.push('delayedRevision');
  }
  if (enroll) {
    if (typeof token!=='string' || !/^[a-f0-9]{32}$/.test(token) || !revisionOk(revision)) return invalid();
    fields.push('token','revision');
  } else if (action==='delayed-submit') {
    if (typeof external!=='boolean' || !Array.isArray(ids) || !ids.length || ids.length>6 ||
        new Set(ids).size!==ids.length || ids.some(id=>typeof id!=='string' || !/^D[a-f0-9]{4}-[1-6]$/.test(id))) return invalid();
    fields.push('ids','external');
  } else if (!read && action!=='delayed-clear' && action!=='delayed-launch') return invalid();
  if (!exactFields(body,fields)) return invalid();
  if (!clock(now) || !clock(now+lifetime)) return unavailable();
  const run=()=>{
    const s=db.getJson(delayedKey,{revision:0});
    if (!validDelayed(s)) return unavailable();
    if (!read && delayedRevision!==s.revision) return conflict();
    // Never deny an explicit erasure because a local clock was corrected.
    if (action!=='delayed-clear' && now<Math.max(observed,s.archived??s.submitted??s.launched??s.saved??0)) return conflict();
    const view=delayedSnapshot(s,now);
    if (read) return view;
    const next={revision:s.revision+1};
    if (!revisionOk(next.revision)) return unavailable();
    if (enroll) {
      if (view.status!=='none' || session?.stage!=='done' || session.enrolled ||
          session.token!==token || session.revision!==revision || now<session.updated || now>=session.deadline) return conflict();
      next.saved=now;
    } else if (action==='delayed-launch') {
      if (view.status!=='due') return conflict();
      Object.assign(next,{saved:s.saved,launched:now,seed:randomBytes(12).toString('hex')});
    } else if (action==='delayed-submit') {
      if (view.status!=='active') return conflict();
      if (ids.some(id=>!view.fixture.rows.some(r=>r.id===id))) return invalid();
      const correct=[...ids].sort().join(',')===answer(view.fixture).sort().join(',');
      Object.assign(next,{saved:s.saved,launched:s.launched,submitted:now,correct,external,
        attempt:randomBytes(16).toString('hex')});
    } else if (view.status==='none') return conflict();
    db.setJson(delayedKey,next);
    return delayedSnapshot(next,now);
  };
  try {
    const result=read?run():db.transaction(run);
    if (result.ok && enroll) session.enrolled=true;
    return result;
  } catch { return unavailable(); }
}

export function createTutorPractice() {
  let observed=0;
  let current=null, timer=null;
  function clear() {
    clearTimeout(timer);
    timer=null;
    current=null;
  }
  function tutor(body,nowMs=Date.now(),db) {
    if (!body || typeof body!=='object' || Array.isArray(body) || body.consent!==true) return invalid();
    if (typeof body.action==='string' && body.action.startsWith('delayed-')) {
      const result=delayed(body,nowMs,db,current,observed);
      if (result.ok) observed=result.status==='none'?0:nowMs;
      return result;
    }
    const {action,token,revision,ids,external}=body;
    if (!['start','submit','hint','solution','transfer','end'].includes(action)) return invalid();
    const fields=['action','consent'];
    if (action!=='start') {
      if (typeof token!=='string' || !/^[a-f0-9]{32}$/.test(token) ||
          !Number.isSafeInteger(revision) || revision<0) return invalid();
      fields.push('token','revision');
    }
    if (action==='submit') {
      if (typeof external!=='boolean' || !Array.isArray(ids) || !ids.length || ids.length>6 ||
          new Set(ids).size!==ids.length || ids.some(id=>typeof id!=='string' || !/^[OQ][1-6]$/.test(id))) return invalid();
      fields.push('ids','external');
    }
    if (Object.keys(body).some(key=>!fields.includes(key))) return invalid();
    if (!Number.isSafeInteger(nowMs) || nowMs<=0 || nowMs>8640000000000000-ttl) return {ok:false,error:'unavailable'};
    if (current && nowMs<current.updated) return conflict();
    if (current && nowMs>=current.deadline) clear();
    if (action==='start') {
      if (!current) {
        current={token:randomBytes(16).toString('hex'),revision:0,stage:'practice',
          updated:nowMs,deadline:nowMs+ttl,practice:null,...exercise(false)};
        timer=setTimeout(clear,ttl);
        timer.unref();
      }
      return snapshot(current);
    }
    const s=current;
    if (!s || token!==s.token || revision!==s.revision) return conflict();
    if (action==='end') {
      clear();
      return {ok:true,stage:'ended'};
    }
    const view=snapshot(s);
    if (action==='submit') {
      if (!view.canSubmit) return conflict();
      if (ids.some(id=>!s.fixture.rows.some(row=>row.id===id))) return invalid();
      const key=[...ids].sort().join(',');
      if (s.attempts.includes(key)) return conflict();
      s.attempts.push(key);
      s.external=s.external || external;
      s.correct=key===answer(s.fixture).sort().join(',');
      if (s.stage==='transfer') s.stage='done';
    } else if (action==='hint') {
      if (!view.canHint) return conflict();
      s.hint=clue(s.fixture,s.attempts[0].split(','));
    } else if (action==='solution') {
      if (!view.canSolution) return conflict();
      s.solution='逐行比较，保留大于或等于 '+s.fixture.threshold+' 的行（包括等于）：'+answer(s.fixture).join('、')+'。';
    } else {
      if (!view.canTransfer) return conflict();
      const practice={correct:s.correct,helped:view.helped,external:s.external};
      Object.assign(s,exercise(true),{stage:'transfer',practice});
    }
    s.revision++;
    s.updated=nowMs;
    return snapshot(s);
  }
  tutor.clear=clear;
  return tutor;
}
