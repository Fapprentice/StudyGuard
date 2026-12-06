// agent.mjs —— 给外部 agent（Codex / DSH / 自写脚本）用的管理接口层
//
// 这一层只做三件事：
//   1. 定义「能做什么」——一份带参数 JSON Schema 的工具清单，自描述、可被 MCP 直接转成 tools
//   2. 判权限——readonly / write / danger 三级，danger 默认关闭
//   3. 记审计——每次调用写一行 JSONL，出事能回溯
//
// 实际业务逻辑不在这里，由 guard.mjs 通过 ctx 注入。这样工具层可以单独测试，
// guard 也不会再长胖。
//
// 用法（HTTP）：
//   curl -H "Authorization: Bearer <token>" http://127.0.0.1:39100/api/agent/manifest
//   curl -X POST -H "Authorization: Bearer <token>" -H "Content-Type: application/json" \
//        -d '{"tool":"status"}' http://127.0.0.1:39100/api/agent/call
//
// 用法（MCP）：见 mcp.mjs

import { readFileSync, writeFileSync, appendFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import path from 'node:path';

// ---------- 凭证 ----------

export const AGENT_FILE = 'agent.json';

export function resolveListenHost(cfg, env = process.env) {
  return cfg.network?.lanEnabled === true || env.STUDYGUARD_LAN === '1' ? '0.0.0.0' : '127.0.0.1';
}

// 首次运行自动生成 token。返回整个配置对象
export function ensureToken(dir) {
  const p = path.join(dir, AGENT_FILE);
  let j = null;
  try {
    j = JSON.parse(readFileSync(p, 'utf8'));
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
  if (!j || !j.token) {
    j = {
      token: randomBytes(24).toString('hex'),
      createdAt: new Date().toISOString(),
      profile: 'coach',
      allowDanger: false,
      _说明: '外部 agent 调 /api/agent/* 时用 Authorization: Bearer <token>。profile 决定它能用哪些工具：observer 只读 / coach 只读+说话（默认）/ admin 全权。admin 下还要把 allowDanger 改成 true 才开放改密码与重置数据。',
    };
    writeFileSync(p, JSON.stringify(j, null, 2));
  }
  if (!j.lanToken) {
    j.lanToken = randomBytes(24).toString('hex');
    writeFileSync(p, JSON.stringify(j, null, 2));
  }
  return j;
}

// 从请求头里取 token，和配置里的比对。用定长比较避免时序侧信道
export function tokenOk(req, token) {
  const h = String(req.headers.authorization || '');
  const got = h.startsWith('Bearer ') ? h.slice(7).trim() : '';
  if (!got || !token) return false;
  if (got.length !== token.length) return false;
  let diff = 0;
  for (let i = 0; i < got.length; i++) diff |= got.charCodeAt(i) ^ token.charCodeAt(i);
  return diff === 0;
}

// 只允许本机回环 + 无 Origin（脚本/CLI）或同源页面。
// 严格拒绝 Origin: null（沙箱 iframe 可伪造），指定 port 时仅放行精确端口。
export function originOk(req, allowedPort = null) {
  const o = String((req && req.headers && req.headers.origin) || '').trim();
  if (!o) return true;
  if (o === 'null') return false;
  if (allowedPort) {
    return o === `http://127.0.0.1:${allowedPort}` || o === `http://localhost:${allowedPort}`;
  }
  return /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(o);
}

// ---------- 审计 ----------

export function audit(dir, entry) {
  const line = JSON.stringify({
    at: new Date().toISOString(),
    tool: entry.tool,
    ok: !!entry.ok,
    ms: entry.ms,
    src: entry.src || '',
    args: entry.args === undefined ? null : entry.args,
    msg: entry.msg ? String(entry.msg).slice(0, 160) : '',
  });
  try { appendFileSync(path.join(dir, 'agent.log'), line + '\n'); } catch {}
}

// 读审计尾部
export function readAudit(dir, limit = 30) {
  try {
    const txt = readFileSync(path.join(dir, 'agent.log'), 'utf8').trim();
    if (!txt) return [];
    const lines = txt.split('\n').slice(-Math.max(1, Math.min(500, limit)));
    return lines.map((l) => { try { return JSON.parse(l); } catch { return { raw: l }; } });
  } catch { return []; }
}

// 参数里带密码的，进日志前抹掉。
// 注意要精确匹配字段名：用 /pass|key/ 这种宽正则会把 whitelist 的 key（应用标识）也抹掉，
// 那审计就没法追了
const SENSITIVE = /^(password|passwd|pwd|token|secret|apikey|api_key|authorization)$/i;

export function scrub(args) {
  if (!args || typeof args !== 'object') return args;
  const out = {};
  for (const [k, v] of Object.entries(args)) {
    out[k] = SENSITIVE.test(k) ? '***' : v;
  }
  return out;
}

// ---------- 工具定义 ----------
//
// level: 'read' 只读 | 'write' 会改状态 | 'danger' 不可逆，需 allowDanger
// params: 简化 JSON Schema（type / properties / required / enum / minimum / maximum）

export const TOOLS = [
  // ===== 只读 =====
  {
    name: 'status',
    level: 'read',
    title: '全局状态',
    description:
      '一次拿到全貌：本月额度与今日用量、学习记录分钟、任务累计学时（实测 + 手动记录）、任务进度、成长、暂停与专注状态。想了解现在情况，先调这个。',
    params: {},
  },
  {
    name: 'system',
    level: 'read',
    title: '成长详情',
    description: '等级、经验、称号、18 条成就的完成状态、背包道具、最近 40 条系统消息、双倍经验剩余时间。',
    params: {},
  },
  {
    name: 'growth_dashboard',
    level: 'read',
    title: '3.0 宿主成长面板',
    description:
      '读取 StudyGuard 3.0 宿主档案（称呼、自定义多维属性等级、系统人格、成长币与商店）、手表和使用留痕的规则状态估算（readiness，非生理测量）与本地留痕负荷比、心流通道（flowChannel）、昼夜与超日节律（chronobiology）、香农熵秩序度与 SDT（telemetry）、未来三分支沙盘（trajectorySandbox）、跨界结构洞顿悟（epiphanyBridges）、心魔雷达（relapseRadar）、奖励刺激与专注行为估算（dopamineBaseline：依据娱乐时长、切屏和专注轮数，非生理测量）、天命流派（archetype）与个人认知法则（cognitiveFingerprint）。派发个性化成长任务前先调这个。',
    params: {},
  },
  {
    name: 'memory_search',
    level: 'read',
    title: '检索宿主长期记忆（本地 BM25 RAG）',
    description:
      '用中英文关键词或短语在宿主本地已验证成果与成长编年史中做 BM25 语义检索，唤醒历史经验与知识留档。',
    params: {
      query: { type: 'string', description: '检索关键词或问题短语' },
      limit: { type: 'number', minimum: 1, maximum: 10, description: '返回条数（默认 5）' },
    },
    required: ['query'],
  },
  {
    name: 'quest_create',
    level: 'write',
    title: '派发 3.0 成长任务',
    description:
      '结合宿主档案、近期成果与手表精力状态，为宿主新增一条主线（main）、日常支线（daily）或状态触发事件（event）。',
    params: {
      kind: { type: 'string', enum: ['main', 'daily', 'event'], description: '任务类型：main 主线 / daily 日常 / event 状态事件' },
      title: { type: 'string', description: '任务标题（具体、可落地）' },
      attrId: { type: 'string', description: '归属属性 ID（如 focus / craft / vitality / output 或自定义属性）' },
      estMin: { type: 'number', minimum: 5, maximum: 180, description: '预估耗时（分钟）' },
      rewardMin: { type: 'number', minimum: 0, maximum: 60, description: '完成奖励娱乐预算（分钟）' },
      rewardExp: { type: 'number', minimum: 5, maximum: 100, description: '完成奖励属性经验' },
      resumeTarget: { type: 'string', description: '可选：接续入口（文件路径/URL/章节）' },
      lastNote: { type: 'string', description: '可选：给宿主的一句引导提示' },
    },
    required: ['title'],
  },
  {
    name: 'quest_review',
    level: 'write',
    title: '核对待审成长成果',
    description: '对状态为 pending_review 的成果留档进行核对确认或退回，不直接扣减奖励。',
    params: {
      artifactId: { type: 'string', description: '待核对成果 ID' },
      accept: { type: 'boolean', description: 'true 通过并补发奖励；false 退回重做' },
      note: { type: 'string', description: '可选：核对反馈说明' },
    },
    required: ['artifactId'],
  },
  {
    name: 'protocol_create',
    level: 'write',
    title: '铸造 If-Then 行为契约',
    description: '为宿主新增一条 Gollwitzer 执行意图契约（如果…就…），浏览器扩展分心拦截时会自动唤出。',
    params: {
      ifTrigger: { type: 'string', description: '触发情境（如果…）' },
      thenAction: { type: 'string', description: '立刻执行的微动作（就…）' },
      attrId: { type: 'string', description: '可选归属属性 ID（默认 focus）' },
    },
    required: ['ifTrigger', 'thenAction'],
  },
  {
    name: 'trial_create',
    level: 'write',
    title: '立下阶段突破试炼（含 WOOP 预案）',
    description: '为宿主创建一条多节点阶段试炼，支持附带 WOOP 障碍预判与反制策略，主线空窗时会自动续接推进。',
    params: {
      title: { type: 'string', description: '试炼名称' },
      attrId: { type: 'string', description: '归属属性 ID' },
      steps: { type: 'array', items: { type: 'string' }, description: '关键推进节点数组（2-6 项）' },
      obstacle: { type: 'string', description: '可选：WOOP 最大内生阻力' },
      counterPlan: { type: 'string', description: '可选：WOOP 反制动作' },
    },
    required: ['title'],
  },
  {
    name: 'apps',
    level: 'read',
    title: '应用列表',
    description:
      '当前有窗口的进程，按应用归组，标注三态：whitelist（白名单，不计额度）、system（系统应用，自动放行）、count（计额度）。返回的 key 就是 whitelist 工具要用的标识。',
    params: {},
  },
  {
    name: 'page',
    level: 'read',
    title: '当前页面判定',
    description: '浏览器扩展上报的当前页面：域名、标题、判定（study/neutral/entertain）、判定层级与依据、是否过期。',
    params: {},
  },
  {
    name: 'tasks',
    level: 'read',
    title: '今日任务',
    description: '今日 Agent 任务、完成进度、判定理由和奖励结算状态。',
    params: {},
  },
  {
    name: 'task_progress',
    level: 'read',
    title: '任务进度',
    description:
      '逐条任务的预估分钟、已完成百分比、是否达到系统判定条件、判定来源，以及今日学习证据摘要。想知道"现在进行到哪了"调这个。',
    params: {},
  },
  {
    name: 'task_judge',
    level: 'read',
    title: '任务判定',
    description:
      '判定今天算不算完成：完成率、结论（done / met-pending / on-track / behind / no-plan）、该做什么（suggest: settled / confirm / penalize / wait）、剩余还需多少分钟、卡住的是哪一条、以及 ready（证据已够、可以判完成的任务 id 列表）。结论来自实测证据不是模型猜测，可以直接复述给用户。',
    params: {},
  },
  {
    name: 'jobs_pending',
    level: 'read',
    title: '待处理任务',
    description:
      '守护挂到队列上等 Agent 处理的活儿：灰区页面（kind=classify）、系统文案（kind=text）和每日随机学习任务（kind=task_plan）。取到后按 prompt 处理，用 jobs_answer 回填；每日任务只需返回一条随机任务，固定30分钟任务由守护生成。',
    params: {},
  },
  {
    name: 'jobs_answer',
    level: 'write',
    title: '回填任务结果',
    description:
      '把 jobs_pending 取到的活答掉。classify 类给 tier；text 类给 title/body；task_plan 类必须返回恰好一条个性化随机学习任务（text、est、why）和 note。固定 30 分钟任务由守护生成；随机项必须适合自动有效分钟判定、估时 5–30 分钟，且不要重复 prompt 提供的前一天随机项。',
    params: {
      id: { type: 'string', maxLength: 20, description: '任务 id，如 j3' },
      tier: { type: 'string', enum: ['study', 'neutral', 'entertain'], description: 'classify 用：这个页面属于哪类' },
      title: { type: 'string', maxLength: 40, description: 'text 用：系统那句话的标题' },
      body: { type: 'string', maxLength: 220, description: 'text 用：正文，像系统在对他说一件事，别报数' },
      note: { type: 'string', maxLength: 160, description: 'classify/task_plan 用：判定依据或任务规划说明' },
      items: {
        type: 'array', minItems: 1, maxItems: 1,
        description: 'task_plan 用：必须包含且只包含一条随机学习任务；当日随机任务不得与前一天完全重复。',
        items: {
          type: 'object',
          properties: {
            text: { type: 'string', maxLength: 120 },
            est: { type: 'integer', minimum: 5, maximum: 30 },
            why: { type: 'string', maxLength: 160 },
          },
          required: ['text', 'est'],
        },
      },
    },
    required: ['id'],
  },
  {
    name: 'logs',
    level: 'read',
    title: '运行日志',
    description: '读守护日志和 agent 审计日志的尾部。查「刚才为什么杀了进程」「谁改的额度」用这个。',
    params: {
      lines: { type: 'integer', minimum: 1, maximum: 200, description: '每种日志取最后多少行，默认 30' },
    },
  },

  // ===== 写入 =====
  {
    name: 'study_add',
    level: 'write',
    title: '记录学习',
    description:
      '记录一笔用户手工提交的学习时长；学习兑换启用时，按当前兑换设置增加月度额度。返回实际兑换分钟、兑换比例、剩余额度和相关状态；不代表守护已自动验证这些学习分钟。',
    params: {
      minutes: { type: 'integer', minimum: 1, maximum: 900, description: '本次学习分钟数' },
      note: { type: 'string', maxLength: 60, description: '学了什么，可留空' },
    },
    required: ['minutes'],
  },
  {
    name: 'tasks_sync',
    level: 'write',
    title: '同步任务进度',
    description:
      '把今日任务的总数和已完成数同步给守护。完成数增加会立即发额度（可能暴击翻倍），每满 N 条会自动开箱。注意这是覆盖式的：传的是当前累计值，不是增量。',
    params: {
      total: { type: 'integer', minimum: 0, maximum: 20, description: '今日任务总条数' },
      done: { type: 'integer', minimum: 0, maximum: 20, description: '已完成条数，不能大于 total' },
    },
    required: ['total', 'done'],
  },
  {
    name: 'task_plan',
    level: 'write',
    title: '补充随机任务',
    description:
      '为今天补充一条个性化随机学习任务。固定的30分钟学习任务由守护生成，不能替换或移除；今天已有随机项时不会重抽。随机任务估时5–30分钟，只用自动有效学习分钟判定；连续两天不要生成相同任务。',
    params: {
      items: {
        type: 'array', minItems: 1, maxItems: 1,
        description: '恰好一条随机任务，给 text、5~30分钟 est 和 why。',
        items: {
          type: 'object',
          properties: {
            text: { type: 'string', maxLength: 120, description: '具体可执行的随机学习任务' },
            est: { type: 'integer', minimum: 5, maximum: 30, description: '自动有效学习分钟目标' },
            why: { type: 'string', maxLength: 160, description: '根据近期学习情况生成的简短理由' },
          },
          required: ['text', 'est'],
        },
      },
      note: { type: 'string', maxLength: 160, description: '一句话说明随机任务依据' },
    },
    required: ['items'],
  },
  {
    name: 'task_settle',
    level: 'write',
    title: '结案判定',
    description:
      '给一条任务下结论。verdict=done 表示完成并发奖励（额度或道具+经验），必须有系统证据；verdict=miss 表示判为未完成，跨日后按守护规则抽取惩罚（可能降低后续兑换比例或扣月度额度）。达标任务不能判失败，人不能自行勾完成。',
    params: {
      id: { type: 'string', maxLength: 40, description: '任务 id，从 task_progress / task_judge 的 ready 里拿' },
      verdict: { type: 'string', enum: ['done', 'miss'], description: 'done 完成 / miss 未完成' },
      reason: { type: 'string', maxLength: 160, description: '一句判词，会显示给用户。判 miss 时写清差在哪' },
    },
    required: ['id', 'verdict'],
  },
  {
    name: 'quota_add',
    level: 'write',
    title: '增加额度',
    description: '向本月额度池增加分钟数。只在用户明确要求时调用。',
    params: {
      minutes: { type: 'integer', minimum: 1, maximum: 480, description: '加多少分钟' },
    },
    required: ['minutes'],
  },
  {
    name: 'study_config',
    level: 'write',
    title: '改学习规则',
    description: '调整学习分钟兑换月度额度的比例。每日计划时长仅保存在学习页面本机，不是守护规则。',
    params: {
      exchangeRatio: { type: 'number', minimum: 0.5, maximum: 5, description: '学习 1 分钟换多少额度' },
    },
  },
  {
    name: 'system_config',
    level: 'write',
    title: '改系统规则',
    description: '开关主动播报/随机吐槽、调整开箱间隔与暴击概率。只传要改的字段。',
    params: {
      enabled: { type: 'boolean', description: '成长与随机系统总开关' },
      boxEvery: { type: 'integer', minimum: 0, maximum: 20, description: '每完成几条任务开一次箱，0 关闭' },
      critChance: { type: 'number', minimum: 0, maximum: 1, description: '任务暴击概率，0~1' },
      notifyEnabled: { type: 'boolean', description: '主动播报开关' },
      tauntEnabled: { type: 'boolean', description: '随机吐槽开关' },
    },
  },
  {
    name: 'whitelist',
    level: 'write',
    title: '白名单增删',
    description: '把某个应用加入或移出白名单。加入后该应用不再消耗额度。key 从 apps 工具返回的 key 字段取。',
    params: {
      key: { type: 'string', description: '应用标识，来自 apps 返回的 key' },
      allow: { type: 'boolean', description: 'true 加入白名单，false 移出' },
    },
    required: ['key', 'allow'],
  },
  {
    name: 'pause',
    level: 'write',
    title: '暂停计费',
    description: '暂停计时 N 分钟，期间不计额度也不杀进程。适合"我现在要开会/演示"。',
    params: { minutes: { type: 'integer', minimum: 1, maximum: 480, description: '暂停多少分钟' } },
    required: ['minutes'],
  },
  {
    name: 'resume',
    level: 'write',
    title: '恢复计费',
    description: '取消暂停，立刻恢复计时。',
    params: {},
  },
  {
    name: 'focus',
    level: 'write',
    title: '进入专注',
    description: '专注模式：立即结束所有非白名单进程，期间一开就杀，不提供暂停。用来强制进入状态。',
    params: { minutes: { type: 'integer', minimum: 5, maximum: 480, description: '专注多少分钟' } },
    required: ['minutes'],
  },
  {
    name: 'unfocus',
    level: 'write',
    title: '退出专注',
    description: '提前结束专注模式。',
    params: {},
  },
  {
    name: 'say',
    level: 'write',
    title: '让系统说话',
    description:
      '立刻跑一遍播报规则；规则都不满足就随机来一句。返回新产生的消息。注意这东西会打扰人，别频繁调。',
    params: {},
  },
  {
    name: 'use_item',
    level: 'write',
    title: '使用道具',
    description: '用背包里的道具（支持 v2 道具 mult1/mult2/store/min10/reroll/freeday 及旧道具 exp2）。',
    params: {
      item: { type: 'string', enum: ['mult1', 'mult2', 'store', 'min10', 'reroll', 'freeday', 'exp2'], description: '道具 id' },
    },
    required: ['item'],
  },

  // ===== 危险 =====
  {
    name: 'password_set',
    level: 'danger',
    title: '设置密码',
    description:
      '设置/修改额度耗尽时弹锁窗用的密码。设了之后额度用完会弹窗给一次加时机会；不设则直接杀进程。密码不会被记录到任何日志。',
    params: {
      password: { type: 'string', minLength: 1, maxLength: 64, description: '新密码' },
    },
    required: ['password'],
  },
  {
    name: 'data_reset',
    level: 'danger',
    title: '重置今日',
    description:
      '清空今天的使用记录、学习记录、任务进度和欠账，回到今日 0 点状态。成长经验与成就保留。不可撤销。',
    params: {},
  },
];

export const TOOL_MAP = new Map(TOOLS.map((t) => [t.name, t]));

// ---------- 定位 ----------
// 这套系统的意义在于「规则不能由当下的你随意放宽」。
// 外部 agent 越聪明，越容易替人把限制松一点，所以默认给它教练的权限：
// 能看、能开口，但改不了任何数据。
export const PROFILES = {
  observer: {
    key: 'observer', name: '观察者',
    desc: '只能看。能分析、能出周报，不能说话也不能改东西',
  },
  coach: {
    key: 'coach', name: '教练',
    desc: '能看、能开口催你、能派任务也能结案，但不能替你打卡、加额度、改规则',
    // task_plan / task_settle 只加担子不加自由，所以给教练；
    // jobs_answer 是「替系统说话/判定」，它写的是队列不是数据，也给教练
    extra: ['say', 'task_plan', 'task_settle', 'jobs_answer', 'quest_create', 'quest_review', 'protocol_create', 'trial_create'],
  },
  admin: {
    key: 'admin', name: '管理员',
    desc: '权限等于你本人。只在自己写自动化脚本时用',
  },
};

export const PROFILE_KEYS = Object.keys(PROFILES);

export function profileOf(json) {
  const p = String((json && json.profile) || 'coach');
  return PROFILES[p] ? p : 'coach';
}

// 某个工具在这个定位下能不能用
export function levelAllowed(profile, tool) {
  if (!tool) return false;
  if (profile === 'admin') return true;
  if (profile === 'observer') return tool.level === 'read';
  if (profile === 'coach') {
    return tool.level === 'read' || (PROFILES.coach.extra || []).includes(tool.name);
  }
  return false;
}

// ---------- 参数校验 ----------

function checkType(v, t) {
  if (t === 'integer') return Number.isInteger(v);
  if (t === 'number') return typeof v === 'number' && Number.isFinite(v);
  if (t === 'string') return typeof v === 'string';
  if (t === 'boolean') return typeof v === 'boolean';
  if (t === 'array') return Array.isArray(v);
  if (t === 'object') return v && typeof v === 'object' && !Array.isArray(v);
  return true;
}

// 返回 null 表示通过，否则返回错误文案
export function validate(def, args) {
  const p = def.params || {};
  const a = args || {};
  for (const k of def.required || []) {
    if (a[k] === undefined || a[k] === null || a[k] === '') return `缺少参数 ${k}`;
  }
  for (const [k, v] of Object.entries(a)) {
    const s = p[k];
    if (!s) return `不认识的参数 ${k}`;
    if (v === undefined || v === null) continue;
    if (s.type && !checkType(v, s.type)) return `${k} 应该是 ${s.type}`;
    if (s.enum && !s.enum.includes(v)) return `${k} 只能是 ${s.enum.join(' / ')}`;
    if (typeof v === 'number') {
      if (s.minimum !== undefined && v < s.minimum) return `${k} 不能小于 ${s.minimum}`;
      if (s.maximum !== undefined && v > s.maximum) return `${k} 不能大于 ${s.maximum}`;
    }
    if (typeof v === 'string') {
      if (s.minLength !== undefined && v.length < s.minLength) return `${k} 太短`;
      if (s.maxLength !== undefined && v.length > s.maxLength) return `${k} 太长`;
    }
    if (Array.isArray(v)) {
      if (s.minItems !== undefined && v.length < s.minItems) return `${k} 至少要 ${s.minItems} 项`;
      if (s.maxItems !== undefined && v.length > s.maxItems) return `${k} 最多 ${s.maxItems} 项`;
    }
  }
  return null;
}

// ---------- 对外的清单（给 MCP 和 agent 自己看） ----------

export function manifest(allowDanger = false, profile = 'coach') {
  const prof = PROFILE_KEYS.includes(profile) ? profile : 'coach';
  const list = TOOLS.filter((t) => levelAllowed(prof, t));
  return {
    ok: true,
    name: 'study-guard',
    version: 2,
    profile: prof,
    profileName: PROFILES[prof].name,
    description: PROFILES[prof].desc,
    tools: list.map((t) => ({
      name: t.name,
      title: t.title,
      description: t.description,
      level: t.level,
      disabled: t.level === 'danger' && !allowDanger,
      inputSchema: {
        type: 'object',
        properties: t.params || {},
        required: t.required || [],
      },
    })),
    hidden: TOOLS.length - list.length,
    call: 'POST /api/agent/call  {"tool":"<name>","args":{...}}',
    auth: 'Authorization: Bearer <agent.json 里的 token>',
  };
}

// ---------- 执行 ----------

// ctx 由 guard.mjs 注入，见 guard 里的 buildAgentCtx()
export async function runTool(name, args, ctx, opts = {}) {
  const def = TOOL_MAP.get(name);
  if (!def) return { ok: false, msg: `没有这个工具：${name}` };

  const prof = PROFILE_KEYS.includes(opts.profile) ? opts.profile : 'coach';
  if (!levelAllowed(prof, def)) {
    // 这一步是硬拦：即使 agent 猜到工具名直接 POST，也进不来
    return {
      ok: false,
      denied: true,
      msg: `当前定位是「${PROFILES[prof].name}」，没有「${def.title}」这个权限。改 agent.json 的 profile 才能放开。`,
    };
  }
  const primaryClient = String(opts.primaryClient || '');
  const client = String(opts.client || '');
  if (primaryClient && client !== primaryClient
    && (def.level !== 'read' || name === 'jobs_pending')) {
    return {
      ok: false,
      denied: true,
      msg: `StudyGuard 已指定「${primaryClient}」为主执行 Agent；当前客户端只能查询。`,
    };
  }
  if (def.level === 'danger' && !opts.allowDanger) {
    return { ok: false, msg: `「${def.title}」是危险操作，需要在 agent.json 里把 allowDanger 改成 true` };
  }

  const bad = validate(def, args);
  if (bad) return { ok: false, msg: bad };

  const t0 = Date.now();
  try {
    const data = await ctx.run(name, args || {}, def);
    return { ok: true, ...(data || {}), ms: Date.now() - t0 };
  } catch (e) {
    return { ok: false, msg: String(e && e.message ? e.message : e), ms: Date.now() - t0 };
  }
}

// ---------- 自测 ----------

if (process.argv[1] && path.basename(process.argv[1]) === 'agent.mjs') {
  const ok = (c, m) => console.log((c ? '✓ ' : '× ') + m);
  ok(TOOLS.length >= 15, `工具数 ${TOOLS.length}`);
  ok(new Set(TOOLS.map((t) => t.name)).size === TOOLS.length, '工具名不重复');

  const d1 = validate(TOOL_MAP.get('study_add'), { minutes: 30 });
  ok(d1 === null, '合法参数通过');
  const d2 = validate(TOOL_MAP.get('study_add'), {});
  ok(/缺少参数/.test(d2 || ''), '缺必填被拦：' + d2);
  const d3 = validate(TOOL_MAP.get('study_add'), { minutes: 9999 });
  ok(/不能大于/.test(d3 || ''), '超范围被拦：' + d3);
  const d4 = validate(TOOL_MAP.get('study_add'), { minutes: 'aa' });
  ok(/应该是/.test(d4 || ''), '类型错被拦：' + d4);
  const d5 = validate(TOOL_MAP.get('study_add'), { minutes: 10, hack: 1 });
  ok(/不认识的参数/.test(d5 || ''), '未知参数被拦：' + d5);

  const m = manifest(false);
  ok(m.tools.filter((t) => t.disabled).length === 2, '危险工具默认禁用');
  ok(manifest(true).tools.every((t) => !t.disabled), 'open 后全部可用');

  const s1 = scrub({ password: 'abc', minutes: 5 });
  ok(s1.password === '***' && s1.minutes === 5, '密码脱敏，其他字段保留');
  const s2 = scrub({ key: 'd:c:\\program files\\steam', allow: true });
  ok(s2.key === 'd:c:\\program files\\steam', 'whitelist 的 key 不该被抹掉');
  console.log(`\n工具清单：${TOOLS.map((t) => t.name).join(', ')}`);
}
