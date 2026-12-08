// StudyGuard 4.0 · 成长证据成色评定与默认任务模板（从 growth.mjs 拆出）
import { statSync, readdirSync } from 'node:fs';
import path from 'node:path';

// 检测本地文件或目录（最多扫 1 层）的最新修改时间戳，用于无感产物铁证
export function latestMtimeOfTarget(target) {
  const t = String(target || '').trim();
  if (!t || /^https?:\/\//i.test(t)) return 0;
  try {
    const st = statSync(t);
    if (st.isFile()) return Math.round(st.mtimeMs || 0);
    if (st.isDirectory()) {
      let maxMs = Math.round(st.mtimeMs || 0);
      const entries = readdirSync(t, { withFileTypes: true }).slice(0, 120);
      for (const e of entries) {
        if (e.name.startsWith('.') || e.name === 'node_modules') continue;
        try {
          const est = statSync(path.join(t, e.name));
          if (est.mtimeMs > maxMs) maxMs = Math.round(est.mtimeMs);
        } catch (error) {
          if (error.code !== 'ENOENT') throw error;
        }
      }
      return maxMs;
    }
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  return 0;
}

// 反敷衍实质内容检测：拦截空串、纯数字/符号、重复字符（如 "111111111111111" / "哈哈哈哈哈哈哈"）
export function isSubstantiveNote(note, minChars = 15) {
  const clean = String(note || '').replace(/[\s\p{P}\p{S}]+/gu, '');
  if (clean.length < minChars) return false;
  if (/^\d+$/.test(clean)) return false;
  const uniqueChars = new Set([...clean]).size;
  return uniqueChars >= Math.min(6, Math.ceil(minChars / 2));
}

export function masteryMultiplier(feynmanEyeActive) {
  return feynmanEyeActive ? 1.3 : 1.2;
}

export function effectiveBudgetSoftCap(softCapMin) {
  return Math.max(30, Math.round(Number(softCapMin) || 180));
}

// 四级证据成色评定（A 方案分级发奖核心）
export function evaluateEvidence(item, opts = {}) {
  const estMin = Math.max(5, Number(item && item.estMin) || 25);
  const isDaily = item && item.kind === 'daily';
  const sessionValidSec = Math.max(0, Number(opts.sessionValidSec) || 0);
  const fileChanged = !!opts.fileChanged;
  const feynmanPassed = !!opts.feynmanPassed;
  const watchSleepHours = Number(opts.watchSleepHours);
  const isSleepTask = /睡眠|早睡|休整/.test(String((item && item.title) || '')) || (item && item.attrId === 'vitality');
  const sleepProof = isSleepTask && Number.isFinite(watchSleepHours) && watchSleepHours >= 6.5;

  const validBaseSec = isDaily ? 180 : Math.min(300, Math.round(estMin * 60 * 0.4));
  const validTargetSec = opts.vitalShieldActive ? Math.round(validBaseSec * 0.75) : validBaseSec;
  const validProof = sessionValidSec >= validTargetSec;
  const noteSubstantive = isSubstantiveNote(opts.note, isDaily ? 8 : 15);
  const noteDeep = isSubstantiveNote(opts.note, 22);

  const proofs = [];
  if (feynmanPassed) proofs.push('通过系统费曼追问');
  if (validProof) proofs.push(`实测有效活动 ${Math.round(sessionValidSec / 60)} 分钟`);
  if (fileChanged) proofs.push('绑定文件/目录有真实改动');
  if (sleepProof) proofs.push(`手表睡眠 ${watchSleepHours.toFixed(1)} 小时`);
  if (noteSubstantive) proofs.push('提交了实质成果留痕');

  const masteryMult = masteryMultiplier(opts.feynmanEyeActive);
  if (feynmanPassed || ((validProof || fileChanged) && noteDeep)) {
    return {
      trustTier: 'mastery',
      label: `高成色成果（${Math.round(masteryMult * 100)}%）`,
      budgetMult: masteryMult,
      expMult: masteryMult,
      proofs,
    };
  }
  if (validProof || fileChanged || sleepProof || noteSubstantive) {
    return {
      trustTier: 'verified',
      label: '实测/成果已验证（100%）',
      budgetMult: 1,
      expMult: 1,
      proofs,
    };
  }
  // 既无实测证据、又无实质留痕：口头勾选仅作记录，娱乐预算给 0 分钟，杜绝白嫖
  return {
    trustTier: 'self_report',
    label: '口头勾选（0 预算）',
    budgetMult: 0,
    expMult: 0.2,
    proofs: ['仅口头勾选（无实测时长或实质留痕）'],
  };
}

export function defaultQuests(today) {
  return {
    version: 1,
    date: today,
    main: [
      {
        id: 'main_default_1',
        kind: 'main',
        title: '推进今天最重要的一件核心事项',
        template: 'concept', // concept | review | project
        attrId: 'craft',
        estMin: 25,
        rewardMin: 20,
        rewardExp: 40,
        resumeTarget: '',
        lastNote: '点击「开始推进」，结束后留一句进展或下次接续点',
        status: 'active', // active | pending_review | done
        progressCount: 0,
        updatedAt: new Date().toISOString(),
      },
    ],
    daily: [
      {
        id: 'daily_sleep',
        kind: 'daily',
        title: '按约定时间休整 / 保证睡眠',
        attrId: 'vitality',
        estMin: 10,
        rewardMin: 10,
        rewardExp: 25,
        doneDate: '',
        status: 'active',
      },
      {
        id: 'daily_review',
        kind: 'daily',
        title: '整理 1–2 条错题或关键概念复盘',
        attrId: 'output',
        estMin: 15,
        rewardMin: 15,
        rewardExp: 30,
        doneDate: '',
        status: 'active',
      },
    ],
    events: [],
    trials: [],
    trialMatches: [],
    chronicle: [],
    protocols: [
      {
        id: 'proto_default_1',
        ifTrigger: '学累了忍不住想拿起手机刷视频',
        thenAction: '先深呼吸 3 次，看一眼当前主线进度再决定',
        attrId: 'focus',
        hits: 0,
        lastHitDate: '',
      },
      {
        id: 'proto_default_2',
        ifTrigger: '晚上坐到电脑前准备开始',
        thenAction: '不先开娱乐站，直接点「开始推进」投入 15 分钟',
        attrId: 'focus',
        hits: 0,
        lastHitDate: '',
      },
    ],
    activeSession: null,
    artifacts: [],
    feed: [],
    shop: [
      { id: 'shop_coffee', title: '一杯精品手冲 / 奶茶', costCoins: 60, note: '无罪恶感犒劳自己' },
      { id: 'shop_book', title: '买一本心仪的书或课程', costCoins: 150, note: '把成长币转成长期复利' },
      { id: 'shop_halfday', title: '周末半天彻底放空', costCoins: 240, note: '关掉提醒，安心充一次大电' },
    ],
    shopLog: [],
  };
}
