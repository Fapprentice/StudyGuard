// Windows OS 进程探针、进程清理与锁窗交互封装
// 独立于业务状态，便于单测以及日后按需替换为原生 Win32/Rust 探针二进制。

import { execFile, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';

export function createWinProbe({ probePath, lockwinPath, log }) {
  if (typeof probePath !== 'string' || !probePath.trim()) {
    throw new TypeError('createWinProbe requires a non-empty probePath');
  }
  if (typeof lockwinPath !== 'string' || !lockwinPath.trim()) {
    throw new TypeError('createWinProbe requires a non-empty lockwinPath');
  }
  if (typeof log !== 'function') {
    throw new TypeError('createWinProbe requires a log function');
  }

  function listProcs() {
    return new Promise((resolve, reject) => {
      execFile('tasklist', ['/FO', 'CSV', '/NH'], { maxBuffer: 32 * 1024 * 1024, windowsHide: true },
        (err, stdout) => {
          if (err) {
            log('PROBE-TASKLIST-ERR', '', (err && err.message) || String(err));
            return reject(err);
          }
          const out = [];
          const re = /^"([^"]+)","(\d+)"/gm;
          let m;
          while ((m = re.exec(stdout))) out.push({ name: m[1], pid: Number(m[2]) });
          resolve(out);
        });
    });
  }

  function killProc(pid) {
    return new Promise((resolve) => {
      if (!pid || pid <= 4) return resolve({ ok: false, reason: 'PID 无效' });
      execFile('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true },
        (err, stdout, stderr) => {
          if (!err) return resolve({ ok: true });
          const msg = String(stderr || stdout || err.message || '').trim();
          resolve({ ok: false, reason: msg.slice(0, 120) });
        });
    });
  }

  let probeWorker = null;
  let probeBuf = '';
  const probeQueue = [];
  let probeActive = null;

  let exitBound = false;
  function ensureExitHook() {
    if (!exitBound) {
      exitBound = true;
      process.once('exit', disposeProbeWorker);
    }
  }

  function disposeProbeWorker(target = null) {
    if (target && probeWorker !== target) return;
    if (exitBound) {
      exitBound = false;
      process.off('exit', disposeProbeWorker);
    }
    const w = probeWorker;
    probeWorker = null;
    probeBuf = '';
    if (probeActive) {
      clearTimeout(probeActive.timer);
      probeActive.resolve(null);
      probeActive = null;
    }
    while (probeQueue.length) {
      probeQueue.shift().resolve(null);
    }
    if (w && w.exitCode === null && !w.killed) {
      try { w.kill(); } catch (err) { log('PROBE-WORKER', '', (err && err.message) || String(err)); }
    }
  }

  function flushProbeQueue() {
    if (probeActive || !probeQueue.length) return;
    if (!probeWorker || probeWorker.exitCode !== null || probeWorker.killed) {
      const child = spawn(
        'powershell.exe',
        ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', probePath, '-Loop'],
        { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] },
      );
      probeWorker = child;
      ensureExitHook();
      child.unref();
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (chunk) => {
        if (probeWorker !== child) return;
        probeBuf += chunk;
        let idx;
        while ((idx = probeBuf.indexOf('\n')) >= 0) {
          const line = probeBuf.slice(0, idx).trim();
          probeBuf = probeBuf.slice(idx + 1);
          if (!probeActive) continue;
          const cur = probeActive;
          probeActive = null;
          clearTimeout(cur.timer);
          if (!line) {
            cur.resolve(null);
          } else {
            try { cur.resolve(JSON.parse(line)); } catch (err) {
              log('PROBE-PARSE', '', (err && err.message) || String(err));
              cur.resolve(null);
            }
          }
          flushProbeQueue();
        }
      });
      child.on('error', (err) => {
        if (probeWorker !== child) return;
        log('PROBE-WORKER', '', (err && err.message) || String(err));
        disposeProbeWorker(child);
      });
      child.on('exit', () => {
        if (probeWorker !== child) return;
        disposeProbeWorker(child);
      });
    }
    const activeChild = probeWorker;
    const next = probeQueue.shift();
    probeActive = next;
    next.timer = setTimeout(() => {
      if (probeWorker !== activeChild) return;
      log('PROBE-TIMEOUT', next.what, 'persistent worker timed out');
      disposeProbeWorker(activeChild);
    }, 15000);
    try {
      activeChild.stdin.write(`${next.what}\n`);
    } catch (err) {
      log('PROBE-WRITE', '', (err && err.message) || String(err));
      disposeProbeWorker(activeChild);
    }
  }

  function runProbe(what) {
    if (!existsSync(probePath)) {
      log('PROBE-MISSING', String(what || ''), `probe script not found: ${probePath}`);
      return Promise.reject(new Error(`probe script not found: ${probePath}`));
    }
    return new Promise((resolve) => {
      probeQueue.push({ what, resolve, timer: null });
      flushProbeQueue();
    });
  }

  async function killAll(pids) {
    const res = await Promise.all(pids.map((p) => killProc(p)));
    const ok = res.filter((r) => r.ok).length;
    const bad = res.filter((r) => !r.ok);
    return { total: pids.length, ok, fail: bad.length, firstErr: bad.length ? bad[0].reason : '' };
  }

  function openLockWindow(appName, opts = {}) {
    return new Promise((resolve) => {
      const args = [
        '-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden',
        '-File', lockwinPath, '-AppName', appName,
      ];
      if (opts.blocked > 0) args.push('-Blocked', String(opts.blocked));
      if (opts.focus) args.push('-Focus');
      if (opts.quota) {
        args.push('-Quota',
          '-Used', String(Math.round(opts.usedMin || 0)),
          '-Total', String(Math.round(opts.totalMin || 0)),
          '-Bonus', String(opts.bonus || 0));
      }

      let out = '';
      let child;
      try {
        child = spawn('powershell.exe', args, { windowsHide: true });
      } catch (e) {
        return resolve({ code: -1, out: String(e.message) });
      }
      child.stdout?.on('data', (d) => { out += d.toString(); });
      child.stderr?.on('data', (d) => { out += d.toString(); });
      child.on('error', (e) => resolve({ code: -1, out: String(e.message) }));
      child.on('close', (code) => resolve({ code, out: out.trim() }));
    });
  }

  return {
    listProcs,
    killAll,
    runProbe,
    disposeProbeWorker,
    openLockWindow,
  };
}
