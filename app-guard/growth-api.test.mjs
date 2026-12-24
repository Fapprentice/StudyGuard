import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { TextDecoderStream } from 'node:stream/web';
import { fileURLToPath } from 'node:url';
import { createEvolutionEngine } from './evolution-engine.mjs';
import { handleAiRoutes } from './routes-ai.mjs';
import { fsrsRetention, dreyfusStageOf, computeFlowChannel, computeCalibration, computeActiveBuffs } from './growth-science.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));

test('growth-science pure unit checks (FSRS, Dreyfus, Flow, Calibration)', () => {
  assert.ok(fsrsRetention(0, 2) === 1);
  assert.ok(fsrsRetention(9, 2) < fsrsRetention(1, 2));
  assert.equal(dreyfusStageOf(1).name, '初窥门径');
  assert.equal(dreyfusStageOf(20).name, '宗师境');
  assert.equal(computeFlowChannel({ artifacts: [] }, { code: 'low-energy' }, { streak: 0 }).zone, 'overload');
  const cal = computeCalibration({
    artifacts: [
      { status: 'verified', estMin: 20, durationMin: 30 },
      { status: 'verified', estMin: 20, durationMin: 30 },
    ],
  });
  assert.equal(cal.biasRatio, 1.5);
  assert.ok(cal.label.includes('偏乐观'));
  const estimatedBuff = computeActiveBuffs({
    readiness: { score: 90 },
    flowChannel: { zone: 'flow' },
  }).list[0];
  assert.equal(estimatedBuff.name, '状态估算奖励加成');
  assert.match(estimatedBuff.desc, /仅增加本系统 EXP 奖励 10%/);
});

test('guard.mjs 3.0 HTTP API integration (dashboard, selfcheck, markdown, copilot action, SSE, ext origin)', async () => {
  const oldExtId = process.env.STUDYGUARD_EXTENSION_ID;
  const oldExtOrigin = process.env.STUDYGUARD_EXTENSION_ORIGIN;
  process.env.STUDYGUARD_EXTENSION_ID = 'abcdefghijklmnop';
  process.env.STUDYGUARD_EXTENSION_ORIGIN = 'chrome-extension://abcdefghijklmnop';
  const dataDir = mkdtempSync(path.join(os.tmpdir(), 'sg-api-e2e-'));
  const testConfig = JSON.parse(readFileSync(path.join(HERE, 'config.json'), 'utf8'));
  testConfig.page = { ...testConfig.page, t2: { provider: 'strata', protocol: 'openai', baseUrl: 'http://127.0.0.1:1/v1', model: 'offline-test-model' } };
  writeFileSync(path.join(dataDir, 'config.json'), JSON.stringify(testConfig));
  const port = 39287;
  const base = `http://127.0.0.1:${port}`;
  const proc = spawn(process.execPath, [path.join(HERE, 'guard.mjs'), '--ui', String(port)], {
    env: { ...process.env, GUARD_DATA_DIR: dataDir },
    stdio: 'ignore',
    windowsHide: true,
  });

  try {
    // 等待本地 HTTP 端口就绪
    let ready = false;
    for (let i = 0; i < 40; i++) {
      try {
        const r = await fetch(`${base}/api/growth/selfcheck`);
        if (r.ok) { ready = true; break; }
      } catch (error) {
        if (!['ECONNREFUSED', 'ECONNRESET'].includes(error.cause?.code || error.code)) throw error;
      }
      await new Promise((r) => setTimeout(r, 150));
    }
    assert.equal(ready, true, 'guard.mjs HTTP server did not start in time');

    const cloudUrl = base+'/api/ai/cloud-chat';
    assert.equal((await (await fetch(cloudUrl)).json()).configured,false);
    const cloudPost = {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'clear',revision:null})};
    assert.equal((await fetch(cloudUrl,cloudPost)).status,403);
    assert.equal((await fetch(cloudUrl,{...cloudPost,headers:{...cloudPost.headers,Origin:base}})).status,200);
    const ext = await (await fetch(base + '/api/agentpanel/ext')).json();
    assert.equal(ext.ext.dir, path.join(dataDir,'extension'));
    const behavior = await (await fetch(base + '/api/behavior')).json();
    assert.equal(behavior.desktopExperiments,false);
    assert.ok(Array.isArray(behavior.guidance.alerts));
    assert.equal(behavior.guidance.experiment.lift,null);
    for (const action of ['desktop-on','desktop-off']) {
      const changed = await fetch(base + '/api/behavior',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action})});
      assert.equal((await changed.json()).desktopExperiments, action === 'desktop-on');
    }
    // 1. Selfcheck + Backup + Security headers
    const scRes = await fetch(`${base}/api/growth/selfcheck`);
    assert.equal(scRes.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(scRes.headers.get('x-frame-options'), 'SAMEORIGIN');
    assert.equal(scRes.headers.get('referrer-policy'), 'no-referrer');
    const sc = await scRes.json();
    assert.equal(sc.ok, true);
    assert.equal(sc.checks.ledger.ok, true);
    assert.equal(sc.checks.backup.ok, true);

    const host3Res = await fetch(`${base}/host3`);
    assert.equal(host3Res.status, 200);
    const host3Csp = host3Res.headers.get('content-security-policy') || '';
    assert.match(host3Csp, /script-src 'self'/);
    assert.equal(host3Csp.includes("script-src-attr 'unsafe-inline'"), false);

    const hudRes = await fetch(`${base}/hud`);
    assert.equal(hudRes.status, 200);
    const hudCsp = hudRes.headers.get('content-security-policy') || '';
    assert.match(hudCsp, /script-src 'self'/);
    assert.ok(!hudCsp.includes("script-src 'self' 'unsafe-inline'"));

    // 2. Dashboard returns full scientific & autopilot payload
    const dash = await (await fetch(`${base}/api/growth/dashboard`)).json();
    assert.equal(dash.ok, true);
    const unverified = await fetch(`${base}/api/eval/recommendation`, {
      method:'POST', headers:{'Content-Type':'application/json', Origin:base},
      body:JSON.stringify({kind:'hero',event:'completed',itemId:dash.quests.main[0].id}),
    });
    assert.equal(unverified.status, 400);
    assert.equal((await unverified.json()).error, 'completion_requires_verified_artifact');
    assert.ok(dash.flowChannel && dash.readiness && dash.autopilot && dash.nextBestAction);

    const stream = await fetch(`${base}/api/growth/stream`, { signal: AbortSignal.timeout(8000) });
    const events = stream.body.pipeThrough(new TextDecoderStream()).getReader();
    async function expectSessionChange() {
      let data = '';
      while (!data.includes('"kind":"session_changed"')) {
        const event = await events.read();
        assert.equal(event.done, false);
        data += event.value;
      }
      assert.match(data, /event: pulse/);
    }
    const sessionResponse = await fetch(`${base}/api/growth/session/start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: dash.quests.main[0].id, durationMin: 30 }),
    });
    assert.equal(sessionResponse.status, 200);
    const session = (await sessionResponse.json()).session;
    assert.equal(Date.parse(session.endAt) - Date.parse(session.startedAt), 30 * 60_000);
    await expectSessionChange();
    const active = (await (await fetch(`${base}/api/growth/dashboard`)).json()).activeSession;
    assert.equal(active.sessionId, session.sessionId);
    assert.equal(active.estMin, 30);
    const pause = sessionId => fetch(`${base}/api/growth/session/pause`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base },
      body: JSON.stringify({ sessionId }),
    });
    const resume = sessionId => fetch(`${base}/api/growth/session/resume`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base },
      body: JSON.stringify({ sessionId }),
    });
    assert.equal((await pause(undefined)).status, 400);
    assert.equal((await pause('stale')).status, 409);
    const pauseRes = await pause(session.sessionId);
    assert.equal(pauseRes.status, 200);
    const pausedSession = (await pauseRes.json()).session;
    assert.ok(pausedSession.pausedAt);
    await expectSessionChange();
    assert.ok((await (await fetch(`${base}/api/growth/dashboard`)).json()).activeSession.pausedAt);
    assert.equal((await resume('stale')).status, 409);
    const resumeRes = await resume(session.sessionId);
    assert.equal(resumeRes.status, 200);
    const resumedSession = (await resumeRes.json()).session;
    assert.equal(resumedSession.pausedAt, undefined);
    assert.ok(Date.parse(resumedSession.endAt) >= Date.parse(session.endAt));
    await expectSessionChange();
    const stop = sessionId => fetch(`${base}/api/growth/session/stop`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base },
      body: JSON.stringify({sessionId}),
    });
    assert.equal((await stop(undefined)).status, 400);
    assert.equal((await stop('stale')).status, 409);
    assert.equal((await stop(session.sessionId)).status, 200);
    await expectSessionChange();
    await events.cancel();
    assert.equal((await (await fetch(`${base}/api/growth/dashboard`)).json()).activeSession, null);
    assert.equal((await stop(session.sessionId)).status, 409);
    const saved = JSON.parse(readFileSync(path.join(dataDir, 'quests.json'), 'utf8'));
    assert.ok(Date.parse(saved.sessionStarts.find(s => s.sessionId === session.sessionId).stoppedAt));
    assert.equal(saved.settledSessionIds.includes(session.sessionId), false);

    const feynmanAsk = await (await fetch(`${base}/api/growth/feynman/ask`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: base },
      body: JSON.stringify({ title: 'TCP 三次握手与四次挥手' }),
    })).json();
    assert.equal(feynmanAsk.ok, true);
    assert.equal(feynmanAsk.usedAi, false);
    assert.match(feynmanAsk.question, /TCP 三次握手与四次挥手/);

    const feynmanResponse = await fetch(`${base}/api/growth/feynman/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: base },
      body: JSON.stringify({
        title: 'TCP 三次握手与四次挥手',
        question: '三次握手确认双方发送和接收能力正常，避免失效连接请求导致资源浪费；四次挥手因为全双工需要分别关闭两个方向。',
        answer: '三次握手是为了确认双方发送和接收能力都正常，防止失效连接浪费资源；全双工所以挥手需要四次分别关闭。',
      }),
    });
    assert.equal(feynmanResponse.status, 200);
    const feynman = await feynmanResponse.json();
    assert.equal(feynman.ok, true);
    assert.equal(feynman.offline, true);
    assert.equal(feynman.verdict, 'pass');
    assert.match(feynman.feedback, /离线概念核验通过/);
    const weakFeynman = await (await fetch(`${base}/api/growth/feynman/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: base },
      body: JSON.stringify({
        title: 'TCP 三次握手与四次挥手',
        question: '三次握手确认双方发送和接收能力正常，避免失效连接请求导致资源浪费；四次挥手因为全双工需要分别关闭两个方向。',
        answer: '不太记得了好像跟网络有关',
      }),
    })).json();
    assert.equal(weakFeynman.verdict, 'retry');
    assert.equal(weakFeynman.offline, true);

    const invalidSessionResponse = await fetch(`${base}/api/growth/session/start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: dash.quests.main[0].id, durationMin: 0 }),
    });
    assert.equal(invalidSessionResponse.status, 400);

    const localSessionChat = await (await fetch(`${base}/api/growth/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: base },
      body: JSON.stringify({ message: '开始推进主线' }),
    })).json();
    assert.equal(localSessionChat.actionTaken.delivery.local, 'confirmed');
    assert.equal(localSessionChat.actionTaken.delivery.remote, 'not_dispatched');

    // 3. Agentic Copilot executes natural-language create_quest with semantic routing
    const chat = await (await fetch(`${base}/api/growth/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: '把去公园跑步拉伸 20 分钟加入今日主线' }),
    })).json();
    assert.equal(chat.ok, true);
    assert.equal(chat.actionTaken.type, 'create_quest');

    // 4. Chrome extension origin can honor If-Then protocol via JITAI
    const protoId = dash.protocols[0].id;
    const hit = await (await fetch(`${base}/api/growth/protocols/hit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'chrome-extension://abcdefghijklmnop' },
      body: JSON.stringify({ id: protoId }),
    })).json();
    assert.equal(hit.ok, true);
    assert.equal(hit.rewardExp, 15);

    // 5. Markdown Almanac export returns valid YAML frontmatter
    const mdRes = await fetch(`${base}/api/growth/export/markdown`);
    assert.equal(mdRes.status, 200);
    const mdText = await mdRes.text();
    assert.ok(mdText.startsWith('---'));
    assert.ok(mdText.includes('StudyGuard'));

    // 6. SSE /api/growth/stream connects and emits ready event
    const ac = new AbortController();
    const sseRes = await fetch(`${base}/api/growth/stream`, { signal: ac.signal });
    assert.equal(sseRes.status, 200);
    assert.ok((sseRes.headers.get('content-type') || '').includes('text/event-stream'));
    const reader = sseRes.body.getReader();
    const { value } = await reader.read();
    const chunk = Buffer.from(value).toString('utf8');
    assert.ok(chunk.includes('event: ready'));
    ac.abort();

    // 7. Full 3.0 novel-system telemetry fields & CSRF origin guard + Shop/Epiphany HTTP round-trip
    const dash2 = await (await fetch(`${base}/api/growth/dashboard`)).json();
    assert.ok(dash2.trajectorySandbox && dash2.trajectorySandbox.branches.length === 3);
    assert.ok(dash2.relapseRadar && typeof dash2.relapseRadar.hazardScore === 'number');
    assert.ok(dash2.archetype && dash2.archetype.skillTree.length === 3);
    assert.ok(dash2.cognitiveFingerprint && dash2.cognitiveFingerprint.laws.length === 3);
    assert.ok(dash2.dopamineBaseline && typeof dash2.dopamineBaseline.score === 'number');
    assert.ok(dash2.dormancy && typeof dash2.dormancy.dormant === 'boolean');

    const trial = await (await fetch(`${base}/api/growth/trials`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: base },
      body: JSON.stringify({ title: 'API 试炼', steps: ['核对接口候选关联'] }),
    })).json();
    const quest = await (await fetch(`${base}/api/growth/quests`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: base },
      body: JSON.stringify({ kind: 'main', title: '核对接口候选关联', attrId: 'craft' }),
    })).json();
    const completion = await (await fetch(`${base}/api/growth/quests/complete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: base },
      body: JSON.stringify({ id: quest.item.id, evidenceType: 'artifact', note: '完成接口候选关联的验证并留存完整可核对的结果', sessionValidSec: 1200, forceCrit: false }),
    })).json();
    assert.equal(trial.ok, true);
    assert.equal(completion.trialMatch.candidate.status, 'pending');
    const pendingDashboard = await (await fetch(`${base}/api/growth/dashboard`)).json();
    assert.equal(pendingDashboard.trials.find((item) => item.id === trial.trial.id).steps[0].done, false);
    const confirmation = await (await fetch(`${base}/api/growth/trials/match`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: base },
      body: JSON.stringify({ matchId: completion.trialMatch.candidate.id, action: 'confirm' }),
    })).json();
    assert.equal(confirmation.ok, true);
    const confirmedDashboard = await (await fetch(`${base}/api/growth/dashboard`)).json();
    assert.equal(confirmedDashboard.trials.find((item) => item.id === trial.trial.id).steps[0].done, true);

    const getLift = async () => (await (await fetch(base + '/api/evolution/causal-lift')).json()).overall;
    const getEvolution = async () => (await (await fetch(base + '/api/evolution/state')).json());
    const beforeState = await getEvolution();
    const beforeLift = await getLift();
    const evolutionPick = await (await fetch(`${base}/api/evolution/select-action`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: base },
      body: JSON.stringify({ vitalState: 'steady', recordEpisode: true }),
    })).json();
    const experience = await fetch(`${base}/api/evolution/experience`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: base },
      body: JSON.stringify({ episodeId: evolutionPick.episodeId, response: 'planned_rest' }),
    });
    assert.match(evolutionPick.episodeId, /^preview_/);
    assert.equal(evolutionPick.previewOnly, true);
    assert.equal(evolutionPick.recorded, false);
    assert.deepEqual(await getLift(), beforeLift);
    assert.deepEqual(await getEvolution(), beforeState);
    assert.equal(experience.status, 409);
    assert.equal((await experience.json()).ok, false);
    const invalidExperience = await fetch(`${base}/api/evolution/experience`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: base },
      body: JSON.stringify({ episodeId: evolutionPick.episodeId, response: 'guess' }),
    });
    assert.equal(invalidExperience.status, 400);

    // Cross-origin CSRF must be rejected with 403
    const evilShop = await fetch(`${base}/api/growth/shop/add`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example' },
      body: JSON.stringify({ title: '恶意奖励', costCoins: 5 }),
    });
    assert.equal(evilShop.status, 403);
    const evilEpi = await fetch(`${base}/api/growth/epiphany/complete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example' },
      body: JSON.stringify({ conceptA: 'A', conceptB: 'B', insightNote: '这是一条跨站伪造的测试洞察记录' }),
    });
    assert.equal(evilEpi.status, 403);

    // Legitimate local HTTP round-trip: epiphany earns +25 coins, shop add & delete succeed
    const epiRes = await (await fetch(`${base}/api/growth/epiphany/complete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: base },
      body: JSON.stringify({
        conceptA: '微服务网关',
        conceptB: '遗忘曲线',
        attrA: 'craft',
        attrB: 'output',
        insightNote: '把流量背压思想迁移到间隔复习队列中，避免认知过载',
      }),
    })).json();
    assert.equal(epiRes.ok, true);
    assert.equal(epiRes.rewardExp, 45);
    assert.equal(epiRes.rewardCoins, 25);

    const addedShop = await (await fetch(`${base}/api/growth/shop/add`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: base },
      body: JSON.stringify({ title: '一杯冰美式', costCoins: 20 }),
    })).json();
    assert.equal(addedShop.ok, true);
    const redeemed = await (await fetch(`${base}/api/growth/shop/redeem`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: base },
      body: JSON.stringify({ id: addedShop.item.id }),
    })).json();
    assert.equal(redeemed.ok, true);
    assert.equal(redeemed.coins, epiRes.coins - 20);
    const deletedShop = await (await fetch(`${base}/api/growth/shop/delete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: base },
      body: JSON.stringify({ id: addedShop.item.id }),
    })).json();
    assert.equal(deletedShop.ok, true);

    // 8. Non-/api/growth/ routes delegated to growth/copilot modules must stay reachable & origin-guarded
    const evilCam = await fetch(`${base}/api/camera/pulse`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example' },
      body: JSON.stringify({ present: true }),
    });
    assert.equal(evilCam.status, 403);
    const camRes = await fetch(`${base}/api/camera/pulse`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: base },
      body: JSON.stringify({ enabled: true, present: true, awaySec: 0, ambientLuma: 120, postureHint: 'normal' }),
    });
    assert.equal(camRes.status, 200);
    const camJson = await camRes.json();
    assert.equal(camJson.ok, true);
    assert.equal(camJson.cameraState.present, true);

    const brakeRes = await fetch(`${base}/api/ext/brake-context`, {
      headers: { Origin: 'chrome-extension://abcdefghijklmnop' },
    });
    assert.equal(brakeRes.status, 200);
    const brakeJson = await brakeRes.json();
    assert.equal(brakeJson.ok, true);
    assert.ok(brakeJson.quota && typeof brakeJson.quota.remainMin === 'number');

    const evilEmergency = await fetch(`${base}/api/ledger/emergency`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example' },
      body: JSON.stringify({ minutes: 10, reason: '恶意放行' }),
    });
    assert.equal(evilEmergency.status, 403);
    const emergencyRes = await fetch(`${base}/api/ledger/emergency`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: base },
      body: JSON.stringify({ minutes: 10, reason: '回归测试应急放行' }),
    });
    assert.equal(emergencyRes.status, 200);
    const emergencyJson = await emergencyRes.json();
    assert.equal(emergencyJson.ok, true);
    assert.equal(emergencyJson.minutes, 10);

    // 9. MCP Streamable HTTP endpoint (POST /mcp): auth, header validation, tools, and resources
    const mcpUnauth = await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
    });
    assert.equal(mcpUnauth.status, 401);

    const agentFile = JSON.parse(readFileSync(path.join(dataDir, 'agent.json'), 'utf8'));
    const mcpHeaders = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${agentFile.token}`,
      'MCP-Protocol-Version': '2026-07-28',
    };
    const mcpMismatch = await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: mcpHeaders,
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 2,
        method: 'ping',
        params: { _meta: { 'io.modelcontextprotocol/protocolVersion': '2024-11-05' } },
      }),
    });
    assert.equal(mcpMismatch.status, 400);
    assert.equal((await mcpMismatch.json()).error.code, -32020);

    const mcpInit = await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: mcpHeaders,
      body: JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'initialize', params: { protocolVersion: '2026-07-28' } }),
    });
    assert.equal(mcpInit.status, 200);
    assert.equal(mcpInit.headers.get('mcp-protocol-version'), '2026-07-28');
    const initJson = await mcpInit.json();
    assert.ok(initJson.result.capabilities.resources);

    const mcpResList = await (await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: mcpHeaders,
      body: JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'resources/list' }),
    })).json();
    assert.ok(mcpResList.result.resources.some((r) => r.uri === 'studyguard://quota'));

    const mcpQuota = await (await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: mcpHeaders,
      body: JSON.stringify({ jsonrpc: '2.0', id: 5, method: 'resources/read', params: { uri: 'studyguard://quota' } }),
    })).json();
    assert.equal(mcpQuota.result.contents[0].uri, 'studyguard://quota');

    const mcpToolCall = await (await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: mcpHeaders,
      body: JSON.stringify({ jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'status', arguments: {} } }),
    })).json();
    assert.equal(mcpToolCall.result.isError, false);
    assert.ok(mcpToolCall.result.structuredContent && typeof mcpToolCall.result.structuredContent === 'object');

    // 10. Proactive Intelligence routes: state, implicit feedback (+ 400 invalid), sleep-time consolidation
    const proState = await (await fetch(`${base}/api/proactive/state`)).json();
    assert.equal(proState.ok, true);
    assert.ok(proState.interruptibility && typeof proState.interruptibility.score === 'number');

    const badFb = await fetch(`${base}/api/proactive/feedback`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: base },
      body: JSON.stringify({ kind: 'briefing', action: 'bogus' }),
    });
    assert.equal(badFb.status, 400);

    const okFb = await (await fetch(`${base}/api/proactive/feedback`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: base },
      body: JSON.stringify({ kind: 'briefing', action: 'engaged', contextKey: 'evening:study' }),
    })).json();
    assert.equal(okFb.ok, true);

    const consol = await (await fetch(`${base}/api/proactive/consolidate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: base },
      body: JSON.stringify({}),
    })).json();
    assert.equal(consol.ok, true);
    assert.ok(consol.semanticMemory && typeof consol.semanticMemory.briefSummary === 'string');
  } finally {
    if (oldExtId === undefined) delete process.env.STUDYGUARD_EXTENSION_ID;
    else process.env.STUDYGUARD_EXTENSION_ID = oldExtId;
    if (oldExtOrigin === undefined) delete process.env.STUDYGUARD_EXTENSION_ORIGIN;
    else process.env.STUDYGUARD_EXTENSION_ORIGIN = oldExtOrigin;
    try { proc.kill('SIGKILL'); } catch (error) {
      if (error.code !== 'ESRCH') throw error;
    }
    await new Promise((r) => setTimeout(r, 250));
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('manual active and silent previews never reserve windows, even for legacy explicit recording', async (t) => {
  const dataDir = mkdtempSync(path.join(os.tmpdir(), 'sg-preview-only-'));
  t.after(() => rmSync(dataDir, { recursive: true, force: true }));
  let draw = 0.1;
  let reads = 0;
  const evo = createEvolutionEngine({ dataDir, rng: () => draw, getStudySecAt: () => { reads++; return 0; } });
  const before = evo.getSnapshot();
  for (const control of [true, false]) {
    draw = control ? 0.1 : 0.8;
    for (const body of [{}, { recordEpisode: true }, { recordEpisode: false }]) {
      let result;
      await handleAiRoutes({ method: 'POST' }, {
        writeHead(code) { assert.equal(code, 200); },
        end(payload) { result = JSON.parse(payload); },
      }, {
        url: '/api/evolution/select-action', originOk: () => true, readBody: async () => body, EVOLUTION: evo,
      });
      assert.equal(result.isControl, control);
      assert.equal(result.previewOnly, true);
      if (body.recordEpisode === false) assert.equal(result.episodeId, '');
      else assert.match(result.episodeId, /^preview_/);
    }
  }
  assert.equal(reads, 0);
  assert.equal(evo.settlePendingEpisodes(Date.now() + 600000).settled, 0);
  assert.deepEqual(evo.getSnapshot(), before);
  assert.equal(evo.computeCausalLift().overall.treatmentCount, 0);
  assert.equal(evo.computeCausalLift().overall.controlCount, 0);
  assert.equal(existsSync(path.join(dataDir, 'evolution-state.json')), false);
  assert.equal(existsSync(path.join(dataDir, 'evolution-log.jsonl')), false);
  assert.match(evo.selectAction().episodeId, /^ep_/);
});
