import { randomUUID } from 'node:crypto';
import { sensitive } from './ai-router.mjs';

export const ACTION_PROMPT_GUIDE = [
  '【可执行系统动作协议】',
  '当用户明确要求执行真实系统操作时，严禁只口头假装“已完成”或“已开始”！你必须在回复末尾另起一行附加严格 JSON 指令：<<ACTION:{"type":"...","args":{...}}>>。',
  '可用动作白名单：',
  '- create_quest: {"title":"任务标题(2-40字)","estMin":25}',
  '- start_session: {"title":"可选任务标题","durationMin":25}',
  '- stop_session: {}（结束当前进行中的专注）',
  '- start_rest: {"minutes":10,"reason":"休息原因"}（1-60分钟）',
  '- pause_autopilot: {}（暂停自动托管30分钟）',
  '- set_autopilot: {"enabled":true|false}（开启托管或切换手动模式）',
  '- add_protocol: {"ifTrigger":"触发条件","thenAction":"对应行动"}',
  '- roll_encounter: {}（触发今日奇遇）',
  '- accept_hidden_quest: {}（领取隐藏任务）',
  '- save_memory: {"summary":"要写入长期记忆的事实(3-260字)"}',
  '- save_note: {"title":"笔记标题","note":"正文摘要","tags":["可选标签"]}（写入知识库与Obsidian）',
  '- search_kb: {"query":"检索关键词"}（打开知识库并筛选）',
  '- start_feynman: {"topic":"可选主题"}（发起费曼抽考）',
  '- sync_obsidian: {}（立即双向同步Obsidian）',
  '- breathing_reset: {}（打开60秒生理叹息神经重置舱）',
  '- inscribe_chronicle: {"title":"可选标题","detail":"今日纪要正文"}（铭刻今日编年史）',
  '- decompose_goal: {"goal":"大目标描述"}（打开AI目标拆解器）',
  '- run_evolution: {}（触发系统进化基因评估）',
  '- navigate_view: {"view":"home|tasks|growth|kb","section":"overview|plan|rhythm|lab|shop|history"}（切换页面）',
  '- set_theme: {"mode":"dark|light|toggle"}（切换深浅护眼主题）',
  '- open_panel: {"panel":"devices|vision|wallet|autopilot|ai|cloud|agents|profile|proactive|health|weekly|hub|knowledge_map"}（打开指定控制面板）',
  '- sync_devices: {"target":"all|watch|mobile|obsidian"}（同步设备数据）',
  '- capture_vision: {"question":"想看什么"}（显式请求截取单帧摄像头画面分析）',
  '- redeem_reward: {"title":"奖励商店项目名称"}（兑换现实奖励，需用户点确认）',
  '- delete_quest: {"title":"要删除的主线任务标题"}（需用户点确认）',
  '- reset_growth: {"keepIdentity":true}（重置全部成长数据从零开始，需用户点确认）',
  '如果用户只是咨询、复盘或聊天，不要输出 <<ACTION:...>>，也不要声称你已经修改了系统状态。',
].join('\n');

const SAFE_ACTIONS = new Set([
  'create_quest',
  'start_session',
  'stop_session',
  'start_rest',
  'pause_autopilot',
  'set_autopilot',
  'add_protocol',
  'roll_encounter',
  'accept_hidden_quest',
  'save_memory',
  'save_note',
  'search_kb',
  'start_feynman',
  'sync_obsidian',
  'breathing_reset',
  'inscribe_chronicle',
  'decompose_goal',
  'run_evolution',
  'navigate_view',
  'set_theme',
  'open_panel',
  'sync_devices',
  'capture_vision',
]);

const CONFIRM_ACTIONS = new Set([
  'reset_growth',
  'delete_quest',
  'redeem_reward',
]);

const VALID_NAV_VIEWS = new Set(['home', 'tasks', 'growth', 'kb']);
const VALID_GROWTH_SECTIONS = new Set(['overview', 'plan', 'rhythm', 'lab', 'shop', 'history']);
const VALID_PANELS = new Set(['devices', 'vision', 'wallet', 'autopilot', 'ai', 'cloud', 'agents', 'profile', 'proactive', 'health', 'weekly', 'hub', 'knowledge_map']);
const VALID_SYNC_TARGETS = new Set(['all', 'watch', 'mobile', 'obsidian']);

export function detectDeterministicAction(message, { allowMemory = false } = {}) {
  const msg = String(message || '').trim();
  if (!msg) return null;

  // 1) High-risk: reset all growth data from scratch
  if (/(?:重置|清空|归零|清零).{0,8}(?:全部|所有)?(?:成长|进度|任务|经验|等级|数据)|(?:全部|所有)?(?:成长|进度|经验|等级|数据).{0,6}(?:重置|清空|归零|清零)|^(?:帮我|请|我要|我想)?(?:彻底)?(?:重新开始|从零开始|重头开始|从头开始)[。！!？?]*$/.test(msg)) {
    return { type: 'reset_growth', args: { keepIdentity: true } };
  }

  // 2) High-risk: delete a specific quest
  const delMatch = msg.match(/(?:帮我|请)?(?:删除|删掉|移除)(?:今日)?(?:主线|任务)[：:\s]*[「“"'《]?([^「」“”"'《》\n]{2,40})[」”"'》]?$/)
    || msg.match(/(?:把|将)[「“"'《]?([^「」“”"'《》\n]{2,40}?)[」”"'》]?(?:从(?:今日)?(?:主线|任务)中?)?(?:删除|删掉|移除)$/);
  if (delMatch && delMatch[1]) {
    const title = delMatch[1].trim();
    if (title.length >= 2) return { type: 'delete_quest', args: { title } };
  }

  // 2.5) High-risk: redeem shop reward
  const redeemMatch = msg.match(/^(?:帮我|请|我要|我想)?兑换(?:奖励|商店)?[：:\s]*[「“"'《]?([^「」“”"'《》\n]{2,40})[」”"'》]?$/);
  if (redeemMatch && redeemMatch[1]) {
    const title = redeemMatch[1].trim();
    if (title.length >= 2 && !/^(怎么|如何|有什么|哪些|多少)/.test(title)) {
      return { type: 'redeem_reward', args: { title } };
    }
  }

  // 3) Save long-term memory
  if (allowMemory) {
    const rememberMatch = msg.match(/^(?:请|帮我)?记住[：:\s]+(.{3,260})$/);
    if (rememberMatch && rememberMatch[1]) {
      return { type: 'save_memory', args: { summary: rememberMatch[1].trim() } };
    }
  }

  // 3.1) Breathing / neural reset
  if (/^(?:帮我|请|我要|我想)?(?:打开|开启|开始|做一次|来一次)?(?:60\s*秒)?(?:生理叹息|神经重置|深呼吸重置|放松呼吸)[。！!]*$/.test(msg)) {
    return { type: 'breathing_reset', args: {} };
  }

  // 3.2) Theme switching
  if (/^(?:帮我|请)?(?:切|切换|换)(?:到|至|成)?(?:深色|夜间|暗色|深墨)(?:模式|主题)[。！!]*$/.test(msg)) {
    return { type: 'set_theme', args: { mode: 'dark' } };
  }
  if (/^(?:帮我|请)?(?:切|切换|换)(?:到|至|成)?(?:浅色|日间|亮色|白天|暖纸)(?:模式|主题)[。！!]*$/.test(msg)) {
    return { type: 'set_theme', args: { mode: 'light' } };
  }
  if (/^(?:帮我|请)?切换(?:一下)?(?:明暗|护眼)?主题[。！!]*$/.test(msg)) {
    return { type: 'set_theme', args: { mode: 'toggle' } };
  }

  // 3.3) Device & Obsidian sync
  if (/^(?:帮我|请)?(?:立即)?同步\s*(?:obsidian|黑曜石|笔记库|知识库)[。！!]*$/i.test(msg)) {
    return { type: 'sync_obsidian', args: {} };
  }
  if (/^(?:帮我|请)?(?:立即)?同步(?:一下)?(?:手表|手环)[。！!]*$/.test(msg)) {
    return { type: 'sync_devices', args: { target: 'watch' } };
  }
  if (/^(?:帮我|请)?(?:立即)?同步(?:一下)?手机[。！!]*$/.test(msg)) {
    return { type: 'sync_devices', args: { target: 'mobile' } };
  }
  if (/^(?:帮我|请)?(?:立即)?同步(?:全部|所有)?设备[。！!]*$/.test(msg)) {
    return { type: 'sync_devices', args: { target: 'all' } };
  }

  // 3.4) Knowledge base search, Feynman quiz, and save note
  const kbSearchMatch = msg.match(/^(?:帮我|请)?(?:在知识库(?:里|中)?)?(?:搜索|搜一下|查找|查一下)(?:知识库|笔记|成果)[：:\s]*(.{1,60})$/)
    || msg.match(/^(?:帮我|请)?(?:搜索|搜一下)知识库[：:\s]*(.{1,60})$/);
  if (kbSearchMatch && kbSearchMatch[1]) {
    const query = kbSearchMatch[1].trim().replace(/[。！!？?]+$/, '');
    if (query) return { type: 'search_kb', args: { query } };
  }
  const feynmanMatch = msg.match(/^(?:帮我|请|给我)?(?:来一次|发起|开始|做一次)?(?:费曼抽考|费曼测验|知识抽考|抽考我|考考我)(?:[：:\s]*(.{1,40}))?[。！!？?]*$/);
  if (feynmanMatch) {
    return { type: 'start_feynman', args: { topic: (feynmanMatch[1] || '').trim() } };
  }
  const saveNoteMatch = msg.match(/^(?:帮我|请)?(?:写入|保存到|记入|记录到|存到)(?:知识库|笔记库)[：:\s]+(.{4,1200})$/s);
  if (saveNoteMatch && saveNoteMatch[1]) {
    const body = saveNoteMatch[1].trim();
    const parts = body.split(/[：:\n]/);
    const title = parts.length > 1 && parts[0].trim().length >= 2 && parts[0].trim().length <= 42
      ? parts[0].trim()
      : body.slice(0, 22);
    const note = parts.length > 1 ? parts.slice(1).join('：').trim() || body : body;
    return { type: 'save_note', args: { title, note } };
  }

  // 3.5) Goal decomposition, chronicle, evolution
  const decompMatch = msg.match(/^(?:帮我|请)?(?:拆解|拆分)(?:一下)?(?:大)?目标[：:\s]*(.{2,120})$/)
    || msg.match(/^(?:帮我|请)?把[「“"'《]?(.{2,100}?)[」”"'》]?拆(?:解|分)?成(?:今日)?(?:任务|主线|步骤)[。！!]*$/);
  if (decompMatch && decompMatch[1]) {
    return { type: 'decompose_goal', args: { goal: decompMatch[1].trim() } };
  }
  const chronicleMatch = msg.match(/^(?:帮我|请)?(?:写|撰写|铭刻|记录)(?:今日)?编年史(?:[：:\s]+(.{2,400}))?[。！!]*$/);
  if (chronicleMatch) {
    return { type: 'inscribe_chronicle', args: { detail: (chronicleMatch[1] || '').trim() } };
  }
  if (/^(?:帮我|请)?(?:立即)?(?:评估|运行|触发)(?:系统)?进化(?:基因)?[。！!]*$/.test(msg)) {
    return { type: 'run_evolution', args: {} };
  }

  // 3.6) Explicit single-frame camera look
  if (/^(?:帮我|请)?(?:用摄像头|打开摄像头)?(?:看看我这里|看一眼摄像头|看看我桌上|看看我手里|拍一张看看|看一眼画面)(?:[：:，,\s]*(.{0,80}))?[。！!？?]*$/.test(msg)) {
    return { type: 'capture_vision', args: { question: msg } };
  }

  // 3.7) Panels & view navigation
  const panelMap = [
    [/^(?:帮我|请)?打开(?:时间钱包|自由时间|额度账本)[。！!]*$/, 'wallet'],
    [/^(?:帮我|请)?打开(?:设备管理|终端与白名单|多端设备)[。！!]*$/, 'devices'],
    [/^(?:帮我|请)?打开(?:视觉感知|摄像头感知|视觉控制)[。！!]*$/, 'vision'],
    [/^(?:帮我|请)?打开(?:托管控制|托管面板)[。！!]*$/, 'autopilot'],
    [/^(?:帮我|请)?打开(?:本地\s*AI|AI\s*控制面板|模型设置)[。！!]*$/i, 'ai'],
    [/^(?:帮我|请)?打开(?:云端\s*AI\s*设置|云端设置)[。！!]*$/i, 'cloud'],
    [/^(?:帮我|请)?打开(?:本机\s*Agent\s*设置|Agent\s*设置)[。！!]*$/i, 'agents'],
    [/^(?:帮我|请)?打开(?:个人设置|定制专属系统|个人档案)[。！!]*$/, 'profile'],
    [/^(?:帮我|请)?打开(?:主动智能|记忆中枢)[。！!]*$/, 'proactive'],
    [/^(?:帮我|请)?打开(?:功能运行健康|系统诊断|健康面板)[。！!]*$/, 'health'],
    [/^(?:帮我|请)?打开(?:战略)?周报(?:诊断)?[。！!]*$/, 'weekly'],
    [/^(?:帮我|请)?打开(?:进化中枢|工具箱)[。！!]*$/, 'hub'],
    [/^(?:帮我|请)?打开(?:知识星图|概念星图)[。！!]*$/, 'knowledge_map'],
  ];
  for (const [re, panel] of panelMap) {
    if (re.test(msg)) return { type: 'open_panel', args: { panel } };
  }
  const navMap = [
    [/^(?:帮我|请)?(?:打开|回到|切到|切换到)(?:今日)?(?:首页|工作台)[。！!]*$/, { view: 'home' }],
    [/^(?:帮我|请)?(?:打开|切到|切换到)(?:今日)?(?:任务|任务页|任务中心|任务清单)[。！!]*$/, { view: 'tasks' }],
    [/^(?:帮我|请)?(?:打开|切到|切换到)(?:成长|成长页|成长中心)[。！!]*$/, { view: 'growth', section: 'overview' }],
    [/^(?:帮我|请)?(?:打开|切到|切换到)(?:学习计划|学习方向)[。！!]*$/, { view: 'growth', section: 'plan' }],
    [/^(?:帮我|请)?(?:打开|切到|切换到)(?:节律|行为契约)[。！!]*$/, { view: 'growth', section: 'rhythm' }],
    [/^(?:帮我|请)?(?:打开|切到|切换到)(?:进化推演|未来沙盘)[。！!]*$/, { view: 'growth', section: 'lab' }],
    [/^(?:帮我|请)?(?:打开|切到|切换到)(?:奖励商店|成长商店)[。！!]*$/, { view: 'growth', section: 'shop' }],
    [/^(?:帮我|请)?(?:打开|切到|切换到)(?:编年史|成长记录)[。！!]*$/, { view: 'growth', section: 'history' }],
    [/^(?:帮我|请)?(?:打开|切到|切换到)(?:知识库|成果库|笔记库)[。！!]*$/, { view: 'kb' }],
  ];
  for (const [re, nav] of navMap) {
    if (re.test(msg)) return { type: 'navigate_view', args: nav };
  }

  // 4) If-Then protocol
  const protoMatch = msg.match(/如果(.+?)[，,、\s]*(?:那就|就|则)(.+)/);
  if (protoMatch && /契约|协议|规则|如果/.test(msg) && protoMatch[1].trim().length >= 2 && protoMatch[2].trim().length >= 2) {
    return { type: 'add_protocol', args: { ifTrigger: protoMatch[1].trim(), thenAction: protoMatch[2].trim() } };
  }

  // 5) Encounter & hidden quest
  if (/触发|开启|抽取|来个/.test(msg) && /奇遇/.test(msg)) {
    return { type: 'roll_encounter', args: {} };
  }
  if (/接取|开启|领取/.test(msg) && /隐藏任务/.test(msg)) {
    return { type: 'accept_hidden_quest', args: {} };
  }

  // 6) Stop active focus session
  if (/^(?:帮我|请)?(?:停止|结束|退出|取消)(?:当前)?(?:专注|计时|倒计时)[。！!]*$/.test(msg)) {
    return { type: 'stop_session', args: {} };
  }

  // 7) Start rest / pause quota consumption
  const restMatch = msg.match(/^(?:帮我|请|我要|我想)?(?:开始)?(?:休息|暂停扣费|歇一会儿)(?:\s*(\d{1,2})\s*(?:分钟|分))?[。！!]*$/);
  if (restMatch) {
    const minutes = restMatch[1] ? Number(restMatch[1]) : 10;
    return { type: 'start_rest', args: { minutes, reason: '副脑安排休息' } };
  }

  // 8) Autopilot pause / resume / manual mode
  if (/^(?:帮我|请)?暂停(?:自动)?托管(?:\s*30\s*分钟)?[。！!]*$/.test(msg)) {
    return { type: 'pause_autopilot', args: {} };
  }
  if (/^(?:帮我|请)?(?:恢复|开启|打开)(?:自动)?托管[。！!]*$/.test(msg)) {
    return { type: 'set_autopilot', args: { enabled: true } };
  }
  if (/^(?:帮我|请)?(?:关闭(?:自动)?托管|切(?:换)?(?:到|至)?手动模式)[。！!]*$/.test(msg)) {
    return { type: 'set_autopilot', args: { enabled: false } };
  }

  // 9) Start focus session (supports optional duration & task title)
  if (/开始推进|启动专注|开始主线|开始计时|开始专注/.test(msg)) {
    const durMatch = msg.match(/(\d{1,3})\s*(?:分钟|分)/);
    const titleMatch = msg.match(/[「“"'《]([^「」“”"'《》\n]{2,40})[」”"'》]/);
    return {
      type: 'start_session',
      args: {
        ...(durMatch ? { durationMin: Number(durMatch[1]) } : {}),
        ...(titleMatch ? { title: titleMatch[1].trim() } : {}),
      },
    };
  }

  // 10) Create quest
  const addQuestMatch = msg.match(/(?:把|将)?[「“"'《]?([^「」“”"'《》\n]{2,36}?)[」”"'》]?(?:加入|添加到|设为|新建|创建)(?:今日)?(?:主线|任务)/)
    || msg.match(/(?:加入|添加|新建|创建)(?:一条|个)?(?:今日)?(?:主线|任务)[：:\s]*[「“"'《]?([^「」“”"'《》\n]{2,36})[」”"'》]?/);
  if (addQuestMatch && addQuestMatch[1]) {
    const title = addQuestMatch[1].replace(/^(系统[，,\s]*|帮我|请)/, '').trim();
    const durMatch = msg.match(/(\d{1,3})\s*(?:分钟|分)/);
    if (title.length >= 2) {
      return {
        type: 'create_quest',
        args: {
          title,
          ...(durMatch ? { estMin: Number(durMatch[1]) } : {}),
        },
      };
    }
  }

  return null;
}

export function extractAiAction(rawText) {
  const raw = String(rawText || '');
  const match = raw.match(/<<ACTION:([\s\S]*?)>>/);
  if (!match) return { text: raw.trim(), action: null };
  const cleanText = raw.replace(match[0], '').trim();
  try {
    const parsed = JSON.parse(match[1].trim());
    if (!parsed || typeof parsed !== 'object' || typeof parsed.type !== 'string') {
      return { text: cleanText, action: null };
    }
    const type = parsed.type.trim();
    if (!SAFE_ACTIONS.has(type) && !CONFIRM_ACTIONS.has(type)) {
      return { text: cleanText, action: null };
    }
    const args = parsed.args && typeof parsed.args === 'object' && !Array.isArray(parsed.args) ? parsed.args : {};
    return { text: cleanText, action: { type, args } };
  } catch (err) {
    console.warn(`[copilot-action] ignored malformed action block: ${err.message}`);
    return { text: cleanText, action: null };
  }
}

export function createPendingActionStore({ ttlMs = 5 * 60 * 1000, nowFn = () => Date.now() } = {}) {
  const pending = new Map();

  function prune() {
    const now = nowFn();
    for (const [token, item] of pending.entries()) {
      if (item.expiresAt <= now) pending.delete(token);
    }
  }

  function create({ type, args, label, impact }) {
    if (!CONFIRM_ACTIONS.has(type)) throw new TypeError(`action ${type} does not support confirmation tokens`);
    prune();
    if (pending.size >= 30) {
      const oldest = pending.keys().next().value;
      if (oldest) pending.delete(oldest);
    }
    const token = randomUUID();
    const expiresAt = nowFn() + ttlMs;
    const entry = { token, type, args, label, impact, dangerous: true, expiresAt };
    pending.set(token, entry);
    return { ...entry };
  }

  function consume(token) {
    if (typeof token !== 'string' || !token.trim()) {
      throw new TypeError('确认令牌无效');
    }
    prune();
    const entry = pending.get(token.trim());
    if (!entry) return null;
    pending.delete(token.trim());
    return entry;
  }

  return { create, consume };
}

function findMatchingQuest(quests, title) {
  const list = Array.isArray(quests) ? quests.filter((q) => q && q.status !== 'done') : [];
  if (!title) return list[0] || null;
  const clean = String(title).trim().toLowerCase();
  return list.find((q) => String(q.title || '').toLowerCase() === clean)
    || list.find((q) => String(q.title || '').toLowerCase().includes(clean) || clean.includes(String(q.title || '').toLowerCase()))
    || null;
}

function findMatchingShopItem(shop, title) {
  const list = Array.isArray(shop) ? shop.filter((item) => item && item.title) : [];
  if (!title) return null;
  const clean = String(title).trim().toLowerCase();
  return list.find((item) => String(item.title).toLowerCase() === clean)
    || list.find((item) => String(item.title).toLowerCase().includes(clean) || clean.includes(String(item.title).toLowerCase()))
    || null;
}

export function prepareOrExecuteAction(action, {
  GROWTH,
  QUOTA2,
  VALIDT,
  WATCH,
  MOBILE,
  OBSIDIAN = null,
  MEMORY_STORE = null,
  embedText = null,
  pendingStore,
  dash = null,
  emitSystemPulse = () => {},
  getAttentionCoherence = () => null,
  quotaAudit = () => {},
  log = () => {},
  confirmed = false,
} = {}) {
  if (!action || typeof action.type !== 'string') return { ok: false, error: '无效操作' };
  const { type, args = {} } = action;

  if (CONFIRM_ACTIONS.has(type) && !confirmed) {
    if (!pendingStore) throw new TypeError('pendingStore required for confirmation actions');
    if (type === 'reset_growth') {
      const keepIdentity = args.keepIdentity !== false;
      const pendingAction = pendingStore.create({
        type: 'reset_growth',
        args: { keepIdentity },
        label: '重置全部成长数据（从引导界面重新开始）',
        impact: '将清零等级、属性经验、成长币、全部主线与历史成果、连续天数与编年史，并重新打开觉醒引导界面从零开始；执行前会自动备份原数据到本地 backups 目录，保留你的 Obsidian 笔记文件与 AI/设备配置。',
      });
      return { ok: true, pendingAction };
    }
    if (type === 'delete_quest') {
      const title = String(args.title || '').trim();
      const loaded = typeof GROWTH.loadQuests === 'function' ? GROWTH.loadQuests() : (dash?.quests || { main: [] });
      const target = findMatchingQuest(loaded.main, title);
      if (!target) {
        return { ok: false, error: title ? `未找到匹配的主线任务「${title}」` : '请说明要删除的主线任务名称' };
      }
      const pendingAction = pendingStore.create({
        type: 'delete_quest',
        args: { questId: target.id, title: target.title },
        label: `删除主线任务：「${target.title}」`,
        impact: `将从今日主线列表中移除「${target.title}」（支持撤销恢复，已沉淀的历史成果保留）。`,
      });
      return { ok: true, pendingAction };
    }
    if (type === 'redeem_reward') {
      const title = String(args.title || '').trim();
      const loaded = typeof GROWTH.loadQuests === 'function' ? GROWTH.loadQuests() : (dash?.quests || { shop: [] });
      const item = findMatchingShopItem(loaded.shop, title);
      if (!item) {
        return { ok: false, error: title ? `奖励商店里未找到「${title}」` : '请说明要兑换的奖励名称' };
      }
      const cost = Math.max(1, Math.round(Number(item.costCoins) || 60));
      const curCoins = Math.max(0, Math.round(Number(typeof GROWTH.getProfile === 'function' ? GROWTH.getProfile().coins : dash?.coins) || 0));
      if (curCoins < cost) {
        return { ok: false, error: `成长币不足：当前 ${curCoins} 币，兑换「${item.title}」需要 ${cost} 币` };
      }
      const grantMinutes = Math.max(0, Math.round(Number(item.grantMinutes) || 0));
      const pendingAction = pendingStore.create({
        type: 'redeem_reward',
        args: { itemId: item.id, title: item.title },
        label: `兑换现实奖励：「${item.title}」（-${cost} 成长币）`,
        impact: `将消耗 ${cost} 成长币兑换「${item.title}」${grantMinutes > 0 ? `，并立刻到账 +${grantMinutes} 分钟自由时间` : ''}。`,
      });
      return { ok: true, pendingAction };
    }
  }

  const publishQuota = () => {
    if (MOBILE && typeof MOBILE.publishQuota === 'function') {
      MOBILE.publishQuota().catch((error) => log('MOBILE-QUOTA', '', error.message || String(error)));
    }
  };

  if (type === 'reset_growth') {
    if (typeof GROWTH.resetGrowthData !== 'function') {
      return { ok: false, error: '当前成长引擎不支持重置操作' };
    }
    const res = GROWTH.resetGrowthData({ confirm: true, keepIdentity: args.keepIdentity !== false });
    publishQuota();
    const actionTaken = {
      type: 'reset_growth',
      label: '已重置全部成长数据，正在打开觉醒引导界面从零开始（原数据已自动备份）',
      backupDir: res.backupDir,
      openOnboarding: true,
    };
    emitSystemPulse('copilot_action', actionTaken.label, { fromCopilot: true });
    return { ok: true, actionTaken };
  }

  if (type === 'delete_quest') {
    const questId = String(args.questId || '').trim();
    if (!questId || typeof GROWTH.deleteQuest !== 'function') return { ok: false, error: '任务不存在或无法删除' };
    const r = GROWTH.deleteQuest(questId, true);
    if (!r || !r.ok) return { ok: false, error: (r && r.error) || '删除任务失败' };
    publishQuota();
    const actionTaken = { type: 'delete_quest', label: `已删除主线任务：「${args.title || questId}」`, undoToken: r.undoToken || '' };
    emitSystemPulse('copilot_action', actionTaken.label, { fromCopilot: true });
    return { ok: true, actionTaken };
  }

  if (type === 'save_memory') {
    const summary = String(args.summary || '').trim();
    if (!MEMORY_STORE || typeof MEMORY_STORE.addMemory !== 'function' || summary.length < 3) {
      return { ok: false, error: '记忆内容过短或长期记忆未启用' };
    }
    if (sensitive(summary)) {
      return { ok: false, blocked: true, error: '出于隐私保护，包含密码、密钥或证件号的内容不会写入长期记忆。' };
    }
    const saved = MEMORY_STORE.addMemory({ category: 'preference', provenance: 'user_confirmed', summary: summary.slice(0, 260) });
    if (saved && saved.blocked) {
      return { ok: false, blocked: true, error: '该内容命中「禁止记录」主题黑名单，已按你的隐私设置跳过记录。' };
    }
    if (!saved || !saved.ok || !saved.item) return { ok: false, error: '写入长期记忆失败' };
    if (typeof embedText === 'function' && typeof MEMORY_STORE.indexMemoryEmbedding === 'function') {
      embedText(summary).then((vec) => {
        if (Array.isArray(vec) && vec.length) MEMORY_STORE.indexMemoryEmbedding(saved.item.id, vec);
      }).catch((err) => log('MEMORY-EMBED', '', err.message || String(err)));
    }
    const actionTaken = { type: 'save_memory', label: `已写入长期记忆：「${saved.item.summary}」` };
    emitSystemPulse('copilot_action', actionTaken.label, { fromCopilot: true });
    return { ok: true, actionTaken, memorySaved: saved.item };
  }

  if (type === 'add_protocol') {
    const ifTrigger = String(args.ifTrigger || '').trim();
    const thenAction = String(args.thenAction || '').trim();
    if (ifTrigger.length < 2 || thenAction.length < 2) return { ok: false, error: '契约条件与行动内容过短' };
    const pr = GROWTH.addProtocol({ ifTrigger, thenAction, attrId: 'focus' });
    if (!pr || !pr.ok) return { ok: false, error: (pr && pr.error) || '创建契约失败' };
    const actionTaken = { type: 'add_protocol', label: `已铸造 If-Then 契约：如果${pr.protocol.ifTrigger}，就${pr.protocol.thenAction}` };
    emitSystemPulse('copilot_action', actionTaken.label, { fromCopilot: true });
    return { ok: true, actionTaken };
  }

  if (type === 'roll_encounter') {
    const v = dash?.vitalState || (WATCH?.status?.() || {}).hostVitalState;
    const er = GROWTH.rollEncounter({ vitalState: v });
    if (!er || !er.ok || !er.event) return { ok: false, error: (er && er.error) || '当前无法触发奇遇' };
    const actionTaken = {
      type: 'roll_encounter',
      label: er.alreadyTriggered ? `今日奇遇已激活：「${er.event.title}」` : `已触发今日限定奇遇：「${er.event.title}」`,
    };
    publishQuota();
    emitSystemPulse('copilot_action', actionTaken.label, { fromCopilot: true });
    return { ok: true, actionTaken };
  }

  if (type === 'accept_hidden_quest') {
    const v = dash?.vitalState || (WATCH?.status?.() || {}).hostVitalState;
    const hr = GROWTH.acceptHiddenQuest({ vitalState: v, attentionCoherence: getAttentionCoherence() });
    if (!hr || !hr.ok || !hr.event) return { ok: false, error: (hr && hr.error) || '当前暂无可领取的隐藏任务' };
    const actionTaken = { type: 'accept_hidden_quest', label: `已接取隐藏任务：「${hr.event.title}」` };
    emitSystemPulse('hidden_quest', actionTaken.label, { fromCopilot: true });
    return { ok: true, actionTaken };
  }

  if (type === 'create_quest') {
    const title = String(args.title || '').trim().slice(0, 48);
    if (title.length < 2) return { ok: false, error: '任务标题至少需要 2 个字' };
    const estMin = Number.isFinite(Number(args.estMin)) ? Math.max(5, Math.min(180, Math.round(Number(args.estMin)))) : (dash?.flowChannel?.recommendedMin || 25);
    const item = GROWTH.createQuest({
      kind: 'main',
      title,
      attrId: 'auto',
      estMin,
      rewardMin: 15,
      rewardExp: 35,
      lastNote: '由系统副脑语义路由自动立项',
    });
    const actionTaken = { type: 'create_quest', label: `已加入今日主线：「${item.title}」（推荐 ${item.estMin} 分）` };
    publishQuota();
    emitSystemPulse('copilot_action', actionTaken.label, { fromCopilot: true });
    return { ok: true, actionTaken };
  }

  if (type === 'start_session') {
    const loaded = typeof GROWTH.loadQuests === 'function' ? GROWTH.loadQuests() : (dash?.quests || { main: [] });
    const reqTitle = String(args.title || '').trim();
    let target = findMatchingQuest(loaded.main, reqTitle);
    if (!target && reqTitle.length >= 2 && typeof GROWTH.createQuest === 'function') {
      target = GROWTH.createQuest({ kind: 'main', title: reqTitle.slice(0, 48), attrId: 'auto', estMin: Number(args.durationMin) || 25, rewardMin: 15, rewardExp: 35, lastNote: '由副脑启动专注时自动建立' });
    }
    if (!target) return { ok: false, error: '当前没有可启动的主线任务，请先告诉我任务名称' };
    const validSec = (VALIDT?.summary?.() || {}).validSec || 0;
    const durationMin = Number.isFinite(Number(args.durationMin)) ? Math.max(5, Math.min(120, Math.round(Number(args.durationMin)))) : undefined;
    const sr = GROWTH.startSession(target.id, { validSec, ...(durationMin ? { durationMin } : {}) });
    if (!sr || !sr.ok) {
      return { ok: false, error: sr?.error === 'active_session' ? '当前已有一轮专注正在进行中，可先说「停止专注」再开启新一轮' : ((sr && sr.error) || '启动专注失败') };
    }
    const actionTaken = {
      type: 'start_session',
      label: `已在本机启动主线倒计时：「${target.title}」${durationMin ? `（${durationMin} 分钟）` : ''}（仅本机生效；尚未派发到远端设备）`,
      delivery: { local: 'confirmed', remote: 'not_dispatched' },
    };
    publishQuota();
    emitSystemPulse('copilot_action', actionTaken.label, { fromCopilot: true });
    return { ok: true, actionTaken };
  }

  if (type === 'stop_session') {
    const loaded = typeof GROWTH.loadQuests === 'function' ? GROWTH.loadQuests() : (dash?.quests || {});
    const active = loaded.activeSession;
    if (!active || !active.sessionId) return { ok: false, error: '当前没有正在进行中的专注计时' };
    const r = GROWTH.clearSession(active.sessionId);
    if (!r || !r.ok) return { ok: false, error: (r && r.error) || '停止专注失败' };
    publishQuota();
    const actionTaken = { type: 'stop_session', label: `已停止当前专注计时：「${active.questTitle || '当前任务'}」` };
    emitSystemPulse('copilot_action', actionTaken.label, { fromCopilot: true });
    return { ok: true, actionTaken };
  }

  if (type === 'start_rest') {
    if (!QUOTA2 || typeof QUOTA2.startPause !== 'function') return { ok: false, error: '时间钱包未就绪' };
    const minutes = Math.max(1, Math.min(60, Math.round(Number(args.minutes) || 10)));
    const reason = String(args.reason || '副脑安排休息').trim().slice(0, 60);
    QUOTA2.startPause({ durationMin: minutes, scope: 'consume', reason: `copilot_rest:${reason}` });
    quotaAudit('copilot_rest', 0, `副脑开启休息 ${minutes} 分钟：${reason}`, { minutes, reason });
    publishQuota();
    const actionTaken = { type: 'start_rest', label: `已开启 ${minutes} 分钟休息暂停（暂停期间不扣娱乐额度）` };
    emitSystemPulse('copilot_action', actionTaken.label, { fromCopilot: true });
    return { ok: true, actionTaken };
  }

  if (type === 'pause_autopilot') {
    if (typeof GROWTH.updateProfile !== 'function') return { ok: false, error: '无法调整托管状态' };
    GROWTH.updateProfile({ pauseAutopilotMin: 30 });
    const actionTaken = { type: 'pause_autopilot', label: '已暂停自动托管 30 分钟（到期自动恢复，不影响当前专注）' };
    emitSystemPulse('copilot_action', actionTaken.label, { fromCopilot: true });
    return { ok: true, actionTaken };
  }

  if (type === 'set_autopilot') {
    if (typeof GROWTH.updateProfile !== 'function' || typeof args.enabled !== 'boolean') {
      return { ok: false, error: '托管开关参数无效' };
    }
    const profile = GROWTH.getProfile();
    GROWTH.updateProfile({ rules: { ...(profile.rules || {}), autopilot: args.enabled } });
    const actionTaken = {
      type: 'set_autopilot',
      label: args.enabled ? '已恢复自动托管模式' : '已切换为手动模式（自动托管已关闭）',
    };
    emitSystemPulse('copilot_action', actionTaken.label, { fromCopilot: true });
    return { ok: true, actionTaken };
  }

  if (type === 'redeem_reward') {
    const itemId = String(args.itemId || '').trim();
    if (!itemId || typeof GROWTH.redeemShopItem !== 'function') return { ok: false, error: '奖励项目不存在或无法兑换' };
    const r = GROWTH.redeemShopItem(itemId);
    if (!r || !r.ok) return { ok: false, error: (r && r.error) || '兑换奖励失败' };
    if (r.grantMinutes > 0 && QUOTA2 && typeof QUOTA2.addEarned === 'function') {
      QUOTA2.addEarned(r.grantMinutes, { eventId: `shop:${r.entry.id}`, source: 'shop_redeem' });
      quotaAudit('shop_redeem', r.grantMinutes, `副脑兑换奖励：${r.item.title}`, { itemId: r.item.id });
    }
    publishQuota();
    const actionTaken = {
      type: 'redeem_reward',
      label: `已兑换「${r.item.title}」${r.grantMinutes > 0 ? `（+${r.grantMinutes} 分自由时间）` : ''}，剩余 ${r.coins} 成长币`,
    };
    emitSystemPulse('copilot_action', actionTaken.label, { fromCopilot: true });
    return { ok: true, actionTaken };
  }

  if (type === 'save_note') {
    const title = String(args.title || '').trim().slice(0, 60);
    const note = String(args.note || '').trim().slice(0, 4000);
    if (title.length < 2 || note.length < 2) return { ok: false, error: '笔记标题或正文过短' };
    if (sensitive(title + '\n' + note)) {
      return { ok: false, blocked: true, error: '包含密码、密钥或敏感隐私字段的内容不会自动写入知识库。' };
    }
    const tags = Array.isArray(args.tags) ? args.tags.map((t) => String(t || '').trim()).filter(Boolean).slice(0, 6) : ['副脑沉淀'];
    let written = null;
    if (OBSIDIAN && typeof OBSIDIAN.writeVaultNote === 'function') {
      written = OBSIDIAN.writeVaultNote({ folder: '副脑沉淀', title, markdown: `# ${title}\n\n${note}`, tags });
    }
    if (typeof GROWTH.upsertExternalArtifact !== 'function') return { ok: false, error: '当前知识库引擎不支持写入笔记' };
    const up = GROWTH.upsertExternalArtifact({
      obsidianRelPath: written && written.ok ? written.relPath : '',
      title,
      note,
      tags,
      source: 'copilot',
    });
    if (!up || !up.ok) return { ok: false, error: (up && up.error) || '写入知识库失败' };
    if (OBSIDIAN && typeof OBSIDIAN.syncNow === 'function') {
      OBSIDIAN.syncNow({ reason: 'copilot_note' }).catch((err) => log('OBSIDIAN', '', err.message || String(err)));
    }
    const actionTaken = {
      type: 'save_note',
      label: `已沉淀笔记到知识库：「${title}」`,
      uiEffect: { type: 'search_kb', query: title },
    };
    emitSystemPulse('copilot_action', actionTaken.label, { fromCopilot: true });
    return { ok: true, actionTaken };
  }

  if (type === 'search_kb') {
    const query = String(args.query || '').trim().slice(0, 80);
    const actionTaken = {
      type: 'search_kb',
      label: query ? `已打开知识库并检索「${query}」` : '已打开知识库',
      uiEffect: { type: 'search_kb', query },
    };
    return { ok: true, actionTaken };
  }

  if (type === 'start_feynman') {
    const topic = String(args.topic || '').trim().slice(0, 60);
    const actionTaken = {
      type: 'start_feynman',
      label: topic ? `正在为你发起「${topic}」费曼抽考` : '正在为你发起费曼抽考',
      uiEffect: { type: 'feynman_quiz', topic },
    };
    return { ok: true, actionTaken };
  }

  if (type === 'sync_obsidian') {
    if (OBSIDIAN && typeof OBSIDIAN.syncNow === 'function') {
      OBSIDIAN.syncNow({ reason: 'copilot_sync' }).catch((err) => log('OBSIDIAN', '', err.message || String(err)));
    }
    const actionTaken = {
      type: 'sync_obsidian',
      label: '已触发 Obsidian 知识库双向同步',
      uiEffect: { type: 'sync_devices', target: 'obsidian' },
    };
    emitSystemPulse('copilot_action', actionTaken.label, { fromCopilot: true });
    return { ok: true, actionTaken };
  }

  if (type === 'breathing_reset') {
    const actionTaken = {
      type: 'breathing_reset',
      label: '已为你打开 60 秒生理叹息神经重置舱',
      uiEffect: { type: 'open_breathing' },
    };
    return { ok: true, actionTaken };
  }

  if (type === 'inscribe_chronicle') {
    if (typeof GROWTH.inscribeDailyChronicle !== 'function') return { ok: false, error: '编年史功能未就绪' };
    const detail = String(args.detail || '').trim()
      || `由随身副脑铭刻：今日已推进主线「${((dash?.quests?.main || [])[0]?.title) || '成长计划'}」，近 7 日活跃 ${dash?.insights?.activeDays7 || 0} 天。`;
    const r = GROWTH.inscribeDailyChronicle({ title: String(args.title || '').trim(), detail: detail.slice(0, 600) });
    if (!r || !r.ok) return { ok: false, error: (r && r.error) || '铭刻编年史失败' };
    const actionTaken = {
      type: 'inscribe_chronicle',
      label: `已铭刻今日编年史：「${r.entry?.title || '宿主修行纪要'}」`,
      uiEffect: { type: 'navigate', view: 'growth', section: 'history' },
    };
    emitSystemPulse('copilot_action', actionTaken.label, { fromCopilot: true });
    return { ok: true, actionTaken };
  }

  if (type === 'decompose_goal') {
    const goal = String(args.goal || '').trim().slice(0, 120);
    if (goal.length < 2) return { ok: false, error: '请告诉我你想拆解的目标' };
    const actionTaken = {
      type: 'decompose_goal',
      label: `已打开目标拆解器并开始拆解「${goal}」`,
      uiEffect: { type: 'decompose_goal', goal },
    };
    return { ok: true, actionTaken };
  }

  if (type === 'run_evolution') {
    if (typeof GROWTH.evolveSystem !== 'function') return { ok: false, error: '进化引擎未就绪' };
    const v = dash?.vitalState || (WATCH?.status?.() || {}).hostVitalState;
    const evo = GROWTH.evolveSystem({ force: true, vitalState: v, attentionCoherence: getAttentionCoherence() });
    const label = evo && evo.evolved
      ? `系统已完成进化评估（Gen ${evo.generation}）：${evo.entry?.summary || '参数已优化'}`
      : '已完成进化基因评估，当前策略参数保持最优';
    const actionTaken = {
      type: 'run_evolution',
      label,
      uiEffect: { type: 'navigate', view: 'growth', section: 'lab' },
    };
    emitSystemPulse('copilot_action', actionTaken.label, { fromCopilot: true });
    return { ok: true, actionTaken };
  }

  if (type === 'navigate_view') {
    const view = VALID_NAV_VIEWS.has(args.view) ? args.view : 'home';
    const section = VALID_GROWTH_SECTIONS.has(args.section) ? args.section : undefined;
    const viewNames = { home: '今日工作台', tasks: '任务清单', growth: '成长中心', kb: '知识库' };
    const actionTaken = {
      type: 'navigate_view',
      label: `已切换到${viewNames[view]}`,
      uiEffect: { type: 'navigate', view, ...(section ? { section } : {}) },
    };
    return { ok: true, actionTaken };
  }

  if (type === 'set_theme') {
    const mode = ['dark', 'light', 'toggle'].includes(args.mode) ? args.mode : 'toggle';
    const modeNames = { dark: '深空极光深色主题', light: '晨曦极光浅色主题', toggle: '护眼主题' };
    const actionTaken = {
      type: 'set_theme',
      label: `已切换至${modeNames[mode]}`,
      uiEffect: { type: 'set_theme', mode },
    };
    return { ok: true, actionTaken };
  }

  if (type === 'open_panel') {
    const panel = VALID_PANELS.has(args.panel) ? args.panel : 'devices';
    const panelNames = {
      devices: '多端设备管理', vision: '视觉感知控制面板', wallet: '时间钱包',
      autopilot: '托管控制面板', ai: '本地 AI 控制面板', cloud: '云端 AI 设置',
      agents: '本机 Agent 设置', profile: '个人成长设置', proactive: '主动智能与记忆中枢',
      health: '功能运行健康面板', weekly: '系统战略周报', hub: '进化中枢工具箱', knowledge_map: '知识星图',
    };
    const actionTaken = {
      type: 'open_panel',
      label: `已打开${panelNames[panel]}`,
      uiEffect: { type: 'open_panel', panel },
    };
    return { ok: true, actionTaken };
  }

  if (type === 'sync_devices') {
    const target = VALID_SYNC_TARGETS.has(args.target) ? args.target : 'all';
    const targetNames = { all: '全部设备与笔记库', watch: '智能手表', mobile: '手机端', obsidian: 'Obsidian 知识库' };
    const actionTaken = {
      type: 'sync_devices',
      label: `已触发同步：${targetNames[target]}`,
      uiEffect: { type: 'sync_devices', target },
    };
    return { ok: true, actionTaken };
  }

  if (type === 'capture_vision') {
    const question = String(args.question || '').trim().slice(0, 120);
    const actionTaken = {
      type: 'capture_vision',
      label: '正在请求读取当前摄像头单帧画面进行本地视觉分析',
      uiEffect: { type: 'capture_vision', question },
    };
    return { ok: true, actionTaken };
  }

  return { ok: false, error: `不支持的操作类型：${type}` };
}
