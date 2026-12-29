// StudyGuard 微内核插件注册表与路由总线
// 统一管理可选能力插件的注册、启停持久化、HTTP 路由门控与生命周期回收。

import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { sendJson, writeFileAtomicUtf8 } from './http-utils.mjs';

const VALID_ID_RE = /^[a-z0-9][a-z0-9_-]{1,39}$/;
const VALID_CATEGORIES = new Set(['sensor', 'ai', 'integration']);

function readPersistedState(statePath) {
  if (!existsSync(statePath)) return {};
  const raw = JSON.parse(readFileSync(statePath, 'utf8'));
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Invalid plugins.json: expected JSON object');
  }
  for (const [id, rec] of Object.entries(raw)) {
    if (!rec || typeof rec !== 'object' || Array.isArray(rec) || typeof rec.enabled !== 'boolean') {
      throw new Error(`Invalid plugins.json entry for "${id}": enabled must be boolean`);
    }
  }
  return raw;
}

export function createPluginKernel({ dataDir, onChange = null, autoActivate = true } = {}) {
  if (typeof dataDir !== 'string' || !dataDir.trim()) {
    throw new TypeError('createPluginKernel requires a non-empty dataDir');
  }
  if (onChange !== null && typeof onChange !== 'function') {
    throw new TypeError('createPluginKernel onChange must be a function or null');
  }
  if (typeof autoActivate !== 'boolean') {
    throw new TypeError('createPluginKernel autoActivate must be a boolean');
  }

  const statePath = path.join(dataDir, 'plugins.json');
  const plugins = new Map();
  let persisted = readPersistedState(statePath);
  let activated = autoActivate;
  let disposed = false;

  function saveState() {
    const out = {};
    for (const [id, entry] of plugins.entries()) {
      out[id] = { enabled: entry.enabled };
    }
    writeFileAtomicUtf8(statePath, JSON.stringify(out, null, 2));
  }

  function register(plugin) {
    if (!plugin || typeof plugin !== 'object' || Array.isArray(plugin)) {
      throw new TypeError('Plugin descriptor must be an object');
    }
    const id = String(plugin.id || '').trim();
    if (!VALID_ID_RE.test(id)) {
      throw new TypeError(`Invalid plugin id: ${id}`);
    }
    if (plugins.has(id)) {
      throw new Error(`Duplicate plugin id: ${id}`);
    }
    const name = String(plugin.name || '').trim();
    if (!name) {
      throw new TypeError(`Plugin "${id}" requires a non-empty name`);
    }
    const category = String(plugin.category || '').trim();
    if (!VALID_CATEGORIES.has(category)) {
      throw new TypeError(`Plugin "${id}" has invalid category: ${category}`);
    }
    if (plugin.defaultEnabled !== undefined && typeof plugin.defaultEnabled !== 'boolean') {
      throw new TypeError(`Plugin "${id}" defaultEnabled must be a boolean`);
    }
    for (const hook of ['matchesRoute', 'handleRoute', 'onEnable', 'onDisable', 'getStatus', 'dispose']) {
      if (plugin[hook] != null && typeof plugin[hook] !== 'function') {
        throw new TypeError(`Plugin "${id}" ${hook} must be a function`);
      }
    }

    const defaultEnabled = plugin.defaultEnabled !== undefined ? plugin.defaultEnabled : true;
    const saved = persisted[id];
    const enabled = saved ? saved.enabled : defaultEnabled;

    const entry = {
      id,
      name,
      description: String(plugin.description || '').trim(),
      category,
      uiSlots: Array.isArray(plugin.uiSlots) ? plugin.uiSlots.map(String) : [],
      enabled,
      active: false,
      epoch: 0,
      plugin,
    };
    plugins.set(id, entry);
    if (activated && enabled) {
      if (typeof plugin.onEnable === 'function') plugin.onEnable();
      entry.active = true;
    }
    return entry;
  }

  function activate() {
    if (activated) return;
    activated = true;
    for (const entry of plugins.values()) {
      if (entry.enabled && !entry.active) {
        if (typeof entry.plugin.onEnable === 'function') entry.plugin.onEnable();
        entry.active = true;
      }
    }
  }

  function requireEntry(id) {
    const key = String(id || '').trim();
    const entry = plugins.get(key);
    if (!entry) {
      throw new Error(`Unknown plugin id: ${key}`);
    }
    return entry;
  }

  function isEnabled(id) {
    return requireEntry(id).enabled;
  }

  function getService(id) {
    const entry = requireEntry(id);
    if (disposed || !entry.enabled || (activated && !entry.active)) return null;
    return entry.plugin.service ?? null;
  }

  function getPluginGuard(id) {
    const entry = requireEntry(id);
    const capturedEpoch = entry.epoch;
    return () => !disposed && entry.enabled && (!activated || entry.active) && entry.epoch === capturedEpoch;
  }

  function applyEnabled(id, enabled) {
    if (typeof enabled !== 'boolean') {
      throw new TypeError('setEnabled requires a boolean enabled flag');
    }
    const entry = requireEntry(id);
    const needsTransition = entry.enabled !== enabled || Boolean(entry.fault) || (activated && entry.active !== enabled);
    if (needsTransition) {
      const prevEnabled = entry.enabled;
      const prevActive = entry.active;
      entry.enabled = enabled;
      entry.epoch += 1;
      try {
        if (activated) {
          if (enabled && !entry.active) {
            if (typeof entry.plugin.onEnable === 'function') entry.plugin.onEnable();
            entry.active = true;
          } else if (!enabled && entry.active) {
            if (typeof entry.plugin.onDisable === 'function') entry.plugin.onDisable();
            entry.active = false;
          }
        }
        saveState();
        entry.fault = '';
      } catch (err) {
        let restoredActive = prevActive;
        let rollbackMsg = '';
        if (activated && enabled && !prevActive && entry.active && typeof entry.plugin.onDisable === 'function') {
          try {
            entry.plugin.onDisable();
            restoredActive = false;
          } catch (rollbackErr) {
            rollbackMsg = (rollbackErr && rollbackErr.message) || String(rollbackErr);
            console.error(`[plugin-kernel] rollback onDisable failed for ${entry.id}:`, rollbackErr);
            restoredActive = true;
          }
        } else if (activated && !enabled && prevActive && !entry.active && typeof entry.plugin.onEnable === 'function') {
          try {
            entry.plugin.onEnable();
            restoredActive = true;
          } catch (rollbackErr) {
            rollbackMsg = (rollbackErr && rollbackErr.message) || String(rollbackErr);
            console.error(`[plugin-kernel] rollback onEnable failed for ${entry.id}:`, rollbackErr);
            restoredActive = false;
          }
        }
        entry.enabled = prevEnabled;
        entry.active = restoredActive;
        entry.fault = (activated && entry.active !== entry.enabled) ? (rollbackMsg || (err && err.message) || 'rollback_failed') : '';
        entry.epoch += 1;
        throw err;
      }
      if (typeof onChange === 'function') {
        onChange({ id: entry.id, enabled: entry.enabled, capabilities: capabilities() });
      }
    }
    return entry;
  }

  function setEnabled(id, enabled) {
    return describeEntrySync(applyEnabled(id, enabled));
  }

  function reload() {
    persisted = readPersistedState(statePath);
    for (const entry of plugins.values()) {
      const saved = persisted[entry.id];
      const nextEnabled = saved ? saved.enabled : (entry.plugin.defaultEnabled !== undefined ? entry.plugin.defaultEnabled : true);
      if (entry.enabled !== nextEnabled) {
        entry.enabled = nextEnabled;
        entry.epoch += 1;
        if (activated) {
          if (nextEnabled && !entry.active) {
            if (typeof entry.plugin.onEnable === 'function') entry.plugin.onEnable();
            entry.active = true;
          } else if (!nextEnabled && entry.active) {
            if (typeof entry.plugin.onDisable === 'function') entry.plugin.onDisable();
            entry.active = false;
          }
        }
      }
    }
    if (typeof onChange === 'function') {
      onChange({ id: '*', enabled: true, capabilities: capabilities() });
    }
    return capabilities();
  }

  function describeEntrySync(entry) {
    return {
      id: entry.id,
      name: entry.name,
      description: entry.description,
      category: entry.category,
      enabled: entry.enabled,
      active: entry.active,
      fault: entry.fault || '',
      uiSlots: entry.uiSlots.slice(),
      status: null,
    };
  }

  async function describeEntryAsync(entry) {
    let status = null;
    if (typeof entry.plugin.getStatus === 'function') {
      status = await entry.plugin.getStatus(entry.enabled);
    }
    return {
      id: entry.id,
      name: entry.name,
      description: entry.description,
      category: entry.category,
      enabled: entry.enabled,
      active: entry.active,
      fault: entry.fault || '',
      uiSlots: entry.uiSlots.slice(),
      status,
    };
  }

  function list() {
    return [...plugins.values()].map(describeEntrySync);
  }

  async function listAsync() {
    return Promise.all([...plugins.values()].map(describeEntryAsync));
  }

  function capabilities() {
    const map = {};
    for (const [id, entry] of plugins.entries()) {
      map[id] = entry.enabled;
    }
    return map;
  }

  async function route(req, res, ctx) {
    const url = ctx && ctx.url;
    for (const entry of plugins.values()) {
      if (typeof entry.plugin.matchesRoute !== 'function') continue;
      if (!entry.plugin.matchesRoute(url, req.method)) continue;
      if (disposed || !entry.enabled || (activated && !entry.active)) {
        sendJson(res, 503, {
          ok: false,
          error: 'plugin_disabled',
          pluginId: entry.id,
          msg: `能力插件「${entry.name}」当前已关闭，请在插件管理中启用。`,
        }, ctx.cors || {});
        return true;
      }
      if (typeof entry.plugin.handleRoute === 'function') {
        const reqEpoch = entry.epoch;
        const isPluginActive = () => !disposed && entry.enabled && (!activated || entry.active) && entry.epoch === reqEpoch;
        const handled = await entry.plugin.handleRoute(req, res, { ...ctx, isPluginActive });
        if (handled) return true;
      }
    }
    return false;
  }

  async function handleKernelRoutes(req, res, { url, port, cors, isLoopback = true, originOk, readBody }) {
    if (url === '/api/plugins' && req.method === 'GET') {
      if (!isLoopback || !originOk(req, port)) {
        sendJson(res, 403, { ok: false, error: 'forbidden_origin', msg: '只接受本机调用' }, cors);
        return true;
      }
      const items = await listAsync();
      sendJson(res, 200, { ok: true, plugins: items, capabilities: capabilities() }, { ...cors, 'Cache-Control': 'no-store' });
      return true;
    }
    if (url === '/api/plugins/toggle' && req.method === 'POST') {
      const headers = { ...cors, 'Cache-Control': 'no-store' };
      const ct = String((req.headers && req.headers['content-type']) || '');
      const hasOrigin = Boolean(req.headers && req.headers.origin);
      if (!isLoopback || !hasOrigin || !originOk(req, port) || !/^application\/json(?:;|$)/i.test(ct)) {
        sendJson(res, 403, { ok: false, error: 'forbidden_origin', msg: '只接受本机工作台 JSON 调用' }, headers);
        return true;
      }
      const body = await readBody(req);
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        sendJson(res, 400, { ok: false, error: 'invalid_plugin_toggle', msg: '请求体必须是 JSON 对象' }, headers);
        return true;
      }
      const id = String(body.id || '').trim();
      if (!plugins.has(id) || typeof body.enabled !== 'boolean') {
        sendJson(res, 400, { ok: false, error: 'invalid_plugin_toggle', msg: '无效的插件 ID 或开关状态' }, headers);
        return true;
      }
      applyEnabled(id, body.enabled);
      const items = await listAsync();
      const updated = items.find((p) => p.id === id) || null;
      sendJson(res, 200, {
        ok: true,
        plugin: updated,
        plugins: items,
        capabilities: capabilities(),
      }, headers);
      return true;
    }
    return false;
  }

  function dispose() {
    disposed = true;
    activated = false;
    for (const entry of plugins.values()) {
      entry.epoch += 1;
      entry.active = false;
      if (typeof entry.plugin.dispose === 'function') {
        entry.plugin.dispose();
      }
    }
  }

  return {
    register,
    activate,
    isEnabled,
    getService,
    getPluginGuard,
    setEnabled,
    reload,
    list,
    listAsync,
    capabilities,
    route,
    handleKernelRoutes,
    dispose,
  };
}
