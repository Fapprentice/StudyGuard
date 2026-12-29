import { verifiedWatchSleepHours } from './watch.mjs';
import { dayOf } from './validtime.mjs';
import { FEYNMAN_LIMIT } from './quota2.mjs';
import path from 'node:path';
import { computeCausalInsights, gradeFeynmanOffline } from './causal-insights.mjs';
import {
  draftStudyNoteFromContext,
  explainSelectionToNote,
  extractVisionNote,
  generateFeynmanQuiz,
  generatePersonaBriefing,
  generateRelapseIcebreaker,
  gradeFeynmanAnswer,
  transcribeLocalAudio,
} from './local-ai.mjs';
import { sendJson } from './http-utils.mjs';

export function isPathInsideVault(vaultPath, targetPath) {
  const relative = path.relative(path.resolve(vaultPath), path.resolve(targetPath));
  return relative !== '' && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

export async function handleAiRoutes(req, res, {
  url, port, cors, originOk, tokenOk, readBody, emitSystemPulse,
  AGENT, OBSIDIAN, HEALTH, GROWTH, QUOTA2, ACTIVITY, WATCH, LOCAL_AI_RUNTIME = null,
  getAiModelCfg, getCloudModelCfg = null, aiDispatch = null, isAiPluginActive = null, quotaAudit,
}) {
  const aiActive = () => (typeof isAiPluginActive === 'function' ? isAiPluginActive() : true);
  const sendAiDisabled = () => sendJson(res, 503, {
    ok: false,
    error: 'plugin_disabled',
    pluginId: 'ai-engine',
    msg: '能力插件「多引擎 AI 与本地模型」当前已关闭，请在插件管理中启用。',
  }, cors);
  const hasModel = (mcfg) => Boolean(mcfg && (mcfg.local || mcfg.apiKey) && mcfg.baseUrl && mcfg.model);
  const canUseAi = (mcfg) => hasModel(mcfg) || Boolean(aiDispatch && aiDispatch.isAvailable({ scope: 'modules', localCfg: mcfg, isActive: aiActive }));
  const fetchOpts = (deep = false) => (aiDispatch ? { fetchPost: aiDispatch.createFetchPost({ scope: 'modules', deep, isActive: aiActive }) } : undefined);

  // 1) 多模态识图入库 Obsidian
  if (url === '/api/ai/vision-note' && req.method === 'POST') {
    if (!originOk(req, port) && !tokenOk(req, AGENT.lanToken)) return sendJson(res, 403, { ok: false, msg: '需要本机调用或 Bearer Token' }, cors);
    const body = await readBody(req, 8 * 1024 * 1024);
    if (!aiActive()) return sendAiDisabled();
    const localMcfg = typeof getAiModelCfg === 'function' ? getAiModelCfg() : null;
    const cloudMcfg = typeof getCloudModelCfg === 'function' ? getCloudModelCfg() : null;
    const preferCloudVision = body.useCloud !== false && cloudMcfg && !cloudMcfg.local && cloudMcfg.apiKey && cloudMcfg.baseUrl && cloudMcfg.model;
    const mcfg = preferCloudVision ? cloudMcfg : localMcfg;
    const useDispatch = !preferCloudVision && Boolean(aiDispatch && body.useCloud !== false);
    if (!hasModel(mcfg) && !(useDispatch && canUseAi(mcfg))) {
      return sendJson(res, 400, { ok: false, error: '未配置可用的本地/云端多模态模型' }, cors);
    }
    try {
      const ext = await extractVisionNote(mcfg, {
        imageDataUrl: body.imageDataUrl || '',
        hint: body.hint || '',
        folder: body.folder || '视觉摘录',
      }, useDispatch ? fetchOpts(false) : undefined);
      if (!ext.ok) return sendJson(res, 400, ext, cors);

      let written = null;
      if (OBSIDIAN && typeof OBSIDIAN.writeVaultNote === 'function') {
        written = OBSIDIAN.writeVaultNote({
          folder: ext.folder,
          title: ext.title,
          markdown: ext.markdown,
          tags: ext.tags,
        });
      }
      const up = GROWTH.upsertExternalArtifact({
        obsidianRelPath: written && written.ok ? written.relPath : '',
        title: ext.title,
        note: `${ext.summary}\n\n${ext.markdown}`.slice(0, 1800),
        tags: ext.tags,
        source: 'obsidian',
      });
      if (up && up.ok && up.artifact) {
        GROWTH.setArtifactQuiz(up.artifact.id, { quizQuestion: ext.quizQuestion });
        GROWTH.addAttributeExp(up.artifact.attrId || 'cognition', 30, `多模态识图沉淀：${ext.title}`);
        if (QUOTA2 && typeof QUOTA2.addEarned === 'function') {
          const got = QUOTA2.addEarned(10, { eventId: `vision_note:${up.artifact.id}`, source: 'vision_note' });
          if (got > 0 && typeof quotaAudit === 'function') quotaAudit('earn_quest', got, `识图入库：${ext.title}`);
        }
      }
      if (OBSIDIAN && typeof OBSIDIAN.syncNow === 'function') {
        OBSIDIAN.syncNow({ reason: 'vision_note' }).catch(() => {});
      }
      emitSystemPulse('vision_note', `识图沉淀「${ext.title}」已写入 Obsidian 并加入费曼复习队列（+30 EXP · +10 分）`, { priority: 'low' });
      return sendJson(res, 200, {
        ok: true,
        note: ext,
        written,
        artifactId: up && up.artifact ? up.artifact.id : '',
      }, cors);
    } catch (e) {
      return sendJson(res, 500, { ok: false, error: e.message || String(e) }, cors);
    }
  }

  // 2) AI 费曼考官（出题 + 批改）
  if (url === '/api/ai/feynman/quiz' && req.method === 'POST') {
    if (!originOk(req, port)) return sendJson(res, 403, { ok: false, msg: '只接受本机调用' }, cors);
    const body = await readBody(req);
    if (!aiActive()) return sendAiDisabled();
    const artifactId = String(body.artifactId || '').trim();
    const force = !!body.force;
    const q = GROWTH.loadQuests();
    const art = (q.artifacts || []).find((a) => a && a.id === artifactId);
    if (!art) return sendJson(res, 404, { ok: false, error: '未找到对应成果卡片' }, cors);
    if (!force && art.quizQuestion) {
      return sendJson(res, 200, {
        ok: true,
        cached: true,
        artifactId: art.id,
        title: art.questTitle,
        question: art.quizQuestion,
        checkpoints: art.quizCheckpoints || [],
      }, cors);
    }
    const mcfg = typeof getAiModelCfg === 'function' ? getAiModelCfg() : null;
    if (!canUseAi(mcfg)) return sendJson(res, 400, { ok: false, error: '本地模型未就绪' }, cors);
    try {
      const qz = await generateFeynmanQuiz(mcfg, { title: art.questTitle, note: art.note }, fetchOpts(false));
      if (!qz.ok) return sendJson(res, 400, qz, cors);
      GROWTH.setArtifactQuiz(art.id, { quizQuestion: qz.question, quizCheckpoints: qz.checkpoints });
      return sendJson(res, 200, {
        ok: true,
        cached: false,
        artifactId: art.id,
        title: art.questTitle,
        question: qz.question,
        checkpoints: qz.checkpoints,
      }, cors);
    } catch (e) {
      return sendJson(res, 500, { ok: false, error: e.message || String(e) }, cors);
    }
  }

  if (url === '/api/ai/feynman/grade' && req.method === 'POST') {
    if (!originOk(req, port)) return sendJson(res, 403, { ok: false, msg: '只接受本机调用' }, cors);
    const body = await readBody(req);
    if (!aiActive()) return sendAiDisabled();
    const artifactId = String(body.artifactId || '').trim();
    const answer = String(body.answer || '').trim();
    const q = GROWTH.loadQuests();
    const art = (q.artifacts || []).find((a) => a && a.id === artifactId);
    if (!art) return sendJson(res, 404, { ok: false, error: '未找到对应成果卡片' }, cors);
    const mcfg = typeof getAiModelCfg === 'function' ? getAiModelCfg() : null;
    if (!canUseAi(mcfg)) return sendJson(res, 400, { ok: false, error: '本地模型未就绪' }, cors);
    try {
      const grade = await gradeFeynmanAnswer(mcfg, {
        title: art.questTitle,
        note: art.note,
        question: String(body.question || art.quizQuestion || ''),
        checkpoints: Array.isArray(art.quizCheckpoints) ? art.quizCheckpoints : [],
        userAnswer: answer,
      }, fetchOpts(false));
      if (!grade.ok) return sendJson(res, 400, grade, cors);
      const recall = GROWTH.completeRecall(art.id, { remembered: grade.passed });
      if (recall && recall.ok && recall.rewardMin > 0 && QUOTA2 && typeof QUOTA2.addEarned === 'function') {
        const got = QUOTA2.addEarned(recall.rewardMin, { eventId: `feynman_grade:${art.id}:${Date.now()}`, source: 'feynman_recall' });
        if (got > 0 && typeof quotaAudit === 'function') quotaAudit('earn_quest', got, `AI 费曼批改通过：${art.questTitle}`);
      }
      emitSystemPulse('feynman_grade', grade.passed ? `费曼考官判过「${art.questTitle}」（${grade.score} 分）` : '', { priority: 'low' });
      return sendJson(res, 200, { ok: true, grade, recall }, cors);
    } catch (e) {
      return sendJson(res, 500, { ok: false, error: e.message || String(e) }, cors);
    }
  }

  // 3) 费曼考题换娱乐（每日上限 4 次，支持 AI + 离线双兜底）
  if (url === '/api/ai/feynman/unlock-candidate' && req.method === 'GET') {
    if (!originOk(req, port) && !tokenOk(req, AGENT.token) && !tokenOk(req, AGENT.lanToken)) {
      return sendJson(res, 403, { ok: false, msg: '需要本机调用或 Bearer Token' }, cors);
    }
    const u = new URL(req.url, 'http://127.0.0.1');
    const forceRefresh = u.searchParams.get('refresh') === '1';
    const skipId = String(u.searchParams.get('skipId') || '').trim();
    const q = GROWTH.loadQuests();
    const candidates = (q.artifacts || [])
      .filter((a) => a && a.status === 'verified' && String(a.note || '').trim().length >= 12)
      .sort((a, b) => {
        const aDue = a.nextRecallAt && Date.parse(a.nextRecallAt) <= Date.now() ? 1 : 0;
        const bDue = b.nextRecallAt && Date.parse(b.nextRecallAt) <= Date.now() ? 1 : 0;
        if (aDue !== bDue) return bDue - aDue;
        return Date.parse(b.createdAt || 0) - Date.parse(a.createdAt || 0);
      });
    const pick = (skipId && candidates.length > 1)
      ? (candidates.find((a) => a.id !== skipId) || candidates[0])
      : candidates[0];
    if (!pick) {
      return sendJson(res, 200, {
        ok: false,
        empty: true,
        error: '暂无可用于费曼解锁的学习成果或 Obsidian 笔记，先沉淀一条笔记吧。',
      }, cors);
    }
    const activeMain = (q.main || []).find((m) => m && m.status !== 'done') || (q.main || [])[0] || null;
    const activeTrial = (q.trials || []).find((t) => t && t.status === 'active') || null;
    const progressParts = [];
    if (activeMain && activeMain.title) {
      progressParts.push(`当前主线：${activeMain.title}${activeMain.lastTrace ? `（最近进展：${activeMain.lastTrace}）` : ''}`);
    }
    if (activeTrial && activeTrial.title) {
      progressParts.push(`当前阶段试炼：${activeTrial.title}`);
    }
    const progressContext = progressParts.join('\n');

    let question = pick.quizQuestion || '';
    let checkpoints = Array.isArray(pick.quizCheckpoints) ? pick.quizCheckpoints : [];
    let generatedByAi = false;

    const mcfg = typeof getAiModelCfg === 'function' ? getAiModelCfg() : null;
    if (canUseAi(mcfg) && (forceRefresh || !pick.quizContextualized)) {
      try {
        const qz = await generateFeynmanQuiz(mcfg, {
          title: pick.questTitle,
          note: pick.note,
          progressContext,
        }, fetchOpts(false));
        if (qz && qz.ok && qz.question) {
          question = qz.question;
          checkpoints = Array.isArray(qz.checkpoints) ? qz.checkpoints : checkpoints;
          generatedByAi = true;
          GROWTH.setArtifactQuiz(pick.id, {
            quizQuestion: question,
            quizCheckpoints: checkpoints,
            quizContextualized: true,
          });
        }
      } catch (error) {
        console.warn(`[feynman] contextual quiz generation failed: ${error.message}`);
      }
    }

    if (!question) {
      question = activeMain && activeMain.title
        ? `结合你当前正在推进的「${activeMain.title}」，请用大白话说明如何把「${pick.questTitle}」里的核心方法直接应用到眼前的实际问题中：`
        : `请用自己的大白话解释「${pick.questTitle}」的核心原理或最关键的 2 个要点：`;
    }

    return sendJson(res, 200, {
      ok: true,
      artifactId: pick.id,
      title: pick.questTitle,
      source: pick.source || 'quest',
      contextMainTitle: (activeMain && activeMain.title) || '',
      generatedByAi,
      question,
      checkpoints,
      rewardMin: 10,
      dailyLimit: FEYNMAN_LIMIT,
    }, cors);
  }

  if (url === '/api/ai/feynman/unlock' && req.method === 'POST') {
    if (!originOk(req, port) && !tokenOk(req, AGENT.token) && !tokenOk(req, AGENT.lanToken)) {
      return sendJson(res, 403, { ok: false, msg: '需要本机调用或 Bearer Token' }, cors);
    }
    const body = await readBody(req);
    if (!aiActive()) return sendAiDisabled();
    const artifactId = String((body && body.artifactId) || '').trim();
    const answer = String((body && (body.answer || body.userAnswer)) || '').trim();
    const rewardMin = 10;

    const q = GROWTH.loadQuests();
    const art = artifactId
      ? (q.artifacts || []).find((a) => a && a.id === artifactId && a.status === 'verified')
      : (q.artifacts || []).find((a) => a && a.status === 'verified' && String(a.note || '').trim().length >= 12);
    if (!art) return sendJson(res, 404, { ok: false, error: '未找到对应学习成果卡片' }, cors);

    if (QUOTA2.feynmanCount() >= FEYNMAN_LIMIT) {
      return sendJson(res, 429, { ok: false, error: '今日「费曼考题换娱乐」已达上限（4/4 次），请通过推进主线获取额度。' }, cors);
    }

    const mcfg = typeof getAiModelCfg === 'function' ? getAiModelCfg() : null;
    let grade = null;
    if (canUseAi(mcfg)) {
      try {
        grade = await gradeFeynmanAnswer(mcfg, {
          title: art.questTitle,
          note: art.note,
          question: String((body && body.question) || art.quizQuestion || ''),
          checkpoints: Array.isArray(art.quizCheckpoints) ? art.quizCheckpoints : [],
          userAnswer: answer,
        }, fetchOpts(false));
      } catch (error) {
        console.warn('[feynman] using offline grading:', error.message);
      }
    }
    if (!grade) {
      grade = gradeFeynmanOffline({
        title: art.questTitle,
        note: art.note,
        checkpoints: Array.isArray(art.quizCheckpoints) ? art.quizCheckpoints : [],
        userAnswer: answer,
      });
    }
    if (!grade.ok) return sendJson(res, 400, grade, cors);

    const current = GROWTH.loadQuests().artifacts.find(a => a.id === art.id);
    if (!current || current.status !== 'verified' || current.note !== art.note) {
      return sendJson(res, 409, { ok: false, error: '成果已变更，请重新选题' }, cors);
    }
    let unlockedMin = 0;
    let recall = null;
    if (Array.isArray(grade.missing) && grade.missing.length && typeof GROWTH.recordArtifactMissedCheckpoints === 'function') {
      GROWTH.recordArtifactMissedCheckpoints(art.id, grade.missing);
    }
    const usedBeforeCredit = QUOTA2.feynmanCount();
    if (grade.passed && usedBeforeCredit >= FEYNMAN_LIMIT) {
      return sendJson(res, 429, { ok: false, error: '今日「费曼考题换娱乐」已达上限（4/4 次），请通过推进主线获取额度。' }, cors);
    }
    if (grade.passed) {
      recall = GROWTH.completeRecall(art.id, { remembered: true });
      if (!recall.ok) return sendJson(res, 409, { ok: false, error: recall.error }, cors);
      unlockedMin = QUOTA2.addEarned(rewardMin, {
        eventId: ['feynman_unlock', art.id, dayOf(), usedBeforeCredit + 1].join(':'),
        source: 'feynman_unlock',
      });
      if (unlockedMin !== rewardMin) {
        return sendJson(res, 503, { ok: false, passed: true, unlockedMin, error: '核验通过，额度未到账，请重试' }, cors);
      }
      if (typeof quotaAudit === 'function') quotaAudit('earn_quest', unlockedMin, '费曼考题解锁娱乐：' + art.questTitle);
      GROWTH.addAttributeExp(art.attrId || 'focus', 20, `费曼考题解锁通关：${art.questTitle}`);
      emitSystemPulse('feynman_unlock', `费曼解锁通关「${art.questTitle}」（${grade.score}分）→ 已放行 +${unlockedMin} 分钟娱乐额度`, { priority: 'high' });
      if (WATCH && typeof WATCH.publishQuota === 'function') WATCH.publishQuota(QUOTA2).catch((error) => HEALTH.recordError('watch', error, '手表额度发布'));
    }
    return sendJson(res, 200, {
      ok: true,
      passed: !!grade.passed,
      grade,
      recall,
      unlockedMin,
      remainingToday: FEYNMAN_LIMIT - QUOTA2.feynmanCount(),
    }, cors);
  }

  // 4) 跨周因果洞察（纯离线统计）
  if (url === '/api/growth/causal-insights' && req.method === 'GET') {
    return sendJson(res, 200, computeCausalInsights({
      daily: ACTIVITY ? ACTIVITY.recent(14) : [],
    }), cors);
  }

  // 5) 浏览器划词大白话拆解 + 写入 Obsidian
  if (url === '/api/ai/explain-selection' && req.method === 'POST') {
    const reqOrigin = String((req.headers && req.headers.origin) || '');
    const extId = String(process.env.STUDYGUARD_EXTENSION_ID || '').trim();
    const allowedExtOrigin = String(process.env.STUDYGUARD_EXTENSION_ORIGIN || '').trim() || (extId ? `chrome-extension://${extId}` : '');
    const isBrowserExt = /^chrome-extension:\/\/[a-z]{16,40}$/i.test(reqOrigin) && reqOrigin === allowedExtOrigin;
    if (!originOk(req, port) && !isBrowserExt && !tokenOk(req, AGENT.token)) {
      return sendJson(res, 403, { ok: false, msg: '仅接受本机或浏览器扩展调用' }, cors);
    }
    const body = await readBody(req);
    if (!aiActive()) return sendAiDisabled();
    const mcfg = typeof getAiModelCfg === 'function' ? getAiModelCfg() : null;
    if (!canUseAi(mcfg)) return sendJson(res, 400, { ok: false, error: '本地模型未就绪' }, cors);
    try {
      const r = await explainSelectionToNote(mcfg, {
        selectionText: String((body && body.selectionText) || ''),
        pageTitle: String((body && body.pageTitle) || ''),
        pageUrl: String((body && body.pageUrl) || ''),
      }, fetchOpts(false));
      if (!r.ok) return sendJson(res, 400, r, cors);
      let committed = null;
      if (body && body.commit) {
        let written = null;
        if (OBSIDIAN && typeof OBSIDIAN.writeVaultNote === 'function') {
          written = OBSIDIAN.writeVaultNote({
            folder: '网页伴读',
            title: r.title,
            markdown: r.markdown,
            tags: r.tags,
          });
        }
        const up = GROWTH.upsertExternalArtifact({
          obsidianRelPath: written && written.ok ? written.relPath : '',
          title: r.title,
          note: `${r.plainExplain}\n\n${r.markdown}`.slice(0, 1800),
          tags: r.tags,
          source: 'obsidian',
        });
        if (up && up.ok && up.artifact) {
          GROWTH.setArtifactQuiz(up.artifact.id, { quizQuestion: r.quizQuestion });
          GROWTH.addAttributeExp(up.artifact.attrId || 'focus', 15, `网页划词拆解入库：${r.title}`);
        }
        committed = { written, artifactId: up && up.artifact ? up.artifact.id : '' };
        emitSystemPulse('explain_selection', `网页划词《${r.title}》已拆成大白话写入 Obsidian 并加入费曼复习`, { priority: 'low' });
      }
      return sendJson(res, 200, { ok: true, note: r, committed }, cors);
    } catch (e) {
      return sendJson(res, 500, { ok: false, error: e.message || String(e) }, cors);
    }
  }

  // 6) 自动沉淀笔记 / 简报 / 2 分钟破冰微步
  if (url === '/api/ai/auto-draft' && req.method === 'POST') {
    if (!originOk(req, port)) return sendJson(res, 403, { ok: false, msg: '只接受本机调用' }, cors);
    const body = await readBody(req);
    if (!aiActive()) return sendAiDisabled();
    const mcfg = typeof getAiModelCfg === 'function' ? getAiModelCfg() : null;
    if (!canUseAi(mcfg)) return sendJson(res, 400, { ok: false, error: '本地模型未就绪' }, cors);
    const q = GROWTH.loadQuests();
    const activeMain = (q.main || []).find((m) => m && m.status !== 'done') || (q.main || [])[0] || null;
    const recentPages = Array.isArray(body && body.recentPages) ? body.recentPages : [];
    try {
      const draft = await draftStudyNoteFromContext(mcfg, {
        mainTitle: String((body && body.mainTitle) || (activeMain && activeMain.title) || ''),
        lastTrace: String((body && body.lastTrace) || (activeMain && activeMain.lastTrace) || ''),
        recentPages,
        durationMin: Number((body && body.durationMin) || 25) || 25,
      }, fetchOpts(false));
      let committed = null;
      if (body && body.commit && draft.ok) {
        let written = null;
        if (OBSIDIAN && typeof OBSIDIAN.writeVaultNote === 'function') {
          written = OBSIDIAN.writeVaultNote({
            folder: '自动沉淀',
            title: draft.title,
            markdown: draft.markdown,
            tags: draft.tags,
          });
        }
        const up = GROWTH.upsertExternalArtifact({
          obsidianRelPath: written && written.ok ? written.relPath : '',
          title: draft.title,
          note: `${draft.summary}\n\n${draft.markdown}`.slice(0, 1800),
          tags: draft.tags,
          source: 'obsidian',
        });
        if (up && up.ok && up.artifact) {
          GROWTH.setArtifactQuiz(up.artifact.id, { quizQuestion: draft.quizQuestion });
        }
        committed = { written, artifactId: up && up.artifact ? up.artifact.id : '' };
        emitSystemPulse('auto_draft', `自动沉淀「${draft.title}」已写入 Obsidian 并加入费曼复习队列`, { priority: 'low' });
      }
      return sendJson(res, 200, { ok: true, draft, committed }, cors);
    } catch (e) {
      return sendJson(res, 500, { ok: false, error: e.message || String(e) }, cors);
    }
  }

  if (url === '/api/ai/briefing' && req.method === 'POST') {
    if (!originOk(req, port)) return sendJson(res, 403, { ok: false, msg: '只接受本机调用' }, cors);
    const body = await readBody(req);
    if (!aiActive()) return sendAiDisabled();
    const mcfg = typeof getAiModelCfg === 'function' ? getAiModelCfg() : null;
    if (!canUseAi(mcfg)) return sendJson(res, 400, { ok: false, error: '本地模型未就绪' }, cors);
    const profile = GROWTH.getProfile();
    const q = GROWTH.loadQuests();
    const activeMain = (q.main || []).find((m) => m && m.status !== 'done') || (q.main || [])[0] || null;
    const qSum = QUOTA2.summary() || {};
    const wSt = WATCH && typeof WATCH.status === 'function' ? WATCH.status() : {};
    const today = ACTIVITY?.recent(1)[0];
    const hour = new Date().getHours();
    const stage = String((body && body.stage) || (hour < 11 ? 'morning' : (hour >= 20 ? 'evening' : 'progress')));
    try {
      const r = await generatePersonaBriefing(mcfg, {
        persona: profile.persona || {},
        stage,
        mainTitle: (activeMain && activeMain.title) || '',
        sleepHours: verifiedWatchSleepHours(wSt),
        vitalLabel: (wSt.hostVitalState && wSt.hostVitalState.label) || '平稳',
        studyMinToday: today?.validSec == null ? null : Math.round(today.validSec / 60),
        remainMin: Math.round(Number(qSum.remainMin || 0)),
        ambientLux: null,
        recentArtifacts: (q.artifacts || []).slice(0, 4),
      }, fetchOpts(false));
      return sendJson(res, 200, r, cors);
    } catch (e) {
      return sendJson(res, 500, { ok: false, error: e.message || String(e) }, cors);
    }
  }

  if (url === '/api/ai/icebreaker' && req.method === 'POST') {
    if (!originOk(req, port) && !tokenOk(req, AGENT.lanToken)) {
      return sendJson(res, 403, { ok: false, msg: '需要本机调用或 Bearer Token' }, cors);
    }
    const body = await readBody(req);
    if (!aiActive()) return sendAiDisabled();
    const mcfg = typeof getAiModelCfg === 'function' ? getAiModelCfg() : null;
    const q = GROWTH.loadQuests();
    const activeMain = (q.main || []).find((m) => m && m.status !== 'done') || (q.main || [])[0] || null;
    const qSum = QUOTA2.summary() || {};
    const siteName = String((body && body.siteName) || '娱乐站点').slice(0, 40);
    if (!canUseAi(mcfg)) {
      return sendJson(res, 200, {
        ok: true,
        offline: true,
        contextual: true,
        nudge: `若你此刻正在访问${siteName}且想回到主线：先停 10 秒，想想是否有一个小卡点挡住了「${(activeMain && activeMain.title) || '当前任务'}」。`,
        microStep: '回来只写 1 行进展或列出 1 个卡点，2 分钟后想休息再走。',
      }, cors);
    }
    try {
      const r = await generateRelapseIcebreaker(mcfg, {
        mainTitle: (activeMain && activeMain.title) || '',
        lastTrace: (activeMain && activeMain.lastTrace) || '',
        siteName,
        remainMin: Math.round(Number(qSum.remainMin || 0)),
      }, fetchOpts(false));
      return sendJson(res, 200, r, cors);
    } catch (e) {
      return sendJson(res, 500, { ok: false, error: e.message || String(e) }, cors);
    }
  }

  // 7) 本地 AI 运行时管理
  if (url === '/api/ai/runtime/status' && req.method === 'GET') {
    if (!originOk(req, port)) return sendJson(res, 403, { ok: false, msg: '只接受本机调用' }, cors);
    if (!LOCAL_AI_RUNTIME) return sendJson(res, 503, { ok: false, error: 'local AI runtime unavailable' }, cors);
    const mcfg = typeof getAiModelCfg === 'function' ? getAiModelCfg() : null;
    const status = await LOCAL_AI_RUNTIME.getStatus(mcfg);
    return sendJson(res, 200, status, cors);
  }

  if (url === '/api/ai/runtime/config' && req.method === 'POST') {
    if (!originOk(req, port)) return sendJson(res, 403, { ok: false, msg: '只接受本机调用' }, cors);
    if (!LOCAL_AI_RUNTIME) return sendJson(res, 503, { ok: false, error: 'local AI runtime unavailable' }, cors);
    const body = await readBody(req);
    if (!aiActive()) return sendAiDisabled();
    try {
      const saved = LOCAL_AI_RUNTIME.saveRuntimeConfig({
        executable: body && body.executable,
        args: (body && body.args) ?? [],
        cwd: (body && body.cwd) ?? '',
      });
      return sendJson(res, 200, saved, cors);
    } catch (e) {
      return sendJson(res, 400, { ok: false, error: e.message || String(e) }, cors);
    }
  }

  if (url === '/api/ai/runtime/start' && req.method === 'POST') {
    if (!originOk(req, port)) return sendJson(res, 403, { ok: false, msg: '只接受本机调用' }, cors);
    if (!LOCAL_AI_RUNTIME) return sendJson(res, 503, { ok: false, error: 'local AI runtime unavailable' }, cors);
    const body = await readBody(req);
    if (!aiActive()) return sendAiDisabled();
    const mcfg = typeof getAiModelCfg === 'function' ? getAiModelCfg() : null;
    try {
      const override = body && typeof body.executable === 'string' && body.executable.trim()
        ? { executable: body.executable, args: body.args ?? [], cwd: body.cwd ?? '' }
        : null;
      const result = await LOCAL_AI_RUNTIME.start(mcfg, override, { isActive: aiActive });
      emitSystemPulse('local_ai_start', '本地 AI 模型服务已触发启动', { priority: 'low' });
      return sendJson(res, 200, result, cors);
    } catch (e) {
      if (e && e.code === 'PLUGIN_DISABLED') return sendAiDisabled();
      return sendJson(res, 400, { ok: false, error: e.message || String(e) }, cors);
    }
  }

  if (url === '/api/ai/runtime/stop' && req.method === 'POST') {
    if (!originOk(req, port)) return sendJson(res, 403, { ok: false, msg: '只接受本机调用' }, cors);
    if (!LOCAL_AI_RUNTIME) return sendJson(res, 503, { ok: false, error: 'local AI runtime unavailable' }, cors);
    if (!aiActive()) return sendAiDisabled();
    const mcfg = typeof getAiModelCfg === 'function' ? getAiModelCfg() : null;
    const result = await LOCAL_AI_RUNTIME.stop(mcfg);
    if (result.ok) emitSystemPulse('local_ai_stop', '本地 AI 模型服务已停止', { priority: 'low' });
    return sendJson(res, result.ok ? 200 : 409, result, cors);
  }

  // 8) 本地语音转写
  if (url === '/api/ai/transcribe' && req.method === 'POST') {
    if (!originOk(req, port) && !tokenOk(req, AGENT.lanToken)) {
      return sendJson(res, 403, { ok: false, msg: '需要本机调用或 Bearer Token' }, cors);
    }
    const body = await readBody(req, 10 * 1024 * 1024);
    if (!aiActive()) return sendAiDisabled();
    const baseCfg = typeof getAiModelCfg === 'function' ? (getAiModelCfg() || {}) : {};
    const asrCfg = {
      ...baseCfg,
      asrBaseUrl: String(baseCfg.asrBaseUrl || baseCfg.baseUrl || '').trim(),
      asrModel: String((body && body.asrModel) || baseCfg.asrModel || 'whisper-1').trim(),
    };
    if (!asrCfg.asrBaseUrl) {
      return sendJson(res, 400, { ok: false, error: '未配置本地语音转写端点（asrBaseUrl / baseUrl）' }, cors);
    }
    try {
      const result = await transcribeLocalAudio(asrCfg, {
        audioBase64: body && body.audioBase64,
        mimeType: (body && body.mimeType) || 'audio/webm',
        filename: (body && body.filename) || 'voice.webm',
        language: (body && body.language) || 'zh',
        prompt: (body && body.prompt) || '',
      });
      return sendJson(res, 200, result, cors);
    } catch (e) {
      const status = e instanceof TypeError ? 400 : 500;
      return sendJson(res, status, { ok: false, error: e.message || String(e) }, cors);
    }
  }

  return false;
}
