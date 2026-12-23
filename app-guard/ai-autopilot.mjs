// StudyGuard 3.1 本地 AI 全自动无感托管引擎（Ambient Local AI Autopilot）
// - 串行防并发、按日/按时段/按增量事件自动静默调用本地模型，结果原子落盘缓存（ai-autopilot.json）
// - 自动托管 5 项能力：
//   1) 活的系统人格播报 & 晚间史官纪要（morning / progress / evening 自动切换）
//   2) 高质量 AI 跨界顿悟（每日自动替换机械拼词）
//   3) 2 分钟分心破冰微步（围绕当前主线自动预热，毫秒级下发给手机/扩展 JITAI）
//   4) 知识盲区诊断（笔记或费曼遗漏点变化时自动扫描缓存）
//   5) 无感学习自动草拟 Obsidian 知识卡（当日专注满一轮后自动草拟待确认卡片）

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  postOpenAiChat,
  diagnoseKnowledgeBlindspots,
  draftStudyNoteFromContext,
  generateDynamicAdventure,
  generateEmbedding,
  generateEpiphanyQuest,
  generatePersonaBriefing,
  generateRelapseIcebreaker,
  proposeAdaptiveTuning,
  suggestSemanticLinks,
} from './local-ai.mjs';
import { computeCausalInsights } from './causal-insights.mjs';
import { canRoute } from './ai-router.mjs';
import { deviceTask } from './growth.mjs';
import { verifiedWatchSleepHours } from './watch.mjs';

function todayKey(now = new Date()) {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function stageOfHour(hour) {
  if (hour < 11) return 'morning';
  if (hour >= 20) return 'evening';
  return 'progress';
}

export function createAiAutopilot({
  dataDir,
  getAiModelCfg, cloudChat, cliAgents = null,
  GROWTH,
  QUOTA2,
  WATCH,
  MIJIA,
  HEALTH = null,
  EVOLUTION = null,
  PROACTIVE = null,
  PROJECTS = null,
  VALIDT = null,
  currentStudyPage = null,
  stateDb = null,
  emitSystemPulse = () => {},
  log = () => {},
} = {}) {
  const cacheFile = path.join(dataDir, 'ai-autopilot.json');
  const FAIL_COOLDOWN_MS = 15 * 60 * 1000;
  const failedUntil = new Map();
  let state = loadState();
  let running = false;

  function canTry(key, nowMs) {
    return (failedUntil.get(key) || 0) <= nowMs;
  }
  function markFailed(key, nowMs) {
    failedUntil.set(key, nowMs + FAIL_COOLDOWN_MS);
  }

  function loadState() {
    if (existsSync(cacheFile)) {
      const parsed = JSON.parse(readFileSync(cacheFile, 'utf8'));
      if (parsed && typeof parsed === 'object') return parsed;
    }
    return {
      version: 1,
      date: '',
      briefing: null,
      epiphany: null,
      icebreaker: null,
      blindspots: null,
      autoDraft: null,
      semanticLinks: null,
      adventure: null,
      tuning: null,
      lastDraftStudyMin: 0,
      updatedAt: '',
    };
  }

  function saveState() {
    mkdirSync(path.dirname(cacheFile), { recursive: true });
    state.updatedAt = new Date().toISOString();
    const tmp = `${cacheFile}.tmp.${process.pid}.${Date.now()}`;
    writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf8');
    renameSync(tmp, cacheFile);
  }

  function getModelCfg() {
    const mcfg = typeof getAiModelCfg === 'function' ? getAiModelCfg() : null;
    if (!mcfg || !(mcfg.local || mcfg.apiKey) || !mcfg.baseUrl || !mcfg.model) return null;
    return mcfg;
  }

  function backgroundState() {
    if (!cloudChat && !cliAgents) return null;
    if (GROWTH?.getProfile().rules?.autopilot === false) return null;
    const st = cloudChat?.status();
    if (canRoute(st, 'background') && (typeof cloudChat.withinBudget !== 'function' || cloudChat.withinBudget(st))) {
      return { kind: 'cloud', state: st };
    }
    const cli = cliAgents?.status();
    if (cliAgents && cliAgents.canRoute(cli, 'background') && (typeof cliAgents.withinBudget !== 'function' || cliAgents.withinBudget(cli))) {
      return { kind: 'agent', state: cli };
    }
    return null;
  }

  function getCache() {
    return {
      ok: true,
      ready: !!getModelCfg() || !!backgroundState(),
      running,
      ...state,
    };
  }

  // 每次 tick 最多串行补齐 maxTasksPerTick 项，避免一次性打满本地显卡
  async function tick({ maxTasksPerTick = 2, now = new Date() } = {}) {
    if (running) return { ok: true, skipped: 'running' };
    const mcfg = getModelCfg();
    const bg = backgroundState();
    if (!mcfg && !bg) return { ok: false, skipped: 'no_model' };
    const options = bg ? { fetchPost: async (cfg, messages, opts) => {
      const isHybrid = bg.kind === 'cloud' ? bg.state.mode === 'hybrid' : bg.state.routeMode === 'hybrid';
      if (isHybrid && cfg?.local) {
        try { return await postOpenAiChat(cfg, messages, opts); }
        catch (error) { log('AI-AUTOPILOT', '', error.message); }
      }
      if (GROWTH.getProfile().rules?.autopilot === false) throw new Error('托管已关闭');
      if (bg.kind === 'agent') {
        const res = await cliAgents.infer(bg.state, messages);
        return res.reply;
      }
      return cloudChat.infer(bg.state, messages);
    } } : undefined;

    running = true;
    const executed = [];
    const nowMs = now.getTime();
    let attempted = 0;
    try {
      const today = todayKey(now);
      const stage = stageOfHour(now.getHours());
      if (state.date !== today) {
        state.date = today;
        state.briefing = null;
        state.epiphany = null;
        state.autoDraft = null;
        state.adventure = null;
        state.lastDraftStudyMin = 0;
        saveState();
      }

      const profile = GROWTH.getProfile();
      const q = GROWTH.loadQuests();
      const auto = !(profile && profile.rules && profile.rules.autopilot === false);
      const projectCtx = PROJECTS && typeof PROJECTS.getActiveResumeContext === 'function'
        ? PROJECTS.getActiveResumeContext()
        : null;
      const studyPage = auto && typeof currentStudyPage === 'function' ? currentStudyPage() : null;
      const task = deviceTask({
        main: Array.isArray(q.main) ? q.main : [],
        daily: Array.isArray(q.daily) ? q.daily : [],
        activeSession: q.activeSession || null,
      }, projectCtx, studyPage, nowMs);
      const activeMain = (q.main || []).find((m) => m && m.title === task.title)
        || (q.main || []).find((m) => m && m.status !== 'done')
        || (q.main || [])[0]
        || null;
      const mainTitle = task.title || (activeMain && activeMain.title) || '';
      const lastTrace = [
        task.currentBlocker ? `当前卡点：${task.currentBlocker}` : '',
        task.nextConcreteStep && task.nextConcreteStep !== mainTitle ? `下一步：${task.nextConcreteStep}` : '',
        (activeMain && activeMain.lastTrace) || '',
      ].filter(Boolean).join('；');
      const qSum = (QUOTA2 && typeof QUOTA2.summary === 'function' ? QUOTA2.summary() : {}) || {};
      const wSt = (WATCH && typeof WATCH.status === 'function' ? WATCH.status() : {}) || {};
      const mj = (MIJIA && typeof MIJIA.status === 'function' ? MIJIA.status() : {}) || {};
      const validSecRaw = VALIDT && typeof VALIDT.summary === 'function' ? Number((VALIDT.summary() || {}).validSec) : NaN;
      const studyMinToday = Number.isFinite(validSecRaw) && validSecRaw >= 0
        ? Math.round(validSecRaw / 60)
        : Math.round(Number(qSum.earnedMin || 0) / 2);
      const sleepHours = verifiedWatchSleepHours(wSt, nowMs);
      const remainMin = Math.round(Number(qSum.remainMin || 0));
      const pool = (q.artifacts || []).filter((a) => a && a.status !== 'revoked' && String(a.note || '').trim().length >= 12);

      // 1) 自动活的系统人格播报（按时段 morning/progress/evening 切换）
      if (attempted < maxTasksPerTick && canTry('briefing', nowMs) && (!state.briefing || state.briefing.stage !== stage)) {
        attempted += 1;
        try {
          const r = await generatePersonaBriefing(mcfg, {
            persona: profile.persona || {},
            stage,
            mainTitle,
            sleepHours,
            vitalLabel: (wSt.hostVitalState && wSt.hostVitalState.label) || '平稳',
            studyMinToday,
            remainMin,
            ambientLux: mj.lastReading && mj.lastReading.lux != null ? mj.lastReading.lux : null,
            recentArtifacts: pool.slice(0, 4),
          }, options);
          if (r && r.ok) {
            state.briefing = { ...r, generatedAt: new Date().toISOString() };
            saveState();
            executed.push('briefing');
          }
        } catch (e) {
          markFailed('briefing', nowMs);
          log(`briefing failed: ${e.message || e}`);
        }
      }

      // 2) 自动高质量 AI 跨界顿悟（每日 1 条，替换机械拼词）
      if (attempted < maxTasksPerTick && canTry('epiphany', nowMs) && !state.epiphany && pool.length >= 2) {
        attempted += 1;
        try {
          const a = pool[0];
          const b = pool.find((x) => x.id !== a.id && x.attrId !== a.attrId) || pool[1];
          const r = await generateEpiphanyQuest(mcfg, { artifactA: a, artifactB: b, mainTitle }, options);
          if (r && r.ok) {
            state.epiphany = {
              ...r,
              fromTitles: [a.questTitle, b.questTitle],
              generatedAt: new Date().toISOString(),
            };
            saveState();
            executed.push('epiphany');
          }
        } catch (e) {
          markFailed('epiphany', nowMs);
          log(`epiphany failed: ${e.message || e}`);
        }
      }

      // 3) 自动预热 2 分钟分心破冰微步（主线变化时自动更新；结合 Semantic Core Memory 真实高频分心源）
      const semanticMem = PROACTIVE && typeof PROACTIVE.snapshot === 'function' ? PROACTIVE.snapshot().semanticMemory : null;
      const topDistractSite = (semanticMem && Array.isArray(semanticMem.topDistractionSources) && semanticMem.topDistractionSources[0]) || '娱乐/短视频';
      if (attempted < maxTasksPerTick && canTry('icebreaker', nowMs) && (!state.icebreaker || state.icebreaker.mainTitle !== mainTitle || state.icebreaker.lastTrace !== lastTrace || state.icebreaker.contextual !== true)) {
        attempted += 1;
        try {
          const r = await generateRelapseIcebreaker(mcfg, {
            mainTitle,
            lastTrace,
            siteName: topDistractSite,
            remainMin,
          }, options);
          if (r && r.ok) {
            state.icebreaker = {
              ...r,
              mainTitle,
              lastTrace,
              generatedAt: new Date().toISOString(),
            };
            saveState();
            executed.push('icebreaker');
          }
        } catch (e) {
          markFailed('icebreaker', nowMs);
          log(`icebreaker failed: ${e.message || e}`);
        }
      }

      // 4) 自动知识盲区诊断（笔记数量或遗漏点有变化时自动更新）
      const missed = [];
      for (const a of pool) {
        if (Array.isArray(a.missedCheckpoints)) {
          for (const m of a.missedCheckpoints) if (m) missed.push(`${a.questTitle}：${m}`);
        }
      }
      const blindSig = `${pool.length}:${missed.length}:${mainTitle}`;
      if (attempted < maxTasksPerTick && canTry('blindspots', nowMs) && pool.length >= 1 && (!state.blindspots || state.blindspots.sig !== blindSig)) {
        attempted += 1;
        try {
          const r = await diagnoseKnowledgeBlindspots(mcfg, {
            artifacts: pool,
            missedCheckpoints: missed,
            mainTitle,
          }, options);
          if (r && r.ok) {
            state.blindspots = {
              ...r,
              sig: blindSig,
              generatedAt: new Date().toISOString(),
            };
            saveState();
            executed.push('blindspots');
          }
        } catch (e) {
          markFailed('blindspots', nowMs);
          log(`blindspots failed: ${e.message || e}`);
        }
      }

      // 5) 自动草拟 Obsidian 知识卡（今日有主线且专注达 20+ 分钟，或尚无今日草稿）
      if (attempted < maxTasksPerTick && canTry('autoDraft', nowMs) && mainTitle && (!state.autoDraft || (studyMinToday - (state.lastDraftStudyMin || 0)) >= 25)) {
        attempted += 1;
        try {
          const r = await draftStudyNoteFromContext(mcfg, {
            mainTitle,
            lastTrace,
            durationMin: Math.max(25, studyMinToday),
          }, options);
          if (r && r.ok) {
            state.autoDraft = {
              ...r,
              committed: false,
              generatedAt: new Date().toISOString(),
            };
            state.lastDraftStudyMin = studyMinToday;
            saveState();
            executed.push('autoDraft');
            emitSystemPulse('ai_autodraft', `📝 AI 已为你自动草拟 Obsidian 知识卡《${r.title}》，打开 3.1 工具箱可一键入库`, { priority: 'low' });
          }
        } catch (e) {
          markFailed('autoDraft', nowMs);
          log(`autoDraft failed: ${e.message || e}`);
        }
      }

      // 6) 自动 AI 动态编剧每日奇遇（每日 1 条不重样奇遇）
      if (attempted < maxTasksPerTick && canTry('adventure', nowMs) && !state.adventure) {
        attempted += 1;
        try {
          const attrs = Array.isArray(profile.attributes) ? [...profile.attributes] : [];
          attrs.sort((x, y) => (Number(x.exp) || 0) - (Number(y.exp) || 0));
          const weakAttr = (attrs[0] && attrs[0].name) || '专注力';
          const r = await generateDynamicAdventure(mcfg, {
            mainTitle,
            weakAttr,
            vitalLabel: (wSt.hostVitalState && wSt.hostVitalState.label) || '平稳',
            recentArtifacts: pool.slice(0, 3),
            persona: profile.persona || {},
          }, options);
          if (r && r.ok) {
            state.adventure = { ...r, generatedAt: new Date().toISOString() };
            saveState();
            executed.push('adventure');
          }
        } catch (e) {
          markFailed('adventure', nowMs);
          log(`adventure failed: ${e.message || e}`);
        }
      }

      // 7) 自动 Obsidian 语义双链扫描（笔记数变化时更新）
      const linkSig = `${pool.length}`;
      if (attempted < maxTasksPerTick && canTry('semanticLinks', nowMs) && pool.length >= 2 && (!state.semanticLinks || state.semanticLinks.sig !== linkSig)) {
        attempted += 1;
        try {
          const r = await suggestSemanticLinks(mcfg, { artifacts: pool }, options);
          if (r && r.ok) {
            state.semanticLinks = { ...r, sig: linkSig, generatedAt: new Date().toISOString() };
            saveState();
            executed.push('semanticLinks');
          }
        } catch (e) {
          markFailed('semanticLinks', nowMs);
          log(`semanticLinks failed: ${e.message || e}`);
        }
      }

      // 8) 自动周度 AI 自主调参提案（每 3 天或首次自动评估一次）
      const tuningStale = !state.tuning || (Date.now() - Date.parse(state.tuning.generatedAt || 0) > 3 * 86400000);
      if (attempted < maxTasksPerTick && canTry('tuning', nowMs) && tuningStale) {
        attempted += 1;
        try {
          const ledgerEvents = QUOTA2 && typeof QUOTA2.listEvents === 'function' ? QUOTA2.listEvents(400) : [];
          const causal = computeCausalInsights({ artifacts: pool, ledgerEvents });
          const curFlowMin = Number((profile.rules && profile.rules.recommendedFlowMin) || 25) || 25;
          const r = await proposeAdaptiveTuning(mcfg, {
            causalInsights: causal,
            profile,
            currentFlowMin: curFlowMin,
          }, options);
          if (r && r.ok) {
            let autoApplied = false;
            // 数据满 3 天且低风险心流微调：全自动生效（±5 分钟安全护栏，随时可一键回滚）
            if (!causal.insufficientData && EVOLUTION && typeof EVOLUTION.autoEvolveFlow === 'function') {
              const ev = EVOLUTION.autoEvolveFlow({ targetFlowMin: r.recommendedFlowMin, rationale: r.headline });
              if (ev && ev.ok && ev.changed) autoApplied = true;
            }
            state.tuning = { ...r, applied: autoApplied, generatedAt: new Date().toISOString() };
            saveState();
            executed.push('tuning');
          }
        } catch (e) {
          markFailed('tuning', nowMs);
          log(`tuning failed: ${e.message || e}`);
        }
      }

      // 9) 本地语义向量自动补全（按 SHA-256 去重，增量落库 state.sqlite.embeddings）
      if (attempted < maxTasksPerTick && canTry('embeddings', nowMs) && stateDb && typeof stateDb.getEmbedding === 'function' && typeof stateDb.setEmbedding === 'function' && mcfg?.embeddingModel) {
        const pending = [];
        for (const a of pool.slice(0, 15)) {
          if (!a || !a.id) continue;
          const text = `${a.questTitle || ''}\n${a.note || ''}`.trim();
          if (text.length < 12) continue;
          const textHash = createHash('sha256').update(text).digest('hex').slice(0, 16);
          const existing = stateDb.getEmbedding(a.id, { model: mcfg.embeddingModel, textHash });
          if (!existing) pending.push({ id: a.id, text, textHash });
          if (pending.length >= 2) break;
        }
        if (pending.length) {
          attempted += 1;
          try {
            for (const item of pending) {
              const er = await generateEmbedding(mcfg, item.text);
              if (er && er.ok) {
                stateDb.setEmbedding(item.id, { model: er.model, textHash: item.textHash, vector: er.vector });
              }
            }
            executed.push('embeddings');
          } catch (e) {
            markFailed('embeddings', nowMs);
            log(`embeddings failed: ${e.message || e}`);
          }
        }
      }

      if (EVOLUTION && typeof EVOLUTION.evolveSkillsAndContracts === 'function') {
        try {
          const skRes = EVOLUTION.evolveSkillsAndContracts(now.getTime());
          if (skRes && ((skRes.promoted && skRes.promoted.length) || skRes.archivedContracts > 0)) {
            executed.push('skills');
          }
        } catch (error) {
          log(`skill evolution failed: ${error.message || error}`);
        }
      }

      if (HEALTH && executed.length > 0) {
        HEALTH.recordOk('aiAutopilot', `后台自动更新：${executed.join(', ')}`, 'AI 无感托管');
      }
      return { ok: true, executed };
    } finally {
      running = false;
    }
  }

  function updateCachedField(field, value) {
    state[field] = value;
    saveState();
  }

  function reload() {
    state = loadState();
    failedUntil.clear();
    return getCache();
  }

  return {
    getCache,
    tick,
    updateCachedField,
    reload,
  };
}
