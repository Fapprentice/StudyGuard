import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  CLI_AGENT_CATALOG,
  CliAgentInputError,
  buildDshModelPatchYaml,
  createLocalCliAgents,
  detectInstalledAgents,
  discoverAgentModels,
  formatMessagesForCli,
  parseAgyModelsOutput,
  parseDshYamlModels,
  parseGeminiModelsOutput,
  resolveCliBinary,
} from './local-cli-agents.mjs';
import { createAiDispatcher, createJournal, createMeter } from './ai-router.mjs';
import { createSecretStore } from './secret-store.mjs';
import { handleCopilotRoutes } from './routes-copilot.mjs';
import { createAiAutopilot } from './ai-autopilot.mjs';

test('CLI agent catalog covers mainstream agents with read-only / tool-disabled flags and discovers binaries from PATH', t => {
  const ids = CLI_AGENT_CATALOG.map((a) => a.id);
  for (const required of ['codex', 'claude', 'gemini', 'agy', 'dsh', 'opencode', 'qwen', 'copilot']) {
    assert.ok(ids.includes(required), `missing catalog entry for ${required}`);
  }
  const claude = CLI_AGENT_CATALOG.find((a) => a.id === 'claude');
  const codex = CLI_AGENT_CATALOG.find((a) => a.id === 'codex');
  const gemini = CLI_AGENT_CATALOG.find((a) => a.id === 'gemini');
  const dsh = CLI_AGENT_CATALOG.find((a) => a.id === 'dsh');
  assert.ok(claude.buildArgs({}).includes('--tools'));
  assert.ok(claude.buildArgs({}).includes('--no-session-persistence'));
  assert.ok(codex.buildArgs({ outputFile: 'out.txt' }).includes('read-only'));
  assert.ok(codex.buildArgs({ outputFile: 'out.txt' }).includes('--ephemeral'));
  assert.ok(gemini.buildArgs({}).includes('plan'));
  assert.ok(dsh.buildArgs({ patchFile: 'p.yml' }).includes('headless'));
  assert.ok(dsh.buildArgs({ patchFile: 'p.yml' }).includes('read-only'));
  assert.ok(dsh.buildArgs({ patchFile: 'p.yml' }).includes('--patch'));

  // Synthetic PATH discovery
  const binDir = mkdtempSync(path.join(os.tmpdir(), 'sg-cli-bin-'));
  t.after(() => rmSync(binDir, { recursive: true, force: true }));
  const fakeCodex = path.join(binDir, process.platform === 'win32' ? 'codex.exe' : 'codex');
  writeFileSync(fakeCodex, 'stub', { mode: 0o755 });
  const found = resolveCliBinary(codex, {
    platform: process.platform,
    env: { PATH: binDir },
    home: binDir,
  });
  assert.equal(found, fakeCodex);

  // Real host catalog scan never throws and returns all 7 entries
  const live = detectInstalledAgents({ probeVersions: false });
  assert.equal(live.length, CLI_AGENT_CATALOG.length);
  for (const item of live) {
    assert.equal(typeof item.installed, 'boolean');
    assert.equal(typeof item.executable, 'string');
  }
});

test('local CLI agents: multi-agent enable, active agent selection, ordered fallback, budget cap, and fail-fast validation', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-cli-agents-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const meter = createMeter(path.join(dir, 'cli-usage.json'), writeFileSync);
  const calls = [];
  let failId = '';

  const fakeDetected = CLI_AGENT_CATALOG.map((entry) => ({
    id: entry.id,
    name: entry.name,
    vendor: entry.vendor,
    bin: entry.bin,
    desc: entry.desc,
    installed: ['codex', 'claude', 'gemini'].includes(entry.id),
    executable: ['codex', 'claude', 'gemini'].includes(entry.id) ? `C:\\bin\\${entry.bin}.exe` : '',
    version: ['codex', 'claude', 'gemini'].includes(entry.id) ? '1.0.0' : '',
  }));

  const service = createLocalCliAgents({
    file: path.join(dir, 'local-cli-agents.json'),
    write: writeFileSync,
    meter,
    detectImpl: () => fakeDetected,
    runImpl: async (entry, opts) => {
      calls.push({ id: entry.id, model: opts.model, prompt: opts.prompt });
      if (entry.id === failId) throw new CliAgentInputError(`${entry.name} quota exhausted`);
      return `reply-from-${entry.id}`;
    },
  });

  const initial = service.status();
  assert.equal(initial.enabled, false);
  assert.equal(initial.ready, false);
  assert.equal(initial.installedCount, 3);

  // Fail-fast rejections
  await assert.rejects(
    service.run({ action: 'save', revision: null, enabled: true, enabledAgents: [] }),
    /至少勾选 1 个/,
  );
  await assert.rejects(
    service.run({ action: 'save', revision: null, enabled: true, enabledAgents: ['opencode'] }),
    /未安装/,
  );
  await assert.rejects(
    service.run({ action: 'save', revision: null, enabled: true, enabledAgents: ['codex'], activeAgent: 'claude' }),
    /必须在已启用列表中/,
  );
  await assert.rejects(
    service.run({ action: 'save', revision: null, enabled: true, enabledAgents: ['codex'], activeAgent: 'codex', models: { codex: 'bad;rm -rf /' } }),
    /模型名称格式无效/,
  );
  await assert.rejects(
    service.run({ action: 'save', revision: null, enabled: true, enabledAgents: ['codex'], activeAgent: 'codex', dailyLimit: -5 }),
    /每日调用上限/,
  );

  // Enable 3 agents and pick 'claude' as active
  const saved = await service.run({
    action: 'save',
    revision: null,
    enabled: true,
    routeMode: 'agent',
    enabledAgents: ['codex', 'claude', 'gemini'],
    activeAgent: 'claude',
    fallbackOrder: true,
    dailyLimit: 3,
    scopes: ['tasks', 'memory', 'modules'],
    models: { claude: 'sonnet', codex: 'gpt-5-codex' },
  });
  assert.equal(saved.ready, true);
  assert.equal(saved.activeAgent, 'claude');
  assert.equal(saved.activeName, 'Claude Code');
  assert.deepEqual(saved.enabledAgents, ['codex', 'claude', 'gemini']);

  // Inference #1 uses activeAgent ('claude') and redacts secrets
  const r1 = await service.infer(saved, [{ role: 'user', content: '分析方案，密钥: sk-secret1234567890' }]);
  assert.equal(r1.agentId, 'claude');
  assert.equal(r1.reply, 'reply-from-claude');
  assert.equal(calls[0].model, 'sonnet');
  assert.doesNotMatch(calls[0].prompt, /sk-secret1234567890/);

  // Switch activeAgent to 'gemini' via quick 'select'
  const switched = await service.run({ action: 'select', revision: saved.revision, activeAgent: 'gemini' });
  assert.equal(switched.activeAgent, 'gemini');
  await assert.rejects(service.infer(saved, [{ role: 'user', content: 'stale' }]), /配置已变化/);

  // Inference #2: gemini fails -> fallbackOrder=true falls back to codex!
  failId = 'gemini';
  const r2 = await service.infer(switched, [{ role: 'user', content: '继续分析' }]);
  assert.equal(r2.agentId, 'codex');
  assert.equal(r2.reply, 'reply-from-codex');

  // Turn off fallbackOrder -> gemini failure throws without falling back
  const strict = await service.run({
    action: 'save',
    revision: switched.revision,
    enabled: true,
    routeMode: 'agent',
    enabledAgents: ['codex', 'gemini'],
    activeAgent: 'gemini',
    fallbackOrder: false,
    dailyLimit: 3,
  });
  await assert.rejects(service.infer(strict, [{ role: 'user', content: 'strict check' }]), /quota exhausted/);

  // 3rd reservation used up dailyLimit=3 -> 4th call blocked before spawning
  const beforeCount = calls.length;
  await assert.rejects(service.infer(strict, [{ role: 'user', content: 'over limit' }]), /已达上限/);
  assert.equal(calls.length, beforeCount);
});

test('local CLI agents integrate with copilot, unified dispatcher, encrypted journal, and autopilot', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-cli-int-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const secrets = createSecretStore({ dataDir: dir, useDpapi: false });
  const journal = createJournal(path.join(dir, 'journal.json'), secrets, writeFileSync);
  const meter = createMeter(path.join(dir, 'usage.json'), writeFileSync);

  const cliCalls = [];
  const localCalls = [];
  const cliAgents = createLocalCliAgents({
    file: path.join(dir, 'cli.json'),
    write: writeFileSync,
    meter,
    detectImpl: () => CLI_AGENT_CATALOG.map((e) => ({
      ...e,
      installed: e.id === 'codex',
      executable: e.id === 'codex' ? 'C:\\bin\\codex.exe' : '',
      version: e.id === 'codex' ? '0.9.0' : '',
    })),
    runImpl: async (entry, opts) => {
      cliCalls.push({ id: entry.id, prompt: opts.prompt });
      if (opts.prompt.includes('系统播报')) return JSON.stringify({ headline: '早安', body: '开始推进' });
      return '来自 Codex 的深度建议';
    },
  });

  const saved = await cliAgents.run({
    action: 'save',
    revision: null,
    enabled: true,
    routeMode: 'hybrid',
    enabledAgents: ['codex'],
    activeAgent: 'codex',
    scopes: ['tasks', 'memory', 'modules', 'background'],
  });

  const req = { method: 'POST', headers: { origin: 'http://localhost:39100', host: 'localhost:39100', 'content-type': 'application/json' } };
  const ask = async (message) => {
    let result;
    await handleCopilotRoutes(req, { writeHead() {}, end(d) { result = JSON.parse(d); } }, {
      url: '/api/growth/chat',
      isLoopback: true,
      port: 39100,
      originOk: () => true,
      readBody: async () => ({ message, agentRevision: saved.revision }),
      resolveT2: () => ({ local: true, baseUrl: 'http://127.0.0.1:8080/v1', model: 'local-qwen' }),
      modelCfgOf: () => ({}),
      chatText: async (_cfg, msgs) => {
        localCalls.push(msgs);
        return { text: '本地回复：稳步推进', model: 'local-qwen' };
      },
      GROWTH: { getDashboard: () => ({ quests: { main: [{ title: '算法训练' }] }, profile: {}, insights: {} }), retrieveRelatedMemories: () => [] },
      MIJIA: { status: () => ({}) },
      WATCH: { status: () => ({}) },
      QUOTA2: { summary: () => ({ remainMin: 15 }) },
      EVOLUTION: { detectLifeContextFromText: () => null },
      MOBILE: { publishQuota: async () => true },
      emitSystemPulse: () => true,
      buildFullObsidianContext: () => '',
      cloudChat: { status: () => ({ enabled: false }) },
      cliAgents,
      journal,
      log: () => {},
    });
    return result;
  };

  // 1) Sensitive query stays local in hybrid mode
  const rSens = await ask('帮我深度分析我的银行卡密码安全');
  assert.equal(rSens.source, '本地');
  assert.equal(rSens.routeReason, 'privacy_local');
  assert.equal(cliCalls.length, 0);

  // 2) Routine query stays local & saves to encrypted journal
  const rRoutine = await ask('今天算法训练先做什么');
  assert.equal(rRoutine.source, '本地');
  assert.equal(rRoutine.routeReason, 'local_primary');
  assert.equal(localCalls.length, 2);

  // 3) Deep query routes to Codex & carries prior local turn from encrypted journal!
  const rDeep = await ask('请帮我做一次系统的长期规划和深度分析');
  assert.equal(rDeep.source, '本机Agent');
  assert.equal(rDeep.agentId, 'codex');
  assert.equal(rDeep.routeReason, 'depth_agent');
  assert.equal(cliCalls.length, 1);
  assert.match(cliCalls[0].prompt, /今天算法训练先做什么/);

  // 4) Unified dispatcher uses CLI agent for independent modules when local is absent
  const dispatcher = createAiDispatcher({
    getLocalCfg: () => null,
    cliAgents,
    postLocal: async () => { throw new Error('local offline'); },
  });
  assert.equal(dispatcher.isAvailable({ scope: 'modules' }), true);
  const modRes = await dispatcher.dispatch([{ role: 'user', content: '拆解目标' }], { scope: 'modules' });
  assert.equal(modRes.source, '本机Agent');
  assert.equal(modRes.agentId, 'codex');

  // 5) Autopilot can run via CLI agent when 'background' scope is granted
  const pilot = createAiAutopilot({
    dataDir: dir,
    getAiModelCfg: () => null,
    cloudChat: { status: () => ({ enabled: false }) },
    cliAgents,
    GROWTH: { getProfile: () => ({ rules: { autopilot: true } }), loadQuests: () => ({ main: [] }) },
  });
  const tickRes = await pilot.tick({ maxTasksPerTick: 1 });
  assert.ok(tickRes.executed.includes('briefing'));
});

test('formatMessagesForCli strips secrets and rejects invalid message payloads', () => {
  assert.throws(() => formatMessagesForCli([]), TypeError);
  assert.throws(() => formatMessagesForCli([{ role: 'user', content: [{ type: 'image_url', image_url: { url: 'https://remote.example/x.png' } }] }]), TypeError);
  const out = formatMessagesForCli([{ role: 'user', content: '密码: mysecret123 手机号 13800138000' }]);
  assert.doesNotMatch(out, /mysecret123|13800138000/);
});

test('automatic CLI agent model discovery parses Codex, Claude, Gemini, Antigravity, and DSH models and rejects uninstalled agents', async t => {
  const home = mkdtempSync(path.join(os.tmpdir(), 'sg-cli-models-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));

  // 1) Codex cache + config.toml
  mkdirSync(path.join(home, '.codex'), { recursive: true });
  writeFileSync(path.join(home, '.codex', 'config.toml'), 'model = "gpt-6-luna"\n');
  writeFileSync(path.join(home, '.codex', 'models_cache.json'), JSON.stringify({
    models: [{ slug: 'gpt-6.3-astra', display_name: 'GPT-6.3-Astra' }, { slug: 'gpt-6-luna', display_name: 'GPT-6-Luna' }],
  }));
  const codexRes = discoverAgentModels(CLI_AGENT_CATALOG.find((a) => a.id === 'codex'), { executable: 'codex' }, { home });
  assert.equal(codexRes.defaultModel, 'gpt-6-luna');
  assert.ok(codexRes.models.some((m) => m.id === 'gpt-6.3-astra'));
  assert.ok(codexRes.models.some((m) => m.id === 'gpt-6-luna'));

  // 2) Claude settings.json + aliases
  mkdirSync(path.join(home, '.claude'), { recursive: true });
  writeFileSync(path.join(home, '.claude', 'settings.json'), JSON.stringify({
    env: { ANTHROPIC_MODEL: 'deepseek-flash' },
  }));
  const claudeRes = discoverAgentModels(CLI_AGENT_CATALOG.find((a) => a.id === 'claude'), { executable: 'claude' }, { home });
  assert.equal(claudeRes.defaultModel, 'deepseek-flash');
  assert.ok(claudeRes.models.some((m) => m.id === 'deepseek-flash'));
  assert.ok(claudeRes.models.some((m) => m.id === 'sonnet'));

  // 3) DSH cordis.patch.yml (headless + provider-aware patch generation)
  mkdirSync(path.join(home, '.dsh', 'profiles', 'headless'), { recursive: true });
  writeFileSync(path.join(home, '.dsh', 'profiles', 'headless', 'cordis.patch.yml'), [
    '- id: agent-default-model',
    '  config:',
    '    provider: deepseek-official',
    '    model: deepseek-flash',
    '- id: llm-pi-ai',
    '  config:',
    '    providers:',
    '      openai-compatible:',
    '        models:',
    '          - id: llama3.1:8b',
  ].join('\n'));
  const dshParsed = parseDshYamlModels('- id: agent-default-model\n  config:\n    provider: deepseek-official\n    model: deepseek-flash\n');
  assert.equal(dshParsed.defaultModel, 'deepseek-flash');
  assert.equal(dshParsed.defaultProvider, 'deepseek-official');
  const dshRes = discoverAgentModels(CLI_AGENT_CATALOG.find((a) => a.id === 'dsh'), { executable: 'dsh' }, { home, env: {} });
  assert.equal(dshRes.defaultModel, 'deepseek-flash');
  assert.ok(dshRes.models.some((m) => m.id === 'llama3.1:8b'));
  assert.ok(dshRes.models.some((m) => m.id === 'deepseek-reasoner'));
  const patchYaml = buildDshModelPatchYaml('deepseek-chat', { home, env: {} });
  assert.match(patchYaml, /name: "@deepseek-ai\/dsh-agent-default-model"/);
  assert.match(patchYaml, /provider: "deepseek-official"/);
  assert.match(patchYaml, /model: "deepseek-chat"/);
  const customPatchYaml = buildDshModelPatchYaml('llama3.1:8b', { home, env: {} });
  assert.match(customPatchYaml, /provider: "openai-compatible"/);

  // 4) Gemini & Antigravity output parsers
  const geminiModels = parseGeminiModelsOutput('Available Gemini Models:\n\nauto (Auto)\ngemini-2.5-pro (gemini-2.5-pro)\ngemini-3.5-flash (gemini-3.5-flash)\n');
  assert.deepEqual(geminiModels.map((m) => m.id), ['auto', 'gemini-2.5-pro', 'gemini-3.5-flash']);
  const agyModels = parseAgyModelsOutput('gemini-4-neon-high\tGemini Neon (High)\nclaude-opus-5-5-high\tClaude Opus 5.5 (High)\nFetching available models...\n');
  assert.deepEqual(agyModels.map((m) => m.id), ['gemini-4-neon-high', 'claude-opus-5-5-high']);

  // 5) action: 'models' caches results, refreshes on demand, and fails fast for unknown/uninstalled agents
  let probeCount = 0;
  const service = createLocalCliAgents({
    file: path.join(home, 'cli.json'),
    write: writeFileSync,
    detectImpl: () => CLI_AGENT_CATALOG.map((e) => ({
      ...e,
      installed: e.id === 'dsh',
      executable: e.id === 'dsh' ? 'D:\\deepseek\\dsh.cmd' : '',
      version: e.id === 'dsh' ? '0.3.0-rc.4' : '',
    })),
    modelsImpl: (entry) => {
      probeCount += 1;
      return { ok: true, agentId: entry.id, defaultModel: 'deepseek-flash', models: [{ id: 'deepseek-flash', label: 'deepseek-flash' }], source: 'dsh-config' };
    },
  });
  const m1 = await service.run({ action: 'models', agentId: 'dsh' });
  assert.equal(m1.ok, true);
  assert.equal(m1.defaultModel, 'deepseek-flash');
  await service.run({ action: 'models', agentId: 'dsh' });
  assert.equal(probeCount, 1);
  await service.run({ action: 'models', agentId: 'dsh', refresh: true });
  assert.equal(probeCount, 2);
  await assert.rejects(service.run({ action: 'models', agentId: 'opencode' }), /未安装/);
  await assert.rejects(service.run({ action: 'models', agentId: 'unknown-cli' }), /未知/);
});

test('local CLI agents 3-tier toolPolicy: args mapping, explicit full confirmation, fail-fast rejection, and real-time clock injection', async t => {
  const byId = Object.fromEntries(CLI_AGENT_CATALOG.map((e) => [e.id, e]));
  assert.ok(byId.claude.buildArgs({ toolPolicy: 'none' }).includes('--tools'));
  assert.ok(byId.claude.buildArgs({ toolPolicy: 'readonly' }).includes('--allowedTools'));
  assert.ok(byId.claude.buildArgs({ toolPolicy: 'full' }).includes('--dangerously-skip-permissions'));
  assert.ok(byId.codex.buildArgs({ outputFile: 'o.txt', toolPolicy: 'none' }).includes('read-only'));
  assert.ok(byId.codex.buildArgs({ outputFile: 'o.txt', toolPolicy: 'full' }).includes('--full-auto'));
  assert.ok(byId.codex.buildArgs({ outputFile: 'o.txt', toolPolicy: 'full' }).includes('workspace-write'));
  assert.ok(byId.dsh.buildArgs({ toolPolicy: 'none' }).includes('read-only'));
  assert.ok(byId.dsh.buildArgs({ toolPolicy: 'full' }).includes('danger-full-access'));
  assert.ok(byId.gemini.buildArgs({ toolPolicy: 'readonly' }).includes('plan'));
  assert.ok(byId.gemini.buildArgs({ toolPolicy: 'full' }).includes('yolo'));
  assert.ok(byId.agy.buildArgs({ toolPolicy: 'none' }).includes('plan'));
  assert.ok(byId.agy.buildArgs({ toolPolicy: 'full' }).includes('--dangerously-skip-permissions'));

  const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-cli-policy-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const seenPolicies = [];
  const service = createLocalCliAgents({
    file: path.join(dir, 'cli.json'),
    write: writeFileSync,
    detectImpl: () => CLI_AGENT_CATALOG.map((e) => ({
      ...e,
      installed: e.id === 'dsh',
      executable: e.id === 'dsh' ? 'D:\\deepseek\\dsh.cmd' : '',
      version: e.id === 'dsh' ? '0.3.0' : '',
    })),
    runImpl: async (_entry, opts) => {
      seenPolicies.push({ policy: opts.toolPolicy, prompt: opts.prompt });
      return 'OK';
    },
  });

  assert.equal(service.status().toolPolicy, 'none');
  await assert.rejects(
    service.run({ action: 'save', revision: null, enabled: true, enabledAgents: ['dsh'], activeAgent: 'dsh', toolPolicy: 'root' }),
    /工具权限档位无效/,
  );
  await assert.rejects(
    service.run({ action: 'save', revision: null, enabled: true, enabledAgents: ['dsh'], activeAgent: 'dsh', toolPolicy: 'full' }),
    /明确确认风险/,
  );

  const readonlyState = await service.run({
    action: 'save',
    revision: null,
    enabled: true,
    routeMode: 'agent',
    toolPolicy: 'readonly',
    enabledAgents: ['dsh'],
    activeAgent: 'dsh',
  });
  assert.equal(readonlyState.toolPolicy, 'readonly');

  const fullState = await service.run({
    action: 'save',
    revision: readonlyState.revision,
    enabled: true,
    routeMode: 'agent',
    toolPolicy: 'full',
    confirmFullTools: true,
    enabledAgents: ['dsh'],
    activeAgent: 'dsh',
  });
  assert.equal(fullState.toolPolicy, 'full');

  await service.run({ action: 'test', revision: fullState.revision, agentId: 'dsh' });
  assert.equal(seenPolicies.at(-1).policy, 'none');

  const req = { method: 'POST', headers: { origin: 'http://localhost:39100', host: 'localhost:39100', 'content-type': 'application/json' } };
  let resp;
  await handleCopilotRoutes(req, { writeHead() {}, end(d) { resp = JSON.parse(d); } }, {
    url: '/api/growth/chat',
    isLoopback: true,
    port: 39100,
    originOk: () => true,
    readBody: async () => ({ message: '现在几点了？', agentRevision: fullState.revision }),
    resolveT2: () => ({}),
    modelCfgOf: () => ({}),
    chatText: async () => ({ text: '' }),
    GROWTH: { getDashboard: () => ({ quests: { main: [] }, profile: {}, insights: {} }), retrieveRelatedMemories: () => [] },
    MIJIA: { status: () => ({}) },
    WATCH: { status: () => ({}) },
    QUOTA2: { summary: () => ({ remainMin: 0 }) },
    EVOLUTION: { detectLifeContextFromText: () => null },
    MOBILE: { publishQuota: async () => true },
    emitSystemPulse: () => true,
    buildFullObsidianContext: () => '',
    cloudChat: { status: () => ({ enabled: false }) },
    cliAgents: service,
    log: () => {},
  });
  assert.equal(resp.ok, true);
  assert.equal(seenPolicies.at(-1).policy, 'full');
  assert.match(seenPolicies.at(-1).prompt, /当前本机时间：\d{4}-\d{2}-\d{2} \d{2}:\d{2}/);
  assert.match(seenPolicies.at(-1).prompt, /完整 Agent 工具权限/);

  // Tool policy preamble adapts across none / readonly / full, and inline images materialize + clean up
  assert.match(formatMessagesForCli([{ role: 'user', content: 'hi' }], { toolPolicy: 'none' }), /禁止调用任何外部工具/);
  assert.match(formatMessagesForCli([{ role: 'user', content: 'hi' }], { toolPolicy: 'readonly' }), /只读工具/);
  assert.match(formatMessagesForCli([{ role: 'user', content: 'hi' }], { toolPolicy: 'full' }), /高权限随身副脑/);
  assert.ok(byId.codex.buildArgs({ outputFile: 'o.txt', imageFiles: ['a.png'] }).includes('-i'));

  let seenImagesDuringRun = [];
  let existedDuringRun = false;
  const imgService = createLocalCliAgents({
    file: path.join(dir, 'cli-img.json'),
    write: writeFileSync,
    detectImpl: () => CLI_AGENT_CATALOG.map((e) => ({
      ...e,
      installed: e.id === 'codex',
      executable: e.id === 'codex' ? 'C:\\bin\\codex.exe' : '',
      version: e.id === 'codex' ? '0.9.0' : '',
    })),
    runImpl: async (_entry, opts) => {
      seenImagesDuringRun = Array.isArray(opts.imageFiles) ? [...opts.imageFiles] : [];
      existedDuringRun = seenImagesDuringRun.length === 1 && existsSync(seenImagesDuringRun[0]);
      return '图片已分析完成';
    },
  });
  const imgSaved = await imgService.run({
    action: 'save',
    revision: null,
    enabled: true,
    routeMode: 'agent',
    enabledAgents: ['codex'],
    activeAgent: 'codex',
    scopes: ['tasks'],
  });
  const tinyPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aK1cAAAAASUVORK5CYII=';
  let imgResp;
  await handleCopilotRoutes(req, { writeHead() {}, end(d) { imgResp = JSON.parse(d); } }, {
    url: '/api/growth/chat',
    isLoopback: true,
    port: 39100,
    originOk: () => true,
    readBody: async () => ({ message: '分析这张截图', agentRevision: imgSaved.revision, imageDataUrl: tinyPng }),
    resolveT2: () => ({}),
    modelCfgOf: () => ({}),
    chatText: async () => ({ text: '' }),
    GROWTH: {
      getDashboard: () => ({
        quests: { main: [] },
        profile: { level: 3, coins: 120, shop: [{ title: '15分钟休息', costCoins: 60, grantMin: 15 }] },
        insights: { relapseRisk: { score: 25, level: '低风险' } },
      }),
      retrieveRelatedMemories: () => [],
    },
    CAMERA_STATE: { enabled: true, present: true, awaySec: 0, ambientLuma: 95, postureHint: 'normal' },
    MIJIA: { status: () => ({}) },
    WATCH: { status: () => ({ hostVitalState: { label: '稳定', score: 82 } }) },
    QUOTA2: { summary: () => ({ remainMin: 25, earnedMin: 30, consumedMin: 5 }) },
    EVOLUTION: { detectLifeContextFromText: () => null },
    MOBILE: { publishQuota: async () => true },
    emitSystemPulse: () => true,
    buildFullObsidianContext: () => '',
    cloudChat: { status: () => ({ enabled: false }) },
    cliAgents: imgService,
    log: () => {},
  });
  assert.equal(imgResp.ok, true);
  assert.equal(existedDuringRun, true, 'temp image file must exist during CLI execution');
  assert.equal(existsSync(seenImagesDuringRun[0]), false, 'temp image file must be deleted in finally');
});
