// StudyGuard 5.0 · 个人成长伙伴中枢（Companion Engine）
// 将长期记忆、四层真实成长、优势假设、微归因、时代前沿与现实项目统一协作为：
// 1) 真正懂你（连续上下文与 5 个核心自我认知问题）
// 2) 帮你找到方向（可验证的 7 天方向实验 + 一键立项）
// 3) 陪你做出真实成长（成果自动沉淀能力记忆 + 卡点历史破局经验召回）

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { directionExperimentId } from './ui-modules/experiment-next.mjs';
import { buildStrengthHypotheses, STRENGTH_CATALOG } from './ui-modules/strength-engine.mjs';

function greetingForHour(hour) {
  if (hour >= 5 && hour < 12) return '早上好';
  if (hour >= 12 && hour < 18) return '下午好';
  if (hour >= 18 && hour < 23) return '晚上好';
  return '夜深了';
}

function defaultStrengthProfile() {
  return {
    version: 1,
    primaryId: '',
    counts: {},
    highlights: [],
    countedSessionIds: [],
    corrections: {},
    updatedAt: '',
  };
}

export function createCompanionEngine({
  dataDir = '',
  GROWTH,
  MEMORY_STORE,
  PROJECTS,
  STRENGTH_FRONTIER = null,
  PROACTIVE = null,
  EVOLUTION = null,
  aiCall = null,
  nowFn = () => new Date(),
} = {}) {
  if (!GROWTH || typeof GROWTH.getDashboard !== 'function') {
    throw new TypeError('createCompanionEngine requires GROWTH');
  }
  if (!MEMORY_STORE || typeof MEMORY_STORE.listMemories !== 'function') {
    throw new TypeError('createCompanionEngine requires MEMORY_STORE');
  }
  if (!PROJECTS || typeof PROJECTS.listProjects !== 'function') {
    throw new TypeError('createCompanionEngine requires PROJECTS');
  }

  const profileFile = typeof dataDir === 'string' && dataDir.trim()
    ? path.join(dataDir, 'strength-profile.json')
    : '';
  const chatFile = typeof dataDir === 'string' && dataDir.trim()
    ? path.join(dataDir, 'companion-chat.json')
    : '';
  let cachedProfile = loadStrengthProfile();
  let chatHistory = loadChatHistory();

  function loadChatHistory() {
    if (chatFile && existsSync(chatFile)) {
      const parsed = JSON.parse(readFileSync(chatFile, 'utf8'));
      if (parsed && Array.isArray(parsed.messages)) {
        return parsed.messages.slice(-40);
      }
    }
    return [];
  }

  function saveChatHistory() {
    if (!chatFile) return;
    mkdirSync(path.dirname(chatFile), { recursive: true });
    const tmp = `${chatFile}.${process.pid}.${Date.now()}.tmp`;
    writeFileSync(tmp, JSON.stringify({ version: 1, messages: chatHistory.slice(-40), updatedAt: nowFn().toISOString() }, null, 2), 'utf8');
    renameSync(tmp, chatFile);
  }

  function loadStrengthProfile() {
    if (profileFile && existsSync(profileFile)) {
      const parsed = JSON.parse(readFileSync(profileFile, 'utf8'));
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return {
          ...defaultStrengthProfile(),
          ...parsed,
          counts: parsed.counts && typeof parsed.counts === 'object' ? parsed.counts : {},
          highlights: Array.isArray(parsed.highlights) ? parsed.highlights.slice(0, 60) : [],
          countedSessionIds: Array.isArray(parsed.countedSessionIds) ? parsed.countedSessionIds.slice(-200) : [],
          corrections: parsed.corrections && typeof parsed.corrections === 'object' ? parsed.corrections : {},
        };
      }
    }
    return defaultStrengthProfile();
  }

  function saveStrengthProfile(patch = {}) {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
      throw new TypeError('strengthProfile patch must be a plain object');
    }
    const next = {
      ...cachedProfile,
      primaryId: typeof patch.primaryId === 'string' ? patch.primaryId.trim() : cachedProfile.primaryId,
      counts: patch.counts && typeof patch.counts === 'object' && !Array.isArray(patch.counts)
        ? { ...cachedProfile.counts, ...patch.counts }
        : cachedProfile.counts,
      highlights: Array.isArray(patch.highlights) ? patch.highlights.slice(0, 60) : cachedProfile.highlights,
      countedSessionIds: Array.isArray(patch.countedSessionIds)
        ? [...new Set([...cachedProfile.countedSessionIds, ...patch.countedSessionIds.filter((x) => typeof x === 'string' && x.trim())])].slice(-200)
        : cachedProfile.countedSessionIds,
      corrections: patch.corrections && typeof patch.corrections === 'object' && !Array.isArray(patch.corrections)
        ? { ...cachedProfile.corrections, ...patch.corrections }
        : cachedProfile.corrections,
      updatedAt: nowFn().toISOString(),
    };
    cachedProfile = next;
    if (profileFile) {
      mkdirSync(path.dirname(profileFile), { recursive: true });
      const tmp = `${profileFile}.${process.pid}.${Date.now()}.tmp`;
      writeFileSync(tmp, JSON.stringify(cachedProfile, null, 2), 'utf8');
      renameSync(tmp, profileFile);
    }
    return { ok: true, profile: cachedProfile };
  }

  function getStrengthProfile() {
    return cachedProfile;
  }

  function reload() {
    cachedProfile = loadStrengthProfile();
    chatHistory = loadChatHistory();
    return cachedProfile;
  }

  function getChatHistory() {
    return chatHistory.slice(-40);
  }

  function clearChatHistory() {
    chatHistory = [];
    saveChatHistory();
    return { ok: true, history: [] };
  }

  async function chatWithCompanion({ message, cloudConsent = false, nowMs = nowFn().getTime() } = {}) {
    const cleanMsg = typeof message === 'string' ? message.trim().slice(0, 800) : '';
    if (!cleanMsg) throw new TypeError('message must be a non-empty string');
    if (typeof cloudConsent !== 'boolean') throw new TypeError('cloudConsent must be a boolean');
    if (!Number.isFinite(nowMs)) throw new TypeError('nowMs must be a finite timestamp');

    const brief = buildCompanionBrief({ nowMs });
    const memories = MEMORY_STORE.listMemories().items || [];
    const memContext = memories.slice(0, 10).map((m) => {
      const tag = m.provenance === 'user_confirmed' ? '[用户确认]' : (m.provenance === 'evidence_verified' ? '[成果验证]' : '[系统假设]');
      return `${tag}(${m.category}) ${m.summary}`;
    }).join('\n');
    const activeResume = PROJECTS.getActiveResumeContext();
    const projectContext = activeResume
      ? `当前活跃项目：「${activeResume.title}」（进度 ${activeResume.milestoneProgress}，上次进展：${activeResume.lastProgress || '无'}，当前卡点：${activeResume.currentBlocker || '无'}，下一步：${activeResume.nextConcreteStep || '无'}）`
      : '当前暂无立项中的长期项目。';
    const wr = brief.weeklyReview;
    const growthContext = `近7天记录 ${wr.artifactCount} 项，真实产出 ${wr.shippedCount} 项，现实反馈 ${wr.realFeedbackWins} 项，真实成长率 ${wr.realGrowthRatePct}%。`;

    const systemPrompt = [
      '你是 StudyGuard 5.0 个人成长伙伴。你真正了解用户、温和诚实、不鸡汤不催促、不替用户做决定，而是结合真实证据帮用户看清方向与下一步。',
      '回答要求：中文，200字以内，先共情或直指核心，再给 1 条具体可执行的 15-25 分钟小建议。',
      '--- 用户真实上下文 ---',
      growthContext,
      projectContext,
      `最投入假设：${brief.fiveQuestions.enjoyMost.statement}`,
      memContext ? `长期记忆：\n${memContext}` : '长期记忆：暂无',
    ].join('\n');

    const recentTurns = chatHistory.slice(-6).map((m) => ({
      role: m.role === 'assistant' ? 'assistant' : 'user',
      content: m.text,
    }));
    const messages = [
      { role: 'system', content: systemPrompt },
      ...recentTurns,
      { role: 'user', content: cleanMsg },
    ];

    let reply = '';
    let source = 'offline_partner';
    let model = 'offline';
    if (typeof aiCall === 'function') {
      const aiRes = await aiCall(messages, { cloudConsent });
      if (aiRes && typeof aiRes.text === 'string' && aiRes.text.trim()) {
        reply = aiRes.text.trim();
        source = aiRes.local ? 'local_ai' : 'cloud_ai';
        model = String(aiRes.model || '');
      }
    }
    if (!reply) {
      const parts = [brief.opening];
      if (activeResume && activeResume.currentBlocker) {
        parts.push(`针对当前卡点「${activeResume.currentBlocker}」，建议先用 15 分钟做出一个最小可运行验证。`);
      } else if (brief.memoryHint) {
        parts.push(`结合你的历史记录：${brief.memoryHint}。`);
      }
      parts.push(`下一步建议：${brief.nextBestStep.title}（${wr.nextWeekAdvice}）`);
      reply = parts.join(' ');
    }

    const nowIso = new Date(nowMs).toISOString();
    chatHistory.push({ role: 'user', text: cleanMsg, at: nowIso });
    chatHistory.push({ role: 'assistant', text: reply, source, model, at: nowIso });
    chatHistory = chatHistory.slice(-40);
    saveChatHistory();
    return { ok: true, reply, source, model, history: getChatHistory() };
  }

  function syncEvidenceToMemory() {
    const q = GROWTH.loadQuests();
    const existing = MEMORY_STORE.listMemories({ includeForgotten: true }).items || [];
    const existingEvidence = new Set();
    for (const m of existing) {
      for (const eid of m.evidenceIds || []) existingEvidence.add(eid);
    }
    const added = [];
    for (const art of (q.artifacts || []).slice(0, 30)) {
      if (!art || art.status !== 'verified' || !art.id || existingEvidence.has(art.id)) continue;
      const tier = art.receipt && art.receipt.growthScore && art.receipt.growthScore.tier;
      const hasRealFeedback = Boolean(art.realWorldFeedback);
      if (tier !== 'transfer' && !hasRealFeedback) continue;
      const title = art.title || art.questTitle || '';
      if (!title) continue;
      const label = hasRealFeedback ? `（现实反馈：${art.realWorldFeedback.label}）` : '（已在新问题中完成知识迁移）';
      const res = MEMORY_STORE.addMemory({
        category: 'capability',
        provenance: 'evidence_verified',
        summary: `已通过真实产出验证能力：「${title.slice(0, 60)}」${label}`,
        evidenceIds: [art.id],
      });
      if (res && res.ok) {
        added.push(res.item);
        existingEvidence.add(art.id);
      }
    }
    return { ok: true, addedCount: added.length, added };
  }

  function buildCompanionBrief({ strengthProfile = null, corrections = {}, nowMs = nowFn().getTime() } = {}) {
    if (!Number.isFinite(nowMs)) throw new TypeError('nowMs must be a finite timestamp');
    const now = new Date(nowMs);
    const dash = GROWTH.getDashboard({});
    const q = GROWTH.loadQuests();
    const quality = typeof GROWTH.getGrowthQualitySummary === 'function'
      ? GROWTH.getGrowthQualitySummary({ days: 30 })
      : { total: 0, counts: {}, avgScore: 0, realGrowthRatePct: 0 };
    const memList = MEMORY_STORE.listMemories().items || [];
    const activeResume = PROJECTS.getActiveResumeContext();
    const frontierState = STRENGTH_FRONTIER && typeof STRENGTH_FRONTIER.getState === 'function'
      ? STRENGTH_FRONTIER.getState(nowMs)
      : null;

    const safeProfile = strengthProfile && typeof strengthProfile === 'object'
      ? strengthProfile
      : cachedProfile;
    const effectiveCorrections = (corrections && Object.keys(corrections).length > 0)
      ? corrections
      : (safeProfile.corrections || {});
    const hypPack = buildStrengthHypotheses(dash, safeProfile, { nowMs, corrections: effectiveCorrections });
    const hypList = Object.values(hypPack.hypotheses || {});
    // Keyword hits and repetition can suggest a trial, not a demonstrated strength.
    const outputIds = new Set((dash.recentArtifacts || [])
      .filter((a) => a && a.id && a.status === 'verified' && isShippedOutput(a))
      .map((a) => a.id));
    const eligible = hypList.filter((h) => h.status !== 'rejected_by_user' && h.userCorrection?.action !== 'downgrade');
    const sortedActive = eligible
      .filter((h) => h.status === 'active')
      .map((h) => ({ ...h, evidence: h.evidence.filter((e) => outputIds.has(e.id)) }))
      .filter((h) => h.evidence.length > 0)
      .sort((a, b) => b.score - a.score);
    const top1 = sortedActive[0] || null;
    const top2 = sortedActive[1] || null;

    // 统计近期微归因（卡住了 / 累了 / 没兴趣 / 忘我投入 / 例行应付）
    const frictions = (q.frictionTags || []).slice(-30);
    const stuckCount = frictions.filter((f) => f.tag === 'stuck').length;
    const dutyCount = frictions.filter((f) => f.tag === 'duty' || f.tag === 'bored').length;
    const flowCount = frictions.filter((f) => f.tag === 'flow').length;

    // 从长期记忆召回与当前卡点/项目相关的历史有效方法或确认目标
    const confirmedGoals = memList.filter((m) => m.category === 'goal' && m.provenance === 'user_confirmed');
    const patternMemories = memList.filter((m) => m.category === 'pattern');
    const querySeed = (activeResume && (activeResume.currentBlocker || activeResume.title)) || (top1 && top1.name) || '心流';
    const recalled = typeof MEMORY_STORE.searchMemoriesHybrid === 'function'
      ? MEMORY_STORE.searchMemoriesHybrid(querySeed, { limit: 3 })
      : MEMORY_STORE.searchMemories(querySeed, { limit: 3 });

    // 回答 5 个核心自我认知问题（全部标注来源与置信度，不武断贴标签）
    const fiveQuestions = {
      enjoyMost: top1
        ? {
            statement: `近期你在「${top1.name}」留下了可核对的成果。做这类事时，你更容易投入吗？`,
            confidence: top1.confidence,
            evidenceCount: top1.evidence.length,
          }
        : {
            statement: '样本尚在积累中，再完成 2–3 轮专注并顺手打 1 秒感受标签，系统就能更准地识别你真正投入的方向',
            confidence: 0,
            evidenceCount: 0,
          },
      fastestGrowth: {
        statement: quality.total > 0
          ? `近 30 天共完成 ${quality.total} 项记录，其中真实产出/掌握/迁移占比 ${quality.realGrowthRatePct}%（均分 ${quality.avgScore}）`
          : '完成带具体产出或费曼复述的任务后，系统会追踪你进步最快的领域',
        confidence: quality.total >= 5 ? 0.8 : 0.4,
        evidenceCount: quality.total,
      },
      likelyDuty: dutyCount > 0
        ? {
            statement: `近期有 ${dutyCount} 次记录被你标记为「例行应付 / 没兴趣」，系统已降低这类高频事务对优势画像的权重`,
            confidence: 0.75,
            evidenceCount: dutyCount,
          }
        : {
            statement: '暂未发现明显被高频事务掩盖的倾向；若遇到只是被迫完成的任务，可随时标为「例行应付」',
            confidence: 0.5,
            evidenceCount: 0,
          },
      comboPotential: (top1 && top2 && top2.score > 0)
        ? {
            statement: `「${top1.name}」+「${top2.name}」具备跨界组合潜力，可尝试用小项目同时发挥这两项优势`,
            confidence: Math.round(((top1.confidence + top2.confidence) / 2) * 100) / 100,
            evidenceCount: top1.evidence.length + top2.evidence.length,
          }
        : {
            statement: '继续探索第二项兴趣方向，往往能形成最具个人辨识度的复合能力组合',
            confidence: 0.3,
            evidenceCount: 0,
          },
      nextWorthExploring: top1 && frontierState && frontierState.directions && frontierState.directions[top1.id]
        ? {
            statement: `结合 ${frontierState.eraYear} 年时代趋势，下一步可围绕「${frontierState.directions[top1.id].direction}」做一次真实作品实验`,
            confidence: 0.7,
            evidenceCount: top1.evidence.length,
          }
        : {
            statement: '先用 25 分钟做一个小作品，再判断是否值得继续',
            confidence: 0,
            evidenceCount: 0,
          },
    };

    // 生成 1~2 个可一键立项的 7 天方向验证实验
    const directionExperiments = [];
    if (top1) {
      const fDir = (frontierState && frontierState.directions && frontierState.directions[top1.id])
        || (STRENGTH_CATALOG.find((s) => s.id === top1.id) || STRENGTH_CATALOG[0]).frontier;
      directionExperiments.push({
        id: `exp_deepen_${top1.id}`,
        kind: 'deepen',
        strengthId: top1.id,
        title: `7 天实战验证：${fDir.direction.slice(0, 26)}`,
        why: `基于你在「${top1.name}」的 ${top1.evidence.length} 项真实证据，验证是否愿意把这项能力做成现实作品`,
        firstStep: fDir.stretchPrompt || `花 25 分钟搭出「${top1.name}」最小可运行原型`,
      });
    }
    const ex = eligible.filter((h) => h.status === 'exploring').sort((a, b) => a.score - b.score)[0];
    if (ex) {
      directionExperiments.push({
        id: `exp_explore_${ex.id}`,
        kind: 'explore',
        strengthId: ex.id,
        title: `陌生领域微探索：${ex.name}`,
        why: '防止过早被单一标签定型，用 1 次低门槛实验验证潜在新兴趣',
        firstStep: `花 25 分钟完成 1 个「${ex.name}」入门小作品并记录心流感受`,
      });
    }

    // 合成「今天」的一句话伙伴开场白与行动建议
    const greeting = greetingForHour(now.getHours());
    let opening = `${greeting}，一次只推进一件真实有价值的小事就够了。`;
    let nextBestStep = { title: '开始一轮 25 分钟专注', reason: '先建立最小启动惯性', source: 'default' };
    if (activeResume) {
      opening = activeResume.currentBlocker
        ? `${greeting}，项目「${activeResume.title}」上次卡在「${activeResume.currentBlocker}」，今天先拆一个 15 分钟最小切口把它打通。`
        : `${greeting}，项目「${activeResume.title}」已推进 ${activeResume.milestoneProgress}，今天继续把下一步跑通。`;
      nextBestStep = {
        title: activeResume.nextConcreteStep || `继续推进「${activeResume.title}」`,
        reason: activeResume.lastProgress ? `承接上次进展：${activeResume.lastProgress}` : `项目里程碑 ${activeResume.milestoneProgress}`,
        source: 'project',
        projectId: activeResume.projectId,
      };
    } else if (confirmedGoals.length > 0) {
      opening = `${greeting}，围绕你确认的长期目标「${confirmedGoals[0].summary.slice(0, 32)}」，今天推进一个可验证的小成果。`;
      nextBestStep = {
        title: `推进目标：${confirmedGoals[0].summary.slice(0, 36)}`,
        reason: '来自你亲口确认的长期目标记忆',
        source: 'goal_memory',
      };
    } else if (directionExperiments.length > 0) {
      opening = top1
        ? `${greeting}，你在「${top1.name}」有了实际成果，要不要试着再推进一步？`
        : `${greeting}，先试一个 25 分钟的小实验，看看自己是否想继续。`;
      nextBestStep = {
        title: directionExperiments[0].firstStep,
        reason: directionExperiments[0].why,
        source: 'experiment',
      };
    }

    const memoryHint = recalled.length > 0
      ? `${recalled[0].promptTag} ${recalled[0].summary}`
      : (patternMemories[0] ? `[历史规律] ${patternMemories[0].summary}` : '');

    const weeklyReview = buildWeeklyReview({ nowMs, q, quality, activeResume });

    return {
      ok: true,
      version: '5.0',
      generatedAt: now.toISOString(),
      greeting,
      opening,
      memoryHint,
      nextBestStep,
      fiveQuestions,
      directionExperiments,
      weeklyReview,
      signals: {
        realGrowthRatePct: quality.realGrowthRatePct,
        flowCount,
        stuckCount,
        dutyCount,
        confirmedGoalCount: confirmedGoals.length,
        memoryCount: memList.length,
        hasActiveProject: Boolean(activeResume),
        proactiveAvailable: Boolean(PROACTIVE),
        evolutionAvailable: Boolean(EVOLUTION),
      },
    };
  }

  function isShippedOutput(a) {
    const tier = a.receipt?.growthScore?.tier;
    return tier === 'output' || tier === 'mastery' || tier === 'transfer' || Boolean(a.realWorldFeedback);
  }

  function buildWeeklyReview({ nowMs = nowFn().getTime(), q = null, quality = null, activeResume = null } = {}) {
    const quests = q || GROWTH.loadQuests();
    const weekCutoff = nowMs - 7 * 86_400_000;
    const weekArts = (quests.artifacts || []).filter((a) => {
      if (!a || a.status !== 'verified') return false;
      const ts = Date.parse(a.ts || '');
      return !Number.isFinite(ts) || ts >= weekCutoff;
    });
    const shippedTitles = weekArts
      .filter(isShippedOutput)
      .slice(0, 5)
      .map((a) => a.title || a.questTitle || '');
    const realFeedbackWins = weekArts.filter((a) => Boolean(a.realWorldFeedback)).length;
    const weekFrictions = (quests.frictionTags || []).filter((f) => {
      const ts = Date.parse(f.at || '');
      return !Number.isFinite(ts) || ts >= weekCutoff;
    });
    const topFrictionCounts = {};
    for (const f of weekFrictions) {
      topFrictionCounts[f.tag] = (topFrictionCounts[f.tag] || 0) + 1;
    }
    const topFriction = Object.entries(topFrictionCounts).sort((a, b) => b[1] - a[1])[0] || null;
    const frictionAdvice = topFriction && topFriction[0] === 'stuck'
      ? '本周多次遇到卡点，下周建议把首个任务拆到 15 分钟内可跑通的最小版本。'
      : (topFriction && topFriction[0] === 'tired'
        ? '本周疲惫信号偏多，下周优先保睡眠并缩短单轮专注时长至 15–20 分钟。'
        : (activeResume
          ? `下周继续聚焦项目「${activeResume.title}」，推进至下一个可展示里程碑。`
          : '下周挑选 1 个能真正交付给现实使用的小作品，把投入转化为可见成果。'));
    const q7 = quality || (typeof GROWTH.getGrowthQualitySummary === 'function' ? GROWTH.getGrowthQualitySummary({ days: 7 }) : { realGrowthRatePct: 0, avgScore: 0 });
    return {
      periodDays: 7,
      artifactCount: weekArts.length,
      shippedCount: shippedTitles.length,
      shippedTitles,
      realFeedbackWins,
      realGrowthRatePct: q7.realGrowthRatePct || 0,
      avgScore: q7.avgScore || 0,
      topFrictionTag: topFriction ? topFriction[0] : '',
      nextWeekAdvice: frictionAdvice,
    };
  }

  // 3 问「找方向」引导：帮迷茫的用户把模糊感受转化为确认记忆 + 专属 7 天探索实验
  function runDirectionDiscovery({ enjoy = '', avoid = '', dream = '' } = {}) {
    const cleanEnjoy = typeof enjoy === 'string' ? enjoy.trim().slice(0, 200) : '';
    const cleanAvoid = typeof avoid === 'string' ? avoid.trim().slice(0, 200) : '';
    const cleanDream = typeof dream === 'string' ? dream.trim().slice(0, 200) : '';
    if (!cleanEnjoy && !cleanDream) {
      throw new TypeError('please provide at least enjoy or dream to discover a direction');
    }
    const savedMemories = [];
    if (cleanDream) {
      const r = MEMORY_STORE.addMemory({ category: 'goal', provenance: 'user_confirmed', summary: `3个月愿景：${cleanDream}` });
      if (r.ok) savedMemories.push(r.item);
    }
    if (cleanEnjoy) {
      const r = MEMORY_STORE.addMemory({ category: 'preference', provenance: 'user_confirmed', summary: `容易投入的事：${cleanEnjoy}` });
      if (r.ok) savedMemories.push(r.item);
    }
    if (cleanAvoid) {
      const r = MEMORY_STORE.addMemory({ category: 'preference', provenance: 'user_confirmed', summary: `明显抗拒/应付的事：${cleanAvoid}` });
      if (r.ok) savedMemories.push(r.item);
    }
    const combined = `${cleanEnjoy} ${cleanDream}`.toLowerCase();
    const matched = STRENGTH_CATALOG
      .map((s) => ({
        strength: s,
        hits: s.keywords.reduce((acc, kw) => acc + (combined.includes(kw.toLowerCase()) ? 1 : 0), 0),
      }))
      .sort((a, b) => b.hits - a.hits);
    const chosen = (matched[0] && matched[0].hits > 0 ? matched[0].strength : STRENGTH_CATALOG[0]);
    const experiments = [
      {
        id: `exp_discover_${chosen.id}`,
        kind: 'deepen',
        strengthId: chosen.id,
        title: cleanDream ? `7 天原型验证：${cleanDream.slice(0, 28)}` : `7 天方向实验：${chosen.name}`,
        why: cleanEnjoy ? `承接你提到容易投入的事「${cleanEnjoy.slice(0, 32)}」，用现实小作品验证长期兴趣` : chosen.tagline,
        firstStep: `花 25 分钟围绕「${(cleanDream || cleanEnjoy).slice(0, 28)}」做出第一个可运行或可展示的最小版本`,
      },
    ];
    return { ok: true, matchedStrength: chosen, savedMemories, experiments };
  }

  // This path only runs on explicit confirmation. Re-check live state
  // synchronously before the existing project + first task flow; never call
  // the dashboard/brief here (they can sync or distil new evidence).
  function launchDirectionDraft(body) {
    const { title, firstStep, strengthId } = body;
    if (body.draft !== true || body.confirmed !== true ||
        Object.keys(body).sort().join() !== 'confirmed,draft,firstStep,strengthId,title' ||
        !STRENGTH_CATALOG.some(s => s.id === strengthId) ||
        ![title,firstStep].every(s => typeof s === 'string' && s.trim() && s.length <= 100)) {
      return {ok:false,error:'invalid'};
    }
    if (!profileFile) return {ok:false,error:'unavailable'};
    const q = JSON.parse(readFileSync(path.join(dataDir,'quests.json'),'utf8'));
    if (!Array.isArray(q.main)) return {ok:false,error:'unavailable'};
    const blocked = ['downgrade','not_my_strength'].includes(cachedProfile.corrections?.[strengthId]?.action);
    if (blocked || q.activeSession || PROJECTS.listProjects({status:'active'}).projects.length ||
        q.main.some(task => (!task.status || task.status === 'active') &&
          !(task.id === 'main_default_1' && !Number(task.progressCount || 0) && !task.nextStep))) {
      return {ok:false,error:'active'};
    }
    return launchDirectionExperiment({title,firstStep,strengthId}, true);
  }

  function launchDirectionExperiment({ title, strengthId = '', firstStep = '', resumeTarget = '' } = {}, recovery = false) {
    const cleanTitle = typeof title === 'string' ? title.trim().slice(0, 100) : '';
    if (!cleanTitle) throw new TypeError('experiment title must be a non-empty string');
    const step1 = (typeof firstStep === 'string' && firstStep.trim()) || `完成「${cleanTitle}」最小可运行第一步`;
    const createdProj = PROJECTS.createProject({
      title: cleanTitle,
      ...(recovery ? {directionId:directionExperimentId} : {}),
      strengthIds: strengthId ? [String(strengthId)] : [],
      milestones: [step1, '完成可验证核心产出', '获取真实反馈并复盘'],
      resumeTarget: typeof resumeTarget === 'string' ? resumeTarget : '',
    });
    if (!createdProj.ok) return createdProj;
    const task = {
      kind: 'main',
      title: createdProj.project.milestones[0].title,
      projectId: createdProj.project.id,
      milestoneId: createdProj.project.milestones[0].id,
      estMin: 25,
      rewardMin: 15,
      rewardExp: 40,
      resumeTarget: typeof resumeTarget === 'string' ? resumeTarget : '',
    };
    let quest;
    try { quest = GROWTH.createQuest(task); }
    catch (error) {
      if (!recovery) throw error;
      // saveQuests may throw after the file rename. Project + exact milestone
      // IDs are generated for this confirmation; no matching by title alone.
      try {
        const q = JSON.parse(readFileSync(path.join(dataDir,'quests.json'),'utf8'));
        const found = q.main.filter(x => x.projectId === task.projectId && x.milestoneId === task.milestoneId &&
          x.title === task.title && typeof x.id === 'string' && x.status === 'active');
        if (found.length === 1) quest = found[0];
      } catch { /* The existing resume flow can recover once storage is readable. */ }
      if (!quest) return {ok:false,error:'partial'};
    }
    return {ok:true,project:createdProj.project,quest};
  }

  return {
    buildCompanionBrief,
    buildWeeklyReview,
    runDirectionDiscovery,
    launchDirectionExperiment,
    launchDirectionDraft,
    syncEvidenceToMemory,
    getStrengthProfile,
    saveStrengthProfile,
    chatWithCompanion,
    getChatHistory,
    clearChatHistory,
    reload,
  };
}
