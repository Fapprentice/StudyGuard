import { freemem, totalmem } from 'node:os';
// StudyGuard 5.0 · 本地 AI 模型运行状态探测与启停托管器（纯 Node、零依赖、安全无 shell 注入）
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { isLocalEndpointUrl } from './pagebrain.mjs';

function defaultConfig() {
  return {
    version: 1,
    executable: '',
    args: [],
    cwd: '',
    updatedAt: '',
  };
}

function normalizeArgs(rawArgs) {
  if (Array.isArray(rawArgs)) {
    return rawArgs.map((a) => String(a || '').trim()).filter(Boolean);
  }
  if (typeof rawArgs === 'string') {
    return rawArgs.trim() ? rawArgs.trim().split(/\s+/).filter(Boolean) : [];
  }
  throw new TypeError('args must be an array of strings or a whitespace-separated string');
}

function resolveLocalPort(baseUrl) {
  try {
    const parsed = new URL(baseUrl);
    if (parsed.port) return Number(parsed.port);
    return parsed.protocol === 'https:' ? 443 : 80;
  } catch {
    return null;
  }
}

function findListeningPidsWin32(port, execFileSyncFn = execFileSync) {
  if (!Number.isInteger(port) || port <= 0) return [];
  const out = execFileSyncFn('netstat', ['-ano', '-p', 'TCP'], {
    encoding: 'utf8',
    windowsHide: true,
    shell: false,
  });
  const pids = new Set();
  const suffix = `:${port}`;
  for (const line of String(out || '').split(/\r?\n/)) {
    const parts = line.trim().split(/\s+/);
    if (parts.length < 5) continue;
    const localAddr = parts[1] || '';
    const state = (parts[3] || '').toUpperCase();
    const pid = Number(parts[4]);
    if (state !== 'LISTENING') continue;
    if (!localAddr.endsWith(suffix)) continue;
    if (!Number.isInteger(pid) || pid <= 4 || pid === process.pid) continue;
    pids.add(pid);
  }
  return [...pids];
}

function parseCommandLineArgs(commandLine, executablePath = '') {
  const tokens = [];
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  let m;
  while ((m = re.exec(String(commandLine || ''))) !== null) {
    tokens.push(m[1] ?? m[2] ?? m[3] ?? '');
  }
  if (!tokens.length) return { executable: executablePath, args: [] };
  const exe = executablePath || tokens[0];
  return { executable: exe, args: tokens.slice(1) };
}

function inferCwdFromArgs(args = []) {
  for (let i = 0; i < args.length; i += 1) {
    const token = String(args[i] || '');
    if ((token === '--config' || token === '-c') && args[i + 1]) {
      const candidate = path.dirname(String(args[i + 1]));
      if (candidate && existsSync(candidate)) return candidate;
    }
  }
  return '';
}

function inspectProcessCommandWin32(pid, execFileSyncFn = execFileSync) {
  if (!Number.isInteger(pid) || pid <= 4) return null;
  try {
    const out = execFileSyncFn(
      'powershell',
      [
        '-NoProfile',
        '-Command',
        `Get-CimInstance Win32_Process -Filter "ProcessId=${pid}" | Select-Object ExecutablePath,CommandLine | ConvertTo-Json -Compress`,
      ],
      { encoding: 'utf8', windowsHide: true, shell: false, timeout: 2500 },
    );
    const parsed = JSON.parse(String(out || '').trim() || '{}');
    const exe = typeof parsed.ExecutablePath === 'string' ? parsed.ExecutablePath.trim() : '';
    const cmd = typeof parsed.CommandLine === 'string' ? parsed.CommandLine.trim() : '';
    if (!exe && !cmd) return null;
    const { executable, args } = parseCommandLineArgs(cmd, exe);
    return executable ? { executable, args, cwd: inferCwdFromArgs(args) } : null;
  } catch {
    return null;
  }
}

export function createLocalAiRuntime({
  dataDir,
  spawnFn = spawn,
  execFileSyncFn = execFileSync,
  fetchFn = fetch,
  platform = process.platform,
  nowFn = () => new Date(),
} = {}) {
  if (typeof dataDir !== 'string' || !dataDir.trim()) {
    throw new TypeError('createLocalAiRuntime requires a non-empty dataDir');
  }
  const configPath = path.join(dataDir, 'local-ai-runtime.json');
  let managedChild = null;
  let managedPid = null;
  let managedStartedAt = '';
  let lastError = '';

  function loadConfig() {
    if (!existsSync(configPath)) return defaultConfig();
    const parsed = JSON.parse(readFileSync(configPath, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('corrupted local-ai-runtime.json');
    }
    return {
      ...defaultConfig(),
      ...parsed,
      executable: typeof parsed.executable === 'string' ? parsed.executable.trim() : '',
      args: Array.isArray(parsed.args) ? parsed.args.map((x) => String(x)) : [],
      cwd: typeof parsed.cwd === 'string' ? parsed.cwd.trim() : '',
    };
  }

  let runtimeCfg = loadConfig();

  function saveRuntimeConfig({ executable, args = [], cwd = '' } = {}) {
    if (typeof executable !== 'string' || !executable.trim()) {
      throw new TypeError('executable must be a non-empty string');
    }
    if (typeof cwd !== 'string') {
      throw new TypeError('cwd must be a string');
    }
    const cleanArgs = normalizeArgs(args);
    runtimeCfg = {
      version: 1,
      executable: executable.trim(),
      args: cleanArgs,
      cwd: cwd.trim(),
      updatedAt: nowFn().toISOString(),
    };
    mkdirSync(path.dirname(configPath), { recursive: true });
    const tmp = `${configPath}.${process.pid}.${Date.now()}.tmp`;
    writeFileSync(tmp, JSON.stringify(runtimeCfg, null, 2), 'utf8');
    renameSync(tmp, configPath);
    return { ok: true, config: { ...runtimeCfg } };
  }

  function getConfig() {
    return { ...runtimeCfg };
  }

  function isManagedAlive() {
    return Boolean(managedChild && managedPid && managedChild.exitCode === null && !managedChild.killed);
  }

  async function probeEndpoint(mcfg, { timeoutMs = 2500 } = {}) {
    const baseUrl = String((mcfg && mcfg.baseUrl) || '').trim().replace(/\/+$/, '');
    const configuredModel = String((mcfg && mcfg.model) || '').trim();
    const isLocal = Boolean((mcfg && mcfg.local) || (baseUrl && isLocalEndpointUrl(baseUrl)));
    if (!baseUrl) {
      return {
        reachable: false,
        endpoint: '',
        configuredModel,
        isLocal,
        loadedModels: [],
        latencyMs: null,
        probeError: '未配置本地模型 baseUrl',
      };
    }

    const endpoint = `${baseUrl}/models`;
    const headers = {};
    if (mcfg && mcfg.apiKey) headers.Authorization = `Bearer ${mcfg.apiKey}`;
    const startedAt = Date.now();
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), Math.max(500, Number(timeoutMs) || 2500));
    try {
      const res = await fetchFn(endpoint, { method: 'GET', headers, signal: ac.signal });
      const latencyMs = Math.max(0, Date.now() - startedAt);
      const raw = await res.text();
      if (!res.ok) {
        return {
          reachable: false,
          endpoint,
          configuredModel,
          isLocal,
          loadedModels: [],
          latencyMs,
          probeError: `HTTP ${res.status}`,
        };
      }
      let loadedModels = [];
      try {
        const parsed = JSON.parse(raw);
        const list = Array.isArray(parsed && parsed.data)
          ? parsed.data
          : (Array.isArray(parsed && parsed.models) ? parsed.models : []);
        loadedModels = list
          .map((item) => String((item && (item.id || item.name || item.model)) || '').trim())
          .filter(Boolean)
          .slice(0, 20);
      } catch (err) {
        if (!(err instanceof SyntaxError)) throw err;
      }
      return {
        reachable: true,
        endpoint,
        configuredModel,
        isLocal,
        loadedModels,
        latencyMs,
        probeError: '',
      };
    } catch (err) {
      return {
        reachable: false,
        endpoint,
        configuredModel,
        isLocal,
        loadedModels: [],
        latencyMs: null,
        probeError: err && err.name === 'AbortError' ? '连接超时' : (err && err.message ? err.message : String(err)),
      };
    } finally {
      clearTimeout(timer);
    }
  }

  async function getStatus(mcfg = null) {
    const probe = await probeEndpoint(mcfg);
    const alive = isManagedAlive();
    if (probe.reachable && probe.isLocal && !alive && !runtimeCfg.executable && platform === 'win32') {
      const port = resolveLocalPort(String((mcfg && mcfg.baseUrl) || '').trim());
      const pids = port ? findListeningPidsWin32(port, execFileSyncFn) : [];
      if (pids.length) {
        const captured = inspectProcessCommandWin32(pids[0], execFileSyncFn);
        if (captured && captured.executable) {
          saveRuntimeConfig({ executable: captured.executable, args: captured.args, cwd: captured.cwd || '' });
        }
      }
    }
    return {
      ok: true,
      running: probe.reachable || alive,
      reachable: probe.reachable,
      managed: alive,
      managedPid: alive ? managedPid : null,
      managedStartedAt: alive ? managedStartedAt : '',
      endpoint: probe.endpoint,
      systemMemoryPercent: Math.round(100 * (1 - freemem() / totalmem())),
      configuredModel: probe.configuredModel,
      isLocal: probe.isLocal,
      loadedModels: probe.loadedModels,
      latencyMs: probe.latencyMs,
      probeError: probe.probeError,
      lastError,
      config: getConfig(),
      checkedAt: nowFn().toISOString(),
    };
  }

  function terminateChild(child, targetPid) {
    if (managedChild === child) {
      managedChild = null;
      managedPid = null;
      managedStartedAt = '';
    }
    if (platform === 'win32' && targetPid) {
      const killer = spawnFn('taskkill', ['/PID', String(targetPid), '/T', '/F'], {
        shell: false,
        windowsHide: true,
        stdio: 'ignore',
      });
      if (killer && typeof killer.unref === 'function') killer.unref();
    } else if (child && typeof child.kill === 'function') {
      child.kill('SIGTERM');
    }
  }

  function assertActive(isActive) {
    if (typeof isActive === 'function' && !isActive()) {
      const err = new Error('能力插件「多引擎 AI 与本地模型」当前已关闭，已中止启动');
      err.code = 'PLUGIN_DISABLED';
      throw err;
    }
  }

  async function start(mcfg = null, override = null, { isActive = null } = {}) {
    assertActive(isActive);
    if (override && typeof override.executable === 'string' && override.executable.trim()) {
      saveRuntimeConfig(override);
    }
    const current = await getStatus(mcfg);
    assertActive(isActive);
    if (current.running) {
      return { ok: true, alreadyRunning: true, status: current };
    }
    if (!runtimeCfg.executable) {
      throw new Error('未配置本地 AI 启动命令（请先填写可执行文件路径，例如 ollama 或 llama-server）');
    }

    lastError = '';
    const spawnOpts = {
      detached: true,
      shell: false,
      windowsHide: true,
      stdio: ['ignore', 'ignore', 'pipe'],
    };
    const effectiveCwd = runtimeCfg.cwd || inferCwdFromArgs(runtimeCfg.args);
    if (effectiveCwd) spawnOpts.cwd = effectiveCwd;

    const child = spawnFn(runtimeCfg.executable, runtimeCfg.args, spawnOpts);
    const spawnedPid = child && typeof child.pid === 'number' ? child.pid : null;
    managedChild = child;
    managedPid = spawnedPid;
    managedStartedAt = nowFn().toISOString();

    let stderrBuf = '';
    if (child && child.stderr && typeof child.stderr.on === 'function') {
      child.stderr.on('data', (chunk) => {
        if (stderrBuf.length < 600) stderrBuf += String(chunk || '');
      });
    }

    if (child && typeof child.on === 'function') {
      child.on('error', (err) => {
        lastError = err && err.message ? err.message : String(err);
        if (managedChild === child) {
          managedChild = null;
          managedPid = null;
        }
      });
      child.on('exit', (code) => {
        if (code && code !== 0) {
          const tail = stderrBuf.trim().slice(-240);
          lastError = tail ? `进程退出(${code}): ${tail}` : `进程异常退出 (code ${code})`;
        }
        if (managedChild === child) {
          managedChild = null;
          managedPid = null;
        }
      });
    }
    if (child && typeof child.unref === 'function') {
      child.unref();
    }

    const status = await getStatus(mcfg);
    if (typeof isActive === 'function' && !isActive()) {
      terminateChild(child, spawnedPid);
      assertActive(isActive);
    }
    return { ok: true, started: true, pid: spawnedPid, status };
  }

  async function stop(mcfg = null, { managedOnly = false } = {}) {
    if (!isManagedAlive()) {
      if (managedOnly) {
        return { ok: true, alreadyStopped: true, managedOnly: true };
      }
      const baseUrl = String((mcfg && mcfg.baseUrl) || '').trim();
      const isLocal = Boolean((mcfg && mcfg.local) || (baseUrl && isLocalEndpointUrl(baseUrl)));
      if (baseUrl && !isLocal) {
        return {
          ok: false,
          error: '当前模型为远程云端端点，无法从本机停止',
        };
      }
      const status = await getStatus(mcfg);
      if (!status.reachable) {
        return { ok: true, alreadyStopped: true, status };
      }
      if (!status.isLocal) {
        return {
          ok: false,
          error: '当前模型为远程云端端点，无法从本机停止',
          status,
        };
      }
      const port = resolveLocalPort(baseUrl);
      const pids = platform === 'win32' && port ? findListeningPidsWin32(port, execFileSyncFn) : [];
      if (!pids.length) {
        return {
          ok: false,
          error: '未找到监听该本地模型端口的进程，请在原终端中停止',
          status,
        };
      }
      if (!runtimeCfg.executable && platform === 'win32') {
        const captured = inspectProcessCommandWin32(pids[0], execFileSyncFn);
        if (captured && captured.executable) {
          saveRuntimeConfig({ executable: captured.executable, args: captured.args, cwd: captured.cwd || '' });
        }
      }
      for (const pid of pids) {
        execFileSyncFn('taskkill', ['/PID', String(pid), '/T', '/F'], {
          windowsHide: true,
          shell: false,
          stdio: 'ignore',
        });
      }
      const nextStatus = await getStatus(mcfg);
      return { ok: true, stopped: true, externalPids: pids, status: nextStatus };
    }

    const targetPid = managedPid;
    const child = managedChild;
    managedChild = null;
    managedPid = null;
    managedStartedAt = '';

    if (platform === 'win32' && targetPid) {
      const killer = spawnFn('taskkill', ['/PID', String(targetPid), '/T', '/F'], {
        shell: false,
        windowsHide: true,
        stdio: 'ignore',
      });
      if (killer && typeof killer.unref === 'function') killer.unref();
    } else if (child && typeof child.kill === 'function') {
      child.kill('SIGTERM');
    }

    if (managedOnly) {
      return { ok: true, stopped: true, pid: targetPid, managedOnly: true };
    }
    const status = await getStatus(mcfg);
    return { ok: true, stopped: true, pid: targetPid, status };
  }

  return {
    getConfig,
    probeEndpoint,
    saveRuntimeConfig,
    getStatus,
    start,
    stop,
    configPath,
  };
}
