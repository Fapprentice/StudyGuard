// Knowledge review is opt-in and local. The graph is explicitly supplied, not inferred
// from topic co-occurrence, work time or an artifact title. No scheduling side effects.
import { createHash, randomUUID } from 'node:crypto';
import { computeCalibrationMetrics } from './growth-science.mjs';

const KEY = 'knowledge-tracking-v1';
const DAY = 86400000;
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0,32);
const iso = ms => new Date(ms).toISOString();
const empty = { revision: 0, targetId: null, skills: [], events: [] };
// Fixed illustrative defaults, not fitted to this learner. No forgetting term: the
// prediction is about another comparable retrieval, not recall on a future date.
export const BKT = Object.freeze({ prior: 0.2, learn: 0.1, slip: 0.15, guess: 0.25 });
const predict = p => p * (1 - BKT.slip) + (1 - p) * BKT.guess;
export function bktStep(prior, passed) {
  if (!Number.isFinite(prior) || prior < 0 || prior > 1 || typeof passed !== 'boolean') throw new TypeError('invalid observation');
  const probability = predict(prior);
  const posterior = passed ? prior * (1 - BKT.slip) / probability : prior * BKT.slip / (1 - probability);
  return { probability, next: Math.min(1, posterior + (1 - posterior) * BKT.learn) };
}

class Invalid extends Error {}
const check = condition => { if (!condition) throw new Invalid(); };
const idOk = id => typeof id === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(id);
const only = (obj, fields) => obj && typeof obj === 'object' && !Array.isArray(obj) &&
  Object.keys(obj).every(k => fields.includes(k));
const ids = (a, limit) => Array.isArray(a) && a.length <= limit && a.every(idOk) && new Set(a).size === a.length;
const levels = ['unknown', 'independent', 'ai_hint', 'ai_collab', 'ai_generated'];

function normalize(skills, events, targetId, nowMs) {
  check(Array.isArray(skills) && skills.length > 0 && skills.length <= 64 && Array.isArray(events) && events.length <= 500);
  const nodes = new Map(), refs = new Set(), unique = new Set();
  for (const s of skills) {
    check(only(s, ['id','name','requires','artifactIds']) && idOk(s.id) && !nodes.has(s.id));
    const { id, name = id, requires = [], artifactIds = [] } = s;
    check(typeof name === 'string' && name.trim() && name.length <= 60 &&
      !/[\\/@<>\u0000-\u001f\u2028-\u202e\u2066-\u2069]/.test(name) && ids(requires, 16) && ids(artifactIds, 32));
    for (const ref of artifactIds) {
      check(!refs.has(ref) && refs.size < 128);
      refs.add(ref);
    }
    nodes.set(id, { id, name: name.trim(), requires, artifactIds });
  }
  const done = new Set(), stack = new Set();
  function visit(id) {
    check(nodes.has(id) && !stack.has(id));
    if (done.has(id)) return;
    stack.add(id);
    nodes.get(id).requires.forEach(visit);
    stack.delete(id);
    done.add(id);
  }
  visit(targetId);
  const pathway = [...done];
  nodes.forEach(s => visit(s.id)); // Reject cycles outside the selected path too.
  for (const e of events) {
    check(only(e,['id','skillId','atMs','kind','passed','assistanceLevel','comparable','unfamiliar']) &&
      idOk(e.id) && !unique.has(e.id) && nodes.has(e.skillId) && Number.isSafeInteger(e.atMs) &&
      e.atMs > 0 && e.atMs <= nowMs && typeof e.passed === 'boolean' && levels.includes(e.assistanceLevel) &&
      (e.kind === 'retrieval' || (e.kind === 'transfer' && typeof e.comparable === 'boolean' && typeof e.unfamiliar === 'boolean')));
    unique.add(e.id);
  }
  const pathRefs = new Set(pathway.flatMap(id => nodes.get(id).artifactIds));
  return { skills: [...nodes.values()], events, targetId, pathway, refs, pathRefs };
}

// Existing delayed checks report recall only; even a delayed pass is not proof
// of transfer. No title, note, file path, user time or unlabelled FSRS rating enters BKT.
function collect(graph, quests, nowMs) {
  const events = [...graph.events], reviews = new Map(), linked = [];
  if (quests) {
    const artifacts = new Map((quests.artifacts || []).filter(a => a?.status === 'verified' && graph.pathRefs.has(a.id)).map(a => [a.id,a]));
    for (const s of graph.skills) for (const ref of s.artifactIds) {
      const a = artifacts.get(ref);
      if (graph.pathway.includes(s.id)) {
        // Bind the offer to the actual projected source, not just BKT totals:
        // even an ungraded reference can be revoked before confirmation.
        const checks = Array.isArray(a?.delayedChecks) ? a.delayedChecks.map(slot => [
          slot?.intervalDay,slot?.dueAt,slot?.checkedAt,slot?.status,slot?.passed,slot?.assistanceLevel,
        ]) : [];
        linked.push([ref,Boolean(a),a?.ts,a?.nextRecallAt,checks]);
      }
      if (!a) continue;
      const created = Date.parse(a.ts);
      if (!(created > 0 && created <= nowMs)) continue;
      const next = Date.parse(a.nextRecallAt);
      if (next >= created && next < (reviews.get(s.id) ?? Infinity)) reviews.set(s.id, next);
      const seen = new Set();
      for (const slot of Array.isArray(a.delayedChecks) ? a.delayedChecks : []) {
        const atMs = Date.parse(slot?.checkedAt), due = Date.parse(slot?.dueAt);
        if (![1,7,30].includes(slot?.intervalDay) || seen.has(slot.intervalDay) ||
            !(due >= created + slot.intervalDay * DAY && atMs >= due && atMs <= nowMs) ||
            typeof slot.passed !== 'boolean' || slot.status !== (slot.passed ? 'passed' : 'retry')) continue;
        seen.add(slot.intervalDay);
        events.push({ skillId:s.id, atMs, passed:slot.passed, kind:'retrieval',
          assistanceLevel:levels.includes(slot.assistanceLevel) ? slot.assistanceLevel : 'unknown' });
      }
    }
  }
  return { events:events.sort((a,b) => a.atMs - b.atMs), reviews, linked };
}

// Frozen 75/25 chronological split. Same-time observations stay together; no
// held-out outcome enters either predictor. No forecast for cold-start skills.
function compare(rows) {
  const split = rows[Math.floor(rows.length * 0.75)]?.atMs ?? Infinity;
  const trained = new Map(), model = [], baseline = [];
  let passed = 0, trainingCount = 0, coldStartCount = 0;
  for (const e of rows) {
    const prior = trained.get(e.skillId);
    if (e.atMs < split) {
      trained.set(e.skillId,bktStep(prior ?? BKT.prior,e.passed).next);
      trainingCount++;
      if (e.passed) passed++;
    } else if (prior === undefined) coldStartCount++;
    else {
      model.push({ prob:predict(prior),actual:Number(e.passed) });
      baseline.push({ prob:(passed + 2) / (trainingCount + 4),actual:Number(e.passed) });
    }
  }
  return { status:model.length >= 20 ? 'evaluated' : 'insufficient', trainingCount, heldOutCount:model.length, coldStartCount,
    baselineName:'pooled_beta_2_2', model:computeCalibrationMetrics(model), baseline:computeCalibrationMetrics(baseline) };
}

function review(graph, context) {
  const { events, reviews, linked } = collect(graph, context.quests, context.nowMs);
  const rows = [], states = new Map();
  for (const s of graph.skills) states.set(s.id, { prior:BKT.prior, streak:0, last:0, transfer:false,
    evidence:{independent:0,aided:0,unknown:0,delayedTransfer:0,passed:0,incomparable:0} });
  for (const e of events) {
    const state = states.get(e.skillId), counts = state.evidence;
    check(state.last !== e.atMs); // No accidental double count or invented within-instant order.
    const delayed = state.last > 0 && e.atMs - state.last >= DAY;
    state.last = e.atMs;
    state.lastAssistance = e.assistanceLevel;
    if (e.assistanceLevel !== 'independent') {
      if (e.assistanceLevel === 'unknown') counts.unknown++; else counts.aided++;
      continue;
    }
    if (e.kind === 'transfer' && !e.comparable) { counts.incomparable++; continue; }
    if (e.kind === 'transfer' && e.unfamiliar && delayed && counts.passed) {
      counts.delayedTransfer++;
      state.transfer = e.passed;
    }
    if (!e.passed) state.transfer = false;
    state.streak = e.passed ? state.streak + 1 : 0;
    counts.independent++;
    if (e.passed) counts.passed++;
    state.prior = bktStep(state.prior,e.passed).next;
    rows.push(e);
  }
  const skills = graph.skills.map(({id,name,requires}) => {
    const {prior,evidence} = states.get(id);
    return {id,name,requires,evidence,retrievalProbability:evidence.independent ? predict(prior) : null,
      nextRecallAt:reviews.has(id) ? new Date(reviews.get(id)).toISOString() : null};
  });
  // Follow the declared prerequisite order. A scheduled recall is a separate
  // evidence source; it never becomes a BKT observation or proof of transfer.
  const weak = id => {
    const state = states.get(id);
    return state.streak < 2 || predict(state.prior) < 0.7 || levels.slice(2).includes(state.lastAssistance);
  };
  const prerequisite = graph.pathway.find(id => id !== graph.targetId && weak(id));
  const due = graph.pathway.find(id => reviews.get(id) <= context.nowMs);
  const skillId = prerequisite || due || graph.targetId;
  const {evidence,streak,transfer,last,lastAssistance} = states.get(skillId);
  const reason = reviews.get(skillId) <= context.nowMs ? 'due_review' :
    levels.slice(2).includes(lastAssistance) || (!evidence.independent && evidence.aided) ? 'without_aid' :
    !evidence.independent ? 'first_probe' : !streak ? 'retry' : weak(skillId) ? 'repeat' :
    !transfer ? 'delayed_transfer' : 'maintain';
  const nextPractice = {skillId,reason,prerequisite:skillId !== graph.targetId};
  const nextRecallAt = reviews.has(skillId) ? iso(reviews.get(skillId)) : null;
  const earliest = reason === 'delayed_transfer' ? last + DAY :
    reason === 'maintain' ? reviews.get(skillId) : null;
  // No wall-clock value in the identity: the same observation remains the
  // same offer after a reload. A changed due state or any data revision invalidates it.
  const proposalId = digest(['practice-v1',context.graphRevision,graph.targetId,context.useArtifacts,
    nextPractice,linked,graph.pathway.map(id => [id,states.get(id),reviews.get(id)])]);
  const proposal = {...nextPractice,proposalId,canConfirm:context.canConfirm && (!earliest || earliest <= context.nowMs + 30 * DAY),useArtifacts:context.useArtifacts,
    evidence:{...evidence,streak,lastAt:last ? iso(last) : null,nextRecallAt},
    uncertainty:!evidence.independent ? 'no_independent_data' : evidence.independent < 5 ? 'limited' : 'model_only',
    dueAt:iso(Math.max(context.nowMs,earliest || 0))};
  return {ok:true, model:'bkt-v1', parameters:BKT, evidenceSource:'reported_checks', skills,
    nextPractice, proposal, calibration:compare(rows), scheduleChanged:false};
}

function linkedContext(context,graph,enabled) {
  if (!enabled) return null;
  const data = context.readArtifacts ? context.readArtifacts([...graph.pathRefs]) : context.quests?.artifacts;
  if (!Array.isArray(data)) throw new Error('unavailable');
  return {artifacts:data};
}

// A receipt records only a committed plan change, never a practice result.
// Keep this inside the same SQLite value as the plan: no orphaned success
// records on rollback, no extra joins or copies of skill/proposal identifiers.
const receiptLimit = 20;
const outcomes = new Map([['confirm','confirmed'],['postpone','postponed'],['withdraw','withdrawn']]);
const practiceReasons = ['first_probe','without_aid','retry','repeat','delayed_transfer','maintain','due_review'];
const validClock = ms => Number.isSafeInteger(ms) && ms > 0 && ms <= 8640000000000000;
function receiptHistory(saved) {
  const rows = saved?.receipts === undefined ? [] : saved.receipts;
  if (!Number.isSafeInteger(saved?.revision) || saved.revision < 0 || !Array.isArray(rows)
      || rows.length > receiptLimit || (saved.graphSavedAtMs !== undefined && !validClock(saved.graphSavedAtMs))) {
    throw new Error('unavailable');
  }
  const ids = new Set();
  let priorRevision = 0, priorTime = 0;
  for (const row of rows) {
    if (!only(row,['id','source','decision','reason','outcome','revision','atMs'])
        || typeof row.id !== 'string' || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(row.id)
        || ids.has(row.id) || row.source !== 'knowledge' || !outcomes.has(row.decision)
        || outcomes.get(row.decision) !== row.outcome
        || !(row.decision === 'confirm' ? practiceReasons.includes(row.reason) : row.reason === 'user_request')
        || !Number.isSafeInteger(row.revision) || row.revision <= priorRevision || row.revision > saved.revision
        || !validClock(row.atMs) || row.atMs < priorTime) throw new Error('unavailable');
    ids.add(row.id);
    priorRevision = row.revision;
    priorTime = row.atMs;
  }
  return rows;
}

export function readKnowledgeReceipts(db, nowMs = Date.now()) {
  const saved = db.getJson(KEY,empty);
  const rows = receiptHistory(saved);
  if (!validClock(nowMs) || (rows.at(-1)?.atMs ?? 0) > nowMs) throw new Error('unavailable');
  return rows.slice().reverse().map(({id,decision,atMs,revision,outcome}) => ({
    id,decision,atMs,current:revision === saved.revision && decision !== 'withdraw' && saved.plan?.status === outcome,
  }));
}

// Arbitration gets only a status from this same review snapshot. A due
// recall or proposed date alone is not a user decision.
function practiceStatus(saved, proposal, nowMs) {
  const { plan } = saved;
  if (plan == null) return 'unconfirmed';
  const last = receiptHistory(saved).at(-1);
  if (nowMs < Math.max(saved.graphSavedAtMs ?? 0,last?.atMs ?? 0) ||
      (last && (last.revision !== saved.revision || last.outcome !== plan.status)) ||
      !['confirmed','postponed'].includes(plan.status) || plan.useArtifacts !== proposal.useArtifacts ||
      typeof plan.dueAt !== 'string' || !validClock(Date.parse(plan.dueAt)) ||
      iso(Date.parse(plan.dueAt)) !== plan.dueAt) return 'unavailable';
  if (plan.proposalId !== proposal.proposalId) return 'stale';
  if (plan.skillId !== proposal.skillId || plan.reason !== proposal.reason) return 'unavailable';
  return Date.parse(plan.dueAt) <= nowMs ? 'due' : 'future';
}

// The single plan is a local user choice, not an FSRS change. Save/clear
// replace the graph and discard that choice. A plan never writes a grade.
export function knowledgeAction(db, body, context = {}) {
  const fail = error => ({ok:false,error});
  try {
    check(body?.consent === true && ['list','clear','review','save','plan'].includes(body.action));
    const { action, useArtifacts = false, decision, proposalId } = body;
    const planning = action === 'plan';
    const writing = action === 'save' || action === 'clear' || planning;
    const fields = ['action','consent','useArtifacts'];
    if (writing) fields.push('revision');
    if (action === 'save' || action === 'review') fields.push('skills','events','targetId');
    if (planning) {
      fields.push('decision','proposalId');
      check(['confirm','postpone','withdraw'].includes(decision) &&
        typeof proposalId === 'string' && /^[a-f0-9]{32}$/.test(proposalId));
      if (decision === 'confirm') fields.push('dueAt');
      if (body.dueAt !== undefined) check(typeof body.dueAt === 'string' &&
        Number.isFinite(Date.parse(body.dueAt)) && iso(Date.parse(body.dueAt)) === body.dueAt);
    }
    check(only(body,fields) && typeof useArtifacts === 'boolean');
    const run = () => {
      const saved = db.getJson(KEY,empty);
      if (!Number.isSafeInteger(saved?.revision) || saved.revision < 0) return fail('unavailable');
      const nowMs = context.nowMs ?? Date.now();
      check(validClock(nowMs));
      const receipts = planning || action === 'save' ? receiptHistory(saved) : [];
      if ((planning || action === 'save') && nowMs < Math.max(saved.graphSavedAtMs ?? 0, receipts.at(-1)?.atMs ?? 0)) {
        return fail('conflict');
      }
      const revision = saved.revision + Number(writing);
      const plan = saved.plan ?? null;
      const mutation = planning && digest([body.revision,proposalId,decision,body.dueAt,useArtifacts]);
      const result = (rev,value) => ({ok:true,revision:rev,plan:value,scheduleChanged:false});
      if (writing) {
        check(Number.isSafeInteger(body.revision) && body.revision >= 0 && Number.isSafeInteger(revision));
        if (planning && mutation === saved.lastMutation && body.revision + 1 === saved.revision) {
          return result(saved.revision,plan);
        }
        if (body.revision !== saved.revision) return fail('conflict');
      }
      if (action === 'clear') {
        db.setJson(KEY,{...empty,revision});
        return {ok:true,revision};
      }
      const persist = value => {
        const receipt = {id:randomUUID(), source:'knowledge', decision, outcome:outcomes.get(decision),
          reason:decision === 'confirm' ? value.reason : 'user_request', revision, atMs:nowMs};
        db.setJson(KEY,{...saved,revision,graphRevision:saved.graphRevision ?? saved.revision,
          plan:value,lastMutation:mutation,receipts:[...receipts.slice(1-receiptLimit),receipt]});
        return result(revision,value);
      };
      if (planning && decision !== 'confirm') {
        if (!plan || proposalId !== plan.proposalId) return fail('conflict');
        if (decision === 'withdraw') return persist(null);
      }
      if (action === 'list' && !saved.skills?.length) return {ok:true,...empty,revision,plan:null};
      const inline = action === 'review' && ('skills' in body || 'events' in body);
      const input = action === 'save' || inline ? body : saved;
      if (planning && !saved.skills?.length) return fail('unavailable');
      if (input === saved && 'targetId' in body && body.targetId !== saved.targetId) return fail('conflict');
      const graph = normalize(input.skills,input.events ?? [],input.targetId,nowMs);
      const record = {revision,skills:graph.skills,events:graph.events,targetId:graph.targetId};
      if (action === 'list') return {ok:true,...record,plan};
      if (action === 'save' && graph.refs.size) check(useArtifacts);
      const enabled = useArtifacts && graph.pathRefs.size > 0;
      const report = review(graph,{nowMs,quests:linkedContext(context,graph,enabled),useArtifacts:enabled,
        canConfirm:!inline,graphRevision:action === 'save' ? revision : saved.graphRevision ?? saved.revision});
      const proposal = report.proposal;
      if (planning) {
        if (proposalId !== proposal.proposalId) return fail('conflict');
        const postpone = decision === 'postpone';
        const due = postpone ? Math.max(nowMs,Date.parse(plan.dueAt)) + DAY :
          Date.parse(body.dueAt ?? proposal.dueAt);
        if (postpone && plan.status === 'postponed') return result(saved.revision,plan);
        if (!postpone && plan?.proposalId === proposalId && plan.status === 'confirmed' &&
            (!body.dueAt || body.dueAt === plan.dueAt)) return result(saved.revision,plan);
        check(due >= Date.parse(proposal.dueAt) && due <= nowMs + 30 * DAY);
        return persist({proposalId,skillId:proposal.skillId,reason:proposal.reason,useArtifacts:enabled,
          status:postpone ? 'postponed' : 'confirmed',dueAt:iso(due)});
      }
      if (action === 'save') db.setJson(KEY,{...record,graphSavedAtMs:nowMs,receipts});
      const active = action === 'save' || inline ? null : plan;
      if (context.combined === true && action === 'review') {
        report.practiceStatus = inline ? 'unconfirmed' : practiceStatus(saved,proposal,nowMs);
      }
      return {...report,revision,plan:active,planStale:Boolean(active && active.proposalId !== proposal.proposalId)};
    };
    return writing ? db.transaction(run) : run();
  } catch (e) {
    return fail(e instanceof Invalid ? 'invalid' : 'unavailable');
  }
}
