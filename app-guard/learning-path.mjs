import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';

const FILE = 'learning-path.json';
const ASSIST_MODES = ['independent', 'reference', 'ai_assisted', 'unobserved'];
const MASTERY_STATES = ['pending', 'guided', 'independent_pass', 'transfer_pass'];
const PROMPT_LEVELS = ['example', 'guided', 'independent', 'transfer', 'delayed_check'];
const EMPTY = { profile: {}, stage: 'profile', candidates: [], direction: null, previousDirection: null, previousTasks: [], tasks: [], outcomes: [], signals: [], updatedAt: null };

export function redactSensitiveText(value) {
  if (typeof value !== 'string') throw new TypeError('value must be text');
  let text = value;
  const counts = { names: 0, phones: 0, addresses: 0, emails: 0, identityNumbers: 0, urlParameters: 0 };
  const replace = (pattern, label, category) => {
    text = text.replace(pattern, () => {
      counts[category] += 1;
      return `【${label}已脱敏】`;
    });
  };
  replace(/((?:真实)?姓名|联系人|收件人|本人姓名|用户姓名)\s*[:：]?\s*[\u3400-\u9fff]{2,4}/g, '姓名', 'names');
  replace(/(?:我叫|本人叫|我是|本人是|名字是|姓名为|联系人是)\s*[\u3400-\u9fff]{2,4}(?=[，,。；;、！？!?：:]|$)/g, '姓名', 'names');
  replace(/(?<![\u3400-\u9fff])[\u3400-\u9fff]{2,4}(?:先生|女士|小姐|同学)(?![\u3400-\u9fff])/g, '姓名', 'names');
  replace(/(?:详细)?(?:家庭|居住|收件|联系|工作)?(?:地址|住址|居住地|家庭住址)\s*[:：]?\s*[^，,。；;\n]{4,100}/g, '地址', 'addresses');
  replace(/(?:住在|居住于|位于)\s*(?:中国)?[\u3400-\u9fff\d-]{2,30}(?:省|自治区|特别行政区|市|州|地区|盟|区|县|旗|街道|乡|镇|路|街|巷|弄|号|栋|幢|单元|室)[\u3400-\u9fff\d#-]{0,24}/g, '地址', 'addresses');
  replace(/(?<!\d)(?:\d[ -]?){17}[\dXx](?!\d)|(?<!\d)\d{15}(?!\d)/g, '证件号', 'identityNumbers');
  replace(/(?<!\d)(?:\d[ -]?){15,18}\d(?!\d)/g, '证件号', 'identityNumbers');
  replace(/(?<!\d)(?:\+?86[-\s]?)?1[3-9](?:[-\s]?\d){9}(?!\d)/g, '电话', 'phones');
  replace(/(?<!\d)(?:\+?\d{1,3}[-\s]?)?0\d{2,3}[-\s]?\d{7,8}(?:[-\s]分机?\d{1,6})?(?!\d)/g, '电话', 'phones');
  replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '邮箱', 'emails');
  const urls = text.match(/https?:\/\/[^\s，,。；;]+/gi) || [];
  for (const raw of urls) {
    const clean = new URL(raw);
    if (clean.search || clean.hash || clean.username || clean.password) {
      counts.urlParameters += 1;
      clean.search = '';
      clean.hash = '';
      clean.username = '';
      clean.password = '';
    }
    const cleanPath = redactSensitiveText(decodeURIComponent(clean.pathname));
    for (const [key, count] of Object.entries(cleanPath.counts)) counts[key] += count;
    clean.pathname = cleanPath.text;
    text = text.replace(raw, clean.toString());
  }
  return { text, counts };
}

export function redactCloudReviewData(candidates, signals) {
  if (!Array.isArray(candidates) || !Array.isArray(signals)) throw new TypeError('candidates and signals must be arrays');
  const counts = { names: 0, phones: 0, addresses: 0, emails: 0, identityNumbers: 0, urlParameters: 0 };
  const clean = (value) => {
    const result = redactSensitiveText(String(value ?? ''));
    for (const [key, count] of Object.entries(result.counts)) counts[key] += count;
    return result.text;
  };
  return {
    redactions: counts,
    candidates: candidates.map((candidate) => ({
      id: candidate.id,
      title: clean(candidate.title),
      summary: clean(candidate.summary),
      rationale: candidate.rationale.map(clean),
      risks: candidate.risks.map(clean),
      firstProjects: candidate.firstProjects.map(clean),
      demandSignals: candidate.demandSignals.map(clean),
      confidence: candidate.confidence,
    })),
    signals: signals.map((signal) => ({
      title: clean(signal.title),
      source: clean(signal.source),
      url: clean(signal.url),
      jurisdiction: clean(signal.jurisdiction),
      status: signal.status,
      publishedAt: signal.publishedAt,
      effectiveAt: signal.effectiveAt,
      summary: clean(signal.summary),
    })),
  };
}

export function parseLearningJson(text) {
  if (typeof text !== 'string') throw new TypeError('model response must be text');
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const source = fenced ? fenced[1] : text;
  const start = source.indexOf('{');
  const end = source.lastIndexOf('}');
  if (start < 0 || end <= start) throw new SyntaxError('model response does not contain a JSON object');
  const value = JSON.parse(source.slice(start, end + 1));
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError('model response must be a JSON object');
  return value;
}

export function profileReadiness(profile) {
  const required = ['interests', 'experience', 'goal', 'weeklyHours', 'constraints', 'region'];
  const missing = required.filter((key) => {
    const value = profile[key];
    return Array.isArray(value) ? value.length === 0 : String(value ?? '').trim() === '';
  });
  const hours = Number(profile.weeklyHours);
  if (!Number.isInteger(hours) || hours < 1 || hours > 80) {
    const index = missing.indexOf('weeklyHours');
    if (index === -1) missing.push('weeklyHours（1-80 的整数）');
    else missing[index] = 'weeklyHours（1-80 的整数）';
  }
  return { ready: missing.length === 0, missing };
}

export function learningTaskSnapshot(state) {
  if (!state || typeof state !== 'object' || Array.isArray(state) || !state.direction || typeof state.direction.id !== 'string' || !Number.isInteger(state.direction.revision) || !state.profile || typeof state.profile !== 'object' || Array.isArray(state.profile) || !Array.isArray(state.tasks) || !Array.isArray(state.outcomes) || !Array.isArray(state.signals)) throw new TypeError('task snapshot requires direction, profile, tasks, outcomes, and signals');
  return {
    direction: { id: state.direction.id, revision: state.direction.revision },
    profile: state.profile,
    tasks: state.tasks,
    outcomes: state.outcomes.slice(-12),
    review: state.review || null,
    signals: state.signals.slice(-20),
  };
}

export function validateGeneratedLearningTasks(tasks, weeklyHours) {
  if (!Array.isArray(tasks) || tasks.length < 3 || tasks.length > 5) throw new TypeError('3-5 generated learning tasks are required');
  if (!Number.isInteger(weeklyHours) || weeklyHours < 1 || weeklyHours > 80) throw new RangeError('weeklyHours must be an integer from 1 to 80');
  let totalMinutes = 0;
  for (const task of tasks) {
    if (!task || typeof task !== 'object' || Array.isArray(task)) throw new TypeError('each generated learning task must be an object');
    if (!Number.isInteger(task.minutes) || task.minutes < 5 || task.minutes > 90) throw new RangeError('generated task minutes must be 5-90');
    if (!Array.isArray(task.rubric) || task.rubric.length < 3 || task.rubric.length > 5 || !task.rubric.every((item) => typeof item === 'string' && item.trim())) {
      throw new TypeError('each generated learning task requires 3-5 non-empty rubric items');
    }
    totalMinutes += task.minutes;
  }
  if (totalMinutes > weeklyHours * 60) throw new RangeError('generated learning tasks exceed weeklyHours');
  return tasks;
}

export function computeAdaptiveAdjustment(state) {
  if (!state || typeof state !== 'object' || Array.isArray(state) || !Array.isArray(state.outcomes)) {
    throw new TypeError('adaptive adjustment requires a state object with outcomes array');
  }
  const nonSkipped = state.outcomes.filter((item) => item && item.result !== 'skipped');
  const comparable = nonSkipped.filter((item) => Number.isInteger(item.actualMinutes) && item.actualMinutes > 0 && Number(item.task?.minutes) > 0);
  const recentComparable = comparable.slice(-3);
  const sufficient = recentComparable.length >= 3;
  const rawRatio = sufficient
    ? recentComparable.reduce((sum, item) => sum + (item.actualMinutes / Number(item.task.minutes)), 0) / recentComparable.length
    : null;
  const timeRatio = rawRatio === null ? null : Number(Math.max(0.65, Math.min(1.6, rawRatio)).toFixed(2));
  const latest = nonSkipped[nonSkipped.length - 1] || null;
  if (latest && (latest.result === 'blocked' || latest.result === 'partial')) {
    return {
      sampleCount: recentComparable.length,
      requiredSamples: 3,
      sufficient,
      timeRatio,
      axis: 'prompt_level',
      action: 'add_scaffold_or_split',
      reason: '最近一次有效尝试受阻或未完全完成，下一轮仅调整一个尺度：增加分步提示或缩小任务粒度，保留原方向与已结案记录。',
    };
  }
  if (latest && latest.result === 'completed' && latest.masteryState === 'independent_pass') {
    return {
      sampleCount: recentComparable.length,
      requiredSamples: 3,
      sufficient,
      timeRatio,
      axis: 'transfer',
      action: 'schedule_transfer_check',
      reason: '最近一次已独立通过，下一轮建议安排换题迁移或延迟复测以确认真正掌握。',
    };
  }
  if (sufficient && timeRatio >= 1.25) {
    return {
      sampleCount: recentComparable.length,
      requiredSamples: 3,
      sufficient: true,
      timeRatio,
      axis: 'granularity',
      action: 'shorten_tasks',
      reason: `近 3 次可比尝试实际耗时约为估时的 ${timeRatio} 倍，下一轮建议缩小单任务粒度并放宽估时。`,
    };
  }
  if (sufficient && timeRatio <= 0.75) {
    return {
      sampleCount: recentComparable.length,
      requiredSamples: 3,
      sufficient: true,
      timeRatio,
      axis: 'granularity',
      action: 'advance_challenge',
      reason: `近 3 次可比尝试实际耗时仅为估时的 ${timeRatio} 倍，下一轮可适度减少提示或推进后继技能。`,
    };
  }
  return {
    sampleCount: recentComparable.length,
    requiredSamples: 3,
    sufficient,
    timeRatio,
    axis: 'steady',
    action: sufficient ? 'keep_pace' : 'keep_range',
    reason: sufficient
      ? `近 3 次可比尝试耗时比约 ${timeRatio}，节奏平稳，保持当前任务粒度与估时区间。`
      : `可比实际耗时样本仅 ${recentComparable.length}/3 次，继续保留原估时区间。`,
  };
}

export function summarizeSignals(signals) {
  if (!Array.isArray(signals)) throw new TypeError('signals must be an array');
  const groups = { effective: [], published: [], proposed: [], superseded: [] };
  for (const signal of signals) {
    if (signal && Object.hasOwn(groups, signal.status)) groups[signal.status].push(signal);
  }
  return groups;
}

export function createLearningPath(dataDir) {
  if (typeof dataDir !== 'string' || !dataDir.trim()) throw new TypeError('dataDir is required');
  const file = path.join(dataDir, FILE);
  const read = () => existsSync(file) ? { ...EMPTY, ...JSON.parse(readFileSync(file, 'utf8')) } : structuredClone(EMPTY);
  const write = (state) => {
    mkdirSync(dataDir, { recursive: true });
    state.updatedAt = new Date().toISOString();
    writeFileSync(file, JSON.stringify(state, null, 2), 'utf8');
    return state;
  };
  const prepareTasks = (tasks, expectedSnapshot) => {
    if (!Array.isArray(tasks) || tasks.length < 1 || tasks.length > 7) throw new TypeError('1-7 tasks are required');
    const snapshot = learningTaskSnapshot(expectedSnapshot);
    const state = read();
    if (state.stage !== 'active' || !state.direction) throw new Error('a confirmed direction is required');
    if (JSON.stringify(learningTaskSnapshot(state)) !== JSON.stringify(snapshot)) {
      const error = new Error('learning task inputs changed during task generation');
      error.code = 'LEARNING_TASK_CONTEXT_CHANGED';
      throw error;
    }
    return tasks.map((task) => {
      if (!task || typeof task.title !== 'string' || !task.title.trim() || typeof task.deliverable !== 'string' || !task.deliverable.trim()) throw new TypeError('each task requires title and deliverable');
      if (!Number.isInteger(task.minutes) || task.minutes < 5 || task.minutes > 180) throw new RangeError('task minutes must be 5-180');
      if (task.rubric !== undefined && !Array.isArray(task.rubric)) throw new TypeError('task rubric must be an array');
      if (task.promptLevel !== undefined && !PROMPT_LEVELS.includes(task.promptLevel)) {
        throw new TypeError(`task promptLevel must be one of ${PROMPT_LEVELS.join(', ')}`);
      }
      const source = String(task.source || '').trim();
      if (source) {
        const parsed = new URL(source);
        if (parsed.protocol !== 'https:' || parsed.username || parsed.password) throw new TypeError('task source must be a public HTTPS URL');
      }
      return {
        title: task.title.trim().slice(0, 120),
        deliverable: task.deliverable.trim().slice(0, 500),
        minutes: task.minutes,
        source,
        rubric: (task.rubric || []).map(String).slice(0, 5),
        skill: String(task.skill || '').trim().slice(0, 80),
        promptLevel: task.promptLevel || 'guided',
        scheduleReason: String(task.scheduleReason || '').trim().slice(0, 240),
      };
    });
  };
  return {
    get: read,
    saveProfile(profile) {
      if (!profile || typeof profile !== 'object' || Array.isArray(profile)) throw new TypeError('profile must be an object');
      const state = read();
      const nextProfile = Object.fromEntries(['interests', 'experience', 'goal', 'weeklyHours', 'constraints', 'region', 'preferredStyle']
        .filter((key) => profile[key] !== undefined)
        .map((key) => [key, Array.isArray(profile[key]) ? profile[key].map((x) => String(x).trim()).filter(Boolean).slice(0, 20) : String(profile[key]).trim().slice(0, 1200)]));
      const profileChanged = JSON.stringify(state.profile) !== JSON.stringify(nextProfile);
      state.profile = nextProfile;
      if (profileChanged && (state.candidates.length > 0 || state.direction || state.review)) {
        state.candidates = [];
        state.direction = null;
        delete state.review;
        state.stage = profileReadiness(state.profile).ready ? 'analysis' : 'profile';
      }
      if (state.stage === 'profile' && profileReadiness(state.profile).ready) state.stage = 'analysis';
      return write(state);
    },
    saveCandidates(candidates, evidence = {}, expectedSnapshot) {
      if (!Array.isArray(candidates) || candidates.length < 2 || candidates.length > 3) throw new TypeError('2-3 direction candidates are required');
      if (!expectedSnapshot || !expectedSnapshot.profile || typeof expectedSnapshot.profile !== 'object' || Array.isArray(expectedSnapshot.profile) || !Array.isArray(expectedSnapshot.signalIds) || !expectedSnapshot.signalIds.every((id) => typeof id === 'string')) throw new TypeError('analysis profile and signalIds are required');
      const normalized = candidates.map((item) => {
        if (!item || typeof item.title !== 'string' || !item.title.trim() || !Array.isArray(item.rationale) || !Array.isArray(item.firstProjects)) throw new TypeError('candidate requires title, rationale, and firstProjects');
        if (!['low', 'medium', 'high'].includes(item.confidence)) throw new TypeError('candidate confidence must be low, medium, or high');
        return { id: randomUUID(), title: item.title.trim().slice(0, 100), summary: String(item.summary || '').slice(0, 500), rationale: item.rationale.map(String).slice(0, 6), risks: (item.risks || []).map(String).slice(0, 5), firstProjects: item.firstProjects.map(String).slice(0, 5), demandSignals: (item.demandSignals || []).map(String).slice(0, 5), confidence: item.confidence };
      });
      const state = read();
      const signalIds = state.signals.slice(-20).map((signal) => signal.id);
      if (JSON.stringify(state.profile) !== JSON.stringify(expectedSnapshot.profile) || JSON.stringify(signalIds) !== JSON.stringify(expectedSnapshot.signalIds)) {
        const error = new Error('learning profile or signals changed during direction analysis');
        error.code = 'LEARNING_ANALYSIS_STALE';
        throw error;
      }
      if (!profileReadiness(state.profile).ready) throw new Error('profile is incomplete');
      state.candidates = normalized;
      delete state.review;
      state.analysisEvidence = evidence;
      state.stage = state.direction ? 'active' : 'choose-direction';
      return write(state);
    },
    chooseDirection(id) {
      const state = read();
      const candidate = state.candidates.find((item) => item.id === id);
      if (!candidate) throw new Error('candidate not found');
      if (state.direction?.id === candidate.id) return state;
      if (state.direction) {
        state.previousDirection = state.direction;
        state.previousTasks = state.tasks;
      }
      state.direction = { ...candidate, chosenAt: new Date().toISOString(), reviewAt: new Date(Date.now() + 14 * 86400000).toISOString(), revision: (state.direction?.revision || 0) + 1 };
      state.stage = 'active';
      state.tasks = [];
      return write(state);
    },
    rollbackDirection() {
      const state = read();
      if (!state.previousDirection) throw new Error('no previous direction to rollback to');
      state.direction = state.previousDirection;
      state.tasks = Array.isArray(state.previousTasks) ? state.previousTasks : [];
      state.previousDirection = null;
      state.previousTasks = [];
      state.stage = 'active';
      return write(state);
    },
    saveReview(review, evidence, expectedSnapshot) {
      if (!review || typeof review.review !== 'string' || !Array.isArray(review.checks) || !Array.isArray(review.candidateNotes)) throw new TypeError('review requires review, checks, and candidateNotes');
      if (!expectedSnapshot || !Array.isArray(expectedSnapshot.candidateIds) || !expectedSnapshot.candidateIds.every((id) => typeof id === 'string') || !Array.isArray(expectedSnapshot.signalIds) || !expectedSnapshot.signalIds.every((id) => typeof id === 'string')) throw new TypeError('review candidateIds and signalIds are required');
      const state = read();
      const candidateIds = state.candidates.map((candidate) => candidate.id);
      const signalIds = state.signals.slice(-20).map((signal) => signal.id);
      if (JSON.stringify(candidateIds) !== JSON.stringify(expectedSnapshot.candidateIds) || JSON.stringify(signalIds) !== JSON.stringify(expectedSnapshot.signalIds)) {
        const error = new Error('learning candidates or signals changed during cloud review');
        error.code = 'LEARNING_REVIEW_STALE';
        throw error;
      }
      state.review = { review: review.review.slice(0, 1600), checks: review.checks.map(String).slice(0, 12), candidateNotes: review.candidateNotes.map((item) => ({ id: String(item.id), note: String(item.note).slice(0, 500) })).slice(0, 3), evidence };
      return write(state);
    },
    prepareTasks,
    setTasks(tasks, expectedSnapshot, questIds) {
      const prepared = prepareTasks(tasks, expectedSnapshot);
      if (questIds !== undefined && (!Array.isArray(questIds) || questIds.length !== prepared.length || !questIds.every((id) => typeof id === 'string' && id))) throw new TypeError('questIds must link every prepared task');
      const snapshot = learningTaskSnapshot(expectedSnapshot);
      const state = read();
      if (JSON.stringify(learningTaskSnapshot(state)) !== JSON.stringify(snapshot)) {
        const error = new Error('learning task inputs changed during task generation');
        error.code = 'LEARNING_TASK_CONTEXT_CHANGED';
        throw error;
      }
      // 锁住已开始或已结案的任务，只重排/替换未开始（pending）的后续任务
      const lockedTasks = state.tasks.filter((item) => item.status !== 'pending');
      const nextPending = prepared.map((task, index) => ({ id: randomUUID(), directionId: snapshot.direction.id, directionRevision: snapshot.direction.revision, ...task, status: 'pending', questId: questIds === undefined ? null : questIds[index], createdAt: new Date().toISOString() }));
      state.tasks = [...lockedTasks, ...nextPending];
      return write(state);
    },
    linkQuests(links) {
      if (!Array.isArray(links)) throw new TypeError('links must be an array');
      const state = read();
      for (const { taskId, questId } of links) {
        const task = state.tasks.find((item) => item.id === taskId);
        if (!task || typeof questId !== 'string' || !questId) throw new TypeError('each link needs a known taskId and questId');
        task.questId = questId;
      }
      return write(state);
    },
    recordOutcome({ taskId, questId, result, difficulty, actualMinutes, assistMode, masteryState, artifactSummary }) {
      if ((!taskId && !questId) || !['completed', 'partial', 'blocked', 'skipped'].includes(result)) throw new TypeError('taskId or questId and valid result are required');
      const hasActualMinutes = actualMinutes !== undefined && actualMinutes !== null && actualMinutes !== '';
      const parsedMinutes = hasActualMinutes ? Number(actualMinutes) : null;
      if (hasActualMinutes && (!Number.isInteger(parsedMinutes) || parsedMinutes < 1 || parsedMinutes > 360)) {
        throw new RangeError('actualMinutes must be an integer from 1 to 360');
      }
      if (assistMode !== undefined && !ASSIST_MODES.includes(assistMode)) {
        throw new TypeError(`assistMode must be one of ${ASSIST_MODES.join(', ')}`);
      }
      if (masteryState !== undefined && !MASTERY_STATES.includes(masteryState)) {
        throw new TypeError(`masteryState must be one of ${MASTERY_STATES.join(', ')}`);
      }
      if (result === 'skipped' && (masteryState === 'independent_pass' || masteryState === 'transfer_pass')) {
        throw new RangeError('skipped task cannot be marked as passed mastery');
      }
      const state = read();
      const task = state.tasks.find((item) => taskId ? item.id === taskId : item.questId === questId);
      if (!task) throw new Error('task not found');
      const resolvedAssist = assistMode || (result === 'skipped' ? 'unobserved' : 'independent');
      const cleanArtifact = String(artifactSummary || '').trim().slice(0, 500);
      const resolvedMastery = masteryState || (
        result === 'completed'
          ? (resolvedAssist === 'independent' && cleanArtifact ? 'independent_pass' : (resolvedAssist === 'ai_assisted' || resolvedAssist === 'reference' ? 'guided' : 'pending'))
          : 'pending'
      );
      task.status = result;
      task.masteryState = resolvedMastery;
      task.assistMode = resolvedAssist;
      if (parsedMinutes !== null) task.actualMinutes = parsedMinutes;
      const outcome = {
        taskId: task.id,
        questId: task.questId,
        task: { title: task.title, deliverable: task.deliverable, minutes: task.minutes },
        result,
        difficulty: String(difficulty || '').slice(0, 800),
        actualMinutes: parsedMinutes,
        assistMode: resolvedAssist,
        masteryState: resolvedMastery,
        artifactSummary: cleanArtifact,
        recordedAt: new Date().toISOString(),
      };
      state.outcomes.push(outcome);
      state.outcomes = state.outcomes.slice(-120);
      return write(state);
    },
    addSignal(signal) {
      if (!signal || typeof signal.title !== 'string' || !signal.title.trim() || typeof signal.url !== 'string') throw new TypeError('signal requires a title and HTTPS source URL');
      if (!['proposed', 'published', 'effective', 'superseded'].includes(signal.status)) throw new TypeError('signal status must be proposed, published, effective, or superseded');
      const parsed = new URL(signal.url);
      if (parsed.protocol !== 'https:' || parsed.username || parsed.password) throw new TypeError('signal source must be a public HTTPS URL');
      decodeURIComponent(parsed.pathname);
      const normalizedUrl = parsed.toString();
      const state = read();
      if (signal.supersedesSignalId !== undefined && signal.supersedesSignalId !== '') {
        const prev = state.signals.find((item) => item.id === signal.supersedesSignalId);
        if (!prev) throw new Error('superseded signal not found');
        prev.status = 'superseded';
      }
      const nowIso = new Date().toISOString();
      const existing = state.signals.find((item) => item.url === normalizedUrl);
      if (existing) {
        existing.title = signal.title.trim().slice(0, 180);
        existing.source = String(signal.source || '').slice(0, 100);
        existing.jurisdiction = String(signal.jurisdiction || '').slice(0, 80);
        existing.status = signal.status;
        existing.publishedAt = String(signal.publishedAt || '').slice(0, 40);
        existing.effectiveAt = String(signal.effectiveAt || '').slice(0, 40);
        existing.summary = String(signal.summary || '').slice(0, 1200);
        existing.verifiedAt = nowIso;
      } else {
        const id = randomUUID();
        if (signal.supersedesSignalId) {
          const prev = state.signals.find((item) => item.id === signal.supersedesSignalId);
          if (prev) prev.supersededBy = id;
        }
        state.signals.push({
          id,
          title: signal.title.trim().slice(0, 180),
          url: normalizedUrl,
          source: String(signal.source || '').slice(0, 100),
          jurisdiction: String(signal.jurisdiction || '').slice(0, 80),
          status: signal.status,
          publishedAt: String(signal.publishedAt || '').slice(0, 40),
          effectiveAt: String(signal.effectiveAt || '').slice(0, 40),
          summary: String(signal.summary || '').slice(0, 1200),
          supersedesSignalId: String(signal.supersedesSignalId || '').slice(0, 80),
          verifiedAt: nowIso,
          recordedAt: nowIso,
        });
      }
      state.signals = state.signals.slice(-100);
      delete state.review;
      return write(state);
    },
    reset() {
      return write(structuredClone(EMPTY));
    },
  };
}
