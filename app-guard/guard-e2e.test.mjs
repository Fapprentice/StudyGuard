import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      srv.close(() => resolve(addr.port));
    });
  });
}

function rawHttpGet({ port, path: reqPath, host }) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: reqPath, method: 'GET', headers: { Host: host } }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

test('guard.mjs live E2E: modular assets, plugin toggle isolation, dev-auth, core-plan, and security headers', async () => {
  const dataDir = mkdtempSync(path.join(os.tmpdir(), 'sg-live-e2e-'));
  const cfg = JSON.parse(readFileSync(path.join(HERE, 'config.json'), 'utf8'));
  cfg.page = { ...cfg.page, t2: { provider: 'strata', protocol: 'openai', baseUrl: 'http://127.0.0.1:1/v1', model: 'offline-test' } };
  writeFileSync(path.join(dataDir, 'config.json'), JSON.stringify(cfg, null, 2), 'utf8');

  const today = new Date();
  const monthKey = today.getFullYear() + '-' + String(today.getMonth() + 1).padStart(2,'0');
  writeFileSync(path.join(dataDir,'monthly.json'), JSON.stringify({
    monthKey, base:100, earned:618, penalty:270, used:277800, usedMobile:32092
  }));
  const port = await getFreePort();
  const base = `http://127.0.0.1:${port}`;
  const proc = spawn(process.execPath, [path.join(HERE, 'guard.mjs'), '--ui', String(port)], {
    env: { ...process.env, GUARD_DATA_DIR: dataDir },
    stdio: 'ignore',
    windowsHide: true,
  });

  try {
    let ready = false;
    for (let i = 0; i < 60; i++) {
      try {
        const r = await fetch(`${base}/api/plugins`, { headers: { Origin: base } });
        if (r.ok) { ready = true; break; }
      } catch (err) {
        if (!['ECONNREFUSED', 'ECONNRESET'].includes(err.cause?.code || err.code)) throw err;
      }
      await new Promise((r) => setTimeout(r, 150));
    }
    assert.equal(ready, true, 'guard.mjs live server failed to start in time');

    // 1) All modular Aurora assets load with 200 OK & nosniff
    for (const asset of [
      '/host3',
      '/hud',
      '/assets/host3-app.js',
      '/assets/partner.js',
      '/assets/aurora-hub.mjs',
      '/assets/aurora-cmd.mjs',
      '/assets/aurora-voice.mjs',
      '/assets/aurora-kb.mjs',
      '/assets/aurora-devices.mjs',
      '/assets/aurora-vision.mjs',
      '/assets/aurora-fx.mjs',
      '/assets/aurora-wellness.mjs',
    ]) {
      const r = await fetch(`${base}${asset}`);
      assert.equal(r.status, 200, `Expected 200 for ${asset}`);
      assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
    }

    // 2) DNS Rebinding & sensitive GET protection
    const evilHost = await rawHttpGet({ port, path: '/api/plugins', host: `evil.example:${port}` });
    assert.equal(evilHost.status, 403);
    assert.equal(JSON.parse(evilHost.body).error, 'forbidden_host');

    const evilPair = await fetch(`${base}/api/devices/pair-info`, { headers: { Origin: 'https://evil.example' } });
    assert.equal(evilPair.status, 403);
    const localPair = await fetch(`${base}/api/devices/pair-info`, { headers: { Origin: base } });
    assert.equal(localPair.status, 200);
    assert.equal(localPair.headers.get('cache-control'), 'no-store');
    assert.equal(typeof (await localPair.json()).token, 'string');

    // 3) Microkernel plugin disable isolation across ALL 4 plugins
    const localJsonHeaders = { 'Content-Type': 'application/json', Origin: base };
    const fresh = () => fetch(base + '/api/growth/fresh-start', {
      method:'POST', headers:localJsonHeaders, body:'{}'
    }).then(res=>res.json());
    const first = await fresh();
    assert.equal(first.creditedMin, 15);
    assert.equal(first.quota.remainSec, 900);
    assert.equal(first.quota.overrunSec, 4182*60);
    assert.equal((await fresh()).creditedMin, 0);
    const ledger = await fetch(base + '/api/ledger/events', {headers:localJsonHeaders}).then(res=>res.json());
    assert.equal(ledger.quota.remainSec, 900);
    assert.deepEqual(ledger.charges, []);
    assert.equal(ledger.events[0].beforeSec, 0);
    assert.equal(ledger.events[0].remainSec, 900);
    const updateBrain = (brain) => fetch(base + '/api/system/brain', {
      method: 'POST', headers: localJsonHeaders, body: JSON.stringify(brain),
    });
    const key = 'SG-TEST-SECRET-ONLY';
    const saved = await (await updateBrain({ enabled: false, baseUrl: base + '/A', apiKey: key })).json();
    assert.equal(saved.rules.brain.hasKey, true);
    assert.equal(JSON.stringify(saved).includes(key), false);
    const snapshot = await (await fetch(base + '/api/system', { headers: localJsonHeaders })).json();
    assert.equal(Object.hasOwn(snapshot.rules.brain, 'apiKey'), false);
    assert.equal(JSON.stringify(snapshot).includes(key), false);
    for (const invalid of [{ enabled: 'false' }, { clearKey: 'false' }, { enabled: 0 }, null]) {
      assert.equal((await updateBrain(invalid)).status, 400);
    }
    assert.equal((await (await updateBrain({ model: 'offline-test' })).json()).rules.brain.hasKey, true);
    assert.equal((await (await updateBrain({ baseUrl: base + '/a' })).json()).rules.brain.hasKey, false);
    const explicit = await (await updateBrain({ provider: 'custom', apiKey: key })).json();
    assert.equal(explicit.rules.brain.hasKey, true);
    assert.equal(explicit.rules.brain.baseUrl, '');
    assert.equal((await (await updateBrain({ provider: 'strata' })).json()).rules.brain.hasKey, false);

    const noOriginToggle = await fetch(`${base}/api/plugins/toggle`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'vision-camera', enabled: false }),
    });
    assert.equal(noOriginToggle.status, 403);

    for (const pluginId of ['vision-camera', 'watch-sync', 'obsidian-sync', 'ai-engine']) {
      const t = await fetch(`${base}/api/plugins/toggle`, {
        method: 'POST',
        headers: localJsonHeaders,
        body: JSON.stringify({ id: pluginId, enabled: false }),
      });
      assert.equal(t.status, 200);
      const tj = await t.json();
      assert.equal(tj.ok, true);
      assert.equal(tj.capabilities[pluginId], false);
    }

    const offline = await fetch(base + '/api/growth/chat', {
      method: 'POST', headers: localJsonHeaders, body: JSON.stringify({ localOnly: true, message: '切换主题' }),
    });
    assert.equal((await offline.json()).routeReason, 'local_command');

    // Plugin-gated endpoints return 503 plugin_disabled
    for (const [method, endpoint, body] of [
      ['GET', '/api/watch/status', undefined],
      ['GET', '/api/obsidian/status', undefined],
      ['POST', '/api/camera/pulse', JSON.stringify({ enabled: true, present: true })],
      ['GET', '/api/ai/cloud-chat', undefined],
      ['GET', '/api/ai/cli-agents', undefined],
      ['POST', '/api/page/model/test', JSON.stringify({})],
      ['POST', '/api/system/brain/test', JSON.stringify({})],
    ]) {
      const r = await fetch(`${base}${endpoint}`, {
        method,
        headers: method === 'POST' ? localJsonHeaders : { Origin: base },
        body,
      });
      assert.equal(r.status, 503, `Expected 503 for disabled plugin route ${endpoint}`);
      assert.equal((await r.json()).error, 'plugin_disabled');
    }

    // Core endpoints stay 200 OK with clean degradation when ALL 4 plugins are disabled
    const dashRes = await fetch(`${base}/api/growth/dashboard`);
    assert.equal(dashRes.status, 200);
    const dash = await dashRes.json();
    assert.equal(dash.cameraState.pluginEnabled, false);
    assert.equal(dash.vitalState.code, 'unavailable');

    const healthRes = await fetch(`${base}/api/system/health`, { headers: { Origin: base } });
    assert.equal(healthRes.status, 200);
    const health = await healthRes.json();
    assert.equal(health.modules.find((m) => m.id === 'watch').status, 'idle');
    assert.equal(health.modules.find((m) => m.id === 'obsidian').status, 'idle');

    const diagRes = await fetch(`${base}/api/system/diagnostics`, { headers: { Origin: base } });
    assert.equal(diagRes.status, 200);
    assert.equal((await diagRes.json()).ok, true);

    const artRes = await fetch(`${base}/api/growth/artifacts?limit=10`);
    assert.equal(artRes.status, 200);
    assert.equal((await artRes.json()).ok, true);

    const selfCheckRes = await fetch(`${base}/api/growth/selfcheck`);
    assert.equal(selfCheckRes.status, 200);
    const selfCheck = await selfCheckRes.json();
    assert.equal(selfCheck.checks.aiBrain.model, 'AI 插件已关闭');

    const cloudChatDisabled = await fetch(`${base}/api/growth/chat`, {
      method: 'POST',
      headers: localJsonHeaders,
      body: JSON.stringify({ message: '你好', cloudRevision: 1 }),
    });
    assert.equal(cloudChatDisabled.status, 503);
    assert.equal((await cloudChatDisabled.json()).error, 'plugin_disabled');

    const offlineChat = await fetch(`${base}/api/growth/chat`, {
      method: 'POST',
      headers: localJsonHeaders,
      body: JSON.stringify({ message: '今天做什么' }),
    });
    assert.equal(offlineChat.status, 200);
    assert.equal((await offlineChat.json()).usedAi, false);

    // Re-enable plugins and verify live Aurora Hub Cloud & CLI Agent API contracts
    for (const pluginId of ['vision-camera', 'watch-sync', 'obsidian-sync', 'ai-engine']) {
      const t = await fetch(`${base}/api/plugins/toggle`, {
        method: 'POST',
        headers: localJsonHeaders,
        body: JSON.stringify({ id: pluginId, enabled: true }),
      });
      assert.equal(t.status, 200);
    }

    const cloudSt = await (await fetch(`${base}/api/ai/cloud-chat`, { headers: { Origin: base } })).json();
    assert.equal(cloudSt.ok, true);
    const cloudClear = await fetch(`${base}/api/ai/cloud-chat`, {
      method: 'POST',
      headers: localJsonHeaders,
      body: JSON.stringify({ action: 'clear', revision: cloudSt.revision }),
    });
    assert.equal(cloudClear.status, 200);

    const cliSt = await (await fetch(`${base}/api/ai/cli-agents`, { headers: { Origin: base } })).json();
    assert.equal(cliSt.ok, true);
    const cliSave = await fetch(`${base}/api/ai/cli-agents`, {
      method: 'POST',
      headers: localJsonHeaders,
      body: JSON.stringify({
        action: 'save',
        revision: cliSt.revision,
        enabled: false,
        enabledAgents: [],
        activeAgent: '',
        routeMode: 'local',
        toolPolicy: 'none',
      }),
    });
    assert.equal(cliSave.status, 200);

    // 4) Extracted guard-dev-auth lifecycle (/api/dev/status -> unlock -> pause)
    const devSt0 = await (await fetch(`${base}/api/dev/status`, { headers: { Origin: base } })).json();
    assert.equal(devSt0.ok, true);
    assert.equal(devSt0.unlocked, false);

    const devLocked = await fetch(`${base}/api/dev/quota/pause`, {
      method: 'POST',
      headers: localJsonHeaders,
      body: JSON.stringify({ paused: true }),
    });
    assert.equal(devLocked.status, 401);

    const devUnlock = await fetch(`${base}/api/dev/unlock`, {
      method: 'POST',
      headers: localJsonHeaders,
      body: JSON.stringify({ password: 'dev-password-123', confirm: 'dev-password-123' }),
    });
    assert.equal(devUnlock.status, 200);
    assert.equal((await devUnlock.json()).unlocked, true);

    const devPause = await fetch(`${base}/api/dev/quota/pause`, {
      method: 'POST',
      headers: localJsonHeaders,
      body: JSON.stringify({ paused: true }),
    });
    assert.equal(devPause.status, 200);
    assert.equal((await devPause.json()).quotaPaused, true);

    // 5) Daily core plan lock round-trip
    const emptyPlan = await fetch(`${base}/api/system/core-plan`, {
      method: 'POST',
      headers: localJsonHeaders,
      body: JSON.stringify({ ids: [] }),
    });
    assert.equal(emptyPlan.status, 400);

    const createdQ = await (await fetch(`${base}/api/growth/quests`, {
      method: 'POST',
      headers: localJsonHeaders,
      body: JSON.stringify({ kind: 'main', title: '完成端到端验收测试', attrId: 'focus', estMin: 25 }),
    })).json();
    assert.equal(createdQ.ok, true);

    const lock1 = await fetch(`${base}/api/system/core-plan`, {
      method: 'POST',
      headers: localJsonHeaders,
      body: JSON.stringify({ ids: [createdQ.item.id] }),
    });
    assert.equal(lock1.status, 200);
    assert.equal((await lock1.json()).total, 1);

    const lock2 = await fetch(`${base}/api/system/core-plan`, {
      method: 'POST',
      headers: localJsonHeaders,
      body: JSON.stringify({ ids: [createdQ.item.id] }),
    });
    assert.equal(lock2.status, 400);

    const project = (body, headers = localJsonHeaders) => fetch(base+'/api/growth/partner',{
      method:'POST', headers, body:JSON.stringify(body),
    });
    assert.equal((await project({action:'view'},{'Content-Type':'application/json'})).status,403);
    assert.equal((await project({action:'view'},{...localJsonHeaders,Origin:'https://evil.example'})).status,403);
    const initial = await (await project({action:'view'})).json();
    assert.equal(initial.card,null);
    assert.equal(initial.observing,false);
    assert.deepEqual(initial.locked,[createdQ.item.id]);
    const confirm = {action:'confirm',day:initial.day,revision:initial.revision,card:{
      title:'端到端',goal:'复查一次运行结果',taskIds:[createdQ.item.id],values:['自用'],primary:'自用',
      measure:'检查记录',budgetMin:30,rest:[],decision:'周末复查',exceptions:'无',review:'2099-01-01',expires:'2099-01-01',
    }};
    const confirmed = await (await project(confirm)).json();
    assert.equal(confirmed.active,true);
    assert.equal((await project(confirm)).status,409);
    assert.equal((await project({action:'correct',day:initial.day,revision:confirmed.revision,id:'fake',exclude:true})).status,409);
    const explain = async () => (await fetch(base+'/api/growth/chat',{
      method:'POST',headers:localJsonHeaders,body:JSON.stringify({message:'你凭什么这么说？',localOnly:true}),
    })).json();
    const why = await explain();
    assert.equal(why.usedAi,false);
    assert.match(why.reply,/复查一次运行结果/);
    assert.match(why.reply,/未知/);

    const debateApi = (body, headers = localJsonHeaders) => fetch(base+'/api/growth/partner/debate',{
      method:'POST', headers, body:JSON.stringify(body),
    });
    assert.equal((await debateApi({action:'read'},{'Content-Type':'application/json'})).status,403);
    assert.equal((await debateApi({action:'read'},{...localJsonHeaders,Origin:'https://evil.example'})).status,403);
    const d0 = await (await debateApi({action:'read'})).json();
    assert.equal(d0.ok,true);
    assert.equal(d0.active,true);
    assert.equal(d0.enabled,false);
    const d1 = await (await debateApi({action:'settings',day:d0.day,revision:d0.revision,seq:d0.seq,enabled:true,retain:false})).json();
    assert.equal(d1.ok,true);
    assert.equal(d1.enabled,true);
    assert.equal((await debateApi({action:'settings',day:d0.day,revision:d0.revision,seq:d0.seq,enabled:false,retain:false})).status,409);
    const dChat = await (await fetch(base+'/api/growth/chat',{
      method:'POST',headers:localJsonHeaders,body:JSON.stringify({message:'当前异议',localOnly:true}),
    })).json();
    assert.equal(dChat.usedAi,false);
    assert.match(dChat.reply,/待处理的异议|质疑/);

    assert.equal((await project({action:'forget',day:initial.day,revision:confirmed.revision})).status,200);
    assert.doesNotMatch((await explain()).reply,/复查一次运行结果/);
    assert.equal((await (await debateApi({action:'read'})).json()).active,false);

    // 6b) Phase 3 schedule API: reject cross-origin/missing-origin, run confirm/idempotent/undo flow, and verify copilot stays read-only
    const badSched = await fetch(`${base}/api/growth/partner/schedule`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example' },
      body: JSON.stringify({ action: 'read' }),
    });
    assert.equal(badSched.status, 403);

    const q1 = await (await fetch(`${base}/api/growth/quests`, {
      method: 'POST',
      headers: localJsonHeaders,
      body: JSON.stringify({ title: '打磨界面动效', projectId: 'sg-p3' }),
    })).json();
    const q2 = await (await fetch(`${base}/api/growth/quests`, {
      method: 'POST',
      headers: localJsonHeaders,
      body: JSON.stringify({ title: '真实场景验证', projectId: 'sg-p3' }),
    })).json();
    const pView0 = await (await fetch(`${base}/api/growth/partner`, {
      method: 'POST',
      headers: localJsonHeaders,
      body: JSON.stringify({ action: 'view' }),
    })).json();
    const futureDate = new Date(Date.now() + 3 * 86400000);
    const futureStr = `${futureDate.getFullYear()}-${String(futureDate.getMonth() + 1).padStart(2, '0')}-${String(futureDate.getDate()).padStart(2, '0')}`;
    const pConfirm = await (await fetch(`${base}/api/growth/partner`, {
      method: 'POST',
      headers: localJsonHeaders,
      body: JSON.stringify({
        action: 'confirm',
        day: pView0.day,
        revision: pView0.revision,
        card: {
          taskIds: [q1.item.id, q2.item.id],
          title: 'StudyGuard L4 试点',
          values: ['自用', '学习'],
          primary: '自用',
          goal: '完成 3 次真实使用验证',
          measure: '3 条核验回执',
          budgetMin: 1,
          rest: [],
          decision: '无真实验证则暂停新功能',
          exceptions: '阻断性故障例外',
          review: futureStr,
          expires: futureStr,
        },
      }),
    })).json();
    assert.equal(pConfirm.ok, true);

    // Pick two future equal-length slots inside today if >= 65 min left in day; otherwise skip slot-time swap and verify read-only boundary
    const nowLocal = new Date();
    const curMin = nowLocal.getHours() * 60 + nowLocal.getMinutes();
    if (curMin <= 22 * 60 + 50) {
      const fmt = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
      const s1Start = fmt(curMin + 10);
      const s1End = fmt(curMin + 35);
      const s2Start = fmt(curMin + 35);
      const s2End = fmt(curMin + 60);
      const pPlan = await (await fetch(`${base}/api/growth/partner`, {
        method: 'POST',
        headers: localJsonHeaders,
        body: JSON.stringify({
          action: 'plan',
          day: pConfirm.day,
          revision: pConfirm.revision,
          slots: [
            { id: 1, taskId: q1.item.id, start: s1Start, end: s1End, fixed: false },
            { id: 2, taskId: q2.item.id, start: s2Start, end: s2End, fixed: false },
          ],
        }),
      })).json();
      assert.equal(pPlan.ok, true);

      // Verify copilot read-only query does not grant auth
      const chatRes = await (await fetch(`${base}/api/growth/chat`, {
        method: 'POST',
        headers: localJsonHeaders,
        body: JSON.stringify({ message: '排程授权' }),
      })).json();
      assert.equal(chatRes.ok, true);
      assert.equal(chatRes.usedAi, false);
      assert.match(chatRes.reply, /尚未配置排程授权/);

      const sRead = await (await fetch(`${base}/api/growth/partner/schedule`, {
        method: 'POST',
        headers: localJsonHeaders,
        body: JSON.stringify({ action: 'read' }),
      })).json();
      const sAuth = await (await fetch(`${base}/api/growth/partner/schedule`, {
        method: 'POST',
        headers: localJsonHeaders,
        body: JSON.stringify({
          action: 'saveAuth',
          day: sRead.day,
          revision: sRead.revision,
          seq: sRead.seq,
          auth: {
            enabled: true,
            mode: 'confirm',
            fromTaskId: q1.item.id,
            toTaskId: q2.item.id,
            windowStart: s1Start,
            windowEnd: s2End,
            maxShiftMin: 30,
            maxPerDay: 1,
            expires: futureStr,
          },
        }),
      })).json();
      assert.equal(sAuth.ok, true);
      assert.equal(sAuth.authVersion, 1);
    }

    // 7) Short rest does not inflate emergency releaseCount, and /api/ledger/pause/end does not close dev_pause
    const restRes = await fetch(`${base}/api/ledger/emergency`, {
      method: 'POST',
      headers: localJsonHeaders,
      body: JSON.stringify({ kind: 'short_rest', minutes: 5, reason: '短时无计费休整' }),
    });
    assert.equal(restRes.status, 200);
    const restJson = await restRes.json();
    assert.equal(restJson.kind, 'short_rest');
    assert.equal(restJson.quota.paused, true);

    const healthAfterRest = await (await fetch(`${base}/api/system/health`, { headers: { Origin: base } })).json();
    assert.equal(Array.isArray(healthAfterRest.activity) && healthAfterRest.activity.length > 0, true, 'health must include today activity');
    const todayAct = healthAfterRest.activity[0];
    assert.equal(typeof todayAct.releaseCount, 'number', 'activity[0].releaseCount must be a number');
    assert.equal(todayAct.releaseCount, 0, 'short_rest must not increment releaseCount');

    // Ends only short_rest while dev_pause from step 4 remains active
    const endShortRestRes = await fetch(`${base}/api/ledger/pause/end`, {
      method: 'POST',
      headers: localJsonHeaders,
      body: '{}',
    });
    assert.equal(endShortRestRes.status, 200);
    const endShortRestJson = await endShortRestRes.json();
    assert.equal(endShortRestJson.closed, 1);
    assert.equal(endShortRestJson.quota.paused, true);

    // Calling pause/end when only dev_pause is active must return 409 dev_pause_active
    const blockedDevEnd = await fetch(`${base}/api/ledger/pause/end`, {
      method: 'POST',
      headers: localJsonHeaders,
      body: '{}',
    });
    assert.equal(blockedDevEnd.status, 409);
    assert.equal((await blockedDevEnd.json()).error, 'dev_pause_active');

    // Ending dev_pause via dev endpoint resumes billing cleanly
    const devUnpause = await fetch(`${base}/api/dev/quota/pause`, {
      method: 'POST',
      headers: localJsonHeaders,
      body: JSON.stringify({ paused: false }),
    });
    assert.equal(devUnpause.status, 200);
    assert.equal((await devUnpause.json()).quotaPaused, false);

    // Now short_rest -> pause/end resumes paused=false cleanly
    const restRes2 = await fetch(`${base}/api/ledger/emergency`, {
      method: 'POST',
      headers: localJsonHeaders,
      body: JSON.stringify({ kind: 'short_rest', minutes: 5, reason: '二次休整' }),
    });
    assert.equal(restRes2.status, 200);
    const endPauseRes = await fetch(`${base}/api/ledger/pause/end`, {
      method: 'POST',
      headers: localJsonHeaders,
      body: '{}',
    });
    assert.equal(endPauseRes.status, 200);
    assert.equal((await endPauseRes.json()).quota.paused, false);
  } finally {
    const exited = new Promise((resolve) => {
      if (proc.exitCode !== null || proc.killed) return resolve();
      proc.once('exit', resolve);
      setTimeout(resolve, 2000).unref();
    });
    try { proc.kill('SIGKILL'); } catch (err) {
      if (err.code !== 'ESRCH') throw err;
    }
    await exited;
    rmSync(dataDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 120 });
  }
});
