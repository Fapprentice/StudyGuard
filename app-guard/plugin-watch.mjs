// 能力插件：小米手表 5 体征与额度同步（watch-sync）
// 托管 /api/watch/* 路由与后台轮询定时器；关闭插件时立即停表并移除感知总线中的手表设备。

import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { sendJson } from './http-utils.mjs';

export function createWatchPlugin({
  watch,
  watchDefault,
  getCfg,
  cfgPath,
  onCfgSaved,
  dataDir,
  secretStore,
  sensorBus = null,
  health = null,
  tokenOk = null,
  getAgentToken = null,
  getLanQuotaPayload = null,
  emitSystemPulse = null,
  writeFileAtomic,
  log,
}) {
  if (!watch || typeof watch.status !== 'function' || typeof watch.sync !== 'function') {
    throw new TypeError('createWatchPlugin requires a valid watch instance');
  }
  if (typeof getCfg !== 'function' || typeof writeFileAtomic !== 'function') {
    throw new TypeError('createWatchPlugin requires getCfg and writeFileAtomic functions');
  }
  if (typeof cfgPath !== 'string' || !cfgPath.trim()) {
    throw new TypeError('createWatchPlugin requires a non-empty cfgPath');
  }
  if (typeof dataDir !== 'string' || !dataDir.trim()) {
    throw new TypeError('createWatchPlugin requires a non-empty dataDir');
  }
  if (typeof log !== 'function') {
    throw new TypeError('createWatchPlugin requires a log function');
  }

  let bootTimer = null;
  let pollTimer = null;
  let lastWatchSync = 0;
  let syncInFlight = false;

  function stopPolling() {
    if (bootTimer) { clearTimeout(bootTimer); bootTimer = null; }
    if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
  }

  function startPolling() {
    stopPolling();
    const tick = () => {
      if (syncInFlight) return;
      const cfg = getCfg();
      const w = (cfg && cfg.watch) || {};
      if (!w.enabled) return;
      const st = watch.status();
      if (st.lanSyncedAt > 0 && Date.now() - st.lanSyncedAt < 10 * 60_000) return;
      const every = Math.max(15, Number(w.pollSec) || 60) * 1000;
      if (Date.now() - lastWatchSync < every) return;
      lastWatchSync = Date.now();
      syncInFlight = true;
      watch.sync()
        .then((r) => { if (!r.ok && r.msg) log('WATCH-SYNC', '', r.msg); })
        .catch((e) => log('WATCH-ERR', '', String((e && e.message) || e)))
        .finally(() => { syncInFlight = false; });
    };
    bootTimer = setTimeout(() => { bootTimer = null; tick(); }, 7000);
    bootTimer.unref();
    pollTimer = setInterval(tick, 5000);
    pollTimer.unref();
  }

  return {
    id: 'watch-sync',
    name: '小米手表 5 体征同步',
    description: '接收手表心率、睡眠、压力、血氧与皮温快照并回推共享月度额度余量。',
    category: 'sensor',
    uiSlots: ['tabWatchBtn', 'vitalPill'],
    service: watch,

    getStatus(enabled) {
      if (!enabled) return { state: 'disabled', label: '插件已关闭' };
      const st = watch.status();
      if (st.lastError) return { state: 'warn', label: st.lastError };
      const vitalLabel = st.hostVitalState && st.hostVitalState.label;
      return {
        state: st.lastSyncAt ? 'active' : 'standby',
        label: st.lastSyncAt ? (vitalLabel || '已同步') : (st.sourceConfigured ? '等待手表同步' : '未配置 Relay'),
      };
    },

    onEnable() {
      startPolling();
    },

    onDisable() {
      stopPolling();
      if (sensorBus && typeof sensorBus.removeDevice === 'function') {
        sensorBus.removeDevice('watch-primary');
      }
      if (health && typeof health.recordOk === 'function') {
        health.recordOk('watch', '插件已关闭', '智能手表体征');
      }
    },

    dispose() {
      stopPolling();
    },

    matchesRoute(url, method) {
      return (url === '/api/watch/status' && method === 'GET')
        || (url === '/api/watch/sync' && method === 'POST')
        || (url === '/api/watch/config' && method === 'POST')
        || (url === '/api/mobile/watch-sync' && method === 'POST')
        || (url === '/api/mobile/jitai-policy' && method === 'GET');
    },

    async handleRoute(req, res, { url, port, cors, originOk, readBody }) {
      const lanAuthed = () => originOk(req, port)
        || (typeof tokenOk === 'function' && typeof getAgentToken === 'function' && tokenOk(req, getAgentToken()));
      if (url === '/api/mobile/watch-sync' && req.method === 'POST') {
        if (!lanAuthed()) {
          sendJson(res, 403, { ok: false, msg: '需要本机来源或有效局域网 Bearer Token' }, cors);
          return true;
        }
        const body = await readBody(req);
        try {
          const result = watch.ingestSnapshot(body);
          if (health && typeof health.recordOk === 'function') {
            health.recordOk('watch', '手表局域网直连同步成功', '智能手表体征');
          }
          if (typeof emitSystemPulse === 'function') emitSystemPulse('watch_synced', '');
          sendJson(res, 200, result, cors);
        } catch (err) {
          const code = err instanceof TypeError || err instanceof RangeError ? 400 : 500;
          sendJson(res, code, { ok: false, error: err.message || String(err) }, cors);
        }
        return true;
      }
      if (url === '/api/mobile/jitai-policy' && req.method === 'GET') {
        if (!lanAuthed()) {
          sendJson(res, 403, { ok: false, msg: '需要本机来源或有效局域网 Bearer Token' }, cors);
          return true;
        }
        const payload = typeof getLanQuotaPayload === 'function' ? getLanQuotaPayload() : {};
        sendJson(res, 200, { ok: true, ...payload }, { ...cors, 'Cache-Control': 'no-store' });
        return true;
      }
      if (url === '/api/watch/status' && req.method === 'GET') {
        sendJson(res, 200, watch.status(), cors);
        return true;
      }
      if (url === '/api/watch/sync' && req.method === 'POST') {
        if (!originOk(req, port)) {
          sendJson(res, 403, { ok: false, msg: '只接受本机调用' }, cors);
          return true;
        }
        const r = await watch.sync();
        sendJson(res, 200, r, cors);
        return true;
      }
      if (url === '/api/watch/config' && req.method === 'POST') {
        if (!originOk(req, port)) {
          sendJson(res, 403, { ok: false, msg: '只接受本机调用' }, cors);
          return true;
        }
        const body = await readBody(req);
        if (!body || typeof body !== 'object' || Array.isArray(body)) {
          sendJson(res, 400, { ok: false, msg: '请求体必须是 JSON 对象' }, cors);
          return true;
        }
        const cfg = getCfg();
        const w = { ...(cfg.watch || watchDefault) };
        if (Object.prototype.hasOwnProperty.call(body, 'enabled')) w.enabled = Boolean(body.enabled);
        if (Object.prototype.hasOwnProperty.call(body, 'device')) w.device = String(body.device || '').trim().slice(0, 60);
        if (Object.prototype.hasOwnProperty.call(body, 'relayBaseUrl')) {
          const raw = String(body.relayBaseUrl || '').trim().replace(/\/+$/, '');
          if (raw) {
            let u;
            try { u = new URL(raw); } catch {
              sendJson(res, 400, { ok: false, msg: 'relay 地址无效' }, cors);
              return true;
            }
            const isLocalHttp = u.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(u.hostname);
            if (u.protocol !== 'https:' && !isLocalHttp) {
              sendJson(res, 400, { ok: false, msg: 'relay 必须使用 HTTPS（本机调试仅允许 http://127.0.0.1 或 http://localhost）' }, cors);
              return true;
            }
          }
          w.relayBaseUrl = raw;
        }
        if (Object.prototype.hasOwnProperty.call(body, 'pollSec')) {
          const n = Number(body.pollSec);
          if (!Number.isFinite(n) || n <= 0) {
            sendJson(res, 400, { ok: false, msg: 'pollSec 必须是正数' }, cors);
            return true;
          }
          w.pollSec = Math.max(15, Math.min(3600, Math.round(n)));
        }
        cfg.watch = w;
        try {
          writeFileAtomic(cfgPath, JSON.stringify(cfg, null, 2), 'utf8');
          if (typeof onCfgSaved === 'function') onCfgSaved(statSync(cfgPath).mtimeMs);
        } catch (e) {
          sendJson(res, 500, { ok: false, msg: '配置写入失败：' + e.message }, cors);
          return true;
        }
        const tokenPath = path.join(dataDir, 'mobile.json');
        if (typeof body.token === 'string' && body.token.trim()) {
          let old = {};
          if (existsSync(tokenPath)) {
            try {
              const parsed = JSON.parse(readFileSync(tokenPath, 'utf8'));
              if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
                throw new Error('mobile.json 结构无效');
              }
              old = parsed;
            } catch (err) {
              sendJson(res, 500, { ok: false, msg: '现有 mobile.json 已损坏，拒绝静默覆盖：' + err.message }, cors);
              return true;
            }
          }
          try {
            const protectedToken = secretStore ? secretStore.encryptString(body.token.trim()) : body.token.trim();
            writeFileAtomic(tokenPath, JSON.stringify({ ...old, pcToken: protectedToken, updatedAt: new Date().toISOString() }, null, 2), 'utf8');
          } catch (e) {
            sendJson(res, 500, { ok: false, msg: 'token 写入失败：' + e.message }, cors);
            return true;
          }
        }
        sendJson(res, 200, { ok: true, status: watch.status() }, cors);
        return true;
      }
      return false;
    },
  };
}
