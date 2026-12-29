// 学习系统桌面客户端：一个窗口 + 后台守护
//
// 为什么不直接开浏览器：守护进程必须在，界面可以关。
// 所以关窗口只是隐藏，守护继续计时；只有托盘里「退出」才真的停。

const { app, BrowserWindow, Tray, Menu, shell, dialog, nativeImage, nativeTheme, globalShortcut, screen, utilityProcess } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const http = require('node:http');
const { spawn, execFileSync } = require('node:child_process');

const PORT = Number(process.env.STUDYGUARD_PORT) || 39100;
const PANE = (process.env.STUDYGUARD_PANE || '').trim();
const HOMEPAGE = PANE
  ? `http://127.0.0.1:${PORT}/#${PANE}`
  : `http://127.0.0.1:${PORT}/host3`;

let win = null;
let hudWin = null;
let tray = null;
let guardProc = null;
let startedByUs = false;
let quitting = false;
let guardCrashTimestamps = [];
let guardRestartTimer = null;

function rootDir() {
  return app.isPackaged ? process.resourcesPath : __dirname;
}

function paths() {
  const base = rootDir();
  const userBase = app.getPath('userData');
  return {
    guardDir: path.join(base, 'app-guard'),
    guard: path.join(base, 'app-guard', 'guard.mjs'),
    icon: path.join(base, 'app-guard', 'icon.ico'),
    dataDir: path.join(userBase, 'data'),
    extSrc: path.join(base, 'app-guard', 'extension'),
    extDir: path.join(userBase, 'extension'),
  };
}

function startupPreflight() {
  if (process.env.STUDYGUARD_SHOT) return true;

  const p = paths();
  const userConfig = path.join(p.dataDir, 'config.json');
  const configPath = fs.existsSync(userConfig) ? userConfig : path.join(p.guardDir, 'config.json');
  let cfg;
  try {
    cfg = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  } catch (e) {
    dialog.showMessageBoxSync({
      type: 'error',
      title: '额度守护配置无法读取',
      message: '应用已停止启动，没有重置或覆盖配置。',
      detail: configPath + '\n' + e.message,
      buttons: ['知道了'],
    });
    return false;
  }

  const marker = path.join(app.getPath('userData'), 'startup-preflight.json');
  try {
    const saved = JSON.parse(fs.readFileSync(marker, 'utf8'));
    if (saved.version === 1 && saved.accepted === true) return true;
  } catch (err) {
    if (err && err.code !== 'ENOENT') console.warn('[preflight] read marker failed:', err.message);
  }
  const quotaMode = cfg.mode !== 'lock';
  const monthlyMinutes = Number(cfg.quota2 && cfg.quota2.monthlyMinutes);
  const quotaText = Number.isFinite(monthlyMinutes) ? monthlyMinutes + ' 分钟' : '未配置';
  const passwordSet = !!cfg.passwordHash;
  const detail = [
    `当前模式：${quotaMode ? '额度守护' : '黑名单锁定'}`,
    quotaMode ? `月度额度：${quotaText}` : '',
    quotaMode
      ? '额度耗尽时，守护会结束当时正在消耗额度的应用。'
      : '黑名单中的应用启动时会被结束。',
    `守护密码：${passwordSet ? '已设置' : '未设置'}`,
    !passwordSet
      ? quotaMode ? '未设置密码时，额度耗尽后无法通过密码确认加时。' : '未设置密码时，无法通过密码解锁黑名单应用。'
      : '',
    '继续启动不会更改配置。启动后请检查“额度守护”中的计费应用和白名单。',
  ].filter(Boolean).join('\n');
  const choice = dialog.showMessageBoxSync({
    type: 'warning',
    title: '首次启动安全预检',
    message: '请先了解额度守护的默认行为。',
    detail,
    buttons: ['退出应用', '我已了解，继续启动'],
    defaultId: 0,
    cancelId: 0,
  });
  if (choice !== 1) return false;

  try {
    fs.mkdirSync(path.dirname(marker), { recursive: true });
    fs.writeFileSync(marker, JSON.stringify({ version: 1, accepted: true, acceptedAt: new Date().toISOString() }));
  } catch (e) {
    console.log('[preflight] 无法保存确认状态：' + e.message);
  }
  return true;
}


// 把扩展拷到固定位置，这样 Chrome 里加载的路径不会因为临时解压目录变化而失效
function configureExtension(dir, env, platform) {
  if (!dir) return;
  const win = platform === 'win32';
  const location = win ? dir.replace(/^[a-z]:/, drive => drive.toUpperCase()) : dir;
  const id = env.STUDYGUARD_EXTENSION_ID ?? env.STUDYGUARD_EXTENSION_ORIGIN?.replace(/^chrome-extension:\/\//, '') ??
    require('node:crypto').createHash('sha256').update(location, win ? 'utf16le' : 'utf8')
      .digest('hex').slice(0, 32).replace(/./g, c => String.fromCharCode(97 + parseInt(c, 16)));
  const origin = 'chrome-extension://' + id;
  if (!/^[a-p]{32}$/.test(id) || (env.STUDYGUARD_EXTENSION_ORIGIN !== undefined && env.STUDYGUARD_EXTENSION_ORIGIN !== origin)) {
    throw new Error('浏览器扩展 ID 或来源配置无效');
  }
  env.STUDYGUARD_EXTENSION_ID = id;
  env.STUDYGUARD_EXTENSION_ORIGIN = origin;
}

function syncExtension() {
  const p = paths();
  try {
    if (!fs.existsSync(p.extSrc)) return null;
    fs.mkdirSync(p.extDir, { recursive: true });
    fs.cpSync(p.extSrc, p.extDir, { recursive: true, force: true });
    return p.extDir;
  } catch (e) {
    console.log('[ext] 同步失败 ' + e.message);
    return null;
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 端口上已经有守护在跑吗（比如用户自己开了 all.bat）
// 用 /api/study 判断而不是新接口，老版本守护也有这个，免得误判成「没有」
function probe() {
  return new Promise((resolve) => {
    const req = http.get(
      { host: '127.0.0.1', port: PORT, path: '/api/study', timeout: 1500 },
      (res) => {
        res.resume();
        resolve(res.statusCode === 200);
      }
    );
    req.on('error', () => resolve(false));
    req.on('timeout', () => { req.destroy(); resolve(false); });
  });
}

function portOwner() {
  if (process.platform !== 'win32') return null;
  try {
    const output = execFileSync('netstat.exe', ['-ano', '-p', 'tcp'], {
      encoding: 'utf8', windowsHide: true, timeout: 1500,
    });
    for (const line of output.split(/\r?\n/)) {
      const cols = line.trim().split(/\s+/);
      if (cols[0] !== 'TCP' || cols[3] !== 'LISTENING') continue;
      const localPort = cols[1].slice(cols[1].lastIndexOf(':') + 1);
      if (localPort !== String(PORT) || !/^\d+$/.test(cols[4] || '')) continue;
      const pid = cols[4];
      let name = '';
      try {
        const task = execFileSync('tasklist.exe', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], {
          encoding: 'utf8', windowsHide: true, timeout: 1500,
        });
        name = (task.match(/^"([^"]+)","\d+"/m) || [])[1] || '';
      } catch (err) {
        console.warn('[port] tasklist lookup failed:', err.message);
      }
      return { pid, name };
    }
  } catch (err) {
    console.warn('[port] netstat lookup failed:', err.message);
  }
  return null;
}
function portBusy() {
  return new Promise((resolve) => {
    const req = http.get(
      { host: '127.0.0.1', port: PORT, path: '/', timeout: 1200 },
      (res) => { res.resume(); resolve(true); }
    );
    req.on('error', () => resolve(false));
    req.on('timeout', () => { req.destroy(); resolve(false); });
  });
}

async function ensureGuard() {
  if (await probe()) {
    startedByUs = false;
    return { ok: true, reused: true };
  }

  const owner = portOwner();
  if (owner) {
    const processName = owner.name ? `${owner.name} (PID ${owner.pid})` : `PID ${owner.pid}`;
    return {
      ok: false,
      err: `端口 ${PORT} 已被 ${processName} 占用。请先确认进程是否属于旧的 StudyGuard 守护；不要结束不明的 node.exe。额度和应用列表在释放端口并重启前不可用。`,
    };
  }

  if (await portBusy()) {
    return {
      ok: false,
      err: `端口 ${PORT} 已被其他服务占用，无法确认进程归属。请先检查端口占用后再重试；不要结束不明的 node.exe。额度和应用列表暂不可用。`,
    };
  }

  const p = paths();
  if (!fs.existsSync(p.guard)) {
    return { ok: false, err: '找不到守护脚本：' + p.guard };
  }

  // 使用 Electron 原生 utilityProcess.fork 启动后台守护，摆脱对 ELECTRON_RUN_AS_NODE=1 的依赖（配合 runAsNode:false 熔丝加固）
  fs.mkdirSync(p.dataDir, { recursive: true });
  // 端口必须跟着传下去，否则 guard 会退回默认端口、和本进程要访问的端口对不上
  // 截图调试时只起界面，不跑守护循环，避免误杀进程、误计时
  const guardMode = process.env.STUDYGUARD_SHOT ? '--ui' : '--all';
  guardProc = utilityProcess.fork(p.guard, [guardMode, String(PORT)], {
    cwd: p.guardDir,
    env: { ...process.env, GUARD_NO_OPEN: '1', GUARD_DATA_DIR: p.dataDir },
    stdio: 'pipe',
    serviceName: 'StudyGuard Daemon',
  });
  startedByUs = true;

  guardProc.stdout?.on('data', (d) => process.stdout.write('[guard] ' + d));
  guardProc.stderr?.on('data', (d) => process.stderr.write('[guard] ' + d));
  guardProc.on('exit', (code) => {
    guardProc = null;
    if (quitting) return;
    console.log('[guard] 异常退出，code=' + code);
    const now = Date.now();
    guardCrashTimestamps = guardCrashTimestamps.filter((t) => now - t < 5 * 60_000);
    guardCrashTimestamps.push(now);
    if (guardCrashTimestamps.length <= 3) {
      tray?.displayBalloon?.({
        title: '守护进程异常重启中',
        content: `检测到后台守护意外退出 (code=${code})，正在自动恢复（第 ${guardCrashTimestamps.length}/3 次）…`,
      });
      clearTimeout(guardRestartTimer);
      guardRestartTimer = setTimeout(() => {
        if (!quitting && !guardProc) ensureGuard().catch(() => {});
      }, 2000);
    } else {
      tray?.displayBalloon?.({
        title: '守护进程已停止',
        content: '5 分钟内连续异常退出超过 3 次，已停止自动重启，请检查日志后手动重启。',
      });
    }
  });

  for (let i = 0; i < 60; i++) {
    await sleep(250);
    if (await probe()) return { ok: true, reused: false };
    if (!guardProc) return { ok: false, err: '守护进程启动后立即退出，看控制台输出' };
  }
  return { ok: false, err: '守护进程 15 秒内没有响应端口 ' + PORT };
}

function syncWindowTheme(target) {
  target.webContents.on('ipc-message', (event, channel, mode) => {
    if (event.senderFrame !== target.webContents.mainFrame || channel !== 'sg-theme') return;
    if (!['dark', 'light', 'system'].includes(mode)) return;
    nativeTheme.themeSource = mode;
    const dark = nativeTheme.shouldUseDarkColors;
    target.setBackgroundColor(dark ? '#0e0f12' : '#f5f4ef');
    if (typeof target.setTitleBarOverlay === 'function') {
      target.setTitleBarOverlay({ color: '#00000000', symbolColor: dark ? '#eff4ff' : '#171f36', height: 34 });
    }
  });
}

function createWindow() {
  const p = paths();
  win = new BrowserWindow({
    width: 1280,
    height: 866,
    minWidth: 880,
    minHeight: 600,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#0e0f12' : '#f5f4ef',
    ...(process.platform === 'win32' ? {
      titleBarStyle: 'hidden',
      titleBarOverlay: {
        color: '#00000000',
        symbolColor: nativeTheme.shouldUseDarkColors ? '#eff4ff' : '#171f36',
        height: 34,
      },
    } : {}),
    title: 'StudyGuard · 专注与成长工作台',
    icon: fs.existsSync(p.icon) ? p.icon : undefined,
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'theme-preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
      // 关窗口只是 hide 到托盘，渲染进程还活着。不关掉节流的话，
      // 隐藏时定时器会被压到一分钟一次，系统的主动播报就会迟到甚至不发
      backgroundThrottling: false,
    },
  });

  syncWindowTheme(win);
  win.loadURL(HOMEPAGE);

  win.once('ready-to-show', () => win.show());

  // 调试用：STUDYGUARD_SHOT=<路径> 启动，加载完自动截一张窗口图。
  // STUDYGUARD_SCROLL=<像素> 先滚到指定位置再截（页面下方的卡片入镜用）。
  if (process.env.STUDYGUARD_SHOT) {
    win.webContents.once('did-finish-load', async () => {
      await sleep(3000);
      const sc = Number(process.env.STUDYGUARD_SCROLL) || 0;
      if (sc > 0) {
        try {
          // 页面内容是滚在 .pane 里的，window 本身不滚；两个都设，哪个生效用哪个
          await win.webContents.executeJavaScript(
            '(function(){var p=document.querySelector(".pane.on");if(p)p.scrollTop=' + sc + ';window.scrollTo(0,' + sc + ');})()'
          );
          await sleep(600);
        } catch (err) {
          console.warn('[shot] scroll failed:', err.message);
        }
      }
      try {
        const img = await win.webContents.capturePage();
        fs.writeFileSync(process.env.STUDYGUARD_SHOT, img.toPNG());
        console.log('[shot] 已保存 ' + process.env.STUDYGUARD_SHOT);
      } catch (e) {
        console.log('[shot] 失败 ' + e.message);
      }
    });
  }

  // 关窗口 = 收到托盘，守护继续跑。要真退出走托盘菜单。
  win.on('close', (e) => {
    if (!quitting) {
      e.preventDefault();
      win.hide();
      if (tray && !tray._hinted) {
        tray._hinted = true;
        tray.displayBalloon?.({
          title: '仍在后台运行',
          content: startedByUs
            ? '界面已隐藏，额度守护继续运行。右键托盘菜单可退出并停止守护。'
            : '界面已隐藏，额度守护由其他程序启动。退出桌面端不会停止该守护。',
        });
      }
    }
  });

  win.on('closed', () => { win = null; });

  function isAllowedLocalNav(url) {
    try {
      const u = new URL(url);
      return u.protocol === 'http:' && (u.hostname === '127.0.0.1' || u.hostname === 'localhost') && String(u.port) === String(PORT);
    } catch { return false; }
  }

  function openSafeExternal(url) {
    try {
      const u = new URL(url);
      if (u.protocol === 'http:' || u.protocol === 'https:' || u.protocol === 'obsidian:') {
        shell.openExternal(u.toString());
      }
    } catch (err) {
      console.warn('[nav] openExternal ignored:', err.message);
    }
  }

  // 页面里的外链交给系统浏览器，阻止窗口导航到非本机地址
  win.webContents.setWindowOpenHandler(({ url }) => {
    openSafeExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    if (!isAllowedLocalNav(url)) {
      e.preventDefault();
      openSafeExternal(url);
    }
  });

  win.webContents.on('render-process-gone', () => {
    if (win && !win.isDestroyed()) win.reload();
  });
}

function showWindow() {
  if (!win) { createWindow(); return; }
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

function toggleHudWindow() {
  if (hudWin && !hudWin.isDestroyed()) {
    if (hudWin.isVisible()) {
      hudWin.hide();
    } else {
      hudWin.showInactive();
    }
    return;
  }
  const wa = screen.getPrimaryDisplay().workArea;
  const w = 360, h = 96;
  hudWin = new BrowserWindow({
    width: w,
    height: h,
    x: wa.x + wa.width - w - 16,
    y: wa.y + 18,
    frame: false,
    transparent: true,
    alwaysOnTop: true,
    resizable: false,
    skipTaskbar: true,
    hasShadow: false,
    webPreferences: {
      preload: path.join(__dirname, 'theme-preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  hudWin.setAlwaysOnTop(true, 'floating');
  hudWin.setIgnoreMouseEvents(true);

  const HUD_COLLAPSE_DELAY_MS = 800;
  const HUD_COLLAPSE_ANIM_MS = 340;
  const HUD_POLL_MS = 45;
  let hudExpanded = false;
  let hudPinned = false;
  let hudLeaveAt = 0;
  let hudHitTimer = null;
  let hudPollTimer = null;

  const setHudExpanded = (next) => {
    if (hudExpanded === next || !hudWin || hudWin.isDestroyed()) return;
    hudExpanded = next;
    clearTimeout(hudHitTimer);
    if (next) {
      hudLeaveAt = 0;
      hudWin.setIgnoreMouseEvents(false);
      hudWin.webContents.send('sg-hud-expanded', true);
    } else {
      hudWin.webContents.send('sg-hud-expanded', false);
      hudHitTimer = setTimeout(() => {
        if (!hudExpanded && !hudPinned && hudWin && !hudWin.isDestroyed()) {
          hudWin.setIgnoreMouseEvents(true);
        }
      }, HUD_COLLAPSE_ANIM_MS);
    }
  };

  const pollHudHover = () => {
    if (!hudWin || hudWin.isDestroyed() || !hudWin.isVisible()) return;
    const pt = screen.getCursorScreenPoint();
    const b = hudWin.getBounds();
    const inOrb = pt.x >= b.x + b.width - 80 && pt.x <= b.x + b.width
      && pt.y >= b.y + 4 && pt.y <= b.y + b.height - 4;
    const inHud = pt.x >= b.x - 2 && pt.x <= b.x + b.width + 2
      && pt.y >= b.y - 2 && pt.y <= b.y + b.height + 2;

    if (!hudExpanded) {
      if (inOrb || hudPinned) setHudExpanded(true);
      return;
    }

    if (inHud || hudPinned) {
      hudLeaveAt = 0;
      return;
    }

    const now = Date.now();
    if (!hudLeaveAt) {
      hudLeaveAt = now;
    } else if (now - hudLeaveAt >= HUD_COLLAPSE_DELAY_MS) {
      hudLeaveAt = 0;
      setHudExpanded(false);
    }
  };

  const startHudPoll = () => {
    if (hudPollTimer) return;
    hudPollTimer = setInterval(pollHudHover, HUD_POLL_MS);
  };
  const stopHudPoll = () => {
    clearInterval(hudPollTimer);
    hudPollTimer = null;
  };

  hudWin.webContents.on('ipc-message', (event, channel, pinned) => {
    if (!hudWin || hudWin.isDestroyed() || event.senderFrame !== hudWin.webContents.mainFrame || channel !== 'sg-hud-pin') return;
    if (typeof pinned !== 'boolean') return;
    hudPinned = pinned;
    hudLeaveAt = 0;
    if (pinned) setHudExpanded(true);
  });
  hudWin.webContents.on('did-finish-load', () => {
    if (!hudWin || hudWin.isDestroyed()) return;
    hudWin.webContents.send('sg-hud-expanded', hudExpanded);
    startHudPoll();
  });
  hudWin.on('show', startHudPoll);
  hudWin.on('will-move', () => { hudLeaveAt = 0; });
  hudWin.on('moved', () => { hudLeaveAt = 0; });
  hudWin.on('hide', () => {
    stopHudPoll();
    hudPinned = false;
    hudLeaveAt = 0;
    clearTimeout(hudHitTimer);
    if (hudExpanded && hudWin && !hudWin.isDestroyed()) {
      hudExpanded = false;
      hudWin.webContents.send('sg-hud-expanded', false);
    }
    if (hudWin && !hudWin.isDestroyed()) hudWin.setIgnoreMouseEvents(true);
  });
  hudWin.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  hudWin.webContents.on('will-navigate', (e, url) => {
    try {
      const u = new URL(url);
      if (!(u.protocol === 'http:' && (u.hostname === '127.0.0.1' || u.hostname === 'localhost') && String(u.port) === String(PORT))) {
        e.preventDefault();
      }
    } catch { e.preventDefault(); }
  });
  hudWin.loadURL(`http://127.0.0.1:${PORT}/hud`);
  hudWin.on('closed', () => {
    stopHudPoll();
    clearTimeout(hudHitTimer);
    hudWin = null;
  });
}

async function createTray(stopGuardOnExit) {
  const p = paths();
  let img = null;
  try {
    if (fs.existsSync(p.icon)) img = nativeImage.createFromPath(p.icon);
  } catch (err) {
    console.warn('[tray] load icon failed:', err.message);
  }
  if (!img || img.isEmpty()) {
    try { img = await app.getFileIcon(process.execPath, { size: 'small' }); } catch (err) {
      console.warn('[tray] fallback file icon failed:', err.message);
    }
  }
  if (img && !img.isEmpty()) img = img.resize({ width: 20, height: 20 });
  if (!img || img.isEmpty()) return;

  tray = new Tray(img);
  tray.setToolTip(stopGuardOnExit
    ? '学习系统 · 关闭窗口后守护仍运行 · 右键退出会停止守护'
    : '学习系统 · 关闭窗口后守护仍运行 · 外部守护需单独退出');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: '显示主界面 (Alt+Shift+S)', click: showWindow },
    { label: '悬浮系统眼 (Alt+Shift+H)', click: toggleHudWindow },
    { type: 'separator' },
    { label: '在浏览器中打开', click: () => shell.openExternal(HOMEPAGE) },
    { label: '打开数据目录', click: () => shell.openPath(paths().dataDir) },
    { label: '打开扩展目录', click: () => shell.openPath(paths().extDir) },
    { type: 'separator' },
    {
      label: stopGuardOnExit ? '退出程序（停止守护）' : '退出桌面端（外部守护继续运行）',
      click: () => { quitting = true; app.quit(); },
    },
  ]));
  tray.on('click', showWindow);
  tray.on('double-click', showWindow);
}

function stopGuard() {
  clearTimeout(guardRestartTimer);
  guardRestartTimer = null;
  if (!guardProc || !startedByUs) return;
  const pid = guardProc.pid;
  try {
    guardProc.kill();
  } catch (err) {
    console.warn('[guard] utilityProcess kill failed:', err.message);
  }
  if (pid) {
    try {
      // Windows 上连带回收子进程树（例如持久化的 probe.ps1）
      spawn('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    } catch (err) {
      console.warn('[guard] stop taskkill failed:', err.message);
    }
  }
  guardProc = null;
}

// An isolated packaging check. Even a partial request must never fall through
// to the singleton, live profile, guard, tray, shortcuts or normal UI.
const smokeFlag = process.argv.includes('--studyguard-packaged-smoke');
const smokeEnv = process.env.STUDYGUARD_PACKAGED_SMOKE;
const smokeRequested = smokeFlag || smokeEnv !== undefined;

async function packagedSmoke() {
  if (!app.isPackaged || !smokeFlag || smokeEnv !== '1') return app.exit(2);
  const root = fs.mkdtempSync(path.join(app.getPath('temp'), 'StudyGuard-check-'));
  for (const name of ['userData', 'sessionData', 'crashDumps']) app.setPath(name, root);
  app.setAppLogsPath(root);
  app.commandLine.appendSwitch('disable-background-networking');
  app.commandLine.appendSwitch('host-resolver-rules', 'MAP * ~NOTFOUND');
  app.disableHardwareAcceleration();
  setTimeout(() => app.exit(3), 20000).unref();
  await app.whenReady();
  const isolated = require('electron').session.fromPartition('sg-packaging-check', { cache: false });
  isolated.setPermissionRequestHandler((_wc, _permission, answer) => answer(false));
  isolated.setPermissionCheckHandler(() => false);
  isolated.webRequest.onBeforeRequest((details, answer) => answer({ cancel: !details.url.startsWith('data:') }));
  const check = new BrowserWindow({ show: false, webPreferences: {
    preload: path.join(__dirname, 'theme-preload.js'),
    session: isolated, contextIsolation: true, nodeIntegration: false, sandbox: true, devTools: false,
  } });
  check.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  syncWindowTheme(check);
  check.webContents.on('will-navigate', event => event.preventDefault());
  const moduleSource = fs.readFileSync(path.join(rootDir(), 'app-guard', 'ui-modules', 'orb-state.mjs'), 'utf8');
  // Static synthetic check in an opaque origin. No local service or real data.
  const script = `
    ${moduleSource}
    const state = resolveOrbState({ now: 1000, voice: '', thinking: false, connected: true, errorUntil: 0, breakUntil: 0, focusing: true });
    applyOrbState([document.documentElement], state);
    window.smokeOrbState = state;`;
  const html = `<!doctype html><meta charset="utf-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
    <body><script type="module" src="data:text/javascript;base64,${Buffer.from(script).toString('base64')}"></script>`;
  await check.loadURL('data:text/html;base64,' + Buffer.from(html).toString('base64'));
  const ok = await check.webContents.executeJavaScript(`Boolean(
    typeof require === 'undefined' && typeof process === 'undefined' &&
    window.smokeOrbState === 'focus' &&
    document.documentElement.dataset.orb === 'focus' &&
    window.StudyGuardOrb?.ORB_STATES?.includes('focus')
  )`);
  if (!ok || check.isVisible()) return app.exit(4);
  for (const [color, mode] of [['#0e0f12', 'dark'], ['#f5f4ef', 'light']]) {
    const changed = require('node:events').once(check.webContents, 'ipc-message');
    await check.webContents.executeJavaScript(`window.dispatchEvent(new CustomEvent('sg-theme', {detail: '${mode}'}))`);
    await changed;
    if (nativeTheme.themeSource !== mode || check.getBackgroundColor().toLowerCase() !== color) return app.exit(5);
  }
  fs.writeFileSync(path.join(root, 'smoke-result.json'), JSON.stringify({
    status: 'passed', version: app.getVersion(), scope: 'packaged-review-renderer', synthetic: true,
  }), { flag: 'wx' });
  app.exit(0);
}

const gotLock = !smokeRequested && app.requestSingleInstanceLock();
if (smokeRequested) {
  packagedSmoke().catch(() => app.exit(5));
} else if (!gotLock) {
  // 注意：ready 之前 app.quit() 不一定立刻生效（会留一个没有窗口的空进程），
  // 用 app.exit() 才是真正马上退。第二个实例只负责把已有窗口叫到前面。
  app.exit(0);
} else {
  app.on('second-instance', showWindow);

  app.whenReady().then(async () => {
    if (!startupPreflight()) {
      app.quit();
      return;
    }
    configureExtension(syncExtension(), process.env, process.platform);
    const r = await ensureGuard();
    if (!r.ok) {
      dialog.showMessageBoxSync({
        type: 'error',
        title: '守护进程没起来',
        message: '额度守护未启动，应用将退出，避免打开到被占用的本机地址。',
        detail: r.err + '\n\n确认端口释放后再重试；本应用不会结束占用端口的进程或修改配置。',
        buttons: ['知道了'],
      });
      app.quit();
      return;
    }
    createWindow();
    await createTray(startedByUs);
    try {
      globalShortcut.register('Alt+Shift+S', () => {
        if (!win) { createWindow(); return; }
        if (win.isVisible() && win.isFocused()) {
          win.hide();
        } else {
          showWindow();
        }
      });
      globalShortcut.register('Alt+Shift+H', () => {
        toggleHudWindow();
      });
    } catch (err) {
      console.warn('[shortcut] register failed:', err.message);
    }
  }).catch((err) => {
    console.error('[main] startup failed:', err);
    dialog.showMessageBoxSync({
      type: 'error',
      title: 'StudyGuard 启动失败',
      message: '桌面端初始化过程中发生异常。',
      detail: String((err && err.message) || err),
      buttons: ['退出'],
    });
    app.quit();
  });

  app.on('will-quit', () => {
    try { globalShortcut.unregisterAll(); } catch (err) {
      console.warn('[shortcut] unregisterAll failed:', err.message);
    }
  });

  app.on('before-quit', () => {
    quitting = true;
    stopGuard();
  });

  app.on('window-all-closed', () => {
    // 不退出：守护要在后台继续
  });
}
