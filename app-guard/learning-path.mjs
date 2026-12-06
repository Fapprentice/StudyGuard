import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';

const FILE = 'learning-path.json';
const EMPTY = { profile: {}, stage: 'profile', candidates: [], direction: null, tasks: [], outcomes: [], signals: [], updatedAt: null };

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
      const source = String(task.source || '').trim();
      if (source) {
        const parsed = new URL(source);
        if (parsed.protocol !== 'https:' || parsed.username || parsed.password) throw new TypeError('task source must be a public HTTPS URL');
      }
      return { title: task.title.trim().slice(0, 120), deliverable: task.deliverable.trim().slice(0, 500), minutes: task.minutes, source, rubric: (task.rubric || []).map(String).slice(0, 5) };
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
      state.direction = { ...candidate, chosenAt: new Date().toISOString(), reviewAt: new Date(Date.now() + 14 * 86400000).toISOString(), revision: (state.direction?.revision || 0) + 1 };
      state.stage = 'active';
      state.tasks = [];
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
      state.tasks = prepared.map((task, index) => ({ id: randomUUID(), directionId: snapshot.direction.id, directionRevision: snapshot.direction.revision, ...task, status: 'pending', questId: questIds === undefined ? null : questIds[index], createdAt: new Date().toISOString() }));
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
    recordOutcome({ taskId, questId, result, difficulty }) {
      if ((!taskId && !questId) || !['completed', 'partial', 'blocked', 'skipped'].includes(result)) throw new TypeError('taskId or questId and valid result are required');
      const state = read();
      const task = state.tasks.find((item) => taskId ? item.id === taskId : item.questId === questId);
      if (!task) throw new Error('task not found');
      task.status = result;
      const outcome = { taskId: task.id, questId: task.questId, task: { title: task.title, deliverable: task.deliverable, minutes: task.minutes }, result, difficulty: String(difficulty || '').slice(0, 800), recordedAt: new Date().toISOString() };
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
      const state = read();
      state.signals.push({ id: randomUUID(), title: signal.title.trim().slice(0, 180), url: parsed.toString(), source: String(signal.source || '').slice(0, 100), jurisdiction: String(signal.jurisdiction || '').slice(0, 80), status: signal.status, publishedAt: String(signal.publishedAt || '').slice(0, 40), effectiveAt: String(signal.effectiveAt || '').slice(0, 40), summary: String(signal.summary || '').slice(0, 1200), verifiedAt: new Date().toISOString(), recordedAt: new Date().toISOString() });
      state.signals = state.signals.slice(-100);
      delete state.review;
      return write(state);
    },
    reset() {
      return write(structuredClone(EMPTY));
    },
  };
}
