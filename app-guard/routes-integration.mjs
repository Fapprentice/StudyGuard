// StudyGuard 3.0 外部集成与系统健康路由模块（从 guard.mjs 拆出，降低上帝文件耦合）
// 涵盖：/api/system/health、/api/obsidian/*、/api/mijia/*、/api/devices/*、/api/ai/*

import { spawn } from 'node:child_process';
import { handleMobileRoutes } from './routes-mobile.mjs';
export { validPairToken, isAllowedLanRequest } from './routes-mobile.mjs';
import { handleLearningRoutes } from './routes-learning.mjs';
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
  MIJIA,
  OBSIDIAN,
  HEALTH,
  GROWTH,
  QUOTA2,
  VALIDT = null,
  MOBILE,
  mobileAttention, currentStudyPage,
  onMobileFocus = null,
  WATCH,
  SECRET_STORE,
  AI_AUTOPILOT = null,
  LOCAL_AI_RUNTIME = null,
  EVOLUTION = null,
  PROACTIVE = null,
  MEMORY_STORE = null,
  PROJECTS = null,
  COMPANION = null,
  EVAL_ENGINE = null,
  readPageDb = null,
  dataDir,
  projectRoot,
  ARCHIVE,
  getAiModelCfg,
  quotaAudit,
  pollMijiaAndBroadcast,
  onAfterRestore = null,
  LEARNING_PATH,
  getLearningModels,
  aiDispatch = null,
  cloudChat = null,
  fetchSignalImpl,
  spawnProcess = spawn,
  platform = process.platform,
}) {
  if (url.startsWith('/api/learning-path')) return handleLearningRoutes(req, res, { url, port, cors, originOk, readBody, LEARNING_PATH, getLearningModels, cloudChat, GROWTH, OBSIDIAN, EVOLUTION, fetchSignalImpl });
  if (url.startsWith('/api/system/') || url.startsWith('/api/obsidian/') || url.startsWith('/api/devices/') || url.startsWith('/api/mijia/')) return handleSystemRoutes(req, res, { ARCHIVE, url, port, cors, originOk, tokenOk, readBody, detectBestLanIp, emitSystemPulse, AGENT, SENSOR_BUS, MIJIA, OBSIDIAN, HEALTH, QUOTA2, VALIDT, EVOLUTION, AI_AUTOPILOT, PROACTIVE, MEMORY_STORE, PROJECTS, COMPANION, EVAL_ENGINE, MOBILE, WATCH, SECRET_STORE, GROWTH, readPageDb, dataDir, pollMijiaAndBroadcast, onAfterRestore, spawnProcess, platform });
  if (url.startsWith('/api/ai/') || url.startsWith('/api/evolution/') || url === '/api/growth/causal-insights') return handleAiRoutes(req, res, { url, port, cors, originOk, tokenOk, readBody, detectBestLanIp, emitSystemPulse, AGENT, SENSOR_BUS, MIJIA, OBSIDIAN, HEALTH, GROWTH, QUOTA2, MOBILE, WATCH, SECRET_STORE, AI_AUTOPILOT, LOCAL_AI_RUNTIME, EVOLUTION, dataDir, projectRoot, getAiModelCfg, aiDispatch, quotaAudit, pollMijiaAndBroadcast, LEARNING_PATH, getLearningModels, spawnProcess, platform });
  if (url.startsWith('/api/mobile/') || url === '/download/mobile.apk' || url === '/download/watch.apk' || url === '/mobile-snap') return handleMobileRoutes(req, res, { ARCHIVE, mobileAttention, currentStudyPage, getAiModelCfg, url, port, cors, originOk, tokenOk, readBody, detectBestLanIp, emitSystemPulse, onMobileFocus, AGENT, HEALTH, GROWTH, QUOTA2, VALIDT, MOBILE, PROJECTS, WATCH, SENSOR_BUS, AI_AUTOPILOT, EVOLUTION, dataDir, projectRoot, spawnProcess, platform });
  return false;
}
