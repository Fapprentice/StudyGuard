import { selectArchiveStrength, explorationDraft, draftLaunchBody } from './ui-modules/simple-mode.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { Readable } from 'node:stream';
import { execFileSync } from 'node:child_process';
import { runInNewContext } from 'node:vm';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { computeGrowthLayers, inspectLocalOutputDelta } from './growth-evidence.mjs';
import { createGrowthEngine } from './growth.mjs';
import { createEvolutionEngine } from './evolution-engine.mjs';
import { createMemoryStore, MEMORY_CATEGORIES } from './memory-store.mjs';
import { createProjectStore } from './projects.mjs';
import { createCompanionEngine } from './companion-engine.mjs';
import { computeAutonomyMetrics } from './autonomy-metrics.mjs';
import { createProactiveEngine } from './proactive-engine.mjs';
import { exportBackupArchive, BACKUP_WHITELIST } from './backup-diagnostics.mjs';
import { handleSystemRoutes } from './routes-system.mjs';
import { handleGrowthRoutes } from './routes-growth.mjs';
import { readJsonBody } from './http-utils.mjs';
import { chatText, resolveT2, isLocalModelConfig, stripThinkingTags, createLocalLlmGate, buildRequest } from './pagebrain.mjs';
import { createStrengthFrontierStore } from './strength-frontier.mjs';
import { buildStrengthHypotheses, analyzeRealStrengths } from './ui-modules/strength-engine.mjs';

function makeMockRes() {
  const out = { status: 0, headers: {}, body: '' };
  return {
    out,
    writeHead(status, headers = {}) {
      out.status = status;
      out.headers = headers;
    },
    end(payload = '') {
      out.body = String(payload || '');
      return true;
    },
  };
}

function makeJsonReq(rawBody, { method = 'POST', url = '/' } = {}) {
  const stream = Readable.from([Buffer.from(String(rawBody), 'utf8')]);
  stream.method = method;
  stream.url = url;
  stream.headers = { 'content-type': 'application/json' };
  return stream;
}

test('4.2: four-layer real growth evaluation (input -> output -> mastery -> transfer) and delayed evolution rewards', () => {
  // Fail Fast on invalid inputs
  assert.throws(() => computeGrowthLayers(null), TypeError);
  assert.throws(() => computeGrowthLayers({ input: { validSec: -10 } }), RangeError);

  const inputOnly = computeGrowthLayers({ input: { validSec: 1800, durationMin: 30 }, output: {}, mastery: {}, transfer: {} });
  assert.equal(inputOnly.tier, 'input_only');
  assert.equal(inputOnly.layers.input, true);
  assert.equal(inputOnly.layers.output, false);

  const withOutput = computeGrowthLayers({
    input: { validSec: 1500, durationMin: 25 },
    output: { confirmed: true, fileChanged: true, note: '独立完成一个完整可运行的命令行工具模块' },
    mastery: {},
    transfer: {},
  });
  assert.equal(withOutput.tier, 'output');
  assert.ok(withOutput.score > inputOnly.score);

  const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-v42-growth-'));
  try {
    let nowMs = Date.parse('2026-12-12T10:00:00Z');
    const growth = createGrowthEngine({ dataDir: dir, nowFn: () => new Date(nowMs) });
    const q1 = growth.createQuest({ kind: 'main', title: '理解事件循环机制', estMin: 25, rewardMin: 15, rewardExp: 40 });
    const c1 = growth.completeQuest(q1.id, {
      evidenceType: 'artifact',
      note: '绘制了微任务与宏任务执行顺序图并写出 3 个验证用例',
      sessionValidSec: 1200,
    });
    assert.equal(c1.ok, true);
    assert.equal(c1.artifact.receipt.growthScore.tier, 'output');

    // T+1 (>= 18h) independent FSRS recall upgrades receipt to mastery
    nowMs += 24 * 3600_000;
    const recall = growth.completeRecall(c1.artifact.id, { remembered: true, rating: 4 });
    assert.equal(recall.ok, true);
    assert.equal(recall.artifact.receipt.mastery.nextDayRecallPassed, true);
    assert.equal(recall.artifact.receipt.growthScore.tier, 'mastery');

    // Link transfer to a second artifact -> upgrades source to transfer
    const q2 = growth.createQuest({ kind: 'main', title: '在新项目中排查异步竞态', estMin: 25, rewardMin: 15, rewardExp: 40 });
    const c2 = growth.completeQuest(q2.id, {
      evidenceType: 'artifact',
      note: '运用事件循环原理定位并修复了生产竞态缺陷',
      sessionValidSec: 900,
    });
    assert.throws(() => growth.linkArtifactTransfer(c1.artifact.id, c1.artifact.id), RangeError);
    const linked = growth.linkArtifactTransfer(c1.artifact.id, c2.artifact.id, '成功迁移到生产排障');
    assert.equal(linked.ok, true);
    assert.equal(linked.growthScore.tier, 'transfer');

    const summary = growth.getGrowthQualitySummary({ days: 30 });
    assert.equal(summary.total, 2);
    assert.equal(summary.counts.transfer, 1);
    assert.equal(summary.counts.output, 1);
    assert.equal(summary.realGrowthRatePct, 100);

    // Evolution engine delayed growth evaluation
    let studySec = 0;
    const evo = createEvolutionEngine({ dataDir: dir, GROWTH: growth, getStudySecAt: () => studySec });
    const startMs = new Date(2026, 0, 5, 12).getTime();
    const act = assign(evo, { vitalState: 'steady', hour: 10, nowMs: startMs });
    assert.ok(act.episodeId);
    studySec = 300;
    const tShort = startMs + 11 * 60_000;
    const s1 = evo.settlePendingEpisodes(tShort);
    assert.equal(s1.settled, 1);
    const delayed = evo.settleDelayedGrowthEvaluations({
      nowMs: tShort + 7 * 3600_000,
      hasRealGrowth: () => true,
    });
    assert.equal(delayed.evaluated, 1);
    assert.equal(delayed.rewarded, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('4.3: five-category memory store (provenance separation, forget, never-record blacklist) & verifiable strength hypotheses', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-v43-mem-'));
  try {
    assert.equal(MEMORY_CATEGORIES.length, 5);
    assert.throws(() => createMemoryStore({}), TypeError);
    const mem = createMemoryStore({ dataDir: dir });

    // Goal memories MUST be user_confirmed (AI cannot unilaterally declare user goals)
    assert.throws(() => mem.addMemory({ category: 'goal', provenance: 'ai_inferred', summary: '成为架构师' }), TypeError);

    const g = mem.addMemory({ category: 'goal', provenance: 'user_confirmed', summary: '半年内独立发布一款实用桌面工具' });
    assert.equal(g.ok, true);

    const p = mem.addMemory({ category: 'pattern', provenance: 'ai_inferred', summary: '先拆最小可运行版本后更容易进入心流' });
    assert.equal(p.ok, true);

    // Search distinguishes user_confirmed vs ai_inferred
    const hits = mem.searchMemories('最小可运行');
    assert.equal(hits.length, 1);
    assert.equal(hits[0].promptTag, '[系统观察假设]');

    // Confirming promotes provenance to user_confirmed
    const confirmed = mem.confirmMemory(p.item.id);
    assert.equal(confirmed.item.provenance, 'user_confirmed');
    assert.equal(mem.searchMemories('最小可运行')[0].promptTag, '[用户确认事实]');

    // Never-record topic blacklist blocks sensitive topics
    mem.setNeverRecordTopics(['私人财务']);
    const blocked = mem.addMemory({ category: 'episode', provenance: 'user_confirmed', summary: '整理了私人财务账单' });
    assert.equal(blocked.ok, false);
    assert.equal(blocked.blocked, true);

    // Forgotten memories disappear from list & search
    mem.forgetMemory(p.item.id);
    assert.equal(mem.searchMemories('最小可运行').length, 0);

    // Strength hypotheses: user rejection suppresses strength & exploration triggers every 4 rounds
    const hyp = buildStrengthHypotheses(
      { recentArtifacts: [{ id: 'a1', title: '搭建自动化脚本工具' }, { id: 'a2', title: '重构前端代码架构' }] },
      { counts: { create: 4 }, highlights: [{ strengthId: 'create', tag: '忘我投入' }] },
      { corrections: { create: { action: 'not_my_strength', note: '只是工作需要' } } },
    );
    assert.equal(hyp.hypotheses.create.status, 'rejected_by_user');
    assert.equal(hyp.shouldOfferExploration, true);
    assert.ok(hyp.exploreSuggestion);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('4.4: real-world project store with milestones, context checkpoint, portfolio export & backup reload', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-v44-proj-'));
  try {
    assert.ok(BACKUP_WHITELIST.includes('projects.json'));
    assert.ok(BACKUP_WHITELIST.includes('memory-store.json'));
    assert.throws(() => createProjectStore({}), TypeError);

    const projects = createProjectStore({ dataDir: dir });
    const mem = createMemoryStore({ dataDir: dir });
    const created = projects.createProject({
      title: 'StudyGuard 个人成长伙伴',
      strengthIds: ['create'],
      milestones: ['找到真实需求', '完成可运行原型', '交付第一位用户'],
      resumeTarget: 'D:\\d\\dist',
    });
    assert.equal(created.ok, true);
    const projId = created.project.id;

    projects.updateCheckpoint(projId, {
      lastProgress: '完成 4.2 真实成长评价模块',
      currentBlocker: '验证备份恢复重载',
      nextConcreteStep: '补充跨模块回归测试',
    });
    projects.recordProjectArtifact(projId, 'art_demo_1', { progressNote: '完成回归测试' });

    const exp = exportBackupArchive({ dataDir: dir, includeSecrets: false });
    // Advance milestone after backup
    projects.completeMilestone(projId, created.project.milestones[0].id);
    assert.equal(projects.getActiveResumeContext().milestoneProgress, '1/3');

    // Restore backup -> projects & memory_store reload cleanly to pre-milestone state
    const res = makeMockRes();
    await handleSystemRoutes(
      { method: 'POST', url: '/api/system/backup/restore', headers: {} },
      res,
      {
        url: '/api/system/backup/restore',
        port: 39100,
        cors: {},
        originOk: () => true,
        tokenOk: () => true,
        readBody: async () => ({ archive: exp.archive }),
        emitSystemPulse: () => {},
        PROJECTS: projects,
        MEMORY_STORE: mem,
        dataDir: dir,
      },
    );
    assert.equal(res.out.status, 200);
    assert.equal(projects.getActiveResumeContext().milestoneProgress, '0/3');

    const md = projects.exportProjectMarkdown(projId, { art_demo_1: { title: '端到端测试脚本', trustTier: 'mastery' } });
    assert.equal(md.ok, true);
    assert.match(md.markdown, /StudyGuard 个人成长伙伴/);
    assert.match(md.markdown, /端到端测试脚本/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('4.5: autonomy four-stage progression, hysteresis, unified silence gate (focus/rest-day/decline cooldown) & HTTP routes', async () => {
  // Fail Fast
  assert.throws(() => computeAutonomyMetrics({ totalSessions: -1 }), RangeError);
  assert.throws(() => computeAutonomyMetrics({ totalSessions: 2, selfInitiatedSessions: 5 }), RangeError);

  const starter = computeAutonomyMetrics({ totalSessions: 2, selfInitiatedSessions: 1, unforcedCompletions: 1 });
  assert.equal(starter.stage.id, 'starter');

  const advisor = computeAutonomyMetrics({
    totalSessions: 20,
    selfInitiatedSessions: 18,
    unforcedCompletions: 18,
    recentOutputCount: 10,
    priorOutputCount: 10,
  });
  assert.equal(advisor.stage.id, 'advisor');
  assert.equal(advisor.stage.defaultSilent, true);

  // Hysteresis prevents sudden drop from advisor when output remains stable
  const stableAdvisor = computeAutonomyMetrics({
    totalSessions: 16,
    selfInitiatedSessions: 12,
    unforcedCompletions: 12,
    recentOutputCount: 9,
    priorOutputCount: 10,
    prevStageId: 'advisor',
  });
  assert.equal(stableAdvisor.stage.id, 'advisor');

  const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-v45-quiet-'));
  try {
    const nowMs = Date.parse('2026-12-12T14:00:00Z');
    const proactive = createProactiveEngine({ dataDir: dir, nowFn: () => new Date(nowMs) });
    const growth = createGrowthEngine({ dataDir: dir, nowFn: () => new Date(nowMs) });

    // Hard silence during active deep focus session
    assert.equal(
      proactive.arbitrateIntervention({ kind: 'nudge' }, { nowMs, activeSession: { questId: 'q1' } }).decision,
      'silent',
    );
    // Advisor stage defaults non-high nudges to defer
    assert.equal(
      proactive.arbitrateIntervention({ kind: 'nudge' }, { nowMs, autonomyStage: advisor.stage }).decision,
      'defer',
    );
    // Consecutive 2 declines trigger 2-hour silence cooldown
    proactive.recordInterventionDecline(nowMs);
    proactive.recordInterventionDecline(nowMs + 1000);
    assert.equal(
      proactive.arbitrateIntervention({ kind: 'nudge' }, { nowMs: nowMs + 60_000 }).reason,
      'consecutive_decline_cooldown',
    );
    // Rest day respected via /api/proactive/rest-day route
    const restRes = makeMockRes();
    await handleGrowthRoutes(
      makeJsonReq(JSON.stringify({ enabled: true }), { method: 'POST', url: '/api/proactive/rest-day' }),
      restRes,
      {
        url: '/api/proactive/rest-day',
        port: 39100,
        cors: {},
        originOk: () => true,
        isExtOrigin: () => false,
        readBody: readJsonBody,
        GROWTH: growth,
        PROACTIVE: proactive,
      },
    );
    assert.equal(restRes.out.status, 200);
    const todayIso = JSON.parse(restRes.out.body).restDayDate;
    assert.equal(
      proactive.arbitrateIntervention({ kind: 'nudge' }, { nowMs: Date.parse(`${todayIso}T12:00:00Z`) }).reason,
      'rest_day_respected',
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('4.5+: local git diff output semantics, 1-click friction tags (syncing project blocker), and real-world feedback promoting artifact to transfer', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-v45-semantics-'));
  try {
    // 1) Local git diff --shortstat semantics on a real temp git repo (and rejecting remote/UNC paths)
    assert.equal(inspectLocalOutputDelta('https://example.com/repo'), null);
    assert.equal(inspectLocalOutputDelta('\\\\server\\share\\repo'), null);

    execFileSync('git', ['init'], { cwd: dir, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.email', 'test@studyguard.local'], { cwd: dir, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: dir, stdio: 'ignore' });
    writeFileSync(path.join(dir, 'app.js'), 'const x = 1;\n', 'utf8');
    execFileSync('git', ['add', 'app.js'], { cwd: dir, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'init'], { cwd: dir, stdio: 'ignore' });
    writeFileSync(path.join(dir, 'app.js'), 'const x = 1;\nconst y = 2;\nconst z = x + y;\n', 'utf8');

    const delta = inspectLocalOutputDelta(dir);
    assert.equal(delta.isGitRepo, true);
    assert.equal(delta.changedFilesCount, 1);
    assert.equal(delta.insertions, 2);
    assert.match(delta.summary, /1 个文件/);

    // 2) Friction tag Fail Fast + syncing 'stuck' to active project blocker
    const growth = createGrowthEngine({ dataDir: dir });
    const projects = createProjectStore({ dataDir: dir });
    const createdProj = projects.createProject({ title: '本地语义工具', milestones: ['原型开发'] });

    assert.throws(() => growth.recordFrictionTag({ tag: 'invalid_tag' }), TypeError);
    const stuckRes = makeMockRes();
    await handleGrowthRoutes(
      makeJsonReq(JSON.stringify({ tag: 'stuck', projectId: createdProj.project.id, note: '异步流边界解码卡住了' }), { method: 'POST', url: '/api/growth/friction-tag' }),
      stuckRes,
      {
        url: '/api/growth/friction-tag',
        port: 39100,
        cors: {},
        originOk: () => true,
        isExtOrigin: () => false,
        readBody: readJsonBody,
        GROWTH: growth,
        PROJECTS: projects,
      },
    );
    assert.equal(stuckRes.out.status, 200);
    assert.equal(projects.getActiveResumeContext().currentBlocker, '异步流边界解码卡住了');

    // 3) Real-world feedback Fail Fast + promotes artifact directly to Tier 4 'transfer'
    const q = growth.createQuest({ kind: 'main', title: '发布自动化脚本给团队用', estMin: 25, rewardMin: 15, rewardExp: 40 });
    const done = growth.completeQuest(q.id, {
      evidenceType: 'artifact',
      note: '完成了自动化脚本并在本地通过测试',
      sessionValidSec: 1200,
    });
    assert.equal(done.artifact.receipt.growthScore.tier, 'output');
    assert.throws(() => growth.recordRealWorldFeedback(done.artifact.id, { outcome: 'bad_outcome' }), TypeError);

    const rwRes = makeMockRes();
    await handleGrowthRoutes(
      makeJsonReq(JSON.stringify({ artifactId: done.artifact.id, outcome: 'used_by_others', note: '同事已经用起来了' }), { method: 'POST', url: '/api/growth/artifacts/feedback' }),
      rwRes,
      {
        url: '/api/growth/artifacts/feedback',
        port: 39100,
        cors: {},
        originOk: () => true,
        isExtOrigin: () => false,
        readBody: readJsonBody,
        GROWTH: growth,
      },
    );
    assert.equal(rwRes.out.status, 200);
    const rwBody = JSON.parse(rwRes.out.body);
    assert.equal(rwBody.ok, true);
    assert.equal(rwBody.growthScore.tier, 'transfer');
    assert.equal(rwBody.artifact.realWorldFeedback.label, '有人在用');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('companion evidence gate: explore without labels; deepen only with matching verified output', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-brief-gate-'));
  try {
    const growth = createGrowthEngine({ dataDir: dir });
    const companion = createCompanionEngine({
      dataDir: dir, GROWTH: growth, MEMORY_STORE: createMemoryStore({ dataDir: dir }),
      PROJECTS: createProjectStore({ dataDir: dir }),
    });
    const cold = companion.buildCompanionBrief();
    assert.deepEqual(cold.directionExperiments.map((e) => e.kind), ['explore']);
    assert.equal(cold.fiveQuestions.enjoyMost.confidence, 0);
    assert.doesNotMatch(cold.opening, /投入信号/);
    assert.equal(cold.nextBestStep.title, cold.directionExperiments[0].firstStep);
    const firstId = cold.directionExperiments[0].strengthId;
    for (const action of ['downgrade', 'not_my_strength']) {
      const revised = companion.buildCompanionBrief({ corrections: { [firstId]: { action } } });
      assert.equal(revised.directionExperiments.length, 1);
      assert.notEqual(revised.directionExperiments[0].strengthId, firstId);
    }

    const strengthProfile = { counts: { create: 5 } };
    const brief = (corrections = {}) => companion.buildCompanionBrief({ strengthProfile, corrections });
    assert.deepEqual(brief().directionExperiments.map((e) => e.kind), ['explore']);
    const dash = growth.getDashboard({});
    const art = { id: 'a1', title: '自动化脚本工具', status: 'verified', receipt: { growthScore: { tier: 'process' } } };
    growth.getDashboard = () => ({ ...dash, recentArtifacts: [art] });
    assert.equal(brief().directionExperiments.some((e) => e.kind === 'deepen'), false);
    art.receipt.growthScore.tier = 'output';
    art.status = 'pending';
    assert.equal(brief().directionExperiments.some((e) => e.kind === 'deepen'), false);
    art.status = 'verified';
    assert.equal(brief().directionExperiments.some(e=>e.kind==='deepen'),false);
    art.receipt.output = { confirmed:true };
    assert.equal(brief().directionExperiments.some(e=>e.kind==='deepen'),false);
    strengthProfile.highlights = [{strengthId:'create',tag:'\u5fd8\u6211\u6295\u5165'}];
    const ready = brief();
    assert.equal(ready.directionExperiments[0].kind, 'deepen');
    assert.equal(ready.directionExperiments[0].strengthId, 'create');
    assert.equal(new Set(ready.directionExperiments.map((e) => e.strengthId)).size, ready.directionExperiments.length);
    for (const action of ['downgrade', 'not_my_strength']) {
      assert.equal(brief({ create: { action } }).directionExperiments.some((e) => e.strengthId === 'create'), false);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('exploration draft: synthetic dashboard -> renderer -> explicit guarded project and one task', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(),'sg-draft-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const growth = createGrowthEngine({dataDir:dir});
  const projects = createProjectStore({dataDir:dir});
  const companion = createCompanionEngine({dataDir:dir,GROWTH:growth,PROJECTS:projects,
    MEMORY_STORE:createMemoryStore({dataDir:dir})});
  const dash = growth.getDashboard({});
  const profile = {highlights:[{strengthId:'create',tag:'\u5fd8\u6211\u6295\u5165'}]};
  const projectState = projects.listProjects();
  const pack = buildStrengthHypotheses(dash,profile);
  const draft = explorationDraft(pack,dash,projectState,'create');
  assert.equal(draft?.strengthId,'create');
  assert.equal(projects.getActiveResumeContext(),null);
  assert.equal(growth.loadQuests().activeSession,null);
  const body = draftLaunchBody(draft);
  const url='/api/companion/experiment/launch';
  let quiet = false, paused = false, focused = false, mobile = false, workMode = 'unknown', dayOff = false;
  const guard = readFileSync(new URL('./guard.mjs',import.meta.url),'utf8');
  const allow = runInNewContext(guard.slice(guard.indexOf('function allowDirectionDraft('),
    guard.indexOf('function decisionContext(')) + '\nallowDirectionDraft',{
    STATE_DB:null, readAttentionPolicy:()=>({workMode}),decisionContext:()=>({quiet,paused,focused}),
    activeMobileFocus:()=>mobile,todayStr:()=> 'test',PROACTIVE:{getQuietStats:()=>({restDayDate:dayOff?'test':''})},
  });
  const send = async (data, origin='http://127.0.0.1:39100') => {
    const req=makeJsonReq(JSON.stringify(data),{url});
    Object.assign(req.headers,{host:'127.0.0.1:39100',origin});
    const res=makeMockRes();
    await handleGrowthRoutes(req,res,{url,port:39100,cors:{},originOk:()=>true,
      readBody:readJsonBody,allowDirectionDraft:allow,COMPANION:companion,GROWTH:growth,PROJECTS:projects});
    return {status:res.out.status,...JSON.parse(res.out.body)};
  };
  assert.equal((await send(body,'https://invalid')).status,403);
  quiet=true;
  assert.equal((await send(body)).status,409);
  quiet=false;
  paused=true; assert.equal((await send(body)).status,409); paused=false;
  focused=true; assert.equal((await send(body)).status,409); focused=false;
  mobile=true; assert.equal((await send(body)).status,409); mobile=false;
  dayOff=true; assert.equal((await send(body)).status,409); dayOff=false;
  workMode='working'; assert.equal((await send(body)).status,409); workMode='unknown';
  for(const patch of [{confirmed:false},{draft:false},{resumeTarget:'private'},{strengthId:'unknown'}]){
    assert.equal((await send({...body,...patch})).status,400);
  }
  const qFile=path.join(dir,'quests.json');
  const snapshot=growth.loadQuests();
  writeFileSync(qFile,'{');
  assert.equal((await send(body)).status,503);
  assert.throws(()=>growth.loadQuests(),SyntaxError);
  assert.equal(readFileSync(qFile,'utf8'),'{');
  for(const patch of [{activeSession:{sessionId:'test'}},{main:[{status:'active',id:'new'}]}]){
    writeFileSync(qFile,JSON.stringify({...snapshot,...patch}));
    assert.equal((await send(body)).status,409);
  }
  writeFileSync(qFile,JSON.stringify(snapshot));
  assert.equal(projects.listProjects().projects.length,0);
  const create = growth.createQuest;
  growth.createQuest = () => { throw Error('synthetic write failure'); };
  assert.equal((await send(body)).error,'partial');
  assert.equal(projects.listProjects().projects.length,1);
  const savedProject = projects.listProjects().projects[0];
  assert.equal(savedProject.directionId,'direction-experiment-v1');
  assert.equal((await send(body)).status,409);
  assert.equal(growth.loadQuests().main.some(q=>q.projectId===savedProject.id),false);
  growth.createQuest = create;
  const resumeUrl='/api/projects/resume-task';
  const resume = async () => {
    const req=makeJsonReq(JSON.stringify({...projects.getActiveResumeContext(),estMin:25}),{url:resumeUrl});
    const res=makeMockRes();
    await handleGrowthRoutes(req,res,{url:resumeUrl,port:39100,cors:{},originOk:()=>true,
      readBody:readJsonBody,GROWTH:growth,PROJECTS:projects});
    return JSON.parse(res.out.body).item;
  };
  const restored = await resume();
  assert.equal((await resume()).id,restored.id);
  assert.equal(restored.projectId,savedProject.id);
  assert.equal(growth.loadQuests().activeSession,null);

  // Independent fresh fixture for the crash after quest rename.
  const nextDir = mkdtempSync(path.join(os.tmpdir(),'sg-post-rename-'));
  t.after(()=>rmSync(nextDir,{recursive:true,force:true}));
  const nextGrowth = createGrowthEngine({dataDir:nextDir});
  nextGrowth.getDashboard({});
  const nextProjects = createProjectStore({dataDir:nextDir});
  const nextCompanion = createCompanionEngine({dataDir:nextDir,GROWTH:nextGrowth,PROJECTS:nextProjects,
    MEMORY_STORE:createMemoryStore({dataDir:nextDir})});
  const original = nextGrowth.createQuest;
  nextGrowth.createQuest = input => { original(input); throw Error('synthetic post-write interruption'); };
  const nextSend = async () => {
    const req=makeJsonReq(JSON.stringify(body),{url});
    Object.assign(req.headers,{host:'127.0.0.1:39100',origin:'http://127.0.0.1:39100'});
    const res=makeMockRes();
    await handleGrowthRoutes(req,res,{url,port:39100,cors:{},originOk:()=>true,
      readBody:readJsonBody,allowDirectionDraft:()=>true,COMPANION:nextCompanion,GROWTH:nextGrowth,PROJECTS:nextProjects});
    return {status:res.out.status,...JSON.parse(res.out.body)};
  };
  const [first,retry]=await Promise.all([nextSend(),nextSend()]);
  assert.equal(first.status,200);
  assert.equal(retry.status,409);
  assert.equal(projects.listProjects().projects.length,1);
  assert.equal(first.quest.projectId,first.project.id);
  assert.equal(first.quest.title,draft.firstStep);
  assert.equal(first.quest.estMin,25);
  assert.equal(nextGrowth.loadQuests().main.filter(q=>q.projectId===first.project.id).length,1);
  assert.equal(growth.loadQuests().activeSession,null);

  const mirrorDir=mkdtempSync(path.join(os.tmpdir(),'sg-project-mirror-'));
  t.after(()=>rmSync(mirrorDir,{recursive:true,force:true}));
  const mirror=createProjectStore({dataDir:mirrorDir,stateDb:{setJson(){throw Error('synthetic mirror failure');}}});
  const partial=mirror.createProject({title:'Synthetic',directionId:'direction-experiment-v1',milestones:['first']});
  assert.deepEqual(partial,{ok:false,error:'partial'});
  assert.equal(mirror.listProjects().projects.length,1);
  assert.deepEqual(mirror.listProjects(),createProjectStore({dataDir:mirrorDir}).listProjects());
});

test('5.0: companion engine synthesizes memory + 4-layer growth + friction + projects into partner brief, auto-distills capability memory & launches direction experiments', async () => {
  assert.throws(() => createCompanionEngine({}), TypeError);
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-v50-companion-'));
  try {
    const growth = createGrowthEngine({ dataDir: dir });
    const memory = createMemoryStore({ dataDir: dir });
    const projects = createProjectStore({ dataDir: dir });
    const companion = createCompanionEngine({ dataDir: dir, GROWTH: growth, MEMORY_STORE: memory, PROJECTS: projects });

    // Persist strength profile on backend and verify reload
    const sp = companion.saveStrengthProfile({
      primaryId: 'create',
      counts: { create: 5 },
      highlights: [{ strengthId: 'create', title: '搭建自动化构建脚手架工具', tag: '忘我投入' }],
    });
    assert.equal(sp.ok, true);
    assert.equal(companion.reload().counts.create, 5);

    // 3-question direction discovery saves confirmed goal/preference memories & proposes experiment
    assert.throws(() => companion.runDirectionDiscovery({}), TypeError);
    const disc = companion.runDirectionDiscovery({
      enjoy: '写自动化脚本和搭建效率工具',
      avoid: '机械抄写背诵',
      dream: '独立发布一个有真实用户的个人效率软件',
    });
    assert.equal(disc.ok, true);
    assert.equal(disc.matchedStrength.id, 'create');
    assert.equal(disc.savedMemories.length, 3);
    assert.equal(disc.experiments.length, 1);

    // Seed confirmed goal + breakthrough pattern memory + real-world validated artifact
    memory.addMemory({ category: 'goal', provenance: 'user_confirmed', summary: '成为能够独立交付产品的开发者' });
    memory.addMemory({ category: 'pattern', provenance: 'user_confirmed', summary: '遇到卡点时先拆成最小可运行版本就能很快进入状态' });

    const q = growth.createQuest({ kind: 'main', title: '搭建自动化构建脚手架工具', estMin: 25, rewardMin: 15, rewardExp: 40 });
    const done = growth.completeQuest(q.id, { evidenceType: 'artifact', note: '完成脚手架并跑通端到端测试', sessionValidSec: 1200 });
    growth.recordRealWorldFeedback(done.artifact.id, { outcome: 'used_by_others', note: '团队日常使用中' });

    // 1) syncEvidenceToMemory auto-distills real-world validated artifact into capability memory (idempotent!)
    const synced1 = companion.syncEvidenceToMemory();
    assert.equal(synced1.addedCount, 1);
    assert.equal(synced1.added[0].category, 'capability');
    assert.equal(synced1.added[0].provenance, 'evidence_verified');
    assert.equal(companion.syncEvidenceToMemory().addedCount, 0);

    // 2) GET /api/companion/brief returns 5.0 brief with 5 questions, memory recall, and direction experiments
    const briefRes = makeMockRes();
    await handleGrowthRoutes(
      { method: 'GET', url: '/api/companion/brief' },
      briefRes,
      {
        url: '/api/companion/brief',
        port: 39100,
        cors: {},
        originOk: () => true,
        isExtOrigin: () => false,
        readBody: readJsonBody,
        GROWTH: growth,
        COMPANION: companion,
      },
    );
    assert.equal(briefRes.out.status, 200);
    const brief = JSON.parse(briefRes.out.body);
    assert.equal(brief.ok, true);
    assert.equal(brief.version, '5.0');
    assert.ok(brief.fiveQuestions.enjoyMost.statement);
    assert.ok(brief.weeklyReview && brief.weeklyReview.realFeedbackWins >= 1);
    assert.equal(brief.directionExperiments[0].kind, 'deepen');
    assert.equal(brief.directionExperiments[0].strengthId, 'create');

    // 3) POST /api/companion/experiment/launch atomically creates a 3-milestone project + first focus quest
    const exp = brief.directionExperiments[0];
    const launchRes = makeMockRes();
    await handleGrowthRoutes(
      makeJsonReq(JSON.stringify({ title: exp.title, strengthId: exp.strengthId, firstStep: exp.firstStep }), { method: 'POST', url: '/api/companion/experiment/launch' }),
      launchRes,
      {
        url: '/api/companion/experiment/launch',
        port: 39100,
        cors: {},
        originOk: () => true,
        isExtOrigin: () => false,
        readBody: readJsonBody,
        GROWTH: growth,
        COMPANION: companion,
      },
    );
    assert.equal(launchRes.out.status, 200);
    const launched = JSON.parse(launchRes.out.body);
    assert.equal(launched.ok, true);
    assert.equal(launched.project.milestones.length, 3);
    assert.ok(launched.quest && launched.quest.id);
    assert.equal(launched.quest.projectId, launched.project.id);
    assert.equal(launched.quest.milestoneId, launched.project.milestones[0].id);
    const resumeRes = makeMockRes();
    const url = '/api/projects/resume-task';
    await handleGrowthRoutes(
      makeJsonReq(JSON.stringify(projects.getActiveResumeContext()), { method: 'POST', url }),
      resumeRes,
      { url, port: 39100, cors: {}, originOk: () => true, isExtOrigin: () => false,
        readBody: readJsonBody, GROWTH: growth, PROJECTS: projects },
    );
    assert.equal(resumeRes.out.status, 200);
    assert.equal(JSON.parse(resumeRes.out.body).item.id, launched.quest.id);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('5.0 AI companion chat: real local chatText receives memory+project context, cloud model requires consent (403), offline fallback & history reload', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-v50-ai-chat-'));
  let capturedMessages = null;
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const body = JSON.parse(raw);
      capturedMessages = body.messages || [];
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        choices: [{ message: { content: '我看到你最近卡在异步流解码，先用 15 分钟把 Buffer 拼接跑通。' } }],
      }));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();

  try {
    assert.ok(BACKUP_WHITELIST.includes('companion-chat.json'));
    const growth = createGrowthEngine({ dataDir: dir });
    const memory = createMemoryStore({ dataDir: dir });
    const projects = createProjectStore({ dataDir: dir });
    memory.addMemory({ category: 'goal', provenance: 'user_confirmed', summary: '做出真正帮自己成长的本地 AI 伙伴' });
    const proj = projects.createProject({ title: 'StudyGuard 5.0', milestones: ['接入伙伴对话'] });
    projects.updateCheckpoint(proj.project.id, { currentBlocker: '异步流解码边界' });

    let activeCfg = resolveT2({ t2: { provider: 'ollama', baseUrl: 'https://remote-ollama.example.com', model: 'qwen3:8b' } });
    let offlineMode = false;
    const companion = createCompanionEngine({
      dataDir: dir,
      GROWTH: growth,
      MEMORY_STORE: memory,
      PROJECTS: projects,
      aiCall: async (messages, { cloudConsent = false } = {}) => {
        if (offlineMode) return null;
        const isLocal = isLocalModelConfig(activeCfg);
        if (!isLocal && !cloudConsent) {
          const err = new Error('cloud consent required');
          err.code = 'CLOUD_CONSENT_REQUIRED';
          throw err;
        }
        const out = await chatText(activeCfg, messages, { maxTokens: 300, timeoutMs: 5000 });
        return { text: out.text, model: out.model, local: isLocal };
      },
    });

    const callChat = async (payload) => {
      const res = makeMockRes();
      await handleGrowthRoutes(
        makeJsonReq(JSON.stringify(payload), { method: 'POST', url: '/api/companion/chat' }),
        res,
        {
          url: '/api/companion/chat',
          port: 39100,
          cors: {},
          originOk: () => true,
          isExtOrigin: () => false,
          readBody: readJsonBody,
          GROWTH: growth,
          COMPANION: companion,
        },
      );
      return { status: res.out.status, body: JSON.parse(res.out.body) };
    };

    // 1) Empty message -> 400
    assert.equal((await callChat({ message: '   ' })).status, 400);
    // 2) Remote model without cloudConsent -> 403 CLOUD_CONSENT_REQUIRED
    const blocked = await callChat({ message: '帮我看看卡点' });
    assert.equal(blocked.status, 403);
    assert.equal(blocked.body.code, 'CLOUD_CONSENT_REQUIRED');

    // 3) Local mock model -> 200, receives confirmed memory & project blocker, persists history
    activeCfg = resolveT2({ t2: { provider: 'custom', protocol: 'openai', baseUrl: `http://127.0.0.1:${port}/v1`, model: 'mock-local' } });
    const ok = await callChat({ message: '我最近为什么卡住了？' });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.source, 'local_ai');
    assert.match(ok.body.reply, /Buffer/);
    const allSentContent = capturedMessages.map((m) => String(m.content || '')).join('\n');
    assert.match(allSentContent, /做出真正帮自己成长的本地 AI 伙伴/);
    assert.match(allSentContent, /异步流解码边界/);
    assert.equal(companion.reload() && companion.getChatHistory().length, 2);

    // 4) Offline fallback when no model configured returns grounded offline_partner reply
    offlineMode = true;
    const off = await callChat({ message: '接下来做什么？' });
    assert.equal(off.status, 200);
    assert.equal(off.body.source, 'offline_partner');
    assert.match(off.body.reply, /异步流解码边界/);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Local LLM hardening: stripThinkingTags, single-slot priority gate, and <think>-wrapped JSON parsing', async () => {
  // 1) stripThinkingTags strips complete & truncated <think> blocks while preserving normal text
  assert.equal(stripThinkingTags('普通回复，保留原样'), '普通回复，保留原样');
  assert.equal(stripThinkingTags('<think>先分析一下...\n再推导</think>\n{"ok":true}'), '{"ok":true}');
  assert.equal(stripThinkingTags('正文前<think>未闭合的截断思考...'), '正文前');

  // 2) createLocalLlmGate Fail Fast validation & single-slot priority scheduling
  assert.throws(() => createLocalLlmGate({ maxBackgroundQueued: -1 }), TypeError);
  const gate = createLocalLlmGate({ maxBackgroundQueued: 1 });
  assert.throws(() => gate.run('not-a-fn'), TypeError);
  assert.throws(() => gate.run(() => 1, { priority: 'urgent' }), TypeError);

  const order = [];
  let running = 0;
  let maxRunning = 0;
  let releaseFirst;
  let markFirstStarted;
  const firstStarted = new Promise((resolve) => { markFirstStarted = resolve; });
  const p1 = gate.run(async () => {
    running += 1;
    maxRunning = Math.max(maxRunning, running);
    order.push('bg-1-start');
    markFirstStarted();
    await new Promise((r) => { releaseFirst = r; });
    order.push('bg-1-end');
    running -= 1;
    return 'bg-1';
  }, { priority: 'background' });
  await firstStarted;

  // Queue one background, then one interactive (must jump ahead), then a 2nd background (must fail fast with LOCAL_LLM_BUSY)
  const pBg2 = gate.run(async () => {
    running += 1;
    maxRunning = Math.max(maxRunning, running);
    order.push('bg-2');
    running -= 1;
    return 'bg-2';
  }, { priority: 'background' });

  const pInt = gate.run(async () => {
    running += 1;
    maxRunning = Math.max(maxRunning, running);
    order.push('interactive-1');
    running -= 1;
    return 'interactive-1';
  }, { priority: 'interactive' });

  await assert.rejects(
    () => gate.run(async () => 'bg-3', { priority: 'background' }),
    (err) => err && err.code === 'LOCAL_LLM_BUSY',
  );

  releaseFirst();
  const [r1, rInt, rBg2] = await Promise.all([p1, pInt, pBg2]);
  assert.equal(r1, 'bg-1');
  assert.equal(rInt, 'interactive-1');
  assert.equal(rBg2, 'bg-2');
  assert.equal(maxRunning, 1);
  assert.deepEqual(order, ['bg-1-start', 'bg-1-end', 'interactive-1', 'bg-2']);

  // 3) Real HTTP mock returning <think>...</think> + JSON through chatText -> strength-frontier
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-think-test-'));
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      choices: [{
        message: {
          content: '<think>分析用户近期工程实践和2026前沿趋势...</think>\n```json\n{"create":{"direction":"本地智能体工程化","why":"端侧大模型推理提速让个人工具自动化落地更快","stretchPrompt":"把今天卡住的一步做成自动化脚手架"}}\n```',
        },
      }],
    }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    const mcfg = resolveT2({ t2: { provider: 'custom', protocol: 'openai', baseUrl: `http://127.0.0.1:${port}/v1`, model: 'qwen4-mock' } });
    const frontier = createStrengthFrontierStore({
      dataDir: dir,
      aiCall: async (prompt) => {
        const out = await chatText(mcfg, [{ role: 'user', content: prompt }], { maxTokens: 400, timeoutMs: 5000, priority: 'interactive' });
        return out.text;
      },
    });
    const refreshed = await frontier.refresh({ force: true });
    assert.equal(refreshed.ok, true);
    assert.equal(refreshed.reason, 'ai-refreshed');
    assert.equal(refreshed.state.directions.create.direction, '本地智能体工程化');
  } finally {
    await new Promise((resolve) => server.close(resolve));
    rmSync(dir, { recursive: true, force: true });
  }

  // 4) Vertex AI Express Mode preset & Gemini request building
  const vertexCfg = resolveT2({
    t2: {
      provider: 'vertex',
      model: 'gemini-3.5-flash',
      apiKey: 'AQ.test-key',
      proxyUrl: 'http://127.0.0.1:7890',
    },
  });
  assert.equal(vertexCfg.protocol, 'gemini');
  assert.equal(vertexCfg.local, false);
  assert.equal(vertexCfg.proxyUrl, 'http://127.0.0.1:7890');
  const vertexReq = buildRequest(vertexCfg, vertexCfg.baseUrl, 'hello', 128);
  assert.equal(vertexReq.url, 'https://aiplatform.googleapis.com/v1/publishers/google/models/gemini-3.5-flash:generateContent');
  assert.equal(vertexReq.headers['x-goog-api-key'], 'AQ.test-key');
  assert.equal(vertexReq.body.contents[0].role, 'user');

  const geminiCfg = resolveT2({
    t2: { provider: 'gemini', model: 'gemini-3.5-flash', apiKey: 'AIza-test' },
  });
  const geminiReq = buildRequest(geminiCfg, geminiCfg.baseUrl, 'hello', 128);
  assert.equal(geminiReq.url, 'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash:generateContent');
  assert.equal(geminiReq.body.contents[0].role, 'user');
});

test('4.5.1 cross-module closure: quiet gatePulse, passive-only growth=0%, delayed reward bounds, project archive/export, autonomy metrics, strength rejection & Fail Fast', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-v451-'));
  try {
    let nowMs = Date.parse('2026-12-12T10:00:00+08:00');
    const nowFn = () => new Date(nowMs);
    const localDay = `${nowFn().getFullYear()}-${String(nowFn().getMonth() + 1).padStart(2, '0')}-${String(nowFn().getDate()).padStart(2, '0')}`;

    const proactive = createProactiveEngine({ dataDir: dir, nowFn });
    const growth = createGrowthEngine({ dataDir: dir, nowFn });
    const projects = createProjectStore({ dataDir: dir, nowFn });
    const memory = createMemoryStore({ dataDir: dir, nowFn });
    let studySec = 0;
    const evolution = createEvolutionEngine({ dataDir: dir, GROWTH: growth, getStudySecAt: () => studySec });

    // P1-1: Rest day & deep focus & consecutive declines actually block gatePulse()
    proactive.setRestDay(localDay);
    const blockedRest = proactive.gatePulse('nudge', '该学习啦', { priority: 'normal' }, { nowMs });
    assert.equal(blockedRest.delivered, false);
    assert.equal(blockedRest.silent, true);
    assert.equal(blockedRest.reason, 'rest_day_respected');
    // User-initiated confirmation still delivers on rest day
    const okConfirm = proactive.gatePulse('session_settled', '本轮已结算', {}, { nowMs });
    assert.equal(okConfirm.delivered, true);
    proactive.setRestDay('');

    const blockedFocus = proactive.gatePulse('nudge', '提醒', {}, { nowMs, activeSession: { questId: 'q1' } });
    assert.equal(blockedFocus.delivered, false);
    assert.equal(blockedFocus.silent, true);

    proactive.recordInteractionFeedback({ kind: 'nudge', action: 'dismissed', nowMs });
    proactive.recordInteractionFeedback({ kind: 'nudge', action: 'snoozed', nowMs: nowMs + 1000 });
    const blockedCool = proactive.gatePulse('nudge', '再提醒', {}, { nowMs: nowMs + 5000 });
    assert.equal(blockedCool.delivered, false);
    assert.equal(blockedCool.silent, true);
    assert.equal(blockedCool.reason, 'consecutive_decline_cooldown');

    // P1-2: Pure passive 25-min auto_deep is input_only (realGrowthRatePct === 0)
    const passive = growth.settleAmbientBlock({ currentValidSec: 1500, blockMin: 25, remainMin: 60 });
    assert.equal(passive.ok, true);
    assert.equal(passive.settled, true);
    const summaryPassive = growth.getGrowthQualitySummary({ days: 30 });
    assert.equal(summaryPassive.counts.input_only, 1);
    assert.equal(summaryPassive.counts.output, 0);
    assert.equal(summaryPassive.realGrowthRatePct, 0);

    // P1-5: Delayed reward bounds (24h out-of-window gets 0; 1 artifact in-window credits at most 1 episode)
    const tBase1 = new Date(2026, 0, 5, 12).getTime();
    assign(evolution, { vitalState: 'steady', hour: 10, nowMs: tBase1 });
    studySec = 300;
    evolution.settlePendingEpisodes(tBase1 + 11 * 60_000);
    assign(evolution, { vitalState: 'peak', hour: 15, nowMs: tBase1 + 14 * 60_000 });
    studySec = 600;
    const tShort1 = tBase1 + 25 * 60_000;
    evolution.settlePendingEpisodes(tShort1);
    // Create a verified output artifact 24h later (outside 6h window)
    const qLate = growth.createQuest({ kind: 'main', title: '24小时后的产出', estMin: 25 });
    nowMs = tShort1 + 24 * 3600_000;
    growth.completeQuest(qLate.id, { evidenceType: 'artifact', note: '完成了模块重构并通过单测验证', sessionValidSec: 1200 });
    const delayedOutOfWindow = evolution.settleDelayedGrowthEvaluations({ nowMs });
    assert.equal(delayedOutOfWindow.evaluated, 2);
    assert.equal(delayedOutOfWindow.rewarded, 0);

    // Now test 2 episodes + 1 artifact within 6h window -> rewarded === 1 (not 2!)
    const tBase2 = new Date(2026, 0, 7, 12).getTime();
    studySec = 2000;
    assign(evolution, { vitalState: 'steady', hour: 10, nowMs: tBase2 });
    studySec = 2300;
    evolution.settlePendingEpisodes(tBase2 + 11 * 60_000);
    assign(evolution, { vitalState: 'peak', hour: 15, nowMs: tBase2 + 14 * 60_000 });
    studySec = 2600;
    const tShort2 = tBase2 + 25 * 60_000;
    evolution.settlePendingEpisodes(tShort2);
    const qInWin = growth.createQuest({ kind: 'main', title: '窗口内唯一产出', estMin: 25 });
    nowMs = tShort2 + 2 * 3600_000;
    growth.completeQuest(qInWin.id, { evidenceType: 'artifact', note: '实现了核心接口并验证通过', sessionValidSec: 1200 });
    const delayedInWindow = evolution.settleDelayedGrowthEvaluations({ nowMs: tShort2 + 7 * 3600_000 });
    assert.equal(delayedInWindow.evaluated, 2);
    assert.equal(delayedInWindow.rewarded, 1);

    // P2-2: Duplicate completeMilestone is idempotent and leaves strictly 1 active milestone
    const projRes = projects.createProject({ title: '个人工具原型', milestones: ['原型', '验证', '交付'] });
    const pid = projRes.project.id;
    const m0 = projRes.project.milestones[0].id;
    const c1 = projects.completeMilestone(pid, m0);
    const c2 = projects.completeMilestone(pid, m0);
    assert.equal(c1.alreadyDone, false);
    assert.equal(c2.alreadyDone, true);
    assert.equal(c2.project.milestones.filter((m) => m.status === 'active').length, 1);
    assert.equal(c2.project.milestones[1].status, 'active');
    assert.equal(c2.project.milestones[2].status, 'pending');

    // P1-3, P2-3, P1-4 via real handleGrowthRoutes
    const invokeRoute = async (method, url, payload = null) => {
      const req = Readable.from(payload ? [Buffer.from(JSON.stringify(payload), 'utf8')] : []);
      req.method = method;
      req.url = url;
      req.headers = { 'content-type': 'application/json' };
      const res = makeMockRes();
      await handleGrowthRoutes(req, res, {
        url: req.url.split('?')[0],
        port: 39100,
        cors: {},
        originOk: () => true,
        isExtOrigin: () => false,
        readBody: readJsonBody,
        GROWTH: growth,
        PROJECTS: projects,
        PROACTIVE: proactive,
        EVOLUTION: evolution,
        VALIDT: { summary: () => ({ validSec: 3600 }) },
        WATCH: { status: () => ({}) },
        QUOTA2: { summary: () => ({ remainMin: 60 }), addEarned: () => 10 },
        LEARNING_PATH: { get: () => ({ tasks: [] }) },
        MOBILE: { publishQuota: async () => {} },
        quotaAudit: () => {},
        emitSystemPulse: () => {},
      });
      return { status: res.out.status, body: JSON.parse(res.out.body) };
    };

    const resume = projects.getActiveResumeContext();
    const resumeTask = (patch = {}) => invokeRoute('POST', '/api/projects/resume-task', { ...resume, estMin: 20, ...patch });
    assert.equal((await resumeTask({ milestoneId: m0 })).status, 409);
    assert.equal((await resumeTask({ projectId: 'other' })).status, 409);
    assert.equal((await resumeTask({ nextConcreteStep: 'obsolete' })).status, 409);
    growth.createQuest({ title: resume.nextConcreteStep, projectId: pid, milestoneId: m0 });
    growth.createQuest({ title: resume.nextConcreteStep, projectId: 'other' });
    assert.throws(() => growth.createQuest({ title: 'bad', projectId: pid, milestoneId: 1 }), TypeError);
    const resolved = (await resumeTask()).body.item;
    assert.equal(resolved.projectId, pid);
    assert.equal(resolved.milestoneId, resume.milestoneId);
    for (let i = 0; i < 5; i++) growth.createQuest({ title: 'other ' + i });
    assert.equal((await resumeTask()).body.item.id, resolved.id);
    assert.equal((await invokeRoute('GET', '/api/projects/export')).status, 400);

    // Project-linked quest completion auto-archives into PROJECTS and exports Markdown
    const qProj = growth.createQuest({ kind: 'main', title: '完成个人工具原型核心模块', projectId: pid, estMin: 25 });
    const compRes = await invokeRoute('POST', '/api/growth/quests/complete', { id: qProj.id, note: '已完成原型核心功能并实测可用' });
    assert.equal(compRes.status, 200);
    const expRes = await invokeRoute('GET', `/api/projects/export?id=${encodeURIComponent(pid)}`);
    assert.equal(expRes.status, 200);
    assert.match(expRes.body.markdown, /完成个人工具原型核心模块/);

    // Unrelated quest friction "stuck" must NOT overwrite active project blocker
    const qOther = growth.createQuest({ kind: 'main', title: '复习英语单词', estMin: 15 });
    const fricRes = await invokeRoute('POST', '/api/growth/friction-tag', { tag: 'stuck', questId: qOther.id, note: '单词背不下来' });
    assert.equal(fricRes.status, 200);
    assert.equal(projects.getActiveResumeContext().currentBlocker, '');

    // Autonomy metrics route persists prevStageId and does not blindly set unforced === total
    const autoRes = await invokeRoute('GET', '/api/growth/autonomy');
    assert.equal(autoRes.status, 200);
    assert.ok(autoRes.body.metrics.unforcedCompletionRate < 1);
    assert.equal(proactive.getQuietStats().lastAutonomyStageId, autoRes.body.stage.id);

    assert.equal(autoRes.body.metrics.totalSessions, 0);
    nowMs = Date.now() - 60_000;
    assert.throws(() => growth.startSession(qOther.id, { source: 'invalid' }), TypeError);
    growth.startSession(qOther.id, { source: 'automatic' });
    growth.clearSession();
    growth.startSession(qOther.id);
    growth.completeQuest(qOther.id, { sessionValidSec: 1200, note: '完成了整个章节的错题整理并通过独立测试' });
    const metrics = (await invokeRoute('GET', '/api/growth/autonomy')).body.metrics;
    assert.equal(metrics.totalSessions, 2);
    assert.equal(metrics.selfInitiatedRate, 0.5);
    assert.equal(metrics.unforcedCompletionRate, 0.5);

    // P2-1: Rejected strength is excluded from analyzeRealStrengths top recommendation
    const dashMock = { recentArtifacts: [{ title: '编写自动化代码工具', durationMin: 40 }, { title: '阅读心理学论文', durationMin: 30 }] };
    const rejAnalysis = analyzeRealStrengths(dashMock, { counts: { create: 5, explore: 2 }, highlights: [] }, nowMs, {
      corrections: { create: { action: 'not_my_strength' } },
    });
    assert.equal(rejAnalysis.topDiscovered && rejAnalysis.topDiscovered.id, 'explore');
    assert.notEqual(rejAnalysis.secondary && rejAnalysis.secondary.id, 'create');
    assert.notEqual(rejAnalysis.secondDiscovered?.id, 'create');
    const rejected = { id: 'create' };
    const corrections = { create: { action: 'not_my_strength' } };
    assert.equal(selectArchiveStrength(rejAnalysis, rejected, corrections).id, 'explore');
    assert.notEqual(selectArchiveStrength({ topDiscovered: null }, null, corrections).id, 'create');

    // Standards: memory-store searchMemories rejects invalid limit with RangeError
    assert.throws(() => memory.searchMemories('test', { limit: 0 }), RangeError);
    assert.throws(() => memory.searchMemories('test', { limit: -5 }), RangeError);
    assert.throws(() => memory.searchMemories('test', { limit: 999 }), RangeError);
    assert.throws(() => memory.searchMemories('test', { limit: '10' }), RangeError);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('one output can reward only one overlapping intervention across separate ticks and restart', (t) => {
  const dataDir = mkdtempSync(path.join(os.tmpdir(), 'sg-reward-'));
  t.after(() => rmSync(dataDir, { recursive: true, force: true }));
  const start = new Date(2026, 0, 5, 12).getTime();
  const hour = 3600_000;
  const artifact = { id: 'one', ts: new Date(start + 2 * hour).toISOString(), status: 'verified', trustTier: 'mastery' };
  const open = () => createEvolutionEngine({ dataDir, GROWTH: { loadQuests: () => ({ artifacts: [artifact] }) }, getStudySecAt: () => 0 });
  const evo = open();
  for (const nowMs of [start, start + hour]) {
    assign(evo, { nowMs });
    evo.settlePendingEpisodes(nowMs + 660_000);
  }
  const first = evo.settleDelayedGrowthEvaluations({ nowMs: start + 6.5 * hour });
  const second = open().settleDelayedGrowthEvaluations({ nowMs: start + 7.5 * hour });
  assert.equal(first.evaluated + second.evaluated, 2);
  assert.equal(first.rewarded + second.rewarded, 1);
  assert.equal(second.rewarded, 1);
  const replay = open();
  assign(replay, { nowMs: start + 1.5 * hour });
  replay.settlePendingEpisodes(start + 2 * hour);
  assert.equal(replay.settleDelayedGrowthEvaluations({ nowMs: start + 8 * hour }).rewarded, 0);
  assert.throws(() => replay.settleDelayedGrowthEvaluations({ nowMs: NaN }), TypeError);
});

test('saved advisor stage applies to ordinary gatePulse without UI context', (t) => {
  const dataDir = mkdtempSync(path.join(os.tmpdir(), 'sg-stage-'));
  t.after(() => rmSync(dataDir, { recursive: true, force: true }));
  const p = createProactiveEngine({ dataDir });
  assert.throws(() => p.setLastAutonomyStageId('unknown'), RangeError);
  p.setLastAutonomyStageId('advisor');
  const restored = createProactiveEngine({ dataDir });
  assert.equal(restored.snapshot().hourlyBudget, 1);
  assert.equal(restored.gatePulse('nudge', 'test').reason, 'advisor_stage_quiet_default');
  assert.equal(restored.gatePulse('session_settled', 'done').delivered, true);
  assert.equal(restored.evaluateInterruptibility().budgetRemaining, 1);
});

test('legacy receipt keeps zero valid time and refuses invalid durations', (t) => {
  const dataDir = mkdtempSync(path.join(os.tmpdir(), 'sg-legacy-'));
  t.after(() => rmSync(dataDir, { recursive: true, force: true }));
  const g = createGrowthEngine({ dataDir });
  const q = g.loadQuests();
  const summary = (patch) => {
    q.artifacts = [{ id: 'old', status: 'verified', ts: new Date().toISOString(), estMin: 25, ...patch }];
    writeFileSync(path.join(dataDir, 'quests.json'), JSON.stringify(q));
    return g.getGrowthQualitySummary();
  };
  assert.equal(summary({ validSec: 0 }).counts.unverified, 1);
  assert.equal(summary({}).counts.unverified, 1);
  assert.equal(summary({ autoSettled: true }).counts.unverified, 1);
  assert.equal(summary({ evidenceType: 'ambient_auto' }).counts.input_only, 1);
  for (const key of ['estMin', 'validSec', 'durationMin']) assert.throws(() => summary({ [key]: -1 }), RangeError);
});

function assign(evo, options) {
  const pick = evo.selectAction(options);
  if (!pick.isControl) {
    assert.equal(evo.recordDelivery({ episodeId: pick.episodeId, delivered: true,
      reason: 'dispatch_accepted', nowMs: options.nowMs }).ok, true);
  }
  return pick;
}
