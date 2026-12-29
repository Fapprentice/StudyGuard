// 外部 Agent 异步任务队列、站点裁决缓存与 pagebrain/brain 桥接
// 全部状态文件通过 writeFileAtomic 原子落盘，避免强杀进程导致 JSON 截断。

import { existsSync } from 'node:fs';
import path from 'node:path';

export const AGENT_POLL_TTL_MS = 10 * 60 * 1000;
const JOB_TTL_MS = 20 * 60 * 1000;
const JOB_MAX = 50;
const AGENT_VERDICT_TTL = 6 * 3600 * 1000;

export function validateAgentTaskItems(raw, maxCount, maxMinutes) {
  if (!Array.isArray(raw) || raw.length > maxCount) throw new Error(`items 必须是 0~${maxCount} 条任务的数组`);
  const seen = new Set();
  let total = 0;
  return raw.map((x) => {
    if (!x || typeof x !== 'object' || Array.isArray(x)) throw new Error('每条任务必须是对象');
    const text = String(x.text || '').replace(/\s+/g, ' ').trim().slice(0, 120);
    const est = Number(x.est);
    if (!text || !Number.isInteger(est) || est < 5 || est > 120) throw new Error('任务标题不能为空，预估时间须为 5~120 的整数');
    if (seen.has(text)) throw new Error('任务标题不能重复');
    if (total + est > maxMinutes) throw new Error(`任务总时长不能超过 ${maxMinutes} 分钟`);
    seen.add(text);
    total += est;
    return { text, est, why: String(x.why || '').slice(0, 160), src: 'agent' };
  });
}

export function createAgentJobQueue(deps) {
  if (!deps || typeof deps !== 'object') {
    throw new TypeError('createAgentJobQueue requires a dependencies object');
  }
  if (typeof deps.dataDir !== 'string' || !deps.dataDir.trim()) {
    throw new TypeError('createAgentJobQueue requires a non-empty dataDir');
  }
  const requiredFns = [
    'readJson', 'writeFileAtomic', 'todayStr', 'dateOffset', 'getTaskCfg', 'getTaskDefault',
    'readDailyPlan', 'writeDailyPlan', 'expireDailyRandomTask', 'normalizedTaskText',
    'readTasks', 'hasLegacyTaskPlan', 'dailyTaskForRole', 'dailyPlanStatus', 'publishDailyTasks',
    'sysLoad', 'sysSave', 'pushMsg', 'log',
  ];
  for (const name of requiredFns) {
    if (typeof deps[name] !== 'function') {
      throw new TypeError(`createAgentJobQueue requires function dependency: ${name}`);
    }
  }

  const {
    dataDir,
    readJson,
    writeFileAtomic,
    todayStr,
    dateOffset,
    getTaskCfg,
    getTaskDefault,
    dailyFixedRole = 'fixed30',
    dailyRandomRole = 'random',
    dailyRandomMaxMin = 30,
    dailyRandomCutoffHour = 23,
    readDailyPlan,
    writeDailyPlan,
    expireDailyRandomTask,
    normalizedTaskText,
    readTasks,
    hasLegacyTaskPlan,
    dailyTaskForRole,
    dailyPlanStatus,
    publishDailyTasks,
    sysLoad,
    sysSave,
    pushMsg,
    log,
  } = deps;

  const JOB_PATH = path.join(dataDir, 'jobs.json');
  const AGENT_POLL_PATH = path.join(dataDir, 'agent-poll.json');
  const AGENT_VERDICT_PATH = path.join(dataDir, 'agentverdict.json');

  function readAgentPoll() {
    const state = readJson(AGENT_POLL_PATH, {});
    return {
      at: typeof state.at === 'string' ? state.at : '',
      client: typeof state.client === 'string' ? state.client : '',
    };
  }

  function recordAgentPoll(client) {
    const clientId = String(client || '').slice(0, 80);
    const previous = readAgentPoll();
    const previousAt = Date.parse(previous.at);
    const now = Date.now();
    if (previous.client === clientId && Number.isFinite(previousAt) && now >= previousAt && now - previousAt < 15_000) return;
    try {
      writeFileAtomic(AGENT_POLL_PATH, JSON.stringify({
        at: new Date(now).toISOString(),
        client: clientId,
      }, null, 2));
    } catch (err) { log('GUARD-WARN', '', (err && err.message) || String(err)); }
  }

  function readJobs() {
    const j = existsSync(JOB_PATH) ? readJson(JOB_PATH, null, true) : readJson(JOB_PATH, {});
    if (!j || typeof j !== 'object' || Array.isArray(j)) {
      throw new Error('Agent 任务队列文件结构无效，拒绝覆盖');
    }
    if (j.items !== undefined && !Array.isArray(j.items)) {
      throw new Error('Agent 任务队列 items 字段无效，拒绝覆盖');
    }
    if (j.seq !== undefined && (typeof j.seq !== 'number' || !Number.isSafeInteger(j.seq) || j.seq < 0)) {
      throw new Error('Agent 任务队列 seq 字段无效，拒绝覆盖');
    }
    const items = Array.isArray(j.items) ? j.items : [];
    let maxExistingId = 0;
    for (const item of items) {
      const m = item && typeof item.id === 'string' ? /^j(\d+)$/.exec(item.id) : null;
      if (m) {
        const n = Number(m[1]);
        if (Number.isSafeInteger(n) && n > maxExistingId) maxExistingId = n;
      }
    }
    return {
      seq: Math.max(j.seq === undefined ? 0 : j.seq, maxExistingId),
      items,
    };
  }

  function writeJobs(j) {
    writeFileAtomic(JOB_PATH, JSON.stringify(j, null, 2));
  }

  function pruneJobs(j) {
    const now = Date.now();
    j.items = j.items.filter((it) => {
      if (!it || it.kind === 'learning_path' || it.status !== 'pending') return false;
      if (it.kind === 'task_plan' && it.meta?.mode !== 'random') return false;
      if (it.kind === 'task_plan' && String(it.meta?.targetDate || '') < todayStr()) return false;
      const exp = Number(it.expireAt) || 0;
      return exp > now;
    }).slice(-JOB_MAX);
  }

  function submitJob(kind, payload) {
    const j = readJobs();
    pruneJobs(j);
    const key = String((payload && payload.key) || '').slice(0, 120);
    const dup = j.items.find((x) => x.kind === kind && x.key === key && x.status === 'pending');
    if (dup) return dup.id;
    if (!Number.isSafeInteger(j.seq) || j.seq >= Number.MAX_SAFE_INTEGER) {
      throw new RangeError('Agent 任务队列 seq 已达安全整数上限');
    }
    j.seq += 1;
    const item = {
      id: 'j' + j.seq,
      kind,
      key,
      at: new Date().toISOString(),
      expireAt: Date.now() + (kind === 'task_plan' ? 48 * 3600 * 1000 : JOB_TTL_MS),
      status: 'pending',
      prompt: String((payload && payload.prompt) || '').slice(0, 6000),
      meta: (payload && payload.meta) || {},
    };
    j.items.push(item);
    writeJobs(j);
    log('JOB', kind, `${item.id}｜${key || '(无key)'}`);
    return item.id;
  }

  function pendingJobs() {
    const j = readJobs();
    pruneJobs(j);
    writeJobs(j);
    return j.items.filter((x) => x.status === 'pending');
  }

  function readAgentVerdict() {
    const d = existsSync(AGENT_VERDICT_PATH) ? readJson(AGENT_VERDICT_PATH, null, true) : readJson(AGENT_VERDICT_PATH, {});
    if (!d || typeof d !== 'object' || Array.isArray(d)) {
      throw new Error('Agent 站点裁决缓存结构无效，拒绝覆盖');
    }
    if (d.hosts !== undefined && (!d.hosts || typeof d.hosts !== 'object' || Array.isArray(d.hosts))) {
      throw new Error('Agent 站点裁决缓存 hosts 字段无效，拒绝覆盖');
    }
    return { hosts: (d && typeof d.hosts === 'object' && d.hosts) || {} };
  }

  function writeAgentVerdict(d) {
    writeFileAtomic(AGENT_VERDICT_PATH, JSON.stringify(d, null, 2));
  }

  function answerJob(id, ans = {}) {
    const j = readJobs();
    pruneJobs(j);
    writeJobs(j);
    const it = j.items.find((x) => x.id === String(id));
    if (!it) return { ok: false, msg: '没这件活，可能已经过期了' };
    if (it.status !== 'pending') return { ok: false, msg: '这件活已经答过了' };

    if (it.kind === 'task_plan') {
      const meta = it.meta || {};
      const targetDate = String(meta.targetDate || '');
      const markStale = (msg) => {
        it.status = 'done';
        it.completedAt = new Date().toISOString();
        it.result = { stale: true };
        writeJobs(j);
        return { ok: true, msg, effect: 'stale' };
      };
      const taskCfg = getTaskCfg() || {};
      if (meta.mode !== 'random') return markStale('旧版整份任务计划已停用，未覆盖本地任务');
      if (taskCfg.autoDispatch?.enabled === false) return markStale('每日任务派发已暂停，随机任务未发布');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(targetDate)) return markStale('任务日期无效');

      const today = todayStr();
      const now = new Date();
      if (targetDate < today || targetDate > dateOffset(today, 1)
        || (targetDate === today && now.getHours() >= dailyRandomCutoffHour)) {
        const currentPlan = readDailyPlan(targetDate);
        if (currentPlan.randomJobId === it.id) expireDailyRandomTask(targetDate, now);
        return markStale('随机任务已过期，未发布');
      }

      let items;
      try {
        items = validateAgentTaskItems(ans.items, 1, dailyRandomMaxMin);
        if (items.length !== 1) throw new Error('items 必须恰好包含一条随机任务');
      } catch (e) {
        return { ok: false, msg: String(e.message || e).slice(0, 160) };
      }
      const random = items[0];
      const plan = readDailyPlan(targetDate);
      if (plan.randomJobId && plan.randomJobId !== it.id) return markStale('已有更新的随机任务请求，旧结果未采用');
      if (plan.randomStatus === 'published') return markStale('当天随机任务已经发布，不重复添加');
      if (plan.randomStatus === 'expired') return markStale('随机任务已过期，未发布');
      if (plan.randomStatus === 'prepared') {
        if (plan.randomJobId === it.id) {
          it.status = 'done';
          it.completedAt = new Date().toISOString();
          writeJobs(j);
          return { ok: true, msg: '随机任务已备好，不重复处理', effect: 'prepared' };
        }
        return markStale('已有随机任务结果，旧结果未采用');
      }
      if (normalizedTaskText(random.text) === normalizedTaskText('学习30分钟')) {
        return { ok: false, msg: '随机任务不能重复固定的30分钟学习任务' };
      }
      if (plan.previousRandomText && normalizedTaskText(random.text) === normalizedTaskText(plan.previousRandomText)) {
        return { ok: false, msg: '随机任务不能与前一天重复，请换一个任务' };
      }

      const tasks = readTasks();
      if (hasLegacyTaskPlan(tasks, targetDate)) return markStale('当天已有旧版任务清单，随机任务未追加');
      if (tasks.date === targetDate && dailyTaskForRole(tasks.items, dailyRandomRole)) {
        plan.randomStatus = 'published';
        plan.randomText = dailyTaskForRole(tasks.items, dailyRandomRole).text;
        plan.randomJobId = it.id;
        plan.status = dailyPlanStatus(plan);
        writeDailyPlan(plan);
        return markStale('当天随机任务已经发布，不重复添加');
      }

      plan.randomItem = { text: random.text, est: random.est, why: random.why };
      plan.randomText = random.text;
      plan.randomStatus = 'prepared';
      plan.randomJobId = it.id;
      plan.randomPreparedAt = now.toISOString();
      plan.note = String(ans.note || '').slice(0, 160);
      plan.status = dailyPlanStatus(plan);
      writeDailyPlan(plan);

      if (targetDate === today) {
        const taskDefault = getTaskDefault() || {};
        const [hour, minute] = String((taskCfg.autoDispatch || taskDefault.autoDispatch || {}).time || '10:00').split(':').map(Number);
        const dispatchAt = (hour || 0) * 60 + (minute || 0);
        const fixedPublished = tasks.date === today && !!dailyTaskForRole(tasks.items, dailyFixedRole);
        if (fixedPublished || now.getHours() * 60 + now.getMinutes() >= dispatchAt) {
          const result = publishDailyTasks(today, now);
          if (!result.ok) return { ok: false, msg: result.msg || '随机任务暂时无法发布' };
        }
      }

      it.status = 'done';
      it.completedAt = new Date().toISOString();
      writeJobs(j);
      const latest = readDailyPlan(targetDate);
      log('JOB-ANSWER', 'task_plan', `${it.id}｜随机任务 ${latest.randomStatus}`);
      return {
        ok: true,
        msg: latest.randomStatus === 'published' ? '随机任务已追加' : '随机任务已备好，等待固定任务派发时间',
        effect: latest.randomStatus === 'published' ? 'appended' : 'prepared',
      };
    }

    if (it.kind === 'classify') {
      const tier = ['study', 'neutral', 'entertain'].includes(ans.tier) ? ans.tier : '';
      if (!tier) return { ok: false, msg: 'tier 只能是 study / neutral / entertain' };
      const db = readAgentVerdict();
      const host = String(it.meta.host || '');
      if (host) {
        db.hosts[host] = { tier, at: Date.now(), note: String(ans.note || '').slice(0, 160) };
        writeAgentVerdict(db);
      }
      it.status = 'done';
      writeJobs(j);
      log('JOB-ANSWER', 'classify', `${it.id}｜${host} → ${tier}`);
      return { ok: true, msg: `记下了：${host || '这个页面'} 属于 ${tier}`, effect: 'cached' };
    }

    if (it.kind === 'text') {
      const title = String(ans.title || '').slice(0, 40);
      const body = String(ans.body || '').slice(0, 220);
      if (!title && !body) return { ok: false, msg: '得给一句 title 或 body' };
      const createdDay = typeof it.at === 'string' && /^\d{4}-\d{2}-\d{2}/.test(it.at)
        ? it.at.slice(0, 10)
        : todayStr();
      const s = sysLoad();
      pushMsg(s, {
        kind: 'say',
        tone: 'info',
        dedupe: `job:${it.id}:${createdDay}`,
        title: title || '系统',
        body: body || '',
      });
      sysSave(s);
      it.status = 'done';
      writeJobs(j);
      log('JOB-ANSWER', 'text', `${it.id}｜${title}`);
      return { ok: true, msg: '已经替系统说出来了', effect: 'spoke' };
    }

    return { ok: false, msg: '不认识的活儿' };
  }

  async function agentBridge({ kind, input, prompt, maxTokens }) {
    if (kind === 'classify') {
      const url = String((input && input.url) || '');
      let host = '';
      try { host = new URL(url).hostname; } catch (err) { log('GUARD-WARN', '', (err && err.message) || String(err)); }
      if (host) {
        const db = readAgentVerdict();
        const hit = db.hosts[host];
        if (hit && Date.now() - Number(hit.at || 0) < AGENT_VERDICT_TTL) {
          return { tier: hit.tier };
        }
      }
      submitJob('classify', {
        key: 'c:' + (host || url.slice(0, 80)),
        prompt,
        meta: { host, url: url.slice(0, 300), title: String((input && input.title) || '').slice(0, 160) },
      });
      return null;
    }

    if (kind === 'text') {
      submitJob('text', {
        key: 't:' + String(prompt || '').slice(0, 60),
        prompt,
        meta: { maxTokens: Number(maxTokens) || 220 },
      });
      return null;
    }
    return null;
  }

  return {
    readAgentPoll,
    recordAgentPoll,
    readJobs,
    writeJobs,
    submitJob,
    pendingJobs,
    answerJob,
    agentBridge,
  };
}
