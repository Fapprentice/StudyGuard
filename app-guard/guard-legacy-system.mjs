// 旧版系统成长、随机开箱、经验加成卡与规则/人格播报封装
// 从 guard.mjs 抽离以降低中心粘合复杂度，保持外部 Agent 与 CLI 工具兼容。

import { randomInt } from 'node:crypto';
import { statSync } from 'node:fs';
import {
  DEFAULT_SYS, addExp, rollLoot, pushMsg, pruneSeen, evalAchievements,
  summaryOf as sysSummaryOf, levelFromExp, titleOf, TITLES, expNeed,
  boostState, useItem as sysUseItem, settleBoost, BOOST_MINUTES, ITEM_META,
} from './system.mjs';
import { decide as brainDecide, DEFAULT_BRAIN, PERSONAS } from './brain.mjs';

const TAUNTS = [
  { t: '今天的时间在流走', b: '额度是有限的，注意力也是。' },
  { t: '系统在看着', b: '你不需要向任何人解释，除了明天早上的自己。' },
  { t: '偷懒是可以的', b: '但它会以分钟的形式，从明天扣回来。' },
  { t: '提醒一下', b: '学习和中性页面不计额度，娱乐页面按设置计费。别把两者搞混。' },
  { t: '记录清零不等人', b: '今天还没结束时，一切都还来得及。' },
  { t: '一个建议', b: '把最难的那件事放在最前面，剩下的都会变简单。' },
  { t: '叮', b: '这句话没有别的意思，只是让你知道系统还在。' },
  { t: '连击说明', b: '连续留下学习记录会延长连击，断一天就归零。' },
];

export function createLegacySystem(deps) {
  if (!deps || typeof deps !== 'object') {
    throw new TypeError('createLegacySystem requires a dependencies object');
  }
  const requiredFns = [
    'sysLoad', 'sysSave', 'getCfg', 'getSys', 'setSys', 'mergeSys',
    'getCharge', 'getPage', 'writeFileAtomic', 'todayStr',
    'readState', 'writeState', 'readStudy', 'readTasks',
    'exchangeRatioNow', 'penaltyRatioNow', 'quotaAudit', 'log',
  ];
  for (const name of requiredFns) {
    if (typeof deps[name] !== 'function') {
      throw new TypeError(`createLegacySystem requires function dependency: ${name}`);
    }
  }
  if (typeof deps.cfgPath !== 'string' || !deps.cfgPath.trim()) {
    throw new TypeError('createLegacySystem requires a non-empty cfgPath');
  }
  if (!deps.quota2 || typeof deps.quota2.summary !== 'function' || typeof deps.quota2.addEarned !== 'function') {
    throw new TypeError('createLegacySystem requires a valid quota2 dependency');
  }
  if (deps.isAiEnabled !== undefined && typeof deps.isAiEnabled !== 'function') {
    throw new TypeError('createLegacySystem isAiEnabled must be a function');
  }
  const {
    sysLoad,
    sysSave,
    getCfg,
    cfgPath,
    onCfgSaved,
    getSys,
    setSys,
    mergeSys,
    getCharge,
    getPage,
    quota2,
    writeFileAtomic,
    todayStr,
    readState,
    writeState,
    readStudy,
    readTasks,
    exchangeRatioNow,
    penaltyRatioNow,
    quotaAudit,
    isAiEnabled = () => true,
    log,
  } = deps;

  let notifyAt = 0;
  let brainAt = 0;
  let brainBusy = false;
  let lastCandSig = '';
  let lastSpokeAt = 0;
  let brainHourStamp = -1;
  let brainHourCount = 0;

  function sysSettleBoost(s) {
    const done = settleBoost(s);
    if (!done) return null;
    const extra = Math.max(0, done.gained - done.base);
    pushMsg(s, {
      kind: 'boost', tone: extra > 0 ? 'good' : 'info', dedupe: '',
      title: '双倍经验结束',
      body: extra > 0
        ? `这 ${BOOST_MINUTES} 分钟一共拿到 ${done.gained} 点经验，其中 ${extra} 点是加成多给的。`
        : `这 ${BOOST_MINUTES} 分钟没学到东西，加成卡白用了 —— 下次挑个真有时间的时候再点。`,
    });
    log('BOOST-END', '', `本次获得 ${done.gained} 点经验，加成贡献 ${extra} 点`);
    return done;
  }

  function sysGain(s, exp, why = '') {
    sysSettleBoost(s);
    let ask = Math.max(0, Math.round(Number(exp) || 0));
    const b = boostState(s);
    if (b.active && ask > 0) ask = Math.round(ask * b.mult);

    const r = addExp(s, ask, todayStr(), getSys());
    if (b.active && r.gained > 0 && s.boost) {
      s.boost.gained = (Number(s.boost.gained) || 0) + r.gained;
      s.boost.base = (Number(s.boost.base) || 0) + Math.round(r.gained / b.mult);
    }

    if (r.levelUp) {
      const t = titleOf(r.level);
      pushMsg(s, {
        kind: 'level', tone: 'good',
        title: `等级 ${r.from} → ${r.level} · ${t.name}`,
        body: t.nextName
          ? `还差 ${t.nextMin - r.level} 级到「${t.nextName}」。${why}`
          : `${why}已经是最高称号。`,
      });
      log('LEVEL-UP', '', `等级 ${r.from} → ${r.level}（${t.name}）${why ? '｜' + why : ''}`);
    }
    const fresh = [];
    for (const a of evalAchievements(s)) {
      fresh.push(a);
      pushMsg(s, { kind: 'achv', tone: 'good', title: '成就解锁 · ' + a.name, body: a.desc });
    }
    return { ...r, achievements: fresh.map((a) => ({ id: a.id, name: a.name, icon: a.icon, desc: a.desc })) };
  }

  function sysOpenBox(s, st, reason = '', opts = {}) {
    let pending = s.pendingBox && typeof s.pendingBox === 'object' ? s.pendingBox : null;
    if (!pending) {
      const loot = rollLoot(getSys());
      const nextBoxSeq = (s.counters.boxesOpened || 0) + 1;
      const createdDate = todayStr();
      pending = {
        seq: nextBoxSeq,
        eventId: `legacy_box:${createdDate}:${nextBoxSeq}`,
        createdDate,
        loot,
        reason: reason || '完成任务',
        creditedValue: loot.kind === 'minute' ? Number(loot.value) || 0 : 0,
        boxStep: Number(opts.boxStep) || 0,
        consumeItem: opts.consumeItem ? String(opts.consumeItem) : '',
      };
      s.pendingBox = pending;
      sysSave(s);
    }
    const loot = pending.loot;
    const pendingCreatedDate = pending.createdDate
      || ((/(\d{4}-\d{2}-\d{2})/.exec(String(pending.eventId || '')) || [])[1])
      || todayStr();
    let applied = '';
    let creditedValue = loot.value;
    if (loot.kind === 'minute') {
      const alreadyCredited = typeof quota2.hasEventId === 'function' && quota2.hasEventId(pending.eventId);
      if (alreadyCredited) {
        creditedValue = Number(pending.creditedValue || loot.value) || 0;
      } else {
        const got = quota2.addEarned(loot.value, { eventId: pending.eventId, source: 'legacy_box' });
        if (!(got > 0)) {
          throw new Error('开箱额度入账失败，账本未落盘');
        }
        creditedValue = got;
        pending.creditedValue = got;
      }
      const sameDayState = !st.date || st.date === pendingCreatedDate;
      const appliedEvents = Array.isArray(st.appliedBoxEvents) ? st.appliedBoxEvents : [];
      if (sameDayState && !appliedEvents.includes(pending.eventId)) {
        st.taskMin = (st.taskMin || 0) + creditedValue;
        st.appliedBoxEvents = [...appliedEvents, pending.eventId].slice(-20);
        writeState(st);
      }
      applied = `额度 +${creditedValue} 分钟`;
    } else if (loot.kind === 'item') {
      s.items[loot.item] = (s.items[loot.item] || 0) + (loot.n || 1);
      applied = '已放进背包';
    } else {
      applied = '什么都没抽到';
    }
    s.counters.boxesOpened = Math.max(s.counters.boxesOpened || 0, pending.seq);
    const today = todayStr();
    if (pending.boxStep > 0 && pendingCreatedDate === today) {
      if (s.lastBoxDate && s.lastBoxDate !== today) s.lastBoxDone = 0;
      s.lastBoxDate = today;
      s.lastBoxDone = (s.lastBoxDone || 0) + pending.boxStep;
    } else if (pendingCreatedDate !== today || (s.lastBoxDate && s.lastBoxDate !== today)) {
      s.lastBoxDate = today;
      s.lastBoxDone = 0;
    }
    if (pending.consumeItem) {
      s.items[pending.consumeItem] = Math.max(0, Number((s.items || {})[pending.consumeItem] || 0) - 1);
    }
    pushMsg(s, {
      kind: 'box',
      tone: loot.kind === 'none' ? 'info' : 'good',
      dedupe: pending.eventId,
      title: `开箱 · ${loot.name}`,
      body: `触发条件：${pending.reason || reason || '完成任务'}。结果：${applied}。`,
    });
    delete s.pendingBox;
    sysSave(s);
    if (loot.kind === 'minute') {
      quotaAudit('earn_box', creditedValue, `开箱奖励：${loot.name}`, { eventId: pending.eventId });
    }
    log('BOX', '', `${loot.name}｜${applied}`);
    return { ...loot, value: creditedValue, applied, _consumedItem: Boolean(pending.consumeItem) };
  }

  function useSystemItem(key = '') {
    const s = sysLoad();
    const k = String(key || '');
    if (k === 'reroll' && s.pendingBox && s.pendingBox.consumeItem !== 'reroll') {
      sysOpenBox(s, readState(), s.pendingBox.reason || '未完成开箱恢复');
    }
    const r = sysUseItem(s, k, Date.now(), {
      addStudyMin: (min) => {
        const pr = penaltyRatioNow();
        const ex = exchangeRatioNow();
        const ratio = pr.active ? pr.dropTo : ex.ratio;
        const got = Math.max(0, Math.round((Number(min) || 0) * ratio));
        if (got > 0) { quota2.addEarned(got); quotaAudit('earn_item', got, '道具：时间存单', { item: k }); }
        return got;
      },
      addEarned: (min) => {
        const got = Math.max(0, Math.round(Number(min) || 0));
        if (got > 0) { quota2.addEarned(got); quotaAudit('earn_item', got, '道具：额度卡', { item: k }); }
        return got;
      },
      openBox: () => sysOpenBox(s, readState(), '抽奖券', { consumeItem: 'reroll' }),
    });
    if (r.ok) {
      const meta = ITEM_META[k];
      pushMsg(s, {
        kind: 'item', tone: 'good', dedupe: '',
        title: meta ? `${meta.name}已使用` : '道具已使用',
        body: r.msg,
      });
      log('ITEM-USE', k, r.msg);
    }
    sysSave(s);
    return { ...sysSnapshot(), ok: r.ok, msg: r.msg };
  }

  function buildCandidates(ctx) {
    const { h, study, remainMin, totalMin, entMin, gameMin = 0, today, N, tDone, tTotal } = ctx;
    const out = [];
    const add = (o) => out.push(o);
    const charge = getCharge();

    if (h >= Number(N.morningHour ?? 10) && study.minutes === 0) {
      add({
        key: 'not_start',
        fact: `现在 ${h} 点，今天还没有学习记录，本月额度还剩 ${Math.round(remainMin)} 分钟`,
        dedupe: 'morning:' + today,
        fallback: {
          title: '今天还没有任何记录',
          body: `${h} 点了，今天还没有学习记录。本月额度还剩 ${Math.round(remainMin)} 分钟。`,
          tone: 'warn',
        },
      });
    }
    if (h >= Number(N.noonHour ?? 14) && study.minutes === 0) {
      add({
        key: 'half_day_gone',
        fact: `已经 ${h} 点，学习仍是 0 分钟，今天过了一大半`,
        dedupe: 'noon:' + today,
        fallback: {
          title: '半天已经过去了',
          body: `${h} 点，今天还没有学习记录。如果计划今天学习，现在开始也来得及。`,
          tone: 'bad',
        },
      });
    }
    if (h >= Number(N.eveningHour ?? 20) && tTotal > 0 && tDone < tTotal) {
      add({
        key: 'task_miss',
        fact: `任务 ${tDone}/${tTotal}，还有 ${tTotal - tDone} 条没动，现在 ${h} 点，未完成的部分明天会变成扣减`,
        dedupe: 'evening:' + today,
        fallback: {
          title: `任务还差 ${tTotal - tDone} 条`,
          body: `${tDone}/${tTotal} 完成。未完成的部分，明天会以惩罚的形式回来。`,
          tone: 'warn',
        },
      });
    }
    if (h >= Number(N.lateHour ?? 22) && study.minutes === 0) {
      add({
        key: 'day_miss',
        fact: `现在 ${h} 点，今天还没有学习记录，连击 ${study.streak || 0} 天`,
        dedupe: 'late:' + today,
        fallback: {
          title: '今天还没有学习记录',
          body: `今天还来得及留下一段学习记录。当前连击 ${study.streak || 0} 天。`,
          tone: 'info',
        },
      });
    }

    const warnMin = Number(N.entertainWarnMin ?? 25);
    const repMin = Math.max(5, Number(N.entertainRepeatMin ?? 30));
    if (entMin >= warnMin) {
      const bucket = Math.floor(entMin / repMin);
      add({
        key: 'entertain',
        fact: `娱乐页面停留 ${entMin} 分钟，本月额度只剩 ${Math.round(remainMin)} 分钟`,
        dedupe: `ent:${today}:${bucket}`,
        fallback: {
          title: `娱乐页面 ${entMin} 分钟`,
          body: entMin >= warnMin * 2
            ? `已经 ${entMin} 分钟了。本月额度只剩 ${Math.round(remainMin)} 分钟。`
            : `在娱乐类页面停留 ${entMin} 分钟。学习页面不计费，换个标签页就行。`,
          tone: entMin >= warnMin * 2 ? 'bad' : 'warn',
        },
      });
    }

    const gameWarn = Math.max(10, Number(charge.gameWarnMin ?? 30));
    if (gameMin >= gameWarn) {
      const gbucket = Math.floor(gameMin / gameWarn);
      add({
        key: 'game_time',
        fact: `今天前台娱乐应用使用 ${gameMin} 分钟，本月额度剩 ${Math.round(remainMin)} 分钟`,
        dedupe: `game:${today}:${gbucket}`,
        fallback: {
          title: `娱乐应用 ${gameMin} 分钟`,
          body: `本月剩 ${Math.round(remainMin)} 分钟额度。可在时间钱包查看倍率和实际扣费。`,
          tone: gameMin >= gameWarn * 2 ? 'bad' : 'warn',
        },
      });
    }

    const warnPct = Number(N.quotaWarnPct ?? 15);
    if (totalMin > 0 && remainMin > 0 && (remainMin / totalMin) * 100 <= warnPct) {
      add({
        key: 'quota_low',
        fact: `本月额度只剩 ${Math.round(remainMin)} 分钟，共 ${Math.round(totalMin)} 分钟，用完后按当前约束模式处理前台娱乐`,
        dedupe: 'qlow:' + today,
        fallback: {
          title: '本月额度快用完了',
          body: `本月只剩 ${Math.round(remainMin)} 分钟（共 ${Math.round(totalMin)}）。用完后按当前约束模式处理前台娱乐。`,
          tone: 'warn',
        },
      });
    }

    if ((study.streak || 0) >= 3 && h >= 21 && study.minutes === 0) {
      add({
        key: 'streak_risk',
        fact: `连击 ${study.streak} 天，今天还没有学习记录，现在是 ${h} 点`,
        dedupe: 'streak:' + today,
        fallback: {
          title: `连击 ${study.streak} 天还没有更新`,
          body: '如果今天还计划学习，留下有效记录即可延续连击。',
          tone: 'warn',
        },
      });
    }

    return out;
  }

  function buildView(ctx) {
    const { study, remainMin, totalMin, usedMin, entMin, gameMin = 0, tDone, tTotal, s } = ctx;
    const nowD = new Date();
    const hhmm = String(nowD.getHours()).padStart(2, '0') + ':' + String(nowD.getMinutes()).padStart(2, '0');
    const lv = levelFromExp(s.exp || 0);
    const ttl = titleOf(lv.level);
    const ss = study.sessions || [];
    const last = ss[ss.length - 1];
    const tail = (s.inbox || [])[(s.inbox || []).length - 1];

    return {
      clock: hhmm,
      weekday: nowD.getDay(),
      studyMin: study.minutes,
      taskDone: tDone,
      taskTotal: tTotal,
      usedMin: Math.round(usedMin ?? (totalMin - remainMin)),
      totalMin,
      remainMin,
      entertainMin: entMin,
      gameMin,
      level: lv.level,
      title: ttl.name,
      exp: lv.into != null ? lv.into : lv.total,
      need: lv.need,
      streak: study.streak || 0,
      sinceLearnMin: last ? Math.round((Date.now() - new Date(last.at).getTime()) / 60000) : -1,
      sinceSayMin: tail ? Math.round((Date.now() - new Date(tail.at).getTime()) / 60000) : -1,
      recent: (s.inbox || []).slice(-3).map((x) => x.title).reverse(),
    };
  }

  async function notifierTick(force = false, wait = false) {
    const SYS = getSys();
    if (SYS.enabled === false) return [];
    const N = SYS.notify || {};
    if (N.enabled === false) return [];

    const now = Date.now();
    if (!force && now - notifyAt < 20000) return [];
    notifyAt = now;

    const nowD = new Date();
    const h = nowD.getHours();
    const qs = Number(N.quietStart ?? 23);
    const qe = Number(N.quietEnd ?? 7);
    const quiet = qs > qe ? (h >= qs || h < qe) : (h >= qs && h < qe);
    if (quiet && !force) return [];

    const today = todayStr();
    let s = sysLoad();
    sysSettleBoost(s);
    const st = readState();
    const study = readStudy();
    const t = readTasks();
    const quota = quota2.summary();
    const totalMin = quota.totalMin;
    const remainMin = quota.remainMin;
    const sameDay = t.date === today;
    const tDone = sameDay ? t.done : 0;
    const tTotal = sameDay ? t.total : 0;
    const entMin = Math.round((st.entertainSec || 0) / 60);
    const gameMin = Math.round((st.gameSec || 0) / 60);
    const before = s.seq;

    const ctx = { h, study, t, usedMin: quota.usedMin, remainMin, totalMin, entMin, gameMin, today, N, tDone, tTotal, s };
    const all = buildCandidates(ctx);
    const fresh = all.filter((c) => !s.seen[c.dedupe]);
    const B = SYS.brain || DEFAULT_BRAIN;

    let committed = false;
    const deliverCandidate = (_candidate, message) => {
      if (force) return pushMsg(s, message);
      if (committed) return null;
      const latest = sysLoad();
      const next = pushMsg(latest, message);
      if (!next) return null;
      sysSettleBoost(latest);
      pruneSeen(latest);
      if (sysSave(latest) !== true) return null;
      committed = true;
      s = latest;
      return next;
    };

    const emitFallback = (pool) => {
      const list = (pool || fresh).slice(0, 1);
      let last = null;
      for (const c of list) {
        const m = deliverCandidate(c, {
          kind: 'sys',
          tone: c.fallback.tone,
          title: c.fallback.title,
          body: c.fallback.body,
          dedupe: c.dedupe,
        });
        if (m) last = m;
      }
      if (last) lastSpokeAt = Date.now();
      return last;
    };

    if (B.enabled === false || !isAiEnabled()) {
      emitFallback(fresh);
      if (force) { pruneSeen(s); sysSave(s); }
      return s.inbox.filter((x) => Number(x.id) > before);
    }

    const idleMs = (Number(B.idleHours) || 4) * 3600e3;
    const idleDue = lastSpokeAt > 0 && now - lastSpokeAt > idleMs && (study.minutes > 0 || tTotal > 0);
    let pool = fresh;
    if (!pool.length && (force || idleDue)) {
      if (all.length) {
        pool = all.slice(0, 4).map((c) => ({
          ...c,
          dedupe: c.dedupe + ':again',
          fact: c.fact + '（这件事今天已经提过，这次换个角度说，别再重复原话）',
        }));
      } else {
        const pick = TAUNTS[randomInt(0, TAUNTS.length)];
        pool = [{
          key: 'idle',
          fact: `此刻确实没有特别的事。可以把这个意思换个说法：${pick.t} —— ${pick.b}`,
          dedupe: '',
          fallback: { title: pick.t, body: pick.b, tone: 'sys' },
        }];
      }
    }

    if (!pool.length && !force && !idleDue) return [];

    const sig = pool.map((c) => c.key).join(',');
    const candChanged = !!sig && sig !== lastCandSig;
    lastCandSig = sig;

    const gapMs = Math.max(30, Number(B.minGapSec ?? 300)) * 1000;
    const hourKey = Math.floor(now / 3600e3);
    if (hourKey !== brainHourStamp) {
      brainHourStamp = hourKey;
      brainHourCount = 0;
    }
    const quotaOk = brainHourCount < Math.max(1, Number(B.maxPerHour) || 6);
    const canAsk = !brainBusy && quotaOk && (force || candChanged || now - brainAt >= gapMs);
    if (!canAsk) return [];

    const job = (async () => {
      brainBusy = true;
      brainAt = Date.now();
      try {
        const view = buildView(ctx);
        const r = await brainDecide({ view, cands: pool, pageCfg: getPage(), brain: B, force });
        if (!r.ok) {
          log('BRAIN-FALLBACK', '', (r.err || '模型不可用') + '，改用固定文案');
          emitFallback(pool);
          return;
        }
        if (!r.item) {
          log('BRAIN-SILENT', '', `模型选择不说（${r.ms}ms）`);
          return;
        }
        brainHourCount += 1;
        const picked = pool.find((c) => c.key === (r.item.pick || '')) || pool[0];
        const m = deliverCandidate(picked, {
          kind: 'sys',
          tone: r.item.tone || 'info',
          title: r.item.title,
          body: r.item.body,
          dedupe: picked && picked.dedupe ? picked.dedupe : '',
        });
        if (m) {
          lastSpokeAt = Date.now();
          log('BRAIN-SAY', '', `${r.persona || B.persona}｜${r.ms}ms｜${r.model || ''}${r.retried ? '｜重写一次' : ''}`);
        } else {
          log('BRAIN-DUP', '', '同一件事已经说过');
        }
      } catch (e) {
        log('BRAIN-ERR', '', String((e && e.message) || e));
        emitFallback(pool);
      } finally {
        brainBusy = false;
        if (force) { pruneSeen(s); sysSave(s); }
      }
    })();

    const result = job.then(() => s.inbox.filter((x) => Number(x.id) > before));
    if (wait) return await result;
    result.catch((err) => log('BRAIN-ASYNC-ERR', '', (err && err.message) || String(err)));
    return [];
  }

  function sysSnapshot() {
    const SYS = getSys();
    const s = sysLoad();
    sysSettleBoost(s);
    sysSave(s);
    const base = sysSummaryOf(s, SYS);
    const b = SYS.brain || DEFAULT_BRAIN;
    const curve = [];
    const top = Math.max(30, base.level + 3);
    let acc = 0;
    for (let lv = 1; lv <= top; lv++) {
      const need = expNeed(lv);
      curve.push({ level: lv, need, from: acc, title: titleOf(lv).name });
      acc += need;
    }
    return {
      ok: true,
      enabled: SYS.enabled !== false,
      ...base,
      persona: (SYS.brain || DEFAULT_BRAIN).persona,
      personaName: (PERSONAS[(SYS.brain || DEFAULT_BRAIN).persona] || PERSONAS.cold).name,
      brainOn: (SYS.brain || DEFAULT_BRAIN).enabled !== false,
      curve,
      nextLevelNeed: base.need,
      titles: TITLES,
      rules: {
        critChance: Number(SYS.crit?.chance) || 0,
        critMult: Number(SYS.crit?.mult) || 2,
        boxEvery: Number(SYS.boxEvery) || 0,
        perStudyMin: Number(SYS.exp?.perStudyMin) || 0,
        perTaskDone: Number(SYS.exp?.perTaskDone) || 0,
        perDayMet: Number(SYS.exp?.perDayMet) || 0,
        notify: { ...(SYS.notify || {}) },
        brain: {
          enabled: b.enabled, persona: b.persona, provider: b.provider, protocol: b.protocol,
          baseUrl: b.baseUrl, model: b.model, hasKey: Boolean(b.apiKey),
          timeoutMs: b.timeoutMs, maxTokens: b.maxTokens, temperature: b.temperature,
          minGapSec: b.minGapSec, idleHours: b.idleHours, maxPerHour: b.maxPerHour,
        },
      },
    };
  }

  function requireBoolean(value, field) {
    if (typeof value !== 'boolean') throw Object.assign(new TypeError(field + ' 必须是布尔值'), { statusCode: 400 });
    return value;
  }

  function buildSysConfig(body) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      const err = new TypeError('系统配置请求体必须是 JSON 对象');
      err.statusCode = 400;
      throw err;
    }
    const cfg = getCfg();
    const cur = cfg.system || {};
    const next = JSON.parse(JSON.stringify(cur));
    const requireNumberInRange = (v, lo, hi, field) => {
      const n = Number(v);
      if (typeof v === 'boolean' || v === null || v === '' || !Number.isFinite(n) || n < lo || n > hi) {
        const err = new RangeError(`配置项 ${field} 必须是 ${lo}~${hi} 之间的有限数值`);
        err.statusCode = 400;
        throw err;
      }
      return n;
    };
    if (body.enabled !== undefined) next.enabled = requireBoolean(body.enabled, 'enabled');
    if (body.boxEvery !== undefined) next.boxEvery = Math.round(requireNumberInRange(body.boxEvery, 0, 20, 'boxEvery'));
    if (body.crit && body.crit.chance !== undefined) {
      next.crit = { ...(next.crit || {}), chance: requireNumberInRange(body.crit.chance, 0, 1, 'crit.chance') };
    }
    if (body.notify !== undefined) {
      if (!body.notify || typeof body.notify !== 'object' || Array.isArray(body.notify)) {
        throw Object.assign(new TypeError('notify 必须是对象'), { statusCode: 400 });
      }
      const n = { ...(next.notify || {}) };
      for (const k of ['enabled', 'taunt']) {
        if (body.notify[k] !== undefined) n[k] = requireBoolean(body.notify[k], 'notify.' + k);
      }
      for (const k of ['morningHour', 'noonHour', 'eveningHour', 'lateHour', 'quietStart', 'quietEnd']) {
        if (body.notify[k] !== undefined) n[k] = Math.round(requireNumberInRange(body.notify[k], 0, 23, `notify.${k}`));
      }
      for (const k of ['entertainWarnMin', 'entertainRepeatMin', 'quotaWarnPct', 'tauntEveryMin']) {
        if (body.notify[k] !== undefined) n[k] = Math.round(requireNumberInRange(body.notify[k], 1, 600, `notify.${k}`));
      }
      next.notify = n;
    }
    if (body.brain !== undefined) {
      const bb = body.brain;
      if (!bb || typeof bb !== 'object' || Array.isArray(bb)) {
        throw Object.assign(new TypeError('brain 必须是对象'), { statusCode: 400 });
      }
      const saved = cur.brain || {};
      const b = { ...saved };
      if (bb.enabled !== undefined) b.enabled = requireBoolean(bb.enabled, 'brain.enabled');
      if (bb.persona && PERSONAS[bb.persona]) b.persona = bb.persona;
      for (const k of ['provider', 'protocol', 'baseUrl', 'model', 'apiKey']) {
        if (bb[k] === undefined) continue;
        if (typeof bb[k] !== 'string') throw Object.assign(new TypeError('brain.' + k + ' 必须是字符串'), { statusCode: 400 });
        if (k !== 'apiKey') b[k] = bb[k].trim();
      }
      const providerChanged = (b.provider || '') !== (saved.provider || '');
      if (providerChanged && bb.baseUrl === undefined) delete b.baseUrl;
      if (providerChanged && bb.protocol === undefined) delete b.protocol;
      const primaryChanged = providerChanged || (b.baseUrl || '') !== (saved.baseUrl || '') || (b.protocol || '') !== (saved.protocol || '');
      if (primaryChanged) delete b.baseUrls;
      if (bb.baseUrls !== undefined) {
        if (!Array.isArray(bb.baseUrls) || !bb.baseUrls.every(url => typeof url === 'string' && url.trim())) {
          throw Object.assign(new TypeError('brain.baseUrls 必须是非空地址组成的数组'), { statusCode: 400 });
        }
        b.baseUrls = bb.baseUrls.map(url => url.trim());
      }
      const changed = primaryChanged || JSON.stringify(b.baseUrls) !== JSON.stringify(saved.baseUrls);
      if (bb.clearKey !== undefined && requireBoolean(bb.clearKey, 'brain.clearKey')) b.apiKey = '';
      else if (bb.apiKey?.trim()) b.apiKey = bb.apiKey.trim();
      else if (changed) b.apiKey = '';
      for (const [k, lo, hi] of [
        ['timeoutMs', 3000, 60000],
        ['maxTokens', 60, 600],
        ['minGapSec', 30, 3600],
        ['idleHours', 1, 24],
        ['maxPerHour', 1, 30],
      ]) {
        if (bb[k] !== undefined) b[k] = Math.round(requireNumberInRange(bb[k], lo, hi, `brain.${k}`));
      }
      if (bb.temperature !== undefined) b.temperature = requireNumberInRange(bb.temperature, 0, 1.5, 'brain.temperature');
      next.brain = b;
    }
    return next;
  }

  function setSysConfig(body) {
    const next = buildSysConfig(body);
    const cfg = getCfg();
    writeFileAtomic(cfgPath, JSON.stringify({ ...cfg, system: next }, null, 2), 'utf8');
    cfg.system = next;
    if (typeof onCfgSaved === 'function') {
      try { onCfgSaved(statSync(cfgPath).mtimeMs); } catch (err) { log('GUARD-WARN', '', (err && err.message) || String(err)); }
    }
    setSys(mergeSys(cfg.system));
    log('SYS-CFG', '', `成长 ${next.enabled === false ? '关' : '开'}｜开箱每 ${next.boxEvery ?? 3} 条｜播报 ${next.notify?.enabled === false ? '关' : '开'}`);
    return sysSnapshot();
  }

  return {
    buildView,
    useSystemItem,
    sysSettleBoost,
    sysGain,
    sysOpenBox,
    notifierTick,
    sysSnapshot,
    setSysConfig, buildSysConfig,
  };
}
