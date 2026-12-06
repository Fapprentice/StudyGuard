// 系统智能层：决定「现在该不该开口、开口说什么」
//
// 一条铁律：这一层只产出文字，不产生任何动作。
// 它不能加额度、不能改规则、不能替用户打卡 —— 那些能力留在 guard.mjs 里。
// 即使模型胡言乱语，最坏结果是说错一句话，数据永远是安全的。

import { chatText } from './pagebrain.mjs';

const WD = ['日', '一', '二', '三', '四', '五', '六'];

// ---------- 人格 ----------
// 三种语气共用同一套事实与规则，区别只在「怎么说」。示例必须给，
// 小模型只靠定义式提示词会写成客服腔。
export const PERSONAS = {
  cold: {
    key: 'cold',
    name: '冷静',
    desc: '只讲事实和后果，不劝不哄',
    style: `你说话像一条系统提示：短、准、只陈述眼前这件事和它的直接后果。
陈述句结尾，不用感叹号。不评价人，不给建议，不劝。
好例子：「额度剩 8 分钟。用完会关掉浏览器。」`,
    examples: [
      { ctx: '学习 42 分｜任务 2/4｜额度剩 47 分', out: { speak: true, title: '学习记录已更新', body: '今天已有 42 分钟学习记录。还有 2 条任务没动。', tone: 'good' } },
      { ctx: '学习 12 分｜连击 6 天｜21:40｜距上次学习 160 分钟', out: { speak: true, title: '连击 6 天还没更新', body: '两小时没动过。如果今天还计划学习，留下一段有效记录即可。', tone: 'bad' } },
    ],
  },
  sharp: {
    key: 'sharp',
    name: '锋利',
    desc: '会记账，会点破你正在回避的事',
    style: `你把过去和现在并排放在一起，让差距自己说话。点破对方正在回避的事。
不骂人，不威胁，也不给台阶。短句，冷，偶尔一句反讽。
不用感叹号，不用「加油」。`,
    examples: [
      { ctx: '学习 12 分｜娱乐页 18 分｜连击 6 天｜21:40', out: { speak: true, title: '学习和娱乐各 18 分钟', body: '娱乐页 18 分钟，学习 12 分钟。今天的连击还没有学习记录。', tone: 'bad' } },
      { ctx: '学习 31 分｜任务 0/3', out: { speak: true, title: '学习有记录，任务还没动', body: '今天已有 31 分钟学习记录，3 条任务一条没完成。', tone: 'warn' } },
    ],
  },
  warm: {
    key: 'warm',
    name: '稳定',
    desc: '像了解你的教练，承认进展也指出差距',
    style: `你像一个了解对方情况的教练：先承认已经做到的，再说还差多少，最后给一个具体动作。
不用感叹号，不喊口号，不夸「你真棒」。不编造过去的事。`,
    examples: [
      { ctx: '学习 22 分｜任务 1/3｜20:15', out: { speak: true, title: '学习记录 22 分钟', body: '今天已经留下 22 分钟有效学习。先把当前任务做完。', tone: 'good' } },
      { ctx: '学习 45 分｜任务 2/3｜21:10', out: { speak: true, title: '差最后一条', body: '今天已有 45 分钟学习记录。剩下那条现在做完，明天开局就是干净的。', tone: 'warn' } },
    ],
  },
};

export const PERSONA_KEYS = Object.keys(PERSONAS);

export const DEFAULT_BRAIN = {
  enabled: true,
  persona: 'cold',
  // 留空表示沿用分类模型那套配置（page.t2），想单独用大模型就在这里覆盖
  provider: '',
  protocol: '',
  baseUrl: '',
  model: '',
  apiKey: '',
  timeoutMs: 15000,
  maxTokens: 200,
  temperature: 0.85,
  minGapSec: 300,      // 两次主动开口之间至少隔这么久
  idleHours: 4,        // 超过这么久没开口，允许它主动说一句
  maxPerHour: 6,       // 一小时内最多说几次，防止话痨
};

// ---------- 事实压缩 ----------
// 太长会拖慢推理、也让模型抓不住重点；这里压成十几行纯文本
export function formatContext(v = {}) {
  const L = [];
  L.push(`时间：${v.clock || '--:--'}（周${WD[v.weekday != null ? v.weekday : new Date().getDay()]}）`);

  const sm = Math.max(0, Math.round(Number(v.studyMin) || 0));
  L.push(`今日学习：${sm} 分钟${sm > 0 ? '（已留下记录）' : '（暂无记录）'}`);

  if (Number(v.taskTotal) > 0) {
    L.push(`今日任务：${Math.round(v.taskDone) || 0} / ${Math.round(v.taskTotal)} 条`);
  } else {
    L.push('今日任务：还没派发');
  }

  L.push(`额度：已用 ${Math.round(Number(v.usedMin) || 0)} 分 / 共 ${Math.round(Number(v.totalMin) || 0)} 分，剩 ${Math.round(Number(v.remainMin) || 0)} 分`);

  const ent = Math.round(Number(v.entertainMin) || 0);
  if (ent > 0) L.push(`娱乐页面：${ent} 分钟（双倍计费）`);

  if (v.level) L.push(`等级：${v.level}${v.title ? `（${v.title}）` : ''}，经验 ${Math.round(v.exp || 0)} / ${Math.round(v.need || 0)}`);
  if (Number(v.streak) > 0) L.push(`连击：${Math.round(v.streak)} 天`);

  if (Number(v.sinceLearnMin) >= 0) {
    L.push(`距上次学习：${Math.round(v.sinceLearnMin)} 分钟`);
  }
  L.push(`距上次开口：${Number(v.sinceSayMin) < 0 ? '今天还没说过话' : Math.round(v.sinceSayMin) + ' 分钟'}`);

  const recent = (v.recent || []).filter(Boolean).slice(0, 3);
  if (recent.length) L.push(`最近说过：${recent.map((x) => '「' + x + '」').join('、')}`);

  if (v.pending && v.pending.length) L.push(`待处理：${v.pending.join('；')}`);
  return L.join('\n');
}

function buildPrompt(view, personaKey, force, cands = []) {
  const p = PERSONAS[personaKey] || PERSONAS.cold;
  const facts = formatContext(view);

  const list = cands.length
    ? cands.map((c, i) => `${i + 1}. [${c.key}] ${c.fact}`).join('\n')
    : '（无）';

  const task = force
    ? '用户刚点了「说一句」，这一次必须开口。没有候选就从事实里自己挑一件。'
    : `从上面候选里挑一件最该说的。只挑一件，不要罗列。如果都不值得说，输出 {"speak":false}。`;

  const examples = (p.examples || []).map((e) =>
    `资料：${e.ctx}\n输出：${JSON.stringify(e.out)}`
  ).join('\n');

  return `你是用户私人学习系统里的「系统」。你不是助手，不是朋友，不负责安慰人。

【你的说话方式】
${p.style}

【硬性规则】
1. 只能用下面的事实，不许编造数字、时间、事件。
2. 不许把事实列表抄一遍。禁止「学习情况」「今日学习」「剩余任务」这类标签式标题，
   那是仪表盘在报数，不是系统在说话。
3. 说一件事，说它的结果或代价。title 不超过 12 字，body 不超过 40 字，不换行。
4. 不用感叹号，不用「加油」「相信自己」「你可以的」「建议你」。
5. 不复述规则，不解释自己在做什么，不自我介绍。
6. 最近说过的话不要重复。
7. ${task}

【不要这样写】
标题「学习情况」，正文「今日学习 12 分钟，连击 6 天，额度剩 47 分钟」。
也不要只把「今天学习 0 分钟」按顺序念一遍，什么都没说。
系统说话的样本是这样的：「两小时没动过，今天的连击还没更新。」
差别在于：后者说的是**这件事意味着什么**，前者只是复述。

【当前事实】
${facts}

【可能值得说的事】
${list}

【示例】
${examples}

（示例只示范语气，不要照抄里面的句子和数字，用上面的事实重写。）

【输出】
只输出一行 JSON，不要解释，不要代码块：
{"speak":true,"pick":"候选编号或空","title":"...","body":"...","tone":"info"}
tone 只能是 info / warn / bad / good。
不说话时输出：{"speak":false}`;
}

// 模型偶尔会套 markdown 代码块或前后加解释，这里把第一个 JSON 对象抠出来
function pickJson(text) {
  let s = String(text || '').trim();
  s = s.replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
  const i = s.indexOf('{');
  const j = s.lastIndexOf('}');
  if (i >= 0 && j > i) s = s.slice(i, j + 1);
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
}

const TONES = new Set(['info', 'warn', 'bad', 'good']);

// 抄表检测：小模型很容易把事实列表压成「学习情况｜12 分钟，目标 30」，
// 这种输出形式上合格，读起来像仪表盘，等于没说。命中就打回重写一次。
const REPORT_TITLE = /(学习情况|今日学习|剩余任务|任务情况|额度情况|额度状态|当前状态|当前时间|数据统计|今日进度)/;

export function looksLikeReport(title, body) {
  const t = String(title || '');
  const b = String(body || '');
  if (REPORT_TITLE.test(t)) return true;
  if (/[：|｜]/.test(t)) return true;
  if (/^差\s*\d/.test(t)) return true;
  if (/当前时间|今天的目标是|目标是\s*\d+\s*分/.test(b)) return true;
  // 「今天学习 0 分钟，目标 30 分钟」这种按顺序念数字的写法
  if (/今天学习\s*\d+\s*分/.test(b)) return true;
  if (/^学习\s*\d+\s*分钟[，,]?\s*目标/.test(b)) return true;
  return false;
}

// 把模型输出收拾成能直接进消息队列的字段。不合格就返回 null，由上层兜底
export function normalize(obj) {
  if (!obj || typeof obj !== 'object') return null;
  if (obj.speak === false) return null;

  const title = String(obj.title || '').replace(/\s+/g, ' ').trim();
  const body = String(obj.body || '').replace(/\s+/g, ' ').trim();
  if (!title && !body) return null;

  const tone = TONES.has(obj.tone) ? obj.tone : 'info';
  return {
    speak: true,
    pick: obj.pick ? String(obj.pick).slice(0, 24) : '',
    title: (title || '系统').slice(0, 24),
    body: body.slice(0, 80),
    tone,
  };
}

// ---------- 对外 ----------
export function modelCfgOf(pageCfg, b) {
  const base = (pageCfg && pageCfg.t2) || {};
  const t2 = {
    ...base,
    timeoutMs: Math.max(2000, Number(b.timeoutMs) || 15000),
    temperature: Number.isFinite(Number(b.temperature)) ? Number(b.temperature) : 0.85,
  };
  if (b.provider) t2.provider = b.provider;
  if (b.protocol) t2.protocol = b.protocol;
  if (b.baseUrl) t2.baseUrl = b.baseUrl;
  if (b.model) t2.model = b.model;
  if (b.apiKey) t2.apiKey = b.apiKey;
  return { t2 };
}

// 返回 { ok, item, ms, model, err }
// item 为 null 且 ok 为 true 表示「模型选择不说」
// ok 为 false 表示这条路走不通，调用方应该退回硬规则
export async function decide({ view, cands = [], pageCfg, brain = DEFAULT_BRAIN, force = false } = {}) {
  const b = { ...DEFAULT_BRAIN, ...(brain || {}) };
  if (b.enabled === false) return { ok: false, item: null, err: '系统智能已关闭' };

  const personaKey = PERSONAS[b.persona] ? b.persona : 'cold';
  const prompt = buildPrompt(view, personaKey, force, cands);
  const t0 = Date.now();

  try {
    const mc = modelCfgOf(pageCfg, b);
    const r = await chatText(prompt, mc, Math.max(60, Number(b.maxTokens) || 200));
    const raw = String(r.text || '');
    let item = normalize(pickJson(raw));
    let retried = false;

    if (item && looksLikeReport(item.title, item.body)) {
      retried = true;
      const again = await chatText(
        prompt + '\n\n你上一次的回答是把事实表抄了一遍。重写：像系统在对这个人说一件事，不要报数。',
        mc,
        Math.max(60, Number(b.maxTokens) || 200)
      );
      const second = normalize(pickJson(again.text));
      if (second && !looksLikeReport(second.title, second.body)) item = second;
      else if (second) item = second;   // 两次都像报数，留第二次的，别丢内容
      else item = null;
    }

    return {
      ok: true,
      item,
      retried,
      ms: Date.now() - t0,
      model: r.model,
      provider: r.provider,
      raw: raw.replace(/\s+/g, ' ').slice(0, 200),
      persona: personaKey,
    };
  } catch (e) {
    return { ok: false, item: null, ms: Date.now() - t0, err: String((e && e.message) || e) };
  }
}

// 自测：不连模型，只验上下文格式与输出清洗
export function selfTest() {
  const ok = (c, m) => { if (!c) throw new Error('失败：' + m); };
  const ctx = formatContext({
    clock: '21:40', weekday: 2, studyMin: 12,
    taskDone: 1, taskTotal: 3, usedMin: 33, totalMin: 80, remainMin: 47,
    entertainMin: 18, level: 8, title: '匠人', exp: 2410, need: 2680,
    streak: 6, sinceLearnMin: 160, sinceSayMin: 192,
    recent: ['娱乐页面 18 分钟', '今天还没有任何记录'],
  });
  ok(ctx.includes('今日学习：12 分钟（已留下记录）'), '学习记录状态');
  ok(ctx.includes('周2') || ctx.includes('周二'), '星期');
  ok(ctx.includes('连击：6'), '连击');

  ok(normalize({ speak: false }) === null, '沉默');
  ok(normalize({ speak: true, title: 'a', body: 'b', tone: 'bad' }).tone === 'bad', 'tone');
  ok(normalize({ speak: true, title: 'x', body: 'y', tone: '乱写' }).tone === 'info', '非法 tone 回落');
  ok(normalize({ speak: true, title: '', body: '' }) === null, '空内容');
  ok(normalize({ speak: true, title: '标题', body: '正'.repeat(200) }).body.length === 80, '正文截断');

  const j = pickJson('```json\n{"speak":true,"title":"t","body":"b"}\n```');
  ok(j && j.title === 't', '代码块解析');
  const j2 = pickJson('好的，结果如下：{"speak":true,"title":"a","body":"b"} 以上。');
  ok(j2 && j2.title === 'a', '带解释解析');
  ok(pickJson('完全不相关的文本') === null, '无 JSON');
  return ctx;
}

if (process.argv[1] && process.argv[1].endsWith('brain.mjs')) {
  try {
    const ctx = selfTest();
    console.log('自测通过\n--- 上下文样例 ---\n' + ctx);
  } catch (e) {
    console.error(String(e.message || e));
    process.exit(1);
  }
}
