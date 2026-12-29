// StudyGuard 4.0 · v2 历史学习账本与任务进度辅助模块（从 guard.mjs 拆出）
import { writeFileSync } from 'node:fs';
import { writeFileAtomicUtf8 } from './http-utils.mjs';

export function normTaskItem(x) {
  if (!x || typeof x !== 'object') return null;
  const text = String(x.text || '').replace(/\s+/g, ' ').trim().slice(0, 120);
  if (!text) return null;
  const est = Math.max(0, Math.min(600, Math.round(Number(x.est != null ? x.est : x.minutes) || 0)));
  const src = ['main', 'daily', 'extra', 'agent'].includes(x.src) ? x.src : 'agent';
  return {
    id: String(x.id || 't' + Math.random().toString(36).slice(2, 9)),
    text,
    est,
    baselineMin: Math.max(0, Math.min(1440, Math.round(Number(x.baselineMin) || 0))),
    src,
    done: !!x.done,
    by: x.done ? (['auto', 'agent'].includes(x.by) ? x.by : 'user') : '',
    prog: Math.max(0, Math.min(1, Number(x.prog) || 0)),
    met: !!x.met,
    doneAt: typeof x.doneAt === 'string' ? x.doneAt : '',
    dailyRole: ['fixed30', 'random'].includes(x.dailyRole) ? x.dailyRole : '',
    baselineValidMin: Math.max(0, Number(x.baselineValidMin) || 0),
    why: String(x.why || '').slice(0, 160),
    key: String(x.key || '').slice(0, 40),
    kind: ['progress', 'manual', 'allday'].includes(x.kind) ? x.kind : 'progress',
    hint: String(x.hint || '').slice(0, 80),
    need: x.need && typeof x.need === 'object' ? { ...x.need } : {},
    reward: x.reward && typeof x.reward === 'object' ? { ...x.reward } : { kind: 'item' },
    submitText: String(x.submitText || '').slice(0, 500),
    submitAt: typeof x.submitAt === 'string' ? x.submitAt : '',
    rejected: !!x.rejected,
    rejectedAt: typeof x.rejectedAt === 'string' ? x.rejectedAt : '',
    pendingLate: !!x.pendingLate,
    judgeWhy: String(x.judgeWhy || '').slice(0, 120),
    at: typeof x.at === 'string' ? x.at : '',
    missed: !!x.missed,
    missedAt: typeof x.missedAt === 'string' ? x.missedAt : '',
    verdictNote: String(x.verdictNote || '').slice(0, 160),
  };
}

export function createLegacyTaskStore({
  studyPath,
  tasksPath,
  readJson,
  readState,
  todayStr,
  getValidTime,
  allocateDailyProgress,
  judgeTask2,
}) {
  if (typeof studyPath !== 'string' || !studyPath.trim()) throw new TypeError('studyPath is required');
  if (typeof tasksPath !== 'string' || !tasksPath.trim()) throw new TypeError('tasksPath is required');

  function readStudy() {
    const s = readJson(studyPath, {});
    return {
      date: typeof s.date === 'string' ? s.date : '',
      minutes: Number(s.minutes) || 0,
      earnedMin: Number(s.earnedMin) || 0,
      sessions: Array.isArray(s.sessions) ? s.sessions : [],
      streak: Number(s.streak) || 0,
      missDays: Number(s.missDays) || 0,
      lastMet: typeof s.lastMet === 'string' ? s.lastMet : '',
      history: Array.isArray(s.history) ? s.history.slice(-60) : [],
    };
  }

  function writeStudy(s) {
    const previous = readJson(studyPath, {});
    const next = { ...previous, ...s };
    writeFileAtomicUtf8(studyPath, JSON.stringify(next, null, 2));
  }

  function readTasks() {
    const t = readJson(tasksPath, {});
    const items = Array.isArray(t.items) ? t.items.map(normTaskItem).filter(Boolean) : [];
    return {
      date: typeof t.date === 'string' ? t.date : '',
      total: Number(t.total) || items.length,
      done: Number(t.done) || items.filter((x) => x.done).length,
      syncedAt: typeof t.syncedAt === 'string' ? t.syncedAt : '',
      items,
      pushedAt: typeof t.pushedAt === 'string' ? t.pushedAt : '',
      pushedBy: typeof t.pushedBy === 'string' ? t.pushedBy : '',
      note: typeof t.note === 'string' ? t.note : '',
    };
  }

  function writeTasks(t) {
    writeFileSync(tasksPath, JSON.stringify(t, null, 2));
  }

  function studyEvidence(vs = getValidTime().summary()) {
    if (!Number.isSafeInteger(vs.validSec) || vs.validSec < 0) throw new RangeError('invalid validSec');
    const realMin = Math.floor(vs.validSec / 60);
    const sv = readStudy();
    const autoMin = sv.sessions.reduce((total, row) => {
      if (row.source !== 'auto' && !(row.source === undefined && row.note === '有效分钟自动结算')) return total;
      if (!Number.isSafeInteger(row.minutes) || row.minutes <= 0) throw new RangeError('invalid automatic minutes');
      return total + row.minutes;
    }, 0);
    const manualMin = sv.date === todayStr() ? sv.minutes - autoMin : 0;
    if (!Number.isSafeInteger(manualMin) || manualMin < 0) throw new RangeError('invalid manual minutes');
    return { realMin, manualMin, totalMin: realMin + manualMin };
  }

  function taskCtx() {
    const st = readState();
    const vs = getValidTime().summary();
    const ev = studyEvidence(vs);
    const validMin = ev.realMin;
    return {
      ...ev,
      validMin,
      frontMin: Math.round((vs.frontSec || 0) / 60),
      entertainMin: Math.round((Number(st.entertainSec) || 0) / 60),
      gameMin: Math.round((Number(st.gameSec) || 0) / 60),
      unlocks: Number(st.unlocks) || 0,
      streak: Number(readStudy().streak) || 0,
      now: new Date(),
    };
  }

  function applyTaskProgress(items, ctx, autoDone) {
    const c = typeof ctx === 'number' ? { validMin: ctx } : (ctx || {});
    const totalValidMin = Math.max(0, Number(c.validMin) || 0);
    const fixed = items.find((it) => it.dailyRole === 'fixed30');
    const random = items.find((it) => it.dailyRole === 'random');
    const fixedTarget = fixed
      ? Math.max(1, Number((fixed.need || {}).validMin) || Number(fixed.est) || 30)
      : (random ? 30 : 0);
    const allocation = allocateDailyProgress(totalValidMin, fixedTarget, random && random.baselineValidMin);
    const autoFinished = [];
    for (const it of items) {
      if (it.done) { it.prog = 1; it.met = true; continue; }
      if (it.rejected) { it.prog = 0; it.met = false; it.judgeWhy = '你拒绝了这条'; continue; }
      let itemCtx = c;
      if (it.dailyRole === 'fixed30') {
        itemCtx = { ...c, validMin: allocation.fixedMin };
      } else if (it.dailyRole === 'random') {
        itemCtx = { ...c, validMin: allocation.randomMin };
      }
      const r = judgeTask2(it, itemCtx);
      it.prog = r.prog;
      it.met = r.met;
      it.judgeWhy = r.why;
      it.why = it.why || r.why;
      it.pendingLate = !!r.pendingLate;
      if (it.met && autoDone) autoFinished.push(it);
    }
    return autoFinished;
  }

  return {
    normTaskItem,
    readStudy,
    writeStudy,
    readTasks,
    writeTasks,
    studyEvidence,
    taskCtx,
    applyTaskProgress,
  };
}
