import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { handleIntegrationRoutes } from './routes-integration.mjs';
import { createHealthMonitor } from './health-monitor.mjs';
import { createGrowthEngine } from './growth.mjs';
import { createQuota2 } from './quota2.mjs';
import { createObsidianBridge } from './obsidian-bridge.mjs';

function mockRes() {
  return {
    status: 0,
    headers: {},
    body: '',
    writeHead(s, h) { this.status = s; this.headers = h || {}; },
    end(b) { this.body = String(b || ''); },
    json() { return JSON.parse(this.body || '{}'); },
  };
}

test('Obsidian open route reports launcher errors and confirms successful spawn', async () => {
  const open = async ({ body, uri = null, launchError = null }) => {
    const child = new EventEmitter();
    let unreferenced = false;
    child.unref = () => { unreferenced = true; };
    const res = mockRes();
    const handled = handleIntegrationRoutes({ method: 'POST', headers: {} }, res, {
      url: '/api/obsidian/open',
      port: 39100,
      cors: {},
      originOk: () => true,
      readBody: async () => body,
      OBSIDIAN: {
        status: () => ({ vaultPath: 'C:\\study-vault' }),
        getOpenUri: () => uri,
      },
      platform: 'win32',
      spawnProcess: () => {
        queueMicrotask(() => launchError ? child.emit('error', launchError) : child.emit('spawn'));
        return child;
      },
    });
    assert.equal(await handled, true);
    return { res, unreferenced };
  };

  const folderFailure = await open({ body: { mode: 'folder' }, launchError: new Error('Explorer unavailable') });
  assert.equal(folderFailure.res.status, 500);
  assert.match(folderFailure.res.json().error, /Explorer unavailable/);

  const folderSuccess = await open({ body: { mode: 'folder' } });
  assert.equal(folderSuccess.res.status, 200);
  assert.equal(folderSuccess.res.json().ok, true);
  assert.equal(folderSuccess.unreferenced, true);

  const obsidianFailure = await open({ body: { relPath: 'note.md' }, uri: 'obsidian://open?path=note.md', launchError: new Error('No handler') });
  assert.equal(obsidianFailure.res.status, 502);
  assert.match(obsidianFailure.res.json().error, /No handler/);
});

test('v3.1 integration: templates, backup/restore, diagnostics, feynman unlock, causal insights and Obsidian security', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-v31-int-'));
  let OBSIDIAN = null;
  try {
    writeFileSync(path.join(dir, 'profile.json'), JSON.stringify({ hostName: '集成测试宿主', onboarded: true }), 'utf8');
    const HEALTH = createHealthMonitor();
    const vaultPath = path.join(dir, 'vault');
    mkdirSync(vaultPath, { recursive: true });
    let failCredit = false;
    const pulses = [];
    const QUOTA2 = createQuota2({
      writeFileImpl(...args) {
        if (failCredit) throw new Error('ENOSPC');
        writeFileSync(...args);
      },
      file: path.join(dir, 'monthly.json'),
      cfg: { quota2: { monthlyMinutes: 60 } },
    });
    const GROWTH = createGrowthEngine({ dataDir: dir });
    OBSIDIAN = createObsidianBridge({ dataDir: dir, growth: GROWTH, defaultVaultPath: vaultPath });
    OBSIDIAN.updateConfig({ enabled: true, vaultPath });

    // 写入一条实质成果用于费曼解锁
    const up = GROWTH.upsertExternalArtifact({
      obsidianRelPath: 'notes/tcp.md',
      title: 'TCP 三次握手',
      note: '三次握手确认双方发送与接收能力正常，避免历史失效连接报文造成资源浪费。',
      source: 'obsidian',
    });
    assert.equal(up.ok, true);

    const ctxBase = {
      port: 39100,
      cors: {},
      originOk: () => true,
      tokenOk: (req, token) => req.headers.authorization === `Bearer ${token}`,
      detectBestLanIp: () => '192.168.1.88',
      emitSystemPulse: kind => pulses.push(kind),
      AGENT: { token: 'test-token-123', lanToken: 'lan-test-token-456' },
      SENSOR_BUS: { listDevices: () => ({ online: 0, total: 0, devices: [] }) },
      OBSIDIAN,
      HEALTH,
      GROWTH,
      QUOTA2,
      WATCH: { status: () => ({ hostVitalState: { state: 'steady', label: '平稳' } }) },
      SECRET_STORE: { getMode: () => 'dpapi' },
      dataDir: dir,
      getAiModelCfg: () => null,
      quotaAudit: () => {},
    };

    const call = async (method, url, body = null, headers = {}) => {
      const res = mockRes();
      const handled = await handleIntegrationRoutes(
        { method, url, headers },
        res,
        { ...ctxBase, url: url.split('?')[0], readBody: async () => body },
      );
      assert.equal(handled, true, `route not handled: ${method} ${url}`);
      return res;
    };

    // 1) 系统剧本列表
    const tplRes = await call('GET', '/api/system/templates');
    assert.equal(tplRes.status, 200);
    assert.equal(tplRes.json().templates.length, 5);

    // 2) 脱敏诊断包
    const diagRes = await call('GET', '/api/system/diagnostics');
    assert.equal(diagRes.status, 200);
    assert.equal(diagRes.json().diagnostics.schema, 'studyguard-diagnostics-v1');

    // 3) 加密备份与恢复
    const expRes = await call('POST', '/api/system/backup/export', { passphrase: 'secret-pass' });
    assert.equal(expRes.status, 200);
    assert.equal(expRes.json().encrypted, true);

    const restRes = await call('POST', '/api/system/backup/restore', {
      archive: expRes.json().archive,
      passphrase: 'secret-pass',
    });
    assert.equal(restRes.status, 200);
    assert.equal(restRes.json().ok, true);

    // 4) 费曼考题换娱乐（纯离线模式通关）
    const candRes = await call('GET', '/api/ai/feynman/unlock-candidate');
    assert.equal(candRes.status, 200);
    const cand = candRes.json();
    assert.equal(cand.ok, true);

    const unlock = () => call('POST', '/api/ai/feynman/unlock', {
      artifactId: cand.artifactId, answer: up.artifact.note,
    });
    const realRecall = GROWTH.completeRecall;
    GROWTH.completeRecall = () => ({ ok: false, error: 'recall failed' });
    assert.equal((await unlock()).status, 409);
    GROWTH.completeRecall = realRecall;
    failCredit = true;
    const failed = await unlock();
    assert.equal(failed.status, 503);
    assert.equal(failed.json().unlockedMin, 0);
    assert.equal(QUOTA2.feynmanCount(), 0);
    assert.equal(QUOTA2.summary().earnedMin, 0);
    assert.equal(pulses.includes('feynman_unlock'), false);
    failCredit = false;
    const unlockRes = await call('POST', '/api/ai/feynman/unlock', {
      artifactId: cand.artifactId,
      answer: '三次握手是为了确认双方发送和接收能力正常，防止历史失效连接报文浪费服务器资源。',
      rewardMin: 10,
    });
    assert.equal(unlockRes.status, 200);
    const unlockData = unlockRes.json();
    assert.equal(unlockData.passed, true);
    assert.ok(unlockData.unlockedMin >= 10);

    // 5) 跨周因果洞察（冷启动保护）
    const causalRes = await call('GET', '/api/growth/causal-insights');
    assert.equal(causalRes.status, 200);
    assert.equal(causalRes.json().ok, true);

    // 6) 审计回归校验：/api/devices/pair-info 返回 lanToken、ASR 拒绝客户端覆写 URL、
    //    Obsidian 阻断 .. 路径穿越、费曼每日 4 次封顶
    const pairInfoRes = await call('GET', '/api/devices/pair-info');
    assert.equal(pairInfoRes.status, 200);
    assert.equal(pairInfoRes.json().token, ctxBase.AGENT.lanToken);
    assert.notEqual(pairInfoRes.json().token, ctxBase.AGENT.token);

    const ssrfRes = await call('POST', '/api/ai/transcribe', {
      asrBaseUrl: 'https://attacker.example',
      audioBase64: Buffer.from('abc').toString('base64'),
    });
    assert.equal(ssrfRes.status, 400);

    const vaultEscape = OBSIDIAN.writeVaultNote({ folder: '..', title: 'safe-note', markdown: 'inside only' });
    assert.equal(vaultEscape.ok, true);
    assert.ok(path.resolve(vaultEscape.absPath).startsWith(path.resolve(vaultPath) + path.sep));
    assert.equal(OBSIDIAN.getOpenUri('../../vault-evil/note.md'), '');

    for (let i = 0; i < 3; i++) {
      const rPass = await call('POST', '/api/ai/feynman/unlock', {
        artifactId: cand.artifactId,
        answer: '三次握手确认双方发送和接收能力正常，防止历史失效连接报文浪费服务器资源。',
        rewardMin: 99,
      });
      assert.equal(rPass.status, 200);
      assert.equal(rPass.json().passed, true);
      assert.equal(rPass.json().unlockedMin, 10);
    }
    for (let i = 0; i < 201; i++) QUOTA2.addBonusMin(1);
    QUOTA2.reload();
    assert.equal(QUOTA2.feynmanCount(), 4);
    const rLimit = await call('POST', '/api/ai/feynman/unlock', {
      artifactId: cand.artifactId,
      answer: '三次握手确认双方发送和接收能力正常，防止历史失效连接报文浪费服务器资源。',
    });
    assert.equal(rLimit.status, 429);
    assert.equal(GROWTH.revokeArtifact(cand.artifactId).ok, true);
    assert.equal((await unlock()).status, 404);
    assert.equal(QUOTA2.summary().earnedMin, 40);
  } finally {
    if (OBSIDIAN) OBSIDIAN.stopWatcher();
    rmSync(dir, { recursive: true, force: true });
  }
});
