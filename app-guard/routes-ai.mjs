import { randomUUID } from 'node:crypto';
import { chatText } from './pagebrain.mjs';
import { computeCausalInsights, gradeFeynmanOffline } from './causal-insights.mjs';
import { diagnoseKnowledgeBlindspots, draftStudyNoteFromContext, explainSelectionToNote, extractVisionNote, generateDynamicAdventure, generateEpiphanyQuest, generateFeynmanQuiz, generatePersonaBriefing, generateRelapseIcebreaker, gradeFeynmanAnswer, proposeAdaptiveTuning, suggestSemanticLinks, summarizeLocalChangeTrace, transcribeLocalAudio } from './local-ai.mjs';

import { existsSync, statSync, readFileSync, appendFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { sendJson } from './http-utils.mjs';

export function isPathInsideVault(vaultPath, targetPath) {
  const relative = path.relative(path.resolve(vaultPath), path.resolve(targetPath));
  return relative !== '' && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

export async function handleAiRoutes(req, res, { url, port, cors, originOk, tokenOk, readBody, detectBestLanIp, emitSystemPulse, AGENT, SENSOR_BUS, MIJIA, OBSIDIAN, HEALTH, GROWTH, QUOTA2, MOBILE, WATCH, SECRET_STORE, AI_AUTOPILOT = null, LOCAL_AI_RUNTIME = null, EVOLUTION = null, dataDir, projectRoot, getAiModelCfg, aiDispatch = null, quotaAudit, pollMijiaAndBroadcast, LEARNING_PATH, getLearningModels, spawnProcess, platform = process.platform }) {
    const hasModel = (mcfg) => Boolean(mcfg && (mcfg.local || mcfg.apiKey) && mcfg.baseUrl && mcfg.model);
    const canUseAi = (mcfg) => hasModel(mcfg) || Boolean(aiDispatch && aiDispatch.isAvailable({ scope: 'modules', localCfg: mcfg }));
    const fetchOpts = (deep = false) => (aiDispatch ? { fetchPost: aiDispatch.createFetchPost({ scope: 'modules', deep }) } : undefined);

    // 5) 本地多模态识图入库 & AI 费曼考官路由（面向本地 STRATA / OpenAI 兼容模型）
    if (url === '/api/ai/vision-note' && req.method === 'POST') {
      if (!originOk(req, port) && !tokenOk(req, AGENT.lanToken)) return sendJson(res, 403, { ok: false, msg: '需要本机调用或 Bearer Token' }, cors);
      const body = await readBody(req, 8 * 1024 * 1024);
      const localMcfg = typeof getAiModelCfg === 'function' ? getAiModelCfg() : null;
      const cloudMcfg = typeof getLearningModels === 'function' ? (getLearningModels().cloud || null) : null;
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
          const expGain = 30;
          const minGain = 10;
          GROWTH.addAttributeExp(up.artifact.attrId || 'cognition', expGain, `多模态识图沉淀：${ext.title}`);
          if (QUOTA2 && typeof QUOTA2.addEarned === 'function') {
            const got = QUOTA2.addEarned(minGain, { eventId: `vision_note:${up.artifact.id}`, source: 'vision_note' });
            if (got > 0 && typeof quotaAudit === 'function') quotaAudit('earn_quest', got, `识图入库：${ext.title}`);
          }
        }
        if (OBSIDIAN && typeof OBSIDIAN.syncNow === 'function') {
          OBSIDIAN.syncNow({ reason: 'vision_note' }).catch(() => {});
        }
        if (AI_AUTOPILOT) AI_AUTOPILOT.tick({ maxTasksPerTick: 1 }).catch(() => {});
        emitSystemPulse('vision_note', `📷 识图沉淀「${ext.title}」已写入 Obsidian 并加入费曼复习队列（+30 EXP · +10 分）`, { priority: 'low' });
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
  
    if (url === '/api/ai/feynman/quiz' && req.method === 'POST') {
      if (!originOk(req, port)) return sendJson(res, 403, { ok: false, msg: '只接受本机调用' }, cors);
      const body = await readBody(req);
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
      if (!canUseAi(mcfg)) {
        return sendJson(res, 400, { ok: false, error: '本地模型未就绪' }, cors);
      }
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
      const artifactId = String(body.artifactId || '').trim();
      const answer = String(body.answer || '').trim();
      const q = GROWTH.loadQuests();
      const art = (q.artifacts || []).find((a) => a && a.id === artifactId);
      if (!art) return sendJson(res, 404, { ok: false, error: '未找到对应成果卡片' }, cors);
      const mcfg = typeof getAiModelCfg === 'function' ? getAiModelCfg() : null;
      if (!canUseAi(mcfg)) {
        return sendJson(res, 400, { ok: false, error: '本地模型未就绪' }, cors);
      }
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
        emitSystemPulse('feynman_grade', grade.passed ? `🧠 费曼考官判过「${art.questTitle}」（${grade.score} 分）` : '', { priority: 'low' });
        return sendJson(res, 200, { ok: true, grade, recall }, cors);
      } catch (e) {
        return sendJson(res, 500, { ok: false, error: e.message || String(e) }, cors);
      }
    }
  
    // 6) 「费曼考题换娱乐」解锁闭环（结合当前主线进度由 AI 实时生成实战题 + 无模型纯离线兜底）
    if (url === '/api/ai/feynman/unlock-candidate' && req.method === 'GET') {
      if (!originOk(req, port) && !tokenOk(req, AGENT.token) && !tokenOk(req, AGENT.lanToken)) {
        return sendJson(res, 403, { ok: false, msg: '需要本机调用或 Bearer Token' }, cors);
      }
      const u = new URL(req.url, 'http://127.0.0.1');
      const forceRefresh = u.searchParams.get('refresh') === '1';
      const skipId = String(u.searchParams.get('skipId') || '').trim();
  
      const q = GROWTH.loadQuests();
      const candidates = (q.artifacts || [])
        .filter((a) => a && a.status !== 'revoked' && String(a.note || '').trim().length >= 12)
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
  
      // 收集当前主线、近期留痕与活跃试炼作为实战出题语境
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
      const canUseModel = canUseAi(mcfg);
      if (canUseModel && (forceRefresh || !pick.quizContextualized)) {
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
            });
            // 标记已结合进度生成
            try {
              const latestQ = GROWTH.loadQuests();
              const target = (latestQ.artifacts || []).find((a) => a && a.id === pick.id);
              if (target) {
                target.quizContextualized = true;
                if (typeof GROWTH.saveQuests === 'function') GROWTH.saveQuests(latestQ);
              }
            } catch (error) {
              console.warn(`[feynman] quiz context save failed: ${error.message}`);
            }
          }
        } catch (error) {
          // 本地模型未响应时平滑降级到缓存/离线考题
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
        dailyLimit: 4,
      }, cors);
    }
  
    if (url === '/api/ai/feynman/unlock' && req.method === 'POST') {
      if (!originOk(req, port) && !tokenOk(req, AGENT.token) && !tokenOk(req, AGENT.lanToken)) {
        return sendJson(res, 403, { ok: false, msg: '需要本机调用或 Bearer Token' }, cors);
      }
      const body = await readBody(req);
      const artifactId = String((body && body.artifactId) || '').trim();
      const answer = String((body && (body.answer || body.userAnswer)) || '').trim();
      const rewardMin = Math.max(5, Math.min(15, Number((body && body.rewardMin) || 10) || 10));
  
      const q = GROWTH.loadQuests();
      const art = artifactId
        ? (q.artifacts || []).find((a) => a && a.id === artifactId)
        : (q.artifacts || []).find((a) => a && a.status !== 'revoked' && String(a.note || '').trim().length >= 12);
      if (!art) return sendJson(res, 404, { ok: false, error: '未找到对应学习成果卡片' }, cors);
  
      // 每日防刷校验：检查今日已通过 feynman_unlock 次数
      const todayPrefix = new Date().toISOString().slice(0, 10);
      const ledgerRecent = QUOTA2 && typeof QUOTA2.listEvents === 'function' ? QUOTA2.listEvents(200) : [];
      const usedToday = ledgerRecent.filter((e) => e && e.source === 'feynman_unlock' && String(e.ts || '').startsWith(todayPrefix)).length;
      if (usedToday >= 4) {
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
        } catch {
          grade = null;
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
  
      let unlockedMin = 0;
      let recall = null;
      if (Array.isArray(grade.missing) && grade.missing.length) {
        try {
          const latestQ = GROWTH.loadQuests();
          const target = (latestQ.artifacts || []).find((a) => a && a.id === art.id);
          if (target) {
            const prev = Array.isArray(target.missedCheckpoints) ? target.missedCheckpoints : [];
            target.missedCheckpoints = [...new Set([...prev, ...grade.missing])].slice(-12);
            if (typeof GROWTH.saveQuests === 'function') GROWTH.saveQuests(latestQ);
          }
        } catch (error) {
          console.warn(`[feynman] missed checkpoint save failed: ${error.message}`);
        }
      }
      if (grade.passed) {
        recall = GROWTH.completeRecall(art.id, { remembered: true });
        if (QUOTA2 && typeof QUOTA2.addEarned === 'function') {
          unlockedMin = QUOTA2.addEarned(rewardMin, {
            eventId: `feynman_unlock:${art.id}:${todayPrefix}:${usedToday + 1}`,
            source: 'feynman_unlock',
          });
          if (unlockedMin > 0 && typeof quotaAudit === 'function') {
            quotaAudit('earn_quest', unlockedMin, `费曼考题解锁娱乐：${art.questTitle}`);
          }
        }
        GROWTH.addAttributeExp(art.attrId || 'focus', 20, `费曼考题解锁通关：${art.questTitle}`);
        if (EVOLUTION && typeof EVOLUTION.recordFeedback === 'function') {
          const wSt = WATCH && typeof WATCH.status === 'function' ? WATCH.status() : {};
          const vState = (wSt.hostVitalState && wSt.hostVitalState.state) || 'steady';
          const hour = new Date().getHours();
          const slot = hour < 12 ? 'morning' : (hour < 19 ? 'afternoon' : 'evening');
          const vKey = ['optimal', 'high'].includes(vState) ? 'high' : (['low-energy', 'high-stress', 'low'].includes(vState) ? 'low' : 'steady');
          EVOLUTION.recordFeedback({ contextKey: `${vKey}_${slot}`, armId: 'feynman_unlock', reward: 1, reason: '费曼解锁通关' });
        }
        emitSystemPulse('feynman_unlock', `🔓 费曼解锁通关「${art.questTitle}」（${grade.score}分）→ 已放行 +${unlockedMin || rewardMin} 分钟娱乐额度`, { priority: 'high' });
        if (MOBILE && typeof MOBILE.publishQuota === 'function') MOBILE.publishQuota().catch(error => HEALTH.recordError('mobile', error, '额度发布'));
      }
      return sendJson(res, 200, {
        ok: true,
        passed: !!grade.passed,
        grade,
        recall,
        unlockedMin,
        remainingToday: Math.max(0, 4 - (usedToday + (grade.passed ? 1 : 0))),
      }, cors);
    }
  
    // 7) 跨周多源因果洞察路由
    if (url === '/api/growth/causal-insights' && req.method === 'GET') {
      const q = GROWTH.loadQuests();
      const ledgerEvents = QUOTA2 && typeof QUOTA2.listEvents === 'function' ? QUOTA2.listEvents(500) : [];
      const wSt = WATCH && typeof WATCH.status === 'function' ? WATCH.status() : {};
      const watchSnapshots = [];
      if (wSt && wSt.latest) {
        watchSnapshots.push({
          ts: wSt.lastSyncAt || new Date().toISOString(),
          sleepHours: wSt.latest.sleep && wSt.latest.sleep.hours,
          stress: wSt.latest.stress && wSt.latest.stress.value,
        });
      }
      if (Array.isArray(wSt && wSt.history)) {
        for (const h of wSt.history) watchSnapshots.push(h);
      }
      const insights = computeCausalInsights({
        artifacts: q.artifacts || [],
        ledgerEvents,
        watchSnapshots,
        relapseLogs: q.relapseLogs || [],
      });
      return sendJson(res, 200, insights, cors);
    }
    // 10) 本地 AI 全自动无感托管缓存与手动触发路由
    if (url === '/api/ai/autopilot' && req.method === 'GET') {
      const cache = AI_AUTOPILOT ? AI_AUTOPILOT.getCache() : { ok: true, ready: false };
      if (AI_AUTOPILOT && cache.ready && (!cache.briefing || !cache.epiphany || !cache.icebreaker || cache.icebreaker.contextual !== true || !cache.blindspots || !cache.autoDraft || !cache.adventure || !cache.semanticLinks || !cache.tuning)) {
        AI_AUTOPILOT.tick({ maxTasksPerTick: 2 }).catch(() => {});
      }
      return sendJson(res, 200, cache, cors);
    }
  
    // 二期 #1：本地代码 Git Diff / 文档改动自动写进展留痕
    if (url === '/api/ai/diff-trace' && req.method === 'POST') {
      if (!originOk(req, port)) return sendJson(res, 403, { ok: false, msg: '只接受本机调用' }, cors);
      const body = await readBody(req);
      const mcfg = typeof getAiModelCfg === 'function' ? getAiModelCfg() : null;
      if (!canUseAi(mcfg)) {
        return sendJson(res, 400, { ok: false, error: '本地模型未就绪' }, cors);
      }
      const q = GROWTH.loadQuests();
      const activeMain = (q.main || []).find((m) => m && m.status !== 'done') || (q.main || [])[0] || null;
      const rawTarget = String((body && body.targetPath) || (activeMain && activeMain.target) || projectRoot || '').trim();
      let diffText = String((body && body.diffText) || '').trim();
  
      if (!diffText && rawTarget && existsSync(rawTarget)) {
        try {
          const st = statSync(rawTarget);
          const cwd = st.isDirectory() ? rawTarget : path.dirname(rawTarget);
          try {
            const gitOut = execFileSync('git', ['diff', '--unified=1', 'HEAD'], {
              cwd,
              encoding: 'utf8',
              timeout: 4000,
              maxBuffer: 256 * 1024,
              windowsHide: true,
            }).trim();
            if (gitOut) diffText = gitOut.slice(0, 3200);
          } catch (error) {
            console.warn(`[ai] git diff unavailable: ${error.message}`);
          }
          if (!diffText && st.isFile() && st.size <= 512 * 1024) {
            const content = readFileSync(rawTarget, 'utf8');
            diffText = content.slice(-2400);
          }
        } catch (error) {
          console.warn(`[ai] target file unavailable: ${error.message}`);
        }
      }
  
      if (!diffText) {
        return sendJson(res, 400, { ok: false, error: '未检测到本地 Git 改动或可读文档，可传入 targetPath 或手动粘贴片段' }, cors);
      }
      try {
        const r = await summarizeLocalChangeTrace(mcfg, {
          targetPath: rawTarget,
          diffText,
          mainTitle: (activeMain && activeMain.title) || '',
        }, fetchOpts(false));
        return sendJson(res, 200, r, cors);
      } catch (e) {
        return sendJson(res, 500, { ok: false, error: e.message || String(e) }, cors);
      }
    }
  
    // 二期 #2：浏览器划词 / 学习页正文大白话拆解 + 一键入库 Obsidian（支持扩展 Origin 调用）
    if (url === '/api/ai/explain-selection' && req.method === 'POST') {
      const reqOrigin = String((req.headers && req.headers.origin) || '');
      const isBrowserExt = /^chrome-extension:\/\/[a-z]{16,40}$/i.test(reqOrigin)
        && reqOrigin === String(process.env.STUDYGUARD_EXTENSION_ORIGIN || '');
      if (!originOk(req, port) && !isBrowserExt && !tokenOk(req, AGENT.token)) {
        return sendJson(res, 403, { ok: false, msg: '仅接受本机或浏览器扩展调用' }, cors);
      }
      const body = await readBody(req);
      const mcfg = typeof getAiModelCfg === 'function' ? getAiModelCfg() : null;
      if (!canUseAi(mcfg)) {
        return sendJson(res, 400, { ok: false, error: '本地模型未就绪' }, cors);
      }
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
          if (AI_AUTOPILOT) AI_AUTOPILOT.tick({ maxTasksPerTick: 1 }).catch(() => {});
          emitSystemPulse('explain_selection', `🌐 网页划词《${r.title}》已拆成大白话写入 Obsidian 并加入费曼复习`, { priority: 'low' });
        }
        return sendJson(res, 200, { ok: true, note: r, committed }, cors);
      } catch (e) {
        return sendJson(res, 500, { ok: false, error: e.message || String(e) }, cors);
      }
    }
  
    // 二期 #3：Obsidian 知识星图语义补链（支持重新扫描或无损追加 [[双链]]）
    if (url === '/api/ai/semantic-links' && req.method === 'POST') {
      if (!originOk(req, port)) return sendJson(res, 403, { ok: false, msg: '只接受本机调用' }, cors);
      const body = await readBody(req);
      if (body && body.apply) {
        const obSt = OBSIDIAN && typeof OBSIDIAN.status === 'function' ? OBSIDIAN.status() : {};
        const vaultPath = String(obSt.vaultPath || '');
        const relPath = String(body.fromRelPath || '').replace(/\\/g, '/').replace(/^\/+/, '');
        const concept = String(body.concept || body.toTitle || '').trim();
        if (!vaultPath || !relPath || relPath.includes('..') || !concept) {
          return sendJson(res, 400, { ok: false, error: '缺少 Obsidian 仓库或有效笔记路径' }, cors);
        }
        const abs = path.resolve(vaultPath, relPath);
        if (!isPathInsideVault(vaultPath, abs) || !existsSync(abs)) {
          return sendJson(res, 404, { ok: false, error: '目标 Obsidian 笔记不存在' }, cors);
        }
        const existing = readFileSync(abs, 'utf8');
        const linkToken = `[[${concept}]]`;
        if (!existing.includes(linkToken)) {
          appendFileSync(abs, `\n\n- 语义关联：${linkToken}\n`, 'utf8');
        }
        if (OBSIDIAN && typeof OBSIDIAN.syncNow === 'function') OBSIDIAN.syncNow({ reason: 'semantic_link' }).catch(() => {});
        return sendJson(res, 200, { ok: true, applied: true, linkToken, relPath }, cors);
      }
      const mcfg = typeof getAiModelCfg === 'function' ? getAiModelCfg() : null;
      if (!canUseAi(mcfg)) {
        return sendJson(res, 400, { ok: false, error: '本地模型未就绪' }, cors);
      }
      const q = GROWTH.loadQuests();
      const pool = (q.artifacts || []).filter((a) => a && a.status !== 'revoked' && String(a.note || '').trim().length >= 10);
      try {
        const r = await suggestSemanticLinks(mcfg, { artifacts: pool }, fetchOpts(true));
        if (r.ok && AI_AUTOPILOT) AI_AUTOPILOT.updateCachedField('semanticLinks', { ...r, sig: `${pool.length}`, generatedAt: new Date().toISOString() });
        return sendJson(res, r.ok ? 200 : 400, r, cors);
      } catch (e) {
        return sendJson(res, 500, { ok: false, error: e.message || String(e) }, cors);
      }
    }
  
    // 二期 #4：AI 动态编剧每日奇遇
    if (url === '/api/ai/adventure' && req.method === 'POST') {
      if (!originOk(req, port)) return sendJson(res, 403, { ok: false, msg: '只接受本机调用' }, cors);
      const mcfg = typeof getAiModelCfg === 'function' ? getAiModelCfg() : null;
      if (!canUseAi(mcfg)) {
        return sendJson(res, 400, { ok: false, error: '本地模型未就绪' }, cors);
      }
      const profile = GROWTH.getProfile();
      const q = GROWTH.loadQuests();
      const activeMain = (q.main || []).find((m) => m && m.status !== 'done') || (q.main || [])[0] || null;
      const attrs = Array.isArray(profile.attributes) ? [...profile.attributes].sort((a, b) => (a.exp || 0) - (b.exp || 0)) : [];
      const wSt = WATCH && typeof WATCH.status === 'function' ? WATCH.status() : {};
      try {
        const r = await generateDynamicAdventure(mcfg, {
          mainTitle: (activeMain && activeMain.title) || '',
          weakAttr: (attrs[0] && attrs[0].name) || '专注力',
          vitalLabel: (wSt.hostVitalState && wSt.hostVitalState.label) || '平稳',
          recentArtifacts: (q.artifacts || []).slice(0, 3),
          persona: profile.persona || {},
        }, fetchOpts(false));
        if (r.ok && AI_AUTOPILOT) AI_AUTOPILOT.updateCachedField('adventure', { ...r, generatedAt: new Date().toISOString() });
        return sendJson(res, 200, r, cors);
      } catch (e) {
        return sendJson(res, 500, { ok: false, error: e.message || String(e) }, cors);
      }
    }
  
    // 二期 #5：一键批准并应用 AI 自主调参提案
    if (url === '/api/ai/tuning-apply' && req.method === 'POST') {
      if (!originOk(req, port)) return sendJson(res, 403, { ok: false, msg: '只接受本机调用' }, cors);
      const body = await readBody(req);
      const flowMin = Math.max(15, Math.min(45, Math.round(Number((body && body.recommendedFlowMin) || 25) || 25)));
      const cLevel = ['gentle', 'balanced', 'strict'].includes(body && body.constraintLevel) ? body.constraintLevel : 'balanced';
      const profile = GROWTH.getProfile();
      const updated = GROWTH.updateProfile({
        rules: {
          ...(profile.rules || {}),
          constraintLevel: cLevel,
          recommendedFlowMin: flowMin,
        },
      });
      if (AI_AUTOPILOT) {
        const cur = AI_AUTOPILOT.getCache().tuning;
        if (cur) AI_AUTOPILOT.updateCachedField('tuning', { ...cur, applied: true, appliedAt: new Date().toISOString() });
      }
      emitSystemPulse('ai_tuning', `⚙️ 已批准 AI 调参提案：单轮心流 ${flowMin} 分钟 · 约束模式 ${cLevel}`, { priority: 'low' });
      return sendJson(res, 200, { ok: true, profile: updated }, cors);
    }
  
    // 11) StudyGuard 4.0 自主进化核心路由（LLM+TS 策略自学习 + 生活事件记忆 + 演化审计回滚）
    if (url === '/api/evolution/state' && req.method === 'GET') {
      if (!EVOLUTION) return sendJson(res, 503, { ok: false, error: '进化引擎未初始化' }, cors);
      return sendJson(res, 200, EVOLUTION.getSnapshot(), cors);
    }
  
    if (url === '/api/evolution/select-action' && req.method === 'POST') {
      if (!originOk(req, port) && !tokenOk(req, AGENT.token)) return sendJson(res, 403, { ok: false, msg: '拒绝访问' }, cors);
      if (!EVOLUTION) return sendJson(res, 503, { ok: false, error: '进化引擎未初始化' }, cors);
      const body = await readBody(req);
      const wSt = WATCH && typeof WATCH.status === 'function' ? WATCH.status() : {};
      const vitalState = String((body && body.vitalState) || (wSt.hostVitalState && wSt.hostVitalState.state) || 'steady');
      // No dispatch on this endpoint. A preview (including a silent draw)
      // must never reserve an observation window or enter assignment analysis.
      const r = EVOLUTION.selectAction({ vitalState, recordEpisode: false });
      // Compatibility only: legacy consumers echo this value to /experience.
      const episodeId = body?.recordEpisode === false ? '' : 'preview_' + randomUUID();
      return sendJson(res, 200, { ...r, episodeId, previewOnly: true, recorded: false }, cors);
    }
  
    if (url === '/api/evolution/feedback' && req.method === 'POST') {
      return sendJson(res, 410, { ok: false, error: '反馈只能由系统验证的客观事件结算' }, cors);
    }

    if (url === '/api/evolution/experience' && req.method === 'POST') {
      if (!originOk(req, port) && !tokenOk(req, AGENT.lanToken)) return sendJson(res, 403, { ok: false, msg: '只接受本机调用或局域网配对令牌' }, cors);
      if (!EVOLUTION) return sendJson(res, 503, { ok: false, error: '进化引擎未初始化' }, cors);
      const body = await readBody(req);
      try {
        const result = EVOLUTION.recordExperience({ episodeId: body.episodeId, response: body.response });
        return sendJson(res, result.ok ? 200 : 409, result, cors);
      } catch (error) {
        if (error instanceof TypeError) return sendJson(res, 400, { ok: false, error: error.message }, cors);
        throw error;
      }
    }

    if (url === '/api/evolution/life-context' && req.method === 'POST') {
      if (!originOk(req, port)) return sendJson(res, 403, { ok: false, msg: '只接受本机调用' }, cors);
      if (!EVOLUTION) return sendJson(res, 503, { ok: false, error: '进化引擎未初始化' }, cors);
      const body = await readBody(req);
      if (body && body.deleteId) {
        return sendJson(res, 200, EVOLUTION.removeLifeContext(String(body.deleteId)), cors);
      }
      const r = EVOLUTION.addLifeContext(body || {});
      return sendJson(res, r.ok ? 200 : 400, r, cors);
    }
  
    if (url === '/api/evolution/auto-evolve' && req.method === 'POST') {
      if (!originOk(req, port)) return sendJson(res, 403, { ok: false, msg: '只接受本机调用' }, cors);
      if (!EVOLUTION) return sendJson(res, 503, { ok: false, error: '进化引擎未初始化' }, cors);
      const body = await readBody(req);
      const r = EVOLUTION.autoEvolveFlow(body || {});
      return sendJson(res, r.ok ? 200 : 400, r, cors);
    }
  
    if (url === '/api/evolution/rollback' && req.method === 'POST') {
      if (!originOk(req, port)) return sendJson(res, 403, { ok: false, msg: '只接受本机调用' }, cors);
      if (!EVOLUTION) return sendJson(res, 503, { ok: false, error: '进化引擎未初始化' }, cors);
      const body = await readBody(req);
      const r = EVOLUTION.rollbackEvolution(String((body && body.entryId) || ''));
      return sendJson(res, r.ok ? 200 : 400, r, cors);
    }
  
    if (url === '/api/ai/epiphany' && req.method === 'POST') {
      if (!originOk(req, port)) return sendJson(res, 403, { ok: false, msg: '只接受本机调用' }, cors);
      const mcfg = typeof getAiModelCfg === 'function' ? getAiModelCfg() : null;
      if (!canUseAi(mcfg)) {
        return sendJson(res, 400, { ok: false, error: '本地模型未就绪' }, cors);
      }
      const q = GROWTH.loadQuests();
      const pool = (q.artifacts || []).filter((a) => a && a.status !== 'revoked' && String(a.note || '').trim().length >= 12);
      if (pool.length < 2) {
        return sendJson(res, 400, { ok: false, error: '至少需要 2 条有正文内容的学习成果或 Obsidian 笔记才能生成跨界顿悟' }, cors);
      }
      const a = pool[0];
      const b = pool.find((x) => x.id !== a.id && x.attrId !== a.attrId) || pool[1];
      const activeMain = (q.main || []).find((m) => m && m.status !== 'done') || (q.main || [])[0] || null;
      try {
        const r = await generateEpiphanyQuest(mcfg, {
          artifactA: a,
          artifactB: b,
          mainTitle: (activeMain && activeMain.title) || '',
        }, fetchOpts(true));
        return sendJson(res, 200, {
          ...r,
          fromTitles: [a.questTitle, b.questTitle],
        }, cors);
      } catch (e) {
        return sendJson(res, 500, { ok: false, error: e.message || String(e) }, cors);
      }
    }
  
    if (url === '/api/ai/auto-draft' && req.method === 'POST') {
      if (!originOk(req, port)) return sendJson(res, 403, { ok: false, msg: '只接受本机调用' }, cors);
      const body = await readBody(req);
      const mcfg = typeof getAiModelCfg === 'function' ? getAiModelCfg() : null;
      if (!canUseAi(mcfg)) {
        return sendJson(res, 400, { ok: false, error: '本地模型未就绪' }, cors);
      }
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
          emitSystemPulse('auto_draft', `📝 自动沉淀「${draft.title}」已写入 Obsidian 并加入费曼复习队列`, { priority: 'low' });
        }
        return sendJson(res, 200, { ok: true, draft, committed }, cors);
      } catch (e) {
        return sendJson(res, 500, { ok: false, error: e.message || String(e) }, cors);
      }
    }
  
    if (url === '/api/ai/briefing' && req.method === 'POST') {
      if (!originOk(req, port)) return sendJson(res, 403, { ok: false, msg: '只接受本机调用' }, cors);
      const body = await readBody(req);
      const mcfg = typeof getAiModelCfg === 'function' ? getAiModelCfg() : null;
      if (!canUseAi(mcfg)) {
        return sendJson(res, 400, { ok: false, error: '本地模型未就绪' }, cors);
      }
      const profile = GROWTH.getProfile();
      const q = GROWTH.loadQuests();
      const activeMain = (q.main || []).find((m) => m && m.status !== 'done') || (q.main || [])[0] || null;
      const qSum = QUOTA2.summary() || {};
      const wSt = WATCH && typeof WATCH.status === 'function' ? WATCH.status() : {};
      const mj = MIJIA && typeof MIJIA.status === 'function' ? MIJIA.status() : {};
      const hour = new Date().getHours();
      const stage = String((body && body.stage) || (hour < 11 ? 'morning' : (hour >= 20 ? 'evening' : 'progress')));
      try {
        const r = await generatePersonaBriefing(mcfg, {
          persona: profile.persona || {},
          stage,
          mainTitle: (activeMain && activeMain.title) || '',
          sleepHours: wSt && wSt.latest && wSt.latest.sleep ? wSt.latest.sleep.hours : null,
          vitalLabel: (wSt.hostVitalState && wSt.hostVitalState.label) || '平稳',
          studyMinToday: Math.round(Number(qSum.earnedMin || 0) / 2),
          remainMin: Math.round(Number(qSum.remainMin || 0)),
          ambientLux: mj && mj.lastReading && mj.lastReading.lux != null ? mj.lastReading.lux : null,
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
          nudge: `若你此刻确实正在访问${siteName}且想回到主线：先停 10 秒，想想是否有一个小卡点挡住了「${(activeMain && activeMain.title) || '当前任务'}」。`,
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
      const mcfg = typeof getAiModelCfg === 'function' ? getAiModelCfg() : null;
      try {
        const override = body && typeof body.executable === 'string' && body.executable.trim()
          ? { executable: body.executable, args: body.args ?? [], cwd: body.cwd ?? '' }
          : null;
        const result = await LOCAL_AI_RUNTIME.start(mcfg, override);
        emitSystemPulse('local_ai_start', '🤖 本地 AI 模型服务已触发启动', { priority: 'low' });
        return sendJson(res, 200, result, cors);
      } catch (e) {
        return sendJson(res, 400, { ok: false, error: e.message || String(e) }, cors);
      }
    }

    if (url === '/api/ai/runtime/stop' && req.method === 'POST') {
      if (!originOk(req, port)) return sendJson(res, 403, { ok: false, msg: '只接受本机调用' }, cors);
      if (!LOCAL_AI_RUNTIME) return sendJson(res, 503, { ok: false, error: 'local AI runtime unavailable' }, cors);
      const mcfg = typeof getAiModelCfg === 'function' ? getAiModelCfg() : null;
      const result = await LOCAL_AI_RUNTIME.stop(mcfg);
      if (result.ok) emitSystemPulse('local_ai_stop', '⏹ 本地 AI 模型服务已停止', { priority: 'low' });
      return sendJson(res, result.ok ? 200 : 409, result, cors);
    }

    if (url === '/api/ai/mobile-voice-note' && req.method === 'POST') {
      if (!originOk(req, port) && !tokenOk(req, AGENT.lanToken)) {
        return sendJson(res, 403, { ok: false, msg: '需要本机调用或 Bearer Token' }, cors);
      }
      const body = await readBody(req, 10 * 1024 * 1024);
      let text = String((body && body.text) || '').trim();
      if (!text && body && body.audioBase64) {
        const baseCfg = typeof getAiModelCfg === 'function' ? (getAiModelCfg() || {}) : {};
        const asrCfg = {
          ...baseCfg,
          asrBaseUrl: String(body.asrBaseUrl || baseCfg.asrBaseUrl || baseCfg.baseUrl || '').trim(),
          asrModel: String(body.asrModel || baseCfg.asrModel || 'whisper-1').trim(),
        };
        if (!asrCfg.asrBaseUrl) {
          return sendJson(res, 400, { ok: false, error: '未配置本地语音转写端点' }, cors);
        }
        try {
          const tr = await transcribeLocalAudio(asrCfg, {
            audioBase64: body.audioBase64,
            mimeType: body.mimeType || 'audio/mp4',
            filename: body.filename || 'mobile-voice.m4a',
            language: body.language || 'zh',
          });
          text = String((tr && tr.text) || '').trim();
        } catch (e) {
          return sendJson(res, 500, { ok: false, error: e.message || String(e) }, cors);
        }
      }
      if (!text) {
        return sendJson(res, 400, { ok: false, error: '语音或文本内容为空' }, cors);
      }
      let lifeContext = null;
      if (EVOLUTION && typeof EVOLUTION.detectLifeContextFromText === 'function') {
        const hit = EVOLUTION.detectLifeContextFromText(text);
        if (hit) {
          const added = EVOLUTION.addLifeContext({ label: hit.label || text.slice(0, 40), mode: hit.mode || 'gentle_override', ttlDays: hit.ttlDays || 3 });
          if (added && added.ok) lifeContext = added.item;
        }
      }
      let artifact = null;
      if (GROWTH && typeof GROWTH.upsertArtifact === 'function') {
        const up = GROWTH.upsertArtifact({
          questId: `mobile_voice_${Date.now()}`,
          questTitle: `📱 随身语音：${text.slice(0, 28)}`,
          note: text.slice(0, 1800),
          tags: ['手机随身副脑', ...(lifeContext ? ['生活事件'] : [])],
          source: 'mobile',
        });
        if (up && up.ok) artifact = up.artifact;
      }
      emitSystemPulse('mobile_voice', `📱 收到手机随身语音：${text.slice(0, 40)}`, { priority: 'low' });
      return sendJson(res, 200, { ok: true, text, lifeContext, artifact }, cors);
    }

    if (url === '/api/ai/transcribe' && req.method === 'POST') {
      if (!originOk(req, port) && !tokenOk(req, AGENT.lanToken)) {
        return sendJson(res, 403, { ok: false, msg: '需要本机调用或 Bearer Token' }, cors);
      }
      const body = await readBody(req, 10 * 1024 * 1024);
      const baseCfg = typeof getAiModelCfg === 'function' ? (getAiModelCfg() || {}) : {};
      const asrCfg = {
        ...baseCfg,
        asrBaseUrl: String((body && body.asrBaseUrl) || baseCfg.asrBaseUrl || baseCfg.baseUrl || '').trim(),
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

    if (url === '/api/evolution/causal-lift' && req.method === 'GET') {
      if (!EVOLUTION || typeof EVOLUTION.computeCausalLift !== 'function') {
        return sendJson(res, 503, { ok: false, error: 'evolution causal lift unavailable' }, cors);
      }
      return sendJson(res, 200, EVOLUTION.computeCausalLift(), cors);
    }

    if (url === '/api/ai/blindspots' && req.method === 'POST') {
      if (!originOk(req, port)) return sendJson(res, 403, { ok: false, msg: '只接受本机调用' }, cors);
      const mcfg = typeof getAiModelCfg === 'function' ? getAiModelCfg() : null;
      if (!canUseAi(mcfg)) {
        return sendJson(res, 400, { ok: false, error: '本地模型未就绪' }, cors);
      }
      const q = GROWTH.loadQuests();
      const arts = (q.artifacts || []).filter((a) => a && a.status !== 'revoked' && String(a.note || '').trim().length >= 10);
      const missed = [];
      for (const a of arts) {
        if (Array.isArray(a.missedCheckpoints)) {
          for (const m of a.missedCheckpoints) if (m) missed.push(`${a.questTitle}：${m}`);
        }
      }
      const activeMain = (q.main || []).find((m) => m && m.status !== 'done') || (q.main || [])[0] || null;
      try {
        const r = await diagnoseKnowledgeBlindspots(mcfg, {
          artifacts: arts,
          missedCheckpoints: missed,
          mainTitle: (activeMain && activeMain.title) || '',
        }, fetchOpts(true));
        return sendJson(res, r.ok ? 200 : 400, r, cors);
      } catch (e) {
        return sendJson(res, 500, { ok: false, error: e.message || String(e) }, cors);
      }
    }
  
    return false;
}
