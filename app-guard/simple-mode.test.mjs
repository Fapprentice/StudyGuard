import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  STRENGTH_CATALOG,
  analyzeRealStrengths,
  getStrengthStageIndex,
  getMicroStepsForStrength,
  buildTranscendenceChallenge,
  detectStagePromotion,
  getAutonomyMode,
  snapFocusDuration,
  computeProactiveDecision,
  quickTask, focusChoice, dueReview,
  timeDecayWeight,
  assignmentComparisonText,
  weightedLiftText,
  validDecisionSettings,
  settingsChangeConfirmed,
  queueTimerOffer,
  queueTimerResult,
  validStepQueue,
  queueAllowsStep,
  resolveStepPreview,
  recheckStepPreview,
  stepFeedbackMessage,
  activeMobileFocusInfo, experimentAdvice, directionPauses, changeDirectionPause, explorationDraft, draftLaunchBody,
  postRoundPlan,
  describeCrossDevicePulse,
} from './ui-modules/simple-mode.mjs';
import { createStrengthFrontierStore, validateFrontierDirections } from './strength-frontier.mjs';
import { buildDigitalTwinSnapshot } from './digital-twin.mjs';

test('quick capture recognizes explicit starts and keeps ordinary entries passive', () => {
  assert.deepEqual(quickTask('开始专注 整理错题 20分钟',25), {title:'整理错题',estMin:20,start:true,kind:'main'});
  assert.deepEqual(quickTask('主线：学习 Python',15), {title:'学习 Python',estMin:15,start:false,kind:'main'});
  assert.deepEqual(quickTask('每天朗读英语15分钟',25), {title:'朗读英语',estMin:15,start:false,kind:'daily'});
  assert.equal(quickTask('开始学习第三章',25).start,false);
  assert.throws(()=>quickTask('立即开始',25),TypeError);
  assert.throws(()=>quickTask('整理错题 181分钟',25),RangeError);
});

test('the same matched task drives display and start, and a due review stays quiet during focus', () => {
  const main = [{id:'a'}, {id:'b'}];
  const dash = {quests:{main}, focusPlan:{questId:'b',basis:'url',durationMin:12},
    autopilot:{enabled:true,reviewAllowed:true}, recallCard:{artifactId:'r',note:'知识点',retentionPct:82}};
  const choice = focusChoice(dash,{nextConcreteStep:'other project'});
  assert.equal(choice.tasks[0].id,'b');
  assert.equal(choice.resume,null);
  assert.equal(main[0].id,'a');
  assert.throws(()=>focusChoice({...dash,focusPlan:{...dash.focusPlan,questId:'missing'}}),TypeError);
  assert.equal(dueReview(dash,''),dash.recallCard);
  assert.equal(dueReview(dash,'r'),null);
  for (const state of [{activeSession:{}},{autopilot:{enabled:false}},{autopilot:{enabled:true,reviewAllowed:false}},{attentionCoherence:{status:'deep'}},
    {nextBestAction:{action:'breathing_reset'}},{chronobiology:{ultradianAlert:true}}]) {
    assert.equal(dueReview({...dash,...state},''),null);
  }
});

test('weighted lift displays v3 assignment percentage points only; missing estimates are not zero', () => {
  const valid = { status: 'sufficient', rewardVersion: 3, estimand:'randomized_assignment', ipwLift: -0.127, netLift: 0.3 };
  for (const [overall, expected] of [
    [valid, '-12.7 个百分点'],
    [{ ...valid, ipwLift: 0 }, '0 个百分点'],
    [{ ...valid, ipwLift: null }, '暂无估计'],
    [{ ...valid, ipwLift: NaN }, '暂无估计'],
    [{ ...valid, rewardVersion: 1 }, '暂无估计'],
    [{ ...valid, rewardVersion: 2 }, '暂无估计'],
    [{ ...valid, rewardVersion: 4 }, '暂无估计'],
    [{ ...valid, status: 'insufficient_data' }, '暂无估计'],
    [undefined, '暂无估计'],
  ]) {
    assert.equal(weightedLiftText(overall), expected);
    const EVOLUTION = { computeCausalLift: () => ({ overall }) };
    const evidence = buildDigitalTwinSnapshot({ EVOLUTION }).behaviorState.evidence;
    assert.ok(evidence.some(line => line.includes('加权差值') && line.includes(expected)));
  }
});

test('simple-mode: STRENGTH_CATALOG defines 6 all-ages strengths with 4-stage ladders', () => {
  assert.equal(STRENGTH_CATALOG.length, 6);
  for (const s of STRENGTH_CATALOG) {
    assert.ok(s.id && s.name && s.tagline);
    assert.equal(s.ladder.length, 4);
    assert.equal(getMicroStepsForStrength(s.id).length, 3);
  }
});

test('simple-mode: analyzeRealStrengths discovers top and secondary strengths from artifacts & counts', () => {
  const dash = {
    recentArtifacts: [
      { title: '完成了前端代码重构作品' },
      { title: '搭建新模块程序' },
      { title: '整理数学错题与解题规律' },
    ],
    quests: { main: [], daily: [{ title: '看书查资料', doneToday: true }] },
  };
  const res = analyzeRealStrengths(dash, { counts: { create: 1 } });
  assert.equal(res.topDiscovered.id, 'create');
  assert.ok(res.secondDiscovered);
  assert.ok(res.scores.create > res.scores.logic);
});

test('simple-mode: getStrengthStageIndex advances cleanly across 4 mastery stages', () => {
  assert.equal(getStrengthStageIndex(0), 0);
  assert.equal(getStrengthStageIndex(1), 0);
  assert.equal(getStrengthStageIndex(2), 1);
  assert.equal(getStrengthStageIndex(6), 2);
  assert.equal(getStrengthStageIndex(12), 3);
});

test('simple-mode: buildTranscendenceChallenge adapts to recent highlights and unlocks beyond-ceiling stage', () => {
  const create = STRENGTH_CATALOG.find((s) => s.id === 'create');
  const base = buildTranscendenceChallenge(create, 0, []);
  assert.equal(base.stageLabel, '萌芽');
  assert.equal(base.isBeyond, false);

  const stretched = buildTranscendenceChallenge(create, 3, [{ strengthId: 'create', tag: '比上次更顺手' }]);
  assert.equal(stretched.stageLabel, '拿手');
  assert.match(stretched.goal, /顺势加码/);

  const beyond = buildTranscendenceChallenge(create, 20, []);
  assert.equal(beyond.stageLabel, '突破边界');
  assert.equal(beyond.isBeyond, true);
  assert.match(beyond.goal, /第 21 轮/);

  assert.deepEqual(detectStagePromotion(0, 1), { promoted: false, stageLabel: '' });
  assert.deepEqual(detectStagePromotion(1, 2), { promoted: true, stageLabel: '拿手' });
  assert.deepEqual(detectStagePromotion(5, 6), { promoted: true, stageLabel: '出众' });
  assert.deepEqual(detectStagePromotion(19, 20), { promoted: true, stageLabel: '突破边界' });
});

test('simple-mode: computeProactiveDecision autonomously adapts to fatigue, return-resume & passive autopilot', () => {
  assert.equal(snapFocusDuration(15), 15);
  assert.equal(snapFocusDuration(25), 25);
  assert.equal(snapFocusDuration(50), 45);

  const create = STRENGTH_CATALOG.find((s) => s.id === 'create');
  const tired = computeProactiveDecision({ chronobiology: { ultradianAlert: true } }, {}, create, 1, []);
  assert.equal(tired.kind, 'suggest-break');

  const resumed = computeProactiveDecision({}, { returnResume: { message: '继续刚才的代码模块' } }, create, 1, []);
  assert.equal(resumed.kind, 'resume');
  assert.match(resumed.reason, /代码模块/);

  const passive = computeProactiveDecision({ autopilot: { enabled: true, progressPct: 68 }, flowChannel: { recommendedMin: 40 } }, {}, create, 1, []);
  assert.equal(passive.kind, 'autopilot-live');
  assert.equal(passive.autopilotPct, 68);
  assert.equal(passive.recommendedDuration, 45);
});

test('simple-mode: getAutonomyMode retains scaffolding regardless of round count', () => {
  const early = getAutonomyMode(2);
  assert.equal(early.mode, 'scaffold');
  assert.equal(early.showMicroSteps, true);
  assert.equal(early.allowSelfAuthored, false);

  const master = getAutonomyMode(6);
  assert.equal(master.mode, 'scaffold');
  assert.equal(master.showMicroSteps, true);
  assert.equal(master.allowSelfAuthored, true);
});

test('strength-engine: filters out high-frequency duty chores and anchors guidance to real artifacts & 2026 era frontier', () => {
  const dash = {
    recentArtifacts: [
      { title: '刷数学错题卷 1', durationMin: 15 },
      { title: '刷数学错题卷 2', durationMin: 15 },
      { title: '搭建 AI Agent 工具脚本', durationMin: 35 },
    ],
    quests: { main: [], daily: [] },
  };
  const profile = {
    counts: {},
    highlights: [
      { strengthId: 'logic', title: '刷数学错题卷 1', tag: '例行应付' },
      { strengthId: 'logic', title: '刷数学错题卷 2', tag: '例行应付' },
      { strengthId: 'create', title: '搭建 AI Agent 工具脚本', tag: '忘我投入' },
    ],
  };
  const res = analyzeRealStrengths(dash, profile);
  assert.equal(res.topDiscovered.id, 'create');
  assert.equal(res.topSubNiche, '软件与 AI 构建');
  assert.ok(res.scores.create > res.scores.logic);

  const challenge = buildTranscendenceChallenge(res.topDiscovered, 2, profile.highlights, dash.recentArtifacts);
  assert.match(challenge.goal, /承接「搭建 AI Agent/);
  assert.match(challenge.frontier.era, /2026/);
  assert.ok(challenge.frontier.direction.length > 6);
});

test('strength-engine: 30-day time-decay lets recent genuine focus outweigh stale 120-day-old records', () => {
  const now = Date.parse('2026-12-12T12:00:00Z');
  const recentIso = new Date(now - 2 * 86_400_000).toISOString();
  const staleIso = new Date(now - 120 * 86_400_000).toISOString();

  assert.ok(timeDecayWeight(recentIso, now) > 0.9);
  assert.equal(timeDecayWeight(staleIso, now), 0.2);

  const dash = {
    recentArtifacts: [
      { title: '水彩画练习 1', durationMin: 30, at: staleIso },
      { title: '水彩画练习 2', durationMin: 30, at: staleIso },
      { title: '搭建自动化脚本工具', durationMin: 30, at: recentIso },
    ],
    quests: { main: [], daily: [] },
  };
  const res = analyzeRealStrengths(dash, { counts: {}, highlights: [] }, now);
  assert.equal(res.topDiscovered.id, 'create');
  assert.ok(res.scores.create > res.scores.visual);
});

test('strength-frontier: fail-fast validation, TTL staleness, AI refresh & malformed payload rejection', async () => {
  assert.throws(() => createStrengthFrontierStore({}), TypeError);
  assert.throws(() => createStrengthFrontierStore({ dataDir: 'x', ttlDays: 0 }), TypeError);
  assert.throws(() => validateFrontierDirections({}, 2027), TypeError);
  assert.throws(() => validateFrontierDirections({ create: { direction: '', why: '' } }, 2027), TypeError);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sg-frontier-'));
  try {
    const t0 = Date.parse('2026-12-12T00:00:00Z');
    const store = createStrengthFrontierStore({
      dataDir: tmpDir,
      ttlDays: 30,
      aiCall: async () => JSON.stringify({
        create: {
          direction: '2027 自主多智能体系统架构',
          why: '单点代码已完全商品化，系统编排成为核心竞争力',
          stretchPrompt: '用多智能体协作完成一个端到端工具',
        },
      }),
    });

    const refreshed = await store.refresh({ recentArtifacts: [{ title: '搭建脚本' }], nowMs: t0, force: true });
    assert.equal(refreshed.ok, true);
    assert.equal(refreshed.refreshed, true);
    assert.equal(refreshed.state.source, 'ai');
    assert.match(refreshed.state.directions.create.direction, /2027/);
    assert.equal(refreshed.state.stale, false);

    // 35 days later -> automatically marked stale!
    const later = store.getState(t0 + 35 * 86_400_000);
    assert.equal(later.stale, true);

    // Malformed AI output must throw and NEVER corrupt persisted cache
    const badStore = createStrengthFrontierStore({
      dataDir: tmpDir,
      ttlDays: 30,
      aiCall: async () => '{"create":{"direction":""}}',
    });
    await assert.rejects(() => badStore.refresh({ nowMs: t0 + 35 * 86_400_000, force: true }), TypeError);
    assert.match(badStore.getState(t0).directions.create.direction, /2027/);

    // Markdown-fenced AI JSON is parsed cleanly; null aiCall falls back to baseline cleanly
    const fencedStore = createStrengthFrontierStore({
      dataDir: tmpDir,
      ttlDays: 30,
      aiCall: async () => '```json\n{"logic":{"direction":"2027 系统验证与问题定义","why":"验证能力成为核心壁垒"}}\n```',
    });
    const fencedRes = await fencedStore.refresh({ nowMs: t0 + 40 * 86_400_000, force: true });
    assert.equal(fencedRes.refreshed, true);
    assert.match(fencedRes.state.directions.logic.direction, /2027/);

    const offlineStore = createStrengthFrontierStore({
      dataDir: tmpDir,
      ttlDays: 30,
      aiCall: async () => null,
    });
    const offlineRes = await offlineStore.refresh({ nowMs: t0 + 41 * 86_400_000, force: true });
    assert.equal(offlineRes.ok, true);
    assert.equal(offlineRes.reason, 'ai-not-configured');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('next-step preview: absent by default; resolve only active indexed main in the live project', () => {
  const now = 1790000000000;
  const step = { id:'main', title:'Build', status:'active', nextStep:'检查两个边界', nextStepUpdatedAt:new Date(now).toISOString() };
  const dash = { ok:true, quests:{ main:[step] } };
  assert.equal(resolveStepPreview(dash,null,now),null);
  const preview = { mode:'shadow', action:'preview_resume_main', executable:false, reason:'recent_main_step',
    attentionVeto:'work_status_unknown', freshness:'fresh', previewId:'a'.repeat(32), mainIndex:0, expiresAtMs:now+86400000 };
  dash.decisionShadow = preview;
  const lookup = (change, project = null) => resolveStepPreview({ ...dash, decisionShadow:{ ...preview, ...change } },project,now);
  assert.equal(lookup({}).task,step);
  assert.equal(lookup({}, {projectId:'other'}),null);
  assert.equal(resolveStepPreview(dash,null,now+86400000),null);
  for (const change of [{ action:'hold' }, { executable:true }, { reason:'other' }, { mode:'live' }, { previewId:'bad' },
    { mainIndex:1 }, { mainIndex:'0' }, { expiresAtMs:now+1 }, { attentionVeto:'working' }, { freshness:'stale' }]) {
    assert.equal(lookup(change),null);
  }
  const project = {projectId:'p',milestoneId:'m'};
  const bound = {reason:'active_project_step'};
  Object.assign(step,project);
  assert.equal(lookup(bound,project).task,step);
  assert.equal(lookup(bound,{...project,milestoneId:'old'}),null);
  assert.equal(lookup(bound,{...project,projectId:'other'}),null);
  for (const change of [{status:'done'}, {doneToday:true}, {nextStep:'D:\\private\\work'},
    {nextStep:'https://example.test'}, {nextStep:'<b>private</b>'}, {nextStep:' '}, {nextStepUpdatedAt:'bad'}]) {
    dash.quests.main = [{...step,...change}];
    assert.equal(lookup(bound,project),null);
  }
  dash.quests.main = [step,step];
  assert.equal(lookup(bound,project),null);
});

test('click revalidation: require a matching, unexpired, signed index without a second dashboard', () => {
  const now = 1790000000000;
  const main = [{id:'one',title:'Demo',status:'active',nextStep:'Review data',nextStepUpdatedAt:new Date(now).toISOString()}];
  const p = { mode:'shadow', action:'preview_resume_main', executable:false, reason:'recent_main_step',
    attentionVeto:null, freshness:'fresh', previewId:'1'.repeat(32), mainIndex:0, expiresAtMs:now+86400000 };
  const dash = { ok:true, quests:{ main }, decisionShadow:p };
  const response = { ok:true, decisionShadow:{...p} };
  assert.equal(recheckStepPreview(dash,null,response,now).task,main[0]);
  for (const change of [{previewId:'2'.repeat(32)}, {mainIndex:1}, {action:'hold'}, {executable:true}, {expiresAtMs:now}]) {
    assert.equal(recheckStepPreview(dash,null,{ok:true,decisionShadow:{...p,...change}},now),null);
  }
  assert.equal(recheckStepPreview(dash,null,{ok:true},now),null);
  assert.equal(recheckStepPreview(dash,null,response,p.expiresAtMs),null);
});

test('usefulness is confirmed only by a matching receipt; duplicate, expiry and uncertain saves stay distinct', () => {
  const saved = { ok:true, receipt:{ feedback:'helpful', savedAtMs:1790000000000 } };
  assert.match(stepFeedbackMessage(200,saved,'helpful'), /已在本机保存：有帮助/);
  assert.match(stepFeedbackMessage(200,{ok:true,receipt:{feedback:'not_helpful',savedAtMs:1000}},'not_helpful'), /保存：不适合当前/);
  for (const [status,body,choice] of [
    [200,saved,'not_helpful'], [200,{ok:true},'helpful'], [200,{...saved,ok:false},'helpful'],
    [200,{ok:true,receipt:{feedback:'helpful',savedAtMs:0}},'helpful'], [503,saved,'helpful'],
    [200,{ok:true,receipt:{feedback:'other',savedAtMs:1000}},'other']
  ]) assert.match(stepFeedbackMessage(status,body,choice),/无法确认/);
  assert.match(stepFeedbackMessage(409,{error:'duplicate'},'helpful'), /未重复保存/);
  assert.match(stepFeedbackMessage(409,{error:'stale'},'helpful'), /过期/);
  assert.match(stepFeedbackMessage(403,{},'helpful'), /不可用/);
  assert.match(stepFeedbackMessage(503,{error:'unavailable'},'helpful'), /暂不可用/);
});

test('only the same current ready revision allows a queued preview to navigate', () => {
  const previewId = 'a'.repeat(32);
  const shadow = { previewId, mainIndex: 1, expiresAtMs: 2000 };
  const item = { ...shadow, status: 'ready', revision: 1, available: true, createdAtMs: 1000 };
  const queue = { ok: true, items: [item] };
  assert.ok(queueAllowsStep(queue, shadow, 1, 1200));
  assert.ok(queueAllowsStep({ok:true,items:[]},shadow,undefined,1200));
  assert.equal(queueAllowsStep({ok:true,items:[],blockedPreviewId:previewId},shadow,undefined,1200),false);
  assert.equal(queueAllowsStep({ok:true,items:[]},shadow,1,1200),false);
  assert.equal(queueAllowsStep(queue,shadow,1,2000),false);
  for (const change of [{status:'paused'}, {revision:2}, {mainIndex:0}, {available:false}, {expiresAtMs:2100}]) {
    assert.equal(queueAllowsStep({ok:true,items:[{...item,...change}]},shadow,1,1200),false);
  }
});

test('queue rejects invalid, ambiguous, and oversized responses', () => {
  const item = { previewId:'b'.repeat(32),status:'paused',revision:2,createdAtMs:1,expiresAtMs:2,available:false };
  assert.ok(validStepQueue({ok:true,items:[item]}));
  for (const items of [[item,item], [{...item,available:true}], [{...item,status:'wrong'}],
    [{...item,previewId:'<script>'}], [{...item,revision:0}], [null],
    Array.from({length:11}, (_,i) => ({...item,previewId:i.toString(16).repeat(32)}))]) {
    assert.equal(validStepQueue({ok:true,items}),false);
  }
  assert.equal(validStepQueue(null),false);
});

test('timer offer requires explicit start gate, safe title and a current allowed saved item', () => {
  const previewId = 'a'.repeat(32);
  const shadow = { previewId, mainIndex: 1, expiresAtMs: 2000 };
  const item = { ...shadow, status: 'ready', revision: 1, available: true, startAllowed:true, createdAtMs: 1000 };
  const queue = { ok:true, startEnabled:true, items:[item] };
  const preview = { id:previewId, task:{id:'target',title:'Demo'} };
  const offer = queueTimerOffer(queue, shadow, preview, 1200);
  assert.deepEqual(offer,{title:'Demo',questId:'target',previewId,revision:1,durationMin:5});
  for (const change of [{startEnabled:undefined},{startEnabled:false},{items:[]},{blockedPreviewId:previewId},
    {items:[{...item,startAllowed:undefined}]},{items:[{...item,status:'paused'}]}]) {
    assert.equal(queueTimerOffer({...queue,...change},shadow,preview,1200),null);
  }
  assert.equal(queueTimerOffer(queue,shadow,preview,2000),null);
  assert.equal(queueTimerOffer(queue,shadow,{...preview,task:{title:'D:/path'}},1200),null);
});

test('timer result requires matching receipt, active task, start time and timer-only marker', () => {
  const offer = { previewId:'a'.repeat(32), questId:'target' };
  const receipt = { previewId:offer.previewId,durationMin:5,startedAtMs:1000 };
  const body = {ok:true,receipt,replayed:false};
  const session = { questId:'target',decisionTimerOnly:true,estMin:5,startedAt:new Date(1000).toISOString() };
  assert.match(queueTimerResult(200,body,offer,session),/已核对/);
  for (const change of [{questId:'other'},{startedAt:''},{estMin:25},{decisionTimerOnly:false}]) {
    assert.match(queueTimerResult(200,body,offer,{...session,...change}),/不匹配/);
  }
  assert.match(queueTimerResult(200,{...body,replayed:true},offer,null),/此前/);
  assert.match(queueTimerResult(200,{...body,receipt:{...receipt,previewId:'other'}},offer,session),/不确定/);
  assert.match(queueTimerResult(409,{error:'active'},offer),/已有计时/);
  assert.match(queueTimerResult(409,{error:'stale'},offer),/变化/);
  assert.match(queueTimerResult(409,{error:'conflict'},offer),/暂停/);
  assert.match(queueTimerResult(403,null,offer),/关闭/);
  assert.match(queueTimerResult(503,null,offer),/不确定/);
  assert.match(queueTimerResult(503,{error:'unavailable'},offer),/暂不可用/);
  assert.match(queueTimerResult(503,{error:'uncertain'},offer),/不确定/);
});

test('decision preferences reject partial and contradictory settings without optimistic defaults', () => {
  const off = {ok:true,source:'default',revision:0,previewEnabled:false,startEnabled:false};
  assert.ok(validDecisionSettings(off));
  assert.ok(validDecisionSettings({...off,source:'environment',previewEnabled:true,startEnabled:true}));
  for (const change of [{ok:false},{revision:1},{source:'local'},{previewEnabled:true},
    {source:'other'}, {source:'environment',startEnabled:true}, {startEnabled:undefined}]) {
    assert.equal(validDecisionSettings({...off,...change}),false);
  }
  assert.equal(validDecisionSettings(null),false);
});

test('decision preferences require exact next revision and separate timer opt-in', () => {
  const change = {revision:3,setting:'preview',enabled:true};
  const result = {ok:true,source:'local',revision:4,previewEnabled:true,startEnabled:false};
  assert.ok(settingsChangeConfirmed(result,change));
  assert.ok(settingsChangeConfirmed({...result,previewEnabled:false},{...change,enabled:false}));
  assert.ok(settingsChangeConfirmed({...result,startEnabled:true},{...change,setting:'start'}));
  assert.ok(settingsChangeConfirmed(result,{...change,setting:'start',enabled:false}));
  for (const mismatch of [{revision:3},{revision:5},{startEnabled:true},{previewEnabled:false},{source:'environment'}]) {
    assert.equal(settingsChangeConfirmed({...result,...mismatch},change),false);
  }
});

test('random assignment includes unconfirmed delivery and does not measure reading',()=>{
  const overall={status:'sufficient',rewardVersion:3,ipwLift:0.051,estimand:'randomized_assignment'};
  assert.match(assignmentComparisonText(overall),/随机分配.*未确认送达.*不能.*阅读/);
  assert.equal(weightedLiftText(overall),'5.1 个百分点');
  assert.equal(weightedLiftText({...overall,estimand:'read'}),'暂无估计');
  assert.match(assignmentComparisonText({...overall,status:'insufficient_data'}),/样本不足/);
  assert.match(assignmentComparisonText({...overall,rewardVersion:2}),/暂无/);
});

test('cross-device UI helpers: mobile focus yield, post-round smart plan, and SSE pulse parsing', () => {
  const now = 1_700_000_000_000;
  assert.deepEqual(activeMobileFocusInfo({ mobileFocus: { title: '刷题', untilMs: now + 90_000 } }, now), {
    title: '刷题',
    remainMin: 2,
  });
  assert.equal(activeMobileFocusInfo({ mobileFocus: { title: '刷题', untilMs: now } }, now), null);
  assert.throws(() => activeMobileFocusInfo({}, NaN), TypeError);

  assert.equal(postRoundPlan({ nextSuggestion: { action: 'rest', label: '离屏休息 10 分钟' } }, true).primaryAct, 'start-break-10');
  assert.equal(postRoundPlan({ nextSuggestion: { action: 'review', label: '复习 2 张' } }, true).primaryAct, 'start-post-review');
  assert.equal(postRoundPlan({ nextSuggestion: { action: 'review', label: '复习 2 张' } }, false).primaryAct, 'start-break-5');
  assert.equal(postRoundPlan({ nextSuggestion: { action: 'next_task', label: '衔接下一项' } }, false).primaryAct, 'dismiss-finished');
  assert.equal(postRoundPlan({}, true).primaryAct, 'start-post-review');

  const settled = describeCrossDevicePulse({
    kind: 'session_settled',
    message: '已完成专注会话结算：写报告',
    meta: { title: '写报告', rewardMin: 15, nextSuggestion: { action: 'rest', label: '休息 10 分钟' } },
  });
  assert.equal(settled.settledRound.title, '写报告');
  assert.equal(settled.settledRound.nextSuggestion.action, 'rest');
  assert.equal(describeCrossDevicePulse({ kind: 'mobile_handoff', message: '手机记录卡点：SQL 报错' }).notice, '手机记录卡点：SQL 报错');
  assert.equal(describeCrossDevicePulse({ kind: 'other', message: 'ignored' }), null);
  assert.equal(describeCrossDevicePulse({kind:'session_settled', message:'已记录', meta:{title:'测试', verified:false}}).settledRound, null);
});

test('explore draft separates interest and output, excludes vetoes and existing commitments',()=>{
  const dash={ok:true,quests:{main:[]}}, projects={projects:[]};
  const h={name:'推理',id:'logic',signals:{interest:0,outputs:0,transfer:0},draft:{reason:'依据',step:'样例',check:'验收'}};
  const pick=()=>explorationDraft({hypotheses:{logic:h}},dash,projects,'logic');
  assert.equal(pick(),null);
  h.signals.interest=1;
  assert.deepEqual(draftLaunchBody(pick()),{draft:true,confirmed:true,title:'7 天验证 · 推理',strengthId:'logic',firstStep:'样例'});
  h.userCorrection={action:'not_my_strength'};
  assert.equal(pick(),null);
  h.userCorrection=null;
  dash.quests.main.push({id:'main_default_1',progressCount:0});
  assert.ok(pick());
  dash.quests.main[0].progressCount=1;
  assert.equal(pick(),null);
  dash.quests.main=[];
  projects.projects.push({status:'active'});
  assert.equal(pick(),null);
  projects.projects=[];
  dash.activeSession={};
  assert.equal(pick(),null);
});

test('direction pause is explicit, scoped, reversible and expires without rewriting',()=>{
  const map=new Map();let writes=0;
  const store={getItem:k=>map.get(k),setItem:(k,v)=>{writes++;map.set(k,v)}};
  const now=Date.UTC(2026,11,14),end=now+604800000;
  assert.deepEqual(directionPauses(store,now),{});
  assert.equal(changeDirectionPause(store,'bad direction',true,now),false);
  assert.ok(changeDirectionPause(store,'logic',true,now));
  assert.deepEqual(directionPauses(store,now+10),{logic:end});
  assert.equal(changeDirectionPause(store,'logic',true,now+10),false);
  assert.deepEqual(directionPauses(store,end),{});
  assert.deepEqual(directionPauses(store,now-1),{});
  assert.equal(writes,1);
  assert.ok(changeDirectionPause(store,'logic',false,now+10));
  assert.deepEqual(directionPauses(store,now+10),{});
  assert.equal(changeDirectionPause({...store,setItem:()=>{throw Error('full')}},'logic',true,now),false);
});

test('experiment advice is read-only and only for marked active projects',()=>{
  const now=Date.UTC(2026,11,14),p={id:'p',status:'active',directionId:'direction-experiment-v1',createdAt:new Date(now-1000).toISOString(),milestones:[{id:'a',status:'active'},{id:'b'}]};
  assert.equal(experimentAdvice({...p,directionId:''},[],now),'');
  assert.equal(experimentAdvice({...p,status:'paused'},[],now),'');
  assert.match(experimentAdvice(p,[],now),/不更改当前主线.*没有可确认/);
  assert.match(experimentAdvice(p,undefined,now),/记录不足/);
  assert.doesNotMatch(experimentAdvice(p,[],now),/<button/);
});
