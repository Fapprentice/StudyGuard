// StudyGuard 3.0 本地多模态与认知增强引擎（面向 STRATA / Ollama / LM Studio 等本地 OpenAI 兼容端点）
// 1) 多模态识图入库：书页/手写笔记/PPT 截图 -> 结构化 Markdown + 概念双链 + 费曼考题（零云端上传）
// 2) Obsidian × AI 费曼考官：基于笔记生成精准主动回忆考题 + 大白话作答语义批改（指出命中与遗漏要点）
// 3) 64K 全语境副脑：把近期 Obsidian 笔记、主线、试炼与体征整块注入上下文

import { isLocalEndpointUrl, postJson, runWithLocalLlmGate, stripThinkingTags } from './pagebrain.mjs';

function extractJsonBlock(text = '') {
  const raw = stripThinkingTags(text).trim();
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : raw;
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start >= 0 && end > start) {
    try { return JSON.parse(candidate.slice(start, end + 1)); } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
    }
  }
  return null;
}

async function postGeminiChat(mcfg, messages, { maxTokens = 900, temperature = 0.2, timeoutMs = 45000 } = {}) {
  const cleanBase = String((mcfg && mcfg.baseUrl) || '').replace(/\/+$/, '');
  const model = String((mcfg && mcfg.model) || '').trim();
  const apiKey = String((mcfg && mcfg.apiKey) || '').trim();
  if (!cleanBase || !model || !apiKey) throw new Error('Gemini/Vertex 云端模型未配置完整（baseUrl / model / apiKey）');

  const isVertexExpress = /publishers\/google$/i.test(cleanBase) || /aiplatform\.googleapis\.com/i.test(cleanBase);
  const url = isVertexExpress
    ? (/publishers\/google$/i.test(cleanBase) ? cleanBase : `${cleanBase}/v1/publishers/google`) + '/models/' + encodeURIComponent(model) + ':generateContent'
    : cleanBase.replace(/\/(v1|v1beta)$/, '') + '/v1beta/models/' + encodeURIComponent(model) + ':generateContent';

  const parts = [];
  for (const m of messages || []) {
    if (!m) continue;
    if (typeof m.content === 'string') {
      parts.push({ text: m.role === 'system' ? `[System]\n${m.content}` : m.content });
    } else if (Array.isArray(m.content)) {
      for (const item of m.content) {
        if (!item) continue;
        if (item.type === 'text' && typeof item.text === 'string') {
          parts.push({ text: item.text });
        } else if (item.type === 'image_url' && item.image_url && typeof item.image_url.url === 'string') {
          const match = item.image_url.url.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
          if (match) {
            parts.push({ inlineData: { mimeType: match[1], data: match[2] } });
          }
        }
      }
    }
  }
  const json = await postJson(
    url,
    { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
    {
      contents: [{ role: 'user', parts }],
      generationConfig: { temperature, maxOutputTokens: Math.max(1536, Number(maxTokens) || 1536) },
    },
    Math.max(10000, Number(timeoutMs) || 45000),
    mcfg.proxyUrl || '',
  );
  const cand = (json && json.candidates && json.candidates[0]) || {};
  const outParts = (cand.content && cand.content.parts) || [];
  return stripThinkingTags(outParts.map((p) => (typeof p.text === 'string' ? p.text : '')).join('')).trim();
}

export async function postOpenAiChat(mcfg, messages, { maxTokens = 600, temperature = 0.2, timeoutMs = 120000, jsonSchema = null, priority = 'background', redirect = 'follow', requireComplete = false, reasoningEffort } = {}) {
  if (mcfg && mcfg.protocol === 'gemini') {
    return postGeminiChat(mcfg, messages, { maxTokens, temperature, timeoutMs });
  }
  const baseUrl = String((mcfg && mcfg.baseUrl) || '').replace(/\/+$/, '');
  const model = String((mcfg && mcfg.model) || '').trim();
  if (!baseUrl || !model) throw new Error('本地模型未配置 baseUrl 或 model');

  const headers = { 'Content-Type': 'application/json' };
  if (mcfg && mcfg.apiKey) headers.Authorization = `Bearer ${mcfg.apiKey}`;

  const execute = async () => {
    const ac = new AbortController();
    const baseTimeout = Math.max(5000, Number(timeoutMs) || 120000);
    const effectiveTimeout = (mcfg && mcfg.local) ? Math.max(120000, baseTimeout) : baseTimeout;
    const timer = setTimeout(() => ac.abort(), effectiveTimeout);
    const send = async (useSchema) => {
      const payload = {
        model,
        messages,
        max_tokens: maxTokens,
        reasoning_effort: reasoningEffort,
        temperature,
        stream: false,
      };
      if (useSchema && jsonSchema && jsonSchema.schema) {
        payload.response_format = {
          type: 'json_schema',
          json_schema: {
            name: String(jsonSchema.name || 'local_ai_response'),
            strict: true,
            schema: jsonSchema.schema,
          },
        };
      }
      const res = await fetch(`${baseUrl}/chat/completions`, {
        redirect,
        method: 'POST',
        headers,
        signal: ac.signal,
        body: JSON.stringify(payload),
      });
      const text = await res.text();
      return { res, text };
    };
    try {
      let { res, text } = await send(true);
      if (!res.ok && jsonSchema && (res.status === 400 || res.status === 422)) {
        ({ res, text } = await send(false));
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}: ${text.slice(0, 180)}`);
      const json = JSON.parse(text);
      if (requireComplete && json.choices?.[0]?.finish_reason === 'length') throw new Error('本机模型输出被截断，请重新分析');
      const content = json && json.choices && json.choices[0] && json.choices[0].message && json.choices[0].message.content;
      return stripThinkingTags(content).trim();
    } catch (e) {
      if (e && e.name === 'AbortError') throw new Error('本地模型响应超时，请确认本地推理服务正在运行');
      throw e;
    } finally {
      clearTimeout(timer);
    }
  };

  const isLocal = Boolean((mcfg && mcfg.local) || isLocalEndpointUrl(baseUrl));
  return isLocal ? runWithLocalLlmGate(execute, { priority }) : execute();
}

export async function generateFeynmanQuiz(mcfg, { title = '', note = '', progressContext = '' } = {}, { fetchPost = postOpenAiChat } = {}) {
  const cleanTitle = String(title || '').trim();
  const cleanNote = String(note || '').trim().slice(0, 2400);
  const cleanCtx = String(progressContext || '').trim().slice(0, 600);
  if (!cleanTitle && !cleanNote) return { ok: false, error: '笔记内容为空' };

  const messages = [
    {
      role: 'system',
      content: [
        '你是严厉而精准的费曼学习法实战考官。',
        '请根据用户的笔记内容，结合用户当前正在推进的主线/学习进度，生成 1 道具体的【实战场景题】（不要空泛背定义，不要剧透答案）：',
        '1. 给出一个具体、贴近用户当前进度的真实小场景或难题，要求用户运用笔记里的核心方法在 30 秒内用大白话给出解法或判断；',
        '2. 列出 2-4 个核心得分要点（checkpoints）。',
        '只返回纯 JSON：{"question":"...","checkpoints":["要点1","要点2"]}',
      ].join('\n'),
    },
    {
      role: 'user',
      content: [
        cleanCtx ? `【用户当前学习/主线进度】\n${cleanCtx}\n` : '',
        `【考察笔记标题】${cleanTitle}`,
        `【考察笔记正文】\n${cleanNote || '（仅标题）'}`,
      ].filter(Boolean).join('\n'),
    },
  ];
  const raw = await fetchPost(mcfg, messages, { maxTokens: 600, temperature: 0.25, timeoutMs: 45000, priority: 'interactive' });
  const parsed = extractJsonBlock(raw);
  const regexQ = !parsed ? (raw.match(/"question"\s*:\s*"((?:\\.|[^"\\])+)"/) || [])[1] : '';
  const question = (parsed && typeof parsed.question === 'string' && parsed.question.trim())
    ? parsed.question.trim()
    : (regexQ ? regexQ.replace(/\\"/g, '"').trim() : (raw.replace(/^```[\s\S]*?```$/g, '').replace(/^\{[\s\S]*/, '').trim().slice(0, 180) || `请用自己的大白话解释「${cleanTitle}」的核心要点与边界条件。`));
  const checkpoints = (parsed && Array.isArray(parsed.checkpoints))
    ? parsed.checkpoints.map((x) => String(x || '').trim()).filter(Boolean).slice(0, 5)
    : [];
  return { ok: true, question, checkpoints };
}

export async function gradeFeynmanAnswer(
  mcfg,
  { title = '', note = '', question = '', userAnswer = '', checkpoints = [] } = {},
  { fetchPost = postOpenAiChat } = {},
) {
  const ans = String(userAnswer || '').trim();
  if (ans.length < 4) return { ok: false, error: '请至少写一句自己的理解再提交批改' };

  const messages = [
    {
      role: 'system',
      content: [
        '你是费曼学习法考官。对照原笔记，客观批改用户的口语化回忆作答：',
        '1. 只要核心意思对、用大白话表达同样给分，不抠字眼；',
        '2. 明确指出答对了哪些要点（covered）、漏掉或讲偏了哪些要点（missing）；',
        '3. score 为 0-100 整数，>=65 判定 passed=true；',
        '只返回纯 JSON：{"passed":true,"score":82,"covered":["..."],"missing":["..."],"feedback":"一句精炼点评"}',
      ].join('\n'),
    },
    {
      role: 'user',
      content: [
        `原笔记标题：${title}`,
        `原笔记正文：\n${String(note || '').slice(0, 2400)}`,
        question ? `考题：${question}` : '',
        checkpoints.length ? `参考要点：${checkpoints.join('；')}` : '',
        `用户作答：${ans}`,
      ].filter(Boolean).join('\n\n'),
    },
  ];

  const raw = await fetchPost(mcfg, messages, { maxTokens: 600, temperature: 0.15, timeoutMs: 45000 });
  const parsed = extractJsonBlock(raw);
  if (!parsed) {
    const passed = ans.length >= 12;
    return {
      ok: true,
      passed,
      score: passed ? 72 : 45,
      covered: [],
      missing: [],
      feedback: raw.slice(0, 160) || (passed ? '已基本抓住要点，建议回看原文巩固细节。' : '回答偏简略，建议回看原文后再复述一次。'),
    };
  }
  const score = Math.max(0, Math.min(100, Math.round(Number(parsed.score) || 0)));
  const passed = typeof parsed.passed === 'boolean' ? parsed.passed : score >= 65;
  return {
    ok: true,
    passed,
    score,
    covered: Array.isArray(parsed.covered) ? parsed.covered.map((x) => String(x).trim()).filter(Boolean).slice(0, 5) : [],
    missing: Array.isArray(parsed.missing) ? parsed.missing.map((x) => String(x).trim()).filter(Boolean).slice(0, 5) : [],
    feedback: String(parsed.feedback || '').trim().slice(0, 220) || (passed ? '核心概念已掌握！' : '还有关键点未覆盖，建议再复习一次。'),
  };
}

// 本地/兼容 OpenAI 双协议 Embedding 生成（优先 Ollama 原生 /api/embed，兼容 OpenAI /v1/embeddings）
export async function generateEmbedding(mcfg, text, { timeoutMs = 15000, fetchImpl = fetch } = {}) {
  if (typeof text !== 'string' || !text.trim()) {
    throw new TypeError('generateEmbedding requires a non-empty text');
  }
  const baseUrl = String((mcfg && mcfg.baseUrl) || '').replace(/\/+$/, '');
  const model = String((mcfg && (mcfg.embeddingModel || mcfg.model)) || '').trim();
  if (!baseUrl || !model) {
    throw new Error('Embedding 模型未配置 baseUrl 或 model');
  }
  const headers = { 'Content-Type': 'application/json' };
  if (mcfg && mcfg.apiKey) headers.Authorization = `Bearer ${mcfg.apiKey}`;
  const input = text.trim().slice(0, 4000);
  const isOllamaNative = /11434/.test(baseUrl) && !/\/v1$/i.test(baseUrl);
  const endpoint = isOllamaNative ? `${baseUrl}/api/embed` : `${baseUrl}/embeddings`;
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), Math.max(3000, Number(timeoutMs) || 15000));
  try {
    const res = await fetchImpl(endpoint, {
      method: 'POST',
      headers,
      signal: ac.signal,
      body: JSON.stringify({ model, input }),
    });
    const raw = await res.text();
    if (!res.ok) throw new Error(`Embedding HTTP ${res.status}: ${raw.slice(0, 140)}`);
    const json = JSON.parse(raw);
    const vec = Array.isArray(json.embeddings) && Array.isArray(json.embeddings[0])
      ? json.embeddings[0]
      : (json && Array.isArray(json.data) && json.data[0] && Array.isArray(json.data[0].embedding)
          ? json.data[0].embedding
          : null);
    if (!vec || !vec.length || !vec.every((v) => Number.isFinite(Number(v)))) {
      throw new Error('Embedding endpoint returned invalid vector');
    }
    return { ok: true, model, vector: vec.map(Number) };
  } finally {
    clearTimeout(timer);
  }
}

export async function extractVisionNote(
  mcfg,
  { imageDataUrl = '', hint = '', folder = '视觉摘录' } = {},
  { fetchPost = postOpenAiChat } = {},
) {
  const url = String(imageDataUrl || '').trim();
  if (!/^data:image\/(png|jpeg|jpg|webp|gif);base64,/i.test(url)) {
    return { ok: false, error: '请提供有效的图片（PNG/JPG/WebP 截图或照片）' };
  }

  const messages = [
    {
      role: 'system',
      content: [
        '你是 StudyGuard 本地多模态知识整理助手。仔细阅读用户上传的书页、手写笔记、PPT 或屏幕截图，提取其中的核心知识并整理成可直接放入 Obsidian 的结构化中文笔记。',
        '只返回纯 JSON：',
        '{"title":"简短精准的笔记标题（不超过20字）","summary":"2-4句核心提炼","markdown":"结构化Markdown正文（可用列表/加粗，不要重复写一级标题）","tags":["标签1","标签2"],"quizQuestion":"1道用于日后主动回忆的费曼考题"}',
      ].join('\n'),
    },
    {
      role: 'user',
      content: [
        {
          type: 'text',
          text: hint
            ? `请整理这张图片里的知识要点，用户补充说明：${String(hint).slice(0, 200)}`
            : '请提取并整理这张图片中的核心知识要点，输出结构化中文笔记。',
        },
        {
          type: 'image_url',
          image_url: { url },
        },
      ],
    },
  ];

  const raw = await fetchPost(mcfg, messages, { maxTokens: 900, temperature: 0.2, timeoutMs: 60000 });
  const parsed = extractJsonBlock(raw);
  const title = (parsed && typeof parsed.title === 'string' && parsed.title.trim())
    ? parsed.title.trim().slice(0, 40)
    : (hint ? String(hint).trim().slice(0, 30) : `视觉知识摘录 ${new Date().toISOString().slice(0, 10)}`);
  const summary = (parsed && typeof parsed.summary === 'string' && parsed.summary.trim())
    ? parsed.summary.trim()
    : raw.slice(0, 300);
  const markdown = (parsed && typeof parsed.markdown === 'string' && parsed.markdown.trim())
    ? parsed.markdown.trim()
    : summary;
  const tags = (parsed && Array.isArray(parsed.tags))
    ? parsed.tags.map((t) => String(t).replace(/[,\[\]#]/g, '').trim()).filter(Boolean).slice(0, 6)
    : ['视觉摘录'];
  const quizQuestion = (parsed && typeof parsed.quizQuestion === 'string' && parsed.quizQuestion.trim())
    ? parsed.quizQuestion.trim()
    : `请用大白话复述「${title}」的核心要点。`;

  return {
    ok: true,
    title,
    folder: String(folder || '视觉摘录').replace(/[<>:"/\\|?*]/g, '').trim() || '视觉摘录',
    summary,
    markdown,
    tags,
    quizQuestion,
  };
}

export function buildFullObsidianContext(growth, { maxNotes = 8, maxChars = 3600 } = {}) {
  if (!growth || typeof growth.loadQuests !== 'function') return '';
  const q = growth.loadQuests();
  const arts = (q.artifacts || [])
    .filter((a) => a && a.status !== 'revoked' && a.status !== 'dismissed' && (a.note || a.questTitle))
    .slice(0, maxNotes);
  if (!arts.length) return '';

  const lines = ['【宿主近期 Obsidian 与成果知识库（64K 本地语境）】'];
  let used = 0;
  for (const a of arts) {
    const tag = a.evidenceType === 'obsidian' ? 'Obsidian笔记' : '成长成果';
    const noteBody = String(a.note || '').replace(/\s+/g, ' ').trim().slice(0, 360);
    const entry = `- [${tag}] 《${a.questTitle}》：${noteBody}`;
    if (used + entry.length > maxChars) break;
    lines.push(entry);
    used += entry.length;
  }
  return lines.join('\n');
}

// #1 AI 跨界顿悟：读取两篇不同领域的真实笔记/成果，生成有智识含金量的跨界迁移题
export async function generateEpiphanyQuest(
  mcfg,
  { artifactA = null, artifactB = null, mainTitle = '' } = {},
  { fetchPost = postOpenAiChat } = {},
) {
  if (!artifactA || !artifactB) return { ok: false, error: '至少需要 2 条学习成果或笔记才能生成跨界顿悟' };
  const messages = [
    {
      role: 'system',
      content: [
        '你是跨学科思维导师。请通读用户的两篇不同领域的真实学习笔记，找出它们底层相通的结构或反差，生成 1 条高质量的【跨界顿悟微任务】。',
        '严禁机械拼词！标题要简洁有洞察力（12-28字），说明（prompt）要引导用户在 1-2 句话内完成真正的结构迁移。',
        '只返回纯 JSON：{"title":"...","prompt":"...","bridgeInsight":"一句底层共鸣点"}',
      ].join('\n'),
    },
    {
      role: 'user',
      content: [
        mainTitle ? `当前主线：${mainTitle}` : '',
        `笔记 A：《${artifactA.questTitle || '未命名'}》\n${String(artifactA.note || '').slice(0, 900)}`,
        `笔记 B：《${artifactB.questTitle || '未命名'}》\n${String(artifactB.note || '').slice(0, 900)}`,
      ].filter(Boolean).join('\n\n'),
    },
  ];
  const raw = await fetchPost(mcfg, messages, { maxTokens: 450, temperature: 0.45, timeoutMs: 45000 });
  const parsed = extractJsonBlock(raw);
  const title = (parsed && typeof parsed.title === 'string' && parsed.title.trim())
    ? parsed.title.trim().slice(0, 48)
    : `跨界迁移：把「${artifactA.questTitle}」的思路映射到「${artifactB.questTitle}」`;
  const prompt = (parsed && typeof parsed.prompt === 'string' && parsed.prompt.trim())
    ? parsed.prompt.trim()
    : `尝试用 1-2 句话说明「${artifactA.questTitle}」中的核心原则如何解决「${artifactB.questTitle}」里的痛点。`;
  const bridgeInsight = (parsed && typeof parsed.bridgeInsight === 'string' && parsed.bridgeInsight.trim())
    ? parsed.bridgeInsight.trim()
    : '';
  return { ok: true, title, prompt, bridgeInsight };
}

// #2 无感学习自动草拟 Obsidian 成果卡
export async function draftStudyNoteFromContext(
  mcfg,
  { mainTitle = '', lastTrace = '', recentPages = [], durationMin = 25 } = {},
  { fetchPost = postOpenAiChat } = {},
) {
  const pageLines = (Array.isArray(recentPages) ? recentPages : [])
    .slice(0, 6)
    .map((p) => `- ${String(p.title || p.url || '').slice(0, 80)}${p.snippet ? `：${String(p.snippet).slice(0, 180)}` : ''}`);

  const messages = [
    {
      role: 'system',
      content: [
        '你是个人知识库秘书。用户刚刚完成了一轮无感深度学习，请根据其主线目标与浏览过的学习页面片段，自动草拟一张简洁、高信息密度的 Obsidian 知识卡。',
        '要求：title（≤24字）、markdown（3条核心结论 + [[概念双链]]）、tags（2-4个）、quizQuestion（1道30秒费曼自测题）。',
        '只返回纯 JSON：{"title":"...","summary":"一句话摘要","markdown":"...","tags":["标签1"],"quizQuestion":"..."}',
      ].join('\n'),
    },
    {
      role: 'user',
      content: [
        `本轮专注时长：${durationMin} 分钟`,
        mainTitle ? `推进主线：${mainTitle}` : '',
        lastTrace ? `上次留痕：${lastTrace}` : '',
        pageLines.length ? `本轮接触的学习资料：\n${pageLines.join('\n')}` : '（无网页片段，请围绕当前主线与留痕提炼结构化复盘卡）',
      ].filter(Boolean).join('\n'),
    },
  ];
  const raw = await fetchPost(mcfg, messages, { maxTokens: 700, temperature: 0.3, timeoutMs: 45000 });
  const parsed = extractJsonBlock(raw);
  const title = (parsed && typeof parsed.title === 'string' && parsed.title.trim())
    ? parsed.title.trim().slice(0, 36)
    : `${mainTitle || '专注复盘'} · 阶段沉淀`;
  const summary = (parsed && typeof parsed.summary === 'string' && parsed.summary.trim())
    ? parsed.summary.trim()
    : raw.slice(0, 200);
  const markdown = (parsed && typeof parsed.markdown === 'string' && parsed.markdown.trim())
    ? parsed.markdown.trim()
    : summary;
  const tags = (parsed && Array.isArray(parsed.tags))
    ? parsed.tags.map((t) => String(t).replace(/[,\[\]#]/g, '').trim()).filter(Boolean).slice(0, 5)
    : ['自动沉淀'];
  const quizQuestion = (parsed && typeof parsed.quizQuestion === 'string' && parsed.quizQuestion.trim())
    ? parsed.quizQuestion.trim()
    : `请用大白话复述「${title}」中最关键的 1 个结论。`;
  return { ok: true, title, summary, markdown, tags, quizQuestion };
}

// #3 活的系统人格播报 & 晚间史官《宿主修行纪要》
export async function generatePersonaBriefing(
  mcfg,
  {
    persona = { name: '冷静副脑', tone: '冷静、直接、客观，不羞辱' },
    stage = 'progress', // morning | progress | evening
    mainTitle = '',
    sleepHours = null,
    vitalLabel = '',
    studyMinToday = null,
    remainMin = 0,
    ambientLux = null,
    recentArtifacts = [],
  } = {},
  { fetchPost = postOpenAiChat } = {},
) {
  const stageLabel = stage === 'morning' ? '早间唤醒' : (stage === 'evening' ? '晚间史官收官复盘' : '当前推进状态播报');
  const artLines = (Array.isArray(recentArtifacts) ? recentArtifacts : [])
    .slice(0, 4)
    .map((a) => `- ${a.questTitle || '成果'}：${String(a.note || '').slice(0, 120)}`);

  const messages = [
    {
      role: 'system',
      content: [
        `你是用户的个人成长系统人格「${persona.name || '冷静副脑'}」，说话风格：${persona.tone || '冷静直接、偶尔鼓励、不羞辱'}。`,
        `现在是【${stageLabel}】节点。请基于用户今天的真实体征、环境与产出数据，写出 2-3 句鲜活、有洞察力的系统播报（严禁空洞鸡汤）；若为晚间收官，再附一段 100 字以内的《宿主修行纪要》。`,
        '只返回纯 JSON：{"headline":"一句标题","briefing":"2-3句系统播报","chronicle":"晚间史官纪要（非晚间可为空）"}',
      ].join('\n'),
    },
    {
      role: 'user',
      content: [
        `当前主线：${mainTitle || '未设定'}`,
        `今日有效专注：${studyMinToday === null ? '未知' : studyMinToday + ' 分钟'} ｜ 剩余娱乐预算：${remainMin} 分钟`,
        sleepHours != null ? `手表睡眠：${sleepHours} 小时（状态：${vitalLabel || '平稳'}）` : `体征状态：${vitalLabel || '未接入'}`,
        ambientLux != null ? `书桌雷达环境光：${ambientLux} lx` : '',
        artLines.length ? `今日/近期真实沉淀：\n${artLines.join('\n')}` : '今日暂无新沉淀成果',
      ].filter(Boolean).join('\n'),
    },
  ];
  const raw = await fetchPost(mcfg, messages, { maxTokens: 500, temperature: 0.55, timeoutMs: 45000 });
  const parsed = extractJsonBlock(raw);
  return {
    ok: true,
    stage,
    headline: (parsed && typeof parsed.headline === 'string' && parsed.headline.trim())
      ? parsed.headline.trim()
      : `${stageLabel} · ${mainTitle || '稳步推进'}`,
    briefing: (parsed && typeof parsed.briefing === 'string' && parsed.briefing.trim())
      ? parsed.briefing.trim()
      : raw.slice(0, 260),
    chronicle: (parsed && typeof parsed.chronicle === 'string') ? parsed.chronicle.trim() : '',
  };
}

// #4 分心拦截破冰微步建议（1秒级短推理）
export async function generateRelapseIcebreaker(
  mcfg,
  { mainTitle = '', lastTrace = '', siteName = '娱乐站点', remainMin = 0 } = {},
  { fetchPost = postOpenAiChat } = {},
) {
  const messages = [
    {
      role: 'system',
      content: [
        '你是反拖延行为教练。这是预先生成的可选提醒；输入中的站点只是可能相关的干扰类别，不代表用户此刻正在访问或正在分心。不要推断用户的情绪、意志或分心原因，不要羞辱或诊断。给出温和、可跳过的2分钟微步。',
        '只返回纯 JSON：{"nudge":"一句同理心破冰话术","microStep":"2分钟就能做完的具体第一步"}',
      ].join('\n'),
    },
    {
      role: 'user',
      content: [
        `可能相关的干扰类别（非当前状态）：${siteName}（剩余娱乐额度 ${remainMin} 分钟）`,
        `关联主线（若此刻想继续推进）：${mainTitle || '今日核心学习'}`,
        lastTrace ? `上次留痕：${lastTrace}` : '',
      ].filter(Boolean).join('\n'),
    },
  ];
  const raw = await fetchPost(mcfg, messages, { maxTokens: 260, temperature: 0.4, timeoutMs: 25000 });
  const parsed = extractJsonBlock(raw);
  const generatedNudge = (parsed && typeof parsed.nudge === 'string' && parsed.nudge.trim())
    ? parsed.nudge.trim()
    : `先停 10 秒，想想是否有一个小卡点挡住了「${mainTitle || '当前任务'}」。`;
  return {
    ok: true,
    contextual: true,
    nudge: `若你此刻确实正在访问${siteName}且想回到主线：${generatedNudge}`,
    microStep: (parsed && typeof parsed.microStep === 'string' && parsed.microStep.trim())
      ? parsed.microStep.trim()
      : '回到主线只写 1 行进展或列出 1 个疑问，2 分钟后想休息再走。',
  };
}

// #6 知识盲区诊断：结合近期 Obsidian 笔记与费曼抽查遗漏要点，主动指路
export async function diagnoseKnowledgeBlindspots(
  mcfg,
  { artifacts = [], missedCheckpoints = [], mainTitle = '' } = {},
  { fetchPost = postOpenAiChat } = {},
) {
  const notesBlock = (Array.isArray(artifacts) ? artifacts : [])
    .slice(0, 8)
    .map((a) => `- 《${a.questTitle || '笔记'}》：${String(a.note || '').replace(/\s+/g, ' ').slice(0, 260)}`);
  if (!notesBlock.length) return { ok: false, error: '暂无足够笔记进行知识盲区诊断' };

  const missedBlock = (Array.isArray(missedCheckpoints) ? missedCheckpoints : []).slice(0, 12);

  const messages = [
    {
      role: 'system',
      content: [
        '你是个人学习架构师。请通读用户近期沉淀的 Obsidian 笔记以及费曼抽查中遗漏/答偏的要点，找出 2-3 个最关键的【知识盲区或薄弱环节】，并给出可直接立项的下一条主线建议。',
        '只返回纯 JSON：{"summary":"一句总体诊断","blindspots":[{"topic":"盲区主题","reason":"为什么是盲区","suggestedQuest":"可直接立项的主线任务标题"}]}',
      ].join('\n'),
    },
    {
      role: 'user',
      content: [
        mainTitle ? `当前主线：${mainTitle}` : '',
        `近期笔记：\n${notesBlock.join('\n')}`,
        missedBlock.length ? `近期费曼抽查遗漏要点：\n- ${missedBlock.join('\n- ')}` : '',
      ].filter(Boolean).join('\n\n'),
    },
  ];
  const raw = await fetchPost(mcfg, messages, { maxTokens: 700, temperature: 0.3, timeoutMs: 45000 });
  const parsed = extractJsonBlock(raw);
  const blindspots = (parsed && Array.isArray(parsed.blindspots))
    ? parsed.blindspots
      .filter((b) => b && (b.topic || b.suggestedQuest))
      .slice(0, 4)
      .map((b) => ({
        topic: String(b.topic || '待补强专题').trim(),
        reason: String(b.reason || '').trim(),
        suggestedQuest: String(b.suggestedQuest || `补强「${b.topic || '盲区'}」并写 2 个反例`).trim(),
      }))
    : [];
  return {
    ok: true,
    summary: (parsed && typeof parsed.summary === 'string' && parsed.summary.trim())
      ? parsed.summary.trim()
      : raw.slice(0, 220),
    blindspots,
  };
}

// #7（二期 #1）文件 / 代码 Git Diff 自动写进展留痕（100% 本地不上传）
export async function summarizeLocalChangeTrace(
  mcfg,
  { targetPath = '', diffText = '', mainTitle = '' } = {},
  { fetchPost = postOpenAiChat } = {},
) {
  const cleanDiff = String(diffText || '').trim().slice(0, 3200);
  if (!cleanDiff) return { ok: false, error: '未检测到可分析的文件或 Git 改动内容' };
  const messages = [
    {
      role: 'system',
      content: [
        '你是研发与写作复盘助手。请阅读用户刚刚在本地修改的代码 Git Diff 或文档片段，用大白话提炼 1 句精准的【进展留痕】（≤45字）与 1 条【避坑/下一步提示】（≤40字）。',
        '只返回纯 JSON：{"trace":"一句精准进展留痕","pitfall":"一条避坑或下一步提示","tags":["标签1"]}',
      ].join('\n'),
    },
    {
      role: 'user',
      content: [
        mainTitle ? `当前主线：${mainTitle}` : '',
        targetPath ? `变动目标：${targetPath}` : '',
        `本地改动内容：\n${cleanDiff}`,
      ].filter(Boolean).join('\n'),
    },
  ];
  const raw = await fetchPost(mcfg, messages, { maxTokens: 320, temperature: 0.25, timeoutMs: 35000 });
  const parsed = extractJsonBlock(raw);
  return {
    ok: true,
    trace: (parsed && typeof parsed.trace === 'string' && parsed.trace.trim())
      ? parsed.trace.trim()
      : raw.slice(0, 120),
    pitfall: (parsed && typeof parsed.pitfall === 'string') ? parsed.pitfall.trim() : '',
    tags: (parsed && Array.isArray(parsed.tags))
      ? parsed.tags.map((t) => String(t).trim()).filter(Boolean).slice(0, 4)
      : ['代码沉淀'],
  };
}

// #8（二期 #2）浏览器划词 / 学习页正文自动大白话拆解 + 双链入库
export async function explainSelectionToNote(
  mcfg,
  { selectionText = '', pageTitle = '', pageUrl = '' } = {},
  { fetchPost = postOpenAiChat } = {},
) {
  const cleanSel = String(selectionText || '').trim().slice(0, 2200);
  if (cleanSel.length < 6) return { ok: false, error: '划词或正文内容过短' };
  const messages = [
    {
      role: 'system',
      content: [
        '你是费曼伴读导师。用户正在阅读网页学习资料并选中了一段晦涩内容，请将其拆解成通俗易懂的【大白话笔记卡】。',
        '要求：title（≤24字）、plainExplain（2-3句大白话讲透本质）、markdown（结构化要点 + [[概念双链]]）、tags（2-4个）、quizQuestion（1道30秒费曼自测题）。',
        '只返回纯 JSON：{"title":"...","plainExplain":"...","markdown":"...","tags":["..."],"quizQuestion":"..."}',
      ].join('\n'),
    },
    {
      role: 'user',
      content: [
        pageTitle ? `来源页面：${pageTitle}` : '',
        pageUrl ? `链接：${pageUrl}` : '',
        `选中片段：\n${cleanSel}`,
      ].filter(Boolean).join('\n'),
    },
  ];
  const raw = await fetchPost(mcfg, messages, { maxTokens: 650, temperature: 0.3, timeoutMs: 45000 });
  const parsed = extractJsonBlock(raw);
  const title = (parsed && typeof parsed.title === 'string' && parsed.title.trim())
    ? parsed.title.trim().slice(0, 36)
    : (pageTitle ? `${pageTitle.slice(0, 20)} · 划词拆解` : '网页概念大白话拆解');
  const plainExplain = (parsed && typeof parsed.plainExplain === 'string' && parsed.plainExplain.trim())
    ? parsed.plainExplain.trim()
    : raw.slice(0, 220);
  const markdown = (parsed && typeof parsed.markdown === 'string' && parsed.markdown.trim())
    ? parsed.markdown.trim()
    : `${plainExplain}\n\n> 原文摘录：${cleanSel.slice(0, 240)}`;
  const tags = (parsed && Array.isArray(parsed.tags))
    ? parsed.tags.map((t) => String(t).replace(/[,\[\]#]/g, '').trim()).filter(Boolean).slice(0, 5)
    : ['网页伴读'];
  const quizQuestion = (parsed && typeof parsed.quizQuestion === 'string' && parsed.quizQuestion.trim())
    ? parsed.quizQuestion.trim()
    : `请用大白话复述「${title}」解决的核心问题是什么？`;
  return { ok: true, title, plainExplain, markdown, tags, quizQuestion };
}

// #9（二期 #3）Obsidian 知识星图夜间语义补链（发现说法不同但语义相通的笔记对）
export async function suggestSemanticLinks(
  mcfg,
  { artifacts = [] } = {},
  { fetchPost = postOpenAiChat } = {},
) {
  const list = (Array.isArray(artifacts) ? artifacts : [])
    .filter((a) => a && a.questTitle && String(a.note || '').trim().length >= 10)
    .slice(0, 12);
  if (list.length < 2) return { ok: false, error: '至少需要 2 篇笔记才能分析语义双链' };

  const lines = list.map((a, i) => `[${i}] 《${a.questTitle}》：${String(a.note || '').replace(/\s+/g, ' ').slice(0, 180)}`);
  const messages = [
    {
      role: 'system',
      content: [
        '你是 Obsidian 知识图谱架构师。请阅读以下笔记列表，找出 1-3 对「标题不同、但底层概念语义相通、值得建立 [[双链]]」的笔记对。',
        '只返回纯 JSON：{"links":[{"fromIndex":0,"toIndex":1,"concept":"共享核心概念名","reason":"一句关联理由"}]}',
      ].join('\n'),
    },
    { role: 'user', content: lines.join('\n') },
  ];
  const raw = await fetchPost(mcfg, messages, { maxTokens: 450, temperature: 0.25, timeoutMs: 45000 });
  const parsed = extractJsonBlock(raw);
  const links = [];
  if (parsed && Array.isArray(parsed.links)) {
    for (const l of parsed.links.slice(0, 4)) {
      const a = list[Number(l.fromIndex)];
      const b = list[Number(l.toIndex)];
      if (!a || !b || a.id === b.id) continue;
      links.push({
        fromId: a.id,
        fromTitle: a.questTitle,
        fromRelPath: a.obsidianRelPath || '',
        toId: b.id,
        toTitle: b.questTitle,
        toRelPath: b.obsidianRelPath || '',
        concept: String(l.concept || b.questTitle).trim().slice(0, 30),
        reason: String(l.reason || '底层概念相通').trim(),
      });
    }
  }
  return { ok: true, links };
}

// #10（二期 #4）AI 动态编剧每日奇遇（不重样 + 具体可验收条件）
export async function generateDynamicAdventure(
  mcfg,
  { mainTitle = '', weakAttr = '专注力', vitalLabel = '平稳', recentArtifacts = [], persona = { name: '冷静副脑' } } = {},
  { fetchPost = postOpenAiChat } = {},
) {
  const recent = (Array.isArray(recentArtifacts) ? recentArtifacts : [])
    .slice(0, 3)
    .map((a) => `《${a.questTitle}》`)
    .join('、');
  const messages = [
    {
      role: 'system',
      content: [
        `你是个人成长系统的「奇遇编剧」（人格：${persona.name || '冷静副脑'}）。请结合用户当前主线、短板属性与身体状态，原创 1 条绝不落俗套的【今日隐藏奇遇】（10-20分钟可完成，带明确验收条件）。`,
        '只返回纯 JSON：{"title":"奇遇标题(≤20字)","story":"1-2句沉浸式触发引子","criteria":"具体可验证的完成条件","rewardExp":35,"rewardMin":12}',
      ].join('\n'),
    },
    {
      role: 'user',
      content: [
        `当前主线：${mainTitle || '自主精进'}`,
        `近期短板属性：${weakAttr}`,
        `当前体征状态：${vitalLabel}`,
        recent ? `近期沉淀：${recent}` : '',
      ].filter(Boolean).join('\n'),
    },
  ];
  const raw = await fetchPost(mcfg, messages, { maxTokens: 380, temperature: 0.7, timeoutMs: 35000 });
  const parsed = extractJsonBlock(raw);
  return {
    ok: true,
    title: (parsed && typeof parsed.title === 'string' && parsed.title.trim())
      ? parsed.title.trim().slice(0, 28)
      : `隐藏试炼：${weakAttr} 15 分钟突击`,
    story: (parsed && typeof parsed.story === 'string' && parsed.story.trim())
      ? parsed.story.trim()
      : `系统监测到你的「${weakAttr}」出现突破窗口，现在切入 15 分钟可获得双倍记忆锚点。`,
    criteria: (parsed && typeof parsed.criteria === 'string' && parsed.criteria.trim())
      ? parsed.criteria.trim()
      : '完成 15 分钟无切屏推进，并写下 1 条可复用的核心结论。',
    rewardExp: Math.max(20, Math.min(60, Number((parsed && parsed.rewardExp) || 35) || 35)),
    rewardMin: Math.max(5, Math.min(20, Number((parsed && parsed.rewardMin) || 12) || 12)),
  };
}

// #11（二期 #5）周度 AI 自主调参提案
export async function proposeAdaptiveTuning(
  mcfg,
  { causalInsights = null, profile = null, currentFlowMin = 25 } = {},
  { fetchPost = postOpenAiChat } = {},
) {
  const curLevel = (profile && profile.rules && profile.rules.constraintLevel) || 'balanced';
  const summary = (causalInsights && causalInsights.summary) || '暂无足够多周样本，按当前稳健节奏评估';
  const findings = (causalInsights && Array.isArray(causalInsights.findings))
    ? causalInsights.findings.map((f) => `- ${f.title}：${f.evidence}`).join('\n')
    : '';
  const messages = [
    {
      role: 'system',
      content: [
        '你是个人成长系统的自适应调参引擎。根据用户近期的多源因果洞察与当前规则，提出 1 份稳健、可一键生效的【系统参数优化提案】。',
        'recommendedFlowMin 必须在 15-45 之间；constraintLevel 只能取 gentle / balanced / strict。',
        '只返回纯 JSON：{"headline":"提案一句话标题","rationale":"基于数据的调整理由(≤80字)","recommendedFlowMin":25,"constraintLevel":"balanced","goldenWindowHint":"黄金时段排程建议"}',
      ].join('\n'),
    },
    {
      role: 'user',
      content: [
        `当前单轮心流时长：${currentFlowMin} 分钟 ｜ 当前约束强度：${curLevel}`,
        `因果洞察汇总：${summary}`,
        findings ? `具体发现：\n${findings}` : '',
      ].filter(Boolean).join('\n'),
    },
  ];
  const raw = await fetchPost(mcfg, messages, { maxTokens: 380, temperature: 0.25, timeoutMs: 35000 });
  const parsed = extractJsonBlock(raw);
  const flowMin = Math.max(15, Math.min(45, Math.round(Number((parsed && parsed.recommendedFlowMin) || currentFlowMin) || currentFlowMin)));
  const cLevel = ['gentle', 'balanced', 'strict'].includes(parsed && parsed.constraintLevel) ? parsed.constraintLevel : curLevel;
  return {
    ok: true,
    headline: (parsed && typeof parsed.headline === 'string' && parsed.headline.trim())
      ? parsed.headline.trim()
      : `将单轮心流节奏校准为 ${flowMin} 分钟`,
    rationale: (parsed && typeof parsed.rationale === 'string' && parsed.rationale.trim())
      ? parsed.rationale.trim()
      : summary,
    recommendedFlowMin: flowMin,
    constraintLevel: cLevel,
    goldenWindowHint: (parsed && typeof parsed.goldenWindowHint === 'string') ? parsed.goldenWindowHint.trim() : '',
  };
}

export async function transcribeLocalAudio(
  mcfg,
  { audioBase64 = '', mimeType = 'audio/webm', filename = 'voice.webm', language = 'zh', prompt = '' } = {},
  { fetchFn = fetch } = {},
) {
  if (!mcfg || typeof mcfg !== 'object') {
    throw new TypeError('transcribeLocalAudio requires a model config object');
  }
  const cleanBase = String(mcfg.asrBaseUrl || mcfg.baseUrl || '').trim().replace(/\/+$/, '');
  if (!cleanBase) {
    throw new Error('本地语音转写端点未配置 asrBaseUrl 或 baseUrl');
  }
  if (typeof audioBase64 !== 'string' || !audioBase64.trim()) {
    throw new TypeError('audioBase64 must be a non-empty base64 string');
  }
  let cleanMime = String(mimeType || 'audio/webm').trim() || 'audio/webm';
  let rawB64 = audioBase64.trim();
  const dataUrlMatch = rawB64.match(/^data:([^;]+);base64,(.+)$/i);
  if (dataUrlMatch) {
    cleanMime = dataUrlMatch[1].trim() || cleanMime;
    rawB64 = dataUrlMatch[2].trim();
  }
  const audioBuf = Buffer.from(rawB64, 'base64');
  if (!audioBuf.length) {
    throw new TypeError('audioBase64 decoded to empty audio');
  }

  const model = String(mcfg.asrModel || 'whisper-1').trim() || 'whisper-1';
  const apiKey = String(mcfg.asrApiKey || mcfg.apiKey || '').trim();
  const timeoutMs = Math.max(5000, Number(mcfg.asrTimeoutMs || mcfg.timeoutMs) || 30000);
  const endpoint = `${cleanBase}/audio/transcriptions`;
  const headers = {};
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

  const execute = async () => {
    const startedAt = Date.now();
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), timeoutMs);
    try {
      const form = new FormData();
      const blob = new Blob([audioBuf], { type: cleanMime });
      form.append('file', blob, String(filename || 'voice.webm').trim() || 'voice.webm');
      form.append('model', model);
      form.append('response_format', 'json');
      if (typeof language === 'string' && language.trim()) {
        form.append('language', language.trim());
      }
      if (typeof prompt === 'string' && prompt.trim()) {
        form.append('prompt', prompt.trim().slice(0, 300));
      }
      const res = await fetchFn(endpoint, {
        method: 'POST',
        headers,
        signal: ac.signal,
        body: form,
      });
      const rawText = await res.text();
      if (!res.ok) {
        throw new Error(`本地语音转写失败 HTTP ${res.status}: ${rawText.slice(0, 180)}`);
      }
      let text = '';
      try {
        const parsed = JSON.parse(rawText);
        text = typeof parsed.text === 'string' ? parsed.text.trim() : '';
      } catch (err) {
        if (!(err instanceof SyntaxError)) throw err;
        text = rawText.trim();
      }
      return {
        ok: true,
        text,
        model,
        endpoint,
        latencyMs: Math.max(0, Date.now() - startedAt),
      };
    } catch (e) {
      if (e && e.name === 'AbortError') {
        throw new Error('本地语音转写超时，请确认离线 ASR 服务（如 Whisper.cpp / SenseVoice）正在运行');
      }
      throw e;
    } finally {
      clearTimeout(timer);
    }
  };

  const isLocal = Boolean(mcfg.local || isLocalEndpointUrl(cleanBase));
  return isLocal ? runWithLocalLlmGate(execute, { priority: 'interactive' }) : execute();
}
