import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createGrowthEngine, isSubstantiveNote, focusTarget, readyForAutoFocus } from './growth.mjs';
import { TOOLS, levelAllowed } from './agent.mjs';

test('automatic focus follows the matching page without reordering tasks or overwriting a manual session', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-focus-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const make = () => createGrowthEngine({ dataDir: dir, nowFn: () => new Date('2026-12-02T10:00:00Z') });
  const g = make();
  assert.equal(g.searchArtifacts({day:'2026-02-30'}).error, 'invalid_day');
  assert.equal(g.searchArtifacts({questId:' '}).error, 'invalid_quest');
  const url = 'https://example.org/course/3';
  const target = g.createQuest({ title: '高等数学复习', resumeTarget: url, estMin: 8 });
  const other = g.createQuest({ title: '英语写作练习' });
  const page = {url, title:'第三讲'};
  const dash = g.getDashboard({studyPage:page});
  assert.equal(dash.quests.main[0].id, other.id);
  assert.deepEqual(dash.focusPlan, {questId: target.id, durationMin: 8, basis:'url'});
  assert.equal(g.getDashboard().focusPlan, null);
  assert.equal(focusTarget([target,target], url, ''), null);
  assert.equal(focusTarget([other,target], '', '英语写作练习 - 例句').task.id, other.id);
  assert.throws(() => focusTarget([], null, ''), TypeError);
  g.settleAmbientBlock({currentValidSec:1500, contextUrl:url, contextLabel:page.title});
  const q = g.loadQuests();
  assert.equal(q.artifacts[0].questId, target.id);
  assert.equal(g.searchArtifacts({day:'2026-12-02', questId:target.id}).total, 1);
  assert.equal(g.searchArtifacts({day:'2026-12-01'}).total, 0);
  assert.equal(g.searchArtifacts({questId:other.id}).total, 0);
  assert.equal(q.main[0].progressCount, 0);
  g.settleAmbientBlock({currentValidSec:3000});
  assert.match(g.loadQuests().artifacts[0].questId, /^auto_deep:/);
  const session = g.startSession(target.id, {source:'automatic',durationMin:8}).session;
  assert.equal(session.automatic,true);
  assert.equal(g.startSession(other.id, {source:'automatic'}).ok,false);
  assert.equal(g.clearSession(session.sessionId).ok,true);
  assert.equal(make().startSession(target.id, {source:'automatic'}).ok,false);
  assert.equal(g.startSession(other.id).ok,true);
  g.updateProfile({rules:{autopilot:false}});
  assert.equal(g.getDashboard({studyPage:page}).focusPlan,null);
});

test('automatic focus needs recent measured minutes and a live learning session', () => {
  const valid = {sessionSec:330, resting:false, minutes:[1,2,3,4,5].map(m=>({m,ok:true,validSec:60}))};
  assert.equal(readyForAutoFocus(valid,360000),true);
  assert.equal(readyForAutoFocus(valid,420000),false);
  assert.equal(readyForAutoFocus({...valid,sessionSec:0},360000),false);
  assert.equal(readyForAutoFocus({...valid,resting:true},360000),false);
  assert.throws(()=>readyForAutoFocus({...valid,minutes:[{m:5,ok:true,validSec:-1}]},360000),TypeError);
});

test('growth v3: profile customization, multi-attribute EXP and level-up feed', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-growth-test-'));
  try {
    const g = createGrowthEngine({ dataDir: dir, nowFn: () => new Date('2026-12-01T10:00:00Z') });
    const p0 = g.getProfile();
    assert.equal(p0.attributes.length, 4);
    assert.equal(p0.persona.style, 'calm-copilot');

    const updated = g.updateProfile({
      hostName: '林越',
      persona: { style: 'sharp-coach' },
      rules: { constraintLevel: 'strict' },
    });
    assert.equal(updated.hostName, '林越');
    assert.equal(updated.persona.style, 'sharp-coach');
    assert.equal(updated.rules.constraintLevel, 'strict');

    // Add 80 EXP to craft (Lv1->Lv2 needs 60)
    const expRes = g.addAttributeExp('craft', 80, '完成核心架构设计');
    assert.equal(expRes.ok, true);
    assert.equal(expRes.leveledUp, true);
    assert.equal(expRes.attr.level, 2);

    const dash = g.getDashboard();
    assert.ok(dash.feed.some((m) => m.kind === 'levelup' && m.text.includes('【教练】')));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('growth v3: vital state triggers dynamic event and optimal buff boosts main quest EXP', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-growth-vital-'));
  try {
    const g = createGrowthEngine({ dataDir: dir, nowFn: () => new Date('2026-12-01T10:00:00Z') });

    // Optimal state triggers breakthrough event once
    const events1 = g.syncVitalEvents({ code: 'optimal', reason: '睡眠 8.0 小时，压力平稳' });
    assert.equal(events1.length, 1);
    assert.equal(events1[0].triggerCode, 'optimal');
    // Idempotent on same day
    const events2 = g.syncVitalEvents({ code: 'optimal', reason: '睡眠 8.0 小时，压力平稳' });
    assert.equal(events2.length, 1);

    const q = g.createQuest({
      kind: 'main',
      title: '完成 StudyGuard 3.0 账本引擎',
      attrId: 'craft',
      rewardMin: 20,
      rewardExp: 40,
      resumeTarget: 'app-guard/quota2.mjs',
    });

    const done = g.completeQuest(q.id, {
      evidenceType: 'artifact',
      note: '跑通了 9 条 P0 账本回归测试并验证了代次隔离',
      resumeTarget: 'app-guard/watch.mjs',
      durationMin: 35,
      forceCrit: false,
    });
    assert.equal(done.ok, true);
    // 40 * 1.25 = 50 EXP due to optimal buff
    assert.equal(done.rewardExp, 50);
    assert.equal(done.rewardMin, 20);
    assert.equal(done.item.resumeTarget, 'app-guard/watch.mjs');
    assert.equal(done.item.lastNote, '跑通了 9 条 P0 账本回归测试并验证了代次隔离');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('recommended focus duration sets the synced session end time and rejects invalid overrides', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-growth-duration-'));
  try {
    const g = createGrowthEngine({ dataDir: dir, nowFn: () => new Date('2026-12-01T10:00:00Z') });
    const q = g.createQuest({ kind: 'main', title: '推进推荐时长验证', estMin: 25 });

    const recommended = g.startSession(q.id, { durationMin: 30 });
    assert.equal(recommended.session.estMin, 30);
    assert.equal(recommended.session.endAt, '2026-12-01T10:30:00.000Z');
    g.clearSession();

    assert.deepEqual(g.startSession(q.id, { durationMin: 0 }), { ok: false, error: 'invalid_duration_min' });
    assert.equal(g.getDashboard().activeSession, null);

    const defaultDuration = g.startSession(q.id);
    assert.equal(defaultDuration.session.estMin, 25);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('growth v3: pending_review artifact holds reward until resolved without penalty', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-growth-review-'));
  try {
    const g = createGrowthEngine({ dataDir: dir, nowFn: () => new Date('2026-12-01T10:00:00Z') });
    const q = g.createQuest({ kind: 'main', title: '概念复述', attrId: 'output', rewardMin: 15, rewardExp: 30 });

    const pending = g.completeQuest(q.id, {
      evidenceType: 'check',
      note: '初步草稿',
      status: 'pending_review',
    });
    assert.equal(pending.pendingReview, true);
    assert.equal(pending.rewardMin, 0);
    assert.equal(pending.rewardExp, 0);

    const resolved = g.resolveReview(pending.artifact.id, { accept: true, note: '已补充完整解释' });
    assert.equal(resolved.ok, true);
    assert.equal(resolved.rewardExp, 30);
    assert.equal(resolved.rewardMin, 15);
    assert.equal(resolved.artifact.status, 'verified');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('growth v3: awaken applies system template, exports clean bundle, and agent permissions hold', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-growth-awaken-'));
  try {
    const g = createGrowthEngine({ dataDir: dir, nowFn: () => new Date('2026-12-01T10:00:00Z') });
    assert.equal(g.getProfile().onboarded, false);

    const res = g.awaken({
      templateId: 'builder',
      hostName: '联跃',
      personaStyle: 'warm-partner',
      constraintLevel: 'balanced',
      mainTitle: '发布 StudyGuard 3.0 个人成长系统',
    });
    assert.equal(res.ok, true);
    assert.equal(res.profile.onboarded, true);
    assert.equal(res.profile.hostName, '联跃');
    assert.equal(res.profile.attributes[0].id, 'shipping');
    assert.equal(res.quests.main[0].title, '发布 StudyGuard 3.0 个人成长系统');
    // Default placeholder main quest should be cleaned automatically when user provides their own
    assert.equal(res.quests.main.some((m) => m.id === 'main_default_1'), false);

    // Edit and delete quest
    const mainId = res.quests.main[0].id;
    const upd = g.updateQuest(mainId, {
      title: '发布 StudyGuard 3.0 完整版',
      resumeTarget: 'https://example.com/plan',
      rewardMin: 25,
    });
    assert.equal(upd.ok, true);
    assert.equal(upd.item.title, '发布 StudyGuard 3.0 完整版');
    assert.equal(upd.item.resumeTarget, 'https://example.com/plan');

    const daily = g.createQuest({ kind: 'daily', title: '临时支线', attrId: 'vitality' });
    assert.equal(g.deleteQuest(daily.id).ok, true);
    assert.equal(g.loadQuests().daily.some((d) => d.id === daily.id), false);

    const bundle = g.exportBundle({ quotaSummary: { remainMin: 100 } });
    assert.equal(bundle.schema, 'studyguard-growth-export-v1');
    assert.equal(bundle.profile.hostName, '联跃');
    assert.equal(bundle.quotaSummary.remainMin, 100);

    // Verify agent.mjs permission boundaries for 3.0 tools
    const dashTool = TOOLS.find((t) => t.name === 'growth_dashboard');
    const createTool = TOOLS.find((t) => t.name === 'quest_create');
    const reviewTool = TOOLS.find((t) => t.name === 'quest_review');
    assert.ok(dashTool && createTool && reviewTool);
    assert.equal(levelAllowed('observer', dashTool), true);
    assert.equal(levelAllowed('observer', createTool), false);
    assert.equal(levelAllowed('coach', createTool), true);
    assert.equal(levelAllowed('coach', reviewTool), true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('growth v3: exports and imports sanitized system template and computes 7-day insights', () => {
  const dirA = mkdtempSync(path.join(os.tmpdir(), 'sg-tpl-a-'));
  const dirB = mkdtempSync(path.join(os.tmpdir(), 'sg-tpl-b-'));
  try {
    const gA = createGrowthEngine({ dataDir: dirA, nowFn: () => new Date('2026-12-02T09:00:00Z') });
    gA.awaken({ templateId: 'exam', hostName: '宿主A', personaStyle: 'sharp-coach', constraintLevel: 'balanced' });
    const q = gA.createQuest({ kind: 'main', title: '精读一节', attrId: 'mastery', rewardExp: 40, rewardMin: 20 });
    gA.completeQuest(q.id, { evidenceType: 'artifact', note: '整理了两道核心概念' });

    const dashA = gA.getDashboard();
    assert.equal(dashA.hostTitle.name, '初醒宿主');
    assert.equal(dashA.insights.streak, 1);
    assert.equal(dashA.insights.activeDays7, 1);
    assert.equal(dashA.insights.last7Days.length, 7);

    // Export sanitized template (must not contain artifacts or tokens)
    const tpl = gA.exportTemplate({ name: '冲刺剧本' });
    assert.equal(tpl.schema, 'studyguard-system-template-v1');
    assert.equal(tpl.artifacts, undefined);
    assert.equal(tpl.attributes[0].id, 'mastery');

    // Import into another host B
    const gB = createGrowthEngine({ dataDir: dirB, nowFn: () => new Date('2026-12-02T09:00:00Z') });
    const imp = gB.importTemplate(tpl);
    assert.equal(imp.ok, true);
    assert.equal(imp.profile.persona.style, 'sharp-coach');
    assert.equal(imp.profile.attributes[0].id, 'mastery');
    assert.ok(imp.quests.daily.length >= 1);
  } finally {
    rmSync(dirA, { recursive: true, force: true });
    rmSync(dirB, { recursive: true, force: true });
  }
});

test('growth v3: anti-cheat tiered rewards, file change proof, Feynman 120% boost and honest revoke', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-verify-'));
  try {
    // Anti-spam note checks
    assert.equal(isSubstantiveNote('11111111111111111111'), false);
    assert.equal(isSubstantiveNote('哈哈哈哈哈哈哈哈哈哈哈哈哈哈哈'), false);
    assert.equal(isSubstantiveNote('搞清了账本为什么需要用代次隔离防止旧消费复活'), true);

    const g = createGrowthEngine({ dataDir: dir, nowFn: () => new Date('2026-12-02T10:00:00Z') });
    const noteFile = path.join(dir, 'study-note.md');
    writeFileSync(noteFile, '# initial\n', 'utf8');

    const q = g.createQuest({
      kind: 'main',
      title: '重构账本模块',
      attrId: 'craft',
      estMin: 25,
      rewardMin: 20,
      rewardExp: 40,
      resumeTarget: noteFile,
    });

    // 1. Empty self-report -> 0 budget minutes (prevents free-riding)
    const emptyDone = g.completeQuest(q.id, { note: '已完成' });
    assert.equal(emptyDone.trustTier, 'self_report');
    assert.equal(emptyDone.rewardMin, 0);
    assert.equal(emptyDone.rewardExp, 8); // 20% of 40

    // 2. Feynman micro-check passed -> 120% mastery reward
    const masteryDone = g.completeQuest(q.id, {
      evidenceType: 'check',
      note: '用代次 epoch 隔离重置后的迟到补扣事件',
      feynmanPassed: true,
      forceCrit: false,
    });
    assert.equal(masteryDone.trustTier, 'mastery');
    assert.equal(masteryDone.rewardMin, 24); // 120% of 20
    assert.equal(masteryDone.rewardExp, 48); // 120% of 40

    // 3. Honest revoke rolls back EXP and returns exact minutes to revert
    const expBefore = g.getProfile().attributes.find((a) => a.id === 'craft').exp;
    const rev = g.revokeArtifact(masteryDone.artifact.id);
    assert.equal(rev.ok, true);
    assert.equal(rev.revertMin, 24);
    assert.equal(rev.revertExp, 48);
    const expAfter = g.getProfile().attributes.find((a) => a.id === 'craft').exp;
    assert.equal(expAfter, expBefore - 48);

    // 4. Real valid study seconds proof -> 100% reward without needing long text
    g.startSession(q.id, { validSec: 100 });
    const validDone = g.completeQuest(q.id, { currentValidSec: 460 }); // +360s = 6 min >= 5 min
    assert.equal(validDone.trustTier, 'verified');
    assert.equal(validDone.rewardMin, 20);
    assert.equal(validDone.rewardExp, 40);

    // 5. Spaced-recall card (FSRS power-law) picks substantive verified artifact and rewards once per day
    const substantive = g.completeQuest(q.id, {
      evidenceType: 'artifact',
      note: '间隔回忆的核心是先尝试自己提取再对照原话核对',
    });
    const dash = g.getDashboard();
    assert.ok(dash.recallCard);
    assert.equal(dash.recallCard.artifactId, substantive.artifact.id);
    assert.equal(typeof dash.recallCard.retentionPct, 'number');
    assert.ok(dash.recallCard.retentionPct > 0 && dash.recallCard.retentionPct <= 100);
    assert.equal(dash.recallCard.stabilityDays, 2);
    const rec1 = g.completeRecall(dash.recallCard.artifactId, { remembered: false });
    assert.equal(rec1.ok, true);
    assert.equal(rec1.rewardExp, 15);
    assert.ok(rec1.stabilityDays < 2);
    const rec2 = g.completeRecall(dash.recallCard.artifactId, { remembered: true });
    assert.equal(rec2.alreadyDone, true);
    assert.equal(rec2.rewardExp, 0);

    // 6. Daily Encounter triggers once per day and Host Realm overview reports weakest attr
    const enc1 = g.rollEncounter({ vitalState: { code: 'steady' } });
    assert.equal(enc1.ok, true);
    assert.equal(enc1.alreadyTriggered, false);
    assert.equal(enc1.event.isEncounter, true);
    const enc2 = g.rollEncounter({ vitalState: { code: 'steady' } });
    assert.equal(enc2.alreadyTriggered, true);
    assert.equal(enc2.event.id, enc1.event.id);
    const dash2 = g.getDashboard();
    assert.ok(dash2.hostOverview && dash2.hostOverview.realm);
    assert.ok(dash2.hostOverview.weakest);
    assert.ok(Array.isArray(dash2.perks) && dash2.perks.length === 5);
    assert.equal(dash2.perks.some((p) => p.id === 'vital-shield' && p.active), true);

    // 7. Boss Trial multi-step clear inscribes Host Chronicle
    const tr = g.createTrial({ title: '发布 StudyGuard 3.0', attrId: 'craft', steps: ['完成底座', '完成验收'], rewardExp: 100, rewardMin: 40 });
    assert.equal(tr.ok, true);
    const s1 = g.advanceTrialStep(tr.trial.id, tr.trial.steps[0].id);
    assert.equal(s1.cleared, false);
    const s2 = g.advanceTrialStep(tr.trial.id, tr.trial.steps[1].id);
    assert.equal(s2.cleared, true);
    assert.equal(s2.rewardExp, 100);
    assert.equal(s2.rewardMin, 40);
    const dash3 = g.getDashboard();
    assert.ok(dash3.chronicle.some((c) => c.kind === 'trial' && c.title.includes('发布 StudyGuard 3.0')));

    // 8. Gollwitzer If-Then implementation intention protocols (add, daily cap +15 EXP, delete)
    const protoAdd = g.addProtocol({
      ifTrigger: '打开手机下意识想刷短视频',
      thenAction: '先深呼吸 3 秒再打开今日主线',
      attrId: 'focus',
    });
    assert.equal(protoAdd.ok, true);
    const hit1 = g.triggerProtocol(protoAdd.protocol.id);
    assert.equal(hit1.ok, true);
    assert.equal(hit1.rewardExp, 15);
    assert.equal(hit1.protocol.hits, 1);
    const hit2 = g.triggerProtocol(protoAdd.protocol.id);
    assert.equal(hit2.alreadyHitToday, true);
    assert.equal(hit2.rewardExp, 0);
    const delProto = g.deleteProtocol(protoAdd.protocol.id);
    assert.equal(delProto.ok, true);

    // 9. Csikszentmihalyi Flow Channel responds to vitalState & trust tiers
    const dashFlow = g.getDashboard({ vitalState: { code: 'steady' } });
    assert.ok(dashFlow.flowChannel && dashFlow.flowChannel.zone === 'flow');
    assert.equal(dashFlow.flowChannel.recommendedMin, 25);
    const dashOverload = g.getDashboard({ vitalState: { code: 'low-energy' } });
    assert.equal(dashOverload.flowChannel.zone, 'overload');
    assert.equal(dashOverload.flowChannel.recommendedMin, 15);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('FSRS completeRecall remembered=true increases memoryStability', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-growth-fsrs-'));
  try {
    const g = createGrowthEngine({ dataDir: dir, nowFn: () => new Date('2026-12-02T10:00:00Z') });
    g.awaken({ hostName: '测试宿主', templateId: 'builder' });
    const q = g.loadQuests().main[0];
    const done = g.completeQuest(q.id, {
      evidenceType: 'artifact',
      note: '幂律遗忘曲线中稳定度每次成功回忆都会拉长间隔',
    });
    const res = g.completeRecall(done.artifact.id, { remembered: true });
    assert.equal(res.ok, true);
    assert.equal(res.rewardExp, 10);
    assert.ok(res.stabilityDays > 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('growth v3: chronobiology golden window, ultradian alert, BM25 RAG memory and WOOP trial', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-growth-chrono-'));
  try {
    // 固定在上午 10:00（本地时间），测试上午黄金时段与超日节律
    const now = new Date(2026, 11, 2, 10, 0, 0);
    let measured = 0;
    const g = createGrowthEngine({ dataDir: dir, nowFn: () => now, readFocusSec: () => measured });
    g.awaken({ hostName: '林越', templateId: 'builder' });
    const q = g.loadQuests().main[0];

    // 笔记可以证明有产出，但没有连续专注时长。
    g.completeQuest(q.id, { evidenceType: 'check', feynmanPassed: true, note: '使用幂律遗忘曲线计算海马体神经重放窗口' });
    g.completeQuest(q.id, { evidenceType: 'artifact', note: '完成浏览器扩展 JITAI 分心契约即时践行闭环' });
    g.completeQuest(q.id, { evidenceType: 'artifact', note: '实现本地中英双语 BM25 语义记忆检索' });
    g.completeQuest(q.id, { evidenceType: 'artifact', note: '验证超日节律 90 分钟专注负荷提醒阈值' });

    assert.equal(g.getDashboard().chronobiology.ultradianAlert, false);
    const session = g.startSession(q.id, {durationMin: 120}).session;
    now.setMinutes(now.getMinutes() + 81);
    assert.equal(g.getDashboard().chronobiology.continuousFocusMin, 0);
    measured = -1;
    assert.throws(() => g.getDashboard(), /invalid measured focus/);
    measured = 4800;
    const dash = g.getDashboard();
    assert.equal(g.pauseSession(session.sessionId).ok, true);
    assert.equal(g.getDashboard().chronobiology.ultradianAlert, false);
    g.resumeSession(session.sessionId);
    assert.ok(dash.chronobiology);
    assert.equal(dash.chronobiology.currentSlotId, '08-12');
    assert.equal(dash.chronobiology.goldenSlot.id, '08-12');
    assert.equal(dash.chronobiology.isGoldenNow, true);
    assert.equal(dash.chronobiology.ultradianAlert, true);
    assert.ok(dash.chronobiology.continuousFocusMin >= 80);

    // BM25 双语语义检索应精准召回「遗忘曲线 / 海马体」那条成果
    const mems = g.retrieveRelatedMemories('海马体 遗忘曲线 记忆', { limit: 3 });
    assert.ok(mems.length >= 1);
    assert.ok(mems[0].note.includes('幂律遗忘曲线'));

    // SDT 三维内驱力 + 秩序度 + 个人知识星图提取
    assert.ok(dash.telemetry && dash.telemetry.sdt);
    assert.ok(dash.telemetry.sdt.autonomy >= 35 && dash.telemetry.sdt.competence >= 25 && dash.telemetry.sdt.meaning >= 30);
    assert.ok(dash.telemetry.orderIndex >= 10 && dash.telemetry.orderIndex <= 100);
    assert.ok(dash.knowledgeGraph && Array.isArray(dash.knowledgeGraph.nodes) && dash.knowledgeGraph.nodes.length >= 3);
    assert.ok(Array.isArray(dash.knowledgeGraph.edges) && dash.knowledgeGraph.edges.length >= 1);

    // 未来推演（近 7 日速率 + 30 天预测等级 + 今日护签状态）+ Agent memory_search 工具注册
    assert.ok(dash.forecast && dash.forecast.expPerDay > 0);
    assert.ok(dash.forecast.projected30dLevel >= dash.hostLevel);
    assert.equal(dash.forecast.streakRisk.level, 'safe');
    assert.equal(TOOLS.some((t) => t.name === 'memory_search' && t.level === 'read'), true);

    // Bjork 交错学习策略：连续推进同一属性 4 轮后自动建议切换至互补/短板维度
    assert.ok(dash.strategy && dash.strategy.mode === 'interleave');
    assert.ok(dash.strategy.suggestedAttrId && dash.strategy.suggestedAttrId !== q.attrId);

    // Dreyfus 五阶技能模型 + 史官每日纪要幂等铭刻
    assert.ok(dash.profile.attributes.every((a) => a.dreyfusStage && a.dreyfusStage.name));
    const chr1 = g.inscribeDailyChronicle({ title: '2026-12-02 修行纪要', detail: '今日完成四轮深度推进。' });
    const chr2 = g.inscribeDailyChronicle({ title: '2026-12-02 修行纪要', detail: '今日完成四轮深度推进并更新纪要。' });
    assert.equal(chr1.ok, true);
    assert.equal(chr2.entry.id, chr1.entry.id);
    assert.equal(g.getDashboard().chronicle.filter((c) => c.kind === 'daily_synthesis').length, 1);

    // 护签晶盾数据结构 + Obsidian 兼容 Markdown 年鉴导出（含 YAML frontmatter 与 [[概念双链]]）
    assert.ok(dash.insights && dash.insights.freezeShields && typeof dash.insights.freezeShields.available === 'number');
    const alm = g.exportMarkdownAlmanac();
    assert.ok(alm.filename.endsWith('.md'));
    assert.ok(alm.markdown.includes('tags: [StudyGuard'));
    assert.ok(alm.markdown.includes('[['));

    // 上下文最优下一步推荐（超日节律触发时首推生理叹息重置）+ 神经重置每日限领 1 次 +15 EXP
    assert.ok(dash.nextBestAction && dash.nextBestAction.action === 'breathing_reset');
    const scoreBeforeReset = dash.readiness.score;
    const nr1 = g.completeNeuralReset({ method: 'physiological_sigh', durationSec: 54 });
    assert.equal(nr1.ok, true);
    assert.equal(nr1.rewardExp, 15);
    const nr2 = g.completeNeuralReset({ method: 'physiological_sigh', durationSec: 54 });
    assert.equal(nr2.alreadyDoneToday, true);
    assert.equal(nr2.rewardExp, 0);

    // 状态规则估算在完成重置练习后回升 + 属性自带技能生锈追踪字段
    const dashAfterReset = g.getDashboard();
    assert.ok(dashAfterReset.readiness.score > scoreBeforeReset);
    assert.match(dashAfterReset.readiness.label, /^估算/);
    assert.equal(typeof dashAfterReset.profile.attributes[0].rusty, 'boolean');

    assert.equal(g.clearSession(session.sessionId).ok, true);
    // 全自动无感托管结算（未满 25 分不结算；满 25 分自动入账且同秒数不重复结算）
    const apWait = g.settleAmbientBlock({ currentValidSec: 600, blockMin: 25, contextLabel: 'VS Code' });
    assert.equal(apWait.settled, false);
    assert.equal(apWait.progressPct, 40);
    const apDone = g.settleAmbientBlock({ currentValidSec: 1550, blockMin: 25, contextLabel: 'VS Code' });
    assert.equal(apDone.settled, true);
    assert.equal(apDone.eventId, 'auto_deep:2026-12-02:1');
    assert.equal(apDone.rewardExp, 35);
    assert.equal(apDone.rewardMin, 15);
    const apDup = g.settleAmbientBlock({ currentValidSec: 1550, blockMin: 25, contextLabel: 'VS Code' });
    assert.equal(apDup.settled, false);

    // 日常支线零点击自动打卡（匹配学习/进展类日常自动完成，二次调用不重复奖励）
    const ad1 = g.autoCompleteDailies({ currentValidSec: 1850, vitalState: { code: 'optimal' } });
    assert.equal(ad1.ok, true);
    assert.ok(ad1.completed.length >= 1);
    const ad2 = g.autoCompleteDailies({ currentValidSec: 1850, vitalState: { code: 'optimal' } });
    assert.equal(ad2.completed.length, 0);

    // WOOP 障碍预演挂接到 Boss 试炼
    const tr = g.createTrial({
      title: '完成系统 3.0 终极进化',
      obstacle: '遇到复杂架构重构时容易刷手机逃避',
      counterPlan: '如果产生逃避冲动，就先写 1 个最小单元测试',
    });
    assert.equal(tr.ok, true);
    assert.equal(tr.trial.woop.obstacle, '遇到复杂架构重构时容易刷手机逃避');
    assert.equal(tr.trial.woop.plan, '如果产生逃避冲动，就先写 1 个最小单元测试');

    // 主线零空窗自动续接：清空主线后自动从当前阶段试炼提炼下一步主线，完成该主线自动联动点亮试炼节点
    for (const mq of g.loadQuests().main) g.deleteQuest(mq.id);
    const rep = g.autoReplenishMainQuest({ flowChannel: { recommendedMin: 25 } });
    assert.equal(rep.ok, true);
    assert.equal(rep.created, true);
    assert.ok(rep.item.title.includes('试炼推进'));
    const doneTrialQuest = g.completeQuest(rep.item.id, {
      evidenceType: 'artifact',
      note: '完成阶段试炼第一个节点的前期准备与核心拆解工作',
    });
    assert.ok(doneTrialQuest.trialMatch && doneTrialQuest.trialMatch.candidate);
    assert.equal(doneTrialQuest.trialMatch.candidate.status, 'pending');
    assert.equal(g.getDashboard().trials[0].steps[0].done, false);
    const confirmed = g.resolveTrialMatch(doneTrialQuest.trialMatch.candidate.id, { action: 'confirm' });
    assert.equal(confirmed.ok, true);
    assert.equal(confirmed.advance.ok, true);
    assert.equal(g.getDashboard().trials[0].steps[0].done, true);
    const dashFinal = g.getDashboard();
    assert.ok(dashFinal.todayAutoStats && dashFinal.todayAutoStats.ambientBlocks >= 1);

    // 习惯回路自动重塑：针对高频分心源自动铸造定向 If-Then 契约且同域名不重复铸造
    const fg1 = g.autoForgeDistractionProtocol('www.bilibili.com');
    assert.equal(fg1.forged, true);
    assert.equal(fg1.protocol.autoForged, true);
    assert.ok(fg1.protocol.ifTrigger.includes('bilibili.com'));
    const fg2 = g.autoForgeDistractionProtocol('bilibili.com');
    assert.equal(fg2.forged, false);

    // Kahneman 规划谬误校准器 + 多引擎共振增益（黄金窗 + 深度心流护盾自动激活 +15% 共振，并真实加成无感结算 EXP）
    const dashBuff = g.getDashboard({ vitalState: { code: 'optimal' }, attentionCoherence: { status: 'deep', switches30m: 0 } });
    assert.ok(dashBuff.calibration && typeof dashBuff.calibration.biasRatio === 'number');
    assert.ok(dashBuff.activeBuffs && dashBuff.activeBuffs.list.some((b) => b.id === 'golden-flow'));
    assert.ok(dashBuff.activeBuffs.totalBonusPct >= 15);
    const apBoost = g.settleAmbientBlock({ currentValidSec: 3100, blockMin: 25, synergyMult: 1.2 });
    assert.equal(apBoost.settled, true);
    assert.equal(apBoost.rewardExp, 42);

    // Git 提交实证自动结算（首轮建立基线不追溯，新 commit 自动入账，重复 hash 幂等忽略）
    const gitBase = g.settleGitCommit({ hash: 'aaaaaaa11111', message: 'init commit' });
    assert.equal(gitBase.baselineSet, true);
    assert.equal(gitBase.settled, false);
    const gitNew = g.settleGitCommit({ hash: 'bbbbbbb22222', message: 'feat: 完成核心引擎', synergyMult: 1.1 });
    assert.equal(gitNew.settled, true);
    assert.equal(gitNew.rewardExp, 44);
    assert.equal(gitNew.rewardMin, 15);
    const gitDup = g.settleGitCommit({ hash: 'bbbbbbb22222', message: 'feat: 完成核心引擎' });
    assert.equal(gitDup.settled, false);

    // 外部 Agent 协议/试炼工具注册 + 境界突破自动铭刻编年史
    assert.equal(TOOLS.some((t) => t.name === 'protocol_create' && t.level === 'write'), true);
    assert.equal(TOOLS.some((t) => t.name === 'trial_create' && t.level === 'write'), true);
    for (const a of g.getProfile().attributes) g.addAttributeExp(a.id, 300, '冲刺突破');
    const dashBreak = g.getDashboard();
    assert.ok(dashBreak.hostLevel >= 3);
    assert.ok(dashBreak.chronicle.some((c) => c.kind === 'realm' && c.title.includes('境界突破')));

    // 零选择智能属性语义路由（无需手动选下拉框）
    const autoVitalQuest = g.createQuest({ title: '去公园跑步拉伸 20 分钟', attrId: 'auto' });
    assert.equal(autoVitalQuest.attrId, 'vitality');
    const autoWriteQuest = g.createQuest({ title: '撰写一篇技术复盘总结文章', attrId: 'auto' });
    assert.equal(autoWriteQuest.attrId, 'writing');

    // 系统自我进化内核：自动锁定实证黄金窗、递增基因代次 Gen 2 并写入可审计进化日志与编年史
    const evo = g.evolveSystem({ force: true, attentionCoherence: { status: 'fragmented', switches30m: 5 } });
    assert.equal(evo.ok, true);
    assert.equal(evo.evolved, true);
    assert.equal(evo.generation, 2);
    assert.ok(evo.genome.preferredGoldenSlot.includes('08-12'));
    assert.equal(evo.genome.focusSensitivity, 1.15);
    const dashEvo = g.getDashboard();
    assert.equal(dashEvo.genome.generation, 2);
    assert.ok(dashEvo.evolutions.length >= 1);
    assert.ok(dashEvo.chronicle.some((c) => c.kind === 'evolution' && c.title.includes('Gen 2')));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('growth v3: dual-track growth coins, anti-inflation overflow, custom reward shop, flow crit and gentle dormancy', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-growth-econ-'));
  try {
    let now = new Date(2026, 11, 2, 10, 0, 0);
    const g = createGrowthEngine({ dataDir: dir, nowFn: () => now });
    g.awaken({ hostName: '林越', templateId: 'builder' });
    const main = g.loadQuests().main[0];

    // 1. 口头勾选（self_report）绝不获得成长币，也绝不触发暴击
    const sr = g.completeQuest(main.id, { evidenceType: 'process', note: '', forceCrit: true });
    assert.equal(sr.trustTier, 'self_report');
    assert.equal(sr.rewardCoins, 0);
    assert.equal(sr.crit, false);
    assert.equal(g.getDashboard().coins, 0);

    // 2. 防通胀双轨转换：当娱乐预算余量达到 175 分（距 180 软上限仅剩 5 分），20 分奖励拆为 5 分预算 + 15 分溢出 × 2 = +30 溢出成长币
    const ov = g.completeQuest(main.id, {
      evidenceType: 'artifact',
      note: '完整实现防通胀双轨经济模型与单元测试验证闭环',
      remainMin: 175,
      forceCrit: false,
    });
    assert.equal(ov.ok, true);
    assert.equal(ov.rewardMin, 5);
    assert.equal(ov.overflowMin, 15);
    assert.equal(ov.overflowCoins, 30);
    assert.ok(ov.rewardCoins >= 40); // baseCoins + 30 overflowCoins

    // 3. 高成色费曼验证 + 心流暴击（forceCrit: true -> 1.5x EXP + 15 暴击成长币）
    const critRes = g.completeQuest(main.id, {
      evidenceType: 'check',
      feynmanPassed: true,
      note: '用费曼法讲清双轨成长币如何防止娱乐预算通胀并保持动机新鲜感',
      remainMin: 180,
      forceCrit: true,
    });
    assert.equal(critRes.crit, true);
    assert.equal(critRes.rewardMin, 0); // 已满软上限，全部预算转成长币
    assert.ok(critRes.overflowMin > 0);
    assert.ok(critRes.rewardExp >= 70); // 40 * 1.2 * 1.5 = 72
    assert.ok(critRes.rewardCoins >= 60);

    // 4. 现实奖励商店：上架、余额不足拦截、余额充足兑换并持久化、删除
    const added = g.addShopItem({ title: '买一杯手冲耶加雪菲', costCoins: 50, note: '无罪恶感犒劳' });
    assert.equal(added.ok, true);
    const expensive = g.addShopItem({ title: '升级 4K 显示器', costCoins: 5000 });
    const failRedeem = g.redeemShopItem(expensive.item.id);
    assert.equal(failRedeem.ok, false);
    assert.ok(failRedeem.error.includes('成长币不足'));

    const coinsBefore = g.getDashboard().coins;
    const okRedeem = g.redeemShopItem(added.item.id);
    assert.equal(okRedeem.ok, true);
    assert.equal(okRedeem.coins, coinsBefore - 50);

    // 重新实例化验证 coins / shop / shopLog 持久化无丢失
    const gReload = createGrowthEngine({ dataDir: dir, nowFn: () => now });
    const dashReload = gReload.getDashboard();
    assert.equal(dashReload.coins, coinsBefore - 50);
    assert.ok(dashReload.shopLog.some((x) => x.title === '买一杯手冲耶加雪菲'));
    assert.equal(gReload.deleteShopItem(expensive.item.id).ok, true);

    // 5. 温和惯性休眠：推进时间 4 天无新留痕 -> dormant = true 且 activeBuffs.expMultiplier = 1；补做 1 轮立即唤醒
    now = new Date(2026, 11, 6, 10, 0, 0);
    const dashDormant = g.getDashboard();
    assert.equal(dashDormant.dormancy.dormant, true);
    assert.equal(dashDormant.dormancy.daysIdle, 4);
    assert.equal(dashDormant.activeBuffs.dormant, true);
    assert.equal(dashDormant.activeBuffs.expMultiplier, 1);

    // 完成 1 轮真实推进立即唤醒，不扣任何旧账
    g.completeQuest(main.id, { evidenceType: 'artifact', note: '周末归来推进 15 分钟重新唤醒系统共鸣增益', forceCrit: false });
    const dashAwake = g.getDashboard();
    assert.equal(dashAwake.dormancy.dormant, false);
    assert.equal(dashAwake.dormancy.daysIdle, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('growth v3: trajectory sandbox, cross-domain epiphany bridges, JITAI relapse radar and hidden quest', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-growth-novel-'));
  try {
    // 设定为深夜 22:30 以便验证 JITAI 心魔雷达高危预警
    const now = new Date(2026, 11, 3, 22, 30, 0);
    const g = createGrowthEngine({ dataDir: dir, nowFn: () => now });
    g.awaken({ hostName: '林越', templateId: 'builder' });

    const qShip = g.createQuest({ kind: 'main', title: '架构重构微服务网关', attrId: 'shipping', rewardExp: 40 });
    const qWrite = g.createQuest({ kind: 'main', title: '撰写认知心理学笔记', attrId: 'writing', rewardExp: 40 });

    // 在两个不同属性下沉淀互不相连的概念，形成 Burt 结构洞
    g.completeQuest(qShip.id, { evidenceType: 'artifact', note: '使用微服务网关隔离流量并实现熔断降级保护机制', forceCrit: false });
    g.completeQuest(qWrite.id, { evidenceType: 'artifact', note: '用间隔重复遗忘曲线优化海马体长期记忆提取效率', forceCrit: false });

    const dash = g.getDashboard({
      vitalState: { code: 'low-energy', label: '精力偏低', reason: '睡眠不足 5.5 小时' },
      attentionCoherence: { status: 'fragmented', switches30m: 6, label: '注意力碎片化' },
    });

    // 1. 未来分岔沙盘（3 分支推演）
    assert.ok(dash.trajectorySandbox && dash.trajectorySandbox.branches.length === 3);
    const [base, comp, drift] = dash.trajectorySandbox.branches;
    assert.ok(comp.dailyExp > base.dailyExp && base.dailyExp > drift.dailyExp);
    assert.ok(comp.daysToNextRealm <= base.daysToNextRealm);
    assert.ok(comp.lv90 >= comp.lv30);

    // 2. 跨界顿悟引擎（结构洞检测 + 洞察结算）
    assert.ok(Array.isArray(dash.epiphanyBridges) && dash.epiphanyBridges.length >= 1);
    const b0 = dash.epiphanyBridges[0];
    assert.notEqual(b0.attrA, b0.attrB);
    const tooShort = g.completeEpiphanyBridge({ conceptA: b0.conceptA, conceptB: b0.conceptB, attrA: b0.attrA, attrB: b0.attrB, insightNote: '太短了' });
    assert.equal(tooShort.ok, false);
    const coinsBefore = dash.coins;
    const epiOk = g.completeEpiphanyBridge({
      conceptA: b0.conceptA,
      conceptB: b0.conceptB,
      attrA: b0.attrA,
      attrB: b0.attrB,
      insightNote: '把网关熔断降级的背压思想迁移到记忆复习队列中，避免认知过载导致全盘崩溃',
    });
    assert.equal(epiOk.ok, true);
    assert.equal(epiOk.rewardExp, 45);
    assert.equal(epiOk.rewardCoins, 25);
    assert.equal(epiOk.coins, coinsBefore + 25);
    assert.ok(g.getDashboard().chronicle.some((c) => c.kind === 'epiphany'));

    // 3. JITAI 心魔雷达预警（深夜 + 低精力 + 切屏碎片化 -> critical）
    assert.ok(dash.relapseRadar);
    assert.equal(dash.relapseRadar.level, 'critical');
    assert.ok(dash.relapseRadar.hazardScore >= 68);
    assert.ok(dash.relapseRadar.triggers.length >= 2);
    assert.ok(dash.relapseRadar.countermeasure && dash.relapseRadar.countermeasure.action !== 'none');

    // 4. 隐藏任务动态触发与每日幂等接取
    assert.ok(dash.hiddenQuest && dash.hiddenQuest.available === true);
    const acc1 = g.acceptHiddenQuest({ attentionCoherence: { status: 'fragmented', switches30m: 6 } });
    assert.equal(acc1.ok, true);
    assert.equal(acc1.event.isHiddenQuest, true);
    const acc2 = g.acceptHiddenQuest();
    assert.equal(acc2.ok, false);

    // 5. 天命流派与三阶技能树、元认知个人法则、行为节律估算
    const dashDeep = g.getDashboard({
      quotaSummary: { todaySpentSec: 600, remainMin: 80 },
      attentionCoherence: { status: 'deep', switches30m: 0, label: '深度零切屏' },
    });
    assert.ok(dashDeep.archetype && dashDeep.archetype.name && dashDeep.archetype.skillTree.length === 3);
    assert.equal(dashDeep.archetype.skillTree[0].unlocked, true); // 3+ artifacts unlocked Tier 1
    assert.ok(dashDeep.cognitiveFingerprint && dashDeep.cognitiveFingerprint.laws.length === 3);
    assert.ok(dashDeep.dopamineBaseline && dashDeep.dopamineBaseline.state === 'high-sensitivity' && dashDeep.dopamineBaseline.score >= 85);
    assert.equal(dashDeep.dopamineBaseline.label, '估算偏高');
    assert.match(dashDeep.dopamineBaseline.calibrationNote, /非生理测量/);

    const dashMinuteFallback = g.getDashboard({ quotaSummary: { todaySpentSec: null, spentMin: 120 } });
    assert.ok(dashMinuteFallback.dopamineBaseline.factors.includes('今日娱乐消耗较高 (120 分)'));

    const dashOver = g.getDashboard({
      quotaSummary: { todaySpentSec: 7200, remainMin: 10 },
      attentionCoherence: { status: 'fragmented', switches30m: 8, label: '碎片化' },
    });
    assert.equal(dashOver.dopamineBaseline.state, 'overstimulated');
    assert.ok(dashOver.dopamineBaseline.score < 55);
    assert.match(dashOver.dopamineBaseline.advice, /不是多巴胺测量/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('growth v3: proactive time-deadline auto-fail and watch sleep auto-adjudication on trials', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-growth-adjudicate-'));
  try {
    // 19:20 立下「规律作息」试炼：23：00 前休息 + 6：00起
    let now = new Date(2026, 11, 3, 19, 20, 0);
    const g = createGrowthEngine({ dataDir: dir, nowFn: () => now });
    g.awaken({ hostName: '林越', templateId: 'general' });

    const created = g.createTrial({
      title: '规律作息',
      attrId: 'vitality',
      steps: ['23：00 前休息', '6：00起'],
    });
    assert.equal(created.ok, true);
    const [sleepStep, wakeStep] = created.trial.steps;

    // 19:25 刚立下不久，绝不能误判次日 6:00起 超时失败
    now = new Date(2026, 11, 3, 19, 25, 0);
    const adjEarly = g.adjudicateTimedGoals({ pcIdleSec: 5 });
    assert.equal(adjEarly.failed.length, 0);
    assert.equal(adjEarly.passed.length, 0);

    // 23:20 过点仍在活跃用机（pcIdleSec: 15）-> 「23：00 前休息」自动判定超时失败
    now = new Date(2026, 11, 3, 23, 20, 0);
    const adjLatePc = g.adjudicateTimedGoals({ pcIdleSec: 15 });
    assert.equal(adjLatePc.failed.length, 1);
    assert.equal(adjLatePc.failed[0].stepId, sleepStep.id);
    assert.equal(g.getDashboard().trials[0].steps[0].failed, true);

    // 重置「23：00 前休息」，模拟次日 06:08 手表回传睡眠铁证（7.3h，估算 22:50 入睡，06:08 苏醒）
    now = new Date(2026, 11, 3, 20, 0, 0);
    assert.equal(g.resetTrialStep(created.trial.id, sleepStep.id).ok, true);

    now = new Date(2026, 11, 4, 6, 8, 0);
    const watchGoodSleep = {
      capturedAt: now.toISOString(),
      metrics: { sleep: { hours: 7.3, score: 86, state: 0 } },
      metricMeta: { sleep: { quality: 'ok', stale: false, measuredAt: now.toISOString() } },
    };
    const pass1 = g.adjudicateTimedGoals({ watchLatest: watchGoodSleep, pcIdleSec: 600 });
    assert.equal(pass1.passed.length, 1);
    assert.equal(pass1.passed[0].stepId, sleepStep.id);

    const pass2 = g.adjudicateTimedGoals({ watchLatest: watchGoodSleep, pcIdleSec: 600 });
    assert.equal(pass2.passed.length, 1);
    assert.equal(pass2.passed[0].stepId, wakeStep.id);
    const dashCleared = g.getDashboard();
    assert.equal(dashCleared.trials[0].status, 'cleared');
    assert.equal(dashCleared.trials[0].steps[1].autoVerified, true);

    // 验证手表检测到 07:30 才睡醒时，「6：00起」自动判定超时失败
    now = new Date(2026, 11, 4, 21, 0, 0);
    const tr2 = g.createTrial({ title: '早起挑战', attrId: 'vitality', steps: ['6:00起'] });
    now = new Date(2026, 11, 5, 7, 30, 0);
    const watchLateWake = {
      capturedAt: now.toISOString(),
      metrics: { sleep: { hours: 7.5, score: 80, state: 0 } },
      metricMeta: { sleep: { quality: 'ok', stale: false, measuredAt: now.toISOString() } },
    };
    const failWake = g.adjudicateTimedGoals({ watchLatest: watchLateWake, pcIdleSec: 30 });
    assert.equal(failWake.failed.length, 1);
    assert.ok(failWake.failed[0].reason.includes('07:30'));
    assert.equal(g.getDashboard().trials.find((t) => t.id === tr2.trial.id).steps[0].failed, true);

    // 验证事前 30 分钟预警 + 摄像头离座铁证自动通过「离开屏幕活动 15 分钟」 + 手表压力回落自动通过减压事件
    now = new Date(2026, 11, 5, 22, 30, 0);
    g.createTrial({ title: '早睡计划', attrId: 'vitality', steps: ['23:00前休息'] });
    const warnRes = g.adjudicateTimedGoals({ pcIdleSec: 10 });
    assert.ok(warnRes.warnings.length >= 1);
    assert.equal(warnRes.warnings[0].minutesLeft, 30);

    // 摄像头监测离座 16 分钟 -> 自动裁决通过「离开屏幕活动 15 分钟」日常支线
    g.createQuest({ kind: 'daily', title: '离开屏幕活动 15 分钟', attrId: 'vitality', estMin: 15 });
    now = new Date(now.getTime() + 16 * 60_000);
    const camPass = g.adjudicateTimedGoals({ pcIdleSec: 60, cameraAwaySec: 960 });
    assert.ok(camPass.passed.some((x) => x.scope === 'daily' && x.reason.includes('视觉离座铁证')));

    // 手表触发减压事件后，2 分钟后压力回落至 32 -> 自动判定减压完成
    g.syncVitalEvents({ code: 'high-stress', label: '压力偏高', reason: '压力 72' });
    now = new Date(now.getTime() + 2 * 60_000);
    const watchCalm = {
      capturedAt: now.toISOString(),
      metrics: { stress: 32, hr: 70 },
      metricMeta: {
        stress: { quality: 'ok', stale: false, measuredAt: now.toISOString() },
        hr: { quality: 'ok', stale: false, measuredAt: now.toISOString() },
      },
    };
    const stressPass = g.adjudicateTimedGoals({ watchLatest: watchCalm, pcIdleSec: 10 });
    assert.ok(stressPass.passed.some((x) => x.scope === 'event' && x.reason.includes('压力与心率已平稳回落')));

    // 验证：23:20 关了电脑但在床上刷手机（mobileRecentSec: 240）-> 仍自动判定早睡失败
    now = new Date(2026, 11, 5, 23, 20, 0);
    const mobFail = g.adjudicateTimedGoals({ pcIdleSec: 3600, mobileRecentSec: 240 });
    assert.ok(mobFail.failed.some((x) => x.reason.includes('仍在刷手机')));

    // 验证：浏览器深度阅读自动萃取入知识星图（同日同页幂等）
    const cap1 = g.capturePassiveStudy({ title: 'FSRS-4.5 间隔重复记忆算法论文精读', url: 'https://example.com/fsrs', tags: ['FSRS', '记忆算法'], dwellMin: 15 });
    assert.equal(cap1.ok, true);
    assert.equal(cap1.rewardExp, 15);
    assert.equal(cap1.rewardCoins, 8);
    const cap2 = g.capturePassiveStudy({ title: 'FSRS-4.5 间隔重复记忆算法论文精读', url: 'https://example.com/fsrs', tags: ['FSRS'], dwellMin: 18 });
    assert.equal(cap2.duplicate, true);

    // 验证：连续静置 4 天零推进的主线自动降阻为 10 分钟微启动
    const stalled = g.createQuest({ kind: 'main', title: '啃下编译原理龙书第三章', estMin: 35 });
    now = new Date(2026, 11, 10, 10, 0, 0);
    const rescueRes = g.adjudicateTimedGoals({ pcIdleSec: 10 });
    assert.ok(rescueRes.rescues.some((r) => r.id === stalled.id));
    assert.equal(g.loadQuests().main.find((m) => m.id === stalled.id).estMin, 10);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('growth v3 regression: attribute levelup chronicle is preserved after completeQuest', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-levelup-'));
  try {
    const g = createGrowthEngine({ dataDir: dir, nowFn: () => new Date(2026, 11, 2, 1, 30, 0) });
    const q = g.createQuest({
      kind: 'main',
      title: '突破第一阶',
      attrId: 'craft',
      rewardMin: 15,
      rewardExp: 120,
    });
    const done = g.completeQuest(q.id, {
      evidenceType: 'artifact',
      note: '完成核心模块重构并验证全部单元测试通过',
      forceCrit: false,
    });
    assert.equal(done.ok, true);
    assert.equal(done.attrResult.leveledUp, true);
    const reloaded = g.loadQuests();
    assert.ok(reloaded.chronicle.some((c) => c.kind === 'levelup'), 'levelup chronicle must not be overwritten');
    assert.ok(reloaded.feed.some((f) => f.kind === 'levelup'), 'levelup feed must not be overwritten');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('daily briefing uses gentle night copy after midnight', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-growth-night-briefing-'));
  try {
    const g = createGrowthEngine({ dataDir: dir, nowFn: () => new Date(2026, 11, 6, 1, 30, 0) });
    const briefing = g.getDashboard().dailyBriefing;
    assert.equal(briefing.heading, '夜间轻量复盘');
    assert.match(briefing.body, /夜深了/);
    assert.match(briefing.body, /先休息，醒来后再继续/);
    assert.doesNotMatch(briefing.body, /保住连击/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('morning briefing keeps the main quest in the headline and avoids repeating it in the advice', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-growth-morning-briefing-'));
  try {
    const g = createGrowthEngine({ dataDir: dir, nowFn: () => new Date(2026, 11, 6, 10, 30, 0) });
    const quest = g.createQuest({ kind: 'main', title: '拆解认知科学论文', attrId: 'craft' });
    const dashboard = g.getDashboard();

    assert.equal(dashboard.dailyBriefing.heading, '晨间启动协议');
    assert.match(dashboard.nextBestAction.title, /拆解认知科学论文/);
    assert.match(dashboard.dailyBriefing.body, /开始一轮专注，拆出第一步/);
    assert.doesNotMatch(dashboard.dailyBriefing.body, /拆解认知科学论文/);
    assert.equal(quest.title, '拆解认知科学论文');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('day briefing avoids repeating the main quest and gives an accurate next step', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-growth-day-briefing-'));
  try {
    const g = createGrowthEngine({ dataDir: dir, nowFn: () => new Date(2026, 11, 6, 12, 30, 0) });
    const quest = g.createQuest({ kind: 'main', title: '今日目标标题', attrId: 'craft' });
    const withMain = g.getDashboard().dailyBriefing.body;

    assert.match(withMain, /今日主线待启动/);
    assert.match(withMain, /开始专注后将同步手表倒计时/);
    assert.doesNotMatch(withMain, /今日目标标题|▶ 推进/);

    for (const main of g.loadQuests().main) assert.equal(g.deleteQuest(main.id).ok, true);
    const withoutMain = g.getDashboard().dailyBriefing.body;
    assert.match(withoutMain, /今日尚未设定主线/);
    assert.match(withoutMain, /新主线/);
    assert.doesNotMatch(withoutMain, /同步手表倒计时/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('autoCompleteDailies settles sleep daily from watch sleep hours even when daytime vitalState is high-stress', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-growth-sleep-daily-'));
  try {
    const g = createGrowthEngine({ dataDir: dir, nowFn: () => new Date('2026-12-05T12:00:00+08:00') });
    const res = g.autoCompleteDailies({
      currentValidSec: 0,
      vitalState: { code: 'high-stress', label: '心率偏高' },
      watchSleep: { hours: 9.28, score: 88, measuredAt: '2026-12-05T03:45:48.000Z', stale: false },
      remainMin: 130,
    });
    assert.equal(res.ok, true);
    assert.equal(res.completed.length, 1);
    assert.equal(res.completed[0].id, 'daily_sleep');
    assert.match(res.completed[0].reason, /9\.3 小时/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('main quest nextStep persists independently from ambient/git auto notes and completeQuest returns 3-layer receipt', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-growth-receipt-'));
  try {
    const g = createGrowthEngine({ dataDir: dir, nowFn: () => new Date('2026-12-06T20:10:00+08:00') });
    const quest = g.createQuest({
      kind: 'main',
      title: '拆解表格报告工作流',
      attrId: 'craft',
      nextStep: '下次先核对日期清洗边界用例',
    });
    assert.equal(quest.nextStep, '下次先核对日期清洗边界用例');

    // 无感推进与 Git 留痕更新 lastNote，但绝不覆盖用户确认的 nextStep
    const ambient = g.settleAmbientBlock({ currentValidSec: 1500, blockMin: 25, contextLabel: 'VS Code 写脚本' });
    assert.equal(ambient.settled, true);
    g.settleGitCommit({ hash: '1111111', message: 'init baseline' });
    g.settleGitCommit({ hash: '2222222', message: 'feat: add date cleaner' });
    const afterAuto = g.loadQuests().main.find((item) => item.id === quest.id);
    assert.equal(afterAuto.nextStep, '下次先核对日期清洗边界用例');
    assert.match(afterAuto.lastNote, /2222222/);

    // 结算返回投入 / 产出 / 掌握三层回执并更新用户断点
    const done = g.completeQuest(quest.id, {
      evidenceType: 'artifact',
      note: '完成两种日期格式清洗并输出分组汇总表',
      nextStep: '明天换一份陌生字段表做迁移复测',
      sessionValidSec: 1200,
      feynmanPassed: false,
      forceCrit: false,
    });
    assert.equal(done.ok, true);
    assert.equal(done.item.nextStep, '明天换一份陌生字段表做迁移复测');
    assert.equal(done.receipt.input.source, 'os_valid_time');
    assert.equal(done.receipt.input.validSec, 1200);
    assert.equal(done.receipt.output.confirmed, true);
    assert.equal(done.receipt.mastery.status, 'unverified');
    assert.match(done.receipt.mastery.summary, /待验证/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('trial title matches remain candidates until confirmed and can be corrected or rejected', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-growth-trial-match-'));
  try {
    const g = createGrowthEngine({ dataDir: dir, nowFn: () => new Date('2026-12-06T20:10:00+08:00') });
    const firstTrial = g.createTrial({ title: '报告项目', steps: ['校验日期清洗边界', '输出汇总报告'] }).trial;
    const secondTrial = g.createTrial({ title: '测试项目', steps: ['建立回归测试'] }).trial;
    const quest = g.createQuest({ kind: 'main', title: '校验日期清洗边界', attrId: 'craft' });
    const result = g.completeQuest(quest.id, {
      evidenceType: 'artifact',
      note: '完成日期清洗并记录边界结果，供后续验证使用',
      sessionValidSec: 1200,
      forceCrit: false,
    });
    const candidate = result.trialMatch.candidate;
    assert.equal(candidate.status, 'pending');
    assert.equal(g.getDashboard().trials.find((trial) => trial.id === firstTrial.id).steps[0].done, false);
    assert.equal(result.receipt.mastery.status, 'candidate_trial_match');
    assert.match(result.receipt.mastery.summary, /不代表技能掌握/);

    const corrected = g.resolveTrialMatch(candidate.id, {
      action: 'correct',
      trialId: secondTrial.id,
      stepId: secondTrial.steps[0].id,
    });
    assert.equal(corrected.candidate.status, 'corrected');
    assert.equal(g.getDashboard().trials.find((trial) => trial.id === firstTrial.id).steps[0].done, false);
    assert.equal(g.getDashboard().trials.find((trial) => trial.id === secondTrial.id).steps[0].done, true);
    const stored = g.loadQuests().artifacts.find((artifact) => artifact.id === result.artifact.id);
    assert.equal(stored.receipt.mastery.status, 'trial_association_confirmed');
    assert.match(stored.receipt.mastery.summary, /不等同于技能掌握/);

    const rejectedQuest = g.createQuest({ kind: 'main', title: '输出汇总报告', attrId: 'craft' });
    const rejectedResult = g.completeQuest(rejectedQuest.id, {
      evidenceType: 'artifact',
      note: '整理报告相关内容，添加说明和可复核的输出记录',
      sessionValidSec: 1200,
      forceCrit: false,
    });
    const rejected = g.resolveTrialMatch(rejectedResult.trialMatch.candidate.id, { action: 'reject' });
    assert.equal(rejected.candidate.status, 'rejected');
    assert.equal(g.getDashboard().trials.find((trial) => trial.id === firstTrial.id).steps[1].done, false);
    assert.throws(() => g.resolveTrialMatch(rejectedResult.trialMatch.candidate.id, { action: 'guess' }), { name: 'TypeError' });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('dormancy offers one non-punitive 10-minute re-entry task and exposes current reward rules', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-growth-reentry-'));
  let now = new Date('2026-12-01T10:00:00Z');
  try {
    const g = createGrowthEngine({ dataDir: dir, nowFn: () => new Date(now) });
    const quest = g.createQuest({ kind: 'main', title: '整理项目说明', attrId: 'craft' });
    g.completeQuest(quest.id, {
      evidenceType: 'artifact',
      note: '完成项目说明并保存清晰可复核的交付记录',
      sessionValidSec: 1200,
      forceCrit: false,
    });
    now = new Date('2026-12-06T10:00:00Z');
    const dashboard = g.getDashboard();
    assert.equal(dashboard.dormancy.dormant, true);
    assert.deepEqual(dashboard.reentry, { available: true, taskMinutes: 10, reason: dashboard.dormancy.message });
    assert.equal(dashboard.readiness.computedAt, now.toISOString());
    assert.equal(dashboard.rewardRules.verifiedBudgetMultiplier, 1);
    assert.equal(dashboard.rewardRules.masteryBudgetMultiplier, 1.2);
    assert.equal(dashboard.rewardRules.overflowCoinsPerMinute, 2);
    g.updateProfile({ rules: { budgetSoftCapMin: 20 } });
    assert.equal(g.getDashboard().rewardRules.budgetSoftCapMin, 30);

    const first = g.createReentryQuest();
    const second = g.createReentryQuest();
    assert.equal(first.ok, true);
    assert.equal(first.item.estMin, 10);
    assert.equal(first.item.rewardMin, 0);
    assert.match(first.item.lastNote, /不用补赶过去的天数/);
    assert.equal(second.alreadyExists, true);
    assert.equal(second.item.id, first.item.id);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('pending trial matches survive the resolved-history cap and stale-step confirmation can finish idempotently', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-growth-trial-retention-'));
  try {
    const g = createGrowthEngine({ dataDir: dir, nowFn: () => new Date('2026-12-06T20:10:00Z') });
    const trial = g.createTrial({ title: '候选保留测试', steps: ['核对持久化关联', '检查最终结果'] }).trial;
    const quests = g.loadQuests();
    quests.trialMatches = Array.from({ length: 200 }, (_, index) => ({
      id: `pending_${index}`,
      status: 'pending',
      artifactId: '',
      sourceTitle: `旧候选 ${index}`,
      selectedTrialId: trial.id,
      selectedStepId: trial.steps[0].id,
      choices: [],
    }));
    writeFileSync(path.join(dir, 'quests.json'), JSON.stringify(quests));

    const quest = g.createQuest({ kind: 'main', title: '核对持久化关联', attrId: 'craft' });
    const result = g.completeQuest(quest.id, {
      evidenceType: 'artifact',
      note: '检查关联持久化并记录一条可独立复核的工作成果',
      sessionValidSec: 1200,
      forceCrit: false,
    });
    assert.equal(g.loadQuests().trialMatches.length, 201);
    assert.equal(g.resolveTrialMatch('pending_0', { action: 'reject' }).ok, true);

    const matchId = result.trialMatch.candidate.id;
    const afterLegacyCrash = g.loadQuests();
    afterLegacyCrash.trials.find((item) => item.id === trial.id).steps[0].done = true;
    writeFileSync(path.join(dir, 'quests.json'), JSON.stringify(afterLegacyCrash));
    const retried = g.resolveTrialMatch(matchId, { action: 'confirm' });
    assert.equal(retried.ok, true);
    assert.equal(retried.candidate.status, 'confirmed');
    assert.equal(retried.advance.alreadyDone, true);
    assert.equal(retried.advance.rewardExp, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

function decisionTimerFixture(t) {
  const dataDir = mkdtempSync(path.join(os.tmpdir(), 'sg-claimed-session-'));
  t.after(() => rmSync(dataDir, { recursive: true, force: true }));
  const nowFn = () => new Date('2026-12-01T10:00:00Z');
  const engine = createGrowthEngine({ dataDir, nowFn });
  const task = engine.createQuest({ kind: 'main', title: 'synthetic private title' });
  const file = path.join(dataDir, 'quests.json');
  const read = () => JSON.parse(readFileSync(file, 'utf8'));
  const options = { durationMin: 5, decisionClaimId: 'a1'.repeat(16), decisionCheck: () => true };
  return { engine, dataDir, nowFn, file, read, id: task.id, options };
}

test('decision timer: pre-commit interruption, invalid claims and stale snapshots never overwrite a competing start', (t) => {
  const { engine, file, read, id, options } = decisionTimerFixture(t);
  const initial = readFileSync(file, 'utf8');
  for (const patch of [
    { source: 'automatic' }, { durationMin: 6 }, { decisionCheck: undefined },
    { decisionCheck: () => false }, { decisionCheck: () => 'yes' },
    { decisionClaimId: undefined }, { decisionClaimId: 'invalid' }, { decisionClaimId: 'A'.repeat(32) },
  ]) {
    assert.equal(engine.startSession(id, { ...options, ...patch }).error, 'decision_unavailable');
  }
  assert.throws(() => engine.startSession(id, {
    ...options, decisionCheck() { throw Error('before write'); },
  }), /before write/);
  assert.equal(readFileSync(file, 'utf8'), initial);
  const result = engine.startSession(id, {
    ...options, decisionCheck() { return engine.startSession(id, { durationMin: 5 }).ok; },
  });
  assert.equal(result.error, 'decision_unavailable');
  const q = read();
  assert.equal(q.sessionStarts.length, 1);
  assert.equal(q.activeSession.sessionId, q.sessionStarts[0].sessionId);
  assert.equal(q.activeSession.decisionTimerOnly, undefined);
  assert.equal(q.sessionStarts[0].decisionClaimHash, undefined);
  assert.equal(engine.startSession(id, options).error, 'decision_unavailable');
  assert.deepEqual(read(), q);
});

test('decision timer: interrupted after JSON rename leaves one private digest, no settlement or replay', (t) => {
  const { engine, dataDir, nowFn, read, id, options } = decisionTimerFixture(t);
  const before = read();
  const interrupted = createGrowthEngine({
    dataDir, nowFn,
    stateDb: { setJson() { throw Error('mirror unavailable'); } },
    log() { throw Error('after authoritative write'); },
  });
  assert.throws(() => interrupted.startSession(id, options), /after authoritative write/);
  const saved = read();
  const { sessionId, startedAt, endAt } = saved.activeSession;
  assert.equal(saved.activeSession.decisionTimerOnly, true);
  assert.equal(saved.activeSession.estMin, 5);
  assert.equal(Date.parse(endAt) - Date.parse(startedAt), 300000);
  assert.deepEqual(saved.sessionStarts, [{
    sessionId, startedAt, source: 'user', decisionTimerOnly: true, estMin: 5,
    decisionClaimHash: createHash('sha256').update(options.decisionClaimId).digest('hex'),
  }]);
  assert.equal(JSON.stringify(saved).includes(options.decisionClaimId), false);
  assert.equal(saved.activeSession.decisionClaimHash, undefined);
  assert.equal(engine.settleSession({ sessionId }).error, 'timer_only');
  const expiry = engine.settleExpiredSession({ nowMs: Date.parse(endAt), currentValidSec: 300 });
  assert.equal(expiry.settled, false);
  assert.equal(expiry.reason, 'timer_only');
  assert.equal(engine.startSession(id, options).error, 'decision_unavailable');
  assert.equal(read().activeSession, null);
  assert.deepEqual(read().sessionStarts, saved.sessionStarts);
  assert.deepEqual(read().artifacts, before.artifacts);
  assert.deepEqual(read().settledSessionIds, before.settledSessionIds);
});

test('decision timer: legacy history stays unmarked and missing or corrupt data is never repaired', (t) => {
  const { engine, dataDir, file, read, id, options } = decisionTimerFixture(t);
  const legacy = { source: 'user', startedAt: '2026-12-01T09:00:00.000Z' };
  writeFileSync(file, JSON.stringify({ ...read(), sessionStarts: [legacy] }));
  assert.equal(engine.startSession(id, options).ok, true);
  assert.deepEqual(read().sessionStarts[0], legacy);
  assert.equal(engine.clearSession(read().activeSession.sessionId).ok, true);
  const broken = { ...read(), sessionStarts: [null] };
  writeFileSync(file, JSON.stringify(broken));
  assert.equal(engine.startSession(id, options).error, 'decision_unavailable');
  assert.deepEqual(read(), broken);
  writeFileSync(file, '{corrupt');
  assert.throws(() => engine.startSession(id, options), SyntaxError);
  assert.equal(readFileSync(file, 'utf8'), '{corrupt');
  const missing = createGrowthEngine({ dataDir: path.join(dataDir, 'missing') });
  assert.throws(() => missing.startSession(id, options), { code: 'ENOENT' });
});

test('托管暂停跨重启生效，到期恢复，切至手动后不再自动恢复', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-auto-pause-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  let now = Date.parse('2026-12-02T10:00:00Z');
  const open = () => createGrowthEngine({ dataDir: dir, nowFn: () => new Date(now) });
  const g = open();
  const task = g.createQuest({title:'复习积分'});
  const session = g.startSession(task.id).session;
  const pause = {pauseAutopilotMin:30};
  const expires = now + 1800000;
  assert.equal(g.updateProfile(pause).rules.autopilotResumeAt, expires);
  assert.equal(g.getDashboard().activeSession.sessionId, session.sessionId);
  assert.throws(() => g.updateProfile(pause), /运行中/);
  g.clearSession(session.sessionId);
  now = expires - 1;
  const resumed = open();
  assert.equal(resumed.getProfile().rules.autopilot, false);
  assert.equal(resumed.settleAmbientBlock({currentValidSec:1500}).disabled, true);
  const rules = resumed.getProfile().rules;
  assert.equal(resumed.updateProfile({rules:{...rules, constraintLevel:'gentle'}}).rules.autopilotResumeAt,expires);
  now = expires;
  assert.equal(resumed.getProfile().rules.autopilot, true);
  assert.equal(open().getProfile().rules.autopilotResumeAt, undefined);
  assert.equal(resumed.settleAmbientBlock({currentValidSec:1500}).settled, true);
  resumed.updateProfile(pause);
  assert.equal(resumed.updateProfile({rules:{autopilot:true}}).rules.autopilotResumeAt, undefined);
  resumed.updateProfile(pause);
  resumed.updateProfile({rules:{autopilot:false}});
  now += 3600000;
  assert.equal(open().getProfile().rules.autopilot, false);
  assert.throws(() => resumed.updateProfile(pause), /运行中/);
});

test('拒绝伪造托管期限、非法暂停时长和冲突操作', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-auto-invalid-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const g = createGrowthEngine({ dataDir: dir });
  for (const value of [null, 0, -1, '30', NaN, Infinity, 60]) {
    assert.throws(() => g.updateProfile({pauseAutopilotMin:value}), /30 分钟/);
  }
  assert.throws(() => g.updateProfile({pauseAutopilotMin:30,rules:{autopilot:true}}), /单独/);
  assert.throws(() => g.updateProfile({rules:{autopilot:'false'}}), /布尔值/);
  assert.throws(() => g.updateProfile({rules:{autopilotResumeAt:42}}), /不可直接/);
  const p = g.getProfile();
  assert.equal(p.rules.autopilot, true);
  writeFileSync(path.join(dir, 'profile.json'), JSON.stringify({...p, rules:{...p.rules,autopilotResumeAt:'bad'}}));
  assert.throws(() => g.getProfile(), /暂停状态无效/);
});

test('main ordering rejects stale or duplicate lists and deletion undo is single-use and expires', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-order-'));
  t.after(() => rmSync(dir,{recursive:true,force:true}));
  let time = Date.now();
  const g = createGrowthEngine({dataDir:dir,nowFn:()=>new Date(time)});
  const a = g.createQuest({title:'A'});
  g.createQuest({title:'B'});
  const order = () => g.loadQuests().main.map(m => m.id);
  const ids = order().reverse();
  assert.equal(g.reorderMain(ids.slice(1)).ok,false);
  assert.equal(g.reorderMain(ids.map(()=>a.id)).ok,false);
  assert.equal(g.reorderMain(ids).ok,true);
  assert.deepEqual(order(),ids);
  const {undoToken} = g.deleteQuest(a.id,true);
  assert.ok(undoToken);
  assert.equal(g.restoreQuest('wrong').ok,false);
  assert.equal(g.restoreQuest(undoToken).ok,true);
  assert.deepEqual(order(),ids);
  assert.equal(g.restoreQuest(undoToken).ok,false);
  const next = g.deleteQuest(a.id,true);
  time += 31000;
  assert.equal(g.restoreQuest(next.undoToken).ok,false);
});

test('nine Git commits stay separate from manual results and measured focus, including old estimated durations', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(),'sg-commits-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const g = createGrowthEngine({dataDir:dir,nowFn:()=>new Date(2026,11,29,13)});
  g.settleGitCommit({hash:'initial'});
  for (let i=1;i<=9;i++) {
    const git = g.settleGitCommit({hash:'commit0'+i});
    assert.equal(git.rewardMin,15);
    assert.equal(git.artifact.durationMin,undefined);
  }
  const file = path.join(dir,'quests.json');
  const q = JSON.parse(readFileSync(file,'utf8'));
  for (const a of q.artifacts) { a.durationMin=25; a.estMin=25; }
  writeFileSync(file,JSON.stringify(q));
  const dash = g.getDashboard();
  assert.equal(dash.dailyBriefing.todayCount,0);
  assert.equal(dash.dailyBriefing.autoCount,9);
  assert.equal(dash.insights.autoRecords7,9);
  assert.equal(dash.insights.activeDays7,0);
  assert.equal(dash.forecast.todayCount,0);
  assert.equal(dash.chronobiology.continuousFocusMin,0);
  assert.equal(dash.chronobiology.ultradianAlert,false);
  assert.equal(dash.chronobiology.isGoldenNow,false);
  assert.equal(g.loadQuests().artifacts[0].durationMin,undefined);
});
