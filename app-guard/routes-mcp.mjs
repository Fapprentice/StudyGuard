// StudyGuard 4.0 · MCP Streamable HTTP 端点（POST /mcp）
// 兼容 MCP 2024-11-05 / 2025-03-26 / 2025-11-25 / 2026-07-28 无状态单端点规范

const SUPPORTED_VERSIONS = new Set(['2024-11-05', '2025-03-26', '2025-11-25', '2026-07-28']);
const DEFAULT_VERSION = '2026-07-28';
const MAX_TEXT = 20000;

export const MCP_RESOURCES = [
  {
    uri: 'studyguard://dashboard',
    name: 'growth-dashboard',
    description: '当前个人成长面板、心流通道、精力状态与主线概览',
    mimeType: 'application/json',
  },
  {
    uri: 'studyguard://quota',
    name: 'monthly-quota',
    description: '当前月度娱乐额度池与今日有效学习分钟',
    mimeType: 'application/json',
  },
  {
    uri: 'studyguard://tasks',
    name: 'daily-tasks',
    description: '当前主线任务与今日学习任务进度',
    mimeType: 'application/json',
  },
];

function formatToolText(r) {
  const head = r && r.msg ? String(r.msg) : '';
  let body = '';
  if (r && r.data !== undefined) {
    body = JSON.stringify(r.data, null, 2);
  }
  let text = [head, body].filter(Boolean).join('\n\n') || 'ok';
  if (text.length > MAX_TEXT) text = `${text.slice(0, MAX_TEXT)}\n…（已截断，原始 ${text.length} 字）`;
  return text;
}

function sendRpc(res, status, payload, protocolVersion) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'MCP-Protocol-Version': protocolVersion,
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(payload));
  return true;
}

export async function handleMcpRoute(req, res, {
  readBody,
  agentGuard,
  getAgent,
  agentManifest,
  profileOf,
  agentRunTool,
  AGENT_CTX,
  recordAgentPoll,
  audit,
  DATA_DIR,
  scrub,
  readResource,
}) {
  if (!agentGuard(req, res)) return true;

  if (req.method !== 'POST') {
    res.writeHead(405, { Allow: 'POST', 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: false, error: 'method_not_allowed' }));
    return true;
  }

  const headerVer = String(req.headers['mcp-protocol-version'] || '').trim();
  const body = await readBody(req);
  if (!body || typeof body !== 'object' || body.jsonrpc !== '2.0' || typeof body.method !== 'string') {
    return sendRpc(res, 400, {
      jsonrpc: '2.0',
      id: body && body.id !== undefined ? body.id : null,
      error: { code: -32600, message: 'Invalid JSON-RPC 2.0 request' },
    }, DEFAULT_VERSION);
  }

  const metaVer = String((body.params && body.params._meta && body.params._meta['io.modelcontextprotocol/protocolVersion']) || '').trim();
  if (headerVer && metaVer && headerVer !== metaVer) {
    return sendRpc(res, 400, {
      jsonrpc: '2.0',
      id: body.id ?? null,
      error: { code: -32020, message: 'HeaderMismatch: MCP-Protocol-Version does not match _meta' },
    }, headerVer);
  }

  const requestedVer = headerVer || metaVer || String((body.params && body.params.protocolVersion) || '').trim();
  const protocolVersion = SUPPORTED_VERSIONS.has(requestedVer) ? requestedVer : DEFAULT_VERSION;

  const { id, method, params } = body;
  const isNotification = id === undefined || id === null;

  if (method === 'notifications/initialized' || method === 'initialized') {
    res.writeHead(202, { 'MCP-Protocol-Version': protocolVersion });
    res.end();
    return true;
  }

  if (method === 'initialize') {
    return sendRpc(res, 200, {
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion,
        capabilities: {
          tools: { listChanged: false },
          resources: { subscribe: false, listChanged: false },
        },
        serverInfo: { name: 'study-guard', version: '4.0.0' },
      },
    }, protocolVersion);
  }

  if (method === 'ping') {
    return sendRpc(res, 200, { jsonrpc: '2.0', id, result: {} }, protocolVersion);
  }

  const agent = getAgent();
  const client = String(req.headers['x-studyguard-client'] || '');

  if (method === 'tools/list') {
    const m = agentManifest(!!agent.allowDanger, profileOf(agent));
    const primary = !agent.primaryClient || client === agent.primaryClient;
    const tools = m.tools
      .filter((t) => !t.disabled && (primary || (t.level === 'read' && t.name !== 'jobs_pending')))
      .map((t) => ({
        name: t.name,
        description: `[${t.level}] ${t.title} — ${t.description}`,
        inputSchema: t.inputSchema,
      }));
    return sendRpc(res, 200, { jsonrpc: '2.0', id, result: { tools } }, protocolVersion);
  }

  if (method === 'tools/call') {
    const name = String((params && params.name) || '');
    const args = params && params.arguments && typeof params.arguments === 'object' ? params.arguments : {};
    if (!name) {
      return sendRpc(res, 200, {
        jsonrpc: '2.0',
        id,
        result: { content: [{ type: 'text', text: '缺少工具名' }], isError: true },
      }, protocolVersion);
    }
    const t0 = Date.now();
    const r = await agentRunTool(name, args, AGENT_CTX, {
      allowDanger: !!agent.allowDanger,
      profile: profileOf(agent),
      primaryClient: agent.primaryClient || '',
      client,
    });
    if (r.ok && name === 'jobs_pending') recordAgentPoll(client);
    audit(DATA_DIR, {
      tool: name,
      ok: r.ok,
      ms: Date.now() - t0,
      args: scrub(args),
      msg: r.msg,
      src: client || req.socket.remoteAddress,
    });
    const result = {
      content: [{ type: 'text', text: formatToolText(r) }],
      isError: !r.ok,
    };
    if (r && r.data !== undefined && typeof r.data === 'object' && r.data !== null) {
      result.structuredContent = r.data;
    }
    return sendRpc(res, 200, { jsonrpc: '2.0', id, result }, protocolVersion);
  }

  if (method === 'resources/list') {
    return sendRpc(res, 200, { jsonrpc: '2.0', id, result: { resources: MCP_RESOURCES } }, protocolVersion);
  }

  if (method === 'resources/read') {
    const uri = String((params && params.uri) || '');
    const data = await readResource(uri);
    if (data === null) {
      return sendRpc(res, 200, {
        jsonrpc: '2.0',
        id,
        error: { code: -32002, message: `Resource not found: ${uri}` },
      }, protocolVersion);
    }
    return sendRpc(res, 200, {
      jsonrpc: '2.0',
      id,
      result: {
        contents: [{
          uri,
          mimeType: 'application/json',
          text: JSON.stringify(data, null, 2),
        }],
      },
    }, protocolVersion);
  }

  if (isNotification) {
    res.writeHead(202, { 'MCP-Protocol-Version': protocolVersion });
    res.end();
    return true;
  }

  return sendRpc(res, 200, {
    jsonrpc: '2.0',
    id,
    error: { code: -32601, message: `Method not found: ${method}` },
  }, protocolVersion);
}
