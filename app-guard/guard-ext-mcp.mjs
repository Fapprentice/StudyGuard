// MCP 客户端配置一键接入 & Chrome/Edge 浏览器扩展安装器
// 独立于守护核心业务，仅负责外部客户端配置文件备份写入与扩展目录同步。

import { spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

function writeTextAtomic(filePath, content) {
  mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmp, content, 'utf8');
  renameSync(tmp, filePath);
}

const MCP_NAME = 'study-guard';
const DSH_MCP_BEGIN = '# === StudyGuard MCP BEGIN ===';
const DSH_MCP_END = '# === StudyGuard MCP END ===';
const EXT_FILES = ['manifest.json', 'bg.js', 'cs.js', 'popup.html', 'popup.js'];

export function createExtMcpInstaller({ mcpPath, extSrc, dataDir, getAgent, log }) {
  if (typeof mcpPath !== 'string' || !mcpPath.trim()) {
    throw new TypeError('createExtMcpInstaller requires a non-empty mcpPath');
  }
  if (typeof extSrc !== 'string' || !extSrc.trim()) {
    throw new TypeError('createExtMcpInstaller requires a non-empty extSrc');
  }
  if (typeof dataDir !== 'string' || !dataDir.trim()) {
    throw new TypeError('createExtMcpInstaller requires a non-empty dataDir');
  }
  if (typeof getAgent !== 'function' || typeof log !== 'function') {
    throw new TypeError('createExtMcpInstaller requires getAgent and log functions');
  }

  const extAppData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  const extDir = process.env.GUARD_DATA_DIR && path.resolve(dataDir) !== path.resolve(extAppData, 'study-guard', 'data')
    ? path.join(dataDir, 'extension')
    : path.join(extAppData, 'study-guard', 'extension');
  let extPing = null;

  function mcpTargets() {
    const home = os.homedir();
    const appdata = process.env.APPDATA || path.join(home, 'AppData', 'Roaming');
    return [
      { key: 'workbuddy', name: 'WorkBuddy', kind: 'json', file: path.join(home, '.workbuddy', 'mcp.json'), how: '本机 WorkBuddy 客户端' },
      { key: 'claude', name: 'Claude Desktop', kind: 'json', file: path.join(appdata, 'Claude', 'claude_desktop_config.json'), how: '需完全退出再打开' },
      { key: 'claude-code', name: 'Claude Code', kind: 'json', file: path.join(home, '.claude.json'), how: '命令行版' },
      { key: 'codex', name: 'Codex', kind: 'toml', file: path.join(home, '.codex', 'config.toml'), how: '写 [mcp_servers.study-guard] 段' },
      { key: 'gemini', name: 'Gemini CLI', kind: 'json', file: path.join(home, '.gemini', 'settings.json'), how: '命令行版' },
      { key: 'dsh', name: 'DeepSeek Harness (DSH)', kind: 'dsh', file: path.join(home, '.dsh', 'profiles', 'desktop', 'cordis.patch.yml'), how: '写入 desktop profile，重启 DSH 后生效' },
    ];
  }

  function mcpEntry(port, clientKey = '') {
    const agent = getAgent();
    const env = { STUDYGUARD_TOKEN: agent.token, STUDYGUARD_URL: 'http://127.0.0.1:' + port };
    if (clientKey) env.STUDYGUARD_CLIENT = clientKey;
    return { command: 'node', args: [mcpPath], env };
  }

  function mcpTomlBlock(port, clientKey) {
    const e = mcpEntry(port, clientKey);
    const q = (v) => JSON.stringify(String(v));
    return [
      `[mcp_servers.${MCP_NAME}]`,
      `command = ${q(e.command)}`,
      `args = [${e.args.map(q).join(', ')}]`,
      '',
      `[mcp_servers.${MCP_NAME}.env]`,
      ...Object.entries(e.env).map(([k, v]) => `${k} = ${q(v)}`),
    ].join('\n');
  }

  function mcpDshBlock(port, clientKey) {
    const e = mcpEntry(port, clientKey);
    const y = (v) => `'${String(v).replace(/'/g, "''")}'`;
    return [
      DSH_MCP_BEGIN,
      '- insert:',
      '    - id: mcp-study-guard',
      "      name: '@deepseek-ai/dsh-mcp-client'",
      '      config:',
      `        serverName: ${MCP_NAME}`,
      '        transport: stdio',
      `        command: ${y(e.command)}`,
      '        args:',
      `          - ${y(e.args[0])}`,
      '        env:',
      ...Object.entries(e.env).map(([k, v]) => `          ${k}: ${y(v)}`),
      DSH_MCP_END,
    ].join(os.EOL);
  }

  function mcpDshRange(text) {
    const start = text.indexOf(DSH_MCP_BEGIN);
    const end = text.indexOf(DSH_MCP_END);
    if (start < 0 && end < 0) return null;
    if (start < 0 || end < start || text.indexOf(DSH_MCP_BEGIN, start + 1) >= 0 || text.indexOf(DSH_MCP_END, end + 1) >= 0) return false;
    return { start, end: end + DSH_MCP_END.length };
  }

  function stripTomlSections(text, name) {
    const out = [];
    let skip = false;
    for (const line of text.split('\n')) {
      const m = line.match(/^\s*\[([^\]]+)\]/);
      if (m) {
        const sec = m[1].trim();
        skip = sec === name || sec.startsWith(name + '.');
      }
      if (!skip) out.push(line);
    }
    return out.join('\n').replace(/\n{3,}/g, '\n\n').replace(/\s+$/, '') + '\n';
  }

  function mcpStatus(t, port) {
    let text;
    try {
      text = readFileSync(t.file, 'utf8');
    } catch (err) {
      if (err && err.code === 'ENOENT') {
        return { ...t, status: 'missing', detail: '没找到配置文件' };
      }
      log('MCP-READ-ERR', t.name, (err && err.message) || String(err));
      return { ...t, status: 'broken', detail: '无法读取配置文件：' + ((err && err.message) || String(err)) };
    }
    const want = mcpEntry(port, t.key);
    if (t.kind === 'dsh') {
      const range = mcpDshRange(text);
      if (range === false) return { ...t, status: 'broken', detail: 'StudyGuard 配置标记不完整或重复' };
      if (!range) {
        const unmanaged = /^\s*- id:\s*mcp-study-guard\s*$|^\s*serverName:\s*['"]?study-guard['"]?\s*$/m.test(text);
        return unmanaged
          ? { ...t, status: 'broken', detail: '发现未托管的同名 DSH 配置' }
          : { ...t, status: 'absent', detail: '还没接入' };
      }
      const current = text.slice(range.start, range.end).replace(/\r\n/g, '\n');
      const expected = mcpDshBlock(port, t.key).replace(/\r\n/g, '\n');
      const same = current === expected;
      return { ...t, status: same ? 'ok' : 'stale', detail: same ? '已接入' : '配置与当前 token/端口不一致' };
    }
    if (t.kind === 'json') {
      let cfg;
      try { cfg = JSON.parse(text || '{}'); } catch (err) {
        log('MCP-PARSE-ERR', t.name, (err && err.message) || String(err));
        return { ...t, status: 'broken', detail: '配置文件不是合法 JSON' };
      }
      const cur = (cfg.mcpServers || {})[MCP_NAME];
      if (!cur) return { ...t, status: 'absent', detail: '还没接入' };
      const same = JSON.stringify(cur) === JSON.stringify(want);
      return { ...t, status: same ? 'ok' : 'stale', detail: same ? '已接入' : '配置与当前 token/端口不一致' };
    }
    const has = new RegExp(`^\\s*\\[mcp_servers\\.${MCP_NAME}[^\\]]*\\]`, 'm').test(text);
    if (!has) return { ...t, status: 'absent', detail: '还没接入' };
    const same = text.includes(want.env.STUDYGUARD_TOKEN) && text.includes(want.env.STUDYGUARD_URL)
      && text.includes(want.env.STUDYGUARD_CLIENT || '');
    return { ...t, status: same ? 'ok' : 'stale', detail: same ? '已接入' : '配置与当前 token/端口不一致' };
  }

  function installMcp(key, port) {
    const t = mcpTargets().find((x) => x.key === key);
    if (!t) return { ok: false, msg: '不认识的客户端' };
    if (!existsSync(t.file)) {
      return { ok: false, msg: `没找到 ${t.file}。先把这个客户端打开一次，让它自己生成配置文件` };
    }
    let text;
    try { text = readFileSync(t.file, 'utf8'); } catch (e) {
      return { ok: false, msg: '读不到配置文件：' + e.message };
    }
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const backup = t.file + '.bak-' + stamp;

    if (t.kind === 'dsh') {
      const range = mcpDshRange(text);
      if (range === false) return { ok: false, msg: 'StudyGuard 的 DSH 配置标记不完整或重复，没敢改' };
      if (!range && /^\s*- id:\s*mcp-study-guard\s*$|^\s*serverName:\s*['"]?study-guard['"]?\s*$/m.test(text)) {
        return { ok: false, msg: '发现未托管的同名 DSH 配置，没敢覆盖' };
      }
      const block = mcpDshBlock(port, t.key);
      const next = range
        ? text.slice(0, range.start) + block + text.slice(range.end)
        : (text.trimEnd() ? text.trimEnd() + os.EOL + os.EOL : '') + block + os.EOL;
      if (next === text) return { ok: true, action: 'unchanged', file: t.file, name: t.name, msg: '本来就是最新配置，没改动' };
      try { copyFileSync(t.file, backup); } catch (e) { return { ok: false, msg: '备份失败，没敢写：' + e.message }; }
      try { writeTextAtomic(t.file, next); } catch (e) {
        return { ok: false, msg: '写入失败：' + e.message + '（备份在 ' + backup + '）' };
      }
      log('MCP-INSTALL', t.name, `${range ? '更新' : '新增'} study-guard → ${t.file}`);
      return {
        ok: true, action: range ? 'updated' : 'added', file: t.file, backup, name: t.name,
        msg: `${range ? '已更新' : '已写入'} ${t.name}，重启 DSH 后生效`,
      };
    }

    if (t.kind === 'json') {
      let cfg;
      try { cfg = JSON.parse(text || '{}'); } catch (err) {
        log('MCP-PARSE-ERR', t.name, (err && err.message) || String(err));
        return { ok: false, msg: '配置文件不是合法 JSON，没敢动。可以用下面的手动配置' };
      }
      if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg)) {
        return { ok: false, msg: '配置文件结构不认识，没敢动' };
      }
      cfg.mcpServers = (cfg.mcpServers && typeof cfg.mcpServers === 'object') ? cfg.mcpServers : {};
      const want = mcpEntry(port, t.key);
      const prev = cfg.mcpServers[MCP_NAME];
      if (prev && JSON.stringify(prev) === JSON.stringify(want)) {
        return { ok: true, action: 'unchanged', file: t.file, name: t.name, msg: '本来就是最新配置，没改动' };
      }
      try { copyFileSync(t.file, backup); } catch (e) { return { ok: false, msg: '备份失败，没敢写：' + e.message }; }
      cfg.mcpServers[MCP_NAME] = want;
      try {
        writeTextAtomic(t.file, JSON.stringify(cfg, null, 2));
      } catch (e) {
        return { ok: false, msg: '写入失败：' + e.message + '（备份在 ' + backup + '）' };
      }
      log('MCP-INSTALL', t.name, `${prev ? '更新' : '新增'} study-guard → ${t.file}`);
      return {
        ok: true, action: prev ? 'updated' : 'added', file: t.file, backup, name: t.name,
        msg: `${prev ? '已更新' : '已写入'} ${t.name}，重启客户端后生效`,
      };
    }

    const had = new RegExp(`^\\s*\\[mcp_servers\\.${MCP_NAME}[^\\]]*\\]`, 'm').test(text);
    const next = stripTomlSections(text, `mcp_servers.${MCP_NAME}`) + '\n' + mcpTomlBlock(port, t.key) + '\n';
    if (next === text) return { ok: true, action: 'unchanged', file: t.file, name: t.name, msg: '本来就是最新配置，没改动' };
    try { copyFileSync(t.file, backup); } catch (e) { return { ok: false, msg: '备份失败，没敢写：' + e.message }; }
    try {
      writeTextAtomic(t.file, next);
    } catch (e) {
      return { ok: false, msg: '写入失败：' + e.message + '（备份在 ' + backup + '）' };
    }
    log('MCP-INSTALL', t.name, `${had ? '更新' : '新增'} study-guard → ${t.file}`);
    return {
      ok: true, action: had ? 'updated' : 'added', file: t.file, backup, name: t.name,
      msg: `${had ? '已更新' : '已写入'} ${t.name}，重启客户端后生效`,
    };
  }

  function extBrowsers() {
    const pf = process.env['ProgramFiles'] || 'C:\\Program Files';
    const pf86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
    const local = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    const defs = [
      {
        key: 'chrome', name: 'Chrome', page: 'chrome://extensions/',
        exes: [
          path.join(local, 'Google', 'Chrome', 'Application', 'chrome.exe'),
          path.join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'),
          path.join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
        ],
      },
      {
        key: 'edge', name: 'Edge', page: 'edge://extensions/',
        exes: [
          path.join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
          path.join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
          path.join(local, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
        ],
      },
    ];
    return defs.map((b) => {
      const exe = b.exes.find((p) => existsSync(p)) || '';
      return { key: b.key, name: b.name, page: b.page, exe, found: !!exe };
    });
  }

  function extHosts(port) {
    return [`http://127.0.0.1:${port}/*`, `http://localhost:${port}/*`];
  }

  function extManifestFor(port) {
    const m = JSON.parse(readFileSync(path.join(extSrc, 'manifest.json'), 'utf8'));
    const hosts = Array.isArray(m.host_permissions) ? m.host_permissions.slice() : [];
    for (const h of extHosts(port)) if (!hosts.includes(h)) hosts.push(h);
    m.host_permissions = hosts;
    const csp = m.content_security_policy && typeof m.content_security_policy.extension_pages === 'string'
      ? m.content_security_policy.extension_pages
      : '';
    if (csp && /connect-src\s+[^;]+/i.test(csp)) {
      const origins = [`http://127.0.0.1:${port}`, `http://localhost:${port}`];
      m.content_security_policy = {
        ...m.content_security_policy,
        extension_pages: csp.replace(/connect-src\s+([^;]+)/i, (_full, list) => {
          const parts = list.trim().split(/\s+/);
          for (const origin of origins) if (!parts.includes(origin)) parts.push(origin);
          return `connect-src ${parts.join(' ')}`;
        }),
      };
    }
    return m;
  }

  function noteExtPing(ext) {
    if (!ext || typeof ext !== 'object') return;
    extPing = {
      at: Date.now(),
      ver: String(ext.v || ''),
      port: Number(ext.port) || 0,
      browser: String(ext.b || ''),
    };
  }

  function extStatus(port) {
    const s = {
      dir: extDir, src: extSrc, port: Number(port),
      browsers: extBrowsers(), version: '', pingAt: null, pingVer: '',
      status: 'absent', detail: '还没安装',
    };
    const missing = EXT_FILES.filter((f) => !existsSync(path.join(extDir, f)));
    if (missing.length) {
      s.detail = '还没安装（缺 ' + missing.join('、') + '）';
      return s;
    }
    let m;
    try { m = JSON.parse(readFileSync(path.join(extDir, 'manifest.json'), 'utf8')); }
    catch (err) {
      log('EXT-MANIFEST-ERR', '', (err && err.message) || String(err));
      s.status = 'broken';
      s.detail = 'manifest.json 读不出来，点一下重新安装';
      return s;
    }
    s.version = String(m.version || '');
    const hostsOk = extHosts(port).every((h) => (Array.isArray(m.host_permissions) ? m.host_permissions : []).includes(h));
    let cfgOk = false;
    try { cfgOk = Number(JSON.parse(readFileSync(path.join(extDir, 'config.json'), 'utf8')).port) === Number(port); }
    catch (err) { log('GUARD-WARN', '', (err && err.message) || String(err)); }
    const sameSrc = ['bg.js', 'cs.js', 'popup.html', 'popup.js'].every((f) => {
      try { return readFileSync(path.join(extDir, f), 'utf8') === readFileSync(path.join(extSrc, f), 'utf8'); }
      catch (err) {
        log('EXT-DIFF-WARN', f, (err && err.message) || String(err));
        return false;
      }
    });
    if (!hostsOk || !cfgOk || !sameSrc) {
      s.status = 'stale';
      s.detail = '文件在，但和当前端口/版本对不上，点一下重新安装';
    } else if (extPing && Date.now() - extPing.at < 10 * 60 * 1000) {
      s.status = 'running';
      s.detail = '已装好 · 正在上报';
      s.pingAt = new Date(extPing.at).toISOString();
      s.pingVer = extPing.ver;
    } else {
      s.status = 'prepared';
      s.detail = '已准备好，还差在浏览器里加载一下';
    }
    return s;
  }

  function ensureExtFiles(port) {
    if (!existsSync(extSrc) || !existsSync(path.join(extDir, 'manifest.json'))) return;
    try {
      const st = extStatus(port);
      if (st.status === 'stale') {
        writeTextAtomic(path.join(extDir, 'manifest.json'), JSON.stringify(extManifestFor(port), null, 2));
        writeTextAtomic(path.join(extDir, 'config.json'), JSON.stringify({ port: Number(port), note: '学习系统自动校正' }, null, 2));
      }
    } catch (err) { log('GUARD-WARN', '', (err && err.message) || String(err)); }
  }

  function copyToClip(text) {
    if (process.platform !== 'win32') return false;
    try {
      const c = spawn('clip.exe', [], { stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true });
      c.stdin.on('error', (err) => log('CLIP-WARN', '', (err && err.message) || String(err)));
      c.stdin.end(text);
      return true;
    } catch (err) {
      log('CLIP-WARN', '', (err && err.message) || String(err));
      return false;
    }
  }

  function openExtPage(t) {
    try {
      if (t && t.exe && existsSync(t.exe)) {
        const c = spawn(t.exe, [t.page], { detached: true, stdio: 'ignore', windowsHide: true });
        c.unref();
        return t.name + ' 扩展页已打开';
      }
      return '';
    } catch (err) {
      log('EXT-OPEN-WARN', t && t.name ? t.name : '', (err && err.message) || String(err));
      return '';
    }
  }

  function openExtDir() {
    if (!existsSync(extDir)) return false;
    try {
      const c = spawn('explorer.exe', [extDir], { detached: true, stdio: 'ignore', windowsHide: true });
      c.unref();
      return true;
    } catch (err) {
      log('EXT-DIR-WARN', '', (err && err.message) || String(err));
      return false;
    }
  }

  function installExt(opts = {}) {
    const port = opts.port;
    const t = extBrowsers().find((b) => b.key === opts.target);
    if (!t) return { ok: false, msg: '不认识的浏览器' };
    if (!existsSync(extSrc)) return { ok: false, msg: '找不到扩展源码：' + extSrc };

    let backup = '';
    if (existsSync(extDir)) {
      backup = extDir + '.bak-' + new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
      try {
        mkdirSync(backup, { recursive: true });
        for (const f of readdirSync(extDir)) {
          const p = path.join(extDir, f);
          if (statSync(p).isFile()) copyFileSync(p, path.join(backup, f));
        }
      } catch (e) { return { ok: false, msg: '备份旧扩展失败，没敢写：' + e.message }; }
    }

    try {
      mkdirSync(extDir, { recursive: true });
      for (const f of EXT_FILES) copyFileSync(path.join(extSrc, f), path.join(extDir, f));
      writeTextAtomic(path.join(extDir, 'manifest.json'), JSON.stringify(extManifestFor(port), null, 2));
      writeTextAtomic(path.join(extDir, 'config.json'), JSON.stringify({
        port: Number(port), installedAt: new Date().toISOString(), note: '由学习系统一键安装生成',
      }, null, 2));
    } catch (e) {
      return { ok: false, msg: '写扩展文件失败：' + e.message + (backup ? '（备份在 ' + backup + '）' : '') };
    }

    const opened = opts.open === false ? '' : openExtPage(t);
    const copied = opts.clip === false ? false : copyToClip(extDir);
    log('EXT-INSTALL', t.name, `目录 ${extDir} · 端口 ${port}${opened ? ' · 已打开扩展页' : ''}${copied ? ' · 路径已进剪贴板' : ''}`);
    return {
      ok: true, action: 'installed', dir: extDir, backup, browser: t.name, page: t.page,
      opened, copied, status: extStatus(port).status,
      msg: `扩展已放到 ${extDir}，端口已配成 ${port}。`
        + (opts.open === false ? '（按本次要求没有打开浏览器）'
          : (opened ? t.name + ' 扩展页已打开。' : '没找到浏览器，请自己打开 ' + t.page + '。'))
        + (copied ? '路径已复制，加载时直接 Ctrl+V。' : ''),
    };
  }

  return {
    extDir,
    extSrc,
    mcpPath,
    copyToClip,
    mcpTargets,
    mcpEntry,
    mcpTomlBlock,
    mcpDshBlock,
    mcpStatus,
    installMcp,
    extBrowsers,
    extStatus,
    noteExtPing,
    ensureExtFiles,
    openExtDir,
    installExt,
  };
}
