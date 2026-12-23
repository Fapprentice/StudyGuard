// StudyGuard 4.0 · 成长证据成色评定与默认任务模板（从 growth.mjs 拆出）
import { execFileSync } from 'node:child_process';
import { statSync, readdirSync } from 'node:fs';
import path from 'node:path';

export const FRICTION_TAGS = Object.freeze({
  stuck: '卡住了',
  tired: '累了',
  bored: '没兴趣',
  flow: '忘我投入',
  duty: '例行应付',
});

export const REAL_WORLD_OUTCOMES = Object.freeze({
  self_used: '已自用',
  used_by_others: '有人在用',
  passed_exam: '通过考核',
  received_feedback: '收到反馈',
});

export const ASSISTANCE_LEVELS = Object.freeze({
  unknown: '未标注辅助程度',
  independent: '独立完成',
  ai_hint: 'AI 提示',
  ai_collab: 'AI 协作',
  ai_generated: 'AI 代完成',
});

export const CAPABILITY_LEVELS = Object.freeze({
  L1: '接触过',
  L2: '能理解',
  L3: '能独立完成',
  L4: '能迁移应用',
  L5: '能创造',
});

export const DELAYED_CHECK_DAYS = Object.freeze([1, 7, 30]);

// 仅针对用户主动绑定的本地项目目录，按需读取 git diff --stat 局部产出语义（纯本地、只读、防网络路径）
export function inspectLocalOutputDelta(target) {
  const t = typeof target === 'string' ? target.trim() : '';
  if (!t || /^https?:\/\//i.test(t) || /^(\\\\|\/\/)/.test(t)) {
    return null;
  }
  let dir = '';
  try {
    const st = statSync(t);
    dir = st.isDirectory() ? t : path.dirname(t);
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
  if (!path.isAbsolute(dir)) return null;
  try {
    const raw = execFileSync('git', ['-C', dir, 'diff', '--shortstat'], {
      encoding: 'utf8',
      timeout: 1500,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    if (!raw) return { isGitRepo: true, changedFilesCount: 0, insertions: 0, deletions: 0, summary: '' };
    const filesMatch = raw.match(/(\d+)\s+files?\s+changed/);
    const insMatch = raw.match(/(\d+)\s+insertions?\(\+\)/);
    const delMatch = raw.match(/(\d+)\s+deletions?\(-\)/);
    const changedFilesCount = filesMatch ? Number(filesMatch[1]) : 0;
    const insertions = insMatch ? Number(insMatch[1]) : 0;
    const deletions = delMatch ? Number(delMatch[1]) : 0;
    return {
      isGitRepo: true,
      changedFilesCount,
      insertions,
      deletions,
      summary: changedFilesCount > 0 ? `局部代码变更：${changedFilesCount} 个文件（+${insertions} / -${deletions} 行）` : '',
    };
  } catch (err) {
    if (err && (err.status === 128 || err.code === 'ENOENT' || err.killed)) {
      return { isGitRepo: false, changedFilesCount: 0, insertions: 0, deletions: 0, summary: '' };
    }
    throw err;
  }
}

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

// StudyGuard 4.2 · 四层真实成长评价（投入 → 产出 → 掌握 → 迁移）
export function computeGrowthLayers(receipt) {
  if (!receipt || typeof receipt !== 'object' || Array.isArray(receipt)) {
    throw new TypeError('receipt must be a plain object');
  }
  const input = receipt.input && typeof receipt.input === 'object' ? receipt.input : {};
  const output = receipt.output && typeof receipt.output === 'object' ? receipt.output : {};
  const mastery = receipt.mastery && typeof receipt.mastery === 'object' ? receipt.mastery : {};
  const transfer = receipt.transfer && typeof receipt.transfer === 'object' ? receipt.transfer : {};

  const validSec = Number(input.validSec ?? 0);
  const durationMin = Number(input.durationMin ?? 0);
  if (!Number.isFinite(validSec) || validSec < 0) throw new RangeError('receipt.input.validSec must be a non-negative finite number');
  if (!Number.isFinite(durationMin) || durationMin < 0) throw new RangeError('receipt.input.durationMin must be a non-negative finite number');

  const inputPassed = validSec >= 180 || durationMin >= 10;
  const outputPassed = Boolean(
    output.fileChanged
    || (typeof output.gitCommitHash === 'string' && output.gitCommitHash.trim())
    || output.confirmed
    || isSubstantiveNote(output.note || '', 15),
  );
  const masteryPassed = Boolean(
    mastery.feynmanPassed
    || mastery.nextDayRecallPassed
    || mastery.status === 'verified_check'
    || mastery.status === 'recall_passed',
  );
  const linked = Array.isArray(transfer.linkedArtifactIds) ? transfer.linkedArtifactIds.filter(Boolean) : [];
  const transferPassed = Boolean(transfer.passed || linked.length > 0);

  let tier = 'unverified';
  let score = 5;
  if (transferPassed) {
    tier = 'transfer';
    score = Math.min(100, 88 + (masteryPassed ? 7 : 0) + (outputPassed ? 5 : 0));
  } else if (masteryPassed) {
    tier = 'mastery';
    score = Math.min(86, 72 + (outputPassed ? 10 : 0) + (inputPassed ? 4 : 0));
  } else if (outputPassed) {
    tier = 'output';
    score = Math.min(68, 52 + (inputPassed ? 12 : 0) + (output.fileChanged ? 4 : 0));
  } else if (inputPassed) {
    tier = 'input_only';
    score = Math.min(35, 20 + Math.min(15, Math.floor(validSec / 300) * 3));
  }

  return {
    tier,
    score,
    layers: {
      input: inputPassed,
      output: outputPassed,
      mastery: masteryPassed,
      transfer: transferPassed,
    },
  };
}

// StudyGuard 4.6/4.9.1 · 五级能力证明体系（L1 接触过 → L5 能创造）+ AI 辅助程度区分 + 1/7/30 天延迟验证
export function computeCapabilityProof({
  receipt,
  assistanceLevel = 'unknown',
  projectId = '',
  delayedChecks = [],
} = {}) {
  if (!receipt || typeof receipt !== 'object' || Array.isArray(receipt)) {
    throw new TypeError('receipt must be a plain object');
  }
  if (typeof assistanceLevel !== 'string' || !Object.prototype.hasOwnProperty.call(ASSISTANCE_LEVELS, assistanceLevel)) {
    throw new TypeError(`assistanceLevel must be one of ${Object.keys(ASSISTANCE_LEVELS).join(', ')}`);
  }
  if (!Array.isArray(delayedChecks)) {
    throw new TypeError('delayedChecks must be an array');
  }
  const growth = (receipt.growthScore && receipt.growthScore.layers)
    ? receipt.growthScore
    : computeGrowthLayers(receipt);
  const passedChecks = delayedChecks.filter((c) => {
    if (!c || c.status !== 'passed' || c.passed !== true || !DELAYED_CHECK_DAYS.includes(c.intervalDay)) return false;
    const dueMs = Date.parse(c.dueAt || '');
    const checkedMs = Date.parse(c.checkedAt || '');
    return Number.isFinite(dueMs) && Number.isFinite(checkedMs) && checkedMs >= dueMs;
  });
  const passedIndependentCheck = passedChecks.some((c) => c.assistanceLevel === 'independent');
  const passedCrossWeekCheck = passedChecks.some((c) => c.assistanceLevel === 'independent' && Number(c.intervalDay) >= 7);
  // 未知辅助程度（unknown）与 AI 辅助产物都不能直接认定为独立能力，必须显式标注 independent 或通过独立复测
  const isIndependent = assistanceLevel === 'independent' || passedIndependentCheck;

  let level = 'L1';
  if (isIndependent && growth.layers.transfer && (Boolean(String(projectId || '').trim()) || (receipt.transfer && receipt.transfer.status === 'real_world_validated'))) {
    level = 'L5';
  } else if (isIndependent && (growth.layers.transfer || passedCrossWeekCheck)) {
    level = 'L4';
  } else if (isIndependent && (growth.layers.output || growth.layers.mastery)) {
    level = 'L3';
  } else if (growth.layers.mastery || (growth.layers.output && assistanceLevel !== 'ai_generated')) {
    level = 'L2';
  }

  return {
    level,
    label: CAPABILITY_LEVELS[level],
    assistanceLevel,
    assistanceLabel: ASSISTANCE_LEVELS[assistanceLevel],
    independentVerified: isIndependent && (level === 'L3' || level === 'L4' || level === 'L5'),
    crossSceneVerified: level === 'L4' || level === 'L5',
    needsIndependentRetest: !isIndependent && (assistanceLevel === 'ai_collab' || assistanceLevel === 'ai_generated'),
    passedDelayedDays: passedChecks.map((c) => Number(c.intervalDay)).filter((d) => Number.isFinite(d)),
  };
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
    sessionStarts: [],
    activeSession: null,
    artifacts: [],
    feed: [],
    shop: [
      { id: 'shop_game_pass_30', title: '30 分钟免责游戏券', costCoins: 30, grantMinutes: 30, note: '立刻到账 +30 分钟自由额度，安心开玩零负罪感' },
      { id: 'shop_coffee', title: '一杯精品手冲 / 奶茶', costCoins: 60, note: '无罪恶感犒劳自己' },
      { id: 'shop_book', title: '买一本心仪的书或课程', costCoins: 150, note: '把成长币转成长期复利' },
      { id: 'shop_halfday', title: '周末半天彻底放空', costCoins: 240, note: '关掉提醒，安心充一次大电' },
    ],
    shopLog: [],
  };
}
