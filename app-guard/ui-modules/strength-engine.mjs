export const CURRENT_ERA_VERSION = '2026 · AI 原生时代';

export const FLOW_FEEDBACK_WEIGHTS = Object.freeze({
  忘我投入: 3.5,
  突破进步: 2.5,
  例行应付: -1.8,
  // Backward compatibility with earlier reflection tags
  思路更清晰: 2.2,
  比上次更顺手: 2.4,
  有了新创意: 3.0,
});

export const STRENGTH_CATALOG = Object.freeze([
  {
    id: 'create',
    name: '创造与构建',
    tagline: '动手制作、搭建模型、写代码或亲手完成作品',
    quickIdeas: ['完成一个小型作品雏形', '为现有作品优化一个细节'],
    keywords: ['代码', '程序', '开发', '制作', '手工', '积木', '作品', '搭建', '工程', '项目', '修', '造', '工具', '产品', '机器人', '烘焙', '做菜', '木工', '模型', 'craft', 'build', 'code', 'app'],
    subNiches: [
      { name: '软件与 AI 构建', words: ['代码', '程序', '开发', '前端', '后端', 'AI', 'Agent', '脚本', 'code', 'app', '工具'] },
      { name: '实体手工与造物', words: ['手工', '积木', '木工', '模型', '烘焙', '做菜', '机器人', '制作', '搭建'] },
    ],
    frontier: {
      era: CURRENT_ERA_VERSION,
      direction: '人机协同架构 · Agent 工作流与端到端独立创造',
      why: '基础实现正被 AI 极大压缩，真正拉开差距的是系统设计、问题拆解与把创意独立交付成完整作品的能力。',
      stretchPrompt: '尝试把重复环节交给工具或模板，把精力集中在核心结构与原创体验上',
    },
    ladder: [
      { stage: '萌芽', goal: '专注投入一轮，完成一个小作品的基础雏形' },
      { stage: '拿手', goal: '在作品里加入 1 处完全原创的设计或改动' },
      { stage: '出众', goal: '梳理完整步骤，让别人也能照着复现' },
      { stage: '超越', goal: '独立挑战一个高于当前难度的完整作品' },
    ],
  },
  {
    id: 'logic',
    name: '思考与解题',
    tagline: '数学、推理、找规律，把复杂问题一步步拆开',
    quickIdeas: ['独立攻克一道核心难题', '整理今日错题与规律'],
    keywords: ['数学', '算法', '错题', '逻辑', '推理', '物理', '化学', '解题', '计算', '题', '公式', '分析', '规律', '策略', '棋', '数独', '财务', '建模', 'logic', 'math'],
    subNiches: [
      { name: '数理推理与算法', words: ['数学', '算法', '物理', '化学', '公式', '计算', '解题', '错题', 'math'] },
      { name: '策略分析与建模', words: ['逻辑', '推理', '策略', '分析', '建模', '棋', '财务', '规律'] },
    ],
    frontier: {
      era: CURRENT_ERA_VERSION,
      direction: '第一性原理建模 · 复杂问题定义与边界验证',
      why: '算力与标准答案唾手可得，新时代最稀缺的是「定义真问题、识别隐藏假设与验证推理边界」的能力。',
      stretchPrompt: '不只求算出答案，尝试反推题目背后的通用模型并检验它的适用边界',
    },
    ladder: [
      { stage: '萌芽', goal: '专注一轮，独立想通 1 个卡住的关键问题' },
      { stage: '拿手', goal: '尝试用第二种不同思路重新验证同一问题' },
      { stage: '出众', goal: '把解题规律浓缩成 3 句清晰的方法要点' },
      { stage: '超越', goal: '自己设计一道变式题或新案例来检验掌握度' },
    ],
  },
  {
    id: 'visual',
    name: '视觉与设计',
    tagline: '绘画、配色、排版、摄影，用画面准确表达想法',
    quickIdeas: ['完成一幅主题视觉练习', '打磨一组配色或构图'],
    keywords: ['画', '图', '色彩', '配色', '视觉', '界面', 'UI', 'UX', '剪辑', '视频', 'vlog', '摄影', '排版', '美', '动效', '插画', '海报', 'art', 'design'],
    subNiches: [
      { name: '交互与界面设计', words: ['界面', 'UI', 'UX', '排版', '动效', '海报', 'design'] },
      { name: '绘画与影像叙事', words: ['画', '插画', '摄影', '视频', 'vlog', '剪辑', '色彩', 'art'] },
    ],
    frontier: {
      era: CURRENT_ERA_VERSION,
      direction: '高阶审美策展 · AI 辅助概念与动态交互表达',
      why: '图像生成已大幅降本，真正不可替代的是精准的审美判断、情绪氛围掌控与动态交互叙事。',
      stretchPrompt: '强化视觉层次与克制留白，让画面在 3 秒内传递明确的情绪与焦点',
    },
    ladder: [
      { stage: '萌芽', goal: '专注一轮，完整画完或排好一份基础作品' },
      { stage: '拿手', goal: '刻意打磨一个细节（光影、比例或层次）' },
      { stage: '出众', goal: '围绕同一风格完成第 2 件系列化作品' },
      { stage: '超越', goal: '挑出代表作，整理成一份可展示的作品集' },
    ],
  },
  {
    id: 'express',
    name: '表达与写作',
    tagline: '写作、讲故事、复盘或演讲，把观点讲得清晰动人',
    quickIdeas: ['用 3 句话写清今天的核心收获', '完成一段清晰的结构化表达'],
    keywords: ['写', '写作', '故事', '日记', '复盘', '总结', '演讲', '表达', '英语', '口语', '播客', '文章', '笔记', '剧本', '沟通', '音乐', '吉他', '钢琴', 'write'],
    subNiches: [
      { name: '结构化写作与洞察', words: ['写', '写作', '文章', '复盘', '总结', '笔记', '日记', 'write'] },
      { name: '口头叙事与艺术表达', words: ['故事', '演讲', '口语', '播客', '沟通', '剧本', '音乐', '吉他', '钢琴'] },
    ],
    frontier: {
      era: CURRENT_ERA_VERSION,
      direction: '原创真实洞察 · 跨媒介叙事与清晰影响力',
      why: '套话式文本已泛滥，具备一手真实体验、锋利判断与简练结构的个人表达反而更有穿透力。',
      stretchPrompt: '删掉空洞套话，加入 1 个只有你亲身经历过的具体细节或反直觉观察',
    },
    ladder: [
      { stage: '萌芽', goal: '用 3 句简洁的话记录今天最有价值的发现' },
      { stage: '拿手', goal: '为这段表达补充 1 个具体例子或类比' },
      { stage: '出众', goal: '流畅复述或改写，让陌生人一眼看懂' },
      { stage: '超越', goal: '沉淀出一篇可以真正帮到他人的清晰指南' },
    ],
  },
  {
    id: 'explore',
    name: '阅读与探索',
    tagline: '阅读、查资料、研究新领域，持续发现底层规律',
    quickIdeas: ['专注阅读 15 分钟并记下要点', '查清一个一直好奇的问题'],
    keywords: ['看书', '阅读', '书', '查资料', '学习', '研究', '课程', '概念', '百科', '探索', '历史', '心理', '论文', '文献', '科学', '自然', 'read', 'study'],
    subNiches: [
      { name: '一手文献与深度研究', words: ['论文', '文献', '研究', '科学', '概念', '查资料', '课程'] },
      { name: '广度阅读与跨界串联', words: ['看书', '阅读', '书', '历史', '心理', '百科', '自然', '探索', 'read'] },
    ],
    frontier: {
      era: CURRENT_ERA_VERSION,
      direction: '跨学科知识图谱 · 一手求证与独立洞见',
      why: '信息获取零门槛的时代，决定上限的不是「读过多少」，而是把不同领域知识交叉串联并独立求证的能力。',
      stretchPrompt: '把今天的新知识与你熟悉的一个旧领域建立 1 条意想不到的连接',
    },
    ladder: [
      { stage: '萌芽', goal: '安静阅读一轮，提炼出 1 个最核心的新认知' },
      { stage: '拿手', goal: '针对刚读的内容追问 1 个「为什么」并求证' },
      { stage: '出众', goal: '把零散知识整理成一张简明的结构导图' },
      { stage: '超越', goal: '结合现实场景，提出属于自己的独立见解' },
    ],
  },
  {
    id: 'body',
    name: '体能与活力',
    tagline: '跑步、球类、力量训练与规律作息，保持充沛状态',
    quickIdeas: ['专注运动 15 分钟激活状态', '按时休整并保证规律睡眠'],
    keywords: ['运动', '跑步', '跳绳', '健身', '休整', '睡眠', '散步', '球', '锻炼', '体能', '瑜伽', '游泳', '骑行', '拉伸', '呼吸', 'health', 'body'],
    subNiches: [
      { name: '耐力与力量突破', words: ['跑步', '跳绳', '健身', '球', '游泳', '骑行', '锻炼', '体能'] },
      { name: '节律修复与身心平衡', words: ['休整', '睡眠', '散步', '瑜伽', '拉伸', '呼吸'] },
    ],
    frontier: {
      era: CURRENT_ERA_VERSION,
      direction: '长期精力架构 · 神经恢复与可持续巅峰状态',
      why: '高强度认知时代，体能与睡眠节律是所有创造力与专注力的底层操作系统。',
      stretchPrompt: '关注心率与恢复质量而非盲目透支，建立可坚持一年的稳定节律',
    },
    ladder: [
      { stage: '萌芽', goal: '专注运动一轮，让身体充分热身与激活' },
      { stage: '拿手', goal: '在动作标准的前提下，比上次略微提升一点' },
      { stage: '出众', goal: '刻意打磨 1 个核心动作的节奏与稳定性' },
      { stage: '超越', goal: '稳定保持节奏，刷新一次个人最佳记录' },
    ],
  },
]);

export const STRENGTH_MICRO_STEPS = Object.freeze({
  create: [
    '先花 2 分钟列出最想做出来的 1 个核心零件或功能',
    '专注 10 分钟做出能运行/能看见的最小成品',
    '最后 3 分钟检查并打磨 1 处最显眼的细节',
  ],
  logic: [
    '先花 2 分钟把题目已知条件和目标写在纸上',
    '专注 10 分钟拆解关键卡点并写出完整推导',
    '最后 3 分钟用自己的话总结 1 条可复用规律',
  ],
  visual: [
    '先花 2 分钟定下主体构图与 2 个主色调',
    '专注 10 分钟快速铺出整体轮廓与层次',
    '最后 3 分钟微调对比度与视觉焦点细节',
  ],
  express: [
    '先花 2 分钟写出最想传达的 1 句核心观点',
    '专注 10 分钟补上 1 个具体例子把观点展开',
    '最后 3 分钟通读一遍，删掉多余词句让表达更利落',
  ],
  explore: [
    '先花 2 分钟写下 1 个本次最想弄懂的问题',
    '专注 10 分钟带着问题精读并圈出关键线索',
    '最后 3 分钟合上资料，用 2 句话复述新收获',
  ],
  body: [
    '先花 2 分钟活动关节，让身体平稳热身',
    '专注 10 分钟按稳定节奏完成核心动作组',
    '最后 3 分钟缓慢拉伸并记录本次体感状态',
  ],
});

export function getMicroStepsForStrength(strengthId) {
  return STRENGTH_MICRO_STEPS[strengthId] || STRENGTH_MICRO_STEPS.create;
}

function assertNonNegativeCount(value, name = 'count') {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new RangeError(`${name} must be a non-negative finite number`);
  }
  return value;
}

export function getStrengthStageIndex(count) {
  const n = assertNonNegativeCount(count, 'count');
  if (n >= 12) return 3;
  if (n >= 6) return 2;
  if (n >= 2) return 1;
  return 0;
}

export function getAutonomyMode(count = 0) {
  const n = assertNonNegativeCount(count, 'count');
  if (n >= 6) {
    return { mode: 'scaffold', label: '可自拟 · 保留步骤', showMicroSteps: true, allowSelfAuthored: true };
  }
  return { mode: 'scaffold', label: '领航助力', showMicroSteps: true, allowSelfAuthored: false };
}

export function detectStagePromotion(prevCount, nextCount) {
  const prev = assertNonNegativeCount(prevCount, 'prevCount');
  const next = assertNonNegativeCount(nextCount, 'nextCount');
  const prevBeyond = prev >= 20;
  const nextBeyond = next >= 20;
  if (!prevBeyond && nextBeyond) {
    return { promoted: true, stageLabel: '突破边界' };
  }
  const prevIdx = getStrengthStageIndex(prev);
  const nextIdx = getStrengthStageIndex(next);
  if (nextIdx > prevIdx) {
    const labels = ['萌芽', '拿手', '出众', '超越'];
    return { promoted: true, stageLabel: labels[nextIdx] || '超越' };
  }
  return { promoted: false, stageLabel: '' };
}

export function applyStrengthProgressForCompletion(profile, strength, { sessionId = '', artifactId = '' } = {}) {
  if (!profile || typeof profile !== 'object') {
    throw new TypeError('profile must be an object');
  }
  if (!strength || typeof strength.id !== 'string' || !strength.id.trim()) {
    return { incremented: false, promoted: false, stageLabel: '', prevCount: 0, nextCount: 0 };
  }
  if (!profile.counts || typeof profile.counts !== 'object') profile.counts = {};
  if (!Array.isArray(profile.countedSessionIds)) profile.countedSessionIds = [];
  const rawPrev = profile.counts[strength.id];
  const prevCount = rawPrev === undefined ? 0 : assertNonNegativeCount(rawPrev, 'profile.counts[strength.id]');
  const dedupKey = String(sessionId || artifactId || '').trim();
  if (dedupKey && profile.countedSessionIds.includes(dedupKey)) {
    return { incremented: false, promoted: false, stageLabel: '', prevCount, nextCount: prevCount };
  }
  const nextCount = prevCount + 1;
  profile.counts[strength.id] = nextCount;
  if (dedupKey) {
    profile.countedSessionIds = [...profile.countedSessionIds, dedupKey].slice(-200);
  }
  const promo = detectStagePromotion(prevCount, nextCount);
  return {
    incremented: true,
    promoted: promo.promoted,
    stageLabel: promo.stageLabel,
    prevCount,
    nextCount,
  };
}

export function revertStrengthProgressForUndo(profile, strengthId, { sessionId = '', artifactId = '' } = {}) {
  if (!profile || typeof profile !== 'object') {
    throw new TypeError('profile must be an object');
  }
  const sid = typeof strengthId === 'string' ? strengthId.trim() : '';
  if (!sid || !profile.counts || typeof profile.counts !== 'object') {
    return { reverted: false, nextCount: 0 };
  }
  const rawPrev = profile.counts[sid];
  const prevCount = rawPrev === undefined ? 0 : assertNonNegativeCount(rawPrev, 'profile.counts[strengthId]');
  const dedupKey = String(sessionId || artifactId || '').trim();
  if (dedupKey) {
    if (!Array.isArray(profile.countedSessionIds) || !profile.countedSessionIds.includes(dedupKey)) {
      return { reverted: false, nextCount: prevCount };
    }
    profile.countedSessionIds = profile.countedSessionIds.filter((x) => x !== dedupKey);
  }
  if (prevCount <= 0) {
    return { reverted: false, nextCount: 0 };
  }
  const nextCount = prevCount - 1;
  profile.counts[sid] = nextCount;
  return { reverted: true, nextCount };
}

const NON_FOCUS_EVIDENCE_TYPES = new Set(['obsidian_import', 'passive_study', 'epiphany', 'external', 'git_commit']);

export function isCountableFocusArtifact(artifact) {
  if (!artifact || typeof artifact !== 'object') return false;
  if (artifact.trustTier === 'self_report' || artifact.trustTier === 'pending_review') return false;
  if (artifact.status === 'revoked' || artifact.status === 'dismissed' || artifact.status === 'pending_review') return false;
  if (NON_FOCUS_EVIDENCE_TYPES.has(artifact.evidenceType)) return false;
  if (artifact.sessionId || artifact.trustTier === 'verified' || artifact.trustTier === 'mastery') return true;
  if (artifact.evidenceType === 'ambient_auto' || artifact.autoSettled) return true;
  return Boolean(artifact.questId && (Number(artifact.durationMin || 0) > 0 || Number(artifact.rewardMin || 0) > 0));
}

export function reconcileUnseenFocusArtifacts(profile, strength, recentArtifacts = []) {
  if (!profile || typeof profile !== 'object') {
    throw new TypeError('profile must be an object');
  }
  if (!strength || typeof strength.id !== 'string' || !strength.id.trim() || !Array.isArray(recentArtifacts)) {
    return { reconciledCount: 0, newlyCounted: [], lastPromo: { promoted: false, stageLabel: '' } };
  }
  const chronological = [...recentArtifacts].reverse();
  const newlyCounted = [];
  let lastPromo = { promoted: false, stageLabel: '' };
  for (const art of chronological) {
    if (!isCountableFocusArtifact(art)) continue;
    const dedupKey = String(art.sessionId || art.id || '').trim();
    if (!dedupKey) continue;
    if (Array.isArray(profile.countedSessionIds) && profile.countedSessionIds.includes(dedupKey)) continue;
    const res = applyStrengthProgressForCompletion(profile, strength, {
      sessionId: art.sessionId || '',
      artifactId: art.id || '',
    });
    if (res.incremented) {
      newlyCounted.push(art);
      if (res.promoted) lastPromo = { promoted: true, stageLabel: res.stageLabel };
    }
  }
  return { reconciledCount: newlyCounted.length, newlyCounted, lastPromo };
}

// StudyGuard 4.3 · 将个人优势建模为「可验证假设」（附证据链、置信度、用户纠偏与反茧房微探索）
// A draft identifies the next missing observation, never an ability score.
function experimentDraft(name,{interest,outputs,transfer}) {
  if (transfer) return {kind:'replicate',reason:'这组陌生变式通过，独立性来自自报；不能推断整个方向。',
    step:'换一份真实材料，先写下同一条判据，再做一个小样。',check:'逐项对照判据，标明哪些步骤借助了提示。'};
  if (outputs) return {kind:'transfer',reason:'有标题相关的确认产物，还不知道换个场景能否复现。',
    step:'从一件作品提取一条验收标准，换个陌生但同难度的例子试一次。',check:'留下新旧两个结果，对照同一标准，分开记录提示和独立部分。'};
  if (interest) return {kind:'output',reason:'有主动投入线索，尚缺可检查的产物。',
    step:'围绕「'+name+'」选个小问题，用 10 分钟做一份能展示的样例。',check:'留下样例和一个可复核的预期结果。'};
  return {kind:'explore',reason:'活动记录不能说明兴趣或能力。',
    step:'用 5 分钟试试「'+name+'」里自己想做的一小步。',check:'留下一个草稿，再问自己：没有要求还愿意继续吗？'};
}

function trialTransfer(t) {
  if (!Array.isArray(t?.attempts)) return 0;
  const [a,b]=t.attempts;
  return t?.support==='supported' && t.attempts.length===2 && a?.passed===true && b?.passed===true &&
    a.artifactId && b.artifactId && a.artifactId!==b.artifactId && a.task===t.challenge &&
    b.task===t.transfer && a.task!==b.task && b.independent===true && b.assistanceLevel==='independent' &&
    b.hintsUsed===false && b.comparable===true && b.unfamiliar===true ? 1 : 0;
}

export function buildStrengthHypotheses(dash, strengthProfile, { nowMs = Date.now(), corrections = strengthProfile?.corrections || {}, trial = null, trials = [trial] } = {}) {
  const discovery = analyzeRealStrengths(dash, strengthProfile, nowMs, {corrections});
  const arts = (dash && Array.isArray(dash.recentArtifacts)) ? dash.recentArtifacts : [];
  const highlights = (strengthProfile && Array.isArray(strengthProfile.highlights)) ? strengthProfile.highlights : [];
  const totalRounds = Object.values((strengthProfile && strengthProfile.counts) || {})
    .reduce((acc, v) => acc + (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : 0), 0);

  const hypotheses = {};
  for (const s of STRENGTH_CATALOG) {
    const score = discovery.scores[s.id] || 0;
    const corr = corrections && corrections[s.id] ? corrections[s.id] : null;
    const evidence = arts
      .filter((a) => a && matchStrengthIds(`${a.title || a.questTitle || ''} ${a.note || ''}`).includes(s.id))
      .slice(0, 5)
      .map((a) => ({ id: a.id || '', title: a.title || a.questTitle || '', tier: (a.receipt && a.receipt.growthScore && a.receipt.growthScore.tier) || a.trustTier || '' }));
    const relHighlights = highlights.filter((h) => h && (h.strengthId === s.id || matchStrengthIds(h.title || '').includes(s.id)));
    const flowCount = relHighlights.filter((h) => h.tag === '忘我投入').length;
    const dutyCount = relHighlights.filter((h) => h.tag === '例行应付').length;
    const flowRatio = (flowCount + dutyCount) > 0 ? Math.round((flowCount / (flowCount + dutyCount)) * 100) / 100 : null;
    const pilot = trials.find(t=>t?.strengthId===s.id && t.phase==='closed' && t.wantsMore===true);
    const signals = {
      rounds: Number.isSafeInteger(strengthProfile?.counts?.[s.id]) ? Math.max(0,strengthProfile.counts[s.id]) : 0,
      interest: relHighlights.filter(h=>h.strengthId===s.id && h.tag==='忘我投入').length + Number(Boolean(pilot)),
      outputs: new Set(arts.filter(a=>a?.status==='verified' && typeof a.id==='string' && a.id.trim() &&
        a.receipt?.output?.confirmed===true && matchStrengthIds(a.title || a.questTitle || '').includes(s.id)).map(a=>a.id)).size,
      transfer: trialTransfer(pilot),
    };
    const muted = ['not_my_strength','downgrade'].includes(corr?.action);
    const draft = muted || (!signals.interest && dutyCount) ? null : experimentDraft(s.name,signals);
    const status = corr?.action==='not_my_strength' ? 'rejected_by_user' :
      (draft && signals.outputs && signals.interest ? 'active' : 'exploring');

    hypotheses[s.id] = {
      id: s.id,
      name: s.name,
      status,
      score,
      confidence:null, signals, draft,
      flowRatio,
      subNiche: (discovery.subNiches && discovery.subNiches[s.id]) || '',
      evidence,
      counterEvidenceCount: dutyCount,
      userCorrection: corr,
      nextExperiment: draft?.step || '',
    };
  }

  const exploreCandidates = STRENGTH_CATALOG
    .filter((s) => hypotheses[s.id].status === 'exploring' && hypotheses[s.id].draft)
    .sort((a, b) => hypotheses[a.id].score - hypotheses[b.id].score);
  const shouldOfferExploration = totalRounds > 0 && totalRounds % 4 === 0 && exploreCandidates.length > 0;

  return {
    hypotheses,
    topActive: Object.values(hypotheses)
      .filter((h) => h.draft && (h.score > 0 || h.signals.interest))
      .sort((a, b) => b.score - a.score)[0] || null,
    shouldOfferExploration,
    exploreSuggestion: exploreCandidates[0] || null,
  };
}

function matchStrengthIds(text) {
  const lower = String(text || '').toLowerCase();
  if (!lower) return [];
  const hits = [];
  for (const s of STRENGTH_CATALOG) {
    if (s.keywords.some((w) => lower.includes(w.toLowerCase()))) {
      hits.push(s.id);
    }
  }
  return hits;
}

function detectSubNiche(strength, texts) {
  if (!strength || !Array.isArray(strength.subNiches) || !texts.length) return '';
  let bestName = '';
  let bestHits = 0;
  for (const niche of strength.subNiches) {
    let hits = 0;
    for (const txt of texts) {
      const lower = txt.toLowerCase();
      if (niche.words.some((w) => lower.includes(w.toLowerCase()))) hits += 1;
    }
    if (hits > bestHits) {
      bestHits = hits;
      bestName = niche.name;
    }
  }
  return bestName;
}

export function timeDecayWeight(isoDate, nowMs = Date.now(), halfLifeDays = 30) {
  if (typeof nowMs !== 'number' || !Number.isFinite(nowMs)) {
    throw new TypeError('nowMs must be a finite number');
  }
  if (typeof halfLifeDays !== 'number' || !Number.isFinite(halfLifeDays) || halfLifeDays <= 0) {
    throw new RangeError('halfLifeDays must be a positive finite number');
  }
  if (!isoDate) return 1.0;
  const ts = typeof isoDate === 'number' ? isoDate : Date.parse(String(isoDate));
  if (!Number.isFinite(ts)) return 1.0;
  const ageDays = Math.max(0, (nowMs - ts) / 86_400_000);
  const decay = 0.5 ** (ageDays / halfLifeDays);
  return Math.max(0.2, Math.round(decay * 1000) / 1000);
}

export function resolveStrengthFrontier(strength, frontierOverrides) {
  const base = (strength && strength.frontier) || {
    era: CURRENT_ERA_VERSION,
    direction: '',
    why: '',
    stretchPrompt: '',
  };
  const custom = frontierOverrides && strength && frontierOverrides[strength.id];
  if (!custom || typeof custom !== 'object') return base;
  return {
    era: typeof custom.era === 'string' && custom.era.trim() ? custom.era.trim() : base.era,
    direction: typeof custom.direction === 'string' && custom.direction.trim() ? custom.direction.trim() : base.direction,
    why: typeof custom.why === 'string' && custom.why.trim() ? custom.why.trim() : base.why,
    stretchPrompt: typeof custom.stretchPrompt === 'string' && custom.stretchPrompt.trim() ? custom.stretchPrompt.trim() : base.stretchPrompt,
  };
}

/**
 * Three-signal strength discovery with 30-day exponential time-decay:
 * 1) Behavioral flow investment (completed artifacts, duration weight * time decay)
 * 2) Subjective flow vs. duty signal (忘我投入 +3.5, 突破进步 +2.5, 例行应付 -1.8, time-decayed)
 * 3) Self-initiated practice rounds
 * Explicitly separates high-frequency drudgery/duty from genuine talent!
 */
export function analyzeRealStrengths(dash, strengthProfile, nowMs = Date.now(), { corrections = null } = {}) {
  const corrMap = (corrections && typeof corrections === 'object')
    ? corrections
    : ((strengthProfile && strengthProfile.corrections && typeof strengthProfile.corrections === 'object') ? strengthProfile.corrections : {});
  const scores = {};
  const dutyPenalty = {};
  const matchedTexts = {};
  for (const s of STRENGTH_CATALOG) {
    scores[s.id] = Number((strengthProfile && strengthProfile.counts && strengthProfile.counts[s.id]) || 0) * 1.6;
    dutyPenalty[s.id] = 0;
    matchedTexts[s.id] = [];
  }

  // Signal 1: Recent completed artifacts weighted by real duration + 30-day time decay
  const arts = (dash && dash.recentArtifacts) || [];
  for (const a of arts) {
    const artTitle = (a && (a.title || a.questTitle)) || '';
    const text = `${artTitle} ${(a && a.note) || ''}`.trim();
    if (!text) continue;
    const durMin = Number((a && (a.durationMin || a.minutes || a.estMin)) || 15);
    const flowWeight = durMin >= 30 ? 2.0 : (durMin >= 20 ? 1.5 : 1.0);
    const recency = timeDecayWeight(a && (a.at || a.ts || a.completedAt || a.createdAt), nowMs);
    for (const id of matchStrengthIds(text)) {
      scores[id] += flowWeight * recency;
      matchedTexts[id].push(text);
    }
  }

  // Active & completed daily/main quests (lighter weight than completed artifacts)
  const doneDaily = ((dash && dash.quests && dash.quests.daily) || []).filter((q) => q && q.doneToday);
  const mainQuests = (dash && dash.quests && dash.quests.main) || [];
  for (const q of [...doneDaily, ...mainQuests]) {
    if (!q || !q.title) continue;
    const w = q.doneToday ? 1.1 : 0.6;
    for (const id of matchStrengthIds(q.title)) {
      scores[id] += w;
      matchedTexts[id].push(String(q.title));
    }
  }

  // Signal 2: Subjective flow vs. duty reflection tags (crucial anti-drudgery filter + time decay!)
  const highlights = (strengthProfile && Array.isArray(strengthProfile.highlights)) ? strengthProfile.highlights : [];
  for (const h of highlights) {
    if (!h) continue;
    const weight = FLOW_FEEDBACK_WEIGHTS[h.tag];
    if (typeof weight !== 'number') continue;
    const recency = timeDecayWeight(h.at, nowMs);
    const targetIds = h.strengthId && scores[h.strengthId] != null
      ? [h.strengthId]
      : matchStrengthIds(h.title || '');
    for (const id of targetIds) {
      scores[id] += weight * recency;
      if (weight < 0) dutyPenalty[id] += Math.abs(weight * recency);
      if (h.title) matchedTexts[id].push(String(h.title));
    }
  }

  const roundedScores = {};
  const subNiches = {};
  for (const s of STRENGTH_CATALOG) {
    roundedScores[s.id] = Math.max(0, Math.round(scores[s.id] * 10) / 10);
    subNiches[s.id] = detectSubNiche(s, matchedTexts[s.id]);
  }

  const ranked = STRENGTH_CATALOG
    .map((s) => {
      const corr = corrMap[s.id];
      const rejected = Boolean(corr && corr.action === 'not_my_strength');
      const downgraded = Boolean(corr && corr.action === 'downgrade');
      const effectiveScore = rejected ? 0 : (downgraded ? Math.round(roundedScores[s.id] * 5) / 10 : roundedScores[s.id]);
      return {
        item: s,
        score: effectiveScore,
        duty: dutyPenalty[s.id],
        subNiche: subNiches[s.id],
        rejected: rejected || downgraded,
      };
    })
    .filter((x) => !x.rejected && x.score > 0)
    .sort((a, b) => b.score - a.score);

  const top = ranked[0] || null;
  const second = ranked[1] || null;
  const confidence = top ? '活动线索，待验证' : '待观察';

  return {
    scores: roundedScores,
    subNiches,
    confidence,
    topDiscovered: top ? top.item : null,
    topSubNiche: top ? top.subNiche : '',
    secondDiscovered: second ? second.item : null,
  };
}

export function buildTranscendenceChallenge(strength, count = 0, highlights = [], recentArtifacts = [], frontierOverrides = null) {
  const safeStrength = strength || STRENGTH_CATALOG[0];
  const frontier = resolveStrengthFrontier(safeStrength, frontierOverrides);
  const n = assertNonNegativeCount(count, 'count');
  const isBeyond = n >= 20;
  const stageIdx = getStrengthStageIndex(n);
  const baseStep = safeStrength.ladder[stageIdx] || safeStrength.ladder[0];
  const latest = Array.isArray(highlights)
    ? highlights.find((h) => h && h.strengthId === safeStrength.id && h.tag !== '例行应付')
    : null;

  // Ground next step in the user's most recent relevant real artifact when available
  const recentMatch = Array.isArray(recentArtifacts)
    ? recentArtifacts.find((a) => a && (a.title || a.questTitle) && matchStrengthIds(a.title || a.questTitle).includes(safeStrength.id))
    : null;
  const anchorTitle = recentMatch ? String(recentMatch.title || recentMatch.questTitle) : '';
  const anchorPrefix = anchorTitle ? `承接「${anchorTitle.slice(0, 16)}」：` : '';

  if (isBeyond) {
    return {
      stageLabel: '突破边界',
      isBeyond: true,
      frontier,
      goal: `【超越级 · 第 ${n + 1} 轮】${anchorPrefix}结合「${frontier.direction}」，自定一个高阶命题并独立完成`,
    };
  }
  if (latest && (latest.tag === '忘我投入' || latest.tag === '有了新创意')) {
    return {
      stageLabel: baseStep.stage,
      isBeyond: false,
      frontier,
      goal: `${anchorPrefix}${baseStep.goal}（${frontier.stretchPrompt}）`,
    };
  }
  if (latest && (latest.tag === '突破进步' || latest.tag === '比上次更顺手')) {
    return {
      stageLabel: baseStep.stage,
      isBeyond: false,
      frontier,
      goal: `${anchorPrefix}${baseStep.goal}（顺势加码：主动提高一点难度或增加一个新约束）`,
    };
  }
  if (latest && latest.tag === '思路更清晰') {
    return {
      stageLabel: baseStep.stage,
      isBeyond: false,
      frontier,
      goal: `${anchorPrefix}${baseStep.goal}（顺势提速：尝试用更简洁的步骤完成）`,
    };
  }
  return {
    stageLabel: baseStep.stage,
    isBeyond: false,
    frontier,
    goal: `${anchorPrefix}${baseStep.goal}`,
  };
}
