import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { aggregateLocalEvidence, computeAdaptiveAdjustment, createLearningPath, learningTaskSnapshot, parseLearningJson, profileReadiness, redactCloudReviewData, redactSensitiveText, summarizeSignals, validateGeneratedLearningTasks } from './learning-path.mjs';
import { computePilotReport } from './pilot-metrics.mjs';
import { fetchSignalSource, validateSignalSource } from './signal-fetcher.mjs';
import { handleLearningRoutes } from './routes-learning.mjs';

function analysisSnapshot(pathStore) {
  const state = pathStore.get();
  return { profile: state.profile, signalIds: state.signals.slice(-20).map((signal) => signal.id) };
}

test('cloud review redacts common names, contact details, identity numbers, and precise addresses', () => {
  const value = '我叫张三，姓名：李四；电话 13800138000，座机 010-12345678，邮箱 li@example.com，身份证号 110105199001011234，详细地址：北京市朝阳区望京街道阜通东大街6号2栋303室。联系张三先生。';
  const result = redactSensitiveText(value);
  for (const secret of ['张三', '李四', '13800138000', '010-12345678', 'li@example.com', '110105199001011234', '北京市朝阳区望京街道阜通东大街6号2栋303室']) {
    assert.equal(result.text.includes(secret), false, `${secret} must not remain in cloud text`);
  }
  assert.ok(result.counts.names >= 3);
  assert.ok(result.counts.phones >= 2);
  assert.equal(result.counts.emails, 1);
  assert.equal(result.counts.identityNumbers, 1);
  assert.equal(result.counts.addresses, 1);
});

test('cloud review redacts explicit self-identification without masking a role description', () => {
  const result = redactSensitiveText('我是张三，准备转向数据分析；本人是王小明。另一个方向是我是一个数据分析师。');

  assert.doesNotMatch(result.text, /张三|王小明/);
  assert.match(result.text, /我是一个数据分析师/);
  assert.equal(result.counts.names, 2);
});

test('cloud review strips URL query and fragment data and returns only sanitized candidate and signal fields', () => {
  const result = redactCloudReviewData([
    { id: 'candidate-id', title: '我叫王小明，学习数据分析', summary: '电话：13900139000', rationale: ['姓名：王小明'], risks: ['邮箱: x@y.example'], firstProjects: ['做报表'], demandSignals: ['技术趋势'], confidence: 'medium' },
  ], [
    { title: '公开信号', source: '官方', url: 'https://example.com/policy?token=secret#private', jurisdiction: '中国', status: 'published', publishedAt: '', effectiveAt: '', summary: '地址：上海市浦东新区世纪大道100号' },
  ]);
  const payload = JSON.stringify({ candidates: result.candidates, signals: result.signals });
  for (const secret of ['王小明', '13900139000', 'x@y.example', 'token=secret', '#private', '上海市浦东新区世纪大道100号']) {
    assert.equal(payload.includes(secret), false, `${secret} must not reach cloud`);
  }
  assert.equal(result.signals[0].url, 'https://example.com/policy');
  assert.ok(result.redactions.names > 0);
  assert.ok(result.redactions.phones > 0);
  assert.ok(result.redactions.addresses > 0);
  assert.ok(result.redactions.urlParameters > 0);
});

test('cloud review redacts personal data encoded in URL paths', () => {
  const privatePath = encodeURIComponent('详细地址：北京市朝阳区望京街道阜通东大街6号2栋303室 电话：13800138000');
  const result = redactSensitiveText(`https://example.com/${privatePath}`);
  const decoded = decodeURIComponent(result.text);

  assert.doesNotMatch(decoded, /北京市朝阳区望京街道阜通东大街6号2栋303室|13800138000/);
  assert.equal(result.counts.addresses, 1);
  assert.equal(result.counts.phones, 1);
});

test('learning path fails fast on invalid configuration, model output, and task contracts', () => {
  assert.throws(() => createLearningPath(), { name: 'TypeError' });
  assert.throws(() => parseLearningJson('not json'), { name: 'SyntaxError' });
  assert.deepEqual(profileReadiness({}).missing, ['interests', 'experience', 'goal', 'weeklyHours（1-80 的整数）', 'constraints', 'region']);
  const dir = mkdtempSync(path.join(os.tmpdir(), 'studyguard-learning-'));
  try {
    const pathStore = createLearningPath(dir);
    assert.throws(() => pathStore.saveCandidates([]), { name: 'TypeError' });
    pathStore.saveProfile({ interests: ['数据分析'], experience: '表格', goal: '做作品', weeklyHours: '5', constraints: '预算有限', region: '中国' });
    const directions = pathStore.saveCandidates([{ title: '数据分析', rationale: ['偏好'], risks: [], firstProjects: ['做报告'], confidence: 'medium' }, { title: '自动化', rationale: ['经验'], risks: [], firstProjects: ['做脚本'], confidence: 'low' }], {}, analysisSnapshot(pathStore));
    const snapshot = { candidateIds: directions.candidates.map((candidate) => candidate.id), signalIds: [] };
    const review = { review: '旧复核', checks: ['核对信号日期'], candidateNotes: [{ id: directions.candidates[0].id, note: '材料已更新' }] };
    pathStore.saveReview(review, { model: 'test' }, snapshot);
    assert.equal(pathStore.get().review.review, '旧复核');
    pathStore.addSignal({ title: '新政策信号', url: 'https://example.com/policy', status: 'published' });
    assert.equal(Object.hasOwn(pathStore.get(), 'review'), false);
    assert.throws(() => pathStore.saveReview(review, { model: 'test' }, snapshot), (error) => error.code === 'LEARNING_REVIEW_STALE');
    const refreshed = pathStore.saveCandidates([
      { title: '数据分析', rationale: ['偏好'], risks: [], firstProjects: ['做报告'], confidence: 'medium' },
      { title: '自动化', rationale: ['经验'], risks: [], firstProjects: ['做脚本'], confidence: 'low' },
    ], {}, analysisSnapshot(pathStore));
    assert.equal(Object.hasOwn(refreshed, 'review'), false);
    assert.throws(() => pathStore.saveReview(review, { model: 'test' }, snapshot), (error) => error.code === 'LEARNING_REVIEW_STALE');
    pathStore.chooseDirection(refreshed.candidates[0].id);
    const expectedSnapshot = learningTaskSnapshot(pathStore.get());
    assert.throws(() => pathStore.setTasks([{ title: '坏任务', deliverable: '作品', minutes: 0 }], expectedSnapshot), { name: 'RangeError' });
    assert.throws(() => pathStore.setTasks([{ title: '缺少版本', deliverable: '项目', minutes: 20 }]), { name: 'TypeError' });
    pathStore.chooseDirection(pathStore.get().candidates[0].id);
    const state = pathStore.setTasks([{ title: '做报告', deliverable: '可重跑的报告', minutes: 25 }], learningTaskSnapshot(pathStore.get()));
    assert.throws(() => pathStore.recordOutcome({ taskId: state.tasks[0].id, result: 'unknown' }), { name: 'TypeError' });
    assert.throws(() => pathStore.addSignal({ title: '信号', url: 'https://example.com' }), { name: 'TypeError' });
    assert.throws(() => pathStore.addSignal({ title: '信号', url: 'https://example.com', status: 'future' }), { name: 'TypeError' });
    assert.throws(() => pathStore.addSignal({ title: '信号', url: 'http://example.com', status: 'published' }), { name: 'TypeError' });
    assert.throws(() => pathStore.addSignal({ title: '信号', url: 'https://example.com/%ZZ', status: 'published' }), { name: 'URIError' });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('generated learning tasks enforce count, per-task time, evidence rubric, and weekly budget', () => {
  const tasks = [20, 25, 30].map((minutes) => ({ minutes, rubric: ['能复现', '有证据', '可解释'] }));
  assert.equal(validateGeneratedLearningTasks(tasks, 2), tasks);
  assert.throws(() => validateGeneratedLearningTasks(tasks.slice(0, 2), 2), { name: 'TypeError' });
  assert.throws(() => validateGeneratedLearningTasks([...tasks, ...tasks], 2), { name: 'TypeError' });
  assert.throws(() => validateGeneratedLearningTasks([{ ...tasks[0], minutes: 91 }, ...tasks.slice(1)], 2), { name: 'RangeError' });
  assert.throws(() => validateGeneratedLearningTasks([{ ...tasks[0], rubric: ['只交结果'] }, ...tasks.slice(1)], 2), { name: 'TypeError' });
  assert.throws(() => validateGeneratedLearningTasks(tasks.map((task) => ({ ...task, minutes: 50 })), 2), { name: 'RangeError' });
  assert.throws(() => validateGeneratedLearningTasks(tasks, 0), { name: 'RangeError' });
});

test('learning path persists a confirmed route and links task outcomes to growth quests', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'studyguard-learning-'));
  try {
    const pathStore = createLearningPath(dir);
    pathStore.saveProfile({ interests: ['编程'], experience: '脚本', goal: '自动化', weeklyHours: '4', constraints: '晚间', region: '中国' });
    const analyzed = pathStore.saveCandidates([
      { title: '自动化', rationale: ['已有脚本'], risks: ['需补测试'], firstProjects: ['可重跑小工具'], confidence: 'medium' },
      { title: '数据分析', rationale: ['兴趣匹配'], risks: ['样本不足'], firstProjects: ['清洗一份表'], confidence: 'low' },
    ], {}, analysisSnapshot(pathStore));
    const chosen = pathStore.chooseDirection(analyzed.candidates[0].id);
    assert.equal(chosen.stage, 'active');
    const chosenSnapshot = learningTaskSnapshot(chosen);
    pathStore.chooseDirection(analyzed.candidates[1].id);
    assert.throws(
      () => pathStore.setTasks([{ title: '过期方向任务', deliverable: '项目', minutes: 20 }], chosenSnapshot),
      (error) => error.code === 'LEARNING_TASK_CONTEXT_CHANGED',
    );
    assert.equal(pathStore.get().tasks.length, 0);
    pathStore.chooseDirection(analyzed.candidates[0].id);
    const taskSnapshot = learningTaskSnapshot(pathStore.get());
    const prepared = pathStore.prepareTasks([{ title: '做工具', deliverable: '脚本及说明', minutes: 30, rubric: ['可运行'] }], taskSnapshot);
    assert.equal(pathStore.get().tasks.length, 0);
    const planned = pathStore.setTasks(prepared, taskSnapshot, ['main_123']);
    assert.equal(planned.tasks[0].questId, 'main_123');
    assert.throws(
      () => pathStore.setTasks(prepared, taskSnapshot, ['main_duplicate']),
      (error) => error.code === 'LEARNING_TASK_CONTEXT_CHANGED',
    );
    assert.deepEqual(pathStore.get().tasks, planned.tasks);
    const reselected = pathStore.chooseDirection(analyzed.candidates[0].id);
    assert.deepEqual(reselected.direction, planned.direction);
    assert.deepEqual(reselected.tasks, planned.tasks);
    const beforeFeedback = learningTaskSnapshot(pathStore.get());
    const completed = pathStore.recordOutcome({ questId: 'main_123', result: 'completed', difficulty: '独立完成' });
    assert.equal(completed.tasks[0].status, 'completed');
    assert.equal(completed.outcomes[0].taskId, planned.tasks[0].id);
    assert.deepEqual(completed.outcomes[0].task, { title: '做工具', deliverable: '脚本及说明', minutes: 30 });
    assert.throws(() => pathStore.setTasks([{ title: '根据旧反馈', deliverable: '项目', minutes: 20 }], beforeFeedback), (error) => error.code === 'LEARNING_TASK_CONTEXT_CHANGED');
    const beforeSignal = learningTaskSnapshot(pathStore.get());
    pathStore.addSignal({ title: '新政策信号', url: 'https://example.com/policy', status: 'published' });
    assert.throws(() => pathStore.setTasks([{ title: '根据旧信号', deliverable: '项目', minutes: 20 }], beforeSignal), (error) => error.code === 'LEARNING_TASK_CONTEXT_CHANGED');
    assert.equal(createLearningPath(dir).get().direction.title, '自动化');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('changing a learning profile invalidates stale analysis but preserves existing task history', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'studyguard-learning-profile-'));
  try {
    const pathStore = createLearningPath(dir);
    const profile = { interests: ['编程'], experience: '脚本', goal: '自动化', weeklyHours: '4', constraints: '晚间', region: '中国' };
    pathStore.saveProfile(profile);
    const analyzed = pathStore.saveCandidates([
      { title: '自动化', rationale: ['已有脚本'], risks: ['需补测试'], firstProjects: ['可重跑小工具'], confidence: 'medium' },
      { title: '数据分析', rationale: ['兴趣匹配'], risks: ['样本不足'], firstProjects: ['清洗一份表'], confidence: 'low' },
    ], {}, analysisSnapshot(pathStore));
    pathStore.chooseDirection(analyzed.candidates[0].id);
    const planned = pathStore.setTasks([{ title: '做工具', deliverable: '脚本及说明', minutes: 30 }], learningTaskSnapshot(pathStore.get()));
    const unchanged = pathStore.saveProfile(profile);
    assert.equal(unchanged.direction.title, '自动化');
    const changed = pathStore.saveProfile({ ...profile, goal: '转向数据工程' });
    assert.equal(changed.direction, null);
    assert.deepEqual(changed.candidates, []);
    assert.equal(changed.stage, 'analysis');
    assert.equal(changed.tasks[0].id, planned.tasks[0].id);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('late direction analysis cannot overwrite a profile changed while the model was running', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'studyguard-learning-analysis-'));
  try {
    const pathStore = createLearningPath(dir);
    const profile = { interests: ['编程'], experience: '脚本', goal: '自动化', weeklyHours: '4', constraints: '晚间', region: '中国' };
    pathStore.saveProfile(profile);
    const snapshot = analysisSnapshot(pathStore);
    const candidates = [
      { title: '自动化', rationale: ['已有脚本'], risks: ['需补测试'], firstProjects: ['可重跑小工具'], confidence: 'medium' },
      { title: '数据分析', rationale: ['兴趣匹配'], risks: ['样本不足'], firstProjects: ['清洗一份表'], confidence: 'low' },
    ];
    assert.throws(() => pathStore.saveCandidates(candidates), { name: 'TypeError' });
    pathStore.saveProfile({ ...profile, goal: '转向数据工程' });
    assert.throws(() => pathStore.saveCandidates(candidates, {}, snapshot), (error) => error.code === 'LEARNING_ANALYSIS_STALE');
    assert.deepEqual(pathStore.get().candidates, []);
    assert.equal(pathStore.get().stage, 'analysis');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('late direction analysis is rejected when the technology or policy signal set changes', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'studyguard-learning-signals-'));
  try {
    const pathStore = createLearningPath(dir);
    pathStore.saveProfile({ interests: ['编程'], experience: '脚本', goal: '自动化', weeklyHours: '4', constraints: '晚间', region: '中国' });
    const snapshot = analysisSnapshot(pathStore);
    const candidates = [
      { title: '自动化', rationale: ['已有脚本'], risks: ['需补测试'], firstProjects: ['可重跑小工具'], confidence: 'medium' },
      { title: '数据分析', rationale: ['兴趣匹配'], risks: ['样本不足'], firstProjects: ['清洗一份表'], confidence: 'low' },
    ];
    pathStore.addSignal({ title: '新政策信号', url: 'https://example.com/policy', status: 'published' });
    assert.throws(() => pathStore.saveCandidates(candidates, {}, snapshot), (error) => error.code === 'LEARNING_ANALYSIS_STALE');
    assert.deepEqual(pathStore.get().candidates, []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('adaptive learning path locks settled tasks, computes 3-sample time calibration, supports direction rollback and signal deduplication/superseding', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'studyguard-learning-adaptive-'));
  try {
    const pathStore = createLearningPath(dir);
    pathStore.saveProfile({ interests: ['自动化'], experience: '表格脚本', goal: '独立做可重跑报告', weeklyHours: '6', constraints: '晚间', region: '中国' });
    const analyzed = pathStore.saveCandidates([
      { title: '表格报告自动化', rationale: ['已有基础'], risks: ['边界缺失'], firstProjects: ['清洗日期并汇总'], confidence: 'medium' },
      { title: '数据分析可视化', rationale: ['相邻方向'], risks: ['样本少'], firstProjects: ['指标看板'], confidence: 'low' },
    ], {}, analysisSnapshot(pathStore));

    // 选择方向 A 并生成任务
    pathStore.chooseDirection(analyzed.candidates[0].id);
    const snap1 = learningTaskSnapshot(pathStore.get());
    const planned1 = pathStore.setTasks([
      { title: '任务 1', deliverable: '清洗规则', minutes: 20, skill: '数据清洗', promptLevel: 'guided', scheduleReason: '建立基线' },
      { title: '任务 2', deliverable: '汇总脚本', minutes: 20, skill: '数据汇总', promptLevel: 'independent' },
    ], snap1);
    assert.equal(planned1.tasks.length, 2);

    // 完成任务 1（记录实际耗时、工具条件与产出）
    const after1 = pathStore.recordOutcome({
      taskId: planned1.tasks[0].id,
      result: 'completed',
      actualMinutes: 30,
      assistMode: 'ai_assisted',
      artifactSummary: '完成样例表日期清洗',
      difficulty: '边界日期多',
    });
    assert.equal(after1.tasks[0].masteryState, 'guided');
    assert.equal(after1.outcomes[0].actualMinutes, 30);

    // 重新生成任务时锁住已结案的任务 1，只替换未开始的 pending 任务 2
    const snap2 = learningTaskSnapshot(pathStore.get());
    const replanned = pathStore.setTasks([
      { title: '任务 2B', deliverable: '独立复现表', minutes: 20, skill: '迁移复测', promptLevel: 'transfer' },
      { title: '任务 3', deliverable: '边界说明', minutes: 20, skill: '异常处理', promptLevel: 'independent' },
    ], snap2);
    assert.equal(replanned.tasks.length, 3);
    assert.equal(replanned.tasks[0].id, planned1.tasks[0].id);
    assert.equal(replanned.tasks[0].status, 'completed');
    assert.equal(replanned.tasks[1].title, '任务 2B');

    // 累计 3 次可比耗时（30/20, 28/20, 26/20 -> 均值 1.4x）触发缩小粒度建议
    pathStore.recordOutcome({ taskId: replanned.tasks[1].id, result: 'completed', actualMinutes: 28, assistMode: 'reference', artifactSummary: '完成复现' });
    pathStore.recordOutcome({ taskId: replanned.tasks[2].id, result: 'completed', actualMinutes: 26, assistMode: 'reference', artifactSummary: '补充边界' });
    const adj = computeAdaptiveAdjustment(pathStore.get());
    assert.equal(adj.sufficient, true);
    assert.equal(adj.sampleCount, 3);
    assert.equal(adj.axis, 'granularity');
    assert.equal(adj.action, 'shorten_tasks');
    assert.ok(adj.timeRatio >= 1.25);

    // 可逆试跑：切换到方向 B 后可一键回滚到方向 A 与原任务
    pathStore.chooseDirection(analyzed.candidates[1].id);
    assert.equal(pathStore.get().direction.title, '数据分析可视化');
    assert.equal(pathStore.get().previousDirection.title, '表格报告自动化');
    const rolledBack = pathStore.rollbackDirection();
    assert.equal(rolledBack.direction.title, '表格报告自动化');
    assert.equal(rolledBack.tasks.length, 3);
    assert.equal(rolledBack.previousDirection, null);

    // 外部信号去重与替代关系
    const s1 = pathStore.addSignal({ title: '旧版规范', url: 'https://example.com/spec-v1', status: 'effective', jurisdiction: '中国' });
    const oldId = s1.signals[0].id;
    pathStore.addSignal({ title: '旧版规范（修订）', url: 'https://example.com/spec-v1', status: 'effective', jurisdiction: '中国' });
    assert.equal(pathStore.get().signals.length, 1);
    pathStore.addSignal({ title: '新版规范', url: 'https://example.com/spec-v2', status: 'effective', jurisdiction: '中国', supersedesSignalId: oldId });
    const summary = summarizeSignals(pathStore.get().signals);
    assert.equal(summary.superseded.length, 1);
    assert.equal(summary.effective.length, 1);
    assert.equal(summary.effective[0].title, '新版规范');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('pilot-metrics computes transparent rates with explicit denominators and null when empty', () => {
  const emptyReport = computePilotReport({
    growthDashboard: { quests: { main: [] }, artifacts: [], trialMatchesHistory: [] },
    learningState: { outcomes: [], comparisons: [], evidenceItems: [] },
    evolutionStatus: { experienceFeedback: [] },
  });
  assert.equal(emptyReport.hasEnoughSamples, false);
  assert.equal(emptyReport.breakpoints.resumeRate, null);
  assert.equal(emptyReport.trialMatches.correctionRate, null);
  assert.equal(emptyReport.learning.independentMasteryRate, null);
  assert.equal(emptyReport.evolutionFeedback.neutralRate, null);

  const report = computePilotReport({
    growthDashboard: {
      quests: {
        main: [
          { id: 'q1', nextStep: '核对第二条证据', actualMin: 25, status: 'done' },
          { id: 'q2', resumeTarget: 'https://example.com/ch2', actualMin: 0, status: 'todo' },
          { id: 'q3', reentryDate: '2026-12-07', actualMin: 10, status: 'done' },
        ],
      },
      artifacts: [
        { id: 'a1', status: 'verified' },
        { id: 'a2', status: 'verified' },
        { id: 'a3', status: 'pending_review' },
      ],
      trialMatchesHistory: [
        { id: 'm1', status: 'confirmed' },
        { id: 'm2', status: 'corrected' },
        { id: 'm3', status: 'rejected' },
        { id: 'm4', status: 'pending' },
      ],
    },
    learningState: {
      direction: { id: 'd1', revision: 2 },
      previousDirection: { id: 'd0', revision: 1 },
      evidenceItems: [{ id: 'e1' }, { id: 'e2' }],
      comparisons: [{ id: 'c1', status: 'completed' }],
      outcomes: [
        { result: 'completed', assistMode: 'independent', masteryState: 'independent_pass' },
        { result: 'completed', assistMode: 'independent', masteryState: 'transfer_pass' },
        { result: 'partial', assistMode: 'ai_assisted', masteryState: 'guided' },
        { result: 'skipped', assistMode: 'unobserved', masteryState: 'pending' },
      ],
    },
    evolutionStatus: {
      experienceFeedback: [
        { response: 'continued_study' },
        { response: 'planned_rest' },
        { response: 'declined_reminder' },
        { response: 'output_only' },
      ],
    },
  });
  assert.equal(report.hasEnoughSamples, true);
  assert.equal(report.breakpoints.savedCount, 2);
  assert.equal(report.breakpoints.resumedCount, 1);
  assert.equal(report.breakpoints.resumeRate, 0.5);
  assert.equal(report.breakpoints.reentryCount, 1);
  assert.equal(report.trialMatches.resolvedCount, 3);
  assert.equal(report.trialMatches.correctionRate, 0.6667);
  assert.equal(report.learning.nonSkippedOutcomes, 3);
  assert.equal(report.learning.independentMasteryRate, 0.6667);
  assert.equal(report.evolutionFeedback.neutralRate, 0.75);
  assert.equal(report.evolutionFeedback.declinedRate, 0.25);
});

test('local evidence deduplicates overlapping sources, revokes consent cleanly, and compares two candidate samples', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-lp-evidence-comp-'));
  try {
    const store = createLearningPath(dir);
    store.saveProfile({ interests: ['自动化', '数据分析'], experience: 'Python', goal: '独立交付工具', weeklyHours: '8', constraints: '晚间', region: '中国' });
    const analyzed = store.saveCandidates([
      { title: '数据清洗自动化', summary: 's1', rationale: ['有脚本经验'], risks: [], firstProjects: ['清洗脚本'], demandSignals: [], confidence: 'medium' },
      { title: '交互式仪表盘', summary: 's2', rationale: ['有前端兴趣'], risks: [], firstProjects: ['看板'], demandSignals: [], confidence: 'medium' },
    ], {}, { profile: store.get().profile, signalIds: [] });

    const aggregated = aggregateLocalEvidence({
      artifacts: [
        { id: 'art-1', title: '工程提交：实现清洗脚本', status: 'verified', createdAt: '2026-12-06T10:00:00Z' },
        { id: 'art-2', title: '表格报告草稿', status: 'verified', createdAt: '2026-12-06T11:00:00Z' },
      ],
      gitCommits: [
        { hash: 'abc1234', message: '实现清洗脚本', date: '2026-12-06T10:00:00Z' },
      ],
      obsidianNotes: [
        { title: 'Pandas 日期规范笔记', relPath: 'notes/pandas.md', excerpt: '处理多格式日期', mtime: '2026-12-06T12:00:00Z' },
      ],
      allowedSources: { obsidian: true, artifacts: true, git: true },
    });
    // Git 提交与「工程提交：实现清洗脚本」去重后应只计 1 次
    assert.equal(aggregated.length, 3);
    store.syncLocalEvidence(aggregated);
    assert.equal(store.get().evidenceItems.length, 3);

    // 发起双方向 20 分钟短实践小样对比
    const started = store.startComparison({
      candidateAId: analyzed.candidates[0].id,
      candidateBId: analyzed.candidates[1].id,
      taskA: '清洗含两种日期格式的 CSV 并输出汇总',
      taskB: '基于同一份 CSV 做出可筛选图表',
      minutes: 20,
    });
    const compId = started.comparisons[0].id;
    store.recordComparisonResult(compId, { slot: 'A', completed: true, actualMinutes: 19, assistMode: 'independent', wantContinue: true, canExplain: true });
    const finished = store.recordComparisonResult(compId, { slot: 'B', completed: true, actualMinutes: 25, assistMode: 'ai_assisted', wantContinue: false, canExplain: false });
    assert.equal(finished.comparisons[0].status, 'completed');
    assert.equal(finished.comparisons[0].winnerCandidateId, analyzed.candidates[0].id);

    // 取消 Obsidian 授权后立即撤回对应证据并清空依赖旧证据的候选
    const revoked = store.setEvidenceSources({ obsidian: false });
    assert.equal(revoked.evidenceItems.some((item) => item.source === 'obsidian'), false);
    assert.equal(revoked.candidates.length, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('external signal fetcher parses GitHub Releases & Atom feeds and records source errors cleanly via route', async () => {
  const normalizedGh = validateSignalSource({
    kind: 'github_release',
    label: 'Node.js',
    url: 'https://github.com/nodejs/node',
    jurisdiction: '全球',
    cadenceDays: 7,
  });
  assert.equal(normalizedGh.url, 'https://api.github.com/repos/nodejs/node/releases?per_page=3');

  const mockFetch = async (url) => {
    if (url.includes('api.github.com/repos/nodejs/node/releases')) {
      return {
        ok: true,
        status: 200,
        async json() {
          return [
            { tag_name: 'v24.0.0-rc.1', name: 'Node 24 RC', prerelease: true, draft: false, html_url: 'https://github.com/nodejs/node/releases/tag/v24.0.0-rc.1', published_at: '2026-12-06T00:00:00Z', body: 'Preview release' },
            { tag_name: 'v22.12.0', name: 'Node 22 LTS', prerelease: false, draft: false, html_url: 'https://github.com/nodejs/node/releases/tag/v22.12.0', published_at: '2026-12-01T00:00:00Z', body: 'Stable LTS update' },
          ];
        },
      };
    }
    if (url.includes('feed.example.org/atom.xml')) {
      return {
        ok: true,
        status: 200,
        async text() {
          return '<feed><entry><title>2027 技能目录更新</title><link href="https://feed.example.org/2027-skills"/><updated>2026-12-05T08:00:00Z</updated><summary>新增自动化工程方向说明</summary></entry></feed>';
        },
      };
    }
    return { ok: false, status: 503 };
  };

  const ghResult = await fetchSignalSource(normalizedGh, { fetchImpl: mockFetch });
  assert.equal(ghResult.signals.length, 2);
  assert.equal(ghResult.signals[0].status, 'proposed');
  assert.equal(ghResult.signals[1].status, 'effective');

  const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-lp-signal-sync-'));
  try {
    const store = createLearningPath(dir);
    store.addSignalSource({ kind: 'github_release', label: 'Node.js', url: 'https://github.com/nodejs/node' });
    store.addSignalSource({ kind: 'https_feed', label: '技能公告', url: 'https://feed.example.org/atom.xml', jurisdiction: '中国' });
    store.addSignalSource({ kind: 'https_feed', label: '失联源', url: 'https://down.example.org/rss.xml', jurisdiction: '中国' });

    const callRoute = async (method, url, body = {}) => {
      let statusCode = 0;
      let raw = '';
      const res = {
        writeHead(code) { statusCode = code; },
        end(chunk) { raw = chunk; },
      };
      await handleLearningRoutes({ method, headers: {} }, res, {
        url,
        port: 39100,
        cors: {},
        originOk: () => true,
        readBody: async () => body,
        LEARNING_PATH: store,
        getLearningModels: () => ({}),
        GROWTH: { getDashboard: () => ({ quests: { main: [] }, artifacts: [], trialMatchesHistory: [] }) },
        fetchSignalImpl: mockFetch,
      });
      return { statusCode, data: JSON.parse(raw) };
    };

    const synced = await callRoute('POST', '/api/learning-path/signal-sources/sync', {});
    assert.equal(synced.statusCode, 200);
    assert.equal(synced.data.results.filter((x) => x.ok).length, 2);
    assert.equal(synced.data.results.filter((x) => !x.ok).length, 1);
    assert.equal(synced.data.state.signals.length, 3);
    const failedSource = synced.data.state.signalSources.find((x) => x.label === '失联源');
    assert.equal(failedSource.lastStatus, 'error');
    assert.match(failedSource.lastError, /503/);

    const pilotRes = await callRoute('GET', '/api/learning-path/pilot-report');
    assert.equal(pilotRes.statusCode, 200);
    assert.equal(pilotRes.data.ok, true);
    assert.equal(pilotRes.data.report.breakpoints.resumeRate, null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
