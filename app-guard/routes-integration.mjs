// StudyGuard 外部集成与系统健康路由模块
// 涵盖：/api/system/*、/api/obsidian/*、/api/devices/*、/api/ai/*

import { spawn } from 'node:child_process';
import { handleAiRoutes } from './routes-ai.mjs';
export { isPathInsideVault } from './routes-ai.mjs';
import { handleSystemRoutes } from './routes-system.mjs';

export async function handleIntegrationRoutes(req, res, {
  url,
  port,
  cors,
  originOk,
  tokenOk,
  readBody,
  detectBestLanIp,
  emitSystemPulse,
  AGENT,
  SENSOR_BUS,
  OBSIDIAN,
  HEALTH,
  GROWTH,
  QUOTA2,
  VALIDT = null, ACTIVITY, runtimeId, activityBuildId, sampleGapMs,
  WATCH,
  SECRET_STORE,
  LOCAL_AI_RUNTIME = null,
  MEMORY_STORE = null,
  readPageDb = null,
  dataDir,
  projectRoot,
  getAiModelCfg,
  getCloudModelCfg = null,
  quotaAudit,
  onAfterRestore = null,
  aiDispatch = null,
  isAiPluginActive = null,
  spawnProcess = spawn,
  platform = process.platform,
}) {
  if (url.startsWith('/api/system/') || url.startsWith('/api/obsidian/') || url.startsWith('/api/devices/')) {
    return handleSystemRoutes(req, res, {
      url, port, cors, originOk, tokenOk, readBody, detectBestLanIp, emitSystemPulse,
      AGENT, SENSOR_BUS, OBSIDIAN, HEALTH, QUOTA2, VALIDT, ACTIVITY, runtimeId, activityBuildId, sampleGapMs, MEMORY_STORE, WATCH,
      probeLocalAi: LOCAL_AI_RUNTIME?.probeEndpoint ? () => {
        const model = getAiModelCfg();
        return model?.local ? LOCAL_AI_RUNTIME.probeEndpoint(model) : null;
      } : null,
      SECRET_STORE, GROWTH, readPageDb, dataDir, onAfterRestore, spawnProcess, platform,
    });
  }
  if (url.startsWith('/api/ai/') || url === '/api/growth/causal-insights') {
    return handleAiRoutes(req, res, {
      url, port, cors, originOk, tokenOk, readBody, emitSystemPulse,
      AGENT, OBSIDIAN, HEALTH, GROWTH, QUOTA2, ACTIVITY, WATCH, LOCAL_AI_RUNTIME,
      projectRoot, getAiModelCfg, getCloudModelCfg, aiDispatch, isAiPluginActive, quotaAudit,
    });
  }
  return false;
}
