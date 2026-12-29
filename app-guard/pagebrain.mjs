// 页面判定引擎：T0 域名与路径 → T1 关键词加权 → T2 云端模型或接入的 agent
//
// 设计目标：绝大多数页面在 T0/T1 就定案，只有真正模棱两可的才花一次模型推理。
// 输出统一为 { tier, score, layer, reasons }，tier 取 study / neutral / entertain。
//
// 单独测试：
//   node pagebrain.mjs "https://www.bilibili.com/video/BV1xx" "标题"
//   node pagebrain.mjs --case                跑内置用例
//   node pagebrain.mjs --file cases.json     跑外部用例

import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { isIP } from 'node:net';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const DIR = path.dirname(fileURLToPath(import.meta.url));
// 桌面应用里程序目录只读（portable 版还会每次解压到临时目录），手动纠正记录要落到用户目录
const OVERRIDE_PATH = path.join(
  process.env.GUARD_DATA_DIR ? path.resolve(process.env.GUARD_DATA_DIR) : DIR,
  'pageoverride.json'
);

// T2 各家接口预设。protocol 决定拼哪个路径、带什么鉴权头、怎么解析回复
export const PROVIDERS = {
  // 不直连模型，把活儿挂到队列上，等接进来的 agent（Codex / WorkBuddy / Claude…）来取。
  // 好处是不用 API Key；代价是「什么时候判」取决于 agent 什么时候被叫醒
  agent: {
    label: '接入的 agent', protocol: 'agent', local: false, viaAgent: true,
    baseUrl: '', models: ['由 agent 自己的模型决定'],
    note: '不用 API Key。守护把待判页面挂到队列，agent 来取活；它取走之前先用规则顶着',
  },
  strata: {
    label: '本地 STRATA / OpenAI 兼容', protocol: 'openai', local: true,
    baseUrl: 'http://127.0.0.1:8080/v1',
    models: ['local-model'],
    note: '零云端费用、100% 本地隐私推理，与本地多模态/费曼考官共用端点',
  },
  ollama: {
    label: '本地 Ollama', protocol: 'ollama', local: true,
    baseUrl: 'http://127.0.0.1:11434',
    models: ['qwen2.5:1.5b', 'qwen2.5:3b', 'llama3.2:3b', 'qwen3:1.7b'],
    note: '纯本地运行，零 API 费用，适合隐私优先的离线灰区分类',
  },
  lmstudio: {
    label: '本地 LM Studio', protocol: 'openai', local: true,
    baseUrl: 'http://127.0.0.1:1234/v1',
    models: ['local-model'],
    note: '本地 OpenAI 兼容端点，零云端数据上传',
  },
  vllm: {
    label: '本地 vLLM / SGLang', protocol: 'openai', local: true,
    baseUrl: 'http://127.0.0.1:8000/v1',
    models: ['Qwen/Qwen2.5-3B-Instruct'],
    note: '本地高吞吐推理端点，零云端数据上传',
  },
  deepseek: {
    label: 'DeepSeek', protocol: 'openai',
    baseUrl: 'https://api.deepseek.com/v1',
    models: ['deepseek-chat'],
    keyEnv: 'DEEPSEEK_API_KEY',
    note: '便宜、中文强，纯文本分类足够',
  },
  qwen: {
    label: '阿里云百炼（通义千问）', protocol: 'openai',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    models: ['qwen-flash', 'qwen-turbo', 'qwen-plus'],
    keyEnv: 'DASHSCOPE_API_KEY',
    note: 'flash 系列最便宜，适合高频短分类',
  },
  zhipu: {
    label: '智谱 GLM', protocol: 'openai',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    models: ['glm-4-flash', 'glm-4-air'],
    keyEnv: 'ZHIPU_API_KEY',
    note: 'flash 系列有免费额度',
  },
  moonshot: {
    label: '月之暗面 Kimi', protocol: 'openai',
    baseUrl: 'https://api.moonshot.cn/v1',
    models: ['moonshot-v1-8k', 'kimi-k2-0905-preview'],
    keyEnv: 'MOONSHOT_API_KEY',
  },
  ark: {
    label: '火山引擎豆包', protocol: 'openai',
    baseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
    models: [],
    keyEnv: 'ARK_API_KEY',
    note: '模型名要填控制台里的「接入点 ID」（ep-xxxxxxxx），不是产品名',
  },
  siliconflow: {
    label: '硅基流动 SiliconFlow', protocol: 'openai',
    baseUrl: 'https://api.siliconflow.cn/v1',
    models: ['Qwen/Qwen2.5-7B-Instruct', 'THUDM/glm-4-9b-chat'],
    keyEnv: 'SILICONFLOW_API_KEY',
    note: '国内聚合平台，小模型便宜，也可跑本地部署的开源模型',
  },
  openai: {
    label: 'OpenAI', protocol: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    models: ['gpt-4o-mini', 'gpt-4.1-mini'],
    keyEnv: 'OPENAI_API_KEY',
  },
  openrouter: {
    label: 'OpenRouter（聚合）', protocol: 'openai',
    baseUrl: 'https://openrouter.ai/api/v1',
    models: ['openai/gpt-4o-mini', 'google/gemini-3.8-flash', 'anthropic/claude-haiku-4-5'],
    keyEnv: 'OPENROUTER_API_KEY',
    note: '一个 key 调多家；模型名带厂商前缀',
  },
  anthropic: {
    label: 'Anthropic Claude', protocol: 'anthropic',
    baseUrl: 'https://api.anthropic.com',
    models: ['claude-haiku-4-5', 'claude-3-5-haiku-latest'],
    keyEnv: 'ANTHROPIC_API_KEY',
    note: '走 /v1/messages，鉴权用 x-api-key',
  },
  gemini: {
    label: 'Google Gemini', protocol: 'gemini',
    baseUrl: 'https://generativelanguage.googleapis.com',
    models: ['gemini-3.5-flash', 'gemini-3-flash-preview'],
    keyEnv: 'GEMINI_API_KEY',
    note: '走 /v1beta/models/{model}:generateContent',
  },
  vertex: {
    label: 'Google Vertex AI / Agent Platform', protocol: 'gemini',
    baseUrl: 'https://aiplatform.googleapis.com/v1/publishers/google',
    models: ['gemini-3.5-flash', 'gemini-3-flash-preview'],
    keyEnv: 'VERTEX_API_KEY',
    note: '使用 Google Cloud API Key（AQ. 开头），走 Express Mode /publishers/google/models/{model}:generateContent，可直接消耗每月 GCP 赠金',
  },
  custom: {
    label: '自定义（OpenAI 兼容）', protocol: 'openai',
    baseUrl: '',
    models: [],
    keyEnv: 'T2_API_KEY',
    note: '任何 OpenAI 兼容端点：填好 baseUrl 与模型名即可',
  },
};

export const DEFAULT_PAGE_CFG = {
  enabled: true,
  // 浏览器进程名（小写，不含 .exe 也行，内部会补）
  browsers: ['chrome', 'msedge', 'firefox', 'brave', 'vivaldi', 'opera', 'arc', '360chrome', 'qqbrowser', 'sogouexplorer'],
  // 页面判定结论多久后失效：超过这个时间没有新页面上报，就按「无法判断」处理
  staleSec: 150,
  // 命中缓存后允许复用多久
  cacheMin: 45,
  weights: { study: 0, neutral: 0, entertain: 1 },
  t2: {
    enabled: true,
    provider: 'deepseek', // 云端默认；没有 API Key 时回退 T0/T1，不启动本地模型
    protocol: '',         // 留空按 provider 预设，custom 时可强制指定
    baseUrl: '',          // 留空用预设
    model: '',            // 留空用预设第一个
    apiKey: '',           // 可直接填，也可写 ${ENV_NAME} 引用环境变量
    timeoutMs: 6000,
    maxTextChars: 700,
    temperature: 0,
    keepAlive: '30m',     // 仅本地提供商使用
  },
};

export function isLocalEndpointUrl(rawUrl) {
  const text = String(rawUrl || '').trim();
  if (!text) return false;
  try {
    const u = new URL(text);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return true;
    const hostname = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (hostname === 'localhost' || hostname.endsWith('.localhost')) return true;
    const ipVer = isIP(hostname);
    if (ipVer === 4) {
      return /^(10\.|127\.|0\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[0-1])\.)/.test(hostname);
    }
    if (ipVer === 6) {
      return hostname === '::1'
        || hostname === '::'
        || hostname.startsWith('fe80:')
        || hostname.startsWith('fc')
        || hostname.startsWith('fd')
        || hostname.startsWith('::ffff:127.')
        || hostname.startsWith('::ffff:10.')
        || hostname.startsWith('::ffff:192.168.')
        || /^::ffff:172\.(1[6-9]|2\d|3[0-1])\./.test(hostname);
    }
    return false;
  } catch (error) {
    if (!(error instanceof TypeError)) throw error;
    return false;
  }
}

export function isLocalModelConfig(resolvedCfg) {
  if (!resolvedCfg || typeof resolvedCfg !== 'object') return false;
  if (resolvedCfg.provider === 'agent') return true;
  const bases = Array.isArray(resolvedCfg.bases) && resolvedCfg.bases.length
    ? resolvedCfg.bases
    : [resolvedCfg.baseUrl].filter(Boolean);
  if (!bases.length) return false;
  return bases.every((b) => isLocalEndpointUrl(b));
}

// 把配置补全成一次真实请求需要的参数
export function resolveT2(cfg = DEFAULT_PAGE_CFG) {
  const t2 = (cfg && cfg.t2) || {};
  const providerKey = t2.provider || (t2.kind === 'openai' ? 'custom' : 'deepseek');
  const preset = PROVIDERS[providerKey] || PROVIDERS.custom;
  const protocol = t2.protocol || ((!t2.provider && t2.kind === 'openai') ? 'openai' : preset.protocol);
  const baseUrl = String(t2.baseUrl || preset.baseUrl || '').replace(/\/+$/, '');
  const model = String(t2.model || (preset.models && preset.models[0]) || '');
  const apiKey = expandKey(t2.apiKey || '', t2.disableEnvKey ? '' : (preset.keyEnv || ''));

  // 兼容老配置：t2.baseUrls 是同一协议的多个备选端点（本机 11434 常被保留端口占掉）
  let bases = [baseUrl].filter(Boolean);
  if (providerKey === 'ollama' && isLocalEndpointUrl(baseUrl)) {
    // 11434 常落在 Windows 保留端口段里，约定俗成的备选是 12345
    bases = [...new Set([...bases, 'http://127.0.0.1:12345'])];
  }
  if (Array.isArray(t2.baseUrls)) bases = t2.baseUrls.map((b) => String(b).replace(/\/+$/, '')).concat(bases);
  bases = [...new Set(bases.filter(Boolean))];
  const local = providerKey === 'agent' || (bases.length > 0 && bases.every((b) => isLocalEndpointUrl(b)));

  return {
    enabled: t2.enabled !== false,
    provider: providerKey,
    label: preset.label,
    protocol,
    baseUrl,
    bases,
    model,
    apiKey,
    hasKey: !!apiKey,
    timeoutMs: Math.max(1000, Number(t2.timeoutMs) || 6000),
    maxTextChars: Number(t2.maxTextChars) || 700,
    temperature: Number(t2.temperature) || 0,
    keepAlive: t2.keepAlive || '30m',
    proxyUrl: String(t2.proxyUrl || '').trim(),
    local,
  };
}

function expandKey(raw, envName) {
  const s = String(raw || '').trim();
  if (!s) return envName ? String(process.env[envName] || '') : '';
  const m = s.match(/^\$\{(\w+)\}$/);
  if (m) return String(process.env[m[1]] || '');
  return s;
}

// ---------- T0：域名与路径 ----------

const STUDY_HOSTS = [
  'github.com', 'gitee.com', 'gitlab.com', 'bitbucket.org',
  'stackoverflow.com', 'stackexchange.com', 'superuser.com', 'serverfault.com',
  'developer.mozilla.org', 'devdocs.io',
  'developer.arm.com', 'developer.android.com', 'developer.apple.com',
  'learn.microsoft.com', 'docs.microsoft.com', 'docs.docker.com',
  'nodejs.org', 'python.org', 'npmjs.com', 'pypi.org', 'rust-lang.org', 'golang.org',
  'csdn.net', 'cnblogs.com', 'juejin.cn', 'segmentfault.com', 'oschina.net',
  'arxiv.org', 'ieee.org', 'sciencedirect.com', 'springer.com', 'nature.com', 'researchgate.net', 'cnki.net',
  'coursera.org', 'edx.org', 'icourse163.org', 'xuetangx.com', 'xuetangx.com',
  'leetcode.cn', 'leetcode.com', 'luogu.com.cn', 'nowcoder.com',
  'runoob.com', 'w3school.com.cn', 'w3schools.com', 'liaoxuefeng.com',
  'kotlinlang.org', 'typescriptlang.org', 'vuejs.org', 'react.dev', 'tailwindcss.com',
  'stackoverflow.blog', 'wiki.archlinux.org', 'man7.org', 'gnu.org',
];

const FUN_HOSTS = [
  'douyin.com', 'tiktok.com', 'kuaishou.com', 'ixigua.com',
  'weibo.com', 'weibo.cn',
  'xiaohongshu.com', 'douban.com', 'tieba.baidu.com',
  'iqiyi.com', 'v.qq.com', 'youku.com', 'mgtv.com', 'bilibili.tv',
  'huya.com', 'douyu.com', 'twitch.tv', 'cc.163.com',
  '4399.com', '7k7k.com', 'taptap.cn', 'zhihu.com/hot',
  'hupu.com', 'doubanapp.com', 'jianshu.com',
];

// 中性：不是学习，但也不该按娱乐二倍扣。工作类工具站放这里
const NEUTRAL_HOSTS = [
  'google.com', 'bing.com', 'baidu.com', 'sogou.com', 'so.com',
  'chatgpt.com', 'chat.openai.com', 'claude.ai', 'chat.deepseek.com', 'gemini.google.com',
  'notion.so', 'feishu.cn', 'dingtalk.com', 'qq.com', 'mail.qq.com', 'outlook.com',
  'taobao.com', 'jd.com', 'tmall.com', 'pinduoduo.com', '12306.cn',
  'map.baidu.com', 'amap.com',
];

// 路径规则优先于域名规则。命中即定案，不再往下走
const PATH_RULES = [
  { host: 'bilibili.com', re: /\/cheese\//, tier: 'study', why: 'B站课堂' },
  { host: 'bilibili.com', re: /\/read\//, tier: 'neutral', why: 'B站专栏' },
  { host: 'bilibili.com', re: /\/bangumi\//, tier: 'entertain', why: '番剧区' },
  { host: 'bilibili.com', re: /\/video\/BV|\/video\/av/, tier: 'gray', why: 'B站单视频页' },
  { host: 'bilibili.com', re: /^\/$|\/popular|\/v\/popular|\/channel\/|\/anime/, tier: 'entertain', why: '首页推荐流' },
  { host: 'bilibili.com', re: /\/search\?/, tier: 'gray', why: '站内搜索' },
  { host: 'youtube.com', re: /\/shorts\//, tier: 'entertain', why: 'Shorts' },
  { host: 'youtube.com', re: /\/watch|\/playlist/, tier: 'gray', why: 'YouTube 播放页' },
  { host: 'youtube.com', re: /^\/$|\/feed\/|\/results/, tier: 'entertain', why: '首页推荐流' },
  { host: 'zhihu.com', re: /\/question\/|\/p\/|\/zvideo\//, tier: 'gray', why: '知乎内容页' },
  { host: 'zhihu.com', re: /\/hot|\/billboard|\/explore/, tier: 'entertain', why: '知乎热榜' },
  { host: 'x.com', re: /./, tier: 'gray', why: 'X 时间线' },
  { host: 'twitter.com', re: /./, tier: 'gray', why: 'X 时间线' },
  { host: 'reddit.com', re: /\/r\/|\/comments\//, tier: 'gray', why: 'Reddit 帖子' },
  { host: 'github.com', re: /\/explore|\/trending/, tier: 'neutral', why: 'GitHub 探索' },
  { host: 'steamcommunity.com', re: /./, tier: 'entertain', why: 'Steam 社区' },
  { host: 'store.steampowered.com', re: /./, tier: 'entertain', why: 'Steam 商店' },
  { host: 'segmentfault.com', re: /./, tier: 'study', why: '开发者社区' },
];

function hostOf(url) {
  try { return new URL(url).hostname.replace(/^www\./, '').toLowerCase(); } catch { return ''; }
}

function pathOf(url) {
  try { const u = new URL(url); return u.pathname + (u.search || ''); } catch { return ''; }
}

function matchHost(list, host) {
  return list.find((h) => host === h || host.endsWith('.' + h)) || null;
}

// ---------- T1：关键词加权 ----------

// [正则, 权重]。权重就是「这个词有多确定」。3 = 几乎可以单独定案
const STUDY_WORDS = [
  [/考研|专升本|自考|真题|押题|大纲解析/, 3],
  [/数据手册|规格书|datasheet|参考手册|用户手册|官方文档|接口文档/, 3],
  [/作业指导书|制程|工艺参数|良率|封装|晶圆|光刻|回流焊|recipe/i, 3],
  [/寄存器|时钟树|中断向量|外设配置|固件|汇编|指令集/, 3],
  [/stm32|esp32|arduino|fpga|verilog|单片机|嵌入式/i, 3],
  [/cpk|cmk|spc|msa|fmea|ppap|8d报告|品质管理|良率分析/i, 3],
  [/课件|讲义|习题|答案|考点|复习|笔记整理/, 2],
  [/教程|入门|详解|讲解|原理|剖析|实战|指南/, 2],
  [/第\s*\d+\s*[讲章课节]|chapter\s*\d+|lesson\s*\d+|lecture\s*\d+/i, 2],
  [/tutorial|guide|reference|manual|documentation|course|lecture|thesis|paper|exam/i, 2],
  [/源码|代码实现|算法|复杂度|推导|公式|证明/, 2],
  [/编译|调试|报错|解决|配置|安装|部署|迁移|优化/, 1],
  [/error|exception|stack ?trace|how ?to|why |fix |debug/i, 1],
  [/原理图|电路图|时序图|流程图|拓扑/, 1],
];

const FUN_WORDS = [
  [/综艺|真人秀|脱口秀|选秀|恋综|花絮|名场面/, 3],
  [/鬼畜|沙雕|搞笑|爆笑|吃播|整活|街访|恶搞/, 3],
  [/番剧|新番|追剧|剧集|电影解说|影视解说|短剧/, 3],
  [/八卦|塌房|恋情|绯闻|撕番|明星|网红|吃瓜/, 3],
  [/游戏实况|游戏热门视频|游戏视频|实况解说|主播高光|电竞|实机|抽卡|开箱|上分|通关|攻略组|速通|三角洲行动|暗区突围|和平精英|王者荣耀|英雄联盟/, 3],
  [/娱乐|影视|电视剧|动漫|动画片|主播|直播间|解说|集锦|高光/, 2],
  [/排行|神曲|热舞|翻唱|变装|颜值|美女|帅哥/, 2],
  [/vlog|reaction|meme|challenge|gameplay|funny|prank/i, 2],
  [/热门|推荐|首页|猜你喜欢|为你推荐|上热门|热搜|榜单/, 1],
  [/爽文|小说|漫画|梗图|表情包/, 2],
];

function scoreText(text) {
  const reasons = [];
  let score = 0;
  const t = String(text || '');
  if (!t) return { score, reasons };
  for (const [re, w] of STUDY_WORDS) {
    const m = t.match(re);
    if (m) { score += w; reasons.push('学:' + m[0].slice(0, 12) + '+' + w); }
  }
  for (const [re, w] of FUN_WORDS) {
    const m = t.match(re);
    if (m) { score -= w; reasons.push('娱:' + m[0].slice(0, 12) + '-' + w); }
  }
  return { score: Math.max(-9, Math.min(9, score)), reasons };
}

// ---------- 用户纠正覆盖 ----------

function readOverrides() {
  if (!existsSync(OVERRIDE_PATH)) return { hosts: {}, urls: {} };
  try {
    const o = JSON.parse(readFileSync(OVERRIDE_PATH, 'utf8'));
    return { hosts: o.hosts || {}, urls: o.urls || {} };
  } catch { return { hosts: {}, urls: {} }; }
}

export function setOverride({ url, host, tier }) {
  const o = readOverrides();
  let bucket;
  let key;
  if (url) { bucket = o.urls; key = normalizeUrl(url); }
  else if (host) { bucket = o.hosts; key = String(host).toLowerCase(); }
  else return { ok: false, msg: '需要 url 或 host' };

  if (tier) {
    if (!['study', 'neutral', 'entertain'].includes(tier)) return { ok: false, msg: '无效的类型' };
    bucket[key] = tier;
  } else {
    delete bucket[key];
  }
  writeFileSync(OVERRIDE_PATH, JSON.stringify(o, null, 2));
  cache.clear();
  return { ok: true, msg: tier ? '已记住：' + key + ' 按 ' + tier + ' 算' : '已取消：' + key };
}

// ---------- 缓存 ----------

const cache = new Map();
const CACHE_MAX = 800;

function normalizeUrl(url) {
  try {
    const u = new URL(url);
    u.hash = '';
    for (const k of [...u.searchParams.keys()]) {
      if (/^(utm_|spm|from|share_|vd_source|pvid|t|si|feature)/i.test(k)) u.searchParams.delete(k);
    }
    return u.toString();
  } catch { return String(url || ''); }
}

function cacheGet(key, cfg) {
  const hit = cache.get(key);
  if (!hit) return null;
  const ttl = (Number(cfg.cacheMin) || 45) * 60000;
  if (Date.now() - hit.at > ttl) { cache.delete(key); return null; }
  return hit.val;
}

function cacheSet(key, val) {
  if (cache.size >= CACHE_MAX) {
    const first = cache.keys().next().value;
    cache.delete(first);
  }
  cache.set(key, { at: Date.now(), val });
}

// ---------- T2：本地小模型 ----------

// 少样本提示：1.5B 这种小模型光给定义会一律答 neutral，给三个例子才稳
const T2_HEAD = [
  '你是网页分类器。判断网页属于 study（学习/技术文档/课程/查资料）、entertain（短视频/综艺影视/游戏/直播/娱乐社区）、neutral（购物/邮箱/工具/新闻）。只输出 JSON。',
  '',
  '标题：Cortex-M3 技术参考手册 PDF 下载',
  '-> {"tier":"study"}',
  '标题：今天中午吃什么 第一集_哔哩哔哩',
  '-> {"tier":"entertain"}',
  '标题：淘宝网 - 淘！我喜欢',
  '-> {"tier":"neutral"}',
  '',
].join('\n');

function buildPrompt(input, cfg) {
  const text = String(input.text || '').replace(/\s+/g, ' ').slice(0, Number(cfg.t2.maxTextChars) || 700);
  const lines = ['标题：' + (input.title || input.ogTitle || '(无)')];
  if (input.tags && input.tags.length) lines.push('标签：' + input.tags.slice(0, 12).join('、'));
  if (input.desc) lines.push('摘要：' + String(input.desc).slice(0, 160));
  if (input.h1) lines.push('小标题：' + String(input.h1).slice(0, 80));
  if (text) lines.push('正文：' + text);
  lines.push('网址：' + String(input.url || '').slice(0, 160));
  lines.push('->');
  return T2_HEAD + lines.join('\n');
}

// 记住上次调通的端点，下次优先试它
let t2Cache = { sig: '', base: '' };

function sigOf(r) {
  return [r.protocol, r.model, r.apiKey ? 'k' : '', r.baseUrl].join('|');
}

function postJsonViaHttpProxy(targetUrl, headers, payloadStr, timeoutMs, proxyUrl) {
  return new Promise((resolve, reject) => {
    let target;
    let proxy;
    try {
      target = new URL(targetUrl);
      proxy = new URL(proxyUrl);
    } catch {
      reject(new Error(`无效的代理或目标地址: ${proxyUrl}`));
      return;
    }
    let settled = false;
    const done = (err, val) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err) reject(err);
      else resolve(val);
    };
    const timer = setTimeout(() => {
      done(new Error('超时 ' + Math.round(timeoutMs / 1000) + ' 秒'));
      connectReq.destroy();
    }, timeoutMs);

    const targetPort = Number(target.port) || (target.protocol === 'https:' ? 443 : 80);
    const proxyPort = Number(proxy.port) || 8080;
    const connectHeaders = { Host: `${target.hostname}:${targetPort}` };
    if (proxy.username || proxy.password) {
      connectHeaders['Proxy-Authorization'] = 'Basic ' + Buffer.from(`${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password)}`).toString('base64');
    }

    const connectReq = http.request({
      host: proxy.hostname,
      port: proxyPort,
      method: 'CONNECT',
      path: `${target.hostname}:${targetPort}`,
      headers: connectHeaders,
    });
    connectReq.on('error', (err) => done(err));
    connectReq.on('connect', (connectRes, socket) => {
      if (connectRes.statusCode !== 200) {
        socket.destroy();
        done(new Error(`代理 CONNECT 失败：HTTP ${connectRes.statusCode}`));
        return;
      }
      const reqHeaders = {
        ...headers,
        'Content-Length': Buffer.byteLength(payloadStr),
      };
      const req = https.request({
        socket,
        servername: target.hostname,
        host: target.hostname,
        port: targetPort,
        path: `${target.pathname}${target.search}`,
        method: 'POST',
        headers: reqHeaders,
      }, (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          done(null, {
            ok: res.statusCode >= 200 && res.statusCode < 300,
            status: res.statusCode || 0,
            contentType: String(res.headers['content-type'] || ''),
            text,
          });
        });
      });
      req.on('error', (err) => done(err));
      req.write(payloadStr);
      req.end();
    });
    connectReq.end();
  });
}

export async function postJson(url, headers, body, timeoutMs, proxyUrl = '', redirect = 'follow') {
  const effectiveProxy = !isLocalEndpointUrl(url)
    ? String(proxyUrl || process.env.HTTPS_PROXY || process.env.https_proxy || process.env.HTTP_PROXY || process.env.http_proxy || '').trim()
    : '';
  const payloadStr = JSON.stringify(body);

  let ok;
  let status;
  let contentType;
  let text;
  if (effectiveProxy && /^https:\/\//i.test(url)) {
    const out = await postJsonViaHttpProxy(url, headers, payloadStr, timeoutMs, effectiveProxy);
    ({ ok, status, contentType, text } = out);
  } else {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), timeoutMs);
    try {
      const res = await fetch(url, { method: 'POST', headers, body: payloadStr, signal: ac.signal, redirect });
      text = await res.text();
      ok = res.ok;
      status = res.status;
      contentType = res.headers.get('content-type') || '';
    } catch (e) {
      if (e.name === 'AbortError') throw new Error('超时 ' + Math.round(timeoutMs / 1000) + ' 秒');
      throw e;
    } finally {
      clearTimeout(timer);
    }
  }

  const htmlPage = /<!doctype\s+html|<html\b/i.test(text) || /\btext\/html\b/i.test(contentType);
  let json = null;
  try { json = JSON.parse(text); } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
  }
  if (!ok) {
    const raw = json && (json.error?.message || json.message || json.error?.type || json.error);
    const msg = htmlPage ? '上游服务返回 HTML 错误页' : typeof raw === 'string' ? raw : raw ? JSON.stringify(raw) : text;
    throw new Error('HTTP ' + status + '：' + String(msg || '').replace(/\s+/g, ' ').slice(0, 180));
  }
  if (!json) throw new Error(htmlPage ? '模型服务返回 HTML 页面，不是 JSON' : '返回的不是 JSON：' + text.replace(/\s+/g, ' ').slice(0, 120));
  return json;
}

function trimVer(base) {
  return String(base || '').replace(/\/+$/, '').replace(/\/(v1|v1beta|v3|v4)$/, '');
}

// 各家请求长什么样：路径、鉴权头、body 结构都不一样
export function buildRequest(r, base, prompt, maxTokens, jsonSchema = null, options = null) {
  const headers = { 'Content-Type': 'application/json' };
  const mt = maxTokens || 24;
  const disableReasoning = Boolean(options && options.disableReasoning === true);

  if (r.protocol === 'anthropic') {
    headers['x-api-key'] = r.apiKey;
    headers['anthropic-version'] = '2023-06-01';
    return {
      url: trimVer(base) + '/v1/messages',
      headers,
      body: {
        model: r.model,
        max_tokens: Math.max(16, mt),
        temperature: r.temperature,
        messages: [{ role: 'user', content: prompt }],
      },
    };
  }

  if (r.protocol === 'gemini') {
    headers['x-goog-api-key'] = r.apiKey;
    const isThinkingGemini = /gemini-(2\.5|3|4)/i.test(String(r.model || ''));
    const generationConfig = {
      temperature: r.temperature,
      maxOutputTokens: isThinkingGemini ? Math.max(mt, 1024) : mt,
    };
    if (jsonSchema && jsonSchema.schema) {
      generationConfig.responseMimeType = 'application/json';
      generationConfig.responseSchema = jsonSchema.schema;
    }
    const cleanBase = String(base || '').replace(/\/+$/, '');
    const isVertexExpress = /publishers\/google$/i.test(cleanBase) || /aiplatform\.googleapis\.com/i.test(cleanBase);
    const url = isVertexExpress
      ? (/publishers\/google$/i.test(cleanBase) ? cleanBase : `${cleanBase}/v1/publishers/google`) + '/models/' + encodeURIComponent(r.model) + ':generateContent'
      : trimVer(cleanBase) + '/v1beta/models/' + encodeURIComponent(r.model) + ':generateContent';
    return {
      url,
      headers,
      body: {
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
        generationConfig,
      },
    };
  }

  if (r.protocol === 'ollama') {
    const body = {
      model: r.model,
      messages: [{ role: 'user', content: prompt }],
      stream: false,
      keep_alive: r.keepAlive,
      options: { temperature: r.temperature, num_predict: mt },
    };
    if (jsonSchema && jsonSchema.schema) body.format = jsonSchema.schema;
    return {
      url: String(base).replace(/\/+$/, '') + '/api/chat',
      headers,
      body,
    };
  }

  // 默认走 OpenAI 兼容：DeepSeek、通义、GLM、Kimi、豆包、硅基流动、OpenRouter、LM Studio、vLLM、STRATA
  if (r.apiKey) headers['Authorization'] = 'Bearer ' + r.apiKey;
  const body = { model: r.model, messages: [{ role: 'user', content: prompt }], temperature: r.temperature, max_tokens: mt, stream: false };
  if (disableReasoning) body.reasoning_effort = 'none';
  if (jsonSchema && jsonSchema.schema) {
    body.response_format = {
      type: 'json_schema',
      json_schema: {
        name: String(jsonSchema.name || 'studyguard_response'),
        strict: true,
        schema: jsonSchema.schema,
      },
    };
  }
  return {
    url: String(base).replace(/\/+$/, '') + '/chat/completions',
    headers,
    body,
  };
}

export function stripThinkingTags(text) {
  const s = String(text == null ? '' : text);
  if (!/<think\b/i.test(s)) return s;
  return s
    .replace(/<think\b[^>]*>[\s\S]*?<\/think>/gi, '')
    .replace(/<think\b[^>]*>[\s\S]*$/gi, '')
    .trim();
}

// 本地单槽模型（如 Basalt/llama.cpp slots=1）并发仲裁队列：
// - 同一时刻仅允许 1 个本机推理请求在槽内运行，避免多请求堆积超时
// - interactive（对话/前沿刷新/费曼核验/测试连接）优先插队到 background（页面分类/自动托管/系统播报）之前
// - 当已有交互任务排队或后台队列已满时，新的 background 任务立即快速失败（LOCAL_LLM_BUSY），不阻塞前景交互
export function createLocalLlmGate({ maxBackgroundQueued = 2 } = {}) {
  if (!Number.isInteger(maxBackgroundQueued) || maxBackgroundQueued < 0) {
    throw new TypeError('maxBackgroundQueued must be a non-negative integer');
  }
  let active = false;
  let activePriority = null;
  const interactiveQueue = [];
  const backgroundQueue = [];

  function pump() {
    if (active) return;
    const next = interactiveQueue.shift() || backgroundQueue.shift();
    if (!next) return;
    active = true;
    activePriority = next.priority;
    Promise.resolve()
      .then(() => next.fn())
      .then(next.resolve, next.reject)
      .finally(() => {
        active = false;
        activePriority = null;
        pump();
      });
  }

  function run(fn, { priority = 'interactive' } = {}) {
    if (typeof fn !== 'function') throw new TypeError('fn must be a function');
    if (priority !== 'interactive' && priority !== 'background') {
      throw new TypeError('priority must be "interactive" or "background"');
    }
    if (priority === 'background' && active && (interactiveQueue.length > 0 || backgroundQueue.length >= maxBackgroundQueued)) {
      const err = new Error('LOCAL_LLM_BUSY: 本地单槽模型正忙，已跳过后台排队');
      err.code = 'LOCAL_LLM_BUSY';
      return Promise.reject(err);
    }
    return new Promise((resolve, reject) => {
      const item = { fn, priority, resolve, reject };
      if (priority === 'interactive') interactiveQueue.push(item);
      else backgroundQueue.push(item);
      pump();
    });
  }

  function stats() {
    return {
      active,
      activePriority,
      interactiveQueued: interactiveQueue.length,
      backgroundQueued: backgroundQueue.length,
    };
  }

  return { run, stats };
}

const LOCAL_LLM_GATE = createLocalLlmGate({ maxBackgroundQueued: 2 });

export function runWithLocalLlmGate(fn, opts = {}) {
  return LOCAL_LLM_GATE.run(fn, opts);
}

export function getLocalLlmGateStats() {
  return LOCAL_LLM_GATE.stats();
}

function extractText(protocol, json) {
  if (!json) return '';
  let raw = '';
  if (protocol === 'anthropic') {
    raw = (json.content || []).map((p) => (typeof p.text === 'string' ? p.text : '')).join('');
  } else if (protocol === 'gemini') {
    const cand = (json.candidates || [])[0];
    const parts = (cand && cand.content && cand.content.parts) || [];
    raw = parts.map((p) => p.text || '').join('');
  } else if (protocol === 'ollama') {
    raw = (json.message && json.message.content) || '';
  } else {
    const ch = (json.choices || [])[0] || {};
    raw = (ch.message && ch.message.content) || ch.text || '';
  }
  return stripThinkingTags(raw);
}

// 摄像头仅调用本机主端点，不跟随重定向，不走代理、备用端点或 Agent。
export async function analyzeCameraFrame(r, message, image, isActive) {
  if (!r.enabled || !r.model || !r.local || r.provider === 'agent' || !['ollama', 'openai'].includes(r.protocol)) {
    throw new Error('请启用本机 Ollama 或 OpenAI 兼容视觉模型');
  }
  const req = buildRequest(r, r.baseUrl, message, 520);
  const url = new URL(req.url);
  if (!['http:', 'https:'].includes(url.protocol) || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) {
    throw new Error('摄像头仅支持本机回环端点');
  }
  const user = req.body.messages[0];
  if (r.protocol === 'ollama') user.images = [image.split(',')[1]];
  else user.content = [{ type: 'text', text: message }, { type: 'image_url', image_url: { url: image } }];
  return runWithLocalLlmGate(async () => {
    if (!isActive()) throw new Error('AI 插件已停用');
    const result = await postJson(url.href, req.headers, req.body, 40000, '', 'error');
    const reply = extractText(r.protocol, result);
    if (!reply) throw new Error('本机视觉模型未返回结果');
    return reply;
  }, { priority: 'interactive' });
}

function parseTier(text) {
  const s = String(text || '');
  const m = s.match(/"(study|neutral|entertain)"/i) || s.match(/\b(study|neutral|entertain)\b/i);
  return m ? m[1].toLowerCase() : null;
}

// 通用一问一答：兼容两种调用方式：
//   1. chatText(promptString, pageCfg, maxTokens, { priority })
//   2. chatText(resolvedOrT2Cfg, messagesArray, { maxTokens, temperature, timeoutMs, jsonSchema, priority })
export async function chatText(prompt, cfg = DEFAULT_PAGE_CFG, maxTokens = 220, callOpts = {}) {
  let finalPrompt = prompt;
  let finalCfg = cfg;
  let finalMaxTokens = maxTokens;
  let jsonSchema = null;
  let disableReasoning = Boolean(callOpts && typeof callOpts === 'object' && callOpts.disableReasoning === true);
  let priority = (callOpts && typeof callOpts === 'object' && callOpts.priority) || 'interactive';

  if (prompt && typeof prompt === 'object' && Array.isArray(cfg)) {
    const mcfg = prompt;
    const messages = cfg;
    const opts = (maxTokens && typeof maxTokens === 'object') ? maxTokens : {};
    finalMaxTokens = Math.max(16, Number(opts.maxTokens) || 220);
    if (opts.jsonSchema && typeof opts.jsonSchema === 'object') jsonSchema = opts.jsonSchema;
    if (opts.disableReasoning !== undefined) disableReasoning = opts.disableReasoning === true;
    if (opts.priority) priority = opts.priority;
    finalPrompt = messages
      .filter((m) => m && typeof m.content === 'string')
      .map((m) => (m.role === 'system' ? `[System]\n${m.content}` : m.content))
      .join('\n\n');
    finalCfg = mcfg.t2
      ? { ...mcfg, t2: { ...mcfg.t2, temperature: opts.temperature ?? mcfg.t2.temperature, timeoutMs: opts.timeoutMs ?? mcfg.t2.timeoutMs } }
      : { t2: { ...mcfg, enabled: mcfg.enabled !== false, temperature: opts.temperature ?? mcfg.temperature ?? 0, timeoutMs: opts.timeoutMs ?? mcfg.timeoutMs } };
  }

  if (priority !== 'interactive' && priority !== 'background') {
    throw new TypeError('chatText priority must be "interactive" or "background"');
  }

  const r = resolveT2(finalCfg);
  const bad = readyCheck(r);
  if (bad) throw new Error(bad);

  // 说话走 agent：桥返回文本就用，返回 null 就当这轮模型选择沉默
  // （消息会变成队列里的一条，等 agent 来写，而不是硬编一句机器话）
  if (r.provider === 'agent') {
    const out = await AGENT_BRIDGE({ kind: 'text', prompt: finalPrompt, maxTokens: finalMaxTokens });
    if (out && typeof out.text === 'string' && out.text.trim()) {
      return { text: stripThinkingTags(out.text), base: 'agent', model: 'agent', provider: 'agent', label: '接入的 agent' };
    }
    throw new Error('agent 还没来取这件活');
  }

  const useDisableReasoning = r.protocol === 'openai' && (disableReasoning || Boolean(r.local && jsonSchema));

  const execute = async () => {
    let lastErr = '';
    for (const base of r.bases) {
      try {
        const req = buildRequest(r, base, finalPrompt, finalMaxTokens, jsonSchema, { disableReasoning: useDisableReasoning });
        let json;
        try {
          json = await postJson(req.url, req.headers, req.body, r.timeoutMs, r.proxyUrl);
        } catch (schemaErr) {
          if ((!jsonSchema && !useDisableReasoning) || !/HTTP (400|422)/.test(String(schemaErr && schemaErr.message))) throw schemaErr;
          const fallbackReq = buildRequest(r, base, finalPrompt, finalMaxTokens, null, { disableReasoning: false });
          json = await postJson(fallbackReq.url, fallbackReq.headers, fallbackReq.body, r.timeoutMs, r.proxyUrl);
        }
        return {
          text: extractText(r.protocol, json),
          base,
          model: r.model,
          provider: r.provider,
          label: r.label,
        };
      } catch (e) {
        lastErr = String((e && e.message) || e);
      }
    }
    throw new Error(lastErr || '模型端点都不通');
  };

  return r.local ? runWithLocalLlmGate(execute, { priority }) : execute();
}

async function callOnce(r, base, prompt, maxTokens = 64, priority = 'background') {
  const execute = async () => {
    const req = buildRequest(r, base, prompt, maxTokens, null, { disableReasoning: r.protocol === 'openai' });
    let json;
    try {
      json = await postJson(req.url, req.headers, req.body, r.timeoutMs, r.proxyUrl);
    } catch (err) {
      if (r.protocol !== 'openai' || !/HTTP (400|422)/.test(String(err && err.message))) throw err;
      const fallbackReq = buildRequest(r, base, prompt, maxTokens, null, { disableReasoning: false });
      json = await postJson(fallbackReq.url, fallbackReq.headers, fallbackReq.body, r.timeoutMs, r.proxyUrl);
    }
    const text = extractText(r.protocol, json);
    return { text, tier: parseTier(text) };
  };
  return r.local ? runWithLocalLlmGate(execute, { priority }) : execute();
}

function readyCheck(r) {
  if (r.provider === 'agent') return AGENT_BRIDGE ? '' : 'agent 通道没接上（守护没启动完成？）';
  if (!r.enabled) return '模型判定已关闭（page.t2.enabled=false）';
  if (!r.bases.length) return '没填 baseUrl';
  if (!r.model) return '没填模型名';
  if (!r.local && !r.apiKey) return '这个提供商需要 API Key';
  return '';
}

// 接入的 agent 当模型用：guard 启动时注册一个桥，
// 这里只负责把 prompt 递出去，具体是排队还是立刻答由桥决定
let AGENT_BRIDGE = null;
export function setAgentBridge(fn) {
  AGENT_BRIDGE = typeof fn === 'function' ? fn : null;
}

async function askModel(input, cfg) {
  const r = resolveT2(cfg);
  if (readyCheck(r)) return null;

  // 走 agent：桥自己决定是查缓存还是投递任务。
  // 拿不到结果就返回 null，调用方自然退回 T0/T1 —— 不会因为 agent 慢就判错
  if (r.provider === 'agent') {
    try {
      const out = await AGENT_BRIDGE({ kind: 'classify', input, prompt: buildPrompt(input, cfg) });
      if (out && out.tier) return out.tier;
    } catch (error) {
      console.warn(`[pagebrain] agent classification failed: ${error.message || error}`);
    }
    return null;
  }

  const prompt = buildPrompt(input, cfg);
  const order = t2Cache.base && r.bases.includes(t2Cache.base)
    ? [t2Cache.base, ...r.bases.filter((b) => b !== t2Cache.base)]
    : r.bases;

  for (const base of order) {
    try {
      const { tier } = await callOnce(r, base, prompt);
      if (tier) {
        t2Cache = { sig: sigOf(r), base };
        return tier;
      }
    } catch {
      // 这个端点不通，换下一个
    }
  }
  return null;
}

// 预热：小模型冷启动要十几秒，启动守护时先跑一次，别让第一次判定就超时
export async function warmupT2(cfg = DEFAULT_PAGE_CFG) {
  const r = resolveT2(cfg);
  if (readyCheck(r)) return null;
  for (const base of r.bases) {
    try {
      const req = buildRequest({ ...r, timeoutMs: 60000 }, base, 'ping', 4);
      const ping = () => postJson(req.url, req.headers, req.body, 60000);
      await (r.local ? runWithLocalLlmGate(ping, { priority: 'background' }) : ping());
      t2Cache = { sig: sigOf(r), base };
      return base;
    } catch {
      // 试下一个
    }
  }
  return null;
}

// 面板上「测试连接」用：跑一条真实分类，把结果和错误原文都带回去
export async function testModel(cfg, sample) {
  const r = resolveT2(cfg);
  const t0 = Date.now();
  const bad = readyCheck(r);
  if (bad) return { ok: false, err: bad, provider: r.provider, model: r.model, baseUrl: r.bases[0] || '' };

  if (r.provider === 'agent') {
    return {
      ok: true, provider: 'agent', model: 'agent', baseUrl: '', ms: 0, tier: '—',
      raw: '本机 Agent 桥接已就绪；此测试不检查外部 Agent 是否在线',
    };
  }

  const prompt = buildPrompt(sample || {
    url: 'https://www.bilibili.com/video/BV1GJ411x7h7',
    title: '【全108集】STM32从入门到精通 第01讲 开发环境搭建_哔哩哔哩_bilibili',
    tags: ['科技', '校园学习'],
  }, cfg);

  let lastErr = '';
  for (const base of r.bases) {
    try {
      const { text, tier } = await callOnce(r, base, prompt, undefined, 'interactive');
      t2Cache = { sig: sigOf(r), base };
      return {
        ok: true,
        provider: r.provider,
        label: r.label,
        protocol: r.protocol,
        baseUrl: base,
        model: r.model,
        local: r.local,
        ms: Date.now() - t0,
        tier,
        raw: String(text).replace(/\s+/g, ' ').slice(0, 140),
        sample: 'STM32 教程那条应该判 study',
      };
    } catch (e) {
      lastErr = String((e && e.message) || e);
    }
  }
  return { ok: false, provider: r.provider, model: r.model, baseUrl: r.bases[0], ms: Date.now() - t0, err: lastErr };
}


// ---------- 对外主函数 ----------

export async function classifyPage(input = {}, cfg = DEFAULT_PAGE_CFG) {
  const pageCfg = { ...DEFAULT_PAGE_CFG, ...cfg };
  const t0 = Date.now();
  const url = String(input.url || '');
  const host = hostOf(url);
  const p = pathOf(url);
  const key = normalizeUrl(url);
  const reasons = [];

  // 0. 用户手动纠正优先
  const ov = readOverrides();
  if (ov.urls[key]) return { tier: ov.urls[key], score: 0, layer: 'USER', reasons: ['你手动标记过'], host, ms: 0, cached: false };
  for (const [h, tier] of Object.entries(ov.hosts)) {
    if (host === h || host.endsWith('.' + h)) {
      return { tier, score: 0, layer: 'USER', reasons: ['你手动标记过整个站'], host, ms: 0, cached: false };
    }
  }

  // 1. 缓存
  const hit = cacheGet(key, pageCfg);
  if (hit) return { ...hit, cached: true, ms: 0 };

  const finish = (val) => {
    const out = { ...val, host, ms: Date.now() - t0, cached: false };
    cacheSet(key, out);
    return out;
  };

  // 2. T0 路径规则
  if (host) {
    for (const r of PATH_RULES) {
      if ((host === r.host || host.endsWith('.' + r.host)) && r.re.test(p)) {
        if (r.tier !== 'gray') {
          reasons.push(r.why);
          return finish({ tier: r.tier, score: r.tier === 'study' ? 6 : r.tier === 'entertain' ? -6 : 0, layer: 'T0', reasons });
        }
        reasons.push(r.why + '，需要看内容');
        break;
      }
    }
  }

  // 3. T0 域名
  if (host) {
    if (matchHost(STUDY_HOSTS, host)) {
      reasons.push('学习站点');
      return finish({ tier: 'study', score: 6, layer: 'T0', reasons });
    }
    if (matchHost(FUN_HOSTS, host)) {
      reasons.push('娱乐站点');
      return finish({ tier: 'entertain', score: -6, layer: 'T0', reasons });
    }
    if (matchHost(NEUTRAL_HOSTS, host)) {
      reasons.push('工具或资讯站点');
      return finish({ tier: 'neutral', score: 0, layer: 'T0', reasons });
    }
  }

  // 4. T1 关键词：标题权重 ×1，标签 ×0.5 折算，正文摘要 ×1
  const title = String(input.title || input.ogTitle || '');
  const tags = Array.isArray(input.tags) ? input.tags.join(' ') : '';
  const body = String(input.text || '').slice(0, 1200);
  const st = scoreText(title);
  const sb = scoreText(tags + ' ' + String(input.h1 || ''));
  const sc = scoreText(body);
  let score = st.score * 1 + Math.sign(sb.score) * Math.min(2, Math.abs(sb.score)) + Math.sign(sc.score) * Math.min(2, Math.abs(sc.score));
  score = Math.max(-9, Math.min(9, score));
  reasons.push(...st.reasons.slice(0, 4), ...sb.reasons.slice(0, 2));

  if (score >= 3) return finish({ tier: 'study', score, layer: 'T1', reasons });
  if (score <= -3) return finish({ tier: 'entertain', score, layer: 'T1', reasons });

  // 5. T2 模型兜底
  const tier = await askModel(input, pageCfg);
  if (tier) {
    reasons.push('模型判断');
    return finish({ tier, score, layer: 'T2', reasons });
  }

  // 模型不可用或答不出来：先按中性，但不写缓存，下次网络/模型恢复后还能重新判
  reasons.push('判不出来，按中性处理（未缓存）');
  return { tier: 'neutral', score, layer: 'T1', reasons, host, ms: Date.now() - t0, cached: false, pending: true };
}

// 同步版本：不调模型，只跑 T0/T1。守护进程每轮采样用这个，避免阻塞
export function classifyFast(input = {}, cfg = DEFAULT_PAGE_CFG) {
  const pageCfg = { ...DEFAULT_PAGE_CFG, ...cfg };
  const url = String(input.url || '');
  const host = hostOf(url);
  const p = pathOf(url);
  const key = normalizeUrl(url);
  const reasons = [];

  const ov = readOverrides();
  if (ov.urls[key]) return { tier: ov.urls[key], score: 0, layer: 'USER', reasons: ['手动标记'], host };
  for (const [h, tier] of Object.entries(ov.hosts)) {
    if (host === h || host.endsWith('.' + h)) return { tier, score: 0, layer: 'USER', reasons: ['手动标记'], host };
  }
  const hit = cacheGet(key, pageCfg);
  if (hit) return hit;

  if (host) {
    for (const r of PATH_RULES) {
      if ((host === r.host || host.endsWith('.' + r.host)) && r.re.test(p)) {
        if (r.tier !== 'gray') return { tier: r.tier, score: r.tier === 'study' ? 6 : r.tier === 'entertain' ? -6 : 0, layer: 'T0', reasons: [r.why], host };
        reasons.push(r.why);
        break;
      }
    }
    if (matchHost(STUDY_HOSTS, host)) return { tier: 'study', score: 6, layer: 'T0', reasons: ['学习站点'], host };
    if (matchHost(FUN_HOSTS, host)) return { tier: 'entertain', score: -6, layer: 'T0', reasons: ['娱乐站点'], host };
    if (matchHost(NEUTRAL_HOSTS, host)) return { tier: 'neutral', score: 0, layer: 'T0', reasons: ['工具站'], host };
  }
  const st = scoreText(input.title || '');
  if (st.score >= 3) return { tier: 'study', score: st.score, layer: 'T1', reasons: st.reasons, host };
  if (st.score <= -3) return { tier: 'entertain', score: st.score, layer: 'T1', reasons: st.reasons, host };
  return { tier: 'neutral', score: st.score, layer: 'T1', reasons: ['规则判不出来'], host, pending: true };
}

export function isBrowserProc(name, cfg = DEFAULT_PAGE_CFG) {
  const list = (cfg.browsers || DEFAULT_PAGE_CFG.browsers).map((s) => String(s).toLowerCase().replace(/\.exe$/, ''));
  const n = String(name || '').toLowerCase().replace(/\.exe$/, '');
  return list.includes(n);
}

// ---------- 命令行自测 ----------

const CASES = [
  { url: 'https://www.bilibili.com/', title: '哔哩哔哩 (゜-゜)つロ 干杯~-bilibili', want: 'entertain' },
  { url: 'https://www.bilibili.com/video/BV1GJ411x7h7', title: '【全108集】STM32从入门到精通 第01讲 开发环境搭建_哔哩哔哩_bilibili', tags: ['科技', '校园学习'], want: 'study' },
  { url: 'https://www.bilibili.com/video/BV1xx411c7mD', title: '沙雕动画合集 一口气看完 笑到肚子疼_哔哩哔哩_bilibili', tags: ['搞笑'], want: 'entertain' },
  { url: 'https://www.bilibili.com/v/popular/all', title: '热门_哔哩哔哩', want: 'entertain' },
  { url: 'https://www.bilibili.com/cheese/play/ep123', title: '嵌入式系统设计 官方课程', want: 'study' },
  { url: 'https://www.zhihu.com/hot', title: '知乎热榜', want: 'entertain' },
  { url: 'https://www.zhihu.com/question/123456', title: '如何理解 Cpk 与 Ppk 的区别？', want: 'study' },
  { url: 'https://github.com/nodejs/node', title: 'nodejs/node: Node.js JavaScript runtime', want: 'study' },
  { url: 'https://developer.arm.com/documentation/dui0552/latest/', title: 'Cortex-M3 Devices Generic User Guide', want: 'study' },
  { url: 'https://www.douyin.com/', title: '抖音', want: 'entertain' },
  { url: 'https://www.iqiyi.com/', title: '爱奇艺', want: 'entertain' },
  { url: 'https://www.taobao.com/', title: '淘宝网', want: 'neutral' },
  { url: 'https://www.baidu.com/s?wd=STM32', title: 'STM32_百度搜索', want: 'neutral' },
  { url: 'https://www.youtube.com/watch?v=abc', title: 'STM32 Tutorial for Beginners - Full Course', want: 'study' },
  // 这一类本来就没有标准答案：看的是谁的粉丝、什么内容，判娱乐或中性都说得通
  { url: 'https://space.bilibili.com/123', title: '某某UP主的个人空间_哔哩哔哩', tags: ['日常', 'vlog'], want: 'entertain' },
];

async function main() {
  const args = process.argv.slice(2);

  if (args[0] === '--providers') {
    console.log('内置提供商预设（config.json → page.t2.provider）：\n');
    for (const [k, p] of Object.entries(PROVIDERS)) {
      console.log(`${k.padEnd(13)} ${p.label}`);
      console.log(`${''.padEnd(13)} 协议 ${p.protocol}｜${p.local ? '本地' : '云端'}｜${p.baseUrl || 'baseUrl 需自填'}`);
      if (p.models.length) console.log(`${''.padEnd(13)} 推荐模型 ${p.models.join('、')}`);
      if (p.keyEnv) console.log(`${''.padEnd(13)} key 环境变量 ${p.keyEnv}`);
      if (p.note) console.log(`${''.padEnd(13)} ${p.note}`);
      console.log('');
    }
    return;
  }

  if (args[0] === '--test') {
    let pageCfg = DEFAULT_PAGE_CFG;
    try {
      const raw = JSON.parse(readFileSync(path.join(DIR, 'config.json'), 'utf8'));
      pageCfg = { ...DEFAULT_PAGE_CFG, ...(raw.page || {}) };
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    const r0 = resolveT2(pageCfg);
    console.log(`提供商 ${r0.provider}（${r0.label}）｜协议 ${r0.protocol}｜模型 ${r0.model || '(未填)'}`);
    console.log(`端点 ${r0.bases.join(' , ') || '(未填)'}`);
    console.log('正在测试…');
    const r = await testModel(pageCfg);
    if (r.ok) {
      console.log(`\n通过：${r.ms}ms｜判定 ${r.tier}｜实际端点 ${r.baseUrl}`);
      console.log(`原始输出 ${r.raw}`);
    } else {
      console.log(`\n失败：${r.err}`);
    }
    return;
  }

  if (args[0] === '--case') {
    if (!process.env.PAGEBRAIN_T2) {
      DEFAULT_PAGE_CFG.t2.enabled = false;
    }
    let pass = 0;
    for (const c of CASES) {
      const r = await classifyPage(c);
      const ok = r.tier === c.want;
      if (ok) pass++;
      console.log(`${ok ? 'OK  ' : 'FAIL'} ${r.tier.padEnd(9)} want=${c.want.padEnd(9)} ${r.layer.padEnd(4)} score=${String(r.score).padStart(3)} | ${c.title.slice(0, 34)}`);
      if (!ok || process.env.VERBOSE) console.log('     ' + r.reasons.join(' / '));
    }
    console.log(`\n${pass}/${CASES.length} 通过`);
    return;
  }
  const url = args[0] || '';
  const title = args[1] || '';
  if (!url) {
    console.log('用法：node pagebrain.mjs <url> [标题] [标签,逗号分隔]');
    console.log('     node pagebrain.mjs --case');
    return;
  }
  const r = await classifyPage({ url, title, tags: (args[2] || '').split(',').filter(Boolean) });
  console.log(JSON.stringify(r, null, 2));
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  main();
}
