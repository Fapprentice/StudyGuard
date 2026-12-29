import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createGrowthEngine } from './growth.mjs';
import { createQuota2 } from './quota2.mjs';
import { handleCopilotRoutes } from './routes-copilot.mjs';
import {
  createPendingActionStore,
  detectDeterministicAction,
  extractAiAction,
} from './copilot-actions.mjs';

test('GROWTH.resetGrowthData enforces confirm:true, writes pre-reset backup, and resets progress cleanly', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-reset-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const g = createGrowthEngine({ dataDir: dir });
  g.updateProfile({ hostName: '测试学者' });
  g.addAttributeExp('focus', 240, '测试积累');
  const q = g.createQuest({ kind: 'main', title: '旧主线任务', attrId: 'focus' });
  g.completeQuest(q.id, { evidenceType: 'artifact', note: '完成旧任务并沉淀一份详细复盘总结', currentValidSec: 900 });
  assert.ok(g.getDashboard().artifacts.length >= 1);
  assert.ok(g.getProfile().attributes.find((a) => a.id === 'focus').exp > 0);

  // Fail-fast without confirm: true
  assert.throws(() => g.resetGrowthData(), TypeError);
  assert.throws(() => g.resetGrowthData({ confirm: false }), TypeError);
  assert.throws(() => g.resetGrowthData({ confirm: true, keepIdentity: 'yes' }), TypeError);

  const res = g.resetGrowthData({ confirm: true, keepIdentity: true });
  assert.equal(res.ok, true);
  assert.ok(existsSync(path.join(res.backupDir, 'profile.json')));
  assert.ok(existsSync(path.join(res.backupDir, 'quests.json')));
  const backedUp = JSON.parse(readFileSync(path.join(res.backupDir, 'profile.json'), 'utf8'));
  assert.ok(backedUp.attributes.find((a) => a.id === 'focus').exp > 0);

  const afterProfile = g.getProfile();
  assert.equal(afterProfile.hostName, '测试学者');
  assert.equal(afterProfile.onboarded, false);
  assert.equal(afterProfile.coins, 0);
  for (const attr of afterProfile.attributes) {
    assert.equal(attr.exp, 0);
    assert.equal(attr.level, 1);
  }
  const afterDash = g.getDashboard();
  assert.equal(afterDash.artifacts.length, 0);
  assert.equal(afterDash.activeSession, null);
});

test('copilot executable actions: deterministic intents, AI <<ACTION>> execution, and single-use confirmation for reset & delete', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-copilot-act-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const g = createGrowthEngine({ dataDir: dir });
  const q2 = createQuota2({ file: path.join(dir, 'monthly.json') });
  const pendingActions = createPendingActionStore();

  g.addAttributeExp('focus', 180, '先积累一点经验');
  const existing = g.createQuest({ kind: 'main', title: '深入阅读数据库内核', attrId: 'focus' });

  let nextAiReply = '';
  const req = { method: 'POST', headers: { origin: 'http://127.0.0.1:39100', host: '127.0.0.1:39100', 'content-type': 'application/json' } };
  const callRoute = async (url, body) => {
    let status = 0;
    let payload = null;
    await handleCopilotRoutes(req, {
      writeHead(code) { status = code; },
      end(data) { payload = JSON.parse(data); },
    }, {
      url,
      isLoopback: true,
      port: 39100,
      cors: {},
      originOk: () => true,
      readBody: async () => body,
      resolveT2: () => ({ local: true, baseUrl: 'http://127.0.0.1:8080/v1', model: 'local-demo' }),
      modelCfgOf: () => ({}),
      chatText: async () => ({ text: nextAiReply, model: 'local-demo' }),
      GROWTH: g,
      QUOTA2: q2,
      VALIDT: { summary: () => ({ validSec: 600 }) },
      WATCH: { status: () => ({ hostVitalState: { label: '平稳' } }), publishQuota: async () => true },
      emitSystemPulse: () => {},
      getAttentionCoherence: () => ({ label: '稳定' }),
      buildFullObsidianContext: () => '',
      quotaAudit: () => {},
      pendingActions,
      log: () => {},
    });
    return { status, payload };
  };

  // 1) "重新开始" creates a confirmation card, does NOT reset yet
  const askReset = await callRoute('/api/growth/chat', { message: '重新开始', localOnly: true });
  assert.equal(askReset.status, 200);
  assert.equal(askReset.payload.pendingAction.type, 'reset_growth');
  assert.equal(askReset.payload.actionTaken, null);
  assert.ok(g.getProfile().attributes.find((a) => a.id === 'focus').exp > 0);

  // Cancel consumes token; replay returns 409
  const canceled = await callRoute('/api/growth/copilot/confirm', { token: askReset.payload.pendingAction.token, decision: 'cancel' });
  assert.equal(canceled.status, 200);
  assert.equal(canceled.payload.executed, false);
  const replayed = await callRoute('/api/growth/copilot/confirm', { token: askReset.payload.pendingAction.token, decision: 'confirm' });
  assert.equal(replayed.status, 409);

  // 2) Safe deterministic actions execute immediately: start_session, stop_session, start_rest, pause_autopilot, set_autopilot
  const startFocus = await callRoute('/api/growth/chat', { message: '开始专注 30 分钟', localOnly: true });
  assert.equal(startFocus.payload.actionTaken.type, 'start_session');
  assert.ok(g.loadQuests().activeSession);

  const stopFocus = await callRoute('/api/growth/chat', { message: '停止专注', localOnly: true });
  assert.equal(stopFocus.payload.actionTaken.type, 'stop_session');
  assert.equal(g.loadQuests().activeSession, null);

  const rest = await callRoute('/api/growth/chat', { message: '休息 15 分钟', localOnly: true });
  assert.equal(rest.payload.actionTaken.type, 'start_rest');
  assert.equal(q2.isPaused(), true);

  const pausePilot = await callRoute('/api/growth/chat', { message: '暂停托管', localOnly: true });
  assert.equal(pausePilot.payload.actionTaken.type, 'pause_autopilot');
  assert.equal(g.getProfile().rules.autopilot, false);

  const resumePilot = await callRoute('/api/growth/chat', { message: '恢复托管', localOnly: true });
  assert.equal(resumePilot.payload.actionTaken.type, 'set_autopilot');
  assert.equal(g.getProfile().rules.autopilot, true);

  // 3) AI structured <<ACTION:...>> executes safe action and strips tag from visible reply
  nextAiReply = '好的，已为你安排好学习计划。\n<<ACTION:{"type":"create_quest","args":{"title":"手写Raft日志复制","estMin":40}}>>';
  const aiCreate = await callRoute('/api/growth/chat', { message: '今天我想学点分布式共识相关的硬核内容', localOnly: true });
  assert.equal(aiCreate.payload.actionTaken.type, 'create_quest');
  assert.doesNotMatch(aiCreate.payload.reply, /<<ACTION:/);
  assert.ok(g.loadQuests().main.some((m) => m.title === '手写Raft日志复制' && m.estMin === 40));

  // 4) AI emitting destructive <<ACTION:reset_growth>> still requires explicit user confirmation!
  nextAiReply = '理解你想清空过往，请确认后立即执行。\n<<ACTION:{"type":"reset_growth","args":{"keepIdentity":true}}>>';
  const aiReset = await callRoute('/api/growth/chat', { message: '帮我把之前积累的一切都归零翻篇吧', localOnly: true });
  assert.equal(aiReset.payload.pendingAction.type, 'reset_growth');
  assert.equal(aiReset.payload.actionTaken, null);
  assert.doesNotMatch(aiReset.payload.reply, /<<ACTION:/);

  // Confirm reset -> actually wipes EXP and resets quests!
  const confirmed = await callRoute('/api/growth/copilot/confirm', { token: aiReset.payload.pendingAction.token, decision: 'confirm' });
  assert.equal(confirmed.status, 200);
  assert.equal(confirmed.payload.executed, true);
  assert.equal(confirmed.payload.actionTaken.type, 'reset_growth');
  assert.equal(g.getProfile().attributes.find((a) => a.id === 'focus').exp, 0);
  assert.equal(g.loadQuests().main.some((m) => m.id === existing.id), false);

  // 5) Disallowed / malformed <<ACTION:...>> tags are stripped and never executed
  const bad = extractAiAction('正常建议\n<<ACTION:{"type":"run_shell","args":{"cmd":"calc"}}>>');
  assert.equal(bad.text, '正常建议');
  assert.equal(bad.action, null);
  assert.equal(detectDeterministicAction('帮我清空全部成长数据').type, 'reset_growth');
});

test('copilot full-system actions: KB, growth, UI/device controls, vision capture, confirmed reward redeem, and multimodal validation', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-copilot-full-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const g = createGrowthEngine({ dataDir: dir });
  const q2 = createQuota2({ file: path.join(dir, 'monthly.json') });
  const pendingActions = createPendingActionStore();

  // Give the user enough coins to redeem a reward
  g.completeQuest(g.createQuest({ kind: 'main', title: '前置算法训练', attrId: 'focus' }).id, {
    evidenceType: 'artifact',
    note: '完成前置算法训练并整理核心复杂度推导笔记，积累金币与经验',
    currentValidSec: 1800,
  });
  const addedShop = g.addShopItem({ title: '测试休息券', costCoins: 10, grantMinutes: 15 });
  const shopItem = addedShop.item;
  assert.ok(shopItem, 'custom shop item should exist');

  let syncedObsidian = 0;
  const capturedLocalMsgs = [];
  const req = { method: 'POST', headers: { origin: 'http://127.0.0.1:39100', host: '127.0.0.1:39100', 'content-type': 'application/json' } };
  const callRoute = async (url, body) => {
    let status = 0;
    let payload = null;
    await handleCopilotRoutes(req, {
      writeHead(code) { status = code; },
      end(data) { payload = JSON.parse(data); },
    }, {
      url,
      isLoopback: true,
      port: 39100,
      cors: {},
      originOk: () => true,
      readBody: async () => body,
      resolveT2: () => ({ local: true, baseUrl: 'http://127.0.0.1:8080/v1', model: 'local-vlm' }),
      modelCfgOf: () => ({}),
      chatText: async (_cfg, msgs) => {
        capturedLocalMsgs.push(msgs);
        return { text: '画面光线明亮，桌面整洁，建议保持坐姿。', model: 'local-vlm' };
      },
      GROWTH: g,
      QUOTA2: q2,
      VALIDT: { summary: () => ({ validSec: 1200 }) },
      WATCH: { status: () => ({ hostVitalState: { label: '充沛', score: 86 }, hr: 68 }), publishQuota: async () => true },
      CAMERA_STATE: { enabled: true, present: true, awaySec: 0, ambientLuma: 112, postureHint: 'normal', updatedAt: Date.now() },
      OBSIDIAN: {
        syncNow: async () => { syncedObsidian += 1; return { ok: true, count: 4 }; },
      },
      emitSystemPulse: () => {},
      getAttentionCoherence: () => ({ label: '稳定' }),
      buildFullObsidianContext: () => '',
      quotaAudit: () => {},
      pendingActions,
      log: () => {},
    });
    return { status, payload };
  };

  // 1) KB save_note, search_kb, start_feynman, sync_obsidian
  const savedNote = await callRoute('/api/growth/chat', {
    message: '保存到知识库：动态规划状态压缩：用滚动数组把空间复杂度从 O(N*W) 降到 O(W)',
    localOnly: true,
  });
  assert.equal(savedNote.status, 200);
  assert.equal(savedNote.payload.actionTaken.type, 'save_note');
  assert.equal(savedNote.payload.actionTaken.uiEffect.type, 'search_kb');
  assert.ok(g.getDashboard().artifacts.some((a) => a.questTitle === '动态规划状态压缩'));

  // Privacy guard blocks secrets in save_note
  const secretNote = await callRoute('/api/growth/chat', {
    message: '保存到知识库：我的密钥：sk-1234567890abcdef1234567890',
    localOnly: true,
  });
  assert.equal(secretNote.payload.actionTaken, null);
  assert.match(secretNote.payload.reply, /密码|密钥|敏感隐私/);

  const kbSearch = await callRoute('/api/growth/chat', { message: '搜索知识库 动态规划', localOnly: true });
  assert.equal(kbSearch.payload.actionTaken.type, 'search_kb');
  assert.deepEqual(kbSearch.payload.actionTaken.uiEffect, { type: 'search_kb', query: '动态规划' });

  const feynman = await callRoute('/api/growth/chat', { message: '费曼抽考 动态规划', localOnly: true });
  assert.equal(feynman.payload.actionTaken.type, 'start_feynman');
  assert.deepEqual(feynman.payload.actionTaken.uiEffect, { type: 'feynman_quiz', topic: '动态规划' });

  const syncKb = await callRoute('/api/growth/chat', { message: '同步知识库', localOnly: true });
  assert.equal(syncKb.payload.actionTaken.type, 'sync_obsidian');
  assert.equal(syncedObsidian, 2);

  // 2) Growth actions: breathing_reset, inscribe_chronicle, decompose_goal, run_evolution
  const breathe = await callRoute('/api/growth/chat', { message: '开始生理叹息', localOnly: true });
  assert.equal(breathe.payload.actionTaken.type, 'breathing_reset');
  assert.equal(breathe.payload.actionTaken.uiEffect.type, 'open_breathing');

  const chronicle = await callRoute('/api/growth/chat', { message: '写今日编年史：攻克滚动数组优化', localOnly: true });
  assert.equal(chronicle.payload.actionTaken.type, 'inscribe_chronicle');
  assert.equal(chronicle.payload.actionTaken.uiEffect.section, 'history');

  const decomp = await callRoute('/api/growth/chat', { message: '拆解目标：三天刷完图论最短路专题', localOnly: true });
  assert.equal(decomp.payload.actionTaken.type, 'decompose_goal');
  assert.deepEqual(decomp.payload.actionTaken.uiEffect, { type: 'decompose_goal', goal: '三天刷完图论最短路专题' });

  const evo = await callRoute('/api/growth/chat', { message: '评估系统进化', localOnly: true });
  assert.equal(evo.payload.actionTaken.type, 'run_evolution');
  assert.deepEqual(evo.payload.actionTaken.uiEffect, { type: 'navigate', view: 'growth', section: 'overview' });

  // 3) UI & device controls + explicit camera capture_vision
  const darkTheme = await callRoute('/api/growth/chat', { message: '切换深色模式', localOnly: true });
  assert.deepEqual(darkTheme.payload.actionTaken.uiEffect, { type: 'set_theme', mode: 'dark' });

  const navShop = await callRoute('/api/growth/chat', { message: '打开奖励商店', localOnly: true });
  assert.deepEqual(navShop.payload.actionTaken.uiEffect, { type: 'navigate', view: 'growth', section: 'shop' });

  const openWallet = await callRoute('/api/growth/chat', { message: '打开时间钱包', localOnly: true });
  assert.deepEqual(openWallet.payload.actionTaken.uiEffect, { type: 'open_panel', panel: 'wallet' });

  const syncWatch = await callRoute('/api/growth/chat', { message: '同步手表', localOnly: true });
  assert.deepEqual(syncWatch.payload.actionTaken.uiEffect, { type: 'sync_devices', target: 'watch' });

  const lookCam = await callRoute('/api/growth/chat', { message: '看看我这里光线够吗', localOnly: true });
  assert.equal(lookCam.payload.actionTaken.type, 'capture_vision');
  assert.equal(lookCam.payload.actionTaken.uiEffect.type, 'capture_vision');

  // 4) Confirmed reward redemption (and insufficient coins rejection)
  const expensive = g.addShopItem({ title: '超级豪华大礼', costCoins: 4999, grantMinutes: 30 }).item;
  const tooExpensive = await callRoute('/api/growth/chat', { message: `兑换「${expensive.title}」`, localOnly: true });
  assert.equal(tooExpensive.payload.pendingAction ?? null, null);
  assert.match(tooExpensive.payload.reply, /不足/);

  const coinsBefore = g.getProfile().coins;
  assert.ok(coinsBefore >= shopItem.costCoins, 'user should have enough coins');
  const askRedeem = await callRoute('/api/growth/chat', { message: `兑换「${shopItem.title}」`, localOnly: true });
  assert.equal(askRedeem.payload.pendingAction.type, 'redeem_reward');
  assert.equal(g.getProfile().coins, coinsBefore);

  const earnedBefore = q2.summary().earnedMin;
  const confirmRedeem = await callRoute('/api/growth/copilot/confirm', {
    token: askRedeem.payload.pendingAction.token,
    decision: 'confirm',
  });
  assert.equal(confirmRedeem.status, 200);
  assert.equal(confirmRedeem.payload.executed, true);
  assert.equal(confirmRedeem.payload.actionTaken.type, 'redeem_reward');
  assert.equal(g.getProfile().coins, coinsBefore - shopItem.costCoins);
  assert.equal(q2.summary().earnedMin, earnedBefore + (shopItem.grantMinutes || 0));

  // 5) Multimodal imageDataUrl validation & forwarding (plus vision context injection)
  const badImg = await callRoute('/api/growth/chat', {
    message: '帮我看图',
    localOnly: true,
    imageDataUrl: 'https://evil.example/img.png',
  });
  assert.equal(badImg.status, 400);
  assert.match(badImg.payload.error, /图片格式不支持/);

  const tinyPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aK1cAAAAASUVORK5CYII=';
  const imgResp = await callRoute('/api/growth/chat', {
    message: '看看这张学习桌照片',
    localOnly: true,
    imageDataUrl: tinyPng,
  });
  assert.equal(imgResp.status, 200);
  assert.equal(imgResp.payload.ok, true);
  const lastMsgs = capturedLocalMsgs.at(-1);
  assert.ok(Array.isArray(lastMsgs[1].content), 'multimodal user content should be an array');
  assert.equal(lastMsgs[1].content[1].type, 'image_url');
  assert.equal(lastMsgs[1].content[1].image_url.url, tinyPng);
  assert.match(lastMsgs[1].content[0].text, /在座/);
  assert.match(lastMsgs[1].content[0].text, /112/);
});

test('only explicit camera requests reach loopback vision without redirects or remote fallback', async t => {
  assert.equal(extractAiAction('<<ACTION:{"type":"capture_vision","args":{}}>>').action, null);
  const frame = 'data:image/jpeg;base64,AAAA';
  const config = { enabled: true, local: true, protocol: 'openai', model: 'test', baseUrl: 'http://127.0.0.1:3456/v1' };
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push({ url, options });
    const message = { content: '本机识图成功' };
    return Response.json(url.endsWith('/api/chat') ? { message } : { choices: [{ message }] });
  });
  const call = async overrides => {
    let status;
    await handleCopilotRoutes({ method: 'POST' }, {
      writeHead(code) { status = code; }, end() {},
    }, {
      url: '/api/growth/chat', originOk: () => true, CAMERA_STATE: { enabled: true },
      readBody: async () => ({ imageSource: 'camera', imageDataUrl: frame, localOnly: true, ...overrides }),
      resolveT2: () => config, modelCfgOf: () => ({}),
    });
    return status;
  };
  assert.equal(await call({ cloudRevision: 'stale' }), 400);
  assert.equal(await call({ agentRevision: 'stale' }), 400);
  assert.equal(await call({ localOnly: false }), 400);
  assert.equal(await call({}), 200);
  assert.equal(calls[0].options.redirect, 'error');
  assert.equal(JSON.parse(calls[0].options.body).messages[0].content[1].image_url.url, frame);
  config.protocol = 'ollama';
  assert.equal(await call({}), 200);
  assert.deepEqual(JSON.parse(calls[1].options.body).messages[0].images, ['AAAA']);
  for (const url of ['http://192.168.1.2', 'https://remote.invalid', 'https://localhost.example.org']) {
    config.baseUrl = url;
    assert.equal(await call({}), 502);
  }
  assert.equal(calls.length, 2);
});
