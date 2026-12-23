import { createAiAutopilot } from './ai-autopilot.mjs';
import { handleCopilotRoutes } from './routes-copilot.mjs';
import { handleAiRoutes } from './routes-ai.mjs';
import { handleGrowthRoutes } from './routes-growth.mjs';
import { createMemoryStore } from './memory-store.mjs';
import { BudgetExceededError, createAiDispatcher, createJournal, createMeter, needsDepth, privacyFilter, sensitive } from './ai-router.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCloudChat } from './cloud-chat.mjs';
import { createSecretStore } from './secret-store.mjs';

test('cloud chat: explicit requests only, encrypted storage, endpoint binding and revocation', async t => {
  const dataDir = mkdtempSync(path.join(os.tmpdir(),'sg-cloud-'));
  t.after(()=>rmSync(dataDir,{recursive:true,force:true}));
  const file = path.join(dataDir,'cloud-chat.json');
  const secrets = createSecretStore({dataDir,useDpapi:false});
  const calls = [];
  const service = createCloudChat({file,secrets,write:writeFileSync,request:async(url,opts)=>{
    calls.push({url,opts});
    return {ok:true,json:async()=>({choices:[{message:{content:'OK'}}]})};
  }});
  const input = {action:'save',baseUrl:'https://example.com/v1/',model:'demo',apiKey:'test-cloud-secret',enabled:true,revision:null};
  for (const baseUrl of ['http://example.com','https://secret@example.com/v1','https://example.com/?key=A','https://example.com/chat/completions']) {
    await assert.rejects(service.run({...input,baseUrl}),/HTTPS/);
  }
  await assert.rejects(service.run({...input,apiKey:''}),/API Key/);
  await assert.rejects(service.run({...input,enabled:1}),/无效/);
  const state = await service.run(input);
  assert.equal(calls.length,0);
  assert.ok(!JSON.stringify(state).includes(input.apiKey));
  assert.ok(!readFileSync(file,'utf8').includes(input.apiKey));
  assert.match(readFileSync(file,'utf8'),/enc:v1:/);
  const change = {...input,revision:state.revision,apiKey:''};
  await assert.rejects(service.run({...change,action:'test',baseUrl:'https://different.example.com'}),/API Key/);
  assert.equal(calls.length,0);
  await service.run({...change,action:'test'});
  assert.equal(calls[0].url,'https://example.com/v1/chat/completions');
  assert.equal(calls[0].opts.redirect,'error');
  assert.equal(calls[0].opts.headers.Authorization,'Bearer '+input.apiKey);
  const ask = {action:'ask',message:'hello',revision:state.revision};
  assert.equal((await service.run(ask)).reply,'OK');
  assert.deepEqual(JSON.parse(calls[1].opts.body).messages,[{role:'user',content:'hello'}]);
  const disabled = await service.run({...change,enabled:false});
  await assert.rejects(service.run(ask),/变化/);
  await assert.rejects(service.run({...ask,revision:disabled.revision}),/启用/);
  await service.run({action:'clear',revision:disabled.revision});
  assert.equal(service.status().configured,false);
  assert.equal(calls.length,2);
});

test('model discovery accepts a new or saved key without a model and never forwards it to a different endpoint', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(),'sg-models-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file = path.join(dir,'cloud-chat.json');
  const secrets = createSecretStore({dataDir:dir,useDpapi:false});
  let result = {data:[{id:'z-chat'},{id:'a-chat'},{id:'a-chat'}]};
  let count = 0;
  const service = createCloudChat({file,secrets,write:writeFileSync,request:async(url,opts)=>{
    count++;
    assert.equal(url,'https://example.com/v1/models');
    assert.equal(opts.method,'GET');
    assert.equal(opts.redirect,'error');
    assert.equal(opts.body,undefined);
    assert.equal(opts.headers.Authorization,'Bearer sample-key');
    return {ok:true,json:async()=>result};
  }});
  const input = {action:'models',baseUrl:'https://example.com/v1/',apiKey:'sample-key',revision:null};
  assert.deepEqual((await service.run(input)).models,['a-chat','z-chat']);
  assert.equal(service.status().configured,false);
  const {revision} = await service.run({...input,action:'save',enabled:true,model:'z-chat'});
  const saved = {...input,revision,apiKey:''};
  assert.deepEqual((await service.run(saved)).models,['a-chat','z-chat']);
  await assert.rejects(service.run({...saved,baseUrl:'https://other.example/v1'}),/API Key/);
  await assert.rejects(service.run({...saved,baseUrl:'https://example.com/v1/models'}),/HTTPS/);
  await assert.rejects(service.run(input),/配置已变化/);
  assert.equal(count,2);
  result = {data:[{id:42}]};
  await assert.rejects(service.run(saved),/无效 ID/);
  result = {};
  await assert.rejects(service.run(saved),/模型列表/);
  assert.equal(service.status().model,'z-chat');
});

test('mode persistence, scope validation, redaction and revocation',async t=>{
  const dataDir=mkdtempSync(path.join(os.tmpdir(),'sg-modes-'));
  t.after(()=>rmSync(dataDir,{recursive:true,force:true}));
  const calls=[];
  const service=createCloudChat({file:path.join(dataDir,'config.json'),secrets:createSecretStore({dataDir,useDpapi:false}),write:writeFileSync,request:async(url,opts)=>{
    calls.push(opts.body);
    return {ok:true,json:async()=>({choices:[{message:{content:'answer'}}]})};
  }});
  const input={action:'save',revision:null,enabled:true,apiKey:'demo-key',model:'demo',baseUrl:'https://example.org/v1'};
  await assert.rejects(service.run({...input,scopes:['wildcard']}),/授权/);
  const saved=await service.run({...input,scopes:['tasks']});
  assert.equal(saved.mode,'local');
  await assert.rejects(service.run({action:'mode',revision:saved.revision,mode:'bad'}),/模式/);
  const active=await service.run({action:'mode',revision:saved.revision,mode:'hybrid'});
  assert.equal(service.status().mode,'hybrid');
  assert.deepEqual(active.scopes,['tasks']);
  const messages=[{role:'user',content:'电话 13812345678'}];
  assert.equal(await service.infer(active,messages),'answer');
  assert.doesNotMatch(calls[0],/13812345678/);
  await service.run({action:'mode',revision:active.revision,mode:'local'});
  await assert.rejects(service.infer(active,messages),/配置已变化/);
  assert.equal(calls.length,1);
});

test('background generation requires separate consent and active autopilot',async t=>{
  const dataDir=mkdtempSync(path.join(os.tmpdir(),'sg-auto-'));
  t.after(()=>rmSync(dataDir,{recursive:true,force:true}));
  const scopes=[];
  let autopilot=true;
  const calls=[];
  const engine=createAiAutopilot({dataDir,getAiModelCfg:()=>null,
    GROWTH:{getProfile:()=>({rules:{autopilot}}),loadQuests:()=>({main:[]})},
    cloudChat:{status:()=>({enabled:true,mode:'cloud',scopes}),infer:async(state,messages)=>{
      calls.push(messages);
      return JSON.stringify({headline:'今日计划',body:'先读一页'});
    }}});
  assert.equal((await engine.tick()).skipped,'no_model');
  scopes.push('background');
  autopilot=false;
  assert.equal((await engine.tick()).skipped,'no_model');
  autopilot=true;
  assert.ok((await engine.tick({maxTasksPerTick:1})).executed.includes('briefing'));
  assert.equal(calls.length,1);
  scopes.length=0;
  assert.equal((await engine.tick()).skipped,'no_model');
});

test('copilot runs commands locally and only shares selected data on hybrid fallback',async()=>{
  const calls=[];
  const scopes=['tasks'];
  const req={method:'POST',headers:{origin:'http://localhost:39100',host:'localhost:39100','content-type':'application/json'}};
  const run=async(message,cloudRevision='current')=>{
    let result;
    await handleCopilotRoutes(req,{writeHead(){},end(data){result=JSON.parse(data);}},{url:'/api/growth/chat',isLoopback:true,port:39100,
      originOk:()=>true,readBody:()=>({message,cloudRevision}),resolveT2:()=>null,modelCfgOf:()=>null,
      GROWTH:{getDashboard:()=>({quests:{main:[{title:'TASK'}]}}),retrieveRelatedMemories:()=>[{title:'MEMORY'}],createQuest:item=>item},
      MOBILE:{publishQuota:async()=>true},emitSystemPulse:()=>true,WATCH:{status:()=>({})},QUOTA2:{summary:()=>({})},
      EVOLUTION:{detectLifeContextFromText:()=>null},buildFullObsidianContext:()=>'NOTES',
      cloudChat:{status:()=>({enabled:true,revision:'current',mode:'hybrid',scopes}),infer:async(state,messages)=>{
        calls.push(JSON.stringify(messages));return 'answer';
      }}});
    return result;
  };
  assert.equal((await run('把复习数学加入今日主线','stale')).ok,false);
  assert.equal((await run('把复习数学加入今日主线')).actionTaken.type,'create_quest');
  assert.equal(calls.length,0);
  assert.equal((await run('怎么学')).source,'云端');
  assert.match(calls[0],/TASK/);
  assert.doesNotMatch(calls[0],/MEMORY|NOTES/);
  scopes.splice(0,1,'memory','notes');
  await run('怎么学');
  assert.match(calls[1],/MEMORY.*NOTES/);
  assert.doesNotMatch(calls[1],/TASK/);
});

test('encrypted journal: cross-model persistence, semantic recall, sensitive/forbidden guard and race-safe clear', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-journal-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'copilot-journal.json');
  const secrets = createSecretStore({ dataDir: dir, useDpapi: false });
  const journal = createJournal(file, secrets, writeFileSync);
  const blocked = (txt) => txt.includes('机密代号');

  assert.equal(journal.status().enabled, true);
  assert.equal(journal.status().count, 0);

  const t1 = journal.recall('如何学习 SQLite 索引优化', blocked);
  assert.ok(t1);
  assert.equal(journal.append(t1, '如何学习 SQLite 索引优化', '先掌握 B-Tree 联合索引的最左前缀原则', blocked, { source: '本地' }), true);
  const disk = readFileSync(file, 'utf8');
  assert.match(disk, /enc:v1:/);
  assert.ok(!disk.includes('SQLite'));
  assert.ok(!disk.includes('最左前缀'));

  // Sensitive and forbidden turns are never stored or recalled
  const t2 = journal.recall('我的密码是 Abc123456', blocked);
  assert.equal(t2, null);
  assert.equal(journal.append(t1, '正常问题', '你的密钥是 sk-abcdefghijklmno', blocked), false);
  assert.equal(journal.append(t1, '关于机密代号', '回复内容', blocked), false);
  assert.equal(journal.status().count, 1);

  // Add 5 unrelated turns, then query SQLite to verify semantic recall pulls back the earlier SQLite turn
  for (let i = 1; i <= 5; i++) {
    const tk = journal.recall(`第${i}轮日常安排`, blocked);
    journal.append(tk, `第${i}轮日常安排`, `完成第${i}项常规任务`, blocked, { source: '云端' });
  }
  const recalled = journal.recall('复习 SQLite 索引结构', blocked);
  assert.ok(recalled.turns.some((turn) => turn.question.includes('SQLite')));
  assert.equal(recalled.turns.length, 5); // 1 semantic + 4 recent

  // Concurrent clear invalidates in-flight ticket
  const inFlight = journal.recall('正在思考的问题', blocked);
  const cleared = journal.configure({ enabled: true, clear: true, revision: journal.status().revision });
  assert.equal(cleared.count, 0);
  assert.equal(journal.append(inFlight, '正在思考的问题', '迟到回复', blocked), false);
  assert.equal(journal.status().count, 0);
});

test('usage meter and cloud budgets enforce daily request & token caps and support journal-only updates', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-meter-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const secrets = createSecretStore({ dataDir: dir, useDpapi: false });
  const meter = createMeter(path.join(dir, 'usage.json'), writeFileSync);
  const journal = createJournal(path.join(dir, 'journal.json'), secrets, writeFileSync);
  let calls = 0;
  const service = createCloudChat({
    file: path.join(dir, 'cloud.json'),
    secrets,
    write: writeFileSync,
    meter,
    journal,
    request: async () => {
      calls += 1;
      return {
        ok: true,
        json: async () => ({
          choices: [{ message: { content: 'cloud ok' } }],
          usage: { prompt_tokens: 120, completion_tokens: 80, total_tokens: 200 },
        }),
      };
    },
  });

  // Journal works even before cloud AI is configured
  assert.equal(service.status().configured, false);
  assert.equal(service.status().journal.enabled, true);
  const toggled = await service.run({ action: 'journal', enabled: false, clear: true, journalRevision: null });
  assert.equal(toggled.journal.enabled, false);

  // Reject invalid budget inputs
  await assert.rejects(
    service.run({ action: 'save', revision: null, enabled: true, apiKey: 'demo-key', model: 'm1', baseUrl: 'https://api.example.com/v1', dailyLimit: -1 }),
    /上限/,
  );
  await assert.rejects(
    service.run({ action: 'save', revision: null, enabled: true, apiKey: 'demo-key', model: 'm1', baseUrl: 'https://api.example.com/v1', dailyTokenLimit: 1.5 }),
    /预算/,
  );

  // Save with dailyLimit=2 and dailyTokenLimit=300
  const saved = await service.run({
    action: 'save',
    revision: null,
    enabled: true,
    apiKey: 'demo-key',
    model: 'm1',
    baseUrl: 'https://api.example.com/v1',
    scopes: ['tasks', 'modules'],
    dailyLimit: 2,
    dailyTokenLimit: 300,
  });
  const active = await service.run({ action: 'mode', revision: saved.revision, mode: 'cloud' });
  assert.equal(active.dailyLimit, 2);
  assert.equal(active.dailyTokenLimit, 300);

  // Call 1: 200 tokens (< 300), Call 2: 400 tokens (hits dailyLimit=2 & dailyTokenLimit=300)
  await service.infer(active, [{ role: 'user', content: 'q1' }]);
  assert.equal(service.status().usage.requests, 1);
  assert.equal(service.status().usage.tokens, 200);
  assert.equal(service.withinBudget(active), true);

  await service.infer(active, [{ role: 'user', content: 'q2' }]);
  assert.equal(service.status().usage.requests, 2);
  assert.equal(service.status().usage.tokens, 400);
  assert.equal(service.withinBudget(active), false);

  // Call 3: rejected before network fetch
  await assert.rejects(service.infer(active, [{ role: 'user', content: 'q3' }]), /已达上限/);
  assert.equal(calls, 2);
});

test('smart hybrid routing: privacy stays local, deep reasoning routes cloud, budget cap stays local, cross-model history & memory persist', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-hybrid-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const secrets = createSecretStore({ dataDir: dir, useDpapi: false });
  const meter = createMeter(path.join(dir, 'usage.json'), writeFileSync);
  const journal = createJournal(path.join(dir, 'journal.json'), secrets, writeFileSync);
  const memStore = createMemoryStore({ dataDir: dir });
  memStore.setNeverRecordTopics(['绝密项目']);

  const cloudCalls = [];
  const localCalls = [];
  const cloudService = createCloudChat({
    file: path.join(dir, 'cloud.json'),
    secrets,
    write: writeFileSync,
    meter,
    journal,
    request: async (_url, opts) => {
      cloudCalls.push(JSON.parse(opts.body).messages);
      return {
        ok: true,
        json: async () => ({
          choices: [{ message: { content: '云端深度推演结果' } }],
          usage: { total_tokens: 150 },
        }),
      };
    },
  });
  const saved = await cloudService.run({
    action: 'save',
    revision: null,
    enabled: true,
    apiKey: 'demo-key',
    model: 'deep-model',
    baseUrl: 'https://api.example.com/v1',
    scopes: ['tasks', 'memory', 'modules'],
    dailyLimit: 1,
  });
  const hybridState = await cloudService.run({ action: 'mode', revision: saved.revision, mode: 'hybrid' });

  const req = { method: 'POST', headers: { origin: 'http://localhost:39100', host: 'localhost:39100', 'content-type': 'application/json' } };
  const ask = async (message, { localMode = false } = {}) => {
    let result;
    await handleCopilotRoutes(req, { writeHead() {}, end(data) { result = JSON.parse(data); } }, {
      url: '/api/growth/chat',
      isLoopback: true,
      port: 39100,
      originOk: () => true,
      readBody: async () => (localMode ? { message, localOnly: true } : { message, cloudRevision: hybridState.revision }),
      resolveT2: () => ({ local: true, baseUrl: 'http://127.0.0.1:8080/v1', model: 'local-qwen' }),
      modelCfgOf: () => ({}),
      chatText: async (_cfg, messages) => {
        localCalls.push(messages);
        return { text: '本地模型回复：保持节奏', model: 'local-qwen' };
      },
      GROWTH: {
        getDashboard: () => ({ quests: { main: [{ title: '系统架构课' }] }, profile: { hostName: '测试' }, insights: {} }),
        retrieveRelatedMemories: () => [],
      },
      MIJIA: { status: () => ({}) },
      WATCH: { status: () => ({}) },
      QUOTA2: { summary: () => ({ remainMin: 20 }) },
      EVOLUTION: { detectLifeContextFromText: () => null },
      MOBILE: { publishQuota: async () => true },
      emitSystemPulse: () => true,
      buildFullObsidianContext: () => '',
      cloudChat: cloudService,
      journal,
      MEMORY_STORE: memStore,
      log: () => {},
    });
    return result;
  };

  // 1) Explicit "记住：" precipitates into MEMORY_STORE and blocks secrets
  const savedMem = await ask('记住：我每天上午九点精力最集中适合攻克难题', { localMode: true });
  assert.equal(savedMem.actionTaken.type, 'save_memory');
  assert.equal(memStore.listMemories().items.length, 1);
  const blockedSecret = await ask('记住：我的银行卡密码是 998877', { localMode: true });
  assert.equal(blockedSecret.actionTaken, null);
  assert.equal(memStore.listMemories().items.length, 1);

  // 2) Routine question in hybrid -> Local AI first, recorded in encrypted journal
  const rLocal = await ask('今天上午精力如何安排');
  assert.equal(rLocal.source, '本地');
  assert.equal(rLocal.routeReason, 'local_primary');
  assert.equal(localCalls.length, 1);
  assert.equal(cloudCalls.length, 0);
  // Long-term semantic memory retrieved for local model
  assert.match(JSON.stringify(localCalls[0]), /上午九点精力最集中/);

  // 3) Sensitive question in hybrid -> strictly stays local, NEVER calls cloud
  const rSens = await ask('帮我深度分析一下这个密码重置流程 password=12345');
  assert.equal(rSens.source, '本地');
  assert.equal(rSens.routeReason, 'privacy_local');
  assert.equal(cloudCalls.length, 0);

  // 4) Deep reasoning question in hybrid -> routes to Cloud FIRST & carries cross-model history from Turn 2!
  const rDeep = await ask('请帮我深度分析并制定一个下个月的长期规划和系统设计方案');
  assert.equal(rDeep.source, '云端');
  assert.equal(rDeep.routeReason, 'depth_cloud');
  assert.equal(cloudCalls.length, 1);
  assert.match(JSON.stringify(cloudCalls[0]), /今天上午精力如何安排/);
  assert.match(JSON.stringify(cloudCalls[0]), /本地模型回复：保持节奏/);

  // 5) Budget reached (dailyLimit=1 used up) -> next deep question automatically stays Local!
  const rBudget = await ask('请再深入推导一次对比分析方案');
  assert.equal(rBudget.source, '本地');
  assert.equal(rBudget.routeReason, 'budget_local');
  assert.equal(cloudCalls.length, 1);
  // Local model now sees the cloud turn from Turn 4 in cross-model history!
  assert.match(JSON.stringify(localCalls.at(-1)), /云端深度推演结果/);
});

test('unified AI dispatcher covers independent AI routes (routes-ai, routes-growth, routes-copilot) with scope & privacy enforcement', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-dispatch-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const secrets = createSecretStore({ dataDir: dir, useDpapi: false });
  const meter = createMeter(path.join(dir, 'usage.json'), writeFileSync);
  const cloudCalls = [];
  const cloudService = createCloudChat({
    file: path.join(dir, 'cloud.json'),
    secrets,
    write: writeFileSync,
    meter,
    request: async (_url, opts) => {
      const body = JSON.parse(opts.body);
      cloudCalls.push(body.messages);
      const sys = String(body.messages[0]?.content || '');
      let reply = JSON.stringify({ summary: '云端盲区诊断完成', blindspots: [{ topic: '异步并发', reason: '缺反例', suggestedQuest: '补齐并发反例' }] });
      if (sys.includes('战略顾问')) {
        reply = JSON.stringify({ highlight: '周度推进稳定', bottleneck: '深度复盘偏少', nextLeverage: '固定晚间复盘', questTitle: '搭建周复盘模板' });
      }
      return { ok: true, json: async () => ({ choices: [{ message: { content: reply } }], usage: { total_tokens: 90 } }) };
    },
  });

  // Start WITHOUT 'modules' scope -> independent routes must NOT dispatch to cloud when local is missing
  const savedNoModules = await cloudService.run({
    action: 'save', revision: null, enabled: true, apiKey: 'demo-key', model: 'm-cloud',
    baseUrl: 'https://api.example.com/v1', scopes: ['tasks'],
  });
  const cloudNoModules = await cloudService.run({ action: 'mode', revision: savedNoModules.revision, mode: 'cloud' });
  const dispatcher = createAiDispatcher({
    getLocalCfg: () => null,
    cloudChat: cloudService,
    postLocal: async () => { throw new Error('local offline'); },
    chatLocal: async () => { throw new Error('local offline'); },
  });
  assert.equal(dispatcher.isAvailable({ scope: 'modules' }), false);

  // Grant 'modules' scope -> routes-ai (/api/ai/blindspots) and routes-growth (/api/growth/weekly/review) dispatch to cloud
  const savedWithModules = await cloudService.run({
    action: 'save', revision: cloudNoModules.revision, enabled: true, apiKey: '', model: 'm-cloud',
    baseUrl: 'https://api.example.com/v1', scopes: ['tasks', 'modules'],
  });
  await cloudService.run({ action: 'mode', revision: savedWithModules.revision, mode: 'hybrid' });
  assert.equal(dispatcher.isAvailable({ scope: 'modules' }), true);

  // 1) routes-ai: /api/ai/blindspots
  let aiRes;
  await handleAiRoutes(
    { method: 'POST', headers: {} },
    { writeHead() {}, end(d) { aiRes = JSON.parse(d); } },
    {
      url: '/api/ai/blindspots', port: 39100, cors: {}, originOk: () => true, tokenOk: () => false,
      readBody: async () => ({}),
      GROWTH: { loadQuests: () => ({ main: [{ title: '并发编程' }], artifacts: [{ questTitle: '事件循环', note: '微任务队列在宏任务之前清空的详细笔记' }] }) },
      getAiModelCfg: () => null,
      aiDispatch: dispatcher,
    },
  );
  assert.equal(aiRes.ok, true);
  assert.equal(aiRes.summary, '云端盲区诊断完成');
  assert.equal(cloudCalls.length, 1);

  // 2) routes-growth: /api/growth/weekly/review
  let growthRes;
  await handleGrowthRoutes(
    { method: 'POST', headers: {} },
    { writeHead() {}, end(d) { growthRes = JSON.parse(d); } },
    {
      url: '/api/growth/weekly/review', port: 39100, cors: {}, originOk: () => true, isExtOrigin: () => false,
      readBody: async () => ({}),
      GROWTH: { getDashboard: () => ({ hostLevel: 3, insights: { activeDays7: 5, streak: 3 }, telemetry: {}, chronobiology: {}, forecast: {}, profile: { attributes: [{ id: 'focus', name: '专注力', exp: 10 }] }, recentArtifacts: [] }) },
      WATCH: { status: () => ({}) },
      QUOTA2: { summary: () => ({}) },
      getAttentionCoherence: () => ({ label: '稳定' }),
      resolveT2: () => null,
      modelCfgOf: () => ({}),
      chatText: async () => { throw new Error('local offline'); },
      aiDispatch: dispatcher,
      log: () => {},
    },
  );
  assert.equal(growthRes.ok, true);
  assert.equal(growthRes.usedAi, true);
  assert.equal(growthRes.highlight, '周度推进稳定');
  assert.equal(cloudCalls.length, 2);

  // 3) Hybrid privacy guard blocks sensitive payload when local is unavailable
  await assert.rejects(
    dispatcher.dispatch([{ role: 'user', content: '我的私钥是 sk-1234567890abcdef' }], { scope: 'modules' }),
    /敏感/,
  );
  assert.equal(cloudCalls.length, 2);

  // 4) Helper checks: needsDepth, sensitive, privacyFilter
  assert.equal(needsDepth('请做一次跨领域对比分析'), true);
  assert.equal(needsDepth('你好'), false);
  assert.equal(sensitive('Bearer eyJhbGciOiJIUzI1NiJ9'), true);
  assert.doesNotMatch(privacyFilter('密钥: sk-1234567890abcdef 电话 13900139000'), /sk-|13900139000/);
  assert.ok(new BudgetExceededError('cap') instanceof Error);
});
