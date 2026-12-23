import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { analyzePhone } from './phone-insights.mjs';

const DAY = 86400000;
const localDay = ms => new Date(ms - new Date(ms).getTimezoneOffset() * 60000).toISOString().slice(0, 10);
const shift = (date, n) => new Date(Date.parse(date) + n * DAY).toISOString().slice(0, 10);
function checkDay(date) {
  if (typeof date !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(date) || shift(date, 0) !== date)
    throw new TypeError('无效归档日期');
}
function amount(value) {
  if (!Number.isFinite(value) || value < 0) throw new RangeError('行为指标必须是非负有限数');
  return value;
}
function periods(day) {
  const monday = shift(day, -((new Date(day).getUTCDay() + 6) % 7));
  return ['周 ' + monday, '月 ' + day.slice(0, 7)];
}
function bounds(period) {
  const week = period.startsWith('周');
  const start = week ? period.slice(2) : period.slice(2) + '-01';
  const end = week ? shift(start, 6) : shift(shift(start, 31).slice(0, 7) + '-01', -1);
  return { start, end, status: localDay(Date.now()) > end ? '已结束' : '进行中' };
}
function previousPeriod(period) {
  return periods(shift(bounds(period).start, -1))[period.startsWith('周') ? 0 : 1];
}
function summarize(rows) {
  const stats = {};
  for (const row of rows) {
    for (const [key, value] of Object.entries(row)) {
      if (key === 'day') continue;
      const metric = stats[key] ||= { days: 0, total: 0 };
      metric.days++;
      metric.total += amount(value);
    }
  }
  for (const metric of Object.values(stats)) metric.mean = Math.round(metric.total * 100 / metric.days) / 100;
  return stats;
}

// 只比较同日相邻的 15 分钟采样，跨天、重启缺口和计数回退不推算。
export function studyWindow(rows) {
  const slots = new Map();
  let previous;
  for (const row of rows) {
    checkDay(row.day);
    amount(row.seconds);
    if (!Number.isSafeInteger(row.at)) throw new TypeError('无效采样时间');
    const prior = previous;
    previous = row;
    if (!prior || prior.day !== row.day) continue;
    const elapsed = (row.at - prior.at) / 1000;
    const delta = row.seconds - prior.seconds;
    if (elapsed < 600 || elapsed > 1200 || delta < 0 || delta > elapsed + 60) continue;
    const start = Math.floor(new Date((row.at + prior.at) / 2).getHours() / 2) * 2;
    if (!slots.has(start)) slots.set(start, new Map());
    const byDate = slots.get(start);
    byDate.set(row.day, (byDate.get(row.day) || 0) + delta);
  }
  const ranked = [];
  for (const [hour, byDate] of slots) {
    const days = [...byDate.values()].filter(sec => sec >= 600).length;
    if (days >= 3) ranked.push({ hour, days, observed: byDate.size });
  }
  ranked.sort((a,b) => b.days - a.days || a.hour - b.hour);
  return ranked.length ? ranked[0] : null;
}

export function dailyGuidance({ today, days, mobile, watch, pageAt, valid, due, lift, window = null }) {
  checkDay(today);
  const alerts = [];
  const now = Date.now();
  const stale = (at, hours) => !at || !Number.isFinite(Date.parse(at)) || Date.parse(at) > now || now - Date.parse(at) > hours * 3600000;
  if (mobile.enabled) {
    if (mobile.lastError || !mobile.configured) alerts.push('手机同步异常，检查配对和连接');
    else if (!mobile.lastUsageDay || mobile.lastUsageDay < shift(today,-1))
      alerts.push('手机用量' + (mobile.lastUsageDay ? '停在 ' + mobile.lastUsageDay : '暂无记录') + '，检查使用权限和后台采集');
  }
  if (mobile.enabled && mobile.commandError) alerts.push(mobile.commandError === 'relay commands HTTP 404'
    ? '中继未提供远程命令接口（404），请核对 Relay 版本和路由' : '手机远程命令暂不可用');
  if (mobile.enabled && mobile.quotaError) alerts.push('手机额度回传失败，设备显示可能滞后');
  if (watch.enabled && watch.lastError) alerts.push('手表同步失败，请检查连接');
  else if (watch.enabled && stale(watch.latest?.capturedAt, 6))
    alerts.push('手表近 6 小时缺少新快照，检查佩戴和同步');
  else if (watch.enabled && watch.latest?.metricMeta && !['hr','stress','sleep'].some(key => {
    const m = watch.latest.metricMeta[key];
    return m?.quality === 'ok' && m.stale === false;
  })) alerts.push('手表有新快照，但心率、压力和睡眠均无可用的新测量');
  if (stale(pageAt, 24)) alerts.push('浏览器近 24 小时未上报，检查扩展或手动开始专注');
  if (valid.frontSec > 300 && valid.validSec === 0) alerts.push('已识别学习场景，尚无有效分钟，检查输入和页面可见性');
  const recent = Object.entries(days).filter(([day]) => day >= shift(today,-7) && day < today);
  const active = recent.filter(([,r]) => Number.isFinite(r.validSec) && r.validSec > 0);
  const times = active.map(([,r]) => r.validSec).sort((a,b)=>a-b);
  if (!Number.isInteger(due) || due < 0) throw new RangeError('无效复测数');
  const coverage = key => recent.filter(([,r]) => Number.isFinite(r[key])).length;
  const phoneDays = recent.filter(([,r]) => Number.isFinite(r.phoneSec) || Number.isFinite(r.relaySec)).length;
  const coverageText = '过去 7 个完整自然日 · 有效计时记录 ' + coverage('validSec') +
    ' 天 · 手机用量 ' + phoneDays + ' 天 · 手表睡眠 ' + coverage('watchSleepHours') + ' 天';
  const switches = recent.filter(([,r]) => r.switches >= 3 && r.validSec > 0);
  const friction = switches.length >= 3 ? '有 ' + switches.length + ' 个学习日出现至少 3 次学习与娱乐切换。下次试试只保留任务页，观察切换是否减少。' : '';
  let advice = '';
  if (due) advice = '有 ' + due + ' 项到期复测。先合上资料独立复述，再到能力面板记录结果。';
  else if (window) advice = '近 14 天，' + window.hour + '–' + (window.hour + 2) + ' 时有采样的 ' + window.observed + ' 天里，' +
    window.days + ' 天学习达到 10 分钟。可以把下一次主线练习安排在这个时段。';
  else if (times.length >= 3) {
    const middle = Math.floor(times.length / 2);
    const minutes = Math.round((times[middle] + times[times.length - middle - 1]) / 120);
    advice = '近 7 天有 ' + times.length + ' 天记录到有效学习，活跃日中位数 ' + minutes + ' 分钟。' +
      (valid.validSec >= minutes * 60 ? '今天已达到这个水平，试着独立复述一次。' : '先推进主线的一个小步骤，结束时留下一份成果。');
  } else if (alerts.length && !valid.validSec) advice = '近 7 天有效学习记录不足。可以手动开启专注，结束后核对是否计时。';
  return { alerts, advice, due, coverageText, friction, window, activeDays: times.length,
    experiment: { treatment: lift.treatmentCount, control: lift.controlCount,
      unknown: lift.unavailableControlCount + lift.unavailableTreatmentCount,
      lift: lift.status === 'insufficient_data' ? null : lift.ipwLift } };
}

export function createBehaviorArchive(state, dir) {
  const { db } = state;
  db.exec(`CREATE TABLE IF NOT EXISTS behavior_samples (
    kind TEXT NOT NULL, at INTEGER NOT NULL, day TEXT NOT NULL, payload TEXT NOT NULL,
    PRIMARY KEY(kind,at));
    CREATE INDEX IF NOT EXISTS behavior_day ON behavior_samples(day);
    CREATE TABLE IF NOT EXISTS behavior_reports (period TEXT PRIMARY KEY, stats TEXT NOT NULL, analysis TEXT)`);
  const put = db.prepare('INSERT INTO behavior_samples VALUES(?,?,?,?) ON CONFLICT(kind,at) DO NOTHING');
  const reports = db.prepare('SELECT * FROM behavior_reports ORDER BY substr(period,3) DESC');
  const saveReport = db.prepare(`INSERT INTO behavior_reports(period,stats) VALUES(?,?)
    ON CONFLICT(period) DO UPDATE SET stats=excluded.stats,analysis=NULL WHERE stats<>excluded.stats`);
  const enabled = () => state.getJson('behavior.enabled', true);
  const days = () => state.getJson('behavior.days', {});
  let busy = false;
  let generation = 0;
  let error = '';
  const file = name => {
    const target = path.join(dir, name + '.json');
    return existsSync(target) ? JSON.parse(readFileSync(target, 'utf8')) : null;
  };

  function sample(kind, at, data, day = localDay(at)) {
    if (!enabled()) return;
    checkDay(day);
    if (!['pc','switch','phone'].includes(kind)) throw new Error('未知采样来源');
    if (!Number.isSafeInteger(at)) throw new TypeError('无效采样时间');
    if (kind === 'pc') {
      amount(data.validSec);
      amount(data.restCount);
      if (typeof data.resting !== 'boolean') throw new TypeError('缺少休息状态');
      data = { validSec: data.validSec, restCount: data.restCount, resting: data.resting };
    }
    if (kind === 'switch') {
      if (!['study','entertain'].includes(data.from) || !['study','entertain'].includes(data.to) || data.from === data.to)
        throw new TypeError('无效注意力切换');
      data = { from: data.from, to: data.to };
    }
    put.run(kind, at, day, JSON.stringify(data));
  }
  function phone(data) {
    if (data.archive !== true) return;
    if (!Number.isInteger(data.offset) || Math.abs(data.offset) > 840) throw new Error('时区偏移无效');
    if (data.usage && (!Array.isArray(data.usage.hourly) || data.usage.hourly.length !== 24)) throw new TypeError('需要24个小时桶');
    const { at, offset, device, health, usage } = data;
    const day = new Date(at + offset * 60000).toISOString().slice(0, 10);
    const payload = { device, health };
    if (usage) {
      const { seconds, launches, hourly, unlocks, wakes } = usage;
      payload.usage = { seconds, launches, hourly, unlocks, wakes };
    }
    sample('phone', at, payload, day);
  }
  function recentWindow(today) {
    checkDay(today);
    if (!enabled()) return null;
    const rows = db.prepare("SELECT day,at,payload FROM behavior_samples WHERE kind='pc' AND day>=? AND day<? ORDER BY at")
      .all(shift(today,-14), today);
    return studyWindow(rows.map(r => ({ day:r.day, at:r.at, seconds:JSON.parse(r.payload).validSec })));
  }
  function refresh(now = Date.now()) {
    const today = localDay(now);
    const cutoff = shift(today, -29);
    const earliest = shift(today, -364);
    const byDay = days();
    const since = state.getJson('behavior.since', earliest);
    const eligible = date => {
      checkDay(date);
      return date >= earliest && date >= since && date <= today;
    };
    function merge(date, patch) {
      if (!eligible(date)) return;
      for (const value of Object.values(patch)) amount(value);
      Object.assign(byDay[date] ||= {}, patch);
    }
    for (const date of Object.keys(byDay)) if (!eligible(date)) delete byDay[date];
    if (!enabled()) {
      db.prepare('DELETE FROM behavior_samples WHERE day < ?').run(cutoff);
      state.setJson('behavior.days', byDay);
      return;
    }
    const study = file('study');
    if (study) {
      for (const row of study.history) merge(row.date, { manualMin: row.minutes });
      if (study.date) merge(study.date, { manualMin: study.minutes });
    }
    const valid = file('validtime');
    if (valid?.prevDay) merge(valid.prevDay, { validSec: valid.prevValidSec });
    if (valid) merge(valid.day, { validSec: amount(valid.settledSec) + amount(valid.pendingSec), restCount: valid.restCount });
    const pc = file('state');
    if (pc?.date) merge(pc.date, { pcEntertainmentSec: pc.entertainSec, pcGameSec: pc.gameSec });
    const relay = file('mobile-state');
    const totals = {};
    if (relay) for (const row of Object.values(relay.rows)) {
      if (!eligible(row.date)) continue;
      const t = totals[row.date] ||= { relaySec: 0, relayLaunches: 0, relayLeisureSec: 0 };
      t.relaySec += amount(row.rawSec);
      t.relayLaunches += amount(row.launches);
      if (['entertainment','video','game'].includes(row.category)) t.relayLeisureSec += row.rawSec;
    }
    for (const [date, t] of Object.entries(totals)) merge(date, t);
    const watch = file('watch-state');
    if (watch) for (const snap of watch.snapshots) {
      const hours = snap.metrics?.sleep?.hours;
      if (Number.isFinite(hours) && hours >= 0.1 && hours <= 24) {
        const measured = Date.parse(snap.metricTimes?.sleep || snap.capturedAt);
        merge(localDay(measured), { watchSleepHours: hours });
      }
    }
    state.transaction(() => {
      db.prepare('DELETE FROM behavior_samples WHERE day < ?').run(cutoff);
      for (const row of db.prepare("SELECT day,payload FROM behavior_samples WHERE kind='pc' ORDER BY at").all()) {
        const { validSec, restCount } = JSON.parse(row.payload);
        if (row.day !== valid?.day && row.day !== valid?.prevDay) merge(row.day, { validSec, restCount });
      }
      for (const row of db.prepare("SELECT day, count(*) AS n FROM behavior_samples WHERE kind='switch' GROUP BY day").all())
        merge(row.day, { switches: row.n });
      for (const row of db.prepare("SELECT day,payload FROM behavior_samples WHERE kind='phone' ORDER BY at").all()) {
        const { usage, health, device } = JSON.parse(row.payload);
        if (device?.session === 'focus') merge(row.day, { phoneFocusObserved: 1 });
        if (device?.session === 'break') merge(row.day, { phoneBreakObserved: 1 });
        if (usage) {
          const patch = { phoneSec: usage.seconds, phoneLaunches: usage.launches, phoneChanges: usage.hourly.reduce((a,b) => a + amount(b), 0) };
          if ('unlocks' in usage) patch.unlocks = usage.unlocks;
          if ('wakes' in usage) patch.wakes = usage.wakes;
          merge(row.day, patch);
        }
        if (health) {
          if ('sleepHours' in health) merge(row.day, { phoneSleepHours: health.sleepHours });
          if ('steps' in health) merge(row.day, { steps24h: health.steps });
        }
      }
      state.setJson('behavior.days', byDay);
      const groups = new Map();
      for (const day of Object.keys(byDay).sort()) {
        for (const id of periods(day)) {
          if (!groups.has(id)) groups.set(id, []);
          groups.get(id).push({ day, ...byDay[day] });
        }
      }
      for (const [id, rows] of groups) {
        // 逐日数据开始过期后不能用残缺窗口覆盖完整统计。
        const { start } = bounds(id);
        if (start < earliest && db.prepare('SELECT 1 FROM behavior_reports WHERE period=?').get(id)) continue;
        saveReport.run(id, JSON.stringify(summarize(rows)));
      }
    });
  }

  function pattern(memory, period) {
    return memory.listMemories({ category: 'pattern' }).items.find(m => m.evidenceIds?.includes('behavior:' + period));
  }
  function remember(memory, period, summary) {
    if (typeof summary !== 'string' || !summary.trim() || summary.length > 320) throw new Error('记忆需为 1 至 320 个字符');
    if (!db.prepare('SELECT 1 FROM behavior_reports WHERE period=?').get(period)) throw new Error('未找到该周期');
    const current = pattern(memory, period);
    if (current) return memory.correctMemory(current.id, { summary, reason: '行为档案纠正' });
    return memory.addMemory({ category: 'pattern', provenance: 'user_confirmed', summary, evidenceIds: ['behavior:' + period] });
  }
  function view(memory) {
    return {
      enabled: enabled(), busy, error, days: days(),
      samples: db.prepare('SELECT count(*) AS n FROM behavior_samples').get().n,
      reports: reports.all().map(r => {
        const item = memory && pattern(memory, r.period);
        return { ...r, ...bounds(r.period), previous: previousPeriod(r.period), stats: JSON.parse(r.stats), memory: item && { id: item.id, summary: item.summary } };
      }),
    };
  }

  async function analyze(period, cfg) {
    if (!enabled() || busy) throw new Error('归档已暂停或模型正在分析');
    if (typeof period !== 'string') throw new TypeError('周期必填');
    const row = db.prepare('SELECT * FROM behavior_reports WHERE period=?').get(period);
    if (!row) throw new Error('未找到该周期');
    const source = days();
    const daily = Object.keys(source).sort().filter(d => periods(d).includes(period)).map(day => ({ day, ...source[day] }));
    if (JSON.stringify(summarize(daily)) !== row.stats) throw new Error('部分逐日数据已过期');
    if (!daily.length) throw new Error('该周期逐日数据已过期');
    const { start, end, status } = bounds(period);
    const previous = previousPeriod(period);
    const prior = db.prepare('SELECT stats FROM behavior_reports WHERE period=?').get(previous);
    const ticket = generation;
    busy = true;
    try {
      const report = await analyzePhone(cfg, { period, start, end, status, stats: JSON.parse(row.stats), daily, previous, previousStats: prior ? JSON.parse(prior.stats) : null }, { archive: true });
      if (generation === ticket) {
        db.prepare('UPDATE behavior_reports SET analysis=? WHERE period=? AND stats=?').run(report, period, row.stats);
        error = '';
      }
    } finally { busy = false; }
  }
  function pending(today) {
    const current = periods(today);
    return reports.all().find(r => !r.analysis && !current.includes(r.period) && r.period.slice(2) >= shift(today, -62))?.period;
  }
  function control(action) {
    if (!['pause','resume','clear'].includes(action)) throw new Error('无效归档操作');
    generation++;
    state.transaction(() => {
      state.setJson('behavior.enabled', action === 'resume');
      if (action === 'clear') {
        db.exec('DELETE FROM behavior_samples; DELETE FROM behavior_reports');
        state.deleteKey('behavior.days');
        state.setJson('behavior.since', localDay(Date.now()));
        error = '';
      }
    });
  }
  function snapshot() {
    return { version: 1, enabled: enabled(), since: state.getJson('behavior.since'), days: days(),
      samples: db.prepare('SELECT * FROM behavior_samples').all(), reports: reports.all() };
  }
  function restore(data, writeFiles) {
    if (busy || data.version !== 1 || typeof data.enabled !== 'boolean' || !data.days ||
        typeof data.days !== 'object' || Array.isArray(data.days) ||
        !Array.isArray(data.samples) || !Array.isArray(data.reports)) throw new Error('行为档案不可恢复');
    if (data.since !== null) checkDay(data.since);
    for (const [day, metrics] of Object.entries(data.days)) {
      checkDay(day);
      for (const value of Object.values(metrics)) amount(value);
    }
    state.transaction(() => {
      db.exec('DELETE FROM behavior_samples; DELETE FROM behavior_reports');
      state.setJson('behavior.enabled', true);
      for (const row of data.samples) {
        const payload = JSON.parse(row.payload);
        if (row.kind === 'phone' && payload.usage && (!Array.isArray(payload.usage.hourly) || payload.usage.hourly.length !== 24))
          throw new Error('无效手机采样');
        checkDay(row.day);
        sample(row.kind, row.at, payload, row.day);
      }
      if (db.prepare('SELECT count(*) AS n FROM behavior_samples').get().n !== data.samples.length)
        throw new Error('重复行为采样');
      const insert = db.prepare('INSERT INTO behavior_reports VALUES(?,?,?)');
      for (const row of data.reports) {
        if (!/^(周 \d{4}-\d{2}-\d{2}|月 \d{4}-\d{2})$/.test(row.period)) throw new Error('无效报告周期');
        checkDay(bounds(row.period).start);
        const stats = JSON.parse(row.stats);
        if (!stats || typeof stats !== 'object' || Array.isArray(stats)) throw new Error('无效行为报告');
        for (const value of Object.values(stats)) {
          amount(value.days);
          amount(value.total);
          amount(value.mean);
        }
        insert.run(row.period, row.stats, row.analysis);
      }
      state.setJson('behavior.enabled', data.enabled);
      state.setJson('behavior.days', data.days);
      if (data.since === null) state.deleteKey('behavior.since');
      else state.setJson('behavior.since', data.since);
      writeFiles();
    });
    generation++;
  }
  return { recentWindow, days, snapshot, restore, sample, phone, refresh, view, analyze, pending, control, enabled, remember, busy: () => busy,
    recordError(e) { error = e.message; } };
}

