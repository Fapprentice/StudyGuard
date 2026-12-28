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
import { BACKUP_WHITELIST } from './backup-diagnostics.mjs';
import { handleSystemRoutes, buildModuleHealthList } from './routes-system.mjs';
import { handleGrowthRoutes } from './routes-growth.mjs';
import { handleCopilotRoutes } from './routes-copilot.mjs';
import { gradeFeynmanOffline } from './causal-insights.mjs';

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
      stop: async (mcfg) => {
        stopCalledWith = mcfg;
        return runtime.stop(mcfg);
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
      summary: () => ({ remainMin: 60, totalSec: 6000, usedSec: 2400, usedPcSec: 2400, usedMobileSec: 0, remainSec: 3600, paused: false }),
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
