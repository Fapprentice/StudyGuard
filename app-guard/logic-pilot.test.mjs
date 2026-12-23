import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DELIVERY_VERSION } from './ui-modules/potential-trials.mjs';
import { createProjectStore } from './projects.mjs';
import { handleGrowthRoutes } from './routes-growth.mjs';
import { createLogicPilot, createExpressionPilot, deliverySample, compareDelivery } from './ui-modules/logic-pilot.mjs';
const hypothesis = { id:'logic', status:'exploring', evidence:[] };
function scenario() {
  const pilot = createLogicPilot();
  const run = (...actions) => {
    for (const act of actions) pilot.click(act);
    return pilot.render(hypothesis);
  };
  assert.match(run(), /查看逻辑小试/);
  assert.match(run('open'), /试一试/);
  assert.match(run('try'), /库存表/);
  return run;
}
test('only opted-in logic, respect correction while running', () => {
  const pilot = createLogicPilot();
  assert.equal(pilot.render({ ...hypothesis, id:'body' }), '');
  assert.doesNotMatch(pilot.render(hypothesis), /库存表/);
  pilot.click('open');
  assert.equal(pilot.render({ ...hypothesis, status:'rejected_by_user' }), '');
  assert.equal(pilot.render(hypothesis), '');
});
test('no silent help default, no penalty for near miss, stop closes', () => {
  const run = scenario();
  assert.match(run('pick-A','pick-E','submit'), /库存表/);
  const html = run('unknown','submit');
  assert.match(html, /没有完全选对/);
  assert.match(html, /外援情况未知/);
  assert.doesNotMatch(html, /换题试试/);
  assert.equal(run('stop'), '');
});
test('guided first round, independent second, explicit next step only', () => {
  const run = scenario();
  assert.match(run('pick-B','hint','pick-E','solo','submit'), /已用页内提示/);
  assert.match(run('try_transfer','pick-S','pick-V','solo','submit'), /此前做过/);
  const result = run('new','submit');
  assert.match(result, /独立用对/);
  assert.doesNotMatch(result, /自选一个真实案例/);
  assert.match(run('continue'), /自选一个真实案例/);
  assert.equal(run('done'), '');
});
for (const acts of [['hint','solo','new'], ['unknown','new'], ['help','new'], ['solo','seen']]) {
  test('guard against unsupported inference: ' + acts.join(' '), () => {
    const run = scenario();
    run('pick-B','pick-E','unknown','submit','try_transfer');
    const result = run('pick-S','pick-V', ...acts, 'submit');
    assert.match(result, /还不能确认独立迁移/);
    assert.doesNotMatch(result, /独立用对/);
  });
}
test('stop immediately discards partial response and suppresses this instance', () => {
  const run = scenario();
  assert.equal(run('pick-B','hint','skip','open'), '');
});

function completePilot(assistance = 'solo') {
  const p = createLogicPilot();
  p.render(hypothesis);
  for (const action of ['open','try','pick-B','pick-E','solo','submit','try_transfer','pick-S','pick-V',assistance,'new','submit']) {
    assert.equal(p.click(action), undefined);
  }
  assert.equal(p.click('create-project'), undefined);
  assert.equal(p.click('continue'), undefined);
  return p;
}
function temporaryProjects(t) {
  const dataDir = mkdtempSync(path.join(os.tmpdir(), 'sg-logic-link-'));
  t.after(() => rmSync(dataDir, { recursive: true, force: true }));
  return () => createProjectStore({ dataDir });
}
async function post(store, body, authorized = true, url = '/api/projects', remoteAddress = '127.0.0.1') {
  let status, json;
  await handleGrowthRoutes({ method: 'POST', url, headers: { origin: 'http://127.0.0.1' }, socket: { remoteAddress } }, {
    setHeader() {}, writeHead(code) { status = code; }, end(data) { json = JSON.parse(data); }
  }, { url, originOk: () => authorized, readBody: async () => body, PROJECTS: store });
  return { status, ...json };
}

test('local explicit confirmation → real project → retry + restart preserve progress, no fabricated artifact', async t => {
  const open = temporaryProjects(t);
  const store = open();
  store.createProject({ title: 'Previous' });
  const p = completePilot();
  assert.match(p.render(hypothesis), /成为当前项目/);
  assert.match(p.render(hypothesis), /配送/);
  const request = p.click('create-project');
  assert.deepEqual(request, { logicTrial: { track:'transfer', ref:'logic-bounds:v1:transfer', confirmed:true } });
  assert.equal(p.click('create-project'), undefined);
  const [first, second] = await Promise.all([post(store, request),post(store, request)]);
  assert.ok(first.ok && second.ok);
  assert.equal(first.project.id, second.project.id);
  assert.equal(store.listProjects().projects.length, 2);
  assert.deepEqual(first.project.artifactIds, []);
  assert.equal(store.getActiveResumeContext().milestoneId, first.project.milestones[0].id);
  store.completeMilestone(first.project.id, first.project.milestones[0].id);
  store.updateCheckpoint(first.project.id, { status: 'paused' });
  p.projectResult(null);
  assert.match(p.render(hypothesis), /重试立项/);
  const restored = open();
  const saved = await post(restored, p.click('create-project'));
  assert.equal(saved.reused, true);
  assert.equal(saved.project.status, 'paused');
  assert.equal(saved.project.milestones[0].status, 'done');
  assert.equal(restored.getActiveResumeContext().title, 'Previous');
  p.projectResult(saved);
  assert.match(p.render(hypothesis), /没有重复创建/);
  assert.equal(p.click('create-project'), undefined);
});
test('unknown assistance offers a smaller practice project; origin, consent and template guarded', async t => {
  const store = temporaryProjects(t)();
  const p = completePilot('unknown');
  assert.match(p.render(hypothesis), /练习卡/);
  const request = p.click('create-project');
  assert.equal((await post(store, request, false)).status, 403);
  for (const overrides of [{ track:'other' }, { confirmed:1 }, { confirmed:false }, { ref:'sandbox:transfer' }]) {
    assert.equal((await post(store,{logicTrial:{ ...request.logicTrial, ...overrides }})).ok, false);
  }
  assert.equal(store.listProjects().projects.length, 0);
  const saved = await post(store, { ...request, title:'ignore this', resumeTarget:'ignored', strengthIds:['bad'] });
  assert.equal(saved.project.logicTrialRef, 'logic-bounds:v1:practice');
  assert.match(saved.project.title, /练习卡/);
  assert.equal(saved.project.contextCheckpoint.resumeTarget, '');
  assert.deepEqual(saved.project.strengthIds, []);
  store.updateCheckpoint(saved.project.id, { status:'shipped' });
  assert.equal((await post(store, completePilot('help').click('create-project'))).project.status, 'shipped');
  assert.equal(store.listProjects().projects.length, 1);
});
test('full project list refuses pilot without silently removing a project', t => {
  const store = temporaryProjects(t)();
  for (let i = 0; i < 80; i++) store.createProject({title:'existing-' + i});
  const result = store.createProject(completePilot().click('create-project'));
  assert.equal(result.error, 'project_limit');
  assert.equal(store.listProjects().projects.at(-1).title, 'existing-0');
});

function expressionScenario() {
  const p = createExpressionPilot();
  const h = { ...hypothesis, id:'express' };
  const run = (...actions) => {
    for (const action of actions) assert.equal(p.click(action), undefined);
    return p.render(h);
  };
  assert.match(run(), /查看表达小试/);
  assert.doesNotMatch(run(), /模拟草稿/);
  assert.match(run('open'), /不评写作/);
  assert.match(run('try'), /模拟草稿/);
  return { p, run };
}
test('expression: distinguish selection errors from ordering; do not infer authorship', () => {
  const { run } = expressionScenario();
  assert.match(run('pick-C','pick-D','solo','submit'), /模拟草稿/);
  const order = run('pick-D','pick-A','pick-D','pick-E','submit');
  assert.match(order, /事实都选对了，顺序还要调整/);
  assert.doesNotMatch(order, /换题试试/);
  assert.equal(run('stop'), '');
  const bad = expressionScenario().run('pick-B','pick-D','pick-A','solo','submit');
  assert.match(bad, /原文不符/);
  assert.doesNotMatch(bad, /独立选对/);
});
test('expression: optional transfer, hint and unknown help never upgrade', () => {
  for (const modifiers of [['hint','solo','new'], ['unknown','new'], ['help','new'], ['solo','seen']]) {
    const { run } = expressionScenario();
    assert.match(run('pick-C','pick-D','pick-A','solo','submit'), /换成订单/);
    assert.match(run('try_transfer','pick-W','pick-Y','pick-V','submit'), /模拟订单/);
    const result = run(...modifiers,'submit');
    assert.match(result, /还不能确认独立迁移/);
    assert.doesNotMatch(result, /独立选对/);
    assert.match(run('continue'), /把一条提示改成三句说明/);
    assert.equal(run('done'), '');
  }
});
test('expression: first guided, second independent selection only; separate project scope', async t => {
  const store = temporaryProjects(t)();
  const logic = completePilot().click('create-project');
  await post(store, logic);
  const { p, run } = expressionScenario();
  assert.match(run('hint','pick-C','pick-D','pick-A','solo','submit'), /已用页内提示/);
  const result = run('try_transfer','pick-W','pick-Y','pick-V','solo','new','submit');
  assert.match(result, /还没有检验独立写作或教学/);
  assert.match(run('continue'), /写一份三句话的新手指南/);
  assert.equal(store.listProjects().projects.length, 1);
  const request = p.click('create-project');
  assert.deepEqual(request.logicTrial, { track:'express-transfer', ref:'express-guide:v1:transfer', confirmed:true });
  assert.equal((await post(store, { logicTrial:{...request.logicTrial, ref:logic.logicTrial.ref} })).ok, false);
  const saved = await post(store, request);
  assert.equal((await post(store, request)).reused, true);
  assert.deepEqual(saved.project.artifactIds, []);
  assert.equal(store.listProjects().projects.length, 2);
  p.projectResult(saved);
  assert.match(run(), /已保存/);
});
test('expression: correction closes current session without affecting logic', () => {
  const { p } = expressionScenario();
  assert.equal(p.render({id:'express', status:'rejected_by_user'}), '');
  assert.equal(p.click('create-project'), undefined);
  assert.match(createLogicPilot().render(hypothesis), /查看逻辑小试/);
});

const review = (store, body, authorized = true) => post(store, body, authorized, '/api/projects/pilot-review');
function reviewRequest(project, note = 'sample-alpha') {
  return { projectId: project.id, ref: project.logicTrialRef, milestoneId: project.milestones[0].id,
    action: 'save', previousId: '', confirmed: true, note, checked: [true, false, false] };
}
test('self-review: no writes on view, invalid consent, wrong ref or wrong milestone', async t => {
  const store = temporaryProjects(t)();
  const { project } = store.createProject(completePilot().click('create-project'));
  const request = reviewRequest(project);
  const generic = store.createProject({ title:'unrelated' }).project;
  assert.equal((await review(store, request, false)).status, 403);
  assert.equal((await post(store, request, true, '/api/projects/pilot-review', '192.0.2.1')).status, 403);
  for (const invalid of [{ note:' ' }, { note:'x'.repeat(201) }, { confirmed:1 }, { confirmed:false },
    { checked:[true] }, { checked:[true,1,true] }, { milestoneId:'other' }, { projectId:generic.id },
    { ref:'other' }, { previousId:'unknown' }]) {
    assert.equal((await review(store, { ...request, ...invalid })).ok, false);
  }
  assert.deepEqual((await review(store, { ...request, action:'view' })).reviews, []);
  store.updateCheckpoint(project.id, { status:'paused' });
  assert.equal((await review(store, request)).status, 409);
  assert.equal((await review(store, { ...request, action:'view' })).writable, false);
});
test('self-review: self-report only, replay-safe revisions, reopen and targeted advice', async t => {
  const open = temporaryProjects(t);
  const store = open();
  const { project } = store.createProject(completePilot().click('create-project'));
  const before = JSON.stringify(store.listProjects());
  const request = reviewRequest(project);
  const first = await review(store, request);
  assert.match(first.reviews[0].next, /上下限的两个数/);
  assert.deepEqual((await review(store, request)).reviews, first.reviews);
  const restored = open();
  const second = await review(restored, { ...request, previousId:first.reviews[0].id, note:'beta', checked:[true,true,true] });
  assert.match(second.reviews[0].next, /改变上下限/);
  assert.equal(second.reviews[1].note, request.note);
  assert.equal((await review(restored, request)).status, 409);
  assert.equal(JSON.stringify(restored.listProjects()), before);
  assert.doesNotMatch(JSON.stringify(restored.getActiveResumeContext()), /sample-alpha/);
  assert.doesNotMatch(JSON.stringify(restored.exportProjectMarkdown(project.id)), /sample-alpha/);
  const newest = await review(restored, { ...request, previousId:second.reviews[0].id, note:'gamma' });
  assert.deepEqual(newest.reviews.map(r => r.note), ['gamma','beta']);
  assert.deepEqual((await review(open(), { ...request, action:'view' })).reviews, newest.reviews);
});
test('self-review: expression feedback isolated from logic, cannot reuse a stale milestone', async t => {
  const store = temporaryProjects(t)();
  const logic = store.createProject(completePilot().click('create-project')).project;
  const expression = store.createProject({ logicTrial:{ confirmed:true, track:'express-practice', ref:'express-guide:v1:practice' } }).project;
  const input = reviewRequest(expression);
  const result = await review(store, input);
  assert.match(result.reviews[0].next, /操作条件/);
  assert.deepEqual((await review(store, { ...reviewRequest(logic), action:'view' })).reviews, []);
  store.completeMilestone(expression.id, input.milestoneId);
  assert.equal((await review(store, { ...input, previousId:result.reviews[0].id })).status, 409);
});

test('delivery fixture: inclusive limits, neighbors and repeated outliers with distinct IDs', () => {
  for (const seed of [0, 1, 17, 1234567, 0xffffffff]) {
    const sample = deliverySample(seed);
    assert.deepEqual(sample, deliverySample(seed));
    assert.equal(new Set(sample.rows.map(r => r.id)).size, sample.rows.length);
    assert.equal(sample.csv.split('\r\n').length, sample.rows.length + 1);
    assert.ok([14,15,30,31].every(n => sample.rows.some(r => r.minutes === n)));
    const marked = sample.rows.filter(r => !(15 <= r.minutes && r.minutes <= 30));
    assert.ok(new Set(marked.map(r => r.minutes)).size < marked.length);
    const ids = marked.map(r => r.id);
    const result = compareDelivery(sample, ids.slice().reverse().join('， \n'));
    assert.deepEqual(result, { matches:true, missed:[], extra:[] });
    const limits = sample.rows.filter(r => r.minutes === 15 || r.minutes === 30);
    const wrong = compareDelivery(sample, [...ids.slice(1), ...limits.map(r => r.id)].join(' '));
    assert.equal(wrong.matches,false);
    assert.deepEqual(wrong.missed,[marked[0]]);
    assert.deepEqual(wrong.extra,limits);
    assert.deepEqual(compareDelivery(sample, '无').missed, marked);
  }
});
test('delivery fixture: reject duplicates, old batches, tables and unrelated user content', () => {
  const sample = deliverySample(28);
  const id = sample.rows[0].id;
  for (const text of ['', ',', '=1+2', 'unrelated', sample.csv, id + ' ' + id.toLowerCase(), id.repeat(60),
    deliverySample(29).rows[0].id]) {
    const result = compareDelivery(sample, text);
    assert.ok(result.error);
    assert.equal(result.matches, undefined);
    assert.ok(!result.error.includes(text) || !text.trim() || text === ',');
  }
  assert.throws(() => deliverySample(-1));
});

function batchRequest(project, seed, previousBatch = '') {
  const sample = deliverySample(seed);
  const output = sample.rows.filter(row => row.minutes < 15 || row.minutes > 30).map(row => row.id).join(',');
  return { projectId: project.id, ref: project.logicTrialRef, action:'save-delivery', confirmed:true,
    version:DELIVERY_VERSION, milestoneId:project.milestones[0].id, seed, output, previousBatch, previousId:'' };
}

test('delivery history: authoritative recompute, no candidate text or raw seed, no rewards; survives restart', async t => {
  const open = temporaryProjects(t);
  const store = open();
  const { project } = store.createProject(completePilot().click('create-project'));
  const input = batchRequest(project, 4102837741);
  const raw = () => readFileSync(store.filePath, 'utf8');
  const before = raw();
  const list = JSON.stringify(store.listProjects());
  for (const override of [{confirmed:false},{seed:1.2},{seed:-1},{seed:2**32},{output:'unrelated'},{version:'v2'},
    {output:input.output+','+input.output.split(',')[0]},{milestoneId:'wrong'}]) {
    assert.equal((await review(store, {...input,...override})).ok,false);
  }
  assert.deepEqual((await review(store,{...input,action:'view'})).batches,[]);
  assert.equal(raw(),before);
  const wrong = { ...input, output:input.output.split(',').slice(1).join(','), missed:0, extra:99, note:'do-not-keep' };
  const result = await review(store,wrong);
  const first = result.batches[0];
  assert.equal(first.missed,1);
  assert.equal(first.extra,0);
  assert.deepEqual(Object.keys(first).sort(), ['at','batch','extra','milestoneId','missed','projectId','version']);
  assert.equal(JSON.stringify(store.listProjects()),list);
  assert.deepEqual(project.artifactIds,[]);
  assert.ok(!raw().includes(input.output.split(',')[1]));
  assert.ok(!raw().includes('do-not-keep'));
  assert.ok(!raw().includes('"seed"'));
  const restarted = open();
  assert.deepEqual((await review(restarted,wrong)).batches,[first]);
  assert.equal((await review(restarted,input)).status,409);
  const second = batchRequest(project,27,first.batch);
  const fresh = await review(restarted,{ ...second, missed:99 });
  assert.equal(fresh.batches[0].missed,0);
  assert.equal(fresh.batches.length,2);
  assert.equal((await review(restarted,wrong)).status,409);
  assert.equal((await review(restarted,batchRequest(project,28,first.batch))).status,409);
  const newest = await review(restarted,batchRequest(project,29,fresh.batches[0].batch));
  assert.equal(newest.batches.length,2);
  assert.equal(newest.batches[1].batch,fresh.batches[0].batch);
  assert.equal((await review(restarted,wrong)).status,409);
  assert.deepEqual((await review(open(),{...input,action:'view'})).batches,newest.batches);
});
test('delivery receipt: reject stale self-checks, inactive or unrelated projects and stage changes', async t => {
  const store = temporaryProjects(t)();
  const { project } = store.createProject(completePilot().click('create-project'));
  const input = batchRequest(project,30);
  const expression = store.createProject({logicTrial:{confirmed:true,ref:'express-guide:v1:transfer',track:'express-transfer'}}).project;
  const practice = store.createProject(completePilot('unknown').click('create-project')).project;
  for (const other of [expression,practice]) {
    const req = batchRequest(other,37);
    assert.equal((await review(store,req)).ok,false);
    assert.equal((await review(store,{...req,action:'view'})).batches,undefined);
  }
  const snapshot = await review(store,reviewRequest(project));
  assert.equal((await review(store,input)).status,409);
  input.previousId = snapshot.reviews[0].id;
  assert.equal((await review(store,input)).ok,true);
  store.completeMilestone(project.id,input.milestoneId);
  assert.equal((await review(store,input)).status,409);
  assert.deepEqual((await review(store,{...input,action:'view'})).batches,[]);
  store.updateCheckpoint(project.id,{status:'paused'});
  assert.equal((await review(store,{ ...input, milestoneId:project.milestones[1].id })).status,409);
});
