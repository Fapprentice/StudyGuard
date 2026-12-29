import { validInterval } from './daily-activity.mjs';
import { launchDetachedProcess } from './process-launch.mjs';
import { buildDiagnosticBundle, exportBackupArchive, restoreBackupArchive } from './backup-diagnostics.mjs';
import { SYSTEM_TEMPLATES } from './growth-templates.mjs';
import { sendJson } from './http-utils.mjs';

const DISABLED_OBSIDIAN_STATUS = Object.freeze({
  ok: true,
  enabled: false,
  pluginDisabled: true,
  vaultPath: '',
  vaultName: '',
  watching: false,
  lastSyncAt: '',
  lastError: '',
  stats: { totalLinked: 0 },
});

function isoOrEmpty(v) {
  if (typeof v === 'number' && Number.isFinite(v) && v > 0) return new Date(v).toISOString();
  if (typeof v === 'string' && v.trim() && Number.isFinite(Date.parse(v))) return new Date(Date.parse(v)).toISOString();
  return '';
}

export function buildModuleHealthList({
  healthSnapshot = null,
  quotaSummary = null,
  validSummary = null,
  pageDb = null,
  watchStatus = null,
  obsidianStatus = null,
  sensorMesh = null,
  quests = null,
  memoryList = null,
  nowMs = Date.now(),
} = {}) {
  if (!Number.isFinite(nowMs)) throw new TypeError('nowMs must be finite');
  const nodeMap = new Map(((healthSnapshot && healthSnapshot.nodes) || []).map((n) => [n.name, n]));
  const nodeOf = (name) => nodeMap.get(name) || {};

  const qSum = quotaSummary || {};
  const vSum = validSummary || {};
  const wSt = watchStatus || {};
  const ob = obsidianStatus || {};
  const mesh = sensorMesh || {};
  const q = quests || {};
  const memItems = Array.isArray(memoryList && memoryList.items) ? memoryList.items : [];

  // 1) 学习行为识别与自动计时
  const validSec = validSummary == null ? 0 : vSum.validSec;
  if (!Number.isSafeInteger(validSec) || validSec < 0) throw new RangeError('invalid validSec');
  const lastMinute = vSum.minutes?.findLast((m) => m.ok && m.validSec > 0);
  const frontMin = Math.floor((Number(vSum.frontSec) || 0) / 60);
  const pendingSec = Math.round(Number(vSum.pendingSec) || 0);
  const autoNode = nodeOf('autopilot');
  const studyMod = {
    id: 'study_timer',
    name: '学习识别与自动计时',
    status: autoNode.lastError ? 'error' : (validSec > 0 ? 'ok' : 'idle'),
    lastSuccessAt: isoOrEmpty(lastMinute?.at),
    lastErrorAt: isoOrEmpty(autoNode.lastErrorAt),
    errorReason: String(autoNode.lastError || ''),
    detail: `今日有效 ${Math.floor(validSec / 60)} 分 ${validSec % 60} 秒 · 前台 ${frontMin} 分${pendingSec > 0 ? ` · 待结算 ${pendingSec} 秒` : ''}`,
  };

  // 2) 专注计时与成果验证
  const verified = Array.isArray(q.artifacts) ? q.artifacts.filter((a) => a && a.status === 'verified') : [];
  const artifacts = verified.filter((a) => a.trustTier !== 'self_report');
  const latestArt = artifacts[0] || null;
  const settledCount = Array.isArray(q.settledSessionIds) ? q.settledSessionIds.length : 0;
  const activeSess = q.activeSession && q.activeSession.questId ? q.activeSession : null;
  const focusMod = {
    id: 'focus_session',
    name: '专注计时与成果验证',
    status: activeSess || latestArt ? 'ok' : 'idle',
    lastSuccessAt: isoOrEmpty(latestArt && latestArt.ts),
    lastErrorAt: '',
    errorReason: '',
    detail: activeSess
      ? `进行中：「${String(activeSess.title || '').slice(0, 20)}」 · 累计已结算 ${settledCount} 次`
      : `已结算会话 ${settledCount} 次 · 有效成果 ${artifacts.length} 条 · 仅自报 ${verified.length - artifacts.length} 条`,
  };

  // 3) 浏览器扩展采集（Edge / Chrome）
  const byApp = (pageDb && pageDb.byApp && typeof pageDb.byApp === 'object') ? pageDb.byApp : {};
  const appEntries = Object.entries(byApp).filter(([, rec]) => rec && rec.at);
  appEntries.sort((a, b) => (Date.parse(b[1].at) || 0) - (Date.parse(a[1].at) || 0));
  const latestPage = appEntries.find(([, rec]) => Date.parse(rec.at) <= nowMs)?.[1];
  const disabled = pageDb?.enabled === false;
  const freshPage = (rec) => rec.fresh === true && Date.parse(rec.at) <= nowMs;
  const hasRecent = appEntries.some(([, rec]) => freshPage(rec));
  const browserSummary = appEntries.slice(0, 3).map(([b, rec]) =>
    `${b} ${freshPage(rec) ? rec.tier : '无有效近期上报'}`).join(' · ');
  const browserMod = {
    id: 'browser_ext',
    name: '浏览器采集扩展',
    status: disabled ? 'idle' : hasRecent ? 'ok' : 'warn',
    lastSuccessAt: isoOrEmpty(latestPage && latestPage.at),
    lastErrorAt: '',
    errorReason: disabled || hasRecent ? '' : '当前无有效页面采样。若正在浏览网页，请检查扩展是否启用并刷新页面。',
    detail: disabled ? '页面分类已关闭' : browserSummary || '等待 Edge/Chrome 扩展上报',
  };

  // 4) 智能手表体征
  const watchNode = nodeOf('watch');
  const vital = wSt.hostVitalState || {};
  const watchPluginDisabled = Boolean(wSt.pluginDisabled);
  const watchCapturedAt = isoOrEmpty(wSt.latest && wSt.latest.capturedAt);
  const watchErr = watchPluginDisabled ? '' : String(wSt.lastError || watchNode.lastError || '');
  const watchStale = !watchPluginDisabled && vital.code === 'unavailable';
  const watchMod = {
    id: 'watch',
    name: '智能手表体征',
    status: watchPluginDisabled ? 'idle' : (watchErr ? 'error' : (!watchCapturedAt || watchStale ? 'warn' : 'ok')),
    lastSuccessAt: watchPluginDisabled ? '' : watchCapturedAt,
    lastErrorAt: watchPluginDisabled ? '' : isoOrEmpty(watchNode.lastErrorAt),
    errorReason: watchPluginDisabled ? '' : (watchErr || (watchStale ? (vital.reason || '体征数据已过期或未接入') : '')),
    detail: watchPluginDisabled
      ? '手表同步插件已关闭'
      : `${vital.label || '未接入体征'} · 快照 ${Number(wSt.count || 0)} 条`,
  };

  // 5) Obsidian 双向库
  const obNode = nodeOf('obsidian');
  const obPluginDisabled = Boolean(ob.pluginDisabled);
  const obErr = obPluginDisabled ? '' : String(ob.lastError || obNode.lastError || '');
  const obMod = {
    id: 'obsidian',
    name: 'Obsidian 双向库',
    status: obPluginDisabled ? 'idle' : (obErr ? 'error' : (ob.vaultPath && isoOrEmpty(ob.lastSyncAt) ? 'ok' : 'idle')),
    lastSuccessAt: obPluginDisabled ? '' : isoOrEmpty(ob.lastSyncAt),
    lastErrorAt: obPluginDisabled ? '' : isoOrEmpty(obNode.lastErrorAt),
    errorReason: obErr,
    detail: obPluginDisabled
      ? 'Obsidian 同步插件已关闭'
      : (ob.vaultPath
        ? `${ob.vaultName || '已绑定'} · 关联 ${Number((ob.stats && ob.stats.totalLinked) || ob.linkedCount || ob.totalLinked || 0)} 篇`
        : '未绑定 Obsidian 仓库'),
  };

  // 6) 长期记忆、间隔复习与习惯协议
  const dueReviewCount = artifacts.filter((a) => {
    const dueAt = a && (a.nextRecallAt || a.nextReviewAt);
    return Boolean(dueAt && Date.parse(dueAt) <= nowMs);
  }).length;
  const protocols = Array.isArray(q.protocols) ? q.protocols : [];
  const totalProtoHits = protocols.reduce((acc, p) => acc + (Number(p && p.hits) || 0), 0);
  const memMod = {
    id: 'memory_review',
    name: '记忆、复习与习惯协议',
    status: memItems.length > 0 || protocols.length > 0 ? 'ok' : 'idle',
    lastSuccessAt: isoOrEmpty(memItems[0] && memItems[0].updatedAt),
    lastErrorAt: '',
    errorReason: '',
    detail: `长期记忆 ${memItems.length} 条 · 待复习 ${dueReviewCount} 条 · 协议命中 ${totalProtoHits} 次`,
  };

  // 7) 账本守护与感知总线
  const quotaNode = nodeOf('quota');
  const quotaMod = {
    id: 'quota_ledger',
    name: '可信账本与感知总线',
    status: quotaNode.lastError ? 'error' : 'ok',
    lastSuccessAt: isoOrEmpty(quotaNode.lastOkAt),
    lastErrorAt: isoOrEmpty(quotaNode.lastErrorAt),
    errorReason: String(quotaNode.lastError || ''),
    detail: `月度余量 ${Number(qSum.remainMin || 0)} 分${qSum.paused ? '（已暂停）' : ''} · 在线感知 ${Number(mesh.online || 0)}/${Number(mesh.total || 0)}`,
  };

  return [studyMod, focusMod, browserMod, watchMod, obMod, memMod, quotaMod];
}

export async function handleSystemRoutes(req, res, {
  url, port, cors, originOk, tokenOk, readBody, detectBestLanIp, emitSystemPulse,
  AGENT, SENSOR_BUS, OBSIDIAN, HEALTH, QUOTA2, VALIDT = null, ACTIVITY, runtimeId, activityBuildId, sampleGapMs, probeLocalAi, MEMORY_STORE = null,
  WATCH, SECRET_STORE, GROWTH, readPageDb = null, dataDir, onAfterRestore = null,
  spawnProcess, platform = process.platform,
}) {
  if (url === '/api/system/templates' && req.method === 'GET') {
    return sendJson(res, 200, {
      ok: true,
      templates: Object.values(SYSTEM_TEMPLATES),
    }, cors);
  }

  if (url === '/api/system/diagnostics' && req.method === 'GET') {
    if (!originOk(req, port)) return sendJson(res, 403, { ok: false, msg: '只接受本机调用' }, cors);
    const bundle = buildDiagnosticBundle({
      healthSnapshot: HEALTH.snapshot(),
      quotaSummary: QUOTA2.summary(),
      watchStatus: WATCH && typeof WATCH.status === 'function' ? WATCH.status() : {},
      obsidianStatus: OBSIDIAN && typeof OBSIDIAN.status === 'function' ? OBSIDIAN.status() : DISABLED_OBSIDIAN_STATUS,
      sensorMesh: SENSOR_BUS.listDevices(),
      secretStoreMode: SECRET_STORE ? SECRET_STORE.getMode() : 'plaintext',
      profile: GROWTH && typeof GROWTH.getProfile === 'function' ? GROWTH.getProfile() : null,
    });
    const wantDownload = String(req.url || '').includes('download=1');
    if (wantDownload) {
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Disposition': `attachment; filename="studyguard-diagnostics-${new Date().toISOString().slice(0, 10)}.json"`,
        ...cors,
      });
      res.end(JSON.stringify(bundle, null, 2));
      return true;
    }
    return sendJson(res, 200, { ok: true, diagnostics: bundle }, cors);
  }

  if (url === '/api/system/backup/export' && req.method === 'POST') {
    if (!originOk(req, port)) return sendJson(res, 403, { ok: false, msg: '只接受本机调用' }, cors);
    const body = await readBody(req);
    try {
      const r = exportBackupArchive({
        dataDir,
        passphrase: String((body && body.passphrase) || ''),
        includeSecrets: !!(body && body.includeSecrets),
      });
      return sendJson(res, 200, r, cors);
    } catch (e) {
      return sendJson(res, 500, { ok: false, error: e.message || String(e) }, cors);
    }
  }

  if (url === '/api/system/backup/restore' && req.method === 'POST') {
    if (!originOk(req, port)) return sendJson(res, 403, { ok: false, msg: '只接受本机调用' }, cors);
    const body = await readBody(req, 16 * 1024 * 1024);
    const r = restoreBackupArchive({
      dataDir,
      archive: body && body.archive,
      passphrase: String((body && body.passphrase) || ''),
    });
    if (r.ok) {
      const reloadedModules = [];
      const reloadFailed = [];
      if (QUOTA2 && typeof QUOTA2.reload === 'function') { QUOTA2.reload(); reloadedModules.push('quota2'); }
      if (VALIDT && typeof VALIDT.reload === 'function') { VALIDT.reload(); reloadedModules.push('validtime'); }
      if (SENSOR_BUS && typeof SENSOR_BUS.reload === 'function') { SENSOR_BUS.reload(); reloadedModules.push('sensor_bus'); }
      if (MEMORY_STORE && typeof MEMORY_STORE.reload === 'function') { MEMORY_STORE.reload(); reloadedModules.push('memory_store'); }
      if (typeof onAfterRestore === 'function') {
        const cfgReloaded = onAfterRestore(r);
        if (cfgReloaded === false) {
          reloadFailed.push('config');
        } else {
          reloadedModules.push('config');
        }
      }
      if (reloadFailed.length > 0) {
        return sendJson(res, 500, {
          ...r,
          ok: false,
          reloaded: false,
          reloadedModules,
          reloadFailed,
          error: `备份文件已写入但运行态重载失败：${reloadFailed.join(', ')}`,
        }, cors);
      }
      emitSystemPulse('backup_restore', `已从备份安全恢复 ${r.restored.length} 个数据文件（已留存恢复前快照并重载运行态）`, { priority: 'high' });
      return sendJson(res, 200, {
        ...r,
        reloaded: true,
        reloadedModules,
        quota: QUOTA2 && typeof QUOTA2.summary === 'function' ? QUOTA2.summary() : null,
      }, cors);
    }
    return sendJson(res, 400, r, cors);
  }

  if (url === '/api/system/core-plan' && req.method === 'POST') {
    if (!originOk(req, port)) return sendJson(res, 403, {ok:false, error:'仅限本机'}, cors);
    const body = await readBody(req);
    const result = ACTIVITY.lockPlan(body?.ids, GROWTH.loadQuests().main);
    return sendJson(res, result.ok ? 200 : 400, result, cors);
  }

  if (url === '/api/system/health' && req.method === 'GET') {
    const base = HEALTH.snapshot();
    const qSum = QUOTA2.summary() || {};
    const wSt = (WATCH && typeof WATCH.status === 'function' ? WATCH.status() : {}) || {};
    const ob = (OBSIDIAN && typeof OBSIDIAN.status === 'function' ? OBSIDIAN.status() : DISABLED_OBSIDIAN_STATUS) || DISABLED_OBSIDIAN_STATUS;
    const mesh = SENSOR_BUS.listDevices() || {};
    const modules = buildModuleHealthList({
      healthSnapshot: base,
      quotaSummary: qSum,
      validSummary: VALIDT && typeof VALIDT.summary === 'function' ? VALIDT.summary() : null,
      pageDb: typeof readPageDb === 'function' ? readPageDb() : null,
      watchStatus: wSt,
      obsidianStatus: ob,
      sensorMesh: mesh,
      quests: GROWTH && typeof GROWTH.loadQuests === 'function' ? GROWTH.loadQuests() : null,
      memoryList: MEMORY_STORE && typeof MEMORY_STORE.listMemories === 'function' ? MEMORY_STORE.listMemories() : null,
    });
    const activity = ACTIVITY ? ACTIVITY.recent(14) : [];
    if (activity.length) {
      const today = activity[0];
      const matches = runtimeId === activityBuildId();
      const phone = mesh.devices.find(d => d.deviceType === 'phone');
      const fresh = today.lastPcAt && today.lastPcAt <= Date.now() && Date.now() - today.lastPcAt <= sampleGapMs;
      const seconds = n => n == null ? '未知' : Math.round(n) + ' 秒';
      const covered = today.pcDayCoverage == null ? '无采样' : (today.pcDayCoverage * 100).toFixed(1) + '%';
      modules.push({
        id:'activity', name:'今日采样 · PC', status:fresh && today.validSec != null ? 'ok' : 'warn',
        lastSuccessAt:isoOrEmpty(today.lastPcAt),
        detail: `${fresh ? '采样中' : '采样缺失或过期'} · 自零点覆盖 ${covered} · 有效学习 ${seconds(today.validSec)} · 前台娱乐 ${seconds(today.pcSec)} · 仅统计已观测时段`,
      }, {
        id:'phone', name:'手机用量与跨端去重', status:phone?.status === 'online' && today.mobileSec != null ? 'ok' : 'idle',
        lastSuccessAt:isoOrEmpty(phone?.lastSeenAt),
        detail: today.mobileSec == null ? '没有今日手机娱乐区间，无法合算 · 右侧为设备心跳'
          : `今日手机 ${seconds(today.mobileSec)} · 已观测设备合并 ${seconds(today.entertainSec)} · 右侧为设备心跳`,
      }, {
        id:'daily_results', name:'今日核心任务与成果', status:today.planned ? 'ok' : 'idle',
        detail: (today.planned ? '达标 ' + (today.completed ?? '待采样') + ' / ' + today.planned : '未锁定核心任务')
          + ' · 会话内有效专注 ' + seconds(today.focusSec) + ' · 已核验产出 ' + (today.verifiedOutputs ?? '未知')
          + ' · 自动记录 ' + (today.autoArtifacts ?? '未知') + ' · 应急放行 ' + (today.releaseCount ?? '未知'),
      }, {
        id:'runtime', name:'运行版本', status:matches ? 'ok' : 'warn',
        detail:'采集与统计模块 ' + runtimeId + (matches ? ' · 与启动目录一致' : ' · 磁盘版本有更新，请重启'),
      });
      const ledger = modules.find(m => m.id === 'quota_ledger');
      const balanced = qSum.usedSec === qSum.usedPcSec + qSum.usedMobileSec && qSum.usedPcSec >= 0
        && qSum.usedMobileSec >= 0 && qSum.remainSec === qSum.netSec + qSum.overrunSec - qSum.usedSec;
      if (!balanced || qSum.lastWriteError) {
        ledger.status = 'error';
        ledger.errorReason = qSum.lastWriteError || '额度分项与余额不一致';
      } else ledger.detail += ' · 分项与余额相符';
      if (probeLocalAi && originOk(req, port)) {
        const ai = await probeLocalAi();
        const ready = ai?.reachable && ai.loadedModels.includes(ai.configuredModel);
        modules.push({id:'local_ai', name:'本地 AI 模型', status:ready ? 'ok' : ai ? 'warn' : 'idle',
          lastSuccessAt:ready ? new Date().toISOString() : '',
          detail: !ai ? '未启用本地模型' : ready ? '服务可达，模型已列出' : ai.reachable ? '服务可达，未找到配置模型' : '服务不可达'});
      }
    }
    return sendJson(res, 200, {
      ...base,
      modules, activity, runtimeId,
      security: {
        secretStoreMode: SECRET_STORE ? SECRET_STORE.getMode() : 'plaintext',
        lanZeroTrust: true,
      },
      summary: {
        quotaRemainMin: qSum.remainMin,
        quotaPaused: !!qSum.paused,
        watchLastSyncAt: wSt.lastSyncAt || '',
        watchVital: (wSt.hostVitalState && wSt.hostVitalState.label) || '未接入',
        obsidianVault: ob.vaultName || '',
        obsidianWatching: !!ob.watching,
        obsidianLastSyncAt: ob.lastSyncAt || '',
        obsidianLastError: ob.lastError || '',
        sensorOnline: mesh.online || 0,
        sensorTotal: mesh.total || 0,
      },
    }, cors);
  }

  // Obsidian 双向知识库路由
  if (url === '/api/obsidian/status' && req.method === 'GET') {
    return sendJson(res, 200, { ok: true, ...OBSIDIAN.status() }, cors);
  }

  if (url === '/api/obsidian/config' && req.method === 'POST') {
    if (!originOk(req, port)) return sendJson(res, 403, { ok: false, msg: '只接受本机调用' }, cors);
    const body = await readBody(req);
    const st = OBSIDIAN.updateConfig({
      vaultPath: typeof body.vaultPath === 'string' ? body.vaultPath : undefined,
      enabled: typeof body.enabled === 'boolean' ? body.enabled : undefined,
      direction: typeof body.direction === 'string' ? body.direction : undefined,
    });
    let syncRes = null;
    if (st.enabled && st.vaultPath) {
      syncRes = await OBSIDIAN.syncNow({ reason: 'config' });
    }
    return sendJson(res, 200, { ok: true, status: OBSIDIAN.status(), sync: syncRes }, cors);
  }

  if (url === '/api/obsidian/sync' && req.method === 'POST') {
    if (!originOk(req, port)) return sendJson(res, 403, { ok: false, msg: '只接受本机调用' }, cors);
    const r = await OBSIDIAN.syncNow({ reason: 'manual' });
    return sendJson(res, r.ok ? 200 : 400, r, cors);
  }

  if (url === '/api/obsidian/open' && req.method === 'POST') {
    if (!originOk(req, port)) return sendJson(res, 403, { ok: false, msg: '只接受本机调用' }, cors);
    const body = await readBody(req);
    const st = OBSIDIAN.status();
    if (body.mode === 'folder' && st.vaultPath) {
      try {
        if (platform !== 'win32') throw new Error('当前平台不支持打开本地文件夹');
        await launchDetachedProcess(spawnProcess, 'explorer.exe', [st.vaultPath]);
      } catch (error) {
        return sendJson(res, 500, { ok: false, error: `打开目录失败：${error.message}` }, cors);
      }
      return sendJson(res, 200, { ok: true, vaultPath: st.vaultPath }, cors);
    }
    const uri = OBSIDIAN.getOpenUri(String(body.relPath || ''));
    if (uri) {
      try {
        if (platform !== 'win32') throw new Error('当前平台不支持打开 Obsidian 链接');
        await launchDetachedProcess(spawnProcess, 'rundll32.exe', ['url.dll,FileProtocolHandler', uri]);
      } catch (error) {
        return sendJson(res, 502, { ok: false, error: `打开 Obsidian 失败：${error.message}` }, cors);
      }
    }
    return sendJson(res, 200, { ok: !!uri, uri }, cors);
  }

  // 通用感知总线路由
  if (url === '/api/devices/schema' && req.method === 'GET') {
    return sendJson(res, 200, { ok: true, ...SENSOR_BUS.schema() }, cors);
  }

  if (url === '/api/devices/pair-info' && req.method === 'GET') {
    if (!originOk(req, port)) return sendJson(res, 403, { ok: false, msg: '只接受本机调用' }, cors);
    const lanIp = detectBestLanIp();
    return sendJson(res, 200, {
      ok: true,
      lanUrl: `http://${lanIp}:${port}`,
      ingestUrl: `http://${lanIp}:${port}/api/devices/ingest`,
      token: AGENT.lanToken,
    }, { ...cors, 'Cache-Control': 'no-store' });
  }

  if (url === '/api/devices/mesh' && req.method === 'GET') {
    const mesh = SENSOR_BUS.listDevices();
    return sendJson(res, 200, { ok: true, ...mesh, fused: SENSOR_BUS.fuse() }, cors);
  }

  if (url === '/api/devices/ingest' && req.method === 'POST') {
    if (!originOk(req, port) && !tokenOk(req, AGENT.lanToken)) {
      return sendJson(res, 403, { ok: false, msg: '需要本机来源或 Bearer Token（见 agent.json）' }, cors);
    }
    const body = await readBody(req);
    const interval = body?.entertainmentInterval;
    if (interval !== undefined && (!ACTIVITY || body.deviceType !== 'phone'
        || !validInterval(interval?.startMs, interval?.endMs, Date.now()))) {
      return sendJson(res, 400, {ok:false, error:'invalid phone entertainmentInterval'}, cors);
    }
    const r = SENSOR_BUS.ingest(body || {});
    if (r.ok && interval) ACTIVITY.mobile(interval.startMs, interval.endMs);
    if (r.ok) {
      HEALTH.recordOk('sensorBus', `设备 ${r.device ? r.device.deviceName : 'unknown'} 上报成功`, '通用感知总线');
      if (r.autoRegistered && r.device) {
        emitSystemPulse('device_joined', `新设备已自动接入感知网格：「${r.device.deviceName}」（${r.device.deviceType}）`, { priority: 'high' });
      }
    } else {
      HEALTH.recordError('sensorBus', r.error || 'ingest failed', '通用感知总线');
    }
    return sendJson(res, r.ok ? 200 : 400, { ...r, fused: r.ok ? SENSOR_BUS.fuse() : undefined }, cors);
  }

  return false;
}
