import { existsSync, readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { tokenizeHybrid } from './memory-store.mjs';

export function redactSensitiveText(value) {
  if (typeof value !== 'string') throw new TypeError('value must be text');
  let text = value;
  const counts = { names: 0, phones: 0, addresses: 0, emails: 0, identityNumbers: 0, urlParameters: 0 };
  const replace = (pattern, label, category) => {
    text = text.replace(pattern, () => {
      counts[category] += 1;
      return `【${label}已脱敏】`;
    });
  };
  replace(/((?:真实)?姓名|联系人|收件人|本人姓名|用户姓名)\s*[:：]?\s*[\u3400-\u9fff]{2,4}/g, '姓名', 'names');
  replace(/(?:我叫|本人叫|我是|本人是|名字是|姓名为|联系人是)\s*[\u3400-\u9fff]{2,4}(?=[，,。；;、！？!?：:]|$)/g, '姓名', 'names');
  replace(/(?<![\u3400-\u9fff])[\u3400-\u9fff]{2,4}(?:先生|女士|小姐|同学)(?![\u3400-\u9fff])/g, '姓名', 'names');
  replace(/(?:详细)?(?:家庭|居住|收件|联系|工作)?(?:地址|住址|居住地|家庭住址)\s*[:：]?\s*[^，,。；;\n]{4,100}/g, '地址', 'addresses');
  replace(/(?:住在|居住于|位于)\s*(?:中国)?[\u3400-\u9fff\d-]{2,30}(?:省|自治区|特别行政区|市|州|地区|盟|区|县|旗|街道|乡|镇|路|街|巷|弄|号|栋|幢|单元|室)[\u3400-\u9fff\d#-]{0,24}/g, '地址', 'addresses');
  replace(/(?<!\d)(?:\d[ -]?){17}[\dXx](?!\d)|(?<!\d)\d{15}(?!\d)/g, '证件号', 'identityNumbers');
  replace(/(?<!\d)(?:\d[ -]?){15,18}\d(?!\d)/g, '证件号', 'identityNumbers');
  replace(/(?<!\d)(?:\+?86[-\s]?)?1[3-9](?:[-\s]?\d){9}(?!\d)/g, '电话', 'phones');
  replace(/(?<!\d)(?:\+?\d{1,3}[-\s]?)?0\d{2,3}[-\s]?\d{7,8}(?:[-\s]分机?\d{1,6})?(?!\d)/g, '电话', 'phones');
  replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '邮箱', 'emails');
  const urls = text.match(/https?:\/\/[^\s，,。；;]+/gi) || [];
  for (const raw of urls) {
    const clean = new URL(raw);
    if (clean.search || clean.hash || clean.username || clean.password) {
      counts.urlParameters += 1;
      clean.search = '';
      clean.hash = '';
      clean.username = '';
      clean.password = '';
    }
    const cleanPath = redactSensitiveText(decodeURIComponent(clean.pathname));
    for (const [key, count] of Object.entries(cleanPath.counts)) counts[key] += count;
    clean.pathname = cleanPath.text;
    text = text.replace(raw, clean.toString());
  }
  return { text, counts };
}

export class BudgetExceededError extends Error {}

export function extractMessageText(messages) {
  if (typeof messages === 'string') return messages;
  if (!Array.isArray(messages)) return '';
  const parts = [];
  for (const m of messages) {
    if (!m) continue;
    if (typeof m.content === 'string') {
      parts.push(m.content);
    } else if (Array.isArray(m.content)) {
      for (const item of m.content) {
        if (item && item.type === 'text' && typeof item.text === 'string') parts.push(item.text);
      }
    }
  }
  return parts.join('\n');
}

export function sensitive(text) {
  const raw = typeof text === 'string' ? text : extractMessageText(text);
  return /密码|密钥|身份证|银行卡|私钥|验证码|password|bearer\s|sk-[\w-]{10,}|ghp_[\w]{20,}|github_pat_[\w_]{20,}|api[_ -]?key|access[_ -]?token/i.test(raw);
}

export function needsDepth(text) {
  const raw = typeof text === 'string' ? text : extractMessageText(text);
  return raw.length >= 320 || /深入|深度|推导|证明|跨领域|对比分析|长期规划|系统设计|详细分析|复盘|制定.{0,8}计划|架构设计|根因分析|全面评估/.test(raw);
}

export function canRoute(state, scope) {
  return Boolean(state && state.enabled && state.mode !== 'local' && Array.isArray(state.scopes) && state.scopes.includes(scope));
}

export function privacyFilter(content) {
  if (typeof content === 'string') {
    const scrubbed = content.replace(
      /(?:sk-[\w-]{10,}|ghp_[\w]{20,}|github_pat_[\w_]{20,}|Bearer\s+\S+|(?:密码|密钥|私钥|验证码|password|api[_ -]?key|access[_ -]?token)\s*[:：=]\s*\S+)/gi,
      '[已隐藏]',
    );
    return redactSensitiveText(scrubbed).text;
  }
  if (!Array.isArray(content)) throw new TypeError('消息格式无效');
  return content.map((part) => {
    if (!part || typeof part !== 'object') throw new TypeError('消息格式无效');
    if (part.type === 'text' && typeof part.text === 'string') return { type: 'text', text: privacyFilter(part.text) };
    if (part.type === 'image_url' && part.image_url && typeof part.image_url.url === 'string' && /^data:image\/[\w.+-]+;base64,/.test(part.image_url.url)) {
      return { type: 'image_url', image_url: { url: part.image_url.url } };
    }
    throw new TypeError('仅支持文本或本机图片');
  });
}

export function createJournal(file, secrets, write, { defaultEnabled = true, nowFn = () => new Date() } = {}) {
  if (typeof file !== 'string' || !file.trim()) throw new TypeError('journal file path required');
  if (!secrets || typeof secrets.encryptString !== 'function' || typeof secrets.decryptString !== 'function') {
    throw new TypeError('journal requires secrets store');
  }
  if (typeof write !== 'function') throw new TypeError('journal requires write function');

  function read() {
    if (!existsSync(file)) return { enabled: Boolean(defaultEnabled), revision: null, turns: [], updatedAt: '' };
    const data = JSON.parse(readFileSync(file, 'utf8'));
    if (!data || typeof data.enabled !== 'boolean' || typeof data.revision !== 'string' || typeof data.payload !== 'string' || !data.payload.startsWith('enc:v1:')) {
      throw new Error('对话存储异常');
    }
    const turns = JSON.parse(secrets.decryptString(data.payload));
    if (!Array.isArray(turns)) throw new Error('对话内容格式异常');
    return { enabled: data.enabled, revision: data.revision, turns, updatedAt: String(data.updatedAt || '') };
  }

  function save(enabled, revision, turns) {
    const payload = secrets.encryptString(JSON.stringify(turns));
    if (!payload.startsWith('enc:v1:')) throw new Error('对话加密失败');
    write(file, JSON.stringify({ enabled, revision, payload, updatedAt: nowFn().toISOString() }));
  }

  function status() {
    const { enabled, revision, turns, updatedAt } = read();
    return { enabled, revision, count: turns.length, updatedAt };
  }

  function history(limit = 10) {
    if (!Number.isInteger(limit) || limit <= 0 || limit > 100) throw new RangeError('limit must be 1..100');
    const { enabled, turns } = read();
    if (!enabled) return [];
    return turns.slice(-limit);
  }

  function configure({ enabled, revision, clear }) {
    const state = read();
    if (state.revision !== revision || typeof enabled !== 'boolean' || typeof clear !== 'boolean') {
      throw new Error('对话设置已变化或无效');
    }
    save(enabled, randomUUID(), clear || !enabled ? [] : state.turns);
    return status();
  }

  function recall(question, blocked = () => false) {
    const { turns, revision, enabled } = read();
    if (!enabled || typeof question !== 'string' || !question.trim() || sensitive(question) || blocked(question)) return null;
    const allowed = turns.filter((t) => t && typeof t.question === 'string' && typeof t.reply === 'string' && !sensitive(t.question) && !sensitive(t.reply) && !blocked(`${t.question} ${t.reply}`));
    const tokens = new Set(tokenizeHybrid(question));
    const recent = allowed.slice(-4);
    const earlier = allowed.slice(0, Math.max(0, allowed.length - 4));
    const related = earlier
      .map((t) => ({ t, score: tokenizeHybrid(`${t.question} ${t.reply}`).filter((x) => tokens.has(x)).length }))
      .filter((x) => x.score >= 2)
      .sort((a, b) => b.score - a.score)
      .slice(0, 2)
      .map((x) => x.t);
    return { revision, turns: [...related, ...recent] };
  }

  function append(ticket, question, reply, blocked = () => false, meta = {}) {
    if (!ticket || typeof question !== 'string' || typeof reply !== 'string') return false;
    const cleanQ = question.trim();
    const cleanR = reply.trim();
    if (!cleanQ || !cleanR || sensitive(cleanQ) || sensitive(cleanR) || blocked(`${cleanQ} ${cleanR}`)) return false;
    const state = read();
    if (!state.enabled || state.revision !== ticket.revision) return false;
    const nextRevision = state.revision || randomUUID();
    state.turns.push({
      question: cleanQ.slice(0, 1200),
      reply: cleanR.slice(0, 1600),
      source: typeof meta.source === 'string' ? meta.source.slice(0, 24) : '',
      at: nowFn().toISOString(),
    });
    save(true, nextRevision, state.turns.slice(-100));
    return true;
  }

  return { status, history, configure, recall, append };
}

export function createMeter(file, write, { nowFn = () => new Date() } = {}) {
  if (typeof file !== 'string' || !file.trim()) throw new TypeError('meter file path required');
  if (typeof write !== 'function') throw new TypeError('meter requires write function');

  function today() {
    const d = nowFn();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }

  function normalizeLimits(limitOrOpts) {
    if (limitOrOpts === undefined || limitOrOpts === null) return { dailyLimit: 0, dailyTokenLimit: 0 };
    if (typeof limitOrOpts === 'number') {
      if (!Number.isSafeInteger(limitOrOpts) || limitOrOpts < 0) throw new RangeError('每日调用上限必须为非负整数');
      return { dailyLimit: limitOrOpts, dailyTokenLimit: 0 };
    }
    if (typeof limitOrOpts !== 'object' || Array.isArray(limitOrOpts)) throw new TypeError('用量限额配置无效');
    const dailyLimit = limitOrOpts.dailyLimit ?? 0;
    const dailyTokenLimit = limitOrOpts.dailyTokenLimit ?? 0;
    if (!Number.isSafeInteger(dailyLimit) || dailyLimit < 0) throw new RangeError('每日调用上限必须为非负整数');
    if (!Number.isSafeInteger(dailyTokenLimit) || dailyTokenLimit < 0) throw new RangeError('每日 Token 预算必须为非负整数');
    return { dailyLimit, dailyTokenLimit };
  }

  function read(day = today()) {
    const ledger = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
    if (!ledger || typeof ledger !== 'object' || Array.isArray(ledger)) throw new Error('用量账本格式异常');
    const raw = ledger[day] || { requests: 0, tokens: 0, promptTokens: 0, completionTokens: 0, reported: 0 };
    const entry = {
      requests: raw.requests,
      tokens: raw.tokens,
      promptTokens: raw.promptTokens ?? 0,
      completionTokens: raw.completionTokens ?? 0,
      reported: raw.reported,
    };
    if (![entry.requests, entry.tokens, entry.promptTokens, entry.completionTokens, entry.reported].every((n) => Number.isSafeInteger(n) && n >= 0)) {
      throw new Error('用量记录无效');
    }
    return { ledger, entry, day };
  }

  function pruneOld(ledger) {
    const days = Object.keys(ledger).sort();
    if (days.length <= 30) return ledger;
    const trimmed = {};
    for (const key of days.slice(-30)) trimmed[key] = ledger[key];
    return trimmed;
  }

  function canReserve(limitOrOpts = {}) {
    const { dailyLimit, dailyTokenLimit } = normalizeLimits(limitOrOpts);
    const { entry } = read();
    if (dailyLimit > 0 && entry.requests >= dailyLimit) return false;
    if (dailyTokenLimit > 0 && entry.tokens >= dailyTokenLimit) return false;
    return true;
  }

  function reserve(limitOrOpts = {}) {
    const { dailyLimit, dailyTokenLimit } = normalizeLimits(limitOrOpts);
    const day = today();
    const { ledger, entry } = read(day);
    if (dailyLimit > 0 && entry.requests >= dailyLimit) throw new BudgetExceededError('今日云端调用次数已达上限');
    if (dailyTokenLimit > 0 && entry.tokens >= dailyTokenLimit) throw new BudgetExceededError('今日云端 Token 预算已达上限');
    entry.requests += 1;
    write(file, JSON.stringify(pruneOld({ ...ledger, [day]: entry })));
    return (usage) => {
      if (!usage || typeof usage !== 'object') return;
      const total = Number.isSafeInteger(usage.total_tokens) && usage.total_tokens >= 0
        ? usage.total_tokens
        : (Number.isSafeInteger(usage.prompt_tokens) && Number.isSafeInteger(usage.completion_tokens) && usage.prompt_tokens >= 0 && usage.completion_tokens >= 0
          ? usage.prompt_tokens + usage.completion_tokens
          : -1);
      if (total < 0) return;
      const latest = read(day);
      latest.entry.tokens += total;
      if (Number.isSafeInteger(usage.prompt_tokens) && usage.prompt_tokens >= 0) latest.entry.promptTokens += usage.prompt_tokens;
      if (Number.isSafeInteger(usage.completion_tokens) && usage.completion_tokens >= 0) latest.entry.completionTokens += usage.completion_tokens;
      latest.entry.reported += 1;
      write(file, JSON.stringify(pruneOld({ ...latest.ledger, [day]: latest.entry })));
    };
  }

  function status() {
    const { entry, day } = read();
    return { day, ...entry };
  }

  return { canReserve, reserve, status };
}

export function isLocalCfgReady(mcfg) {
  return Boolean(mcfg && (mcfg.local || mcfg.apiKey) && mcfg.baseUrl && mcfg.model);
}

export function createAiDispatcher({
  getLocalCfg = () => null,
  cloudChat = null,
  cliAgents = null,
  postLocal,
  chatLocal = null,
  isForbidden = () => false,
  isAiEnabled = null,
  log = () => {},
} = {}) {
  if (typeof postLocal !== 'function' && typeof chatLocal !== 'function') {
    throw new TypeError('createAiDispatcher requires postLocal or chatLocal');
  }

  function checkActive(isActive) {
    if (typeof isAiEnabled === 'function' && !isAiEnabled()) return false;
    if (typeof isActive === 'function' && !isActive()) return false;
    return true;
  }

  function assertActive(isActive) {
    if (!checkActive(isActive)) {
      const err = new Error('能力插件「多引擎 AI 与本地模型」当前已关闭');
      err.code = 'PLUGIN_DISABLED';
      throw err;
    }
  }

  function cliCanRoute(cliState, scope) {
    if (!cliAgents || !cliState || !cliState.ready || cliState.routeMode === 'local') return false;
    if (!Array.isArray(cliState.scopes) || !cliState.scopes.includes(scope)) return false;
    return typeof cliAgents.withinBudget === 'function' ? cliAgents.withinBudget(cliState) : true;
  }

  async function runLocal(localCfg, messages, localOpts, useChatText) {
    if (useChatText && typeof chatLocal === 'function') {
      const out = await chatLocal(localCfg, messages, localOpts);
      return {
        text: String((out && out.text) || '').trim(),
        model: (out && out.model) || localCfg.model,
      };
    }
    if (typeof postLocal === 'function') {
      const text = await postLocal(localCfg, messages, localOpts);
      return { text: String(text || '').trim(), model: localCfg.model };
    }
    const out = await chatLocal(localCfg, messages, localOpts);
    return { text: String((out && out.text) || '').trim(), model: (out && out.model) || localCfg.model };
  }

  function isAvailable({ scope = 'modules', localCfg = null, isActive = null } = {}) {
    if (!checkActive(isActive)) return false;
    const local = localCfg || (typeof getLocalCfg === 'function' ? getLocalCfg() : null);
    if (isLocalCfgReady(local)) return true;
    const state = cloudChat && typeof cloudChat.status === 'function' ? cloudChat.status() : null;
    if (canRoute(state, scope) && (typeof cloudChat.withinBudget !== 'function' || cloudChat.withinBudget(state))) return true;
    const cliState = cliAgents && typeof cliAgents.status === 'function' ? cliAgents.status() : null;
    return cliCanRoute(cliState, scope);
  }

  async function dispatch(messages, {
    scope = 'modules',
    deep = false,
    localCfg = null,
    localOpts = {},
    useChatText = false,
    textForPolicy = '',
    isActive = null,
  } = {}) {
    if (!Array.isArray(messages) || messages.length === 0) {
      throw new TypeError('messages must be a non-empty array');
    }
    assertActive(isActive);
    const local = localCfg || (typeof getLocalCfg === 'function' ? getLocalCfg() : null);
    const localReady = isLocalCfgReady(local);
    const cloudState = cloudChat && typeof cloudChat.status === 'function' ? cloudChat.status() : null;
    const cloudAllowed = canRoute(cloudState, scope);
    const withinBudget = cloudAllowed && (typeof cloudChat.withinBudget !== 'function' || cloudChat.withinBudget(cloudState));
    const cliState = cliAgents && typeof cliAgents.status === 'function' ? cliAgents.status() : null;
    const cliAllowed = cliCanRoute(cliState, scope);
    const policyText = textForPolicy || extractMessageText(messages);
    const privacyBlocked = sensitive(policyText) || Boolean(isForbidden(policyText));
    const wantDeep = Boolean(deep || needsDepth(policyText));

    const callCloud = async (routeReason) => {
      assertActive(isActive);
      const text = await cloudChat.infer(cloudState, messages);
      return { text, source: '云端', model: cloudState.model, local: false, routeReason };
    };

    const callCli = async (routeReason) => {
      assertActive(isActive);
      const out = await cliAgents.infer(cliState, messages, { isActive });
      return { text: out.reply, source: '本机Agent', agentId: out.agentId, agentName: out.agentName, model: out.agentName, local: false, routeReason };
    };

    const callLocal = async (routeReason) => {
      assertActive(isActive);
      const out = await runLocal(local, messages, localOpts, useChatText);
      return { text: out.text, source: '本地', model: out.model, local: Boolean(local.local), routeReason };
    };

    if (cliState && cliState.ready && cliState.routeMode === 'agent') {
      if (cliAllowed) return callCli('agent_selected');
      if (localReady) return callLocal('agent_scope_local_fallback');
      throw new Error('本机 Agent 未授权此模块调度或已达今日上限，且本地模型未就绪');
    }

    if (cloudState && cloudState.enabled && cloudState.mode === 'cloud') {
      if (cloudAllowed) {
        return callCloud('cloud_selected');
      }
      if (localReady) {
        return callLocal('cloud_scope_local_fallback');
      }
      throw new Error('云端模式未授权此模块调度，且本地模型未就绪');
    }

    const hybridActive = Boolean((cloudState && cloudState.enabled && cloudState.mode === 'hybrid') || (cliState && cliState.ready && cliState.routeMode === 'hybrid'));
    if (hybridActive) {
      if (privacyBlocked) {
        if (localReady) return callLocal('privacy_local');
        throw new Error('内容包含敏感或禁止外发信息，智能混合模式已拦截外部调用，且本地模型未就绪');
      }
      if (wantDeep) {
        if (cloudAllowed && withinBudget) {
          try {
            return await callCloud('depth_cloud');
          } catch (err) {
            if (err && err.code === 'PLUGIN_DISABLED') throw err;
            log('AI-ROUTER', '', `cloud depth failed, trying fallback: ${err.message || err}`);
            if (cliAllowed) {
              try { return await callCli('depth_agent'); } catch (cliErr) {
                if (cliErr && cliErr.code === 'PLUGIN_DISABLED') throw cliErr;
                log('AI-ROUTER', '', `cli depth failed: ${cliErr.message || cliErr}`);
              }
            }
            if (localReady) return callLocal('cloud_fallback_local');
            throw err;
          }
        }
        if (cliAllowed) {
          try {
            return await callCli('depth_agent');
          } catch (err) {
            if (err && err.code === 'PLUGIN_DISABLED') throw err;
            log('AI-ROUTER', '', `cli depth failed, fallback local: ${err.message || err}`);
            if (localReady) return callLocal('agent_fallback_local');
            throw err;
          }
        }
      }
      if (localReady) {
        try {
          const res = await callLocal((withinBudget || cliAllowed) ? 'local_primary' : 'budget_local');
          if (res.text) return res;
        } catch (err) {
          if (err && err.code === 'PLUGIN_DISABLED') throw err;
          log('AI-ROUTER', '', `local failed, trying remote fallback: ${err.message || err}`);
          if (!withinBudget && !cliAllowed) throw err;
        }
      }
      assertActive(isActive);
      if (cloudAllowed && withinBudget) {
        try {
          return await callCloud('hybrid_fallback');
        } catch (err) {
          if (err && err.code === 'PLUGIN_DISABLED') throw err;
          log('AI-ROUTER', '', `cloud fallback failed: ${err.message || err}`);
          if (cliAllowed) return callCli('hybrid_agent_fallback');
          throw err;
        }
      }
      if (cliAllowed) {
        return callCli('hybrid_agent_fallback');
      }
      if ((cloudAllowed && !withinBudget) || (cliState?.ready && !cliAllowed)) {
        throw new BudgetExceededError('今日调用预算已达上限，且本地模型未就绪');
      }
      throw new Error('本地模型未就绪，且未授权云端或本机 Agent 模块补位');
    }

    if (!localReady) throw new Error('本地模型未就绪');
    return callLocal('local_selected');
  }

  function createFetchPost({ scope = 'modules', deep = false, isActive = null } = {}) {
    return async (mcfg, messages, opts = {}) => {
      const res = await dispatch(messages, { scope, deep, localCfg: mcfg, localOpts: opts, useChatText: false, isActive });
      return res.text;
    };
  }

  return { isAvailable, dispatch, createFetchPost };
}
