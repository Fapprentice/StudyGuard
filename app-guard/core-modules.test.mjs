import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { createProactiveEngine } from './proactive-engine.mjs';
import { createEvolutionEngine } from './evolution-engine.mjs';
import { createValidTime } from './validtime.mjs';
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
import {
  ORB_STATES,
  ORB_LEASE_MS,
  orbProfile,
  resolveOrbState,
  encodeOrbSignal,
  decodeOrbSignal,
  applyOrbState,
} from './ui-modules/orb-state.mjs';

test('HUD duration slider keeps task default and rejects invalid stops', () => {
  const src = readFileSync(new URL('./ui-modules/hud-app.js', import.meta.url), 'utf8');
  const duration = runInNewContext(src.slice(src.indexOf('function focusDuration('), src.indexOf('function updateDuration(')) + 'focusDuration');
  assert.deepEqual([0, 1, 2, 3].map(duration), [undefined, 15, 25, 45]);
  for (const index of [-1, 1.5, 4, NaN]) assert.throws(() => duration(index), /专注时长档位无效/);
});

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
  const assigned = { est: 10, baselineValidMin: 25 };
  assert.equal(judgeOne(assigned, {validMin: 25}).prog, 0);
  assert.equal(judgeOne(assigned, {validMin: 30}).why, '有效 5/10 分钟');
  assert.equal(judgeOne(assigned, {validMin: 35}).met, true);
  assert.equal(judgeOne({...assigned, dailyRole:'random'}, {validMin: 10}).met, true);
  assert.throws(() => judgeOne({...assigned, baselineValidMin:-1}, {validMin: 25}), /baselineValidMin/);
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

test('today view keeps only the chosen receipt open after refresh and omits empty rewards', () => {
  const src = readFileSync(new URL('./ui-modules/host3-app.js', import.meta.url), 'utf8');
  const view = src.slice(src.indexOf('// Main Quests'), src.indexOf('// Events & Daily'));
  const list = {};
  const main = ['first', 'second'].map(id => ({ id, title: id, attrId: 'focus', rewardExp: 10,
    rewardMin: 0, lastReceipt: { output: { summary: '笔记' } } }));
  runInNewContext(view, { p: {}, STATE: { quests: { main } }, runningSession: null, esc: String,
    document: { getElementById: () => list, querySelectorAll: () => [{ dataset: { quest: 'second' } }] } });
  assert.match(list.innerHTML, /data-quest="second" open/);
  assert.doesNotMatch(list.innerHTML, /data-quest="first" open|未设置入口|\+0 分钟自由时间/);
  assert.equal(list.innerHTML.match(/data-click="startQuest"/g).length, 2);
});

test('成长分区只展示所选内容，非法分区不能清空当前页面', () => {
  const src = readFileSync(new URL('./ui-modules/host3-app.js', import.meta.url), 'utf8');
  const html = readFileSync(new URL('./host3.html', import.meta.url), 'utf8');
  const panels = [...html.matchAll(/data-growth="(\w+)"/g)].map(([,growth]) => ({ dataset: { growth } }));
  const nav = html.match(/<nav class="growth-links"[\s\S]+?<\/nav>/)[0];
  const tabs = [...nav.matchAll(/data-a0="(\w+)"/g)].map(([,a0]) => ({
    dataset: { a0 }, setAttribute(name, value) { this[name] = value; },
    getAttribute(name) { return this[name]; }, offsetWidth: 90,
    getBoundingClientRect() { return { width: 90, left: tabs.indexOf(this) * 100 }; },
    style: { setProperty(name, value) { this[name] = value; } },
  }));
  const window = {};
  const trace = src.slice(src.indexOf('function alignTabTrace'),src.indexOf('function markDeskTab'));
  const reduceMotion = { matches: false };
  runInNewContext(trace + src.slice(src.indexOf('window.growthPage ='),src.indexOf('window.switchView =')), {
    window, reduceMotion, document: { querySelectorAll: sel => sel === '[data-growth]' ? panels : tabs },
  });
  assert.equal(tabs.length, 6);
  for (const tab of tabs) {
    window.growthPage(tab.dataset.a0);
    if (tab !== tabs[0]) assert.equal(tab.style['--trace-from'], '-100px');
    assert.throws(() => window.growthPage('invalid'), /未知成长分区/);
    assert.deepEqual(tabs.filter(t => t['aria-pressed'] === 'true'), [tab]);
    assert.deepEqual([...new Set(panels.filter(p => !p.hidden).map(p => p.dataset.growth))], [tab.dataset.a0]);
  }
  reduceMotion.matches = true;
  window.growthPage(tabs[0].dataset.a0);
  assert.equal(tabs[0].style['--trace-from'], undefined);
  assert.equal(tabs[0]['aria-pressed'], 'true');
});

test('知识库切换正文，拒绝筛选结果外的条目且保留原选择', () => {
  const src = readFileSync(new URL('./ui-modules/host3-app.js', import.meta.url), 'utf8');
  const entries = ['a','b'].map(note => ({ dataset:{ note }, setAttribute(name,value) { this[name] = value; } }));
  const readers = ['a','b'].map(reader => ({ dataset:{ reader } }));
  const select = runInNewContext(src.slice(src.indexOf('function selectArtifact('),src.indexOf('async function loadKbList')) + 'selectArtifact', {
    library: { querySelectorAll: sel => sel === '[data-note]' ? entries : readers },
  });
  select('b');
  assert.throws(() => select('missing'), /不在筛选结果/);
  assert.deepEqual(entries.map(item => item['aria-current']), ['false','true']);
  assert.deepEqual(readers.map(item => item.hidden), [true,false]);
});

test('副脑回复收起后保持收起，迟到的回复可重读，输入草稿不丢失', () => {
  const source = readFileSync(new URL('./ui-modules/host3-app.js', import.meta.url), 'utf8');
  const unread = new Set();
  const parts = {
    Input: { value: '下一条草稿', focus() {} },
    Answer: {}, Reply: {}, Dismiss: { focus() {} },
    Recall: { classList: { add: key => unread.add(key), remove: key => unread.delete(key) } },
    Send: { setAttribute(name, value) { this[name] = value; } },
    Ask: { setAttribute(name, value) { this[name] = value; } },
  };
  const context = { deskEl: key => parts[key], desk: { addEventListener() {} }, copilotPending: false };
  runInNewContext(source.slice(source.indexOf('function showDeskReply('),source.indexOf("deskEl('Now').onclick")), context);
  context.showDeskReply(true);
  context.setCopilotPending(true);
  assert.equal(parts.Send.disabled, true);
  assert.equal(parts.Ask['aria-busy'], 'true');
  parts.Dismiss.onclick();
  context.setCopilotPending(false);
  context.deskReply('已收到');
  assert.equal(parts.Answer.hidden, true);
  assert.equal(parts.Recall.hidden, false);
  assert.equal(unread.has('unread'), true);
  parts.Recall.onclick();
  assert.equal(parts.Answer.hidden, false);
  assert.equal(parts.Reply.textContent, '已收到');
  assert.equal(parts.Input.value, '下一条草稿');
  assert.equal(parts.Send.disabled, false);
  assert.equal(unread.size, 0);
});

test('副脑光球每帧重新投影光丝，拒绝非有限动画参数', () => {
  const src = readFileSync(new URL('./ui-modules/host3-app.js', import.meta.url), 'utf8');
  const draw = runInNewContext(src.slice(src.indexOf('function drawFilaments'), src.indexOf('function initDeskOrb')) + 'drawFilaments');
  let points;
  const ctx = {
    clearRect() { points = []; },
    beginPath() { points.push([]); },
    lineTo(x,y) { points.at(-1).push([x,y]); },
    closePath() { assert.ok(points.at(-1).length > 1); },
    stroke() { assert.ok(this.lineWidth > 0); },
  };
  draw(ctx,0,0,0);
  const first = points;
  draw(ctx,1,0,0);
  const middle = Math.floor(points.length / 2);
  assert.notDeepEqual(points[middle], first[middle]);
  assert.throws(() => draw(ctx,NaN,0,0), /有限数值/);
  assert.throws(() => draw(ctx,0,Infinity,0), /有限数值/);
});

test('今日工作台：零成果时显示平线，拒绝残缺或非法趋势，清除旧图', () => {
  const src = readFileSync(new URL('./ui-modules/host3-app.js', import.meta.url), 'utf8');
  const chart = { replaceChildren() { this.innerHTML = ''; } };
  const total = {};
  const weekTrend = { replaceChildren() { this.innerHTML = ''; } };
  const weekTotal = {};
  const render = runInNewContext(src.slice(src.indexOf('function renderDeskTrend'), src.indexOf('function renderDesk()')) + 'renderDeskTrend', {
    document: { getElementById: id => ({ weekTrend, weekTotal })[id] },
    STATE: { insights: { activeDays7: 0 } }, deskEl: key => key === 'Chart' ? chart : total, esc: String,
  });
  const days = Array.from({ length: 7 }, (_,i) => ({ date: '2026-12-0' + (i+1), label: String(i), count: 0 }));
  render(days);
  assert.equal(total.textContent, '0 条 · 0 天');
  assert.equal(chart.innerHTML.match(/cy="112"/g).length, 7);
  assert.equal(weekTrend.innerHTML.match(/cy="112"/g).length, 7);
  assert.equal(weekTotal.textContent, total.textContent);
  for (const {date} of days) {
    assert.ok(chart.innerHTML.includes('data-day="' + date + '"'));
    assert.ok(weekTrend.innerHTML.includes('data-day="' + date + '"'));
  }
  assert.doesNotMatch(chart.innerHTML, /class="desk-peak"/);
  render(days.map((day,i) => ({ ...day, count: i === 0 || i === 6 ? 3 : 0 })));
  assert.equal(chart.innerHTML.match(/class="desk-peak"/g).length, 2);
  assert.equal(chart.innerHTML.match(/<text x="\d+" y="140"/g).length, 3);
  for (const invalid of [days.slice(1), [...days.slice(1), { count: -1 }], [...days.slice(1), { count: NaN }]]) {
    render(days);
    render(invalid);
    assert.equal(weekTrend.innerHTML, '');
    assert.equal(weekTotal.textContent, '成果数据异常');
    assert.equal(chart.innerHTML, '');
    assert.equal(total.textContent, '成果数据异常');
  }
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

test('guard watch inputs require original metric timestamps, never packet capture or fallback', () => {
  const code = readFileSync(new URL('./guard.mjs', import.meta.url), 'utf8');
  const section = (a, b) => code.slice(code.indexOf(a), code.indexOf(b, code.indexOf(a)));
  const src = section('const watchTimeFor =', 'const autoD =') +
    section('const wm = watchSt.latest.metrics;', 'if (Object.keys(sigs).length)') +
    '\n({watchSleepPayload, sigs})';
  const nowMs = Date.now();
  const capturedAt = new Date(nowMs).toISOString();
  const measuredAt = new Date(nowMs - 60000).toISOString();
  const keys = ['hr','sleep','stress'];
  const sample = (patch = {}, stamp = measuredAt, enabled = true) => runInNewContext(src, { nowMs,
    watchSt: { enabled, latest: {
      capturedAt, metrics: { sleep: { hours: 7, score: 80 }, hr: 75, stress: 66 },
      metricTimes: Object.fromEntries(keys.map(key => [key, stamp])),
      metricMeta: Object.fromEntries(keys.map(key => [key, {
        measuredAt, quality: 'ok', fromFallback: false, stale: false, ...patch,
      }])),
    } },
  });
  const fresh = sample();
  assert.equal(fresh.watchSleepPayload.measuredAt, measuredAt);
  assert.equal(fresh.sigs.sleepWakeMs, nowMs - 60000);
  assert.equal(fresh.sigs.hr, 75);
  assert.equal(fresh.sigs.stress, 66);
  for (const bad of [sample({ stale: true }), sample({ fromFallback: true }), sample({ measuredAt: '' }, ''),
    sample({}, null), sample({ quality: 'unverified' }), sample({}, measuredAt, false), sample({}, capturedAt)]) {
    assert.equal(bad.watchSleepPayload, null);
    assert.deepEqual(Object.keys(bad.sigs), []);
  }
});

test('guard 4s timer: delayed poll respects lower bounds and reports faulty providers without settlement', t => {
  const start = new Date(2026, 5, 7, 12, 0, 40).getTime();
  t.mock.timers.enable({ apis: ['Date'], now: start });
  const guard = readFileSync(new URL('./guard.mjs', import.meta.url), 'utf8');
  const section = (a, b) => guard.slice(guard.indexOf(a), guard.indexOf(b, guard.indexOf(a)));
  const wiring = section('function readJson(p, def,', 'const WATCH = createWatchSync(') +
    section('const readPauseUntil =', 'const readFocusUntil =') +
    section('function runAutoExperiment(', 'const COMPANION = createCompanionEngine(');
  const scheduler = guard.slice(guard.lastIndexOf('setInterval(() => {', guard.indexOf('const r = EVOLUTION.settlePendingEpisodes()')),
    guard.indexOf('const archiveModel ='));
  for (const continuous of [true, false]) {
    t.mock.timers.setTime(start);
    const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-4s-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const vt = createValidTime({ file: path.join(dir, 'validtime.json'), cfg: { quota2: { validMinute: { enabled: true } } } });
    const errors = [];
    let poll, fault;
    const boot = () => runInNewContext(wiring + scheduler + '\n({engine: EVOLUTION, observe: observeBrowserEntertainment})', {
      norm: name => name.toLowerCase(), WATCH: null, AI_AUTOPILOT: { getCache: () => ({}) },
      Date, DATA_DIR: dir, INTERVAL: 4000, UNLOCK_PATH: 'fixture', VALIDT: vt, GROWTH: null,
      emitSystemPulse() { return { dispatchAccepted: true }; },
      createEvolutionEngine: opts => createEvolutionEngine({ ...opts, rng: () => 0.8 }),
      readFileSync() { if (fault) throw fault; return '{"until":null}'; },
      setInterval(fn) { poll = fn; return { unref() {} }; },
      HEALTH: { recordOk() {}, recordError(scope, e) { errors.push([scope, e]); } },
    });
    const { engine, observe } = boot();
    const page = { fresh: true, ageSec: 2, visible: true, tier: 'entertain', browser: 'chrome' };
    observe(page, 'Chrome');
    assert.equal(engine.getSnapshot().pendingCount, 0);
    vt.tick({ dtSec: 4 });
    observe(page, 'msedge');
    observe({ ...page, visible: false }, 'Chrome');
    observe({ ...page, fresh: false }, 'Chrome');
    assert.equal(engine.getSnapshot().pendingCount, 0);
    observe(page, 'Chrome');
    assert.equal(engine.getSnapshot().pendingCount, 1);
    assert.equal(engine.getSnapshot().observationEndsAtMs, start + 600000);
    for (let elapsed = 4; elapsed <= 648; elapsed += 4) {
      t.mock.timers.tick(4000);
      const learning = continuous || (elapsed >= 20 && elapsed < 140) || elapsed >= 560;
      vt.tick({ dtSec: 4, learning, hasInput: learning });
    }
    assert.ok(vt.studySecToday(9000) >= 180); // The late total is deliberately misleading.
    fault = Object.assign(Error('injected read failure'), { code: 'EACCES' });
    poll();
    assert.deepEqual(errors, [['evolution', fault]]);
    assert.equal(engine.getSettledEpisodes().length, 0);
    fault = null;
    poll();
    const [outcome] = engine.getSettledEpisodes();
    assert.equal(outcome.measurementKind, 'lower_bound');
    assert.ok(outcome.throughMs <= start + 600000);
    assert.equal(outcome.reward, continuous ? 1 : null);
    assert.equal(outcome.trained, continuous);
    assert.equal(engine.getSnapshot().historyCount, Number(continuous));
    assert.equal(engine.getSnapshot().lastTrainingBlocker, continuous ? '' : '已确认的时长不足以判定结果');
    assert.equal(engine.getSnapshot().delayedCount, Number(continuous));
    assert.equal(outcome.gainedSec, continuous ? 540 : null);
    const restarted = boot();
    assert.equal(restarted.engine.autoExperimentReadyAt(), start + 900000);
    t.mock.timers.setTime(start + 899999);
    vt.tick({ dtSec: 4 });
    restarted.observe(page, 'Chrome');
    assert.equal(restarted.engine.getSnapshot().pendingCount, 0);
    t.mock.timers.tick(1);
    restarted.observe(page, 'Chrome');
    assert.equal(restarted.engine.getSnapshot().pendingCount, 1);
  }
});

test('guard /api/page: assignment alone never proves an SSE dispatch; settlement reads the exact deadline', async t => {
  const start = new Date(2026, 5, 7, 12).getTime();
  t.mock.timers.enable({ apis: ['Date'], now: start });
  const guard = readFileSync(new URL('./guard.mjs', import.meta.url), 'utf8');
  const section = (a, b) => {
    const at = guard.indexOf(a);
    const end = guard.indexOf(b, at);
    assert.ok(at >= 0 && end > at);
    return guard.slice(at, end);
  };
  const code = [
    section('function emitSystemPulse(', 'let lastUltradianPulseAt'),
    section('function runAutoExperiment(', 'const COMPANION = createCompanionEngine('),
    '(async () => {',
    section("    if (url === '/api/page' && req.method === 'POST')", "    if (url === '/api/page/current')"),
    '})().then(() => ({ engine: EVOLUTION, observe: observeBrowserEntertainment }))',
  ].join('\n');
  for (const example of ['none', 'disabled', 'budget', 'closed', 'throws', 'accepted', 'control', 'paused', 'pausedAtStart']) {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'studyguard-page-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const calls = [];
    const messages = [];
    const logErrors = [];
    const receivers = new Set();
    if (example !== 'none') receivers.add({
      writableEnded: example === 'closed',
      write(value) {
        if (example === 'throws') throw new Error('simulated disconnect');
        messages.push(value);
        return false; // accepted by Node's stream, even with backpressure
      },
    });
    const proactive = createProactiveEngine({
      dataDir: dir,
      attentionGuard: () => example === 'budget' ? { veto: 'hourly_limit' } : null,
    });
    let paused = example === 'pausedAtStart';
    const page = { tier: 'entertain', visible: true, browser: 'msedge', fresh: true, ageSec: 0 };
    const { engine, observe } = await runInNewContext(code, {
      norm: name => name.toLowerCase(),
      Date, DATA_DIR: dir, GROWTH: null, INTERVAL: 4000,
      createEvolutionEngine: options => createEvolutionEngine({ ...options, rng: () => example === 'control' ? 0.1 : 0.8 }),
      readPauseUntil: () => paused ? start + 700000 : 0,
      VALIDT: { studySecAt(end, from, gap) {
        calls.push([end, from, gap]);
        return end === start ? 0 : 240;
      }, studyObservationAt(end, from, gap) {
        calls.push([end, from, gap]);
        return { kind: 'exact', seconds: end === start + 600000 ? 179 : 240, throughMs: end };
      } },
      AI_AUTOPILOT: { getCache: () => ({}) }, SYS: { enabled: example !== 'disabled' },
      WATCH: null, PROACTIVE: proactive, SSE_CLIENTS: receivers,
      url: '/api/page', req: { method: 'POST' }, cors: {}, res: { writeHead() {}, end() {} },
      readBody: async () => ({}), handlePage: async () => page,
      recordAttentionTier() {}, log: (...args) => logErrors.push(args),
    });
    assert.equal(engine.getSnapshot().pendingCount, 0);
    assert.deepEqual(messages, []);
    observe(page, 'Chrome');
    assert.equal(engine.getSnapshot().pendingCount, 0);
    observe(page, 'MsEdge');
    const read = () => JSON.parse(readFileSync(path.join(dir, 'evolution-state.json'), 'utf8'));
    if (example === 'pausedAtStart') {
      assert.equal(calls.length, 0);
      assert.deepEqual(messages, []);
      assert.deepEqual(logErrors, []);
      assert.equal(engine.getSnapshot().pendingCount, 0);
      continue;
    }
    const ep = read().pendingEpisodes[0];
    assert.deepEqual(logErrors, [], example);
    const accepted = example === 'accepted' || example === 'paused';
    assert.equal(messages.length, Number(accepted), example);
    if (example === 'control') assert.equal(ep.isControl, true);
    else {
      assert.equal(ep.delivery.delivered, accepted, example);
      assert.equal(ep.delivery.reason, accepted ? 'dispatch_accepted' :
        example === 'none' ? 'no_receiver' :
        ['closed', 'throws'].includes(example) ? 'dispatch_failed' : 'attention_veto');
    }
    paused = example === 'paused';
    engine.settlePendingEpisodes(start + 645000);
    if (example === 'paused') {
      assert.deepEqual(calls, [[start, start, 9000]]);
      const audit = read().settledEpisodes[0];
      assert.equal(audit.windowStatus, 'unavailable');
      assert.equal(audit.delivery.delivered, true);
      assert.equal(audit.reward, null);
      assert.equal(audit.trained, false);
      continue;
    }
    assert.deepEqual(calls, [[start, start, 9000], [start + 600000, start, 9000]]);
    const outcome = read().settledEpisodes[0];
    assert.equal(outcome.gainedSec, 179);
    assert.equal(outcome.reward, 0);
    assert.equal(outcome.trained, accepted || example === 'control', example);
    if (example === 'budget') assert.equal(engine.getSnapshot().lastTrainingBlocker, '提醒被打扰限制拦截');
    if (example === 'none') assert.equal(engine.getSnapshot().lastTrainingBlocker, '没有在线接收端');
  }
});

test('主动提醒采纳动作路由覆盖全部脉冲类型并拒绝非法输入', () => {
  const source = readFileSync(new URL('./ui-modules/host3-app.js', import.meta.url), 'utf8');
  const start = source.indexOf('function resolveProactivePulseAction(');
  const end = source.indexOf('async function executeProactivePulseAction(');
  assert.ok(start > 0 && end > start, 'resolveProactivePulseAction should exist in host3-app.js');
  const resolveAction = runInNewContext(`${source.slice(start, end)}; resolveProactivePulseAction`, {});

  assert.throws(() => resolveAction(null, {}), { name: 'TypeError', message: /non-null object/ });
  assert.throws(() => resolveAction('bad', {}), { name: 'TypeError', message: /non-null object/ });

  assert.equal(resolveAction({ kind: 'relapse_warning', message: '建议：立即生理叹息 60s', meta: { countermeasure: { action: 'breathing_reset', label: '立即生理叹息 60s' } } }, {}).type, 'breathing_reset');
  assert.equal(resolveAction({ kind: 'relapse_warning', message: '心魔预警', meta: { countermeasure: { action: 'protocol_shield', label: '启动护盾' } } }, {}).type, 'relapse_countermeasure');
  assert.equal(resolveAction({ kind: 'ultradian_rest', message: '离屏休息' }, {}).type, 'breathing_reset');
  assert.equal(resolveAction({ kind: 'cognitive_overload', message: '认知过载' }, {}).type, 'breathing_reset');
  assert.equal(resolveAction({ kind: 'camera_care', message: '护眼提醒' }, {}).type, 'breathing_reset');
  assert.equal(resolveAction({ kind: 'desk_return', message: '回到工位', meta: { resumeCard: { title: '微积分' } } }, {}).type, 'desk_return');
  assert.equal(resolveAction({ kind: 'morning_awaken', message: '晨间觉醒' }, {}).type, 'next_best_action');
  assert.equal(resolveAction({ kind: 'auto_encounter', message: '今日奇遇' }, { hiddenQuest: { accepted: false } }).type, 'accept_hidden_quest');
  assert.equal(resolveAction({ kind: 'auto_encounter', message: '今日奇遇' }, { hiddenQuest: { accepted: true } }).type, 'tasks');
  assert.equal(resolveAction({ kind: 'streak_guard', message: '护签提醒' }, {}).type, 'tasks');
  assert.equal(resolveAction({ kind: 'passive_study', message: '萃取笔记' }, {}).type, 'kb');
  assert.equal(resolveAction({ kind: 'ai_autodraft', message: '草拟知识卡' }, {}).type, 'hub');
  assert.deepEqual(
    { type: resolveAction({ kind: 'auto_chronicle', message: '编年史' }, {}).type, section: resolveAction({ kind: 'auto_chronicle', message: '编年史' }, {}).section },
    { type: 'growth', section: 'history' }
  );
  assert.deepEqual(
    { type: resolveAction({ kind: 'system_evolve', message: '进化' }, {}).type, section: resolveAction({ kind: 'system_evolve', message: '进化' }, {}).section },
    { type: 'growth', section: 'lab' }
  );
  assert.deepEqual(
    { type: resolveAction({ kind: 'learning_feedback', message: '方向反馈' }, {}).type, section: resolveAction({ kind: 'learning_feedback', message: '方向反馈' }, {}).section },
    { type: 'growth', section: 'plan' }
  );
  assert.deepEqual(
    { type: resolveAction({ kind: 'auto_protocol', message: '铸造契约' }, {}).type, section: resolveAction({ kind: 'auto_protocol', message: '铸造契约' }, {}).section },
    { type: 'growth', section: 'rhythm' }
  );
  assert.equal(resolveAction({ kind: 'remote_pause', message: '暂停托管' }, {}).type, 'autopilot');
  assert.equal(resolveAction({ kind: 'custom_nudge', message: '建议立即生理叹息 60s' }, {}).type, 'breathing_reset');
  assert.equal(resolveAction({ kind: 'unknown_kind', message: '其他提示' }, {}).type, 'proactive_modal');
});

test('副脑光球统一状态机：优先级一致、跨窗信号租约过期、全页面共享样式并拒绝非法输入', () => {
  const now = 1_700_000_000_000;
  assert.equal(resolveOrbState({ now }), 'idle');
  assert.equal(resolveOrbState({ now, focusing: true }), 'focus');
  assert.equal(resolveOrbState({ now, focusing: true, breakUntil: now + 60_000 }), 'rest');
  assert.equal(resolveOrbState({ now, focusing: true, breakUntil: now - 1 }), 'focus');
  assert.equal(resolveOrbState({ now, focusing: true, breakUntil: now + 60_000, errorUntil: now + 5000 }), 'error');
  assert.equal(resolveOrbState({ now, focusing: true, connected: false }), 'error');
  assert.equal(resolveOrbState({ now, connected: false, thinking: true }), 'thinking');
  assert.equal(resolveOrbState({ now, thinking: true, voice: 'listening' }), 'listening');
  assert.equal(resolveOrbState({ now, voice: 'thinking' }), 'thinking');

  assert.throws(() => resolveOrbState(null), TypeError);
  assert.throws(() => resolveOrbState({ now: NaN }), TypeError);
  assert.throws(() => resolveOrbState({ now, voice: 'shouting' }), RangeError);
  assert.throws(() => resolveOrbState({ now, thinking: 'yes' }), TypeError);
  assert.throws(() => resolveOrbState({ now, focusing: 1 }), TypeError);
  assert.throws(() => resolveOrbState({ now, errorUntil: Infinity }), TypeError);
  assert.throws(() => resolveOrbState({ now, breakUntil: NaN }), TypeError);

  for (const state of ORB_STATES) {
    const profile = orbProfile(state);
    assert.ok(Number.isFinite(profile.speed) && profile.speed > 0);
    assert.ok(Number.isFinite(profile.hue));
    assert.ok(typeof profile.label === 'string' && profile.label.length > 0);
  }
  assert.throws(() => orbProfile('unknown'), RangeError);

  const encoded = encodeOrbSignal({ voice: 'listening', thinking: true, errorUntil: now + 3000, breakUntil: now + 9000 }, now);
  assert.equal(encoded.leaseUntil, now + ORB_LEASE_MS);
  assert.deepEqual(decodeOrbSignal(JSON.stringify(encoded), now + 1000), {
    voice: 'listening',
    thinking: true,
    errorUntil: now + 3000,
    breakUntil: now + 9000,
  });
  assert.deepEqual(decodeOrbSignal(encoded, now + ORB_LEASE_MS + 1), {
    voice: '',
    thinking: false,
    errorUntil: 0,
    breakUntil: 0,
  });
  assert.deepEqual(decodeOrbSignal(null, now), { voice: '', thinking: false, errorUntil: 0, breakUntil: 0 });
  assert.throws(() => encodeOrbSignal(null, now), TypeError);
  assert.throws(() => decodeOrbSignal('{bad json', now), SyntaxError);
  assert.throws(() => decodeOrbSignal({ v: 2 }, now), TypeError);

  const rootEl = { dataset: {} };
  const hudEl = { dataset: {} };
  assert.equal(applyOrbState([rootEl, hudEl], 'focus'), true);
  assert.equal(rootEl.dataset.orb, 'focus');
  assert.equal(hudEl.dataset.orb, 'focus');
  assert.equal(applyOrbState([rootEl, hudEl], 'focus'), false);
  assert.throws(() => applyOrbState(rootEl, 'bad'), RangeError);

  const host3Html = readFileSync(new URL('./host3.html', import.meta.url), 'utf8');
  const hudHtml = readFileSync(new URL('./hud.html', import.meta.url), 'utf8');
  const orbCss = readFileSync(new URL('./ui-modules/orb-state.css', import.meta.url), 'utf8');
  const hudJs = readFileSync(new URL('./ui-modules/hud-app.js', import.meta.url), 'utf8');
  assert.match(host3Html, /href="\/assets\/orb-state\.css"/);
  assert.match(host3Html, /src="\/assets\/orb-state\.mjs"/);
  assert.match(hudHtml, /href="\/assets\/orb-state\.css"/);
  assert.match(hudJs, /from '\.\/orb-state\.mjs'/);
  for (const state of ORB_STATES) {
    assert.ok(orbCss.includes(`[data-orb="${state}"]`), `orb-state.css missing state ${state}`);
  }
});

test('审计回归契约：日志不递归、本机 Host 校验、手机路由全转发、弹窗遮罩安全结束与扩展跨站隔离', async () => {
  const guardSrc = readFileSync(new URL('./guard.mjs', import.meta.url), 'utf8');
  const logBody = guardSrc.slice(guardSrc.indexOf('function log('), guardSrc.indexOf('function quotaAudit('));
  assert.doesNotMatch(logBody, /catch\s*\([^)]*\)\s*\{[^}]*\blog\(/);
  assert.match(guardSrc, /forbidden_host/);
  assert.match(guardSrc, /url\.startsWith\('\/api\/mobile\/'\)/);
  assert.match(guardSrc, /SECRET_STORE\.decryptString\(rawTok\)/);
  assert.match(guardSrc, /function setPass\(pwd\)[\s\S]*?hashPasswordSalted\(pwd\)/);

  const host3App = readFileSync(new URL('./ui-modules/host3-app.js', import.meta.url), 'utf8');
  const modalSlice = host3App.slice(host3App.indexOf('function openSysModal('), host3App.indexOf('window.quickComplete'));
  const listeners = new Map();
  const dlg = {
    open: false,
    oncancel: null,
    showModal() { this.open = true; },
    close() {
      if (!this.open) return;
      this.open = false;
      const fn = listeners.get('close');
      if (fn) { listeners.delete('close'); fn(); }
    },
    addEventListener(name, fn) { listeners.set(name, fn); },
    removeEventListener(name) { listeners.delete(name); },
  };
  const els = {
    sysModal: dlg,
    sysModalTitle: {},
    sysModalMsg: {},
    sysModalInput: { style: {}, value: '', focus() {}, select() {} },
    sysModalOk: {},
    sysModalCancel: {},
  };
  const ctx = { document: { getElementById: id => els[id] }, setTimeout };
  runInNewContext(modalSlice + 'this.sysConfirm = sysConfirm; this.sysPrompt = sysPrompt;', ctx);
  const confirmPromise = ctx.sysConfirm('正文说明', '弹窗标题');
  assert.equal(els.sysModalTitle.textContent, '弹窗标题');
  assert.equal(els.sysModalMsg.textContent, '正文说明');
  dlg.close();
  assert.equal(await confirmPromise, false);

  const promptPromise = ctx.sysPrompt('输入提示', '80', '设定币价');
  assert.equal(els.sysModalTitle.textContent, '设定币价');
  assert.equal(els.sysModalMsg.textContent, '输入提示');
  assert.equal(els.sysModalInput.value, '80');
  dlg.close();
  assert.equal(await promptPromise, null);

  const popupJs = readFileSync(new URL('./extension/popup.js', import.meta.url), 'utf8');
  assert.match(popupJs, /s\.lastVote\.host === host/);
  assert.match(popupJs, /chrome\.runtime\.getURL\('config\.json'\)/);
  const bgJs = readFileSync(new URL('./extension/bg.js', import.meta.url), 'utf8');
  assert.doesNotMatch(bgJs, /onStartup\.addListener\(setupContextMenu\);\s*setupContextMenu\(\);/);
});
