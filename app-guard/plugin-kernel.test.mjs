import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createPluginKernel } from './plugin-kernel.mjs';
import { createCameraPlugin } from './plugin-camera.mjs';
import { createWatchPlugin } from './plugin-watch.mjs';
import { createObsidianPlugin } from './plugin-obsidian.mjs';
import { createAiHubPlugin } from './plugin-ai-hub.mjs';
import { createSensorBus } from './sensor-bus.mjs';
import { createObsidianBridge } from './obsidian-bridge.mjs';
import { createLocalAiRuntime } from './local-ai-runtime.mjs';
import { createWinProbe } from './guard-probe-win.mjs';
import { createExtMcpInstaller } from './guard-ext-mcp.mjs';
import { createLegacySystem } from './guard-legacy-system.mjs';
import { createDevAuth, hashPasswordSalted, verifyPasswordHash } from './guard-dev-auth.mjs';
import { createAgentJobQueue, validateAgentTaskItems } from './guard-agent-jobs.mjs';
import { createAutopilotLoop } from './guard-autopilot-loop.mjs';
import { createPageEngine, maskKey } from './guard-page-engine.mjs';
import { resolveT2 } from './pagebrain.mjs';
import { modelCfgOf } from './brain.mjs';
import { createAiDispatcher } from './ai-router.mjs';
import { createLocalCliAgents } from './local-cli-agents.mjs';
import { prepareOrExecuteAction } from './copilot-actions.mjs';
import vm from 'node:vm';
import { BACKUP_WHITELIST } from './backup-diagnostics.mjs';
import { handleSystemRoutes, buildModuleHealthList } from './routes-system.mjs';
import { handleGrowthRoutes } from './routes-growth.mjs';
import { handleCopilotRoutes } from './routes-copilot.mjs';
import { handleAiRoutes } from './routes-ai.mjs';
import { createQuota2 } from './quota2.mjs';
import { protectConfigJsonText } from './secret-store.mjs';
import { pushMsg } from './system.mjs';
import { gradeFeynmanOffline } from './causal-insights.mjs';
import { isAllowedLoopbackHost, writeFileAtomicUtf8 } from './http-utils.mjs';

function mockRes() {
  const out = { status: 0, headers: {}, body: '' };
  return {
    out,
    writeHead(status, headers) { out.status = status; out.headers = headers || {}; },
    end(chunk) { out.body = String(chunk || ''); },
  };
}

test('plugin-kernel: fail-fast validation, autoActivate, rollback, reload, and strict HTTP security', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-plugin-kernel-'));
  try {
    assert.throws(() => createPluginKernel({ dataDir: '' }), /non-empty dataDir/);
    assert.throws(() => createPluginKernel({ dataDir: dir, onChange: 'bad' }), /onChange/);
    assert.throws(() => createPluginKernel({ dataDir: dir, autoActivate: 'yes' }), /autoActivate/);

    // autoActivate: false defers onEnable until activate()
    let enabledCalls = 0;
    let disabledCalls = 0;
    let shouldFailDisable = false;
    const changes = [];
    const kernel = createPluginKernel({
      dataDir: dir,
      autoActivate: false,
      onChange: (ev) => changes.push(ev),
    });
    assert.throws(() => kernel.register(null), /object/);
    assert.throws(() => kernel.register({ id: 'BAD ID', name: 'x', category: 'sensor' }), /Invalid plugin id/);
    assert.throws(() => kernel.register({ id: 'ok-1', name: '', category: 'sensor' }), /non-empty name/);
    assert.throws(() => kernel.register({ id: 'ok-1', name: 'x', category: 'unknown' }), /invalid category/);
    assert.throws(() => kernel.register({ id: 'ok-1', name: 'x', category: 'sensor', defaultEnabled: 'yes' }), /defaultEnabled/);
    assert.throws(() => kernel.register({ id: 'ok-1', name: 'x', category: 'sensor', onEnable: 123 }), /onEnable must be a function/);

    kernel.register({
      id: 'demo-sensor',
      name: '示例传感',
      category: 'sensor',
      service: { ping: () => 'pong' },
      onEnable() { enabledCalls++; },
      onDisable() {
        if (shouldFailDisable) throw new Error('disable boom');
        disabledCalls++;
      },
      matchesRoute: (url) => url === '/api/demo/ping',
      async handleRoute(_req, res) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, pong: true }));
        return true;
      },
    });
    assert.throws(() => kernel.register({ id: 'demo-sensor', name: 'dup', category: 'sensor' }), /Duplicate plugin id/);
    assert.throws(() => kernel.isEnabled('nonexistent'), /Unknown plugin id/);
    assert.throws(() => kernel.setEnabled('demo-sensor', 'yes'), /boolean/);

    assert.equal(enabledCalls, 0);
    kernel.activate();
    assert.equal(enabledCalls, 1);
    assert.equal(kernel.isEnabled('demo-sensor'), true);
    assert.equal(kernel.getService('demo-sensor').ping(), 'pong');

    // Transactional rollback when onDisable throws
    shouldFailDisable = true;
    assert.throws(() => kernel.setEnabled('demo-sensor', false), /disable boom/);
    assert.equal(kernel.isEnabled('demo-sensor'), true);
    assert.equal(kernel.getService('demo-sensor').ping(), 'pong');
    shouldFailDisable = false;

    // Enabled route succeeds
    const r1 = mockRes();
    const h1 = await kernel.route({ method: 'GET' }, r1, { url: '/api/demo/ping', cors: {} });
    assert.equal(h1, true);
    assert.equal(r1.out.status, 200);
    assert.equal(JSON.parse(r1.out.body).pong, true);

    // Disable triggers onDisable, hides service, gates route with 503, and persists
    kernel.setEnabled('demo-sensor', false);
    assert.equal(disabledCalls, 1);
    assert.equal(kernel.getService('demo-sensor'), null);
    assert.equal(changes.length, 1);

    const r2 = mockRes();
    const h2 = await kernel.route({ method: 'GET' }, r2, { url: '/api/demo/ping', cors: {} });
    assert.equal(h2, true);
    assert.equal(r2.out.status, 503);
    assert.equal(JSON.parse(r2.out.body).error, 'plugin_disabled');

    // Reloading kernel reconciles external restore edits
    writeFileSync(path.join(dir, 'plugins.json'), JSON.stringify({ 'demo-sensor': { enabled: true } }), 'utf8');
    const caps = kernel.reload();
    assert.equal(caps['demo-sensor'], true);
    assert.equal(enabledCalls, 2);

    // Kernel HTTP routes enforce loopback + Origin + JSON Content-Type
    const rGetForbid = mockRes();
    await kernel.handleKernelRoutes({ method: 'GET', headers: {} }, rGetForbid, {
      url: '/api/plugins',
      port: 39100,
      cors: {},
      isLoopback: false,
      originOk: () => true,
      readBody: async () => ({}),
    });
    assert.equal(rGetForbid.out.status, 403);

    const rNoOrigin = mockRes();
    await kernel.handleKernelRoutes({ method: 'POST', headers: { 'content-type': 'application/json' } }, rNoOrigin, {
      url: '/api/plugins/toggle',
      port: 39100,
      cors: {},
      isLoopback: true,
      originOk: () => true,
      readBody: async () => ({ id: 'demo-sensor', enabled: false }),
    });
    assert.equal(rNoOrigin.out.status, 403);

    const rBadCt = mockRes();
    await kernel.handleKernelRoutes({
      method: 'POST',
      headers: { origin: 'http://127.0.0.1:39100', 'content-type': 'text/plain' },
    }, rBadCt, {
      url: '/api/plugins/toggle',
      port: 39100,
      cors: {},
      isLoopback: true,
      originOk: () => true,
      readBody: async () => ({ id: 'demo-sensor', enabled: false }),
    });
    assert.equal(rBadCt.out.status, 403);

    const rBadBody = mockRes();
    await kernel.handleKernelRoutes({
      method: 'POST',
      headers: { origin: 'http://127.0.0.1:39100', 'content-type': 'application/json' },
    }, rBadBody, {
      url: '/api/plugins/toggle',
      port: 39100,
      cors: {},
      isLoopback: true,
      originOk: () => true,
      readBody: async () => [],
    });
    assert.equal(rBadBody.out.status, 400);

    const rBadId = mockRes();
    await kernel.handleKernelRoutes({
      method: 'POST',
      headers: { origin: 'http://127.0.0.1:39100', 'content-type': 'application/json' },
    }, rBadId, {
      url: '/api/plugins/toggle',
      port: 39100,
      cors: {},
      isLoopback: true,
      originOk: () => true,
      readBody: async () => ({ id: 'missing', enabled: false }),
    });
    assert.equal(rBadId.out.status, 400);

    // Corrupt plugins.json (invalid syntax or non-boolean enabled) fails fast
    writeFileSync(path.join(dir, 'plugins.json'), JSON.stringify({ 'demo-sensor': { enabled: 'yes' } }), 'utf8');
    assert.throws(() => createPluginKernel({ dataDir: dir }), /enabled must be boolean/);
    writeFileSync(path.join(dir, 'plugins.json'), '{broken', 'utf8');
    assert.throws(() => createPluginKernel({ dataDir: dir }));
    kernel.dispose();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('plugin-camera & plugin-watch: zero luma, sensorBus eviction, exact route gating, strict validation', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-plugins-sensors-'));
  let kernel = null;
  try {
    const sensorBus = createSensorBus({ dataDir: dir });
    const cfgPath = path.join(dir, 'config.json');
    const cfg = { watch: { enabled: false, device: 'watch5', relayBaseUrl: '', pollSec: 60 } };
    writeFileSync(cfgPath, JSON.stringify(cfg, null, 2), 'utf8');

    const pulses = [];
    kernel = createPluginKernel({ dataDir: dir });
    const cam = createCameraPlugin({
      sensorBus,
      emitSystemPulse: (k, m, meta) => pulses.push({ k, m, meta }),
    });
    const watch = createWatchPlugin({
      watch: { status: () => ({ ok: true, enabled: true, lastSyncAt: '' }), sync: async () => ({ ok: true }) },
      watchDefault: { enabled: false },
      getCfg: () => cfg,
      cfgPath,
      dataDir: dir,
      sensorBus,
      writeFileAtomic: (p, data) => writeFileSync(p, data, 'utf8'),
      log: () => {},
    });
    kernel.register(cam);
    kernel.register(watch);

    // Camera preserves ambientLuma: 0 (not coerced to 120) and rejects non-object body
    const rBadCam = mockRes();
    await kernel.route({ method: 'POST' }, rBadCam, {
      url: '/api/camera/pulse',
      port: 39100,
      cors: {},
      originOk: () => true,
      readBody: async () => null,
    });
    assert.equal(rBadCam.out.status, 400);

    const rZeroLuma = mockRes();
    await kernel.route({ method: 'POST' }, rZeroLuma, {
      url: '/api/camera/pulse',
      port: 39100,
      cors: {},
      originOk: () => true,
      readBody: async () => ({ enabled: true, present: true, awaySec: 0, ambientLuma: 0, postureHint: 'dark_room' }),
    });
    assert.equal(rZeroLuma.out.status, 200);
    assert.equal(cam.service.ambientLuma, 0);
    assert.equal(sensorBus.listDevices().devices.some((d) => d.deviceId === 'pc-camera'), true);

    // Disabling camera resets all state & evicts pc-camera from real sensorBus
    kernel.setEnabled('vision-camera', false);
    assert.equal(cam.service.enabled, false);
    assert.equal(cam.service.present, false);
    assert.equal(cam.service.updatedAt, 0);
    assert.equal(sensorBus.listDevices().devices.some((d) => d.deviceId === 'pc-camera'), false);

    // Watch rejects unknown route (returns false -> 404, not 503), rejects ftp://localhost and bad pollSec
    const rUnknownWatch = mockRes();
    const handledUnknown = await kernel.route({ method: 'GET' }, rUnknownWatch, {
      url: '/api/watch/unknown',
      port: 39100,
      cors: {},
    });
    assert.equal(handledUnknown, false);

    const rFtp = mockRes();
    await kernel.route({ method: 'POST' }, rFtp, {
      url: '/api/watch/config',
      port: 39100,
      cors: {},
      originOk: () => true,
      readBody: async () => ({ relayBaseUrl: 'ftp://localhost:8080' }),
    });
    assert.equal(rFtp.out.status, 400);

    const rBadPoll = mockRes();
    await kernel.route({ method: 'POST' }, rBadPoll, {
      url: '/api/watch/config',
      port: 39100,
      cors: {},
      originOk: () => true,
      readBody: async () => ({ pollSec: -5 }),
    });
    assert.equal(rBadPoll.out.status, 400);

    // Watch refuses to silently overwrite corrupt mobile.json
    const mobilePath = path.join(dir, 'mobile.json');
    writeFileSync(mobilePath, '{corrupt', 'utf8');
    const rCorruptMobile = mockRes();
    await kernel.route({ method: 'POST' }, rCorruptMobile, {
      url: '/api/watch/config',
      port: 39100,
      cors: {},
      originOk: () => true,
      readBody: async () => ({ token: 'tok-123' }),
    });
    assert.equal(rCorruptMobile.out.status, 500);
    assert.equal(readFileSync(mobilePath, 'utf8'), '{corrupt');

    // Disabling watch evicts watch-primary from sensorBus
    sensorBus.ingest({ deviceId: 'watch-primary', deviceName: 'Xiaomi Watch 5', deviceType: 'watch', signals: { heartRate: 68 } });
    assert.equal(sensorBus.listDevices().devices.some((d) => d.deviceId === 'watch-primary'), true);
    kernel.setEnabled('watch-sync', false);
    assert.equal(sensorBus.listDevices().devices.some((d) => d.deviceId === 'watch-primary'), false);

  } finally {
    if (kernel) kernel.dispose();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('real contract integration: plugin-obsidian & plugin-ai-hub against real bridge and local runtime', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-plugins-real-'));
  const vaultDir = path.join(dir, 'vault');
  mkdirSync(vaultDir, { recursive: true });
  let kernel = null;
  let slowObs = null;
  try {
    // Real createObsidianBridge with persisted stats.totalLinked
    writeFileSync(path.join(dir, 'obsidian-bridge.json'), JSON.stringify({
      enabled: true,
      vaultPath: vaultDir,
      stats: { pulled: 2, pushed: 3, totalLinked: 5 },
      records: {},
    }), 'utf8');
    const realObsidian = createObsidianBridge({
      dataDir: dir,
      growth: {
        listArtifacts: () => [],
        upsertExternalArtifact: () => ({ created: false }),
      },
      appDataDir: dir,
    });

    // Real createLocalAiRuntime with stubbed fetchFn/execFileSyncFn
    const runtime = createLocalAiRuntime({
      dataDir: dir,
      execFileSyncFn: () => '',
      fetchFn: async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ data: [{ id: 'qwen2.5' }] }) }),
    });
    let stopCalledWith = null;
    const wrappedRuntime = {
      ...runtime,
      getStatus: (mcfg) => runtime.getStatus(mcfg),
      stop: async (mcfg, opts) => {
        stopCalledWith = mcfg;
        return runtime.stop(mcfg, opts);
      },
    };
    const modelCfg = { baseUrl: 'http://127.0.0.1:11434/v1', model: 'qwen2.5' };

    kernel = createPluginKernel({ dataDir: dir });
    const obsPlugin = createObsidianPlugin({ obsidian: realObsidian });
    const aiPlugin = createAiHubPlugin({
      localAiRuntime: wrappedRuntime,
      cloudChat: { status: () => ({ ok: true, configured: true }), run: async () => ({ ok: true }) },
      cliAgents: { status: () => ({ ok: true, agents: [] }), run: async () => ({ ok: true }) },
      getLocalModelCfg: () => modelCfg,
    });
    kernel.register(obsPlugin);
    kernel.register(aiPlugin);

    // listAsync awaits real localAiRuntime.getStatus(mcfg) and reads real obsidian stats.totalLinked
    const list = await kernel.listAsync();
    const obsItem = list.find((p) => p.id === 'obsidian-sync');
    const aiItem = list.find((p) => p.id === 'ai-engine');
    assert.equal(obsItem.status.label, '已关联 5 篇');
    assert.equal(aiItem.status.state, 'active');
    assert.match(aiItem.status.label, /本地已运行/);
    assert.match(aiItem.status.label, /云端已配置/);

    // Host header check accepts case-insensitive localhost and IPv6 [::1]
    const rIpv6 = mockRes();
    await kernel.route({
      method: 'GET',
      url: '/api/ai/cloud-chat',
      headers: { host: '[::1]:39100' },
    }, rIpv6, {
      url: '/api/ai/cloud-chat',
      port: 39100,
      cors: {},
      isLoopback: true,
      originOk: () => true,
      readBody: async () => ({}),
    });
    assert.equal(rIpv6.out.status, 200);

    const rUpperHost = mockRes();
    await kernel.route({
      method: 'GET',
      url: '/api/ai/cli-agents',
      headers: { host: 'LOCALHOST:39100' },
    }, rUpperHost, {
      url: '/api/ai/cli-agents',
      port: 39100,
      cors: {},
      isLoopback: true,
      originOk: () => true,
      readBody: async () => ({}),
    });
    assert.equal(rUpperHost.out.status, 200);

    // Disabling ai-engine passes modelCfg into localAiRuntime.stop(mcfg)
    kernel.setEnabled('ai-engine', false);
    assert.equal(stopCalledWith, modelCfg);

    // Stale in-flight obsidian syncNow does not overwrite disabled health state
    const healthEvents = [];
    let resolveSync = null;
    slowObs = createObsidianPlugin({
      obsidian: {
        status: () => ({ enabled: true, vaultPath: vaultDir, stats: { totalLinked: 1 } }),
        syncNow: () => new Promise((resolve) => { resolveSync = resolve; }),
        startWatcher: () => {},
        stopWatcher: () => {},
      },
      health: {
        recordOk: (id, msg) => healthEvents.push({ id, msg }),
        recordError: (id, err) => healthEvents.push({ id, err: String(err) }),
      },
      bootDelayMs: 5,
    });
    slowObs.onEnable();
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(typeof resolveSync, 'function');
    slowObs.onDisable();
    resolveSync({ ok: true, totalLinked: 99 });
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(healthEvents.length, 1);
    assert.equal(healthEvents[0].msg, '插件已关闭');
  } finally {
    if (slowObs) slowObs.dispose();
    if (kernel) kernel.dispose();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('extracted modules & backup whitelist: fail-fast constructor contracts', () => {
  assert.equal(BACKUP_WHITELIST.includes('plugins.json'), true);

  assert.throws(() => createCameraPlugin({}), /sensorBus/);
  assert.throws(() => createCameraPlugin({ sensorBus: { ingest: () => {} } }), /emitSystemPulse/);

  assert.throws(() => createWatchPlugin({}), /watch instance/);
  assert.throws(() => createWatchPlugin({
    watch: { status: () => ({}), sync: async () => ({}) },
    getCfg: () => ({}),
    writeFileAtomic: () => {},
    cfgPath: '',
    dataDir: 'x',
    log: () => {},
  }), /cfgPath/);

  assert.throws(() => createObsidianPlugin({}), /obsidian bridge/);

  assert.throws(() => createAiHubPlugin({
    localAiRuntime: { status: () => ({}) },
    cloudChat: { status: () => ({}) },
    cliAgents: { status: () => ({}) },
  }), /getStatus\(\) and stop\(\)/);

  assert.throws(() => createWinProbe({ probePath: '', lockwinPath: 'a', log: () => {} }), /probePath/);
  assert.throws(() => createWinProbe({ probePath: 'a', lockwinPath: '', log: () => {} }), /lockwinPath/);
  assert.throws(() => createWinProbe({ probePath: 'a', lockwinPath: 'b', log: null }), /log/);

  assert.throws(() => createExtMcpInstaller({ mcpPath: '', extSrc: 'a', dataDir: 'b', getAgent: () => ({}), log: () => {} }), /mcpPath/);
  assert.throws(() => createExtMcpInstaller({ mcpPath: 'a', extSrc: '', dataDir: 'b', getAgent: () => ({}), log: () => {} }), /extSrc/);
  assert.throws(() => createExtMcpInstaller({ mcpPath: 'a', extSrc: 'b', dataDir: 'c', getAgent: null, log: () => {} }), /getAgent/);

  assert.throws(() => createLegacySystem(null), /dependencies object/);
  assert.throws(() => createLegacySystem({}), /function dependency/);

  assert.throws(() => createDevAuth(null), /dependencies object/);
  assert.throws(() => createDevAuth({}), /function dependency/);
  const hashed = hashPasswordSalted('secret123');
  assert.equal(verifyPasswordHash('secret123', hashed), true);
  assert.equal(verifyPasswordHash('wrong', hashed), false);

  assert.throws(() => createAgentJobQueue(null), /dependencies object/);
  assert.throws(() => createAgentJobQueue({ dataDir: '' }), /non-empty dataDir/);
  assert.throws(() => validateAgentTaskItems([{ text: '', est: 10 }], 1, 30), /不能为空/);

  assert.throws(() => createAutopilotLoop(null), /dependencies object/);
  assert.throws(() => createAutopilotLoop({ dataDir: '' }), /non-empty dataDir/);

  assert.throws(() => createPageEngine(null), /dependencies object/);
  assert.throws(() => createPageEngine({ pageStatePath: '', cfgPath: 'a' }), /non-empty pageStatePath/);
  assert.equal(maskKey('sk-1234567890abcdef'), 'sk-1••••cdef');
  assert.equal(maskKey('${OPENAI_API_KEY}'), '${OPENAI_API_KEY}');

  // Verify extMcpInstaller returns expected targets and status structure
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-ext-check-'));
  try {
    const inst = createExtMcpInstaller({
      mcpPath: path.join(dir, 'mcp.mjs'),
      extSrc: path.join(dir, 'ext-src'),
      dataDir: dir,
      getAgent: () => ({ token: 'tok' }),
      log: () => {},
    });
    assert.equal(inst.mcpTargets().length >= 5, true);
    assert.equal(typeof inst.extStatus(39100).status, 'string');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('disabled plugins: system, growth, and copilot routes degrade cleanly without null crashes', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-plugins-disabled-routes-'));
  try {
    const sensorBus = createSensorBus({ dataDir: dir });
    const disabledWatchStub = {
      status: () => ({
        ok: true,
        enabled: false,
        pluginDisabled: true,
        latest: null,
        hostVitalState: { code: 'unavailable', label: '手表插件已关闭', reason: '可在插件管理中重新启用' },
      }),
      sync: async () => ({ ok: false, error: 'plugin_disabled' }),
      publishQuota: async () => false,
    };
    const healthStub = {
      snapshot: () => ({ ok: true, checkedAt: new Date().toISOString(), nodes: [], recentErrors: [] }),
    };
    const quotaStub = {
      summary: () => ({ remainMin: 60, totalSec: 6000, netSec: 6000, overrunSec: 0, usedSec: 2400, usedPcSec: 2400, usedMobileSec: 0, remainSec: 3600, paused: false }),
    };
    const growthStub = {
      getProfile: () => ({ hostName: '测试宿主', persona: { style: 'calm' }, attributes: [{ id: 'focus', name: '专注力', exp: 10, level: 1 }] }),
      loadQuests: () => ({ main: [], artifacts: [], protocols: [], settledSessionIds: [] }),
      getDashboard: ({ vitalState } = {}) => ({
        hostLevel: 1,
        coins: 0,
        profile: { hostName: '测试宿主', persona: { style: 'calm' }, attributes: [{ id: 'focus', name: '专注力', exp: 10, level: 1 }] },
        vitalState: vitalState || { code: 'unavailable', label: '手表插件已关闭' },
        quota: { remainMin: 60, earnedMin: 0, consumedMin: 0 },
        insights: { activeDays7: 0, streak: 0 },
        flowChannel: { label: '常规', recommendedMin: 25 },
        chronobiology: {},
        strategy: {},
        telemetry: { orderIndex: 50, lowestAxis: '自主感' },
        quests: { main: [] },
        recentArtifacts: [],
        trials: [],
        shop: [],
      }),
      inscribeDailyChronicle: ({ title, detail }) => ({ ok: true, entry: { title, detail } }),
      searchArtifacts: () => ({ ok: true, items: [{ id: 'a1', questTitle: '测试成果', obsidianRelPath: 'notes/a1.md' }] }),
      retrieveRelatedMemories: () => [],
    };
    const localModelCfg = { local: true, baseUrl: 'http://127.0.0.1:11434/v1', model: 'qwen2.5' };
    const noop = () => {};

    // 1) /api/system/diagnostics & /api/system/health with OBSIDIAN=null and watch disabled
    const rDiag = mockRes();
    const hDiag = await handleSystemRoutes({ method: 'GET', url: '/api/system/diagnostics', headers: {} }, rDiag, {
      url: '/api/system/diagnostics',
      port: 39100,
      cors: {},
      originOk: () => true,
      tokenOk: () => false,
      readBody: async () => ({}),
      detectBestLanIp: () => '127.0.0.1',
      emitSystemPulse: noop,
      AGENT: {},
      SENSOR_BUS: sensorBus,
      OBSIDIAN: null,
      HEALTH: healthStub,
      QUOTA2: quotaStub,
      WATCH: disabledWatchStub,
      SECRET_STORE: null,
      GROWTH: growthStub,
      dataDir: dir,
    });
    assert.equal(hDiag, true);
    assert.equal(rDiag.out.status, 200);
    assert.equal(JSON.parse(rDiag.out.body).ok, true);

    const rHealth = mockRes();
    const hHealth = await handleSystemRoutes({ method: 'GET', url: '/api/system/health', headers: {} }, rHealth, {
      url: '/api/system/health',
      port: 39100,
      cors: {},
      originOk: () => true,
      tokenOk: () => false,
      readBody: async () => ({}),
      detectBestLanIp: () => '127.0.0.1',
      emitSystemPulse: noop,
      AGENT: {},
      SENSOR_BUS: sensorBus,
      OBSIDIAN: null,
      HEALTH: healthStub,
      QUOTA2: quotaStub,
      WATCH: disabledWatchStub,
      SECRET_STORE: null,
      GROWTH: growthStub,
      dataDir: dir,
    });
    assert.equal(hHealth, true);
    assert.equal(rHealth.out.status, 200);
    const healthJson = JSON.parse(rHealth.out.body);
    const watchMod = healthJson.modules.find((m) => m.id === 'watch');
    const obsMod = healthJson.modules.find((m) => m.id === 'obsidian');
    assert.equal(watchMod.status, 'idle');
    assert.equal(watchMod.errorReason, '');
    assert.equal(obsMod.status, 'idle');
    assert.equal(obsMod.detail, 'Obsidian 同步插件已关闭');

    // Direct buildModuleHealthList check for pluginDisabled
    const mods = buildModuleHealthList({
      watchStatus: disabledWatchStub.status(),
      obsidianStatus: { pluginDisabled: true, lastError: 'stale err' },
    });
    assert.equal(mods.find((m) => m.id === 'watch').status, 'idle');
    assert.equal(mods.find((m) => m.id === 'obsidian').status, 'idle');
    assert.equal(mods.find((m) => m.id === 'obsidian').errorReason, '');

    // 2) /api/growth/artifacts, chronicle/inscribe, weekly/review with OBSIDIAN=null & chatText=null
    const growthCtx = {
      port: 39100,
      cors: {},
      originOk: () => true,
      isExtOrigin: () => false,
      readBody: async () => ({}),
      GROWTH: growthStub,
      QUOTA2: quotaStub,
      VALIDT: null,
      WATCH: disabledWatchStub,
      OBSIDIAN: null,
      SENSOR_BUS: sensorBus,
      CAMERA_STATE: { enabled: false },
      MEMORY_STORE: null,
      embedText: async () => null,
      PAGE: {},
      cfg: {},
      emitSystemPulse: noop,
      getAttentionCoherence: () => ({ label: '稳定', score: 80 }),
      resolveT2: () => localModelCfg,
      modelCfgOf: () => localModelCfg,
      chatText: null,
      aiDispatch: null,
      quotaAudit: noop,
      flushValidStudy: noop,
      log: noop,
    };

    const rArt = mockRes();
    await handleGrowthRoutes({ method: 'GET', url: '/api/growth/artifacts?limit=10' }, rArt, { ...growthCtx, url: '/api/growth/artifacts' });
    assert.equal(rArt.out.status, 200);
    assert.equal(JSON.parse(rArt.out.body).items[0].obsidianUri, '');

    const rChron = mockRes();
    await handleGrowthRoutes({ method: 'POST', url: '/api/growth/chronicle/synthesize' }, rChron, { ...growthCtx, url: '/api/growth/chronicle/synthesize' });
    assert.equal(rChron.out.status, 200);
    assert.equal(JSON.parse(rChron.out.body).usedAi, false);

    const rWeekly = mockRes();
    await handleGrowthRoutes({ method: 'POST', url: '/api/growth/weekly/review' }, rWeekly, { ...growthCtx, url: '/api/growth/weekly/review' });
    assert.equal(rWeekly.out.status, 200);
    assert.equal(JSON.parse(rWeekly.out.body).usedAi, false);

    // 3) /api/growth/chat (cloudRevision & agentRevision -> 503 plugin_disabled; normal chat & decompose -> offline rule fallback)
    const copilotBase = {
      cloudChat: null,
      cliAgents: null,
      aiDispatch: null,
      isLoopback: true,
      port: 39100,
      cors: {},
      originOk: () => true,
      GROWTH: growthStub,
      QUOTA2: quotaStub,
      VALIDT: null,
      WATCH: disabledWatchStub,
      OBSIDIAN: null,
      CAMERA_STATE: { enabled: false },
      PAGE: {},
      cfg: {},
      emitSystemPulse: noop,
      getAttentionCoherence: () => ({ label: '稳定', score: 80 }),
      resolveT2: () => localModelCfg,
      modelCfgOf: () => localModelCfg,
      chatText: null,
      quotaAudit: noop,
      gradeFeynmanOffline,
      buildFullObsidianContext: () => '',
      isSubstantiveNote: (s, min = 10) => String(s || '').trim().length >= min,
      log: noop,
    };

    const rCloudDis = mockRes();
    await handleCopilotRoutes({
      method: 'POST',
      url: '/api/growth/chat',
      headers: { origin: 'http://127.0.0.1:39100', host: '127.0.0.1:39100', 'content-type': 'application/json' },
    }, rCloudDis, {
      ...copilotBase,
      url: '/api/growth/chat',
      readBody: async () => ({ message: '你好', cloudRevision: 1 }),
    });
    assert.equal(rCloudDis.out.status, 503);
    assert.equal(JSON.parse(rCloudDis.out.body).error, 'plugin_disabled');

    const rAgentDis = mockRes();
    await handleCopilotRoutes({
      method: 'POST',
      url: '/api/growth/chat',
      headers: { origin: 'http://127.0.0.1:39100', host: '127.0.0.1:39100', 'content-type': 'application/json' },
    }, rAgentDis, {
      ...copilotBase,
      url: '/api/growth/chat',
      readBody: async () => ({ message: '你好', agentRevision: 1 }),
    });
    assert.equal(rAgentDis.out.status, 503);
    assert.equal(JSON.parse(rAgentDis.out.body).error, 'plugin_disabled');

    const rOfflineChat = mockRes();
    await handleCopilotRoutes({
      method: 'POST',
      url: '/api/growth/chat',
      headers: { origin: 'http://127.0.0.1:39100', host: '127.0.0.1:39100', 'content-type': 'application/json' },
    }, rOfflineChat, {
      ...copilotBase,
      url: '/api/growth/chat',
      readBody: async () => ({ message: '我今天应该先做什么？' }),
    });
    assert.equal(rOfflineChat.out.status, 200);
    assert.equal(JSON.parse(rOfflineChat.out.body).usedAi, false);

    const rDecomp = mockRes();
    await handleCopilotRoutes({ method: 'POST', url: '/api/growth/ai/decompose', headers: {} }, rDecomp, {
      ...copilotBase,
      url: '/api/growth/ai/decompose',
      readBody: async () => ({ goal: '完成微内核重构并补齐测试' }),
    });
    assert.equal(rDecomp.out.status, 200);
    assert.equal(JSON.parse(rDecomp.out.body).usedAi, false);

    const rFeynmanAsk = mockRes();
    await handleCopilotRoutes({ method: 'POST', url: '/api/growth/feynman/ask', headers: {} }, rFeynmanAsk, {
      ...copilotBase,
      url: '/api/growth/feynman/ask',
      readBody: async () => ({ title: '微内核插件隔离', note: '按插件路由门控与资源回收' }),
    });
    assert.equal(rFeynmanAsk.out.status, 200);
    assert.equal(JSON.parse(rFeynmanAsk.out.body).usedAi, false);

    const rFeynmanVerify = mockRes();
    await handleCopilotRoutes({ method: 'POST', url: '/api/growth/feynman/verify', headers: {} }, rFeynmanVerify, {
      ...copilotBase,
      url: '/api/growth/feynman/verify',
      readBody: async () => ({
        title: '微内核插件隔离',
        question: '微内核关闭插件后会发生什么？',
        answer: '关闭插件后会立刻回收定时器与设备并拦截路由返回 503，核心账本不受影响。',
      }),
    });
    assert.equal(rFeynmanVerify.out.status, 200);
    assert.equal(JSON.parse(rFeynmanVerify.out.body).offline, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('review regressions: symmetric rollback, camera TOCTOU/validation, page-engine decryption, agent-jobs throw, dev-auth lockout, legacy box/config, probe reject', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-review-regressions-'));
  try {
    // 1) Symmetric rollback on saveState() failure when disabling an active plugin
    const roDir = path.join(dir, 'ro-kernel');
    mkdirSync(roDir, { recursive: true });
    let enCount = 0;
    let disCount = 0;
    const kRoll = createPluginKernel({ dataDir: roDir });
    kRoll.register({
      id: 'sym-test',
      name: '对称回滚测试',
      category: 'sensor',
      onEnable() { enCount += 1; },
      onDisable() { disCount += 1; },
    });
    assert.equal(enCount, 1);
    // Replace plugins.json with a directory so renameSync fails atomically
    mkdirSync(path.join(roDir, 'plugins.json'), { recursive: true });
    assert.throws(() => kRoll.setEnabled('sym-test', false));
    assert.equal(disCount, 1);
    assert.equal(enCount, 2, 'disable rollback must invoke onEnable() symmetrically');
    assert.equal(kRoll.isEnabled('sym-test'), true);
    kRoll.dispose();

    // 2) Camera TOCTOU mid-flight disable race + strict payload validation
    const camDir = path.join(dir, 'cam');
    mkdirSync(camDir, { recursive: true });
    const bus = createSensorBus({ dataDir: camDir });
    const kCam = createPluginKernel({ dataDir: camDir });
    const camPlugin = createCameraPlugin({ sensorBus: bus, emitSystemPulse: () => {} });
    kCam.register(camPlugin);

    // Reject string "false", negative awaySec, out-of-range ambientLuma, invalid postureHint
    for (const badBody of [
      { enabled: 'false', present: true },
      { enabled: true, present: 'yes' },
      { enabled: true, present: true, awaySec: -1 },
      { enabled: true, present: true, ambientLuma: 300 },
      { enabled: true, present: true, postureHint: 'slouching' },
    ]) {
      const rBad = mockRes();
      await kCam.route({ method: 'POST' }, rBad, {
        url: '/api/camera/pulse',
        port: 39100,
        cors: {},
        originOk: () => true,
        readBody: async () => badBody,
      });
      assert.equal(rBad.out.status, 400);
    }

    // Mid-flight disable while readBody is pending returns 503 and does NOT re-register pc-camera
    let releaseBody;
    const rRace = mockRes();
    const racePromise = kCam.route({ method: 'POST' }, rRace, {
      url: '/api/camera/pulse',
      port: 39100,
      cors: {},
      originOk: () => true,
      readBody: () => new Promise((resolve) => { releaseBody = resolve; }),
    });
    await new Promise((r) => setTimeout(r, 10));
    kCam.setEnabled('vision-camera', false);
    releaseBody({ enabled: true, present: true, ambientLuma: 100, awaySec: 0 });
    await racePromise;
    assert.equal(rRace.out.status, 503);
    assert.equal(JSON.parse(rRace.out.body).error, 'plugin_disabled');
    assert.equal(bus.listDevices().devices.some((d) => d.deviceId === 'pc-camera'), false);
    kCam.dispose();

    // 3) guard-page-engine setPageModel decrypts disk secrets, rejects corrupt config, and blocks testPageModel when AI disabled
    const peDir = path.join(dir, 'page-engine');
    mkdirSync(peDir, { recursive: true });
    const peCfgPath = path.join(peDir, 'config.json');
    const peStatePath = path.join(peDir, 'pagestate.json');
    writeFileSync(peCfgPath, JSON.stringify({
      brain: { apiKey: 'enc:v1:brain_cipher' },
      page: { t2: { provider: 'openai', baseUrl: 'https://api.example.com/v1', model: 'gpt-4o-mini', apiKey: 'enc:v1:t2_cipher' } },
    }, null, 2), 'utf8');
    let memCfg = null;
    let memPage = { enabled: true, t2: {}, weights: { study:0, neutral:1, entertain:1 } };
    const rule = {match: ['game'], aliases:['runner'], mult:2};
    let aiEnabled = false;
    const pe = createPageEngine({
      pageStatePath: peStatePath,
      cfgPath: peCfgPath,
      getPageCfg: () => memPage,
      setPageCfg: (next) => { memPage = next; },
      getChargeCfg: () => ({ default: 1, rules: [rule] }),
      setChargeCfg: () => {},
      mergeCharge: (c) => c || {},
      setCfg: (next) => { memCfg = next; },
      onCfgSaved: () => {},
      unprotectCfgSecrets: (obj) => {
        if (obj.brain?.apiKey === 'enc:v1:brain_cipher') obj.brain.apiKey = 'plain-brain-key';
        if (obj.page?.t2?.apiKey === 'enc:v1:t2_cipher') obj.page.t2.apiKey = 'plain-t2-key';
      },
      isAiEnabled: () => aiEnabled,
      norm: (s) => String(s || '').toLowerCase(),
      readJson: (p, _d, strict) => {
        const raw = readFileSync(p, 'utf8');
        if (strict) return JSON.parse(raw);
        return JSON.parse(raw);
      },
      writeFileAtomic: (p, data) => writeFileSync(p, data, 'utf8'),
      getValidTime: () => ({ summary: () => ({ validSec: 0 }) }),
      getGrowth: () => ({ autoForgeDistractionProtocol: () => null }),
      emitSystemPulse: () => {},
      log: () => {},
    });
    const fg = name => ({name, fg:true, counting:true});
    const game = fg('game');
    assert.throws(() => pe.foregroundUsage(null), /process rows/);
    assert.equal(pe.foregroundUsage([fg('code'), {...game,fg:false}]).mult,0);
    assert.equal(pe.foregroundUsage([fg('runner')]).mult,2);
    assert.equal(pe.foregroundUsage([{...game,counting:false}]).mult,0);
    rule.mult = -1;
    assert.throws(() => pe.foregroundUsage([game]), /multiplier/);
    rule.mult = 1;
    assert.equal(pe.foregroundUsage([game]).kind,'app');
    const browserUsage = override => {
      const rec = {browser:'chrome',at:new Date().toISOString(),tier:'entertain',visible:true,...override};
      writeFileSync(peStatePath, JSON.stringify({byApp:{chrome:rec}}));
      return pe.foregroundUsage([fg('chrome')]);
    };
    for (const rec of [{tier:'neutral'}, {tier:'study'}, {visible:false}, {browser:'msedge'}, {at:'2020-01-01'}]) {
      assert.equal(browserUsage(rec).mult,0);
    }
    assert.equal(browserUsage({}).mult,1);
    assert.equal(browserUsage({}).kind,'page');
    assert.equal(browserUsage({visible:false}).kind,'unknown');
    const saveRes = pe.setPageModel({ model: 'gpt-4.1-mini' });
    assert.equal(saveRes.ok, true);
    assert.equal(memCfg.brain.apiKey, 'plain-brain-key');
    assert.equal(memPage.t2.apiKey, 'plain-t2-key');
    const testBlocked = await pe.testPageModel({});
    assert.equal(testBlocked.ok, false);
    assert.equal(testBlocked.error, 'plugin_disabled');
    // Corrupt config must not be overwritten
    writeFileSync(peCfgPath, '{corrupt', 'utf8');
    const badCfgRes = pe.setPageModel({ model: 'gpt-4.1' });
    assert.equal(badCfgRes.ok, false);
    assert.equal(readFileSync(peCfgPath, 'utf8'), '{corrupt');

    // 4) guard-agent-jobs throws on write failure (never returns fake ok)
    const jobs = createAgentJobQueue({
      dataDir: dir,
      readJson: () => ({}),
      writeFileAtomic: () => { throw new Error('disk full'); },
      todayStr: () => '2026-12-29',
      dateOffset: () => '2026-12-30',
      getTaskCfg: () => ({}),
      getTaskDefault: () => ({}),
      readDailyPlan: () => ({}),
      writeDailyPlan: () => {},
      expireDailyRandomTask: () => {},
      normalizedTaskText: (s) => s,
      readTasks: () => ({ date: '2026-12-29', items: [] }),
      hasLegacyTaskPlan: () => false,
      dailyTaskForRole: () => null,
      dailyPlanStatus: () => 'idle',
      publishDailyTasks: () => ({ ok: true }),
      sysLoad: () => ({ inbox: [] }),
      sysSave: () => {},
      pushMsg: () => {},
      log: () => {},
    });
    assert.throws(() => jobs.submitJob('classify', { key: 'k1', prompt: 'p' }), /disk full/);

    // 5) guard-dev-auth rejects corrupt PBKDF2 iterations & enforces lockout after 5 failures
    assert.equal(verifyPasswordHash('secret123', 'pbkdf2$bad$salt$deadbeef'), false);
    assert.equal(verifyPasswordHash('secret123', 'pbkdf2$999$salt$deadbeef'), false);
    const devCfgPath = path.join(dir, 'dev-cfg.json');
    const devCfg = { passwordHash: hashPasswordSalted('correct-pass') };
    writeFileSync(devCfgPath, JSON.stringify(devCfg), 'utf8');
    const devAuth = createDevAuth({
      getCfg: () => devCfg,
      cfgPath: devCfgPath,
      dataDir: dir,
      taskPlanPath: path.join(dir, 'task-plan.json'),
      quota2: { summary: () => ({ remainMin: 60 }), resetPool: () => ({ remainMin: 100 }), startPause: () => {}, endPause: () => {} },
      writeFileAtomic: (p, data) => writeFileSync(p, data, 'utf8'),
      onCfgSaved: () => {},
      readState: () => ({ usedSec: 0 }),
      writeState: () => {},
      writeTasks: () => {},
      resetSys: () => {},
      todayStr: () => '2026-12-29',
      quotaAudit: () => {},
      log: () => {},
    });
    for (let i = 0; i < 5; i++) assert.equal(devAuth.unlockDeveloper({ password: 'wrong' }).ok, false);
    const locked = devAuth.unlockDeveloper({ password: 'correct-pass' });
    assert.equal(locked.ok, false);
    assert.match(locked.msg, /次数过多/);

    // 6) guard-legacy-system setSysConfig rejects invalid numeric inputs (no silent clamp)
    const legCfgPath = path.join(dir, 'leg-cfg.json');
    const legCfg = { system: {} };
    let boxEarned = 0;
    const legacy = createLegacySystem({
      sysLoad: () => ({ inbox: [], counters: {}, items: {} }),
      sysSave: () => {},
      getCfg: () => legCfg,
      cfgPath: legCfgPath,
      onCfgSaved: () => {},
      getSys: () => ({ loot: [{ key: 'min12', w: 100, kind: 'minute', value: 12, name: '幸运时间' }] }),
      setSys: () => {},
      mergeSys: (x) => x,
      getCharge: () => ({}),
      getPage: () => ({}),
      quota2: { summary: () => ({}), addEarned: (m) => { boxEarned += m; return m; } },
      writeFileAtomic: (p, data) => writeFileSync(p, data, 'utf8'),
      todayStr: () => '2026-12-29',
      readState: () => ({}),
      writeState: () => {},
      readStudy: () => ({}),
      readTasks: () => ({ items: [] }),
      exchangeRatioNow: () => ({ ratio: 2 }),
      penaltyRatioNow: () => ({ active: false }),
      quotaAudit: () => {},
      isAiEnabled: () => false,
      log: () => {},
    });
    const stMock = { taskMin: 0 };
    const boxRes = legacy.sysOpenBox({ counters: {}, items: {}, inbox: [], seen: {}, seq: 0 }, stMock, 'test');
    assert.equal(boxRes.kind, 'minute');
    assert.equal(boxEarned, 12);
    for (const body of [{ enabled: 'false' }, { notify: { taunt: 1 } }, { notify: { enabled: 'false' } }, { brain: { clearKey: 'false' } }]) {
      assert.throws(() => legacy.setSysConfig(body), TypeError);
    }
    legCfg.system.brain = { provider: 'custom', apiKey: 'test', baseUrl: 'https://a.invalid' };
    const preview = legacy.buildSysConfig({ brain: { baseUrl: 'https://b.invalid' } });
    assert.equal(modelCfgOf({}, preview.brain).t2.apiKey, '');
    assert.equal(legCfg.system.brain.apiKey, 'test');
    assert.equal(legacy.buildSysConfig({ brain: { baseUrls: ['https://b.invalid'] } }).brain.apiKey, '');
    assert.throws(() => legacy.buildSysConfig({ brain: { baseUrls: [null] } }), TypeError);
    assert.throws(() => legacy.setSysConfig({ boxEvery: 'NaN' }), RangeError);
    assert.throws(() => legacy.setSysConfig({ crit: { chance: 5 } }), RangeError);

    // 7) guard-probe-win runProbe rejects when probePath does not exist
    const probe = createWinProbe({ probePath: path.join(dir, 'missing-probe.ps1'), lockwinPath: 'lock.ps1', log: () => {} });
    await assert.rejects(() => probe.runProbe('snap'), /probe script not found/);

    // 8) createAutopilotLoop.start rejects invalid intervalMs (< 1000) & isAllowedLoopbackHost strictness
    const noop = () => {};
    const autoLoop = createAutopilotLoop({
      dataDir: dir,
      todayStr: () => '2026-12-29',
      readPage: () => null,
      decisionContext: () => ({}),
      activeWatch: () => ({ status: () => ({}) }),
      activeCameraState: () => ({}),
      getAttentionCoherence: () => ({}),
      settleValidStudy: noop,
      emitSystemPulse: noop,
      publishWatchQuota: noop,
      quotaAudit: noop,
      getLastIdleMs: () => 0,
      getIntervalMs: () => 4000,
      validTime: {},
      growth: {},
      quota2: {},
      activity: {},
      health: {},
      sensorBus: {},
      log: noop,
    });
    assert.throws(() => autoLoop.start(0), RangeError);
    assert.throws(() => autoLoop.start(500), RangeError);
    assert.equal(isAllowedLoopbackHost('127.0.0.1', 80), true);
    assert.equal(isAllowedLoopbackHost('LOCALHOST:39100', 39100), true);
    assert.equal(isAllowedLoopbackHost('[::1]:39100', 39100), true);
    assert.equal(isAllowedLoopbackHost('127.0.0.1', 39100), false);
    assert.equal(isAllowedLoopbackHost('evil.example:39100', 39100), false);

    // 9) Failure-injection: protectConfigJsonText throws on encryption error and preserves existing config.json
    const secretCfgPath = path.join(dir, 'secret-config.json');
    const originalCfgText = JSON.stringify({ brain: { apiKey: 'enc:v1:old_cipher' } }, null, 2);
    writeFileSync(secretCfgPath, originalCfgText, 'utf8');
    const throwingSecretStore = {
      encryptString() { throw new Error('dpapi unavailable'); },
      decryptString(v) { return v; },
    };
    const writeProtectedCfg = (nextObj) => {
      const protectedText = protectConfigJsonText(JSON.stringify(nextObj, null, 2), throwingSecretStore);
      writeFileAtomicUtf8(secretCfgPath, protectedText);
    };
    assert.throws(() => writeProtectedCfg({ brain: { apiKey: 'sk-plain-new-key' } }), /dpapi unavailable/);
    assert.equal(readFileSync(secretCfgPath, 'utf8'), originalCfgText);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Codex re-review counterexamples: endpoint key isolation, zero-fetch AI disable, dispose epoch, runtime start abort, jobs durability, pause ledger & legacy box', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-codex-rereview-'));
  try {
    // 1) setPageModel rejects array page/t2 and clears apiKey when baseUrl/provider changes without new key
    const peDir = path.join(dir, 'pe');
    mkdirSync(peDir, { recursive: true });
    const peCfgPath = path.join(peDir, 'config.json');
    let memPage = { enabled: true, t2: {} };
    const pe = createPageEngine({
      pageStatePath: path.join(peDir, 'pagestate.json'),
      cfgPath: peCfgPath,
      getPageCfg: () => memPage,
      setPageCfg: (next) => { memPage = next; },
      getChargeCfg: () => ({ default: 1 }),
      setChargeCfg: () => {},
      mergeCharge: (c) => c || {},
      setCfg: () => {},
      onCfgSaved: () => {},
      unprotectCfgSecrets: () => {},
      isAiEnabled: () => false,
      norm: (s) => String(s || '').toLowerCase(),
      readJson: (p) => JSON.parse(readFileSync(p, 'utf8')),
      writeFileAtomic: (p, data) => writeFileSync(p, data, 'utf8'),
      getValidTime: () => ({ summary: () => ({ validSec: 0 }) }),
      getGrowth: () => ({ autoForgeDistractionProtocol: () => null }),
      emitSystemPulse: () => {},
      log: () => {},
    });
    writeFileSync(peCfgPath, JSON.stringify({ page: [] }), 'utf8');
    const arrPageRes = pe.setPageModel({ model: 'gpt-4o-mini' });
    assert.equal(arrPageRes.ok, false);
    assert.equal(readFileSync(peCfgPath, 'utf8'), JSON.stringify({ page: [] }));

    writeFileSync(peCfgPath, JSON.stringify({ page: { t2: [] } }), 'utf8');
    const arrT2Res = pe.setPageModel({ model: 'gpt-4o-mini' });
    assert.equal(arrT2Res.ok, false);
    assert.equal(readFileSync(peCfgPath, 'utf8'), JSON.stringify({ page: { t2: [] } }));

    writeFileSync(peCfgPath, JSON.stringify({
      system: { brain: { apiKey: 'old-inherited-key' } },
      brain: { provider: 'custom', baseUrl: 'https://independent.invalid', apiKey: 'unrelated-key' },
      page: { t2: { provider: 'openai', baseUrl: 'https://a.example.com/v1', model: 'gpt-4o-mini', apiKey: 'sk-old-secret' } },
    }), 'utf8');
    assert.equal(pe.setPageModel({ clearKey: 'false' }).ok, false);
    assert.equal(pe.setPageModel({ enabled: 'false' }).ok, false);
    const changedBaseRes = pe.setPageModel({ baseUrl: 'https://b.example.com/v1', model: 'gpt-4o-mini' });
    assert.equal(changedBaseRes.ok, true);
    const persisted = JSON.parse(readFileSync(peCfgPath, 'utf8'));
    assert.equal(persisted.system.brain.apiKey, '');
    assert.equal(persisted.brain.apiKey, 'unrelated-key');
    assert.equal(memPage.t2.apiKey, '');
    assert.equal(JSON.parse(readFileSync(peCfgPath, 'utf8')).page.t2.apiKey, '');

    // 2) plugin-ai-hub onDisable + dispose make ZERO remote /models fetch calls
    let remoteFetchCalls = 0;
    const rtDir = path.join(dir, 'rt');
    mkdirSync(rtDir, { recursive: true });
    const remoteRuntime = createLocalAiRuntime({
      dataDir: rtDir,
      execFileSyncFn: () => '',
      fetchFn: async () => {
        remoteFetchCalls += 1;
        return { ok: true, status: 200, text: async () => '{}' };
      },
    });
    const aiHub = createAiHubPlugin({
      localAiRuntime: remoteRuntime,
      cloudChat: { status: () => ({ ok: true, configured: false }), run: async () => ({ ok: true }) },
      cliAgents: { status: () => ({ ok: true, agents: [] }), run: async () => ({ ok: true }) },
      getLocalModelCfg: () => ({ baseUrl: 'https://remote.example.com/v1', apiKey: 'sk-remote-secret', model: 'gpt-4o' }),
    });
    aiHub.onDisable();
    aiHub.dispose();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(remoteFetchCalls, 0, 'disable and dispose must not probe remote /models');

    // 3) plugin-kernel dispose invalidates in-flight camera ingest; double-fault rollback marks fault & allows same-value retry; sync list() does not invoke async getStatus
    const kDir = path.join(dir, 'kernel-race');
    mkdirSync(kDir, { recursive: true });
    const bus = createSensorBus({ dataDir: kDir });
    const kDispose = createPluginKernel({ dataDir: kDir });
    kDispose.register(createCameraPlugin({ sensorBus: bus, emitSystemPulse: () => {} }));
    let statusInvocations = 0;
    let failRollbackEnable = true;
    let enabledTimes = 0;
    kDispose.register({
      id: 'double-fault',
      name: '双故障回滚测试',
      category: 'sensor',
      service: { ok: true },
      onEnable() {
        enabledTimes += 1;
        if (enabledTimes === 2 && failRollbackEnable) throw new Error('rollback enable boom');
      },
      onDisable() {},
      async getStatus() {
        statusInvocations += 1;
        return { state: 'active', label: 'ok' };
      },
    });
    // Sync list() must not invoke async getStatus
    const syncList = kDispose.list();
    assert.equal(statusInvocations, 0);
    assert.equal(syncList.find((p) => p.id === 'double-fault').status, null);

    // Double-fault: block plugins.json with a directory so saveState throws AND rollback onEnable throws
    const stateFile = path.join(kDir, 'plugins.json');
    rmSync(stateFile, { force: true });
    mkdirSync(stateFile, { recursive: true });
    assert.throws(() => kDispose.setEnabled('double-fault', false));
    assert.equal(kDispose.getService('double-fault'), null, 'faulted inactive plugin must hide service');
    assert.ok(kDispose.list().find((p) => p.id === 'double-fault').fault, 'fault reason must be surfaced');
    // Remove directory obstacle and allow same-value retry setEnabled('double-fault', true) to recover
    rmSync(stateFile, { recursive: true, force: true });
    failRollbackEnable = false;
    const recovered = kDispose.setEnabled('double-fault', true);
    assert.equal(recovered.enabled, true);
    assert.equal(recovered.active, true);
    assert.equal(recovered.fault, '');
    assert.deepEqual(kDispose.getService('double-fault'), { ok: true });

    // In-flight camera pulse during dispose() must return 503 and NOT ingest pc-camera
    let releaseCamBody;
    const rDisp = mockRes();
    const dispPromise = kDispose.route({ method: 'POST' }, rDisp, {
      url: '/api/camera/pulse',
      port: 39100,
      cors: {},
      originOk: () => true,
      readBody: () => new Promise((resolve) => { releaseCamBody = resolve; }),
    });
    await new Promise((r) => setTimeout(r, 10));
    kDispose.dispose();
    releaseCamBody({ enabled: true, present: true, awaySec: 0, ambientLuma: 120 });
    await dispPromise;
    assert.equal(rDisp.out.status, 503);
    assert.equal(bus.listDevices().devices.some((d) => d.deviceId === 'pc-camera'), false);

    // 4) routes-ai /api/ai/runtime/start aborts on mid-readBody disable AND mid-probe disable with 0 spawns
    let spawnCount = 0;
    let releaseProbe;
    const rtRaceDir = path.join(dir, 'rt-race');
    mkdirSync(rtRaceDir, { recursive: true });
    const raceRuntime = createLocalAiRuntime({
      dataDir: rtRaceDir,
      execFileSyncFn: () => '',
      spawnFn: () => {
        spawnCount += 1;
        return { pid: 12345, on() {}, unref() {} };
      },
      fetchFn: () => new Promise((resolve) => {
        releaseProbe = () => resolve({ ok: false, status: 503, text: async () => '' });
      }),
    });
    raceRuntime.saveRuntimeConfig({ executable: 'ollama', args: ['serve'] });
    let aiStillActive = true;
    const rStartBodyRace = mockRes();
    let releaseStartBody;
    const bodyRaceP = handleAiRoutes({ method: 'POST', url: '/api/ai/runtime/start', headers: {} }, rStartBodyRace, {
      url: '/api/ai/runtime/start',
      port: 39100,
      cors: {},
      originOk: () => true,
      tokenOk: () => false,
      readBody: () => new Promise((resolve) => { releaseStartBody = resolve; }),
      emitSystemPulse: () => {},
      AGENT: {},
      LOCAL_AI_RUNTIME: raceRuntime,
      getAiModelCfg: () => ({ baseUrl: 'http://127.0.0.1:11434/v1', local: true }),
      isAiPluginActive: () => aiStillActive,
    });
    await new Promise((r) => setTimeout(r, 10));
    aiStillActive = false;
    releaseStartBody({});
    await bodyRaceP;
    assert.equal(rStartBodyRace.out.status, 503);
    assert.equal(spawnCount, 0);

    aiStillActive = true;
    const rStartProbeRace = mockRes();
    const probeRaceP = handleAiRoutes({ method: 'POST', url: '/api/ai/runtime/start', headers: {} }, rStartProbeRace, {
      url: '/api/ai/runtime/start',
      port: 39100,
      cors: {},
      originOk: () => true,
      tokenOk: () => false,
      readBody: async () => ({}),
      emitSystemPulse: () => {},
      AGENT: {},
      LOCAL_AI_RUNTIME: raceRuntime,
      getAiModelCfg: () => ({ baseUrl: 'http://127.0.0.1:11434/v1', local: true }),
      isAiPluginActive: () => aiStillActive,
    });
    await new Promise((r) => setTimeout(r, 15));
    aiStillActive = false;
    releaseProbe();
    await probeRaceP;
    assert.equal(rStartProbeRace.out.status, 503);
    assert.equal(spawnCount, 0);

    // 5) guard-agent-jobs: corrupt queue throws without overwrite; text job throws on sysSave failure, stays pending, and dedupes on retry
    const jobsDir = path.join(dir, 'jobs');
    mkdirSync(jobsDir, { recursive: true });
    const jobFile = path.join(jobsDir, 'jobs.json');
    writeFileSync(jobFile, '{corrupt', 'utf8');
    const sysState = { inbox: [], seen: {}, seq: 0 };
    let failSysSave = true;
    const jobs = createAgentJobQueue({
      dataDir: jobsDir,
      readJson: (p, def, strict) => {
        if (!strict) {
          try { return JSON.parse(readFileSync(p, 'utf8')); } catch { return def; }
        }
        return JSON.parse(readFileSync(p, 'utf8'));
      },
      writeFileAtomic: (p, data) => writeFileSync(p, data, 'utf8'),
      todayStr: () => '2026-12-29',
      dateOffset: () => '2026-12-30',
      getTaskCfg: () => ({}),
      getTaskDefault: () => ({}),
      readDailyPlan: () => ({}),
      writeDailyPlan: () => {},
      expireDailyRandomTask: () => {},
      normalizedTaskText: (s) => s,
      readTasks: () => ({ date: '2026-12-29', items: [] }),
      hasLegacyTaskPlan: () => false,
      dailyTaskForRole: () => null,
      dailyPlanStatus: () => 'idle',
      publishDailyTasks: () => ({ ok: true }),
      sysLoad: () => structuredClone(sysState),
      sysSave: (next) => {
        if (failSysSave) throw new Error('sys disk full');
        sysState.inbox = next.inbox;
        sysState.seen = next.seen;
        sysState.seq = next.seq;
      },
      pushMsg,
      log: () => {},
    });
    assert.throws(() => jobs.submitJob('text', { key: 'k1', prompt: 'hi' }));
    assert.equal(readFileSync(jobFile, 'utf8'), '{corrupt');
    rmSync(jobFile, { force: true });
    const jid = jobs.submitJob('text', { key: 'k1', prompt: 'hi' });
    assert.throws(() => jobs.answerJob(jid, { title: '提醒', body: '休息一下' }), /sys disk full/);
    assert.equal(jobs.pendingJobs().some((x) => x.id === jid), true, 'failed sysSave must keep job pending');
    failSysSave = false;
    const ansOk = jobs.answerJob(jid, { title: '提醒', body: '休息一下' });
    assert.equal(ansOk.ok, true);
    assert.equal(sysState.inbox.length, 1);

    // 6) routes-copilot pause ledger: invalid minutes -> 400, quota2 failure -> 500 no unlock/audit, unlock write failure -> rollback, dev_pause protected (409)
    const copDir = path.join(dir, 'copilot-pause');
    mkdirSync(copDir, { recursive: true });
    const unlockPath = path.join(copDir, 'unlock.json');
    const realQuota = createQuota2({ file: path.join(copDir, 'monthly.json') });
    const audits = [];
    const copBase = {
      cloudChat: null,
      cliAgents: null,
      isLoopback: true,
      port: 39100,
      cors: {},
      originOk: () => true,
      UNLOCK_PATH: unlockPath,
      QUOTA2: realQuota,
      quotaAudit: (...a) => audits.push(a),
      log: () => {},
    };
    for (const badPayload of [
      { kind: 'bad_kind', minutes: 5 },
      { kind: 'short_rest', minutes: 0 },
      { kind: 'short_rest', minutes: 15 },
      { kind: 'emergency', minutes: -5 },
      { kind: 'emergency', minutes: 'abc' },
      { kind: 'emergency', minutes: 7.5 },
    ]) {
      const rBad = mockRes();
      await handleCopilotRoutes({ method: 'POST', url: '/api/ledger/emergency', headers: {} }, rBad, {
        ...copBase,
        url: '/api/ledger/emergency',
        readBody: async () => badPayload,
      });
      assert.equal(rBad.out.status, 400);
    }

    // quota2.startPause failure -> 500, no unlock.json, no audit
    const failingStartQuota = {
      startPause: () => ({ ok: false, error: 'quota disk full' }),
      activePauses: () => [],
      summary: () => ({ paused: false }),
    };
    const failingQuota = {
      startPause: () => ({ ok: false, error: 'quota disk full' }),
      endPause: () => ({ ok: false, error: 'quota disk full', closed: 0 }),
      activePauses: () => [{ id: 'p1', scope: 'consume', reason: 'short_rest:test' }],
      summary: () => ({ paused: false }),
    };
    const rFailStart = mockRes();
    await handleCopilotRoutes({ method: 'POST', url: '/api/ledger/emergency', headers: {} }, rFailStart, {
      ...copBase,
      QUOTA2: failingStartQuota,
      url: '/api/ledger/emergency',
      readBody: async () => ({ kind: 'short_rest', minutes: 5 }),
    });
    assert.equal(rFailStart.out.status, 500);
    assert.equal(audits.length, 0);

    // unlock.json write failure (directory at unlockPath) -> 500 and rollback realQuota pause
    mkdirSync(unlockPath, { recursive: true });
    const rUnlockFail = mockRes();
    await handleCopilotRoutes({ method: 'POST', url: '/api/ledger/emergency', headers: {} }, rUnlockFail, {
      ...copBase,
      url: '/api/ledger/emergency',
      readBody: async () => ({ kind: 'short_rest', minutes: 5 }),
    });
    assert.equal(rUnlockFail.out.status, 500);
    assert.equal(realQuota.summary().paused, false, 'failed unlock write must roll back quota pause');
    assert.equal(audits.length, 0);
    rmSync(unlockPath, { recursive: true, force: true });

    // dev_pause cannot be closed by /api/ledger/pause/end (returns 409)
    realQuota.startPause({ durationMin: 0, scope: 'consume', reason: 'dev_pause' });
    assert.equal(realQuota.summary().paused, true);
    const rDevProtected = mockRes();
    await handleCopilotRoutes({ method: 'POST', url: '/api/ledger/pause/end', headers: {} }, rDevProtected, {
      ...copBase,
      url: '/api/ledger/pause/end',
      readBody: async () => ({}),
    });
    assert.equal(rDevProtected.out.status, 409);
    assert.equal(JSON.parse(rDevProtected.out.body).error, 'dev_pause_active');
    assert.equal(realQuota.summary().paused, true);

    // quota2.endPause failure -> 500, no audit
    const rFailEnd = mockRes();
    await handleCopilotRoutes({ method: 'POST', url: '/api/ledger/pause/end', headers: {} }, rFailEnd, {
      ...copBase,
      QUOTA2: failingQuota,
      url: '/api/ledger/pause/end',
      readBody: async () => ({}),
    });
    assert.equal(rFailEnd.out.status, 500);
    assert.equal(audits.length, 0);

    // 7) guard-legacy-system sysOpenBox throws and does not mutate taskMin when quota2.addEarned returns 0
    let stateWrites = 0;
    const legFail = createLegacySystem({
      sysLoad: () => ({ inbox: [], counters: {}, items: {} }),
      sysSave: () => {},
      getCfg: () => ({ system: {} }),
      cfgPath: path.join(dir, 'leg-fail.json'),
      onCfgSaved: () => {},
      getSys: () => ({ loot: [{ key: 'min12', w: 100, kind: 'minute', value: 12, name: '幸运时间' }] }),
      setSys: () => {},
      mergeSys: (x) => x,
      getCharge: () => ({}),
      getPage: () => ({}),
      quota2: { summary: () => ({}), addEarned: () => 0 },
      writeFileAtomic: () => {},
      todayStr: () => '2026-12-29',
      readState: () => ({}),
      writeState: () => { stateWrites += 1; },
      readStudy: () => ({}),
      readTasks: () => ({ items: [] }),
      exchangeRatioNow: () => ({ ratio: 2 }),
      penaltyRatioNow: () => ({ active: false }),
      quotaAudit: () => { throw new Error('must not audit on failed earn'); },
      isAiEnabled: () => false,
      log: () => {},
    });
    const sysBoxState = { counters: { boxesOpened: 0 }, items: {}, inbox: [], seen: {}, seq: 0 };
    const stBoxMock = { taskMin: 0 };
    assert.throws(() => legFail.sysOpenBox(sysBoxState, stBoxMock, 'test'), /入账失败/);
    assert.equal(stBoxMock.taskMin, 0);
    assert.equal(sysBoxState.counters.boxesOpened, 0);
    assert.equal(stateWrites, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Codex round-3 boundary counterexamples: provider/env key isolation, child-specific kill, copilot epoch guard, jobs seq/midnight dedupe, pause overlap/restore, box recovery & voice SR-only', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-codex-r3-'));
  const prevOpenAiEnv = process.env.OPENAI_API_KEY;
  try {
    // 1) Keeping explicit baseUrl while changing provider clears key AND disables env key fallback; testPageModel baseUrls patch also isolates key
    process.env.OPENAI_API_KEY = 'sk-env-must-not-leak';
    const peDir = path.join(dir, 'pe');
    mkdirSync(peDir, { recursive: true });
    const peCfgPath = path.join(peDir, 'config.json');
    let memPage = {
      enabled: true,
      t2: { provider: 'deepseek', baseUrl: 'https://proxy.example.com/v1', model: 'deepseek-chat', apiKey: 'sk-old-ds' },
    };
    writeFileSync(peCfgPath, JSON.stringify({ page: memPage }), 'utf8');
    const pe = createPageEngine({
      pageStatePath: path.join(peDir, 'pagestate.json'),
      cfgPath: peCfgPath,
      getPageCfg: () => memPage,
      setPageCfg: (next) => { memPage = next; },
      getChargeCfg: () => ({ default: 1 }),
      setChargeCfg: () => {},
      mergeCharge: (c) => c || {},
      setCfg: () => {},
      onCfgSaved: () => {},
      unprotectCfgSecrets: () => {},
      isAiEnabled: () => true,
      norm: (s) => String(s || '').toLowerCase(),
      readJson: (p) => JSON.parse(readFileSync(p, 'utf8')),
      writeFileAtomic: (p, data) => writeFileSync(p, data, 'utf8'),
      getValidTime: () => ({ summary: () => ({ validSec: 0 }) }),
      getGrowth: () => ({ autoForgeDistractionProtocol: () => null }),
      emitSystemPulse: () => {},
      log: () => {},
    });
    const resProv = pe.setPageModel({ provider: 'openai', baseUrl: 'https://proxy.example.com/v1', model: 'gpt-4o-mini' });
    assert.equal(resProv.ok, true);
    assert.equal(memPage.t2.apiKey, '');
    assert.equal(memPage.t2.disableEnvKey, true);
    assert.equal(resolveT2(memPage).apiKey, '', 'env key fallback must stay disabled after provider/endpoint change');

    // testPageModel with patched baseUrls must NOT leak saved key or env key
    memPage = {
      enabled: true,
      t2: { provider: 'openai', baseUrl: 'https://a.example.com/v1', model: 'gpt-4o-mini', apiKey: 'sk-saved-key' },
    };
    const testPatchRes = await pe.testPageModel({ baseUrls: ['https://attacker.example.com/v1'] });
    assert.equal(testPatchRes.ok, false);
    assert.match(String(testPatchRes.err || ''), /API Key|密钥/);

    // 2) localAiRuntime.start old request failing isActive on 2nd probe kills ONLY PID 1 and leaves newer PID 2 alive
    const rtDir = path.join(dir, 'rt-pid');
    mkdirSync(rtDir, { recursive: true });
    let nextPid = 1;
    const killedPids = [];
    const probeResolvers = [];
    const rt = createLocalAiRuntime({
      dataDir: rtDir,
      platform: 'linux',
      execFileSyncFn: () => '',
      spawnFn: () => {
        const pid = nextPid++;
        return {
          pid,
          exitCode: null,
          killed: false,
          kill() {
            this.killed = true;
            killedPids.push(pid);
          },
          on() {},
          unref() {},
        };
      },
      fetchFn: () => new Promise((resolve) => {
        probeResolvers.push(() => resolve({ ok: false, status: 503, text: async () => '' }));
      }),
    });
    rt.saveRuntimeConfig({ executable: 'ollama', args: ['serve'] });
    let active1 = true;
    const start1 = rt.start({ baseUrl: 'http://127.0.0.1:11434/v1', local: true }, null, { isActive: () => active1 });
    await new Promise((r) => setTimeout(r, 10));
    probeResolvers.shift()(); // resolve start1's 1st probe -> spawns PID 1, enters 2nd probe
    await new Promise((r) => setTimeout(r, 10));
    active1 = false; // disable epoch for start1 while its 2nd probe is still pending
    await rt.stop(null, { managedOnly: true }); // stop kills PID 1 once
    // Truly start PID 2 BEFORE start1's 2nd probe resolves!
    let active2 = true;
    const start2 = rt.start({ baseUrl: 'http://127.0.0.1:11434/v1', local: true }, null, { isActive: () => active2 });
    await new Promise((r) => setTimeout(r, 10));
    const start1SecondProbe = probeResolvers.shift();
    const start2FirstProbe = probeResolvers.shift();
    start2FirstProbe(); // spawns PID 2 while start1's 2nd probe is STILL pending!
    await new Promise((r) => setTimeout(r, 10));
    start1SecondProbe(); // start1 wakes up, sees active1=false -> must NOT kill PID 2 and must NOT double-kill PID 1!
    await assert.rejects(() => start1, (err) => err && err.code === 'PLUGIN_DISABLED');
    await new Promise((r) => setTimeout(r, 10));
    probeResolvers.shift()(); // resolve start2's 2nd probe -> succeeds
    const res2 = await start2;
    assert.equal(res2.ok, true);
    assert.equal(res2.pid, 2);
    assert.deepEqual(killedPids, [1], 'PID 1 killed exactly once and PID 2 never touched');

    // 3) routes-copilot /api/growth/feynman/ask skips dispatch if ai-engine disabled while awaiting readBody
    let dispatchCalls = 0;
    let copAiActive = true;
    let releaseAskBody;
    const rAsk = mockRes();
    const askP = handleCopilotRoutes({ method: 'POST', url: '/api/growth/feynman/ask', headers: {} }, rAsk, {
      cloudChat: null,
      cliAgents: null,
      isLoopback: true,
      aiDispatch: {
        isAvailable: () => true,
        dispatch: async () => { dispatchCalls += 1; return { text: 'ai question' }; },
      },
      isAiPluginActive: () => copAiActive,
      url: '/api/growth/feynman/ask',
      port: 39100,
      cors: {},
      originOk: () => true,
      readBody: () => new Promise((resolve) => { releaseAskBody = resolve; }),
      PAGE: {},
      cfg: {},
      resolveT2: () => ({ local: true, baseUrl: 'http://127.0.0.1:11434/v1', model: 'qwen' }),
      modelCfgOf: () => ({}),
      chatText: async () => { dispatchCalls += 1; return { text: 'ai question' }; },
      log: () => {},
    });
    await new Promise((r) => setTimeout(r, 10));
    copAiActive = false;
    releaseAskBody({ title: '测试任务', note: '测试笔记内容' });
    await askP;
    assert.equal(rAsk.out.status, 200);
    assert.equal(JSON.parse(rAsk.out.body).usedAi, false);
    assert.equal(dispatchCalls, 0);

    // 4) guard-agent-jobs: rejects bad seq, avoids duplicate j1, and dedupes text job across midnight retry
    const jDir = path.join(dir, 'jobs-r3');
    mkdirSync(jDir, { recursive: true });
    const jPath = path.join(jDir, 'jobs.json');
    let curDay = '2026-12-29';
    let failOnJobWriteCount = 0;
    let jobWriteCount = 0;
    const sysStore = { inbox: [], seen: {}, seq: 0 };
    const jobsR3 = createAgentJobQueue({
      dataDir: jDir,
      readJson: (p, def, strict) => {
        if (!strict) {
          try { return JSON.parse(readFileSync(p, 'utf8')); } catch { return def; }
        }
        return JSON.parse(readFileSync(p, 'utf8'));
      },
      writeFileAtomic: (p, data) => {
        if (p === jPath) {
          jobWriteCount += 1;
          if (failOnJobWriteCount > 0 && jobWriteCount === failOnJobWriteCount) {
            failOnJobWriteCount = 0;
            throw new Error('transient jobs write fail');
          }
        }
        writeFileSync(p, data, 'utf8');
      },
      todayStr: () => curDay,
      dateOffset: () => '2026-12-30',
      getTaskCfg: () => ({}),
      getTaskDefault: () => ({}),
      readDailyPlan: () => ({}),
      writeDailyPlan: () => {},
      expireDailyRandomTask: () => {},
      normalizedTaskText: (s) => s,
      readTasks: () => ({ date: curDay, items: [] }),
      hasLegacyTaskPlan: () => false,
      dailyTaskForRole: () => null,
      dailyPlanStatus: () => 'idle',
      publishDailyTasks: () => ({ ok: true }),
      sysLoad: () => structuredClone(sysStore),
      sysSave: (next) => {
        sysStore.inbox = next.inbox;
        sysStore.seen = next.seen;
        sysStore.seq = next.seq;
      },
      pushMsg,
      log: () => {},
    });
    writeFileSync(jPath, JSON.stringify({ seq: 'bad', items: [{ id: 'j1', kind: 'text', status: 'pending', expireAt: Date.now() + 60000 }] }), 'utf8');
    assert.throws(() => jobsR3.submitJob('text', { key: 'k2', prompt: 'p2' }), /seq/);
    writeFileSync(jPath, JSON.stringify({ seq: 0, items: [{ id: 'j1', kind: 'text', key: 'k1', status: 'pending', at: '2026-12-29T23:59:50.000Z', expireAt: Date.now() + 60000 }] }), 'utf8');
    const j2Id = jobsR3.submitJob('text', { key: 'k2', prompt: 'p2' });
    assert.equal(j2Id, 'j2', 'must respect max existing id and never collide on j1');
    // Simulate sysSave succeeding then final writeJobs failing right before midnight, then retrying next day
    failOnJobWriteCount = jobWriteCount + 2;
    assert.throws(() => jobsR3.answerJob('j1', { title: '跨午夜', body: '只发一次' }), /transient jobs write fail/);
    assert.equal(sysStore.inbox.length, 1);
    curDay = '2026-12-30';
    const retryRes = jobsR3.answerJob('j1', { title: '跨午夜', body: '只发一次' });
    assert.equal(retryRes.ok, true);
    assert.equal(sysStore.inbox.length, 1, 'retry after midnight must deduplicate by task creation date');

    // 5) Pause ledger: reject single-element arrays, reject overlapping pause (409), restore pause on unlock clear fail, and restore dev_pause on cfg write fail
    const pDir = path.join(dir, 'pause-r3');
    mkdirSync(pDir, { recursive: true });
    const uPath = path.join(pDir, 'unlock.json');
    const qR3 = createQuota2({ file: path.join(pDir, 'monthly.json') });
    const pBase = {
      cloudChat: null,
      cliAgents: null,
      isLoopback: true,
      port: 39100,
      cors: {},
      originOk: () => true,
      UNLOCK_PATH: uPath,
      QUOTA2: qR3,
      quotaAudit: () => {},
      log: () => {},
    };
    const rArrKind = mockRes();
    await handleCopilotRoutes({ method: 'POST', url: '/api/ledger/emergency', headers: {} }, rArrKind, {
      ...pBase,
      url: '/api/ledger/emergency',
      readBody: async () => ({ kind: ['short_rest'], minutes: 5 }),
    });
    assert.equal(rArrKind.out.status, 400);
    const rArrMin = mockRes();
    await handleCopilotRoutes({ method: 'POST', url: '/api/ledger/emergency', headers: {} }, rArrMin, {
      ...pBase,
      url: '/api/ledger/emergency',
      readBody: async () => ({ kind: 'short_rest', minutes: [5] }),
    });
    assert.equal(rArrMin.out.status, 400);

    const rFirst = mockRes();
    await handleCopilotRoutes({ method: 'POST', url: '/api/ledger/emergency', headers: {} }, rFirst, {
      ...pBase,
      url: '/api/ledger/emergency',
      readBody: async () => ({ kind: 'short_rest', minutes: 5 }),
    });
    assert.equal(rFirst.out.status, 200);
    const rOverlap = mockRes();
    await handleCopilotRoutes({ method: 'POST', url: '/api/ledger/emergency', headers: {} }, rOverlap, {
      ...pBase,
      url: '/api/ledger/emergency',
      readBody: async () => ({ kind: 'short_rest', minutes: 5 }),
    });
    assert.equal(rOverlap.out.status, 409);
    assert.equal(JSON.parse(rOverlap.out.body).error, 'pause_already_active');

    // Blocking unlock.json during /api/ledger/pause/end restores the closed pause
    rmSync(uPath, { force: true });
    mkdirSync(uPath, { recursive: true });
    const rEndUnlockFail = mockRes();
    await handleCopilotRoutes({ method: 'POST', url: '/api/ledger/pause/end', headers: {} }, rEndUnlockFail, {
      ...pBase,
      url: '/api/ledger/pause/end',
      readBody: async () => ({}),
    });
    assert.equal(rEndUnlockFail.out.status, 500);
    assert.equal(qR3.summary().paused, true, 'failed unlock clear must restore closed pause');
    rmSync(uPath, { recursive: true, force: true });
    qR3.endPause({ scope: 'consume' });

    // dev-auth setDeveloperPause(false) restores dev_pause if config write fails
    const devCfgPath = path.join(pDir, 'dev-cfg.json');
    const devCfg = { passwordHash: hashPasswordSalted('pass1234'), developer: { quotaPaused: false } };
    writeFileSync(devCfgPath, JSON.stringify(devCfg), 'utf8');
    let failDevWrite = false;
    const devAuth = createDevAuth({
      getCfg: () => devCfg,
      cfgPath: devCfgPath,
      dataDir: pDir,
      taskPlanPath: path.join(pDir, 'task-plan.json'),
      quota2: qR3,
      writeFileAtomic: (p, data) => {
        if (failDevWrite) throw new Error('cfg disk full');
        writeFileSync(p, data, 'utf8');
      },
      onCfgSaved: () => {},
      readState: () => ({ usedSec: 0 }),
      writeState: () => {},
      writeTasks: () => {},
      resetSys: () => {},
      todayStr: () => '2026-12-29',
      quotaAudit: () => {},
      log: () => {},
    });
    assert.equal(devAuth.unlockDeveloper({ password: 'pass1234' }).ok, true);
    const rDevPauseOn = mockRes();
    await devAuth.handleDevRoutes({ method: 'POST', url: '/api/dev/quota/pause' }, rDevPauseOn, {
      url: '/api/dev/quota/pause',
      port: 39100,
      cors: {},
      originOk: () => true,
      readBody: async () => ({ paused: true }),
    });
    assert.equal(rDevPauseOn.out.status, 200);
    assert.equal(qR3.summary().paused, true);
    failDevWrite = true;
    await assert.rejects(() => devAuth.handleDevRoutes({ method: 'POST', url: '/api/dev/quota/pause' }, mockRes(), {
      url: '/api/dev/quota/pause',
      port: 39100,
      cors: {},
      originOk: () => true,
      readBody: async () => ({ paused: false }),
    }), /cfg disk full/);
    assert.equal(qR3.summary().paused, true, 'dev_pause must be restored if config write fails on unpause');
    assert.equal(devCfg.developer.quotaPaused, true);

    // 6) guard-legacy-system sysOpenBox recovers across writeState failure & final sysSave failure without double-crediting
    const boxDir = path.join(dir, 'box-r3');
    mkdirSync(boxDir, { recursive: true });
    const qBox = createQuota2({ file: path.join(boxDir, 'monthly.json') });
    const beforeMin = qBox.summary().remainMin;
    let persistedSys = { counters: { boxesOpened: 0 }, items: {}, inbox: [], seen: {}, seq: 0 };
    let persistedSt = { taskMin: 0 };
    let failWriteStateOnce = true;
    let failFinalSysSaveOnce = true;
    let sysSaveCalls = 0;
    const legRec = createLegacySystem({
      sysLoad: () => structuredClone(persistedSys),
      sysSave: (next) => {
        sysSaveCalls += 1;
        if (failFinalSysSaveOnce && !next.pendingBox) {
          failFinalSysSaveOnce = false;
          throw new Error('final sysSave failed');
        }
        persistedSys = structuredClone(next);
      },
      getCfg: () => ({ system: {} }),
      cfgPath: path.join(boxDir, 'cfg.json'),
      onCfgSaved: () => {},
      getSys: () => ({ loot: [{ key: 'min12', w: 100, kind: 'minute', value: 12, name: '幸运时间' }] }),
      setSys: () => {},
      mergeSys: (x) => x,
      getCharge: () => ({}),
      getPage: () => ({}),
      quota2: qBox,
      writeFileAtomic: () => {},
      todayStr: () => '2026-12-29',
      readState: () => structuredClone(persistedSt),
      writeState: (next) => {
        if (failWriteStateOnce) {
          failWriteStateOnce = false;
          throw new Error('state write failed');
        }
        persistedSt = structuredClone(next);
      },
      readStudy: () => ({}),
      readTasks: () => ({ items: [] }),
      exchangeRatioNow: () => ({ ratio: 2 }),
      penaltyRatioNow: () => ({ active: false }),
      quotaAudit: () => {},
      isAiEnabled: () => false,
      log: () => {},
    });
    // Attempt 1: quota2 succeeds, writeState fails
    assert.throws(() => legRec.sysOpenBox(structuredClone(persistedSys), structuredClone(persistedSt), 't'), /state write failed/);
    assert.equal(qBox.summary().remainMin, beforeMin + 12);
    assert.equal(persistedSt.taskMin, 0);
    // Attempt 2: skips duplicate quota2 credit, writeState succeeds, final sysSave fails
    assert.throws(() => legRec.sysOpenBox(structuredClone(persistedSys), structuredClone(persistedSt), 't'), /final sysSave failed/);
    assert.equal(qBox.summary().remainMin, beforeMin + 12);
    assert.equal(persistedSt.taskMin, 12);
    // Attempt 3: skips duplicate quota2 & state update, completes cleanly
    const finalBox = legRec.sysOpenBox(structuredClone(persistedSys), structuredClone(persistedSt), 't');
    assert.equal(finalBox.kind, 'minute');
    assert.equal(finalBox.value, 12);
    assert.equal(qBox.summary().remainMin, beforeMin + 12);
    assert.equal(persistedSt.taskMin, 12);
    assert.equal(persistedSys.counters.boxesOpened, 1);
    assert.equal(persistedSys.inbox.length, 1);
    assert.equal(persistedSys.pendingBox, undefined);
    assert.ok(sysSaveCalls >= 3);

    // 7) aurora-voice.mjs when only SpeechRecognition exists starts SR cleanly after panel confirm (no busy deadlock)
    const voiceSrc = readFileSync(path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), 'ui-modules', 'aurora-voice.mjs'), 'utf8');
    let srStarts = 0;
    let confirmAction = null;
    const micBtn = { hidden: true, title: '', attrs: {}, setAttribute(k, v) { this.attrs[k] = v; }, onclick: null };
    const inputEl = { value: '', placeholder: '说点什么', readOnly: false, scrollLeft: 0, scrollWidth: 0 };
    const auroraEl = { dataset: {}, style: { removeProperty() {}, setProperty() {} } };
    class FakeSR {
      start() { srStarts += 1; }
      stop() {}
      abort() {}
    }
    const sandbox = {
      window: {
        SpeechRecognition: FakeSR,
        addEventListener() {},
        __sgCore: {
          api: async () => ({ ok: true }),
          fmtClock: () => '0:00',
          showToast: () => {},
          panel: (_title, _lines, actions) => { confirmAction = Object.values(actions)[0]; },
          orbError: () => {},
          updateSend: () => {},
          deskEl: (n) => (n === 'Mic' ? micBtn : inputEl),
        },
      },
      navigator: {},
      document: {
        readyState: 'complete',
        getElementById: (id) => (id === 'aurora' ? auroraEl : null),
      },
      setInterval: () => 1,
      clearInterval: () => {},
      console,
    };
    vm.runInNewContext(voiceSrc, sandbox);
    assert.equal(micBtn.hidden, false);
    micBtn.onclick();
    assert.equal(typeof confirmAction, 'function');
    confirmAction();
    assert.equal(srStarts, 1, 'SR-only mode must start SpeechRecognition once without deadlocking on busy=true');
    assert.equal(auroraEl.dataset.voice, 'listening');
  } finally {
    if (prevOpenAiEnv === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = prevOpenAiEnv;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Codex round-4 cross-module regressions: brain explicit key override, hybrid mid-flight cloud fallback block, 100-cycle dev_pause survival, reroll/readState recovery & MAX_SAFE_INTEGER seq', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-codex-r4-'));
  const prevOpenAiEnv = process.env.OPENAI_API_KEY;
  try {
    // 1) Explicit brain.apiKey overrides inherited disableEnvKey from page.t2; empty key still blocks env fallback
    process.env.OPENAI_API_KEY = 'sk-env-forbidden';
    const pageCfgWithDisable = {
      t2: { provider: 'openai', baseUrl: 'https://a.example.com/v1', model: 'gpt-4o-mini', apiKey: '', disableEnvKey: true },
    };
    const resolvedWithBrainKey = resolveT2(modelCfgOf(pageCfgWithDisable, { apiKey: 'sk-brain-explicit' }));
    assert.equal(resolvedWithBrainKey.hasKey, true);
    assert.equal(resolvedWithBrainKey.apiKey, 'sk-brain-explicit');
    const resolvedWithoutKey = resolveT2(modelCfgOf(pageCfgWithDisable, {}));
    assert.equal(resolvedWithoutKey.hasKey, false);
    assert.equal(resolvedWithoutKey.apiKey, '');

    // 2) Hybrid mode local inference waits -> plugin disabled mid-flight -> local returns empty -> cloud infer MUST NOT run
    let cloudInferCalls = 0;
    let releaseLocalChat;
    let aiEnabledNow = true;
    const realDispatch = createAiDispatcher({
      getLocalCfg: () => ({ local: true, baseUrl: 'http://127.0.0.1:11434/v1', model: 'qwen2.5' }),
      cloudChat: {
        status: () => ({ enabled: true, mode: 'hybrid', scopes: ['modules'], model: 'gpt-4o', apiKey: 'sk-x' }),
        withinBudget: () => true,
        infer: async () => {
          cloudInferCalls += 1;
          return 'cloud-should-not-run';
        },
      },
      chatLocal: () => new Promise((resolve) => { releaseLocalChat = resolve; }),
      postLocal: async () => '',
      isAiEnabled: () => aiEnabledNow,
    });
    const rHybridAsk = mockRes();
    const hybridAskP = handleCopilotRoutes({ method: 'POST', url: '/api/growth/feynman/ask', headers: {} }, rHybridAsk, {
      cloudChat: null,
      cliAgents: null,
      isLoopback: true,
      aiDispatch: realDispatch,
      isAiPluginActive: () => aiEnabledNow,
      url: '/api/growth/feynman/ask',
      port: 39100,
      cors: {},
      originOk: () => true,
      readBody: async () => ({ title: '混合推理测试', note: '验证禁用后零云端回退' }),
      PAGE: {},
      cfg: {},
      resolveT2: () => ({ local: true, baseUrl: 'http://127.0.0.1:11434/v1', model: 'qwen2.5' }),
      modelCfgOf: () => ({}),
      chatText: null,
      log: () => {},
    });
    await new Promise((r) => setTimeout(r, 15));
    aiEnabledNow = false;
    releaseLocalChat({ text: '' });
    await hybridAskP;
    assert.equal(rHybridAsk.out.status, 200);
    assert.equal(JSON.parse(rHybridAsk.out.body).usedAi, false);
    assert.equal(cloudInferCalls, 0, 'hybrid fallback must NOT call cloud infer after plugin disable');

    // 3) guard-agent-jobs rejects MAX_SAFE_INTEGER seq before increment
    const jDir = path.join(dir, 'jobs-max');
    mkdirSync(jDir, { recursive: true });
    writeFileSync(path.join(jDir, 'jobs.json'), JSON.stringify({ seq: Number.MAX_SAFE_INTEGER, items: [] }), 'utf8');
    const jobsMax = createAgentJobQueue({
      dataDir: jDir,
      readJson: (p) => JSON.parse(readFileSync(p, 'utf8')),
      writeFileAtomic: (p, data) => writeFileSync(p, data, 'utf8'),
      todayStr: () => '2026-12-29',
      dateOffset: () => '2026-12-30',
      getTaskCfg: () => ({}),
      getTaskDefault: () => ({}),
      readDailyPlan: () => ({}),
      writeDailyPlan: () => {},
      expireDailyRandomTask: () => {},
      normalizedTaskText: (s) => s,
      readTasks: () => ({ date: '2026-12-29', items: [] }),
      hasLegacyTaskPlan: () => false,
      dailyTaskForRole: () => null,
      dailyPlanStatus: () => 'idle',
      publishDailyTasks: () => ({ ok: true }),
      sysLoad: () => ({ inbox: [], seen: {}, seq: 0 }),
      sysSave: () => {},
      pushMsg,
      log: () => {},
    });
    assert.throws(() => jobsMax.submitJob('text', { key: 'overflow', prompt: 'p' }), RangeError);

    // 4) quota2: dev_pause survives 100 short-rest cycles; shared ledger rejects overlapping non-dev pause; copilot start_rest checks ok
    const qDir = path.join(dir, 'quota-100');
    mkdirSync(qDir, { recursive: true });
    const q100 = createQuota2({ file: path.join(qDir, 'monthly.json') });
    assert.equal(q100.startPause({ durationMin: 0, scope: 'consume', reason: 'dev_pause' }).ok, true);
    for (let i = 0; i < 100; i++) {
      const s = q100.startPause({ durationMin: 5, scope: 'consume', reason: `short_rest:cycle-${i}` });
      assert.equal(s.ok, true);
      const e = q100.endPause({ id: s.pause.id, scope: 'consume', excludeReason: 'dev_pause' });
      assert.equal(e.ok, true);
    }
    assert.equal(q100.activePauses().some((p) => p.reason === 'dev_pause'), true, 'dev_pause must survive 100 closed short rests');
    assert.equal(q100.startPause({ durationMin: 5, scope: 'consume', reason: 'manual_pause' }).ok, true);
    const dupPause = q100.startPause({ durationMin: 5, scope: 'consume', reason: 'copilot_rest:overlap' });
    assert.equal(dupPause.ok, false);
    assert.equal(dupPause.error, 'pause_already_active');
    const copAudits = [];
    const copOverlap = prepareOrExecuteAction(
      { type: 'start_rest', args: { minutes: 10, reason: '重叠测试' } },
      {
        QUOTA2: q100,
        GROWTH: {},
        quotaAudit: (...a) => copAudits.push(a),
        emitSystemPulse: () => {},
        confirmed: true,
      },
    );
    assert.equal(copOverlap.ok, false);
    assert.equal(copAudits.length, 0);

    // 5) Real disk state round-trip (preserving appliedBoxEvents) + reroll ticket preserved on writeState/sysSave failures
    const boxDir = path.join(dir, 'box-real');
    mkdirSync(boxDir, { recursive: true });
    const qBox = createQuota2({ file: path.join(boxDir, 'monthly.json') });
    const beforeMin = qBox.summary().remainMin;
    const stateFile = path.join(boxDir, 'state.json');
    const sysFile = path.join(boxDir, 'system.json');
    writeFileSync(stateFile, JSON.stringify({ date: '2026-12-29', taskMin: 0 }), 'utf8');
    writeFileSync(sysFile, JSON.stringify({
      exp: 0,
      level: 1,
      achieved: {},
      counters: { boxesOpened: 0 },
      items: { reroll: 1 },
      inbox: [],
      seen: {},
      seq: 0,
    }), 'utf8');
    const readRealState = () => {
      const s = JSON.parse(readFileSync(stateFile, 'utf8'));
      return {
        date: s.date,
        taskMin: Number(s.taskMin) || 0,
        appliedBoxEvents: Array.isArray(s.appliedBoxEvents) ? s.appliedBoxEvents.filter((x) => typeof x === 'string').slice(-20) : [],
      };
    };
    let failStateOnce = true;
    let failFinalSysOnce = true;
    const legReal = createLegacySystem({
      sysLoad: () => JSON.parse(readFileSync(sysFile, 'utf8')),
      sysSave: (next) => {
        if (failFinalSysOnce && !next.pendingBox) {
          failFinalSysOnce = false;
          throw new Error('sysSave boom');
        }
        writeFileSync(sysFile, JSON.stringify(next, null, 2), 'utf8');
      },
      getCfg: () => ({ system: {} }),
      cfgPath: path.join(boxDir, 'cfg.json'),
      onCfgSaved: () => {},
      getSys: () => ({ loot: [{ key: 'min12', w: 100, kind: 'minute', value: 12, name: '幸运时间' }] }),
      setSys: () => {},
      mergeSys: (x) => x,
      getCharge: () => ({}),
      getPage: () => ({}),
      quota2: qBox,
      writeFileAtomic: () => {},
      todayStr: () => '2026-12-29',
      readState: readRealState,
      writeState: (next) => {
        if (failStateOnce) {
          failStateOnce = false;
          throw new Error('state boom');
        }
        writeFileSync(stateFile, JSON.stringify(next, null, 2), 'utf8');
      },
      readStudy: () => ({}),
      readTasks: () => ({ items: [] }),
      exchangeRatioNow: () => ({ ratio: 2 }),
      penaltyRatioNow: () => ({ active: false }),
      quotaAudit: () => {},
      isAiEnabled: () => false,
      log: () => {},
    });
    // Attempt 1: quota2 credited, writeState fails -> reroll ticket is STILL 1 on disk!
    assert.throws(() => legReal.useSystemItem('reroll'), /state boom/);
    assert.equal(JSON.parse(readFileSync(sysFile, 'utf8')).items.reroll, 1);
    assert.equal(qBox.summary().remainMin, beforeMin + 12);
    // Attempt 2: writeState persists taskMin=12 + appliedBoxEvents, final sysSave fails -> reroll STILL 1
    assert.throws(() => legReal.useSystemItem('reroll'), /sysSave boom/);
    assert.equal(JSON.parse(readFileSync(sysFile, 'utf8')).items.reroll, 1);
    assert.equal(readRealState().taskMin, 12);
    // Attempt 3: succeeds without doubling taskMin (stays 12, NOT 24) and consumes reroll ticket once
    const used = legReal.useSystemItem('reroll');
    assert.equal(used.ok, true);
    assert.equal(readRealState().taskMin, 12, 'taskMin must stay 12 across real state round-trip retry');
    assert.equal(qBox.summary().remainMin, beforeMin + 12);
    const finalSys = JSON.parse(readFileSync(sysFile, 'utf8'));
    assert.equal(finalSys.items.reroll, 0);
    assert.equal(finalSys.counters.boxesOpened, 1);
    assert.equal(finalSys.pendingBox, undefined);
  } finally {
    if (prevOpenAiEnv === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = prevOpenAiEnv;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Codex round-5 cross-module regressions: brain baseUrls isolation, CLI fallback disable abort, dev_pause idempotency/reload trim & Dec31->Jan1 box recovery', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-codex-r5-'));
  try {
    // 1) brain.mjs clears inherited page.t2.baseUrls when brain overrides baseUrl with a new apiKey
    const pageCfg = {
      t2: {
        provider: 'openai',
        baseUrl: 'https://old.example.com/v1',
        baseUrls: ['https://old-candidate.example.com/v1'],
        model: 'gpt-4o-mini',
        apiKey: 'sk-old-page',
      },
    };
    const brainResolved = resolveT2(modelCfgOf(pageCfg, {
      baseUrl: 'https://new-brain.example.com/v1',
      apiKey: 'sk-new-brain',
    }));
    assert.deepEqual(brainResolved.bases, ['https://new-brain.example.com/v1']);
    assert.equal(brainResolved.apiKey, 'sk-new-brain');

    // Switching provider from openai -> deepseek with new key must clear old baseUrl and use deepseek preset
    const switchedProvider = resolveT2(modelCfgOf(pageCfg, {
      provider: 'deepseek',
      apiKey: 'sk-new-deepseek',
    }));
    assert.equal(switchedProvider.provider, 'deepseek');
    assert.deepEqual(switchedProvider.bases, ['https://api.deepseek.com/v1']);
    assert.equal(switchedProvider.apiKey, 'sk-new-deepseek');

    // Legacy kind='openai' must not override preset protocol when switching to anthropic or gemini
    const legacyKindCfg = {
      t2: { kind: 'openai', provider: 'openai', baseUrl: 'https://api.openai.com/v1', apiKey: 'sk-old' },
    };
    const switchedAnthropic = resolveT2(modelCfgOf(legacyKindCfg, { provider: 'anthropic', apiKey: 'sk-ant' }));
    assert.equal(switchedAnthropic.provider, 'anthropic');
    assert.equal(switchedAnthropic.protocol, 'anthropic');
    assert.equal(switchedAnthropic.apiKey, 'sk-ant');
    const switchedGemini = resolveT2(modelCfgOf(legacyKindCfg, { provider: 'gemini', apiKey: 'sk-gem' }));
    assert.equal(switchedGemini.provider, 'gemini');
    assert.equal(switchedGemini.protocol, 'gemini');
    assert.equal(resolveT2({ t2: { kind: 'openai', provider: 'anthropic', apiKey: 'sk-ant' } }).protocol, 'anthropic');

    // Changing only path case (/v1 -> /V1) must still clear inherited baseUrls
    const casePathChanged = resolveT2(modelCfgOf(pageCfg, {
      baseUrl: 'https://old.example.com/V1',
      apiKey: 'sk-case-path',
    }));
    assert.deepEqual(casePathChanged.bases, ['https://old.example.com/V1']);
    assert.equal(casePathChanged.apiKey, 'sk-case-path');

    // 2) local-cli-agents stops fallback to 2nd CLI when plugin disabled while 1st CLI is pending
    const cliFile = path.join(dir, 'cli-agents.json');
    const cliCalls = [];
    let rejectFirstCli;
    let cliAiActive = true;
    const cliAgents = createLocalCliAgents({
      file: cliFile,
      write: (p, data) => writeFileSync(p, data, 'utf8'),
      detectImpl: () => [
        { id: 'codex', name: 'Codex', installed: true, executable: '/bin/codex', version: '1.0' },
        { id: 'claude', name: 'Claude', installed: true, executable: '/bin/claude', version: '1.0' },
      ],
      runImpl: (entry) => {
        cliCalls.push(entry.id);
        if (entry.id === 'codex') {
          return new Promise((_resolve, reject) => { rejectFirstCli = reject; });
        }
        return Promise.resolve('second cli should not run');
      },
    });
    const st0 = cliAgents.status({ refresh: true });
    await cliAgents.run({
      action: 'save',
      revision: st0.revision,
      enabled: true,
      enabledAgents: ['codex', 'claude'],
      activeAgent: 'codex',
      fallbackOrder: true,
      routeMode: 'agent',
      scopes: ['modules'],
      toolPolicy: 'none',
    });
    const stReady = cliAgents.status();
    const inferP = cliAgents.infer(stReady, [{ role: 'user', content: 'hello' }], { isActive: () => cliAiActive });
    await new Promise((r) => setTimeout(r, 15));
    cliAiActive = false;
    rejectFirstCli(new Error('first cli failed'));
    await assert.rejects(() => inferP, (err) => err && err.code === 'PLUGIN_DISABLED');
    assert.deepEqual(cliCalls, ['codex'], 'must NOT start second CLI after plugin disable');

    // 3) quota2: idempotent dev_pause + reload preserves open manual pause + keepClosed===0 drops closed history
    const qFile = path.join(dir, 'monthly-reload.json');
    const q1 = createQuota2({ file: qFile, cfg: { quota2: { monthlyMinutes: 100 } } });
    assert.equal(q1.startPause({ durationMin: 30, scope: 'consume', reason: 'manual_pause' }).ok, true);
    for (let i = 0; i < 100; i++) {
      const r = q1.startPause({ durationMin: 0, scope: 'consume', reason: 'dev_pause' });
      assert.equal(r.ok, true);
      if (i > 0) assert.equal(r.alreadyActive, true);
    }
    const q1Reload = createQuota2({ file: qFile, cfg: { quota2: { monthlyMinutes: 100 } } });
    const openReasons = q1Reload.activePauses().map((x) => x.reason);
    assert.equal(openReasons.includes('manual_pause'), true, 'manual pause must survive 100 dev_pause calls + reload');
    assert.equal(openReasons.filter((r) => r === 'dev_pause').length, 1, 'dev_pause must be idempotent');

    // Verify keepClosed === 0 does not accidentally retain all closed history via slice(-0)
    const bigFile = path.join(dir, 'monthly-big.json');
    const nowIso = new Date().toISOString();
    const pastIso = new Date(Date.now() - 60_000).toISOString();
    const manyClosed = Array.from({ length: 20 }, (_, i) => ({
      id: `closed_${i}`, startAt: pastIso, endAt: pastIso, scope: 'consume', reason: 'old', epoch: 1,
    }));
    const manyOpen = Array.from({ length: 105 }, (_, i) => ({
      id: `open_${i}`, startAt: nowIso, endAt: null, scope: 'consume', reason: `open_${i}`, epoch: 1,
    }));
    writeFileSync(bigFile, JSON.stringify({
      version: 3, monthKey: nowIso.slice(0, 7), epoch: 1, baseSec: 6000,
      pauseIntervals: [...manyClosed, ...manyOpen],
    }), 'utf8');
    const qBig = createQuota2({ file: bigFile, cfg: { quota2: { monthlyMinutes: 100 } } });
    assert.equal(qBig.state().pauseIntervals.length, 105, 'when open >= 100, keepClosed===0 must drop closed history instead of slice(-0)');

    // 4) Cross-month (Dec 31 -> Jan 1) pendingBox recovery must NOT double-credit Jan quota or inflate Jan 1 taskMin
    const ymDir = path.join(dir, 'box-year-roll');
    mkdirSync(ymDir, { recursive: true });
    let fakeNow = new Date(2026, 11, 31, 23, 59, 50);
    const todayFake = () => `${fakeNow.getFullYear()}-${String(fakeNow.getMonth() + 1).padStart(2, '0')}-${String(fakeNow.getDate()).padStart(2, '0')}`;
    const qYm = createQuota2({
      file: path.join(ymDir, 'monthly.json'),
      cfg: { quota2: { monthlyMinutes: 100, carryOver: false } },
      nowFn: () => fakeNow,
    });
    const stYmPath = path.join(ymDir, 'state.json');
    const sysYmPath = path.join(ymDir, 'system.json');
    writeFileSync(stYmPath, JSON.stringify({ date: '2026-12-31', taskMin: 0, appliedBoxEvents: [] }), 'utf8');
    writeFileSync(sysYmPath, JSON.stringify({
      exp: 0, level: 1, achieved: {}, counters: { boxesOpened: 0 }, items: {}, inbox: [], seen: {}, seq: 0,
    }), 'utf8');
    let failSysFinalOnce = true;
    const legYm = createLegacySystem({
      sysLoad: () => JSON.parse(readFileSync(sysYmPath, 'utf8')),
      sysSave: (next) => {
        if (failSysFinalOnce && !next.pendingBox) {
          failSysFinalOnce = false;
          throw new Error('dec31 final sysSave boom');
        }
        writeFileSync(sysYmPath, JSON.stringify(next, null, 2), 'utf8');
      },
      getCfg: () => ({ system: {} }),
      cfgPath: path.join(ymDir, 'cfg.json'),
      onCfgSaved: () => {},
      getSys: () => ({ loot: [{ key: 'min12', w: 100, kind: 'minute', value: 12, name: '跨年宝箱' }] }),
      setSys: () => {},
      mergeSys: (x) => x,
      getCharge: () => ({}),
      getPage: () => ({}),
      quota2: qYm,
      writeFileAtomic: () => {},
      todayStr: todayFake,
      readState: () => JSON.parse(readFileSync(stYmPath, 'utf8')),
      writeState: (next) => writeFileSync(stYmPath, JSON.stringify(next, null, 2), 'utf8'),
      readStudy: () => ({}),
      readTasks: () => ({ items: [] }),
      exchangeRatioNow: () => ({ ratio: 2 }),
      penaltyRatioNow: () => ({ active: false }),
      quotaAudit: () => {},
      isAiEnabled: () => false,
      log: () => {},
    });

    // Dec 31: boxStep=3 credits Dec pool (100 -> 112), writes Dec 31 taskMin=12, fails at final sysSave
    assert.throws(() => legYm.sysOpenBox(JSON.parse(readFileSync(sysYmPath, 'utf8')), JSON.parse(readFileSync(stYmPath, 'utf8')), 'dec31', { boxStep: 3 }), /dec31 final sysSave boom/);
    assert.equal(qYm.summary().remainMin, 112);
    assert.equal(JSON.parse(readFileSync(stYmPath, 'utf8')).taskMin, 12);

    // Advance across Dec 31 -> Jan 1 (month rollover + day rollover, today done=0)
    fakeNow = new Date(2027, 0, 1, 0, 0, 10);
    writeFileSync(stYmPath, JSON.stringify({ date: '2027-01-01', taskMin: 0, appliedBoxEvents: [] }), 'utf8');
    assert.equal(qYm.summary().monthKey, '2027-01');
    assert.equal(qYm.summary().remainMin, 100);

    // Recover yesterday's pendingBox (boxStep=3) on Jan 1 from a legacy save WITHOUT lastBoxDate and with yesterday's lastBoxDone=3!
    const sysBeforeJan1 = JSON.parse(readFileSync(sysYmPath, 'utf8'));
    delete sysBeforeJan1.lastBoxDate;
    sysBeforeJan1.lastBoxDone = 3;
    const recBox = legYm.sysOpenBox(sysBeforeJan1, JSON.parse(readFileSync(stYmPath, 'utf8')), 'jan1');
    assert.equal(recBox.kind, 'minute');
    assert.equal(qYm.summary().remainMin, 100, 'Jan 1 recovery must NOT double-credit Dec 31 box into Jan pool');
    assert.equal(JSON.parse(readFileSync(stYmPath, 'utf8')).taskMin, 0, 'Jan 1 recovery must NOT inflate Jan 1 daily taskMin');
    const sysAfter = JSON.parse(readFileSync(sysYmPath, 'utf8'));
    assert.equal(sysAfter.counters.boxesOpened, 1);
    assert.equal(sysAfter.lastBoxDone, 0, 'legacy save without lastBoxDate recovering yesterday boxStep=3 must reset today lastBoxDone to 0');
    assert.equal(sysAfter.lastBoxDate, '2027-01-01');
    assert.equal(sysAfter.pendingBox, undefined);

    // Later on Jan 1, completing 3 tasks (done=3) still satisfies done - lastBoxDone >= 3 and earns Jan 1's first box!
    const every = 3;
    const doneToday = 3;
    assert.equal(doneToday - sysAfter.lastBoxDone >= every, true);
    const jan1Box = legYm.sysOpenBox(JSON.parse(readFileSync(sysYmPath, 'utf8')), JSON.parse(readFileSync(stYmPath, 'utf8')), 'jan1-3tasks', { boxStep: every });
    assert.equal(jan1Box.kind, 'minute');
    assert.equal(qYm.summary().remainMin, 112);
    assert.equal(JSON.parse(readFileSync(sysYmPath, 'utf8')).lastBoxDone, 3);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
