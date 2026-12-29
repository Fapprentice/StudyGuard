import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { accessSync, constants, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BudgetExceededError, privacyFilter } from './ai-router.mjs';

export class CliAgentInputError extends Error {}

const VALID_SCOPES = ['tasks', 'memory', 'notes', 'modules', 'background'];
const VALID_MODES = ['local', 'agent', 'hybrid'];
export const VALID_TOOL_POLICIES = Object.freeze(['none', 'readonly', 'full']);
const MODEL_ID_RE = /^[a-zA-Z0-9._:/-]{1,120}$/;
const ANSI_RE = new RegExp('\\u001b\\[[0-9;?]*[ -/]*[@-~]', 'g');

export const CLI_AGENT_CATALOG = Object.freeze([
  {
    id: 'codex',
    name: 'OpenAI Codex',
    vendor: 'OpenAI',
    bin: 'codex',
    desc: '复用本机 Codex CLI 订阅与登录态（只读沙箱、不落盘会话）',
    winHints: (home, localAppData, appData) => [
      path.join(localAppData, 'Programs', 'OpenAI', 'Codex', 'bin', 'codex.exe'),
      path.join(appData, 'npm', 'codex.cmd'),
      path.join(home, '.local', 'bin', 'codex.exe'),
    ],
    buildArgs: ({ model, outputFile, imageFiles = [], toolPolicy = 'none' }) => [
      'exec',
      ...(toolPolicy === 'full' ? ['--full-auto', '--sandbox', 'workspace-write'] : ['--sandbox', 'read-only']),
      '--ephemeral',
      '--skip-git-repo-check',
      '--color', 'never',
      ...imageFiles.flatMap((img) => ['-i', img]),
      ...(model ? ['-m', model] : []),
      '-o', outputFile,
      '-',
    ],
    usesOutputFile: true,
  },
  {
    id: 'claude',
    name: 'Claude Code',
    vendor: 'Anthropic',
    bin: 'claude',
    desc: '复用本机 Claude Code CLI 登录态（禁用全部工具、不落盘会话）',
    winHints: (home, localAppData, appData) => [
      path.join(appData, 'npm', 'claude.cmd'),
      path.join(localAppData, 'Programs', 'claude', 'claude.exe'),
      path.join(home, '.claude', 'local', 'claude.exe'),
      path.join(home, '.local', 'bin', 'claude.exe'),
    ],
    buildArgs: ({ model, toolPolicy = 'none' }) => {
      if (toolPolicy === 'full') {
        return [
          '-p',
          '--output-format', 'text',
          '--permission-mode', 'bypassPermissions',
          '--dangerously-skip-permissions',
          '--no-session-persistence',
          ...(model ? ['--model', model] : []),
        ];
      }
      if (toolPolicy === 'readonly') {
        return [
          '-p',
          '--output-format', 'text',
          '--permission-mode', 'plan',
          '--allowedTools', 'Read,Glob,Grep,WebSearch,WebFetch',
          '--no-session-persistence',
          '--disable-slash-commands',
          '--permission-prompts', 'none',
          ...(model ? ['--model', model] : []),
        ];
      }
      return [
        '-p',
        '--output-format', 'text',
        '--tools', '',
        '--no-session-persistence',
        '--disable-slash-commands',
        '--permission-prompts', 'none',
        '--strict-mcp-config',
        ...(model ? ['--model', model] : []),
      ];
    },
    usesOutputFile: false,
  },
  {
    id: 'gemini',
    name: 'Gemini CLI',
    vendor: 'Google',
    bin: 'gemini',
    desc: '复用本机 Gemini CLI 登录态（只读 plan 模式、纯文本输出）',
    winHints: (home, _localAppData, appData) => [
      path.join(appData, 'npm', 'gemini.cmd'),
      path.join(home, '.local', 'bin', 'gemini.exe'),
    ],
    buildArgs: ({ model, toolPolicy = 'none' }) => [
      '-p', ' ',
      '--output-format', 'text',
      '--approval-mode', toolPolicy === 'full' ? 'yolo' : 'plan',
      ...(model ? ['-m', model] : []),
    ],
    usesOutputFile: false,
  },
  {
    id: 'agy',
    name: 'Antigravity CLI',
    vendor: 'Google DeepMind',
    bin: 'agy',
    desc: '复用本机 Antigravity CLI 登录态（只读 plan + 沙箱模式）',
    winHints: (home, localAppData) => [
      path.join(localAppData, 'agy', 'bin', 'agy.exe'),
      path.join(home, '.local', 'bin', 'agy.exe'),
    ],
    buildArgs: ({ model, toolPolicy = 'none' }) => (
      toolPolicy === 'full'
        ? [
          '--print',
          '--output-format', 'text',
          '--mode', 'auto',
          '--dangerously-skip-permissions',
          ...(model ? ['--model', model] : []),
        ]
        : [
          '--print',
          '--output-format', 'text',
          '--mode', 'plan',
          '--sandbox',
          '--disable-slash-commands',
          ...(model ? ['--model', model] : []),
        ]
    ),
    usesOutputFile: false,
  },
  {
    id: 'dsh',
    name: 'DeepSeek Harness (DSH)',
    vendor: 'DeepSeek',
    bin: 'dsh',
    desc: '复用本机 DSH headless 引擎与已登录账号（只读沙箱、禁止自动审批写入）',
    winHints: (home, localAppData, appData) => [
      'D:\\deepseek\\resources\\runtime\\cli\\bin\\dsh.cmd',
      path.join(localAppData, 'Programs', 'deepseek', 'resources', 'runtime', 'cli', 'bin', 'dsh.cmd'),
      path.join(appData, 'npm', 'dsh.cmd'),
      path.join(home, '.dsh', 'bin', 'dsh.cmd'),
    ],
    buildArgs: ({ patchFile, toolPolicy = 'none' }) => [
      '--profile', 'headless',
      ...(patchFile ? ['--patch', patchFile] : []),
      '--permission-mode', toolPolicy === 'full' ? 'danger-full-access' : 'read-only',
      '--approval-policy', 'never',
      '-',
    ],
    usesOutputFile: false,
    usesPatchFile: true,
  },
  {
    id: 'opencode',
    name: 'OpenCode',
    vendor: 'OpenCode',
    bin: 'opencode',
    desc: '复用本机 OpenCode CLI 配置与模型（非交互 run 模式）',
    winHints: (home, _localAppData, appData) => [
      path.join(home, '.opencode', 'bin', 'opencode.exe'),
      path.join(appData, 'npm', 'opencode.cmd'),
      path.join(home, '.local', 'bin', 'opencode.exe'),
    ],
    buildArgs: ({ model }) => [
      'run',
      ...(model ? ['-m', model] : []),
    ],
    usesOutputFile: false,
  },
  {
    id: 'qwen',
    name: 'Qwen Code',
    vendor: 'Alibaba',
    bin: 'qwen',
    desc: '复用本机 Qwen Code CLI 登录态（只读 plan 模式）',
    winHints: (home, _localAppData, appData) => [
      path.join(appData, 'npm', 'qwen.cmd'),
      path.join(home, '.local', 'bin', 'qwen.exe'),
    ],
    buildArgs: ({ model, toolPolicy = 'none' }) => [
      '-p', ' ',
      '--output-format', 'text',
      '--approval-mode', toolPolicy === 'full' ? 'yolo' : 'plan',
      ...(model ? ['-m', model] : []),
    ],
    usesOutputFile: false,
  },
  {
    id: 'copilot',
    name: 'GitHub Copilot CLI',
    vendor: 'GitHub',
    bin: 'copilot',
    desc: '复用本机 GitHub Copilot CLI 登录态（静默只读模式）',
    winHints: (_home, localAppData, appData) => [
      path.join(appData, 'npm', 'copilot.cmd'),
      path.join(localAppData, 'Microsoft', 'WinGet', 'Links', 'copilot.exe'),
    ],
    buildArgs: ({ model, toolPolicy = 'none' }) => [
      '-p', ' ',
      '--silent',
      ...(toolPolicy === 'full' ? ['--allow-all-tools'] : []),
      ...(model ? ['--model', model] : []),
    ],
    usesOutputFile: false,
  },
]);

const CATALOG_MAP = new Map(CLI_AGENT_CATALOG.map((item) => [item.id, item]));

function isExecutableFile(candidate, platform) {
  if (!candidate || !existsSync(candidate)) return false;
  if (platform === 'win32') return true;
  try {
    accessSync(candidate, constants.X_OK);
    return true;
  } catch (err) {
    return err.code === 'ENOSYS';
  }
}

export function resolveCliBinary(entry, { platform = process.platform, env = process.env, home = os.homedir() } = {}) {
  const pathDirs = String(env.PATH || env.Path || '')
    .split(path.delimiter)
    .map((d) => d.trim().replace(/^"|"$/g, ''))
    .filter(Boolean);
  const exts = platform === 'win32' ? ['.exe', '.cmd', '.bat'] : [''];

  for (const dir of pathDirs) {
    for (const ext of exts) {
      const candidate = path.join(dir, `${entry.bin}${ext}`);
      if (isExecutableFile(candidate, platform)) return candidate;
    }
  }

  if (platform === 'win32' && typeof entry.winHints === 'function') {
    const localAppData = env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
    const appData = env.APPDATA || path.join(home, 'AppData', 'Roaming');
    for (const candidate of entry.winHints(home, localAppData, appData)) {
      if (isExecutableFile(candidate, platform)) return candidate;
    }
  }
  return '';
}

function quoteCmdArg(value) {
  const s = String(value ?? '');
  if (!s.length) return '""';
  return '"' + s.replace(/"/g, '""') + '"';
}

function buildSpawnSpec(executable, args, platform = process.platform, env = process.env) {
  if (platform === 'win32' && /\.(cmd|bat)$/i.test(executable)) {
    const comspec = env.ComSpec || 'cmd.exe';
    const cmdLine = [quoteCmdArg(executable), ...args.map(quoteCmdArg)].join(' ');
    return { command: comspec, args: ['/d', '/s', '/c', `"${cmdLine}"`], windowsVerbatimArguments: true };
  }
  return { command: executable, args, windowsVerbatimArguments: false };
}

function probeVersion(executable, { platform = process.platform, env = process.env } = {}) {
  const spec = buildSpawnSpec(executable, ['--version'], platform, env);
  try {
    const out = execFileSync(spec.command, spec.args, {
      encoding: 'utf8',
      timeout: 2500,
      windowsHide: true,
      windowsVerbatimArguments: spec.windowsVerbatimArguments,
      stdio: ['ignore', 'pipe', 'pipe'],
      cwd: os.tmpdir(),
    });
    const first = String(out || '').replace(ANSI_RE, '').split(/\r?\n/).map((s) => s.trim()).find(Boolean) || '';
    return first.slice(0, 64);
  } catch (err) {
    return err && err.code === 'ETIMEDOUT' ? '已安装（版本探测超时）' : '';
  }
}

function runProbeCommand(executable, args, { platform = process.platform, env = process.env, timeoutMs = 8000 } = {}) {
  const spec = buildSpawnSpec(executable, args, platform, env);
  return execFileSync(spec.command, spec.args, {
    encoding: 'utf8',
    timeout: timeoutMs,
    windowsHide: true,
    windowsVerbatimArguments: spec.windowsVerbatimArguments,
    stdio: ['ignore', 'pipe', 'pipe'],
    cwd: os.tmpdir(),
    env: { ...env, NO_COLOR: '1', CI: '1' },
  });
}

function addModelOption(map, id, label = '') {
  const cleanId = typeof id === 'string' ? id.trim() : '';
  if (!cleanId || !MODEL_ID_RE.test(cleanId)) return;
  if (!map.has(cleanId)) {
    map.set(cleanId, { id: cleanId, label: (typeof label === 'string' && label.trim()) ? label.trim() : cleanId });
  }
}

export function parseAgyModelsOutput(raw) {
  const map = new Map();
  for (const line of String(raw || '').replace(ANSI_RE, '').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || /^Fetching\b/i.test(trimmed)) continue;
    const parts = trimmed.split('\t');
    if (parts.length >= 2) {
      addModelOption(map, parts[0], parts[1]);
    } else if (MODEL_ID_RE.test(trimmed) && trimmed.includes('-')) {
      addModelOption(map, trimmed, trimmed);
    }
  }
  return [...map.values()];
}

export function parseGeminiModelsOutput(raw) {
  const map = new Map();
  for (const line of String(raw || '').replace(ANSI_RE, '').split(/\r?\n/)) {
    const match = line.match(/^\s*([a-zA-Z0-9._:/-]+)\s+\(([^)]+)\)\s*$/);
    if (match) {
      addModelOption(map, match[1], match[2] === match[1] ? match[1] : `${match[2]} (${match[1]})`);
    }
  }
  return [...map.values()];
}

export function parseDshYamlModels(text) {
  const map = new Map();
  const providerByModel = new Map();
  let defaultModel = '';
  let defaultProvider = '';
  const lines = String(text || '').split(/\r?\n/);
  let inDefaultModel = false;
  let inSubagent = false;
  let modelsIndent = -1;
  let currentProvider = '';
  let providersIndent = -1;
  for (const line of lines) {
    if (!line.trim() || /^\s*#/.test(line)) continue;
    const indent = line.match(/^\s*/)[0].length;
    if (modelsIndent >= 0 && indent <= modelsIndent) modelsIndent = -1;
    if (providersIndent >= 0 && indent <= providersIndent) {
      providersIndent = -1;
      currentProvider = '';
    }
    if (/^\s*-\s*id:\s*agent-default-model\b/.test(line)) {
      inDefaultModel = true;
      inSubagent = false;
      modelsIndent = -1;
      continue;
    }
    if (/^\s*-\s*id:\s*subagent-/.test(line)) {
      inSubagent = true;
      inDefaultModel = false;
      modelsIndent = -1;
      continue;
    }
    if (modelsIndent >= 0) {
      const m = line.match(/^\s*-\s*id:\s*['"]?([a-zA-Z0-9._:/-]+)['"]?/);
      if (m) {
        addModelOption(map, m[1], currentProvider ? `${m[1]} (${currentProvider})` : m[1]);
        if (currentProvider && !providerByModel.has(m[1])) providerByModel.set(m[1], currentProvider);
      }
      continue;
    }
    if (/^\s*-\s*id:\s*/.test(line)) {
      inDefaultModel = false;
      inSubagent = false;
    }
    if (/^\s*providers:\s*$/.test(line)) {
      providersIndent = indent;
      continue;
    }
    if (providersIndent >= 0 && indent === providersIndent + 2) {
      const pm = line.match(/^\s*([a-zA-Z0-9._-]+):\s*$/);
      if (pm) currentProvider = pm[1];
    }
    if (/^\s*models:\s*$/.test(line)) {
      modelsIndent = indent;
      continue;
    }
    if (inDefaultModel) {
      const provMatch = line.match(/^\s*provider:\s*['"]?([a-zA-Z0-9._-]+)['"]?\s*$/);
      if (provMatch && !defaultProvider) defaultProvider = provMatch[1];
    }
    if (!inSubagent) {
      const modelMatch = line.match(/^\s*model:\s*['"]?([a-zA-Z0-9._:/-]+)['"]?\s*$/);
      if (modelMatch) {
        addModelOption(map, modelMatch[1], modelMatch[1]);
        if (inDefaultModel && !defaultModel) defaultModel = modelMatch[1];
      }
    }
  }
  return { defaultModel, defaultProvider, providerByModel, models: [...map.values()] };
}

export function buildDshModelPatchYaml(model, { home = os.homedir(), env = process.env } = {}) {
  const cleanModel = String(model || '').trim();
  if (!cleanModel || !MODEL_ID_RE.test(cleanModel)) {
    throw new CliAgentInputError('DSH 模型名称格式无效');
  }
  let provider = 'deepseek-official';
  let modelId = cleanModel;
  const slashIdx = cleanModel.indexOf('/');
  if (slashIdx > 0 && slashIdx < cleanModel.length - 1) {
    provider = cleanModel.slice(0, slashIdx);
    modelId = cleanModel.slice(slashIdx + 1);
  } else {
    const dshHome = env.DSH_HOME || path.join(home, '.dsh');
    for (const yp of [path.join(dshHome, 'profiles', 'headless', 'cordis.patch.yml'), path.join(dshHome, 'cordis.patch.yml')]) {
      if (!existsSync(yp)) continue;
      const parsed = parseDshYamlModels(readFileSync(yp, 'utf8'));
      if (parsed.providerByModel.has(modelId)) {
        provider = parsed.providerByModel.get(modelId);
        break;
      }
      if (parsed.defaultProvider && parsed.defaultModel === modelId) {
        provider = parsed.defaultProvider;
        break;
      }
    }
  }
  return [
    '- id: agent-default-model',
    '  name: "@deepseek-ai/dsh-agent-default-model"',
    '  config:',
    `    provider: ${JSON.stringify(provider)}`,
    `    model: ${JSON.stringify(modelId)}`,
    '',
  ].join('\n');
}

export function discoverAgentModels(entry, info, {
  platform = process.platform,
  env = process.env,
  home = os.homedir(),
  execProbe = runProbeCommand,
} = {}) {
  const map = new Map();
  let defaultModel = '';
  let source = 'catalog';

  if (entry.id === 'codex') {
    const cfgPath = path.join(home, '.codex', 'config.toml');
    if (existsSync(cfgPath)) {
      const toml = readFileSync(cfgPath, 'utf8');
      const m = toml.match(/^\s*model\s*=\s*["']([^"'\r\n]+)["']/m);
      if (m) {
        defaultModel = m[1].trim();
        addModelOption(map, defaultModel, `${defaultModel}（当前默认）`);
      }
    }
    const cachePath = path.join(home, '.codex', 'models_cache.json');
    if (existsSync(cachePath)) {
      const parsed = JSON.parse(readFileSync(cachePath, 'utf8'));
      const list = Array.isArray(parsed?.models) ? parsed.models : [];
      for (const item of list) {
        if (item && typeof item.slug === 'string') {
          addModelOption(map, item.slug, item.display_name ? `${item.display_name} (${item.slug})` : item.slug);
        }
      }
      if (list.length) source = 'codex-cache';
    }
  } else if (entry.id === 'claude') {
    const settingsPath = path.join(home, '.claude', 'settings.json');
    if (existsSync(settingsPath)) {
      const parsed = JSON.parse(readFileSync(settingsPath, 'utf8'));
      if (typeof parsed?.model === 'string' && parsed.model.trim()) {
        defaultModel = parsed.model.trim();
        addModelOption(map, defaultModel, `${defaultModel}（当前默认）`);
      }
      if (Array.isArray(parsed?.availableModels)) {
        for (const m of parsed.availableModels) {
          if (typeof m === 'string') addModelOption(map, m, m);
          else if (m && typeof m.id === 'string') addModelOption(map, m.id, m.name || m.id);
        }
      }
      if (parsed?.env && typeof parsed.env === 'object') {
        for (const key of ['ANTHROPIC_MODEL', 'ANTHROPIC_DEFAULT_SONNET_MODEL', 'ANTHROPIC_DEFAULT_OPUS_MODEL', 'ANTHROPIC_DEFAULT_HAIKU_MODEL']) {
          const val = parsed.env[key];
          if (typeof val === 'string' && val.trim()) {
            if (key === 'ANTHROPIC_MODEL' && !defaultModel) defaultModel = val.trim();
            addModelOption(map, val.trim(), `${val.trim()}（Claude 配置）`);
          }
        }
      }
      source = 'claude-settings';
    }
    for (const [alias, label] of [['sonnet', 'Sonnet（Claude 别名）'], ['opus', 'Opus（Claude 别名）'], ['haiku', 'Haiku（Claude 别名）']]) {
      addModelOption(map, alias, label);
    }
  } else if (entry.id === 'gemini') {
    const settingsPath = path.join(home, '.gemini', 'settings.json');
    if (existsSync(settingsPath)) {
      const parsed = JSON.parse(readFileSync(settingsPath, 'utf8'));
      const configured = parsed?.model?.name || parsed?.model;
      if (typeof configured === 'string' && configured.trim()) {
        defaultModel = configured.trim();
        addModelOption(map, defaultModel, `${defaultModel}（当前默认）`);
      }
    }
    if (info?.executable) {
      try {
        const out = execProbe(info.executable, ['--list-models'], { platform, env, timeoutMs: 8000 });
        const parsedModels = parseGeminiModelsOutput(out);
        for (const item of parsedModels) addModelOption(map, item.id, item.label);
        if (parsedModels.length) source = 'gemini-cli';
      } catch (err) {
        console.warn(`[cli-agent] gemini --list-models failed: ${err.message}`);
      }
    }
  } else if (entry.id === 'agy') {
    if (info?.executable) {
      try {
        const out = execProbe(info.executable, ['models'], { platform, env, timeoutMs: 10000 });
        const parsedModels = parseAgyModelsOutput(out);
        for (const item of parsedModels) addModelOption(map, item.id, item.label);
        if (parsedModels.length) source = 'agy-cli';
      } catch (err) {
        console.warn(`[cli-agent] agy models failed: ${err.message}`);
      }
    }
  } else if (entry.id === 'dsh') {
    const dshHome = env.DSH_HOME || path.join(home, '.dsh');
    const ymlPaths = [
      path.join(dshHome, 'profiles', 'headless', 'cordis.patch.yml'),
      path.join(dshHome, 'cordis.patch.yml'),
    ];
    for (const yp of ymlPaths) {
      if (!existsSync(yp)) continue;
      const parsed = parseDshYamlModels(readFileSync(yp, 'utf8'));
      if (parsed.defaultModel && !defaultModel) defaultModel = parsed.defaultModel;
      for (const item of parsed.models) addModelOption(map, item.id, item.label);
      source = 'dsh-config';
    }
    if (!defaultModel) defaultModel = 'deepseek-flash';
    for (const fallbackId of ['deepseek-flash', 'deepseek-chat', 'deepseek-reasoner']) {
      addModelOption(map, fallbackId, fallbackId);
    }
  } else if (entry.id === 'opencode' && info?.executable) {
    try {
      const out = execProbe(info.executable, ['models'], { platform, env, timeoutMs: 8000 });
      for (const line of String(out || '').replace(ANSI_RE, '').split(/\r?\n/)) {
        const token = line.trim().split(/\s+/)[0] || '';
        if (token && MODEL_ID_RE.test(token) && /[/-]/.test(token)) addModelOption(map, token, token);
      }
      if (map.size) source = 'opencode-cli';
    } catch (err) {
      console.warn(`[cli-agent] opencode models failed: ${err.message}`);
    }
  } else if (entry.id === 'qwen' && info?.executable) {
    try {
      const out = execProbe(info.executable, ['--list-models'], { platform, env, timeoutMs: 8000 });
      for (const item of parseGeminiModelsOutput(out)) addModelOption(map, item.id, item.label);
      if (map.size) source = 'qwen-cli';
    } catch (err) {
      console.warn(`[cli-agent] qwen --list-models failed: ${err.message}`);
    }
  }

  return {
    ok: true,
    agentId: entry.id,
    defaultModel,
    models: [...map.values()],
    source,
  };
}

export function detectInstalledAgents({
  platform = process.platform,
  env = process.env,
  home = os.homedir(),
  probeVersions = true,
} = {}) {
  return CLI_AGENT_CATALOG.map((entry) => {
    const executable = resolveCliBinary(entry, { platform, env, home });
    const installed = Boolean(executable);
    const version = installed && probeVersions ? probeVersion(executable, { platform, env }) : '';
    return {
      id: entry.id,
      name: entry.name,
      vendor: entry.vendor,
      bin: entry.bin,
      desc: entry.desc,
      installed,
      executable,
      version,
    };
  });
}

export function extractInlineImages(messages) {
  if (!Array.isArray(messages)) return [];
  const images = [];
  for (const m of messages) {
    if (!m || !Array.isArray(m.content)) continue;
    for (const part of m.content) {
      if (part && part.type === 'image_url' && part.image_url && typeof part.image_url.url === 'string') {
        const match = part.image_url.url.match(/^data:image\/(png|jpeg|jpg|webp);base64,([A-Za-z0-9+/=]+)$/i);
        if (match) {
          const ext = match[1].toLowerCase() === 'jpeg' ? 'jpg' : match[1].toLowerCase();
          images.push({ ext, base64: match[2] });
        }
      }
    }
  }
  return images.slice(0, 2);
}

export function formatMessagesForCli(messages, { toolPolicy = 'none', imageFiles = [] } = {}) {
  if (!Array.isArray(messages) || messages.length === 0) {
    throw new TypeError('messages must be a non-empty array');
  }
  const blocks = [];
  for (const m of messages) {
    if (!m || typeof m !== 'object') throw new TypeError('invalid message entry');
    const filtered = privacyFilter(m.content);
    const text = typeof filtered === 'string'
      ? filtered
      : filtered.map((part) => (part.type === 'text' ? part.text : '[已附带本机图片]')).join('\n');
    const clean = text.trim();
    if (!clean) continue;
    const roleLabel = m.role === 'system' ? '系统指令' : (m.role === 'assistant' ? '助手上轮回复' : '用户输入');
    blocks.push(`【${roleLabel}】\n${clean}`);
  }
  if (!blocks.length) throw new CliAgentInputError('提示词内容为空');
  const preamble = toolPolicy === 'full'
    ? '你正在作为 StudyGuard 的高权限随身副脑回复，宿主已明确授权你按需调用自身内置工具、联网检索或命令解决宿主问题；涉及 StudyGuard 内部任务、专注与成长操作时请附带 <<ACTION:...>>。只输出最终中文答复。'
    : toolPolicy === 'readonly'
      ? '你正在作为 StudyGuard 的只读工具随身副脑回复，可按需使用只读读取/联网检索工具核实信息，禁止修改或删除本地文件；只输出最终中文答复文本。'
      : '你正在作为 StudyGuard 的纯文本推理引擎回复，禁止调用任何外部工具、禁止读写本地文件、禁止执行终端命令，只输出最终中文答复文本。';
  const imageNote = imageFiles.length
    ? `【宿主附带的本机图片文件】\n${imageFiles.map((f, i) => `图${i + 1}: ${f}`).join('\n')}`
    : '';
  return [preamble, ...(imageNote ? [imageNote] : []), ...blocks].join('\n\n');
}

function cleanCliReply(text) {
  return String(text || '')
    .replace(ANSI_RE, '')
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .trim();
}

export function runCliProcess(entry, {
  executable,
  prompt,
  model = '',
  toolPolicy = 'none',
  imageFiles = [],
  workDir = '',
  timeoutMs = 90000,
  platform = process.platform,
  env = process.env,
} = {}) {
  if (!entry || typeof entry.buildArgs !== 'function') throw new TypeError('invalid CLI agent entry');
  if (typeof executable !== 'string' || !executable.trim()) throw new CliAgentInputError('未找到该 Agent 的可执行文件');
  if (model && !MODEL_ID_RE.test(model)) throw new CliAgentInputError('模型名称格式无效');
  if (!VALID_TOOL_POLICIES.includes(toolPolicy)) throw new CliAgentInputError('Agent 工具权限档位无效');

  const outputFile = entry.usesOutputFile ? path.join(os.tmpdir(), `sg-cli-${entry.id}-${randomUUID()}.txt`) : '';
  const patchFile = entry.usesPatchFile && model ? path.join(os.tmpdir(), `sg-cli-${entry.id}-${randomUUID()}.yml`) : '';
  if (patchFile) {
    writeFileSync(patchFile, buildDshModelPatchYaml(model, { env }), 'utf8');
  }
  const cliArgs = entry.buildArgs({ model, outputFile, patchFile, imageFiles, toolPolicy });
  const spec = buildSpawnSpec(executable, cliArgs, platform, env);
  const spawnCwd = toolPolicy === 'none'
    ? os.tmpdir()
    : (workDir && existsSync(workDir) ? workDir : os.homedir());

  return new Promise((resolve, reject) => {
    const child = spawn(spec.command, spec.args, {
      cwd: spawnCwd,
      windowsHide: true,
      windowsVerbatimArguments: spec.windowsVerbatimArguments,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...env, NO_COLOR: '1', CI: '1' },
    });
    let stdout = '';
    let stderr = '';
    let settled = false;

    const cleanup = () => {
      for (const tmpPath of [outputFile, patchFile]) {
        if (tmpPath && existsSync(tmpPath)) {
          try { rmSync(tmpPath, { force: true }); } catch (err) { console.warn(`[cli-agent] cleanup failed: ${err.message}`); }
        }
      }
    };

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill();
      cleanup();
      reject(new CliAgentInputError(`${entry.name} 响应超时（>${Math.round(timeoutMs / 1000)}秒），请确认已登录且网络畅通`));
    }, Math.max(5000, Number(timeoutMs) || 90000));

    child.stdout.on('data', (chunk) => {
      if (stdout.length < 256000) stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk) => {
      if (stderr.length < 64000) stderr += chunk.toString('utf8');
    });
    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      cleanup();
      reject(new CliAgentInputError(`启动 ${entry.name} 失败：${err.message}`));
    });
    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      let fileText = '';
      if (outputFile && existsSync(outputFile)) {
        try { fileText = readFileSync(outputFile, 'utf8'); } catch (err) { console.warn(`[cli-agent] read output failed: ${err.message}`); }
      }
      cleanup();
      const reply = cleanCliReply(fileText || stdout);
      if (code !== 0) {
        const hint = cleanCliReply(stderr || stdout).slice(0, 180);
        reject(new CliAgentInputError(`${entry.name} 返回错误（退出码 ${code}）${hint ? `：${hint}` : ''}`));
        return;
      }
      if (!reply) {
        reject(new CliAgentInputError(`${entry.name} 未返回有效文本回复，请检查登录状态`));
        return;
      }
      resolve(reply);
    });

    child.stdin.on('error', (err) => {
      if (err && err.code !== 'EPIPE') {
        console.warn(`[cli-agent] stdin error: ${err.message}`);
      }
    });
    child.stdin.end(String(prompt || ''), 'utf8');
  });
}

function validateToolPolicy(value) {
  if (value === undefined) return 'none';
  if (typeof value !== 'string' || !VALID_TOOL_POLICIES.includes(value)) {
    throw new CliAgentInputError('Agent 工具权限档位无效（仅支持 none / readonly / full）');
  }
  return value;
}

function validateScopes(scopes) {
  if (!Array.isArray(scopes) || scopes.some((s) => !VALID_SCOPES.includes(s))) {
    throw new CliAgentInputError('授权范围无效');
  }
  return [...new Set(scopes)];
}

function validateDailyLimit(value) {
  if (value === undefined || value === null || value === '') return 0;
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0 || value > 5000) {
    throw new CliAgentInputError('每日调用上限必须为 0 至 5000 的整数');
  }
  return value;
}

function validateModels(models) {
  if (models === undefined || models === null) return {};
  if (typeof models !== 'object' || Array.isArray(models)) throw new CliAgentInputError('模型覆盖配置格式无效');
  const clean = {};
  for (const [id, val] of Object.entries(models)) {
    if (!CATALOG_MAP.has(id)) throw new CliAgentInputError(`未知 Agent：${id}`);
    if (typeof val !== 'string') throw new CliAgentInputError(`${id} 的模型名称必须为字符串`);
    const trimmed = val.trim();
    if (trimmed && !MODEL_ID_RE.test(trimmed)) throw new CliAgentInputError(`${id} 的模型名称格式无效`);
    if (trimmed) clean[id] = trimmed;
  }
  return clean;
}

export function createLocalCliAgents({
  file,
  write,
  meter = null,
  detectImpl = detectInstalledAgents,
  runImpl = runCliProcess,
  modelsImpl = discoverAgentModels,
} = {}) {
  if (typeof file !== 'string' || !file.trim()) throw new TypeError('createLocalCliAgents requires file path');
  if (typeof write !== 'function') throw new TypeError('createLocalCliAgents requires write function');

  let detectedCache = null;
  const modelsCache = new Map();

  function getDetected(refresh = false) {
    if (!detectedCache || refresh) {
      detectedCache = detectImpl();
      if (refresh) modelsCache.clear();
    }
    return detectedCache;
  }

  function getModels(agentId, { refresh = false } = {}) {
    if (typeof agentId !== 'string' || !CATALOG_MAP.has(agentId)) {
      throw new CliAgentInputError(`未知的 Agent：${agentId}`);
    }
    const info = getDetected(false).find((d) => d.id === agentId);
    if (!info || !info.installed) {
      throw new CliAgentInputError(`${CATALOG_MAP.get(agentId).name} 未安装，无法获取模型列表`);
    }
    if (!refresh && modelsCache.has(agentId)) return modelsCache.get(agentId);
    const result = modelsImpl(CATALOG_MAP.get(agentId), info);
    modelsCache.set(agentId, result);
    return result;
  }

  function defaultConfig() {
    return {
      version: 1,
      enabled: false,
      routeMode: 'local',
      toolPolicy: 'none',
      enabledAgents: [],
      activeAgent: '',
      fallbackOrder: true,
      scopes: ['tasks', 'memory', 'notes', 'modules'],
      dailyLimit: 0,
      models: {},
      revision: null,
    };
  }

  function read() {
    if (!existsSync(file)) return defaultConfig();
    const raw = JSON.parse(readFileSync(file, 'utf8'));
    if (!raw || typeof raw !== 'object' || typeof raw.enabled !== 'boolean' || typeof raw.revision !== 'string') {
      throw new Error('本机 Agent 配置格式异常');
    }
    if (!VALID_MODES.includes(raw.routeMode)) throw new CliAgentInputError('本机 Agent 模式无效');
    const toolPolicy = validateToolPolicy(raw.toolPolicy);
    if (!Array.isArray(raw.enabledAgents) || raw.enabledAgents.some((id) => !CATALOG_MAP.has(id))) {
      throw new CliAgentInputError('已启用 Agent 列表无效');
    }
    const enabledAgents = [...new Set(raw.enabledAgents)];
    const activeAgent = typeof raw.activeAgent === 'string' ? raw.activeAgent : '';
    if (activeAgent && !enabledAgents.includes(activeAgent)) {
      throw new CliAgentInputError('当前使用的 Agent 必须位于已启用列表中');
    }
    return {
      version: 1,
      enabled: raw.enabled,
      routeMode: raw.routeMode,
      toolPolicy,
      enabledAgents,
      activeAgent,
      fallbackOrder: raw.fallbackOrder !== false,
      scopes: validateScopes(raw.scopes ?? ['tasks', 'memory', 'notes', 'modules']),
      dailyLimit: validateDailyLimit(raw.dailyLimit),
      models: validateModels(raw.models),
      revision: raw.revision,
    };
  }

  function status({ refresh = false } = {}) {
    const cfg = read();
    const detected = getDetected(refresh);
    const detectedById = new Map(detected.map((d) => [d.id, d]));
    const usableEnabled = cfg.enabledAgents.filter((id) => detectedById.get(id)?.installed);
    const activeInstalled = Boolean(cfg.activeAgent && detectedById.get(cfg.activeAgent)?.installed);
    const effectiveActive = activeInstalled ? cfg.activeAgent : (usableEnabled[0] || '');
    const activeInfo = effectiveActive ? detectedById.get(effectiveActive) : null;
    const agents = detected.map((d) => ({
      ...d,
      enabled: cfg.enabledAgents.includes(d.id),
      active: d.id === effectiveActive && cfg.enabled,
      model: cfg.models[d.id] || '',
    }));
    const ready = Boolean(cfg.enabled && effectiveActive && activeInfo?.installed);
    return {
      ok: true,
      enabled: cfg.enabled,
      ready,
      routeMode: ready ? cfg.routeMode : 'local',
      toolPolicy: cfg.toolPolicy,
      enabledAgents: usableEnabled,
      activeAgent: effectiveActive,
      activeName: activeInfo ? activeInfo.name : '',
      fallbackOrder: cfg.fallbackOrder,
      scopes: cfg.scopes,
      dailyLimit: cfg.dailyLimit,
      models: cfg.models,
      revision: cfg.revision,
      installedCount: detected.filter((d) => d.installed).length,
      agents,
      ...(meter ? { usage: meter.status() } : {}),
    };
  }

  function withinBudget(st = status()) {
    if (!meter) return true;
    return meter.canReserve({ dailyLimit: st?.dailyLimit ?? 0 });
  }

  function canRoute(st, scope) {
    return Boolean(st && st.ready && st.routeMode !== 'local' && Array.isArray(st.scopes) && st.scopes.includes(scope));
  }

  async function infer(expectedState, messages, { agentId = '', modelOverride = '', toolPolicyOverride = '', timeoutMs = 90000, isActive = null } = {}) {
    const assertActive = () => {
      if (typeof isActive === 'function' && !isActive()) {
        const err = new Error('能力插件「多引擎 AI 与本地模型」当前已关闭');
        err.code = 'PLUGIN_DISABLED';
        throw err;
      }
    };
    assertActive();
    const st = status();
    if (!agentId) {
      if (!st.ready || st.routeMode === 'local') throw new CliAgentInputError('本机 Agent 复用未启用');
      if (expectedState && expectedState.revision !== st.revision) {
        throw new CliAgentInputError('本机 Agent 配置已变化，请重新刷新页面');
      }
    }
    if (modelOverride && !MODEL_ID_RE.test(modelOverride)) throw new CliAgentInputError('模型名称格式无效');
    const effectiveToolPolicy = toolPolicyOverride ? validateToolPolicy(toolPolicyOverride) : st.toolPolicy;
    const detectedById = new Map(st.agents.map((a) => [a.id, a]));
    const candidateIds = agentId
      ? [agentId]
      : (st.fallbackOrder
        ? [st.activeAgent, ...st.enabledAgents.filter((id) => id !== st.activeAgent)]
        : [st.activeAgent]);
    const validCandidates = candidateIds.filter((id) => detectedById.get(id)?.installed);
    if (!validCandidates.length) throw new CliAgentInputError('未检测到可用的已安装本机 Agent');

    const inlineImages = extractInlineImages(messages);
    const tempImageFiles = [];
    for (const img of inlineImages) {
      const imgPath = path.join(os.tmpdir(), `sg-cli-img-${randomUUID()}.${img.ext}`);
      writeFileSync(imgPath, Buffer.from(img.base64, 'base64'));
      tempImageFiles.push(imgPath);
    }
    const cleanupTempImages = () => {
      for (const f of tempImageFiles) {
        if (existsSync(f)) {
          try { rmSync(f, { force: true }); } catch (err) { console.warn(`[cli-agent] cleanup image failed: ${err.message}`); }
        }
      }
    };

    let lastError = null;
    try {
      const prompt = formatMessagesForCli(messages, { toolPolicy: effectiveToolPolicy, imageFiles: tempImageFiles });

      if (!agentId && meter) {
        try {
          meter.reserve({ dailyLimit: st.dailyLimit });
        } catch (err) {
          if (err instanceof BudgetExceededError) throw new CliAgentInputError(err.message);
          throw err;
        }
      }

      for (const id of validCandidates) {
        assertActive();
        const entry = CATALOG_MAP.get(id);
        const info = detectedById.get(id);
        try {
          const reply = await runImpl(entry, {
            executable: info.executable,
            prompt,
            model: (agentId && modelOverride) ? modelOverride : (st.models[id] || ''),
            toolPolicy: effectiveToolPolicy,
            imageFiles: tempImageFiles,
            timeoutMs,
          });
          return { reply, agentId: id, agentName: entry.name, toolPolicy: effectiveToolPolicy };
        } catch (err) {
          if (err && err.code === 'PLUGIN_DISABLED') throw err;
          lastError = err;
        }
      }
    } finally {
      cleanupTempImages();
    }
    throw lastError || new CliAgentInputError('本机 Agent 推理失败');
  }

  async function run(body) {
    if (!body || typeof body !== 'object') throw new CliAgentInputError('无效的本机 Agent 请求');
    const { action } = body;

    if (action === 'scan') {
      return status({ refresh: true });
    }

    if (action === 'models') {
      return getModels(body.agentId, { refresh: body.refresh === true });
    }

    const current = read();
    if (body.revision !== current.revision) {
      throw new CliAgentInputError('本机 Agent 配置已变化，请重新打开设置');
    }

    if (action === 'mode') {
      if (!VALID_MODES.includes(body.routeMode)) throw new CliAgentInputError('模式无效');
      const st = status();
      if (body.routeMode !== 'local' && !st.ready) {
        throw new CliAgentInputError('请先启用至少一个已安装的本机 Agent');
      }
      const next = { ...current, routeMode: body.routeMode, revision: randomUUID() };
      write(file, JSON.stringify(next, null, 2));
      return status();
    }

    if (action === 'select') {
      const target = typeof body.activeAgent === 'string' ? body.activeAgent.trim() : '';
      const st = status();
      if (!target || !current.enabledAgents.includes(target) || !st.agents.find((a) => a.id === target && a.installed)) {
        throw new CliAgentInputError('只能切换到已安装且已启用的 Agent');
      }
      const next = { ...current, activeAgent: target, revision: randomUUID() };
      write(file, JSON.stringify(next, null, 2));
      return status();
    }

    if (action === 'test') {
      const targetId = typeof body.agentId === 'string' && body.agentId.trim() ? body.agentId.trim() : status().activeAgent;
      if (!targetId || !CATALOG_MAP.has(targetId)) throw new CliAgentInputError('请选择要测试的已安装 Agent');
      const info = status().agents.find((a) => a.id === targetId);
      if (!info || !info.installed) throw new CliAgentInputError('该 Agent 未安装，无法测试');
      const modelOverride = typeof body.model === 'string' ? body.model.trim() : '';
      const started = Date.now();
      const out = await infer(null, [{ role: 'user', content: '请只回复两个字母：OK' }], { agentId: targetId, modelOverride, toolPolicyOverride: 'none', timeoutMs: 45000 });
      return { ok: true, agentId: out.agentId, agentName: out.agentName, reply: out.reply.slice(0, 120), elapsedMs: Date.now() - started };
    }

    if (action === 'save') {
      if (typeof body.enabled !== 'boolean') throw new CliAgentInputError('启用状态必须为布尔值');
      if (!Array.isArray(body.enabledAgents)) throw new CliAgentInputError('enabledAgents 必须为数组');
      const detected = getDetected(false);
      const installedIds = new Set(detected.filter((d) => d.installed).map((d) => d.id));
      const enabledAgents = [];
      for (const id of body.enabledAgents) {
        if (typeof id !== 'string' || !CATALOG_MAP.has(id)) throw new CliAgentInputError(`未知的 Agent：${id}`);
        if (!installedIds.has(id)) throw new CliAgentInputError(`${CATALOG_MAP.get(id).name} 未安装，无法启用`);
        if (!enabledAgents.includes(id)) enabledAgents.push(id);
      }
      if (body.enabled && enabledAgents.length === 0) {
        throw new CliAgentInputError('启用本机 Agent 复用时，请至少勾选 1 个已安装的 Agent');
      }
      let activeAgent = typeof body.activeAgent === 'string' ? body.activeAgent.trim() : '';
      if (enabledAgents.length === 0) {
        activeAgent = '';
      } else if (!activeAgent) {
        activeAgent = enabledAgents[0];
      } else if (!enabledAgents.includes(activeAgent)) {
        throw new CliAgentInputError('实际使用的 Agent 必须在已启用列表中');
      }
      const fallbackOrder = body.fallbackOrder === undefined ? current.fallbackOrder : Boolean(body.fallbackOrder);
      const scopes = 'scopes' in body ? validateScopes(body.scopes) : current.scopes;
      const dailyLimit = 'dailyLimit' in body ? validateDailyLimit(body.dailyLimit) : current.dailyLimit;
      const models = 'models' in body ? validateModels(body.models) : current.models;
      const toolPolicy = 'toolPolicy' in body ? validateToolPolicy(body.toolPolicy) : current.toolPolicy;
      if (toolPolicy === 'full' && current.toolPolicy !== 'full' && body.confirmFullTools !== true) {
        throw new CliAgentInputError('开启完整 Agent 工具权限前，必须明确确认风险');
      }
      let routeMode = 'routeMode' in body ? body.routeMode : current.routeMode;
      if (!VALID_MODES.includes(routeMode)) throw new CliAgentInputError('调度模式无效');
      if (!body.enabled) {
        routeMode = 'local';
      } else if (routeMode === 'local' && !current.enabled) {
        routeMode = 'agent';
      }
      const next = {
        version: 1,
        enabled: body.enabled,
        routeMode,
        toolPolicy,
        enabledAgents,
        activeAgent,
        fallbackOrder,
        scopes,
        dailyLimit,
        models,
        revision: randomUUID(),
      };
      write(file, JSON.stringify(next, null, 2));
      return status();
    }

    throw new CliAgentInputError('未知的本机 Agent 操作');
  }

  return { status, withinBudget, canRoute, infer, run };
}
