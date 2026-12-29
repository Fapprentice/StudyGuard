// 能力插件：多引擎 AI 与本地模型中枢（ai-engine）
// 托管 /api/ai/cloud-chat、/api/ai/cli-agents 及 /api/ai/* 门控；关闭插件时停止托管/本机模型进程。

import { isAllowedLoopbackHost, sendJson } from './http-utils.mjs';

export function createAiHubPlugin({
  localAiRuntime,
  cloudChat,
  cliAgents,
  getLocalModelCfg = null,
  CloudInputError = null,
  CliAgentInputError = null,
  handleAiRoute = null,
  log = null,
}) {
  if (!localAiRuntime || typeof localAiRuntime.getStatus !== 'function' || typeof localAiRuntime.stop !== 'function') {
    throw new TypeError('createAiHubPlugin requires localAiRuntime with getStatus() and stop()');
  }
  if (!cloudChat || typeof cloudChat.status !== 'function') {
    throw new TypeError('createAiHubPlugin requires cloudChat');
  }
  if (!cliAgents || typeof cliAgents.status !== 'function') {
    throw new TypeError('createAiHubPlugin requires cliAgents');
  }
  if (getLocalModelCfg !== null && typeof getLocalModelCfg !== 'function') {
    throw new TypeError('createAiHubPlugin getLocalModelCfg must be a function or null');
  }

  function stopLocalRuntime() {
    const mcfg = typeof getLocalModelCfg === 'function' ? getLocalModelCfg() : null;
    Promise.resolve(localAiRuntime.stop(mcfg, { managedOnly: true })).catch((err) => {
      if (typeof log === 'function') log('AI-PLUGIN-WARN', '', (err && err.message) || String(err));
      else console.error('[plugin-ai-hub] stop failed:', err);
    });
  }

  return {
    id: 'ai-engine',
    name: '多引擎 AI 与本地模型',
    description: '统一接入本机 LLM（Ollama / LM Studio / llama.cpp）、云端模型与本机 CLI Agent。',
    category: 'ai',
    uiSlots: ['deskAi', 'deskCloud'],
    service: { localAiRuntime, cloudChat, cliAgents },

    async getStatus(enabled) {
      if (!enabled) return { state: 'disabled', label: '插件已关闭（仅保留离线内核）' };
      const cloud = cloudChat.status();
      let rt = null;
      try {
        const mcfg = typeof getLocalModelCfg === 'function' ? getLocalModelCfg() : null;
        rt = await localAiRuntime.getStatus(mcfg);
      } catch (err) {
        if (typeof log === 'function') log('AI-PLUGIN-STATUS-WARN', '', (err && err.message) || String(err));
        else console.warn('[plugin-ai-hub] getStatus failed:', err);
      }
      const parts = [];
      if (rt && (rt.running || rt.reachable)) parts.push('本地已运行');
      if (cloud && cloud.configured) parts.push('云端已配置');
      return {
        state: parts.length ? 'active' : 'standby',
        label: parts.length ? parts.join(' · ') : '待机（按需启动本地或配置云端）',
      };
    },

    onDisable() {
      stopLocalRuntime();
    },

    dispose() {
      stopLocalRuntime();
    },

    matchesRoute(url) {
      return typeof url === 'string' && url.startsWith('/api/ai/');
    },

    async handleRoute(req, res, ctx) {
      const { url, port, cors, isLoopback, originOk, readBody, isPluginActive = null } = ctx;
      const sendDisabled = (headers) => sendJson(res, 503, {
        ok: false,
        error: 'plugin_disabled',
        pluginId: 'ai-engine',
        msg: '能力插件「多引擎 AI 与本地模型」当前已关闭，请在插件管理中启用。',
      }, headers);
      if (url === '/api/ai/cloud-chat') {
        const headers = { ...cors, 'Cache-Control': 'no-store' };
        if (!isLoopback || !originOk(req, port) || !isAllowedLoopbackHost(req.headers && req.headers.host, port)) {
          sendJson(res, 403, { ok: false, error: '只接受本机调用' }, headers);
          return true;
        }
        try {
          if (req.method === 'GET') {
            sendJson(res, 200, cloudChat.status(), headers);
            return true;
          }
          if (req.method !== 'POST' || !req.headers.origin || !/^application\/json(?:;|$)/i.test(String(req.headers['content-type'] || ''))) {
            sendJson(res, 403, { ok: false, error: '请从本机设置面板操作' }, headers);
            return true;
          }
          const body = await readBody(req, 96000);
          if (typeof isPluginActive === 'function' && !isPluginActive()) {
            sendDisabled(headers);
            return true;
          }
          const result = await cloudChat.run(body);
          sendJson(res, 200, result, headers);
          return true;
        } catch (err) {
          const invalid = CloudInputError && err instanceof CloudInputError;
          const error = invalid ? err.message : err.name === 'TimeoutError' ? '云端请求超时' : '云端设置或连接失败，请检查服务和本机密钥存储';
          sendJson(res, invalid ? 400 : 502, { ok: false, error }, headers);
          return true;
        }
      }

      if (url === '/api/ai/cli-agents') {
        const headers = { ...cors, 'Cache-Control': 'no-store' };
        if (!isLoopback || !originOk(req, port) || !isAllowedLoopbackHost(req.headers && req.headers.host, port)) {
          sendJson(res, 403, { ok: false, error: '只接受本机调用' }, headers);
          return true;
        }
        try {
          if (req.method === 'GET') {
            const parsedUrl = new URL(req.url, 'http://127.0.0.1');
            const refresh = parsedUrl.searchParams.get('refresh') === '1';
            sendJson(res, 200, cliAgents.status({ refresh }), headers);
            return true;
          }
          if (req.method !== 'POST' || !req.headers.origin || !/^application\/json(?:;|$)/i.test(String(req.headers['content-type'] || ''))) {
            sendJson(res, 403, { ok: false, error: '请从本机设置面板操作' }, headers);
            return true;
          }
          const body = await readBody(req, 64000);
          if (typeof isPluginActive === 'function' && !isPluginActive()) {
            sendDisabled(headers);
            return true;
          }
          const result = await cliAgents.run(body);
          sendJson(res, 200, result, headers);
          return true;
        } catch (err) {
          const invalid = CliAgentInputError && err instanceof CliAgentInputError;
          sendJson(res, invalid ? 400 : 502, { ok: false, error: err.message || '本机 Agent 操作失败' }, headers);
          return true;
        }
      }

      if (typeof handleAiRoute === 'function') {
        return handleAiRoute(req, res, ctx);
      }
      return false;
    },
  };
}
