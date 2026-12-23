// StudyGuard 4.4 · 现实世界项目制成长引擎
// 串联跨周/跨月长期项目、阶段里程碑、卡点续接上下文与可展示作品集。

import { logicProjectPlan, DELIVERY_VERSION, deliverySample, compareDelivery } from './ui-modules/potential-trials.mjs';
import { randomUUID, createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export const PROJECT_STATUSES = Object.freeze(['active', 'paused', 'shipped', 'archived']);
const STATUS_SET = new Set(PROJECT_STATUSES);


// Only user-reported work, never an artifact or a capability proof. Keep the
// private note out of project objects consumed by lists, exports and AI prompts.
function reviewGuide(ref) {
  if (ref === 'express-guide:v1:practice' || ref === 'express-guide:v1:transfer') return {
    checks: [
      ['说明了读者目前的状态', '先补一句现在发生了什么，不要把“待处理”写成“已成功”。'],
      ['写清了下一步动作和必要条件', '补上操作条件和具体动作，例如“联网后点重试”。'],
      ['按文字复走，核对了可见的成功标志', '在模拟场景中复走一遍，补上能看见的成功标志。']
    ],
    next: '换一个不熟悉该功能的读者视角，删掉一个术语，再按新版说明复走一次。'
  };
  if (ref === 'logic-bounds:v1:practice' || ref === 'logic-bounds:v1:transfer') return {
    checks: [
      ['写清了上下限和边界是否合格', '先写明上下限，以及等于边界时是否合格。'],
      ['用上下限本身各试过一次', '用恰好等于上下限的两个数重测，看是否误报。'],
      ['用范围内外的数据对照过预期结果', '自拟一个区间内和两个区间外的数，先手标，再与结果核对。']
    ],
    next: '改变上下限，用新的一组数据再做一轮，记下遇到的差异或确认一致的例子。'
  };
  return null;
}

function defaultState() {
  return {
    version: 1,
    projects: [],
    updatedAt: '',
  };
}

export function createProjectStore({ dataDir, stateDb = null, nowFn = () => new Date() } = {}) {
  if (typeof dataDir !== 'string' || !dataDir.trim()) {
    throw new TypeError('createProjectStore requires a non-empty dataDir');
  }
  const filePath = path.join(dataDir, 'projects.json');
  let state = loadState();

  function loadState() {
    if (existsSync(filePath)) {
      const parsed = JSON.parse(readFileSync(filePath, 'utf8'));
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('corrupted projects.json');
      }
      return {
        version: 1,
        projects: Array.isArray(parsed.projects) ? parsed.projects : [],
        pilotReviews: Array.isArray(parsed.pilotReviews) ? parsed.pilotReviews : [],
        deliveryReceipts: Array.isArray(parsed.deliveryReceipts) ? parsed.deliveryReceipts : [],
        updatedAt: String(parsed.updatedAt || ''),
      };
    }
    return defaultState();
  }

  function saveState() {
    mkdirSync(path.dirname(filePath), { recursive: true });
    state.updatedAt = nowFn().toISOString();
    const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
    writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf8');
    renameSync(tmp, filePath);
    if (stateDb && typeof stateDb.setJson === 'function') {
      stateDb.setJson('projects', state);
    }
  }

  function createProject({ title, directionId = '', strengthIds = [], milestones = [], resumeTarget = '', logicTrial } = {}) {
    let source = null;
    if (logicTrial !== undefined) {
      source = logicProjectPlan(logicTrial?.track);
      if (!source || logicTrial.confirmed !== true || logicTrial.ref !== source.ref) {
        return { ok: false, error: 'invalid_logic_trial' };
      }
      // One project per fixed exercise version and path, even after a lost
      // response or restart. Do not move, reopen or reset an existing project.
      const existing = state.projects.find(p => p.logicTrialRef === source.ref);
      if (existing) return { ok: true, reused: true, project: existing };
      if (state.projects.length >= 80) return { ok: false, error: 'project_limit' };
      title = source.title;
      milestones = source.milestones;
      directionId = resumeTarget = '';
      strengthIds = [];
    }
    const cleanTitle = typeof title === 'string' ? title.trim().slice(0, 120) : '';
    if (!cleanTitle) throw new TypeError('project title must be a non-empty string');
    if (!Array.isArray(milestones)) throw new TypeError('milestones must be an array');
    const cleanMilestones = milestones
      .map((m, idx) => {
        const mTitle = typeof m === 'string' ? m.trim() : (m && typeof m.title === 'string' ? m.title.trim() : '');
        if (!mTitle) return null;
        return {
          id: `ms_${idx + 1}_${randomUUID().replace(/-/g, '').slice(0, 6)}`,
          title: mTitle.slice(0, 100),
          status: idx === 0 ? 'active' : 'pending',
          blocker: '',
          completedAt: '',
        };
      })
      .filter(Boolean);
    const nowIso = nowFn().toISOString();
    const project = {
      id: 'proj_' + randomUUID().replace(/-/g, '').slice(0, 10),
      title: cleanTitle,
      ...(source ? { logicTrialRef: source.ref } : {}),
      directionId: typeof directionId === 'string' ? directionId.trim() : '',
      strengthIds: Array.isArray(strengthIds) ? strengthIds.map((x) => String(x)).filter(Boolean).slice(0, 6) : [],
      status: 'active',
      milestones: cleanMilestones,
      contextCheckpoint: {
        lastWorkedAt: nowIso,
        lastProgress: '',
        currentBlocker: '',
        nextConcreteStep: cleanMilestones[0] ? cleanMilestones[0].title : `启动「${cleanTitle}」最小可运行版本`,
        resumeTarget: typeof resumeTarget === 'string' ? resumeTarget.trim() : '',
      },
      artifactIds: [],
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    state.projects.unshift(project);
    state.projects = state.projects.slice(0, 80);
    for (const key of ['pilotReviews','deliveryReceipts']) {
      if (state[key]?.length) {
        const ids = new Set(state.projects.map(p => p.id));
        state[key] = state[key].filter(r => ids.has(r.projectId));
      }
    }
    try {
      saveState();
    } catch (err) {
      // The file is authoritative. A rename error leaves the old project
      // list; a mirror error can occur after the new project is on disk.
      state = loadState();
      if (directionId === 'direction-experiment-v1' && state.projects.some(p=>p.id===project.id)) {
        return {ok:false,error:'partial'};
      }
      throw err;
    }
    return { ok: true, project };
  }

  function reviewPilot(input = {}) {
    const project = state.projects.find(p => p.id === input.projectId);
    const guide = reviewGuide(project?.logicTrialRef);
    if (!guide || input.ref !== project.logicTrialRef) return { ok: false, error: 'unknown_project' };
    const milestone = project.milestones.find(m => m.status === 'active');
    const writable = project.status === 'active' && Boolean(milestone);
    const records = (state.pilotReviews || []).filter(r => r.projectId === project.id && r.ref === input.ref);
    const latest = records[0];
    const delivery = project.logicTrialRef === 'logic-bounds:v1:transfer';
    const batches = delivery ? (state.deliveryReceipts || []).filter(r =>
      r.projectId === project.id && r.milestoneId === milestone?.id && r.version === DELIVERY_VERSION) : [];
    const view = () => ({
      ok: true, writable, milestoneId: milestone?.id || '',
      ...(delivery ? { batches: batches.slice(0, 2) } : {}),
      criteria: guide.checks.map(([label]) => label),
      reviews: records.slice(0, 2).map(r => {
        const gap = guide.checks.find((_, i) => !r.checked[i]);
        return { id: r.id, note: r.note, checked: r.checked, at: r.at, next: gap ? gap[1] : guide.next };
      })
    });
    if (input.action === 'view') return view();
    if (input.action === 'save-delivery') {
      if (!delivery || input.confirmed !== true || input.version !== DELIVERY_VERSION ||
          !Number.isInteger(input.seed) || input.seed < 0 || input.seed > 0xffffffff ||
          typeof input.previousBatch !== 'string') return { ok: false, error: 'invalid_delivery' };
      if (!writable || input.milestoneId !== milestone.id) return { ok: false, error: 'stage_changed' };
      if (input.previousId !== (latest?.id || '')) return { ok: false, error: 'stale_review' };
      // Never trust client counts or retain the transient seed, submitted IDs or CSV.
      const check = compareDelivery(deliverySample(input.seed), input.output);
      if (check.error) return { ok: false, error: 'invalid_delivery' };
      const batch = createHash('sha256').update([project.id, DELIVERY_VERSION, input.seed].join(':')).digest('hex');
      const missed = check.missed.length;
      const extra = check.extra.length;
      const previous = batches[0];
      if (previous?.batch === batch && previous.missed === missed && previous.extra === extra) return view();
      if (input.previousBatch !== (previous?.batch || '') || batches.some(b => b.batch === batch)) {
        return { ok: false, error: 'stale_review' };
      }
      batches.unshift({ projectId: project.id, milestoneId: milestone.id, version: DELIVERY_VERSION,
        batch, missed, extra, at: nowFn().toISOString() });
      state.deliveryReceipts = [...batches.slice(0, 2),
        ...(state.deliveryReceipts || []).filter(r => r.projectId !== project.id)];
      return persist();
    }
    const { checked, previousId, milestoneId } = input;
    const note = typeof input.note === 'string' ? input.note.trim() : '';
    if (input.action !== 'save' || input.confirmed !== true || !note || note.length > 200 ||
        typeof previousId !== 'string' || !Array.isArray(checked) || checked.length !== guide.checks.length ||
        !checked.every(x => typeof x === 'boolean')) return { ok: false, error: 'invalid_review' };
    if (!writable || milestoneId !== milestone.id) return { ok: false, error: 'stage_changed' };
    if (previousId !== (latest?.id || '')) {
      if (latest && latest.previousId === previousId && latest.milestoneId === milestoneId &&
          latest.note === note && checked.every((v, i) => v === latest.checked[i])) return view();
      return { ok: false, error: 'stale_review' };
    }
    const record = {
      id: randomUUID(), projectId: project.id, ref: input.ref, previousId, milestoneId,
      note, checked: [...checked], at: nowFn().toISOString()
    };
    records.unshift(record);
    state.pilotReviews = [...records.slice(0, 2),
      ...(state.pilotReviews || []).filter(r => r.projectId !== project.id)];
    return persist();

    function persist() {
      try {
        saveState();
      } catch (err) {
        state = loadState();
        throw err;
      }
      return view();
    }
  }

  function updateCheckpoint(projectId, { lastProgress, currentBlocker, nextConcreteStep, resumeTarget, status } = {}) {
    const pid = typeof projectId === 'string' ? projectId.trim() : '';
    if (!pid) throw new TypeError('projectId is required');
    const proj = state.projects.find((p) => p.id === pid);
    if (!proj) return { ok: false, error: 'project not found' };
    if (status !== undefined) {
      if (!STATUS_SET.has(status)) throw new TypeError(`status must be one of ${PROJECT_STATUSES.join(', ')}`);
      proj.status = status;
    }
    const cp = proj.contextCheckpoint || {};
    if (typeof lastProgress === 'string') cp.lastProgress = lastProgress.trim().slice(0, 240);
    if (typeof currentBlocker === 'string') cp.currentBlocker = currentBlocker.trim().slice(0, 240);
    if (typeof nextConcreteStep === 'string') cp.nextConcreteStep = nextConcreteStep.trim().slice(0, 240);
    if (typeof resumeTarget === 'string') cp.resumeTarget = resumeTarget.trim().slice(0, 260);
    cp.lastWorkedAt = nowFn().toISOString();
    proj.contextCheckpoint = cp;
    proj.updatedAt = cp.lastWorkedAt;
    saveState();
    return { ok: true, project: proj };
  }

  function completeMilestone(projectId, milestoneId) {
    const pid = typeof projectId === 'string' ? projectId.trim() : '';
    const mid = typeof milestoneId === 'string' ? milestoneId.trim() : '';
    if (!pid || !mid) throw new TypeError('projectId and milestoneId are required');
    const proj = state.projects.find((p) => p.id === pid);
    if (!proj) return { ok: false, error: 'project not found' };
    const idx = (proj.milestones || []).findIndex((m) => m.id === mid);
    if (idx < 0) return { ok: false, error: 'milestone not found' };
    if (proj.milestones[idx].status === 'done') {
      return { ok: true, alreadyDone: true, project: proj };
    }
    const nowIso = nowFn().toISOString();
    proj.milestones[idx].status = 'done';
    proj.milestones[idx].completedAt = nowIso;
    const existingActive = proj.milestones.find((m) => m.status === 'active');
    if (existingActive) {
      proj.contextCheckpoint.nextConcreteStep = existingActive.title;
    } else {
      const nextPending = proj.milestones.find((m) => m.status === 'pending');
      if (nextPending) {
        nextPending.status = 'active';
        proj.contextCheckpoint.nextConcreteStep = nextPending.title;
      } else if (proj.milestones.every((m) => m.status === 'done')) {
        proj.status = 'shipped';
      }
    }
    proj.contextCheckpoint.lastWorkedAt = nowIso;
    proj.updatedAt = nowIso;
    saveState();
    return { ok: true, alreadyDone: false, project: proj };
  }

  function recordProjectArtifact(projectId, artifactId, { progressNote = '', nextStep = '' } = {}) {
    const pid = typeof projectId === 'string' ? projectId.trim() : '';
    const aid = typeof artifactId === 'string' ? artifactId.trim() : '';
    if (!pid || !aid) throw new TypeError('projectId and artifactId are required');
    const proj = state.projects.find((p) => p.id === pid);
    if (!proj) return { ok: false, error: 'project not found' };
    if (!proj.artifactIds.includes(aid)) {
      proj.artifactIds.unshift(aid);
      proj.artifactIds = proj.artifactIds.slice(0, 200);
    }
    const nowIso = nowFn().toISOString();
    proj.contextCheckpoint.lastWorkedAt = nowIso;
    if (typeof progressNote === 'string' && progressNote.trim()) {
      proj.contextCheckpoint.lastProgress = progressNote.trim().slice(0, 240);
    }
    if (typeof nextStep === 'string' && nextStep.trim()) {
      proj.contextCheckpoint.nextConcreteStep = nextStep.trim().slice(0, 240);
    }
    proj.updatedAt = nowIso;
    saveState();
    return { ok: true, project: proj };
  }

  function listProjects({ status = '' } = {}) {
    if (status && !STATUS_SET.has(status)) {
      throw new TypeError(`status must be one of ${PROJECT_STATUSES.join(', ')}`);
    }
    const projects = status ? state.projects.filter((p) => p.status === status) : state.projects;
    return { ok: true, projects };
  }

  function getActiveResumeContext() {
    const active = state.projects.find((p) => p.status === 'active');
    if (!active) return null;
    const activeMs = (active.milestones || []).find((m) => m.status === 'active') || null;
    const doneMs = (active.milestones || []).filter((m) => m.status === 'done').length;
    return {
      projectId: active.id,
      title: active.title,
      milestoneId: activeMs ? activeMs.id : '',
      milestoneTitle: activeMs ? activeMs.title : '',
      milestoneProgress: `${doneMs}/${(active.milestones || []).length}`,
      lastProgress: active.contextCheckpoint.lastProgress || '',
      currentBlocker: active.contextCheckpoint.currentBlocker || '',
      nextConcreteStep: active.contextCheckpoint.nextConcreteStep || '',
      resumeTarget: active.contextCheckpoint.resumeTarget || '',
      artifactCount: (active.artifactIds || []).length,
    };
  }

  function exportProjectMarkdown(projectId, artifactsById = {}) {
    const pid = typeof projectId === 'string' ? projectId.trim() : '';
    if (!pid) throw new TypeError('projectId is required');
    const proj = state.projects.find((p) => p.id === pid);
    if (!proj) return { ok: false, error: 'project not found' };
    const lines = [
      `# ${proj.title}`,
      '',
      `- 状态：${proj.status}`,
      `- 创建时间：${proj.createdAt}`,
      `- 最近推进：${proj.contextCheckpoint.lastWorkedAt}`,
      proj.contextCheckpoint.lastProgress ? `- 上次进展：${proj.contextCheckpoint.lastProgress}` : '',
      proj.contextCheckpoint.currentBlocker ? `- 当前卡点：${proj.contextCheckpoint.currentBlocker}` : '',
      proj.contextCheckpoint.nextConcreteStep ? `- 下一步行动：${proj.contextCheckpoint.nextConcreteStep}` : '',
      '',
      '## 阶段里程碑',
      ...(proj.milestones || []).map((m) => `- [${m.status === 'done' ? 'x' : ' '}] ${m.title}`),
      '',
      '## 关联成果',
      ...(proj.artifactIds || []).map((id) => {
        const a = artifactsById[id];
        return a ? `- ${a.title || a.questTitle || id}（${a.note || a.trustTier || ''}）` : `- ${id}`;
      }),
    ].filter((x) => x !== '');
    return { ok: true, filename: `project-${proj.id}.md`, markdown: lines.join('\n') };
  }

  // StudyGuard 4.9 · 自主项目教练：分析里程碑推进、独立产出与 AI 辅助缺口、卡点与下一步最小行动
  function analyzeProjectCoaching(projectId, { artifacts = [], frictionTags = [] } = {}) {
    const pid = typeof projectId === 'string' ? projectId.trim() : '';
    if (!pid) throw new TypeError('projectId is required');
    const proj = state.projects.find((p) => p.id === pid);
    if (!proj) return { ok: false, error: 'project not found' };
    const milestones = Array.isArray(proj.milestones) ? proj.milestones : [];
    const doneMs = milestones.filter((m) => m.status === 'done').length;
    const activeMs = milestones.find((m) => m.status === 'active') || milestones.find((m) => m.status === 'pending') || null;
    const linkedIds = new Set(proj.artifactIds || []);
    const linkedArts = (Array.isArray(artifacts) ? artifacts : []).filter((a) => a && (linkedIds.has(a.id) || a.projectId === pid) && a.status === 'verified');
    const independentCount = linkedArts.filter((a) => (a.capabilityProof && a.capabilityProof.independentVerified) || a.assistanceLevel === 'independent').length;
    const aiAssistedCount = linkedArts.filter((a) => a.assistanceLevel === 'ai_collab' || a.assistanceLevel === 'ai_generated').length;
    const stuckNotes = (Array.isArray(frictionTags) ? frictionTags : [])
      .filter((f) => f && f.tag === 'stuck' && (linkedIds.has(f.artifactId) || f.projectId === pid))
      .slice(-5)
      .map((f) => f.note || f.label);

    const gaps = [];
    if (proj.contextCheckpoint && proj.contextCheckpoint.currentBlocker) {
      gaps.push({ kind: 'blocker', summary: `当前卡点未清零：${proj.contextCheckpoint.currentBlocker}` });
    }
    if (aiAssistedCount > 0 && independentCount < aiAssistedCount) {
      gaps.push({ kind: 'independence_gap', summary: `已有 ${aiAssistedCount} 项 AI 辅助产出，建议安排 1 轮脱离 AI 独立复现验证` });
    }
    if (linkedArts.length === 0) {
      gaps.push({ kind: 'no_artifact', summary: '项目尚无已验证的真实成果，建议先做出最小可运行版本' });
    }
    const nextCoachAction = {
      projectId: proj.id,
      milestoneId: activeMs ? activeMs.id : '',
      title: (proj.contextCheckpoint && proj.contextCheckpoint.currentBlocker)
        ? `拆解卡点：${proj.contextCheckpoint.currentBlocker}`
        : ((proj.contextCheckpoint && proj.contextCheckpoint.nextConcreteStep) || (activeMs && activeMs.title) || `推进「${proj.title}」`),
      durationMin: stuckNotes.length >= 2 ? 15 : 25,
      reason: gaps.length ? gaps[0].summary : `里程碑进度 ${doneMs}/${milestones.length}，节奏稳定，可独立推进下一阶段`,
    };
    return {
      ok: true,
      projectId: proj.id,
      title: proj.title,
      progress: { done: doneMs, total: milestones.length, pct: milestones.length ? Math.round((doneMs / milestones.length) * 100) : 0 },
      artifactSummary: { total: linkedArts.length, independentCount, aiAssistedCount },
      stuckNotes,
      gaps,
      nextCoachAction,
    };
  }

  function reload() {
    state = loadState();
    return listProjects();
  }

  return {
    createProject,
    reviewPilot,
    updateCheckpoint,
    completeMilestone,
    recordProjectArtifact,
    listProjects,
    getActiveResumeContext,
    exportProjectMarkdown,
    analyzeProjectCoaching,
    reload,
    filePath,
  };
}
