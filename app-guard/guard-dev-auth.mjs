// 守护密码（PBKDF2-SHA256 加盐 + 旧版 SHA-256 自动升级）、开发者 15 分钟解锁与 /api/dev/* 路由

import { createHash, pbkdf2Sync, randomBytes, timingSafeEqual } from 'node:crypto';
import { statSync, unlinkSync } from 'node:fs';
import { sendJson } from './http-utils.mjs';

const DEV_UNLOCK_MS = 15 * 60 * 1000;

export function hashPasswordSalted(pwd) {
  const salt = randomBytes(16).toString('hex');
  const derived = pbkdf2Sync(String(pwd || ''), salt, 100000, 32, 'sha256').toString('hex');
  return `pbkdf2$100000$${salt}$${derived}`;
}

export function verifyPasswordHash(pwd, storedHash) {
  const s = String(storedHash || '');
  if (!s) return false;
  if (s.startsWith('pbkdf2$')) {
    const parts = s.split('$');
    if (parts.length !== 4) return false;
    const iters = Number(parts[1]);
    if (!Number.isInteger(iters) || iters < 10000 || iters > 500000) return false;
    const expected = Buffer.from(parts[3], 'hex');
    if (!expected.length) return false;
    const actual = pbkdf2Sync(String(pwd || ''), parts[2], iters, expected.length, 'sha256');
    return expected.length === actual.length && timingSafeEqual(expected, actual);
  }
  const expected = Buffer.from(s, 'hex');
  const actual = createHash('sha256').update(String(pwd || ''), 'utf8').digest();
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

export function createDevAuth(deps) {
  if (!deps || typeof deps !== 'object') {
    throw new TypeError('createDevAuth requires a dependencies object');
  }
  const requiredFns = [
    'getCfg', 'writeFileAtomic', 'onCfgSaved', 'readState', 'writeState',
    'writeTasks', 'resetSys', 'todayStr', 'quotaAudit', 'log',
  ];
  for (const name of requiredFns) {
    if (typeof deps[name] !== 'function') {
      throw new TypeError(`createDevAuth requires function dependency: ${name}`);
    }
  }
  if (typeof deps.cfgPath !== 'string' || !deps.cfgPath.trim()) {
    throw new TypeError('createDevAuth requires a non-empty cfgPath');
  }
  if (typeof deps.dataDir !== 'string' || !deps.dataDir.trim()) {
    throw new TypeError('createDevAuth requires a non-empty dataDir');
  }
  if (typeof deps.taskPlanPath !== 'string' || !deps.taskPlanPath.trim()) {
    throw new TypeError('createDevAuth requires a non-empty taskPlanPath');
  }
  if (!deps.quota2 || typeof deps.quota2.summary !== 'function' || typeof deps.quota2.resetPool !== 'function') {
    throw new TypeError('createDevAuth requires a valid quota2 dependency');
  }

  const {
    getCfg,
    cfgPath,
    dataDir,
    taskPlanPath,
    quota2,
    writeFileAtomic,
    onCfgSaved,
    readState,
    writeState,
    writeTasks,
    resetSys,
    todayStr,
    quotaAudit,
    log,
  } = deps;

  let devUnlockedUntil = 0;
  let devFailCount = 0;
  let devLockoutUntil = 0;

  function setPassword(pwd) {
    const p = String(pwd || '');
    if (p.length < 4) return { ok: false, msg: '密码至少 4 位' };
    const cfg = getCfg();
    cfg.passwordHash = hashPasswordSalted(p);
    writeFileAtomic(cfgPath, JSON.stringify(cfg, null, 2), 'utf8');
    try { onCfgSaved(statSync(cfgPath).mtimeMs); } catch (err) { log('GUARD-WARN', '', (err && err.message) || String(err)); }
    log('PASS-SET', '', '密码已更新（值不记录）');
    return { ok: true, msg: '密码已设置' };
  }

  function devStatus() {
    const cfg = getCfg();
    return {
      passwordSet: !!cfg.passwordHash,
      unlocked: devUnlockedUntil > Date.now(),
      unlockUntil: devUnlockedUntil > Date.now() ? devUnlockedUntil : 0,
      quotaPaused: !!(cfg.developer && cfg.developer.quotaPaused),
    };
  }

  function unlockDeveloper(body = {}) {
    const now = Date.now();
    if (devLockoutUntil > now) {
      const waitSec = Math.ceil((devLockoutUntil - now) / 1000);
      return { ok: false, msg: `密码错误次数过多，请 ${waitSec} 秒后再试` };
    }
    const cfg = getCfg();
    const password = String(body.password || '');
    if (!cfg.passwordHash) {
      if (password.length < 4) return { ok: false, msg: '开发密码至少 4 位' };
      if (password !== String(body.confirm || '')) return { ok: false, msg: '两次输入的密码不一致' };
      const r = setPassword(password);
      if (!r.ok) return r;
    } else {
      if (!verifyPasswordHash(password, cfg.passwordHash)) {
        devFailCount += 1;
        if (devFailCount >= 5) {
          devLockoutUntil = now + 60_000;
          devFailCount = 0;
        }
        return { ok: false, msg: '开发密码错误' };
      }
      devFailCount = 0;
      devLockoutUntil = 0;
      if (!String(cfg.passwordHash).startsWith('pbkdf2$')) {
        setPassword(password);
      }
    }
    devUnlockedUntil = Date.now() + DEV_UNLOCK_MS;
    log('DEV-UNLOCK', '', '开发权限解锁 15 分钟');
    return { ok: true, ...devStatus() };
  }

  function setDeveloperPause(paused) {
    if (devUnlockedUntil <= Date.now()) return { ok: false, msg: '开发权限已锁定，请重新解锁' };
    const cfg = getCfg();
    const prevDev = cfg.developer ? { ...cfg.developer } : undefined;
    const pauseRes = paused
      ? quota2.startPause({ durationMin: 0, scope: 'consume', reason: 'dev_pause' })
      : quota2.endPause({ scope: 'consume', reason: 'dev_pause' });
    if (pauseRes && pauseRes.ok === false) {
      return { ok: false, msg: `更新额度暂停状态失败：${pauseRes.error || '写盘失败'}` };
    }
    cfg.developer = { ...(cfg.developer || {}), quotaPaused: !!paused };
    try {
      writeFileAtomic(cfgPath, JSON.stringify(cfg, null, 2), 'utf8');
    } catch (err) {
      if (prevDev === undefined) delete cfg.developer;
      else cfg.developer = prevDev;
      if (paused && pauseRes && !pauseRes.alreadyActive && pauseRes.pause && pauseRes.pause.id) {
        const rb = quota2.endPause({ id: pauseRes.pause.id, scope: 'consume', reason: 'dev_pause' });
        if (rb && rb.ok === false) log('DEV-PAUSE-ROLLBACK-ERR', '', rb.error || 'endPause rollback failed');
      } else if (!paused && pauseRes && pauseRes.closed > 0) {
        const rb = (Array.isArray(pauseRes.closedPauses) && pauseRes.closedPauses.length && typeof quota2.restorePauses === 'function')
          ? quota2.restorePauses(pauseRes.closedPauses)
          : quota2.startPause({ durationMin: 0, scope: 'consume', reason: 'dev_pause' });
        if (rb && rb.ok === false) log('DEV-PAUSE-ROLLBACK-ERR', '', rb.error || 'restore dev_pause failed');
      }
      throw err;
    }
    try { onCfgSaved(statSync(cfgPath).mtimeMs); } catch (err) { log('GUARD-WARN', '', (err && err.message) || String(err)); }
    log('DEV-QUOTA-PAUSE', '', paused ? '暂停额度消耗' : '恢复额度消耗');
    return { ok: true, ...devStatus() };
  }

  function resetDeveloperQuota() {
    if (devUnlockedUntil <= Date.now()) return { ok: false, msg: '开发权限已锁定，请重新解锁' };
    const st = readState();
    st.usedSec = 0;
    writeState(st);
    log('DEV-QUOTA-RESET', '', '今日已用额度清零');
    return { ok: true, msg: '今日已用额度已清零' };
  }

  function resetDeveloperMonthQuota() {
    if (devUnlockedUntil <= Date.now()) return { ok: false, msg: '开发权限已锁定，请重新解锁' };
    const before = quota2.summary();
    const after = quota2.resetPool({ reason: 'dev_month_reset' });
    const st = readState();
    st.usedSec = 0;
    writeState(st);
    quotaAudit('reset_quota', 0, `开发重置本月额度｜epoch ${before.epoch || 1}→${after.epoch || 1}｜重置前剩余 ${before.remainMin} 分`);
    log('DEV-QUOTA-MONTH-RESET', '', `本月额度重置：epoch ${before.epoch || 1}→${after.epoch || 1}｜剩余 ${before.remainMin} → ${after.remainMin} 分`);
    return {
      ok: true,
      msg: `本月额度已重置，当前可用 ${after.remainMin} 分钟`,
      summary: after,
    };
  }

  function resetDeveloperTasksAndAchievements() {
    if (devUnlockedUntil <= Date.now()) return { ok: false, msg: '开发权限已锁定，请重新解锁' };
    const st = readState();
    st.taskMin = 0;
    st.extraTask = 0;
    writeState(st);
    writeTasks({ date: todayStr(), total: 0, done: 0, syncedAt: '', items: [], pushedAt: '', pushedBy: '', note: '' });
    try { unlinkSync(taskPlanPath); } catch (err) { log('GUARD-WARN', '', (err && err.message) || String(err)); }
    resetSys(dataDir);
    log('DEV-TASK-GROWTH-RESET', '', '清空任务与成长成就数据');
    return { ok: true, msg: '任务、任务奖励、经验、等级、成就和道具已清空；学习记录保留' };
  }

  async function handleDevRoutes(req, res, { url, port, cors, originOk, readBody }) {
    if (!url.startsWith('/api/dev/')) return false;
    if (!originOk(req, port)) {
      sendJson(res, 403, { ok: false, msg: '只接受本机调用' }, cors);
      return true;
    }
    if (url === '/api/dev/status' && req.method === 'GET') {
      sendJson(res, 200, { ok: true, ...devStatus() }, cors);
      return true;
    }
    if (url === '/api/dev/unlock' && req.method === 'POST') {
      const r = unlockDeveloper(await readBody(req));
      sendJson(res, r.ok ? 200 : 401, r, cors);
      return true;
    }
    if (devUnlockedUntil <= Date.now()) {
      sendJson(res, 401, { ok: false, msg: '开发权限已锁定，请重新解锁' }, cors);
      return true;
    }
    if (url === '/api/dev/quota/pause' && req.method === 'POST') {
      const body = await readBody(req);
      const r = setDeveloperPause(body.paused === true);
      sendJson(res, r.ok ? 200 : 400, r, cors);
      return true;
    }
    if (url === '/api/dev/quota/reset' && req.method === 'POST') {
      const r = resetDeveloperQuota();
      sendJson(res, r.ok ? 200 : 400, r, cors);
      return true;
    }
    if (url === '/api/dev/quota/month-reset' && req.method === 'POST') {
      const r = resetDeveloperMonthQuota();
      sendJson(res, r.ok ? 200 : 400, r, cors);
      return true;
    }
    if (url === '/api/dev/tasks/reset' && req.method === 'POST') {
      const r = resetDeveloperTasksAndAchievements();
      sendJson(res, r.ok ? 200 : 400, r, cors);
      return true;
    }
    sendJson(res, 404, { ok: false, msg: '没有这个开发权限路由' }, cors);
    return true;
  }

  return {
    setPassword,
    devStatus,
    unlockDeveloper,
    handleDevRoutes,
  };
}
