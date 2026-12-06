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
import { classifyPage, setOverride as setPageOverride, isBrowserProc, warmupT2, testModel, chatText, resolveT2, PROVIDERS, DEFAULT_PAGE_CFG, setAgentBridge } from './pagebrain.mjs';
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
import { ensureToken, tokenOk, originOk, audit, scrub, manifest as agentManifest, runTool as agentRunTool, readAudit, profileOf, PROFILE_KEYS, PROFILES } from './agent.mjs';
// 系统人格层：决定「该不该开口、开口说什么」。只产出文字，不产生动作
import { decide as brainDecide, DEFAULT_BRAIN, PERSONAS, PERSONA_KEYS, looksLikeReport, modelCfgOf } from './brain.mjs';
// 手机用量同步：云端只传累计秒数，本机负责分类与扣池
import { createMobileSync, MOBILE_DEFAULT } from './mobile.mjs';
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
import { handleIntegrationRoutes } from './routes-integration.mjs';
import { launchDetachedProcess } from './process-launch.mjs';
import { buildFullObsidianContext } from './local-ai.mjs';
import { createAiAutopilot } from './ai-autopilot.mjs';
import { createEvolutionEngine } from './evolution-engine.mjs';
import { createLearningPath } from './learning-path.mjs';
import { gradeFeynmanOffline } from './causal-insights.mjs';
// StudyGuard 3.0 个人成长核心：宿主档案 + 多维属性 + 三类任务流
import { createGrowthEngine, isSubstantiveNote } from './growth.mjs';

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
  try { writeFileAtomic(CFG_PATH, JSON.stringify(cfg, null, 2), 'utf8'); } catch {}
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
    try { writeFileAtomic(CFG_PATH, JSON.stringify(cfg, null, 2), 'utf8'); } catch {}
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
    try { writeFileAtomic(CFG_PATH, JSON.stringify(cfg, null, 2), 'utf8'); } catch {}
  }
}
let cfgStamp = 0;
try { cfgStamp = statSync(CFG_PATH).mtimeMs; } catch {}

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
function reloadCfgIfChanged() {
  try {
    const m = statSync(CFG_PATH).mtimeMs;
    if (m === cfgStamp) return false;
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
      try { renameSync(LOG_PATH, LOG_PATH + '.1'); } catch {}
    }
    appendFileSync(LOG_PATH, line + '\n');
  } catch {}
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
  } catch {}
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

function readJson(p, def) {
  try { return JSON.parse(readFileSync(p, 'utf8')); } catch { return def; }
}

const WATCH = createWatchSync({
  dataDir: DATA_DIR,
  getConfig: () => cfg,
  secretStore: SECRET_STORE,
  log: (...a) => log(...a),
});

const GROWTH = createGrowthEngine({
  dataDir: DATA_DIR,
  log: (...a) => log(...a),
});
const LEARNING_PATH = createLearningPath(DATA_DIR);

let ACTIVE_UI_PORT = 39100;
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
  } catch {}
  return '127.0.0.1';
}

function buildExtraQuotaPayload() {
  try {
    const watchSt = WATCH.status();
    const dash = GROWTH.getDashboard({
      vitalState: watchSt.hostVitalState,
      quotaSummary: QUOTA2.summary(),
      attentionCoherence: getAttentionCoherence(),
    });
    const main = (dash.quests && dash.quests.main) || [];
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
      nextQuestTitle: main[0] ? main[0].title : '',
      activeSession: dash.activeSession || null,
      flowChannel: dash.flowChannel ? {
        zone: dash.flowChannel.zone,
        label: dash.flowChannel.label,
        recommendedMin: dash.flowChannel.recommendedMin,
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
  if (!SSE_CLIENTS.size) return;
  const payload = `event: pulse\ndata: ${JSON.stringify({ kind, message, meta, ts: Date.now() })}\n\n`;
  for (const client of SSE_CLIENTS) {
    try { client.write(payload); } catch { SSE_CLIENTS.delete(client); }
  }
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
      try { copyFileSync(src, path.join(targetDir, f)); copied++; } catch {}
    }
  }
  try {
    const dirs = readdirSync(backupRoot).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort();
    while (dirs.length > 7) {
      const old = dirs.shift();
      const oldPath = path.join(backupRoot, old);
      for (const f of readdirSync(oldPath)) try { unlinkSync(path.join(oldPath, f)); } catch {}
    }
  } catch {}
  return { ok: true, targetDir, copied };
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
  return { enabled, blockMin, validSec, progressPct, remainingMin };
}
setInterval(() => {
  try {
    const watchSt = WATCH.status();
    const coh = getAttentionCoherence();
    const dash = GROWTH.getDashboard({ vitalState: watchSt.hostVitalState, quotaSummary: QUOTA2.summary(), attentionCoherence: coh });
    const now = new Date();
    const nowMs = now.getTime();
    const today = todayStr(now);
    const autopilotOn = !(dash.profile && dash.profile.rules && dash.profile.rules.autopilot === false);
    const validSec = (VALIDT.summary() || {}).validSec || 0;

    // 0) 晨间零点击觉醒播报（06:00-11:30 首次产生真实活动时静默问候一次，告知今日精力、黄金窗与首推动作）
    if (autopilotOn && validSec >= 60 && now.getHours() >= 6 && now.getHours() < 12 && lastMorningPulseDate !== today) {
      lastMorningPulseDate = today;
      const rd = dash.readiness ? `状态规则估算 ${dash.readiness.score}/100` : '';
      const gw = (dash.chronobiology && dash.chronobiology.goldenSlot) ? `黄金窗 ${dash.chronobiology.goldenSlot.label}` : '';
      const nba = dash.nextBestAction ? `首推「${dash.nextBestAction.title}」` : '';
      emitSystemPulse('morning_awaken', `☀ 晨间觉醒：${[rd, gw, nba].filter(Boolean).join(' · ')}`);
    }

    // 1) 无感深度学习自动结算（每满一轮推荐心流时长自动入账，自动叠加实时共鸣增益）
    if (autopilotOn && validSec > 0) {
      const pg = readPage();
      const ctxLabel = (pg && pg.tier === 'study' && pg.title) ? pg.title : '';
      const ctxUrl = (pg && pg.tier === 'study' && pg.url) ? pg.url : '';
      const blockMin = (dash.flowChannel && dash.flowChannel.recommendedMin) || 25;
      const synergyMult = (dash.activeBuffs && dash.activeBuffs.expMultiplier) || 1;
      const curRemainMin = (QUOTA2.summary() || {}).remainMin;
      const autoRes = GROWTH.settleAmbientBlock({ currentValidSec: validSec, blockMin, contextLabel: ctxLabel, contextUrl: ctxUrl, synergyMult, remainMin: curRemainMin });
      if (autoRes && autoRes.settled) {
        if (autoRes.rewardMin > 0) {
          const got = QUOTA2.addEarned(autoRes.rewardMin, {
            eventId: autoRes.eventId,
            source: 'ambient_autopilot',
            meta: { blockIndex: autoRes.blockIndex, blockMin: autoRes.blockMin },
          });
          if (got > 0) quotaAudit('earn_quest', got, `无感托管自动结算第 ${autoRes.blockIndex} 轮`, { eventId: autoRes.eventId });
        }
        MOBILE.publishQuota().catch(() => {});
        emitSystemPulse(
          'ambient_settle',
          `✦ 无感结算第 ${autoRes.blockIndex} 轮（实测 ${autoRes.blockMin} 分）：+${autoRes.rewardExp} EXP · +${autoRes.rewardMin} 分预算 · +${autoRes.rewardCoins || 0} 成长币`,
          { priority: 'high', rewardExp: autoRes.rewardExp, rewardMin: autoRes.rewardMin, rewardCoins: autoRes.rewardCoins || 0 }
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
          MOBILE.publishQuota().catch(() => {});
          emitSystemPulse('git_commit', `✦ 检测到真实代码提交「${String(message || '').slice(0, 26)}」· +${gr.rewardExp} EXP / +${gr.rewardMin} 分 / +${gr.rewardCoins || 0} 币`, { priority: 'high' });
        }
      });
    }

    // 1.5) 日常支线零点击自动打卡（依据真实有效学习时长与手表实测睡眠/体征）
    if (autopilotOn) {
      const latestSleep = watchSt && watchSt.latest && watchSt.latest.metrics && watchSt.latest.metrics.sleep;
      const sleepMeta = watchSt && watchSt.latest && watchSt.latest.metricMeta && watchSt.latest.metricMeta.sleep;
      const watchSleepPayload = latestSleep && Number.isFinite(Number(latestSleep.hours))
        ? {
            hours: Number(latestSleep.hours),
            score: Number(latestSleep.score) || 0,
            measuredAt: (sleepMeta && sleepMeta.measuredAt) || (watchSt.latest && watchSt.latest.capturedAt) || '',
            stale: !!(sleepMeta && sleepMeta.stale),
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
        MOBILE.publishQuota().catch(() => {});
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
        const wmeta = watchSt.latest.metricMeta || {};
        const sigs = {};
        if (wm.sleep && wmeta.sleep && wmeta.sleep.quality === 'ok' && !wmeta.sleep.stale) {
          sigs.sleepHours = wm.sleep.hours;
          sigs.sleepScore = wm.sleep.score;
          const wMs = Date.parse(wmeta.sleep.measuredAt || watchSt.latest.capturedAt || '') || 0;
          if (wMs > 0) sigs.sleepWakeMs = wMs;
        }
        if (wm.hr && wmeta.hr && !wmeta.hr.stale) sigs.hr = wm.hr;
        if (wm.stress != null && wmeta.stress && !wmeta.stress.stale) sigs.stress = wm.stress;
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
        MOBILE.publishQuota().catch(() => {});
      }

      // 1.7) 浏览器深度阅读自动萃取（同一学习页停留满 12 分钟自动沉淀入知识星图与 FSRS）+ 自动感知开干启动专注
      const pgNow = readPage();
      if (pgNow && pgNow.tier === 'study' && pgNow.url && pgNow.title) {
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
      }
      const mainTop = dash.quests && dash.quests.main && dash.quests.main[0];
      if (!dash.activeSession && mainTop && validSec >= 300 && coh.switches30m === 0 && coh.cleanMin >= 5 && nowMs - lastAutoFocusAt >= 60 * 60_000) {
        lastAutoFocusAt = nowMs;
        const st = GROWTH.startSession(mainTop.id, { validSec });
        if (st && st.ok) {
          MOBILE.publishQuota().catch(() => {});
          emitSystemPulse('auto_focus', `⚡ 检测到已连续专注 ${coh.cleanMin} 分钟，自动启动主线「${mainTop.title}」倒计时`);
        }
      }
    }

    // 1.8) 主线零空窗自动续接：若今日主线为空，自动从阶段试炼或短板维度生成下一条主线
    if (autopilotOn && (!dash.quests || !dash.quests.main || dash.quests.main.length === 0)) {
      const rep = GROWTH.autoReplenishMainQuest({ flowChannel: dash.flowChannel });
      if (rep && rep.created && rep.item) {
        MOBILE.publishQuota().catch(() => {});
        emitSystemPulse('auto_quest', `✦ 系统已为你自动续接主线：「${rep.item.title}」`);
      }
    }

    // 2) 自动每日奇遇：当日实测有效学习满 5 分钟后自动派发，无需手动抽卡
    if (autopilotOn && validSec >= 300 && lastAutoEncounterDate !== today) {
      lastAutoEncounterDate = today;
      const enc = GROWTH.rollEncounter({ vitalState: watchSt.hostVitalState });
      if (enc && enc.ok && !enc.alreadyTriggered && enc.event) {
        MOBILE.publishQuota().catch(() => {});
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
        } catch {}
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
        { priority: 'high', hazardScore: dash.relapseRadar.hazardScore }
      );
    }
    HEALTH.recordOk('autopilot', `有效学习 ${Math.round(validSec / 60)} 分 · 余量 ${(QUOTA2.summary() || {}).remainMin || 0} 分`, '成长无感巡检');
    HEALTH.recordOk('quota', `月度余量 ${(QUOTA2.summary() || {}).remainMin || 0} 分`, 'P0 账本守护');
    const wLast = watchSt && watchSt.lastSyncAt ? watchSt.lastSyncAt : '';
    if (wLast) HEALTH.recordOk('watch', (watchSt.hostVitalState && watchSt.hostVitalState.label) || '已同步', '智能手表体征');
    const mSt = MOBILE.status();
    if (mSt && mSt.lastError) HEALTH.recordError('mobile', mSt.lastError, '手机 Relay 同步');
    else if (mSt && mSt.lastSyncAt) HEALTH.recordOk('mobile', `上次同步 ${mSt.lastSyncAt.slice(11, 19)}`, '手机 Relay 同步');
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
let lastAutoFocusAt = 0;
const STUDY_PAGE_TRACK = { url: '', title: '', tags: [], firstSeenAt: 0, captured: false };
const HEALTH = createHealthMonitor();
HEALTH.register('quota', 'P0 账本守护');
HEALTH.register('mobile', '手机 Relay 同步');
HEALTH.register('watch', '智能手表体征');
HEALTH.register('mijia', '米家存在雷达');
HEALTH.register('obsidian', 'Obsidian 双向库');
HEALTH.register('aiAutopilot', '本地 AI 无感托管');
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
  const r = await MIJIA.pollNow().catch((e) => {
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
let lastAutoEvoTriggerAt = 0;
const EVOLUTION = createEvolutionEngine({
  dataDir: DATA_DIR,
  GROWTH,
  getStudySecToday: () => {
    try {
      const vt = VALIDTIME && typeof VALIDTIME.summary === 'function' ? VALIDTIME.summary() : null;
      if (vt && Number.isFinite(Number(vt.validMinutes))) return Math.round(Number(vt.validMinutes) * 60);
    } catch {}
    const qSum = QUOTA2 && typeof QUOTA2.summary === 'function' ? QUOTA2.summary() : null;
    return Math.round(Number((qSum && qSum.earnedMin) || 0) * 30);
  },
  emitSystemPulse,
});
setInterval(() => {
  try {
    const r = EVOLUTION.settlePendingEpisodes();
    if (r && r.settled > 0) HEALTH.recordOk('evolution', `已客观结算 ${r.settled} 条策略反馈`, '4.0 自主进化引擎');
  } catch (e) {
    HEALTH.recordError('evolution', e, '4.0 自主进化引擎');
  }
}, 60 * 1000).unref();

// StudyGuard 3.1 本地 AI 全自动无感托管引擎（串行防并发、后台自动补齐播报/跨界顿悟/破冰/盲区/草稿/奇遇/语义链/自主调参）
const AI_AUTOPILOT = createAiAutopilot({
  dataDir: DATA_DIR,
  getAiModelCfg: () => resolveT2(modelCfgOf(PAGE, (cfg && cfg.system && cfg.system.brain) || (cfg && cfg.brain) || {})),
  GROWTH,
  QUOTA2,
  WATCH,
  MIJIA,
  HEALTH,
  EVOLUTION,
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
    try { host = new URL(String(urlStr || '')).hostname.replace(/^www\./, '').toLowerCase(); } catch {}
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
    while (ATTENTION_LOG.length && ATTENTION_LOG[0].at < cutoff) ATTENTION_LOG.shift();
  }
  lastAttentionTier = t;
}
function getAttentionCoherence() {
  const now = Date.now();
  const cutoff = now - 30 * 60_000;
  while (ATTENTION_LOG.length && ATTENTION_LOG[0].at < cutoff) ATTENTION_LOG.shift();
  const switches30m = ATTENTION_LOG.length;
  const validTodayMin = Math.round(((VALIDT.summary() || {}).validSec || 0) / 60);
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
    if (!cmd || !cmd.action) return;
    if (cmd.action === 'hit_protocol') {
      const q = GROWTH.loadQuests();
      const today = todayStr();
      const target = (q.protocols || []).find((pr) => pr && pr.lastHitDate !== today) || (q.protocols || [])[0];
      if (target) {
        const r = GROWTH.triggerProtocol(target.id);
        if (r && r.ok && r.rewardExp > 0) {
          emitSystemPulse('remote_protocol', `📱 手机远控践行契约：+${r.rewardExp} EXP`, { priority: 'high' });
        }
      }
    } else if (cmd.action === 'pause_30') {
      QUOTA2.startPause({ durationMin: 30, scope: 'consume', reason: 'remote_pause' });
      emitSystemPulse('remote_pause', '📱 手机远控已暂停计费 30 分钟');
    } else if (cmd.action === 'roll_encounter') {
      const r = GROWTH.rollEncounter({ vitalState: WATCH.status().hostVitalState });
      if (r && r.ok && r.event) emitSystemPulse('remote_encounter', `📱 手机远控触发奇遇：「${r.event.title}」`);
    } else if (cmd.action === 'create_quest' && cmd.payload && cmd.payload.title) {
      const item = GROWTH.createQuest({ kind: 'main', title: String(cmd.payload.title).trim(), attrId: 'auto' });
      emitSystemPulse('remote_quest', `📱 手机远控立项主线：「${item.title}」`);
    }
  },
  audit: quotaAudit,
  log: (...a) => log(...a),
});

const readPauseUntil = () => {
  const u = readJson(UNLOCK_PATH, {});
  return u.until ? new Date(u.until).getTime() : 0;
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
  return { ...rec, ageSec: Math.round(ageMs / 1000), fresh: ageMs < (Number(PAGE.staleSec) || 150) * 1000 };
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
    browser: norm(body.browser || 'default'),
    at: new Date().toISOString(),
  };
  const db = readPageDb();
  db.byApp[rec.browser] = rec;
  try { writeFileSync(PAGE_STATE_PATH, JSON.stringify(db, null, 2)); } catch {}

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
  try { cfgStamp = statSync(CFG_PATH).mtimeMs; } catch {}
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

// ---------- 学习账本 ----------

function readStudy() {
  const s = readJson(STUDY_PATH, {});
  return {
    date: typeof s.date === 'string' ? s.date : '',
    minutes: Number(s.minutes) || 0,
    earnedMin: Number(s.earnedMin) || 0,
    sessions: Array.isArray(s.sessions) ? s.sessions : [],
    streak: Number(s.streak) || 0,
    missDays: Number(s.missDays) || 0,
    lastMet: typeof s.lastMet === 'string' ? s.lastMet : '',
    history: Array.isArray(s.history) ? s.history.slice(-60) : [],
  };
}

function writeStudy(s) {
  const previous = readJson(STUDY_PATH, {});
  const next = { ...previous, ...s };
  writeFileSync(STUDY_PATH, JSON.stringify(next, null, 2));
}

// ---------- 每日任务账本 ----------

// 任务从「两个数字」升级成「一张清单」：
// 有了条目才能被 agent 制定、才能按学时算进度、才知道卡在哪一条。
// 老的 total/done 字段继续保留（旧页面/旧脚本上报时不炸）
function normTaskItem(x) {
  if (!x || typeof x !== 'object') return null;
  const text = String(x.text || '').replace(/\s+/g, ' ').trim().slice(0, 120);
  if (!text) return null;
  const est = Math.max(0, Math.min(600, Math.round(Number(x.est != null ? x.est : x.minutes) || 0)));
  const src = ['main', 'daily', 'extra', 'agent'].includes(x.src) ? x.src : 'agent';
  return {
    id: String(x.id || 't' + Math.random().toString(36).slice(2, 9)),
    text,
    est,
    baselineMin: Math.max(0, Math.min(1440, Math.round(Number(x.baselineMin) || 0))),
    src,
    done: !!x.done,
    // 谁结的案：agent 判的 / auto 自动达标 / user 是历史遗留（旧版手动勾的）
    by: x.done ? (['auto', 'agent'].includes(x.by) ? x.by : 'user') : '',
    prog: Math.max(0, Math.min(1, Number(x.prog) || 0)),
    met: !!x.met,
    doneAt: typeof x.doneAt === 'string' ? x.doneAt : '',
    dailyRole: ['fixed30', 'random'].includes(x.dailyRole) ? x.dailyRole : '',
    baselineValidMin: Math.max(0, Number(x.baselineValidMin) || 0),
    // 这条是谁定的：user / agent（agent 制定的会带一句为什么）
    why: String(x.why || '').slice(0, 160),
    // ---- v2 字段：任务类型 / 判定条件 / 奖励 / 拒绝 / 提交内容 ----
    // 少了这几个，重启一次任务就全变成「按学时算」，manual 和 allday 会当场失效
    key: String(x.key || '').slice(0, 40),
    kind: ['progress', 'manual', 'allday'].includes(x.kind) ? x.kind : 'progress',
    hint: String(x.hint || '').slice(0, 80),
    need: x.need && typeof x.need === 'object' ? { ...x.need } : {},
    reward: x.reward && typeof x.reward === 'object' ? { ...x.reward } : { kind: 'item' },
    submitText: String(x.submitText || '').slice(0, 500),
    submitAt: typeof x.submitAt === 'string' ? x.submitAt : '',
    rejected: !!x.rejected,
    rejectedAt: typeof x.rejectedAt === 'string' ? x.rejectedAt : '',
    pendingLate: !!x.pendingLate,
    judgeWhy: String(x.judgeWhy || '').slice(0, 120),
    at: typeof x.at === 'string' ? x.at : '',
    // 结案痕迹：被判未完成的时间与理由，次日结算要用
    missed: !!x.missed,
    missedAt: typeof x.missedAt === 'string' ? x.missedAt : '',
    verdictNote: String(x.verdictNote || '').slice(0, 160),
  };
}

function readTasks() {
  const t = readJson(TASKS_PATH, {});
  const items = Array.isArray(t.items) ? t.items.map(normTaskItem).filter(Boolean) : [];
  return {
    date: typeof t.date === 'string' ? t.date : '',
    total: Number(t.total) || items.length,
    done: Number(t.done) || items.filter((x) => x.done).length,
    syncedAt: typeof t.syncedAt === 'string' ? t.syncedAt : '',
    items,
    // agent 发布任务的时间戳，页面靠它决定要不要把新任务合进本地清单
    pushedAt: typeof t.pushedAt === 'string' ? t.pushedAt : '',
    pushedBy: typeof t.pushedBy === 'string' ? t.pushedBy : '',
    note: typeof t.note === 'string' ? t.note : '',
  };
}

function writeTasks(t) {
  writeFileSync(TASKS_PATH, JSON.stringify(t, null, 2));
}

// ---------- 任务进度：证据 → 百分比 ----------

// 今日学时的两个来源，分开列清楚，避免「这数字哪来的」说不明白：
// realSec 是守护自己数的（学习网页停留 + 专注时段），manual 是你在页面上记的
function studyEvidence() {
  const st = readState();
  const realMin = Math.round((Number(st.studyRealSec) || 0) / 60);
  const sv = readStudy();
  const manualMin = sv.date === todayStr() ? Number(sv.minutes) || 0 : 0;
  return { realMin, manualMin, totalMin: realMin + manualMin };
}

// 普通任务按各自条件判定；每日固定项先占30分钟有效证据，随机项只读后续分钟。
function taskCtx() {
  const st = readState();
  const ev = studyEvidence();
  const vs = VALIDT.summary();
  const validMin = vs.validSec > 0 ? Math.round(vs.validSec / 60) : ev.realMin;
  return {
    ...ev,
    validMin,
    frontMin: Math.round((vs.frontSec || 0) / 60),
    entertainMin: Math.round((Number(st.entertainSec) || 0) / 60),
    gameMin: Math.round((Number(st.gameSec) || 0) / 60),
    unlocks: Number(st.unlocks) || 0,
    streak: Number(readStudy().streak) || 0,
    now: new Date(),
  };
}

// 逐条独立判定：progress 看有效分钟，allday 看全天有没有破，manual 看提交内容
function applyTaskProgress(items, ctx, autoDone) {
  const c = typeof ctx === 'number' ? { validMin: ctx } : (ctx || {});
  const totalValidMin = Math.max(0, Number(c.validMin) || 0);
  const fixed = items.find((it) => it.dailyRole === 'fixed30');
  const random = items.find((it) => it.dailyRole === 'random');
  const fixedTarget = fixed
    ? Math.max(1, Number((fixed.need || {}).validMin) || Number(fixed.est) || 30)
    : (random ? 30 : 0);
  const allocation = allocateDailyProgress(totalValidMin, fixedTarget, random && random.baselineValidMin);
  const autoFinished = [];
  for (const it of items) {
    if (it.done) { it.prog = 1; it.met = true; continue; }
    if (it.rejected) { it.prog = 0; it.met = false; it.judgeWhy = '你拒绝了这条'; continue; }
    let itemCtx = c;
    if (it.dailyRole === 'fixed30') {
      itemCtx = { ...c, validMin: allocation.fixedMin };
    } else if (it.dailyRole === 'random') {
      itemCtx = { ...c, validMin: allocation.randomMin };
    }
    const r = judgeTask2(it, itemCtx);
    it.prog = r.prog;
    it.met = r.met;
    it.judgeWhy = r.why;
    it.why = it.why || r.why;
    it.pendingLate = !!r.pendingLate;
    // 先标记达标，实际结案只在 settle 分支进行。
    if (it.met && autoDone) autoFinished.push(it);
  }
  return autoFinished;
}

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
    } catch {}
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
  const baselineMin = studyEvidence().totalMin;
  const base = mode === 'append' && cur.date === today ? cur.items.slice() : [];

  let added = 0;
  for (const r of raw) {
    const it = normTaskItem(r);
    if (!it) continue;
    if (it.src === 'agent' || !it.src) it.src = 'agent';
    it.baselineMin = baselineMin;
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
    } catch {}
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
  try { cfgStamp = statSync(CFG_PATH).mtimeMs; } catch {}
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
    } catch {}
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
    } catch {}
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
    const evidenceMin = studyEvidence().totalMin;
    items = body.items.map(normTaskItem).filter(Boolean).slice(0, 20);
    // 完成状态只认后端记过的。页面报上来的 done 一律不信 ——
    // 否则改一下 localStorage 就能给自己刷满完成，规则当场作废。
    // trust 只能由进程内部传（判定/结算走的就是这条路），HTTP 入口拿不到
    for (const it of items) {
      const old = prev.items.find((x) => x.id === it.id);
      it.baselineMin = old && prev.date === today ? old.baselineMin : evidenceMin;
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

  if (taskMiss > 0 && !freeDay) {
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
    at: new Date().toISOString(), minutes: m, earnMin: earn,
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
  try { cfgStamp = statSync(CFG_PATH).mtimeMs; } catch {}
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
  } catch {}
}

function readJobs() {
  const j = readJson(JOB_PATH, {});
  return {
    seq: Number(j.seq) || 0,
    items: Array.isArray(j.items) ? j.items : [],
  };
}

function writeJobs(j) {
  try { writeFileSync(JOB_PATH, JSON.stringify(j, null, 2)); } catch {}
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
    } catch {}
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
  try { writeFileSync(AGENT_VERDICT_PATH, JSON.stringify(d, null, 2)); } catch {}
}

// 给 pagebrain / brain 用的桥
async function agentBridge({ kind, input, prompt, maxTokens }) {
  if (kind === 'classify') {
    const url = String((input && input.url) || '');
    let host = '';
    try { host = new URL(url).hostname; } catch {}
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
    try { cfg = JSON.parse(text || '{}'); } catch (e) {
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
const EXT_DIR = path.join(EXT_APPDATA, 'study-guard', 'extension');
const EXT_FILES = ['manifest.json', 'bg.js', 'cs.js', 'popup.html', 'popup.js', 'README.md'];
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
  try { cfgOk = Number(JSON.parse(readFileSync(path.join(EXT_DIR, 'config.json'), 'utf8')).port) === Number(port); } catch {}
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
  } catch {}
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

  const today = todayStr();
  const s = sysLoad();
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
  const emitFallback = (pool) => {
    const list = (pool || fresh).slice(0, 1);   // 一轮只说一条，避免一次弹五个气泡
    let last = null;
    for (const c of list) {
      const m = pushMsg(s, {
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
    pruneSeen(s);
    sysSave(s);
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
      const m = pushMsg(s, {
        kind: 'sys',
        tone: r.item.tone || 'info',
        title: r.item.title,
        body: r.item.body,
        dedupe: picked && picked.dedupe ? picked.dedupe : '',
      });
      if (m) {
        lastSpokeAt = Date.now();
        log('BRAIN-SAY', r.item.title,
          `${r.persona || B.persona}｜${r.ms}ms｜${r.model || ''}${r.retried ? '｜重写一次' : ''}`);
      } else {
        // 命中去重：这件事刚才说过了，标记已被占用，避免下一轮重复问模型
        log('BRAIN-DUP', r.item.title, '同一件事已经说过');
      }
    } catch (e) {
      log('BRAIN-ERR', '', String((e && e.message) || e));
      emitFallback(pool);
    } finally {
      brainBusy = false;
      pruneSeen(s);
      sysSave(s);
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
  try { cfgStamp = statSync(CFG_PATH).mtimeMs; } catch {}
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
  try { cfgStamp = statSync(CFG_PATH).mtimeMs; } catch {}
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
  try { cfgStamp = statSync(CFG_PATH).mtimeMs; } catch {}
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
  try { unlinkSync(TASK_PLAN_PATH); } catch {}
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

function runProbe(what) {
  return new Promise((resolve) => {
    if (!existsSync(PROBE)) return resolve(null);
    execFile('powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', PROBE, '-What', what],
      { maxBuffer: 64 * 1024 * 1024, windowsHide: true, timeout: 25000 },
      (err, stdout) => {
        const t = String(stdout || '').trim();
        if (!t) return resolve(null);
        try { return resolve(JSON.parse(t)); } catch { return resolve(null); }
      });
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

function buildTree(rows) {
  const byId = new Map();
  const children = new Map();
  for (const r of rows) {
    byId.set(r.id, r);
    if (!children.has(r.ppid)) children.set(r.ppid, []);
    children.get(r.ppid).push(r.id);
  }
  return { byId, children };
}

function descendantsOf(tree, rootPid) {
  const out = [];
  const seen = new Set([rootPid]);
  const q = [rootPid];
  let guard = 0;
  while (q.length && guard++ < 5000) {
    const cur = q.shift();
    for (const kid of tree.children.get(cur) || []) {
      if (seen.has(kid)) continue;
      seen.add(kid);
      out.push(kid);
      q.push(kid);
    }
  }
  return out;
}

function blockedAncestor(tree, pid) {
  let cur = pid;
  for (let i = 0; i < 10; i++) {
    const node = tree.byId.get(cur);
    if (!node || !node.ppid || node.ppid === cur) return null;
    cur = node.ppid;
    const n = tree.byId.get(cur);
    if (!n) return null;
    const k = norm(n.name);
    if (MATCH.has(k)) return MATCH.get(k);
  }
  return null;
}

// ---------- 额度分类 ----------

// 返回 null 表示「放行」，返回字符串表示「计入额度」及原因
function classify(proc) {
  const name = norm(proc.name);
  const p = String(proc.path || '').toLowerCase();

  if (PROTECT_NAMES.has(name)) return null;
  if (ALLOW_NAMES.has(name)) return null;
  if (p && ALLOW_PATHS.some((w) => p.startsWith(w))) return null;

  if (AUTO_SYSTEM) {
    if (p && p.startsWith(WIN_DIR)) return null;
    if (SYSTEM_NAMES.has(name)) return null;
  }

  return p || name || '未知进程';
}

// ---------- 按应用归组（界面用，底层仍按 PID 执行） ----------

// Windows 商店应用的路径里带版本号和发布者哈希，必须截到包名，否则升级后会被当成两个应用
function uwpPackage(p) {
  const i = p.indexOf('\\windowsapps\\');
  if (i < 0) return null;
  const rest = p.slice(i + '\\windowsapps\\'.length);
  const first = rest.split('\\')[0] || '';
  return first
    .replace(/_\d+(\.\d+)*_[a-z0-9]+$/i, '')
    .replace(/_[a-z0-9]{13}$/i, '')
    .replace(/_\d+(\.\d+)*$/, '');
}

// 应用的安装根目录：把 bin\cef\xxx 这类子目录收回上一级，
// 这样 steam.exe 和 steamwebhelper.exe 会归到同一个「Steam」
const ROOT_MARKS = ['\\program files (x86)\\', '\\program files\\', '\\local\\programs\\', '\\appdata\\roaming\\'];
function appRoot(dir) {
  const d = String(dir || '').toLowerCase();
  for (const m of ROOT_MARKS) {
    const i = d.indexOf(m);
    if (i < 0) continue;
    const rest = d.slice(i + m.length);
    const first = rest.split('\\')[0];
    if (first) return d.slice(0, i + m.length) + first;
  }
  return d;
}

function appKeyOf(proc) {
  const p = String(proc.path || '').toLowerCase();
  const n = norm(proc.name);
  if (!p) return 'n:' + n;
  // 系统目录里的程序按进程名分组，否则会把 system32 下互不相关的程序合成一个
  if (p.startsWith(WIN_DIR)) return 'n:' + n;
  const pkg = uwpPackage(p);
  if (pkg) return 'u:' + pkg;
  return 'd:' + appRoot(p.replace(/\\[^\\]+$/, ''));
}

// 产品名清理：去掉商标符号和 "Client WebHelper" 这类后缀
function cleanProd(s) {
  let v = String(s || '').replace(/[®™©]/g, '').replace(/\s+/g, ' ').trim();
  if (!v) return '';
  if (/windows.*operating system/i.test(v)) return '';
  if (/^(microsoft|system|unknown)$/i.test(v)) return '';
  v = v.replace(/\s*(client\s*)?(web\s*)?helper$/i, '')
       .replace(/\s*(renderer|crashpad|updater|service)s?$/i, '')
       .trim();
  return v;
}

function pretty(s) {
  return String(s || '')
    .replace(/[_-]+/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase())
    .trim();
}

function labelOf(proc, key) {
  const prod = cleanProd(proc.prod);
  if (prod) return prod;

  if (key.startsWith('d:')) {
    const seg = key.slice(2).split('\\').filter(Boolean).pop() || '';
    if (seg) return pretty(seg);
  }
  return pretty(String(proc.name || key));
}

// 把一次采样的行聚成应用组
function groupApps(rows) {
  const map = new Map();
  for (const r of rows) {
    const key = appKeyOf(r);
    if (!map.has(key)) {
      map.set(key, {
        key,
        label: labelOf(r, key),
        procs: [],
        counting: false,
        why: '',
        hasPath: !!r.path,
      });
    }
    const g = map.get(key);
    g.procs.push({ pid: r.pid, name: r.name, path: r.path || '', prod: r.prod || '' });
    if (r.counting) {
      g.counting = true;
      if (!g.why) g.why = r.why;
    }
    if (r.path) g.hasPath = true;
  }
  return [...map.values()].sort((a, b) => {
    if (a.counting !== b.counting) return a.counting ? -1 : 1;
    return a.label.localeCompare(b.label, 'zh');
  });
}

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
  try { cfgStamp = statSync(CFG_PATH).mtimeMs; } catch {}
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
    const why = classify(p);
    return { ...p, pid: p.id, counting: why !== null, why: why || '' };
  });
  return { idleMs: Number(raw.idle) || 0, rows };
}

// ---------- 有效分钟接线 ----------
// 判定「本轮有没有真实输入」：probe 每轮报一个 idleMs（系统级连续空闲时长）。
// 两轮之间按过键，这个数会掉下来；一直没动就一路上涨。比模拟鼠标可靠。
let lastIdleMs = -1;
let lastQ2Flush = 0;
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
  if (sum.pendingSec < (force ? 60 : 300)) return null;
  validSettling = true;
  try {
    const sec = VALIDT.settle();
    if (sec <= 0) return null;
    const min = Math.max(1, Math.round(sec / 60));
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
  // 「在学」= 学习页在前台，或专注模式且没有违规进程；
  // 若已接入本地视觉感知/毫米波在座雷达且确认宿主在座、无违规娱乐进程、未刷手机，支持「纸质书/手写演算」离线在座有效续计。
  if (dt > 0 && !paused) {
    const cpg = readPage();
    const onStudyPage = !!cpg && cpg.tier === 'study' && cpg.fresh;
    const focusStudy = focused && counting.length === 0;
    const fusedNow = SENSOR_BUS.fuse();
    const hasPhysicalSensor = fusedNow.presence.sources.some((id) => id !== 'pc-os');
    const physicalDeskStudy = hasPhysicalSensor
      && fusedNow.presence.present === true
      && counting.length === 0
      && (fusedNow.mobileEntertainSec || 0) === 0
      && (onStudyPage || focusStudy || !!(GROWTH.loadQuests().activeSession));
    const learning = ((onStudyPage || focusStudy) && !idle) || physicalDeskStudy;

    const hasInput = detectInput(snap) || physicalDeskStudy;
    const pageActive = (!!cpg && cpg.fresh && cpg.visible !== false) || physicalDeskStudy;

    if (learning) {
      st.studyRealSec = (Number(st.studyRealSec) || 0) + dt;
      writeState(st);
    }

    VALIDT.tick({ dtSec: dt, hasInput, pageActive, learning });
    if (learning) settleValidStudy(false);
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
  const chargeable = counting.filter((r) => weightOf(r) > 0);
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
      } catch {}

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

// 界面已经合并成一个页面：学习计划 + 额度守护 + 页面判定。优先用它，找不到再退回旧的 ui.html
const UI_CANDIDATES = [
  path.join(DIR, '..', 'learn-tracker', '学习计划系统.html'),
  path.join(DIR, 'ui.html'),
];
const UI_HTML = UI_CANDIDATES.find((p) => {
  try { return statSync(p).isFile(); } catch { return false; }
}) || UI_CANDIDATES[UI_CANDIDATES.length - 1];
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

  lastGroups = groupApps(snap.rows);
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
  return new Promise((resolve) => {
    let raw = '';
    let settled = false;
    const done = (val) => {
      if (settled) return;
      settled = true;
      resolve(val);
    };
    req.on('data', (d) => {
      if (settled) return;
      raw += d;
      if (raw.length > maxBytes) {
        done({});
        try { req.destroy(); } catch {}
      }
    });
    req.on('end', () => {
      try { done(JSON.parse(raw || '{}')); } catch { done({}); }
    });
    req.on('error', () => done({}));
    req.on('close', () => done({}));
  });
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
      } catch {}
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
      try { unlinkSync(TASK_PLAN_PATH); } catch {}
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

  const server = http.createServer(async (req, res) => {
    const url = req.url.split('?')[0];
    const cors = corsFor(req, url);

    try {
    if (req.method === 'OPTIONS') {
      res.writeHead(204, cors);
      return res.end();
    }

    // 局域网零信任隔离：非本机回环 IP 仅放行带 Bearer Token 的设备/手机同步与拍照接口、公开协议与局域网 APK 下载
    const remoteIp = String((req.socket && req.socket.remoteAddress) || '');
    const isLoopback = remoteIp === '127.0.0.1' || remoteIp === '::1' || remoteIp === '::ffff:127.0.0.1';
    if (!isLoopback) {
      const allowedLan = (url === '/api/devices/schema' && req.method === 'GET')
        || ((url === '/download/mobile.apk' || url === '/download/watch.apk') && (req.method === 'GET' || req.method === 'HEAD'))
        || (url === '/mobile-snap' && req.method === 'GET')
        || (url === '/api/devices/ingest' && req.method === 'POST' && tokenOk(req, AGENT.token))
        || (url === '/api/mobile/lan-sync' && req.method === 'POST' && tokenOk(req, AGENT.token))
        || (url === '/api/mobile/complete-pair' && req.method === 'POST')
        || (url === '/api/mobile/jitai-policy' && req.method === 'GET' && tokenOk(req, AGENT.token))
        || (url === '/api/ai/vision-note' && req.method === 'POST' && tokenOk(req, AGENT.token))
        || (url === '/api/ai/icebreaker' && req.method === 'POST' && tokenOk(req, AGENT.token));
      if (!allowedLan) {
        res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ ok: false, error: 'lan_forbidden' }));
      }
    }

    // 统一跨源防护：所有写操作（除使用 Bearer 鉴权的接口）及敏感 GET 均须通过 Origin 校验
    const isAgentApi = url.startsWith('/api/agent/') || url === '/api/agent';
    const isPairExchange = url === '/api/mobile/complete-pair' && req.method === 'POST';
    const isDeviceIngestWithToken = (
      url === '/api/devices/ingest' ||
      url === '/api/mobile/lan-sync' ||
      url === '/api/mobile/jitai-policy' ||
      url === '/api/ai/vision-note' ||
      url === '/api/ai/icebreaker'
    ) && tokenOk(req, AGENT.token);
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
      let html = '';
      try { html = readFileSync(UI_HTML, 'utf8'); } catch {
        html = '<h1>找不到界面文件</h1><p>应该在 outputs/learn-tracker/学习计划系统.html，或 outputs/app-guard/ui.html。</p>';
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end(html);
    }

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
        try { cfgStamp = statSync(CFG_PATH).mtimeMs; } catch {}
      } catch (e) {
        res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
        return res.end(JSON.stringify({ ok: false, msg: '配置写入失败：' + e.message }));
      }
      const tokenPath = path.join(DATA_DIR, 'mobile.json');
      if (typeof body.token === 'string' && body.token.trim()) {
        try {
          let old = {};
          try { old = JSON.parse(readFileSync(tokenPath, 'utf8')); } catch {}
          writeFileSync(tokenPath, JSON.stringify({ ...old, pcToken: body.token.trim(), updatedAt: new Date().toISOString() }, null, 2));
        } catch (e) {
          res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
          return res.end(JSON.stringify({ ok: false, msg: 'token 写入失败：' + e.message }));
        }
      }
      if (body.clearToken) {
        try { unlinkSync(tokenPath); } catch {}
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
        try { cfgStamp = statSync(CFG_PATH).mtimeMs; } catch {}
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
      const host3File = path.join(DIR, 'host3.html');
      if (existsSync(host3File)) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
        return res.end(readFileSync(host3File, 'utf8'));
      }
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('host3.html not found');
    }

    if ((url === '/hud' || url === '/hud/') && req.method === 'GET') {
      const hudFile = path.join(DIR, 'hud.html');
      if (existsSync(hudFile)) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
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
          const ct = rel.endsWith('.css')
            ? 'text/css; charset=utf-8'
            : (rel.endsWith('.mjs') || rel.endsWith('.js') ? 'application/javascript; charset=utf-8' : 'application/octet-stream');
          res.writeHead(200, { 'Content-Type': ct, 'Cache-Control': 'no-store' });
          return res.end(readFileSync(assetFile, 'utf8'));
        }
      }
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('asset not found');
    }

    if (url === '/api/growth/dashboard' && req.method === 'GET') {
      const watchSt = WATCH.status();
      const coh = getAttentionCoherence();
      const dash = GROWTH.getDashboard({
        vitalState: watchSt.hostVitalState,
        quotaSummary: QUOTA2.summary(),
        attentionCoherence: coh,
      });
      dash.attentionCoherence = coh;
      dash.autopilot = getAutopilotProgress(dash);
      dash.cameraState = {
        ...CAMERA_STATE,
        fresh: CAMERA_STATE.enabled && (Date.now() - CAMERA_STATE.updatedAt < 30_000),
      };
      dash.deviceMesh = SENSOR_BUS.listDevices();
      dash.mijia = MIJIA.status();
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
      return res.end(JSON.stringify(dash));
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
        MOBILE.publishQuota().catch(() => {});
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
      url.startsWith('/api/mobile/lan-') ||
      url === '/api/mobile/complete-pair' ||
      url === '/api/mobile/jitai-policy' ||
      url === '/api/mobile/apk-info' ||
      url === '/download/mobile.apk' ||
      url === '/download/watch.apk' ||
      url === '/mobile-snap' ||
      url === '/api/growth/causal-insights'
    ) {
      const handled = await handleIntegrationRoutes(req, res, {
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
        AI_AUTOPILOT,
        EVOLUTION,
        LEARNING_PATH,
        dataDir: DATA_DIR,
        projectRoot: path.resolve(DIR, '..'),
        getAiModelCfg: () => resolveT2(modelCfgOf(PAGE, (cfg && cfg.system && cfg.system.brain) || (cfg && cfg.brain) || {})),
        getLearningModels: () => ({
          local: resolveT2(modelCfgOf(PAGE, (cfg && cfg.system && cfg.system.brain) || (cfg && cfg.brain) || {})),
          cloud: resolveT2(PAGE),
        }),
        quotaAudit,
        pollMijiaAndBroadcast,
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
      if (r.ok) MOBILE.publishQuota().catch(() => {});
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
        deviceToken = String(mj.deviceToken || mj.phoneToken || mj.pcToken || '');
      } catch {}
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

    if (url === '/api/growth/quests' && req.method === 'POST') {
      if (!originOk(req, port)) {
        res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
        return res.end(JSON.stringify({ ok: false, msg: '只接受本机调用' }));
      }
      const body = await readBody(req);
      const item = GROWTH.createQuest(body || {});
      MOBILE.publishQuota().catch(() => {});
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
      return res.end(JSON.stringify({ ok: true, item }));
    }

    if (url === '/api/growth/quests/update' && req.method === 'POST') {
      if (!originOk(req, port)) {
        res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
        return res.end(JSON.stringify({ ok: false, msg: '只接受本机调用' }));
      }
      const body = await readBody(req);
      const r = GROWTH.updateQuest(String(body.id || ''), body || {});
      if (r.ok) MOBILE.publishQuota().catch(() => {});
      res.writeHead(r.ok ? 200 : 400, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
      return res.end(JSON.stringify(r));
    }

    if (url === '/api/growth/quests/delete' && req.method === 'POST') {
      if (!originOk(req, port)) {
        res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
        return res.end(JSON.stringify({ ok: false, msg: '只接受本机调用' }));
      }
      const body = await readBody(req);
      const r = GROWTH.deleteQuest(String(body.id || ''));
      if (r.ok) MOBILE.publishQuota().catch(() => {});
      res.writeHead(r.ok ? 200 : 400, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
      return res.end(JSON.stringify(r));
    }

    if (url === '/api/growth/session/start' && req.method === 'POST') {
      if (!originOk(req, port)) {
        res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
        return res.end(JSON.stringify({ ok: false, msg: '只接受本机调用' }));
      }
      const body = await readBody(req);
      const validSec = (VALIDT.summary() || {}).validSec || 0;
      const r = GROWTH.startSession(String(body.id || ''), { validSec, durationMin: body.durationMin });
      if (r.ok) MOBILE.publishQuota().catch(() => {});
      res.writeHead(r.ok ? 200 : 400, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
      return res.end(JSON.stringify(r));
    }

    if (url === '/api/growth/session/stop' && req.method === 'POST') {
      if (!originOk(req, port)) {
        res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
        return res.end(JSON.stringify({ ok: false, msg: '只接受本机调用' }));
      }
      const r = GROWTH.clearSession();
      MOBILE.publishQuota().catch(() => {});
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
      return res.end(JSON.stringify(r));
    }

    if (url === '/api/growth/quests/complete' && req.method === 'POST') {
      if (!originOk(req, port)) {
        res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
        return res.end(JSON.stringify({ ok: false, msg: '只接受本机调用' }));
      }
      const body = await readBody(req);
      const currentValidSec = (VALIDT.summary() || {}).validSec || 0;
      const wLatest = (WATCH.status() || {}).latest;
      const sleepMeta = wLatest && wLatest.metricMeta && wLatest.metricMeta.sleep;
      const watchSleepHours = (sleepMeta && sleepMeta.quality === 'ok' && !sleepMeta.stale)
        ? Number(wLatest.metrics && wLatest.metrics.sleep && wLatest.metrics.sleep.hours)
        : NaN;

      const r = GROWTH.completeQuest(String(body.id || ''), {
        ...(body || {}),
        currentValidSec,
        watchSleepHours,
        remainMin: (QUOTA2.summary() || {}).remainMin,
      });
      if (r.ok && !r.pendingReview && r.item && r.item.status) {
        const learningResult = LEARNING_PATH.get().tasks.some((task) => task.questId === r.item.id)
          ? LEARNING_PATH.recordOutcome({ questId: r.item.id, result: r.item.status === 'done' ? 'completed' : 'partial', difficulty: String(body.note || '') })
          : null;
        if (learningResult) emitSystemPulse('learning_feedback', `学习方向任务已收到成长任务反馈：${r.item.title}`, { priority: 'low' });
      }
      if (r.ok && !r.alreadyDone && !r.pendingReview && r.rewardMin > 0) {
        const eventId = `quest:${r.artifact ? r.artifact.id : body.id}`;
        const got = QUOTA2.addEarned(r.rewardMin, { eventId, source: 'growth_quest', meta: { questId: body.id, trustTier: r.trustTier } });
        if (got > 0) quotaAudit('earn_quest', got, `成长任务（${r.trustLabel || '已验证'}）：${r.item.title}`, { questId: r.item.id, eventId, trustTier: r.trustTier });
      }
      MOBILE.publishQuota().catch(() => {});
      res.writeHead(r.ok ? 200 : 400, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
      return res.end(JSON.stringify({ ...r, quota: QUOTA2.summary() }));
    }

    if (url === '/api/growth/quests/revoke' && req.method === 'POST') {
      if (!originOk(req, port)) {
        res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
        return res.end(JSON.stringify({ ok: false, msg: '只接受本机调用' }));
      }
      const body = await readBody(req);
      const artifactId = String(body.artifactId || '');
      const r = GROWTH.revokeArtifact(artifactId, { reason: body.reason || '诚实撤回未完成任务' });
      if (r.ok && !r.alreadyRevoked && r.revertMin > 0) {
        const eventId = `revoke:${artifactId}`;
        QUOTA2.addAdjustmentSec(-r.revertMin * 60, `诚实撤回：${r.artifact.questTitle}`, { eventId, source: 'honest_revoke' });
        quotaAudit('adjustment', -r.revertMin, `诚实撤回：${r.artifact.questTitle}`, { eventId, artifactId });
      }
      MOBILE.publishQuota().catch(() => {});
      res.writeHead(r.ok ? 200 : 400, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
      return res.end(JSON.stringify({ ...r, quota: QUOTA2.summary() }));
    }

    if (url === '/api/growth/recall' && req.method === 'POST') {
      if (!originOk(req, port)) {
        res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
        return res.end(JSON.stringify({ ok: false, msg: '只接受本机调用' }));
      }
      const body = await readBody(req);
      const r = GROWTH.completeRecall(String(body.artifactId || ''), { remembered: body.remembered !== false });
      if (r.ok) MOBILE.publishQuota().catch(() => {});
      res.writeHead(r.ok ? 200 : 400, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
      return res.end(JSON.stringify(r));
    }

    if (url === '/api/growth/encounter' && req.method === 'POST') {
      if (!originOk(req, port)) {
        res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
        return res.end(JSON.stringify({ ok: false, msg: '只接受本机调用' }));
      }
      const vitalState = (WATCH.status() || {}).hostVitalState || null;
      const r = GROWTH.rollEncounter({ vitalState });
      if (r.ok) MOBILE.publishQuota().catch(() => {});
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
      return res.end(JSON.stringify(r));
    }

    if (url === '/api/growth/trials' && req.method === 'POST') {
      if (!originOk(req, port)) {
        res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
        return res.end(JSON.stringify({ ok: false, msg: '只接受本机调用' }));
      }
      const body = await readBody(req);
      const r = GROWTH.createTrial(body || {});
      res.writeHead(r.ok ? 200 : 400, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
      return res.end(JSON.stringify(r));
    }

    if (url === '/api/growth/trials/step' && req.method === 'POST') {
      if (!originOk(req, port)) {
        res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
        return res.end(JSON.stringify({ ok: false, msg: '只接受本机调用' }));
      }
      const body = await readBody(req);
      const r = GROWTH.advanceTrialStep(String(body.trialId || ''), String(body.stepId || ''), { note: body.note || '', remainMin: (QUOTA2.summary() || {}).remainMin });
      if (r.ok && r.cleared && r.rewardMin > 0) {
        const eventId = `trial_clear:${body.trialId}`;
        const got = QUOTA2.addEarned(r.rewardMin, { eventId, source: 'growth_trial', meta: { trialId: body.trialId } });
        if (got > 0) quotaAudit('earn_quest', got, `试炼通关：${r.trial.title}`, { eventId });
      }
      if (r.ok) {
        MOBILE.publishQuota().catch(() => {});
        emitSystemPulse(r.cleared ? 'trial_clear' : 'trial_step', r.cleared ? `阶段试炼「${r.trial.title}」通关 +${r.rewardExp} EXP` : `推进试炼节点 +${r.rewardExp} EXP`, { rewardExp: r.rewardExp });
      }
      res.writeHead(r.ok ? 200 : 400, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
      return res.end(JSON.stringify({ ...r, quota: QUOTA2.summary() }));
    }

    if (url === '/api/camera/pulse' && req.method === 'POST') {
      if (!originOk(req, port)) {
        res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
        return res.end(JSON.stringify({ ok: false, msg: '只接受本机调用' }));
      }
      const body = await readBody(req);
      const enabled = body.enabled !== false;
      CAMERA_STATE.enabled = enabled;
      CAMERA_STATE.present = !!body.present;
      CAMERA_STATE.awaySec = Math.max(0, Math.round(Number(body.awaySec) || 0));
      CAMERA_STATE.ambientLuma = Math.max(0, Math.min(255, Math.round(Number(body.ambientLuma) || 120)));
      CAMERA_STATE.postureHint = ['normal', 'too_close', 'dark_room'].includes(body.postureHint) ? body.postureHint : 'normal';
      CAMERA_STATE.updatedAt = Date.now();
      if (!enabled) {
        emitSystemPulse('camera_disabled', '', { enabled: false });
      }
      if (enabled) {
        SENSOR_BUS.ingest({
          deviceId: 'pc-camera',
          deviceName: '本地视觉感知',
          deviceType: 'camera',
          capabilities: ['presence', 'environment'],
          ttlSec: 30,
          confidence: 0.9,
          signals: {
            present: CAMERA_STATE.present,
            awaySec: CAMERA_STATE.awaySec,
            ambientLuma: CAMERA_STATE.ambientLuma,
            postureHint: CAMERA_STATE.postureHint,
          },
        });
      }

      // 护眼/环境光温和提醒（20 分钟冷却，绝不刷屏）
      const nowMs = Date.now();
      if (enabled && CAMERA_STATE.present && nowMs - lastCameraCarePulseAt >= 20 * 60_000) {
        if (CAMERA_STATE.postureHint === 'too_close') {
          lastCameraCarePulseAt = nowMs;
          emitSystemPulse('camera_care', '◉ 视觉护眼提醒：距离屏幕偏近，建议微微后仰放松颈椎与睫状肌', { priority: 'low' });
        } else if (CAMERA_STATE.ambientLuma < 28 && (new Date().getHours() >= 19 || new Date().getHours() < 6)) {
          lastCameraCarePulseAt = nowMs;
          emitSystemPulse('camera_care', '◉ 环境光偏暗（亮度 ' + CAMERA_STATE.ambientLuma + '）：建议打开台灯，避免夜间用眼疲劳', { priority: 'low' });
        }
      }
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
      return res.end(JSON.stringify({ ok: true, cameraState: CAMERA_STATE }));
    }

    // (/api/devices/* 与 /api/mijia/* 已统一迁移至 routes-integration.mjs)

    if (url === '/api/growth/trials/reset-step' && req.method === 'POST') {
      if (!originOk(req, port)) {
        res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
        return res.end(JSON.stringify({ ok: false, msg: '只接受本机调用' }));
      }
      const body = await readBody(req);
      const r = GROWTH.resetTrialStep(String(body.trialId || ''), String(body.stepId || ''));
      if (r.ok) MOBILE.publishQuota().catch(() => {});
      res.writeHead(r.ok ? 200 : 400, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
      return res.end(JSON.stringify(r));
    }

    if (url === '/api/growth/trials/delete' && req.method === 'POST') {
      if (!originOk(req, port)) {
        res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
        return res.end(JSON.stringify({ ok: false, msg: '只接受本机调用' }));
      }
      const body = await readBody(req);
      const r = GROWTH.deleteTrial(String(body.trialId || ''));
      res.writeHead(r.ok ? 200 : 400, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
      return res.end(JSON.stringify(r));
    }

    // AI 系统史官：将今日全部真实成果、契约践行、心流状态与注意力连贯度凝练为编年史日结纪要
    if (url === '/api/growth/chronicle/synthesize' && req.method === 'POST') {
      if (!originOk(req, port)) {
        res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
        return res.end(JSON.stringify({ ok: false, msg: '只接受本机调用' }));
      }
      const coh = getAttentionCoherence();
      const dash = GROWTH.getDashboard({
        vitalState: WATCH.status().hostVitalState,
        quotaSummary: QUOTA2.summary(),
        attentionCoherence: coh,
      });
      const today = todayStr();
      const todayArts = (dash.recentArtifacts || []).filter((a) => a && a.status === 'verified' && a.ts && todayStr(new Date(a.ts)) === today);
      const p = dash.profile || {};
      const arch = dash.archetype || {};
      const dopa = dash.dopamineBaseline || {};
      const dopaSummary = dopa.insufficientData
        ? '行为节律估算：样本不足，暂不估分'
        : `行为节律估分 ${dopa.score}/100（非生理测量）`;
      const title = `${today} 宿主修行纪要`;
      let detail = todayArts.length
        ? `${p.hostName || '宿主'}（${arch.name || '稳健长跑者'}）今日共沉淀 ${todayArts.length} 条真实成果（代表：「${todayArts[0].questTitle}」），${dopaSummary}，秩序度 ${(dash.telemetry && dash.telemetry.orderIndex) || '--'}/100。`
        : `${p.hostName || '宿主'}今日处于蓄势整理阶段，${dopaSummary}，秩序度 ${(dash.telemetry && dash.telemetry.orderIndex) || '--'}/100，待明日开启新一轮推进。`;
      let usedAi = false;
      try {
        const mcfg = resolveT2(modelCfgOf(PAGE, (cfg && cfg.brain) || {}));
        if (mcfg && (mcfg.local || mcfg.apiKey) && mcfg.baseUrl && mcfg.model) {
          const artsStr = todayArts.map((a) => `「${a.questTitle}」${a.note ? `(${a.note.slice(0, 40)})` : ''}`).join('；') || '今日暂无新留痕';
          const out = await chatText(mcfg, [
            {
              role: 'system',
              content: '你是个人成长系统的「史官」，负责为宿主撰写每日成长编年史。用 75 字以内克制、凝练、有历史厚重感的现代中文写一段今日纪要，只陈述真实数据与收获，不浮夸不说教。',
            },
            {
              role: 'user',
              content: `宿主：${p.hostName || '宿主'} Lv.${dash.hostLevel} ${dash.hostTitle ? dash.hostTitle.name : ''}｜流派：${arch.name || '稳健长跑者'}（T型指数 ${arch.tShapeIndex || 0}）\n今日成果：${artsStr}\n注意力与行为节律：${coh.label} · ${dopaSummary}\n心流与秩序度：${(dash.flowChannel && dash.flowChannel.label) || ''} · 秩序度 ${(dash.telemetry && dash.telemetry.orderIndex) || '--'}/100 · 成长币 ${dash.coins ?? 0}\n连击：${(dash.insights && dash.insights.streak) || 0} 天`,
            },
          ], { maxTokens: 150, temperature: 0.6, timeoutMs: 9000 });
          const clean = String((out && out.text) || '').trim();
          if (clean.length >= 10) {
            detail = clean;
            usedAi = true;
          }
        }
      } catch {}
      const r = GROWTH.inscribeDailyChronicle({ title, detail });
      if (r.ok) emitSystemPulse('chronicle', `史官已铭刻「${title}」`, { usedAi });
      res.writeHead(r.ok ? 200 : 400, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
      return res.end(JSON.stringify({ ...r, usedAi }));
    }

    // AI 系统战略周报诊断（Kolb 经验学习圈 + 德鲁克反馈分析法）：输出「亮点突破 / 结构短板 / 下周唯一杠杆」
    if (url === '/api/growth/weekly/review' && req.method === 'POST') {
      if (!originOk(req, port)) {
        res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
        return res.end(JSON.stringify({ ok: false, msg: '只接受本机调用' }));
      }
      const dash = GROWTH.getDashboard({
        vitalState: WATCH.status().hostVitalState,
        quotaSummary: QUOTA2.summary(),
        attentionCoherence: getAttentionCoherence(),
      });
      const ins = dash.insights || {};
      const tel = dash.telemetry || {};
      const ch = dash.chronobiology || {};
      const fc = dash.forecast || {};
      const attrs = (dash.profile && dash.profile.attributes) || [];
      const rustyAttr = attrs.find((a) => a.rusty);
      const weakestAttr = attrs.slice().sort((a, b) => (a.exp || 0) - (b.exp || 0))[0] || { id: 'focus', name: '专注力' };

      let highlight = `近 7 日活跃 ${ins.activeDays7 || 0}/7 天，连击 ${ins.streak || 0} 天，日均 +${fc.expPerDay || 0} EXP${ch.goldenSlot ? `，实证黄金时段集中在「${ch.goldenSlot.label} ${ch.goldenSlot.id}」` : ''}。`;
      let bottleneck = rustyAttr
        ? `「${rustyAttr.name}」已连续 ${rustyAttr.daysSincePractice} 天未演练出现生锈迹象；内驱力中「${tel.lowestAxis || '自主感'}」相对偏低。`
        : `当前最短板属性为「${weakestAttr.name}」（Lv.${weakestAttr.level || 1}），内驱力中「${tel.lowestAxis || '自主感'}」提升空间最大。`;
      let nextLeverage = `下周在${ch.goldenSlot ? `「${ch.goldenSlot.label}」黄金窗` : '精力充沛时段'}，优先为「${(rustyAttr || weakestAttr).name}」安排 3 轮 25 分钟深度推进并留痕。`;
      let suggestedQuest = {
        title: `战略补强：推进「${(rustyAttr || weakestAttr).name}」核心突破 25 分钟`,
        attrId: (rustyAttr || weakestAttr).id,
        estMin: (dash.flowChannel && dash.flowChannel.recommendedMin) || 25,
      };
      let usedAi = false;
      try {
        const mcfg = resolveT2(modelCfgOf(PAGE, (cfg && cfg.brain) || {}));
        if (mcfg && (mcfg.local || mcfg.apiKey) && mcfg.baseUrl && mcfg.model) {
          const arts = (dash.recentArtifacts || []).slice(0, 6).map((a) => `「${a.questTitle}」`).join('、') || '暂无';
          const arch = dash.archetype || {};
          const dopa = dash.dopamineBaseline || {};
          const dopaSummary = dopa.insufficientData
            ? '行为节律估算：样本不足，暂不估分'
            : `行为节律估分 ${dopa.score}/100（非生理测量）`;
          const sb = dash.trajectorySandbox || {};
          const rd = dash.readiness || {};
          const epi = (dash.epiphanyBridges || [])[0];
          const out = await chatText(mcfg, [
            {
              role: 'system',
              content: '你是宿主的个人成长系统战略顾问（精通库伯经验学习圈与德鲁克反馈分析法）。根据近7日真实遥测数据，严格输出 JSON：{"highlight":"45字内亮点突破","bottleneck":"45字内结构短板","nextLeverage":"45字内下周唯一最高杠杆动作","questTitle":"22字内可立即立项的主线标题"}。只输出 JSON。',
            },
            {
              role: 'user',
              content: `宿主 Lv.${dash.hostLevel}｜天命流派：${arch.name || '稳健长跑者'}（T型指数 ${arch.tShapeIndex || 0}）｜近7日活跃 ${ins.activeDays7 || 0}/7 天｜连击 ${ins.streak || 0} 天｜日均 +${fc.expPerDay || 0} EXP（复利可提前 ${sb.daysSaved || 0} 天破境）｜香农熵秩序度 ${tel.orderIndex || 0}/100｜${dopaSummary}｜状态规则估算/本地留痕负荷比：${rd.score ?? '--'}/${rd.acwr ?? '常规'}（非生理测量）｜SDT短板：${tel.lowestAxis || ''}｜黄金时段：${ch.goldenSlot ? ch.goldenSlot.label + ch.goldenSlot.id : '未知'}｜短板/生锈属性：${(rustyAttr || weakestAttr).name}${epi ? `｜待打通跨界结构洞：${epi.conceptA}×${epi.conceptB}` : ''}｜近期成果：${arts}`,
            },
          ], { maxTokens: 280, temperature: 0.55, timeoutMs: 10000 });
          const raw = String((out && out.text) || '').trim();
          const m = raw.match(/\{[\s\S]*\}/);
          if (m) {
            const j = JSON.parse(m[0]);
            if (j.highlight && j.bottleneck && j.nextLeverage) {
              highlight = String(j.highlight).trim().slice(0, 120);
              bottleneck = String(j.bottleneck).trim().slice(0, 120);
              nextLeverage = String(j.nextLeverage).trim().slice(0, 120);
              if (j.questTitle) suggestedQuest.title = String(j.questTitle).trim().slice(0, 48);
              usedAi = true;
            }
          }
        }
      } catch {}
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
      return res.end(JSON.stringify({ ok: true, usedAi, highlight, bottleneck, nextLeverage, suggestedQuest }));
    }

    if (url === '/api/growth/protocols' && req.method === 'POST') {
      if (!originOk(req, port)) {
        res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
        return res.end(JSON.stringify({ ok: false, msg: '只接受本机调用' }));
      }
      const body = await readBody(req);
      const r = GROWTH.addProtocol(body || {});
      res.writeHead(r.ok ? 200 : 400, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
      return res.end(JSON.stringify(r));
    }

    if (url === '/api/growth/protocols/hit' && req.method === 'POST') {
      const extOrigin = isExtOrigin(req);
      if (!originOk(req, port) && !extOrigin) {
        res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
        return res.end(JSON.stringify({ ok: false, msg: '只接受本机调用' }));
      }
      const body = await readBody(req);
      const r = GROWTH.triggerProtocol(String(body.id || ''));
      if (r.ok && r.rewardExp > 0) {
        MOBILE.publishQuota().catch(() => {});
        emitSystemPulse('protocol_hit', `契约践行成功：+${r.rewardExp} EXP`, {
          fromExt: extOrigin,
          rewardExp: r.rewardExp,
          ifTrigger: r.protocol ? r.protocol.ifTrigger : '',
        });
      }
      res.writeHead(r.ok ? 200 : 400, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
      return res.end(JSON.stringify(r));
    }

    if (url === '/api/growth/protocols/delete' && req.method === 'POST') {
      if (!originOk(req, port)) {
        res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
        return res.end(JSON.stringify({ ok: false, msg: '只接受本机调用' }));
      }
      const body = await readBody(req);
      const r = GROWTH.deleteProtocol(String(body.id || ''));
      res.writeHead(r.ok ? 200 : 400, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
      return res.end(JSON.stringify(r));
    }

    if (url === '/api/growth/shop/add' && req.method === 'POST') {
      if (!originOk(req, port)) {
        res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
        return res.end(JSON.stringify({ ok: false, msg: '只接受本机调用' }));
      }
      const body = await readBody(req);
      const r = GROWTH.addShopItem(body || {});
      res.writeHead(r.ok ? 200 : 400, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
      return res.end(JSON.stringify(r));
    }

    if (url === '/api/growth/shop/redeem' && req.method === 'POST') {
      if (!originOk(req, port)) {
        res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
        return res.end(JSON.stringify({ ok: false, msg: '只接受本机调用' }));
      }
      const body = await readBody(req);
      const r = GROWTH.redeemShopItem(String(body.id || ''));
      if (r.ok && r.item) {
        emitSystemPulse('shop_redeem', `✦ 已兑换现实奖励「${r.item.title}」（余额 ${r.coins} 成长币）`, { priority: 'high', coins: r.coins });
      }
      res.writeHead(r.ok ? 200 : 400, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
      return res.end(JSON.stringify(r));
    }

    if (url === '/api/growth/shop/delete' && req.method === 'POST') {
      if (!originOk(req, port)) {
        res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
        return res.end(JSON.stringify({ ok: false, msg: '只接受本机调用' }));
      }
      const body = await readBody(req);
      const r = GROWTH.deleteShopItem(String(body.id || ''));
      res.writeHead(r.ok ? 200 : 400, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
      return res.end(JSON.stringify(r));
    }

    if (url === '/api/growth/epiphany/complete' && req.method === 'POST') {
      if (!originOk(req, port)) {
        res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
        return res.end(JSON.stringify({ ok: false, msg: '只接受本机调用' }));
      }
      const body = await readBody(req);
      const r = GROWTH.completeEpiphanyBridge(body || {});
      if (r.ok) {
        emitSystemPulse('epiphany', `⚡ 跨界顿悟达成：${body.conceptA} × ${body.conceptB}（+${r.rewardExp} EXP · +${r.rewardCoins} 成长币）`, { priority: 'high' });
      }
      res.writeHead(r.ok ? 200 : 400, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
      return res.end(JSON.stringify(r));
    }

    if (url === '/api/growth/hidden-quest/accept' && req.method === 'POST') {
      if (!originOk(req, port)) {
        res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
        return res.end(JSON.stringify({ ok: false, msg: '只接受本机调用' }));
      }
      const watchSt = WATCH.status();
      const r = GROWTH.acceptHiddenQuest({ vitalState: watchSt.hostVitalState, attentionCoherence: getAttentionCoherence() });
      if (r.ok && r.event) {
        emitSystemPulse('hidden_quest', `✦ 已接取隐藏任务「${r.event.title}」`, { priority: 'high' });
      }
      res.writeHead(r.ok ? 200 : 400, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
      return res.end(JSON.stringify(r));
    }

    if (url.startsWith('/api/growth/artifacts') && req.method === 'GET') {
      const u = new URL(req.url, 'http://127.0.0.1');
      const r = GROWTH.searchArtifacts({
        query: u.searchParams.get('q') || '',
        attrId: u.searchParams.get('attrId') || '',
        includeRevoked: u.searchParams.get('all') === '1',
        limit: Number(u.searchParams.get('limit')) || 60,
      });
      if (r && Array.isArray(r.items)) {
        r.items = r.items.map((a) => ({
          ...a,
          obsidianUri: a.obsidianRelPath ? OBSIDIAN.getOpenUri(a.obsidianRelPath) : '',
        }));
      }
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
      return res.end(JSON.stringify(r));
    }

    // AI 系统教练：结合宿主属性与当前手表精力状态，将大目标拆解为 2-3 条今日可落地的小主线
    if (url === '/api/growth/ai/decompose' && req.method === 'POST') {
      if (!originOk(req, port)) {
        res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
        return res.end(JSON.stringify({ ok: false, msg: '只接受本机调用' }));
      }
      const body = await readBody(req);
      const goal = String(body.goal || '').trim();
      if (!goal) {
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
        return res.end(JSON.stringify({ ok: false, error: '请输入你想推进的目标' }));
      }
      const profile = GROWTH.getProfile();
      const vital = (WATCH.status() || {}).hostVitalState || { code: 'unavailable', label: '未接入体征' };
      const lowMode = vital.code === 'low-energy' || vital.code === 'high-stress';
      const defaultEst = lowMode ? 15 : 25;
      const attrs = profile.attributes || [];
      const firstAttr = (attrs[0] && attrs[0].id) || 'craft';
      const secondAttr = (attrs[1] && attrs[1].id) || firstAttr;

      let suggestions = [
        {
          title: `拆解「${goal.slice(0, 18)}」的第一步核心材料并写 1 句要点`,
          attrId: firstAttr,
          estMin: defaultEst,
          rewardMin: lowMode ? 15 : 20,
          rewardExp: lowMode ? 30 : 40,
          why: lowMode ? '当前体征偏疲劳，先用低阻力启动建立惯性' : '明确最小切入点，避免面对大目标拖延',
        },
        {
          title: `针对「${goal.slice(0, 18)}」完成 1 组实战练习并记录 1 个卡点`,
          attrId: secondAttr,
          estMin: defaultEst,
          rewardMin: lowMode ? 15 : 20,
          rewardExp: lowMode ? 30 : 40,
          why: '带着输出和卡点推进，比单纯浏览更有效',
        },
      ];
      let woop = {
        obstacle: lowMode ? '精力偏低时容易先刷两分钟手机拖延启动' : '面对复杂目标时追求完美导致迟迟不动手',
        plan: `如果准备推进「${goal.slice(0, 12)}」却想分心，就立刻只做 5 分钟最小动作并写下 1 句进度`,
      };
      let usedAi = false;
      try {
        const mcfg = resolveT2(modelCfgOf(PAGE, (cfg && cfg.brain) || {}));
        if (mcfg && (mcfg.local || mcfg.apiKey) && mcfg.baseUrl && mcfg.model) {
          const attrListStr = attrs.map((a) => `${a.id}(${a.name})`).join(', ');
          const out = await chatText(mcfg, [
            {
              role: 'system',
              content: '你是个人成长系统的智能任务规划师（精通 WOOP 心理对比与执行意图）。把用户的大目标拆成 2-3 条今天就能动手、每条 10-30 分钟的小任务，并预判 1 个最可能的内生障碍及 If-Then 反制策略。严格输出 JSON 对象：{"suggestions":[{"title":"20字内具体动作","attrId":"从可选属性ID中选","estMin":15,"rewardMin":15,"rewardExp":35,"why":"15字内理由"}],"woop":{"obstacle":"25字内最大内生阻力","plan":"如果...就...反制动作"}}。只输出 JSON。',
            },
            {
              role: 'user',
              content: `大目标：${goal}\n宿主当前体征状态：${vital.label}（${vital.reason || '常规'}）\n可选属性ID：${attrListStr}\n${lowMode ? '注意：宿主当前精力偏低/压力偏高，请把单条任务控制在 10-15 分钟低阻力起步。' : ''}`,
            },
          ], { maxTokens: 420, temperature: 0.5, timeoutMs: 10000 });
          const raw = String((out && out.text) || '').trim();
          const objMatch = raw.match(/\{[\s\S]*\}/);
          const arrMatch = raw.match(/\[[\s\S]*\]/);
          const parsed = objMatch ? JSON.parse(objMatch[0]) : (arrMatch ? { suggestions: JSON.parse(arrMatch[0]) } : null);
          const arr = parsed && Array.isArray(parsed.suggestions) ? parsed.suggestions : (Array.isArray(parsed) ? parsed : null);
          if (arr && arr.length) {
            const validIds = new Set(attrs.map((a) => a.id));
            suggestions = arr.slice(0, 3).map((x) => ({
              title: String(x.title || '').trim().slice(0, 48),
              attrId: validIds.has(x.attrId) ? x.attrId : firstAttr,
              estMin: Math.max(5, Math.min(60, Math.round(Number(x.estMin) || defaultEst))),
              rewardMin: Math.max(5, Math.min(40, Math.round(Number(x.rewardMin) || 15))),
              rewardExp: Math.max(10, Math.min(80, Math.round(Number(x.rewardExp) || 35))),
              why: String(x.why || '').trim().slice(0, 40),
            })).filter((x) => x.title);
            if (suggestions.length) usedAi = true;
          }
          if (parsed && parsed.woop && parsed.woop.obstacle && parsed.woop.plan) {
            woop = {
              obstacle: String(parsed.woop.obstacle).trim().slice(0, 80),
              plan: String(parsed.woop.plan).trim().slice(0, 100),
            };
          }
        }
      } catch {}
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
      return res.end(JSON.stringify({ ok: true, usedAi, vitalLabel: vital.label, suggestions, woop }));
    }

    // 浏览器扩展轻量心声刹车上下文接口（避免每次命中娱乐页都触发全量 dashboard 重算）
    if (url === '/api/ext/brake-context' && req.method === 'GET') {
      const q = GROWTH.loadQuests();
      const qSum = QUOTA2.summary() || {};
      const wSt = WATCH.status() || {};
      const ac = getAttentionCoherence();
      const dash = GROWTH.getDashboard({ vitalState: wSt.hostVitalState, quotaSummary: qSum, attentionCoherence: ac });
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
      return res.end(JSON.stringify({
        ok: true,
        activeSession: q.activeSession || null,
        quota: { remainMin: qSum.remainMin },
        protocols: q.protocols || [],
        relapseRadar: dash.relapseRadar || null,
        dopamineBaseline: dash.dopamineBaseline ? {
          score: dash.dopamineBaseline.score,
          label: dash.dopamineBaseline.label,
          insufficientData: dash.dopamineBaseline.insufficientData,
          calibrationNote: dash.dopamineBaseline.calibrationNote,
        } : null,
        flowChannel: dash.flowChannel ? { label: dash.flowChannel.label } : null,
      }));
    }

    // 实时系统脉冲 SSE 通道（供桌面端零延迟接收跨端奖励/契约践行事件，带连接上限与共享心跳）
    if (url === '/api/growth/stream' && req.method === 'GET') {
      if (typeof req.setTimeout === 'function') req.setTimeout(0);
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        ...cors,
      });
      res.write(`event: ready\ndata: ${JSON.stringify({ ok: true, ts: Date.now() })}\n\n`);
      if (SSE_CLIENTS.size >= MAX_SSE_CLIENTS) {
        const oldest = SSE_CLIENTS.values().next().value;
        if (oldest) {
          SSE_CLIENTS.delete(oldest);
          try { oldest.end(); } catch {}
        }
      }
      SSE_CLIENTS.add(res);
      req.on('close', () => {
        SSE_CLIENTS.delete(res);
      });
      return;
    }

    // 本地 BM25 语义记忆检索接口（供知识库或外部 Agent 唤醒宿主历史经验）
    if (url.startsWith('/api/growth/memories/related') && req.method === 'GET') {
      const u = new URL(req.url, 'http://127.0.0.1');
      const qStr = u.searchParams.get('q') || '';
      const limit = Number(u.searchParams.get('limit') || 5);
      const items = GROWTH.retrieveRelatedMemories(qStr, { limit });
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
      return res.end(JSON.stringify({ ok: true, items }));
    }

    // 专属可执行系统副脑（Agentic Copilot）：支持自然语言直接调度系统动作 + 本地 BM25 RAG 记忆 + 科学策略注入
    if (url === '/api/growth/chat' && req.method === 'POST') {
      if (!originOk(req, port)) {
        res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
        return res.end(JSON.stringify({ ok: false, msg: '只接受本机调用' }));
      }
      const body = await readBody(req);
      const message = String(body.message || '').trim();
      if (!message) {
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
        return res.end(JSON.stringify({ ok: false, error: '请输入想对系统说的话' }));
      }
      // 4.0 副脑自然语言自动捕获生活事件记忆（如“感冒”“出差”“冲刺DDL”）
      const detectedLife = EVOLUTION.detectLifeContextFromText(message);
      if (detectedLife && detectedLife.ok && detectedLife.item) {
        emitSystemPulse('life_context', `🧠 副脑已自动记住阶段状态「${detectedLife.item.label}」（${detectedLife.item.ttlDays} 天 · ${detectedLife.item.mode === 'gentle_override' ? '已自动开启温柔保护' : '已切入冲刺语境'}）`, { priority: 'low' });
      }
      const dash = GROWTH.getDashboard({
        vitalState: WATCH.status().hostVitalState,
        quotaSummary: QUOTA2.summary(),
      });
      const relatedMemories = GROWTH.retrieveRelatedMemories(message, { limit: 3 });
      const p = dash.profile || {};
      const q = dash.quota || {};
      const v = dash.vitalState || {};
      const ins = dash.insights || {};
      const flow = dash.flowChannel || {};
      const chrono = dash.chronobiology || {};
      const strat = dash.strategy || {};
      const mainTop = ((dash.quests && dash.quests.main) || [])[0];
      const prefix = (p.persona && p.persona.style === 'sharp-coach')
        ? '【教练】'
        : (p.persona && p.persona.style === 'warm-partner' ? '【搭档】' : '【系统】');

      // 1. 确定性快速系统指令执行（零延迟、离线可用）
      let actionTaken = null;
      const protoMatch = message.match(/如果(.+?)[，,、\s]*(?:那就|就|则)(.+)/);
      if (protoMatch && /契约|协议|规则|如果/.test(message) && protoMatch[1].trim().length >= 2 && protoMatch[2].trim().length >= 2) {
        const pr = GROWTH.addProtocol({ ifTrigger: protoMatch[1].trim(), thenAction: protoMatch[2].trim(), attrId: 'focus' });
        if (pr.ok) {
          actionTaken = { type: 'add_protocol', label: `已铸造 If-Then 契约：如果${pr.protocol.ifTrigger}，就${pr.protocol.thenAction}` };
          emitSystemPulse('copilot_action', actionTaken.label, { fromCopilot: true });
        }
      } else if (/触发|开启|抽取|来个/.test(message) && /奇遇/.test(message)) {
        const er = GROWTH.rollEncounter({ vitalState: v });
        if (er.ok && er.event) {
          actionTaken = { type: 'roll_encounter', label: er.alreadyTriggered ? `今日奇遇已激活：「${er.event.title}」` : `已触发今日限定奇遇：「${er.event.title}」` };
          MOBILE.publishQuota().catch(() => {});
          emitSystemPulse('copilot_action', actionTaken.label, { fromCopilot: true });
        }
      } else if (/接取|开启|领取/.test(message) && /隐藏任务/.test(message)) {
        const hr = GROWTH.acceptHiddenQuest({ vitalState: v, attentionCoherence: getAttentionCoherence() });
        if (hr.ok && hr.event) {
          actionTaken = { type: 'accept_hidden_quest', label: `已接取隐藏任务：「${hr.event.title}」` };
          emitSystemPulse('hidden_quest', actionTaken.label, { fromCopilot: true });
        }
      } else if (/开始推进|启动专注|开始主线|开始计时/.test(message) && mainTop) {
        const validSec = (VALIDT.summary() || {}).validSec || 0;
        const sr = GROWTH.startSession(mainTop.id, { validSec });
        if (sr.ok) {
          actionTaken = { type: 'start_session', label: `已启动主线倒计时：「${mainTop.title}」（已同步手表/手机）` };
          MOBILE.publishQuota().catch(() => {});
          emitSystemPulse('copilot_action', actionTaken.label, { fromCopilot: true });
        }
      } else {
        const addQuestMatch = message.match(/(?:把|将)?[「“"'《]?([^「」“”"'《》\n]{2,36}?)[」”"'》]?(?:加入|添加到|设为|新建|创建)(?:今日)?(?:主线|任务)/)
          || message.match(/(?:加入|添加|新建|创建)(?:一条|个)?(?:今日)?(?:主线|任务)[：:\s]*[「“"'《]?([^「」“”"'《》\n]{2,36})[」”"'》]?/);
        if (addQuestMatch && addQuestMatch[1]) {
          const title = addQuestMatch[1].replace(/^(系统[，,\s]*|帮我|请)/, '').trim();
          if (title.length >= 2) {
            const item = GROWTH.createQuest({
              kind: 'main',
              title,
              attrId: 'auto',
              estMin: flow.recommendedMin || 25,
              rewardMin: 15,
              rewardExp: 35,
              lastNote: '由系统副脑语义路由自动立项',
            });
            actionTaken = { type: 'create_quest', label: `已加入今日主线：「${item.title}」（推荐 ${item.estMin} 分）` };
            MOBILE.publishQuota().catch(() => {});
            emitSystemPulse('copilot_action', actionTaken.label, { fromCopilot: true });
          }
        }
      }

      if (actionTaken) {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
        return res.end(JSON.stringify({
          ok: true,
          reply: `${prefix} 指令已执行：${actionTaken.label}。`,
          usedAi: false,
          relatedMemories,
          actionTaken,
        }));
      }

      const memHint = relatedMemories.length
        ? `（记忆回响：${relatedMemories[0].date} 曾记录「${relatedMemories[0].title}」）`
        : '';
      let reply = `${prefix} 已收到。当前娱乐余量 ${q.remainMin ?? '--'} 分，心流通道「${flow.label || '常规'}」${mainTop ? `，主线「${mainTop.title}」已就绪` : ''}。${strat.mode === 'interleave' ? strat.advice : `先投入 ${flow.recommendedMin || 15} 分钟推进最小一步。`}${memHint}`;
      let usedAi = false;
      try {
        const mcfg = resolveT2(modelCfgOf(PAGE, (cfg && cfg.brain) || {}));
        if (mcfg && (mcfg.local || mcfg.apiKey) && mcfg.baseUrl && mcfg.model) {
          const memBlock = relatedMemories.length
            ? `\n检索到的宿主历史真实记忆：\n${relatedMemories.map((m, i) => `${i + 1}. [${m.date}] ${m.title}${m.note ? `：${m.note.slice(0, 60)}` : ''}`).join('\n')}`
            : '';
          const obsBlock = buildFullObsidianContext(GROWTH, { maxNotes: 5, maxChars: 1400 });
          const trialsBlock = (dash.trials || []).filter((t) => t && t.status !== 'done').slice(0, 3)
            .map((t) => `- 试炼「${t.title}」(${(t.steps || []).filter((s) => s.done).length}/${(t.steps || []).length})`)
            .join('\n');
          const mjRead = (MIJIA.status() || {}).lastReading;
          const radarTxt = mjRead && mjRead.present != null
            ? `${mjRead.present ? '在座' : '离座'}${mjRead.lux != null ? ` · 光照 ${mjRead.lux}lx` : ''}`
            : '未接入';
          const arch = dash.archetype || {};
          const dopa = dash.dopamineBaseline || {};
          const dopaSummary = dopa.insufficientData
            ? '行为节律估算：样本不足，暂不估分'
            : `行为节律估分 ${dopa.score}/100（非生理测量）`;
          const rad = dash.relapseRadar || {};
          const lawsText = (dash.cognitiveFingerprint && dash.cognitiveFingerprint.laws || []).map((l) => l.text).join('；');
          const out = await chatText(mcfg, [
            {
              role: 'system',
              content: `你是宿主的专属个人成长系统（风格：${(p.persona && p.persona.tone) || '冷静直接'}），已直读宿主的 Obsidian 知识库、试炼、手表体征与雷达状态。必须用 140 字以内中文回复，有「系统在场感」，若宿主提问或卡壳，优先引用其真实写过的 Obsidian 笔记内容给出精准破冰建议或 1 个 5 分钟最小行动，禁止空洞说教。`,
            },
            {
              role: 'user',
              content: `宿主：${p.hostName || '宿主'} Lv.${dash.hostLevel} ${dash.hostTitle ? dash.hostTitle.name : ''}｜天命流派：${arch.name || '稳健长跑者'}（T型指数 ${arch.tShapeIndex || 0}）\n体征：${v.label || '未接入'}（${v.reason || '常规'}）｜书桌雷达：${radarTxt}｜${dopaSummary}\n心魔风险：${rad.hazardScore || 12}%（${rad.label || '平稳'}）\n心流与节律：${flow.label || '常规'}（建议 ${flow.recommendedMin || 25} 分）；${chrono.ultradianAlert ? '超日节律已近90分疲劳阈值' : (chrono.isGoldenNow ? '当前为宿主黄金高产时段' : '常规时段')}\n个人法则：${lawsText}\n娱乐余量：${q.remainMin ?? '--'} 分钟｜成长币：${dash.coins ?? 0} 币｜近7日成果：${ins.activeDays7 || 0}/7 天（连击 ${ins.streak || 0} 天）\n当前主线：${mainTop ? mainTop.title : '暂无'}${trialsBlock ? `\n进行中试炼：\n${trialsBlock}` : ''}${obsBlock ? `\n${obsBlock}` : ''}${memBlock}\n宿主对你说：${message}`,
            },
          ], { maxTokens: 320, temperature: 0.55, timeoutMs: 35000 });
          const clean = String((out && out.text) || '').trim();
          if (clean.length >= 4) {
            reply = clean.startsWith('【') ? clean : `${prefix} ${clean}`;
            usedAi = true;
          }
        }
      } catch {}
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
      return res.end(JSON.stringify({ ok: true, reply, usedAi, relatedMemories, actionTaken }));
    }

    if (url === '/api/ledger/emergency' && req.method === 'POST') {
      if (!originOk(req, port)) {
        res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
        return res.end(JSON.stringify({ ok: false, msg: '只接受本机调用' }));
      }
      const body = await readBody(req);
      const minutes = Math.max(5, Math.min(30, Math.round(Number(body.minutes) || 15)));
      const reason = String(body.reason || '应急事务处理').trim();
      writeFileSync(UNLOCK_PATH, JSON.stringify({
        until: new Date(Date.now() + minutes * 60000).toISOString(),
        minutes,
        reason,
        emergency: true,
        at: new Date().toISOString(),
      }, null, 2));
      QUOTA2.startPause({ durationMin: minutes, scope: 'consume', reason: `emergency:${reason}` });
      quotaAudit('emergency_pause', 0, `应急放行 ${minutes} 分钟：${reason}`, { minutes, reason });
      log('EMERGENCY-EXIT', '', `${minutes} 分钟｜${reason}`);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
      return res.end(JSON.stringify({ ok: true, minutes, reason, quota: QUOTA2.summary() }));
    }

    // 30 秒 AI 费曼微追问：出题（复用本机已配置的 deepseek-flash，离线自动降级本地启发问题）
    if (url === '/api/growth/feynman/ask' && req.method === 'POST') {
      if (!originOk(req, port)) {
        res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
        return res.end(JSON.stringify({ ok: false, msg: '只接受本机调用' }));
      }
      const body = await readBody(req);
      const title = String(body.title || '').trim() || '当前学习任务';
      const note = String(body.note || '').trim();
      const fallbackQ = note
        ? `用一句大白话说说：你刚才提到的「${note.slice(0, 14)}」具体解决了什么问题，或者最容易踩的坑是什么？`
        : `用一句大白话说说：关于「${title}」，今天最核心的一个收获或最容易混淆的点是什么？`;

      let question = fallbackQ;
      let usedAi = false;
      try {
        const mcfg = resolveT2(modelCfgOf(PAGE, (cfg && cfg.brain) || {}));
        if (mcfg && (mcfg.local || mcfg.apiKey) && mcfg.baseUrl && mcfg.model) {
          const out = await chatText(mcfg, [
            { role: 'system', content: '你是个人成长系统的费曼微抽查官。只输出 1 个 30 字以内的简短具体追问，用来让学习者用大白话复述核心收获，禁止说教、禁止客套、禁止出多题。' },
            { role: 'user', content: `任务：${title}${note ? `\n用户已写进展：${note}` : ''}\n请给出 1 句简短追问：` },
          ], { maxTokens: 80, temperature: 0.5, timeoutMs: 8000 });
          const clean = String((out && out.text) || '').trim().replace(/^["「]|["」]$/g, '');
          if (clean.length >= 6 && clean.length <= 80) {
            question = clean;
            usedAi = true;
          }
        }
      } catch {}
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
      return res.end(JSON.stringify({ ok: true, question, usedAi }));
    }

    // 30 秒 AI 费曼微追问：轻量核验（只防敷衍胡扯，不搞变态考试）
    if (url === '/api/growth/feynman/verify' && req.method === 'POST') {
      if (!originOk(req, port)) {
        res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
        return res.end(JSON.stringify({ ok: false, msg: '只接受本机调用' }));
      }
      const body = await readBody(req);
      const title = String(body.title || '').trim();
      const question = String(body.question || '').trim();
      const answer = String(body.answer || '').trim();

      if (!isSubstantiveNote(answer, 10)) {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
        return res.end(JSON.stringify({
          ok: true,
          verdict: 'retry',
          feedback: '回答太短或过于笼统，请用自己的话再具体说一句（至少 10 个有效字）。',
        }));
      }

      let verdict = 'uncertain';
      let feedback = '没有可用核验模型，未解锁额外奖励。';
      let offline = false;
      const mcfg = resolveT2(modelCfgOf(PAGE, (cfg && cfg.brain) || {}));
      if (mcfg && (mcfg.local || mcfg.apiKey) && mcfg.baseUrl && mcfg.model) {
        try {
          const out = await chatText(mcfg, [
            { role: 'system', content: '你是轻量学习核验员。只判断用户回答是否基本相关且言之有物（不是乱敲字、敷衍或明显没做）。严格输出 JSON：{"verdict":"pass"|"retry"|"uncertain","feedback":"20字以内简短点评"}。只要言之有物就给 pass，明显敷衍给 retry。' },
            { role: 'user', content: `任务：${title}\n追问：${question}\n回答：${answer}` },
          ], { maxTokens: 100, temperature: 0.2, timeoutMs: 8000 });
          const raw = String((out && out.text) || '').trim();
          const m = raw.match(/\{[\s\S]*\}/);
          if (!m) throw new SyntaxError('Feynman verifier returned no JSON object');
          const j = JSON.parse(m[0]);
          if (!['pass', 'retry', 'uncertain'].includes(j.verdict)) throw new TypeError('Feynman verifier returned an invalid verdict');
          verdict = j.verdict;
          feedback = typeof j.feedback === 'string' && j.feedback.trim()
            ? j.feedback.trim()
            : verdict === 'pass'
              ? '表述具体清晰，已通过费曼微抽查（解锁 120% 高成色奖励）。'
              : '核验未通过，未解锁额外奖励。';
        } catch (error) {
          console.error('[feynman] answer verification failed; using offline grader', error);
          const grade = gradeFeynmanOffline({ title, note: question, checkpoints: [question], userAnswer: answer });
          verdict = grade.ok ? (grade.passed ? 'pass' : 'retry') : 'uncertain';
          feedback = grade.ok ? grade.feedback : grade.error;
          offline = true;
        }
      } else {
        const grade = gradeFeynmanOffline({ title, note: question, checkpoints: [question], userAnswer: answer });
        verdict = grade.ok ? (grade.passed ? 'pass' : 'retry') : 'uncertain';
        feedback = grade.ok ? grade.feedback : grade.error;
        offline = true;
      }
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
      return res.end(JSON.stringify({ ok: true, verdict, feedback, offline }));
    }

    if (url === '/api/growth/quests/review' && req.method === 'POST') {
      if (!originOk(req, port)) {
        res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
        return res.end(JSON.stringify({ ok: false, msg: '只接受本机调用' }));
      }
      const body = await readBody(req);
      const r = GROWTH.resolveReview(String(body.artifactId || ''), body || {});
      if (r.ok && body.accept && r.artifact && r.artifact.questId && LEARNING_PATH.get().tasks.some((task) => task.questId === r.artifact.questId)) {
        LEARNING_PATH.recordOutcome({ questId: r.artifact.questId, result: 'completed', difficulty: r.artifact.userNote || '' });
      }
      if (r.ok && r.rewardMin > 0) {
        const eventId = `quest_review:${body.artifactId}`;
        const got = QUOTA2.addEarned(r.rewardMin, { eventId, source: 'growth_review' });
        if (got > 0) quotaAudit('earn_quest', got, `待核对结算：${r.artifact.questTitle}`, { eventId });
      }
      res.writeHead(r.ok ? 200 : 400, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
      return res.end(JSON.stringify({ ...r, quota: QUOTA2.summary() }));
    }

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
      } catch {}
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
      // 4.0 全自动神经反射：检测到娱乐分心切屏（15分钟冷却）自动用 Thompson Sampling 选策略并开启 10 分钟客观验收
      if (r && r.tier === 'entertain' && (Date.now() - lastAutoEvoTriggerAt) > 15 * 60 * 1000) {
        lastAutoEvoTriggerAt = Date.now();
        try {
          const wSt = WATCH && typeof WATCH.status === 'function' ? WATCH.status() : {};
          const vitalState = (wSt.hostVitalState && wSt.hostVitalState.state) || 'steady';
          const pick = EVOLUTION.selectAction({ vitalState, recordEpisode: true });
          if (pick && pick.ok && pick.selected && pick.selected.id !== 'silent_observe') {
            const ice = AI_AUTOPILOT.getCache().icebreaker;
            const tip = pick.selected.id === 'icebreaker_2m' && ice && ice.microStep
              ? `${ice.nudge} ▶ ${ice.microStep}`
              : `${pick.selected.name}：${pick.selected.desc}`;
            emitSystemPulse('evolution_nudge', `🧬 自主策略触发 [${pick.contextKey}] · ${tip}`, { priority: 'low' });
          }
        } catch {}
      }
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
      return res.end(JSON.stringify(r));
    }

    if (url === '/api/page/current') {
      const pg = readPage();
      const db = readPageDb();
      const byApp = {};
      for (const [k, v] of Object.entries(db.byApp)) byApp[k] = withFreshness(v);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
      const staleFallbackMult = Number(CHARGE.default) || 1;
      return res.end(JSON.stringify({ ok: true, page: pg, byApp, weights: PAGE.weights, staleFallbackMult, enabled: PAGE.enabled !== false }));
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
          writeFileSync(path.join(DATA_DIR, 'agent.json'), JSON.stringify(AGENT, null, 2), 'utf8');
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
        AGENT.profile = want;
        try { writeFileSync(path.join(DATA_DIR, 'agent.json'), JSON.stringify(AGENT, null, 2), 'utf8'); } catch {}
        log('AGENT-PROFILE', '', '面板切换定位为 ' + PROFILES[want].name);
        res.writeHead(200, jh);
        return res.end(JSON.stringify({ ok: true, profile: want, msg: '已切换为「' + PROFILES[want].name + '」' }));
      }

      if (url === '/api/agentpanel/token' && req.method === 'POST') {
        AGENT.token = randomBytes(24).toString('hex');
        try { writeFileSync(path.join(DATA_DIR, 'agent.json'), JSON.stringify(AGENT, null, 2), 'utf8'); } catch {}
        log('AGENT-TOKEN', '', 'token 已重置');
        res.writeHead(200, jh);
        return res.end(JSON.stringify({ ok: true, token: AGENT.token, msg: 'token 已重置，正在用的 agent 要重新配置' }));
      }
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
      log('HTTP-ERR', url, (err && err.stack) || String(err));
      if (!res.headersSent) {
        res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
      }
      if (!res.writableEnded) {
        res.end(JSON.stringify({ ok: false, error: 'internal error' }));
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
  server.listen(port, '0.0.0.0', () => {
    const url = `http://127.0.0.1:${port}/`;
    console.log(`界面已启动：${url}`);
    console.log('按 Ctrl+C 关闭。面板本身不计时（计时由守护循环负责），学习页面通过它的接口换额度。');
    console.log(`外部 agent 接口：GET ${url}api/agent/manifest（token 在 ${path.join(DATA_DIR, 'agent.json')}）`);
    // 小模型冷启动要十几秒，提前拉起来，别让第一次判定就超时
    if (PAGE.enabled !== false) {
      warmupT2(PAGE)
        .then((b) => console.log(b ? `页面分类模型已就绪：${b}（${PAGE.t2.model}）` : '页面分类模型未就绪，灰区页面先按中性处理'))
        .catch(() => {});
    }
    try {
      if (!process.env.GUARD_NO_OPEN) spawn('rundll32', ['url.dll,FileProtocolHandler', url], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
    } catch {}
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
  const hash = createHash('sha256').update(pwd, 'utf8').digest('hex');
  cfg.passwordHash = hash;
  writeFileAtomic(CFG_PATH, JSON.stringify(cfg, null, 2), 'utf8');
  console.log(`已设置密码（SHA256 ${hash.slice(0, 12)}…）`);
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
const idx = (f) => args.indexOf(f);
const val = (f, def) => {
  const i = idx(f);
  if (i < 0) return def;
  const v = Number(args[i + 1]);
  return Number.isFinite(v) ? v : def;
};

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
    } catch {}
  };
  const gracefulStop = () => {
    try { OBSIDIAN.stopWatcher(); } catch {}
    try { if (typeof QUOTA2.flush === 'function') QUOTA2.flush(); } catch {}
    try { if (typeof VALIDT.flush === 'function') VALIDT.flush(); } catch {}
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
