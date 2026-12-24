// StudyGuard 4.0 · 成长核心路由模块（从 guard.mjs 拆出）
import { sendJson } from './http-utils.mjs';
import { computeAutonomyMetrics } from './autonomy-metrics.mjs';
import { buildDigitalTwinSnapshot } from './digital-twin.mjs';
import { gradeFeynmanOffline } from './causal-insights.mjs';

let lastCameraCarePulseAt = 0;
const todayStr = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

// 统一任务/会话完成的用户输入白名单，严禁客户端注入 sessionValidSec / fileChanged / feynmanPassed / forceCrit 等服务端证据
function pickUserCompletionFields(body) {
  return {
    note: typeof body?.note === 'string' ? body.note : '',
    evidenceType: ['process', 'artifact', 'check'].includes(body?.evidenceType) ? body.evidenceType : 'process',
    resumeTarget: typeof body?.resumeTarget === 'string' ? body.resumeTarget : undefined,
    nextStep: typeof body?.nextStep === 'string' ? body.nextStep : undefined,
    markFinished: body?.markFinished === true,
    status: body?.status === 'pending_review' ? 'pending_review' : undefined,
    feynmanAnswer: typeof body?.feynmanAnswer === 'string' ? body.feynmanAnswer : undefined,
    assistanceLevel: body?.assistanceLevel !== undefined ? body.assistanceLevel : undefined,
  };
}

export function suggestPostSessionAction({
  continuousFocusMin = 0,
  ultradianAlert = false,
  vitalState = null,
  dueReviewCount = 0,
  nextTaskTitle = '',
} = {}) {
  if (!Number.isFinite(continuousFocusMin) || continuousFocusMin < 0) {
    throw new TypeError('invalid continuousFocusMin');
  }
  if (!Number.isInteger(dueReviewCount) || dueReviewCount < 0) {
    throw new TypeError('invalid dueReviewCount');
  }
  if (ultradianAlert === true || continuousFocusMin >= 75 || (vitalState && (vitalState.level === 'high_stress' || vitalState.code === 'high-stress'))) {
    return {
      action: 'rest',
      label: '离屏休息 10 分钟固化记忆',
      reason: ultradianAlert === true || continuousFocusMin >= 75 ? 'ultradian_fatigue' : 'high_stress',
    };
  }
  if (dueReviewCount > 0) {
    return {
      action: 'review',
      label: `趁热完成 1 轮碎片复习（${dueReviewCount} 张到期）`,
      reason: 'due_review',
    };
  }
  const cleanNext = String(nextTaskTitle || '').trim();
  if (cleanNext) {
    return {
      action: 'next_task',
      label: `可无缝衔接下一项：${cleanNext.slice(0, 40)}`,
      reason: 'next_task',
    };
  }
  return {
    action: 'idle',
    label: '本轮节奏良好，适当补水放松',
    reason: 'balanced',
  };
}

export function finalizeSettledSession(r, {
  log, LEARNING_PATH, PROJECTS = null, EVAL_ENGINE = null, QUOTA2, MOBILE, quotaAudit, emitSystemPulse,
  note = '', nextSuggestion = null,
  eventPrefix = 'session_settle',
  quotaSource = 'growth_session_settle',
  auditTitle = '专注会话结算',
  fallbackEventTarget = '',
}) {
  let creditedMin = 0;
  if (!r || !r.ok || r.alreadySettled || r.alreadyDone) {
    return { creditedMin, nextSuggestion };
  }
  const verified = !r.pendingReview && ['verified','mastery'].includes(r.trustTier);
  const resolvedSessionId = String(r.sessionId || (r.artifact && r.artifact.sessionId) || '');
  if (verified && EVAL_ENGINE && typeof EVAL_ENGINE.recordCompletedIfAccepted === 'function') {
    EVAL_ENGINE.recordCompletedIfAccepted({
      itemId: String((r.item && r.item.id) || ''),
      sessionId: resolvedSessionId,
    });
  }
  const linkedProjectId = (r.item && r.item.projectId) || (r.artifact && r.artifact.projectId) || '';
  if (!r.pendingReview && linkedProjectId && r.artifact && r.artifact.id && PROJECTS && typeof PROJECTS.recordProjectArtifact === 'function') {
    PROJECTS.recordProjectArtifact(linkedProjectId, r.artifact.id, {
      progressNote: (note && note.trim()) || (r.item && r.item.title) || '',
    });
  }
  if (verified && r.item && r.item.status && LEARNING_PATH && typeof LEARNING_PATH.get === 'function') {
    const learningResult = LEARNING_PATH.get().tasks.some((task) => task.questId === r.item.id)
      ? LEARNING_PATH.recordOutcome({ questId: r.item.id, result: r.item.status === 'done' ? 'completed' : 'partial', difficulty: String(note || '') })
      : null;
    if (learningResult && typeof emitSystemPulse === 'function') {
      emitSystemPulse('learning_feedback', `学习方向任务已收到成长任务反馈：${r.item.title}`, { priority: 'low' });
    }
  }
  if (verified && r.rewardMin > 0 && QUOTA2 && typeof QUOTA2.addEarned === 'function') {
    const targetId = eventPrefix === 'quest'
      ? (r.artifact ? r.artifact.id : fallbackEventTarget)
      : (r.sessionId || (r.artifact ? r.artifact.id : fallbackEventTarget));
    const eventId = `${eventPrefix}:${targetId}`;
    creditedMin = QUOTA2.addEarned(r.rewardMin, {
      eventId,
      source: quotaSource,
      meta: { ...(r.sessionId ? { sessionId: r.sessionId } : {}), questId: (r.item && r.item.id) || fallbackEventTarget, trustTier: r.trustTier },
    });
    if (creditedMin > 0 && typeof quotaAudit === 'function') {
      quotaAudit('earn_quest', creditedMin, `${auditTitle}（${r.trustLabel || '已验证'}）：${r.item.title}`, { questId: r.item.id, ...(r.sessionId ? { sessionId: r.sessionId } : {}), eventId, trustTier: r.trustTier });
    }
  }
  if (typeof emitSystemPulse === 'function') {
    const nextHint = nextSuggestion && nextSuggestion.label ? ` · 建议：${nextSuggestion.label}` : '';
    const notice = verified ? '专注结算完成' : (r.pendingReview ? '已提交，待核对' : '已记录，缺少可验证成果，未增加自由时间');
    emitSystemPulse('session_settled', `${notice}：${(r.item && r.item.title) || ''}${nextHint}`, {
      verified,
      sessionId: resolvedSessionId,
      questId: (r.item && r.item.id) || '',
      artifactId: (r.artifact && r.artifact.id) || '',
      title: (r.item && r.item.title) || '',
      rewardMin: creditedMin,
      nextSuggestion,
    });
  }
  if (MOBILE && typeof MOBILE.publishQuota === 'function') {
    MOBILE.publishQuota().catch(error => log('MOBILE-QUOTA', '', error.message || String(error)));
  }
  return { creditedMin, nextSuggestion };
}

export async function handleGrowthRoutes(req, res, {
  url,
  port,
  cors,
  originOk,
  isExtOrigin,
  allowDirectionDraft = () => false,
  readBody,
  GROWTH,
  QUOTA2,
  VALIDT,
  WATCH,
  OBSIDIAN,
  MOBILE,
  LEARNING_PATH,
  SENSOR_BUS,
  CAMERA_STATE,
  PROACTIVE = null,
  EVOLUTION = null,
  STRENGTH_FRONTIER = null,
  MEMORY_STORE = null,
  PROJECTS = null,
  COMPANION = null,
  EVAL_ENGINE = null,
  embedText = null,
  PAGE,
  cfg,
  emitSystemPulse,
  getAttentionCoherence,
  resolveT2,
  modelCfgOf,
  chatText,
  aiDispatch = null,
  quotaAudit,
  flushValidStudy = null,
  log,
}) {

    if (url === '/api/twin/state' && req.method === 'GET') {
      return sendJson(res, 200, buildDigitalTwinSnapshot({
        GROWTH,
        MEMORY_STORE,
        PROJECTS,
        WATCH,
        EVOLUTION,
        PROACTIVE,
      }), cors);
    }

    if (url === '/api/growth/fsrs-shadow' && req.method === 'GET') {
      return sendJson(res, 200, GROWTH.getFsrsShadowReport(), cors);
    }

    if (url.startsWith('/api/eval/') && EVAL_ENGINE) {
      if (url === '/api/eval/summary' && req.method === 'GET') {
        return sendJson(res, 200, EVAL_ENGINE.getEvalSummary({ days: 30 }), cors);
      }
      if (url === '/api/eval/recommendation' && req.method === 'POST') {
        if (!originOk(req, port)) return sendJson(res, 403, { ok: false, msg: '只接受本机调用' }, cors);
        let body;
        try { body = await readBody(req); } catch (err) {
          return sendJson(res, 400, { ok: false, error: `请求体解析失败：${err.message || String(err)}` }, cors);
        }
        try {
          if (body?.event === 'completed') {
            return sendJson(res, 400, {ok:false, error:'completion_requires_verified_artifact'}, cors);
          }
          return sendJson(res, 200, EVAL_ENGINE.recordRecommendationOutcome(body || {}), cors);
        } catch (err) {
          return sendJson(res, 400, { ok: false, error: err.message || String(err) }, cors);
        }
      }
    }

    if (url === '/api/growth/capabilities' && req.method === 'GET') {
      return sendJson(res, 200, GROWTH.getCapabilitySummary({ days: 30 }), cors);
    }

    if (url === '/api/growth/capabilities/check' && req.method === 'POST') {
      if (!originOk(req, port)) return sendJson(res, 403, { ok: false, msg: '只接受本机调用' }, cors);
      let body;
      try { body = await readBody(req); } catch (err) {
        return sendJson(res, 400, { ok: false, error: `请求体解析失败：${err.message || String(err)}` }, cors);
      }
      try {
        const r = GROWTH.recordDelayedCapabilityCheck(body?.artifactId, {
          intervalDay: body?.intervalDay,
          passed: body?.passed,
          assistanceLevel: body?.assistanceLevel === undefined ? 'independent' : body.assistanceLevel,
          note: typeof body?.note === 'string' ? body.note : '',
        });
        const statusCode = r.ok ? 200 : (r.code === 'CHECK_NOT_DUE' ? 409 : 404);
        return sendJson(res, statusCode, r, cors);
      } catch (err) {
        return sendJson(res, 400, { ok: false, error: err.message || String(err) }, cors);
      }
    }

    if (url.startsWith('/api/companion/') && COMPANION) {
      if (url === '/api/companion/brief' && req.method === 'GET') {
        COMPANION.syncEvidenceToMemory();
        return sendJson(res, 200, COMPANION.buildCompanionBrief(), cors);
      }
      if (url === '/api/companion/strength-profile' && req.method === 'GET') {
        return sendJson(res, 200, { ok: true, profile: COMPANION.getStrengthProfile() }, cors);
      }
      if (url === '/api/companion/chat' && req.method === 'GET') {
        return sendJson(res, 200, { ok: true, history: COMPANION.getChatHistory() }, cors);
      }
      if (!originOk(req, port)) return sendJson(res, 403, { ok: false, msg: '只接受本机调用' }, cors);
      let body;
      try {
        body = await readBody(req);
      } catch (err) {
        return sendJson(res, 400, { ok: false, error: `请求体解析失败：${err.message || String(err)}` }, cors);
      }
      if (url === '/api/companion/chat' && req.method === 'POST') {
        if (body && body.cloudConsent !== undefined && typeof body.cloudConsent !== 'boolean') {
          return sendJson(res, 400, { ok: false, error: 'cloudConsent must be a boolean' }, cors);
        }
        try {
          const r = await COMPANION.chatWithCompanion({
            message: body?.message,
            cloudConsent: body?.cloudConsent === true,
          });
          return sendJson(res, 200, r, cors);
        } catch (err) {
          if (err && err.code === 'CLOUD_CONSENT_REQUIRED') {
            return sendJson(res, 403, { ok: false, code: err.code, error: err.message }, cors);
          }
          if (err instanceof TypeError) {
            return sendJson(res, 400, { ok: false, error: err.message }, cors);
          }
          return sendJson(res, 502, { ok: false, error: err.message || String(err) }, cors);
        }
      }
      if (url === '/api/companion/chat/clear' && req.method === 'POST') {
        return sendJson(res, 200, COMPANION.clearChatHistory(), cors);
      }
      if (url === '/api/companion/strength-profile' && req.method === 'POST') {
        try {
          return sendJson(res, 200, COMPANION.saveStrengthProfile(body || {}), cors);
        } catch (err) {
          return sendJson(res, 400, { ok: false, error: err.message || String(err) }, cors);
        }
      }
      if (url === '/api/companion/discover' && req.method === 'POST') {
        try {
          return sendJson(res, 200, COMPANION.runDirectionDiscovery(body || {}), cors);
        } catch (err) {
          return sendJson(res, 400, { ok: false, error: err.message || String(err) }, cors);
        }
      }
      if (url === '/api/companion/experiment/launch' && req.method === 'POST') {
        try {
          if (body && (Object.hasOwn(body,'draft') || Object.hasOwn(body,'confirmed'))) {
            const host = req.headers.host;
            if (!['127.0.0.1:'+port,'localhost:'+port].includes(host) || req.headers.origin !== 'http://'+host ||
                !/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '')) {
              return sendJson(res,403,{ok:false,error:'forbidden'},cors);
            }
            try {
              if (!allowDirectionDraft()) return sendJson(res,409,{ok:false,error:'active'},cors);
              const result = COMPANION.launchDirectionDraft(body);
              const status = result.ok ? 200 : ['active','partial'].includes(result.error) ? 409 : result.error === 'invalid' ? 400 : 503;
              return sendJson(res,status,status === 503 ? {ok:false,error:'unavailable'} : result,cors);
            } catch {
              return sendJson(res,503,{ok:false,error:'unavailable'},cors);
            }
          }
          const r = COMPANION.launchDirectionExperiment(body || {});
          return sendJson(res, r.ok ? 200 : 400, r, cors);
        } catch (err) {
          return sendJson(res, 400, { ok: false, error: err.message || String(err) }, cors);
        }
      }
    }

    if (url === '/api/growth/autonomy' && req.method === 'GET') {
      const q = GROWTH.loadQuests();
      const verified = (q.artifacts || []).filter((a) => a && a.status === 'verified');
      const nowMs = Date.now();
      const recent7 = verified.filter((a) => nowMs - (Date.parse(a.ts || '') || 0) <= 7 * 86_400_000);
      const prior7 = verified.filter((a) => {
        const age = nowMs - (Date.parse(a.ts || '') || 0);
        return age > 7 * 86_400_000 && age <= 14 * 86_400_000;
      });
      const starts = (q.sessionStarts === undefined ? [] : q.sessionStarts).filter((entry) => {
        const age = nowMs - Date.parse(entry.startedAt);
        return age >= 0 && age <= 14 * 86_400_000;
      });
      const voluntary = starts.filter((entry) => entry.source === 'user');
      const completed = new Set(verified.filter((a) => a.sessionId && a.trustTier !== 'self_report').map((a) => a.sessionId));
      const quietStats = PROACTIVE && typeof PROACTIVE.getQuietStats === 'function' ? PROACTIVE.getQuietStats() : null;
      const evSnap = EVOLUTION && typeof EVOLUTION.getSnapshot === 'function' ? EVOLUTION.getSnapshot() : null;
      const expList = (evSnap && Array.isArray(evSnap.experienceFeedback)) ? evSnap.experienceFeedback : [];
      const totalInterventions = Math.max(
        Number((quietStats && quietStats.deliveredInterventions) || 0),
        expList.length,
      );
      const declined = Math.max(
        Number((quietStats && quietStats.declinedInterventions) || 0),
        expList.filter((e) => e && e.response === 'declined_reminder').length,
      );
      const prevStageId = (quietStats && quietStats.lastAutonomyStageId) || '';
      const autonomy = computeAutonomyMetrics({
        totalSessions: starts.length,
        selfInitiatedSessions: voluntary.length,
        unforcedCompletions: voluntary.filter((entry) => completed.has(entry.sessionId)).length,
        totalInterventions,
        declinedInterventions: Math.min(declined, totalInterventions),
        recentOutputCount: recent7.filter((a) => {
          const tier = a.receipt && a.receipt.growthScore && a.receipt.growthScore.tier;
          return tier ? (tier === 'output' || tier === 'mastery' || tier === 'transfer') : !a.autoSettled;
        }).length,
        priorOutputCount: prior7.filter((a) => {
          const tier = a.receipt && a.receipt.growthScore && a.receipt.growthScore.tier;
          return tier ? (tier === 'output' || tier === 'mastery' || tier === 'transfer') : !a.autoSettled;
        }).length,
        prevStageId,
      });
      if (PROACTIVE && typeof PROACTIVE.setLastAutonomyStageId === 'function' && autonomy.stage && autonomy.stage.id) {
        PROACTIVE.setLastAutonomyStageId(autonomy.stage.id);
      }
      return sendJson(res, 200, { ok: true, ...autonomy, restDayActive: quietStats?.restDayDate === todayStr() }, cors);
    }

    if (url === '/api/proactive/rest-day' && req.method === 'POST') {
      if (!originOk(req, port)) return sendJson(res, 403, { ok: false, msg: '只接受本机调用' }, cors);
      if (!PROACTIVE || typeof PROACTIVE.setRestDay !== 'function') return sendJson(res, 503, { ok: false, error: 'proactive unavailable' }, cors);
      const body = await readBody(req);
      const enabled = body?.enabled !== false;
      return sendJson(res, 200, PROACTIVE.setRestDay(enabled ? todayStr() : ''), cors);
    }

    if (url === '/api/proactive/decline' && req.method === 'POST') {
      if (!originOk(req, port)) return sendJson(res, 403, { ok: false, msg: '只接受本机调用' }, cors);
      if (!PROACTIVE || typeof PROACTIVE.recordInterventionDecline !== 'function') return sendJson(res, 503, { ok: false, error: 'proactive unavailable' }, cors);
      return sendJson(res, 200, PROACTIVE.recordInterventionDecline(), cors);
    }

    if (url.startsWith('/api/memory/') && MEMORY_STORE) {
      if (url === '/api/memory/list' && req.method === 'GET') {
        const u = new URL(req.url || url, 'http://127.0.0.1');
        return sendJson(res, 200, MEMORY_STORE.listMemories({
          category: u.searchParams.get('category') || '',
          provenance: u.searchParams.get('provenance') || '',
        }), cors);
      }
      if (url.startsWith('/api/memory/search') && req.method === 'GET') {
        const u = new URL(req.url || url, 'http://127.0.0.1');
        const qStr = u.searchParams.get('q') || '';
        const rawLim = u.searchParams.get('limit');
        const limit = rawLim === null || rawLim === '' ? 8 : Number(rawLim);
        try {
          const items = typeof MEMORY_STORE.searchMemoriesHybrid === 'function'
            ? await MEMORY_STORE.searchMemoriesHybrid(qStr, {
                limit,
                category: u.searchParams.get('category') || '',
                embedFn: typeof embedText === 'function' ? embedText : null,
              })
            : MEMORY_STORE.searchMemories(qStr, {
                limit,
                category: u.searchParams.get('category') || '',
              });
          return sendJson(res, 200, { ok: true, items }, cors);
        } catch (err) {
          return sendJson(res, 400, { ok: false, error: err.message || String(err) }, cors);
        }
      }
      if (!originOk(req, port)) return sendJson(res, 403, { ok: false, msg: '只接受本机调用' }, cors);
      const body = await readBody(req);
      if (url === '/api/memory/add' && req.method === 'POST') {
        try {
          const r = MEMORY_STORE.addMemory(body || {});
          if (r.ok && r.item && typeof embedText === 'function' && typeof MEMORY_STORE.indexMemoryEmbedding === 'function') {
            const vec = await embedText(r.item.summary);
            if (Array.isArray(vec) && vec.length) MEMORY_STORE.indexMemoryEmbedding(r.item.id, vec);
          }
          return sendJson(res, 200, r, cors);
        } catch (err) {
          return sendJson(res, 400, { ok: false, error: err.message || String(err) }, cors);
        }
      }
      if (url === '/api/memory/confirm' && req.method === 'POST') {
        try {
          const r = MEMORY_STORE.confirmMemory(body?.id, { summary: body?.summary });
          if (r.ok && r.item && body?.summary !== undefined && typeof embedText === 'function' && typeof MEMORY_STORE.indexMemoryEmbedding === 'function') {
            const vec = await embedText(r.item.summary);
            if (Array.isArray(vec) && vec.length) MEMORY_STORE.indexMemoryEmbedding(r.item.id, vec);
          }
          return sendJson(res, r.ok ? 200 : 404, r, cors);
        } catch (err) {
          return sendJson(res, 400, { ok: false, error: err.message || String(err) }, cors);
        }
      }
      if (url === '/api/memory/correct' && req.method === 'POST') {
        try {
          const r = MEMORY_STORE.correctMemory(body?.id, { summary: body?.summary, reason: body?.reason });
          if (r.ok && r.item && typeof embedText === 'function' && typeof MEMORY_STORE.indexMemoryEmbedding === 'function') {
            const vec = await embedText(r.item.summary);
            if (Array.isArray(vec) && vec.length) MEMORY_STORE.indexMemoryEmbedding(r.item.id, vec);
          }
          return sendJson(res, r.ok ? 200 : 404, r, cors);
        } catch (err) {
          return sendJson(res, 400, { ok: false, error: err.message || String(err) }, cors);
        }
      }
      if (url === '/api/memory/prune-expired' && req.method === 'POST') {
        return sendJson(res, 200, MEMORY_STORE.pruneExpiredMemories(), cors);
      }
      if (url === '/api/memory/update' && req.method === 'POST') {
        try {
          const r = MEMORY_STORE.updateMemory(body?.id, { summary: body?.summary, locked: body?.locked });
          if (r.ok && r.item && body?.summary !== undefined && typeof embedText === 'function' && typeof MEMORY_STORE.indexMemoryEmbedding === 'function') {
            const vec = await embedText(r.item.summary);
            if (Array.isArray(vec) && vec.length) MEMORY_STORE.indexMemoryEmbedding(r.item.id, vec);
          }
          return sendJson(res, r.ok ? 200 : 404, r, cors);
        } catch (err) {
          return sendJson(res, 400, { ok: false, error: err.message || String(err) }, cors);
        }
      }
      if (url === '/api/memory/forget' && req.method === 'POST') {
        try {
          const r = MEMORY_STORE.forgetMemory(body?.id, { hardDelete: body?.hardDelete === true });
          return sendJson(res, r.ok ? 200 : 404, r, cors);
        } catch (err) {
          return sendJson(res, 400, { ok: false, error: err.message || String(err) }, cors);
        }
      }
      if (url === '/api/memory/never-record' && req.method === 'POST') {
        try {
          return sendJson(res, 200, MEMORY_STORE.setNeverRecordTopics(body?.topics), cors);
        } catch (err) {
          return sendJson(res, 400, { ok: false, error: err.message || String(err) }, cors);
        }
      }
    }

    if (url.startsWith('/api/projects') && PROJECTS) {
      if (url === '/api/projects' && req.method === 'GET') {
        return sendJson(res, 200, { ...PROJECTS.listProjects(), activeResume: PROJECTS.getActiveResumeContext() }, cors);
      }
      if (url.split('?')[0] === '/api/projects/coach' && req.method === 'GET') {
        const parsed = new URL(req.url || url, 'http://127.0.0.1');
        const pid = String(parsed.searchParams.get('id') || '').trim();
        if (!pid) return sendJson(res, 400, { ok: false, error: 'id is required' }, cors);
        const q = GROWTH.loadQuests();
        const coached = PROJECTS.analyzeProjectCoaching(pid, {
          artifacts: q.artifacts || [],
          frictionTags: q.frictionTags || [],
        });
        return sendJson(res, coached.ok ? 200 : 404, coached, cors);
      }
      if (url.split('?')[0] === '/api/projects/export' && req.method === 'GET') {
        const parsed = new URL(req.url, 'http://127.0.0.1');
        const pid = String(parsed.searchParams.get('id') || '').trim();
        if (!pid) return sendJson(res, 400, { ok: false, error: 'id is required' }, cors);
        const q = GROWTH.loadQuests();
        const byId = {};
        for (const a of (q.artifacts || [])) {
          if (a && a.id) byId[a.id] = a;
        }
        const exported = PROJECTS.exportProjectMarkdown(pid, byId);
        return sendJson(res, exported.ok ? 200 : 404, exported, cors);
      }
      if (!originOk(req, port)) return sendJson(res, 403, { ok: false, msg: '只接受本机调用' }, cors);
      const body = await readBody(req);
      if (url === '/api/projects' && req.method === 'POST') {
        return sendJson(res, 200, PROJECTS.createProject(body || {}), cors);
      }
      if (url === '/api/projects/pilot-review' && req.method === 'POST') {
        if (!req.headers?.origin || !['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket?.remoteAddress)) {
          return sendJson(res, 403, { ok: false, error: 'local_review_only' }, cors);
        }
        const result = PROJECTS.reviewPilot(body || {});
        const conflict = result.error === 'stale_review' || result.error === 'stage_changed';
        res.setHeader('Cache-Control', 'no-store');
        return sendJson(res, result.ok ? 200 : conflict ? 409 : 400, result, cors);
      }
      if (url === '/api/projects/resume-task' && req.method === 'POST') {
        const active = PROJECTS.getActiveResumeContext();
        if (!active || !active.nextConcreteStep || active.projectId !== body?.projectId
          || active.milestoneId !== body.milestoneId || active.nextConcreteStep !== body.nextConcreteStep) {
          return sendJson(res, 409, { ok: false, error: '项目进度已变更，请刷新后重试' }, cors);
        }
        const { projectId, milestoneId, nextConcreteStep: title } = active;
        const existing = GROWTH.loadQuests().main.find((task) => task.status === 'active'
          && task.projectId === projectId && (task.milestoneId || '') === milestoneId && task.title === title);
        const item = existing || GROWTH.createQuest({ kind: 'main', title, projectId, milestoneId, estMin: body.estMin });
        return sendJson(res, 200, { ok: true, item }, cors);
      }
      if (url === '/api/projects/checkpoint' && req.method === 'POST') {
        return sendJson(res, 200, PROJECTS.updateCheckpoint(body?.projectId, body || {}), cors);
      }
      if (url === '/api/projects/milestone/complete' && req.method === 'POST') {
        return sendJson(res, 200, PROJECTS.completeMilestone(body?.projectId, body?.milestoneId), cors);
      }
    }

    if (url === '/api/growth/strength-frontier' && req.method === 'GET') {
      if (!STRENGTH_FRONTIER) return sendJson(res, 503, { ok: false, error: 'frontier store unavailable' }, cors);
      const state = STRENGTH_FRONTIER.getState();
      return sendJson(res, 200, { ok: true, state }, cors);
    }

    if (url === '/api/growth/strength-frontier/refresh' && req.method === 'POST') {
      if (!originOk(req, port)) return sendJson(res, 403, { ok: false, msg: '只接受本机调用' }, cors);
      if (!STRENGTH_FRONTIER) return sendJson(res, 503, { ok: false, error: 'frontier store unavailable' }, cors);
      let body;
      try {
        body = await readBody(req);
      } catch (err) {
        return sendJson(res, 400, { ok: false, error: `请求体解析失败：${err.message || String(err)}` }, cors);
      }
      if (body && body.force !== undefined && typeof body.force !== 'boolean') {
        return sendJson(res, 400, { ok: false, error: 'force must be a boolean' }, cors);
      }
      if (body && body.cloudConsent !== undefined && typeof body.cloudConsent !== 'boolean') {
        return sendJson(res, 400, { ok: false, error: 'cloudConsent must be a boolean' }, cors);
      }
      const dash = GROWTH.getDashboard({});
      try {
        const result = await STRENGTH_FRONTIER.refresh({
          recentArtifacts: (dash && dash.recentArtifacts) || [],
          force: body?.force === true,
          cloudConsent: body?.cloudConsent === true,
        });
        if (result && result.ok && result.refreshed) {
          emitSystemPulse(
            'frontier-updated',
            `时代前沿方向已更新：已结合 ${result.state.eraYear} 年趋势与你的近期成果完成前沿校准`,
            {
              title: '时代前沿方向已更新',
              eraYear: result.state.eraYear,
              source: result.state.source,
              updatedAt: result.state.updatedAt,
            },
          );
        }
        return sendJson(res, 200, result, cors);
      } catch (err) {
        if (err && err.code === 'CLOUD_CONSENT_REQUIRED') {
          return sendJson(res, 403, { ok: false, code: err.code, error: err.message }, cors);
        }
        return sendJson(res, 502, { ok: false, error: err.message || String(err) }, cors);
      }
    }

    if (url === '/api/growth/quests' && req.method === 'POST') {
      if (!originOk(req, port)) return sendJson(res, 403, { ok: false, msg: '只接受本机调用' }, cors);
      const body = await readBody(req);
      const item = GROWTH.createQuest(body || {});
      MOBILE.publishQuota().catch(error => log('MOBILE-QUOTA', '', error.message || String(error)));
      return sendJson(res, 200, { ok: true, item }, cors);
    }

    if (url === '/api/growth/reentry' && req.method === 'POST') {
      if (!originOk(req, port)) return sendJson(res, 403, { ok: false, msg: '只接受本机调用' }, cors);
      const result = GROWTH.createReentryQuest();
      if (result.ok) MOBILE.publishQuota().catch((e) => log('MOBILE-QUOTA', '', e.message || String(e)));
      return sendJson(res, result.ok ? 200 : 409, result, cors);
    }

    if (url === '/api/growth/quests/update' && req.method === 'POST') {
      if (!originOk(req, port)) return sendJson(res, 403, { ok: false, msg: '只接受本机调用' }, cors);
      const body = await readBody(req);
      const r = GROWTH.updateQuest(String(body.id || ''), body || {});
      if (r.ok) MOBILE.publishQuota().catch(error => log('MOBILE-QUOTA', '', error.message || String(error)));
      return sendJson(res, r.ok ? 200 : 400, r, cors);
    }

    if (['/api/growth/quests/delete','/api/growth/quests/restore','/api/growth/quests/reorder'].includes(url) && req.method === 'POST') {
      if (!originOk(req, port)) return sendJson(res, 403, { ok: false, msg: '只接受本机调用' }, cors);
      const body = await readBody(req);
      const r = url.endsWith('/restore') ? GROWTH.restoreQuest(body.token)
        : url.endsWith('/reorder') ? GROWTH.reorderMain(body.ids)
        : GROWTH.deleteQuest(String(body.id || ''),body.allowUndo === true);
      if (r.ok) MOBILE.publishQuota().catch(error => log('MOBILE-QUOTA', '', error.message || String(error)));
      return sendJson(res, r.ok ? 200 : 400, r, cors);
    }

    if (url === '/api/growth/session/start' && req.method === 'POST') {
      if (!originOk(req, port)) return sendJson(res, 403, { ok: false, msg: '只接受本机调用' }, cors);
      const body = await readBody(req);
      const validSec = (VALIDT.summary() || {}).validSec || 0;
      const r = GROWTH.startSession(String(body.id || ''), { validSec, durationMin: body.durationMin });
      if (r.ok) emitSystemPulse('session_changed', '');
      if (r.ok) MOBILE.publishQuota().catch(error => log('MOBILE-QUOTA', '', error.message || String(error)));
      return sendJson(res, r.ok ? 200 : 400, r, cors);
    }

    if (url === '/api/growth/session/pause' && req.method === 'POST') {
      if (!originOk(req, port)) return sendJson(res, 403, { ok: false, msg: '只接受本机调用' }, cors);
      const body = await readBody(req);
      if (typeof body?.sessionId !== 'string' || !body.sessionId.trim()) {
        return sendJson(res, 400, { ok: false, error: 'session_id_required' }, cors);
      }
      const r = GROWTH.pauseSession(body.sessionId);
      if (r.ok) emitSystemPulse('session_changed', '');
      if (r.ok) MOBILE.publishQuota().catch(error => log('MOBILE-QUOTA', '', error.message || String(error)));
      return sendJson(res, r.ok ? 200 : 409, r, cors);
    }

    if (url === '/api/growth/session/resume' && req.method === 'POST') {
      if (!originOk(req, port)) return sendJson(res, 403, { ok: false, msg: '只接受本机调用' }, cors);
      const body = await readBody(req);
      if (typeof body?.sessionId !== 'string' || !body.sessionId.trim()) {
        return sendJson(res, 400, { ok: false, error: 'session_id_required' }, cors);
      }
      const r = GROWTH.resumeSession(body.sessionId);
      if (r.ok) emitSystemPulse('session_changed', '');
      if (r.ok) MOBILE.publishQuota().catch(error => log('MOBILE-QUOTA', '', error.message || String(error)));
      return sendJson(res, r.ok ? 200 : 409, r, cors);
    }

    if (url === '/api/growth/session/stop' && req.method === 'POST') {
      if (!originOk(req, port)) return sendJson(res, 403, { ok: false, msg: '只接受本机调用' }, cors);
      const body = await readBody(req);
      if (typeof body?.sessionId !== 'string' || !body.sessionId.trim()) {
        return sendJson(res, 400, { ok: false, error: 'session_id_required' }, cors);
      }
      const r = GROWTH.clearSession(body.sessionId);
      if (r.ok) emitSystemPulse('session_changed', '');
      if (r.ok && !r.decisionTimerOnly && typeof flushValidStudy === 'function') flushValidStudy(true);
      if (r.ok && !r.decisionTimerOnly) MOBILE.publishQuota().catch(error => log('MOBILE-QUOTA', '', error.message || String(error)));
      return sendJson(res, r.ok ? 200 : 409, r, cors);
    }

    if (url === '/api/growth/session/settle' && req.method === 'POST') {
      if (!originOk(req, port)) return sendJson(res, 403, { ok: false, msg: '只接受本机调用' }, cors);
      let body;
      try {
        body = await readBody(req);
      } catch (err) {
        return sendJson(res, 400, { ok: false, error: `请求体解析失败：${err.message || String(err)}` }, cors);
      }
      const sessionId = typeof body?.sessionId === 'string' ? body.sessionId.trim() : '';
      if (!sessionId) {
        return sendJson(res, 400, { ok: false, error: 'sessionId is required' }, cors);
      }
      const active = GROWTH.loadQuests().activeSession;
      if (active?.sessionId === sessionId && !active.decisionTimerOnly && typeof flushValidStudy === 'function') flushValidStudy(true);
      const currentValidSec = (VALIDT.summary() || {}).validSec || 0;
      const wLatest = (WATCH.status() || {}).latest;
      const sleepMeta = wLatest && wLatest.metricMeta && wLatest.metricMeta.sleep;
      const watchSleepHours = (sleepMeta && sleepMeta.quality === 'ok' && !sleepMeta.stale)
        ? Number(wLatest.metrics && wLatest.metrics.sleep && wLatest.metrics.sleep.hours)
        : NaN;

      const questIdStr = typeof body?.questId === 'string' ? body.questId.trim() : '';
      // 仅透传会话标识、任务标识与用户成果说明，严禁客户端注入 sessionValidSec / fileChanged 等服务端实测证据
      const r = GROWTH.settleSession({
        ...pickUserCompletionFields(body),
        feynmanToken: body.feynmanToken,
        sessionId,
        questId: questIdStr,
        currentValidSec,
        watchSleepHours,
        remainMin: (QUOTA2.summary() || {}).remainMin,
      });
      const afterQuests = r && r.ok ? GROWTH.loadQuests() : null;
      const nowMs = Date.now();
      const dueReviewCount = afterQuests
        ? (afterQuests.artifacts || []).filter((a) => {
          const dueAt = a && (a.nextRecallAt || a.nextReviewAt);
          return Boolean(a && a.status === 'verified' && dueAt && Date.parse(dueAt) <= nowMs);
        }).length
        : 0;
      const resumeNext = PROJECTS && typeof PROJECTS.getActiveResumeContext === 'function'
        ? (PROJECTS.getActiveResumeContext()?.nextConcreteStep || '')
        : '';
      const firstActiveMain = afterQuests
        ? ((afterQuests.main || []).find((m) => m && !m.doneToday && (!m.status || m.status === 'active'))?.title || '')
        : '';
      const wStatus = (WATCH && typeof WATCH.status === 'function' ? WATCH.status() : {}) || {};
      const nextSuggestion = r && r.ok
        ? suggestPostSessionAction({
          continuousFocusMin: Math.round(currentValidSec / 60),
          vitalState: wStatus.hostVitalState || null,
          dueReviewCount,
          nextTaskTitle: resumeNext || firstActiveMain,
        })
        : null;
      const { creditedMin } = finalizeSettledSession(r, {
        log, LEARNING_PATH,
        PROJECTS,
        EVAL_ENGINE,
        QUOTA2,
        MOBILE,
        quotaAudit,
        emitSystemPulse,
        note: typeof body?.note === 'string' ? body.note : '',
        nextSuggestion,
      });
      return sendJson(res, r.ok ? 200 : 400, { ...r, creditedMin, nextSuggestion, quota: QUOTA2.summary() }, cors);
    }

    if (url === '/api/growth/quests/complete' && req.method === 'POST') {
      if (!originOk(req, port)) return sendJson(res, 403, { ok: false, msg: '只接受本机调用' }, cors);
      let body;
      try {
        body = await readBody(req);
      } catch (err) {
        return sendJson(res, 400, { ok: false, error: `请求体解析失败：${err.message || String(err)}` }, cors);
      }
      const active = GROWTH.loadQuests().activeSession;
      if (active && active.questId === body.id && !active.decisionTimerOnly && typeof flushValidStudy === 'function') flushValidStudy(true);
      const currentValidSec = (VALIDT.summary() || {}).validSec || 0;
      const wLatest = (WATCH.status() || {}).latest;
      const sleepMeta = wLatest && wLatest.metricMeta && wLatest.metricMeta.sleep;
      const watchSleepHours = (sleepMeta && sleepMeta.quality === 'ok' && !sleepMeta.stale)
        ? Number(wLatest.metrics && wLatest.metrics.sleep && wLatest.metrics.sleep.hours)
        : NaN;

      const questIdStr = String(body.id || '').trim();

      const r = GROWTH.completeQuest(questIdStr, {
        ...pickUserCompletionFields(body),
        feynmanToken: body.feynmanToken,
        currentValidSec,
        watchSleepHours,
        remainMin: (QUOTA2.summary() || {}).remainMin,
      });
      const { creditedMin } = finalizeSettledSession(r, {
        log,
        LEARNING_PATH,
        PROJECTS,
        EVAL_ENGINE,
        QUOTA2,
        MOBILE,
        quotaAudit,
        emitSystemPulse,
        note: typeof body?.note === 'string' ? body.note : '',
        eventPrefix: 'quest',
        quotaSource: 'growth_quest',
        auditTitle: '成长任务',
        fallbackEventTarget: questIdStr,
      });
      return sendJson(res, r.ok ? 200 : 400, { ...r, creditedMin, quota: QUOTA2.summary() }, cors);
    }

    if (url === '/api/growth/quests/revoke' && req.method === 'POST') {
      if (!originOk(req, port)) return sendJson(res, 403, { ok: false, msg: '只接受本机调用' }, cors);
      const body = await readBody(req);
      const artifactId = String(body.artifactId || '');
      const r = GROWTH.revokeArtifact(artifactId, { reason: body.reason || '诚实撤回未完成任务' });
      if (r.ok && !r.alreadyRevoked && r.revertMin > 0) {
        const eventId = `revoke:${artifactId}`;
        QUOTA2.addAdjustmentSec(-r.revertMin * 60, `诚实撤回：${r.artifact.questTitle}`, { eventId, source: 'honest_revoke' });
        quotaAudit('adjustment', -r.revertMin, `诚实撤回：${r.artifact.questTitle}`, { eventId, artifactId });
      }
      MOBILE.publishQuota().catch(error => log('MOBILE-QUOTA', '', error.message || String(error)));
      return sendJson(res, r.ok ? 200 : 400, { ...r, quota: QUOTA2.summary() }, cors);
    }

    if (url === '/api/growth/friction-tag' && req.method === 'POST') {
      if (!originOk(req, port)) return sendJson(res, 403, { ok: false, msg: '只接受本机调用' }, cors);
      let body;
      try {
        body = await readBody(req);
      } catch (err) {
        return sendJson(res, 400, { ok: false, error: `请求体解析失败：${err.message || String(err)}` }, cors);
      }
      try {
        const r = GROWTH.recordFrictionTag(body || {});
        if (r.ok && body?.tag === 'stuck' && PROJECTS && typeof PROJECTS.updateCheckpoint === 'function') {
          let targetProjectId = typeof body?.projectId === 'string' ? body.projectId.trim() : '';
          if (!targetProjectId && (body?.questId || body?.artifactId)) {
            const q = GROWTH.loadQuests();
            if (body?.questId) {
              const allQ = [...(q.main || []), ...(q.daily || []), ...(q.events || [])];
              const hitQ = allQ.find((item) => item && item.id === String(body.questId).trim());
              if (hitQ && hitQ.projectId) targetProjectId = hitQ.projectId;
            }
            if (!targetProjectId && body?.artifactId) {
              const hitA = (q.artifacts || []).find((a) => a && a.id === String(body.artifactId).trim());
              if (hitA && hitA.projectId) targetProjectId = hitA.projectId;
            }
          }
          if (targetProjectId) {
            PROJECTS.updateCheckpoint(targetProjectId, {
              currentBlocker: (typeof body?.note === 'string' && body.note.trim()) || '专注中途遇到卡点',
            });
          }
        }
        return sendJson(res, 200, r, cors);
      } catch (err) {
        return sendJson(res, 400, { ok: false, error: err.message || String(err) }, cors);
      }
    }

    if (url === '/api/growth/artifacts/feedback' && req.method === 'POST') {
      if (!originOk(req, port)) return sendJson(res, 403, { ok: false, msg: '只接受本机调用' }, cors);
      let body;
      try {
        body = await readBody(req);
      } catch (err) {
        return sendJson(res, 400, { ok: false, error: `请求体解析失败：${err.message || String(err)}` }, cors);
      }
      try {
        const r = GROWTH.recordRealWorldFeedback(body?.artifactId, {
          outcome: body?.outcome,
          note: typeof body?.note === 'string' ? body.note : '',
        });
        return sendJson(res, r.ok ? 200 : 404, r, cors);
      } catch (err) {
        return sendJson(res, 400, { ok: false, error: err.message || String(err) }, cors);
      }
    }

    if (url === '/api/growth/artifacts/transfer' && req.method === 'POST') {
      if (!originOk(req, port)) return sendJson(res, 403, { ok: false, msg: '只接受本机调用' }, cors);
      let body;
      try {
        body = await readBody(req);
      } catch (err) {
        return sendJson(res, 400, { ok: false, error: `请求体解析失败：${err.message || String(err)}` }, cors);
      }
      const srcId = typeof body?.sourceArtifactId === 'string' ? body.sourceArtifactId.trim() : '';
      const dstId = typeof body?.targetArtifactId === 'string' ? body.targetArtifactId.trim() : '';
      if (!srcId || !dstId || srcId === dstId) {
        return sendJson(res, 400, { ok: false, error: 'sourceArtifactId and targetArtifactId must be distinct non-empty strings' }, cors);
      }
      const r = GROWTH.linkArtifactTransfer(srcId, dstId, typeof body?.note === 'string' ? body.note : '');
      return sendJson(res, r.ok ? 200 : 404, r, cors);
    }

    if (url === '/api/growth/quality-summary' && req.method === 'GET') {
      const u = new URL(req.url || url, 'http://127.0.0.1');
      const rawDays = u.searchParams.get('days');
      const days = rawDays === null ? 30 : Number(rawDays);
      if (!Number.isFinite(days) || days <= 0 || days > 365) {
        return sendJson(res, 400, { ok: false, error: 'days must be a number between 1 and 365' }, cors);
      }
      return sendJson(res, 200, GROWTH.getGrowthQualitySummary({ days }), cors);
    }

    if (url === '/api/growth/recall' && req.method === 'POST') {
      if (!originOk(req, port)) return sendJson(res, 403, { ok: false, msg: '只接受本机调用' }, cors);
      const body = await readBody(req);
      const r = GROWTH.completeRecall(String(body.artifactId || ''), {
        remembered: body.remembered !== false,
        rating: body.rating != null ? Number(body.rating) : null,
      });
      if (r.ok) MOBILE.publishQuota().catch(error => log('MOBILE-QUOTA', '', error.message || String(error)));
      return sendJson(res, r.ok ? 200 : 400, r, cors);
    }

    if (url === '/api/growth/encounter' && req.method === 'POST') {
      if (!originOk(req, port)) return sendJson(res, 403, { ok: false, msg: '只接受本机调用' }, cors);
      const vitalState = (WATCH.status() || {}).hostVitalState || null;
      const r = GROWTH.rollEncounter({ vitalState });
      if (r.ok) MOBILE.publishQuota().catch(error => log('MOBILE-QUOTA', '', error.message || String(error)));
      return sendJson(res, 200, r, cors);
    }

    if (url === '/api/growth/trials' && req.method === 'POST') {
      if (!originOk(req, port)) return sendJson(res, 403, { ok: false, msg: '只接受本机调用' }, cors);
      const body = await readBody(req);
      const r = GROWTH.createTrial(body || {});
      return sendJson(res, r.ok ? 200 : 400, r, cors);
    }

    if (url === '/api/growth/trials/step' && req.method === 'POST') {
      if (!originOk(req, port)) return sendJson(res, 403, { ok: false, msg: '只接受本机调用' }, cors);
      const body = await readBody(req);
      const r = GROWTH.advanceTrialStep(String(body.trialId || ''), String(body.stepId || ''), { note: body.note || '', remainMin: (QUOTA2.summary() || {}).remainMin });
      if (r.ok && r.cleared && r.rewardMin > 0) {
        const eventId = `trial_clear:${body.trialId}`;
        const got = QUOTA2.addEarned(r.rewardMin, { eventId, source: 'growth_trial', meta: { trialId: body.trialId } });
        if (got > 0) quotaAudit('earn_quest', got, `试炼通关：${r.trial.title}`, { eventId });
      }
      if (r.ok) {
        MOBILE.publishQuota().catch(error => log('MOBILE-QUOTA', '', error.message || String(error)));
        emitSystemPulse(r.cleared ? 'trial_clear' : 'trial_step', r.cleared ? `阶段试炼「${r.trial.title}」通关 +${r.rewardExp} EXP` : `推进试炼节点 +${r.rewardExp} EXP`, { rewardExp: r.rewardExp });
      }
      return sendJson(res, r.ok ? 200 : 400, { ...r, quota: QUOTA2.summary() }, cors);
    }

    if (url === '/api/growth/trials/match' && req.method === 'POST') {
      if (!originOk(req, port)) return sendJson(res, 403, { ok: false, msg: '只接受本机调用' }, cors);
      const body = await readBody(req);
      const r = GROWTH.resolveTrialMatch(String(body.matchId || ''), {
        action: body.action,
        trialId: body.trialId,
        stepId: body.stepId,
        remainMin: (QUOTA2.summary() || {}).remainMin,
      });
      if (r.ok && r.advance?.cleared && r.advance.rewardMin > 0) {
        const eventId = `trial_match_clear:${body.matchId}`;
        const got = QUOTA2.addEarned(r.advance.rewardMin, { eventId, source: 'growth_trial', meta: { trialId: r.advance.trial.id } });
        if (got > 0) quotaAudit('earn_quest', got, `试炼通关：${r.advance.trial.title}`, { eventId });
      }
      if (r.ok) {
        MOBILE.publishQuota().catch(error => log('MOBILE-QUOTA', '', error.message || String(error)));
        if (r.advance) emitSystemPulse(r.advance.cleared ? 'trial_clear' : 'trial_step', r.advance.cleared ? `阶段试炼「${r.advance.trial.title}」通关 +${r.advance.rewardExp} EXP` : `确认试炼关联并推进节点 +${r.advance.rewardExp} EXP`, { rewardExp: r.advance.rewardExp });
      }
      return sendJson(res, r.ok ? 200 : 400, { ...r, quota: QUOTA2.summary() }, cors);
    }

    if (url === '/api/camera/pulse' && req.method === 'POST') {
      if (!originOk(req, port)) return sendJson(res, 403, { ok: false, msg: '只接受本机调用' }, cors);
      const body = await readBody(req);
      const enabled = body.enabled !== false;
      CAMERA_STATE.enabled = enabled;
      CAMERA_STATE.present = !!body.present;
      CAMERA_STATE.awaySec = Math.max(0, Math.round(Number(body.awaySec) || 0));
      CAMERA_STATE.ambientLuma = Math.max(0, Math.min(255, Math.round(Number(body.ambientLuma) || 120)));
      CAMERA_STATE.postureHint = ['normal', 'too_close', 'dark_room'].includes(body.postureHint) ? body.postureHint : 'normal';
      CAMERA_STATE.updatedAt = Date.now();
      if (!enabled) {
        emitSystemPulse('camera_disabled', '', { enabled: false });
      }
      if (enabled) {
        SENSOR_BUS.ingest({
          deviceId: 'pc-camera',
          deviceName: '本地视觉感知',
          deviceType: 'camera',
          capabilities: ['presence', 'environment'],
          ttlSec: 30,
          confidence: 0.9,
          signals: {
            present: CAMERA_STATE.present,
            awaySec: CAMERA_STATE.awaySec,
            ambientLuma: CAMERA_STATE.ambientLuma,
            postureHint: CAMERA_STATE.postureHint,
          },
        });
      }

      // 护眼/环境光温和提醒（20 分钟冷却，绝不刷屏）
      const nowMs = Date.now();
      if (enabled && CAMERA_STATE.present && nowMs - lastCameraCarePulseAt >= 20 * 60_000) {
        if (CAMERA_STATE.postureHint === 'too_close') {
          lastCameraCarePulseAt = nowMs;
          emitSystemPulse('camera_care', '◉ 视觉护眼提醒：距离屏幕偏近，建议微微后仰放松颈椎与睫状肌', { priority: 'low' });
        } else if (CAMERA_STATE.ambientLuma < 28 && (new Date().getHours() >= 19 || new Date().getHours() < 6)) {
          lastCameraCarePulseAt = nowMs;
          emitSystemPulse('camera_care', '◉ 环境光偏暗（亮度 ' + CAMERA_STATE.ambientLuma + '）：建议打开台灯，避免夜间用眼疲劳', { priority: 'low' });
        }
      }
      return sendJson(res, 200, { ok: true, cameraState: CAMERA_STATE }, cors);
    }

    // (/api/devices/* 与 /api/mijia/* 已统一迁移至 routes-integration.mjs)

    if (url === '/api/growth/trials/reset-step' && req.method === 'POST') {
      if (!originOk(req, port)) return sendJson(res, 403, { ok: false, msg: '只接受本机调用' }, cors);
      const body = await readBody(req);
      const r = GROWTH.resetTrialStep(String(body.trialId || ''), String(body.stepId || ''));
      if (r.ok) MOBILE.publishQuota().catch(error => log('MOBILE-QUOTA', '', error.message || String(error)));
      return sendJson(res, r.ok ? 200 : 400, r, cors);
    }

    if (url === '/api/growth/trials/delete' && req.method === 'POST') {
      if (!originOk(req, port)) return sendJson(res, 403, { ok: false, msg: '只接受本机调用' }, cors);
      const body = await readBody(req);
      const r = GROWTH.deleteTrial(String(body.trialId || ''));
      return sendJson(res, r.ok ? 200 : 400, r, cors);
    }

    // AI 系统史官：将今日全部真实成果、契约践行、心流状态与注意力连贯度凝练为编年史日结纪要
    if (url === '/api/growth/chronicle/synthesize' && req.method === 'POST') {
      if (!originOk(req, port)) return sendJson(res, 403, { ok: false, msg: '只接受本机调用' }, cors);
      const coh = getAttentionCoherence();
      const dash = GROWTH.getDashboard({
        vitalState: WATCH.status().hostVitalState,
        quotaSummary: QUOTA2.summary(),
        attentionCoherence: coh,
      });
      const today = todayStr();
      const todayArts = (dash.recentArtifacts || []).filter((a) => a && a.status === 'verified' && a.ts && todayStr(new Date(a.ts)) === today);
      const p = dash.profile || {};
      const arch = dash.archetype || {};
      const dopa = dash.dopamineBaseline || {};
      const dopaSummary = dopa.insufficientData
        ? '行为节律估算：样本不足，暂不估分'
        : `行为节律估分 ${dopa.score}/100（非生理测量）`;
      const title = `${today} 宿主修行纪要`;
      let detail = todayArts.length
        ? `${p.hostName || '宿主'}（${arch.name || '稳健长跑者'}）今日共沉淀 ${todayArts.length} 条真实成果（代表：「${todayArts[0].questTitle}」），${dopaSummary}，秩序度 ${(dash.telemetry && dash.telemetry.orderIndex) || '--'}/100。`
        : `${p.hostName || '宿主'}今日处于蓄势整理阶段，${dopaSummary}，秩序度 ${(dash.telemetry && dash.telemetry.orderIndex) || '--'}/100，待明日开启新一轮推进。`;
      let usedAi = false;
      try {
        const mcfg = resolveT2(modelCfgOf(PAGE, (cfg && cfg.brain) || {}));
        const hasLocal = Boolean(mcfg && (mcfg.local || mcfg.apiKey) && mcfg.baseUrl && mcfg.model);
        const canDispatch = Boolean(aiDispatch && aiDispatch.isAvailable({ scope: 'modules', localCfg: mcfg }));
        if (hasLocal || canDispatch) {
          const artsStr = todayArts.map((a) => `「${a.questTitle}」${a.note ? `(${a.note.slice(0, 40)})` : ''}`).join('；') || '今日暂无新留痕';
          const chronicleMsgs = [
            {
              role: 'system',
              content: '你是个人成长系统的「史官」，负责为宿主撰写每日成长编年史。用 75 字以内克制、凝练、有历史厚重感的现代中文写一段今日纪要，只陈述真实数据与收获，不浮夸不说教。',
            },
            {
              role: 'user',
              content: `宿主：${p.hostName || '宿主'} Lv.${dash.hostLevel} ${dash.hostTitle ? dash.hostTitle.name : ''}｜流派：${arch.name || '稳健长跑者'}（T型指数 ${arch.tShapeIndex || 0}）\n今日成果：${artsStr}\n注意力与行为节律：${coh.label} · ${dopaSummary}\n心流与秩序度：${(dash.flowChannel && dash.flowChannel.label) || ''} · 秩序度 ${(dash.telemetry && dash.telemetry.orderIndex) || '--'}/100 · 成长币 ${dash.coins ?? 0}\n连击：${(dash.insights && dash.insights.streak) || 0} 天`,
            },
          ];
          const chronicleOpts = { maxTokens: 320, temperature: 0.6, timeoutMs: Math.max(25000, Number(mcfg?.timeoutMs) || 25000), priority: 'interactive' };
          const out = canDispatch
            ? await aiDispatch.dispatch(chronicleMsgs, { scope: 'modules', localCfg: mcfg, localOpts: chronicleOpts, useChatText: true })
            : await chatText(mcfg, chronicleMsgs, chronicleOpts);
          const clean = String((out && out.text) || '').trim();
          if (clean.length >= 10) {
            detail = clean;
            usedAi = true;
          }
        }
      } catch (error) { log('GROWTH-AI', '', error.message || String(error)); }
      const r = GROWTH.inscribeDailyChronicle({ title, detail });
      if (r.ok) emitSystemPulse('chronicle', `史官已铭刻「${title}」`, { usedAi });
      return sendJson(res, r.ok ? 200 : 400, { ...r, usedAi }, cors);
    }

    // AI 系统战略周报诊断（Kolb 经验学习圈 + 德鲁克反馈分析法）：输出「亮点突破 / 结构短板 / 下周唯一杠杆」
    if (url === '/api/growth/weekly/review' && req.method === 'POST') {
      if (!originOk(req, port)) return sendJson(res, 403, { ok: false, msg: '只接受本机调用' }, cors);
      const dash = GROWTH.getDashboard({
        vitalState: WATCH.status().hostVitalState,
        quotaSummary: QUOTA2.summary(),
        attentionCoherence: getAttentionCoherence(),
      });
      const ins = dash.insights || {};
      const tel = dash.telemetry || {};
      const ch = dash.chronobiology || {};
      const fc = dash.forecast || {};
      const attrs = (dash.profile && dash.profile.attributes) || [];
      const rustyAttr = attrs.find((a) => a.rusty);
      const weakestAttr = attrs.slice().sort((a, b) => (a.exp || 0) - (b.exp || 0))[0] || { id: 'focus', name: '专注力' };

      let highlight = `近 7 日活跃 ${ins.activeDays7 || 0}/7 天，连击 ${ins.streak || 0} 天，日均 +${fc.expPerDay || 0} EXP${ch.goldenSlot ? `，实证黄金时段集中在「${ch.goldenSlot.label} ${ch.goldenSlot.id}」` : ''}。`;
      let bottleneck = rustyAttr
        ? `「${rustyAttr.name}」已连续 ${rustyAttr.daysSincePractice} 天未演练出现生锈迹象；内驱力中「${tel.lowestAxis || '自主感'}」相对偏低。`
        : `当前最短板属性为「${weakestAttr.name}」（Lv.${weakestAttr.level || 1}），内驱力中「${tel.lowestAxis || '自主感'}」提升空间最大。`;
      let nextLeverage = `下周在${ch.goldenSlot ? `「${ch.goldenSlot.label}」黄金窗` : '精力充沛时段'}，优先为「${(rustyAttr || weakestAttr).name}」安排 3 轮 25 分钟深度推进并留痕。`;
      let suggestedQuest = {
        title: `战略补强：推进「${(rustyAttr || weakestAttr).name}」核心突破 25 分钟`,
        attrId: (rustyAttr || weakestAttr).id,
        estMin: (dash.flowChannel && dash.flowChannel.recommendedMin) || 25,
      };
      let usedAi = false;
      try {
        const mcfg = resolveT2(modelCfgOf(PAGE, (cfg && cfg.brain) || {}));
        const hasLocal = Boolean(mcfg && (mcfg.local || mcfg.apiKey) && mcfg.baseUrl && mcfg.model);
        const canDispatch = Boolean(aiDispatch && aiDispatch.isAvailable({ scope: 'modules', localCfg: mcfg }));
        if (hasLocal || canDispatch) {
          const arts = (dash.recentArtifacts || []).slice(0, 6).map((a) => `「${a.questTitle}」`).join('、') || '暂无';
          const arch = dash.archetype || {};
          const dopa = dash.dopamineBaseline || {};
          const dopaSummary = dopa.insufficientData
            ? '行为节律估算：样本不足，暂不估分'
            : `行为节律估分 ${dopa.score}/100（非生理测量）`;
          const sb = dash.trajectorySandbox || {};
          const rd = dash.readiness || {};
          const epi = (dash.epiphanyBridges || [])[0];
          const reviewMsgs = [
            {
              role: 'system',
              content: '你是宿主的个人成长系统战略顾问（精通库伯经验学习圈与德鲁克反馈分析法）。根据近7日真实遥测数据，严格输出 JSON：{"highlight":"45字内亮点突破","bottleneck":"45字内结构短板","nextLeverage":"45字内下周唯一最高杠杆动作","questTitle":"22字内可立即立项的主线标题"}。只输出 JSON。',
            },
            {
              role: 'user',
              content: `宿主 Lv.${dash.hostLevel}｜天命流派：${arch.name || '稳健长跑者'}（T型指数 ${arch.tShapeIndex || 0}）｜近7日活跃 ${ins.activeDays7 || 0}/7 天｜连击 ${ins.streak || 0} 天｜日均 +${fc.expPerDay || 0} EXP（复利可提前 ${sb.daysSaved || 0} 天破境）｜香农熵秩序度 ${tel.orderIndex || 0}/100｜${dopaSummary}｜状态规则估算/本地留痕负荷比：${rd.score ?? '--'}/${rd.acwr ?? '常规'}（非生理测量）｜SDT短板：${tel.lowestAxis || ''}｜黄金时段：${ch.goldenSlot ? ch.goldenSlot.label + ch.goldenSlot.id : '未知'}｜短板/生锈属性：${(rustyAttr || weakestAttr).name}${epi ? `｜待打通跨界结构洞：${epi.conceptA}×${epi.conceptB}` : ''}｜近期成果：${arts}`,
            },
          ];
          const reviewOpts = {
            maxTokens: 480,
            temperature: 0.55,
            timeoutMs: Math.max(30000, Number(mcfg?.timeoutMs) || 30000),
            priority: 'interactive',
            jsonSchema: {
              name: 'weekly_review',
              schema: {
                type: 'object',
                additionalProperties: false,
                properties: {
                  highlight: { type: 'string' },
                  bottleneck: { type: 'string' },
                  nextLeverage: { type: 'string' },
                  questTitle: { type: 'string' },
                },
                required: ['highlight', 'bottleneck', 'nextLeverage', 'questTitle'],
              },
            },
          };
          const out = canDispatch
            ? await aiDispatch.dispatch(reviewMsgs, { scope: 'modules', deep: true, localCfg: mcfg, localOpts: reviewOpts, useChatText: true })
            : await chatText(mcfg, reviewMsgs, reviewOpts);
          const raw = String((out && out.text) || '').trim();
          const m = raw.match(/\{[\s\S]*\}/);
          if (m) {
            const j = JSON.parse(m[0]);
            if (j.highlight && j.bottleneck && j.nextLeverage) {
              highlight = String(j.highlight).trim().slice(0, 120);
              bottleneck = String(j.bottleneck).trim().slice(0, 120);
              nextLeverage = String(j.nextLeverage).trim().slice(0, 120);
              if (j.questTitle) suggestedQuest.title = String(j.questTitle).trim().slice(0, 48);
              usedAi = true;
            }
          }
        }
      } catch (error) { log('GROWTH-AI', '', error.message || String(error)); }
      return sendJson(res, 200, { ok: true, usedAi, highlight, bottleneck, nextLeverage, suggestedQuest }, cors);
    }

    if (url === '/api/growth/protocols' && req.method === 'POST') {
      if (!originOk(req, port)) return sendJson(res, 403, { ok: false, msg: '只接受本机调用' }, cors);
      const body = await readBody(req);
      const r = GROWTH.addProtocol(body || {});
      return sendJson(res, r.ok ? 200 : 400, r, cors);
    }

    if (url === '/api/growth/protocols/hit' && req.method === 'POST') {
      const extOrigin = isExtOrigin(req);
      if (!originOk(req, port) && !extOrigin) return sendJson(res, 403, { ok: false, msg: '只接受本机调用' }, cors);
      const body = await readBody(req);
      const r = GROWTH.triggerProtocol(String(body.id || ''));
      if (r.ok && r.rewardExp > 0) {
        MOBILE.publishQuota().catch(error => log('MOBILE-QUOTA', '', error.message || String(error)));
        emitSystemPulse('protocol_hit', `契约践行成功：+${r.rewardExp} EXP`, {
          fromExt: extOrigin,
          rewardExp: r.rewardExp,
          ifTrigger: r.protocol ? r.protocol.ifTrigger : '',
        });
      }
      return sendJson(res, r.ok ? 200 : 400, r, cors);
    }

    if (url === '/api/growth/protocols/delete' && req.method === 'POST') {
      if (!originOk(req, port)) return sendJson(res, 403, { ok: false, msg: '只接受本机调用' }, cors);
      const body = await readBody(req);
      const r = GROWTH.deleteProtocol(String(body.id || ''));
      return sendJson(res, r.ok ? 200 : 400, r, cors);
    }

    if (url === '/api/growth/shop/add' && req.method === 'POST') {
      if (!originOk(req, port)) return sendJson(res, 403, { ok: false, msg: '只接受本机调用' }, cors);
      const body = await readBody(req);
      const r = GROWTH.addShopItem(body || {});
      return sendJson(res, r.ok ? 200 : 400, r, cors);
    }

    if (url === '/api/growth/shop/redeem' && req.method === 'POST') {
      if (!originOk(req, port)) return sendJson(res, 403, { ok: false, msg: '只接受本机调用' }, cors);
      const body = await readBody(req);
      const r = GROWTH.redeemShopItem(String(body.id || ''));
      let creditedMin = 0;
      if (r.ok && r.grantMinutes > 0 && QUOTA2 && typeof QUOTA2.addEarned === 'function') {
        const eventId = `shop_redeem:${r.entry ? r.entry.id : body.id}`;
        creditedMin = QUOTA2.addEarned(r.grantMinutes, {
          eventId,
          source: 'shop_redeem',
          meta: { itemId: r.item && r.item.id, title: r.item && r.item.title },
        });
        if (creditedMin > 0 && typeof quotaAudit === 'function') {
          quotaAudit('earn_shop', creditedMin, `商城兑换「${r.item.title}」`, { eventId, itemId: r.item.id });
        }
        if (MOBILE && typeof MOBILE.publishQuota === 'function') {
          MOBILE.publishQuota().catch((error) => log('MOBILE-QUOTA', '', error.message || String(error)));
        }
      }
      if (r.ok && r.item) {
        emitSystemPulse(
          'shop_redeem',
          `✦ 已兑换「${r.item.title}」${creditedMin > 0 ? `（+${creditedMin} 分自由额度已到账）` : ''}（余额 ${r.coins} 成长币）`,
          { priority: 'high', coins: r.coins, creditedMin },
        );
      }
      return sendJson(res, r.ok ? 200 : 400, { ...r, creditedMin, quota: QUOTA2 ? QUOTA2.summary() : null }, cors);
    }

    if (url === '/api/growth/quick-recharge' && req.method === 'POST') {
      if (!originOk(req, port)) return sendJson(res, 403, { ok: false, msg: '只接受本机调用' }, cors);
      let body;
      try {
        body = await readBody(req);
      } catch (err) {
        return sendJson(res, 400, { ok: false, error: `请求体解析失败：${err.message || String(err)}` }, cors);
      }
      let r;
      try {
        r = GROWTH.quickRecharge({
          kind: body?.kind,
          artifactId: body?.artifactId,
          remembered: body?.remembered !== false,
          rating: body?.rating != null ? Number(body.rating) : null,
          title: body?.title,
          answer: body?.answer,
          gradeFn: gradeFeynmanOffline,
        });
      } catch (err) {
        if (err instanceof TypeError || err instanceof RangeError) {
          return sendJson(res, 400, { ok: false, error: err.message }, cors);
        }
        throw err;
      }
      let creditedMin = 0;
      if (r.ok && r.rewardMin > 0 && QUOTA2 && typeof QUOTA2.addEarned === 'function') {
        creditedMin = QUOTA2.addEarned(r.rewardMin, {
          eventId: r.eventId,
          source: 'quick_recharge',
          meta: { kind: r.kind },
        });
        if (creditedMin > 0 && typeof quotaAudit === 'function') {
          quotaAudit('earn_recharge', creditedMin, `2 分钟速充（${r.kind === 'recall' ? '复习卡片' : '费曼复述'}）`, { eventId: r.eventId, kind: r.kind });
        }
        if (MOBILE && typeof MOBILE.publishQuota === 'function') {
          MOBILE.publishQuota().catch((error) => log('MOBILE-QUOTA', '', error.message || String(error)));
        }
        if (typeof emitSystemPulse === 'function') {
          emitSystemPulse(
            'quick_recharge',
            `⚡ 2 分钟速充到账 +${creditedMin} 分自由额度（今日剩余 ${r.remainingToday} 次）`,
            { priority: 'high', kind: r.kind, creditedMin },
          );
        }
      }
      return sendJson(res, r.ok ? 200 : 400, { ...r, creditedMin, quota: QUOTA2 ? QUOTA2.summary() : null }, cors);
    }

    if (url === '/api/growth/shop/delete' && req.method === 'POST') {
      if (!originOk(req, port)) return sendJson(res, 403, { ok: false, msg: '只接受本机调用' }, cors);
      const body = await readBody(req);
      const r = GROWTH.deleteShopItem(String(body.id || ''));
      return sendJson(res, r.ok ? 200 : 400, r, cors);
    }

    if (url === '/api/growth/epiphany/complete' && req.method === 'POST') {
      if (!originOk(req, port)) return sendJson(res, 403, { ok: false, msg: '只接受本机调用' }, cors);
      const body = await readBody(req);
      const r = GROWTH.completeEpiphanyBridge(body || {});
      if (r.ok) {
        emitSystemPulse('epiphany', `⚡ 跨界顿悟达成：${body.conceptA} × ${body.conceptB}（+${r.rewardExp} EXP · +${r.rewardCoins} 成长币）`, { priority: 'high' });
      }
      return sendJson(res, r.ok ? 200 : 400, r, cors);
    }

    if (url === '/api/growth/hidden-quest/accept' && req.method === 'POST') {
      if (!originOk(req, port)) return sendJson(res, 403, { ok: false, msg: '只接受本机调用' }, cors);
      const watchSt = WATCH.status();
      const r = GROWTH.acceptHiddenQuest({ vitalState: watchSt.hostVitalState, attentionCoherence: getAttentionCoherence() });
      if (r.ok && r.event) {
        emitSystemPulse('hidden_quest', `✦ 已接取隐藏任务「${r.event.title}」`, { priority: 'high' });
      }
      return sendJson(res, r.ok ? 200 : 400, r, cors);
    }

    if (url.startsWith('/api/growth/artifacts') && req.method === 'GET') {
      const u = new URL(req.url, 'http://127.0.0.1');
      const r = GROWTH.searchArtifacts({
        day: u.searchParams.get("day") ?? undefined,
        questId: u.searchParams.get("questId") ?? undefined,
        query: u.searchParams.get('q') || '',
        attrId: u.searchParams.get('attrId') || '',
        includeRevoked: u.searchParams.get('all') === '1',
        limit: Number(u.searchParams.get('limit')) || 60,
      });
      if (!r.ok) return sendJson(res, 400, r, cors);
      if (Array.isArray(r.items)) {
        r.items = r.items.map((a) => ({
          ...a,
          obsidianUri: a.obsidianRelPath ? OBSIDIAN.getOpenUri(a.obsidianRelPath) : '',
        }));
      }
      return sendJson(res, 200, r, cors);
    }

    if (url === '/api/proactive/state' && req.method === 'GET') {
      if (!PROACTIVE) return sendJson(res, 503, { ok: false, error: 'proactive_unavailable' }, cors);
      const watchSt = WATCH.status();
      const interruptibility = PROACTIVE.evaluateInterruptibility({
        attentionCoherence: getAttentionCoherence(),
        vitalState: watchSt.hostVitalState,
      });
      return sendJson(res, 200, { ...PROACTIVE.snapshot(), interruptibility }, cors);
    }

    if (url === '/api/proactive/feedback' && req.method === 'POST') {
      if (!originOk(req, port) && !isExtOrigin(req)) return sendJson(res, 403, { ok: false, msg: '只接受本机或扩展调用' }, cors);
      if (!PROACTIVE) return sendJson(res, 503, { ok: false, error: 'proactive_unavailable' }, cors);
      const body = await readBody(req);
      try {
        const r = PROACTIVE.recordInteractionFeedback({
          pulseId: String((body && body.pulseId) || ''),
          kind: body && body.kind,
          action: body && body.action,
          contextKey: String((body && body.contextKey) || ''),
          latencyMs: body && body.latencyMs != null ? Number(body.latencyMs) : null,
        });
        return sendJson(res, 200, r, cors);
      } catch (err) {
        return sendJson(res, 400, { ok: false, error: err.message || String(err) }, cors);
      }
    }

    if (url === '/api/proactive/consolidate' && req.method === 'POST') {
      if (!originOk(req, port)) return sendJson(res, 403, { ok: false, msg: '只接受本机调用' }, cors);
      if (!PROACTIVE) return sendJson(res, 503, { ok: false, error: 'proactive_unavailable' }, cors);
      const q = GROWTH.loadQuests();
      const ledgerEvents = QUOTA2 && typeof QUOTA2.listEvents === 'function' ? QUOTA2.listEvents(400) : [];
      const lifeEvents = EVOLUTION && typeof EVOLUTION.getSnapshot === 'function' ? (EVOLUTION.getSnapshot().lifeContexts || []) : [];
      const memory = PROACTIVE.consolidateSemanticMemory({ artifacts: q.artifacts || [], ledgerEvents, lifeEvents });
      return sendJson(res, 200, { ok: true, semanticMemory: memory }, cors);
    }

    if (url === '/api/proactive/flush-deferred' && req.method === 'POST') {
      if (!originOk(req, port)) return sendJson(res, 403, { ok: false, msg: '只接受本机调用' }, cors);
      if (!PROACTIVE) return sendJson(res, 503, { ok: false, error: 'proactive_unavailable' }, cors);
      const body = await readBody(req);
      const released = PROACTIVE.flushDeferred({ maxItems: Number(body && body.maxItems) || 5 });
      return sendJson(res, 200, { ok: true, released }, cors);
    }

  return false;
}
