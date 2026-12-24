import { deviceTask, deviceSession } from './growth.mjs';
import { verifiedWatchSleepHours } from './watch.mjs';
import { insightKey, openInsight, phoneReport } from './phone-insights.mjs';
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { createReadStream, existsSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { sendJson } from './http-utils.mjs';
import { gradeFeynmanOffline } from './causal-insights.mjs';
import { MOBILE_DEFAULT, classifyMobilePackage, listMobileEntertainPackages } from './mobile.mjs';

const pendingPairTokens = new Map();
const seenStudyReviewIds = new Set();

// Android consumes a string ID, not the engine's arm object. New actions need
// explicit mobile approval; a missing or failed policy never grants permission.
const mobileActiveArms = new Set(['icebreaker_2m', 'feynman_unlock', 'breath_60s', 'contract_nudge']);
function mobileIntervention(engine, vitalState) {
  try {
    const pick = engine?.selectAction({ vitalState, recordEpisode: false });
    const selected = pick?.selected;
    const id = selected?.id;
    const active = pick?.ok === true && pick.isControl === false &&
      typeof selected === 'object' && !Array.isArray(selected) && mobileActiveArms.has(id);
    return { id: active ? id : 'silent_observe', gentleOverride: pick?.gentleOverride === true };
  } catch {
    return { id: 'silent_observe', gentleOverride: false };
  }
}

const attentionClaim = '/api/mobile/attention/claim';
const attentionAck = '/api/mobile/attention/ack';
const claimIdOk = id => typeof id === 'string' && /^[0-9a-f]{32}$/.test(id);
const requestIdOk = id => typeof id === 'string' &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id);

function attentionMode(handler) {
  // The mode query is advisory only: never issue a permit while polling.
  if (handler === undefined) return 'legacy';
  try {
    const mode = handler('mode');
    return ['shared', 'legacy'].includes(mode) ? mode : 'silent';
  } catch {
    return 'silent';
  }
}

// A LAN token identifies a pairing group, not a unique device. Only an
// authenticated claimant holding the short-lived opaque capability can ack.
async function handleAttention(req, res, { url, tokenOk, AGENT, readBody, mobileAttention }) {
  const reply = (status, body) => sendJson(res, status, body, { 'Cache-Control': 'no-store' });
  const fail = error => reply(({ invalid: 400, denied: 403, duplicate: 409, expired: 410, unavailable: 503 })[error],
    { ok: false, error });
  const token = AGENT?.lanToken;
  if (req.method !== 'POST' || !token || req.headers.origin !== undefined || !tokenOk(req, token)) return fail('denied');
  if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '')) return fail('invalid');
  let body;
  try { body = await readBody(req, 512); }
  catch { return fail('invalid'); }
  if (AGENT.lanToken !== token || !tokenOk(req, token)) return fail('denied');
  const claim = url === attentionClaim;
  if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length !== 2 ||
      (claim ? body.nudgeId !== 'learning_tip' || !requestIdOk(body.requestId)
        : !claimIdOk(body.claimId) || typeof body.displayed !== 'boolean')) return fail('invalid');
  let result;
  try {
    const binding = createHash('sha256').update(token).digest('hex');
    result = mobileAttention(claim ? 'claim' : 'ack', body, binding);
  } catch { return fail('unavailable'); }
  if (result?.ok !== true) {
    return fail(['invalid','denied','duplicate','expired'].includes(result?.error) ? result.error : 'unavailable');
  }
  if (claim && result.status === 'reserved' && claimIdOk(result.claimId)
      && Number.isInteger(result.ttlMs) && result.ttlMs > 0 && result.ttlMs <= 15000) {
    return reply(200, { ok: true, status: 'reserved', claimId: result.claimId, ttlMs: result.ttlMs });
  }
  if (!claim && result.status === (body.displayed ? 'channel_accepted' : 'failed')) {
    return reply(200, { ok: true, status: result.status });
  }
  return fail('unavailable');
}

export function validPairToken(token) {
  return pendingPairTokens.has(token) && pendingPairTokens.get(token) > Date.now();
}

export function isAllowedLanRequest({ url, method, req, lanToken, tokenOk }) {
  const lanAuthorized = tokenOk(req, lanToken);
  const apkDownload = url === '/download/mobile.apk' || url === '/download/watch.apk';
  const pairToken = new URL(req.url, `http://${req.headers.host || 'localhost'}`).searchParams.get('pairToken') || '';
  return (url === '/api/devices/schema' && method === 'GET')
    || (apkDownload && (method === 'GET' || method === 'HEAD') && (lanAuthorized || validPairToken(pairToken)))
    || (url === '/mobile-snap' && method === 'GET')
    || (url === '/api/devices/ingest' && method === 'POST' && lanAuthorized)
    || (url === '/api/mobile/lan-insights' && method === 'POST' && lanAuthorized)
    || (url === '/api/mobile/lan-sync' && method === 'POST' && lanAuthorized)
    || (url === '/api/mobile/health-sync' && method === 'POST' && lanAuthorized)
    || (url === '/api/mobile/watch-sync' && method === 'POST' && lanAuthorized)
    || (url === '/api/mobile/study-pack' && method === 'GET' && lanAuthorized)
    || (url === '/api/mobile/study-review' && method === 'POST' && lanAuthorized)
    || (url === '/api/mobile/task-handoff' && method === 'POST' && lanAuthorized)
    || (url === '/api/mobile/complete-pair' && method === 'POST')
    || (url === '/api/mobile/jitai-policy' && method === 'GET' && lanAuthorized)
    || ((url === attentionClaim || url === attentionAck) && method === 'POST' && lanAuthorized)
    || (url === '/api/ai/vision-note' && method === 'POST' && lanAuthorized)
    || (url === '/api/ai/transcribe' && method === 'POST' && lanAuthorized)
    || (url === '/api/ai/mobile-voice-note' && method === 'POST' && lanAuthorized)
    || (url === '/api/ai/feynman/unlock-candidate' && method === 'GET' && lanAuthorized)
    || (url === '/api/ai/feynman/unlock' && method === 'POST' && lanAuthorized)
    || (url === '/api/evolution/experience' && method === 'POST' && lanAuthorized)
    || (url === '/api/ai/icebreaker' && method === 'POST' && lanAuthorized);
}

function findLatestApk(projectRoot, kind = 'mobile') {
  if (!projectRoot) return null;
  const androidDir = path.join(projectRoot, 'android');
  const candidates = kind === 'watch'
    ? [
        path.join(androidDir, 'watch', 'build', 'outputs', 'apk', 'release', 'watch-release.apk'),
        path.join(androidDir, 'watch', 'build', 'outputs', 'apk', 'debug', 'watch-debug.apk'),
      ]
    : [
        path.join(androidDir, 'app', 'build', 'outputs', 'apk', 'release', 'app-release.apk'),
        path.join(androidDir, 'app', 'build', 'outputs', 'apk', 'debug', 'app-debug.apk'),
      ];

  try {
    for (const name of readdirSync(androidDir)) {
      if (!name.toLowerCase().endsWith('.apk')) continue;
      const lower = name.toLowerCase();
      if (kind === 'watch' && lower.includes('watch') && !lower.includes('probe')) {
        candidates.push(path.join(androidDir, name));
      } else if (kind === 'mobile' && lower.includes('mobile')) {
        candidates.push(path.join(androidDir, name));
      }
    }
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }

  let best = null;
  for (const abs of candidates) {
    let st;
    try {
      st = statSync(abs);
    } catch (error) {
      if (error.code === 'ENOENT') continue;
      throw error;
    }
    if (!st.isFile() || st.size <= 0) continue;
    if (!best || st.mtimeMs > best.mtimeMs) {
      best = {
        path: abs,
        filename: path.basename(abs),
        sizeBytes: st.size,
        sizeKb: Math.round(st.size / 1024),
        updatedAt: st.mtime.toISOString(),
        mtimeMs: st.mtimeMs,
      };
    }
  }
  return best;
}

export async function handleMobileRoutes(req, res, { ARCHIVE, mobileAttention, currentStudyPage, getAiModelCfg, url, port, cors, originOk, tokenOk, readBody, detectBestLanIp, AGENT, HEALTH, GROWTH, QUOTA2, VALIDT = null, MOBILE = null, PROJECTS = null, WATCH, SENSOR_BUS = null, AI_AUTOPILOT, EVOLUTION, emitSystemPulse = null, onMobileFocus = null, dataDir, projectRoot, spawnProcess = spawn, platform = process.platform }) {
    // 8) 移动端局域网直连、一键扫码配对与 JITAI 契约下发（免自建云 Relay 即可三端联动）
    if (url === '/api/mobile/lan-insights' || url === '/api/mobile/lan-report') {
      const headers = { ...cors, 'Cache-Control': 'no-store' };
      const store = phoneReport(dataDir);
      let data;
      if (url === '/api/mobile/lan-insights') {
        if (req.method !== 'POST' || !tokenOk(req, AGENT.lanToken)) return sendJson(res, 403, { error: '需要配对' }, headers);
        try {
          const body = await readBody(req, 18000);
          data = openInsight(body.box, insightKey(dataDir, body.id));
        } catch (error) {
          return sendJson(res, 400, { error: '摘要校验失败', code: error.name }, headers);
        }
        const previous = store.read();
        if (previous && previous.data.at >= data.at) return sendJson(res, 409, { error: '摘要重复或过期' }, headers);
        if (data.archive) ARCHIVE.phone(data);
      } else {
        if (!originOk(req, port)) return sendJson(res, 403, { error: '仅限本机' }, headers);
        if (req.method === 'DELETE') store.clear();
        if (req.method === 'GET' || req.method === 'DELETE') return sendJson(res, 200, { ok: true, entry: store.read() }, headers);
        if (req.method !== 'POST') return sendJson(res, 405, { error: '方法错误' }, headers);
        data = store.read()?.data;
        if (!data) return sendJson(res, 404, { error: '尚无摘要' }, headers);
      }
      store.start(data, getAiModelCfg()).catch(error => console.error('手机分析保存失败', error.message));
      return sendJson(res, 202, { ok: true }, headers);
    }
    if (url === '/api/mobile/lan-pair' && req.method === 'GET') {
      if (!originOk(req, port)) return sendJson(res, 403, { ok: false, msg: '只接受本机调用' }, cors);
      const lanIp = detectBestLanIp();
      const lanUrl = `http://${lanIp}:${port}`;
      const now = Date.now();
      for (const [key, expiresAt] of pendingPairTokens) if (expiresAt <= now) pendingPairTokens.delete(key);
      const pairToken = randomBytes(24).toString('base64url');
      pendingPairTokens.set(pairToken, now + 60_000);
      const pairUri = `studyguard://pair?lanUrl=${encodeURIComponent(lanUrl)}&pairToken=${encodeURIComponent(pairToken)}&insightKey=${insightKey(dataDir, pairToken).toString('base64url')}`;
      const snapUrl = `${lanUrl}/mobile-snap?pairToken=${encodeURIComponent(pairToken)}`;
      return sendJson(res, 200, {
        ok: true,
        lanUrl,
        syncUrl: `${lanUrl}/api/mobile/lan-sync`,
        watchSyncUrl: `${lanUrl}/api/mobile/watch-sync`,
        policyUrl: `${lanUrl}/api/mobile/jitai-policy`,
        snapUrl,
        mobileApkUrl: `${lanUrl}/download/mobile.apk?pairToken=${encodeURIComponent(pairToken)}`,
        watchApkUrl: `${lanUrl}/download/watch.apk?pairToken=${encodeURIComponent(pairToken)}`,
        pairUri,
        pairExpiresInSec: 60,
        note: '同 Wi-Fi 下手机可直接扫码或粘贴配对码直连本机，无需部署云 Relay 服务器。',
      }, { ...cors, 'Cache-Control': 'no-store' });
    }
  
    if (url === '/api/mobile/complete-pair' && req.method === 'POST') {
      const body = await readBody(req, 4096);
      const pairToken = String((body && body.pairToken) || '');
      const expiresAt = pendingPairTokens.get(pairToken);
      if (!expiresAt || expiresAt <= Date.now()) {
        pendingPairTokens.delete(pairToken);
        return sendJson(res, 403, { ok: false, error: '配对码无效或已过期，请重新扫码' }, { ...cors, 'Cache-Control': 'no-store' });
      }
      pendingPairTokens.delete(pairToken);
      return sendJson(res, 200, { ok: true, lanUrl: `http://${detectBestLanIp()}:${port}`, token: AGENT.lanToken }, { ...cors, 'Cache-Control': 'no-store' });
    }
  
    if (url === attentionClaim || url === attentionAck) {
      return handleAttention(req, res, { url, tokenOk, AGENT, readBody, mobileAttention });
    }

    if (url === '/api/mobile/jitai-policy' && req.method === 'GET') {
      if (!originOk(req, port) && !tokenOk(req, AGENT.lanToken)) {
        return sendJson(res, 403, { ok: false, msg: '需要本机调用或 Bearer Token' }, cors);
      }
      const qSum = QUOTA2.summary() || {};
      const q = GROWTH.loadQuests();
      const rawProtocols = Array.isArray(q.protocols) && q.protocols.length ? q.protocols : (Array.isArray(q.contracts) ? q.contracts : []);
      const contracts = rawProtocols
        .filter((c) => c && !c.archived)
        .slice(0, 6)
        .map((c) => ({
          id: c.id,
          trigger: c.ifTrigger || c.trigger || '',
          action: c.thenAction || c.action || '',
          hits: Number(c.hits || 0),
        }));
      const aiIce = AI_AUTOPILOT && AI_AUTOPILOT.getCache().icebreaker;
      if (aiIce && aiIce.microStep) {
        contracts.unshift({
          id: 'ai_icebreaker',
          trigger: '分心切屏到娱乐 App',
          action: `${aiIce.nudge} ▶ ${aiIce.microStep}`,
          hits: 0,
        });
      }
      const wSt = WATCH && typeof WATCH.status === 'function' ? WATCH.status() : {};
      const vitalState = (wSt.hostVitalState && (wSt.hostVitalState.code || wSt.hostVitalState.state)) || 'unavailable';
      const sleepHours = verifiedWatchSleepHours(wSt, Date.now());
      const evoPick = mobileIntervention(EVOLUTION, vitalState);
      const recommendedIntervention = evoPick.id;
      const interventionAllowed = recommendedIntervention !== 'silent_observe';
      const entertainPackages = MOBILE && typeof MOBILE.entertainPackages === 'function'
        ? MOBILE.entertainPackages()
        : listMobileEntertainPackages(MOBILE_DEFAULT);
      const mobileStatus = MOBILE && typeof MOBILE.status === 'function' ? MOBILE.status() : null;
      const multipliers = (mobileStatus && mobileStatus.categories && mobileStatus.categories.multipliers)
        || MOBILE_DEFAULT.categories.multipliers;
      const todayPrefix = new Date().toISOString().slice(0, 10);
      const artifactStudyMin = Math.round((q.artifacts || [])
        .filter((a) => a && a.status === 'verified' && String(a.ts || '').startsWith(todayPrefix))
        .reduce((acc, a) => acc + (Number(a.durationMin) || Math.round((Number(a.validSec) || 0) / 60)), 0));
      const liveValidSec = VALIDT && typeof VALIDT.summary === 'function' ? Number((VALIDT.summary() || {}).validSec) : NaN;
      const todayStudyMin = Number.isFinite(liveValidSec) && liveValidSec >= 0
        ? Math.max(artifactStudyMin, Math.round(liveValidSec / 60))
        : artifactStudyMin;
      const todayQuests = [...(q.main || []), ...(q.daily || [])];
      const todayQuestsDone = todayQuests.filter((t) => t && (t.doneToday || t.status === 'done' || t.status === 'verified')).length;
      const pcFocusActive = !!deviceSession(q.activeSession, Date.now());
      const pcFocusTitle = pcFocusActive ? String(q.activeSession.title || q.activeSession.questTitle || '专注任务') : '';
      return sendJson(res, 200, {
        ok: true,
        epoch: Number(qSum.epoch || 1),
        remainMin: Number(qSum.remainMin || 0),
        paused: !!qSum.paused,
        warnThresholdMin: 15,
        vitalState,
        sleepHours,
        pcFocusActive,
        pcFocusTitle,
        todayStudyMin,
        todayQuestsDone,
        todayQuestsTotal: todayQuests.length,
        recommendedIntervention,
        interventionAllowed,
        attentionMode: attentionMode(mobileAttention),
        gentleOverride: evoPick.gentleOverride || (sleepHours != null && sleepHours < 6.0),
        contracts,
        multipliers,
        entertainPackages,
        dualUsePackages: ['tv.danmaku.bili', 'com.google.android.youtube', 'com.xingin.xhs', 'com.zhihu.android'],
      }, cors);
    }
  
    if (url === '/api/mobile/lan-sync' && req.method === 'POST') {
      if (!originOk(req, port) && !tokenOk(req, AGENT.lanToken)) {
        return sendJson(res, 403, { ok: false, msg: '需要本机调用或 Bearer Token' }, cors);
      }
      const body = await readBody(req);
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        return sendJson(res, 400, { ok: false, error: '请求体必须为 JSON 对象' }, cors);
      }
      const deviceId = String(body.deviceId || 'mobile-lan').trim().slice(0, 64) || 'mobile-lan';
      if (!Array.isArray(body.rows) || body.rows.length > 100) {
        return sendJson(res, 400, { ok: false, error: 'rows 必须为数组且最多 100 行' }, cors);
      }
      const rows = body.rows;
      const batchId = String(body.batchId || '').trim().slice(0, 120);
      if (!batchId) return sendJson(res, 400, { ok: false, error: 'batchId 必填' }, cors);

      const hasEpoch = body.epoch !== undefined && body.epoch !== null && body.epoch !== '';
      const clientEpoch = hasEpoch ? Number(body.epoch) : null;
      if (hasEpoch && (!Number.isInteger(clientEpoch) || clientEpoch < 1)) {
        return sendJson(res, 400, { ok: false, error: 'epoch 必须为正整数' }, cors);
      }

      const normalizedRows = [];
      for (let i = 0; i < rows.length; i++) {
        const r = rows[i];
        if (!r || typeof r !== 'object' || Array.isArray(r)) {
          return sendJson(res, 400, { ok: false, error: `rows[${i}] 必须为对象` }, cors);
        }
        const pkg = String(r.pkg || r.package || '').trim().slice(0, 160);
        const rawDelta = Number(r.deltaSec);
        if (!pkg) {
          return sendJson(res, 400, { ok: false, error: `rows[${i}].pkg 不能为空` }, cors);
        }
        if (!Number.isFinite(rawDelta) || !Number.isInteger(rawDelta) || rawDelta < 0 || rawDelta > 7200) {
          return sendJson(res, 400, { ok: false, error: `rows[${i}].deltaSec 必须为 0..7200 的整数` }, cors);
        }
        normalizedRows.push({
          pkg,
          deltaSec: rawDelta,
          day: typeof r.day === 'string' ? r.day.slice(0, 16) : '',
          label: typeof r.label === 'string' ? r.label.slice(0, 80) : '',
        });
      }

      const preSum = QUOTA2.summary() || {};
      const currentEpoch = Math.max(1, Math.round(Number(preSum.epoch) || 1));
      const q = GROWTH.loadQuests();
      const rawProtos = Array.isArray(q.protocols) && q.protocols.length ? q.protocols : (Array.isArray(q.contracts) ? q.contracts : []);
      const contracts = rawProtos
        .filter((c) => c && !c.archived)
        .slice(0, 4)
        .map((c) => ({ trigger: c.ifTrigger || c.trigger || '', action: c.thenAction || c.action || '' }));

      if (hasEpoch && clientEpoch !== currentEpoch) {
        HEALTH.recordOk('mobileLan', `设备 ${deviceId} 跳过旧代次 epoch ${clientEpoch}（当前 ${currentEpoch}）`, '手机局域网直连');
        return sendJson(res, 200, {
          ok: true,
          staleEpoch: true,
          epoch: currentEpoch,
          currentEpoch,
          deviceId,
          batchId,
          acceptedRows: 0,
          duplicateRows: 0,
          chargedSec: 0,
          chargedMin: 0,
          remainMin: Number(preSum.remainMin || 0),
          paused: !!preSum.paused,
          contracts,
        }, cors);
      }

      let chargedSec = 0;
      let duplicateRows = 0;
      let anyPaused = false;
      let anyStaleEpoch = false;
      for (let i = 0; i < normalizedRows.length; i++) {
        const r = normalizedRows[i];
        if (r.deltaSec <= 0) continue;
        const { category, mult } = MOBILE && typeof MOBILE.classifyPackage === 'function'
          ? MOBILE.classifyPackage(r.pkg)
          : classifyMobilePackage(r.pkg, MOBILE_DEFAULT);
        const chargeSec = Math.round(r.deltaSec * mult);
        if (chargeSec <= 0) continue;
        if (!QUOTA2 || typeof QUOTA2.applyEvent !== 'function') {
          throw new Error('QUOTA2.applyEvent is required for LAN sync billing');
        }
        const resAdd = QUOTA2.applyEvent({
          eventId: `mobile_lan:${batchId}:${i}:${r.pkg}`,
          type: 'consume_mobile',
          deltaSec: chargeSec,
          epoch: currentEpoch,
          source: 'mobile_lan',
          meta: {
            deviceId,
            pkg: r.pkg,
            label: r.label,
            day: r.day,
            category,
            mult,
            rawDeltaSec: r.deltaSec,
          },
        }, { persist: true });
        if (!resAdd || !resAdd.ok) {
          return sendJson(res, 500, { ok: false, error: (resAdd && resAdd.error) || 'ledger_write_failed' }, cors);
        }
        if (resAdd.duplicate) {
          duplicateRows += 1;
        } else if (resAdd.paused) {
          anyPaused = true;
        } else if (resAdd.staleEpoch) {
          anyStaleEpoch = true;
        } else {
          chargedSec += Number(resAdd.appliedSec || chargeSec);
        }
      }
      HEALTH.recordOk('mobileLan', `设备 ${deviceId} 局域网直连同步 ${normalizedRows.length} 条（扣减 ${Math.round(chargedSec / 60)} 分）`, '手机局域网直连');
  
      const qSum = QUOTA2.summary() || {};
      return sendJson(res, 200, {
        ok: true,
        deviceId,
        batchId,
        epoch: Number(qSum.epoch || currentEpoch),
        acceptedRows: normalizedRows.length,
        duplicateRows,
        chargedSec,
        chargedMin: Math.round((chargedSec / 60) * 10) / 10,
        remainMin: Number(qSum.remainMin || 0),
        paused: !!qSum.paused || anyPaused,
        staleEpoch: anyStaleEpoch,
        contracts,
      }, cors);
    }

    if (url === '/api/mobile/health-sync' && req.method === 'POST') {
      if (!originOk(req, port) && !tokenOk(req, AGENT.lanToken)) {
        return sendJson(res, 403, { ok: false, msg: '需要本机调用或 Bearer Token' }, cors);
      }
      const body = await readBody(req, 64 * 1024);
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        return sendJson(res, 400, { ok: false, error: '请求体必须为 JSON 对象' }, cors);
      }
      const hr = body.heartRate != null ? Number(body.heartRate) : null;
      const sleepHours = body.sleepHours != null ? Number(body.sleepHours) : null;
      const steps = body.steps != null ? Number(body.steps) : null;
      const hrvMs = body.hrvMs != null ? Number(body.hrvMs) : null;
      const hasFatigue = body.subjectiveFatigue !== undefined && body.subjectiveFatigue !== null && body.subjectiveFatigue !== '';
      const subjectiveFatigue = hasFatigue ? Number(body.subjectiveFatigue) : null;
      if (hasFatigue && (!Number.isInteger(subjectiveFatigue) || subjectiveFatigue < 1 || subjectiveFatigue > 5)) {
        return sendJson(res, 400, { ok: false, error: 'subjectiveFatigue 必须为 1..5 的整数' }, cors);
      }
      const lowSleep = Number.isFinite(sleepHours) && sleepHours > 0 && sleepHours < 6.0;
      const highFatigue = subjectiveFatigue != null && subjectiveFatigue >= 4;
      const lowHrv = Number.isFinite(hrvMs) && hrvMs > 0 && hrvMs < 35;
      const intensity = (lowSleep || highFatigue || lowHrv) ? 'light' : (subjectiveFatigue === 1 ? 'deep' : 'balanced');
      const recommendedFocusMin = intensity === 'light' ? 20 : (intensity === 'deep' ? 45 : 25);
      const advice = intensity === 'light'
        ? `生理/疲劳信号偏低，建议先安排 2 轮 ${recommendedFocusMin} 分钟轻量任务，减少硬扛。`
        : (intensity === 'deep'
            ? `当前恢复状态良好，适合安排 ${recommendedFocusMin} 分钟深度推进核心难题。`
            : `状态平稳，建议按 ${recommendedFocusMin} 分钟标准节律稳步推进。`);
      const summaryParts = [];
      if (Number.isFinite(hr) && hr > 0) summaryParts.push(`心率 ${Math.round(hr)}bpm`);
      if (Number.isFinite(sleepHours) && sleepHours > 0) summaryParts.push(`睡眠 ${Math.round(sleepHours * 10) / 10}h`);
      if (Number.isFinite(steps) && steps >= 0) summaryParts.push(`步数 ${Math.round(steps)}`);
      if (subjectiveFatigue != null) summaryParts.push(`主观疲劳 ${subjectiveFatigue}/5`);
      if (SENSOR_BUS && typeof SENSOR_BUS.ingest === 'function') {
        const signals = {};
        if (Number.isFinite(hr) && hr > 0) signals.hr = Math.round(hr);
        if (Number.isFinite(sleepHours) && sleepHours > 0) signals.sleepHours = Math.round(sleepHours * 10) / 10;
        if (Object.keys(signals).length) {
          SENSOR_BUS.ingest({
            deviceId: 'mobile-health-connect',
            deviceName: '手机 Health Connect',
            deviceType: 'phone',
            capabilities: ['vital', 'sleep'],
            confidence: 0.9,
            ttlSec: 3600,
            signals,
          });
        }
      }
      if (WATCH && typeof WATCH.ingestSnapshot === 'function' && body.metricTimes && typeof body.metricTimes === 'object') {
        const watchMetrics = {};
        if (Number.isFinite(hr) && hr > 0) watchMetrics.hr = Math.round(hr);
        if (Number.isFinite(sleepHours) && sleepHours > 0) watchMetrics.sleep = { hours: Math.round(sleepHours * 10) / 10 };
        if (Object.keys(watchMetrics).length) {
          const capturedAt = typeof body.capturedAt === 'string' && Number.isFinite(Date.parse(body.capturedAt))
            ? body.capturedAt
            : new Date().toISOString();
          try {
            WATCH.ingestSnapshot({
              batchId: typeof body.batchId === 'string' ? body.batchId : undefined,
              device: typeof body.device === 'string' ? body.device : undefined,
              capturedAt,
              metrics: watchMetrics,
              metricTimes: body.metricTimes,
              metricMeta: body.metricMeta,
            });
          } catch (error) {
            if (error instanceof TypeError || error instanceof RangeError) {
              return sendJson(res, 400, { ok: false, error: error.message }, cors);
            }
            throw error;
          }
        }
      }
      if (HEALTH && typeof HEALTH.recordOk === 'function') {
        HEALTH.recordOk('mobile_health', summaryParts.join(' · ') || '已连接 Health Connect', '手机 Health Connect');
      }
      return sendJson(res, 200, {
        ok: true,
        accepted: true,
        heartRate: Number.isFinite(hr) ? hr : null,
        sleepHours: Number.isFinite(sleepHours) ? sleepHours : null,
        steps: Number.isFinite(steps) ? steps : null,
        hrvMs: Number.isFinite(hrvMs) ? hrvMs : null,
        subjectiveFatigue,
        recommendation: {
          intensity,
          recommendedFocusMin,
          advice,
          disclaimer: '仅作学习节奏辅助建议，不扣减额度，不作医学诊断',
        },
      }, cors);
    }

    if (url === '/api/mobile/watch-sync' && req.method === 'POST') {
      if (!originOk(req, port) && !tokenOk(req, AGENT.lanToken)) {
        return sendJson(res, 403, { ok: false, msg: '需要本机调用或 Bearer Token' }, cors);
      }
      if (!WATCH || typeof WATCH.ingestSnapshot !== 'function') {
        return sendJson(res, 503, { ok: false, error: 'watch_unavailable' }, cors);
      }
      const body = await readBody(req, 64 * 1024);
      let ingested;
      try {
        ingested = WATCH.ingestSnapshot(body);
      } catch (err) {
        if (err instanceof TypeError || err instanceof RangeError) {
          return sendJson(res, 400, { ok: false, error: err.message }, cors);
        }
        throw err;
      }
      const wSt = WATCH.status();
      if (SENSOR_BUS && typeof SENSOR_BUS.ingest === 'function' && ingested.latest && ingested.latest.metrics) {
        const m = ingested.latest.metrics;
        const signals = {};
        if (Number.isFinite(Number(m.hr)) && Number(m.hr) > 20) signals.hr = Math.round(Number(m.hr));
        if (Number.isFinite(Number(m.stress)) && Number(m.stress) > 0) signals.stress = Math.round(Number(m.stress));
        if (m.sleep && Number.isFinite(Number(m.sleep.hours)) && Number(m.sleep.hours) > 0) {
          signals.sleepHours = Math.round(Number(m.sleep.hours) * 10) / 10;
          if (Number.isFinite(Number(m.sleep.score))) signals.sleepScore = Math.round(Number(m.sleep.score));
        }
        if (Object.keys(signals).length) {
          SENSOR_BUS.ingest({
            deviceId: `watch-${wSt.device || 'lan'}`,
            deviceName: '智能手表（局域网）',
            deviceType: 'watch',
            capabilities: ['vital', 'sleep'],
            confidence: 0.95,
            ttlSec: 1800,
            signals,
          });
        }
      }
      if (HEALTH) {
        const vitalCode = wSt.hostVitalState && wSt.hostVitalState.code;
        const vitalLabel = (wSt.hostVitalState && wSt.hostVitalState.label) || '局域网已同步';
        if (vitalCode === 'unavailable' && typeof HEALTH.recordWarn === 'function') {
          HEALTH.recordWarn('watch', vitalLabel, '智能手表体征');
        } else if (typeof HEALTH.recordOk === 'function') {
          HEALTH.recordOk('watch', vitalLabel, '智能手表体征');
        }
      }
      const qSum = QUOTA2 && typeof QUOTA2.summary === 'function' ? (QUOTA2.summary() || {}) : {};
      const questsNow = GROWTH && typeof GROWTH.loadQuests === 'function' ? GROWTH.loadQuests() : {};
      const activeSess = deviceSession(questsNow.activeSession, Date.now());
      return sendJson(res, 200, {
        ok: true,
        accepted: ingested.accepted,
        batchId: ingested.batchId,
        latest: ingested.latest,
        hostVitalState: wSt.hostVitalState,
        quota: {
          monthKey: qSum.monthKey || '',
          remainMin: Number(qSum.remainMin || 0),
          totalMin: Number(qSum.totalMin || 0),
          usedMin: Number(qSum.usedMin || 0),
          usedMobileMin: Number(qSum.usedMobileMin || 0),
          updatedAt: new Date().toISOString(),
          activeSession: activeSess || null,
        },
      }, cors);
    }

    // 5.1 随身碎片化学习包（FSRS 待复习 + 知识盲区 + 跨端任务接续）
    if (url === '/api/mobile/study-pack' && req.method === 'GET') {
      if (!originOk(req, port) && !tokenOk(req, AGENT.lanToken)) {
        return sendJson(res, 403, { ok: false, msg: '需要本机调用或 Bearer Token' }, cors);
      }
      const q = GROWTH.loadQuests();
      const nowMs = Date.now();
      const verified = (q.artifacts || []).filter((a) => a && a.status === 'verified');

      const scored = verified.map((art) => {
        const nextMs = Date.parse(art.nextRecallAt || '');
        const overdue = Number.isFinite(nextMs) ? nextMs <= nowMs : true;
        const pendingDelayed = (Array.isArray(art.delayedChecks) ? art.delayedChecks : [])
          .some((c) => c && (c.status === 'pending' || c.status === 'retry') && Date.parse(c.dueAt || '') <= nowMs);
        const stabilityDays = Math.max(0.5, Number(art.memoryStability) || 2);
        const isBlindspot = pendingDelayed || stabilityDays <= 2.0 || art.assistanceLevel === 'ai_generated' || art.assistanceLevel === 'ai_collab';
        const title = String(art.questTitle || art.title || '核心概念').trim();
        const notePreview = String(art.note || '').trim().slice(0, 180);
        const prompt = String(art.quizQuestion || '').trim()
          || (notePreview ? `请用自己的话解释「${title}」的核心原理，并说明它的关键作用：` : `请复述「${title}」的核心概念，并举一个具体应用场景：`);
        const priority = (pendingDelayed ? 100 : 0) + (overdue ? 50 : 0) + Math.max(0, 20 - stabilityDays);
        return {
          priority,
          card: {
            artifactId: String(art.id || ''),
            title,
            prompt,
            notePreview,
            attrId: String(art.attrId || 'logic'),
            stabilityDays: Math.round(stabilityDays * 10) / 10,
            recallCount: Number(art.recallCount) || 0,
            dueAt: art.nextRecallAt || '',
            isDelayedCheck: pendingDelayed,
            modeHint: isBlindspot ? '5m' : ((Number(art.recallCount) || 0) === 0 ? '2m' : '30s'),
          },
        };
      });
      scored.sort((a, b) => b.priority - a.priority);
      const dueCards = scored.slice(0, 12).map((x) => x.card);
      const blindspotCount = dueCards.filter((c) => c.modeHint === '5m').length;

      const projectCtx = PROJECTS && typeof PROJECTS.getActiveResumeContext === 'function'
        ? PROJECTS.getActiveResumeContext()
        : null;
      const page = GROWTH.getProfile().rules.autopilot !== false ? currentStudyPage?.() : null;
      const activeTask = deviceTask(q, projectCtx, page, nowMs);

      return sendJson(res, 200, {
        ok: true,
        generatedAt: new Date(nowMs).toISOString(),
        dueCount: dueCards.length,
        estimatedMin: Math.max(1, Math.ceil(dueCards.length * 0.7)),
        modes: {
          quick30s: dueCards.length,
          feynman2m: dueCards.length,
          blindspot5m: blindspotCount,
          micro10m: activeTask.nextConcreteStep ? 1 : 0,
        },
        dueCards,
        activeTask,
      }, cors);
    }

    // 5.1 随身碎片复习结算（支持 FSRS 四档评分与日常费曼口述，离线重放幂等）
    if (url === '/api/mobile/study-review' && req.method === 'POST') {
      if (!originOk(req, port) && !tokenOk(req, AGENT.lanToken)) {
        return sendJson(res, 403, { ok: false, msg: '需要本机调用或 Bearer Token' }, cors);
      }
      const body = await readBody(req, 32 * 1024);
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        return sendJson(res, 400, { ok: false, error: '请求体必须为 JSON 对象' }, cors);
      }
      const artifactId = String(body.artifactId || '').trim();
      const mode = String(body.mode || 'fsrs').trim();
      const reviewId = String(body.reviewId || '').trim().slice(0, 120);
      if (!artifactId) {
        return sendJson(res, 400, { ok: false, error: 'artifactId 必填' }, cors);
      }
      if (!['fsrs', 'feynman', 'blindspot'].includes(mode)) {
        return sendJson(res, 400, { ok: false, error: 'mode 必须为 fsrs / feynman / blindspot' }, cors);
      }

      if (reviewId && seenStudyReviewIds.has(reviewId)) {
        return sendJson(res, 200, { ok: true, duplicate: true, reviewId, artifactId, mode }, cors);
      }

      const q = GROWTH.loadQuests();
      const art = (q.artifacts || []).find((a) => a && a.id === artifactId && a.status === 'verified');
      if (!art) {
        return sendJson(res, 404, { ok: false, error: '未找到对应的已验证知识点' }, cors);
      }

      let rating;
      let grade = null;
      if (mode === 'feynman') {
        const answer = String(body.answer || '').trim();
        if (answer.length < 4) {
          return sendJson(res, 400, { ok: false, error: '费曼回答至少需要 4 个字' }, cors);
        }
        const referenceNote = String(art.note || art.questTitle || art.title || '');
        grade = gradeFeynmanOffline({
          title: String(art.questTitle || art.title || ''),
          note: referenceNote,
          userAnswer: answer,
        });
        rating = grade.passed ? (grade.score >= 85 ? 4 : 3) : 1;
      } else {
        const rawRating = Number(body.rating);
        if (!Number.isInteger(rawRating) || rawRating < 1 || rawRating > 4) {
          return sendJson(res, 400, { ok: false, error: 'rating 必须为 1..4 的整数' }, cors);
        }
        rating = rawRating;
      }

      const recall = GROWTH.completeRecall(artifactId, {
        remembered: rating >= 3,
        rating,
        allowMultiple: true,
      });
      if (!recall || !recall.ok) {
        return sendJson(res, 400, { ok: false, error: (recall && recall.error) || 'recall_failed' }, cors);
      }
      if (reviewId) {
        seenStudyReviewIds.add(reviewId);
        if (seenStudyReviewIds.size > 1000) {
          const first = seenStudyReviewIds.values().next().value;
          if (first) seenStudyReviewIds.delete(first);
        }
      }
      const reviewSummary = `随身${mode === 'feynman' ? '费曼' : 'FSRS'}复习「${art.questTitle || art.title || artifactId}」（评分 ${rating}/4）`;
      HEALTH.recordOk('mobileStudy', reviewSummary, '手机碎片学习');
      if (typeof emitSystemPulse === 'function') {
        emitSystemPulse('mobile_study_review', reviewSummary, { priority: 'low', userInitiated: true, artifactId, mode, rating });
      }
      if (MOBILE && typeof MOBILE.publishQuota === 'function') {
        MOBILE.publishQuota().catch((err) => HEALTH.recordError('mobile', err, '手机复习同步'));
      }
      return sendJson(res, 200, {
        ok: true,
        duplicate: false,
        reviewId,
        artifactId,
        mode,
        rating,
        grade,
        recall: {
          alreadyDone: !!recall.alreadyDone,
          rewardExp: Number(recall.rewardExp || 0),
          stabilityDays: recall.stabilityDays != null ? recall.stabilityDays : null,
        },
      }, cors);
    }

    // 5.1 跨设备任务接续（手机记录卡点/疑问 → 自动写入电脑当前项目；汇报微任务进展与专注态）
    if (url === '/api/mobile/task-handoff' && req.method === 'POST') {
      if (!originOk(req, port) && !tokenOk(req, AGENT.lanToken)) {
        return sendJson(res, 403, { ok: false, msg: '需要本机调用或 Bearer Token' }, cors);
      }
      const body = await readBody(req, 16 * 1024);
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        return sendJson(res, 400, { ok: false, error: '请求体必须为 JSON 对象' }, cors);
      }
      const action = String(body.action || '').trim();
      if (!['report_blocker', 'complete_micro', 'sync_focus'].includes(action)) {
        return sendJson(res, 400, { ok: false, error: 'action 必须为 report_blocker / complete_micro / sync_focus' }, cors);
      }
      const text = String(body.text || '').trim().slice(0, 240);
      if ((action === 'report_blocker' || action === 'complete_micro') && !text) {
        return sendJson(res, 400, { ok: false, error: 'text 不能为空' }, cors);
      }
      let durationMin;
      if (action === 'sync_focus') {
        const hasDur = body.durationMin !== undefined && body.durationMin !== null && body.durationMin !== '';
        const parsedDur = hasDur ? Number(body.durationMin) : 10;
        if (!Number.isInteger(parsedDur) || parsedDur < 1 || parsedDur > 120) {
          return sendJson(res, 400, { ok: false, error: 'durationMin 必须为 1..120 的整数' }, cors);
        }
        durationMin = parsedDur;
      }
      const projectCtx = PROJECTS && typeof PROJECTS.getActiveResumeContext === 'function'
        ? PROJECTS.getActiveResumeContext()
        : null;
      const targetProjectId = String(body.projectId ?? projectCtx?.projectId ?? '').trim();
      let updatedProject = false;
      if (targetProjectId && PROJECTS && typeof PROJECTS.updateCheckpoint === 'function') {
        const patch = action === 'report_blocker'
          ? { currentBlocker: text }
          : (action === 'complete_micro' ? { lastProgress: `手机微任务完成：${text}` } : null);
        if (patch) {
          const up = PROJECTS.updateCheckpoint(targetProjectId, patch);
          updatedProject = !!(up && up.ok);
        }
      }
      const focusTitle = String(body.title || text || '随身专注').slice(0, 80);
      if (action === 'sync_focus' && typeof onMobileFocus === 'function') {
        onMobileFocus({ title: focusTitle, projectId: targetProjectId, durationMin, nowMs: Date.now() });
      }
      const summary = action === 'report_blocker'
        ? `手机记录卡点：${text}`
        : (action === 'complete_micro' ? `手机完成微任务：${text}` : `手机专注接续：${focusTitle}（${durationMin} 分钟）`);
      HEALTH.recordOk('mobileHandoff', summary, '跨端任务接续');
      if (typeof emitSystemPulse === 'function') {
        emitSystemPulse('mobile_handoff', summary, {
          priority: action === 'report_blocker' ? 'high' : 'low',
          userInitiated: true,
          action,
          projectId: targetProjectId,
        });
      }
      if (MOBILE && typeof MOBILE.publishQuota === 'function') {
        MOBILE.publishQuota().catch((err) => HEALTH.recordError('mobile', err, '跨端任务接续同步'));
      }
      return sendJson(res, 200, {
        ok: true,
        action,
        projectId: targetProjectId,
        updatedProject,
        durationMin,
        summary,
      }, cors);
    }
  
    // 9) 局域网 OTA 扫码下载/更新 Android APK（手机端 & 手表端）
    if (url === '/api/mobile/apk-info' && req.method === 'GET') {
      const lanIp = detectBestLanIp();
      const lanUrl = `http://${lanIp}:${port}`;
      let mob;
      let wat;
      try {
        mob = findLatestApk(projectRoot, 'mobile');
        wat = findLatestApk(projectRoot, 'watch');
      } catch (error) {
        const code = error.code || 'UNKNOWN';
        console.warn(`[apk] catalog read failed (${code})`);
        return sendJson(res, 500, { ok: false, error: '无法读取 APK 构建目录', code }, cors);
      }
      return sendJson(res, 200, {
        ok: true,
        lanUrl,
        mobile: mob ? {
          available: true,
          filename: mob.filename,
          sizeKb: mob.sizeKb,
          updatedAt: mob.updatedAt,
          downloadUrl: `${lanUrl}/download/mobile.apk`,
        } : { available: false },
        watch: wat ? {
          available: true,
          filename: wat.filename,
          sizeKb: wat.sizeKb,
          updatedAt: wat.updatedAt,
          downloadUrl: `${lanUrl}/download/watch.apk`,
        } : { available: false },
      }, cors);
    }
  
    if ((url === '/download/mobile.apk' || url === '/download/watch.apk') && (req.method === 'GET' || req.method === 'HEAD')) {
      const kind = url.includes('watch') ? 'watch' : 'mobile';
      let apk;
      try {
        apk = findLatestApk(projectRoot, kind);
      } catch (error) {
        const code = error.code || 'UNKNOWN';
        console.warn(`[apk] ${kind} lookup failed (${code})`);
        return sendJson(res, 500, { ok: false, error: '无法读取 APK 构建目录', code }, cors);
      }
      if (!apk) {
        return sendJson(res, 404, { ok: false, error: `未找到可用的 ${kind} APK 文件` }, cors);
      }
      const headers = {
        'Content-Type': 'application/vnd.android.package-archive',
        'Content-Length': apk.sizeBytes,
        'Content-Disposition': `attachment; filename="${apk.filename}"`,
        'Cache-Control': 'no-store',
      };
      if (req.method === 'HEAD') {
        res.writeHead(200, headers);
        res.end();
        return true;
      }
      const stream = createReadStream(apk.path);
      stream.once('open', () => {
        res.writeHead(200, headers);
        stream.pipe(res);
      });
      stream.once('error', (error) => {
        const code = error.code || 'UNKNOWN';
        console.warn(`[apk] ${kind} read failed (${code})`);
        if (res.headersSent) res.destroy();
        else sendJson(res, 500, { ok: false, error: '无法读取 APK 文件', code }, cors);
      });
      return true;
    }
    // #5 手机浏览器免装包扫码即用：局域网拍照直传 PC 本地多模态识图入库
    if (url === '/mobile-snap' && req.method === 'GET') {
      const u = new URL(req.url, 'http://127.0.0.1');
      const pairToken = String(u.searchParams.get('pairToken') || '');
      if (!pendingPairTokens.has(pairToken) || pendingPairTokens.get(pairToken) <= Date.now()) {
        res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('invalid or missing token');
        return true;
      }
      const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"/>
  <title>StudyGuard 4.0 · 拍照入库</title>
  <style>
  :root{color-scheme:light dark;--bg:#f5f4ef;--surface:#fff;--ink:#18181b;--muted:#62626b;--line:rgba(24,24,27,.12);--gold:#8b5f18;--gold-soft:rgba(184,138,62,.14)}
  @media(prefers-color-scheme:dark){:root{--bg:#101012;--surface:#1a1a1e;--ink:#f4f2ec;--muted:#8b8a92;--line:rgba(244,242,236,.12);--gold:#d9b36c;--gold-soft:rgba(217,179,108,.16)}}
  *{box-sizing:border-box}
  body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC",sans-serif;background:var(--bg);color:var(--ink);margin:0;padding:calc(20px + env(safe-area-inset-top)) 16px calc(24px + env(safe-area-inset-bottom))}
  .card{background:var(--surface);border:1px solid var(--line);border-radius:16px;padding:20px;box-shadow:0 10px 30px rgba(0,0,0,.08);max-width:460px;margin:0 auto}
  .tag{display:inline-block;font-size:11px;font-weight:600;color:var(--gold);background:var(--gold-soft);padding:2px 8px;border-radius:6px;margin-bottom:8px}
  .drop{display:block;border:1.5px dashed var(--line);border-radius:12px;padding:14px;text-align:center;margin-top:12px;cursor:pointer}
  #preview{display:none;width:100%;max-height:220px;object-fit:contain;border-radius:10px;margin-top:10px;border:1px solid var(--line)}
  input[type=text],button{width:100%;padding:12px;border-radius:10px;font-size:15px;margin-top:10px}
  input[type=text]{border:1px solid var(--line);background:var(--bg);color:var(--ink)}
  button{background:var(--ink);color:var(--bg);border:0;font-weight:600;cursor:pointer}
  button:disabled{opacity:.5;cursor:wait}
  .muted{font-size:13px;color:var(--muted);line-height:1.55}
  </style></head>
  <body><div class="card">
  <span class="tag">STUDYGUARD 4.0 · 零云端上传</span>
  <h2 style="margin:0 0 6px;font-size:18px">纸质书 / 白板拍照入库</h2>
  <div class="muted">照片仅在局域网内传给本机 PC 本地视觉模型，自动转为结构化 Markdown 写入 Obsidian 并加入 FSRS-6 复习池。</div>
  <label class="drop">点击拍照或从相册选图<input id="file" type="file" accept="image/*" capture="environment" style="display:none"/></label>
  <img id="preview" alt="照片预览"/>
  <input id="hint" type="text" placeholder="可选：补充章节/主题提示（如：系统设计第3章）"/>
  <button id="go">上传给 PC 本地 AI 识图入库</button>
  <div id="msg" class="muted" style="margin-top:12px"></div>
  </div>
  <script>
  let TOKEN = '';
  fetch('/api/mobile/complete-pair',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({pairToken:${JSON.stringify(pairToken)}})}).then(r=>r.json()).then(j=>{if(j.ok)TOKEN=j.token;else document.getElementById('msg').textContent=j.error||'配对失败，请重新扫码';}).catch(()=>{});
  document.getElementById('file').addEventListener('change',(e)=>{const f=e.target.files&&e.target.files[0];const p=document.getElementById('preview');if(f){p.src=URL.createObjectURL(f);p.style.display='block';}else{p.style.display='none';}});
  function compress(file){return new Promise((res,rej)=>{const img=new Image();img.onload=()=>{const max=1280;let w=img.width,h=img.height;if(w>max||h>max){const r=Math.min(max/w,max/h);w=Math.round(w*r);h=Math.round(h*r);}const c=document.createElement('canvas');c.width=w;c.height=h;c.getContext('2d').drawImage(img,0,0,w,h);res(c.toDataURL('image/jpeg',0.82));};img.onerror=rej;img.src=URL.createObjectURL(file);});}
  document.getElementById('go').onclick=async()=>{const btn=document.getElementById('go');const f=document.getElementById('file').files[0];const m=document.getElementById('msg');if(!TOKEN){m.textContent='配对码已过期或无效，请重新扫码';return;}if(!f){m.textContent='请先拍照或选择一张图片';return;}btn.disabled=true;btn.textContent='压缩并识图中…';m.textContent='正在压缩并传送给 PC 本地视觉模型…';try{const dataUrl=await compress(f);const r=await fetch('/api/ai/vision-note',{method:'POST',headers:{'Content-Type':'application/json','Authorization':'Bearer '+TOKEN},body:JSON.stringify({imageDataUrl:dataUrl,hint:document.getElementById('hint').value,folder:'手机拍照摘录'})});const j=await r.json();m.textContent=j.ok?('入库成功：《'+j.note.title+'》已写入 Obsidian 并生成费曼考题！'):('入库失败：'+(j.error||j.msg||'请重试'));}catch(e){m.textContent='错误：'+e.message;}finally{btn.disabled=false;btn.textContent='上传给 PC 本地 AI 识图入库';}};
  </script></body></html>`;
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(html);
      return true;
    }
  

  return false;
}
