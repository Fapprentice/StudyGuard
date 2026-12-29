// 浏览器页面分类状态、计费倍率计算、模型配置与注意力残留监测引擎
// pagestate.json 使用 writeFileAtomic 原子落盘，防止进程强杀时截断。

import { statSync } from 'node:fs';
import { modelCfgOf } from './brain.mjs';
import {
  classifyPage,
  setOverride as setPageOverride,
  isBrowserProc,
  warmupT2,
  testModel,
  resolveT2,
  PROVIDERS,
  DEFAULT_PAGE_CFG,
} from './pagebrain.mjs';

export function maskKey(k) {
  const s = String(k || '');
  if (!s) return '';
  if (s.startsWith('${')) return s;
  if (s.length <= 10) return '••••';
  return s.slice(0, 4) + '••••' + s.slice(-4);
}

export function createPageEngine(deps) {
  if (!deps || typeof deps !== 'object') {
    throw new TypeError('createPageEngine requires a dependencies object');
  }
  if (typeof deps.pageStatePath !== 'string' || !deps.pageStatePath.trim()) {
    throw new TypeError('createPageEngine requires a non-empty pageStatePath');
  }
  if (typeof deps.cfgPath !== 'string' || !deps.cfgPath.trim()) {
    throw new TypeError('createPageEngine requires a non-empty cfgPath');
  }
  const requiredFns = [
    'getPageCfg', 'setPageCfg', 'getChargeCfg', 'setChargeCfg', 'mergeCharge',
    'setCfg', 'onCfgSaved', 'unprotectCfgSecrets', 'norm', 'readJson', 'writeFileAtomic',
    'getValidTime', 'getGrowth', 'emitSystemPulse', 'log',
  ];
  for (const name of requiredFns) {
    if (typeof deps[name] !== 'function') {
      throw new TypeError(`createPageEngine requires function dependency: ${name}`);
    }
  }
  if (deps.isAiEnabled !== undefined && typeof deps.isAiEnabled !== 'function') {
    throw new TypeError('createPageEngine isAiEnabled must be a function');
  }

  const {
    pageStatePath,
    cfgPath,
    getPageCfg,
    setPageCfg,
    getChargeCfg,
    setChargeCfg,
    mergeCharge,
    setCfg,
    onCfgSaved,
    unprotectCfgSecrets,
    isAiEnabled = () => true,
    norm,
    readJson,
    writeFileAtomic,
    getValidTime,
    getGrowth,
    emitSystemPulse,
    log,
  } = deps;

  const attentionLog = [];
  const distractionHits = [];
  let lastAttentionTier = '';
  let lastDistractionAt = 0;
  let lastPageKey = '';

  function recordAttentionTier(tier, urlStr = '') {
    const t = String(tier || '').trim();
    if (t !== 'study' && t !== 'entertain') return;
    const now = Date.now();
    const cutoff = now - 30 * 60_000;
    if (t === 'entertain') {
      lastDistractionAt = now;
      let host = '';
      try { host = new URL(String(urlStr || '')).hostname.replace(/^www\./, '').toLowerCase(); } catch (err) { log('GUARD-WARN', '', (err && err.message) || String(err)); }
      if (host) {
        distractionHits.push({ at: now, host });
        while (distractionHits.length && distractionHits[0].at < cutoff) distractionHits.shift();
        const hostCount = distractionHits.filter((x) => x.host === host).length;
        if (hostCount >= 3) {
          const forged = getGrowth().autoForgeDistractionProtocol(host);
          if (forged && forged.forged && forged.protocol) {
            emitSystemPulse('auto_protocol', `✦ 检测到高频分心源 ${host}，已自动进化铸造定向契约`);
          }
        }
      }
    }
    if (lastAttentionTier && lastAttentionTier !== t) {
      attentionLog.push({ at: now, from: lastAttentionTier, to: t });
      while (attentionLog.length && attentionLog[0].at < cutoff) attentionLog.shift();
    }
    lastAttentionTier = t;
  }

  function attentionSnapshot(now, switches30m, validSec) {
    const validTodayMin = Math.round(validSec / 60);
    const cleanMin = lastDistractionAt > 0 ? Math.round((now - lastDistractionAt) / 60_000) : validTodayMin;
    const score = Math.max(20, Math.min(100, 100 - switches30m * 16));
    if (switches30m >= 4) {
      return {
        status: 'fragmented',
        score,
        switches30m,
        cleanMin,
        label: '注意力残留偏高',
        advice: `近 30 分钟发生 ${switches30m} 次学习/娱乐切换，建议闭目 2 分钟或开启 40Hz 伽马声场清除残留。`,
      };
    }
    if (cleanMin >= 20 && switches30m === 0) {
      return {
        status: 'deep',
        score: 100,
        switches30m: 0,
        cleanMin,
        label: '深度心流护盾',
        advice: `已保持 ${cleanMin} 分钟零娱乐切屏，注意力高度凝聚。`,
      };
    }
    return {
      status: 'steady',
      score,
      switches30m,
      cleanMin,
      label: '注意力平稳',
      advice: switches30m > 0 ? `近 30 分钟切换 ${switches30m} 次，尽量减少任务间跳转。` : '当前专注上下文干净，无明显注意力残留。',
    };
  }

  function getAttentionCoherence() {
    const now = Date.now();
    const cutoff = now - 30 * 60_000;
    while (attentionLog.length && attentionLog[0].at < cutoff) attentionLog.shift();
    return attentionSnapshot(now, attentionLog.length, (getValidTime().summary() || {}).validSec || 0);
  }

  function readPageDb() {
    const p = readJson(pageStatePath, null);
    if (!p) return { byApp: {} };
    if (!p.byApp) return { byApp: { default: p } };
    return p;
  }

  function withFreshness(rec) {
    if (!rec || !rec.at) return null;
    const pageCfg = getPageCfg();
    const ageMs = Date.now() - new Date(rec.at).getTime();
    return { ...rec, ageSec: Math.round(ageMs / 1000), fresh: ageMs >= 0 && ageMs < (Number(pageCfg.staleSec) || 150) * 1000 };
  }

  function readCurrentPages() {
    const pageCfg = getPageCfg();
    const { byApp } = readPageDb();
    return {
      enabled: pageCfg.enabled !== false,
      byApp: Object.fromEntries(Object.entries(byApp).map(([app, rec]) => [app, withFreshness(rec)])),
    };
  }

  function readPage(appName) {
    const db = readPageDb();
    if (appName) {
      const k = norm(appName);
      if (db.byApp[k]) return withFreshness(db.byApp[k]);
      if (db.byApp.default) return withFreshness(db.byApp.default);
      return null;
    }
    let best = null;
    for (const rec of Object.values(db.byApp)) {
      if (!rec || !rec.at) continue;
      if (!best || new Date(rec.at) > new Date(best.at)) best = rec;
    }
    return withFreshness(best);
  }

  // One foreground observation drives charging, enforcement and activity statistics.
  function foregroundUsage(rows) {
    if (!Array.isArray(rows)) throw new TypeError('expected process rows');
    const foreground = rows.find(row => row.fg);
    const result = { foreground, page: null, kind: null, mult: 0 };
    if (!foreground) return result;
    const name = norm(foreground.name);
    const pageCfg = getPageCfg();
    let mult;
    if (isBrowserProc(name, pageCfg)) {
      if (pageCfg.enabled === false) return result;
      const pg = readPage(name);
      if (!pg?.fresh || pg.visible !== true || norm(pg.browser) !== name || !['study','neutral','entertain'].includes(pg.tier)) {
        result.kind = 'unknown';
        return result;
      }
      result.page = pg;
      if (pg.tier !== 'entertain') return result;
      result.kind = 'page';
      mult = pageCfg.weights.entertain;
    } else {
      const charge = getChargeCfg();
      if (charge.enabled === false || !name) return result;
      const rule = charge.rules.find(r => [...(r.match || []), ...(r.aliases || [])].some(m => {
        const key = norm(m);
        return key && (name === key || (r.exact === false && name.includes(key)));
      }));
      if (!rule) return result;
      result.kind = 'app';
      mult = rule.mult;
    }
    if (!Number.isFinite(mult) || mult < 0) throw new RangeError('invalid entertainment multiplier');
    if (foreground.counting) result.mult = mult;
    return result;
  }

  async function handlePage(body) {
    const pageCfg = getPageCfg();
    if (pageCfg.enabled === false) {
      return { ok: true, tier: 'neutral', layer: 'OFF', reasons: ['页面分类已关闭'] };
    }
    const effectivePageCfg = isAiEnabled()
      ? pageCfg
      : { ...pageCfg, t2: { ...(pageCfg.t2 || {}), enabled: false } };
    let r;
    try {
      r = await classifyPage(body, effectivePageCfg);
    } catch (e) {
      r = { tier: 'neutral', score: 0, layer: 'ERR', reasons: ['判定出错：' + String(e.message || e)], host: '' };
    }
    const rec = {
      url: String(body.url || ''),
      title: String(body.title || '').slice(0, 200),
      host: r.host || '',
      tier: r.tier,
      score: r.score,
      layer: r.layer,
      reasons: (r.reasons || []).slice(0, 6),
      ms: r.ms,
      cached: !!r.cached,
      visible: body.visible !== false,
      browser: norm(body.browser || 'default'),
      at: new Date().toISOString(),
    };
    const db = readPageDb();
    db.byApp[rec.browser] = rec;
    writeFileAtomic(pageStatePath, JSON.stringify(db, null, 2));

    const key = rec.host + '|' + rec.tier;
    if (key !== lastPageKey) {
      lastPageKey = key;
      log('PAGE', rec.host, `${rec.tier}（${rec.layer}）${rec.title.slice(0, 40)}`);
    }
    return { ...rec, ok: true };
  }

  function handleVote(body) {
    const r = setPageOverride({ url: body.url, host: body.host, tier: body.tier || null });
    log('PAGE-VOTE', String(body.host || body.url || ''), String(body.tier || '取消标记'));
    return r;
  }

  function pageModelInfo() {
    const pageCfg = getPageCfg();
    const t2 = pageCfg.t2 || {};
    const r = resolveT2(pageCfg);
    return {
      ok: true,
      t2: {
        enabled: t2.enabled !== false,
        provider: r.provider,
        protocol: r.protocol,
        baseUrl: t2.baseUrl || '',
        model: t2.model || '',
        apiKeyMasked: maskKey(t2.apiKey),
        hasKey: r.hasKey,
        keyEnv: (PROVIDERS[r.provider] || {}).keyEnv || '',
        timeoutMs: r.timeoutMs,
        maxTextChars: r.maxTextChars,
        temperature: r.temperature,
      },
      resolved: {
        label: r.label, baseUrl: r.baseUrl, bases: r.bases, model: r.model, local: r.local,
      },
      providers: Object.entries(PROVIDERS).filter(([, p]) => !p.local).map(([key, p]) => ({
        key, label: p.label, protocol: p.protocol, local: false, viaAgent: !!p.viaAgent,
        baseUrl: p.baseUrl, models: p.models || [], keyEnv: p.keyEnv || '', note: p.note || '',
      })),
    };
  }

  function endpointSignature(t2Obj) {
    const r = resolveT2({ t2: t2Obj || {} });
    return JSON.stringify({ provider: r.provider, protocol: r.protocol, bases: r.bases });
  }

  function setPageModel(body = {}) {
    let raw;
    try {
      raw = readJson(cfgPath, null, true);
    } catch (e) {
      return { ok: false, msg: '读取配置失败，拒绝覆盖原配置：' + String(e.message || e) };
    }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return { ok: false, msg: '配置文件结构无效，拒绝覆盖原配置' };
    }
    try {
      unprotectCfgSecrets(raw);
    } catch (e) {
      return { ok: false, msg: '解密现有配置密钥失败：' + String(e.message || e) };
    }
    if (raw.page !== undefined && (!raw.page || typeof raw.page !== 'object' || Array.isArray(raw.page))) {
      return { ok: false, msg: '配置文件 page 结构无效，拒绝覆盖原配置' };
    }
    raw.page = raw.page || {};
    if (raw.page.t2 !== undefined && (!raw.page.t2 || typeof raw.page.t2 !== 'object' || Array.isArray(raw.page.t2))) {
      return { ok: false, msg: '配置文件 page.t2 结构无效，拒绝覆盖原配置' };
    }
    for (const key of ['enabled', 'clearKey']) {
      if (body[key] !== undefined && typeof body[key] !== 'boolean') return { ok: false, msg: key + ' 必须是布尔值' };
    }
    const prevT2 = Object.assign({}, raw.page.t2 || {});
    const t2 = Object.assign({}, prevT2);
    const previousProvider = prevT2.provider;
    const prevSig = endpointSignature(prevT2);

    for (const k of ['enabled', 'provider', 'protocol', 'baseUrl', 'model', 'timeoutMs', 'maxTextChars', 'temperature', 'keepAlive']) {
      if (body[k] !== undefined) t2[k] = body[k];
    }
    if (body.baseUrls !== undefined) {
      if (!Array.isArray(body.baseUrls)) {
        return { ok: false, msg: 'baseUrls 必须是字符串数组' };
      }
      t2.baseUrls = body.baseUrls.map((u) => String(u || '').trim()).filter(Boolean);
    }
    if (body.provider && body.provider !== previousProvider && body.protocol === undefined) t2.protocol = '';
    const providerChanged = body.provider !== undefined && body.provider !== previousProvider;
    if (providerChanged) delete t2.kind;
    if (providerChanged && body.baseUrl === undefined) t2.baseUrl = '';
    const baseUrlChanged = body.baseUrl !== undefined && String(prevT2.baseUrl || '').trim().replace(/\/+$/, '') !== String(t2.baseUrl || '').trim().replace(/\/+$/, '');
    if ((providerChanged || baseUrlChanged) && body.baseUrls === undefined) {
      delete t2.baseUrls;
    }
    const nextSig = endpointSignature(t2);
    const endpointChanged = prevSig !== nextSig || providerChanged || baseUrlChanged;
    if (body.clearKey) {
      t2.apiKey = '';
      t2.disableEnvKey = true;
    } else if (typeof body.apiKey === 'string' && body.apiKey.trim()) {
      t2.apiKey = body.apiKey.trim();
      delete t2.disableEnvKey;
    } else if (endpointChanged) {
      t2.apiKey = '';
      t2.disableEnvKey = true;
    }

    if (resolveT2({ t2 }).local) return { ok: false, msg: '本地模型已禁用，请选择接入的 Agent 或云端模型' };

    // 副脑可能只配置了密钥，实际地址沿用 page.t2。
    for (const brain of [raw.system?.brain, raw.brain]) {
      if (!brain?.apiKey) continue;
      const before = modelCfgOf({ t2: prevT2 }, brain).t2;
      const after = modelCfgOf({ t2 }, brain).t2;
      if (endpointSignature(before) !== endpointSignature(after)) brain.apiKey = '';
    }
    raw.page.t2 = t2;
    try {
      writeFileAtomic(cfgPath, JSON.stringify(raw, null, 2), 'utf8');
    } catch (e) {
      return { ok: false, msg: '写配置失败：' + String(e.message || e) };
    }
    setCfg(raw);
    try { onCfgSaved(statSync(cfgPath).mtimeMs); } catch (err) { log('GUARD-WARN', '', (err && err.message) || String(err)); }
    const nextPage = Object.assign({}, DEFAULT_PAGE_CFG, raw.page);
    setPageCfg(nextPage);
    setChargeCfg(mergeCharge(raw.charge));
    log('PAGE-MODEL', String(t2.provider || ''), `${t2.model || '(预设默认)'}`);
    if (nextPage.enabled !== false && isAiEnabled()) {
      warmupT2(nextPage).catch((err) => log('PAGE-WARMUP-WARN', '', (err && err.message) || String(err)));
    }
    return { ok: true, msg: '已保存，下一次灰区页面就用新模型' };
  }

  async function testPageModel(body = {}, { isActive = null } = {}) {
    if (!isAiEnabled() || (typeof isActive === 'function' && !isActive())) {
      return { ok: false, error: 'plugin_disabled', err: '能力插件「多引擎 AI 与本地模型」当前已关闭，请在插件管理中启用。' };
    }
    const pageCfg = getPageCfg();
    const savedT2 = (pageCfg && pageCfg.t2 && typeof pageCfg.t2 === 'object' && !Array.isArray(pageCfg.t2)) ? pageCfg.t2 : {};
    const patch = Object.assign({}, body.t2 || body || {});
    if (patch.provider && patch.provider !== savedT2.provider && patch.protocol === undefined) patch.protocol = '';
    const providerChanged = patch.provider !== undefined && patch.provider !== savedT2.provider;
    const baseUrlChanged = patch.baseUrl !== undefined && String(savedT2.baseUrl || '').trim().replace(/\/+$/, '') !== String(patch.baseUrl || '').trim().replace(/\/+$/, '');
    const mergedT2 = Object.assign({}, savedT2, patch);
    if (providerChanged) delete mergedT2.kind;
    if (providerChanged && patch.baseUrl === undefined) delete mergedT2.baseUrl;
    if ((providerChanged || baseUrlChanged) && patch.baseUrls === undefined) {
      delete mergedT2.baseUrls;
    }
    const endpointChanged = endpointSignature(savedT2) !== endpointSignature(mergedT2) || providerChanged || baseUrlChanged;
    if (typeof patch.apiKey === 'string' && patch.apiKey.trim()) {
      mergedT2.apiKey = patch.apiKey.trim();
      delete mergedT2.disableEnvKey;
    } else if (patch.clearKey || endpointChanged) {
      mergedT2.apiKey = '';
      mergedT2.disableEnvKey = true;
    } else {
      mergedT2.apiKey = savedT2.apiKey;
      if (savedT2.disableEnvKey) mergedT2.disableEnvKey = true;
    }
    const merged = Object.assign({}, pageCfg, { t2: mergedT2 });
    return await testModel(merged);
  }

  function resetAttentionResidue() {
    attentionLog.length = 0;
    lastDistractionAt = 0;
  }

  return {
    recordAttentionTier,
    getAttentionCoherence,
    resetAttentionResidue,
    readCurrentPages,
    readPage,
    foregroundUsage,
    handlePage,
    handleVote,
    pageModelInfo,
    setPageModel,
    testPageModel,
  };
}
