// StudyGuard 3.0 外部集成与系统健康路由模块（从 guard.mjs 拆出，降低上帝文件耦合）
// 涵盖：/api/system/health、/api/obsidian/*、/api/mijia/*、/api/devices/*、/api/ai/*

import { execFileSync, spawn } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { handleMobileRoutes, validPairToken, isAllowedLanRequest } from './routes-mobile.mjs';
export { validPairToken, isAllowedLanRequest } from './routes-mobile.mjs';
import { handleLearningRoutes } from './routes-learning.mjs';
import { handleAiRoutes } from './routes-ai.mjs';
export { isPathInsideVault } from './routes-ai.mjs';
import { handleSystemRoutes } from './routes-system.mjs';

function sendJson(res, status, obj, cors = {}) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
  res.end(JSON.stringify(obj));
  return true;
}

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
  MOBILE,
  WATCH,
  SECRET_STORE,
  AI_AUTOPILOT = null,
  EVOLUTION = null,
  dataDir,
  projectRoot,
  getAiModelCfg,
  quotaAudit,
  pollMijiaAndBroadcast,
  LEARNING_PATH,
  getLearningModels,
  fetchSignalImpl,
  spawnProcess = spawn,
  platform = process.platform,
}) {
  if (url.startsWith('/api/learning-path')) return handleLearningRoutes(req, res, { url, port, cors, originOk, readBody, LEARNING_PATH, getLearningModels, GROWTH, OBSIDIAN, EVOLUTION, fetchSignalImpl });
  if (url.startsWith('/api/system/') || url.startsWith('/api/obsidian/') || url.startsWith('/api/devices/') || url.startsWith('/api/mijia/')) return handleSystemRoutes(req, res, { url, port, cors, originOk, tokenOk, readBody, emitSystemPulse, AGENT, SENSOR_BUS, MIJIA, OBSIDIAN, HEALTH, QUOTA2, MOBILE, WATCH, SECRET_STORE, GROWTH, dataDir, pollMijiaAndBroadcast, spawnProcess, platform });
  if (url.startsWith('/api/ai/') || url.startsWith('/api/evolution/') || url === '/api/growth/causal-insights') return handleAiRoutes(req, res, { url, port, cors, originOk, tokenOk, readBody, detectBestLanIp, emitSystemPulse, AGENT, SENSOR_BUS, MIJIA, OBSIDIAN, HEALTH, GROWTH, QUOTA2, MOBILE, WATCH, SECRET_STORE, AI_AUTOPILOT, EVOLUTION, dataDir, projectRoot, getAiModelCfg, quotaAudit, pollMijiaAndBroadcast, LEARNING_PATH, getLearningModels, spawnProcess, platform });
  if (url.startsWith('/api/mobile/') || url === '/download/mobile.apk' || url === '/download/watch.apk' || url === '/mobile-snap') return handleMobileRoutes(req, res, { url, port, cors, originOk, tokenOk, readBody, detectBestLanIp, AGENT, HEALTH, GROWTH, QUOTA2, WATCH, AI_AUTOPILOT, EVOLUTION, dataDir, projectRoot, spawnProcess, platform });
  return false;
}
