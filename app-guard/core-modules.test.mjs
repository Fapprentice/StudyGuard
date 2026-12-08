import test from 'node:test';
import assert from 'node:assert/strict';
import { TOOLS, validate, manifest, levelAllowed, scrub, tokenOk } from './agent.mjs';
import { looksLikeReport, normalize, modelCfgOf } from './brain.mjs';
import { allocateDailyProgress, judgeOne, decayOf, rewardOf } from './taskv2.mjs';
import { classify, groupApps } from './guard-app-classifier.mjs';
import { fsrsRetention, fsrsNextState, cosineSimilarity, fuseHybridRanking } from './growth-science.mjs';
import { buildRequest } from './pagebrain.mjs';

test('agent: tool schema validation, profile boundaries, scrubbing, and token check', () => {
  assert.ok(TOOLS.length >= 15);
  assert.equal(new Set(TOOLS.map((t) => t.name)).size, TOOLS.length);

  const studyAdd = TOOLS.find((t) => t.name === 'study_add');
  assert.equal(validate(studyAdd, { minutes: 30 }), null);
  assert.match(validate(studyAdd, {}), /缺少参数/);
  assert.match(validate(studyAdd, { minutes: 9999 }), /不能大于/);
  assert.match(validate(studyAdd, { minutes: 'bad' }), /应该是/);
  assert.match(validate(studyAdd, { minutes: 10, hack: 1 }), /不认识的参数/);

  const closedManifest = manifest(false, 'admin');
  assert.ok(closedManifest.tools.some((t) => t.disabled));
  const coachManifest = manifest(false, 'coach');
  assert.ok(coachManifest.tools.length < closedManifest.tools.length);
  const openAdminManifest = manifest(true, 'admin');
  assert.ok(openAdminManifest.tools.every((t) => !t.disabled));

  assert.equal(levelAllowed('observer', { name: 'status', level: 'read' }), true);
  assert.equal(levelAllowed('observer', { name: 'say', level: 'write' }), false);
  assert.equal(levelAllowed('coach', { name: 'say', level: 'write' }), true);
  assert.equal(levelAllowed('coach', { name: 'study_add', level: 'write' }), false);
  assert.equal(levelAllowed('admin', { name: 'study_add', level: 'write' }), true);

  const scrubbed = scrub({ password: 'secret-value', key: 'd:c:\\program files\\steam', minutes: 15 });
  assert.equal(scrubbed.password, '***');
  assert.equal(scrubbed.key, 'd:c:\\program files\\steam');
  assert.equal(scrubbed.minutes, 15);

  assert.equal(tokenOk({ headers: { authorization: 'Bearer abc123' } }, 'abc123'), true);
  assert.equal(tokenOk({ headers: { authorization: 'Bearer wrong!' } }, 'abc123'), false);
  assert.equal(tokenOk({ headers: {} }, 'abc123'), false);
});

test('brain: normalize output hygiene, report filter, and model config merge', () => {
  assert.equal(normalize({ speak: false }), null);
  assert.equal(normalize({ speak: true, title: '', body: '' }), null);
  assert.equal(normalize({ speak: true, title: '提醒', body: '内容', tone: 'bad' }).tone, 'bad');
  assert.equal(normalize({ speak: true, title: '提醒', body: '内容', tone: 'invalid' }).tone, 'info');
  assert.equal(normalize({ speak: true, title: '标题', body: '正'.repeat(200) }).body.length, 80);

  assert.equal(looksLikeReport('今日学习', '已经学了 30 分钟'), true);
  assert.equal(looksLikeReport('收心', '切回代码编辑器继续写完这一段。'), false);

  const merged = modelCfgOf(
    { t2: { provider: 'deepseek', model: 'deepseek-chat', apiKey: 'k1' } },
    { model: 'deepseek-reasoner' },
  );
  assert.equal(merged.t2.model, 'deepseek-reasoner');
  assert.equal(merged.t2.apiKey, 'k1');
});

test('taskv2: non-overlapping daily progress, evidence judging, and reward decay', () => {
  assert.deepEqual(allocateDailyProgress(45, 30, 10), { fixedMin: 30, randomMin: 15 });
  assert.deepEqual(allocateDailyProgress(45, 30, 40), { fixedMin: 30, randomMin: 5 });
  assert.deepEqual(allocateDailyProgress(20, 30, 0), { fixedMin: 20, randomMin: 0 });

  const doneRes = judgeOne({ done: true }, {});
  assert.equal(doneRes.met, true);

  const manualPending = judgeOne({ kind: 'manual', need: { textLen: 10 }, submitText: '太短' });
  assert.equal(manualPending.met, false);
  const manualDone = judgeOne({ kind: 'manual', need: { textLen: 5 }, submitText: '已完成全部核对' });
  assert.equal(manualDone.met, true);

  const validMet = judgeOne({ need: { validMin: 20, noUnlock: true } }, { validMin: 25, unlocks: 0 });
  assert.equal(validMet.met, true);
  const validBlocked = judgeOne({ need: { validMin: 20, noUnlock: true } }, { validMin: 25, unlocks: 1 });
  assert.equal(validBlocked.met, false);

  const alldayEarly = judgeOne({ kind: 'allday', need: { noEntertain: true } }, { entertainMin: 0, now: new Date(2026, 11, 8, 20, 0, 0) });
  assert.equal(alldayEarly.met, false);
  assert.equal(alldayEarly.pendingLate, true);
  const alldayLate = judgeOne({ kind: 'allday', need: { noEntertain: true } }, { entertainMin: 0, now: new Date(2026, 11, 8, 23, 15, 0) });
  assert.equal(alldayLate.met, true);

  assert.equal(decayOf(0), 1);
  assert.equal(decayOf(1), 0.7);
  assert.equal(decayOf(5), 0.5);
  assert.deepEqual(rewardOf({ reward: { kind: 'minute', min: 20 } }, 1), { kind: 'minute', min: 14, decay: 0.7 });
  assert.deepEqual(rewardOf({ reward: { kind: 'item' } }, 0), { kind: 'item', decay: 1, rare: true });
});

test('guard-app-classifier: classify allowlists/system dirs and group Steam/UWP apps', () => {
  const opts = {
    protectNames: new Set(['studyguard']),
    allowNames: new Set(['code']),
    allowPaths: ['c:\\dev\\tools'],
    autoSystem: true,
    winDir: 'c:\\windows\\',
    systemNames: new Set(['explorer']),
  };

  assert.equal(classify({ name: 'StudyGuard.exe', path: 'd:\\app\\StudyGuard.exe' }, opts), null);
  assert.equal(classify({ name: 'Code.exe', path: 'c:\\users\\me\\code.exe' }, opts), null);
  assert.equal(classify({ name: 'tool.exe', path: 'C:\\Dev\\Tools\\tool.exe' }, opts), null);
  assert.equal(classify({ name: 'svchost.exe', path: 'C:\\Windows\\System32\\svchost.exe' }, opts), null);
  assert.equal(classify({ name: 'steam.exe', path: 'C:\\Program Files (x86)\\Steam\\steam.exe' }, opts), 'c:\\program files (x86)\\steam\\steam.exe');

  const groups = groupApps([
    { pid: 1, name: 'steam.exe', path: 'C:\\Program Files (x86)\\Steam\\steam.exe', prod: 'Steam Client', counting: true, why: 'game' },
    { pid: 2, name: 'steamwebhelper.exe', path: 'C:\\Program Files (x86)\\Steam\\bin\\cef\\steamwebhelper.exe', prod: 'Steam Client WebHelper', counting: true, why: 'game' },
    { pid: 3, name: 'calc.exe', path: 'C:\\Program Files\\WindowsApps\\Microsoft.WindowsCalculator_11.2405.2.0_x64__8wekyb3d8bbwe\\CalculatorApp.exe', prod: 'Calculator', counting: false, why: '' },
  ], 'c:\\windows\\');

  assert.equal(groups.length, 2);
  assert.equal(groups[0].counting, true);
  assert.equal(groups[0].procs.length, 2);
  assert.equal(groups[1].key, 'u:microsoft.windowscalculator');
});

test('growth-science: FSRS-6 DSR transitions, personalized decay, and hybrid RRF retrieval', () => {
  assert.ok(Math.abs(fsrsRetention(5, 5, 0.2) - 0.9) < 1e-9);
  assert.ok(Math.abs(fsrsRetention(5, 5, 0.5) - 0.9) < 1e-9);

  const good = fsrsNextState({ stability: 4, difficulty: 5, elapsedDays: 4, rating: 3 });
  const easy = fsrsNextState({ stability: 4, difficulty: 5, elapsedDays: 4, rating: 4 });
  const again = fsrsNextState({ stability: 4, difficulty: 5, elapsedDays: 4, rating: 1 });
  assert.ok(easy.stability > good.stability);
  assert.ok(good.stability > 4);
  assert.ok(again.stability < 4);

  const sameDayGood = fsrsNextState({ stability: 4, difficulty: 5, elapsedDays: 0.1, rating: 3, sameDay: true });
  assert.ok(sameDayGood.stability > 4);
  assert.throws(() => fsrsNextState({ rating: 0 }), RangeError);
  assert.throws(() => fsrsNextState({ rating: 5 }), RangeError);

  assert.ok(Math.abs(cosineSimilarity([1, 0], [1, 0]) - 1) < 1e-9);
  assert.equal(cosineSimilarity([1, 0], [0, 1]), 0);
  assert.throws(() => cosineSimilarity([1, 2], [1]), TypeError);
  assert.throws(() => cosineSimilarity([1, NaN], [1, 2]), TypeError);

  const fused = fuseHybridRanking(
    [{ id: 'a', title: 'A' }, { id: 'b', title: 'B' }],
    [{ id: 'b', title: 'B' }, { id: 'c', title: 'C' }],
    { k: 60, limit: 3 },
  );
  assert.equal(fused[0].id, 'b');
  assert.equal(fused.length, 3);
});

test('pagebrain: buildRequest injects json_schema across OpenAI, Ollama, and Gemini protocols', () => {
  const schema = { name: 'verdict', schema: { type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'] } };
  const openaiReq = buildRequest({ protocol: 'openai', model: 'qwen', apiKey: 'k', temperature: 0.2 }, 'http://127.0.0.1:8080/v1', 'hi', 100, schema);
  assert.equal(openaiReq.body.response_format.type, 'json_schema');
  assert.equal(openaiReq.body.response_format.json_schema.strict, true);

  const ollamaReq = buildRequest({ protocol: 'ollama', model: 'qwen', temperature: 0.2, keepAlive: '5m' }, 'http://127.0.0.1:11434', 'hi', 100, schema);
  assert.deepEqual(ollamaReq.body.format, schema.schema);

  const geminiReq = buildRequest({ protocol: 'gemini', model: 'gemini-2.5-flash', apiKey: 'k', temperature: 0.2 }, 'https://generativelanguage.googleapis.com', 'hi', 100, schema);
  assert.equal(geminiReq.body.generationConfig.responseMimeType, 'application/json');
  assert.deepEqual(geminiReq.body.generationConfig.responseSchema, schema.schema);
});
