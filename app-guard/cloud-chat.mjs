import { existsSync, readFileSync, unlinkSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { BudgetExceededError, privacyFilter } from './ai-router.mjs';

export class CloudInputError extends Error {}

const VALID_SCOPES = ['tasks', 'memory', 'notes', 'modules', 'background'];

function validateEndpoint(baseUrl) {
  if (typeof baseUrl !== 'string' || !URL.canParse(baseUrl)) throw new CloudInputError('请填写 HTTPS 接口地址');
  const url = new URL(baseUrl);
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash ||
      /[?#]/.test(baseUrl) || /\/(?:chat\/completions|models)\/*$/.test(url.pathname)) {
    throw new CloudInputError('请填写 HTTPS 基础地址，不含密钥、参数、/models 或 /chat/completions');
  }
  return url.href.replace(/\/+$/, '');
}

function validate(baseUrl, model) {
  if (typeof model !== 'string' || !model.trim() || model.length > 200 || /[\r\n]/.test(model)) {
    throw new CloudInputError('请填写模型 ID');
  }
  return validateEndpoint(baseUrl);
}

function validateScopes(scopes) {
  if (!Array.isArray(scopes) || scopes.some((x) => !VALID_SCOPES.includes(x))) throw new CloudInputError('授权范围无效');
  return [...new Set(scopes)];
}

function validateBudget(value, max, label) {
  if (value === undefined || value === null || value === '') return 0;
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0 || value > max) {
    throw new CloudInputError(`${label}必须为 0 至 ${max} 的整数`);
  }
  return value;
}

export function createCloudChat({ file, secrets, write, request = fetch, meter = null, journal = null }) {
  function read() {
    if (!existsSync(file)) return null;
    const config = JSON.parse(readFileSync(file, 'utf8'));
    if (!config || typeof config.enabled !== 'boolean' || typeof config.revision !== 'string' ||
        config.baseUrl !== validate(config.baseUrl, config.model) || typeof config.key !== 'string' || !config.key.startsWith('enc:v1:')) {
      throw new Error('云端配置格式异常');
    }
    if (!('mode' in config)) Object.assign(config, { mode: 'local', scopes: [] });
    config.scopes = validateScopes(config.scopes);
    if (!['local', 'cloud', 'hybrid'].includes(config.mode)) throw new CloudInputError('模式无效');
    config.dailyLimit = validateBudget(config.dailyLimit, 10000, '每日调用上限');
    config.dailyTokenLimit = validateBudget(config.dailyTokenLimit, 10000000, '每日 Token 预算');
    return config;
  }

  function status() {
    const config = read();
    const extra = {
      ...(meter ? { usage: meter.status() } : {}),
      ...(journal ? { journal: journal.status() } : {}),
    };
    if (!config) return { ok: true, configured: false, enabled: false, revision: null, dailyLimit: 0, dailyTokenLimit: 0, ...extra };
    const { baseUrl, model, enabled, revision, mode, scopes, dailyLimit, dailyTokenLimit } = config;
    return { ok: true, configured: true, baseUrl, model, enabled, revision, mode, scopes, dailyLimit, dailyTokenLimit, ...extra };
  }

  function withinBudget(state = read()) {
    if (!meter) return true;
    return meter.canReserve({
      dailyLimit: state?.dailyLimit ?? 0,
      dailyTokenLimit: state?.dailyTokenLimit ?? 0,
    });
  }

  async function run(body, internalMessages) {
    if (!body || typeof body !== 'object') throw new CloudInputError('无效的云端请求');
    const { action } = body;
    if (action === 'journal') {
      if (!journal) throw new CloudInputError('本机加密对话记录未启用');
      try {
        journal.configure({
          enabled: body.enabled,
          clear: body.clear === true,
          revision: body.journalRevision ?? null,
        });
      } catch (err) {
        throw new CloudInputError(err.message);
      }
      return status();
    }
    const current = read();
    if (body.revision !== (current ? current.revision : null)) throw new CloudInputError('配置已变化，请重新打开云端设置');
    if (action === 'mode') {
      if (!current?.enabled || !['local', 'cloud', 'hybrid'].includes(body.mode)) throw new CloudInputError('请启用云端并选择有效模式');
      write(file, JSON.stringify({ ...current, mode: body.mode, revision: randomUUID() }));
      return status();
    }
    if (action === 'clear') {
      if (current) unlinkSync(file);
      return status();
    }
    let endpoint, model, key, message;
    if (action === 'ask') {
      if (!current?.enabled || (!internalMessages && (typeof body.message !== 'string' || !body.message.trim() || body.message.length > 16000))) {
        throw new CloudInputError('请启用云端 AI 并输入 1 至 16000 字的问题');
      }
      endpoint = current.baseUrl;
      model = current.model;
      key = secrets.decryptString(current.key);
      message = body.message;
    } else {
      if (!['test', 'save', 'models'].includes(action) || typeof body.apiKey !== 'string' || (action !== 'models' && typeof body.enabled !== 'boolean')) {
        throw new CloudInputError('无效的云端设置');
      }
      endpoint = validateEndpoint(body.baseUrl);
      if (!body.apiKey && endpoint !== current?.baseUrl) throw new CloudInputError('首次配置或更换接口地址时必须填写新的 API Key');
      key = body.apiKey || secrets.decryptString(current.key);
      if (!/^[!-~]{1,4096}$/.test(key) || key.startsWith('enc:v1:')) throw new CloudInputError('API Key 格式无效');
      if (action === 'models') {
        const response = await request(endpoint + '/models', {
          method: 'GET',
          redirect: 'error',
          signal: AbortSignal.timeout(15000),
          headers: { Accept: 'application/json', Authorization: 'Bearer ' + key },
        });
        if (!response.ok) throw new CloudInputError('获取模型失败 · HTTP ' + response.status);
        const list = await response.json();
        if (!Array.isArray(list?.data)) throw new CloudInputError('服务未返回兼容的模型列表');
        const ids = new Set();
        for (const entry of list.data) {
          const id = entry?.id;
          if (typeof id !== 'string' || !id.trim() || id.length > 200 || /[\r\n]/.test(id) || id.includes(key)) {
            throw new CloudInputError('模型列表包含无效 ID');
          }
          ids.add(id.trim());
        }
        return { ok: true, models: [...ids].sort() };
      }
      validate(endpoint, body.model);
      model = body.model.trim();
      if (action === 'save') {
        const encrypted = secrets.encryptString(key);
        if (!encrypted.startsWith('enc:v1:')) throw new Error('密钥加密失败');
        const scopes = body.enabled && 'scopes' in body ? validateScopes(body.scopes) : [];
        const dailyLimit = 'dailyLimit' in body ? validateBudget(body.dailyLimit, 10000, '每日调用上限') : (current?.dailyLimit ?? 0);
        const dailyTokenLimit = 'dailyTokenLimit' in body ? validateBudget(body.dailyTokenLimit, 10000000, '每日 Token 预算') : (current?.dailyTokenLimit ?? 0);
        const mode = body.enabled && endpoint === current?.baseUrl && model === current.model && !body.apiKey ? current.mode : 'local';
        write(file, JSON.stringify({ mode, scopes, dailyLimit, dailyTokenLimit, baseUrl: endpoint, model, enabled: body.enabled, key: encrypted, revision: randomUUID() }));
        return status();
      }
      message = 'Reply OK.';
    }

    const rawMessages = internalMessages || [{ role: 'user', content: message }];
    const filteredMessages = rawMessages.map((m) => ({ ...m, content: privacyFilter(m.content) }));

    let finishMeter = null;
    if (action === 'ask' && meter) {
      try {
        finishMeter = meter.reserve({
          dailyLimit: current.dailyLimit ?? 0,
          dailyTokenLimit: current.dailyTokenLimit ?? 0,
        });
      } catch (err) {
        if (err instanceof BudgetExceededError) throw new CloudInputError(err.message);
        throw err;
      }
    }

    const response = await request(endpoint + '/chat/completions', {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(60000),
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
      body: JSON.stringify({ model, messages: filteredMessages, stream: false }),
    });
    if (!response.ok) throw new CloudInputError('云端返回 HTTP ' + response.status + '，请检查地址、模型、密钥和额度');
    const data = await response.json();
    if (finishMeter && data?.usage) finishMeter(data.usage);
    const reply = data?.choices?.[0]?.message?.content;
    if (typeof reply !== 'string' || !reply.trim()) throw new CloudInputError('未收到有效回复，请检查接口兼容性');
    return action === 'test' ? { ok: true } : { ok: true, reply: reply.replaceAll(key, '[已隐藏]') };
  }

  async function infer(state, messages) {
    if (!state?.enabled || state.mode === 'local') throw new CloudInputError('云端模式未启用');
    const lastContent = messages.at(-1)?.content;
    const msgHint = typeof lastContent === 'string' ? lastContent : '[multimodal]';
    const result = await run({ action: 'ask', revision: state.revision, message: msgHint }, messages);
    return result.reply;
  }

  return { status, withinBudget, run, infer };
}
