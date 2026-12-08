#!/usr/bin/env node
// mcp.mjs —— 把学习系统的 agent 接口包成 MCP server（stdio / JSON-RPC 2.0）
//
// 零依赖，Node 18+。它自己不实现任何业务逻辑，只是把 MCP 的 tools 调用
// 转发给正在跑的守护（guard.mjs）。所以：守护没开会直说，不会假装成功。
//
// 接到 Codex / Claude Desktop / DSH 里（配置片段）：
// {
//   "mcpServers": {
//     "study-guard": {
//       "command": "node",
//       "args": ["<project-root>\\app-guard\\mcp.mjs"],
//       "env": { "STUDYGUARD_TOKEN": "<agent.json 里的 token>" }
//     }
//   }
// }
//
// 环境变量：
//   STUDYGUARD_URL     默认 http://127.0.0.1:39100
//   STUDYGUARD_TOKEN   必填，来自 agent.json / `node guard.mjs --agent-token`
//   STUDYGUARD_DEBUG   设 1 把请求日志打到 stderr（stdout 只能走协议）

import { createInterface } from 'node:readline';

const BASE = (process.env.STUDYGUARD_URL || 'http://127.0.0.1:39100').replace(/\/+$/, '');
const TOKEN = process.env.STUDYGUARD_TOKEN || '';
const CLIENT = process.env.STUDYGUARD_CLIENT || '';
const DEBUG = process.env.STUDYGUARD_DEBUG === '1';
const MAX_TEXT = 20000;

const log = (...a) => { if (DEBUG) console.error('[study-guard]', ...a); };
const send = (o) => process.stdout.write(JSON.stringify(o) + '\n');
const reply = (id, result) => send({ jsonrpc: '2.0', id, result });
const fail = (id, code, message) => send({ jsonrpc: '2.0', id, error: { code, message } });

async function api(path, init = {}) {
  if (!TOKEN) throw new Error('没有设置 STUDYGUARD_TOKEN，先跑 node guard.mjs --agent-token 拿一个');
  const r = await fetch(BASE + path, {
    ...init,
    headers: {
      ...(init.headers || {}),
      Authorization: 'Bearer ' + TOKEN,
      ...(CLIENT ? { 'X-StudyGuard-Client': CLIENT } : {}),
    },
  });
  const text = await r.text();
  let j;
  try { j = JSON.parse(text); } catch { j = { ok: false, msg: text.slice(0, 200) }; }
  if (!r.ok) throw new Error(j.msg || `HTTP ${r.status}`);
  return j;
}

let MANIFEST = null;
async function getManifest() {
  if (!MANIFEST) MANIFEST = await api('/api/agent/manifest');
  return MANIFEST;
}

// 把工具结果压成一段文本：先给结论，再给结构化数据
function toText(r) {
  const head = r.msg ? String(r.msg) : '';
  let body = '';
  if (r.data !== undefined) {
    try { body = JSON.stringify(r.data, null, 2); } catch { body = String(r.data); }
  }
  let s = [head, body].filter(Boolean).join('\n\n') || 'ok';
  if (s.length > MAX_TEXT) s = s.slice(0, MAX_TEXT) + `\n…（已截断，原始 ${s.length} 字）`;
  return s;
}

async function handle(msg) {
  const { id, method, params } = msg;
  log('<-', method || '(notification)');

  // 通知（没有 id）不需要回复
  const isNotification = id === undefined || id === null;

  if (method === 'initialize') {
    return reply(id, {
      protocolVersion: params?.protocolVersion || '2026-07-28',
      capabilities: {
        tools: { listChanged: false },
        resources: { subscribe: false, listChanged: false },
      },
      serverInfo: { name: 'study-guard', version: '4.0.0' },
    });
  }

  if (method === 'notifications/initialized' || method === 'initialized') return;
  if (method === 'ping') return reply(id, {});

  if (method === 'tools/list') {
    const m = await getManifest();
    const primary = !m.primaryClient || CLIENT === m.primaryClient;
    return reply(id, {
      tools: m.tools.filter((t) => !t.disabled && (primary || (t.level === 'read' && t.name !== 'jobs_pending'))).map((t) => ({
        name: t.name,
        description: `[${t.level}] ${t.title} — ${t.description}`,
        inputSchema: t.inputSchema,
      })),
    });
  }

  if (method === 'tools/call') {
    const name = params?.name;
    const args = params?.arguments && typeof params.arguments === 'object' ? params.arguments : {};
    if (!name) return reply(id, { content: [{ type: 'text', text: '缺少工具名' }], isError: true });
    try {
      const r = await api('/api/agent/call', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tool: name, args }),
      });
      return reply(id, {
        content: [{ type: 'text', text: toText(r) }],
        isError: !r.ok,
      });
    } catch (e) {
      return reply(id, {
        content: [{ type: 'text', text: `调用 ${name} 失败：${e.message}` }],
        isError: true,
      });
    }
  }

  if (method === 'resources/list' || method === 'resources/read') {
    const rpc = await api('/mcp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'MCP-Protocol-Version': '2026-07-28' },
      body: JSON.stringify({ jsonrpc: '2.0', id, method, params: params || {} }),
    });
    if (rpc.error) return fail(id, rpc.error.code || -32603, rpc.error.message || 'MCP resource error');
    return reply(id, rpc.result);
  }

  if (!isNotification) fail(id, -32601, `不支持的方法：${method}`);
}

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });

// 手里还没回完的请求。stdin 关闭时不能立刻 exit，
// 否则管道式调用（echo ... | node mcp.mjs）会把后面的请求全丢掉
const pending = new Set();

rl.on('line', (line) => {
  const s = line.trim();
  if (!s) return;
  let msg;
  try { msg = JSON.parse(s); } catch {
    log('收到非 JSON：', s.slice(0, 120));
    return;
  }
  const p = Promise.resolve(handle(msg))
    .catch((e) => {
      log('处理出错：', e.message);
      if (msg.id !== undefined && msg.id !== null) fail(msg.id, -32603, e.message);
    })
    .finally(() => pending.delete(p));
  pending.add(p);
});

rl.on('close', async () => {
  let guard = 0;
  while (pending.size && guard < 200) {
    await Promise.allSettled([...pending]);
    guard += 1;
  }
  process.exit(0);
});
