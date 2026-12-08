import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TOOLS, validate, manifest, levelAllowed, scrub, tokenOk } from './agent.mjs';
import { looksLikeReport, normalize, modelCfgOf } from './brain.mjs';
import { allocateDailyProgress, judgeOne, decayOf, rewardOf } from './taskv2.mjs';
import { classify, groupApps } from './guard-app-classifier.mjs';
import { fsrsRetention, fsrsNextState, cosineSimilarity, fuseHybridRanking } from './growth-science.mjs';
import { buildRequest } from './pagebrain.mjs';
import { openStateDb } from './state-db.mjs';
import { createGrowthEngine } from './growth.mjs';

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

test('state-db: native SQLite WAL transactions, rollback, JSON import, and fail-fast contracts', () => {
  assert.throws(() => openStateDb(''), TypeError);
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-statedb-'));
  const store = openStateDb(path.join(dir, 'state.sqlite'));
  try {
    assert.throws(() => store.setJson('', {}), TypeError);
    assert.throws(() => store.setJson('k', undefined), TypeError);
    assert.throws(() => store.appendEvent('', {}), TypeError);
    assert.throws(() => store.transaction('not-a-fn'), TypeError);

    store.setJson('profile', { hostName: 'lianyue', level: 4 });
    assert.deepEqual(store.getJson('profile'), { hostName: 'lianyue', level: 4 });

    assert.throws(() => {
      store.transaction(() => {
        store.setJson('profile', { hostName: 'corrupted' });
        throw new Error('forced rollback');
      });
    }, /forced rollback/);
    assert.deepEqual(store.getJson('profile'), { hostName: 'lianyue', level: 4 });

    const ev = store.appendEvent('quest_done', { id: 'q1', exp: 40 });
    assert.ok(ev.id >= 1);
    const listed = store.listEvents({ kind: 'quest_done', limit: 5 });
    assert.equal(listed.length, 1);
    assert.equal(listed[0].payload.exp, 40);

    writeFileSync(path.join(dir, 'monthly.json'), JSON.stringify({ remainMin: 88 }), 'utf8');
    const imported = store.importJsonFiles(dir, ['monthly']);
    assert.deepEqual(imported, ['monthly']);
    assert.deepEqual(store.getJson('monthly'), { remainMin: 88 });

    // FTS5 全文索引与安全查询
    assert.throws(() => store.upsertSearchDoc('', { title: 'bad' }), TypeError);
    store.upsertSearchDoc('doc1', { kind: 'artifact', title: 'SQLite WAL 架构', body: '使用 FTS5 加速本地全文检索' });
    store.upsertSearchDoc('doc2', { kind: 'artifact', title: 'Rust 所有权', body: '借用检查器与生命周期' });
    const ftsHits = store.searchDocs('SQLite "FTS5" + WAL');
    assert.equal(ftsHits.length, 1);
    assert.equal(ftsHits[0].id, 'doc1');

    // Embedding 向量持久化缓存与 fail-fast
    assert.throws(() => store.setEmbedding('doc1', { model: '', textHash: 'h1', vector: [1, 0] }), TypeError);
    assert.throws(() => store.setEmbedding('doc1', { model: 'nomic', textHash: 'h1', vector: [] }), TypeError);
    assert.throws(() => store.setEmbedding('doc1', { model: 'nomic', textHash: 'h1', vector: [NaN] }), TypeError);
    store.setEmbedding('doc1', { model: 'nomic-embed', textHash: 'sha1', vector: [0.8, 0.2, 0] });
    const cachedEmb = store.getEmbedding('doc1', { model: 'nomic-embed', textHash: 'sha1' });
    assert.deepEqual(cachedEmb.vector, [0.8, 0.2, 0]);
    assert.equal(store.getEmbedding('doc1', { model: 'other-model' }), null);
    assert.equal(store.listEmbeddings({ model: 'nomic-embed' }).length, 1);

    const st = store.stats();
    assert.ok(st.kvCount >= 2 && st.eventCount >= 1 && st.ftsCount === 2 && st.embeddingCount === 1);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('growth: FSRS-6 rating recall wiring and hybrid embedding memory retrieval', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-growth-fsrs6-'));
  try {
    const g = createGrowthEngine({ dataDir: dir });
    const q1 = g.createQuest({ kind: 'main', title: '理解 TCP 流量控制与背压', attrId: 'craft' });
    const c1 = g.completeQuest(q1.id, {
      evidenceType: 'artifact',
      note: '完整梳理了滑动窗口和背压控制的核心机制与实现要点',
      sessionValidSec: 900,
    });
    assert.equal(c1.ok, true);
    assert.throws(() => g.completeRecall(c1.artifact.id, { rating: 9 }), RangeError);
    const rec = g.completeRecall(c1.artifact.id, { rating: 4 });
    assert.equal(rec.ok, true);
    const stored = g.loadQuests().artifacts.find((a) => a.id === c1.artifact.id);
    assert.ok(stored.memoryStability > 2);
    assert.ok(typeof stored.memoryDifficulty === 'number' && stored.memoryDifficulty < 5);
    assert.ok(stored.nextRecallAt);

    // 注入本地向量测试混合检索 RRF 融合（即使字面词不重合也能通过语义向量召回）
    const quests = g.loadQuests();
    quests.artifacts[0].embedding = [0.9, 0.1, 0];
    writeFileSync(path.join(dir, 'quests.json'), JSON.stringify(quests, null, 2), 'utf8');
    const hits = g.retrieveRelatedMemories('完全不同的词', { limit: 3, queryEmbedding: [0.95, 0.05, 0] });
    assert.equal(hits.length, 1);
    assert.equal(hits[0].id, c1.artifact.id);
    assert.ok(hits[0].rrfScore > 0);
    // 通过 stateDb 持久化 Embedding 缓存召回（无需直接写入 quests.json）
    const db2 = openStateDb(path.join(dir, 'state.sqlite'));
    try {
      const g2 = createGrowthEngine({ dataDir: dir, stateDb: db2 });
      const q2 = g2.createQuest({ kind: 'main', title: '理解 QUIC 连接迁移', attrId: 'craft' });
      const c2 = g2.completeQuest(q2.id, {
        evidenceType: 'artifact',
        note: '整理了 Connection ID 路由与弱网切换机制',
        sessionValidSec: 600,
      });
      assert.equal(c2.ok, true);
      db2.setEmbedding(c2.artifact.id, { model: 'bge-small', textHash: 'h2', vector: [0, 0.99, 0.1] });
      const dbHits = g2.retrieveRelatedMemories('完全无关词', {
        limit: 3,
        queryEmbedding: [0, 1, 0],
        model: 'bge-small',
      });
      assert.equal(dbHits.length, 1);
      assert.equal(dbHits[0].id, c2.artifact.id);
      assert.ok(db2.stats().ftsCount >= 1);
    } finally {
      db2.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('ui-csp: host3 and hud contain zero inline event handlers and strict script-src self', () => {
  const host3Html = readFileSync(path.join(process.cwd(), 'app-guard/host3.html'), 'utf8');
  const host3Js = readFileSync(path.join(process.cwd(), 'app-guard/ui-modules/host3-app.js'), 'utf8');
  const hudHtml = readFileSync(path.join(process.cwd(), 'app-guard/hud.html'), 'utf8');
  const guardSrc = readFileSync(path.join(process.cwd(), 'app-guard/guard.mjs'), 'utf8');
  const inlineHandlerRe = /\bon(click|change|input|submit|keydown)=/i;
  assert.equal(inlineHandlerRe.test(host3Html), false, 'host3.html must not contain inline on*= handlers');
  assert.equal(inlineHandlerRe.test(host3Js), false, 'host3-app.js must not contain inline on*= handlers');
  assert.equal(inlineHandlerRe.test(hudHtml), false, 'hud.html must not contain inline on*= handlers');
  assert.equal(guardSrc.includes("script-src-attr 'unsafe-inline'"), false, 'HOST3_CSP must not allow unsafe-inline script attributes');
});

test('electron-hardening: main.js uses utilityProcess without ELECTRON_RUN_AS_NODE and defines quotaMode', () => {
  const mainSrc = readFileSync(path.join(process.cwd(), 'main.js'), 'utf8');
  const pkg = JSON.parse(readFileSync(path.join(process.cwd(), 'package.json'), 'utf8'));
  assert.equal(mainSrc.includes('utilityProcess.fork('), true);
  assert.equal(mainSrc.includes("ELECTRON_RUN_AS_NODE: '1'"), false);
  assert.equal(/\bconst\s+quotaMode\s*=/.test(mainSrc), true);
  assert.equal(pkg.build.electronFuses.runAsNode, false);
  assert.equal(pkg.build.electronFuses.enableNodeOptionsEnvironmentVariable, false);
  assert.equal(pkg.build.electronFuses.enableNodeCliInspectArguments, false);
});
