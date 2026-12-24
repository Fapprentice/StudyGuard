// 应用锁 / 额度守护（Windows / Node 18+，零依赖）
//
// 两种模式（config.json 里的 mode）：
//   "quota"  白名单 + 共享额度：白名单和系统应用随便用；
//            其余应用全部共用月度额度池，用完就杀，只能开白名单
//   "lock"   黑名单：名单内的应用一启动就杀，输密码解锁 N 分钟
//
// 用法：
//   node guard.mjs --setpass 密码          设置/修改密码
//   node guard.mjs                        启动守护
//   node guard.mjs --status               查看状态
//   node guard.mjs --quota                月度账本与今日用量
//   node guard.mjs --list                 列出当前有窗口的进程，标注「放行/计额度」
//   node guard.mjs --addmin 15            月度额度池加 15 分钟
//   node guard.mjs --once                 只采样一次（不算账，仅报告）
//   node guard.mjs --pause 30             暂停计费 30 分钟
//   node guard.mjs --resume               恢复计费
//   node guard.mjs --focus 90             专注 90 分钟：清场 + 一律不放行
//   node guard.mjs --unfocus              提前退出专注
//   node guard.mjs --preflight            预检黑名单模式下的命中项
//   node guard.mjs --system               成长概览：等级、经验、成就、背包
//   node guard.mjs --say                  立刻跑一次主动播报，看规则会说什么
//   node guard.mjs --pagecheck            页面判定的实时倍率

import { execFile, spawn } from 'node:child_process';
import { readFileSync, writeFileSync, appendFileSync, existsSync, statSync, mkdirSync, copyFileSync, readdirSync, unlinkSync, renameSync } from 'node:fs';
function writeFileAtomic(filePath, data, enc = 'utf8') {
  mkdirSync(path.dirname(filePath), { recursive: true });
  let payload = data;
  if (typeof CFG_PATH !== 'undefined' && filePath === CFG_PATH && typeof payload === 'string' && typeof protectCfgJsonText === 'function') {
    payload = protectCfgJsonText(payload);
  }
  const tmp = `${filePath}.tmp.${process.pid}.${Date.now()}`;
  writeFileSync(tmp, payload, enc);
  renameSync(tmp, filePath);
}
import http from 'node:http';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { createHash, randomInt, randomBytes, pbkdf2Sync, timingSafeEqual } from 'node:crypto';
import path from 'node:path';
import { classifyPage, setOverride as setPageOverride, isBrowserProc, warmupT2, testModel, chatText, resolveT2, isLocalModelConfig, PROVIDERS, DEFAULT_PAGE_CFG, setAgentBridge } from './pagebrain.mjs';
import {
  DEFAULT_SYS, readSys, writeSys, addExp, rollLoot, rollPunish, rollCrit,
  pushMsg, pruneSeen, evalAchievements, summaryOf as sysSummaryOf, levelFromExp, titleOf, TITLES, expNeed,
  boostState, useItem as sysUseItem, settleBoost, resetSys, BOOST_KEY, BOOST_MINUTES,
  ITEM_META, RARITY_NAME, ratioBoostOf,
} from './system.mjs';
// v2：月度额度池 / 有效分钟 / Agent 规划任务
import { createQuota2, QUOTA2_DEFAULT, monthKeyOf } from './quota2.mjs';
import { createValidTime } from './validtime.mjs';
import {
  TASK2_DEFAULT, allocateDailyProgress, judgeOne as judgeTask2, rewardOf as rewardTask2,
} from './taskv2.mjs';
// 给外部 agent（Codex / DSH / 脚本）用的接口层：工具清单、鉴权、审计
import { ensureToken, tokenOk, originOk, resolveListenHost, audit, scrub, manifest as agentManifest, runTool as agentRunTool, readAudit, profileOf, PROFILE_KEYS, PROFILES } from './agent.mjs';
// 系统人格层：决定「该不该开口、开口说什么」。只产出文字，不产生动作
import { decide as brainDecide, DEFAULT_BRAIN, PERSONAS, PERSONA_KEYS, looksLikeReport, modelCfgOf } from './brain.mjs';
// 手机用量同步：云端只传累计秒数，本机负责分类与扣池
import { createMobileSync, MOBILE_DEFAULT } from './mobile.mjs';
import { createLocalAiRuntime } from './local-ai-runtime.mjs';
import { createMdnsAdvertiser } from './mdns-advertiser.mjs';
// 手表健康快照：只做证据留存，不参与扣费
import { createWatchSync, WATCH_DEFAULT } from './watch.mjs';
// 通用即插即用设备感知总线与多传感器融合引擎
import { createSensorBus } from './sensor-bus.mjs';
// 内置米家设备直连模块（支持官方扫码授权 + 领普 ES3BB 毫米波存在/光照自动接入）
import { createMijiaRadarBridge } from './mijia-radar.mjs';
// Obsidian 原生双向知识库桥接（单卡双链落盘 + 笔记自动吸收 + 实时监听）
import { createObsidianBridge } from './obsidian-bridge.mjs';
// 统一子系统健康诊断、DPAPI 凭据加密存储与外部集成路由模块
import { createHealthMonitor } from './health-monitor.mjs';
import { createSecretStore } from './secret-store.mjs';
import { growthH1LanHttp } from './growth-h1-lan-route.mjs';
import { growthContinuationHttp } from './growth-continuation-route.mjs';
import { taskHttpController } from './shared-tasks-route.mjs';
import { handleIntegrationRoutes, isAllowedLanRequest } from './routes-integration.mjs';
import { createBehaviorArchive, dailyGuidance } from './behavior-archive.mjs';
import { readJsonBody, sendJson } from './http-utils.mjs';
import { handleGrowthRoutes, finalizeSettledSession, suggestPostSessionAction } from './routes-growth.mjs';
import { createCloudChat, CloudInputError } from './cloud-chat.mjs';
import { canRoute, createAiDispatcher, createJournal, createMeter } from './ai-router.mjs';
import { createLocalCliAgents, CliAgentInputError } from './local-cli-agents.mjs';
import { createPendingActionStore } from './copilot-actions.mjs';
import { handleCopilotRoutes } from './routes-copilot.mjs';
import { handleMcpRoute } from './routes-mcp.mjs';
import { createLegacyTaskStore, normTaskItem } from './legacy-tasks.mjs';
import { buildTree, descendantsOf, blockedAncestor } from './guard-process-tree.mjs';
import { cliArgs } from './guard-cli.mjs';
import { classify, groupApps, evaluateStudyContext } from './guard-app-classifier.mjs';
import { launchDetachedProcess } from './process-launch.mjs';
import { buildFullObsidianContext, generateEmbedding, postOpenAiChat } from './local-ai.mjs';
import { createAiAutopilot } from './ai-autopilot.mjs';
import { createEvolutionEngine } from './evolution-engine.mjs';
import { createEvalEngine } from './eval-engine.mjs';
import { createLearningPath } from './learning-path.mjs';
import { gradeFeynmanOffline } from './causal-insights.mjs';
// StudyGuard 3.0 个人成长核心：宿主档案 + 多维属性 + 三类任务流
import { createGrowthEngine, isSubstantiveNote, deviceTask, readyForAutoFocus } from './growth.mjs';
// StudyGuard 4.0 原生 SQLite WAL 事务状态库（FTS5 + Embedding 缓存）
import { openStateDb } from './state-db.mjs';
// StudyGuard 4.0 主动智能决策引擎（可打断性门控 + 隐式反馈闭环 + Sleep-Time 记忆整合 + 跨端联合推理）
import { createProactiveEngine } from './proactive-engine.mjs';
import { decisionShadow, saveDecisionFeedback, decisionReceipts, decisionQueue, verifiedTimerStart, startQueuedTimer, decisionSettings, updateDecisionSettings } from './decision-coordinator.mjs';
import { createStrengthFrontierStore } from './strength-frontier.mjs';
import { createMemoryStore, temporalMemoryAction } from './memory-store.mjs';
import { createTutorPractice } from './tutor-practice.mjs';
import { compareFsrs7 } from './fsrs7-shadow.mjs';
import { knowledgeAction, readKnowledgeReceipts } from './knowledge-tracking.mjs';
import { twinAction } from './twin-simulation.mjs';
import { multimodalAction, multimodalPreview } from './multimodal-context.mjs';
import { personalStateAction } from './personal-state.mjs';
import { decisionReview, watchAvailability, readAttentionPolicy, updateAttentionPolicy, attentionBudget, attentionVeto, recordDailyEmission } from './decision-coordinator.mjs';
import { createProjectStore } from './projects.mjs';
import { createCompanionEngine } from './companion-engine.mjs';

const DIR = path.dirname(fileURLToPath(import.meta.url));

// 打包成桌面应用后程序文件在只读的 resources 里（portable 版还会每次解压到临时目录），
// 所以状态文件必须落到用户目录。用 GUARD_DATA_DIR 指过去，没设就还放在脚本旁边。
const DATA_DIR = process.env.GUARD_DATA_DIR ? path.resolve(process.env.GUARD_DATA_DIR) : DIR;
if (DATA_DIR !== DIR) {
  mkdirSync(DATA_DIR, { recursive: true });
}

const CFG_PATH = path.join(DATA_DIR, 'config.json');
const UNLOCK_PATH = path.join(DATA_DIR, 'unlock.json');
const STATE_PATH = path.join(DATA_DIR, 'state.json');
const FOCUS_PATH = path.join(DATA_DIR, 'focus.json');
const STUDY_PATH = path.join(DATA_DIR, 'study.json');
const TASKS_PATH = path.join(DATA_DIR, 'tasks.json');
const TASK_DISPATCH_PATH = path.join(DATA_DIR, 'task-dispatch.json');
const TASK_PLAN_PATH = path.join(DATA_DIR, 'task-plan.json');
const LOG_PATH = path.join(DATA_DIR, 'guard.log');
const PAGE_STATE_PATH = path.join(DATA_DIR, 'pagestate.json');
const LOCKWIN = path.join(DIR, 'lockwin.ps1');
const PROBE = path.join(DIR, 'probe.ps1');
const DEV_UNLOCK_MS = 15 * 60 * 1000;
let devUnlockedUntil = 0;

// 外部 agent 的凭证。第一次跑自动生成 agent.json，token 落在数据目录
let AGENT = ensureToken(DATA_DIR);

// 第一次跑：把自带的默认配置复制到数据目录
if (DATA_DIR !== DIR && !existsSync(CFG_PATH)) {
  copyFileSync(path.join(DIR, 'config.json'), CFG_PATH);
}

const SECRET_STORE = createSecretStore({ dataDir: DATA_DIR });
const CLOUD_METER = createMeter(path.join(DATA_DIR, 'cloud-usage.json'), writeFileAtomic);
const CLI_AGENT_METER = createMeter(path.join(DATA_DIR, 'cli-agent-usage.json'), writeFileAtomic);
const COPILOT_JOURNAL = createJournal(path.join(DATA_DIR, 'copilot-journal.json'), SECRET_STORE, writeFileAtomic);
const cloudChat = createCloudChat({ file: path.join(DATA_DIR, 'cloud-chat.json'), secrets: SECRET_STORE, write: writeFileAtomic, meter: CLOUD_METER, journal: COPILOT_JOURNAL });
const CLI_AGENTS = createLocalCliAgents({ file: path.join(DATA_DIR, 'local-cli-agents.json'), write: writeFileAtomic, meter: CLI_AGENT_METER });
const COPILOT_PENDING_ACTIONS = createPendingActionStore();
const AI_DISPATCH = createAiDispatcher({
  getLocalCfg: () => resolveT2(modelCfgOf(PAGE, (cfg && cfg.system && cfg.system.brain) || (cfg && cfg.brain) || {})),
  cloudChat,
  cliAgents: CLI_AGENTS,
  postLocal: postOpenAiChat,
  chatLocal: chatText,
  isForbidden: (text) => (typeof MEMORY_STORE !== 'undefined' && MEMORY_STORE ? MEMORY_STORE.isTopicForbidden(text) : false),
  log: (...a) => log(...a),
});
const growthLan = growthH1LanHttp({dataDir: DATA_DIR,secrets: SECRET_STORE});
const growthH1 = growthContinuationHttp({dataDir: DATA_DIR,secrets: SECRET_STORE});
const sharedTasksHttp = taskHttpController({dataDir: DATA_DIR,secrets: SECRET_STORE});

function isRawSecretKey(v) {
  const s = String(v || '').trim();
  return !!(s && !s.startsWith('enc:v1:') && !/^\$\{[A-Z0-9_]+\}$/.test(s));
}
function unprotectCfgSecrets(obj) {
  if (!obj || typeof obj !== 'object') return false;
  let hadPlain = false;
  if (obj.brain && typeof obj.brain.apiKey === 'string' && obj.brain.apiKey) {
    if (isRawSecretKey(obj.brain.apiKey)) hadPlain = true;
    else if (obj.brain.apiKey.startsWith('enc:v1:')) obj.brain.apiKey = SECRET_STORE.decryptString(obj.brain.apiKey);
  }
  if (obj.page && obj.page.t2 && typeof obj.page.t2.apiKey === 'string' && obj.page.t2.apiKey) {
    if (isRawSecretKey(obj.page.t2.apiKey)) hadPlain = true;
    else if (obj.page.t2.apiKey.startsWith('enc:v1:')) obj.page.t2.apiKey = SECRET_STORE.decryptString(obj.page.t2.apiKey);
  }
  return hadPlain;
}
function protectCfgJsonText(jsonText) {
  try {
    const obj = JSON.parse(jsonText);
    if (obj && obj.brain && isRawSecretKey(obj.brain.apiKey)) {
      obj.brain.apiKey = SECRET_STORE.encryptString(obj.brain.apiKey);
    }
    if (obj && obj.page && obj.page.t2 && isRawSecretKey(obj.page.t2.apiKey)) {
      obj.page.t2.apiKey = SECRET_STORE.encryptString(obj.page.t2.apiKey);
    }
    return JSON.stringify(obj, null, 2);
  } catch {
    return jsonText;
  }
}

let cfg = JSON.parse(readFileSync(CFG_PATH, 'utf8'));
if (unprotectCfgSecrets(cfg)) {
  try { writeFileAtomic(CFG_PATH, JSON.stringify(cfg, null, 2), 'utf8'); } catch (err) { log('GUARD-WARN', '', (err && err.message) || String(err)); }
}
if (cfg.task?.autoDispatch && Object.prototype.hasOwnProperty.call(cfg.task.autoDispatch, 'context')) {
  delete cfg.task.autoDispatch.context;
  try { writeFileAtomic(CFG_PATH, JSON.stringify(cfg, null, 2), 'utf8'); }
  catch (e) { console.warn('[config] 无法移除已停用的 task.autoDispatch.context：' + e.message); }
}

// 旧配置没有 mobile 段：补默认值，避免手机分类全部落回娱乐 ×1
if (!cfg.mobile || typeof cfg.mobile !== 'object') {
  cfg.mobile = structuredClone(MOBILE_DEFAULT);
  try { writeFileAtomic(CFG_PATH, JSON.stringify(cfg, null, 2), 'utf8'); } catch (e) { console.warn('[mobile] 写入默认配置失败：' + e.message); }
} else {
  const m = cfg.mobile;
  const merged = {
    ...structuredClone(MOBILE_DEFAULT),
    ...m,
    categories: {
      ...structuredClone(MOBILE_DEFAULT.categories),
      ...(m.categories || {}),
      multipliers: { ...MOBILE_DEFAULT.categories.multipliers, ...((m.categories || {}).multipliers || {}) },
      overrides: { ...((m.categories || {}).overrides || {}) },
      rules: Array.isArray((m.categories || {}).rules) ? m.categories.rules : MOBILE_DEFAULT.categories.rules,
    },
  };
  if (JSON.stringify(merged) !== JSON.stringify(m)) {
    cfg.mobile = merged;
    try { writeFileAtomic(CFG_PATH, JSON.stringify(cfg, null, 2), 'utf8'); } catch (err) { log('GUARD-WARN', '', (err && err.message) || String(err)); }
  }
}
// 旧配置没有 watch 段：补默认值
if (!cfg.watch || typeof cfg.watch !== 'object') {
  cfg.watch = structuredClone(WATCH_DEFAULT);
  try { writeFileAtomic(CFG_PATH, JSON.stringify(cfg, null, 2), 'utf8'); } catch (e) { console.warn('[watch] 写入默认配置失败：' + e.message); }
} else {
  const merged = { ...structuredClone(WATCH_DEFAULT), ...cfg.watch };
  if (JSON.stringify(merged) !== JSON.stringify(cfg.watch)) {
    cfg.watch = merged;
    try { writeFileAtomic(CFG_PATH, JSON.stringify(cfg, null, 2), 'utf8'); } catch (err) { log('GUARD-WARN', '', (err && err.message) || String(err)); }
  }
}
let cfgStamp = 0;
try { cfgStamp = statSync(CFG_PATH).mtimeMs; } catch (err) { log('GUARD-WARN', '', (err && err.message) || String(err)); }

const MODE = cfg.mode || 'quota';
let INTERVAL = Math.max(2, cfg.intervalSec || 4) * 1000;
let TREE_EVERY = Math.max(5, cfg.treeEverySec ?? 15) * 1000;
let RENAMED_EVERY = Math.max(10, cfg.renamedEverySec ?? 30) * 1000;
let DETECT_RENAMED = cfg.detectRenamed !== false;

// 额度模式（可热重载）
let BONUS_MIN = Math.max(0, Number(cfg.bonusMinutes ?? 15));
let IDLE_SKIP_MS = Math.max(0, Number(cfg.idleSkipSec ?? 120)) * 1000;
let AUTO_SYSTEM = cfg.autoAllowSystem !== false;

// ---------- v2 三个新账本 ----------
// 月度池：唯一可信的额度来源。totalSecOf 从这里取数。
const QUOTA2_PATH = path.join(DATA_DIR, 'monthly.json');
const VALID_PATH = path.join(DATA_DIR, 'validtime.json');
const QUOTA_AUDIT_PATH = path.join(DATA_DIR, 'quota-audit.jsonl');
const QUOTA2 = createQuota2({ file: QUOTA2_PATH, cfg: () => cfg, log: (...a) => log(...a) });
const VALIDT = createValidTime({ file: VALID_PATH, cfg: () => cfg, log: (...a) => log(...a) });
const TASK2 = () => ({ ...TASK2_DEFAULT, ...(cfg.task2 || {}) });
// 兑换比例：基础 1:2，道具可加（封顶 ratioMax），惩罚期直接压到 1:0.5
function exchangeRatioNow(now = Date.now()) {
  const c = QUOTA2.conf();
  const boost = ratioBoostOf(sysLoad(), now);
  const base = Math.max(0, Number(c.exchangeRatio) || 2);
  const max = Math.max(base, Number(c.ratioMax) || 4);
  const pr = penaltyRatioNow(now);
  // 惩罚优先：降比例期间，道具也救不回来（保护券是在抽签那一步用的）
  const ratio = pr.active ? pr.dropTo : Math.min(max, base + boost.add);
  return { base, add: boost.add, ratio, max, boost, penalty: pr };
}
// 惩罚期：降比例（未来 N 天）
function penaltyRatioNow(now = Date.now()) {
  const s = sysLoad();
  const p = s && s.ratioPenalty;
  if (!p || !p.until) return { active: false, dropTo: 0, msLeft: 0 };
  const left = new Date(p.until).getTime() - now;
  return { active: left > 0, dropTo: left > 0 ? Number(p.dropTo) || 0.5 : 0, msLeft: Math.max(0, left) };
}

// 黑名单模式
let UNLOCK_MIN = cfg.unlockMinutes || 30;
let MAX_PER_DAY = cfg.maxUnlocksPerDay ?? 3;

// v2：有效学习记录兑换月度额度；是否学习不再产生每日欠账。
const STUDY_DEFAULT = {
  enabled: true,
  exchangeRatio: 2,           // 学习 1 分钟换 2 分钟额度
};
let STUDY = Object.assign({}, STUDY_DEFAULT, cfg.study || {});

// 任务奖励与跨日惩罚：额度统一记入月度池
const TASK_DEFAULT = {
  enabled: true,
  rewardPerDone: 10,      // 完成一条 +10 分钟
  penaltyPerMiss: 10,     // 未完成一条 -10 分钟（次日生效）
  maxPenaltyMin: 30,      // 任务欠账单日封顶
  // v2：默认达标即结案。任务的达标线是「有效分钟 / 提交内容 / 全天保持」，
  // 都是系统自己的证据，不需要再等人来签字；留 false 的话白天做完了也要等到 22 点。
  autoDone: true,
  // 达标线（占预估时长的百分比）。100 = 学满预估才算达标
  autoPct: 100,
  autoDispatch: { enabled: true, time: '10:00' },
};
const mergeTask = (c) => {
  const autoDispatch = { ...TASK_DEFAULT.autoDispatch, ...((c && c.autoDispatch) || {}) };
  delete autoDispatch.context;
  return { ...TASK_DEFAULT, ...(c || {}), autoDispatch };
};
let TASK = mergeTask(cfg.task);

// 页面分类：浏览器前台时按页面类型决定计费倍率（学习 0 / 中性 1 / 娱乐 2）
let PAGE = Object.assign({}, DEFAULT_PAGE_CFG, cfg.page || {});

// 额度消耗分档：非浏览器程序按进程名分档。日常 1 分钟扣 1，游戏 1 分钟扣 2。
// 浏览器还是走页面分类（网页版游戏会被判成 entertain，同样是 ×2），
// 两边不叠加 —— 同一个进程只取它命中的那一档。
const CHARGE_DEFAULT = {
  enabled: true,
  default: 1,
  gameWarnMin: 30,
  rules: [
    {
      name: '游戏',
      mult: 2,
      exact: true,
      match: [
        'steam', 'steamwebhelper', 'epicgameslauncher', 'wegame', 'battle.net',
        'leagueclient', 'league of legends', 'riotclient', 'valorant',
        'genshinimpact', 'yuanshen', 'starrail', 'zenlesszonezero',
        'qqgame', 'minecraft', 'dota2', 'cs2', 'pubg',
      ],
    },
  ],
};
function mergeCharge(c) {
  const src = c || {};
  return {
    ...CHARGE_DEFAULT,
    ...src,
    rules: Array.isArray(src.rules) && src.rules.length ? src.rules : CHARGE_DEFAULT.rules,
  };
}
let CHARGE = mergeCharge(cfg.charge);

// 「系统」：成长曲线 + 随机性 + 主动播报。嵌套字段要单独合并，否则改一项会把整段覆盖掉
function mergeSys(c) {
  const src = c || {};
  return {
    ...DEFAULT_SYS,
    ...src,
    exp: { ...DEFAULT_SYS.exp, ...(src.exp || {}) },
    crit: { ...DEFAULT_SYS.crit, ...(src.crit || {}) },
    notify: { ...DEFAULT_SYS.notify, ...(src.notify || {}) },
    brain: { ...DEFAULT_BRAIN, ...(src.brain || {}) },
    loot: Array.isArray(src.loot) && src.loot.length ? src.loot : DEFAULT_SYS.loot,
    punish: Array.isArray(src.punish) && src.punish.length ? src.punish : DEFAULT_SYS.punish,
  };
}
let SYS = mergeSys(cfg.system);

const WIN_DIR = (process.env.SystemRoot || 'C:\\Windows').toLowerCase();
const norm = (s) => String(s || '').toLowerCase().replace(/\.exe$/, '').trim();

// ---------- 名单 ----------

const MATCH = new Map();
const KEYWORDS = [];
const MATCH_KEYS = [];
const ALLOW_NAMES = new Set();
const ALLOW_PATHS = [];

function buildLists() {
  MATCH.clear();
  KEYWORDS.length = 0;
  MATCH_KEYS.length = 0;
  for (const app of cfg.apps || []) {
    for (const m of app.match || []) {
      const k = norm(m);
      MATCH.set(k, app.name);
      if (!KEYWORDS.includes(k)) KEYWORDS.push(k);
    }
  }
  for (const extra of cfg.renamedKeywords || []) {
    const k = String(extra).toLowerCase();
    if (k && !KEYWORDS.includes(k)) KEYWORDS.push(k);
  }
  MATCH_KEYS.push(...MATCH.keys());

  ALLOW_NAMES.clear();
  for (const n of cfg.whitelist || []) {
    const k = norm(n);
    if (k) ALLOW_NAMES.add(k);
  }
  ALLOW_PATHS.length = 0;
  for (const p of cfg.whitelistPaths || []) {
    const v = String(p).toLowerCase();
    if (v) ALLOW_PATHS.push(v);
  }
}

// config.json 被界面改过后自动重载，不用重启守护
function reloadCfgIfChanged(force = false) {
  try {
    const m = statSync(CFG_PATH).mtimeMs;
    if (!force && m === cfgStamp) return false;
    cfg = JSON.parse(readFileSync(CFG_PATH, 'utf8'));
    unprotectCfgSecrets(cfg);
    cfgStamp = m;
    BONUS_MIN = Math.max(0, Number(cfg.bonusMinutes ?? 15));
    IDLE_SKIP_MS = Math.max(0, Number(cfg.idleSkipSec ?? 120)) * 1000;
    AUTO_SYSTEM = cfg.autoAllowSystem !== false;
    INTERVAL = Math.max(2, cfg.intervalSec || 4) * 1000;
    TREE_EVERY = Math.max(5, cfg.treeEverySec ?? 15) * 1000;
    RENAMED_EVERY = Math.max(10, cfg.renamedEverySec ?? 30) * 1000;
    DETECT_RENAMED = cfg.detectRenamed !== false;
    UNLOCK_MIN = cfg.unlockMinutes || 30;
    MAX_PER_DAY = cfg.maxUnlocksPerDay ?? 3;
    STUDY = Object.assign({}, STUDY_DEFAULT, cfg.study || {});
    TASK = mergeTask(cfg.task);
    PAGE = Object.assign({}, DEFAULT_PAGE_CFG, cfg.page || {});
    CHARGE = mergeCharge(cfg.charge);
    SYS = mergeSys(cfg.system);
    buildLists();
    log('RELOAD', '', `白名单 ${ALLOW_NAMES.size} 项｜${quota2Line()}`);
    return true;
  } catch { return false; }
}

buildLists();

const SYSTEM_NAMES = new Set([
  'explorer', 'dwm', 'lsass', 'csrss', 'svchost', 'winlogon', 'services', 'smss',
  'wininit', 'fontdrvhost', 'sihost', 'shellexperiencehost', 'startmenuexperiencehost',
  'searchhost', 'searchapp', 'searchindexer', 'searchprotocolhost', 'searchfilterhost',
  'textinputhost', 'runtimebroker', 'applicationframehost', 'ctfmon', 'chsime',
  'conhost', 'taskhostw', 'audiodg', 'lockapp', 'logonui', 'securityhealthsystray',
  'securityhealthservice', 'shellhost', 'widgets', 'widgetservice', 'userooebroker',
  'unsecapp', 'dllhost', 'wmiprvse', 'mousocoreworker', 'taskmgr', 'systemsettings',
  'sppsvc', 'backgroundtaskhost', 'gamingoverlay', 'xboxgamebar',
  'nvidia overlay', 'nvdisplay.container', 'nvcontainer', 'nvsphelper64',
]);
// 自身进程链，绝不能杀（否则守护和终端一起死）
const PROTECT_NAMES = new Set(['node', 'conhost', 'cmd', 'bash', 'windowsterminal', 'openconsole', 'powershell', 'pwsh']);

const pad = (n) => String(n).padStart(2, '0');
const todayStr = (d = new Date()) => {
  const dt = d instanceof Date ? d : new Date(d);
  return `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())}`;
};
const ts = () => new Date().toLocaleString('zh-CN', { hour12: false });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const mmss = (sec) => {
  const s = Math.max(0, Math.round(sec));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return m > 0 ? `${m} 分 ${pad(r)} 秒` : `${r} 秒`;
};
const mins = (sec) => {
  const m = sec / 60;
  return m >= 10 || Number.isInteger(m) ? String(Math.round(m)) : m.toFixed(1);
};

let logWriteCount = 0;
function log(event, app = '', extra = '') {
  const line = [new Date().toISOString(), event, app, extra].join(',');
  try {
    logWriteCount += 1;
    if (logWriteCount % 100 === 0 && existsSync(LOG_PATH) && statSync(LOG_PATH).size > 2 * 1024 * 1024) {
      try { renameSync(LOG_PATH, LOG_PATH + '.1'); } catch (err) { console.error('[guard-log-rotate]', (err && err.message) || String(err)); }
    }
    appendFileSync(LOG_PATH, line + '\n');
  } catch (err) { console.error('[guard-log-write]', (err && err.message) || String(err)); }
  console.log(`[${ts()}] ${event}${app ? ' ' + app : ''}${extra ? ' ' + extra : ''}`);
}

// 额度审计：独立于 guard.log 的账本流水，只记“钱”的变动。
// 每次写入带上变动后的余额，便于对账；超过 512KB 时只保留最近 2000 行。
function quotaAudit(kind, minutes, note = '', meta = {}) {
  const entry = {
    at: new Date().toISOString(),
    kind,
    minutes: Math.round(Number(minutes) || 0),
    balanceMin: QUOTA2.remainMin(),
    note: String(note || '').slice(0, 160),
    ...meta,
  };
  try {
    appendFileSync(QUOTA_AUDIT_PATH, JSON.stringify(entry) + '\n');
    if (statSync(QUOTA_AUDIT_PATH).size > 512 * 1024) {
      const lines = readFileSync(QUOTA_AUDIT_PATH, 'utf8').trim().split('\n').slice(-2000);
      writeFileSync(QUOTA_AUDIT_PATH, lines.join('\n') + '\n');
    }
  } catch (err) { log('GUARD-WARN', '', (err && err.message) || String(err)); }
}

function readQuotaAudit(limit = 60) {
  try {
    const txt = readFileSync(QUOTA_AUDIT_PATH, 'utf8').trim();
    if (!txt) return [];
    return txt.split('\n').slice(-Math.max(1, Math.min(500, limit))).map((l) => {
      try { return JSON.parse(l); } catch { return { kind: 'invalid', note: l }; }
    });
  } catch { return []; }
}

function readJson(p, def, strict = false) {
  try {
    const value = JSON.parse(readFileSync(p, 'utf8'));
    if (strict && (!value || typeof value !== 'object' || Array.isArray(value))) throw new Error('invalid local snapshot');
    return value;
  } catch (err) {
    if (strict && err.code !== 'ENOENT') throw err;
    return def;
  }
}

const WATCH = createWatchSync({
  dataDir: DATA_DIR,
  getConfig: () => cfg,
  secretStore: SECRET_STORE,
  log: (...a) => log(...a),
});

const STATE_DB = openStateDb(path.join(DATA_DIR, 'state.sqlite'));
try {
  if (STATE_DB.stats().kvCount === 0) {
    STATE_DB.importJsonFiles(DATA_DIR);
  }
} catch (err) {
  log('STATE-DB-INIT', '', (err && err.message) || String(err));
}

const GROWTH = createGrowthEngine({
  dataDir: DATA_DIR,
  log: (...a) => log(...a),
  stateDb: STATE_DB,
});
const TUTOR = createTutorPractice();
const PROACTIVE = createProactiveEngine({
  attentionGuard: pulseAttentionGuard,
  dataDir: DATA_DIR,
  stateDb: STATE_DB,
  log: (...a) => log(...a),
});
const STRENGTH_FRONTIER = createStrengthFrontierStore({
  dataDir: DATA_DIR,
  ttlDays: 30,
  aiCall: async (prompt, { cloudConsent = false } = {}) => {
    const mcfg = resolveT2(modelCfgOf(PAGE, (cfg && cfg.brain) || {}));
    const frontierMsgs = [
      {
        role: 'system',
        content: '你是面向全年龄用户的时代前沿发展顾问。请严格返回 JSON 对象，不要包含额外解释。',
      },
      { role: 'user', content: prompt },
    ];
    if (canRoute(cloudChat.status(), 'modules') || CLI_AGENTS.canRoute(CLI_AGENTS.status(), 'modules')) {
      const t0 = Date.now();
      try {
        const out = await AI_DISPATCH.dispatch(frontierMsgs, {
          scope: 'modules',
          deep: true,
          localCfg: mcfg,
          localOpts: { maxTokens: 900, temperature: 0.4, timeoutMs: Math.max(45000, Number(mcfg?.timeoutMs) || 45000), priority: 'interactive' },
          useChatText: true,
          textForPolicy: prompt,
        });
        if (typeof EVAL_ENGINE !== 'undefined') {
          try {
            EVAL_ENGINE.recordInferenceLatency({ route: '/api/growth/strength-frontier/refresh', model: out.model, local: out.local, latencyMs: Date.now() - t0, ok: true });
          } catch (evalErr) {
            log('EVAL-WARN', '', (evalErr && evalErr.message) || String(evalErr));
          }
        }
        return out && typeof out.text === 'string' ? out.text : '';
      } catch (err) {
        if (typeof EVAL_ENGINE !== 'undefined') {
          try {
            EVAL_ENGINE.recordInferenceLatency({ route: '/api/growth/strength-frontier/refresh', model: cloudChat.status().model || mcfg?.model || '', local: false, latencyMs: Date.now() - t0, ok: false });
          } catch (evalErr) {
            log('EVAL-WARN', '', (evalErr && evalErr.message) || String(evalErr));
          }
        }
        throw err;
      }
    }
    if (!mcfg || !mcfg.baseUrl || !mcfg.model) {
      return null;
    }
    const isLocal = isLocalModelConfig(mcfg);
    if (!isLocal && !mcfg.apiKey && mcfg.protocol !== 'ollama') {
      return null;
    }
    if (!isLocal && !cloudConsent) {
      const err = new Error('当前配置为非本机模型端点，刷新前沿方向可能发送近期成果标题至外部服务，请先明确授权（cloudConsent: true）或改用本地模型');
      err.code = 'CLOUD_CONSENT_REQUIRED';
      throw err;
    }
    const t0 = Date.now();
    try {
      const out = await chatText(mcfg, frontierMsgs, {
        maxTokens: 900,
        temperature: 0.4,
        timeoutMs: Math.max(45000, Number(mcfg.timeoutMs) || 45000),
        priority: 'interactive',
      });
      if (typeof EVAL_ENGINE !== 'undefined') {
        try {
          EVAL_ENGINE.recordInferenceLatency({ route: '/api/growth/strength-frontier/refresh', model: (out && out.model) || mcfg.model, local: isLocal, latencyMs: Date.now() - t0, ok: true });
        } catch (evalErr) {
          log('EVAL-WARN', '', (evalErr && evalErr.message) || String(evalErr));
        }
      }
      return out && typeof out.text === 'string' ? out.text : '';
    } catch (err) {
      if (typeof EVAL_ENGINE !== 'undefined') {
        try {
          EVAL_ENGINE.recordInferenceLatency({ route: '/api/growth/strength-frontier/refresh', model: mcfg.model, local: isLocal, latencyMs: Date.now() - t0, ok: false });
        } catch (evalErr) {
          log('EVAL-WARN', '', (evalErr && evalErr.message) || String(evalErr));
        }
      }
      throw err;
    }
  },
});
const LEARNING_PATH = createLearningPath(DATA_DIR);
const MEMORY_STORE = createMemoryStore({ dataDir: DATA_DIR, stateDb: STATE_DB });
const ARCHIVE = createBehaviorArchive(STATE_DB, DATA_DIR);
const PROJECTS = createProjectStore({ dataDir: DATA_DIR, stateDb: STATE_DB });

let ACTIVE_UI_PORT = 39100;
let mobileFocusLease = null;
function setMobileFocusLease({ title = '', projectId = '', durationMin = 10, nowMs = Date.now() }) {
  if (!Number.isFinite(nowMs) || !Number.isInteger(durationMin) || durationMin < 1 || durationMin > 120) {
    throw new TypeError('invalid mobile focus lease');
  }
  mobileFocusLease = {
    title: String(title || '随身专注').slice(0, 80),
    projectId: String(projectId || ''),
    untilMs: nowMs + durationMin * 60_000,
  };
}
function activeMobileFocus(nowMs = Date.now()) {
  if (!mobileFocusLease) return null;
  if (nowMs >= mobileFocusLease.untilMs) {
    mobileFocusLease = null;
    return null;
  }
  return mobileFocusLease;
}
function detectBestLanIp() {
  try {
    const nets = os.networkInterfaces();
    const candidates = [];
    for (const [name, list] of Object.entries(nets)) {
      const low = String(name || '').toLowerCase();
      const isVirtual = /vmware|virtual|vethernet|hyper-v|wsl|vbox|loopback|tailscale|zerotier|meta|clash|tun|tap/.test(low);
      for (const n of list || []) {
        if (!n || n.family !== 'IPv4' || n.internal) continue;
        const addr = String(n.address || '');
        if (addr.startsWith('169.254.')) continue;
        const score = (isVirtual ? 0 : 100) + (/wlan|wi-fi|以太网|ethernet/.test(low) ? 50 : 0) + (addr.startsWith('192.168.') ? 20 : 10);
        candidates.push({ addr, score });
      }
    }
    candidates.sort((a, b) => b.score - a.score);
    if (candidates.length) return candidates[0].addr;
  } catch (err) { log('GUARD-WARN', '', (err && err.message) || String(err)); }
  return '127.0.0.1';
}

function buildExtraQuotaPayload() {
  try {
    const watchSt = WATCH.status();
    const studyPage = currentStudyPage();
    const attentionCoherence = getAttentionCoherence();
    const dash = GROWTH.getDashboard({
      studyPage,
      vitalState: watchSt.hostVitalState,
      quotaSummary: QUOTA2.summary(),
      attentionCoherence,
    });
    const now = Date.now();
    const auto = dash.profile.rules.autopilot !== false;
    const task = deviceTask({ ...dash.quests, activeSession: dash.activeSession },
      PROJECTS.getActiveResumeContext(), auto ? studyPage : null, now);
    const { quiet, paused, focused } = decisionContext(now, { activeSession: task.activeSession, attentionCoherence });
    const allowNudge = auto && !quiet && !paused && !focused && !activeMobileFocus(now) && PROACTIVE.getQuietStats().restDayDate !== todayStr();
    const events = ((dash.quests && dash.quests.events) || []).slice(0, 4).map((e) => ({
      id: e.id,
      title: e.title,
      desc: e.desc || '',
      rewardMin: e.rewardMin || 0,
      rewardExp: e.rewardExp || 0,
      status: e.status || 'active',
    }));
    const daily = ((dash.quests && dash.quests.daily) || []).slice(0, 6).map((d) => ({
      id: d.id,
      title: d.title,
      rewardMin: d.rewardMin || 0,
      rewardExp: d.rewardExp || 0,
      status: d.status || 'active',
    }));
    const attrs = ((dash.profile && dash.profile.attributes) || []).slice(0, 6).map((a) => ({
      id: a.id,
      name: a.name,
      icon: a.icon || '◆',
      level: a.level || 1,
      pct: a.pct || 0,
    }));
    return {
      hostName: (dash.profile && dash.profile.hostName) || '宿主',
      hostLevel: dash.hostLevel || 1,
      pcLanUrl: `http://${detectBestLanIp()}:${ACTIVE_UI_PORT || 39100}`,
      pcToken: AGENT.token || '',
      coins: dash.coins || 0,
      archetype: dash.archetype ? { name: dash.archetype.name, tShapeIndex: dash.archetype.tShapeIndex } : null,
      dopamineBaseline: dash.dopamineBaseline ? {
        score: dash.dopamineBaseline.score,
        label: dash.dopamineBaseline.label,
        insufficientData: dash.dopamineBaseline.insufficientData,
        calibrationNote: dash.dopamineBaseline.calibrationNote,
      } : null,
      relapseRadar: dash.relapseRadar ? { hazardScore: dash.relapseRadar.hazardScore, level: dash.relapseRadar.level, label: dash.relapseRadar.label } : null,
      attributes: attrs,
      nextQuestTitle: task.title,
      activeSession: task.activeSession,
      nudgeUntilMs: allowNudge ? now + 5 * 60_000 : 0,
      flowChannel: dash.flowChannel ? {
        zone: dash.flowChannel.zone,
        label: dash.flowChannel.label,
        recommendedMin: !task.projectId && !task.activeSession && dash.focusPlan ? dash.focusPlan.durationMin : dash.flowChannel.recommendedMin,
      } : null,
      chronobiology: dash.chronobiology ? {
        currentSlotLabel: dash.chronobiology.currentSlotLabel,
        goldenSlotLabel: dash.chronobiology.goldenSlot ? dash.chronobiology.goldenSlot.label : '',
        ultradianAlert: !!dash.chronobiology.ultradianAlert,
        continuousFocusMin: dash.chronobiology.continuousFocusMin || 0,
      } : null,
      readiness: dash.readiness ? {
        score: dash.readiness.score,
        tier: dash.readiness.tier,
        label: dash.readiness.label,
      } : null,
      events,
      daily,
    };
  } catch (e) {
    if (typeof HEALTH !== 'undefined') HEALTH.recordError('mobile', e, '手机 Relay 同步');
    log('MOBILE-EXTRA-ERR', '', e && e.message ? e.message : String(e));
    return {};
  }
}

// 实时系统脉冲（SSE）：跨端事件（如浏览器契约践行、任务结算、试炼通关）毫秒级直推桌面 HUD
const SSE_CLIENTS = new Set();
const MAX_SSE_CLIENTS = 20;
setInterval(() => {
  if (!SSE_CLIENTS.size) return;
  for (const client of SSE_CLIENTS) {
    try { client.write(': keepalive\n\n'); } catch { SSE_CLIENTS.delete(client); }
  }
}, 25_000).unref();
function emitSystemPulse(kind, message, meta = {}) {
  const reminder = ['morning_awaken', 'deadline_warning', 'auto_rescue', 'ultradian_rest',
    'streak_guard', 'relapse_warning', 'offdesk_phone_trap', 'cognitive_overload',
    'desk_return', 'camera_care', 'evolution_nudge'].includes(kind) && !meta.userInitiated;
  let activeSession = null;
  let unavailable = false;
  if (GROWTH && typeof GROWTH.loadQuests === 'function') {
    if (reminder) {
      try {
        // loadQuests can initialize a missing file or repair invalid data.
        // Admission must never turn corruption into evidence of availability.
        const quests = readJson(path.join(DATA_DIR, 'quests.json'), { main: [] }, true);
        activeSession = quests.activeSession || null;
        unavailable = !Array.isArray(quests.main);
      } catch { unavailable = true; }
    } else activeSession = GROWTH.loadQuests().activeSession || null;
  }
  const result = PROACTIVE.gatePulse(kind, message, meta, {
    reminder, unavailable,
    disabled: kind === 'evolution_nudge' && (SYS.enabled === false || SYS.notify?.enabled === false),
    hasReceiver: SSE_CLIENTS.size > 0,
    attentionCoherence: typeof getAttentionCoherence === 'function' ? getAttentionCoherence() : null,
    vitalState: WATCH && typeof WATCH.status === 'function' ? WATCH.status().hostVitalState : null,
    activeSession,
    dispatch(gate) {
      if (!SSE_CLIENTS.size) return 'no_receiver';
      const payload = 'event: pulse\ndata: ' + JSON.stringify({
        pulseId: gate.pulseId || '', kind, message, meta,
        interruptibility: gate.interruptibility || null, ts: Date.now(),
      }) + '\n\n';
      let accepted = false;
      for (const client of SSE_CLIENTS) {
        if (client.destroyed || client.writableEnded || client.closed || client.writable === false) {
          SSE_CLIENTS.delete(client);
          continue;
        }
        // Node write(false) still accepted the event into its outgoing buffer.
        try { client.write(payload); accepted = true; } catch { SSE_CLIENTS.delete(client); }
      }
      return accepted;
    },
  });
  if (result.dispatchAccepted && result.countable) recordDailyEmission(STATE_DB, process.env);
  return result;
}

// 全自动无感托管循环（每 60 秒静默巡检）：
// 1) OS 实测有效学习满一轮自动结算 EXP 与预算（零手动点击）
// 2) 当日有效学习满 5 分钟自动触发今日限定奇遇
// 3) 晚间 21:30 后自动撰写并铭刻今日史官编年史
// 4) 超日 90 分钟神经固化提醒 + 晚间护签预警（严格频控）
let lastUltradianPulseAt = 0;
let lastStreakGuardDate = '';
let lastAutoEncounterDate = '';
let lastAutoChronicleDate = '';
let lastMorningPulseDate = '';
function runRollingBackup(today = todayStr()) {
  const backupRoot = path.join(DATA_DIR, 'backups');
  const targetDir = path.join(backupRoot, today);
  mkdirSync(targetDir, { recursive: true });
  const files = ['profile.json', 'quests.json', 'monthly.json'];
  let copied = 0;
  for (const f of files) {
    const src = path.join(DATA_DIR, f);
    if (existsSync(src)) {
      try { copyFileSync(src, path.join(targetDir, f)); copied++; } catch (err) { log('GUARD-WARN', '', (err && err.message) || String(err)); }
    }
  }
  try {
    const dirs = readdirSync(backupRoot).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort();
    while (dirs.length > 7) {
      const old = dirs.shift();
      const oldPath = path.join(backupRoot, old);
      for (const f of readdirSync(oldPath)) try { unlinkSync(path.join(oldPath, f)); } catch (err) { log('GUARD-WARN', '', (err && err.message) || String(err)); }
    }
  } catch (err) { log('GUARD-WARN', '', (err && err.message) || String(err)); }
  return { ok: true, targetDir, copied };
}

function currentStudyPage() {
  const page = readPage();
  return page?.fresh && page.ageSec >= 0 && page.tier === 'study' && page.url && page.title ? page : null;
}

function getAutopilotProgress(dash) {
  const enabled = !(dash && dash.profile && dash.profile.rules && dash.profile.rules.autopilot === false);
  const blockMin = (dash && dash.flowChannel && dash.flowChannel.recommendedMin) || 25;
  const validSec = (VALIDT.summary() || {}).validSec || 0;
  const q = GROWTH.loadQuests();
  const today = todayStr();
  const settledSec = q.autoSettledDate === today ? (Number(q.autoSettledValidSec) || 0) : 0;
  const deltaSec = Math.max(0, validSec - settledSec);
  const blockSec = blockMin * 60;
  const remainingMin = Math.max(1, Math.ceil((blockSec - (deltaSec % blockSec)) / 60));
  const progressPct = Math.min(99, Math.round(((deltaSec % blockSec) / blockSec) * 100));
  const context = decisionContext(Date.now(), { activeSession: dash.activeSession, attentionCoherence: dash.attentionCoherence });
  const reviewAllowed = enabled && !context.quiet && !context.paused && !context.focused &&
    PROACTIVE.getQuietStats().restDayDate !== today;
  return { enabled, blockMin, validSec, progressPct, remainingMin, reviewAllowed };
}
setInterval(() => {
  try {
    const watchSt = WATCH.status();
    const coh = getAttentionCoherence();
    const studyPage = currentStudyPage();
    const dash = GROWTH.getDashboard({ vitalState: watchSt.hostVitalState, quotaSummary: QUOTA2.summary(), attentionCoherence: coh, studyPage });
    const now = new Date();
    const nowMs = now.getTime();
    const today = todayStr(now);
    const autopilotOn = !(dash.profile && dash.profile.rules && dash.profile.rules.autopilot === false);
    const valid = VALIDT.summary();
    const validSec = valid.validSec;

    // 0) 晨间零点击觉醒播报（06:00-11:30 首次产生真实活动时静默问候一次，告知今日精力、黄金窗与首推动作）
    if (autopilotOn && validSec >= 60 && now.getHours() >= 6 && now.getHours() < 12 && lastMorningPulseDate !== today) {
      lastMorningPulseDate = today;
      const rd = dash.readiness ? `状态规则估算 ${dash.readiness.score}/100` : '';
      const gw = (dash.chronobiology && dash.chronobiology.goldenSlot) ? `黄金窗 ${dash.chronobiology.goldenSlot.label}` : '';
      const nba = dash.nextBestAction ? `首推「${dash.nextBestAction.title}」` : '';
      emitSystemPulse('morning_awaken', `☀ 晨间觉醒：${[rd, gw, nba].filter(Boolean).join(' · ')}`);
    }

    // 0.5) 服务端专注会话到期自动结算（即使用户关闭简洁页面或切换专业模式，也能可靠完成结算并解除无感托管阻塞）
    if (dash.activeSession && dash.activeSession.endAt) {
      const endMs = Date.parse(dash.activeSession.endAt);
      if (Number.isFinite(endMs) && nowMs >= endMs && !dash.activeSession.decisionTimerOnly) {
        settleValidStudy(true);
      }
      const latestValidSec = (VALIDT.summary() || {}).validSec || 0;
      const wLatest = (WATCH.status() || {}).latest;
      const sleepMeta = wLatest && wLatest.metricMeta && wLatest.metricMeta.sleep;
      const watchSleepHours = (sleepMeta && sleepMeta.quality === 'ok' && !sleepMeta.stale)
        ? Number(wLatest.metrics && wLatest.metrics.sleep && wLatest.metrics.sleep.hours)
        : NaN;
      const expRes = GROWTH.settleExpiredSession({
        nowMs: now.getTime(),
        currentValidSec: latestValidSec,
        watchSleepHours,
        remainMin: (QUOTA2.summary() || {}).remainMin,
      });
      if (expRes && expRes.ok && expRes.settled) {
        const afterQuests = GROWTH.loadQuests();
        const dueReviewCount = (afterQuests.artifacts || []).filter((a) => {
          const dueAt = a && (a.nextRecallAt || a.nextReviewAt);
          return Boolean(a && a.status === 'verified' && dueAt && Date.parse(dueAt) <= nowMs);
        }).length;
        const nextTask = deviceTask(afterQuests, PROJECTS.getActiveResumeContext(), autopilotOn ? studyPage : null, nowMs);
        const nextSuggestion = suggestPostSessionAction({
          continuousFocusMin: Number((dash.chronobiology && dash.chronobiology.continuousFocusMin) || 0),
          ultradianAlert: !!(dash.chronobiology && dash.chronobiology.ultradianAlert),
          vitalState: watchSt.hostVitalState || null,
          dueReviewCount,
          nextTaskTitle: nextTask.nextConcreteStep || nextTask.title || '',
        });
        finalizeSettledSession(expRes, {
          log, LEARNING_PATH,
          PROJECTS,
          EVAL_ENGINE,
          QUOTA2,
          MOBILE,
          quotaAudit,
          emitSystemPulse,
          nextSuggestion,
        });
      }
    }
    // 0.6) 4.2/5.0 延迟真实成长复核与高阶成果自动沉淀能力记忆
    if (EVOLUTION && typeof EVOLUTION.settleDelayedGrowthEvaluations === 'function') {
      EVOLUTION.settleDelayedGrowthEvaluations({ nowMs: now.getTime() });
    }
    if (COMPANION && typeof COMPANION.syncEvidenceToMemory === 'function') {
      COMPANION.syncEvidenceToMemory();
    }

    // 1) 无感深度学习自动结算（每满一轮推荐心流时长自动入账，自动叠加实时共鸣增益）
    if (autopilotOn && validSec > 0) {
      const ctxLabel = studyPage ? studyPage.title : '';
      const ctxUrl = studyPage ? studyPage.url : '';
      const blockMin = (dash.flowChannel && dash.flowChannel.recommendedMin) || 25;
      const synergyMult = (dash.activeBuffs && dash.activeBuffs.expMultiplier) || 1;
      const curRemainMin = (QUOTA2.summary() || {}).remainMin;
      const autoRes = GROWTH.settleAmbientBlock({ currentValidSec: validSec, blockMin, contextLabel: ctxLabel, contextUrl: ctxUrl, synergyMult, remainMin: curRemainMin });
      if (autoRes && autoRes.settled) {
        let creditedMin = 0;
        if (autoRes.rewardMin > 0) {
          creditedMin = QUOTA2.addEarned(autoRes.rewardMin, {
            eventId: autoRes.eventId,
            source: 'ambient_autopilot',
            meta: { blockIndex: autoRes.blockIndex, blockMin: autoRes.blockMin },
          });
          if (creditedMin > 0) quotaAudit('earn_quest', creditedMin, `无感托管自动结算第 ${autoRes.blockIndex} 轮`, { eventId: autoRes.eventId });
        }
        MOBILE.publishQuota().catch(error => HEALTH.recordError('mobile', error, '额度发布'));
        emitSystemPulse(
          'ambient_settle',
          `✦ 无感结算第 ${autoRes.blockIndex} 轮（实测 ${autoRes.blockMin} 分）：+${autoRes.rewardExp} EXP · +${creditedMin} 分预算 · +${autoRes.rewardCoins || 0} 成长币`,
          { priority: 'high', rewardExp: autoRes.rewardExp, rewardMin: creditedMin, rewardCoins: autoRes.rewardCoins || 0 }
        );
      }
    }

    // 1.2) Git 工程提交零点击自动感知（配置了 watchRepo 后，每次新 commit 自动入账 +40 EXP / +15 分预算）
    const watchRepo = String((dash.profile && dash.profile.sensors && dash.profile.sensors.watchRepo) || '').trim();
    const isSafeLocalRepo = watchRepo && !/^(\\\\|\/\/)/.test(watchRepo) && path.isAbsolute(watchRepo) && existsSync(watchRepo) && (() => { try { return statSync(watchRepo).isDirectory(); } catch { return false; } })();
    if (autopilotOn && isSafeLocalRepo) {
      const synergyMult = (dash.activeBuffs && dash.activeBuffs.expMultiplier) || 1;
      execFile('git', ['-C', watchRepo, 'log', '-1', '--format=%H%n%s'], { encoding: 'utf8', timeout: 2000, windowsHide: true }, (err, stdout) => {
        if (err || !stdout) return;
        const [hash, message] = String(stdout).trim().split(/\r?\n/);
        if (!hash) return;
        const gr = GROWTH.settleGitCommit({ hash, message: message || '代码提交', synergyMult, remainMin: (QUOTA2.summary() || {}).remainMin });
        if (gr && gr.settled) {
          if (gr.rewardMin > 0) {
            const got = QUOTA2.addEarned(gr.rewardMin, { eventId: gr.eventId, source: 'git_commit', meta: { hash } });
            if (got > 0) quotaAudit('earn_quest', got, `Git 提交自动结算：${message || hash.slice(0, 7)}`, { eventId: gr.eventId });
          }
          MOBILE.publishQuota().catch(error => HEALTH.recordError('mobile', error, '额度发布'));
          emitSystemPulse('git_commit', `✦ 检测到真实代码提交「${String(message || '').slice(0, 26)}」· +${gr.rewardExp} EXP / +${gr.rewardMin} 分 / +${gr.rewardCoins || 0} 币`, { priority: 'high' });
        }
      });
    }

    // 1.5) 日常支线零点击自动打卡（依据真实有效学习时长与手表实测睡眠/体征）
    if (autopilotOn) {
      // Packet capture or sync time never substitutes for a measurement.
      const watchTimeFor = key => {
        const meta = watchSt?.latest?.metricMeta?.[key];
        const stamp = watchSt?.latest?.metricTimes?.[key];
        return watchSt?.enabled === true && meta?.quality === 'ok' && meta.stale === false &&
          meta.fromFallback === false && typeof stamp === 'string' && stamp === meta.measuredAt &&
          Date.parse(stamp) <= nowMs ? stamp : null;
      };
      const latestSleep = watchSt?.latest?.metrics?.sleep;
      const measuredSleep = watchTimeFor('sleep');
      const watchSleepPayload = measuredSleep && latestSleep && Number.isFinite(Number(latestSleep.hours))
        ? {
            hours: Number(latestSleep.hours),
            score: Number(latestSleep.score) || 0,
            measuredAt: measuredSleep,
            stale: false,
          }
        : null;
      const autoD = GROWTH.autoCompleteDailies({
        currentValidSec: validSec,
        vitalState: watchSt.hostVitalState,
        watchSleep: watchSleepPayload,
        remainMin: Number((QUOTA2.summary() || {}).remainMin),
      });
      if (autoD && autoD.completed && autoD.completed.length) {
        for (const item of autoD.completed) {
          if (item.rewardMin > 0) {
            const got = QUOTA2.addEarned(item.rewardMin, { eventId: item.eventId, source: 'auto_daily', meta: { id: item.id } });
            if (got > 0) quotaAudit('earn_quest', got, `自动点亮日常：${item.title}`, { eventId: item.eventId });
          }
          emitSystemPulse('auto_daily', `✓ 自动点亮日常「${item.title}」：+${item.rewardExp} EXP`);
        }
        MOBILE.publishQuota().catch(error => HEALTH.recordError('mobile', error, '额度发布'));
      }
      // 1.6) 通用设备网格多源融合 + 主动智能时间/睡眠/离屏/手机防刷/文件自动裁决 + 事前预警 + 卡顿降阻
      const camFresh = CAMERA_STATE.enabled && (Date.now() - CAMERA_STATE.updatedAt < 30_000);
      const qNow = QUOTA2.summary() || {};
      const curMobSec = Number(qNow.usedMobileSec) || 0;
      const mobileRecentSec = (lastMobSecCheck >= 0 && curMobSec > lastMobSecCheck) ? (curMobSec - lastMobSecCheck) : 0;
      lastMobSecCheck = curMobSec;
      const pcIdleSecNow = (typeof lastIdleMs === 'number' && lastIdleMs > 0) ? Math.round(lastIdleMs / 1000) : 0;

      // 将内置传感器（PC / 手表 / 手机）统一注入通用设备网格，与未来外接设备完全同权参与融合
      SENSOR_BUS.ingest({
        deviceId: 'pc-os',
        deviceName: '本机桌面',
        deviceType: 'pc',
        capabilities: ['presence', 'activity'],
        ttlSec: 180,
        confidence: 0.85,
        signals: { present: pcIdleSecNow < 120, awaySec: pcIdleSecNow },
      });
      if (watchSt && watchSt.latest && watchSt.latest.metrics) {
        const wm = watchSt.latest.metrics;
        const sigs = {};
        if (watchSleepPayload) {
          sigs.sleepHours = wm.sleep.hours;
          sigs.sleepScore = wm.sleep.score;
          sigs.sleepWakeMs = Date.parse(measuredSleep);
        }
        if (wm.hr && watchTimeFor('hr')) sigs.hr = wm.hr;
        if (wm.stress != null && watchTimeFor('stress')) sigs.stress = wm.stress;
        if (Object.keys(sigs).length) {
          SENSOR_BUS.ingest({
            deviceId: 'watch-primary',
            deviceName: '智能手表',
            deviceType: 'watch',
            capabilities: ['sleep', 'vital'],
            ttlSec: 600,
            confidence: 0.92,
            signals: sigs,
          });
        }
      }
      if (mobileRecentSec > 0) {
        SENSOR_BUS.ingest({
          deviceId: 'phone-primary',
          deviceName: '智能手机',
          deviceType: 'phone',
          capabilities: ['activity'],
          ttlSec: 180,
          confidence: 0.9,
          signals: { entertainSec: mobileRecentSec },
        });
      }

      const fused = SENSOR_BUS.fuse();
      // 若未来接入了智能戒指/睡眠垫等外接睡眠设备且置信度高于手表，自动合成兼容 watchLatest 结构供裁决引擎使用
      let effectiveWatchLatest = watchSt.latest;
      if (fused.sleep && fused.sleep.source !== 'watch-primary') {
        const wakeIso = fused.sleep.wakeMs ? new Date(fused.sleep.wakeMs).toISOString() : new Date().toISOString();
        effectiveWatchLatest = {
          capturedAt: wakeIso,
          metrics: {
            ...(watchSt.latest && watchSt.latest.metrics ? watchSt.latest.metrics : {}),
            sleep: {
              hours: fused.sleep.hours,
              score: fused.sleep.score ?? 80,
              startTime: fused.sleep.bedMs ? new Date(fused.sleep.bedMs).toISOString() : undefined,
              endTime: wakeIso,
            },
            ...(fused.vitals && fused.vitals.stress != null ? { stress: fused.vitals.stress } : {}),
            ...(fused.vitals && fused.vitals.hr != null ? { hr: fused.vitals.hr } : {}),
          },
          metricMeta: {
            ...(watchSt.latest && watchSt.latest.metricMeta ? watchSt.latest.metricMeta : {}),
            sleep: { quality: 'ok', stale: false, measuredAt: wakeIso },
          },
        };
      }

      const adj = GROWTH.adjudicateTimedGoals({
        watchLatest: effectiveWatchLatest,
        pcIdleSec: pcIdleSecNow,
        cameraAwaySec: fused.presence.present === false ? fused.presence.awaySec : (camFresh ? (Number(CAMERA_STATE.awaySec) || 0) : 0),
        mobileRecentSec: Math.max(mobileRecentSec, fused.mobileEntertainSec || 0),
        remainMin: qNow.remainMin,
      });
      if (adj && ((adj.passed && adj.passed.length) || (adj.failed && adj.failed.length) || (adj.warnings && adj.warnings.length) || (adj.rescues && adj.rescues.length))) {
        for (const w of adj.warnings || []) {
          emitSystemPulse('deadline_warning', `⏳ ${w.message}`, { priority: 'high' });
        }
        for (const r of adj.rescues || []) {
          emitSystemPulse('auto_rescue', `🛟 自动降阻护航：「${r.title}」已静置 ${r.daysStalled} 天，已将起步门槛降至 10 分钟`, { priority: 'high' });
        }
        for (const item of adj.passed || []) {
          if (item.rewardMin > 0) {
            const eid = item.eventId || `auto_adj:${item.trialId || item.id}:${item.stepId || ''}`;
            const got = QUOTA2.addEarned(item.rewardMin, { eventId: eid, source: 'auto_adjudicate', meta: item });
            if (got > 0) quotaAudit('earn_quest', got, `自动裁决达标：${item.title}`, { eventId: eid });
          }
          emitSystemPulse('auto_adjudicate_pass', `✦ 系统自动裁决通过「${item.title}」：${item.reason}`, { priority: 'high' });
        }
        for (const item of adj.failed || []) {
          emitSystemPulse('auto_adjudicate_fail', `⏰ 「${item.title}」已自动判定超时失败：${item.reason}`, { priority: 'high' });
        }
        MOBILE.publishQuota().catch(error => HEALTH.recordError('mobile', error, '额度发布'));
      }

      // 1.7) 浏览器深度阅读自动萃取（同一学习页停留满 12 分钟自动沉淀入知识星图与 FSRS）+ 自动感知开干启动专注
      const pgNow = studyPage;
      if (pgNow) {
        if (STUDY_PAGE_TRACK.url !== pgNow.url) {
          STUDY_PAGE_TRACK.url = pgNow.url;
          STUDY_PAGE_TRACK.title = pgNow.title;
          STUDY_PAGE_TRACK.tags = Array.isArray(pgNow.tags) ? pgNow.tags : [];
          STUDY_PAGE_TRACK.firstSeenAt = nowMs;
          STUDY_PAGE_TRACK.captured = false;
        } else if (!STUDY_PAGE_TRACK.captured && nowMs - STUDY_PAGE_TRACK.firstSeenAt >= 12 * 60_000) {
          STUDY_PAGE_TRACK.captured = true;
          const cap = GROWTH.capturePassiveStudy({
            title: STUDY_PAGE_TRACK.title,
            url: STUDY_PAGE_TRACK.url,
            tags: STUDY_PAGE_TRACK.tags,
            dwellMin: Math.round((nowMs - STUDY_PAGE_TRACK.firstSeenAt) / 60_000),
          });
          if (cap && cap.ok && !cap.duplicate) {
            emitSystemPulse('passive_study', `📚 深度阅读自动萃取「${STUDY_PAGE_TRACK.title.slice(0, 24)}」入知识星图 · +${cap.rewardExp} EXP`);
          }
        }
      } else {
        STUDY_PAGE_TRACK.url = '';
      }
      const plan = dash.focusPlan;
      if (plan && !dash.activeSession && !activeMobileFocus(nowMs) && dash.nextBestAction.action !== 'breathing_reset' &&
          coh.switches30m === 0 && readyForAutoFocus(valid, nowMs) &&
          PROACTIVE.getQuietStats().restDayDate !== today &&
          (plan.basis !== 'only' || !PROJECTS.getActiveResumeContext()?.nextConcreteStep) &&
          VALIDT.studySecToday(INTERVAL + 5000) !== null) {
        const context = decisionContext(nowMs, { activeSession: null, reminder: true });
        if (!context.quiet && !context.paused && !context.focused) {
          const st = GROWTH.startSession(plan.questId, { validSec, durationMin: plan.durationMin, source: 'automatic' });
          if (st.ok) {
            MOBILE.publishQuota().catch(error => HEALTH.recordError('mobile', error, '自动专注同步'));
            emitSystemPulse('auto_focus', `已检测到 5 分钟有效学习，自动开始「${st.session.title}」${st.session.estMin} 分钟。`);
          } else if (st.error !== 'automatic_focus_blocked') throw new Error(st.error);
        }
      }
    }

    // 1.8) 主线零空窗自动续接：若今日主线为空，自动从阶段试炼或短板维度生成下一条主线
    if (autopilotOn && (!dash.quests || !dash.quests.main || dash.quests.main.length === 0)) {
      const rep = GROWTH.autoReplenishMainQuest({ flowChannel: dash.flowChannel });
      if (rep && rep.created && rep.item) {
        MOBILE.publishQuota().catch(error => HEALTH.recordError('mobile', error, '额度发布'));
        emitSystemPulse('auto_quest', `✦ 系统已为你自动续接主线：「${rep.item.title}」`);
      }
    }

    // 2) 自动每日奇遇：当日实测有效学习满 5 分钟后自动派发，无需手动抽卡
    if (autopilotOn && validSec >= 300 && lastAutoEncounterDate !== today) {
      lastAutoEncounterDate = today;
      const enc = GROWTH.rollEncounter({ vitalState: watchSt.hostVitalState });
      if (enc && enc.ok && !enc.alreadyTriggered && enc.event) {
        MOBILE.publishQuota().catch(error => HEALTH.recordError('mobile', error, '额度发布'));
        emitSystemPulse('auto_encounter', `✦ 今日限定奇遇已自动觉醒：「${enc.event.title}」`);
      }
    }

    // 3) 晚间 21:30 后自动史官封存今日编年史（免手动点击）
    if (autopilotOn && (now.getHours() > 21 || (now.getHours() === 21 && now.getMinutes() >= 30)) && lastAutoChronicleDate !== today) {
      const todayArts = (dash.recentArtifacts || []).filter((a) => a && a.status === 'verified' && String(a.ts || '').startsWith(today));
      const alreadyHas = (dash.chronicle || []).some((c) => c && c.kind === 'daily_synthesis' && c.date === today);
      if (todayArts.length > 0 && !alreadyHas) {
        lastAutoChronicleDate = today;
        const p = dash.profile || {};
        const detail = `${p.hostName || '宿主'}今日共沉淀 ${todayArts.length} 条真实成长成果（代表：「${todayArts[0].questTitle}」），系统在「${(dash.flowChannel && dash.flowChannel.label) || '稳健通道'}」下自动封存本日纪要，秩序度 ${(dash.telemetry && dash.telemetry.orderIndex) || '--'}/100。`;
        const ins = GROWTH.inscribeDailyChronicle({ title: `${today} 宿主修行纪要`, detail });
        if (ins && ins.ok) emitSystemPulse('auto_chronicle', `史官已自动封存「${today} 宿主修行纪要」`);
        // 同步自动归档 Obsidian 兼容 Markdown 知识年鉴至本地 vault 目录 + 7 天滚动备份核心数据 + 每日自我进化评估
        try {
          const vaultDir = path.join(DATA_DIR, 'vault');
          mkdirSync(vaultDir, { recursive: true });
          const alm = GROWTH.exportMarkdownAlmanac();
          writeFileSync(path.join(vaultDir, alm.filename), alm.markdown, 'utf8');
          runRollingBackup(today);
          const evo = GROWTH.evolveSystem({ force: false, vitalState: watchSt.hostVitalState, attentionCoherence: coh });
          if (evo && evo.evolved) {
            emitSystemPulse('system_evolve', `🧬 系统已完成自我进化（Gen ${evo.generation}）：${evo.entry.summary}`, { priority: 'high' });
          }
        } catch (err) { log('GUARD-WARN', '', (err && err.message) || String(err)); }
      }
    }

    // 4) 超日 90 分钟神经固化提醒 + 晚间护签预警
    if (dash.chronobiology && dash.chronobiology.ultradianAlert && nowMs - lastUltradianPulseAt >= 90 * 60_000) {
      lastUltradianPulseAt = nowMs;
      emitSystemPulse(
        'ultradian_rest',
        `⚡ 超日节律提醒：连续推进约 ${dash.chronobiology.continuousFocusMin} 分钟，建议离屏 10 分钟固化记忆`,
        { priority: 'high' }
      );
    }
    if (dash.forecast && dash.forecast.streakRisk && dash.forecast.streakRisk.level === 'high' && lastStreakGuardDate !== today) {
      lastStreakGuardDate = today;
      emitSystemPulse('streak_guard', `🛡️ ${dash.forecast.streakRisk.message}`, { priority: 'high' });
    }
    // 5) JITAI 心魔雷达主动预警（风险 >= 68% 时提前提醒，45 分钟冷却）
    if (dash.relapseRadar && dash.relapseRadar.level === 'critical' && nowMs - lastRelapsePulseAt >= 45 * 60_000) {
      lastRelapsePulseAt = nowMs;
      const cm = dash.relapseRadar.countermeasure;
      emitSystemPulse(
        'relapse_warning',
        `⚠ 心魔雷达预警（风险 ${dash.relapseRadar.hazardScore}%）：${(dash.relapseRadar.triggers || []).join(' · ')}。建议：${cm ? cm.label : '先深呼吸 60 秒'}`,
        { priority: 'high', hazardScore: dash.relapseRadar.hazardScore, countermeasure: cm || null }
      );
    }
    // 6) 跨端联合状态迁移推理（雷达 + 手机 + 手表 + 桌面心流）与 Sleep-Time Compute 空闲期记忆整合
    const mjSt = MIJIA && typeof MIJIA.status === 'function' ? MIJIA.status() : null;
    const radarReading = mjSt && mjSt.lastReading ? mjSt.lastReading : null;
    const radarPresent = radarReading && typeof radarReading.present === 'boolean' ? radarReading.present : null;
    const radarAwayMin = radarReading && radarReading.present === false && radarReading.updatedAt
      ? Math.max(0, (nowMs - Date.parse(radarReading.updatedAt)) / 60_000)
      : 0;
    const mStNow = MOBILE.status();
    const mobileEntSec = Number((mStNow && mStNow.lastEntertainDeltaSec) || 0);
    const watchStressHigh = !!(watchSt && watchSt.hostVitalState && watchSt.hostVitalState.level === 'high_stress');
    const qNow = GROWTH.loadQuests();
    const activeMainNow = (qNow.main || []).find((m) => m && m.status !== 'done') || (qNow.main || [])[0] || null;
    const compositeTriggers = PROACTIVE.evaluateCompositeTransitions({
      radarPresent,
      radarAwayMin,
      mobileEntertainDeltaSec: mobileEntSec,
      watchStressHigh,
      attentionCoherence: coh,
      activeMain: activeMainNow,
      artifacts: qNow.artifacts || [],
      nowMs,
    });
    for (const tr of compositeTriggers) {
      emitSystemPulse(tr.kind, tr.message, {
        priority: tr.priority || 'high',
        targetChannel: tr.targetChannel || 'desktop',
        resumeCard: tr.resumeCard || null,
        releasedDeferred: tr.releasedDeferred || null,
      });
    }
    const lastConsolMs = Date.parse(PROACTIVE.snapshot().lastConsolidationAt || 0) || 0;
    const idleSecNow = (typeof lastIdleMs === 'number' && lastIdleMs > 0) ? Math.round(lastIdleMs / 1000) : 0;
    if (PROACTIVE.isSleepWindow({ idleSec: idleSecNow, hour: now.getHours(), activeSession: qNow.activeSession }) && (nowMs - lastConsolMs >= 12 * 3600_000)) {
      const ledgerEvents = QUOTA2 && typeof QUOTA2.listEvents === 'function' ? QUOTA2.listEvents(400) : [];
      const lifeEvents = EVOLUTION && typeof EVOLUTION.getSnapshot === 'function' ? (EVOLUTION.getSnapshot().lifeContexts || []) : [];
      PROACTIVE.consolidateSemanticMemory({ artifacts: qNow.artifacts || [], ledgerEvents, lifeEvents, nowMs });
    }
    HEALTH.recordOk('autopilot', `有效学习 ${Math.round(validSec / 60)} 分 · 余量 ${(QUOTA2.summary() || {}).remainMin || 0} 分`, '成长无感巡检');
    HEALTH.recordOk('quota', `月度余量 ${(QUOTA2.summary() || {}).remainMin || 0} 分`, 'P0 账本守护');
    const wLast = watchSt && watchSt.lastSyncAt ? watchSt.lastSyncAt : '';
    if (watchSt && watchSt.lastError) {
      HEALTH.recordError('watch', watchSt.lastError, '智能手表体征');
    } else if (wLast) {
      const vitalCode = watchSt.hostVitalState && watchSt.hostVitalState.code;
      const vitalLabel = (watchSt.hostVitalState && watchSt.hostVitalState.label) || '已同步';
      if (vitalCode === 'unavailable') HEALTH.recordWarn('watch', vitalLabel, '智能手表体征');
      else HEALTH.recordOk('watch', vitalLabel, '智能手表体征');
    }
    const mSt = MOBILE.status();
    if (mSt && mSt.lastError) HEALTH.recordError('mobile', mSt.lastError, '手机 Relay 同步');
    else if (mSt && mSt.lastSyncAt) HEALTH.recordOk('mobile', `上次同步 ${mSt.lastSyncAt.slice(11, 19)}`, '手机 Relay 同步');
    if (EVOLUTION && typeof EVOLUTION.getSnapshot === 'function') {
      const evSnap = EVOLUTION.getSnapshot();
      HEALTH.recordOk('evolution', `已训练 ${evSnap.historyCount || 0} · 延迟复核 ${(evSnap.delayedEvaluations || []).length} · 技能 ${(evSnap.skills || []).length}`, '4.0 自主进化引擎');
    }
    if (AI_AUTOPILOT && typeof AI_AUTOPILOT.getCache === 'function') {
      const apCache = AI_AUTOPILOT.getCache();
      if (apCache && apCache.updatedAt) {
        HEALTH.recordOk('aiAutopilot', `简报${apCache.briefing ? '已生成' : '待生成'} · 破冰${apCache.icebreaker ? '就绪' : '待生成'}`, 'AI 无感托管');
      }
    }
    if (SENSOR_BUS && typeof SENSOR_BUS.listDevices === 'function') {
      const meshNow = SENSOR_BUS.listDevices();
      HEALTH.recordOk('sensorBus', `在线 ${meshNow.online || 0}/${meshNow.total || 0} 台设备`, '通用感知总线');
    }
  } catch (e) {
    HEALTH.recordError('autopilot', e, '成长无感巡检');
    log('AUTOPILOT-ERR', '', e && e.message ? e.message : String(e));
  }
}, 60_000).unref();
let lastRelapsePulseAt = 0;

// 本地隐私优先摄像头视觉遥测（纯内存 JSON，绝不保存或上传任何图像帧）
const CAMERA_STATE = {
  enabled: false,
  present: false,
  awaySec: 0,
  ambientLuma: 120,
  postureHint: 'normal', // normal | too_close | dark_room
  updatedAt: 0,
};
let lastCameraCarePulseAt = 0;
let lastMobSecCheck = -1;
const STUDY_PAGE_TRACK = { url: '', title: '', tags: [], firstSeenAt: 0, captured: false };
const HEALTH = createHealthMonitor();
HEALTH.register('quota', 'P0 账本守护');
HEALTH.register('mobile', '手机 Relay 同步');
HEALTH.register('watch', '智能手表体征');
HEALTH.register('mijia', '米家存在雷达');
HEALTH.register('obsidian', 'Obsidian 双向库');
HEALTH.register('aiAutopilot', 'AI 无感托管');
HEALTH.register('evolution', '4.0 自主进化引擎');
HEALTH.register('sensorBus', '通用感知总线');
HEALTH.register('autopilot', '成长无感巡检');

const SENSOR_BUS = createSensorBus({ dataDir: DATA_DIR });
const MIJIA = createMijiaRadarBridge({
  dataDir: DATA_DIR,
  sensorBus: SENSOR_BUS,
  secretStore: SECRET_STORE,
  log,
  onEvent: (kind, msg) => emitSystemPulse(kind, msg, { priority: 'high' }),
});
let lastMijiaSig = '';
async function pollMijiaAndBroadcast(forceEmit = false) {
  const r = await MIJIA.pollNow({ force: forceEmit }).catch((e) => {
    HEALTH.recordError('mijia', e, '米家存在雷达');
    return { ok: false, error: e.message || String(e) };
  });
  if (r && r.ok && r.reading) {
    HEALTH.recordOk('mijia', `${r.reading.present ? '在座' : '离座'}${r.reading.lux != null ? ` · ${r.reading.lux}lx` : ''}`, '米家存在雷达');
    const sig = `${r.reading.present}|${r.reading.lux}|${r.reading.awaySec}|${r.reading.battery}`;
    if (forceEmit || sig !== lastMijiaSig) {
      lastMijiaSig = sig;
      emitSystemPulse('sensor_update', '', { mijia: r.reading });
    }
  } else if (r && !r.skipped && r.error) {
    HEALTH.recordError('mijia', r.error, '米家存在雷达');
  }
  return r;
}
setInterval(() => {
  pollMijiaAndBroadcast(false).catch((e) => HEALTH.recordError('mijia', e, '米家存在雷达'));
}, 20_000).unref();
setTimeout(() => {
  pollMijiaAndBroadcast(true).catch((e) => HEALTH.recordError('mijia', e, '米家存在雷达'));
}, 2500).unref();

// Obsidian 原生双向知识库桥接（默认绑定 D:\work_S\Study\StudyGuard-CG，支持界面随时切换）
const OBSIDIAN = createObsidianBridge({
  dataDir: DATA_DIR,
  growth: GROWTH,
  defaultVaultPath: 'D:\\work_S\\Study\\StudyGuard-CG',
  log,
  onSync: ({ pulled, pushed, totalLinked }) => {
    HEALTH.recordOk('obsidian', `已关联 ${totalLinked || 0} 篇（拉 ${pulled} / 推 ${pushed}）`, 'Obsidian 双向库');
    const msg = pulled > 0
      ? `Obsidian 双向同步：吸收 ${pulled} 篇笔记${pushed > 0 ? `，推送 ${pushed} 篇成果` : ''}`
      : '';
    emitSystemPulse('obsidian_sync', msg, { pulled, pushed });
  },
});
OBSIDIAN.startWatcher();

// StudyGuard 4.0 自主进化核心引擎（LLM+TS 策略自学习 + 生活事件记忆 + 客观 Reward 自动结算）
function runAutoExperiment(trigger) {
  try {
    const readyAt = EVOLUTION.autoExperimentReadyAt();
    if (readyAt !== null && Date.now() < readyAt) return;
    const wSt = WATCH && typeof WATCH.status === 'function' ? WATCH.status() : {};
    const vitalState = (wSt.hostVitalState && (wSt.hostVitalState.code || wSt.hostVitalState.state)) || 'steady';
    const pick = EVOLUTION.selectAction({ vitalState, trigger, recordEpisode: true, requireBaseline: true });
    if (pick?.ok && pick.episodeId && !pick.isControl && pick.selected && pick.selected.id !== 'silent_observe') {
      let reason = 'dispatch_failed';
      try {
        const ice = AI_AUTOPILOT.getCache().icebreaker;
        const tip = pick.selected.id === 'icebreaker_2m' && ice && ice.microStep
          ? `${ice.nudge} ▶ ${ice.microStep}`
          : `${pick.selected.name}：${pick.selected.desc}`;
        const result = emitSystemPulse('evolution_nudge', `🧬 自主策略触发 [${pick.contextKey}] · ${tip}`, { priority: 'low', episodeId: pick.episodeId });
        reason = result.dispatchAccepted === true ? 'dispatch_accepted'
          : ['no_receiver', 'dispatch_failed'].includes(result.reason) ? result.reason : 'attention_veto';
      } finally {
        EVOLUTION.recordDelivery({ episodeId: pick.episodeId, delivered: reason === 'dispatch_accepted',
          reason, nowMs: Date.now() });
      }
    }
  } catch (err) { HEALTH.recordError('evolution', err, '自主进化实验'); }
}
let entertainmentSec = 0;
function observeBrowserEntertainment(page, app) {
  if (page?.fresh && page.ageSec >= 0 && page.visible && page.tier === 'entertain' && page.browser === norm(app)) {
    runAutoExperiment('browser');
  }
}
let lastDesktopSample = 0;
function todayGuidance(watch) {
  const today = todayStr();
  return dailyGuidance({ today, window: ARCHIVE.recentWindow(today), days: ARCHIVE.enabled() ? ARCHIVE.days() : {},
    mobile: MOBILE.status(), watch, pageAt: readPage()?.at, valid: VALIDT.summary(),
    due: GROWTH.getCapabilitySummary().dueCheckCount, lift: EVOLUTION.computeCausalLift().overall });
}
const EVOLUTION = createEvolutionEngine({
  dataDir: DATA_DIR,
  GROWTH,
  // Only exact baselines; endpoints may prove a threshold from closed buckets.
  // Pause is missing evidence. Faults must reach the scheduling boundary.
  getStudySecAt: (asOfMs, startedAtMs = asOfMs) => readPauseUntil(true) > Date.now()
    ? null : VALIDT.studySecAt(asOfMs, startedAtMs, INTERVAL + 5000),
  getStudyObservationAt: (asOfMs, startedAtMs) => readPauseUntil(true) > Date.now()
    ? null : VALIDT.studyObservationAt(asOfMs, startedAtMs, INTERVAL + 5000),
  emitSystemPulse,
});
const COMPANION = createCompanionEngine({
  dataDir: DATA_DIR,
  GROWTH,
  MEMORY_STORE,
  PROJECTS,
  STRENGTH_FRONTIER,
  PROACTIVE,
  EVOLUTION,
  aiCall: async (messages, { cloudConsent = false } = {}) => {
    const mcfg = resolveT2(modelCfgOf(PAGE, (cfg && cfg.brain) || {}));
    if (canRoute(cloudChat.status(), 'modules') || CLI_AGENTS.canRoute(CLI_AGENTS.status(), 'modules')) {
      const t0 = Date.now();
      try {
        const out = await AI_DISPATCH.dispatch(messages, {
          scope: 'modules',
          localCfg: mcfg,
          localOpts: { maxTokens: 600, temperature: 0.5, timeoutMs: Math.max(35000, Number(mcfg?.timeoutMs) || 35000), priority: 'interactive' },
          useChatText: true,
        });
        if (typeof EVAL_ENGINE !== 'undefined') {
          try {
            EVAL_ENGINE.recordInferenceLatency({ route: '/api/companion/chat', model: out.model, local: out.local, latencyMs: Date.now() - t0, ok: true });
          } catch (evalErr) {
            log('EVAL-WARN', '', (evalErr && evalErr.message) || String(evalErr));
          }
        }
        return { text: out.text, model: out.model, local: out.local };
      } catch (err) {
        if (typeof EVAL_ENGINE !== 'undefined') {
          try {
            EVAL_ENGINE.recordInferenceLatency({ route: '/api/companion/chat', model: cloudChat.status().model || mcfg?.model || '', local: false, latencyMs: Date.now() - t0, ok: false });
          } catch (evalErr) {
            log('EVAL-WARN', '', (evalErr && evalErr.message) || String(evalErr));
          }
        }
        throw err;
      }
    }
    if (!mcfg || !mcfg.baseUrl || !mcfg.model) return null;
    const isLocal = isLocalModelConfig(mcfg);
    if (!isLocal && !mcfg.apiKey && mcfg.protocol !== 'ollama') return null;
    if (!isLocal && !cloudConsent) {
      const err = new Error('当前配置为非本机模型端点，深度伙伴对话会发送长期记忆摘要与近期成果上下文至外部服务，请先明确授权（cloudConsent: true）或切换本地模型');
      err.code = 'CLOUD_CONSENT_REQUIRED';
      throw err;
    }
    const t0 = Date.now();
    try {
      const out = await chatText(mcfg, messages, { maxTokens: 600, temperature: 0.5, timeoutMs: Math.max(35000, Number(mcfg.timeoutMs) || 35000), priority: 'interactive' });
      if (typeof EVAL_ENGINE !== 'undefined') {
        try {
          EVAL_ENGINE.recordInferenceLatency({ route: '/api/companion/chat', model: (out && out.model) || mcfg.model, local: isLocal, latencyMs: Date.now() - t0, ok: true });
        } catch (evalErr) {
          log('EVAL-WARN', '', (evalErr && evalErr.message) || String(evalErr));
        }
      }
      return {
        text: out && typeof out.text === 'string' ? out.text : '',
        model: (out && out.model) || mcfg.model,
        local: isLocal,
      };
    } catch (err) {
      if (typeof EVAL_ENGINE !== 'undefined') {
        try {
          EVAL_ENGINE.recordInferenceLatency({ route: '/api/companion/chat', model: mcfg.model, local: isLocal, latencyMs: Date.now() - t0, ok: false });
        } catch (evalErr) {
          log('EVAL-WARN', '', (evalErr && evalErr.message) || String(evalErr));
        }
      }
      throw err;
    }
  },
});
const EVAL_ENGINE = createEvalEngine({
  dataDir: DATA_DIR,
  GROWTH,
  EVOLUTION,
  PROACTIVE,
});
async function embedMemoryText(text) {
  const mcfg = resolveT2(modelCfgOf(PAGE, (cfg && cfg.brain) || {}));
  if (!mcfg || !mcfg.local || !mcfg.baseUrl || !mcfg.model) return null;
  try {
    const res = await generateEmbedding(mcfg, text, { timeoutMs: 8000 });
    return res && res.ok && Array.isArray(res.vector) && res.vector.length ? res.vector : null;
  } catch (err) {
    log('EMBED-WARN', '', (err && err.message) || String(err));
    return null;
  }
}
setInterval(() => {
  try {
    const r = EVOLUTION.settlePendingEpisodes();
    if (r.settled > 0) HEALTH.recordOk('evolution', `训练 ${r.settled - r.neutral} 回合 · 未训练 ${r.neutral} 回合`, '4.0 自主进化引擎');
  } catch (e) {
    HEALTH.recordError('evolution', e, '4.0 自主进化引擎');
  }
}, 10 * 1000).unref();

const archiveModel = () => resolveT2(modelCfgOf(PAGE, (cfg && cfg.system && cfg.system.brain) || (cfg && cfg.brain) || {}));
function startArchive() {
  setTimeout(archiveTick, 3000).unref();
  setInterval(archiveTick, 15 * 60_000).unref();
}
async function archiveTick() {
  try {
    if (!ARCHIVE.enabled()) return ARCHIVE.refresh();
    const { validSec, restCount, resting } = VALIDT.summary();
    ARCHIVE.sample('pc', Date.now(), { validSec, restCount, resting });
    ARCHIVE.refresh();
    const period = ARCHIVE.pending(todayStr());
    if (period && GROWTH.getProfile().rules?.autopilot !== false && !ARCHIVE.busy()) {
      await ARCHIVE.analyze(period, archiveModel());
    }
    HEALTH.recordOk('archive', '已归档', '长期行为档案');
  } catch (error) {
    ARCHIVE.recordError(error);
    HEALTH.recordError('archive', error, '长期行为档案');
  }
}

const LOCAL_AI_RUNTIME = createLocalAiRuntime({ dataDir: DATA_DIR });

// StudyGuard 3.1 本地 AI 全自动无感托管引擎（串行防并发、后台自动补齐播报/跨界顿悟/破冰/盲区/草稿/奇遇/语义链/自主调参）
const AI_AUTOPILOT = createAiAutopilot({
  cloudChat,
  cliAgents: CLI_AGENTS,
  dataDir: DATA_DIR,
  getAiModelCfg: () => resolveT2(modelCfgOf(PAGE, (cfg && cfg.system && cfg.system.brain) || (cfg && cfg.brain) || {})),
  GROWTH,
  QUOTA2,
  WATCH,
  MIJIA,
  HEALTH,
  EVOLUTION,
  PROACTIVE,
  PROJECTS,
  VALIDT,
  currentStudyPage,
  stateDb: STATE_DB,
  emitSystemPulse,
  log,
});
setTimeout(() => { AI_AUTOPILOT.tick({ maxTasksPerTick: 2 }).catch(() => {}); }, 6000).unref();
setInterval(() => { AI_AUTOPILOT.tick({ maxTasksPerTick: 2 }).catch(() => {}); }, 2 * 60 * 1000).unref();
setTimeout(() => {
  OBSIDIAN.syncNow({ reason: 'boot' }).then((r) => {
    if (r && r.ok) HEALTH.recordOk('obsidian', `已关联 ${r.totalLinked || 0} 篇`, 'Obsidian 双向库');
    else if (r && r.error) HEALTH.recordError('obsidian', r.error, 'Obsidian 双向库');
  }).catch((e) => HEALTH.recordError('obsidian', e, 'Obsidian 双向库'));
}, 3500).unref();
setInterval(() => {
  OBSIDIAN.syncNow({ reason: 'periodic' }).then((r) => {
    if (r && r.ok) HEALTH.recordOk('obsidian', `已关联 ${r.totalLinked || 0} 篇`, 'Obsidian 双向库');
    else if (r && r.error) HEALTH.recordError('obsidian', r.error, 'Obsidian 双向库');
  }).catch((e) => HEALTH.recordError('obsidian', e, 'Obsidian 双向库'));
}, 60_000).unref();

// Sophie Leroy 注意力残留（Attention Residue）实时监测 + 高频分心域名自动铸造 If-Then 契约
const ATTENTION_LOG = [];
const DISTRACTION_HITS = [];
let lastAttentionTier = '';
let lastDistractionAt = 0;
function recordAttentionTier(tier, urlStr = '') {
  const t = String(tier || '').trim();
  if (t !== 'study' && t !== 'entertain') return;
  const now = Date.now();
  const cutoff = now - 30 * 60_000;
  if (t === 'entertain') {
    lastDistractionAt = now;
    let host = '';
    try { host = new URL(String(urlStr || '')).hostname.replace(/^www\./, '').toLowerCase(); } catch (err) { log('GUARD-WARN', '', (err && err.message) || String(err)); }
    if (host) {
      DISTRACTION_HITS.push({ at: now, host });
      while (DISTRACTION_HITS.length && DISTRACTION_HITS[0].at < cutoff) DISTRACTION_HITS.shift();
      const hostCount = DISTRACTION_HITS.filter((x) => x.host === host).length;
      if (hostCount >= 3) {
        const forged = GROWTH.autoForgeDistractionProtocol(host);
        if (forged && forged.forged && forged.protocol) {
          emitSystemPulse('auto_protocol', `✦ 检测到高频分心源 ${host}，已自动进化铸造定向契约`);
        }
      }
    }
  }
  if (lastAttentionTier && lastAttentionTier !== t) {
    ATTENTION_LOG.push({ at: now, from: lastAttentionTier, to: t });
    ARCHIVE.sample('switch', now, { from: lastAttentionTier, to: t });
    while (ATTENTION_LOG.length && ATTENTION_LOG[0].at < cutoff) ATTENTION_LOG.shift();
  }
  lastAttentionTier = t;
}
function getAttentionCoherence() {
  const now = Date.now();
  const cutoff = now - 30 * 60_000;
  while (ATTENTION_LOG.length && ATTENTION_LOG[0].at < cutoff) ATTENTION_LOG.shift();
  return attentionSnapshot(now, ATTENTION_LOG.length, (VALIDT.summary() || {}).validSec || 0);
}

function attentionSnapshot(now, switches30m, validSec) {
  const validTodayMin = Math.round(validSec / 60);
  const cleanMin = lastDistractionAt > 0 ? Math.round((now - lastDistractionAt) / 60_000) : validTodayMin;
  const score = Math.max(20, Math.min(100, 100 - switches30m * 16));
  if (switches30m >= 4) {
    return {
      status: 'fragmented',
      score,
      switches30m,
      cleanMin,
      label: '注意力残留偏高',
      advice: `近 30 分钟发生 ${switches30m} 次学习/娱乐切换，建议闭目 2 分钟或开启 40Hz 伽马声场清除残留。`,
    };
  }
  if (cleanMin >= 20 && switches30m === 0) {
    return {
      status: 'deep',
      score: 100,
      switches30m: 0,
      cleanMin,
      label: '深度心流护盾',
      advice: `已保持 ${cleanMin} 分钟零娱乐切屏，注意力高度凝聚。`,
    };
  }
  return {
    status: 'steady',
    score,
    switches30m,
    cleanMin,
    label: '注意力平稳',
    advice: switches30m > 0 ? `近 30 分钟切换 ${switches30m} 次，尽量减少任务间跳转。` : '当前专注上下文干净，无明显注意力残留。',
  };
}

const MOBILE = createMobileSync({
  dataDir: DATA_DIR,
  getConfig: () => cfg,
  quota: QUOTA2,
  secretStore: SECRET_STORE,
  getExtraQuota: buildExtraQuotaPayload,
  onRemoteCommand: (cmd) => {
    if (!cmd || !cmd.action) return { ok: false, error: 'invalid_command' };
    if (cmd.action === 'hit_protocol') {
      const q = GROWTH.loadQuests();
      const today = todayStr();
      const target = (q.protocols || []).find((pr) => pr && pr.lastHitDate !== today) || (q.protocols || [])[0];
      if (!target) return { ok: false, error: 'protocol_not_found' };
      const r = GROWTH.triggerProtocol(target.id);
      if (!r || !r.ok) return { ok: false, error: (r && r.error) || 'protocol_not_applied' };
      if (r.rewardExp > 0) emitSystemPulse('remote_protocol', `手机远控践行契约：+${r.rewardExp} EXP`, { priority: 'high' });
      return { ok: true, message: '已执行契约指令' };
    }
    if (cmd.action === 'pause_30') {
      QUOTA2.startPause({ durationMin: 30, scope: 'consume', reason: 'remote_pause' });
      emitSystemPulse('remote_pause', '手机远控已暂停计费 30 分钟');
      return { ok: true, message: '已暂停计费 30 分钟' };
    }
    if (cmd.action === 'roll_encounter') {
      const r = GROWTH.rollEncounter({ vitalState: WATCH.status().hostVitalState });
      if (!r || !r.ok || !r.event) return { ok: false, error: (r && r.error) || 'encounter_not_created' };
      emitSystemPulse('remote_encounter', `手机远控触发奇遇：「${r.event.title}」`);
      return { ok: true, message: `已触发奇遇：${r.event.title}` };
    }
    if (cmd.action === 'create_quest' && cmd.payload && cmd.payload.title) {
      const item = GROWTH.createQuest({ kind: 'main', title: String(cmd.payload.title).trim(), attrId: 'auto' });
      emitSystemPulse('remote_quest', `手机远控立项主线：「${item.title}」`);
      return { ok: true, message: `已创建主线：${item.title}` };
    }
    return { ok: false, error: 'unsupported_command' };
  },
  audit: quotaAudit,
  log: (...a) => log(...a),
});

const readPauseUntil = (strict = false) => {
  const u = readJson(UNLOCK_PATH, {}, strict);
  const until = u.until ? new Date(u.until).getTime() : 0;
  if (strict && u.until != null && (typeof u.until !== 'string' || !u.until || !Number.isFinite(until))) {
    throw new Error('invalid pause timestamp');
  }
  return until;
};
const readFocusUntil = () => {
  const u = readJson(FOCUS_PATH, {});
  return u.until ? new Date(u.until).getTime() : 0;
};

// ---------- 页面分类：浏览器前台时按页面类型决定计费倍率 ----------

// 同时开 Chrome 和 Edge 时各记一份，避免最后上报的那个把另一个的判定覆盖掉
function readPageDb() {
  const p = readJson(PAGE_STATE_PATH, null);
  if (!p) return { byApp: {} };
  if (!p.byApp) return { byApp: { default: p } };
  return p;
}

function withFreshness(rec) {
  if (!rec || !rec.at) return null;
  const ageMs = Date.now() - new Date(rec.at).getTime();
  return { ...rec, ageSec: Math.round(ageMs / 1000), fresh: ageMs >= 0 && ageMs < (Number(PAGE.staleSec) || 150) * 1000 };
}

function readCurrentPages() {
  const { byApp } = readPageDb();
  return { enabled: PAGE.enabled !== false, byApp: Object.fromEntries(
    Object.entries(byApp).map(([app, rec]) => [app, withFreshness(rec)])) };
}

// 传进程名：只看这个浏览器自己的记录。不传：返回最近的一条
function readPage(appName) {
  const db = readPageDb();
  if (appName) {
    const k = norm(appName);
    if (db.byApp[k]) return withFreshness(db.byApp[k]);
    if (db.byApp.default) return withFreshness(db.byApp.default);
    return null;
  }
  let best = null;
  for (const rec of Object.values(db.byApp)) {
    if (!rec || !rec.at) continue;
    if (!best || new Date(rec.at) > new Date(best.at)) best = rec;
  }
  return withFreshness(best);
}

// 单个进程的「应用档位」：命中 charge.rules 就用规则倍率，否则用默认档（日常 1 倍）
function appMultiplierOf(proc) {
  const dft = Number(CHARGE.default);
  const dftMult = dft > 0 ? dft : 1;
  if (CHARGE.enabled === false) return dftMult;
  const n = norm(proc.name);
  if (!n) return dftMult;
  for (const r of CHARGE.rules || []) {
    const mult = Number(r.mult);
    if (!(mult > 0)) continue;
    for (const m of [...(r.match || []), ...(r.aliases || [])]) {
      const k = norm(m);
      if (k && (n === k || (r.exact === false && n.includes(k)))) return mult;
    }
  }
  return dftMult;
}

// 这个进程是不是「双倍档的游戏」：界面和播报要单独统计，和浏览器娱乐页分开算
function isChargeGame(proc) {
  if (isBrowserProc(proc.name, PAGE)) return false; // 浏览器里的网页游戏算页面娱乐
  return appMultiplierOf(proc) >= 2;
}

// 单个进程这一刻的计费倍率：
// 非浏览器 → 看应用分档（日常 1 / 游戏 2）；
// 浏览器 → 看当前页面（学习 0 / 中性 1 / 娱乐 2），扩展没上报就退回应用档位。
function weightOf(proc) {
  const app = appMultiplierOf(proc);
  if (PAGE.enabled === false) return app;
  if (!isBrowserProc(proc.name, PAGE)) return app;
  const pg = readPage(proc.name);
  if (!pg || !pg.fresh) return app; // 扩展没上报或已超时，按应用档位计
  const w = PAGE.weights || {};
  const v = w[pg.tier];
  return v == null ? app : Number(v);
}

// 同时开着多个窗口时取最大倍率而不是相加，额度算的是「时间」不是「窗口数」
function pageMultiplierOf(counting) {
  let m = 0;
  for (const r of counting) m = Math.max(m, weightOf(r));
  return m;
}

let lastPageKey = '';

async function handlePage(body) {
  if (PAGE.enabled === false) {
    return { ok: true, tier: 'neutral', layer: 'OFF', reasons: ['页面分类已关闭'] };
  }
  let r;
  try {
    r = await classifyPage(body, PAGE);
  } catch (e) {
    r = { tier: 'neutral', score: 0, layer: 'ERR', reasons: ['判定出错：' + String(e.message || e)], host: '' };
  }
  const rec = {
    url: String(body.url || ''),
    title: String(body.title || '').slice(0, 200),
    host: r.host || '',
    tier: r.tier,
    score: r.score,
    layer: r.layer,
    reasons: (r.reasons || []).slice(0, 6),
    ms: r.ms,
    cached: !!r.cached,
    visible: body.visible !== false,
    browser: norm(body.browser || 'default'),
    at: new Date().toISOString(),
  };
  const db = readPageDb();
  db.byApp[rec.browser] = rec;
  writeFileSync(PAGE_STATE_PATH, JSON.stringify(db, null, 2));

  const key = rec.host + '|' + rec.tier;
  if (key !== lastPageKey) {
    lastPageKey = key;
    log('PAGE', rec.host, `${rec.tier}（${rec.layer}）${rec.title.slice(0, 40)}`);
  }
  return { ...rec, ok: true };
}

function handleVote(body) {
  const r = setPageOverride({ url: body.url, host: body.host, tier: body.tier || null });
  log('PAGE-VOTE', String(body.host || body.url || ''), String(body.tier || '取消标记'));
  return r;
}

// ---------- 模型配置（apiKey 只在内存与配置里，不下发给浏览器以外的任何地方） ----------

function maskKey(k) {
  const s = String(k || '');
  if (!s) return '';
  if (s.startsWith('${')) return s; // 环境变量引用，原样显示
  if (s.length <= 10) return '••••';
  return s.slice(0, 4) + '••••' + s.slice(-4);
}

function pageModelInfo() {
  const t2 = PAGE.t2 || {};
  const r = resolveT2(PAGE);
  return {
    ok: true,
    t2: {
      enabled: t2.enabled !== false,
      provider: r.provider,
      protocol: r.protocol,
      baseUrl: t2.baseUrl || '',
      model: t2.model || '',
      apiKeyMasked: maskKey(t2.apiKey),
      hasKey: r.hasKey,
      keyEnv: (PROVIDERS[r.provider] || {}).keyEnv || '',
      timeoutMs: r.timeoutMs,
      maxTextChars: r.maxTextChars,
      temperature: r.temperature,
    },
    resolved: {
      label: r.label, baseUrl: r.baseUrl, bases: r.bases, model: r.model, local: r.local,
    },
    providers: Object.entries(PROVIDERS).filter(([, p]) => !p.local).map(([key, p]) => ({
      key, label: p.label, protocol: p.protocol, local: false, viaAgent: !!p.viaAgent,
      baseUrl: p.baseUrl, models: p.models || [], keyEnv: p.keyEnv || '', note: p.note || '',
    })),
  };
}

function setPageModel(body = {}) {
  const raw = readJson(CFG_PATH, {});
  raw.page = raw.page || {};
  const t2 = Object.assign({}, raw.page.t2 || {});
  const previousProvider = t2.provider;

  for (const k of ['enabled', 'provider', 'protocol', 'baseUrl', 'model', 'timeoutMs', 'maxTextChars', 'temperature', 'keepAlive']) {
    if (body[k] !== undefined) t2[k] = body[k];
  }
  if (body.provider && body.provider !== previousProvider && body.protocol === undefined) t2.protocol = '';
  // key 留空表示「不修改」，要清空得显式传 clearKey
  if (body.clearKey) t2.apiKey = '';
  else if (typeof body.apiKey === 'string' && body.apiKey.trim()) t2.apiKey = body.apiKey.trim();

  if (resolveT2({ t2 }).local) return { ok: false, msg: '本地模型已禁用，请选择接入的 Agent 或云端模型' };

  raw.page.t2 = t2;
  try {
    writeFileAtomic(CFG_PATH, JSON.stringify(raw, null, 2), 'utf8');
  } catch (e) {
    return { ok: false, msg: '写配置失败：' + String(e.message || e) };
  }
  cfg = raw;
  try { cfgStamp = statSync(CFG_PATH).mtimeMs; } catch (err) { log('GUARD-WARN', '', (err && err.message) || String(err)); }
  PAGE = Object.assign({}, DEFAULT_PAGE_CFG, raw.page);
  CHARGE = mergeCharge(raw.charge);
  log('PAGE-MODEL', String(t2.provider || ''), `${t2.model || '(预设默认)'}`);
  // 换了模型就重新预热，免得第一次判定吃冷启动
  if (PAGE.enabled !== false) warmupT2(PAGE).catch(() => {});
  return { ok: true, msg: '已保存，下一次灰区页面就用新模型' };
}

async function testPageModel(body = {}) {
  const patch = Object.assign({}, body.t2 || body || {});
  const savedBase = String((PAGE.t2 || {}).baseUrl || '').replace(/\/+$/, '');
  const reqBase = String(patch.baseUrl || '').replace(/\/+$/, '');
  const baseChanged = !!(reqBase && savedBase && reqBase !== savedBase);
  if (!patch.apiKey) {
    if (baseChanged) {
      patch.apiKey = '';
    } else {
      delete patch.apiKey; // 仅在未更换 baseUrl 时沿用已存密钥，防止外泄
    }
  }
  if (patch.provider && patch.provider !== (PAGE.t2 || {}).provider && patch.protocol === undefined) patch.protocol = '';
  const merged = Object.assign({}, PAGE, { t2: Object.assign({}, PAGE.t2 || {}, patch) });
  return await testModel(merged);
}

// ---------- v2 历史学习账本与任务进度（已拆出至 legacy-tasks.mjs） ----------
const LEGACY_TASKS = createLegacyTaskStore({
  studyPath: STUDY_PATH,
  tasksPath: TASKS_PATH,
  readJson,
  readState,
  todayStr,
  getValidTime: () => VALIDT,
  allocateDailyProgress,
  judgeTask2,
});
const { readStudy, writeStudy, readTasks, writeTasks, studyEvidence, taskCtx, applyTaskProgress } = LEGACY_TASKS;

// 每轮重新算一遍进度；autoDone 打开时把达标的直接勾上并走原有奖励通道
function refreshTaskProgress(opts = {}) {
  const t = readTasks();
  if (t.date !== todayStr() || !t.items.length) {
    return { ok: true, has: false, date: todayStr(), total: 0, done: 0, items: [], ...studyEvidence() };
  }
  const ev = taskCtx();
  let autoFinished = applyTaskProgress(t.items, ev, TASK.autoDone === true);

  // 深夜兜底：学过的不能白学。22 点后还挂着「已达标但没结案」的，规则替它结案
  if (new Date().getHours() >= 22) {
    for (const it of t.items) {
      if (it.done || !it.met) continue;
      if (autoFinished.includes(it)) continue;
      autoFinished.push(it);
    }
  }

  if (autoFinished.length && opts.settle !== false) {
    log('TASK-AUTO', '', `达标自动结案 ${autoFinished.length} 条：${autoFinished.map((x) => x.key || x.text).join(',')}`);
    // 先把 done 打上（只在这次真正结算的调用里），再交给 syncTasks 落盘结算。
    // syncTasks 会拿盘上的旧 done 数算增量，所以绝对不能在这之前 writeTasks。
    const stamp = new Date().toISOString();
    for (const it of autoFinished) {
      it.done = true;
      it.by = 'auto';
      it.doneAt = stamp;
      it.prog = 1;
    }
    syncTasks({ items: t.items }, { trust: true });
    try {
      const s = sysLoad();
      for (const it of autoFinished) {
        pushMsg(s, {
          kind: 'task', tone: 'good', dedupe: '',
          title: `已判定完成 · ${it.text.slice(0, 26)}`,
          body: it.judgeWhy || '条件达成，这条已经结案。',
        });
      }
      sysSave(s);
    } catch (err) { log('GUARD-WARN', '', (err && err.message) || String(err)); }
  } else {
    t.total = t.items.length;
    t.done = t.items.filter((x) => x.done).length;
    writeTasks(t);
  }

  const now = readTasks();
  return {
    ok: true, has: true, date: now.date, total: now.total, done: now.done,
    items: now.items, autoFinished, ...ev,
  };
}

// agent / 页面「制定并发布」任务
function setTaskPlan(body = {}) {
  const mode = body.mode === 'append' ? 'append' : 'replace';
  const raw = Array.isArray(body.items) ? body.items.slice(0, 20) : [];
  const today = todayStr();
  const cur = readTasks();
  const baseline = studyEvidence();
  const base = mode === 'append' && cur.date === today ? cur.items.slice() : [];

  let added = 0;
  for (const r of raw) {
    const it = normTaskItem(r);
    if (!it) continue;
    if (it.src === 'agent' || !it.src) it.src = 'agent';
    it.baselineMin = baseline.totalMin;
    it.baselineValidMin = baseline.realMin;
    it.dailyRole = '';
    if (base.some((x) => x.text === it.text)) continue;   // 同一条不重复派
    base.push(it);
    added += 1;
  }
  // 总时长兜底：一份清单压到 4 小时以上就不是计划，是许愿
  let budget = 0;
  const capped = [];
  for (const it of base.slice(0, 20)) {
    const est = it.est || 0;
    if (budget + est > 240 && capped.length) continue;
    budget += est;
    capped.push(it);
  }
  const items = capped;
  const t = {
    date: today,
    total: items.length,
    done: items.filter((x) => x.done).length,
    syncedAt: cur.syncedAt,
    items,
    pushedAt: new Date().toISOString(),
    pushedBy: String(body.by || 'agent').slice(0, 20),
    note: String(body.note || '').slice(0, 160),
  };
  writeTasks(t);
  log('TASK-PLAN', t.pushedBy, `${mode} ${added} 条｜今日共 ${items.length} 条${t.note ? '｜' + t.note : ''}`);

  // 发布时吭一声，不然任务悄悄出现很奇怪
  if (added > 0 && SYS.enabled !== false) {
    try {
      const s = sysLoad();
      pushMsg(s, {
        kind: 'task', tone: 'info', dedupe: '',
        title: `新任务 ${added} 条`,
        body: t.note || items.slice(-added).map((x) => x.text).join('；').slice(0, 90),
      });
      sysSave(s);
    } catch (err) { log('GUARD-WARN', '', (err && err.message) || String(err)); }
  }
  return { ok: true, mode, added, ...refreshTaskProgress({ settle: false }) };
}

let taskDispatchActive = false;

function taskDispatchInfo() {
  const d = TASK.autoDispatch || TASK_DEFAULT.autoDispatch;
  return {
    enabled: d.enabled !== false,
    active: taskDispatchActive,
    time: /^(?:[01]\d|2[0-2]):[0-5]\d$/.test(d.time) ? d.time : '10:00',
    last: readJson(TASK_DISPATCH_PATH, {}),
    plan: readJson(TASK_PLAN_PATH, {}),
  };
}

function setTaskDispatch(body = {}) {
  const d = { ...taskDispatchInfo(), ...body };
  if (body.enabled !== undefined && typeof body.enabled !== 'boolean') return { ok: false, msg: 'enabled 必须是布尔值' };
  if (body.time !== undefined && !/^(?:[01]\d|2[0-2]):[0-5]\d$/.test(String(body.time))) {
    return { ok: false, msg: '派发时间须为 HH:MM，且早于 23:00（23:00 后生成次日任务）' };
  }
  const next = {
    enabled: body.enabled === undefined ? d.enabled : !!body.enabled,
    time: body.time === undefined ? d.time : String(body.time),
  };
  cfg.task = { ...(cfg.task || {}), autoDispatch: next };
  writeFileAtomic(CFG_PATH, JSON.stringify(cfg, null, 2), 'utf8');
  try { cfgStamp = statSync(CFG_PATH).mtimeMs; } catch (err) { log('GUARD-WARN', '', (err && err.message) || String(err)); }
  TASK = mergeTask(cfg.task);
  return { ok: true, ...taskDispatchInfo() };
}

function dateOffset(date, offset) {
  const [year, month, day] = String(date).split('-').map(Number);
  const d = new Date(year, month - 1, day);
  d.setDate(d.getDate() + offset);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

const DAILY_FIXED_ROLE = 'fixed30';
const DAILY_RANDOM_ROLE = 'random';
const DAILY_FIXED_KEY = 'daily-fixed-30';
const DAILY_RANDOM_KEY = 'daily-random';
const DAILY_PLAN_VERSION = 2;
const DAILY_RANDOM_MAX_MIN = 30;
const DAILY_RANDOM_CUTOFF_HOUR = 23;

function normalizedTaskText(text) {
  return String(text || '').normalize('NFKC').replace(/[\s\p{P}\p{S}]+/gu, '').toLowerCase();
}

function previousDailyRandomText(targetDate) {
  const previousDate = dateOffset(targetDate, -1);
  const tasks = readTasks();
  if (tasks.date === previousDate) {
    const yesterday = tasks.items.find((x) => x.dailyRole === DAILY_RANDOM_ROLE)
      || tasks.items.filter((x) => x.src === 'agent').slice(-1)[0];
    if (yesterday) return String(yesterday.text || '').slice(0, 120);
  }
  const plan = readJson(TASK_PLAN_PATH, {});
  if (plan.date === previousDate && plan.randomText) return String(plan.randomText).slice(0, 120);
  return '';
}

function newDailyPlanState(targetDate) {
  return {
    version: DAILY_PLAN_VERSION,
    date: targetDate,
    status: 'waiting_agent',
    fixedPublished: false,
    fixedPublishedAt: '',
    randomStatus: 'not_queued',
    randomJobId: '',
    randomItem: null,
    randomText: '',
    randomPublishedAt: '',
    previousRandomText: previousDailyRandomText(targetDate),
    note: '',
  };
}

function readDailyPlan(targetDate) {
  const current = readJson(TASK_PLAN_PATH, {});
  if (current.version === DAILY_PLAN_VERSION && current.date === targetDate) return current;
  return newDailyPlanState(targetDate);
}

function writeDailyPlan(plan) {
  writeFileSync(TASK_PLAN_PATH, JSON.stringify(plan, null, 2));
}

function createDailyRandomTaskJob(targetDate, previousRandomText) {
  const today = todayStr();
  const study = readStudy();
  const evidence = studyEvidence();
  const currentPlan = readTasks();
  const currentItems = currentPlan.date === today ? currentPlan.items : [];
  const sessions = study.date === today
    ? study.sessions.slice(-8).map((x) => ({ minutes: x.minutes, note: x.note || '' }))
    : [];
  const history = (study.history || []).slice(-5).map((x) => ({
    date: x.date,
    minutes: x.minutes,
    studied: x.studied ?? (Number(x.minutes) > 0),
  }));
  const tasks = currentItems.slice(-8).map((x) => ({
    text: x.text,
    done: !!x.done,
    missed: !!x.missed,
    rejected: !!x.rejected,
    met: !!x.met,
  }));
  const previous = String(previousRandomText || '').slice(0, 120);
  const prompt = `你是 StudyGuard 的个性化随机学习任务 Agent。为 ${targetDate} 生成恰好 1 条短小、可执行的随机学习任务。根据近期手工记录备注、学习历史、自动有效分钟和任务完成情况选择合适内容；手工备注只作为学习主题参考，不代表已验证掌握。没有具体主题时使用通用学习练习，不要编造教材或用户进度，不要要求手机/手表数据、截图、外部提交或无法由自动有效分钟判定的证据。任务必须通过自动有效学习分钟完成，估时为 5 到 ${DAILY_RANDOM_MAX_MIN} 分钟。不要重复前一天的随机任务或同一活动。只返回 JSON：{"items":[{"text":"任务内容","est":15,"why":"简短理由"}],"note":"简短说明"}。\n前一天随机任务（不得重复）：${JSON.stringify(previous || '无记录')}\n今日自动有效学习：${Math.round(taskCtx().validMin)} 分钟；学习连击：${study.streak} 天。\n近期学习记录：${JSON.stringify(sessions)}\n近几日汇总：${JSON.stringify(history)}\n今日任务状态：${JSON.stringify(tasks)}`;
  return {
    key: `daily-random:${targetDate}`,
    prompt,
    meta: {
      mode: 'random',
      targetDate,
      budget: DAILY_RANDOM_MAX_MIN,
      evidenceMin: Math.round(evidence.totalMin),
      previousRandomText: previous,
    },
  };
}

function dailyTaskForRole(items, role) {
  return items.find((x) => x.dailyRole === role);
}

function hasLegacyTaskPlan(tasks, targetDate) {
  return tasks.date === targetDate && tasks.items.length > 0
    && !tasks.items.some((x) => x.dailyRole === DAILY_FIXED_ROLE || x.dailyRole === DAILY_RANDOM_ROLE);
}

function makeDailyFixedTask(date) {
  return {
    id: `fixed30-${date}`,
    key: DAILY_FIXED_KEY,
    dailyRole: DAILY_FIXED_ROLE,
    text: '学习30分钟',
    est: 30,
    src: 'daily',
    kind: 'progress',
    need: { validMin: 30 },
    reward: { kind: 'item' },
    why: '每日固定学习任务',
  };
}

function ensureDailyFixedTask(targetDate) {
  if (targetDate !== todayStr()) return { ok: false, msg: '只能生成当天固定任务' };
  const current = readTasks();
  if (current.date === targetDate && dailyTaskForRole(current.items, DAILY_FIXED_ROLE)) {
    return { ok: true, added: false, fixedPublished: true };
  }
  if (hasLegacyTaskPlan(current, targetDate)) {
    return { ok: true, added: false, legacy: true, fixedPublished: false };
  }

  const existing = current.date === targetDate ? current.items : [];
  const items = [makeDailyFixedTask(targetDate), ...existing.filter((x) => x.dailyRole !== DAILY_FIXED_ROLE)];
  const result = setTaskPlan({
    items, mode: 'replace', by: 'StudyGuard', note: '每日固定学习任务',
  });
  refreshTaskProgress();
  return { ok: true, added: result.added > 0, fixedPublished: true };
}

function appendDailyRandomTask(targetDate, rawItem) {
  if (targetDate !== todayStr()) return { ok: false, msg: '随机任务只能追加到当天计划' };
  const current = readTasks();
  if (current.date !== targetDate) return { ok: false, msg: '当天固定任务尚未发布' };
  if (dailyTaskForRole(current.items, DAILY_RANDOM_ROLE)) return { ok: true, added: false };
  const fixed = dailyTaskForRole(current.items, DAILY_FIXED_ROLE);
  if (!fixed) return { ok: false, msg: '当天固定任务不存在' };

  const item = {
    id: `random-${targetDate}`,
    key: `${DAILY_RANDOM_KEY}:${targetDate}`,
    dailyRole: DAILY_RANDOM_ROLE,
    text: rawItem.text,
    est: rawItem.est,
    src: 'agent',
    kind: 'progress',
    need: { validMin: rawItem.est },
    reward: { kind: 'item' },
    why: rawItem.why,
    baselineValidMin: Math.max(0, Number(taskCtx().validMin) || 0),
  };
  const result = setTaskPlan({ items: [item], mode: 'append', by: 'Agent', note: 'Agent 个性化随机任务' });
  if (result.added > 0) refreshTaskProgress();
  return { ok: true, added: result.added > 0 };
}

function finishPendingDailyRandomJob(targetDate, exceptJobId = '') {
  const jobs = readJobs();
  let changed = false;
  for (const job of jobs.items) {
    if (!job || job.id === exceptJobId || job.status !== 'pending' || job.kind !== 'task_plan'
      || job.meta?.mode !== 'random' || job.meta?.targetDate !== targetDate) continue;
    job.status = 'done';
    job.completedAt = new Date().toISOString();
    job.result = { stale: true };
    changed = true;
  }
  if (changed) writeJobs(jobs);
}

function addDailyRandomTaskNow(rawItems, note = '', source = 'Agent') {
  if (TASK.autoDispatch?.enabled === false) return { ok: false, msg: '每日任务派发已暂停，请先在设置中启用' };
  const now = new Date();
  if (now.getHours() >= DAILY_RANDOM_CUTOFF_HOUR) return { ok: false, msg: '当天随机任务已过派发时间' };
  let items;
  try {
    items = validateAgentTaskItems(rawItems, 1, DAILY_RANDOM_MAX_MIN);
    if (items.length !== 1) throw new Error('必须恰好提供一条随机任务');
  } catch (e) {
    return { ok: false, msg: String(e.message || e).slice(0, 160) };
  }
  const today = todayStr();
  const plan = readDailyPlan(today);
  if (['prepared', 'published', 'expired'].includes(plan.randomStatus)) {
    return { ok: true, added: 0, msg: plan.randomStatus === 'prepared' ? '今日随机任务已备好，不会再次抽取' : '今日随机任务已处理，不会再次抽取' };
  }
  if (plan.previousRandomText && normalizedTaskText(items[0].text) === normalizedTaskText(plan.previousRandomText)) {
    return { ok: false, msg: '随机任务不能与前一天重复，请换一个任务' };
  }
  if (normalizedTaskText(items[0].text) === normalizedTaskText('学习30分钟')) {
    return { ok: false, msg: '随机任务不能重复固定的30分钟学习任务' };
  }

  const fixed = ensureDailyFixedTask(today);
  if (fixed.legacy) return { ok: false, msg: '今天已有旧版任务清单，新规则从下一个任务日开始' };
  if (!fixed.ok) return fixed;
  const current = readTasks();
  if (current.items.some((x) => normalizedTaskText(x.text) === normalizedTaskText(items[0].text))) {
    return { ok: false, msg: '随机任务与今日现有任务重复，请换一个任务' };
  }

  const state = readDailyPlan(today);
  const existingRandom = dailyTaskForRole(current.items, DAILY_RANDOM_ROLE);
  if (existingRandom) {
    state.fixedPublished = true;
    state.randomStatus = 'published';
    state.randomText = existingRandom.text;
    state.randomPublishedAt = state.randomPublishedAt || now.toISOString();
    state.randomItem = null;
    state.status = dailyPlanStatus(state);
    writeDailyPlan(state);
    finishPendingDailyRandomJob(today);
    updateTaskDispatch(today, state, now);
    return { ok: true, added: 0, msg: '今日随机任务已存在，不会重抽' };
  }
  state.fixedPublished = true;
  state.fixedPublishedAt = state.fixedPublishedAt || now.toISOString();
  writeDailyPlan(state);
  const added = appendDailyRandomTask(today, items[0], now);
  if (!added.ok || !added.added) return { ok: false, msg: added.msg || '随机任务未能追加' };

  const published = readDailyPlan(today);
  published.randomStatus = 'published';
  published.randomText = items[0].text;
  published.randomPublishedAt = now.toISOString();
  published.randomItem = null;
  published.note = String(note || '').slice(0, 160);
  published.status = dailyPlanStatus(published);
  writeDailyPlan(published);
  finishPendingDailyRandomJob(today);
  refreshTaskProgress();
  updateTaskDispatch(today, published, now);
  return { ok: true, added: 1, items: readTasks().items, msg: `${source}已发布今日随机任务` };
}


function dailyPlanStatus(plan) {
  if (plan.randomStatus === 'published') return 'done';
  if (plan.randomStatus === 'expired') return 'expired';
  if (plan.randomStatus === 'prepared') return 'prepared';
  if (plan.randomStatus === 'not_queued') return plan.fixedPublished ? 'fixed_published' : 'not_queued';
  return plan.fixedPublished ? 'fixed_published_waiting_agent' : 'waiting_agent';
}

function updateTaskDispatch(date, plan, now = new Date()) {
  const status = plan.randomStatus === 'published' ? 'done'
    : plan.randomStatus === 'expired' ? 'skipped'
      : plan.randomStatus === 'prepared' ? 'prepared' : 'waiting_agent';
  const message = plan.randomStatus === 'published' ? '固定任务和随机任务已发布'
    : plan.randomStatus === 'expired' ? '随机任务未在当天回填；固定任务状态已保留'
      : plan.randomStatus === 'prepared' ? (plan.fixedPublished ? '固定任务已发布；随机任务已备好' : '随机任务已备好，等待派发时间')
        : plan.fixedPublished ? '固定任务已发布；随机任务等待 Agent' : '等待派发时间和 Agent 随机任务';
  const previous = readJson(TASK_DISPATCH_PATH, {});
  if (previous.date === date && previous.status === status && previous.message === message) return;
  writeFileSync(TASK_DISPATCH_PATH, JSON.stringify({ date, at: now.toISOString(), status, message, attempts: 1 }, null, 2));
}

function queueDailyRandomTask(targetDate) {
  if (TASK.autoDispatch?.enabled === false) return { ok: false, msg: '每日任务派发已暂停' };
  const today = todayStr();
  const now = new Date();
  if (targetDate < today || targetDate > dateOffset(today, 1)
    || (targetDate === today && now.getHours() >= DAILY_RANDOM_CUTOFF_HOUR)) {
    return { ok: false, msg: '随机任务已过派发时间' };
  }

  const currentTasks = readTasks();
  const existingRandom = currentTasks.date === targetDate
    ? dailyTaskForRole(currentTasks.items, DAILY_RANDOM_ROLE)
    : null;
  const plan = readDailyPlan(targetDate);
  if (existingRandom) {
    plan.randomStatus = 'published';
    plan.randomText = existingRandom.text;
    plan.randomJobId = plan.randomJobId || '';
    plan.status = dailyPlanStatus(plan);
    writeDailyPlan(plan);
    return { ok: true, pending: false, published: true };
  }
  if (plan.randomStatus === 'waiting_agent') {
    const jobs = readJobs();
    const job = jobs.items.find((x) => x && x.id === plan.randomJobId && x.status === 'pending'
      && Number(x.expireAt) > Date.now());
    if (job) return { ok: true, pending: true, jobId: job.id, status: plan.status };
    plan.randomStatus = 'not_queued';
    plan.randomJobId = '';
    plan.status = dailyPlanStatus(plan);
  }
  if (['prepared', 'published', 'expired'].includes(plan.randomStatus)) {
    return { ok: true, pending: false, jobId: plan.randomJobId || '', status: plan.randomStatus };
  }

  const job = createDailyRandomTaskJob(targetDate, plan.previousRandomText);
  const jobId = submitJob('task_plan', job);
  plan.randomJobId = jobId;
  plan.randomStatus = 'waiting_agent';
  plan.queuedAt = now.toISOString();
  plan.status = dailyPlanStatus(plan);
  writeDailyPlan(plan);
  log('TASK-RANDOM-QUEUED', 'Agent', `${targetDate}｜${jobId}`);
  return { ok: true, pending: true, jobId, status: plan.status };
}

function publishDailyTasks(targetDate, now = new Date()) {
  if (targetDate !== todayStr()) return { ok: false, msg: '只能发布当天任务' };
  if (hasLegacyTaskPlan(readTasks(), targetDate)) {
    return { ok: true, legacy: true, msg: '今天已有旧版任务清单，新规则从下一个任务日开始' };
  }
  let plan = readDailyPlan(targetDate);
  writeDailyPlan(plan);
  const fixedResult = ensureDailyFixedTask(targetDate);
  if (!fixedResult.ok) return fixedResult;

  plan = readDailyPlan(targetDate);
  plan.fixedPublished = true;
  plan.fixedPublishedAt = plan.fixedPublishedAt || now.toISOString();
  if (plan.randomStatus === 'prepared' && plan.randomItem) {
    const result = appendDailyRandomTask(targetDate, plan.randomItem);
    if (result.ok) {
      plan.randomStatus = 'published';
      const publishedRandom = dailyTaskForRole(readTasks().items, DAILY_RANDOM_ROLE);
      plan.randomText = publishedRandom ? publishedRandom.text : plan.randomItem.text;
      plan.randomPublishedAt = now.toISOString();
      plan.randomItem = null;
    }
  }
  plan.status = dailyPlanStatus(plan);
  writeDailyPlan(plan);

  if (plan.randomStatus === 'not_queued') {
    queueDailyRandomTask(targetDate);
    plan = readDailyPlan(targetDate);
  }
  plan.status = dailyPlanStatus(plan);
  writeDailyPlan(plan);
  refreshTaskProgress();
  updateTaskDispatch(targetDate, plan, now);
  return {
    ok: true,
    fixedPublished: plan.fixedPublished,
    randomStatus: plan.randomStatus,
    pending: plan.randomStatus === 'waiting_agent',
    jobId: plan.randomJobId || '',
    msg: plan.randomStatus === 'published'
      ? '今日固定任务和随机任务已发布'
      : plan.randomStatus === 'waiting_agent'
        ? '固定任务已发布，随机任务等待 Agent'
        : '今日固定任务已发布',
  };
}

function expireDailyRandomTask(targetDate, now = new Date()) {
  const plan = readJson(TASK_PLAN_PATH, {});
  if (plan.version !== DAILY_PLAN_VERSION || plan.date !== targetDate
    || ['published', 'expired'].includes(plan.randomStatus)) return;
  if (plan.randomJobId) {
    const jobs = readJobs();
    const job = jobs.items.find((x) => x.id === plan.randomJobId && x.status === 'pending');
    if (job) {
      job.status = 'done';
      job.completedAt = now.toISOString();
      job.result = { stale: true };
      writeJobs(jobs);
    }
  }
  plan.randomStatus = 'expired';
  plan.randomItem = null;
  plan.status = dailyPlanStatus(plan);
  plan.expiredAt = now.toISOString();
  writeDailyPlan(plan);
  updateTaskDispatch(targetDate, plan, now);
}

function autoDispatchTasks() {
  const dispatch = TASK.autoDispatch || TASK_DEFAULT.autoDispatch;
  if (dispatch.enabled === false) return;
  const now = new Date();
  const today = todayStr();
  const minuteOfDay = now.getHours() * 60 + now.getMinutes();
  const [hh, mm] = String(dispatch.time || '10:00').split(':').map(Number);
  const dispatchAt = (hh || 0) * 60 + (mm || 0);

  if (now.getHours() >= DAILY_RANDOM_CUTOFF_HOUR) {
    expireDailyRandomTask(today, now);
    queueDailyRandomTask(dateOffset(today, 1));
    return;
  }
  if (minuteOfDay >= dispatchAt) publishDailyTasks(today, now);
}

function requestTaskPlanNow() {
  if (TASK.autoDispatch?.enabled === false) return { ok: false, msg: '每日任务派发已暂停，请先在设置中启用' };
  const now = new Date();
  if (now.getHours() >= DAILY_RANDOM_CUTOFF_HOUR) return { ok: false, msg: '当天随机任务已过派发时间' };
  return publishDailyTasks(todayStr(), now);
}


// 结案：只有系统能宣布一条任务完成或失败。
// 人能提供证据（学时、章节、专注），但不能自己签字 —— 所以这里没有「人勾完成」的入口。
function settleTask(id, verdict, reason = '') {
  const t = readTasks();
  if (t.date !== todayStr() || !t.items.length) return { ok: false, msg: '今天还没有任务清单' };
  const it = t.items.find((x) => x.id === id);
  if (!it) return { ok: false, msg: '没找到这条任务，先用 task_progress 看 id' };

  const ev = taskCtx();
  applyTaskProgress(t.items, ev, false);   // 只重算，不清账

  if (verdict === 'done') {
    if (it.done) return { ok: false, msg: '这条已经结案了' };
    if (!it.met) {
      return {
        ok: false,
        msg: `证据不够：${it.why || '还没达标，判不了完成'}`,
        why: it.why || '',
      };
    }
    it.done = true;
    it.by = 'agent';
    it.doneAt = new Date().toISOString();
    it.prog = 1;
    it.met = true;
    it.verdictNote = String(reason || '').slice(0, 160);
    // 顺序不能反：syncTasks 要拿盘上的旧 done 数算增量，先写盘就变成 0 奖励
    const sr = syncTasks({ items: t.items }, { trust: true });
    try {
      const s = sysLoad();
      pushMsg(s, {
        kind: 'task', tone: 'good', dedupe: '',
        title: `判定完成 · ${it.text.slice(0, 26)}`,
        body: it.verdictNote || `学时够了，这条结案。额度 +${sr.rewardNow || 0} 分钟。`,
      });
      sysSave(s);
    } catch (err) { log('GUARD-WARN', '', (err && err.message) || String(err)); }
    log('TASK-SETTLE', 'done', `${it.text}｜奖励 +${sr.rewardNow || 0} 分钟`);
    return {
      ok: true, action: 'done', id: it.id, text: it.text,
      rewardMin: sr.rewardNow || 0, crit: !!sr.crit,
      total: sr.tasks.total, done: sr.tasks.done,
      msg: `判完成，额度 +${sr.rewardNow || 0} 分钟${sr.crit ? '（暴击）' : ''}`,
    };
  }

  if (verdict === 'miss') {
    if (it.done) return { ok: false, msg: '已经结案的任务不能改判失败' };
    if (it.met) return { ok: false, msg: '学时已经够了，判失败说不通。要判完成请用 done' };
    it.missed = true;
    it.missedAt = new Date().toISOString();
    it.verdictNote = String(reason || '').slice(0, 160);
    t.total = t.items.length;
    t.done = t.items.filter((x) => x.done).length;
    writeTasks(t);
    try {
      const s = sysLoad();
      pushMsg(s, {
        kind: 'task', tone: 'bad', dedupe: '',
        title: `判定未完成 · ${it.text.slice(0, 24)}`,
        body: (it.verdictNote ? it.verdictNote + '。' : '') + '跨日前补上就不算失败。',
      });
      sysSave(s);
    } catch (err) { log('GUARD-WARN', '', (err && err.message) || String(err)); }
    log('TASK-SETTLE', 'miss', `${it.text}｜${it.verdictNote || '未完成'}`);
    return {
      ok: true, action: 'miss', id: it.id, text: it.text,
      penaltyNext: 0,
      msg: '判未完成（跨日结算时按抽签处理）',
    };
  }

  return { ok: false, msg: 'verdict 只能是 done 或 miss' };
}

// 判定：不看模型只看证据，结论必须是能复述的
function judgeTasks() {
  const r = refreshTaskProgress({ settle: false });
  if (!r.has) {
    return {
      ok: true, has: false, verdict: 'no-plan',
      message: '今天还没有任务清单，先制定一份。',
      total: 0, done: 0, pct: 0,
    };
  }
  const total = r.total;
  const done = r.done;
  const pct = total ? Math.round((done / total) * 100) : 0;
  const remain = r.items.filter((x) => !x.done);
  // 进度是按清单顺序推进的，所以「当前在做的那条」= 第一条没完成的；
  // 卡点只在它还没学够时才算卡住（学够了就是等你确认，不是卡）
  const current = remain[0] || null;
  const blocked = current && !current.met ? current : null;
  const metPending = remain.filter((x) => x.met);
  const needMin = remain.reduce((a, x) => a + Math.max(0, (x.est || 0) - Math.round((x.prog || 0) * (x.est || 0))), 0);

  let verdict = 'on-track';
  if (pct >= 100) verdict = 'done';
  else if (metPending.length && !TASK.autoDone) verdict = 'met-pending';   // 达标了，等系统结案
  else if (pct >= 60) verdict = 'on-track';
  else if (pct >= 30) verdict = 'behind';
  else verdict = 'behind';

  // 系统该怎么办：能结案的结案，该罚的罚，剩下的别催
  const hour = new Date().getHours();
  let suggest = 'wait';
  if (pct >= 100) suggest = 'settled';
  else if (metPending.length) suggest = 'confirm';
  else if (hour >= 21) suggest = 'penalize';

  return {
    ok: true, has: true, date: r.date,
    total, done, pct,
    studiedMin: r.totalMin, realMin: r.realMin, manualMin: r.manualMin,
    validMin: r.validMin, frontMin: r.frontMin,
    entertainMin: r.entertainMin, unlocks: r.unlocks,
    completed: pct >= 100,
    verdict,
    suggest,
    // 能判完成的那些（证据已够）。人不能勾，只能由系统结案
    ready: metPending.map((x) => x.id),
    autoDone: TASK.autoDone === true,
    remainMin: needMin,
    metPending: metPending.map((x) => ({ id: x.id, text: x.text })),
    blocked: blocked ? {
      id: blocked.id, text: blocked.text, est: blocked.est,
      prog: Math.round((blocked.prog || 0) * 100) / 100,
      needMin: Math.max(0, (blocked.est || 0) - Math.round((blocked.prog || 0) * (blocked.est || 0))),
    } : null,
    items: r.items.map((x) => ({
      id: x.id, text: x.text, est: x.est, done: x.done, by: x.by,
      prog: Math.round((x.prog || 0) * 100) / 100, met: x.met,
      key: x.key || '', kind: x.kind || 'progress',
      hint: x.hint || '', need: x.need || {}, reward: x.reward || {},
      judgeWhy: x.judgeWhy || '', rejected: !!x.rejected,
      pendingLate: !!x.pendingLate, submitText: x.submitText || '',
    })),
  };
}

// 页面同步任务进度。奖励只按「已完成条数的增量」发，反复提交不会重复给
function syncTasks(body = {}, opts = {}) {
  const st = readState();
  const prev = readTasks();
  const today = todayStr();

  // 新页面会连清单一起报上来（带 id 的那些才有进度可言）；
  // 只报数字的老调用方依然可用，清单沿用上一次的
  let items = prev.items;
  if (Array.isArray(body.items)) {
    const evidence = studyEvidence();
    items = body.items.map(normTaskItem).filter(Boolean).slice(0, 20);
    // 完成状态只认后端记过的。页面报上来的 done 一律不信 ——
    // 否则改一下 localStorage 就能给自己刷满完成，规则当场作废。
    // trust 只能由进程内部传（判定/结算走的就是这条路），HTTP 入口拿不到
    for (const it of items) {
      const old = prev.date === today && prev.items.find((x) => x.id === it.id);
      it.baselineMin = old ? old.baselineMin : evidence.totalMin;
      it.baselineValidMin = old ? old.baselineValidMin : evidence.realMin;
      if (!opts.trust) it.dailyRole = old ? old.dailyRole : '';
      if (opts.trust) {
        // 内部判定已经算好的结果，别抹掉，只补章节绑定
        if (old) {
          if (it.pi == null && old.pi != null) it.pi = old.pi;
          if (it.ci == null && old.ci != null) it.ci = old.ci;
        }
        continue;
      }
      if (old) {
        it.done = old.done;
        it.by = old.by;
        it.doneAt = old.doneAt;
        it.met = old.met;
        it.missed = old.missed;
        it.missedAt = old.missedAt;
        it.verdictNote = old.verdictNote;
        // 老任务自带的 pi/ci（章节绑定）在页面没带过来时补回去，别让主线关联断掉
        if (it.pi == null && old.pi != null) it.pi = old.pi;
        if (it.ci == null && old.ci != null) it.ci = old.ci;
      } else {
        // 新面孔一律从未完成开始，谁报上来都一样
        it.done = false;
        it.by = '';
        it.doneAt = '';
        it.met = false;
      }
    }
  }

  const total = items.length
    ? Math.max(0, Math.min(20, items.length))
    : Math.max(0, Math.min(20, Math.round(Number(body.total) || 0)));
  const done = items.length
    ? Math.max(0, Math.min(total, items.filter((x) => x.done).length))
    : Math.max(0, Math.min(total, Math.round(Number(body.done) || 0)));
  const sameDay = prev.date === today;
  const prevDone = sameDay ? prev.done : 0;

  // v2 奖励：按每条任务自己的 reward 结算，不再是固定 +10。
  // 同一天第 1/2/3 条系数 1 / 0.7 / 0.5，防止攒着一次性刷。
  const t2 = TASK2();
  const delta = Math.max(0, done - prevDone);
  const newlyDone = [];
  if (items.length) {
    for (const it of items) {
      const old = prev.date === today ? prev.items.find((x) => x.id === it.id) : null;
      if (it.done && !(old && old.done)) newlyDone.push(it);
    }
  }
  let rewardNow = 0;
  const itemsGained = [];
  const critHits = [];
  newlyDone.forEach((it, k) => {
    // 系数按「今天第几条完成」算，不是按它在清单里的位置：
    // 只完成第 2 条的时候，它仍然是今天第 1 条，应该给全额
    const rw = rewardTask2(it, prevDone + k, t2);
    if (rw.kind === 'minute') {
      let min = rw.min;
      const c = SYS.enabled === false ? { crit: false, mult: 1 } : rollCrit(SYS);
      if (c.crit) {
        min = Math.round(min * Math.max(1, Number(c.mult) || 2));
        critHits.push(it.text);
      }
      rewardNow += min;
    } else if (SYS.enabled !== false) {
      const pick = rollLoot(SYS);
      const key = pick && pick.kind === 'item' ? pick.item : '';
      if (key) itemsGained.push({ key, name: (ITEM_META[key] && ITEM_META[key].name) || pick.name });
    }
  });
  // 兜底：老调用方只报数字、没带清单，按增量给最低额度
  if (!items.length && delta > 0) rewardNow = delta * 10;
  const critCount = critHits.length;
  log('TASK-REWARD', '', `新完成 ${newlyDone.length} 条｜额度 +${rewardNow} 分｜道具 ${itemsGained.map((g) => g.key).join(',') || '无'}｜delta ${delta}`);

  if (rewardNow > 0) {
    st.taskMin = (st.taskMin || 0) + rewardNow;
    QUOTA2.addEarned(rewardNow);     // 额度进月度池
    writeState(st);
    quotaAudit('earn_task', rewardNow, `任务 ${done}/${total}`, { done, total });
    log('TASK-DONE', '', `完成 ${done}/${total} 条，额度 +${rewardNow} 分${critCount ? `（暴击 ${critCount} 次）` : ''}`);
  }

  writeTasks({
    date: today, total, done,
    syncedAt: new Date().toISOString(),
    items: items.map((x) => ({ ...x })),
    pushedAt: prev.date === today ? prev.pushedAt : '',
    pushedBy: prev.date === today ? prev.pushedBy : '',
    note: prev.date === today ? prev.note : '',
  });

  // ---- 系统：任务经验 / 暴击播报 / 开箱 ----
  let sysResult = null;
  if (SYS.enabled !== false && delta > 0 && !sysBusy) {
    sysBusy = true;
    try {
      const s = sysLoad();
      if (prev.date !== today) s.lastBoxDone = 0;   // 跨天清零开箱计数

      s.counters.tasksDone = (s.counters.tasksDone || 0) + delta;
      if (critCount > 0) s.counters.crits = (s.counters.crits || 0) + critCount;

      const expAdd = delta * (Number(SYS.exp.perTaskDone) || 0);
      const up = sysGain(s, expAdd, `完成 ${delta} 条任务`);

      if (critCount > 0) {
        pushMsg(s, {
          kind: 'crit', tone: 'good', dedupe: '',
          title: `暴击 ×${Math.max(1, Number(SYS.crit?.mult) || 2)}`,
          body: `${critCount} 条任务触发暴击，额度翻倍。`,
        });
      }

      // 道具奖励直接进背包
      for (const g of itemsGained) {
        if (!g.key) continue;
        s.items[g.key] = (s.items[g.key] || 0) + 1;
      }
      if (itemsGained.length) {
        pushMsg(s, {
          kind: 'loot', tone: 'good', dedupe: '',
          title: '任务奖励 · 道具',
          body: itemsGained.map((g) => g.name).join('、') + '，已放进背包。',
        });
      }

      // 每完成 N 条开一次箱（补发：一次勾很多条也只按次数开）
      const every = Math.max(0, Number(SYS.boxEvery) || 0);
      const boxes = [];
      let guard = 0;
      while (every > 0 && done - (s.lastBoxDone || 0) >= every && guard < 3) {
        const got = sysOpenBox(s, readState(), `完成 ${done} 条任务`);
        boxes.push(got);
        s.lastBoxDone = (s.lastBoxDone || 0) + every;
        guard += 1;
      }

      sysSave(s);
      sysResult = {
        exp: up.gained, level: up.level, levelUp: !!up.levelUp,
        achievements: up.achievements || [],
        crit: critCount > 0, critCount, boxes,
      };
    } finally {
      sysBusy = false;
    }
  }

  return {
    ...studySummary(),
    ok: true,
    rewardNow,
    crit: critCount > 0,
    critCount,
    system: sysResult,
    tasks: { date: today, total, done, miss: Math.max(0, total - done) },
  };
}

const dayStr = (offset = 0) => {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  return d.toLocaleDateString('sv-SE');
};

// 跨天结算：把「昨天学了多少」变成今天的额度或扣减
// 只在日期真的变了的时候执行一次，写 study.json 与 state.json
function rollDay(prevState) {
  const today = todayStr();
  const study = readStudy();

  // 昨天（或最近一次记录的那天）的结算
  const prevDate = study.date;
  const prevMinutes = study.minutes;
  const isYesterday = prevDate === dayStr(-1);
  if (prevState && prevDate && Number(prevState.usedSec) > 0) {
    quotaAudit('consume_day', -Math.round(Number(prevState.usedSec) / 60), '日结消费', {
      date: prevDate,
      entertainMin: Math.round((Number(prevState.entertainSec) || 0) / 60),
      gameMin: Math.round((Number(prevState.gameSec) || 0) / 60),
    });
  }

  let streak = study.streak;
  let missDays = study.missDays;
  let todayTaskPenaltyMin = 0;
  let studiedYesterday = false;

  // v2：取消「每日学习目标」，学习不再产生欠账。
  // 连击改为「连续有学习记录的天数」，只在成长系统里用，不参与额度扣减。
  if (isYesterday) {
    studiedYesterday = prevMinutes > 0;
    if (studiedYesterday) {
      streak += 1;
      missDays = 0;
    } else {
      streak = 0;
      missDays += 1;
    }
  } else if (prevDate) {
    // 中间断了至少一天：连击清零（只记一次断，不按漏掉的天数累计）
    streak = 0;
    missDays = Math.min(missDays + 1, 2);
  }
  // 任务失败：v2 只罚两件事 —— 未来的兑换比例，或现在的额度。
  // 拒绝算 1/3 次失败；同一天最多触发 1 次；连续第 3 天未完成才允许双罚。
  const tasks = readTasks();
  let taskMiss = 0;
  let taskPenalty = 0;
  let taskPunish = '';
  const extraNext = 0;
  const sysToday = sysLoad();
  const q2 = QUOTA2.conf();
  const t2 = TASK2();
  const freeDay = sysToday.freeDay === today;

  if (tasks.date && tasks.date !== today && Number(tasks.total) > 0) {
    const items = tasks.items || [];
    const rej = items.filter((x) => x.rejected).length;
    const undone = items.filter((x) => !x.done && !x.rejected).length;
    taskMiss = Math.round((undone + rej * (t2.allowReject ? Number(t2.rejectPenalty) || 1 / 3 : 1)) * 10) / 10;
  }

  const noPunishRule = (() => {
    try { return (GROWTH.getProfile().rules || {}).punishMode === 'none'; } catch { return false; }
  })();

  if (taskMiss > 0 && !freeDay && !noPunishRule) {
    const punishCfg = {
      ...DEFAULT_SYS,
      punish: [
        { key: 'ratio', name: '降比例', w: Number(q2.punish.weight.ratio) || 55, kind: 'ratio', dropTo: Number(q2.punish.ratioDropTo) || 0.5, days: Number(q2.punish.ratioDropDays) || 2 },
        { key: 'quota', name: '压额度', w: Number(q2.punish.weight.quota) || 45, kind: 'quota', min: Number(q2.punish.quotaCutMinutes) || 20 },
      ],
    };
    const pick = SYS.enabled === false ? { key: 'quota', name: '压额度', kind: 'quota', min: 20 } : rollPunish(punishCfg);
    const hasGuard = (sysToday.items.guard || 0) > 0;
    const hasShield = (sysToday.items.shield || 0) > 0;

    if (pick.kind === 'ratio' && hasGuard) {
      sysToday.items.guard -= 1;
      sysToday.counters.shieldsUsed = (sysToday.counters.shieldsUsed || 0) + 1;
      taskPunish = '抽到「降比例」，比例保护券替你挡了';
    } else if (pick.kind === 'quota' && hasShield) {
      sysToday.items.shield -= 1;
      sysToday.counters.shieldsUsed = (sysToday.counters.shieldsUsed || 0) + 1;
      taskPunish = '抽到「压额度」，免罚券替你挡了';
    } else if (pick.kind === 'ratio') {
      const days = Math.max(1, Number(pick.days) || 2);
      sysToday.ratioPenalty = {
        dropTo: Number(pick.dropTo) || 0.5,
        until: new Date(Date.now() + days * 86400000).toISOString(),
        at: new Date().toISOString(),
        days,
      };
      taskPunish = `降比例：未来 ${days} 天兑换只有 1:${Number(pick.dropTo) || 0.5}`;
    } else {
      taskPenalty = Math.round(Number(pick.min) || 20);
      QUOTA2.addPenaltyMin(taskPenalty);
      taskPunish = `压额度：月度池 −${taskPenalty} 分钟`;
    }

    // 双罚：连续第 3 天未完成，再加 10 分钟（一次，不叠加成灾）
    if (missDays >= Math.max(2, Number(q2.punish.doubleAfterMissDays) || 3)) {
      QUOTA2.addPenaltyMin(10);
      taskPenalty += 10;
      taskPunish += '；连续第 ' + missDays + ' 天未完成，追加 −10 分钟';
    }
  }

  if (freeDay) taskPunish = '免罚日生效，今天不罚';
  else if (noPunishRule && taskMiss > 0) taskPunish = '已启用零惩罚模式，不扣历史额度';
  todayTaskPenaltyMin = taskPenalty;
  if (taskPenalty > 0) {
    quotaAudit('penalty', -taskPenalty, taskPunish, { date: prevDate || '' });
  } else if (taskMiss > 0 && taskPunish && !/挡了|免罚/.test(taskPunish)) {
    quotaAudit('penalty_ratio', 0, taskPunish, { date: prevDate || '' });
  }

  const history = study.history.concat(prevDate
    ? [{ date: prevDate, minutes: prevMinutes, studied: prevMinutes > 0, taskMiss, taskPenalty, taskPunish }]
    : []);

  writeStudy({
    date: today, minutes: 0, earnedMin: 0, sessions: [],
    streak, missDays, lastMet: studiedYesterday ? prevDate : study.lastMet,
    history,
  });

  writeState({
    date: today,
    usedSec: 0,
    bonusMin: 0,
    studyMin: 0,
    taskMin: 0,
    todayTaskPenaltyMin,
    unlocks: 0,
    entertainSec: 0,
    gameSec: 0,
    studyRealSec: 0,
    extraTask: extraNext,
  });

  // ---- 成长结算：昨天达标的经验在这里补 ----
  if (prevDate) {
    if (studiedYesterday) {
      sysToday.counters.metDays = (sysToday.counters.metDays || 0) + 1;
      sysToday.counters.bestStreak = Math.max(sysToday.counters.bestStreak || 0, streak);
      const expMet = (Number(SYS.exp.perDayMet) || 0) + (Number(SYS.exp.perStreakDay) || 0) * Math.max(0, streak - 1);
      // sysGain 内部已经写了 LEVEL-UP 日志和升级消息，这里不要再重复记一次
      sysGain(sysToday, expMet, `昨日有学习记录 · 连击 ${streak} 天`);
    }
    if (studiedYesterday && taskMiss === 0 && tasks.total > 0) {
      sysToday.counters.perfectDays = (sysToday.counters.perfectDays || 0) + 1;
      pushMsg(sysToday, {
        kind: 'sys', tone: 'good', title: '满分日',
        body: `昨天留下 ${prevMinutes} 分钟学习记录，任务全清。连击 ${streak} 天。`,
      });
    }
    if (taskMiss > 0) {
      const shielded = /挡了/.test(taskPunish);
      pushMsg(sysToday, {
        kind: 'punish', tone: shielded ? 'info' : 'bad',
        title: `昨日任务差 ${taskMiss} 条 · 抽签结果`,
        body: shielded
          ? `${taskPunish}。抽到的是惩罚，但道具替你挡掉了。`
          : `${taskPunish}。`,
      });
    }
    if (taskPenalty > 0) {
      pushMsg(sysToday, {
        kind: 'punish', tone: 'warn', title: '月度额度已扣减',
        body: `月度池 −${taskPenalty} 分钟，本月剩 ${QUOTA2.remainMin()} 分钟。`,
      });
    }
    for (const a of evalAchievements(sysToday)) {
      pushMsg(sysToday, { kind: 'achv', tone: 'good', title: '成就解锁 · ' + a.name, body: a.desc });
    }
    sysSave(sysToday);
  } else {
    sysSave(sysToday);
  }

  if (prevDate) {
    log(studiedYesterday ? 'STUDY-RECORDED' : 'STUDY-NONE', '', studiedYesterday
      ? `昨日有效学习 ${prevMinutes} 分，连击 ${streak} 天`
      : `昨日有效学习 ${prevMinutes} 分，连击清零（连续 ${missDays} 天）`);
  }
  if (taskMiss > 0) {
    log('TASK-MISS', '', `昨日任务 ${tasks.done}/${tasks.total} 条，未完成 ${taskMiss} 条，惩罚「${taskPunish}」${taskPenalty ? `扣 ${taskPenalty} 分` : ''}`);
  }
  if (todayTaskPenaltyMin > 0) {
    log('PENALTY', '', `本次任务惩罚 ${todayTaskPenaltyMin} 分，本月剩 ${QUOTA2.remainMin()} 分`);
  }
}

let rolling = false;
// 系统结算的重入锁：addStudy → sysGain → pushMsg 里可能再读 state，避免递归
let sysBusy = false;

function readState() {
  const today = todayStr();
  const s = readJson(STATE_PATH, {});
  if (s.date !== today) {
    if (!rolling) {
      rolling = true;
      try { rollDay(s); } finally { rolling = false; }
      return readState();
    }
  }
  return {
    date: today,
    usedSec: Number(s.usedSec) || 0,
    bonusMin: Number(s.bonusMin) || 0,
    studyMin: Number(s.studyMin) || 0,
    taskMin: Number(s.taskMin) || 0,
    todayTaskPenaltyMin: Number(s.todayTaskPenaltyMin) || 0,
    unlocks: Number(s.unlocks) || 0,
    // 今日在娱乐页面停留的秒数（页面上报 ×2 时累计），播报规则要用
    entertainSec: Number(s.entertainSec) || 0,
    // 今日在「双倍档游戏」里停留的秒数（本地客户端，按 charge.rules 命中）
    gameSec: Number(s.gameSec) || 0,
    // 今日实测学习秒数（学习页停留 + 专注时段），任务自动判定的证据
    studyRealSec: Number(s.studyRealSec) || 0,
    // 昨天抽到的「次日多 1 条任务」惩罚
    extraTask: Number(s.extraTask) || 0,
  };
}

// 今日可用总额 = 基础 + 加时 + 学习兑换 − 欠账扣减
function totalSecOf(st) {
  // v2：额度来自月度池。池里的 used 是实时累加的（含今天已经用掉的），
  // 所以「今日总额」= 池剩余 + 今天已用；remain = total - usedSec 就等于池剩余。
  // 这样界面上「今天用了 12 / 共 88 分钟」和「本月剩 76 分钟」两个口径能对上。
  const poolRemain = QUOTA2.remainSec();
  const todayUsed = Math.max(0, Math.round(Number(st && st.usedSec) || 0));
  return poolRemain + todayUsed;
}

function quota2Line(q = QUOTA2.summary()) {
  const total = q.baseMin + q.carryMin + q.earnedMin + q.bonusMin - q.penaltyMin;
  return `${q.monthKey} 月额度：基础 ${q.baseMin} + 结转 ${q.carryMin} + 学习兑换 ${q.earnedMin} + 加时 ${q.bonusMin} − 惩罚 ${q.penaltyMin} = ${Math.max(0, total)} 分｜已用 ${mins(q.usedSec)} 分｜剩余 ${mins(q.remainSec)} 分`;
}

function writeState(s) {
  writeFileSync(STATE_PATH, JSON.stringify(s, null, 2));
}

// 学习记录 → 兑换额度。返回给页面展示的完整口径
function addStudy(minutes, note = '', source = 'manual') {
  const m = Math.round(Number(minutes) || 0);
  if (!Number.isFinite(m) || m <= 0 || m > 900) return { ok: false, msg: '分钟数要在 1~900 之间' };

  const st = readState();               // 会顺带完成跨天结算
  const study = readStudy();
  if (study.date !== todayStr()) {      // 正常情况下 readState 已处理，这里兜底
    study.date = todayStr();
    study.minutes = 0;
    study.earnedMin = 0;
    study.sessions = [];
  }

  // v2：取消单日兑换上限，也不再按连击加成 —— 比例只有三档：
  // 惩罚期 1:0.5 / 正常 1:2 / 道具加成最高 1:4
  const pr = penaltyRatioNow();
  const ex = exchangeRatioNow();
  const ratio = Math.max(0, pr.active ? pr.dropTo : ex.ratio);
  const bonus = 0;

  let earn = 0;
  let reason = '';
  if (!STUDY.enabled) {
    reason = '学习兑换已关闭';
  } else {
    earn = Math.round(m * ratio);
  }

  const hadStudyToday = study.minutes > 0;
  study.minutes += m;
  study.earnedMin += earn;
  study.sessions.push({
    at: new Date().toISOString(), minutes: m, earnMin: earn, source,
    note: String(note || '').slice(0, 60), streak: study.streak,
  });

  // v2 没有每日目标：第一次学习记录只用于每日成长奖励。
  const hasStudyToday = study.minutes > 0;
  const firstStudyToday = !hadStudyToday && hasStudyToday;

  writeStudy(study);

  if (earn > 0) {
    st.studyMin += earn;       // 今日兑换（显示用）
    // 真正的额度进月度池，这是唯一可信来源
    QUOTA2.addEarned(earn);
    writeState(st);
    quotaAudit('earn_study', earn, note || '学习兑换', {
      source,
      studyMinutes: m,
      ratio: Number(ratio.toFixed(2)),
    });
  }

  // ---- 系统：学习经验 / 达标奖励 / 成就 ----
  let sysResult = null;
  if (SYS.enabled !== false && !sysBusy) {
    sysBusy = true;
    try {
      const s = sysLoad();
      s.counters.studyMin = (s.counters.studyMin || 0) + m;
      if (study.minutes > (s.counters.bestDayMin || 0)) s.counters.bestDayMin = study.minutes;

      const perMin = Number(SYS.exp.perStudyMin) || 0;
      let expAdd = m * perMin;
      let up = sysGain(s, expAdd, `学了 ${m} 分钟`);
      let expTotal = up.gained;
      let levelUp = !!up.levelUp;
      const achv = [...(up.achievements || [])];

      if (firstStudyToday) {
        s.counters.metDays = (s.counters.metDays || 0) + 1;
        s.counters.bestStreak = Math.max(s.counters.bestStreak || 0, study.streak || 0);
        const bonusExp = (Number(SYS.exp.perDayMet) || 0) + (Number(SYS.exp.perStreakDay) || 0) * Math.max(0, (study.streak || 0) - 1);
        const up2 = sysGain(s, bonusExp, '今日首次学习记录');
        expTotal += up2.gained;
        levelUp = levelUp || !!up2.levelUp;
        achv.push(...(up2.achievements || []));

        // 达标随机加成：偶尔来个「灵光一闪」
        let extraMin = 0;
        if (randomInt(0, 1000) / 1000 < 0.12) {
          extraMin = 15;
          const s2 = readState();
          s2.bonusMin += extraMin;
          writeState(s2);
        }
        pushMsg(s, {
          kind: 'study', tone: 'good', dedupe: 'met:' + todayStr(),
          title: '今天开始学习了',
          body: `今日累计 ${study.minutes} 分钟。经验 +${bonusExp}${extraMin ? `；灵光一闪，额度额外 +${extraMin} 分钟` : ''}。`,
        });
      }

      sysSave(s);
      sysResult = { exp: expTotal, level: up.level, levelUp, achievements: achv };
    } finally {
      sysBusy = false;
    }
  }

  log('STUDY-ADD', '', `+${m} 分${earn ? `，兑换额度 +${earn} 分（×${ratio.toFixed(1)}）` : `，${reason}`}`);

  return {
    ...studySummary(),
    ok: true,
    addedMinutes: m,
    earnedNow: earn,
    ratioNow: Number(ratio.toFixed(2)),
    streakBonus: bonus,
    reason,
    hasStudyToday,
    firstStudyToday,
    system: sysResult,
  };
}

// 页面改规则：只接受白名单字段，其余一律忽略，避免把 config.json 写坏
function setStudyConfig(body = {}) {
  const cur = cfg.study || {};
  const next = { ...cur };

  if (body.exchangeRatio !== undefined) {
    const ratio = Number(body.exchangeRatio);
    if (Number.isFinite(ratio)) next.exchangeRatio = Math.max(0.5, Math.min(5, ratio));
  }

  cfg.study = next;
  writeFileAtomic(CFG_PATH, JSON.stringify(cfg, null, 2), 'utf8');
  try { cfgStamp = statSync(CFG_PATH).mtimeMs; } catch (err) { log('GUARD-WARN', '', (err && err.message) || String(err)); }
  STUDY = Object.assign({}, STUDY_DEFAULT, cfg.study);
  log('STUDY-CFG', '', `学习兑换 1:${next.exchangeRatio}`);

  return { ok: true, ...studySummary() };
}

// 给页面/命令行用的状态汇总
function studySummary() {
  const st = readState();
  const study = readStudy();
  const evidence = studyEvidence();
  const quota2 = QUOTA2.summary();
  const total = quota2.totalMin * 60;
  return {
    enabled: !!STUDY.enabled,
    today: st.date,
    minutes: study.minutes,
    realMin: evidence.realMin,
    manualMin: evidence.manualMin,
    taskEvidenceMin: evidence.totalMin,
    streak: study.streak,
    missDays: study.missDays,
    earnedMin: study.earnedMin,
    ratio: Number(STUDY.exchangeRatio) || 0,
    todayTaskPenaltyMin: st.todayTaskPenaltyMin,
    bonusMin: st.bonusMin,
    taskMin: st.taskMin,
    task: (() => {
      const t = readTasks();
      const same = t.date === st.date;
      return {
        enabled: !!TASK.enabled,
        total: same ? t.total : 0,
        done: same ? t.done : 0,
        miss: same ? Math.max(0, t.total - t.done) : 0,
        // v2：固定奖励取消，奖励按每条任务自己的类型 + 当天第几条递减
        v2: true,
        decay: TASK2().decay,
        rewardPerDone: 0,
        penaltyPerMiss: 0,
        maxPenaltyMin: 0,
        rewardToday: st.taskMin,
      };
    })(),
    usedSec: Math.round(st.usedSec),
    // v2：页面每个动作都会重拉 /api/study，把池子和有效分钟一起带回去，
    // 省得界面再单独请求一次（也保证顶栏和卡片不会显示两套数字）
    quota2,
    valid: (() => {
      const v = VALIDT.summary();
      const ex = exchangeRatioNow();
      const pr = penaltyRatioNow();
      return {
        frontMin: Math.round((v.frontSec || 0) / 60),
        validMin: Math.round((v.validSec || 0) / 60),
        pendingMin: Math.round((v.pendingSec || 0) / 60 * 10) / 10,
        resting: !!v.resting,
        restLeftSec: v.restLeftSec || 0,
        ratio: pr.active ? pr.dropTo : ex.ratio,
        ratioBase: ex.base,
        ratioAdd: ex.add,
        penaltyActive: !!pr.active,
        penaltyMsLeft: pr.msLeft || 0,
        entertainMin: Math.round((Number(st.entertainSec) || 0) / 60),
        gameMin: Math.round((Number(st.gameSec) || 0) / 60),
        unlocks: Number(st.unlocks) || 0,
      };
    })(),
    totalSec: total,
    remainSec: quota2.remainSec,
    baseMin: quota2.baseMin,
    sessions: study.sessions.slice(-10),
    history: (readStudy().history || []).slice(-14),
    extraTask: Number(st.extraTask) || 0,
    entertainMin: Math.round((Number(st.entertainSec) || 0) / 60),
    gameMin: Math.round((Number(st.gameSec) || 0) / 60),
    // 成长摘要：顶栏和总览要显示，放在这里就不用再单独拉一次
    system: (() => {
      const s = sysLoad();
      const lv = levelFromExp(s.exp);
      const t = titleOf(lv.level);
      const b = boostState(s);
      return {
        enabled: SYS.enabled !== false,
        level: lv.level, title: t.name, mark: t.mark,
        exp: lv.into, need: lv.need, pct: lv.pct, totalExp: lv.total,
        items: { ...(s.items || {}) },
        // 顶栏那颗 ⚡ 靠这个；到期后 active 会自动变 false
        boost: { active: b.active, until: b.until, msLeft: b.msLeft, mult: b.mult },
        boxEvery: Number(SYS.boxEvery) || 0,
        lastBoxDone: s.lastBoxDone || 0,
        persona: (SYS.brain || DEFAULT_BRAIN).persona,
        personaName: (PERSONAS[(SYS.brain || DEFAULT_BRAIN).persona] || PERSONAS.cold).name,
        brainOn: (SYS.brain || DEFAULT_BRAIN).enabled !== false,
        seq: s.seq,
      };
    })(),
  };
}

// ---------- 给 agent 派活：模型活儿挂在队列上等它来取 ----------
//
// 方向要说清楚：MCP 是「agent 调守护」，守护没法反过来敲 agent。
// 所以守护只能把要判的页面、要写的句子挂到队列里，
// agent 下次被叫醒时顺手取走、答完。它没来之前，规则先顶着。

const JOB_PATH = path.join(DATA_DIR, 'jobs.json');
const JOB_TTL_MS = 20 * 60 * 1000;         // 挂 20 分钟没人认领就算了
const JOB_MAX = 50;
const AGENT_POLL_PATH = path.join(DATA_DIR, 'agent-poll.json');
const AGENT_POLL_TTL_MS = 10 * 60 * 1000;

function readAgentPoll() {
  const state = readJson(AGENT_POLL_PATH, {});
  return {
    at: typeof state.at === 'string' ? state.at : '',
    client: typeof state.client === 'string' ? state.client : '',
  };
}

function recordAgentPoll(client) {
  const clientId = String(client || '').slice(0, 80);
  const previous = readAgentPoll();
  const previousAt = Date.parse(previous.at);
  const now = Date.now();
  if (previous.client === clientId && Number.isFinite(previousAt) && now >= previousAt && now - previousAt < 15_000) return;
  try {
    writeFileSync(AGENT_POLL_PATH, JSON.stringify({
      at: new Date(now).toISOString(),
      client: clientId,
    }, null, 2));
  } catch (err) { log('GUARD-WARN', '', (err && err.message) || String(err)); }
}

function readJobs() {
  const j = readJson(JOB_PATH, {});
  return {
    seq: Number(j.seq) || 0,
    items: Array.isArray(j.items) ? j.items : [],
  };
}

function writeJobs(j) {
  try { writeFileSync(JOB_PATH, JSON.stringify(j, null, 2)); } catch (err) { log('GUARD-WARN', '', (err && err.message) || String(err)); }
}

function pruneJobs(j) {
  const now = Date.now();
  j.items = j.items.filter((it) => {
    // Discard queued route jobs created by older versions.
    if (!it || it.kind === 'learning_path' || it.status !== 'pending') return false;
    if (it.kind === 'task_plan' && it.meta?.mode !== 'random') return false;
    if (it.kind === 'task_plan' && String(it.meta?.targetDate || '') < todayStr()) return false;
    const exp = Number(it.expireAt) || 0;
    return exp > now;
  }).slice(-JOB_MAX);
}

function submitJob(kind, payload) {
  const j = readJobs();
  pruneJobs(j);
  // 同一件事不重复挂：同 kind + 同 key 已经在队列里就复用
  const key = String(payload && payload.key || '').slice(0, 120);
  const dup = j.items.find((x) => x.kind === kind && x.key === key && x.status === 'pending');
  if (dup) return dup.id;
  j.seq += 1;
  const item = {
    id: 'j' + j.seq,
    kind,
    key,
    at: new Date().toISOString(),
    expireAt: Date.now() + (kind === 'task_plan' ? 48 * 3600 * 1000 : JOB_TTL_MS),
    status: 'pending',
    prompt: String((payload && payload.prompt) || '').slice(0, 6000),
    meta: (payload && payload.meta) || {},
  };
  j.items.push(item);
  writeJobs(j);
  log('JOB', kind, `${item.id}｜${key || '(无key)'}`);
  return item.id;
}

function validateAgentTaskItems(raw, maxCount, maxMinutes) {
  if (!Array.isArray(raw) || raw.length > maxCount) throw new Error(`items 必须是 0~${maxCount} 条任务的数组`);
  const seen = new Set();
  let total = 0;
  return raw.map((x) => {
    if (!x || typeof x !== 'object' || Array.isArray(x)) throw new Error('每条任务必须是对象');
    const text = String(x.text || '').replace(/\s+/g, ' ').trim().slice(0, 120);
    const est = Number(x.est);
    if (!text || !Number.isInteger(est) || est < 5 || est > 120) throw new Error('任务标题不能为空，预估时间须为 5~120 的整数');
    if (seen.has(text)) throw new Error('任务标题不能重复');
    if (total + est > maxMinutes) throw new Error(`任务总时长不能超过 ${maxMinutes} 分钟`);
    seen.add(text);
    total += est;
    return { text, est, why: String(x.why || '').slice(0, 160), src: 'agent' };
  });
}

function pendingJobs() {
  const j = readJobs();
  pruneJobs(j);
  writeJobs(j);
  return j.items.filter((x) => x.status === 'pending');
}

// agent 答完活：分类结果进缓存（下次同站直接准），说话就直接播出去
function answerJob(id, ans = {}) {
  const j = readJobs();
  pruneJobs(j);
  writeJobs(j);
  const it = j.items.find((x) => x.id === String(id));
  if (!it) return { ok: false, msg: '没这件活，可能已经过期了' };
  if (it.status !== 'pending') return { ok: false, msg: '这件活已经答过了' };

  if (it.kind === 'task_plan') {
    const meta = it.meta || {};
    const targetDate = String(meta.targetDate || '');
    const markStale = (msg) => {
      it.status = 'done';
      it.completedAt = new Date().toISOString();
      it.result = { stale: true };
      writeJobs(j);
      return { ok: true, msg, effect: 'stale' };
    };
    if (meta.mode !== 'random') return markStale('旧版整份任务计划已停用，未覆盖本地任务');
    if (TASK.autoDispatch?.enabled === false) return markStale('每日任务派发已暂停，随机任务未发布');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(targetDate)) return markStale('任务日期无效');

    const today = todayStr();
    const now = new Date();
    if (targetDate < today || targetDate > dateOffset(today, 1)
      || (targetDate === today && now.getHours() >= DAILY_RANDOM_CUTOFF_HOUR)) {
      const currentPlan = readDailyPlan(targetDate);
      if (currentPlan.randomJobId === it.id) expireDailyRandomTask(targetDate, now);
      return markStale('随机任务已过期，未发布');
    }

    let items;
    try {
      items = validateAgentTaskItems(ans.items, 1, DAILY_RANDOM_MAX_MIN);
      if (items.length !== 1) throw new Error('items 必须恰好包含一条随机任务');
    } catch (e) {
      return { ok: false, msg: String(e.message || e).slice(0, 160) };
    }
    const random = items[0];
    const plan = readDailyPlan(targetDate);
    if (plan.randomJobId && plan.randomJobId !== it.id) return markStale('已有更新的随机任务请求，旧结果未采用');
    if (plan.randomStatus === 'published') return markStale('当天随机任务已经发布，不重复添加');
    if (plan.randomStatus === 'expired') return markStale('随机任务已过期，未发布');
    if (plan.randomStatus === 'prepared') {
      if (plan.randomJobId === it.id) {
        it.status = 'done';
        it.completedAt = new Date().toISOString();
        writeJobs(j);
        return { ok: true, msg: '随机任务已备好，不重复处理', effect: 'prepared' };
      }
      return markStale('已有随机任务结果，旧结果未采用');
    }
    if (normalizedTaskText(random.text) === normalizedTaskText('学习30分钟')) {
      return { ok: false, msg: '随机任务不能重复固定的30分钟学习任务' };
    }
    if (plan.previousRandomText && normalizedTaskText(random.text) === normalizedTaskText(plan.previousRandomText)) {
      return { ok: false, msg: '随机任务不能与前一天重复，请换一个任务' };
    }

    const tasks = readTasks();
    if (hasLegacyTaskPlan(tasks, targetDate)) return markStale('当天已有旧版任务清单，随机任务未追加');
    if (tasks.date === targetDate && dailyTaskForRole(tasks.items, DAILY_RANDOM_ROLE)) {
      plan.randomStatus = 'published';
      plan.randomText = dailyTaskForRole(tasks.items, DAILY_RANDOM_ROLE).text;
      plan.randomJobId = it.id;
      plan.status = dailyPlanStatus(plan);
      writeDailyPlan(plan);
      return markStale('当天随机任务已经发布，不重复添加');
    }

    plan.randomItem = { text: random.text, est: random.est, why: random.why };
    plan.randomText = random.text;
    plan.randomStatus = 'prepared';
    plan.randomJobId = it.id;
    plan.randomPreparedAt = now.toISOString();
    plan.note = String(ans.note || '').slice(0, 160);
    plan.status = dailyPlanStatus(plan);
    writeDailyPlan(plan);

    if (targetDate === today) {
      const [hour, minute] = String((TASK.autoDispatch || TASK_DEFAULT.autoDispatch).time || '10:00').split(':').map(Number);
      const dispatchAt = (hour || 0) * 60 + (minute || 0);
      const fixedPublished = tasks.date === today && !!dailyTaskForRole(tasks.items, DAILY_FIXED_ROLE);
      if (fixedPublished || now.getHours() * 60 + now.getMinutes() >= dispatchAt) {
        const result = publishDailyTasks(today, now);
        if (!result.ok) return { ok: false, msg: result.msg || '随机任务暂时无法发布' };
      }
    }

    it.status = 'done';
    it.completedAt = new Date().toISOString();
    writeJobs(j);
    const latest = readDailyPlan(targetDate);
    log('JOB-ANSWER', 'task_plan', `${it.id}｜随机任务 ${latest.randomStatus}`);
    return {
      ok: true,
      msg: latest.randomStatus === 'published' ? '随机任务已追加' : '随机任务已备好，等待固定任务派发时间',
      effect: latest.randomStatus === 'published' ? 'appended' : 'prepared',
    };
  }

  if (it.kind === 'classify') {
    const tier = ['study', 'neutral', 'entertain'].includes(ans.tier) ? ans.tier : '';
    if (!tier) return { ok: false, msg: 'tier 只能是 study / neutral / entertain' };
    const db = readAgentVerdict();
    const host = String(it.meta.host || '');
    if (host) {
      db.hosts[host] = { tier, at: Date.now(), note: String(ans.note || '').slice(0, 160) };
      writeAgentVerdict(db);
    }
    it.status = 'done';
    writeJobs(j);
    log('JOB-ANSWER', 'classify', `${it.id}｜${host} → ${tier}`);
    return { ok: true, msg: `记下了：${host || '这个页面'} 属于 ${tier}`, effect: 'cached' };
  }

  if (it.kind === 'text') {
    const title = String(ans.title || '').slice(0, 40);
    const body = String(ans.body || '').slice(0, 220);
    if (!title && !body) return { ok: false, msg: '得给一句 title 或 body' };
    it.status = 'done';
    writeJobs(j);
    try {
      const s = sysLoad();
      pushMsg(s, { kind: 'say', tone: 'info', dedupe: '', title: title || '系统', body: body || '' });
      sysSave(s);
    } catch (err) { log('GUARD-WARN', '', (err && err.message) || String(err)); }
    log('JOB-ANSWER', 'text', `${it.id}｜${title}`);
    return { ok: true, msg: '已经替系统说出来了', effect: 'spoke' };
  }

  return { ok: false, msg: '不认识的活儿' };
}

// agent 判过的站点：按 host 记 6 小时，比 URL 级缓存更耐放
const AGENT_VERDICT_PATH = path.join(DATA_DIR, 'agentverdict.json');
const AGENT_VERDICT_TTL = 6 * 3600 * 1000;

function readAgentVerdict() {
  const d = readJson(AGENT_VERDICT_PATH, {});
  return { hosts: (d && typeof d.hosts === 'object' && d.hosts) || {} };
}

function writeAgentVerdict(d) {
  try { writeFileSync(AGENT_VERDICT_PATH, JSON.stringify(d, null, 2)); } catch (err) { log('GUARD-WARN', '', (err && err.message) || String(err)); }
}

// 给 pagebrain / brain 用的桥
async function agentBridge({ kind, input, prompt, maxTokens }) {
  if (kind === 'classify') {
    const url = String((input && input.url) || '');
    let host = '';
    try { host = new URL(url).hostname; } catch (err) { log('GUARD-WARN', '', (err && err.message) || String(err)); }
    if (host) {
      const db = readAgentVerdict();
      const hit = db.hosts[host];
      if (hit && Date.now() - Number(hit.at || 0) < AGENT_VERDICT_TTL) {
        return { tier: hit.tier };
      }
    }
    submitJob('classify', {
      key: 'c:' + (host || url.slice(0, 80)),
      prompt,
      meta: { host, url: url.slice(0, 300), title: String((input && input.title) || '').slice(0, 160) },
    });
    return null;    // 这次先信规则，agent 判完下次就准了
  }

  if (kind === 'text') {
    submitJob('text', {
      key: 't:' + String(prompt || '').slice(0, 60),
      prompt,
      meta: { maxTokens: Number(maxTokens) || 220 },
    });
    return null;    // 这轮不硬编，等 agent 来写
  }
  return null;
}

// 桥接注册：pagebrain 的 agent 模式靠这个把活递出去
setAgentBridge(agentBridge);

// ---------- 一键接入：把 MCP 直接写进各客户端的配置文件 ----------
//
// 只做三件事：备份原文件 → 只动 study-guard 这一项 → 落盘。
// 别的条目不碰，JSON 解析失败就一句不动（宁可没装上，也不能把人家的配置弄坏）

const MCP_NAME = 'study-guard';
const MCP_PATH = path.join(DIR, 'mcp.mjs');
const DSH_MCP_BEGIN = '# === StudyGuard MCP BEGIN ===';
const DSH_MCP_END = '# === StudyGuard MCP END ===';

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
  const env = { STUDYGUARD_TOKEN: AGENT.token, STUDYGUARD_URL: 'http://127.0.0.1:' + port };
  if (clientKey) env.STUDYGUARD_CLIENT = clientKey;
  return {
    command: 'node',
    args: [MCP_PATH],
    env,
  };
}

function mcpTomlBlock(port, clientKey) {
  const e = mcpEntry(port, clientKey);
  const q = (v) => JSON.stringify(String(v));   // JSON 字符串转义与 TOML 基本字面量兼容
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

// 把 TOML 里属于这个服务的所有段整段摘掉（主段 + .env 子段）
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
  } catch {
    return { ...t, status: 'missing', detail: '没找到配置文件' };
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
    try { cfg = JSON.parse(text || '{}'); } catch { return { ...t, status: 'broken', detail: '配置文件不是合法 JSON' }; }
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
    try { writeFileSync(t.file, next); } catch (e) {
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
    try { cfg = JSON.parse(text || '{}'); } catch {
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
      writeFileSync(t.file, JSON.stringify(cfg, null, 2));
    } catch (e) {
      return { ok: false, msg: '写入失败：' + e.message + '（备份在 ' + backup + '）' };
    }
    log('MCP-INSTALL', t.name, `${prev ? '更新' : '新增'} study-guard → ${t.file}`);
    return {
      ok: true, action: prev ? 'updated' : 'added', file: t.file, backup, name: t.name,
      msg: `${prev ? '已更新' : '已写入'} ${t.name}，重启客户端后生效`,
    };
  }

  // TOML：摘掉旧段再追加，避免出现两份 study-guard
  const had = new RegExp(`^\\s*\\[mcp_servers\\.${MCP_NAME}[^\\]]*\\]`, 'm').test(text);
  const next = stripTomlSections(text, `mcp_servers.${MCP_NAME}`) + '\n' + mcpTomlBlock(port, t.key) + '\n';
  if (next === text) return { ok: true, action: 'unchanged', file: t.file, name: t.name, msg: '本来就是最新配置，没改动' };
  try { copyFileSync(t.file, backup); } catch (e) { return { ok: false, msg: '备份失败，没敢写：' + e.message }; }
  try {
    writeFileSync(t.file, next);
  } catch (e) {
    return { ok: false, msg: '写入失败：' + e.message + '（备份在 ' + backup + '）' };
  }
  log('MCP-INSTALL', t.name, `${had ? '更新' : '新增'} study-guard → ${t.file}`);
  return {
    ok: true, action: had ? 'updated' : 'added', file: t.file, backup, name: t.name,
    msg: `${had ? '已更新' : '已写入'} ${t.name}，重启客户端后生效`,
  };
}

// ---------- 浏览器插件：一键安装 ----------
//
// 浏览器不允许程序替用户点「加载已解压的扩展程序」，所以这里把能自动的都自动掉：
// 拷到固定目录 → 按当前端口改 manifest → 打开扩展页 → 路径进剪贴板。
// 剩下最后一下由用户点；扩展一加载就发 hello，界面自动变成「已装好 · 正在上报」。
// 目录和桌面版 main.js 的 syncExtension 是同一个：%APPDATA%/study-guard/extension，
// 这样 portable 版每次解压到临时目录也不会让 Chrome 里加载的路径失效。

const EXT_SRC = path.join(DIR, 'extension');
const EXT_APPDATA = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
const EXT_DIR = process.env.GUARD_DATA_DIR && path.resolve(DATA_DIR) !== path.resolve(EXT_APPDATA, 'study-guard', 'data')
  ? path.join(DATA_DIR, 'extension')
  : path.join(EXT_APPDATA, 'study-guard', 'extension');
const EXT_FILES = ['manifest.json', 'bg.js', 'cs.js', 'popup.html', 'popup.js'];
let EXT_PING = null;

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
        // 用户级安装（没装到 Program Files 的那种）
        path.join(local, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      ],
    },
  ];
  return defs.map((b) => {
    const exe = b.exes.find((p) => { try { return existsSync(p); } catch { return false; } }) || '';
    return { key: b.key, name: b.name, page: b.page, exe, found: !!exe };
  });
}

function extHosts(port) {
  return [`http://127.0.0.1:${port}/*`, `http://localhost:${port}/*`];
}

// 生成「目标目录里应该有」的 manifest：在源码基础上补齐当前端口
function extManifestFor(port) {
  const m = JSON.parse(readFileSync(path.join(EXT_SRC, 'manifest.json'), 'utf8'));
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
      extension_pages: csp.replace(/connect-src\s+([^;]+)/i, (full, list) => {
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
  EXT_PING = {
    at: Date.now(),
    ver: String(ext.v || ''),
    port: Number(ext.port) || 0,
    browser: String(ext.b || ''),
  };
}

function extStatus(port) {
  const s = {
    dir: EXT_DIR, src: EXT_SRC, port: Number(port),
    browsers: extBrowsers(), version: '', pingAt: null, pingVer: '',
    status: 'absent', detail: '还没安装',
  };
  const missing = EXT_FILES.filter((f) => !existsSync(path.join(EXT_DIR, f)));
  if (missing.length) {
    s.detail = '还没安装（缺 ' + missing.join('、') + '）';
    return s;
  }
  let m;
  try { m = JSON.parse(readFileSync(path.join(EXT_DIR, 'manifest.json'), 'utf8')); }
  catch { s.status = 'broken'; s.detail = 'manifest.json 读不出来，点一下重新安装'; return s; }
  s.version = String(m.version || '');
  const hostsOk = extHosts(port).every((h) => (Array.isArray(m.host_permissions) ? m.host_permissions : []).includes(h));
  let cfgOk = false;
  try { cfgOk = Number(JSON.parse(readFileSync(path.join(EXT_DIR, 'config.json'), 'utf8')).port) === Number(port); } catch (err) { log('GUARD-WARN', '', (err && err.message) || String(err)); }
  const sameSrc = ['bg.js', 'cs.js', 'popup.html', 'popup.js'].every((f) => {
    try { return readFileSync(path.join(EXT_DIR, f), 'utf8') === readFileSync(path.join(EXT_SRC, f), 'utf8'); }
    catch { return false; }
  });
  if (!hostsOk || !cfgOk || !sameSrc) {
    s.status = 'stale';
    s.detail = '文件在，但和当前端口/版本对不上，点一下重新安装';
  } else if (EXT_PING && Date.now() - EXT_PING.at < 10 * 60 * 1000) {
    s.status = 'running';
    s.detail = '已装好 · 正在上报';
    s.pingAt = new Date(EXT_PING.at).toISOString();
    s.pingVer = EXT_PING.ver;
  } else {
    s.status = 'prepared';
    s.detail = '已准备好，还差在浏览器里加载一下';
  }
  return s;
}

// 桌面版每次启动会用源码覆盖扩展目录，可能把补好的端口冲掉。
// 守护起来时静默修一次，幂等，失败也不影响主流程。
function ensureExtFiles(port) {
  if (!existsSync(EXT_SRC) || !existsSync(path.join(EXT_DIR, 'manifest.json'))) return;
  try {
    const st = extStatus(port);
    if (st.status === 'stale') {
      writeFileSync(path.join(EXT_DIR, 'manifest.json'), JSON.stringify(extManifestFor(port), null, 2));
      writeFileSync(path.join(EXT_DIR, 'config.json'), JSON.stringify({ port: Number(port), note: '学习系统自动校正' }, null, 2));
    }
  } catch (err) { log('GUARD-WARN', '', (err && err.message) || String(err)); }
}

function copyToClip(text) {
  if (process.platform !== 'win32') return false;
  try {
    const c = spawn('clip.exe', [], { stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true });
    c.stdin.on('error', () => {});
    c.stdin.end(text);
    return true;
  } catch { return false; }
}

function openExtPage(t) {
  try {
    if (t && t.exe && existsSync(t.exe)) {
      const c = spawn(t.exe, [t.page], { detached: true, stdio: 'ignore', windowsHide: true });
      c.unref();
      return t.name + ' 扩展页已打开';
    }
    return '';   // 没找到浏览器，界面给手动地址
  } catch { return ''; }
}

function openExtDir() {
  if (!existsSync(EXT_DIR)) return false;
  try {
    const c = spawn('explorer.exe', [EXT_DIR], { detached: true, stdio: 'ignore', windowsHide: true });
    c.unref();
    return true;
  } catch { return false; }
}

function installExt(opts = {}) {
  const port = opts.port;
  const t = extBrowsers().find((b) => b.key === opts.target);
  if (!t) return { ok: false, msg: '不认识的浏览器' };
  if (!existsSync(EXT_SRC)) return { ok: false, msg: '找不到扩展源码：' + EXT_SRC };

  // 备份旧目录（只备份普通文件，不递归；这里放的全是我们自己生成的文件）
  let backup = '';
  if (existsSync(EXT_DIR)) {
    backup = EXT_DIR + '.bak-' + new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    try {
      mkdirSync(backup, { recursive: true });
      for (const f of readdirSync(EXT_DIR)) {
        const p = path.join(EXT_DIR, f);
        if (statSync(p).isFile()) copyFileSync(p, path.join(backup, f));
      }
    } catch (e) { return { ok: false, msg: '备份旧扩展失败，没敢写：' + e.message }; }
  }

  try {
    mkdirSync(EXT_DIR, { recursive: true });
    for (const f of EXT_FILES) copyFileSync(path.join(EXT_SRC, f), path.join(EXT_DIR, f));
    writeFileSync(path.join(EXT_DIR, 'manifest.json'), JSON.stringify(extManifestFor(port), null, 2));
    writeFileSync(path.join(EXT_DIR, 'config.json'), JSON.stringify({
      port: Number(port), installedAt: new Date().toISOString(), note: '由学习系统一键安装生成',
    }, null, 2));
  } catch (e) {
    return { ok: false, msg: '写扩展文件失败：' + e.message + (backup ? '（备份在 ' + backup + '）' : '') };
  }

  const opened = opts.open === false ? '' : openExtPage(t);
  const copied = opts.clip === false ? false : copyToClip(EXT_DIR);
  log('EXT-INSTALL', t.name, `目录 ${EXT_DIR} · 端口 ${port}${opened ? ' · 已打开扩展页' : ''}${copied ? ' · 路径已进剪贴板' : ''}`);
  return {
    ok: true, action: 'installed', dir: EXT_DIR, backup, browser: t.name, page: t.page,
    opened, copied, status: extStatus(port).status,
    msg: `扩展已放到 ${EXT_DIR}，端口已配成 ${port}。`
      + (opts.open === false ? '（按本次要求没有打开浏览器）'
        : (opened ? t.name + ' 扩展页已打开。' : '没找到浏览器，请自己打开 ' + t.page + '。'))
      + (copied ? '路径已复制，加载时直接 Ctrl+V。' : ''),
  };
}

// ---------- 系统：成长 / 随机 / 主动播报 ----------

// system.json 放在数据目录，和 config/state 同级
const sysLoad = () => readSys(DATA_DIR);
const sysSave = (s) => writeSys(DATA_DIR, s);

// 用背包里的道具。目前只有经验加成卡，用到一半再点会被拒绝
function useSystemItem(key = '') {
  const s = sysLoad();
  const k = String(key || '');
  const r = sysUseItem(s, k, Date.now(), {
    // 时间存单：学习分钟按当前比例折算成额度（惩罚期就是 1:0.5）
    addStudyMin: (min) => {
      const pr = penaltyRatioNow();
      const ex = exchangeRatioNow();
      const ratio = pr.active ? pr.dropTo : ex.ratio;
      const got = Math.max(0, Math.round((Number(min) || 0) * ratio));
      if (got > 0) { QUOTA2.addEarned(got); quotaAudit('earn_item', got, '道具：时间存单', { item: k }); }
      return got;
    },
    // 额度卡：直接进月度池
    addEarned: (min) => {
      const got = Math.max(0, Math.round(Number(min) || 0));
      if (got > 0) { QUOTA2.addEarned(got); quotaAudit('earn_item', got, '道具：额度卡', { item: k }); }
      return got;
    },
    // 抽奖券：再开一次箱
    openBox: () => sysOpenBox(s, readState(), '抽奖券'),
  });
  if (r.ok) {
    const meta = ITEM_META[k];
    pushMsg(s, {
      kind: 'item', tone: 'good', dedupe: '',
      title: meta ? `${meta.name}已使用` : '道具已使用',
      body: r.msg,
    });
    log('ITEM-USE', k, r.msg);
  }
  sysSave(s);
  return { ...sysSnapshot(), ok: r.ok, msg: r.msg };
}

// 检查经验加成卡是否到期。到期就播报一句「这一张值多少」，然后清掉
// 放在 sysSnapshot / sysGain / notifierTick 三处，谁先跑到谁结算
function sysSettleBoost(s) {
  const done = settleBoost(s);
  if (!done) return null;
  const extra = Math.max(0, done.gained - done.base);
  pushMsg(s, {
    kind: 'boost', tone: extra > 0 ? 'good' : 'info', dedupe: '',
    title: '双倍经验结束',
    body: extra > 0
      ? `这 ${BOOST_MINUTES} 分钟一共拿到 ${done.gained} 点经验，其中 ${extra} 点是加成多给的。`
      : `这 ${BOOST_MINUTES} 分钟没学到东西，加成卡白用了 —— 下次挑个真有时间的时候再点。`,
  });
  log('BOOST-END', '', `本次获得 ${done.gained} 点经验，加成贡献 ${extra} 点`);
  return done;
}

// 加经验 + 判升级 + 判成就，所有入口都走这里，保证三件事永远一致
// 双倍经验（经验加成卡）在这里乘，因为它是「经验」这一层的规则，不该散落在各处
function sysGain(s, exp, why = '') {
  sysSettleBoost(s);   // 先把手上的旧卡结算掉，别让过期的那张还挂着
  let ask = Math.max(0, Math.round(Number(exp) || 0));
  const b = boostState(s);
  if (b.active && ask > 0) ask = Math.round(ask * b.mult);

  const r = addExp(s, ask, todayStr(), SYS);

  // 累计进 boost 里，到期时才知道这一张卡到底值多少
  if (b.active && r.gained > 0 && s.boost) {
    s.boost.gained = (Number(s.boost.gained) || 0) + r.gained;
    s.boost.base = (Number(s.boost.base) || 0) + Math.round(r.gained / b.mult);
  }

  if (r.levelUp) {
    const t = titleOf(r.level);
    pushMsg(s, {
      kind: 'level', tone: 'good',
      title: `等级 ${r.from} → ${r.level} · ${t.name}`,
      body: t.nextName
        ? `还差 ${t.nextMin - r.level} 级到「${t.nextName}」。${why}`
        : `${why}已经是最高称号。`,
    });
    log('LEVEL-UP', '', `等级 ${r.from} → ${r.level}（${t.name}）${why ? '｜' + why : ''}`);
  }
  const fresh = [];
  for (const a of evalAchievements(s)) {
    fresh.push(a);
    pushMsg(s, { kind: 'achv', tone: 'good', title: '成就解锁 · ' + a.name, body: a.desc });
  }
  return { ...r, achievements: fresh.map((a) => ({ id: a.id, name: a.name, icon: a.icon, desc: a.desc })) };
}

// 开箱：奖品直接落到额度或背包
function sysOpenBox(s, st, reason = '') {
  const loot = rollLoot(SYS);
  s.counters.boxesOpened = (s.counters.boxesOpened || 0) + 1;
  let applied = '';
  if (loot.kind === 'minute') {
    st.taskMin = (st.taskMin || 0) + loot.value;
    writeState(st);
    applied = `额度 +${loot.value} 分钟`;
  } else if (loot.kind === 'item') {
    s.items[loot.item] = (s.items[loot.item] || 0) + (loot.n || 1);
    applied = '已放进背包';
  } else {
    applied = '什么都没抽到';
  }
  pushMsg(s, {
    kind: 'box', tone: loot.kind === 'none' ? 'info' : 'good',
    title: `开箱 · ${loot.name}`,
    body: `触发条件：${reason || '完成任务'}。结果：${applied}。`,
  });
  log('BOX', '', `${loot.name}｜${applied}`);
  return { ...loot, applied };
}

const TAUNTS = [
  { t: '今天的时间在流走', b: '额度是有限的，注意力也是。' },
  { t: '系统在看着', b: '你不需要向任何人解释，除了明天早上的自己。' },
  { t: '偷懒是可以的', b: '但它会以分钟的形式，从明天扣回来。' },
  { t: '提醒一下', b: '学习页面不计额度，娱乐页面双倍。别把两者搞混。' },
  { t: '记录清零不等人', b: '今天还没结束时，一切都还来得及。' },
  { t: '一个建议', b: '把最难的那件事放在最前面，剩下的都会变简单。' },
  { t: '叮', b: '这句话没有别的意思，只是让你知道系统还在。' },
  { t: '连击说明', b: '连续留下学习记录会延长连击，断一天就归零。' },
];

let notifyAt = 0;        // 规则层节流
let brainAt = 0;         // 上一次问模型的时间
let brainBusy = false;
let lastCandSig = '';
let lastSpokeAt = 0;     // 上一次真的说出口的时间
let brainHourStamp = -1;
let brainHourCount = 0;

// ---------- 候选事件 ----------
// 规则只判断「此刻有哪些事可能值得说」，说哪一件、用什么口气，交给人格层。
// 每条候选自带 fallback 文案：模型不可用时原样发出，行为和没接模型时完全一致。
function buildCandidates(ctx) {
  const { h, study, t, remainMin, totalMin, entMin, gameMin = 0, today, N, tDone, tTotal } = ctx;
  const out = [];
  const add = (o) => out.push(o);

  // 1) 上午还没开始
  if (h >= Number(N.morningHour ?? 10) && study.minutes === 0) {
    add({
      key: 'not_start',
      fact: `现在 ${h} 点，今天还没有学习记录，本月额度还剩 ${Math.round(remainMin)} 分钟`,
      dedupe: 'morning:' + today,
      fallback: {
        title: '今天还没有任何记录',
        body: `${h} 点了，今天还没有学习记录。本月额度还剩 ${Math.round(remainMin)} 分钟。`,
        tone: 'warn',
      },
    });
  }

  // 2) 过了中午还是 0
  if (h >= Number(N.noonHour ?? 14) && study.minutes === 0) {
    add({
      key: 'half_day_gone',
      fact: `已经 ${h} 点，学习仍是 0 分钟，今天过了一大半`,
      dedupe: 'noon:' + today,
      fallback: {
        title: '半天已经过去了',
        body: `${h} 点，今天还没有学习记录。如果计划今天学习，现在开始也来得及。`,
        tone: 'bad',
      },
    });
  }

  // 3) 晚上任务没动
  if (h >= Number(N.eveningHour ?? 20) && tTotal > 0 && tDone < tTotal) {
    add({
      key: 'task_miss',
      fact: `任务 ${tDone}/${tTotal}，还有 ${tTotal - tDone} 条没动，现在 ${h} 点，未完成的部分明天会变成扣减`,
      dedupe: 'evening:' + today,
      fallback: {
        title: `任务还差 ${tTotal - tDone} 条`,
        body: `${tDone}/${tTotal} 完成。未完成的部分，明天会以惩罚的形式回来。`,
        tone: 'warn',
      },
    });
  }

  // 4) 睡前还没有学习记录
  if (h >= Number(N.lateHour ?? 22) && study.minutes === 0) {
    add({
      key: 'day_miss',
      fact: `现在 ${h} 点，今天还没有学习记录，连击 ${study.streak || 0} 天`,
      dedupe: 'late:' + today,
      fallback: {
        title: '今天还没有学习记录',
        body: `今天还来得及留下一段学习记录。当前连击 ${study.streak || 0} 天。`,
        tone: 'info',
      },
    });
  }

  // 5) 娱乐页停留过久（每满一个周期再说一次）
  const warnMin = Number(N.entertainWarnMin ?? 25);
  const repMin = Math.max(5, Number(N.entertainRepeatMin ?? 30));
  if (entMin >= warnMin) {
    const bucket = Math.floor(entMin / repMin);
    add({
      key: 'entertain',
      fact: `娱乐页面停留 ${entMin} 分钟，这部分是双倍计费，本月额度只剩 ${Math.round(remainMin)} 分钟`,
      dedupe: `ent:${today}:${bucket}`,
      fallback: {
        title: `娱乐页面 ${entMin} 分钟`,
        body: entMin >= warnMin * 2
          ? `已经 ${entMin} 分钟了，这些是双倍计费的。本月额度只剩 ${Math.round(remainMin)} 分钟。`
          : `在娱乐类页面停留 ${entMin} 分钟。学习页面不计费，换个标签页就行。`,
        tone: entMin >= warnMin * 2 ? 'bad' : 'warn',
      },
    });
  }

  // 5.5) 本地游戏停留过久（双倍档，和浏览器娱乐页分开说）
  const gameWarn = Math.max(10, Number(CHARGE.gameWarnMin ?? 30));
  if (gameMin >= gameWarn) {
    const gbucket = Math.floor(gameMin / gameWarn);
    add({
      key: 'game_time',
      fact: `今天在游戏里待了 ${gameMin} 分钟，这部分是双倍计费（相当于 ${gameMin * 2} 分钟额度），本月额度只剩 ${Math.round(remainMin)} 分钟`,
      dedupe: `game:${today}:${gbucket}`,
      fallback: {
        title: `游戏 ${gameMin} 分钟 · 双倍计费`,
        body: gameMin >= gameWarn * 2
          ? `已经 ${gameMin} 分钟，折合 ${gameMin * 2} 分钟额度。本月剩 ${Math.round(remainMin)} 分钟，再打下去额度会继续减少。`
          : `游戏按 1 分钟扣 2 分钟额度，今天已经 ${gameMin} 分钟。本月剩 ${Math.round(remainMin)} 分钟额度。`,
        tone: gameMin >= gameWarn * 2 ? 'bad' : 'warn',
      },
    });
  }

  // 6) 额度见底
  const warnPct = Number(N.quotaWarnPct ?? 15);
  if (totalMin > 0 && remainMin > 0 && (remainMin / totalMin) * 100 <= warnPct) {
    add({
      key: 'quota_low',
      fact: `本月额度只剩 ${Math.round(remainMin)} 分钟，共 ${Math.round(totalMin)} 分钟，用完会直接关掉非白名单程序`,
      dedupe: 'qlow:' + today,
      fallback: {
        title: '本月额度快用完了',
        body: `本月只剩 ${Math.round(remainMin)} 分钟（共 ${Math.round(totalMin)}）。用完会直接关掉非白名单程序。`,
        tone: 'warn',
      },
    });
  }

  // 7) 连击要断
  if ((study.streak || 0) >= 3 && h >= 21 && study.minutes === 0) {
    add({
      key: 'streak_risk',
      fact: `连击 ${study.streak} 天，今天还没有学习记录，现在是 ${h} 点`,
      dedupe: 'streak:' + today,
      fallback: {
        title: `连击 ${study.streak} 天还没有更新`,
        body: '如果今天还计划学习，留下有效记录即可延续连击。',
        tone: 'warn',
      },
    });
  }

  return out;
}

// 把状态压成人格层看得懂的一小段
function buildView(ctx) {
  const { study, remainMin, totalMin, usedMin, entMin, gameMin = 0, tDone, tTotal, s } = ctx;
  const nowD = new Date();
  const hhmm = String(nowD.getHours()).padStart(2, '0') + ':' + String(nowD.getMinutes()).padStart(2, '0');
  const lv = levelFromExp(s.exp || 0);
  const ttl = titleOf(lv.level);
  const ss = study.sessions || [];
  const last = ss[ss.length - 1];
  const tail = (s.inbox || [])[(s.inbox || []).length - 1];

  return {
    clock: hhmm,
    weekday: nowD.getDay(),
    studyMin: study.minutes,
    taskDone: tDone,
    taskTotal: tTotal,
    usedMin: Math.round(usedMin ?? (totalMin - remainMin)),
    totalMin,
    remainMin,
    entertainMin: entMin,
    gameMin,
    level: lv.level,
    title: ttl.name,
    exp: lv.into != null ? lv.into : lv.total,
    need: lv.need,
    streak: study.streak || 0,
    sinceLearnMin: last ? Math.round((Date.now() - new Date(last.at).getTime()) / 60000) : -1,
    sinceSayMin: tail ? Math.round((Date.now() - new Date(tail.at).getTime()) / 60000) : -1,
    recent: (s.inbox || []).slice(-3).map((x) => x.title).reverse(),
  };
}

// 主动播报：20 秒最多检查一次。
// 规则层决定「现在有没有值得说的事」，人格层决定「说哪件、怎么说」。
// 模型不可用、关闭或超时，就退回候选自带的文案 —— 也就是旧版行为。
async function notifierTick(force = false, wait = false) {
  if (SYS.enabled === false) return [];
  const N = SYS.notify || {};
  if (N.enabled === false) return [];

  const now = Date.now();
  if (!force && now - notifyAt < 20000) return [];
  notifyAt = now;

  const nowD = new Date();
  const h = nowD.getHours();
  const qs = Number(N.quietStart ?? 23);
  const qe = Number(N.quietEnd ?? 7);
  const quiet = qs > qe ? (h >= qs || h < qe) : (h >= qs && h < qe);
  if (quiet && !force) return [];
  // Force is a deliberate manual request. For automatic candidates the check
  // before inference is only an optimization; the final gate decides again.
  const initial = force ? null : decisionSettings(STATE_DB, process.env);
  const inboxContext = () => {
    const settings = decisionSettings(STATE_DB, process.env);
    if (!settings.ok || settings.revision !== initial.revision || settings.previewEnabled !== initial.previewEnabled ||
        SYS.enabled === false || SYS.notify?.enabled === false) return { disabled: true };
    if (!settings.previewEnabled) return {};
    try { return { attentionCoherence: getAttentionCoherence() }; }
    catch { return { unavailable: true }; }
  };
  if (!force && !PROACTIVE.gateInbox('notifier', inboxContext()).delivered) return [];

  const today = todayStr();
  let s = sysLoad();
  sysSettleBoost(s);
  const st = readState();
  const study = readStudy();
  const t = readTasks();
  const quota = QUOTA2.summary();
  const totalMin = quota.totalMin;
  const remainMin = quota.remainMin;
  const sameDay = t.date === today;
  const tDone = sameDay ? t.done : 0;
  const tTotal = sameDay ? t.total : 0;
  const entMin = Math.round((st.entertainSec || 0) / 60);
  const gameMin = Math.round((st.gameSec || 0) / 60);
  const before = s.seq;

  const ctx = { h, study, t, usedMin: quota.usedMin, remainMin, totalMin, entMin, gameMin, today, N, tDone, tTotal, s };
  const all = buildCandidates(ctx);
  const fresh = all.filter((c) => !s.seen[c.dedupe]);

  const B = SYS.brain || DEFAULT_BRAIN;

  // 纯规则模式：没开人格层就完全按旧逻辑走
  let committed = false;
  const deliverCandidate = (candidate, message) => {
    if (force) return pushMsg(s, message);
    if (committed) return null;
    let item = null;
    const result = PROACTIVE.gateInbox(candidate?.key || 'idle', inboxContext(), () => {
      // An asynchronous model response may have raced a different inbox writer.
      const latest = sysLoad();
      const next = pushMsg(latest, message);
      if (!next) return 'duplicate';
      sysSettleBoost(latest);
      pruneSeen(latest);
      if (sysSave(latest) !== true) return false;
      committed = true;
      s = latest;
      item = next;
      return true;
    });
    if (result.dispatchAccepted && result.countable) recordDailyEmission(STATE_DB, process.env);
    return item;
  };

  const emitFallback = (pool) => {
    const list = (pool || fresh).slice(0, 1);   // 一轮只说一条，避免一次弹五个气泡
    let last = null;
    for (const c of list) {
      const m = deliverCandidate(c, {
        kind: 'sys',
        tone: c.fallback.tone,
        title: c.fallback.title,
        body: c.fallback.body,
        dedupe: c.dedupe,
      });
      if (m) last = m;
    }
    if (last) lastSpokeAt = Date.now();
    return last;
  };

  if (B.enabled === false) {
    emitFallback(fresh);
    if (force) { pruneSeen(s); sysSave(s); }
    return s.inbox.filter((x) => Number(x.id) > before);
  }

  // 没有新候选时（用户点了「说一句」，或者很久没开口）：
  // 优先重说今天真实发生过的事，比让它凭空发挥靠谱。
  const idleMs = (Number(B.idleHours) || 4) * 3600e3;
  const idleDue = lastSpokeAt > 0 && now - lastSpokeAt > idleMs && (study.minutes > 0 || tTotal > 0);

  let pool = fresh;
  if (!pool.length && (force || idleDue)) {
    if (all.length) {
      pool = all.slice(0, 4).map((c) => ({
        ...c,
        dedupe: c.dedupe + ':again',
        fact: c.fact + '（这件事今天已经提过，这次换个角度说，别再重复原话）',
      }));
    } else {
      const pick = TAUNTS[randomInt(0, TAUNTS.length)];
      pool = [{
        key: 'idle',
        fact: `此刻确实没有特别的事。可以把这个意思换个说法：${pick.t} —— ${pick.b}`,
        dedupe: '',
        fallback: { title: pick.t, body: pick.b, tone: 'sys' },
      }];
    }
  }

  // 既没有新候选，也没到「很久没说话」的时点，就不打扰
  if (!pool.length && !force && !idleDue) return [];

  // 节流：候选变了就立刻问；没变的话，隔 minGapSec 再问；force 无视节流
  const sig = pool.map((c) => c.key).join(',');
  const candChanged = !!sig && sig !== lastCandSig;
  lastCandSig = sig;

  const gapMs = Math.max(30, Number(B.minGapSec ?? 300)) * 1000;
  const hourKey = Math.floor(now / 3600e3);
  if (hourKey !== brainHourStamp) {
    brainHourStamp = hourKey;
    brainHourCount = 0;
  }
  const quotaOk = brainHourCount < Math.max(1, Number(B.maxPerHour) || 6);
  const canAsk = !brainBusy && quotaOk && (force || candChanged || now - brainAt >= gapMs);

  if (!canAsk) return [];

  const job = (async () => {
    brainBusy = true;
    brainAt = Date.now();
    try {
      const view = buildView(ctx);
      const r = await brainDecide({ view, cands: pool, pageCfg: PAGE, brain: B, force });

      if (!r.ok) {
        log('BRAIN-FALLBACK', '', (r.err || '模型不可用') + '，改用固定文案');
        emitFallback(pool);
        return;
      }
      if (!r.item) {
        // 模型判断此刻不必开口。它有权沉默 —— 这是「系统」和「播报器」的区别
        log('BRAIN-SILENT', '', `模型选择不说（${r.ms}ms）`);
        return;
      }

      brainHourCount += 1;
      const picked = pool.find((c) => c.key === (r.item.pick || '')) || pool[0];
      const m = deliverCandidate(picked, {
        kind: 'sys',
        tone: r.item.tone || 'info',
        title: r.item.title,
        body: r.item.body,
        dedupe: picked && picked.dedupe ? picked.dedupe : '',
      });
      if (m) {
        lastSpokeAt = Date.now();
        log('BRAIN-SAY', '',
          `${r.persona || B.persona}｜${r.ms}ms｜${r.model || ''}${r.retried ? '｜重写一次' : ''}`);
      } else {
        // 命中去重：这件事刚才说过了，标记已被占用，避免下一轮重复问模型
        log('BRAIN-DUP', '', '同一件事已经说过');
      }
    } catch (e) {
      log('BRAIN-ERR', '', String((e && e.message) || e));
      emitFallback(pool);
    } finally {
      brainBusy = false;
      if (force) { pruneSeen(s); sysSave(s); }
    }
  })();

  const result = job.then(() => s.inbox.filter((x) => Number(x.id) > before));

  // 后台轮询不等模型（一等就是一两秒，会把 4 秒一轮的采样拖乱）；
  // 走接口明确要「说了什么」时才等
  if (wait) return await result;
  result.catch(() => {});
  return [];
}

// 给页面用的成长汇总（含等级曲线，画图用）
function sysSnapshot() {
  const s = sysLoad();
  sysSettleBoost(s);      // 顺便把到期的加成卡结算掉，页面刷新就能看到结论
  sysSave(s);
  const base = sysSummaryOf(s, SYS);
  const curve = [];
  const top = Math.max(30, base.level + 3);
  let acc = 0;
  for (let lv = 1; lv <= top; lv++) {
    const need = expNeed(lv);
    curve.push({ level: lv, need, from: acc, title: titleOf(lv).name });
    acc += need;
  }
  return {
    ok: true,
    enabled: SYS.enabled !== false,
    ...base,
    persona: (SYS.brain || DEFAULT_BRAIN).persona,
    personaName: (PERSONAS[(SYS.brain || DEFAULT_BRAIN).persona] || PERSONAS.cold).name,
    brainOn: (SYS.brain || DEFAULT_BRAIN).enabled !== false,
    curve,
    nextLevelNeed: base.need,
    titles: TITLES,
    rules: {
      critChance: Number(SYS.crit?.chance) || 0,
      critMult: Number(SYS.crit?.mult) || 2,
      boxEvery: Number(SYS.boxEvery) || 0,
      perStudyMin: Number(SYS.exp?.perStudyMin) || 0,
      perTaskDone: Number(SYS.exp?.perTaskDone) || 0,
      perDayMet: Number(SYS.exp?.perDayMet) || 0,
      notify: { ...(SYS.notify || {}) },
      brain: { ...(SYS.brain || DEFAULT_BRAIN) },
    },
  };
}

// 页面改「系统」规则：只认这几个字段，其余忽略，避免把 config.json 写坏
function setSysConfig(body = {}) {
  const cur = cfg.system || {};
  const next = JSON.parse(JSON.stringify(cur));
  const clamp = (v, lo, hi, dflt) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : dflt;
  };

  if (body.enabled !== undefined) next.enabled = !!body.enabled;
  if (body.boxEvery !== undefined) next.boxEvery = Math.round(clamp(body.boxEvery, 0, 20, 3));
  if (body.crit && body.crit.chance !== undefined) {
    next.crit = { ...(next.crit || {}), chance: clamp(body.crit.chance, 0, 1, 0.15) };
  }
  if (body.notify) {
    const n = { ...(next.notify || {}) };
    const def = DEFAULT_SYS.notify;
    for (const k of ['enabled', 'taunt']) {
      if (body.notify[k] !== undefined) n[k] = !!body.notify[k];
    }
    for (const k of ['morningHour', 'noonHour', 'eveningHour', 'lateHour', 'quietStart', 'quietEnd']) {
      if (body.notify[k] !== undefined) n[k] = Math.round(clamp(body.notify[k], 0, 23, def[k]));
    }
    for (const k of ['entertainWarnMin', 'entertainRepeatMin', 'quotaWarnPct', 'tauntEveryMin']) {
      if (body.notify[k] !== undefined) n[k] = Math.round(clamp(body.notify[k], 1, 600, def[k]));
    }
    next.notify = n;
  }

  // 人格层：只改表达方式，不涉及任何数据权限
  if (body.brain) {
    const bb = body.brain;
    const b = { ...(cur.brain || {}) };
    if (bb.enabled !== undefined) b.enabled = !!bb.enabled;
    if (bb.persona && PERSONAS[bb.persona]) b.persona = bb.persona;
    for (const k of ['provider', 'protocol', 'baseUrl', 'model']) {
      if (bb[k] !== undefined) b[k] = String(bb[k] || '').trim();
    }
    if (bb.clearKey) b.apiKey = '';
    else if (bb.apiKey) b.apiKey = String(bb.apiKey);   // 留空表示沿用已存的 key
    for (const [k, lo, hi, d] of [
      ['timeoutMs', 3000, 60000, 20000],
      ['maxTokens', 60, 600, 200],
      ['minGapSec', 30, 3600, 300],
      ['idleHours', 1, 24, 4],
      ['maxPerHour', 1, 30, 6],
    ]) {
      if (bb[k] !== undefined) b[k] = Math.round(clamp(bb[k], lo, hi, d));
    }
    if (bb.temperature !== undefined) b.temperature = clamp(bb.temperature, 0, 1.5, 0.85);
    next.brain = b;
  }

  cfg.system = next;
  writeFileAtomic(CFG_PATH, JSON.stringify(cfg, null, 2), 'utf8');
  try { cfgStamp = statSync(CFG_PATH).mtimeMs; } catch (err) { log('GUARD-WARN', '', (err && err.message) || String(err)); }
  SYS = mergeSys(cfg.system);
  log('SYS-CFG', '', `成长 ${next.enabled === false ? '关' : '开'}｜开箱每 ${next.boxEvery ?? 3} 条｜播报 ${next.notify?.enabled === false ? '关' : '开'}`);
  return sysSnapshot();
}

// 立刻说一句：先跑规则，规则都不满足就随机来一句，保证有反馈。
// 界面按钮和 agent 的 say 工具都走这里，行为保持一致
async function sysSay() {
  reloadCfgIfChanged();
  // force + wait：一定开口，并且等它说完再返回
  return await notifierTick(true, true);
}

function hashPasswordSalted(pwd) {
  const salt = randomBytes(16).toString('hex');
  const derived = pbkdf2Sync(String(pwd || ''), salt, 100000, 32, 'sha256').toString('hex');
  return `pbkdf2$100000$${salt}$${derived}`;
}

function verifyPasswordHash(pwd, storedHash) {
  const s = String(storedHash || '');
  if (!s) return false;
  if (s.startsWith('pbkdf2$')) {
    const parts = s.split('$');
    if (parts.length !== 4) return false;
    const iters = Math.max(10000, Math.min(500000, Number(parts[1]) || 100000));
    const expected = Buffer.from(parts[3], 'hex');
    const actual = pbkdf2Sync(String(pwd || ''), parts[2], iters, expected.length, 'sha256');
    return expected.length === actual.length && timingSafeEqual(expected, actual);
  }
  // 兼容旧版 SHA-256 哈希
  const expected = Buffer.from(s, 'hex');
  const actual = createHash('sha256').update(String(pwd || ''), 'utf8').digest();
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

// 设置密码（不退出进程的版本，agent 要能调）
function setPassword(pwd) {
  const p = String(pwd || '');
  if (p.length < 4) return { ok: false, msg: '密码至少 4 位' };
  cfg.passwordHash = hashPasswordSalted(p);
  writeFileAtomic(CFG_PATH, JSON.stringify(cfg, null, 2), 'utf8');
  try { cfgStamp = statSync(CFG_PATH).mtimeMs; } catch (err) { log('GUARD-WARN', '', (err && err.message) || String(err)); }
  log('PASS-SET', '', '密码已更新（值不记录）');
  return { ok: true, msg: '密码已设置' };
}

let devFailCount = 0;
let devLockoutUntil = 0;

function devStatus() {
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
    // 若仍为旧版无盐 SHA-256，校验通过后自动升级为加盐 PBKDF2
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
  cfg.developer = { ...(cfg.developer || {}), quotaPaused: !!paused };
  writeFileAtomic(CFG_PATH, JSON.stringify(cfg, null, 2), 'utf8');
  try { cfgStamp = statSync(CFG_PATH).mtimeMs; } catch (err) { log('GUARD-WARN', '', (err && err.message) || String(err)); }
  if (paused) QUOTA2.startPause({ durationMin: 0, scope: 'consume', reason: 'dev_pause' });
  else QUOTA2.endPause({ scope: 'consume' });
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
  const before = QUOTA2.summary();
  const after = QUOTA2.resetPool({ reason: 'dev_month_reset' });
  const clearedMobileRows = MOBILE.resetAccounting(monthKeyOf());
  const st = readState();
  st.usedSec = 0;
  writeState(st);
  quotaAudit('reset_quota', 0, `开发重置本月额度｜epoch ${before.epoch || 1}→${after.epoch || 1}｜重置前剩余 ${before.remainMin} 分｜手机账本 ${clearedMobileRows} 行`);
  log('DEV-QUOTA-MONTH-RESET', '', `本月额度重置：epoch ${before.epoch || 1}→${after.epoch || 1}｜剩余 ${before.remainMin} → ${after.remainMin} 分；手机账本清零 ${clearedMobileRows} 行`);
  return {
    ok: true,
    msg: `本月额度已重置，当前可用 ${after.remainMin} 分钟；手机本月已扣记录已清零`,
    summary: after,
    clearedMobileRows,
  };
}

function resetDeveloperTasksAndAchievements() {
  if (devUnlockedUntil <= Date.now()) return { ok: false, msg: '开发权限已锁定，请重新解锁' };
  const st = readState();
  st.taskMin = 0;
  st.extraTask = 0;
  writeState(st);
  writeTasks({ date: todayStr(), total: 0, done: 0, syncedAt: '', items: [], pushedAt: '', pushedBy: '', note: '' });
  try { unlinkSync(TASK_PLAN_PATH); } catch (err) { log('GUARD-WARN', '', (err && err.message) || String(err)); }
  resetSys(DATA_DIR);
  log('DEV-TASK-GROWTH-RESET', '', '清空任务与成长成就数据');
  return { ok: true, msg: '任务、任务奖励、经验、等级、成就和道具已清空；学习记录保留' };
}

// ---------- 系统调用 ----------

function listProcs() {
  return new Promise((resolve) => {
    execFile('tasklist', ['/FO', 'CSV', '/NH'], { maxBuffer: 32 * 1024 * 1024, windowsHide: true },
      (err, stdout) => {
        if (err) return resolve([]);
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

// 常驻单 PowerShell 采样 Worker（避免每轮冷启动 powershell.exe + 重复编译 Win32 P/Invoke）
let probeWorker = null;
let probeBuf = '';
let probeQueue = [];
let probeActive = null;

function disposeProbeWorker() {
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

process.once('exit', disposeProbeWorker);

function flushProbeQueue() {
  if (probeActive || !probeQueue.length) return;
  if (!probeWorker || probeWorker.exitCode !== null || probeWorker.killed) {
    probeWorker = spawn(
      'powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', PROBE, '-Loop'],
      { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] },
    );
    probeWorker.unref();
    probeWorker.stdout.setEncoding('utf8');
    probeWorker.stdout.on('data', (chunk) => {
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
    probeWorker.on('error', (err) => {
      log('PROBE-WORKER', '', (err && err.message) || String(err));
      disposeProbeWorker();
    });
    probeWorker.on('exit', () => {
      if (probeWorker) disposeProbeWorker();
    });
  }
  const next = probeQueue.shift();
  probeActive = next;
  next.timer = setTimeout(() => {
    log('PROBE-TIMEOUT', next.what, 'persistent worker timed out');
    disposeProbeWorker();
  }, 15000);
  try {
    probeWorker.stdin.write(`${next.what}\n`);
  } catch (err) {
    log('PROBE-WRITE', '', (err && err.message) || String(err));
    disposeProbeWorker();
  }
}

function runProbe(what) {
  return new Promise((resolve) => {
    if (!existsSync(PROBE)) return resolve(null);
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

// 把「自己 + 祖先链」的进程名加进保护名单
async function buildProtect() {
  const rows = await runProbe('tree');
  if (!Array.isArray(rows)) return;
  const map = new Map(rows.map((r) => [r.id, r]));
  let cur = process.pid;
  for (let i = 0; i < 12; i++) {
    const n = map.get(cur);
    if (!n) break;
    PROTECT_NAMES.add(norm(n.name));
    if (!n.ppid || n.ppid === cur) break;
    cur = n.ppid;
  }
}

// ---------- 进程树 ----------

// 界面加白 / 取消加白：写入 config.json，守护会在下一轮自动重载
function setWhitelist(key, allow) {
  const orig = (cfg.whitelist || []).map((x) => String(x));
  const names = new Set(orig.map(norm).filter(Boolean));
  const paths = (cfg.whitelistPaths || []).map((x) => String(x).toLowerCase());

  const group = lastGroups.find((g) => g.key === key);
  if (!group) return { ok: false, msg: '应用已不在运行列表里，刷新后再试' };

  const groupNames = group.procs.map((p) => norm(p.name)).filter(Boolean);
  let list = orig;

  if (allow) {
    list = orig.slice();
    for (const n of groupNames) {
      if (!names.has(n)) { list.push(n); names.add(n); }
    }
  } else {
    const drop = new Set(groupNames);
    list = orig.filter((x) => !drop.has(norm(x)));
  }

  // 目录型应用：一并写路径前缀，避免子进程换名后漏掉
  if (key.startsWith('d:')) {
    const dir = key.slice(2) + '\\';
    const isWin = dir.startsWith(WIN_DIR);
    if (!isWin) {
      if (allow) { if (!paths.includes(dir)) paths.push(dir); }
      else { const i = paths.indexOf(dir); if (i >= 0) paths.splice(i, 1); }
    }
  }

  cfg.whitelist = list;
  cfg.whitelistPaths = paths;
  writeFileAtomic(CFG_PATH, JSON.stringify(cfg, null, 2), 'utf8');
  try { cfgStamp = statSync(CFG_PATH).mtimeMs; } catch (err) { log('GUARD-WARN', '', (err && err.message) || String(err)); }
  buildLists();
  log(allow ? 'UI-ALLOW' : 'UI-DENY', group.label, `${group.procs.length} 个进程`);
  return { ok: true, label: group.label, allow };
}

let lastGroups = [];

// ---------- 改名检测（黑名单模式用） ----------

const renamedSeen = new Set();

function detectRenamed(rows, skipPids) {
  const hits = [];
  for (const r of rows) {
    const p = String(r.path || '');
    if (!p) continue;
    const lower = p.toLowerCase();
    if (lower.startsWith(WIN_DIR)) continue;
    const base = norm(r.name);
    if (MATCH.has(base)) continue;
    if (skipPids && skipPids.has(r.id)) continue;
    if (MATCH_KEYS.some((k) => k.length >= 4 && (base.includes(k) || k.includes(base)))) continue;

    const hay = [r.name, r.orig, r.prod, r.comp].map((x) => String(x || '').toLowerCase()).join(' ');
    const key = KEYWORDS.find((k) => k.length >= 4 && hay.includes(k));
    if (!key) continue;

    hits.push({ name: r.name, pid: r.id, app: MATCH.get(key) || key, path: p, first: !renamedSeen.has(lower) });
    renamedSeen.add(lower);
  }
  return hits;
}

// ---------- 锁窗 ----------

function openLockWindow(appName, opts = {}) {
  return new Promise((resolve) => {
    const args = [
      '-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden',
      '-File', LOCKWIN, '-AppName', appName,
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

// ---------- 黑名单模式 ----------

let busy = false;
const cooldown = new Map();
let lastTreeAt = 0;
let lastRenamedAt = 0;

async function collectHits(forceTree) {
  const now = Date.now();
  const procs = await listProcs();
  if (!procs.length) return { hits: [], tree: null };

  let hits = [];
  for (const p of procs) {
    const k = norm(p.name);
    const app = MATCH.get(k);
    if (app) hits.push({ pid: p.pid, name: p.name, app, why: 'name' });
  }

  let tree = null;
  if (forceTree || hits.length || now - lastTreeAt > TREE_EVERY) {
    const rows = await runProbe('tree');
    lastTreeAt = Date.now();
    if (Array.isArray(rows) && rows.length) {
      tree = buildTree(rows);
      const have = new Set(hits.map((h) => h.pid));
      for (const r of rows) {
        if (have.has(r.id)) continue;
        const app = blockedAncestor(tree, r.id);
        if (app) {
          hits.push({ pid: r.id, name: r.name, app, why: 'parent' });
          have.add(r.id);
        }
      }
      const extra = [];
      for (const h of hits) {
        for (const d of descendantsOf(tree, h.pid)) {
          if (have.has(d)) continue;
          const node = tree.byId.get(d);
          extra.push({ pid: d, name: node ? node.name : String(d), app: h.app, why: 'child' });
          have.add(d);
        }
      }
      hits = hits.concat(extra);
    }
  }

  if (DETECT_RENAMED && now - lastRenamedAt > RENAMED_EVERY) {
    lastRenamedAt = Date.now();
    const rows = await runProbe('renamed');
    if (Array.isArray(rows) && rows.length) {
      const skip = new Set(hits.map((h) => h.pid));
      for (const r of detectRenamed(rows, skip)) {
        hits.push({ pid: r.pid, name: r.name, app: r.app, why: 'renamed', path: r.path, first: r.first });
      }
    }
  }

  const byPid = new Map();
  for (const h of hits) if (!byPid.has(h.pid)) byPid.set(h.pid, h);
  return { hits: [...byPid.values()], tree };
}

async function lockScan() {
  if (busy) return;
  reloadCfgIfChanged();
  const now = Date.now();
  const inFocus = readFocusUntil() > now;
  if (!inFocus && readPauseUntil() > now) return;

  const { hits } = await collectHits(false);
  if (!hits.length) return;

  const hitApps = [...new Set(hits.map((h) => h.app))];
  if (MODE === 'warn' || !cfg.passwordHash) {
    for (const h of hits) {
      if (h.why === 'renamed' && !h.first) continue;
      log('WARN', h.app, `${h.name} PID ${h.pid}${h.why === 'renamed' ? ' 疑似改名' : ''}`);
    }
    if (!cfg.passwordHash) console.log('   ↑ 未设置密码，仅记录不拦截。执行 node guard.mjs --setpass 密码 后生效');
    return;
  }

  const coolMs = inFocus ? 300000 : 10000;
  const fresh = hitApps.filter((a) => now - (cooldown.get(a) || 0) > coolMs);
  if (!fresh.length) return;

  busy = true;
  for (const a of hitApps) cooldown.set(a, now);
  try {
    const pids = [...new Set(hits.map((h) => h.pid))];
    const kr = await killAll(pids);
    const renameNote = hits.some((h) => h.why === 'renamed') ? '｜含改名绕过' : '';
    log(inFocus ? 'FOCUS-KILL' : 'BLOCKED', hitApps.join('、'), `结束 ${kr.ok}/${kr.total} 个进程${renameNote}${kr.fail ? "｜失败:" + kr.firstErr : ""}`);
    if (inFocus) return;

    const st = readState();
    const over = MAX_PER_DAY >= 0 && st.unlocks >= MAX_PER_DAY;
    await sleep(250);
    const r = await openLockWindow(hitApps.join('、'), { blocked: over ? Math.max(1, st.unlocks) : 0 });
    if (r.code === 0) {
      writeFileSync(UNLOCK_PATH, JSON.stringify({
        until: new Date(Date.now() + UNLOCK_MIN * 60000).toISOString(),
        minutes: UNLOCK_MIN,
        at: new Date().toISOString(),
      }, null, 2));
      st.unlocks += 1;
      writeState(st);
      log('UNLOCKED', hitApps.join('、'), `${UNLOCK_MIN} 分钟（今日第 ${st.unlocks} 次）`);
    } else if (r.code === 3) {
      log('LIMIT-HIT', hitApps.join('、'), `今日已解锁 ${st.unlocks} 次`);
    } else if (r.code === 2 || r.out === 'NO_PASS') {
      log('NO-PASSWORD', hitApps.join('、'), '未设置密码');
    } else {
      log('DENIED', hitApps.join('、'), '密码错误或已取消');
    }
  } finally {
    busy = false;
  }
}

// ---------- 额度模式 ----------

let lastTick = 0;
let quotaWinAt = 0;

async function snapshot() {
  const raw = await runProbe('snap');
  if (!raw || !Array.isArray(raw.procs)) return null;
  const rows = raw.procs.map((p) => {
    const why = classify(p, { protectNames: PROTECT_NAMES, allowNames: ALLOW_NAMES, allowPaths: ALLOW_PATHS, autoSystem: AUTO_SYSTEM, winDir: WIN_DIR, systemNames: SYSTEM_NAMES });
    return { ...p, pid: p.id, counting: why !== null, why: why || '' };
  });
  return { idleMs: Number(raw.idle) || 0, rows };
}

// ---------- 有效分钟接线 ----------
// 判定「本轮有没有真实输入」：probe 每轮报一个 idleMs（系统级连续空闲时长）。
// 两轮之间按过键，这个数会掉下来；一直没动就一路上涨。比模拟鼠标可靠。
let lastIdleMs = -1;
let lastQ2Flush = 0;
let lastStudyTelemetry = { learning: false, source: 'none', fgApp: '', updatedAt: 0 };
function detectInput(snap) {
  const idle = Math.max(0, Number(snap && snap.idleMs) || 0);
  let has = false;
  if (lastIdleMs >= 0 && idle < lastIdleMs - 150) has = true;
  if (idle <= 1000) has = true;          // 就在操作
  lastIdleMs = idle;
  return has;
}

let validSettling = false;
// 把攒下的有效秒换成额度。平时每 5 分钟结算一次，收尾时 force 到 1 分钟。
// 走 addStudy 是为了让经验 / 成就 / 连击跟以前同一套口径。
function settleValidStudy(force = false) {
  if (validSettling) return null;
  const sum = VALIDT.summary();
  const openBucketActiveSec = force && typeof VALIDT.state === 'function'
    ? Number((VALIDT.state()?.bucket || {}).activeSec) || 0
    : 0;
  if (sum.pendingSec < (force ? 60 : 300) && !(force && openBucketActiveSec >= 30)) return null;
  validSettling = true;
  try {
    const sec = VALIDT.settle({ forceClose: force, wholeMinutes: true });
    if (sec <= 0) return null;
    const min = sec / 60;
    const r = addStudy(min, '有效分钟自动结算', 'auto');
    log('VALID-SETTLE', '', `有效 ${Math.round(sec / 60 * 10) / 10} 分 → 兑换 +${r.earnedNow || 0} 分｜本月剩 ${QUOTA2.remainMin()} 分`);
    return r;
  } finally {
    validSettling = false;
  }
}

async function quotaScan(report = false) {
  if (busy) return null;
  reloadCfgIfChanged();
  const now = Date.now();
  const snap = await snapshot();
  if (!snap) {
    if (report) console.log('采样失败：probe.ps1 没有返回数据（检查文件编码是否为 UTF-8 带 BOM）');
    return null;
  }

  const counting = snap.rows.filter((r) => r.counting);
  const st = readState();
  const totalSec = totalSecOf(st);

  if (report) {
    console.log(`窗口进程 ${snap.rows.length} 个｜计额度 ${counting.length} 个｜已空闲 ${Math.round(snap.idleMs / 1000)} 秒`);
    const pg = readPage();
    if (pg) {
      console.log(`当前页面 ${pg.host || '(未知)'}｜${pg.tier}（${pg.layer}）｜${pg.fresh ? pg.ageSec + ' 秒前' : '已过期'}｜${(pg.title || '').slice(0, 40)}`);
    } else {
      console.log('当前页面 无上报（扩展没装或守护重启后还没打开网页）');
    }
    for (const r of snap.rows) {
      const tag = r.counting ? '计额度' : '  放行';
      const w = r.counting ? weightOf(r) : 0;
      console.log(`  ${tag}  ${String(r.name).padEnd(24)} ${r.counting ? `×${w} (${r.why})` : ''}`);
    }
    return { snap, st, totalSec };
  }

  const dt = lastTick ? Math.min((now - lastTick) / 1000, INTERVAL / 1000 + 5) : 0;
  lastTick = now;

  const paused = readPauseUntil() > now;
  const developerPaused = !!(cfg.developer && cfg.developer.quotaPaused);
  const focused = readFocusUntil() > now;
  const idle = IDLE_SKIP_MS > 0 && snap.idleMs >= IDLE_SKIP_MS;

  const mult = pageMultiplierOf(counting);
  if (counting.length && dt > 0 && !paused && !developerPaused && !idle) {
    let dirty = false;
    if (mult > 0) {
      st.usedSec += dt * mult;
      // 同步进月度池：池里的 used 实时累加，跨天时就不用再汇总一次
      QUOTA2.consumeSec(dt * mult);
      dirty = true;
      const nowPub = Date.now();
      if (nowPub - (globalThis.__sgLastQuotaPublishMs || 0) >= 15_000) {
        globalThis.__sgLastQuotaPublishMs = nowPub;
        MOBILE.publishQuota().catch(error => HEALTH.recordError('mobile', error, '额度发布'));
      }
    }
    // 娱乐/游戏各自单独记「今天在双倍档待了多久」，播报规则要用。
    // 浏览器娱乐页和本地游戏分开统计，界面上才能说清是哪种在烧额度。
    if (counting.some(isChargeGame)) {
      st.gameSec = (Number(st.gameSec) || 0) + dt;
      dirty = true;
    }
    const pgMult = pageMultiplierOf(counting.filter((r) => isBrowserProc(r.name, PAGE)));
    if (pgMult >= 2) {
      st.entertainSec = (st.entertainSec || 0) + dt;
      dirty = true;
    }
    // 每轮都落盘：不写的话下一轮 readState 会读到旧值，累计时间就丢了
    if (dirty) writeState(st);
    // ponytail: 月度池最多延迟 20 秒落盘；状态文件逐轮写入，避免每 4 秒重复写账本。
    if (dirty && now - lastQ2Flush > 20000) { QUOTA2.flush(); lastQ2Flush = now; }
  }

  // ---- 有效分钟：v2 的兑换来源 ----
  // 「在学」= 学习页在前台、专注会话/专注模式（无计费分心进程）、或前台学习/开发/阅读应用；
  // 若已接入本地视觉感知/毫米波在座雷达且确认宿主在座、无违规娱乐进程、未刷手机，支持「纸质书/手写演算」离线在座有效续计。
  const chargeable = counting.filter((r) => weightOf(r) > 0);
  if (paused || dt <= 0 || now - lastDesktopSample > INTERVAL + 5000) entertainmentSec = 0;
  lastDesktopSample = now;
  if (dt > 0 && !paused) {
    const foreground = snap.rows.find(row => row.fg);
    const cpg = foreground && isBrowserProc(foreground.name, PAGE) ? readPage(foreground.name) : null;
    const activeSessionNow = GROWTH.loadQuests().activeSession || null;
    const fusedNow = SENSOR_BUS.fuse();
    const hasPhysicalSensor = fusedNow.presence.sources.some((id) => id !== 'pc-os');
    const studyCtx = evaluateStudyContext({
      rows: snap.rows,
      chargeable,
      page: cpg,
      cliFocused: focused,
      activeSession: activeSessionNow,
      idle,
      hasPhysicalSensor,
      physicalPresent: fusedNow.presence.present === true,
      mobileEntertainSec: fusedNow.mobileEntertainSec || 0,
      studyApps: Array.isArray(STUDY.apps) ? STUDY.apps : null,
      nowMs: now,
    });
    const { learning, pageActive, physicalDeskStudy } = studyCtx;
    lastStudyTelemetry = {
      learning,
      source: studyCtx.source || 'none',
      fgApp: studyCtx.fgApp || '',
      updatedAt: now,
    };
    const hasInput = detectInput(snap) || physicalDeskStudy;

    if (learning) {
      st.studyRealSec = (Number(st.studyRealSec) || 0) + dt;
      writeState(st);
    }

    VALIDT.tick({ dtSec: dt, hasInput, pageActive, learning, maxGapMs: INTERVAL + 5000 });
    if (!learning && !focused && !developerPaused && !idle && !activeSessionNow && !activeMobileFocus(now)) {
      observeBrowserEntertainment(cpg, foreground?.name);
    }
    if (learning) settleValidStudy(false);
    else if (VALIDT.summary().pendingSec >= 60) settleValidStudy(true);
    entertainmentSec = !learning && !focused && !developerPaused && !idle && counting.some(row => row.fg && isChargeGame(row))
      ? entertainmentSec + dt : 0;
    if (entertainmentSec >= 180) {
      entertainmentSec = 0;
      try {
        if (STATE_DB.getJson('desktop-experiments', false) === true && ARCHIVE.enabled() &&
            GROWTH.getProfile().rules?.autopilot !== false && !activeMobileFocus(now) &&
            !attentionVeto(attentionBudget(readAttentionPolicy(STATE_DB, now), PROACTIVE.attentionUsage(now), now),
              decisionContext(now, { reminder: true }))) runAutoExperiment('desktop');
      } catch (error) { HEALTH.recordError('evolution', error, '桌面干预'); }
    }
  }

  const remain = totalSec - st.usedSec;

  // 专注：不管额度，非白名单一律杀
  if (focused) {
    if (counting.length) {
      const pids = counting.map((r) => r.pid);
      const kr = await killAll(pids);
      log('FOCUS-KILL', counting.slice(0, 5).map((r) => r.name).join('、'), `结束 ${kr.ok}/${kr.total} 个进程${kr.fail ? "｜失败:" + kr.firstErr : ""}`);
    }
    notifierTick().catch(() => {});
    return { st, remain };
  }

  if (developerPaused) {
    notifierTick().catch(() => {});
    return { st, remain };
  }

  // 额度用完：gentle（温和模式）仅提醒不强杀；balanced/strict 杀掉计额度进程
  const constraintLevel = (() => {
    try { return (GROWTH.getProfile().rules || {}).constraintLevel || 'balanced'; } catch { return 'balanced'; }
  })();
  if (remain <= 0 && chargeable.length) {
    if (constraintLevel === 'gentle') {
      try {
        const s = sysLoad();
        pushMsg(s, {
          kind: 'quota', tone: 'warn', dedupe: 'qgentle:' + todayStr(),
          title: '本月娱乐预算已用完（温和模式）',
          body: '当前为温和模式，未强制结束应用。建议推进一条主线任务兑换新预算。',
        });
        sysSave(s);
      } catch (error) {
        console.warn('[feynman] question generation failed; using fallback question', error);
      }
      notifierTick().catch(() => {});
      return { st, remain };
    }
    busy = true;
    try {
      const pids = chargeable.map((r) => r.pid);
      const kr = await killAll(pids);
      log('QUOTA-HIT', chargeable.slice(0, 5).map((r) => r.name).join('、'),
        `已用 ${mins(st.usedSec)} 分 / 共 ${mins(totalSec)} 分，结束 ${kr.ok}/${kr.total} 个进程${kr.fail ? "｜失败:" + kr.firstErr : ""}`);

      // 系统播报：额度归零是今天最重的一条消息，一定要留下
      try {
        const s = sysLoad();
        pushMsg(s, {
          kind: 'quota', tone: 'bad', dedupe: 'qhit:' + todayStr(),
          title: '本月额度已用完',
          body: `本月可用额度已用完，已结束 ${kr.ok} 个程序。现在只能开白名单里的应用，或者学习换额度。`,
        });
        sysSave(s);
      } catch (err) { log('GUARD-WARN', '', (err && err.message) || String(err)); }

      if (cfg.passwordHash && now - quotaWinAt > 60000) {
        quotaWinAt = now;
        await sleep(200);
        const monthly = QUOTA2.summary();
        const r = await openLockWindow('本月额度已用完', {
          quota: true,
          usedMin: monthly.usedMin,
          totalMin: monthly.totalMin,
          bonus: BONUS_MIN,
        });
        if (r.code === 0 && BONUS_MIN > 0) {
          const s2 = readState();
          s2.bonusMin += BONUS_MIN;
          writeState(s2);
          QUOTA2.addBonusMin(BONUS_MIN);   // 加时进月度池，不是只加今天
          quotaAudit('bonus', BONUS_MIN, '密码加时');
          log('QUOTA-BONUS', '', `密码通过，月度额度 +${BONUS_MIN} 分钟`);
        } else if (r.code === 3) {
          log('QUOTA-LIMIT', '', '密码错误次数过多');
        } else {
          log('QUOTA-DENIED', '', '未加时');
        }
      }
    } finally {
      busy = false;
    }
  }

  notifierTick().catch(() => {});

  return { st, remain };
}

// ---------- 本地界面服务 ----------
const HOST3_HTML = path.join(DIR, 'host3.html');
let uiCache = { at: 0, data: null };

function groupState(g) {
  const byWhite = g.procs.some((p) => ALLOW_NAMES.has(norm(p.name)))
    || g.procs.some((p) => p.path && ALLOW_PATHS.some((w) => p.path.toLowerCase().startsWith(w)));
  if (byWhite) return 'whitelist';

  const bySys = g.procs.every((p) => {
    const pth = String(p.path || '').toLowerCase();
    const n = norm(p.name);
    if (PROTECT_NAMES.has(n)) return true;
    if (!AUTO_SYSTEM) return false;
    return (pth && pth.startsWith(WIN_DIR)) || SYSTEM_NAMES.has(n);
  });
  return bySys ? 'system' : 'count';
}

async function uiSnapshot(force = false) {
  const now = Date.now();
  if (!force && uiCache.data && now - uiCache.at < 2000) return uiCache.data;

  const snap = await snapshot();
  if (!snap) return null;

  lastGroups = groupApps(snap.rows, WIN_DIR);
  const st = readState();
  const quota2 = QUOTA2.summary();
  const totalSec = quota2.totalMin * 60;

  const data = {
    ts: now,
    mode: MODE,
    date: st.date,
    usedSec: Math.round(st.usedSec),
    dailyUsedSec: Math.round(st.usedSec),
    totalSec,
    remainSec: quota2.remainSec,
    bonusMin: st.bonusMin,
    studyMin: st.studyMin,
    taskMin: st.taskMin,
    todayTaskPenaltyMin: st.todayTaskPenaltyMin,
    bonusStep: BONUS_MIN,
    // v2：月度额度池 + 有效分钟 + 当前兑换比例
    quota2,
    valid: (() => {
      const v = VALIDT.summary();
      const ex = exchangeRatioNow();
      const pr = penaltyRatioNow();
      return {
        frontMin: Math.round((v.frontSec || 0) / 60),
        validMin: Math.round((v.validSec || 0) / 60),
        pendingMin: Math.round((v.pendingSec || 0) / 60 * 10) / 10,
        suspectMin: Math.round((v.suspectSec || 0) / 60),
        sessionMin: Math.round((v.sessionSec || 0) / 60),
        resting: !!v.resting,
        restLeftSec: v.restLeftSec || 0,
        restCount: v.restCount || 0,
        ratio: pr.active ? pr.dropTo : ex.ratio,
        ratioBase: ex.base,
        ratioAdd: ex.add,
        ratioMax: ex.max,
        penaltyActive: !!pr.active,
        penaltyMsLeft: pr.msLeft || 0,
        entertainMin: Math.round((Number(st.entertainSec) || 0) / 60),
        gameMin: Math.round((Number(st.gameSec) || 0) / 60),
        unlocks: Number(st.unlocks) || 0,
        minutes: (v.minutes || []).slice(-20),
      };
    })(),
    study: {
      minutes: readStudy().minutes,
      streak: readStudy().streak,
      earnedMin: readStudy().earnedMin,
    },
    idleSec: Math.round(snap.idleMs / 1000),
    idleSkipSec: IDLE_SKIP_MS / 1000,
    idleSkipping: IDLE_SKIP_MS > 0 && snap.idleMs >= IDLE_SKIP_MS,
    pausedUntil: readPauseUntil(),
    focusUntil: readFocusUntil(),
    developerPaused: !!(cfg.developer && cfg.developer.quotaPaused),
    passwordSet: !!cfg.passwordHash,
    counts: {
      windowed: snap.rows.length,
      counting: snap.rows.filter((r) => r.counting).length,
    },
    groups: lastGroups.map((g) => {
      const state = groupState(g);
      return {
        key: g.key,
        label: g.label,
        state,
        whitelisted: state === 'whitelist',
        system: state === 'system',
        counting: state === 'count',
        why: g.why,
        procCount: g.procs.length,
        names: [...new Set(g.procs.map((p) => p.name))],
        paths: [...new Set(g.procs.map((p) => p.path).filter(Boolean))].slice(0, 2),
      };
    }),
  };

  uiCache = { at: now, data };
  return data;
}

function readBody(req, maxBytes = 512 * 1024) {
  return readJsonBody(req, maxBytes);
}

async function handleAction(body) {
  const type = String(body.type || '');
  reloadCfgIfChanged();

  if (type === 'allow' || type === 'deny') {
    const g = lastGroups.find((x) => x.key === body.key);
    if (!g) return { ok: false, msg: '应用已退出，刷新后再试' };
    const state = groupState(g);
    if (type === 'deny' && state === 'system') {
      return { ok: false, msg: '系统应用由规则自动放行，不能单独移除' };
    }
    if (type === 'allow' && state === 'whitelist') return { ok: true, msg: '已在白名单里' };
    return setWhitelist(body.key, type === 'allow');
  }

  if (type === 'addmin') {
    const m = Number(body.minutes) || BONUS_MIN;
    const st = readState();
    st.bonusMin += m;
    writeState(st);
    log('QUOTA-ADD', '', `额度 +${m} 分钟（界面操作）`);
    return { ok: true, msg: `额度 +${m} 分钟` };
  }

  if (type === 'pause') {
    const m = Number(body.minutes) || 30;
    writeFileSync(UNLOCK_PATH, JSON.stringify({
      until: new Date(Date.now() + m * 60000).toISOString(), minutes: m, at: new Date().toISOString(),
    }, null, 2));
    QUOTA2.startPause({ durationMin: m, scope: 'consume', reason: 'manual_pause' });
    log('MANUAL-PAUSE', '', `${m} 分钟（界面操作）`);
    return { ok: true, msg: `已暂停计费 ${m} 分钟` };
  }

  if (type === 'resume') {
    writeFileSync(UNLOCK_PATH, JSON.stringify({ until: null, at: new Date().toISOString() }, null, 2));
    QUOTA2.endPause({ scope: 'consume' });
    return { ok: true, msg: '已恢复计费' };
  }

  if (type === 'focus') {
    const m = Number(body.minutes) || 90;
    await enterFocus(m);
    return { ok: true, msg: `已进入专注 ${m} 分钟` };
  }

  if (type === 'unfocus') {
    writeFileSync(FOCUS_PATH, JSON.stringify({ until: null, at: new Date().toISOString() }, null, 2));
    log('MANUAL-UNFOCUS', '', '界面操作');
    return { ok: true, msg: '专注已解除' };
  }

  return { ok: false, msg: '未知操作' };
}

// ---------- 外部 agent 接口 ----------

// 工具名 → 内部能力。这一层刻意做薄：只搬运参数、整理结果。
// 所有规则仍在原来的函数里，agent 只是「另一个调用者」，绕不过任何校验
async function agentExec(name, args) {
  switch (name) {
    case 'status': {
      const s = studySummary();
      const st = readState();
      const now = Date.now();
      const pauseMs = readPauseUntil();
      const focusMs = readFocusUntil();
      const q = {
        monthKey: s.quota2.monthKey,
        todayUsedMin: Math.round(st.usedSec / 60),
        usedMin: s.quota2.usedMin, totalMin: s.quota2.totalMin,
        remainMin: s.quota2.remainMin, baseMin: s.quota2.baseMin,
        carryMin: s.quota2.carryMin, bonusMin: s.quota2.bonusMin,
        earnedMin: s.quota2.earnedMin, penaltyMin: s.quota2.penaltyMin,
      };
      return {
        msg:
          `本月额度剩 ${q.remainMin}/${q.totalMin} 分钟｜今日已用 ${q.todayUsedMin} 分钟｜今日学习记录 ${s.minutes} 分钟` +
          `｜任务学时 ${s.taskEvidenceMin} 分（实测 ${s.realMin} + 手动记账 ${s.manualMin}）｜任务 ${s.task.done}/${s.task.total}｜Lv${s.system.level} ${s.system.title}` +
          `${pauseMs > now ? '｜已暂停计费' : ''}${focusMs > now ? '｜专注中' : ''}`,
        data: {
          date: s.today,
          quota: q,
          study: {
            minutes: s.minutes, realMin: s.realMin, manualMin: s.manualMin,
            taskEvidenceMin: s.taskEvidenceMin, hasStudyToday: s.minutes > 0,
            streak: s.streak, earnedMin: s.earnedMin, ratio: s.ratio,
          },
          tasks: s.task,
          growth: {
            level: s.system.level, title: s.system.title,
            exp: s.system.exp, need: s.system.need, pct: Math.round(s.system.pct),
            boost: s.system.boost,
          },
          flags: {
            paused: pauseMs > now,
            pauseUntil: pauseMs > now ? new Date(pauseMs).toISOString() : null,
            focused: focusMs > now,
            focusUntil: focusMs > now ? new Date(focusMs).toISOString() : null,
            passwordSet: !!cfg.passwordHash,
          },
        },
      };
    }

    case 'system': {
      const d = sysSnapshot();
      return { data: d };
    }

    case 'apps': {
      const snap = await uiSnapshot(true);
      if (!snap) return { ok: false, msg: '采样失败，稍后再试' };
      return {
        data: {
          counts: snap.counts,
          apps: snap.groups.map((g) => ({
            key: g.key, label: g.label, state: g.state, procCount: g.procCount, names: g.names,
          })),
        },
      };
    }

    case 'page': {
      const pg = readPage();
      return { data: { page: pg, enabled: PAGE.enabled !== false, weights: PAGE.weights } };
    }

    case 'tasks': {
      const s = studySummary();
      return { data: s.task };
    }

    case 'task_progress': {
      const r = refreshTaskProgress({ settle: false });
      if (!r.has) return { msg: '今天还没有任务清单', data: { items: [], total: 0, done: 0 } };
      return {
        msg: `${r.done}/${r.total} 条完成｜学时 ${r.totalMin} 分（实测 ${r.realMin} + 手动 ${r.manualMin}）`,
        data: {
          date: r.date, total: r.total, done: r.done,
          studiedMin: r.totalMin, realMin: r.realMin, manualMin: r.manualMin,
          autoDone: TASK.autoDone === true,
          items: r.items.map((x) => ({
            id: x.id, text: x.text, est: x.est, done: x.done, by: x.by || '',
            prog: Math.round((x.prog || 0) * 100) / 100, met: !!x.met, src: x.src,
          })),
        },
      };
    }

    case 'task_judge': {
      const r = judgeTasks();
      const word = {
        done: '今天的任务已经全部完成',
        'met-pending': '有任务已经学够时长了，等你确认勾选',
        'on-track': '进度正常',
        behind: '进度落后',
        'no-plan': '今天还没有任务清单',
      }[r.verdict] || '进度未知';
      return {
        msg: r.has ? `${word}：${r.done}/${r.total}（${r.pct}%）` : word,
        data: r,
      };
    }

    case 'task_plan': {
      const r = addDailyRandomTaskNow(args.items, args.note || '', 'Agent');
      if (!r.ok) return { ok: false, msg: r.msg };
      return {
        msg: r.msg,
        data: { mode: 'append', added: r.added, total: r.items ? r.items.length : readTasks().items.length, done: readTasks().done },
      };
    }

    case 'task_settle': {
      const r = settleTask(String(args.id || ''), String(args.verdict || ''), args.reason || '');
      if (!r.ok) return { ok: false, msg: r.msg };
      return {
        msg: r.msg,
        data: {
          action: r.action, id: r.id, text: r.text,
          rewardMin: r.rewardMin || 0, crit: !!r.crit,
          penaltyNext: r.penaltyNext || 0,
          total: r.total, done: r.done,
        },
      };
    }

    case 'jobs_pending': {
      const list = pendingJobs();
      return {
        msg: list.length ? `有 ${list.length} 件活等着` : '队列是空的',
        data: {
          count: list.length,
          items: list.map((x) => ({
            id: x.id, kind: x.kind, at: x.at,
            expireInSec: Math.max(0, Math.round((Number(x.expireAt) || 0) / 1000 - Date.now() / 1000)),
            meta: x.meta, prompt: x.prompt,
          })),
        },
      };
    }

    case 'jobs_answer': {
      const r = answerJob(String(args.id || ''), {
        tier: args.tier, title: args.title, body: args.body, note: args.note, items: args.items, path: args.path,
      });
      if (!r.ok) return { ok: false, msg: r.msg };
      return { msg: r.msg, data: { effect: r.effect } };
    }

    case 'logs': {
      const n = Math.max(1, Math.min(200, Number(args.lines) || 30));
      let guard = [];
      try {
        const txt = readFileSync(LOG_PATH, 'utf8').trim();
        if (txt) guard = txt.split('\n').slice(-n);
      } catch (err) { log('GUARD-WARN', '', (err && err.message) || String(err)); }
      return { data: { guard, agent: readAudit(DATA_DIR, n) } };
    }

    case 'study_add': {
      const r = addStudy(args.minutes, args.note || '', 'agent');
      if (!r.ok) return { ok: false, msg: r.msg };
      return {
        msg: `记录 ${r.addedMinutes} 分钟，兑换 ${r.earnedNow} 分钟额度；今日累计 ${r.minutes} 分钟`,
        data: {
          addedMinutes: r.addedMinutes, earnedNow: r.earnedNow, hasStudyToday: r.hasStudyToday,
          minutes: r.minutes, remainMin: Math.round(r.remainSec / 60),
          reason: r.reason, system: r.system,
        },
      };
    }

    case 'tasks_sync': {
      const r = syncTasks({ total: args.total, done: args.done });
      return {
        msg: `任务 ${r.tasks.done}/${r.tasks.total}，本次奖励 ${r.rewardNow} 分钟${r.crit ? '（暴击）' : ''}`,
        data: { rewardNow: r.rewardNow, crit: r.crit, critCount: r.critCount, tasks: r.tasks, system: r.system },
      };
    }

    case 'quota_add':
      return await handleAction({ type: 'addmin', minutes: args.minutes });

    case 'study_config': {
      const body = {};
      if (args.exchangeRatio !== undefined) body.exchangeRatio = args.exchangeRatio;
      const r = setStudyConfig(body);
      return {
        msg: `学习兑换比例已设为 1:${r.ratio}`,
        data: { ratio: r.ratio },
      };
    }

    case 'system_config': {
      const body = {};
      if (args.enabled !== undefined) body.enabled = args.enabled;
      if (args.boxEvery !== undefined) body.boxEvery = args.boxEvery;
      if (args.critChance !== undefined) body.crit = { chance: args.critChance };
      if (args.notifyEnabled !== undefined || args.tauntEnabled !== undefined) {
        body.notify = {};
        if (args.notifyEnabled !== undefined) body.notify.enabled = args.notifyEnabled;
        if (args.tauntEnabled !== undefined) body.notify.taunt = args.tauntEnabled;
      }
      const r = setSysConfig(body);
      return {
        msg: `开箱每 ${r.rules.boxEvery} 条｜暴击 ${Math.round(r.rules.critChance * 100)}%｜播报 ${r.rules.notify.enabled === false ? '关' : '开'}`,
        data: { rules: r.rules },
      };
    }

    case 'whitelist': {
      let r = await handleAction({ type: args.allow ? 'allow' : 'deny', key: args.key });
      if (!r.ok) {
        // 守护刚起来还没采样，先刷新一次再试
        await uiSnapshot(true);
        r = await handleAction({ type: args.allow ? 'allow' : 'deny', key: args.key });
      }
      if (!r.ok) return r;
      return {
        ok: true,
        msg: `${args.allow ? '已放行（不计额度）' : '已移出白名单（开始计额度）'}：${r.label || args.key}`,
        data: { key: args.key, allow: !!args.allow, label: r.label || '' },
      };
    }

    case 'pause': return await handleAction({ type: 'pause', minutes: args.minutes });
    case 'resume': return await handleAction({ type: 'resume' });
    case 'focus': return await handleAction({ type: 'focus', minutes: args.minutes });
    case 'unfocus': return await handleAction({ type: 'unfocus' });

    case 'say': {
      const items = await sysSay();
      return { msg: items.map((i) => i.title).join('；') || '没说什么', data: { items } };
    }

    case 'growth_dashboard': {
      const watchSt = WATCH.status();
      const dash = GROWTH.getDashboard({
        vitalState: watchSt.hostVitalState,
        quotaSummary: QUOTA2.summary(),
      });
      return {
        msg: `宿主 ${dash.profile.hostName} Lv.${dash.hostLevel}｜${dash.vitalState.label}｜主线 ${dash.quests.main.length} 条｜余量 ${dash.quota ? dash.quota.remainMin : '--'} 分`,
        data: dash,
      };
    }

    case 'memory_search': {
      const qStr = String((args && args.query) || '').trim();
      const limit = Number((args && args.limit) || 5);
      const items = GROWTH.retrieveRelatedMemories(qStr, { limit });
      return {
        msg: items.length ? `检索到 ${items.length} 条宿主相关记忆` : '未检索到高度相关的历史记忆',
        data: { query: qStr, items },
      };
    }

    case 'quest_create': {
      const item = GROWTH.createQuest(args || {});
      return {
        msg: `已派发${item.kind === 'main' ? '主线' : (item.kind === 'event' ? '状态事件' : '支线')}「${item.title}」`,
        data: { item },
      };
    }

    case 'protocol_create': {
      const r = GROWTH.addProtocol(args || {});
      if (r.ok) emitSystemPulse('agent_protocol', `外部副脑已铸造契约：如果${r.protocol.ifTrigger}`);
      return { msg: r.ok ? `已铸造契约：如果${r.protocol.ifTrigger}，就${r.protocol.thenAction}` : (r.error || '创建失败'), data: r };
    }

    case 'trial_create': {
      const r = GROWTH.createTrial(args || {});
      if (r.ok) emitSystemPulse('agent_trial', `外部副脑已立下阶段试炼：「${r.trial.title}」`);
      return { msg: r.ok ? `已立下阶段试炼「${r.trial.title}」` : (r.error || '创建失败'), data: r };
    }

    case 'quest_review': {
      const r = GROWTH.resolveReview(String(args.artifactId || ''), {
        accept: args.accept !== false,
        note: args.note || '',
      });
      if (!r.ok) return { ok: false, msg: r.error || '未找到待核对记录' };
      if (r.rewardMin > 0) {
        const eventId = `quest_review:${args.artifactId}`;
        const got = QUOTA2.addEarned(r.rewardMin, { eventId, source: 'agent_quest_review' });
        if (got > 0) quotaAudit('earn_quest', got, `Agent 核对结算：${r.artifact.questTitle}`, { eventId });
      }
      return {
        msg: args.accept === false ? `已退回「${r.artifact.questTitle}」` : `已核对通过「${r.artifact.questTitle}」（+${r.rewardExp} EXP / +${r.rewardMin} 分）`,
        data: r,
      };
    }

    case 'use_item': {
      const r = useSystemItem(args.item);
      if (!r.ok) return { ok: false, msg: r.msg };
      return { msg: r.msg, data: { boost: r.boost, items: r.items } };
    }

    case 'password_set':
      return setPassword(args.password);

    case 'data_reset': {
      const today = todayStr();
      writeState({
        date: today, usedSec: 0, bonusMin: 0, studyMin: 0, taskMin: 0,
        todayTaskPenaltyMin: 0, unlocks: 0, entertainSec: 0, gameSec: 0, extraTask: 0,
      });
      writeStudy({ date: today, minutes: 0, earnedMin: 0, sessions: [], streak: 0, missDays: 0, lastMet: '', history: [] });
      writeTasks({ date: today, total: 0, done: 0, syncedAt: '' });
      try { unlinkSync(TASK_PLAN_PATH); } catch (err) { log('GUARD-WARN', '', (err && err.message) || String(err)); }
      log('DATA-RESET', '', '通过 agent 接口重置今日数据');
      return { msg: '今日数据已重置（成长经验与成就保留）' };
    }

    default:
      return { ok: false, msg: `没有这个工具：${name}` };
  }
}

const AGENT_CTX = { run: agentExec };

// 鉴权：先看来源，再看 token。不通过时已经把响应写完了
function agentGuard(req, res) {
  // 每次请求都重读 agent.json，这样改 allowDanger 不用重启守护
  AGENT = ensureToken(DATA_DIR);
  if (!originOk(req, ACTIVE_UI_PORT)) {
    res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: false, msg: '只接受本机调用' }));
    return false;
  }
  if (!tokenOk(req, AGENT.token)) {
    res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({
      ok: false,
      msg: 'token 不对。看数据目录下的 agent.json，用 Authorization: Bearer <token>',
    }));
    return false;
  }
  return true;
}

// One synchronous, veto-only policy for the existing desktop intervention
// gateway. It must never become another scheduler or decide a task is complete.
function allowDirectionDraft() {
  const now = Date.now();
  const attention = readAttentionPolicy(STATE_DB, now);
  const context = decisionContext(now, {reminder:true});
  return !attention.unavailable && attention.workMode !== 'working' &&
    !context.quiet && !context.paused && !context.focused &&
    !activeMobileFocus(now) && PROACTIVE.getQuietStats().restDayDate !== todayStr(now);
}

function decisionContext(nowMs, context = {}) {
  const notify = SYS.notify || {};
  const from = Number(notify.quietStart ?? 23);
  const to = Number(notify.quietEnd ?? 7);
  const h = new Date(nowMs).getHours();
  const quiet = SYS.enabled === false || notify.enabled === false ||
    ![from, to].every(n => Number.isInteger(n) && n >= 0 && n < 24) ||
    (from > to ? h >= from || h < to : h >= from && h < to);
  const strict = !!(context.reminder || context.inbox);
  const valid = readJson(VALID_PATH, null, strict);
  const quests = 'activeSession' in context ? null
    : readJson(path.join(DATA_DIR, 'quests.json'), { main: [] }, strict);
  if (strict && ((quests && !Array.isArray(quests.main)) ||
      (valid && (!Number.isFinite(valid.restUntil) || valid.restUntil < 0)))) {
    throw new Error('invalid attention context');
  }
  const active = context.activeSession || quests?.activeSession;
  return {
    quiet, paused: readPauseUntil() > nowMs || !!cfg.developer?.quotaPaused || valid?.restUntil > nowMs,
    focused: !!active || readFocusUntil() > nowMs || context.attentionCoherence?.status === 'deep',
  };
}

function pulseAttentionGuard(usage, nowMs, context) {
  const settings = decisionSettings(STATE_DB, process.env);
  if (!settings.ok) return { veto: 'unavailable' };
  if (!settings.previewEnabled) return null;
  const attention = attentionBudget(readAttentionPolicy(STATE_DB, nowMs), usage, nowMs);
  const veto = attentionVeto(attention, decisionContext(nowMs, context));
  return { veto: veto || (context.hasReceiver === false ? 'no_receiver' : null) };
}

// Routes authenticate the pairing group. No credential or claim travels into logs.
function mobileAttention(action, body, binding) {
  const mode = action === 'mode';
  try {
    const nowMs = Date.now();
    const settings = decisionSettings(STATE_DB, process.env);
    const policy = settings.previewEnabled && readAttentionPolicy(STATE_DB, nowMs);
    if (!settings.ok || policy?.unavailable) throw new Error('unavailable');
    if (!policy?.mobileOptIn) return mode ? 'legacy' : { ok: false, error: 'denied' };
    if (mode) return 'shared';
    const result = PROACTIVE.mobilePermit(action, body, binding, {
      nowMs, attentionCoherence: action === 'claim' ? getAttentionCoherence() : null,
    });
    if (result.status === 'channel_accepted') recordDailyEmission(STATE_DB, process.env, nowMs);
    return result;
  } catch { return mode ? 'silent' : { ok: false, error: 'unavailable' }; }
}

function currentReview(results) {
  const nowMs = Date.now();
  const attention = attentionBudget(readAttentionPolicy(STATE_DB, nowMs), PROACTIVE.attentionUsage(nowMs), nowMs);
  attention.watchOptIn = cfg?.personalState?.watchOptIn === true;
  const review = decisionReview(readDecisionPreview(), attention, results, decisionContext(nowMs));
  review.dispatch = PROACTIVE.dispatchSnapshot?.() ?? { scope: 'process', receipts: [] };
  return review;
}

async function evidenceAction(source, body, reviewOnly = false) {
  const invalid = { ok: false, error: 'invalid' };
  if (body?.consent !== true || Array.isArray(body)) return invalid;
  // Tutor checks per-operation consent and revision before using its
  // single delayed-transfer slot. Never accept a client-provided clock.
  if (source === 'tutor') {
    if (reviewOnly) return invalid;
    const evidence = ['delayed-evidence', 'delayed-archive', 'delayed-withdraw'].includes(body.action);
    if (evidence && (body.delayedConsent !== true || body.evidenceConsent !== true)) return invalid;
    return TUTOR(body, Date.now(), STATE_DB);
  }
  if (source === 'recall-comparison') {
    if (reviewOnly || Object.keys(body).sort().join() !== 'action,consent' || body.action !== 'compare') return invalid;
    // Read the unmodified snapshot only after explicit consent. Do not call
    // loadQuests(), which can backfill and write to an older profile.
    let q;
    try { q = JSON.parse(readFileSync(path.join(DATA_DIR, 'quests.json'), 'utf8')); }
    catch (error) {
      if (error.code !== 'ENOENT') throw error;
      q = {};
    }
    if (!q || typeof q !== 'object' || Array.isArray(q)) throw new Error('invalid recall snapshot');
    const { recallReviewLogs = [], artifacts = [] } = q;
    if (!Array.isArray(recallReviewLogs) || recallReviewLogs.length > 1000 ||
        !Array.isArray(artifacts) || artifacts.length > 500) throw new Error('invalid recall snapshot');
    return compareFsrs7({
      recallReviewLogs: recallReviewLogs.map(row => row && ({
        artifactId: row.artifactId, reviewedAt: row.reviewedAt, rating: row.rating, actual: row.actual,
        fsrs6Prob: row.fsrs6Prob, shadowProb: row.shadowProb, predictorVersion: row.predictorVersion,
        elapsedDays: row.elapsedDays,
      })),
      artifacts: artifacts.map(card => ({id:card.id, recallCount:card.recallCount, lastRecalledAt:card.lastRecalledAt})),
    }, Date.now());
  }
  if (source === 'receipts') {
    if (reviewOnly || Object.keys(body).join() !== 'consent') return invalid;
    let readError;
    const result = decisionReceipts(STATE_DB, readKnowledgeReceipts, Date.now(), () => {
      try {
        return JSON.parse(readFileSync(path.join(DATA_DIR, 'quests.json'), 'utf8')).sessionStarts;
      } catch (error) {
        readError = error instanceof SyntaxError ? 'invalid_history' : 'history_unavailable';
        return null;
      }
    });
    return readError ? { ...result, ok: false, error: readError } : result;
  }
  if (source === 'memory') {
    if (reviewOnly && (body.action !== 'search' || body.includeInferred)) return invalid;
    const result = temporalMemoryAction(MEMORY_STORE, body);
    if (!result.ok) return result;
    // Only explicit review issues edit tokens. Keep lineage, evidence IDs,
    // old links and internal ranking data out of the search and write replies.
    if (reviewOnly) return { ok:true, items:result.items.map(({provenance}) => ({provenance})) };
    const publicSummary = ({id,type,summary,provenance,validFrom,expiresAt,createdAt}) =>
      ({id,type,summary,provenance,validFrom,expiresAt,createdAt});
    if (body.action === 'search') return {ok:true,items:result.items.map(publicSummary)};
    if (body.action === 'remember' || body.action === 'correct') return {ok:true,item:publicSummary(result.item)};
    return result;
  }
  if (source === 'knowledge') {
    if (reviewOnly && body.action !== 'review') return invalid;
    const context = { nowMs: Date.now(), combined: reviewOnly };
    // Only the validated graph can request references. Do not use loadQuests:
    // it can repair state, and an unreadable store is not a missing artifact.
    if (body.useArtifacts === true) context.readArtifacts = ids => {
      const linked = new Set(ids);
      if (!linked.size) return [];
      const { artifacts } = JSON.parse(readFileSync(path.join(DATA_DIR, 'quests.json'), 'utf8'));
      if (!Array.isArray(artifacts) || artifacts.length > 500) throw new Error('unavailable');
      const rows = [];
      const seen = new Set();
      for (const row of artifacts) {
        if (!linked.has(row?.id)) continue;
        const { id, status, ts, nextRecallAt, delayedChecks = [] } = row;
        if (seen.has(id) || !status || typeof status !== 'string') throw new Error('unavailable');
        seen.add(id);
        if (status !== 'verified') continue;
        if (!Array.isArray(delayedChecks) || typeof ts !== 'string' || !Number.isFinite(Date.parse(ts)) ||
            (nextRecallAt && (typeof nextRecallAt !== 'string' || !Number.isFinite(Date.parse(nextRecallAt))))) {
          throw new Error('unavailable');
        }
        const checks = delayedChecks.map(({ intervalDay, dueAt, checkedAt, passed, status, assistanceLevel }) => {
          if (![1, 7, 30].includes(intervalDay) || !Number.isFinite(Date.parse(dueAt)) ||
              (status !== 'pending' && (typeof passed !== 'boolean' ||
                status !== (passed ? 'passed' : 'retry') || !Number.isFinite(Date.parse(checkedAt))))) {
            throw new Error('unavailable');
          }
          return { intervalDay, dueAt, checkedAt, passed, status, assistanceLevel };
        });
        rows.push({ id, status, ts, nextRecallAt, delayedChecks: checks });
      }
      return rows;
    };
    const report = knowledgeAction(STATE_DB, body, context);
    if (reviewOnly && report.ok && (report.planStale ||
        Date.parse(report.plan?.dueAt) > context.nowMs || Date.parse(report.proposal?.dueAt) > context.nowMs)) {
      return { ...report, nextPractice: null };
    }
    return report;
  }
  if (source === 'twin') {
    // The combined review is limited to historical output. The voluntary
    // completion ledger is a separate explicit decision, even for list.
    if (reviewOnly && Object.keys(body).some(key => !['consent', 'minutes'].includes(key))) return invalid;
    // A general completion opt-in is not permission to disclose, store or
    // erase effort. The engine validates the narrow action-specific schema.
    if (('effort' in body || 'effortConsent' in body || body.action === 'completion-clear-effort') &&
        body.effortConsent !== true) return invalid;
    return twinAction(STATE_DB, body, Date.now());
  }
  // This endpoint (also used in combined review) accepts enums only.
  if (source === 'multimodal') return multimodalAction(body);
  if (!reviewOnly && source === 'multimodal-image') {
    const image = body.image;
    if (!image || body.manual !== true || body.sensitive !== false || body.context !== 'unknown' ||
        ('domRole' in body && body.domRole !== 'unknown') || image.consent !== true ||
        image.ocrConsent !== true || typeof image.visionConsent !== 'boolean') return invalid;
    return multimodalPreview(body, () => {
      // The OCR stage may have taken time. Recheck the local switch before
      // consulting model settings; never downgrade an OCR-only request.
      if (!image.visionConsent || !decisionSettings(STATE_DB, process.env).previewEnabled) return null;
      return resolveT2(modelCfgOf(PAGE, cfg?.brain || {}));
    });
  }
  if (source === 'personal-state') {
    if (body.mode === 'device' && cfg?.personalState?.watchOptIn !== true) {
      return { ok: false, error: 'watch_not_authorized' };
    }
    const context = decisionContext(Date.now());
    const mode = readAttentionPolicy(STATE_DB).workMode;
    return personalStateAction(body, {
      readWatch: () => WATCH.status(), watchOptIn: cfg?.personalState?.watchOptIn === true,
      work: mode === 'unknown' ? undefined : mode === 'working',
      quiet: context.quiet || context.paused || context.focused,
    });
  }
  if (source === 'review' && !reviewOnly) {
    if (Object.keys(body).length !== 2 || !body.sources || typeof body.sources !== 'object') return invalid;
    const entries = Object.entries(body.sources);
    if (!entries.length || entries.some(([key, request]) =>
      !['memory', 'knowledge', 'multimodal', 'personal-state', 'twin'].includes(key) || request?.consent !== true)) return invalid;
    const results = {};
    for (const [key, request] of entries) {
      try { results[key] = await evidenceAction(key, request, true); }
      catch { results[key] = { ok: false, error: 'unavailable' }; }
    }
    return currentReview(results);
  }
  return invalid;
}

// A navigation recheck must not invoke dashboard synchronization, quest
// migrations, valid-time rollover, or pruning of the live attention log.
function readDecisionPreview(dash, snapshot) {
  const settings = decisionSettings(STATE_DB, process.env);
  if (settings.ok && !settings.previewEnabled) return undefined;
  return decisionShadow('1', () => {
    const nowMs = Date.now();
    const attention = readAttentionPolicy(STATE_DB, nowMs);
    if (!settings.ok || attention.unavailable) throw new Error('decision settings unavailable');
    if (!dash) {
      const optional = (file, fallback) => {
        try { return JSON.parse(readFileSync(file, 'utf8')); }
        catch (error) {
          if (error.code === 'ENOENT') return fallback;
          throw error;
        }
      };
      const quests = snapshot || optional(path.join(DATA_DIR, 'quests.json'), { main: [] });
      const profile = optional(path.join(DATA_DIR, 'profile.json'), {});
      const valid = optional(VALID_PATH, null);
      if (!Array.isArray(quests.main)) throw new Error('invalid quests snapshot');
      if (valid?.restUntil > nowMs) return { nowMs, dash: {}, system: SYS, paused: true };
      const seconds = valid && valid.day === todayStr(nowMs) ? valid.settledSec + valid.pendingSec : 0;
      if (!Number.isFinite(seconds) || seconds < 0 || !profile) throw new Error('invalid preview context');
      const switches = ATTENTION_LOG.filter(item => item.at >= nowMs - 30 * 60_000).length;
      dash = {
        quests: { main: quests.main }, activeSession: quests.activeSession, profile,
        attentionCoherence: attentionSnapshot(nowMs, switches, Math.round(seconds)),
      };
    }
    return {
      nowMs, dash, system: SYS,
      working: ({ working: true, off_work: false })[attention.workMode],
      savedKey: STATE_DB.getJson('decision-preview-key-v1', null),
      paused: readPauseUntil() > nowMs || !!cfg.developer?.quotaPaused,
      focused: readFocusUntil() > nowMs,
      project: PROJECTS.getActiveResumeContext(),
      arbitrate: PROACTIVE.arbitrateIntervention,
    };
  });
}

// Private target resolution: never serialize the target into a queue response.
function readTimerCandidate(snapshot) {
  let q = snapshot;
  if (!q) {
    try { q = JSON.parse(readFileSync(path.join(DATA_DIR, 'quests.json'), 'utf8')); }
    catch (error) {
      if (error.code !== 'ENOENT') throw error;
      q = { main: [] };
    }
  }
  if (!Array.isArray(q.main)) throw new Error('invalid quests snapshot');
  if (q.activeSession) return { active: true };
  const settings = decisionSettings(STATE_DB, process.env);
  if (!settings.ok) return { reason: 'unavailable' };
  if (!settings.startEnabled) return {};
  const current = readDecisionPreview(undefined, q);
  const task = q.main?.[current?.mainIndex];
  if (current?.action !== 'preview_resume_main' || current.executable !== false ||
      !task || task.resumeTarget || task.status !== 'active' || task.doneToday ||
      q.main.filter(row => row?.id === task.id).length !== 1) return current || {};
  return { ...current, startAllowed: true, target: task.id };
}

function startConfirmedTimer(target, previewId, decisionClaimId) {
  const valid = VALIDT.summary();
  if (!valid || valid.resting || !Number.isFinite(valid.validSec)) return null;
  const result = GROWTH.startSession(target, {
    validSec: valid.validSec, durationMin: 5, decisionClaimId,
    decisionCheck: q => {
      const fresh = readTimerCandidate(q);
      return fresh.startAllowed && fresh.target === target && fresh.previewId === previewId &&
        fresh.expiresAtMs > Date.now();
    },
  });
  if (!result.ok || !result.session?.sessionId) return null;
  const {activeSession: actual, sessionStarts} = JSON.parse(readFileSync(path.join(DATA_DIR, 'quests.json'), 'utf8'));
  if (!actual?.decisionTimerOnly || actual.sessionId !== result.session.sessionId ||
      actual.questId !== target || actual.estMin !== 5 ||
      Date.parse(actual.endAt) - Date.parse(actual.startedAt) !== 300000) return null;
  const at = verifiedTimerStart(decisionClaimId, sessionStarts, actual.sessionId);
  return at === Date.parse(actual.startedAt) ? at : null;
}

function startUi(port) {
  ensureExtFiles(port);
  if (!process._sgUnhandledBound) {
    process._sgUnhandledBound = true;
    process.on('unhandledRejection', (err) => {
      log('UNHANDLED-REJECTION', '', (err && err.stack) || String(err));
    });
  }

  const EXT_ROUTES = new Set(['/api/page', '/api/page/vote', '/api/ext/hello', '/api/ext/brake-context', '/api/growth/protocols/hit', '/api/ai/explain-selection']);
  const SENSITIVE_GET_PREFIXES = ['/api/agentpanel', '/api/growth/pairing', '/api/system/brain', '/api/page/model', '/api/dev'];

  function isExtOrigin(req) {
    const o = String((req && req.headers && req.headers.origin) || '').trim();
    const extId = String(process.env.STUDYGUARD_EXTENSION_ID || '').trim();
    return !!extId && o === `chrome-extension://${extId}`;
  }

  function corsFor(req, urlPath) {
    const o = String((req && req.headers && req.headers.origin) || '').trim();
    const allow = o && (originOk(req, port) || (EXT_ROUTES.has(urlPath) && isExtOrigin(req)));
    const h = {
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
      'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
      'Vary': 'Origin',
    };
    if (allow) h['Access-Control-Allow-Origin'] = o;
    return h;
  }

  const HOST3_CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'self'";
  const HUD_CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'self'";

  const server = http.createServer(async (req, res) => {
    const url = req.url.split('?')[0];
    const cors = corsFor(req, url);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    res.setHeader('Referrer-Policy', 'no-referrer');

    try {
    if (req.method === 'OPTIONS') {
      res.writeHead(204, cors);
      return res.end();
    }

    // 局域网零信任隔离：非本机回环 IP 仅放行带 Bearer Token 的设备/手机同步与拍照接口、公开协议与局域网 APK 下载
    const remoteIp = String((req.socket && req.socket.remoteAddress) || '');
    const isLoopback = remoteIp === '127.0.0.1' || remoteIp === '::1' || remoteIp === '::ffff:127.0.0.1';
    if (!isLoopback) {
      const allowedLan = isAllowedLanRequest({ url, method: req.method, req, lanToken: AGENT.lanToken, tokenOk });
      if (!allowedLan) {
        res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ ok: false, error: 'lan_forbidden' }));
      }
    } else {
      const rawHost = String(req.headers.host || '').trim().toLowerCase();
      const allowedLoopbackHosts = new Set([
        `127.0.0.1:${port}`,
        `localhost:${port}`,
        `[::1]:${port}`,
        ...(Number(port) === 80 ? ['127.0.0.1', 'localhost', '[::1]'] : []),
      ]);
      if (!allowedLoopbackHosts.has(rawHost)) {
        res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ ok: false, error: 'forbidden_host' }));
      }
    }

    // 统一跨源防护：所有写操作（除使用 Bearer 鉴权的接口）及敏感 GET 均须通过 Origin 校验
    const isAgentApi = url.startsWith('/api/agent/') || url === '/api/agent' || url === '/mcp';
    const isPairExchange = url === '/api/mobile/complete-pair' && req.method === 'POST';
    const isDeviceIngestWithToken = (
      url === '/api/devices/ingest' ||
      url === '/api/mobile/lan-sync' ||
      url === '/api/mobile/jitai-policy' ||
      (req.method === 'POST' && ['/api/mobile/attention/claim', '/api/mobile/attention/ack'].includes(url)) ||
      url === '/api/ai/vision-note' ||
      url === '/api/ai/icebreaker'
    ) && tokenOk(req, AGENT.lanToken);
    const isMutating = req.method !== 'GET' && req.method !== 'HEAD';
    const isSensitiveGet = req.method === 'GET' && SENSITIVE_GET_PREFIXES.some((p) => url === p || url.startsWith(p + '/'));
    if (!isAgentApi && !isDeviceIngestWithToken && !isPairExchange && (isMutating || isSensitiveGet)) {
      const okOrigin = originOk(req, port) || (EXT_ROUTES.has(url) && isExtOrigin(req));
      if (!okOrigin) {
        res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
        return res.end(JSON.stringify({ ok: false, error: 'forbidden origin' }));
      }
    }

    if (url === '/' || url === '/index.html') {
      res.writeHead(302, { Location: '/host3', 'Cache-Control': 'no-store' });
      return res.end();
    }

    if (url === '/api/growth-h1-lan') return await growthLan(req,res,{port,isLoopback,readBody});
    if (url === '/api/growth-continuation') return await growthH1(req,res,{port,isLoopback,readBody});
    if (url === '/api/shared-tasks') return await sharedTasksHttp(req,res,{port,isLoopback,readBody});
    if (url === '/api/snapshot') {
      const data = await uiSnapshot();
      res.writeHead(data ? 200 : 500, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify(data || { error: '采样失败' }));
    }

    // 学习页面用的接口：打卡即兑换额度
    if (url === '/api/study' || url === '/api/study/status') {
      const data = studySummary();
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
      return res.end(JSON.stringify({ ok: true, ...data }));
    }

    if (url === '/api/study/add' && req.method === 'POST') {
      AGENT = ensureToken(DATA_DIR);
      const goodOrigin = originOk(req, port);
      if (!goodOrigin || !tokenOk(req, AGENT.token)) {
        quotaAudit('add_denied', 0, goodOrigin ? 'token 缺失或不匹配' : '来源不在本机', {
          ip: req.socket.remoteAddress || '',
        });
        res.writeHead(goodOrigin ? 401 : 403, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
        return res.end(JSON.stringify({
          ok: false,
          msg: goodOrigin
            ? '需要 Authorization: Bearer <agent.json 里的 token>'
            : '只接受本机调用',
        }));
      }
      const body = await readBody(req);
      const r = addStudy(body.minutes, body.note, 'http');
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
      return res.end(JSON.stringify(r));
    }

    if (url === '/api/ai/cloud-chat') {
      const headers = {...cors,'Cache-Control':'no-store'};
      if (!isLoopback || !originOk(req,port) || !['127.0.0.1:'+port,'localhost:'+port].includes(req.headers.host)) {
        return sendJson(res,403,{ok:false,error:'只接受本机调用'},headers);
      }
      try {
        if (req.method === 'GET') return sendJson(res,200,cloudChat.status(),headers);
        if (req.method !== 'POST' || !req.headers.origin || !/^application\/json(?:;|$)/i.test(req.headers['content-type'])) {
          return sendJson(res,403,{ok:false,error:'请从本机设置面板操作'},headers);
        }
        const result = await cloudChat.run(await readBody(req,96000));
        return sendJson(res,200,result,headers);
      } catch (err) {
        const invalid = err instanceof CloudInputError;
        const error = invalid ? err.message : err.name === 'TimeoutError' ? '云端请求超时' : '云端设置或连接失败，请检查服务和本机密钥存储';
        return sendJson(res,invalid ? 400 : 502,{ok:false,error},headers);
      }
    }

    if (url === '/api/ai/cli-agents' || url.startsWith('/api/ai/cli-agents?')) {
      const headers = { ...cors, 'Cache-Control': 'no-store' };
      if (!isLoopback || !originOk(req, port) || !['127.0.0.1:' + port, 'localhost:' + port].includes(req.headers.host)) {
        return sendJson(res, 403, { ok: false, error: '只接受本机调用' }, headers);
      }
      try {
        if (req.method === 'GET') {
          const parsedUrl = new URL(req.url, 'http://127.0.0.1');
          const refresh = parsedUrl.searchParams.get('refresh') === '1';
          return sendJson(res, 200, CLI_AGENTS.status({ refresh }), headers);
        }
        if (req.method !== 'POST' || !req.headers.origin || !/^application\/json(?:;|$)/i.test(req.headers['content-type'])) {
          return sendJson(res, 403, { ok: false, error: '请从本机设置面板操作' }, headers);
        }
        const result = await CLI_AGENTS.run(await readBody(req, 64000));
        return sendJson(res, 200, result, headers);
      } catch (err) {
        const invalid = err instanceof CliAgentInputError;
        return sendJson(res, invalid ? 400 : 502, { ok: false, error: err.message || '本机 Agent 操作失败' }, headers);
      }
    }

    if (url === '/api/behavior') {
      const headers = { ...cors, 'Cache-Control': 'no-store' };
      if (!isLoopback || !originOk(req, port)) return sendJson(res, 403, { error: '只接受本机调用' }, headers);
      if (req.method === 'POST') {
        const body = await readBody(req, 4096);
        if (!body || !['analyze','remember','pause','resume','clear','desktop-on','desktop-off'].includes(body.action))
          return sendJson(res, 400, { error: '未知归档操作' }, headers);
        if (body.action === 'desktop-on' || body.action === 'desktop-off') {
          STATE_DB.setJson('desktop-experiments', body.action === 'desktop-on');
          entertainmentSec = 0;
        } else if (body.action === 'analyze') {
          try {
            await ARCHIVE.analyze(body.period, archiveModel());
          } catch (error) {
            return sendJson(res, 422, { error: error.message }, headers);
          }
        } else if (body.action === 'remember') {
          if (typeof body.summary !== 'string' || !body.summary.trim() || body.summary.length > 320)
            return sendJson(res, 400, { error: '请输入 1 至 320 字的行为规律' }, headers);
          const result = ARCHIVE.remember(MEMORY_STORE, body.period, body.summary);
          if (!result.ok) return sendJson(res, 400, { error: result.reason || result.error }, headers);
        } else {
          ARCHIVE.control(body.action);
          if (body.action === 'clear') STATE_DB.deleteKey('desktop-experiments');
        }
      } else if (req.method !== 'GET') return sendJson(res, 405, { error: '方法错误' }, headers);
      ARCHIVE.refresh();
      return sendJson(res, 200, { ok: true, ...ARCHIVE.view(MEMORY_STORE),
        desktopExperiments: STATE_DB.getJson('desktop-experiments', false) === true, guidance: todayGuidance(WATCH.status()) }, headers);
    }
    if (url === '/api/quota/audit' && req.method === 'GET') {
      const u = new URL(req.url, 'http://127.0.0.1');
      const limit = Number(u.searchParams.get('limit')) || 60;
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
      return res.end(JSON.stringify({ ok: true, entries: readQuotaAudit(limit) }));
    }

    if (url === '/api/mobile/status' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
      return res.end(JSON.stringify(MOBILE.status()));
    }

    if (url === '/api/mobile/sync' && req.method === 'POST') {
      if (!originOk(req, port)) {
        res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
        return res.end(JSON.stringify({ ok: false, msg: '只接受本机调用' }));
      }
      const r = await MOBILE.sync();
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
      return res.end(JSON.stringify(r));
    }

    if (url === '/api/mobile/test' && req.method === 'POST') {
      if (!originOk(req, port)) {
        res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
        return res.end(JSON.stringify({ ok: false, msg: '只接受本机调用' }));
      }
      const r = await MOBILE.sync({ preview: true });
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
      return res.end(JSON.stringify(r));
    }

    if (url === '/api/mobile/config' && req.method === 'POST') {
      if (!originOk(req, port)) {
        res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
        return res.end(JSON.stringify({ ok: false, msg: '只接受本机调用' }));
      }
      const body = await readBody(req);
      const m = { ...(cfg.mobile || {}) };
      if (Object.prototype.hasOwnProperty.call(body, 'enabled')) m.enabled = !!body.enabled;
      if (Object.prototype.hasOwnProperty.call(body, 'relayBaseUrl')) {
        const raw = String(body.relayBaseUrl || '').trim().replace(/\/+$/, '');
        if (raw) {
          let u;
          try { u = new URL(raw); } catch {
            res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
            return res.end(JSON.stringify({ ok: false, msg: 'relay 地址无效' }));
          }
          if (u.protocol !== 'https:' && !['127.0.0.1', 'localhost'].includes(u.hostname)) {
            res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
            return res.end(JSON.stringify({ ok: false, msg: 'relay 必须使用 HTTPS（本机调试除外）' }));
          }
        }
        m.relayBaseUrl = raw;
      }
      if (Object.prototype.hasOwnProperty.call(body, 'device')) m.device = String(body.device || '').trim().slice(0, 60);
      if (Object.prototype.hasOwnProperty.call(body, 'pollSec')) m.pollSec = Math.max(15, Math.min(3600, Number(body.pollSec) || 60));
      if (Object.prototype.hasOwnProperty.call(body, 'lookbackDays')) m.lookbackDays = Math.max(1, Math.min(14, Number(body.lookbackDays) || 2));
      if (Object.prototype.hasOwnProperty.call(body, 'crossMonthPolicy')) m.crossMonthPolicy = body.crossMonthPolicy === 'skip' ? 'skip' : 'current';
      cfg.mobile = m;
      try {
        writeFileAtomic(CFG_PATH, JSON.stringify(cfg, null, 2), 'utf8');
        try { cfgStamp = statSync(CFG_PATH).mtimeMs; } catch (err) { log('GUARD-WARN', '', (err && err.message) || String(err)); }
      } catch (e) {
        res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
        return res.end(JSON.stringify({ ok: false, msg: '配置写入失败：' + e.message }));
      }
      const tokenPath = path.join(DATA_DIR, 'mobile.json');
      if (typeof body.token === 'string' && body.token.trim()) {
        try {
          let old = {};
          try { old = JSON.parse(readFileSync(tokenPath, 'utf8')); } catch (err) { log('GUARD-WARN', '', (err && err.message) || String(err)); }
          const protectedToken = SECRET_STORE ? SECRET_STORE.encryptString(body.token.trim()) : body.token.trim();
          writeFileAtomic(tokenPath, JSON.stringify({ ...old, pcToken: protectedToken, updatedAt: new Date().toISOString() }, null, 2), 'utf8');
        } catch (e) {
          res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
          return res.end(JSON.stringify({ ok: false, msg: 'token 写入失败：' + e.message }));
        }
      }
      if (body.clearToken) {
        try { unlinkSync(tokenPath); } catch (err) { log('GUARD-WARN', '', (err && err.message) || String(err)); }
      }
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
      return res.end(JSON.stringify({ ok: true, status: MOBILE.status() }));
    }

    if (url === '/api/mobile/category' && req.method === 'POST') {
      if (!originOk(req, port)) {
        res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
        return res.end(JSON.stringify({ ok: false, msg: '只接受本机调用' }));
      }
      const body = await readBody(req);
      const pkg = String(body.package || '').trim();
      const category = String(body.category || '').trim();
      if (!pkg) {
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
        return res.end(JSON.stringify({ ok: false, msg: '缺少包名' }));
      }
      const cats = (cfg.mobile && cfg.mobile.categories) || {};
      cats.overrides = { ...(cats.overrides || {}) };
      if (!category) delete cats.overrides[pkg];
      else if (['study', 'video', 'game', 'entertainment'].includes(category)) cats.overrides[pkg] = category;
      else {
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
        return res.end(JSON.stringify({ ok: false, msg: '分类无效' }));
      }
      cfg.mobile.categories = cats;
      try {
        writeFileAtomic(CFG_PATH, JSON.stringify(cfg, null, 2), 'utf8');
        try { cfgStamp = statSync(CFG_PATH).mtimeMs; } catch (err) { log('GUARD-WARN', '', (err && err.message) || String(err)); }
      } catch (e) {
        res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
        return res.end(JSON.stringify({ ok: false, msg: '配置写入失败：' + e.message }));
      }
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
      return res.end(JSON.stringify({ ok: true, status: MOBILE.status() }));
    }

    if (url === '/api/watch/status' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
      return res.end(JSON.stringify(WATCH.status()));
    }

    if (url === '/api/watch/sync' && req.method === 'POST') {
      if (!originOk(req, port)) {
        res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
        return res.end(JSON.stringify({ ok: false, msg: '只接受本机调用' }));
      }
      const r = await WATCH.sync();
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
      return res.end(JSON.stringify(r));
    }

    // ---------- StudyGuard 3.0 个人成长系统面板与 API ----------
    if ((url === '/host3' || url === '/host3/') && req.method === 'GET') {
      if (existsSync(HOST3_HTML)) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Security-Policy': HOST3_CSP });
        return res.end(readFileSync(HOST3_HTML, 'utf8'));
      }
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('host3.html not found');
    }

    if ((url === '/hud' || url === '/hud/') && req.method === 'GET') {
      const hudFile = path.join(DIR, 'hud.html');
      if (existsSync(hudFile)) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Security-Policy': HUD_CSP });
        return res.end(readFileSync(hudFile, 'utf8'));
      }
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('hud.html not found');
    }

    if (url.startsWith('/assets/') && req.method === 'GET') {
      const rel = url.slice('/assets/'.length);
      if (rel && !rel.includes('..') && !rel.includes('/') && !rel.includes('\\')) {
        const assetFile = path.join(DIR, 'ui-modules', rel);
        if (existsSync(assetFile)) {
          const isBin = rel.endsWith('.png') || rel.endsWith('.webp') || rel.endsWith('.jpg') || rel.endsWith('.ico');
          const ct = rel.endsWith('.css')
            ? 'text/css; charset=utf-8'
            : (rel.endsWith('.mjs') || rel.endsWith('.js')
              ? 'application/javascript; charset=utf-8'
              : (rel.endsWith('.png') ? 'image/png' : (rel.endsWith('.jpg') ? 'image/jpeg' : (rel.endsWith('.webp') ? 'image/webp' : 'application/octet-stream'))));
          res.writeHead(200, { 'Content-Type': ct, 'Cache-Control': isBin ? 'public, max-age=3600' : 'no-store' });
          return res.end(isBin ? readFileSync(assetFile) : readFileSync(assetFile, 'utf8'));
        }
      }
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('asset not found');
    }

    if ((url === '/api/growth/decision-review' && req.method === 'GET') ||
        ((url === '/api/growth/decision-attention' || url.startsWith('/api/growth/decision-evidence/')) && req.method === 'POST')) {
      const headers = { ...cors, 'Cache-Control': 'no-store' };
      const host = req.headers.host;
      const deny = () => sendJson(res, 403, { ok: false, error: 'forbidden' }, headers);
      if (!isLoopback || !['127.0.0.1:' + port, 'localhost:' + port].includes(host) ||
          !originOk(req, port) || ((req.method === 'POST' || req.headers.origin) && req.headers.origin !== 'http://' + host) ||
          !decisionSettings(STATE_DB, process.env).previewEnabled) return deny();
      const invalid = () => sendJson(res, 400, { ok: false, error: 'invalid' }, headers);
      const source = url.slice('/api/growth/decision-evidence/'.length);
      // Revoking and re-enabling while an old tab streams a mutation does
      // not authorize that request. Review can also contain a memory search.
      const checkRevision = ['tutor','memory','review'].includes(source);
      const initialRevision = checkRevision ? decisionSettings(STATE_DB, process.env).revision : null;
      let body;
      if (req.method === 'POST') {
        if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '')) return invalid();
        const limit = ['receipts', 'recall-comparison'].includes(source) ? 128 : ['tutor', 'twin'].includes(source) ? 1024 :
          source === 'memory' ? 16 * 1024 : source === 'multimodal' ? 512 : source === 'multimodal-image' ? 150 * 1024 : 512 * 1024;
        if (Number(req.headers['content-length']) > limit) return invalid();
        try { body = await readBody(req, limit); }
        catch { return invalid(); }
        const current = decisionSettings(STATE_DB, process.env);
        if (!current.previewEnabled || (checkRevision && current.revision !== initialRevision)) return deny();
      }
      try {
        let result;
        if (req.method === 'GET') result = currentReview();
        else if (url === '/api/growth/decision-attention') {
          result = updateAttentionPolicy(body, STATE_DB);
          if (result.ok && body.mobileOptIn === false) PROACTIVE.clearMobilePermit?.();
          if (result.ok) result = currentReview();
        } else result = await evidenceAction(source, body);
        if (!decisionSettings(STATE_DB, process.env).previewEnabled) return deny();
        if (result.ok) return sendJson(res, 200, result, headers);
        if (result.error === 'conflict') return sendJson(res, 409, { ok: false, error: 'conflict' }, headers);
        if (result.error === 'invalid') return invalid();
        if (source === 'personal-state' && body?.mode === 'device') {
          const availability = watchAvailability(result);
          if (availability) return sendJson(res, 503, { ok: false, error: 'unavailable', availability }, headers);
        }
      } catch {
        // Never echo a user note, sensor reading, or model/transport exception.
      }
      return sendJson(res, 503, { ok: false, error: 'unavailable' }, headers);
    }

    if (url === '/api/growth/decision-settings' && (req.method === 'GET' || req.method === 'POST')) {
      const headers = { ...cors, 'Cache-Control': 'no-store' };
      const host = req.headers.host;
      if (!isLoopback || !['127.0.0.1:' + port, 'localhost:' + port].includes(host) ||
          !originOk(req, port) ||
          ((req.method === 'POST' || req.headers.origin) && req.headers.origin !== 'http://' + host)) {
        return sendJson(res, 403, { ok: false, error: 'forbidden' }, headers);
      }
      if (req.method === 'GET') {
        const settings = decisionSettings(STATE_DB, process.env);
        return sendJson(res, settings.ok ? 200 : 503, settings, headers);
      }
      if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '')) {
        return sendJson(res, 400, { ok: false, error: 'invalid' }, headers);
      }
      let body;
      try { body = await readBody(req, 512); }
      catch { return sendJson(res, 400, { ok: false, error: 'invalid' }, headers); }
      const result = updateDecisionSettings(body, STATE_DB, process.env);
      if (result.body.ok && !result.body.previewEnabled) {
        PROACTIVE.clearDispatch?.();
        TUTOR.clear();
      }
      return sendJson(res, result.status, result.body, headers);
    }

    if (url === '/api/growth/decision-preview' && req.method === 'GET') {
      const preview = readDecisionPreview();
      const unavailable = preview?.reason === 'unavailable';
      res.writeHead(unavailable ? 503 : 200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...cors });
      return res.end(JSON.stringify(unavailable ? { ok: false, error: 'unavailable' } : { ok: true, decisionShadow: preview }));
    }

    if (url === '/api/growth/decision-feedback' && req.method === 'POST') {
      const headers = { ...cors, 'Cache-Control': 'no-store' };
      if (!isLoopback || !req.headers.origin || !originOk(req, port) ||
          req.headers.origin !== 'http://' + req.headers.host) {
        return sendJson(res, 403, { ok: false, error: 'forbidden' }, headers);
      }
      if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '')) {
        return sendJson(res, 400, { ok: false, error: 'invalid' }, headers);
      }
      let feedback;
      try { feedback = await readBody(req, 512); }
      catch { return sendJson(res, 400, { ok: false, error: 'invalid' }, headers); }
      const settings = decisionSettings(STATE_DB, process.env);
      if (!settings.ok) return sendJson(res, 503, { ok: false, error: 'unavailable' }, headers);
      if (!settings.previewEnabled) {
        return sendJson(res, 403, { ok: false, error: 'forbidden' }, headers);
      }
      const result = saveDecisionFeedback(feedback, STATE_DB, readDecisionPreview);
      return sendJson(res, result.status, result.body, headers);
    }

    if (url === '/api/growth/decision-queue' && (req.method === 'GET' || req.method === 'POST')) {
      const headers = { ...cors, 'Cache-Control': 'no-store' };
      const host = req.headers.host;
      const writing = req.method === 'POST';
      if (!isLoopback ||
          !['127.0.0.1:' + port, 'localhost:' + port].includes(host) || !originOk(req, port) ||
          ((writing || req.headers.origin) && req.headers.origin !== 'http://' + host)) {
        return sendJson(res, 403, { ok: false, error: 'forbidden' }, headers);
      }
      let action = null;
      if (writing) {
        if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '')) {
          return sendJson(res, 400, { ok: false, error: 'invalid' }, headers);
        }
        try { action = await readBody(req, 512); }
        catch { return sendJson(res, 400, { ok: false, error: 'invalid' }, headers); }
        if (!action) return sendJson(res, 400, { ok: false, error: 'invalid' }, headers);
      }
      const { ok, previewEnabled, startEnabled } = decisionSettings(STATE_DB, process.env);
      if (!ok) return sendJson(res, 503, { ok: false, error: 'unavailable' }, headers);
      if (!previewEnabled) return sendJson(res, 403, { ok: false, error: 'forbidden' }, headers);
      const result = decisionQueue(action, STATE_DB, startEnabled ? readTimerCandidate : readDecisionPreview);
      if (result.body.ok) result.body.startEnabled = startEnabled;
      return sendJson(res, result.status, result.body, headers);
    }

    if (url === '/api/growth/decision-start' && req.method === 'POST') {
      const headers = { ...cors, 'Cache-Control': 'no-store' };
      if (!isLoopback || !req.headers.origin ||
          !originOk(req, port) || req.headers.origin !== 'http://' + req.headers.host) {
        return sendJson(res, 403, { ok: false, error: 'forbidden' }, headers);
      }
      if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '')) {
        return sendJson(res, 400, { ok: false, error: 'invalid' }, headers);
      }
      let body;
      try { body = await readBody(req, 512); }
      catch { return sendJson(res, 400, { ok: false, error: 'invalid' }, headers); }
      const settings = decisionSettings(STATE_DB, process.env);
      if (!settings.ok) return sendJson(res, 503, { ok: false, error: 'unavailable' }, headers);
      if (!settings.startEnabled) {
        return sendJson(res, 403, { ok: false, error: 'forbidden' }, headers);
      }
      const result = startQueuedTimer(body, STATE_DB, readTimerCandidate, startConfirmedTimer);
      return sendJson(res, result.status, result.body, headers);
    }

    if (url === '/api/growth/dashboard' && req.method === 'GET') {
      const watchSt = WATCH.status();
      const coh = getAttentionCoherence();
      const dash = GROWTH.getDashboard({
        studyPage: currentStudyPage(),
        vitalState: watchSt.hostVitalState,
        quotaSummary: QUOTA2.summary(),
        attentionCoherence: coh,
      });
      dash.attentionCoherence = coh;
      dash.guidance = todayGuidance(watchSt);
      const shadow = readDecisionPreview(dash);
      if (shadow) dash.decisionShadow = shadow;
      dash.autopilot = getAutopilotProgress(dash);
      const validSum = VALIDT.summary() || {};
      const studyToday = readStudy();
      const stateToday = readState();
      const exNow = exchangeRatioNow();
      const prNow = penaltyRatioNow();
      const pendingSec = Math.round(Number(validSum.pendingSec) || 0);
      const liveFresh = Date.now() - (lastStudyTelemetry.updatedAt || 0) <= Math.max(15000, INTERVAL * 3);
      dash.studyLive = {
        learning: liveFresh && lastStudyTelemetry.learning,
        source: liveFresh ? lastStudyTelemetry.source : 'none',
        fgApp: liveFresh ? lastStudyTelemetry.fgApp : '',
        todayValidMin: Math.round((Number(validSum.validSec) || 0) / 60),
        todayEarnedMin: Number(studyToday.earnedMin) || 0,
        pendingSec,
        nextSettleInSec: pendingSec >= 300 ? 0 : Math.max(0, 300 - pendingSec),
        exchangeRatio: prNow.active ? prNow.dropTo : exNow.ratio,
      };
      const coinsNow = Number(dash.coins || 0);
      const affordableItems = (dash.shop || [])
        .filter((it) => it && Number(it.costCoins) > 0 && coinsNow >= Number(it.costCoins))
        .sort((a, b) => Number(a.costCoins) - Number(b.costCoins));
      dash.shopAffordable = affordableItems[0] || null;
      const questsRaw = GROWTH.loadQuests();
      const quickUsed = questsRaw.quickRechargeDate === todayStr() ? (Number(questsRaw.quickRechargeCount) || 0) : 0;
      dash.quickRecharge = {
        usedToday: quickUsed,
        remainingToday: Math.max(0, 3 - quickUsed),
        dailyLimit: 3,
      };
      dash.debtStatus = {
        missDays: Number(studyToday.missDays) || 0,
        todayTaskPenaltyMin: Number(stateToday.todayTaskPenaltyMin) || 0,
        penaltyRatioActive: Boolean(prNow.active),
        freshStartToday: studyToday.freshStartDate === todayStr(),
        canFreshStart: studyToday.freshStartDate !== todayStr() && (
          (Number(studyToday.missDays) || 0) >= 2
          || (Number(stateToday.todayTaskPenaltyMin) || 0) > 0
          || Boolean(prNow.active)
          || ((QUOTA2.summary() || {}).remainMin || 0) <= 0
        ),
      };
      dash.cameraState = {
        ...CAMERA_STATE,
        fresh: CAMERA_STATE.enabled && (Date.now() - CAMERA_STATE.updatedAt < 30_000),
      };
      dash.deviceMesh = SENSOR_BUS.listDevices();
      dash.mijia = MIJIA.status();
      dash.mobileFocus = activeMobileFocus(Date.now());
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
      return res.end(JSON.stringify(dash));
    }

    if (url === '/api/growth/fresh-start' && req.method === 'POST') {
      if (!originOk(req, port)) {
        res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
        return res.end(JSON.stringify({ ok: false, msg: '只接受本机调用' }));
      }
      const today = todayStr();
      const study = readStudy();
      if (study.freshStartDate === today) {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
        return res.end(JSON.stringify({ ok: true, alreadyDone: true, creditedMin: 0, quota: QUOTA2.summary() }));
      }
      const prevMissDays = Number(study.missDays) || 0;
      study.missDays = 0;
      study.freshStartDate = today;
      writeStudy(study);
      const st = readState();
      st.todayTaskPenaltyMin = 0;
      writeState(st);
      const sys = sysLoad();
      if (sys.ratioPenalty) {
        sys.ratioPenalty = null;
        sysSave(sys);
      }
      let creditedMin = 0;
      const curRemain = (QUOTA2.summary() || {}).remainMin || 0;
      const seedMin = curRemain < 15 ? Math.max(0, Math.round(15 - curRemain)) : 0;
      if (seedMin > 0) {
        creditedMin = QUOTA2.addEarned(seedMin, {
          eventId: `fresh_start:${today}`,
          source: 'fresh_start',
          meta: { prevMissDays },
        });
        if (creditedMin > 0) {
          quotaAudit('fresh_start', creditedMin, `新周期清零起步（清零连续 ${prevMissDays} 天断档惩罚）`, { eventId: `fresh_start:${today}` });
        }
      }
      MOBILE.publishQuota().catch((error) => HEALTH.recordError('mobile', error, '新周期额度发布'));
      emitSystemPulse(
        'fresh_start',
        `🌱 新周期已开启：历史断档惩罚已清零${creditedMin > 0 ? `，赠送 +${creditedMin} 分钟起步自由额度` : ''}，今天轻装上阵！`,
        { priority: 'high', creditedMin },
      );
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
      return res.end(JSON.stringify({ ok: true, alreadyDone: false, prevMissDays, creditedMin, quota: QUOTA2.summary() }));
    }

    if (url === '/api/growth/reset/complete' && req.method === 'POST') {
      if (!originOk(req, port)) {
        res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
        return res.end(JSON.stringify({ ok: false, msg: '只接受本机调用' }));
      }
      const body = await readBody(req);
      const r = GROWTH.completeNeuralReset(body || {});
      // 生理叹息完成后清除本地注意力残留计数，恢复深度专注上下文
      ATTENTION_LOG.length = 0;
      lastDistractionAt = 0;
      if (r.ok && r.rewardExp > 0) {
        MOBILE.publishQuota().catch(error => HEALTH.recordError('mobile', error, '额度发布'));
        emitSystemPulse('neural_reset', `神经重置完成：注意力残留已清除 · +${r.rewardExp} EXP`);
      }
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
      return res.end(JSON.stringify(r));
    }

    if (url === '/api/growth/profile' && req.method === 'POST') {
      if (!originOk(req, port)) {
        res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
        return res.end(JSON.stringify({ ok: false, msg: '只接受本机调用' }));
      }
      const body = await readBody(req);
      const profile = GROWTH.updateProfile(body || {});
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
      return res.end(JSON.stringify({ ok: true, profile }));
    }

    if (url === '/api/growth/awaken' && req.method === 'POST') {
      if (!originOk(req, port)) {
        res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
        return res.end(JSON.stringify({ ok: false, msg: '只接受本机调用' }));
      }
      const body = await readBody(req);
      const r = GROWTH.awaken(body || {});
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
      return res.end(JSON.stringify(r));
    }

    if (url === '/api/growth/export' && req.method === 'GET') {
      const bundle = GROWTH.exportBundle({
        quotaSummary: QUOTA2.summary(),
        watchStatus: WATCH.status(),
      });
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Disposition': `attachment; filename="studyguard-growth-${todayStr()}.json"`,
        ...cors,
      });
      return res.end(JSON.stringify(bundle, null, 2));
    }

    if (url === '/api/growth/export/markdown' && req.method === 'GET') {
      const alm = GROWTH.exportMarkdownAlmanac();
      res.writeHead(200, {
        'Content-Type': 'text/markdown; charset=utf-8',
        'Content-Disposition': `attachment; filename="${alm.filename}"`,
        ...cors,
      });
      return res.end(alm.markdown);
    }

    // 外部集成与系统健康路由（已拆出至 routes-integration.mjs）
    if (
      url.startsWith('/api/system/') ||
      url.startsWith('/api/obsidian/') ||
      url.startsWith('/api/devices/') ||
      url.startsWith('/api/mijia/') ||
      url.startsWith('/api/ai/') ||
      url.startsWith('/api/learning-path') ||
      url.startsWith('/api/evolution/') ||
      url.startsWith('/api/mobile/') ||
      url === '/download/mobile.apk' ||
      url === '/download/watch.apk' ||
      url === '/mobile-snap' ||
      url === '/api/growth/causal-insights'
    ) {
      const handled = await handleIntegrationRoutes(req, res, {
        mobileAttention, currentStudyPage,
        onMobileFocus: setMobileFocusLease,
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
        VALIDT,
        MOBILE,
        WATCH,
        SECRET_STORE,
        AI_AUTOPILOT,
        LOCAL_AI_RUNTIME,
        EVOLUTION,
        PROACTIVE,
        MEMORY_STORE,
        PROJECTS,
        COMPANION,
        EVAL_ENGINE,
        LEARNING_PATH,
        readPageDb: readCurrentPages,
        dataDir: DATA_DIR,
        projectRoot: path.resolve(DIR, '..'),
        ARCHIVE,
        getAiModelCfg: archiveModel,
        aiDispatch: AI_DISPATCH,
        cloudChat,
        getLearningModels: () => ({
          local: resolveT2(modelCfgOf(PAGE, (cfg && cfg.system && cfg.system.brain) || (cfg && cfg.brain) || {})),
          cloud: cfg && cfg.cloud && cfg.cloud.enabled !== false
            ? resolveT2({ t2: cfg.cloud })
            : resolveT2(PAGE),
        }),
        quotaAudit,
        pollMijiaAndBroadcast,
        onAfterRestore: () => reloadCfgIfChanged(true),
      });
      if (handled) return;
    }

    if (url === '/api/growth/vault/open' && req.method === 'POST') {
      if (!originOk(req, port)) {
        res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
        return res.end(JSON.stringify({ ok: false, msg: '只接受本机调用' }));
      }
      const vaultDir = path.join(DATA_DIR, 'vault');
      mkdirSync(vaultDir, { recursive: true });
      const alm = GROWTH.exportMarkdownAlmanac();
      writeFileSync(path.join(vaultDir, alm.filename), alm.markdown, 'utf8');
      if (process.platform !== 'win32') {
        res.writeHead(501, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
        return res.end(JSON.stringify({ ok: false, error: '当前平台不支持打开本地文件夹' }));
      }
      try {
        await launchDetachedProcess(spawn, 'explorer.exe', [vaultDir]);
      } catch (error) {
        res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
        return res.end(JSON.stringify({ ok: false, error: `打开年鉴目录失败：${error.message}` }));
      }
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
      return res.end(JSON.stringify({ ok: true, vaultDir, filename: alm.filename }));
    }

    // 系统全域健康自检 + 立即执行一次本地核心数据快照备份
    if (url === '/api/growth/selfcheck' && req.method === 'GET') {
      const bk = runRollingBackup();
      const qSum = QUOTA2.summary();
      const wSt = WATCH.status();
      const mCfg = resolveT2(modelCfgOf(PAGE, (cfg && cfg.brain) || {}));
      const dash = GROWTH.getDashboard({ vitalState: wSt.hostVitalState, quotaSummary: qSum });
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
      return res.end(JSON.stringify({
        ok: true,
        checks: {
          ledger: { ok: Number.isFinite(qSum.remainMin), epoch: qSum.epoch || 1, remainMin: qSum.remainMin },
          growth: { ok: true, hostLevel: dash.hostLevel, artifacts: (dash.insights && dash.insights.totalArtifacts) || 0, chronicle: (dash.chronicle || []).length },
          watch: { ok: !!(wSt && wSt.hostVitalState && wSt.hostVitalState.code !== 'unavailable'), state: (wSt && wSt.hostVitalState && wSt.hostVitalState.label) || '未接入' },
          aiBrain: { ok: !!(mCfg && (mCfg.local || mCfg.apiKey) && mCfg.model), model: (mCfg && mCfg.model) || '离线本地回退' },
          backup: { ok: bk.copied > 0, copied: bk.copied, dir: bk.targetDir },
        },
      }));
    }

    // 手动/自动触发系统自我进化评估（Closed-Loop Genome Evolution）
    if (url === '/api/growth/evolve' && req.method === 'POST') {
      if (!originOk(req, port)) {
        res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
        return res.end(JSON.stringify({ ok: false, msg: '只接受本机调用' }));
      }
      const evo = GROWTH.evolveSystem({
        force: true,
        vitalState: WATCH.status().hostVitalState,
        attentionCoherence: getAttentionCoherence(),
      });
      if (evo && evo.evolved) {
        emitSystemPulse('system_evolve', `🧬 系统完成自我进化（Gen ${evo.generation}）：${evo.entry.summary}`, { priority: 'high' });
      }
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
      return res.end(JSON.stringify(evo));
    }

    if (url === '/api/growth/template/export' && req.method === 'GET') {
      const tpl = GROWTH.exportTemplate();
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Disposition': `attachment; filename="studyguard-template-${todayStr()}.json"`,
        ...cors,
      });
      return res.end(JSON.stringify(tpl, null, 2));
    }

    if (url === '/api/growth/template/import' && req.method === 'POST') {
      if (!originOk(req, port)) {
        res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
        return res.end(JSON.stringify({ ok: false, msg: '只接受本机调用' }));
      }
      const body = await readBody(req);
      const r = GROWTH.importTemplate(body || {});
      if (r.ok) MOBILE.publishQuota().catch(error => HEALTH.recordError('mobile', error, '额度发布'));
      res.writeHead(r.ok ? 200 : 400, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
      return res.end(JSON.stringify(r));
    }

    if (url === '/api/growth/pairing' && req.method === 'GET') {
      if (!originOk(req, port)) {
        res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
        return res.end(JSON.stringify({ ok: false, msg: '只接受本机调用' }));
      }
      const mCfg = (cfg && cfg.mobile) || {};
      const relayUrl = String(mCfg.relayBaseUrl || '').trim();
      const device = String(mCfg.device || 'phone').trim();
      let deviceToken = '';
      try {
        const mj = JSON.parse(readFileSync(path.join(DATA_DIR, 'mobile.json'), 'utf8'));
        const rawTok = String(mj.deviceToken || mj.phoneToken || mj.pcToken || '');
        deviceToken = rawTok && SECRET_STORE ? SECRET_STORE.decryptString(rawTok) : rawTok;
      } catch (err) { log('GUARD-WARN', '', (err && err.message) || String(err)); }
      const pairUri = relayUrl && deviceToken
        ? `studyguard://pair?url=${encodeURIComponent(relayUrl)}&device=${encodeURIComponent(device)}&token=${encodeURIComponent(deviceToken)}`
        : '';
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
      return res.end(JSON.stringify({
        ok: true,
        configured: !!(relayUrl && deviceToken),
        relayUrl,
        device,
        pairUri,
      }));
    }
    if ((url.startsWith('/api/growth/') || url.startsWith('/api/proactive/') || url.startsWith('/api/memory/') || url.startsWith('/api/projects') || url.startsWith('/api/companion/') || url.startsWith('/api/eval/') || url.startsWith('/api/twin/') || url === '/api/camera/pulse') && await handleGrowthRoutes(req, res, { url, port, cors, originOk, isExtOrigin, readBody, GROWTH, QUOTA2, VALIDT, WATCH, OBSIDIAN, MOBILE, LEARNING_PATH, SENSOR_BUS, CAMERA_STATE, PROACTIVE, EVOLUTION, STRENGTH_FRONTIER, MEMORY_STORE, PROJECTS, COMPANION, EVAL_ENGINE, allowDirectionDraft: () => isLoopback && allowDirectionDraft(), embedText: embedMemoryText, PAGE, cfg, emitSystemPulse, getAttentionCoherence, resolveT2, modelCfgOf, chatText, aiDispatch: AI_DISPATCH, quotaAudit, flushValidStudy: settleValidStudy, log })) return;
    if ((url.startsWith('/api/growth/') || url === '/api/ext/brake-context' || url === '/api/ledger/emergency') && await handleCopilotRoutes(req, res, { cloudChat, cliAgents: CLI_AGENTS, aiDispatch: AI_DISPATCH, journal: COPILOT_JOURNAL, pendingActions: COPILOT_PENDING_ACTIONS, MEMORY_STORE, embedText: embedMemoryText, CAMERA_STATE, OBSIDIAN, isLoopback, url, port, cors, originOk, readBody, GROWTH, QUOTA2, VALIDT, WATCH, MIJIA, MOBILE, LEARNING_PATH, EVOLUTION, SSE_CLIENTS, MAX_SSE_CLIENTS, UNLOCK_PATH, PAGE, cfg, emitSystemPulse, getAttentionCoherence, resolveT2, modelCfgOf, chatText, quotaAudit, gradeFeynmanOffline, buildFullObsidianContext, isSubstantiveNote, log })) return;

    if (url === '/api/ledger/adjust' && req.method === 'POST') {
      if (!originOk(req, port)) {
        res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
        return res.end(JSON.stringify({ ok: false, msg: '只接受本机调用' }));
      }
      const body = await readBody(req);
      const sec = Math.round((Number(body.minutes) || 0) * 60);
      const reason = String(body.reason || '手动补偿更正').trim();
      const r = QUOTA2.addAdjustmentSec(sec, reason, { source: 'manual_adjust' });
      if (r.ok && sec !== 0) quotaAudit('adjustment', Math.round(sec / 60), reason, { sec });
      res.writeHead(r.ok ? 200 : 400, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
      return res.end(JSON.stringify({ ...r, quota: QUOTA2.summary() }));
    }

    if (url.startsWith('/api/ledger/events') && req.method === 'GET') {
      const u = new URL(req.url, 'http://127.0.0.1');
      const limit = Math.max(1, Math.min(200, Number(u.searchParams.get('limit')) || 40));
      const eventsPath = path.join(DATA_DIR, 'ledger-events.jsonl');
      let events = [];
      try {
        const txt = readFileSync(eventsPath, 'utf8').trim();
        if (txt) {
          events = txt.split('\n').slice(-limit).reverse().map((line) => {
            try { return JSON.parse(line); } catch { return { raw: line }; }
          });
        }
      } catch (err) { log('GUARD-WARN', '', (err && err.message) || String(err)); }
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
      return res.end(JSON.stringify({ ok: true, quota: QUOTA2.summary(), events }));
    }

    if (url === '/api/study/settle' && req.method === 'POST') {
      const s = studySummary();
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
      return res.end(JSON.stringify({ ok: true, ...s }));
    }

    if (url === '/api/study/config' && req.method === 'POST') {
      const body = await readBody(req);
      const r = setStudyConfig(body);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
      return res.end(JSON.stringify(r));
    }

    // 每日任务进度同步：完成一条立刻发额度，未完成的次日扣
    if (url === '/api/tasks/sync' && req.method === 'POST') {
      const body = await readBody(req);
      const r = syncTasks(body);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
      return res.end(JSON.stringify(r));
    }

    // ===== 任务清单：制定 / 发布 / 进度 / 判定 =====

    if (url === '/api/tasks/dispatch' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
      return res.end(JSON.stringify({ ok: true, ...taskDispatchInfo() }));
    }
    if (url === '/api/tasks/dispatch' && req.method === 'POST') {
      const body = await readBody(req);
      const r = setTaskDispatch(body);
      res.writeHead(r.ok ? 200 : 400, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
      return res.end(JSON.stringify(r));
    }

    // 旧任务计划接口现只接受一条当日随机任务，不允许替换固定项
    if (url === '/api/tasks/plan' && req.method === 'POST') {
      const body = await readBody(req);
      const r = addDailyRandomTaskNow(body.items, body.note || '', String(body.by || 'Agent'));
      res.writeHead(r.ok ? 200 : 400, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
      return res.end(JSON.stringify(r));
    }

    // 页面拉清单（含进度）。agent 发布过就看 pushedAt 变没变
    if (url === '/api/tasks/list') {
      const r = refreshTaskProgress({ settle: true });
      const t = readTasks();
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
      return res.end(JSON.stringify({
        ok: true,
        date: t.date,
        items: r.items || [],
        total: t.total,
        done: t.done,
        pushedAt: t.pushedAt,
        pushedBy: t.pushedBy,
        note: t.note,
        autoDone: TASK.autoDone === true,
        evidence: { realMin: r.realMin || 0, manualMin: r.manualMin || 0, totalMin: r.totalMin || 0 },
      }));
    }

    // 人不能勾完成。留这个入口只是为了给旧页面一个明确答复，不静默失败
    if (url === '/api/tasks/toggle' && req.method === 'POST') {
      res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
      return res.end(JSON.stringify({ ok: false, msg: '完成由系统判定，不能手动勾选' }));
    }

    // 系统结案：只有拿得出证据的时候才判得动
    if (url === '/api/tasks/settle' && req.method === 'POST') {
      const body = await readBody(req);
      const r = settleTask(String(body.id || ''), String(body.verdict || ''), body.reason || '');
      res.writeHead(r.ok ? 200 : 400, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
      return res.end(JSON.stringify(r));
    }

    // 界面主动重排也交给 Agent；定时发布仍按设置时间执行
    if (url === '/api/tasks/publish' && req.method === 'POST') {
      const r = requestTaskPlanNow();
      res.writeHead(r.ok ? 200 : 400, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
      return res.end(JSON.stringify(r));
    }

    // v2：任务提交（手动型任务：复盘、清待办）与拒绝
    if (url === '/api/tasks/submit' && req.method === 'POST') {
      const body = await readBody(req);
      const t = readTasks();
      const it = (t.items || []).find((x) => x.id === String(body.id || ''));
      if (!it) {
        res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
        return res.end(JSON.stringify({ ok: false, msg: '没找到这条任务' }));
      }
      it.submitText = String(body.text || '').slice(0, 500);
      it.submitAt = new Date().toISOString();
      const ctx = taskCtx();
      const j = judgeTask2(it, ctx);
      it.prog = j.prog;
      it.met = j.met;
      it.judgeWhy = j.why;
      let settled = null;
      if (j.met) {
        // 先把提交内容落盘：settleTask 会重新读一遍并复算，内存里的改动它看不见
        t.total = (t.items || []).length;
        t.done = (t.items || []).filter((x) => x.done).length;
        writeTasks(t);
        settled = settleTask(it.id, 'done', '提交内容已核对');
      } else {
        writeTasks(t);
      }
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
      return res.end(JSON.stringify({
        ok: true, id: it.id, met: j.met, why: j.why,
        settled: settled ? settled.ok : false,
        rewardMin: settled && settled.rewardMin ? settled.rewardMin : 0,
        msg: settled && settled.ok ? settled.msg : j.why,
      }));
    }

    if (url === '/api/tasks/reject' && req.method === 'POST') {
      const body = await readBody(req);
      const t = readTasks();
      const it = (t.items || []).find((x) => x.id === String(body.id || ''));
      if (!it) {
        res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
        return res.end(JSON.stringify({ ok: false, msg: '没找到这条任务' }));
      }
      if (it.done) {
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
        return res.end(JSON.stringify({ ok: false, msg: '已经完成的任务不能拒绝' }));
      }
      it.rejected = true;
      it.rejectedAt = new Date().toISOString();
      writeTasks(t);
      log('TASK-REJECT', it.key || '', it.text);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
      return res.end(JSON.stringify({ ok: true, msg: '已拒绝，这条算 1/3 次失败' }));
    }

    // 月度额度池 / 有效分钟：界面总览用
    if (url === '/api/quota2') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
      return res.end(JSON.stringify({
        ok: true,
        quota2: QUOTA2.summary(),
        valid: VALIDT.summary(),
        ratio: exchangeRatioNow(),
        penalty: penaltyRatioNow(),
      }));
    }

    if (url === '/api/valid/drop' && req.method === 'POST') {
      const body = await readBody(req);
      const r = VALIDT.dropMinute(body.minute);
      res.writeHead(r.ok ? 200 : 400, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
      return res.end(JSON.stringify(r));
    }

    // 判定：进度到哪了、算不算完成、卡在哪条
    if (url === '/api/tasks/judge') {
      const r = judgeTasks();
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
      return res.end(JSON.stringify(r));
    }

    if (url === '/api/tasks' ) {
      const st = readState();
      const t = readTasks();
      const same = t.date === st.date;
      const pg = same ? refreshTaskProgress({ settle: false }) : null;
      const t2 = TASK2();
      const ctx = taskCtx();
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
      return res.end(JSON.stringify({
        ok: true,
        date: same ? t.date : st.date,
        total: same ? t.total : 0,
        done: same ? t.done : 0,
        items: same ? (pg ? pg.items : t.items) : [],
        pushedAt: same ? t.pushedAt : '',
        evidence: pg ? { realMin: pg.realMin, manualMin: pg.manualMin, totalMin: pg.totalMin, validMin: pg.validMin } : null,
        // v2：任务不再按学时顺序分配，逐条独立判定
        v2: true,
        validMin: ctx.validMin,
        entertainMin: ctx.entertainMin,
        unlocks: ctx.unlocks,
        decay: t2.decay,
        rewardPerDone: 0,
        penaltyPerMiss: 0,
        maxPenaltyMin: 0,
        rewardToday: st.taskMin,
      }));
    }

    // 扩展加载后主动打一次招呼，界面据此自动判定「已装好」
    if (url === '/api/ext/hello' && req.method === 'POST') {
      const body = await readBody(req);
      noteExtPing(body.ext || body);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
      return res.end(JSON.stringify({ ok: true, port, at: new Date().toISOString() }));
    }

    // 浏览器扩展上报当前页面；判定结果写 pagestate.json，守护每轮据此决定倍率
    if (url === '/api/page' && req.method === 'POST') {
      const body = await readBody(req);
      if (body && body.ext) noteExtPing(body.ext);
      const r = await handlePage(body);
      if (r && r.tier) recordAttentionTier(r.tier, body && body.url);
      // 页面可见不代表窗口在前台。由桌面采样确认浏览器与学习状态后再分配实验。
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
      return res.end(JSON.stringify(r));
    }

    if (url === '/api/page/current') {
      const pg = readPage();
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
      const staleFallbackMult = Number(CHARGE.default) || 1;
      return res.end(JSON.stringify({ ok: true, page: pg, ...readCurrentPages(), weights: PAGE.weights, staleFallbackMult }));
    }

    if (url === '/api/page/vote' && req.method === 'POST') {
      const body = await readBody(req);
      if (body && body.ext) noteExtPing(body.ext);
      const r = handleVote(body);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
      return res.end(JSON.stringify(r));
    }

    if (url === '/api/page/model') {
      if (req.method === 'POST') {
        const body = await readBody(req);
        const r = setPageModel(body);
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
        return res.end(JSON.stringify(r));
      }
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
      return res.end(JSON.stringify(pageModelInfo()));
    }

    if (url === '/api/page/model/test' && req.method === 'POST') {
      const body = await readBody(req);
      const r = await testPageModel(body);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
      return res.end(JSON.stringify(r));
    }

    // 「系统」：等级、经验、成就、背包、消息流
    if (url === '/api/system') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
      return res.end(JSON.stringify(sysSnapshot()));
    }

    // 主动播报：页面拿「比上次见到的 id 大」的消息，断线重连也不会重复播
    if (url === '/api/notify') {
      const q = (req.url.split('?')[1] || '');
      const m = q.match(/since=(\d+)/);
      const since = Math.max(0, Number(m ? m[1] : 0));
      const s = sysLoad();
      const items = s.inbox.filter((x) => Number(x.id) > since);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
      return res.end(JSON.stringify({ ok: true, seq: s.seq, items }));
    }

    if (url === '/api/system/config' && req.method === 'POST') {
      const body = await readBody(req);
      const r = setSysConfig(body);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
      return res.end(JSON.stringify(r));
    }

    // ---------- 系统人格层 ----------
    if (url === '/api/system/brain' && req.method === 'GET') {
      const b = SYS.brain || DEFAULT_BRAIN;
      const r = resolveT2(modelCfgOf(PAGE, b));
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
      return res.end(JSON.stringify({
        ok: true,
        brain: {
          enabled: b.enabled !== false,
          persona: b.persona,
          provider: b.provider || '',
          protocol: b.protocol || '',
          baseUrl: b.baseUrl || '',
          model: b.model || '',
          hasKey: !!b.apiKey,
          apiKeyMasked: maskKey(b.apiKey),
          timeoutMs: b.timeoutMs,
          minGapSec: b.minGapSec,
          idleHours: b.idleHours,
          maxPerHour: b.maxPerHour,
          temperature: b.temperature,
        },
        personas: PERSONA_KEYS.map((k) => ({ key: k, name: PERSONAS[k].name, desc: PERSONAS[k].desc })),
        resolved: { provider: r.provider, protocol: r.protocol, model: r.model, baseUrl: r.bases[0] || '', local: !!r.local },
      }));
    }

    if (url === '/api/system/brain' && req.method === 'POST') {
      const body = await readBody(req);
      const r = setSysConfig({ brain: body || {} });
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
      return res.end(JSON.stringify(r));
    }

    // 试写一句：不落盘、不进消息队列，纯粹看这个人格此刻会说什么
    if (url === '/api/system/brain/test' && req.method === 'POST') {
      const body = await readBody(req);
      const b = { ...(SYS.brain || DEFAULT_BRAIN), ...(body && body.brain ? body.brain : {}) };
      const savedBase = String((SYS.brain || {}).baseUrl || '').replace(/\/+$/, '');
      const reqBase = String((body && body.brain && body.brain.baseUrl) || '').replace(/\/+$/, '');
      const baseChanged = !!(reqBase && savedBase && reqBase !== savedBase);
      if (body && body.brain && !body.brain.apiKey) {
        b.apiKey = baseChanged ? '' : ((SYS.brain || {}).apiKey || '');
      }

      const t0 = Date.now();
      const view = buildView({
        study: readStudy(),
        remainMin: 47, totalMin: 80, entMin: 18, tDone: 1, tTotal: 3, s: sysLoad(),
      });
      const cands = (body && Array.isArray(body.cands) && body.cands.length)
        ? body.cands
        : [
            { key: 'streak_risk', fact: '连击 6 天，今天还没有学习记录，现在是 21 点' },
            { key: 'task_miss', fact: '任务 1/3，还有 2 条没动' },
          ];
      const r = await brainDecide({ view, cands, pageCfg: PAGE, brain: b, force: true });
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
      return res.end(JSON.stringify({ ok: r.ok, item: r.item, err: r.err, ms: r.ms || (Date.now() - t0), model: r.model, retried: !!r.retried, raw: r.raw }));
    }

    // 用背包里的道具（经验加成卡）
    if (url === '/api/system/use' && req.method === 'POST') {
      const body = await readBody(req);
      const r = useSystemItem(body.item || BOOST_KEY);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
      return res.end(JSON.stringify(r));
    }

    // 「让它说一句」：先跑一遍规则；规则都不满足就随机来一句，保证有反馈
    if (url === '/api/system/say' && req.method === 'POST') {
      const items = await sysSay();
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
      return res.end(JSON.stringify({ ok: true, items }));
    }

    // ---------- agent 面板：给本机界面看，不走 agent token ----------
    // 只放行本机来源。不加这一层的话，任意网页都能读到 token 或把定位改成 admin
    if (url.startsWith('/api/agentpanel')) {
      const jh = { 'Content-Type': 'application/json; charset=utf-8', ...cors };
      if (!originOk(req, port)) {
        res.writeHead(403, jh);
        return res.end(JSON.stringify({ ok: false, msg: '只允许本机页面访问' }));
      }

      if (url === '/api/agentpanel' && req.method === 'GET') {
        const prof = profileOf(AGENT);
        const mf = agentManifest(!!AGENT.allowDanger, prof);
        const base = 'http://127.0.0.1:' + port;
        const snippetEntry = mcpEntry(port, AGENT.primaryClient || '');
        const snippet = JSON.stringify({
          mcpServers: {
            'study-guard': {
              ...snippetEntry,
            },
          },
        }, null, 2);
        const audit = readAudit(DATA_DIR, 30)
          .sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')));
        const agentPoll = readAgentPoll();
        res.writeHead(200, jh);
        return res.end(JSON.stringify({
          ok: true,
          profile: prof,
          primaryClient: AGENT.primaryClient || '',
          profileName: PROFILES[prof].name,
          profileDesc: PROFILES[prof].desc,
          profiles: PROFILE_KEYS.map((k) => ({
            key: k,
            name: PROFILES[k].name,
            desc: PROFILES[k].desc,
            count: agentManifest(!!AGENT.allowDanger, k).tools.length,
          })),
          token: AGENT.token,
          allowDanger: !!AGENT.allowDanger,
          tools: mf.tools,
          hidden: mf.hidden,
          total: mf.tools.length + mf.hidden,
          audit,
          activity: {
            lastPollAt: agentPoll.at,
            lastPollClient: agentPoll.client,
            activeWindowMs: AGENT_POLL_TTL_MS,
          },
          http: { url: base + '/api/agent/call', header: 'Authorization: Bearer <token>' + (AGENT.primaryClient ? '; X-StudyGuard-Client: ' + AGENT.primaryClient : '') },
          mcp: { path: MCP_PATH, snippet },
          mcpTargets: mcpTargets().map((t) => ({ ...mcpStatus(t, port), primary: t.key === AGENT.primaryClient })),
          ext: extStatus(port),
          jobs: pendingJobs().length,
        }));
      }

      // 一键把 MCP 写进某个客户端的配置文件
      if (url === '/api/agentpanel/mcp' && req.method === 'POST') {
        const body = await readBody(req);
        const r = installMcp(String(body.target || ''), port);
        res.writeHead(r.ok ? 200 : 400, jh);
        return res.end(JSON.stringify(r));
      }

      // 浏览器插件：查状态 / 一键安装 / 打开目录 / 复制路径
      if (url === '/api/agentpanel/ext' && req.method === 'GET') {
        res.writeHead(200, jh);
        return res.end(JSON.stringify({ ok: true, ext: extStatus(port) }));
      }
      if (url === '/api/agentpanel/ext' && req.method === 'POST') {
        const body = await readBody(req);
        const action = String(body.action || 'install');
        let r;
        if (action === 'opendir') {
          const done = openExtDir();
          r = { ok: done, msg: done ? '已打开扩展目录' : '目录还不存在，先点一下一键安装' };
        } else if (action === 'copy') {
          const done = copyToClip(EXT_DIR);
          r = { ok: done, msg: done ? '路径已复制' : '复制失败，手动复制上面的路径' };
        } else if (action === 'install') {
          r = installExt({
            target: String(body.target || ''), port,
            open: body.open !== false, clip: body.clip !== false,
          });
        } else {
          r = { ok: false, msg: '不认识的操作' };
        }
        res.writeHead(r.ok ? 200 : 400, jh);
        return res.end(JSON.stringify(r));
      }

      if (url === '/api/agentpanel/primary' && req.method === 'POST') {
        const body = await readBody(req);
        const key = String(body.client || '');
        if (key && !mcpTargets().some((t) => t.key === key)) {
          res.writeHead(400, jh);
          return res.end(JSON.stringify({ ok: false, msg: '未知的 Agent 客户端' }));
        }
        let backup;
        if (key) {
          const configured = installMcp(key, port);
          if (!configured.ok) {
            res.writeHead(400, jh);
            return res.end(JSON.stringify(configured));
          }
          backup = configured.backup;
        }
        const previous = AGENT.primaryClient || '';
        AGENT.primaryClient = key;
        try {
          writeFileAtomic(path.join(DATA_DIR, 'agent.json'), JSON.stringify(AGENT, null, 2), 'utf8');
        } catch (e) {
          AGENT.primaryClient = previous;
          res.writeHead(500, jh);
          return res.end(JSON.stringify({ ok: false, msg: '保存主 Agent 失败：' + e.message }));
        }
        const selected = mcpTargets().find((t) => t.key === key);
        const msg = key
          ? `已指定 ${selected.name} 负责写入和任务队列；重启该客户端后生效`
          : '已取消指定；所有客户端按当前权限工作';
        log('AGENT-PRIMARY', key, msg);
        res.writeHead(200, jh);
        return res.end(JSON.stringify({ ok: true, primaryClient: key, backup, msg }));
      }

      if (url === '/api/agentpanel/profile' && req.method === 'POST') {
        const body = await readBody(req);
        const want = String(body.profile || '');
        if (!PROFILE_KEYS.includes(want)) {
          res.writeHead(400, jh);
          return res.end(JSON.stringify({ ok: false, msg: '未知定位' }));
        }
        const previousProfile = AGENT.profile;
        AGENT.profile = want;
        try {
          writeFileAtomic(path.join(DATA_DIR, 'agent.json'), JSON.stringify(AGENT, null, 2), 'utf8');
        } catch (err) {
          AGENT.profile = previousProfile;
          log('GUARD-WARN', '', (err && err.message) || String(err));
          res.writeHead(500, jh);
          return res.end(JSON.stringify({ ok: false, msg: '保存定位失败：' + err.message }));
        }
        log('AGENT-PROFILE', '', '面板切换定位为 ' + PROFILES[want].name);
        res.writeHead(200, jh);
        return res.end(JSON.stringify({ ok: true, profile: want, msg: '已切换为「' + PROFILES[want].name + '」' }));
      }

      if (url === '/api/agentpanel/token' && req.method === 'POST') {
        const previousToken = AGENT.token;
        AGENT.token = randomBytes(24).toString('hex');
        try {
          writeFileAtomic(path.join(DATA_DIR, 'agent.json'), JSON.stringify(AGENT, null, 2), 'utf8');
        } catch (err) {
          AGENT.token = previousToken;
          log('GUARD-WARN', '', (err && err.message) || String(err));
          res.writeHead(500, jh);
          return res.end(JSON.stringify({ ok: false, msg: '重置 token 失败：' + err.message }));
        }
        log('AGENT-TOKEN', '', 'token 已重置');
        res.writeHead(200, jh);
        return res.end(JSON.stringify({ ok: true, token: AGENT.token, msg: 'token 已重置，正在用的 agent 要重新配置' }));
      }
    }

    // ---------- MCP Streamable HTTP 端点（POST /mcp） ----------
    if (url === '/mcp') {
      await handleMcpRoute(req, res, {
        readBody,
        agentGuard,
        getAgent: () => AGENT,
        agentManifest,
        profileOf,
        agentRunTool,
        AGENT_CTX,
        recordAgentPoll,
        audit,
        DATA_DIR,
        scrub,
        readResource: (uri) => {
          if (uri === 'studyguard://dashboard') {
            return GROWTH.getDashboard({
              vitalState: WATCH.status().hostVitalState,
              quotaSummary: QUOTA2.summary(),
              attentionCoherence: getAttentionCoherence(),
            });
          }
          if (uri === 'studyguard://quota') {
            return { quota: QUOTA2.summary(), validTime: VALIDT.summary() };
          }
          if (uri === 'studyguard://tasks') {
            return { quests: GROWTH.loadQuests(), dailyTasks: refreshTaskProgress({ settle: false }) };
          }
          return null;
        },
      });
      return;
    }

    // ---------- 外部 agent：Codex / DSH / 自写脚本 ----------
    // 这一组路由不走 cors 通配：只给本机、只给带 token 的调用方
    if (url.startsWith('/api/agent/')) {
      if (!agentGuard(req, res)) return;

      if (url === '/api/agent/manifest') {
        const client = String(req.headers['x-studyguard-client'] || '');
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({
          ...agentManifest(!!AGENT.allowDanger, profileOf(AGENT)),
          primaryClient: AGENT.primaryClient || '',
          client,
        }));
      }

      if (url === '/api/agent/audit') {
        const q = req.url.split('?')[1] || '';
        const m = q.match(/limit=(\d+)/);
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ ok: true, entries: readAudit(DATA_DIR, m ? Number(m[1]) : 30) }));
      }

      if (url === '/api/agent/call' && req.method === 'POST') {
        const body = await readBody(req);
        const tool = String(body.tool || '');
        const args = body.args && typeof body.args === 'object' ? body.args : {};
        const client = String(req.headers['x-studyguard-client'] || '');
        const t0 = Date.now();
        const r = await agentRunTool(tool, args, AGENT_CTX, {
          allowDanger: !!AGENT.allowDanger, profile: profileOf(AGENT),
          primaryClient: AGENT.primaryClient || '', client,
        });
        if (r.ok && tool === 'jobs_pending') recordAgentPoll(client);
        audit(DATA_DIR, {
          tool, ok: r.ok, ms: Date.now() - t0,
          args: scrub(args), msg: r.msg, src: client || req.socket.remoteAddress,
        });
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify(r));
      }

      res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ ok: false, msg: '没有这个 agent 路由' }));
    }

    if (url.startsWith('/api/dev/')) {
      if (!originOk(req, port)) {
        res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
        return res.end(JSON.stringify({ ok: false, msg: '只接受本机调用' }));
      }
      if (url === '/api/dev/status' && req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
        return res.end(JSON.stringify({ ok: true, ...devStatus() }));
      }
      if (url === '/api/dev/unlock' && req.method === 'POST') {
        const r = unlockDeveloper(await readBody(req));
        res.writeHead(r.ok ? 200 : 401, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
        return res.end(JSON.stringify(r));
      }
      if (devUnlockedUntil <= Date.now()) {
        res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
        return res.end(JSON.stringify({ ok: false, msg: '开发权限已锁定，请重新解锁' }));
      }
      if (url === '/api/dev/quota/pause' && req.method === 'POST') {
        const body = await readBody(req);
        const r = setDeveloperPause(body.paused === true);
        res.writeHead(r.ok ? 200 : 400, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
        return res.end(JSON.stringify(r));
      }
      if (url === '/api/dev/quota/reset' && req.method === 'POST') {
        const r = resetDeveloperQuota();
        res.writeHead(r.ok ? 200 : 400, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
        return res.end(JSON.stringify(r));
      }
      if (url === '/api/dev/quota/month-reset' && req.method === 'POST') {
        const r = resetDeveloperMonthQuota();
        res.writeHead(r.ok ? 200 : 400, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
        return res.end(JSON.stringify(r));
      }
      if (url === '/api/dev/tasks/reset' && req.method === 'POST') {
        const r = resetDeveloperTasksAndAchievements();
        res.writeHead(r.ok ? 200 : 400, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
        return res.end(JSON.stringify(r));
      }
      res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
      return res.end(JSON.stringify({ ok: false, msg: '没有这个开发权限路由' }));
    }

    if (url === '/api/action' && req.method === 'POST') {
      const body = await readBody(req);
      if (['addmin', 'pause', 'resume', 'focus', 'unfocus'].includes(String(body.type || ''))) {
        res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
        return res.end(JSON.stringify({ ok: false, msg: '额度卡片的手动额度与计时操作已关闭' }));
      }
      const r = await handleAction(body);
      await uiSnapshot(true);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
      return res.end(JSON.stringify(r));
    }

    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('not found');
    } catch (err) {
      const status = err && Number.isInteger(err.statusCode) && err.statusCode >= 400 && err.statusCode < 500
        ? err.statusCode
        : 500;
      if (status >= 500) {
        log('HTTP-ERR', url, (err && err.stack) || String(err));
      }
      if (!res.headersSent) {
        res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
      }
      if (!res.writableEnded) {
        res.end(JSON.stringify(
          status >= 500
            ? { ok: false, error: 'internal error' }
            : { ok: false, code: err.code || 'BAD_REQUEST', error: err.message || 'bad request' },
        ));
      }
    }
  });

  server.on('error', (e) => {
    console.error(`端口 ${port} 启动失败：${e.message}`);
    console.error('换一个端口：node guard.mjs --ui 39101');
    process.exit(1);
  });

  ACTIVE_UI_PORT = port;
  server.headersTimeout = 10_000;
  server.keepAliveTimeout = 5_000;
  server.listen(port, resolveListenHost(cfg), () => {
    const url = `http://127.0.0.1:${port}/`;
    console.log(`界面已启动：${url}`);
    console.log('按 Ctrl+C 关闭。面板本身不计时（计时由守护循环负责），学习页面通过它的接口换额度。');
    console.log(`外部 agent 接口：GET ${url}api/agent/manifest（token 在 ${path.join(DATA_DIR, 'agent.json')}）`);
    if (resolveListenHost(cfg) === '0.0.0.0' || (cfg && cfg.network && cfg.network.lanEnabled)) {
      const mdns = createMdnsAdvertiser({
        instanceName: `StudyGuard-${os.hostname().slice(0, 20)}`,
        port,
        getIpv4: detectBestLanIp,
        onError: (err) => log('MDNS-WARN', '', (err && err.message) || String(err)),
      });
      mdns.start();
      server.once('close', () => mdns.stop());
    }
    // 小模型冷启动要十几秒，提前拉起来，别让第一次判定就超时
    if (PAGE.enabled !== false) {
      warmupT2(PAGE)
        .then((b) => console.log(b ? `页面分类模型已就绪：${b}（${PAGE.t2.model}）` : '页面分类模型未就绪，灰区页面先按中性处理'))
        .catch(() => {});
    }
    try {
      if (!process.env.GUARD_NO_OPEN) spawn('rundll32', ['url.dll,FileProtocolHandler', url], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
    } catch (err) { log('GUARD-WARN', '', (err && err.message) || String(err)); }
  });
}

// ---------- 命令 ----------

async function pageCheck() {
  reloadCfgIfChanged();
  const pg = readPage();
  const w = PAGE.weights || {};
  const t2r = resolveT2(PAGE);
  console.log('页面分类：' + (PAGE.enabled === false ? '已关闭（config.json → page.enabled）' : '开启'));
  console.log(`倍率：学习 ×${w.study}｜中性 ×${w.neutral}｜娱乐 ×${w.entertain}`);
  const cg = (CHARGE.rules || []).map((r) => `${r.name} ×${r.mult}`).join('｜');
  console.log(`应用分档：日常 ×${CHARGE.default}｜${cg || '没配规则'}${CHARGE.enabled === false ? '（已关闭）' : ''}`);
  console.log(`失效：${PAGE.staleSec} 秒没有新上报后回退到浏览器应用档（默认 ×${CHARGE.default}，自定义规则仍生效）`);
  console.log(`分类模型：${t2r.label}｜${t2r.model || '(未填)'}｜${t2r.local ? '本地' : '云端'}｜${t2r.bases[0] || '(未填端点)'}${t2r.local ? '' : t2r.hasKey ? '｜已配 key' : '｜缺 key'}`);
  if (!pg) {
    console.log('当前页面：没有上报记录 — 扩展可能没装，或装好后还没打开过网页');
  } else {
    console.log(`当前页面：${pg.host || '(无域名)'}｜${pg.fresh ? pg.tier + '（' + pg.layer + '，' + pg.ageSec + ' 秒前）' : '分类已过期 ' + pg.ageSec + ' 秒，已回退到浏览器应用档（默认 ×' + CHARGE.default + '）'}`);
    console.log(`标题：${(pg.title || '').slice(0, 60)}`);
    if (pg.reasons && pg.reasons.length) console.log('依据：' + pg.reasons.join(' / '));
  }

  const snap = await snapshot();
  if (!snap) { console.log('\n采样失败，列不出进程'); return; }
  console.log('\n前台窗口进程的计费倍率：');
  let max = 0;
  for (const r of snap.rows) {
    const n = weightOf(r);
    const isB = isBrowserProc(r.name, PAGE) ? '浏览器' : '普通  ';
    console.log(`  ${isB}  ${String(r.name).padEnd(26)} ×${n}  ${r.counting ? '计额度' : '放行'}`);
    if (r.counting) max = Math.max(max, n);
  }
  console.log(`\n本轮倍率 ×${max}` + (max === 0 ? '（全在学习页，不扣额度）' : max >= 2 ? '（娱乐页，双倍扣）' : '（正常扣）'));
}

function setPass(pwd) {
  if (!pwd || pwd.length < 4) {
    console.log('密码至少 4 位。用法：node guard.mjs --setpass 你的密码');
    process.exit(1);
  }
  const hash = hashPasswordSalted(pwd);
  cfg.passwordHash = hash;
  writeFileAtomic(CFG_PATH, JSON.stringify(cfg, null, 2), 'utf8');
  console.log('已设置密码（PBKDF2-SHA256 加盐哈希）');
  console.log('提示：忘记密码就删掉 config.json 里的 passwordHash 字段。');
}

function status() {
  const st = readState();
  const pauseUntil = readPauseUntil();
  const focusUntil = readFocusUntil();
  const modeText = MODE === 'quota' ? 'quota（白名单 + 共享额度）'
    : MODE === 'warn' ? 'warn（只记录）' : 'lock（黑名单拦截）';
  console.log(`模式：${modeText}`);
  console.log(`间隔：${INTERVAL / 1000}s｜进程树：${TREE_EVERY / 1000}s｜改名检测：${DETECT_RENAMED ? RENAMED_EVERY / 1000 + 's' : '关闭'}`);
  console.log(`密码：${cfg.passwordHash ? '已设置' : '⚠ 未设置'}`);

  if (MODE === 'quota') {
    console.log(quota2Line());
    console.log(`今日已用：${mmss(st.usedSec)}`);
    console.log(`白名单：${ALLOW_NAMES.size} 项 + 系统应用自动放行`);
    console.log(`空闲跳过：${IDLE_SKIP_MS / 1000} 秒无操作暂停计费`);
    const sy = studySummary();
    console.log(`学习：今日记录 ${sy.minutes} 分｜连击 ${sy.streak} 天｜兑换比例 1:${sy.ratio}`);
  } else {
    console.log(`解锁：${UNLOCK_MIN} 分钟/次｜每日上限：${MAX_PER_DAY < 0 ? '不限' : MAX_PER_DAY + ' 次'}`);
    console.log(`今日已解锁：${st.unlocks} 次`);
    console.log(`黑名单（${new Set(MATCH.values()).size} 项）：${[...new Set(MATCH.values())].join('、') || '空'}`);
  }

  if (focusUntil > Date.now()) console.log(`状态：专注中，剩余 ${Math.ceil((focusUntil - Date.now()) / 60000)} 分钟（一律不放行）`);
  else if (pauseUntil > Date.now()) console.log(`状态：暂停计费，剩余 ${Math.ceil((pauseUntil - Date.now()) / 60000)} 分钟`);
  else console.log('状态：正常运行');
}

async function enterFocus(minutes) {
  console.log(`进入专注模式 ${minutes} 分钟，先清场…`);
  const snap = await snapshot();
  if (snap) {
    const counting = snap.rows.filter((r) => r.counting);
    if (counting.length) {
      const pids = counting.map((r) => r.pid);
      const kr = await killAll(pids);
      log('FOCUS-CLEAN', counting.slice(0, 5).map((r) => r.name).join('、'), `清场结束 ${kr.ok}/${kr.total} 个进程`);
      console.log(`已结束 ${kr.ok} 个非白名单进程。`);
    } else {
      console.log('当前没有非白名单进程在跑。');
    }
  }
  writeFileSync(UNLOCK_PATH, JSON.stringify({ until: null, at: new Date().toISOString() }, null, 2));
  writeFileSync(FOCUS_PATH, JSON.stringify({
    until: new Date(Date.now() + minutes * 60000).toISOString(),
    minutes,
    at: new Date().toISOString(),
  }, null, 2));
  console.log(`\n专注中，${minutes} 分钟后自动解除。期间非白名单应用一开就被结束。`);
  console.log('提前退出：node guard.mjs --unfocus');
}

function setPause(m) {
  if (readFocusUntil() > Date.now()) {
    console.log('专注中，不提供暂停。要强制解除请用 --unfocus。');
    process.exit(1);
  }
  if (!m) {
    writeFileSync(UNLOCK_PATH, JSON.stringify({ until: null, at: new Date().toISOString() }, null, 2));
    log('MANUAL-RESUME');
    return console.log('已恢复计费。');
  }
  writeFileSync(UNLOCK_PATH, JSON.stringify({
    until: new Date(Date.now() + m * 60000).toISOString(), minutes: m, manual: true,
  }, null, 2));
  log('MANUAL-PAUSE', '', `${m} 分钟不计费`);
  console.log(`已暂停计费 ${m} 分钟。`);
}

const args = process.argv.slice(2);
const { idx, val } = cliArgs(args);

// ---------- 单例 ----------
//
// 一个数据目录只允许一个计时守护（--all），否则两个循环会同时改 state.json、重复扣额度；
// 同一个端口只允许一个界面服务（--ui），不同端口仍可并行，方便调试。
// 锁里存 PID，强杀（taskkill /F）不会清理锁文件，所以启动时先看 PID 还活着没，死了就直接接管。

const GUARD_LOCK = path.join(DATA_DIR, 'guard.lock');

function pidAlive(pid) {
  if (!pid) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

function readLock(file) {
  try {
    const j = JSON.parse(readFileSync(file, 'utf8'));
    return j && typeof j === 'object' ? j : null;
  } catch { return null; }
}

function lockPathOf(port, mode) {
  return mode === 'all' ? GUARD_LOCK : path.join(DATA_DIR, 'guard.ui.' + port + '.lock');
}

function acquireGuardLock(port, mode) {
  const file = lockPathOf(port, mode);
  const cur = readLock(file);
  if (cur && cur.pid && cur.pid !== process.pid && pidAlive(cur.pid)) {
    return { ok: false, file, holder: cur };
  }
  try {
    writeFileSync(file, JSON.stringify({
      pid: process.pid, port: Number(port) || 0, mode,
      at: new Date().toISOString(), data: DATA_DIR,
    }, null, 2), 'utf8');
  } catch (e) {
    return { ok: false, file, err: e.message };
  }
  const drop = () => {
    try {
      const j = readLock(file);
      if (j && j.pid === process.pid) unlinkSync(file);
    } catch (err) { log('GUARD-WARN', '', (err && err.message) || String(err)); }
  };
  const gracefulStop = () => {
    try { OBSIDIAN.stopWatcher(); } catch (err) { log('GUARD-WARN', '', (err && err.message) || String(err)); }
    try { if (typeof QUOTA2.flush === 'function') QUOTA2.flush(); } catch (err) { log('GUARD-WARN', '', (err && err.message) || String(err)); }
    try { if (typeof VALIDT.flush === 'function') VALIDT.flush(); } catch (err) { log('GUARD-WARN', '', (err && err.message) || String(err)); }
    try { STATE_DB.close(); } catch (err) { log('GUARD-WARN', '', (err && err.message) || String(err)); }
    drop();
  };
  process.on('exit', gracefulStop);
  process.on('SIGINT', () => { gracefulStop(); process.exit(0); });
  process.on('SIGTERM', () => { gracefulStop(); process.exit(0); });
  return { ok: true, file };
}

function reportLocked(lk) {
  const h = lk.holder || {};
  console.log('已经在跑了，这次不重复启动。');
  console.log(`  PID ${h.pid || '?'}｜端口 ${h.port || '?'}｜${h.mode === 'all' ? '计时守护' : '界面'}｜启动于 ${h.at || '?'}`);
  console.log('  锁文件 ' + lk.file);
  if (h.mode === 'all') console.log('  要换实例：先结束 PID ' + h.pid + '（或删掉锁文件）再启动。');
}

function reportLockError(lk) {
  console.log('锁文件写不进去：' + (lk.err || '未知原因'));
  console.log('  路径 ' + lk.file);
}

async function main() {
  if (idx('--setpass') >= 0) return setPass(args[idx('--setpass') + 1]);

  if (idx('--status') >= 0) return status();

  // 显示 / 初始化外部 agent 的 token
  if (idx('--agent-token') >= 0) {
    const a = ensureToken(DATA_DIR);
    const f = path.join(DATA_DIR, 'agent.json');
    const prof = profileOf(a);
    console.log(`token   ${a.token}`);
    console.log(`文件    ${f}`);
    console.log(`定位    ${PROFILES[prof].name}（${PROFILES[prof].desc}）`);
    console.log(`危险工具 ${a.allowDanger ? '已开放（password_set / data_reset 可用）' : '已禁用（把 allowDanger 改成 true 才开放）'}`);
    console.log('');
    console.log('可用工具：' + agentManifest(!!a.allowDanger, prof).tools.map((t) => t.name).join('、'));
    console.log('');
    console.log('用法：');
    console.log(`  curl -H "Authorization: Bearer ${a.token}" http://127.0.0.1:39100/api/agent/manifest`);
    console.log(`  curl -X POST -H "Authorization: Bearer ${a.token}" -H "Content-Type: application/json" \\`);
    console.log(`       -d '{"tool":"status"}' http://127.0.0.1:39100/api/agent/call`);
    return;
  }

  // 切换定位：observer（只读）/ coach（只读+说话，默认）/ admin（全权）
  if (idx('--agent-profile') >= 0) {
    const want = String(val('--agent-profile', '') || '').trim();
    if (!PROFILE_KEYS.includes(want)) {
      console.log('用法：node guard.mjs --agent-profile observer|coach|admin');
      console.log(PROFILE_KEYS.map((k) => `  ${k.padEnd(9)} ${PROFILES[k].desc}`).join('\n'));
      return;
    }
    const a = ensureToken(DATA_DIR);
    a.profile = want;
    writeFileSync(path.join(DATA_DIR, 'agent.json'), JSON.stringify(a, null, 2), 'utf8');
    AGENT = a;
    log('AGENT-PROFILE', '', `外部 agent 定位改为 ${PROFILES[want].name}`);
    console.log(`已切换为「${PROFILES[want].name}」：${PROFILES[want].desc}`);
    console.log('可用工具：' + agentManifest(!!a.allowDanger, want).tools.map((t) => t.name).join('、'));
    return;
  }

  if (idx('--ui') >= 0) {
    const p = val('--ui', 39100);
    const lk = acquireGuardLock(p, 'ui');
    if (!lk.ok) { lk.holder ? reportLocked(lk) : reportLockError(lk); return; }
    startArchive();
    return startUi(p);
  }

  // --all：同时开面板和计时守护。学习页面要靠面板的接口换额度
  if (idx('--all') >= 0) {
    const p = val('--all', 39100);
    const lk = acquireGuardLock(p, 'all');
    if (!lk.ok) { lk.holder ? reportLocked(lk) : reportLockError(lk); return; }
    startUi(p);
  }

  if (idx('--list') >= 0) {
    const r = await quotaScan(true);
    if (r) {
      const c = r.snap.rows.filter((x) => x.counting);
      console.log(`\n计额度的有 ${c.length} 个：${c.map((x) => x.name).join('、') || '无'}`);
      console.log('要放行某个应用，把它写进 config.json 的 whitelist（进程名不带 .exe）。');
    }
    return;
  }

  if (idx('--quota') >= 0) {
    const st = readState();
    console.log(quota2Line());
    console.log(`今日已用：${mmss(st.usedSec)}`);
    return;
  }

  if (idx('--pagecheck') >= 0) return pageCheck();

  // 立刻跑一次主动播报（不等 20 秒节流，也不管静默时段），用来验证规则
  if (idx('--say') >= 0) {
    reloadCfgIfChanged();
    const items = await notifierTick(true, true);
    if (!items.length) {
      console.log('这次没有要说的：条件没满足，或者今天已经说过同一条了。');
    } else {
      for (const m of items) console.log(`[${m.tone}] ${m.title}\n      ${m.body}`);
    }
    return;
  }

  // 成长概览：等级、经验、成就、背包
  if (idx('--system') >= 0) {
    const s = sysSnapshot();
    console.log(`等级 ${s.level} · ${s.title}｜经验 ${s.exp}/${s.need}（${Math.round(s.pct)}%）｜总经验 ${s.totalExp}`);
    console.log(`今日经验 ${s.todayExp}/${s.expCap}｜开箱 ${s.counters.boxesOpened} 次｜暴击 ${s.counters.crits} 次`);
    console.log(`背包：${Object.entries(s.items).filter(([, v]) => v).map(([k, v]) => `${k}×${v}`).join('、') || '空'}`);
    const done = s.achievements.filter((a) => a.done);
    console.log(`成就 ${done.length}/${s.achievements.length}：${done.map((a) => a.name).join('、') || '暂无'}`);
    console.log(`未解锁：${s.achievements.filter((a) => !a.done).map((a) => a.name + '(' + a.desc + ')').join('、')}`);
    return;
  }

  if (idx('--testmodel') >= 0) {
    reloadCfgIfChanged();
    const r = resolveT2(PAGE);
    console.log(`提供商 ${r.label}｜协议 ${r.protocol}｜模型 ${r.model || '(未填)'}｜${r.local ? '本地' : '云端'}`);
    console.log('端点 ' + (r.bases.join(' , ') || '(未填)'));
    console.log('测试中…');
    const t = await testModel(PAGE);
    if (t.ok) {
      console.log(`\n通过 ${t.ms}ms｜判定 ${t.tier}｜实际端点 ${t.baseUrl}`);
      console.log(`原始输出 ${t.raw}`);
    } else {
      console.log(`\n失败：${t.err}`);
    }
    return;
  }

  if (idx('--addmin') >= 0) {
    const m = val('--addmin', 15);
    const st = readState();
    st.bonusMin += m;
    writeState(st);
    log('QUOTA-ADD', '', `额度 +${m} 分钟（加时合计 ${st.bonusMin}）`);
    console.log(`月度额度 +${m} 分钟，当前剩余 ${mmss(QUOTA2.remainSec())}`);
    return;
  }

  if (idx('--study') >= 0) {
    const s = studySummary();
    console.log(`今日学习记录 ${s.minutes} 分钟｜连击 ${s.streak} 天｜兑换比例 1:${s.ratio}`);
    console.log(`今日兑换 ${s.earnedMin} 分钟额度`);
    console.log(quota2Line(s.quota2));
    if (s.sessions.length) {
      console.log('今天最近几次：');
      for (const x of s.sessions.slice(-5)) {
        console.log(`  ${new Date(x.at).toLocaleTimeString('zh-CN', { hour12: false })}  ${x.minutes} 分钟 → +${x.earnMin} 分${x.note ? '  ' + x.note : ''}`);
      }
    }
    return;
  }

  if (idx('--studyadd') >= 0) {
    const m = val('--studyadd', 0);
    const note = args[idx('--studyadd') + 2] && !args[idx('--studyadd') + 2].startsWith('--') ? args[idx('--studyadd') + 2] : '';
    const r = addStudy(m, note, 'cli');
    console.log(r.ok ? `记录 ${r.addedMinutes} 分钟｜兑换 +${r.earnedNow} 分（×${r.ratioNow}）｜今日累计 ${r.minutes} 分` : r.msg);
    if (r.ok) console.log(`月度池剩余：${mmss(r.remainSec)}`);
    return;
  }

  if (idx('--tasks') >= 0) {
    const st = readState();
    const t = readTasks();
    const same = t.date === st.date;
    console.log(same
      ? `今日任务：${t.done}/${t.total} 完成，未完成 ${Math.max(0, t.total - t.done)} 条`
      : '今天还没同步过任务（在学习页生成任务后会自动同步）');
    if (same) {
      for (const it of t.items) {
        console.log(`  ${it.done ? '✓' : '·'} ${String(it.text).padEnd(24)} ${Math.round((it.prog || 0) * 100)}%  ${it.why || ''}`);
      }
    }
    console.log('规则：完成给道具或额度（第 1/2/3 条系数 1 / 0.7 / 0.5），跨日未完成抽签惩罚');
    console.log(`今日任务已发奖励：${st.taskMin} 分`);
    return;
  }

  if (idx('--quota2') >= 0) {
    const s = QUOTA2.summary();
    const v = VALIDT.summary();
    console.log(quota2Line(s));
    console.log(`今日：前台 ${Math.round(v.frontSec / 60)} 分，有效 ${Math.round(v.validSec / 60)} 分，待结算 ${Math.round(v.pendingSec / 60 * 10) / 10} 分`);
    return;
  }

  if (idx('--preflight') >= 0) {
    const { hits } = await collectHits(true);
    if (!hits.length) {
      console.log('预检通过：黑名单内的程序一个都没在跑。');
      return;
    }
    console.log(`预检：发现 ${hits.length} 个黑名单进程正在运行`);
    for (const h of hits) console.log(`  ${h.app}  ${h.name}  PID ${h.pid}  (${h.why})`);
    process.exitCode = 1;
    return;
  }

  if (idx('--focus') >= 0) return enterFocus(val('--focus', 90));

  if (idx('--unfocus') >= 0) {
    writeFileSync(FOCUS_PATH, JSON.stringify({ until: null, at: new Date().toISOString() }, null, 2));
    log('MANUAL-UNFOCUS');
    return console.log('专注已解除。');
  }

  if (idx('--pause') >= 0) return setPause(val('--pause', 30));
  if (idx('--resume') >= 0) return setPause(0);
  if (idx('--unlock') >= 0) return setPause(val('--unlock', UNLOCK_MIN));
  if (idx('--lock') >= 0) return setPause(0);

  if (idx('--once') >= 0) {
    if (MODE === 'quota') await quotaScan(true);
    else await lockScan();
    return console.log('单次采样完成');
  }

  await buildProtect();
  if (!cfg.passwordHash) {
    console.log('⚠ 还没设密码。执行 node guard.mjs --setpass 你的密码 后，额度用完才会弹加时窗。\n');
  }

  const dispatchTick = () => {
    try { autoDispatchTasks(); }
    catch (e) { log('TASK-AUTO-ERR', '', String(e.message || e).slice(0, 180)); }
  };
  taskDispatchActive = true;
  dispatchTick();
  setInterval(dispatchTick, 15000);
  startArchive();

  if (MODE === 'quota') {
    const st = readState();
    const quota = QUOTA2.summary();
    console.log(`额度守护启动｜白名单 ${ALLOW_NAMES.size} 项 + 系统应用｜${quota.monthKey} 月度池剩余 ${mins(quota.remainSec)} 分钟｜今日已用 ${mmss(st.usedSec)}`);
    console.log(`每 ${INTERVAL / 1000}s 采样｜空闲 ${IDLE_SKIP_MS / 1000}s 暂停计费｜非白名单共用额度`);
    console.log('Ctrl+C 退出\n');
    const tick = async () => {
      try { await quotaScan(false); } catch (e) { log('ERR', '', String(e.message).slice(0, 120)); }
    };
    await tick();
    setInterval(tick, INTERVAL);

    let lastMobileSync = 0;
    const mobileTick = () => {
      const m = cfg.mobile || {};
      if (!m.enabled) return;
      const every = Math.max(15, Number(m.pollSec) || 60) * 1000;
      if (Date.now() - lastMobileSync < every) return;
      lastMobileSync = Date.now();
      MOBILE.sync()
        .then((r) => { if (!r.ok && r.msg) log('MOBILE-SYNC', '', r.msg); })
        .catch((e) => log('MOBILE-ERR', '', String((e && e.message) || e)));
    };
    setTimeout(mobileTick, 5000);
    setInterval(mobileTick, 5000);

    let lastWatchSync = 0;
    const watchTick = () => {
      const w = cfg.watch || {};
      if (!w.enabled) return;
      const every = Math.max(15, Number(w.pollSec) || 60) * 1000;
      if (Date.now() - lastWatchSync < every) return;
      lastWatchSync = Date.now();
      WATCH.sync()
        .then((r) => { if (!r.ok && r.msg) log('WATCH-SYNC', '', r.msg); })
        .catch((e) => log('WATCH-ERR', '', String((e && e.message) || e)));
    };
    setTimeout(watchTick, 7000);
    setInterval(watchTick, 5000);
  } else {
    console.log(`黑名单守护启动｜${MODE}｜每 ${INTERVAL / 1000}s 检查｜名单 ${new Set(MATCH.values()).size} 项`);
    console.log('Ctrl+C 退出\n');
    lockScan();
    setInterval(lockScan, INTERVAL);
  }
}

main();
