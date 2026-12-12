import { launchDetachedProcess } from './process-launch.mjs';
import { buildDiagnosticBundle, exportBackupArchive, restoreBackupArchive } from './backup-diagnostics.mjs';
import { SYSTEM_TEMPLATES } from './growth-templates.mjs';
import { sendJson } from './http-utils.mjs';

export async function handleSystemRoutes(req, res, { url, port, cors, originOk, tokenOk, readBody, detectBestLanIp, emitSystemPulse, AGENT, SENSOR_BUS, MIJIA, OBSIDIAN, HEALTH, QUOTA2, VALIDT = null, EVOLUTION = null, AI_AUTOPILOT = null, PROACTIVE = null, MEMORY_STORE = null, PROJECTS = null, COMPANION = null, EVAL_ENGINE = null, MOBILE, WATCH, SECRET_STORE, GROWTH, dataDir, pollMijiaAndBroadcast, onAfterRestore = null, spawnProcess, platform = process.platform }) {
    // 1) 统一链路健康诊断、脱敏诊断包、系统剧本与加密备份/恢复接口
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
        mobileStatus: MOBILE.status(),
        watchStatus: WATCH.status(),
        mijiaStatus: MIJIA.status(),
        obsidianStatus: OBSIDIAN.status(),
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
        if (EVOLUTION && typeof EVOLUTION.reload === 'function') { EVOLUTION.reload(); reloadedModules.push('evolution'); }
        if (AI_AUTOPILOT && typeof AI_AUTOPILOT.reload === 'function') { AI_AUTOPILOT.reload(); reloadedModules.push('ai_autopilot'); }
        if (SENSOR_BUS && typeof SENSOR_BUS.reload === 'function') { SENSOR_BUS.reload(); reloadedModules.push('sensor_bus'); }
        if (PROACTIVE && typeof PROACTIVE.reload === 'function') { PROACTIVE.reload(); reloadedModules.push('proactive'); }
        if (MEMORY_STORE && typeof MEMORY_STORE.reload === 'function') { MEMORY_STORE.reload(); reloadedModules.push('memory_store'); }
        if (PROJECTS && typeof PROJECTS.reload === 'function') { PROJECTS.reload(); reloadedModules.push('projects'); }
        if (COMPANION && typeof COMPANION.reload === 'function') { COMPANION.reload(); reloadedModules.push('companion'); }
        if (EVAL_ENGINE && typeof EVAL_ENGINE.reload === 'function') { EVAL_ENGINE.reload(); reloadedModules.push('eval_engine'); }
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
        emitSystemPulse('backup_restore', `🛟 已从备份安全恢复 ${r.restored.length} 个数据文件（已留存恢复前快照并重载运行态）`, { priority: 'high' });
        return sendJson(res, 200, {
          ...r,
          reloaded: true,
          reloadedModules,
          quota: QUOTA2 && typeof QUOTA2.summary === 'function' ? QUOTA2.summary() : null,
        }, cors);
      }
      return sendJson(res, 400, r, cors);
    }
  
    if (url === '/api/system/health' && req.method === 'GET') {
      const base = HEALTH.snapshot();
      const qSum = QUOTA2.summary() || {};
      const mSt = MOBILE.status() || {};
      const wSt = WATCH.status() || {};
      const mj = MIJIA.status() || {};
      const ob = OBSIDIAN.status() || {};
      const mesh = SENSOR_BUS.listDevices() || {};
      return sendJson(res, 200, {
        ...base,
        security: {
          secretStoreMode: SECRET_STORE ? SECRET_STORE.getMode() : 'plaintext',
          lanZeroTrust: true,
        },
        summary: {
          quotaRemainMin: qSum.remainMin,
          quotaPaused: !!qSum.paused,
          mobileLastSyncAt: mSt.lastSyncAt || '',
          mobileLastError: mSt.lastError || '',
          watchLastSyncAt: wSt.lastSyncAt || '',
          watchVital: (wSt.hostVitalState && wSt.hostVitalState.label) || '未接入',
          mijiaBound: !!mj.bound,
          mijiaUpdatedAt: (mj.lastReading && mj.lastReading.updatedAt) || '',
          mijiaLastError: mj.lastError || '',
          obsidianVault: ob.vaultName || '',
          obsidianWatching: !!ob.watching,
          obsidianLastSyncAt: ob.lastSyncAt || '',
          obsidianLastError: ob.lastError || '',
          sensorOnline: mesh.online || 0,
          sensorTotal: mesh.total || 0,
        },
      }, cors);
    }
  
    // 2) Obsidian 双向知识库路由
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
          await launchDetachedProcess(spawnProcess, 'cmd.exe', ['/c', 'start', '', uri]);
        } catch (error) {
          return sendJson(res, 502, { ok: false, error: `打开 Obsidian 失败：${error.message}` }, cors);
        }
      }
      return sendJson(res, 200, { ok: !!uri, uri }, cors);
    }
  
    // 3) 通用即插即用设备感知总线路由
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
        token: AGENT.token,
      }, cors);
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
      const r = SENSOR_BUS.ingest(body || {});
      if (r.ok) {
        HEALTH.recordOk('sensorBus', `设备 ${r.device ? r.device.deviceName : 'unknown'} 上报成功`, '通用感知总线');
        if (r.autoRegistered && r.device) {
          emitSystemPulse('device_joined', `🔌 新设备已自动接入感知网格：「${r.device.deviceName}」（${r.device.deviceType}）`, { priority: 'high' });
        }
      } else {
        HEALTH.recordError('sensorBus', r.error || 'ingest failed', '通用感知总线');
      }
      return sendJson(res, r.ok ? 200 : 400, { ...r, fused: r.ok ? SENSOR_BUS.fuse() : undefined }, cors);
    }
  
    // 4) 米家传感器扫码直连路由
    if (url === '/api/mijia/status' && req.method === 'GET') {
      return sendJson(res, 200, { ok: true, ...MIJIA.status() }, cors);
    }
  
    if (url === '/api/mijia/qr' && req.method === 'POST') {
      if (!originOk(req, port)) return sendJson(res, 403, { ok: false, msg: '只接受本机调用' }, cors);
      const r = await MIJIA.startQrLogin().catch((e) => ({ ok: false, error: e.message || String(e) }));
      return sendJson(res, r.ok ? 200 : 400, r, cors);
    }
  
    if (url === '/api/mijia/poll' && req.method === 'POST') {
      if (!originOk(req, port)) return sendJson(res, 403, { ok: false, msg: '只接受本机调用' }, cors);
      const r = await pollMijiaAndBroadcast(true);
      return sendJson(res, 200, { ok: !!(r && r.ok), status: MIJIA.status(), error: r && r.error ? r.error : '' }, cors);
    }
  
    if (url === '/api/mijia/discover' && req.method === 'POST') {
      if (!originOk(req, port)) return sendJson(res, 403, { ok: false, msg: '只接受本机调用' }, cors);
      try {
        const devices = await MIJIA.discoverDevices();
        await pollMijiaAndBroadcast(true);
        return sendJson(res, 200, { ok: true, devices, status: MIJIA.status() }, cors);
      } catch (e) {
        HEALTH.recordError('mijia', e, '米家存在雷达');
        return sendJson(res, 400, { ok: false, error: e.message || String(e) }, cors);
      }
    }
  
    if (url === '/api/mijia/select' && req.method === 'POST') {
      if (!originOk(req, port)) return sendJson(res, 403, { ok: false, msg: '只接受本机调用' }, cors);
      const body = await readBody(req);
      const r = MIJIA.selectDevice(String(body.did || ''));
      if (r.ok) pollMijiaAndBroadcast(true).catch(() => {});
      return sendJson(res, r.ok ? 200 : 400, r, cors);
    }
  
    if (url === '/api/mijia/logout' && req.method === 'POST') {
      if (!originOk(req, port)) return sendJson(res, 403, { ok: false, msg: '只接受本机调用' }, cors);
      return sendJson(res, 200, MIJIA.logout(), cors);
    }
  return false;
}
