// StudyGuard 3.0 核心成长引擎：宿主档案（profile.json）+ 多维属性 + 三类任务流（quests.json）
//
// 设计原则：
//   1. 底座通用，灵魂可定制：每个宿主拥有自己的成长维度、主线目标、约束强度与系统人格。
//   2. 任务分三类：主线（接续进度+留痕）、日常/体能支线（本地可用）、状态触发事件（联动手表体征）。
//   3. 证据分三档：process（过程记录）/ artifact（成果留档）/ check（知识抽查），支持 pending_review 纠错。
//   4. 全部持久化使用原子写入（tmp + rename），不强依赖外部 AI。

import { readFileSync, writeFileSync, renameSync, mkdirSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import { isAutomaticRecord } from './daily-activity.mjs';
import {
  latestMtimeOfTarget,
  inspectLocalOutputDelta,
  isSubstantiveNote,
  masteryMultiplier,
  effectiveBudgetSoftCap,
  evaluateEvidence,
  computeGrowthLayers,
  computeCapabilityProof,
  FRICTION_TAGS,
  REAL_WORLD_OUTCOMES,
  ASSISTANCE_LEVELS,
  DELAYED_CHECK_DAYS,
  defaultQuests,
} from './growth-evidence.mjs';
export { latestMtimeOfTarget, isSubstantiveNote, evaluateEvidence };
import {
  HOST_TITLES,
  MILESTONES,
  PASSIVE_PERKS,
  evaluatePerks,
  hostTitleOf,
  dreyfusStageOf,
  attrExpNeed,
  computeAttrLevel,
  fsrsRetention,
  fsrsNextState,
  fsrs7Retention,
  SHADOW_PREDICTOR_VERSION,
  evaluateFsrsShadow,
  cosineSimilarity,
  fuseHybridRanking,
  CIRCADIAN_SLOTS,
  tokenizeText,
  extractConcepts,
  computeFlowChannel,
  computeSystemTelemetry,
  buildKnowledgeGraph,
  computeLearningStrategy,
  computeCalibration,
  computeActiveBuffs,
  computeTrajectorySandbox,
  computeEpiphanyBridges,
  computeRelapseRadar,
  computeHiddenQuest,
  computeHostArchetype,
  computeCognitiveFingerprint,
  computeDopamineBaseline,
  parseTimeConstraint,
  computeNextDeadlineMs,
} from './growth-science.mjs';

export {
  HOST_TITLES,
  MILESTONES,
  PASSIVE_PERKS,
  evaluatePerks,
  hostTitleOf,
  dreyfusStageOf,
  attrExpNeed,
  computeAttrLevel,
};

import { PERSONA_PRESETS, SYSTEM_TEMPLATES } from './growth-templates.mjs';
export { PERSONA_PRESETS, SYSTEM_TEMPLATES };

export const DEFAULT_PROFILE = {
  version: 1,
  hostName: '宿主',
  onboarded: false,
  persona: {
    style: 'calm-copilot',
    tone: PERSONA_PRESETS['calm-copilot'].tone,
    customPrompt: '',
  },
  attributes: [
    { id: 'focus', name: '专注力', icon: '◈', exp: 0, level: 1 },
    { id: 'craft', name: '专业技能', icon: '◆', exp: 0, level: 1 },
    { id: 'vitality', name: '精力作息', icon: '☀', exp: 0, level: 1 },
    { id: 'output', name: '思考输出', icon: '✦', exp: 0, level: 1 },
  ],
  rules: {
    constraintLevel: 'balanced', // gentle | balanced | strict
    punishMode: 'none',          // 默认取消随机羞辱惩罚
    crossDeviceOverlap: 'wall-clock',
    autopilot: true,             // 全自动无感托管：满一轮真实有效专注自动结算、自动奇遇、晚间自动史官封存
    budgetSoftCapMin: 180,       // 娱乐预算软上限（分钟）：超出部分自动转为成长币（1分=2币），防通胀
  },
  coins: 0,                      // 系统成长币：用于兑换宿主自定义的现实世界奖励
  sensors: {
    pc: true,
    mobile: true,
    watch: true,
    watchRepo: '',
  },
  genome: {
    generation: 1,
    optimalBlockMin: 25,
    focusSensitivity: 1.0,
    preferredGoldenSlot: '',
    emergingAttrCandidate: null,
    lastEvolvedDate: '',
  },
};

function ymd(d = new Date()) {
  const dt = d instanceof Date ? d : new Date(d);
  return dt.getFullYear() + '-' +
    String(dt.getMonth() + 1).padStart(2, '0') + '-' +
    String(dt.getDate()).padStart(2, '0');
}

function atomicWriteJson(file, data) {
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  renameSync(tmp, file);
}

// Only a unique match may attach passive work to a task. Never persist a
// guessed link or reorder the user's task list to make a recommendation.
export function focusTarget(main, contextUrl, contextLabel) {
  if (!Array.isArray(main) || typeof contextUrl !== 'string' || typeof contextLabel !== 'string') {
    throw new TypeError('invalid focus context');
  }
  const candidates = main.filter(q => !q.doneToday && (!q.status || q.status === 'active'));
  const active = candidates.length > 1 ? candidates.filter(q => q.id !== 'main_default_1') : candidates;
  const exact = active.filter(q => contextUrl && q.resumeTarget === contextUrl);
  if (exact.length) return exact.length === 1 ? { task: exact[0], basis: 'url' } : null;
  const label = contextLabel.trim().toLowerCase();
  const matches = active.filter(q => {
    const title = q.title.trim().toLowerCase();
    return title.length >= 4 && label.includes(title) && !(contextUrl && /^https?:\/\//i.test(q.resumeTarget));
  });
  if (matches.length === 1) return { task: matches[0], basis: 'title' };
  if (active.length === 1 && !(contextUrl && /^https?:\/\//i.test(active[0].resumeTarget))) {
    return { task: active[0], basis: 'only' };
  }
  return null;
}

export function deviceSession(session, nowMs) {
  if (!Number.isFinite(nowMs)) throw new TypeError('invalid session clock');
  if (!session) return null;
  const { questId, title, startedAt, endAt, estMin } = session;
  if (!questId || !title || !(Date.parse(startedAt) <= nowMs && nowMs < Date.parse(endAt))) return null;
  return { running: true, questId, title, startedAt, endAt, estMin };
}

export function deviceTask(q, project, page, nowMs) {
  const activeSession = deviceSession(q.activeSession, nowMs);
  const target = focusTarget(q.main, page?.url ?? '', page?.title ?? '');
  const planned = q.main.find(t => t.id === q.nextTaskId);
  const resume = !activeSession && !planned && (!target || target.basis === 'only') && project?.nextConcreteStep;
  const main = q.main.filter(t => !t.doneToday && (!t.status || t.status === 'active'));
  const task = activeSession || (q.activeSession?.pausedAt && q.activeSession) || planned || target?.task || main.find(t => t.id !== 'main_default_1') || main[0];
  const context = resume || !task ? project : null;
  const title = context?.title || task?.title || '';
  return {
    title, activeSession,
    projectId: context?.projectId || '',
    milestoneTitle: context?.milestoneTitle || '',
    milestoneProgress: context?.milestoneProgress || '',
    lastProgress: context?.lastProgress || '',
    currentBlocker: context?.currentBlocker || '',
    nextConcreteStep: context?.nextConcreteStep || title,
    todayQuests: [...q.main, ...q.daily].slice(0, 6).map(({ id, title, estMin, status, doneToday }) => ({
      id, title, estMin, done: !!doneToday || status === 'done' || status === 'verified',
    })),
  };
}

export function readyForAutoFocus(valid, nowMs) {
  if (!Number.isSafeInteger(nowMs) || !Array.isArray(valid.minutes) || !Number.isFinite(valid.sessionSec)) {
    throw new TypeError('invalid focus samples');
  }
  if (valid.resting || valid.sessionSec < 300) return false;
  const end = Math.floor(nowMs / 60_000);
  const recent = valid.minutes.filter(row => row.m >= end - 6 && row.m < end && row.ok);
  if (recent.some(row => !Number.isInteger(row.validSec) || row.validSec < 0)) {
    throw new TypeError('invalid focus seconds');
  }
  return recent.some(row => row.m === end - 1) &&
    recent.reduce((sum, row) => sum + row.validSec, 0) >= 300;
}

export function createGrowthEngine({
  dataDir,
  nowFn = () => new Date(),
  log = () => {},
  stateDb = null,
  readFocusSec = null,
  partner = null,
}) {
  const profilePath = path.join(dataDir, 'profile.json');
  const questsPath = path.join(dataDir, 'quests.json');

  // Resolve the deadline before every consumer reads the shared autopilot switch.
  // This also covers a restart or sleep that spans the scheduled resume time.
  function loadProfile() {
    const profile = readStoredProfile();
    const rules = profile.rules;
    if (!Object.hasOwn(rules, 'autopilotResumeAt')) return profile;
    if (rules.autopilot !== false || !Number.isSafeInteger(rules.autopilotResumeAt) ||
        rules.autopilotResumeAt <= 0 || rules.autopilotResumeAt > 8640000000000000) {
      throw new TypeError('自动托管暂停状态无效');
    }
    if (nowFn().getTime() < rules.autopilotResumeAt) return profile;
    delete rules.autopilotResumeAt;
    rules.autopilot = true;
    return saveProfile(profile);
  }

  function readStoredProfile() {
    try {
      const raw = JSON.parse(readFileSync(profilePath, 'utf8'));
      const style = (raw.persona && PERSONA_PRESETS[raw.persona.style]) ? raw.persona.style : DEFAULT_PROFILE.persona.style;
      const attrs = Array.isArray(raw.attributes) && raw.attributes.length
        ? raw.attributes.map((a) => ({
            id: String(a.id || 'custom_' + randomUUID().slice(0, 6)),
            name: String(a.name || '未命名维度'),
            icon: String(a.icon || '◆'),
            ...computeAttrLevel(a.exp),
          }))
        : DEFAULT_PROFILE.attributes.map((a) => ({ ...a, ...computeAttrLevel(a.exp) }));

      return {
        version: 1,
        hostName: String(raw.hostName || DEFAULT_PROFILE.hostName),
        onboarded: !!raw.onboarded,
        persona: {
          style,
          tone: String((raw.persona && raw.persona.tone) || PERSONA_PRESETS[style].tone),
          customPrompt: String((raw.persona && raw.persona.customPrompt) || ''),
        },
        attributes: attrs,
        rules: {
          ...DEFAULT_PROFILE.rules,
          ...(raw.rules || {}),
        },
        sensors: {
          ...DEFAULT_PROFILE.sensors,
          ...(raw.sensors || {}),
        },
        genome: {
          ...DEFAULT_PROFILE.genome,
          ...(raw.genome || {}),
        },
        coins: Math.max(0, Math.round(Number(raw.coins) || 0)),
        unlockedMilestones: Array.isArray(raw.unlockedMilestones) ? raw.unlockedMilestones : [],
        lastRealmName: String(raw.lastRealmName || ''),
        updatedAt: raw.updatedAt || nowFn().toISOString(),
      };
    } catch {
      const p = {
        ...DEFAULT_PROFILE,
        attributes: DEFAULT_PROFILE.attributes.map((a) => ({ ...a, ...computeAttrLevel(a.exp) })),
        updatedAt: nowFn().toISOString(),
      };
      try { atomicWriteJson(profilePath, p); } catch (e) { log('PROFILE-INIT', '', e.message); }
      return p;
    }
  }

  function saveProfile(p) {
    p.updatedAt = nowFn().toISOString();
    atomicWriteJson(profilePath, p);
    if (stateDb && typeof stateDb.setJson === 'function') {
      try { stateDb.setJson('profile', p); } catch (err) { log('STATE-DB-PROFILE', '', err.message || String(err)); }
    }
    return p;
  }

  function loadQuests() {
    const today = ymd(nowFn());
    try {
      const raw = JSON.parse(readFileSync(questsPath, 'utf8'));
      const trialMatches = raw.trialMatches === undefined ? [] : raw.trialMatches;
      if (!Array.isArray(trialMatches)) {
        const error = new TypeError('quests.trialMatches must be an array');
        error.code = 'INVALID_TRIAL_MATCHES';
        throw error;
      }
      const pendingMatches = trialMatches.filter((match) => match && match.status === 'pending');
      const resolvedMatches = trialMatches.filter((match) => !match || match.status !== 'pending')
        .slice(0, Math.max(0, 200 - pendingMatches.length));
      const q = {
        version: 1,
        date: String(raw.date || today),
        main: Array.isArray(raw.main) ? raw.main : [],
        daily: Array.isArray(raw.daily) ? raw.daily : [],
        events: Array.isArray(raw.events) ? raw.events : [],
        trials: Array.isArray(raw.trials) ? raw.trials : [],
        trialMatches: [...pendingMatches, ...resolvedMatches],
        chronicle: Array.isArray(raw.chronicle) ? raw.chronicle.slice(0, 100) : [],
        evolutions: Array.isArray(raw.evolutions) ? raw.evolutions.slice(0, 40) : [],
        protocols: Array.isArray(raw.protocols) ? raw.protocols : defaultQuests(today).protocols,
        sessionStarts: raw.sessionStarts === undefined ? [] : raw.sessionStarts,
        activeSession: raw.activeSession && typeof raw.activeSession === 'object' ? raw.activeSession : null,
        settledSessionIds: Array.isArray(raw.settledSessionIds) ? raw.settledSessionIds.slice(-200) : [],
        verifiedFeynmanPasses: Array.isArray(raw.verifiedFeynmanPasses) ? raw.verifiedFeynmanPasses.slice(-50) : [],
        frictionTags: Array.isArray(raw.frictionTags) ? raw.frictionTags.slice(-200) : [],
        recallReviewLogs: Array.isArray(raw.recallReviewLogs) ? raw.recallReviewLogs.slice(-1000) : [],
        lastRecallDate: String(raw.lastRecallDate || ''),
        lastNeuralResetDate: String(raw.lastNeuralResetDate || ''),
        quickRechargeDate: String(raw.quickRechargeDate || today),
        quickRechargeCount: String(raw.quickRechargeDate || '') === today
          ? Math.max(0, Math.floor(Number(raw.quickRechargeCount) || 0))
          : 0,
        autoSettledDate: String(raw.autoSettledDate || today),
        autoSettledValidSec: Math.max(0, Number(raw.autoSettledValidSec) || 0),
        autoSettledSeq: raw.autoSettledSeq === undefined
          ? (String(raw.autoSettledDate || today) === today && Number(raw.autoSettledValidSec) > 0
            ? Math.max(
                1,
                (Array.isArray(raw.artifacts) ? raw.artifacts.filter((a) => a && a.evidenceType === 'ambient_auto' && String(a.ts || '').startsWith(today)).length : 0),
                Math.floor(Number(raw.autoSettledValidSec) / 600),
              )
            : 0)
          : Math.max(0, Math.floor(Number(raw.autoSettledSeq) || 0)),
        lastGitCommitHash: String(raw.lastGitCommitHash || ''),
        artifacts: Array.isArray(raw.artifacts) ? raw.artifacts.slice(0, 500) : [],
        feed: Array.isArray(raw.feed) ? raw.feed.slice(0, 40) : [],
        shop: Array.isArray(raw.shop) ? raw.shop : defaultQuests(today).shop,
        shopLog: Array.isArray(raw.shopLog) ? raw.shopLog.slice(0, 40) : [],
      };
      // Historical Git records carried a synthetic 25-minute duration.
      for (const art of q.artifacts) {
        if (art?.evidenceType !== 'git_commit') continue;
        delete art.estMin;
        delete art.durationMin;
        if (art.receipt?.input) art.receipt.input.durationMin = 0;
      }
      // 旧版本活动会话兼容迁移：为升级前遗留的无 sessionId 活动会话补齐稳定 sessionId 并回写
      let migratedLegacySession = false;
      if (q.activeSession && q.activeSession.questId && !q.activeSession.sessionId) {
        const startedStamp = Date.parse(q.activeSession.startedAt || '') || 0;
        q.activeSession.sessionId = `legacy_${q.activeSession.questId}_${startedStamp}`;
        migratedLegacySession = true;
      }
      // 跨天刷新日常支线状态，但保留主线进度与历史成果
      if (q.date !== today) {
        q.date = today;
        q.autoSettledDate = today;
        q.autoSettledValidSec = 0;
        q.autoSettledSeq = 0;
        for (const d of q.daily) {
          d.status = d.doneDate === today ? 'done' : 'active';
        }
        q.events = q.events.filter((e) => e.date === today);
        atomicWriteJson(questsPath, q);
      } else if (migratedLegacySession) {
        atomicWriteJson(questsPath, q);
      }
      return q;
    } catch (error) {
      // Only a missing file is a new profile. Never replace unreadable or corrupt data.
      if (error.code !== 'ENOENT') throw error;
      const q = defaultQuests(today);
      try { atomicWriteJson(questsPath, q); } catch (e) { log('QUESTS-INIT', '', e.message); }
      return q;
    }
  }

  function saveQuests(q) {
    q.artifacts = (q.artifacts || []).slice(0, 500);
    if (!Array.isArray(q.trialMatches)) throw new TypeError('quests.trialMatches must be an array');
    const pendingMatches = q.trialMatches.filter((match) => match && match.status === 'pending');
    const resolvedMatches = q.trialMatches.filter((match) => !match || match.status !== 'pending')
      .slice(0, Math.max(0, 200 - pendingMatches.length));
    q.trialMatches = [...pendingMatches, ...resolvedMatches];
    q.feed = (q.feed || []).slice(0, 40);
    q.shopLog = (q.shopLog || []).slice(0, 40);
    q.settledSessionIds = Array.isArray(q.settledSessionIds) ? q.settledSessionIds.slice(-200) : [];
    q.verifiedFeynmanPasses = Array.isArray(q.verifiedFeynmanPasses) ? q.verifiedFeynmanPasses.slice(-50) : [];
    q.frictionTags = Array.isArray(q.frictionTags) ? q.frictionTags.slice(-200) : [];
    atomicWriteJson(questsPath, q);
    if (stateDb && typeof stateDb.setJson === 'function') {
      try {
        stateDb.setJson('quests', q);
        if (typeof stateDb.upsertSearchDoc === 'function') {
          for (const a of q.artifacts.slice(0, 20)) {
            if (!a || !a.id || a.status === 'revoked' || a.status === 'dismissed') continue;
            stateDb.upsertSearchDoc(a.id, {
              kind: 'artifact',
              title: a.questTitle || '',
              body: `${a.note || ''} ${a.resumeTarget || ''}`.trim(),
            });
          }
        }
      } catch (err) {
        log('STATE-DB-QUESTS', '', err.message || String(err));
      }
    }
    return q;
  }

  function addCoins(amount) {
    const delta = Math.max(0, Math.round(Number(amount) || 0));
    const p = loadProfile();
    if (!delta) return p.coins || 0;
    p.coins = Math.max(0, (Number(p.coins) || 0) + delta);
    saveProfile(p);
    return p.coins;
  }

  // 防通胀双轨转换：当娱乐预算余量达到软上限时，超出分钟数按 1:2 自动转为成长币
  function computeBudgetOverflow(remainMin, rawRewardMin, softCapMin = 180) {
    const rawMin = Math.max(0, Math.round(Number(rawRewardMin) || 0));
    if (remainMin == null || !Number.isFinite(Number(remainMin)) || rawMin <= 0) {
      return { grantedMin: rawMin, overflowMin: 0, overflowCoins: 0 };
    }
    const cap = effectiveBudgetSoftCap(softCapMin);
    const cur = Math.max(0, Math.round(Number(remainMin)));
    const room = Math.max(0, cap - cur);
    const grantedMin = Math.min(rawMin, room);
    const overflowMin = Math.max(0, rawMin - grantedMin);
    const overflowCoins = overflowMin * 2;
    return { grantedMin, overflowMin, overflowCoins };
  }

  // 温和惯性休眠检测：不扣旧账、不羞辱，仅在连续 >=3 天无真实成果时将高阶共鸣增益置为休眠
  function computeDormancy(quests) {
    const verified = (quests.artifacts || []).filter((a) => a && a.status !== 'dismissed' && a.status !== 'revoked' && a.ts);
    if (!verified.length) return { dormant: false, daysIdle: 0, message: '' };
    let latestMs = 0;
    for (const a of verified) {
      const ms = Date.parse(a.ts);
      if (Number.isFinite(ms) && ms > latestMs) latestMs = ms;
    }
    if (!latestMs) return { dormant: false, daysIdle: 0, message: '' };
    const daysIdle = Math.max(0, Math.floor((nowFn().getTime() - latestMs) / 86400_000));
    if (daysIdle >= 3) {
      return {
        dormant: true,
        daysIdle,
        message: `已连续 ${daysIdle} 天无真实留痕，共鸣增益暂时休眠；只需推进 10 分钟即可立即唤醒`,
      };
    }
    return { dormant: false, daysIdle, message: '' };
  }

  function addShopItem({ title = '', costCoins = 60, note = '', grantMinutes = 0 } = {}) {
    const cleanTitle = String(title || '').trim();
    if (!cleanTitle) return { ok: false, error: '请输入奖励名称' };
    const cost = Math.max(5, Math.min(5000, Math.round(Number(costCoins) || 60)));
    const rawGrant = grantMinutes === undefined || grantMinutes === null || grantMinutes === '' ? 0 : Number(grantMinutes);
    if (!Number.isFinite(rawGrant) || !Number.isInteger(rawGrant) || rawGrant < 0 || rawGrant > 180) {
      throw new RangeError('grantMinutes must be an integer between 0 and 180');
    }
    const q = loadQuests();
    if (!Array.isArray(q.shop)) q.shop = [];
    const item = {
      id: 'shop_' + randomUUID().replace(/-/g, '').slice(0, 8),
      title: cleanTitle.slice(0, 60),
      costCoins: cost,
      ...(rawGrant > 0 ? { grantMinutes: rawGrant } : {}),
      note: String(note || '').trim().slice(0, 80),
      createdAt: nowFn().toISOString(),
    };
    q.shop.unshift(item);
    saveQuests(q);
    return { ok: true, item, shop: q.shop };
  }

  function deleteShopItem(id) {
    const q = loadQuests();
    const before = (q.shop || []).length;
    q.shop = (q.shop || []).filter((x) => x.id !== id);
    if (q.shop.length === before) return { ok: false, error: 'shop item not found' };
    saveQuests(q);
    return { ok: true, shop: q.shop };
  }

  function redeemShopItem(id) {
    const q = loadQuests();
    const p = loadProfile();
    const item = (q.shop || []).find((x) => x.id === id);
    if (!item) return { ok: false, error: '奖励项目不存在' };
    const cost = Math.max(1, Math.round(Number(item.costCoins) || 60));
    const curCoins = Math.max(0, Math.round(Number(p.coins) || 0));
    if (curCoins < cost) {
      return { ok: false, error: `成长币不足（当前 ${curCoins} 币，还差 ${cost - curCoins} 币）`, coins: curCoins };
    }
    p.coins = curCoins - cost;
    saveProfile(p);
    const grantMinutes = Math.max(0, Math.min(180, Math.round(Number(item.grantMinutes) || 0)));
    const entry = {
      id: 'rdm_' + randomUUID().replace(/-/g, '').slice(0, 8),
      itemId: item.id,
      title: item.title,
      costCoins: cost,
      ...(grantMinutes > 0 ? { grantMinutes } : {}),
      note: item.note || '',
      ts: nowFn().toISOString(),
    };
    if (!Array.isArray(q.shopLog)) q.shopLog = [];
    q.shopLog.unshift(entry);
    pushFeed(
      q,
      p,
      `已兑换现实奖励「${item.title}」（-${cost} 成长币${grantMinutes > 0 ? ` · +${grantMinutes} 分自由额度` : ''}，余额 ${p.coins} 币），去安心享受吧！`,
      'reward',
    );
    recordChronicle(q, `兑换现实奖励：${item.title}`, `消耗 ${cost} 成长币${grantMinutes > 0 ? `，立刻到账 +${grantMinutes} 分钟自由额度` : '，真实努力换来的无罪恶感奖赏'}`, 'reward');
    saveQuests(q);
    return { ok: true, item, entry, coins: p.coins, grantMinutes };
  }

  function quickRecharge({ kind = '', artifactId = '', remembered = true, rating = null, title = '', answer = '', gradeFn = null } = {}) {
    if (kind !== 'recall' && kind !== 'feynman') {
      throw new TypeError('quickRecharge kind must be "recall" or "feynman"');
    }
    const DAILY_LIMIT = 3;
    const now = nowFn();
    const today = ymd(now);
    const q0 = loadQuests();
    const usedToday = q0.quickRechargeDate === today ? Math.max(0, Number(q0.quickRechargeCount) || 0) : 0;
    if (usedToday >= DAILY_LIMIT) {
      return {
        ok: false,
        code: 'DAILY_LIMIT_REACHED',
        error: `今日 2 分钟速充次数已用完（每日最多 ${DAILY_LIMIT} 次），继续专注可继续按比例兑换额度`,
        remainingToday: 0,
      };
    }

    if (kind === 'recall') {
      const cleanId = String(artifactId || '').trim();
      if (!cleanId) throw new TypeError('artifactId is required for recall quickRecharge');
      const rec = completeRecall(cleanId, { remembered: remembered !== false, rating, allowMultiple: true });
      if (!rec || !rec.ok) return { ok: false, error: (rec && rec.error) || '复习卡片不存在' };
      if (rec.alreadyDone) {
        return { ok: false, error: '这张卡片今日已复习过多次，换一张或去专注 10 分钟吧', remainingToday: DAILY_LIMIT - usedToday };
      }
      const q = loadQuests();
      const nextCount = (q.quickRechargeDate === today ? Number(q.quickRechargeCount) || 0 : 0) + 1;
      q.quickRechargeDate = today;
      q.quickRechargeCount = nextCount;
      const effRating = rating != null ? Number(rating) : (remembered !== false ? 3 : 1);
      const rewardMin = effRating >= 3 ? 10 : 5;
      const p = loadProfile();
      pushFeed(q, p, `⚡ 2 分钟速充完成（复习卡片）：+${rewardMin} 分钟自由额度已到账`, 'reward');
      saveQuests(q);
      return {
        ok: true,
        kind: 'recall',
        rewardMin,
        rewardExp: Number(rec.rewardExp) || 0,
        remainingToday: Math.max(0, DAILY_LIMIT - nextCount),
        eventId: `quick_recall:${today}:${cleanId}:${nextCount}`,
        recall: rec,
      };
    }

    const cleanAnswer = String(answer || '').trim();
    const cleanTitle = String(title || '').trim() || '今日关键收获';
    if (!isSubstantiveNote(cleanAnswer, 10)) {
      return {
        ok: false,
        error: '请用自己的话写满至少 10 个有效字，就能立刻到账 +12 分钟自由额度',
        remainingToday: DAILY_LIMIT - usedToday,
      };
    }
    if (typeof gradeFn !== 'function') {
      throw new TypeError('gradeFn is required for feynman quickRecharge');
    }
    const grade = gradeFn({ title: cleanTitle, note: cleanTitle, userAnswer: cleanAnswer });
    const score = Number(grade && grade.score) || 0;
    const acceptedFeynman = Boolean(
      grade
      && grade.ok
      && (
        grade.passed
        || (score >= 38 && isSubstantiveNote(cleanAnswer, 16))
        || (score >= 24 && isSubstantiveNote(cleanAnswer, 24))
      ),
    );
    if (!acceptedFeynman) {
      return {
        ok: false,
        error: (grade && (grade.feedback || grade.error)) || '表述还不够具体，再补一句“为什么/怎么用”就能立刻通过',
        remainingToday: DAILY_LIMIT - usedToday,
      };
    }
    const q = loadQuests();
    const p = loadProfile();
    const nextCount = (q.quickRechargeDate === today ? Number(q.quickRechargeCount) || 0 : 0) + 1;
    q.quickRechargeDate = today;
    q.quickRechargeCount = nextCount;
    const rewardExp = 20;
    const rewardCoins = 10;
    const rewardMin = 12;
    addAttributeExp('output', rewardExp, `2分钟费曼速充：${cleanTitle}`, q);
    const coins = addCoins(rewardCoins);
    pushFeed(q, p, `⚡ 2 分钟费曼速充通过「${cleanTitle.slice(0, 24)}」：+${rewardMin} 分钟自由额度 · +${rewardExp} EXP · +${rewardCoins} 币`, 'reward');
    saveQuests(q);
    const ansHash = createHash('sha256').update(`${today}|${cleanTitle}|${cleanAnswer}`).digest('hex').slice(0, 12);
    return {
      ok: true,
      kind: 'feynman',
      rewardMin,
      rewardExp,
      rewardCoins,
      coins,
      remainingToday: Math.max(0, DAILY_LIMIT - nextCount),
      eventId: `quick_feynman:${today}:${ansHash}:${nextCount}`,
      feedback: grade.feedback || '表述清晰，速充额度已到账！',
    };
  }

  // 跨界顿悟结算：宿主写下连接两个未关联概念的实质洞察（>= 12 字），永久焊入知识星图并奖励 +45 EXP / +25 成长币
  function completeEpiphanyBridge({ conceptA = '', conceptB = '', attrA = '', attrB = '', insightNote = '' } = {}) {
    const cA = String(conceptA || '').trim();
    const cB = String(conceptB || '').trim();
    const note = String(insightNote || '').trim();
    if (!cA || !cB) return { ok: false, error: '缺少待连接的跨界概念' };
    if (note.length < 12) return { ok: false, error: '请至少写下 12 字真实跨界洞察，以完成突触连接' };

    const q = loadQuests();
    const p = loadProfile();
    const primaryAttr = attrA || ((p.attributes || [])[0] && p.attributes[0].id) || 'output';
    const rewardExp = 45;
    const rewardCoins = 25;
    const attrResult = addAttributeExp(primaryAttr, rewardExp, `跨界顿悟：${cA} × ${cB}`);
    const totalCoins = addCoins(rewardCoins);

    const artifact = {
      id: 'art_' + randomUUID().replace(/-/g, '').slice(0, 10),
      questId: `epiphany_${Date.now()}`,
      questTitle: `跨界顿悟：${cA} × ${cB}`,
      kind: 'event',
      attrId: primaryAttr,
      evidenceType: 'epiphany',
      trustTier: 'mastery',
      trustLabel: '跨界顿悟突触连接',
      proofs: [`打通结构洞：${cA} ↔ ${cB}`],
      note: `[${cA} × ${cB}] ${note}`,
      estMin: 10,
      durationMin: 10,
      status: 'verified',
      rewardMin: 0,
      rewardExp,
      rewardCoins,
      memoryStability: 4,
      ts: nowFn().toISOString(),
    };
    q.artifacts.unshift(artifact);
    recordChronicle(q, `跨界顿悟：${cA} × ${cB}`, note.slice(0, 120), 'epiphany');
    pushFeed(q, p, `⚡ 跨界顿悟达成！【${cA} × ${cB}】已永久焊入知识星图｜+${rewardExp} EXP · +${rewardCoins} 成长币`, 'levelup');
    saveQuests(q);
    return { ok: true, artifact, rewardExp, rewardCoins, coins: totalCoins, attrResult };
  }

  // 一键接取当前上下文触发的隐藏任务（写入今日 events，每日幂等）
  function acceptHiddenQuest({ vitalState = null, attentionCoherence = null } = {}) {
    const dash = getDashboard({ vitalState, attentionCoherence });
    const hq = dash.hiddenQuest;
    if (!hq || !hq.available) {
      return { ok: false, error: hq && hq.accepted ? '今日隐藏任务已接取' : '当前暂无可触发的隐藏任务' };
    }
    const q = loadQuests();
    const p = loadProfile();
    const today = ymd(nowFn());
    const evt = {
      id: `hq_${today}_${randomUUID().replace(/-/g, '').slice(0, 6)}`,
      kind: 'event',
      isHiddenQuest: true,
      triggerCode: hq.code || 'hidden_quest',
      date: today,
      title: hq.title,
      desc: hq.desc,
      attrId: hq.attrId || 'focus',
      estMin: hq.estMin || 15,
      rewardMin: hq.rewardMin || 15,
      rewardExp: hq.rewardExp || 45,
      status: 'active',
      createdAt: nowFn().toISOString(),
    };
    q.events.unshift(evt);
    pushFeed(q, p, `✦ 已接取隐藏任务「${evt.title}」（完成后享高额成长币与经验）`, 'event');
    saveQuests(q);
    return { ok: true, event: evt };
  }

  function personaPrefix(profile) {
    const preset = PERSONA_PRESETS[(profile.persona && profile.persona.style) || 'calm-copilot'] || PERSONA_PRESETS['calm-copilot'];
    return preset.prefix;
  }

  function pushFeed(quests, profile, text, kind = 'system') {
    quests.feed.unshift({
      id: 'msg_' + randomUUID().replace(/-/g, '').slice(0, 10),
      ts: nowFn().toISOString(),
      kind,
      text: `${personaPrefix(profile)} ${text}`,
    });
    quests.feed = quests.feed.slice(0, 40);
  }

  function getProfile() {
    return loadProfile();
  }

  function updateProfile(patch = {}) {
    const p = loadProfile();
    if (patch.hostName != null) p.hostName = String(patch.hostName).trim() || p.hostName;
    if (patch.onboarded != null) p.onboarded = !!patch.onboarded;
    if (patch.persona && typeof patch.persona === 'object') {
      const style = PERSONA_PRESETS[patch.persona.style] ? patch.persona.style : p.persona.style;
      p.persona = {
        style,
        tone: patch.persona.tone != null ? String(patch.persona.tone) : PERSONA_PRESETS[style].tone,
        customPrompt: patch.persona.customPrompt != null ? String(patch.persona.customPrompt) : p.persona.customPrompt,
      };
    }
    if (Array.isArray(patch.attributes) && patch.attributes.length) {
      p.attributes = patch.attributes.slice(0, 8).map((a) => {
        const existing = p.attributes.find((x) => x.id === a.id);
        const exp = a.exp != null ? Number(a.exp) : (existing ? existing.exp : 0);
        return {
          id: String(a.id || 'attr_' + randomUUID().slice(0, 6)),
          name: String(a.name || (existing && existing.name) || '自定义维度'),
          icon: String(a.icon || (existing && existing.icon) || '◆'),
          ...computeAttrLevel(exp),
        };
      });
    }
    if (Object.hasOwn(patch, 'pauseAutopilotMin')) {
      if (patch.pauseAutopilotMin !== 30 || Object.hasOwn(patch, 'rules')) {
        throw new TypeError('暂停托管须单独指定 30 分钟');
      }
      if (p.rules.autopilot !== true) throw new Error('仅可暂停运行中的自动托管');
      p.rules = { ...p.rules, autopilot: false, autopilotResumeAt: nowFn().getTime() + patch.pauseAutopilotMin * 60000 };
    }
    if (patch.rules && typeof patch.rules === 'object') {
      const changes = patch.rules;
      if (Object.hasOwn(changes, 'autopilot') && typeof changes.autopilot !== 'boolean') {
        throw new TypeError('自动托管开关必须是布尔值');
      }
      if (Object.hasOwn(changes, 'autopilotResumeAt') &&
          (!Object.hasOwn(p.rules, 'autopilotResumeAt') || changes.autopilotResumeAt !== p.rules.autopilotResumeAt)) {
        throw new TypeError('不可直接设置自动托管恢复时间');
      }
      p.rules = { ...p.rules, ...changes };
      // An explicit toggle cancels the timer. Existing full-rule updates echo the deadline.
      if (changes.autopilot === true || (changes.autopilot === false && !Object.hasOwn(changes, 'autopilotResumeAt'))) {
        delete p.rules.autopilotResumeAt;
      }
    }
    if (patch.sensors && typeof patch.sensors === 'object') {
      p.sensors = { ...p.sensors, ...patch.sensors };
    }
    return saveProfile(p);
  }

  function addAttributeExp(attrId, amount, reason = '', questsRef = null) {
    const delta = Math.max(0, Math.round(Number(amount) || 0));
    if (!delta) return { ok: true, gained: 0, leveledUp: false };
    const p = loadProfile();
    const attr = p.attributes.find((a) => a.id === attrId) || p.attributes[0];
    if (!attr) return { ok: false, error: 'no attributes configured' };
    const prevLevel = attr.level;
    const next = computeAttrLevel((attr.exp || 0) + delta);
    Object.assign(attr, next);
    saveProfile(p);
    const leveledUp = attr.level > prevLevel;
    if (leveledUp) {
      const q = questsRef || loadQuests();
      pushFeed(q, p, `「${attr.name}」提升至 Lv.${attr.level}（${reason || '持续推进'}）`, 'levelup');
      recordChronicle(q, `「${attr.name}」突破至 Lv.${attr.level}`, reason || '持续推进积累', 'levelup');
      if (!questsRef) saveQuests(q);
    }
    return { ok: true, attr: { ...attr }, gained: delta, leveledUp, prevLevel };
  }

  // 根据手表宿主精力状态，动态派生/更新今日状态触发事件（幂等，每天同类只触发一次）
  function syncVitalEvents(vitalState) {
    if (!vitalState || !vitalState.code) return [];
    const today = ymd(nowFn());
    const q = loadQuests();
    const p = loadProfile();
    const code = vitalState.code;

    const specs = {
      'low-energy': {
        id: `evt_${today}_low_energy`,
        triggerCode: 'low-energy',
        title: '低耗休整协议：轻量推进 15 分钟并早点休息',
        desc: vitalState.reason || '检测到近期精力偏低，今日主线阻力已下调',
        attrId: 'vitality',
        estMin: 15,
        rewardMin: 15,
        rewardExp: 35,
        expMultiplier: 1,
      },
      'high-stress': {
        id: `evt_${today}_high_stress`,
        triggerCode: 'high-stress',
        title: '减压缓冲事件：脱离屏幕放松 5 分钟',
        desc: vitalState.reason || '检测到当前压力/心率偏高，建议先缓冲再继续',
        attrId: 'vitality',
        estMin: 5,
        rewardMin: 10,
        rewardExp: 25,
        expMultiplier: 1,
      },
      'optimal': {
        id: `evt_${today}_optimal`,
        triggerCode: 'optimal',
        title: '巅峰突破窗口：推进主线获 +25% 属性经验',
        desc: vitalState.reason || '睡眠与压力状态充沛，适合攻坚高价值主线',
        attrId: 'focus',
        estMin: 25,
        rewardMin: 20,
        rewardExp: 45,
        expMultiplier: 1.25,
      },
    };

    const spec = specs[code];
    if (!spec) return q.events;

    const exists = q.events.find((e) => e.id === spec.id);
    if (!exists) {
      q.events.unshift({
        ...spec,
        kind: 'event',
        date: today,
        status: 'active',
        createdAt: nowFn().toISOString(),
      });
      pushFeed(q, p, `触发状态事件「${spec.title}」—— ${spec.desc}`, 'event');
      saveQuests(q);
    }
    return q.events;
  }

  // 零选择智能属性路由引擎：结合属性名直匹配、领域词典与宿主历史 BM25 记忆投票，自动判定任意任务归属属性
  function inferBestAttribute(text = '') {
    const p = loadProfile();
    const attrs = p.attributes || [];
    if (!attrs.length) return 'craft';
    const raw = String(text || '').trim();
    if (!raw) return attrs[0].id;
    const low = raw.toLowerCase();

    // 1. 直接命中自定义属性名（最高优先级）
    for (const a of attrs) {
      const name = String(a.name || '').trim().toLowerCase();
      if (name.length >= 2 && low.includes(name)) return a.id;
    }

    // 2. 宿主历史成果 BM25 语义投票（越用越懂宿主自己的分类习惯）
    const related = retrieveRelatedMemories(raw, { limit: 5 });
    const votes = new Map();
    for (const m of related) {
      if (m.attrId && attrs.some((a) => a.id === m.attrId)) {
        votes.set(m.attrId, (votes.get(m.attrId) || 0) + (Number(m.score) || 1));
      }
    }
    if (votes.size) {
      const best = [...votes.entries()].sort((a, b) => b[1] - a[1])[0];
      if (best && best[1] >= 0.4) return best[0];
    }

    // 3. 通用认知领域启发式匹配
    const rules = [
      { ids: ['vitality'], re: /睡眠|跑步|健身|散步|运动|拉伸|早睡|呼吸|冥想|休息|体能/ },
      { ids: ['output', 'writing'], re: /写作|文章|总结|复盘|笔记|表达|演讲|论文|周报|费曼|口语/ },
      { ids: ['focus'], re: /专注|番茄|冥想|抗分心|契约|阅读|背诵|复习/ },
      { ids: ['craft', 'shipping', 'study'], re: /代码|开发|架构|算法|调试|测试|工程|设计|数学|英语|刷题|项目/ },
    ];
    for (const r of rules) {
      if (r.re.test(raw)) {
        const hit = attrs.find((a) => r.ids.includes(a.id));
        if (hit) return hit.id;
      }
    }
    return attrs[0].id;
  }

  function buildQuestItem(input = {}) {
    const kind = ['main', 'daily', 'event'].includes(input.kind) ? input.kind : 'main';
    const title = String(input.title || '').trim() || '未命名任务';
    const rawAttr = String(input.attrId || '').trim();
    const attrId = (!rawAttr || rawAttr === 'auto') ? inferBestAttribute(title) : rawAttr;
    return {
      id: `${kind}_${randomUUID().replace(/-/g, '').slice(0, 10)}`,
      kind,
      title,
      template: String(input.template || 'concept'),
      attrId,
      estMin: Math.max(5, Math.min(180, Math.round(Number(input.estMin) || 20))),
      rewardMin: Math.max(0, Math.min(120, Math.round(input.rewardMin === 0 ? 0 : (Number(input.rewardMin) || 15)))),
      rewardExp: Math.max(5, Math.min(200, Math.round(Number(input.rewardExp) || 30))),
      resumeTarget: String(input.resumeTarget || ''),
      lastNote: String(input.lastNote || ''),
      nextStep: String(input.nextStep || '').trim().slice(0, 240),
      nextStepUpdatedAt: String(input.nextStep || '').trim() ? nowFn().toISOString() : '',
      status: 'active',
      progressCount: 0,
      date: ymd(nowFn()),
      doneDate: '',
      createdAt: nowFn().toISOString(),
      updatedAt: nowFn().toISOString(),
    };
  }

  function createQuest(input = {}) {
    const q = loadQuests();
    const item = buildQuestItem(input);
    if (typeof input.projectId === 'string' && input.projectId.trim()) {
      item.projectId = input.projectId.trim();
      if (input.milestoneId !== undefined) {
        if (typeof input.milestoneId !== 'string') throw new TypeError('milestoneId must be a string');
        item.milestoneId = input.milestoneId;
      }
    }
    if (item.kind === 'main') q.main.unshift(item);
    else if (item.kind === 'daily') q.daily.push(item);
    else q.events.unshift(item);
    saveQuests(q);
    return item;
  }

  function createReentryQuest() {
    const quests = loadQuests();
    const dormancy = computeDormancy(quests);
    if (!dormancy.dormant) return { ok: false, error: 'reentry_not_needed' };
    const today = ymd(nowFn());
    const existing = quests.main.find((item) => item.reentryDate === today && item.status !== 'archived');
    if (existing) return { ok: true, item: existing, alreadyExists: true };
    const item = buildQuestItem({
      kind: 'main',
      title: '断档复归：10 分钟最小推进',
      attrId: 'auto',
      estMin: 10,
      rewardMin: 0,
      rewardExp: 10,
      lastNote: '不用补赶过去的天数；从现在的一小步重新开始。',
    });
    item.reentryDate = today;
    quests.main.unshift(item);
    saveQuests(quests);
    return { ok: true, item };
  }

  function updateQuest(id, patch = {}) {
    const q = loadQuests();
    const hit = findQuest(q, id);
    if (!hit) return { ok: false, error: 'quest not found' };
    const { item } = hit;
    if (patch.title != null && String(patch.title).trim()) item.title = String(patch.title).trim();
    if (patch.attrId != null && String(patch.attrId).trim()) item.attrId = String(patch.attrId).trim();
    if (patch.estMin != null) item.estMin = Math.max(5, Math.min(180, Math.round(Number(patch.estMin) || item.estMin || 25)));
    if (patch.rewardMin != null) item.rewardMin = Math.max(0, Math.min(120, Math.round(Number(patch.rewardMin) || 0)));
    if (patch.rewardExp != null) item.rewardExp = Math.max(5, Math.min(200, Math.round(Number(patch.rewardExp) || 30)));
    if (patch.resumeTarget != null) item.resumeTarget = String(patch.resumeTarget).trim();
    if (patch.lastNote != null) item.lastNote = String(patch.lastNote).trim();
    if (patch.nextStep != null) {
      item.nextStep = String(patch.nextStep).trim().slice(0, 240);
      item.nextStepUpdatedAt = item.nextStep ? nowFn().toISOString() : '';
    }
    if (patch.status != null && ['active', 'done', 'archived'].includes(patch.status)) item.status = patch.status;
    item.updatedAt = nowFn().toISOString();
    saveQuests(q);
    return { ok: true, item };
  }

  function recordFeynmanPass(questId, { ttlMs = 30 * 60_000 } = {}) {
    const qid = typeof questId === 'string' ? questId.trim() : '';
    if (!qid) return { ok: false, error: 'questId is required' };
    const q = loadQuests();
    const nowMs = nowFn().getTime();
    const active = (q.verifiedFeynmanPasses || []).filter((x) => x && Number(x.expiresAtMs) > nowMs);
    const token = 'feyn_' + randomUUID().replace(/-/g, '').slice(0, 12);
    active.push({
      questId: qid,
      token,
      verifiedAt: nowFn().toISOString(),
      expiresAtMs: nowMs + Math.max(60_000, Number(ttlMs) || 30 * 60_000),
    });
    q.verifiedFeynmanPasses = active.slice(-50);
    saveQuests(q);
    return { ok: true, questId: qid, token };
  }

  function consumeFeynmanPass(questId, token = '') {
    const qid = typeof questId === 'string' ? questId.trim() : '';
    const tok = typeof token === 'string' ? token.trim() : '';
    if (!qid || !tok) return false;
    const q = loadQuests();
    const nowMs = nowFn().getTime();
    const valid = (q.verifiedFeynmanPasses || []).filter((x) => x && Number(x.expiresAtMs) > nowMs);
    let matchIdx = -1;
    for (let i = valid.length - 1; i >= 0; i -= 1) {
      const entry = valid[i];
      if (!entry.usedAt && entry.questId === qid && entry.token === tok) {
        matchIdx = i;
        break;
      }
    }
    if (matchIdx < 0) {
      if (valid.length !== (q.verifiedFeynmanPasses || []).length) {
        q.verifiedFeynmanPasses = valid;
        saveQuests(q);
      }
      return false;
    }
    valid.splice(matchIdx, 1);
    q.verifiedFeynmanPasses = valid;
    saveQuests(q);
    return true;
  }

  function startSession(questId, { validSec = 0, durationMin, source = 'user', directStart = false, decisionCheck, decisionClaimId } = {}) {
    if (source !== 'user' && source !== 'automatic') throw new TypeError('invalid session source');
    // Never repair or replace missing data on the protected execution path.
    const guarded = decisionCheck !== undefined || decisionClaimId !== undefined;
    if (guarded && (typeof decisionCheck !== 'function' || durationMin !== 5 || source !== 'user'
      || typeof decisionClaimId !== 'string' || !/^[a-f0-9]{32}$/.test(decisionClaimId))) {
      return { ok: false, error: 'decision_unavailable' };
    }
    const before = guarded ? readFileSync(questsPath, 'utf8') : null;
    const q = guarded ? JSON.parse(before) : loadQuests();
    if (source === 'automatic' && partner) {
      const agenda = partner.next(q);
      if (agenda?.rest || agenda?.selected?.basis === 'upcoming' || (agenda?.selected && agenda.selected.task.id !== questId)) {
        return {ok:false, error:'automatic_focus_blocked'};
      }
    }
    if (source === 'automatic' && (q.activeSession || loadProfile().rules.autopilot === false ||
        q.sessionStarts.some(row => Date.parse(row.startedAt) > nowFn().getTime() - 3600_000))) {
      return { ok: false, error: 'automatic_focus_blocked' };
    }
    if (q.activeSession && !guarded) return { ok: false, error: 'active_session' };
    const decisionClaimHash = guarded ? createHash('sha256').update(decisionClaimId).digest('hex') : null;
    if (guarded && (q.activeSession || (q.sessionStarts !== undefined && (!Array.isArray(q.sessionStarts)
      || q.sessionStarts.some(row => !Number.isFinite(Date.parse(row?.startedAt))
        || row.decisionClaimHash === decisionClaimHash))) || decisionCheck(q) !== true)) {
      return { ok: false, error: 'decision_unavailable' };
    }
    const hit = findQuest(q, questId);
    if (!hit) return { ok: false, error: 'quest not found' };
    const { item } = hit;
    if (durationMin !== undefined && (!Number.isInteger(durationMin) || durationMin < 1 || durationMin > 180)) {
      return { ok: false, error: 'invalid_duration_min' };
    }
    const now = nowFn();
    const estMin = durationMin === undefined
      ? Math.max(1, Math.min(180, Math.round(Number(item.estMin) || 25)))
      : durationMin;
    const session = {
      sessionId: 'sess_' + randomUUID().replace(/-/g, '').slice(0, 10),
      questId: item.id,
      title: item.title,
      estMin,
      startedAt: now.toISOString(),
      endAt: new Date(now.getTime() + estMin * 60_000).toISOString(),
      startValidSec: Math.max(0, Math.round(Number(validSec) || 0)),
      startResumeTarget: String(item.resumeTarget || '').trim(),
      ...(source === 'automatic' ? { automatic: true } : {}),
      startFileMtimeMs: guarded ? 0 : latestMtimeOfTarget(item.resumeTarget),
      ...(guarded ? { decisionTimerOnly: true } : {}),
    };
    const cutoff = now.getTime() - 14 * 86_400_000;
    if (guarded && q.sessionStarts === undefined) q.sessionStarts = [];
    q.sessionStarts = q.sessionStarts.filter((entry) => Date.parse(entry.startedAt) >= cutoff);
    // Only the private start record carries the digest. It survives a stop or
    // expiry and is committed by the same atomic JSON rename as activeSession.
    q.sessionStarts.push({
      sessionId: session.sessionId, startedAt: session.startedAt, source,
      ...(directStart === true && source === 'user' && !guarded ? {manualTaskId:item.id} : {}),
      ...(guarded ? { decisionClaimHash, decisionTimerOnly: true, estMin } : {}),
    });
    q.activeSession = session;
    if (guarded && readFileSync(questsPath, 'utf8') !== before) {
      return { ok: false, error: 'decision_unavailable' };
    }
    saveQuests(q);
    return { ok: true, session };
  }

  function pauseSession(expectedId) {
    if (typeof expectedId !== 'string' || !expectedId.trim()) {
      return { ok: false, error: 'session_id_required' };
    }
    const q = loadQuests();
    const active = q.activeSession;
    if (!active || active.sessionId !== expectedId.trim()) {
      return { ok: false, error: 'session_mismatch' };
    }
    if (active.pausedAt) {
      return { ok: true, paused: true, session: active };
    }
    active.pausedAt = nowFn().toISOString();
    saveQuests(q);
    return { ok: true, paused: true, session: active };
  }

  function resumeSession(expectedId) {
    if (typeof expectedId !== 'string' || !expectedId.trim()) {
      return { ok: false, error: 'session_id_required' };
    }
    const q = loadQuests();
    const active = q.activeSession;
    if (!active || active.sessionId !== expectedId.trim()) {
      return { ok: false, error: 'session_mismatch' };
    }
    if (!active.pausedAt) {
      return { ok: true, paused: false, session: active };
    }
    const pausedAtMs = Date.parse(active.pausedAt);
    const nowMs = nowFn().getTime();
    const deltaMs = Number.isFinite(pausedAtMs) ? Math.max(0, nowMs - pausedAtMs) : 0;
    const prevEndMs = Date.parse(active.endAt || '');
    if (Number.isFinite(prevEndMs)) {
      active.endAt = new Date(prevEndMs + deltaMs).toISOString();
    }
    active.pausedMs = Math.max(0, Number(active.pausedMs) || 0) + deltaMs;
    active.resumedAt = new Date(nowMs).toISOString();
    delete active.pausedAt;
    saveQuests(q);
    return { ok: true, paused: false, session: active };
  }

  function clearSession(expectedId) {
    const q = loadQuests();
    if (expectedId !== undefined && (!expectedId || q.activeSession?.sessionId !== expectedId)) {
      return { ok: false, error: 'session_mismatch' };
    }
    const timerOnly = q.activeSession?.decisionTimerOnly === true;
    const started = q.sessionStarts.find(entry => entry.sessionId === q.activeSession?.sessionId);
    if (started && !timerOnly) started.stoppedAt = nowFn().toISOString();
    q.activeSession = null;
    saveQuests(q);
    return timerOnly ? { ok: true, decisionTimerOnly: true } : { ok: true };
  }

  function settleSession(opts = {}) {
    const q = loadQuests();
    const sid = typeof opts?.sessionId === 'string' ? opts.sessionId.trim() : '';
    if (!sid) {
      return { ok: false, error: 'session_id_required' };
    }
    const settledIds = Array.isArray(q.settledSessionIds) ? q.settledSessionIds : [];
    if (settledIds.includes(sid)) {
      const existingArt = (q.artifacts || []).find((a) => a && a.sessionId === sid) || null;
      return { ok: true, alreadySettled: true, sessionId: sid, artifact: existingArt, rewardMin: 0, rewardExp: 0 };
    }
    const active = q.activeSession;
    if (!active || !active.questId) {
      return { ok: false, error: 'session_not_found' };
    }
    if (active.sessionId && active.sessionId !== sid) {
      return { ok: false, error: 'session_mismatch' };
    }
    if (opts && opts.questId && String(opts.questId) !== active.questId) {
      return { ok: false, error: 'quest_mismatch' };
    }
    if (active.decisionTimerOnly) return { ok: false, error: 'timer_only' };
    const effectiveSessionId = active.sessionId || sid;
    // 严格隔离客户端伪造证据：实测学习时长、文件变更与奖励倍率一律由服务端观测决定
    const r = completeQuest(active.questId, {
      sessionId: effectiveSessionId,
      evidenceType: opts.evidenceType,
      note: opts.note,
      resumeTarget: opts.resumeTarget,
      nextStep: opts.nextStep,
      currentValidSec: opts.currentValidSec,
      watchSleepHours: opts.watchSleepHours,
      remainMin: opts.remainMin,
      feynmanPassed: opts.feynmanPassed === true,
      feynmanToken: opts.feynmanToken,
    });
    if (!r.ok) return r;
    const q2 = loadQuests();
    if (r.artifact && r.artifact.id) {
      const art = (q2.artifacts || []).find((a) => a && a.id === r.artifact.id);
      if (art) art.sessionId = effectiveSessionId;
      r.artifact.sessionId = effectiveSessionId;
    }
    const nextIds = Array.isArray(q2.settledSessionIds) ? q2.settledSessionIds : [];
    if (!nextIds.includes(effectiveSessionId)) nextIds.push(effectiveSessionId);
    q2.settledSessionIds = nextIds.slice(-200);
    if (q2.activeSession && (!q2.activeSession.sessionId || q2.activeSession.sessionId === effectiveSessionId)) {
      q2.activeSession = null;
    }
    saveQuests(q2);
    return { ...r, sessionId: effectiveSessionId, alreadySettled: false };
  }

  function settleExpiredSession({ nowMs = nowFn().getTime(), currentValidSec, watchSleepHours, remainMin } = {}) {
    const q = loadQuests();
    const active = q.activeSession;
    if (!active || !active.questId || !active.endAt) {
      return { ok: true, settled: false, reason: 'no_active_session' };
    }
    if (active.pausedAt) {
      return { ok: true, settled: false, reason: 'session_paused' };
    }
    const endMs = Date.parse(active.endAt);
    if (!Number.isFinite(endMs) || nowMs < endMs) {
      return {
        ok: true,
        settled: false,
        reason: 'not_expired',
        remainSec: Number.isFinite(endMs) ? Math.max(0, Math.ceil((endMs - nowMs) / 1000)) : 0,
      };
    }
    if (active.decisionTimerOnly) {
      const stopped = clearSession(active.sessionId);
      return { ...stopped, settled: false, reason: 'timer_only' };
    }
    const r = settleSession({
      sessionId: active.sessionId,
      questId: active.questId,
      evidenceType: 'process',
      currentValidSec,
      watchSleepHours,
      remainMin,
    });
    return { ...r, settled: Boolean(r.ok && !r.alreadySettled) };
  }

  let deletedQuest;
  function restoreQuest(token) {
    if (!deletedQuest || token !== deletedQuest.token || nowFn().getTime() >= deletedQuest.expires) {
      return {ok:false,error:'撤销已过期'};
    }
    const {item,bucket,index} = deletedQuest;
    const q = loadQuests();
    if (findQuest(q,item.id)) return {ok:false,error:'任务已经存在'};
    q[bucket].splice(index,0,item);
    saveQuests(q);
    deletedQuest = undefined;
    return {ok:true};
  }

  function reorderMain(ids) {
    const q = loadQuests();
    const items = new Map(q.main.map(m => [m.id,m]));
    if (!Array.isArray(ids) || ids.length !== q.main.length || new Set(ids).size !== ids.length ||
        !ids.every(id => items.has(id))) return {ok:false,error:'任务列表已改变，请刷新后再排序'};
    q.main = ids.map(id => items.get(id));
    saveQuests(q);
    return {ok:true};
  }

  function deleteQuest(id, allowUndo = false) {
    const q = loadQuests();
    let removed;
    for (const bucket of ['main', 'daily', 'events']) {
      const index = q[bucket].findIndex(x => x.id === id);
      if (index !== -1) {
        const [item] = q[bucket].splice(index,1);
        removed = {bucket,index,item};
      }
    }
    if (!removed) return { ok: false, error: 'quest not found' };
    if (q.activeSession && q.activeSession.questId === id) q.activeSession = null;
    saveQuests(q);
    if (allowUndo) {
      deletedQuest = {...removed,token:randomUUID(),expires:nowFn().getTime()+30000};
      return {ok:true,undoToken:deletedQuest.token};
    }
    return { ok: true };
  }

  function findQuest(q, id) {
    for (const bucket of ['main', 'daily', 'events']) {
      const found = q[bucket].find((x) => x.id === id);
      if (found) return { bucket, item: found };
    }
    return null;
  }

  function completeQuest(id, opts = {}) {
    const q = loadQuests();
    const p = loadProfile();
    const hit = findQuest(q, id);
    if (!hit) return { ok: false, error: 'quest not found' };
    const { bucket, item } = hit;
    const today = ymd(nowFn());

    // 日常支线或状态事件当天不可重复领取
    if ((bucket === 'daily' && item.doneDate === today) || (bucket === 'events' && item.status === 'done')) {
      return { ok: true, alreadyDone: true, item, rewardMin: 0, rewardExp: 0 };
    }

    if (opts.feynmanToken !== undefined && opts.feynmanToken !== '') {
      const pass = q.verifiedFeynmanPasses.find(entry => entry.questId === id && entry.token === opts.feynmanToken);
      if (!pass || !(pass.expiresAtMs > nowFn().getTime()) || typeof opts.feynmanToken !== 'string') {
        return { ok: false, error: 'invalid_feynman_token' };
      }
      if (pass.usedAt) {
        if (opts.sessionId) return { ok:false, error:'feynman_token_used' };
        return { ok:true, alreadyDone:true, rewardMin:0, rewardExp:0 };
      }
      // Commit the one-time claim in the same quests write as the artifact.
      pass.usedAt = nowFn().toISOString();
      opts = { ...opts, feynmanPassed: true };
    }
    const evidenceType = ['process', 'artifact', 'check'].includes(opts.evidenceType) ? opts.evidenceType : 'process';
    const note = String(opts.note || '').trim();
    const resumeTarget = opts.resumeTarget != null ? String(opts.resumeTarget).trim() : item.resumeTarget;
    const hasNextStepInput = opts.nextStep !== undefined;
    const nextStep = hasNextStepInput ? String(opts.nextStep || '').trim().slice(0, 240) : undefined;
    const pendingReview = opts.status === 'pending_review';

    // 主线支持持续多轮推进；日常/事件标记当日完成
    if (bucket === 'main') {
      item.progressCount = (Number(item.progressCount) || 0) + 1;
      if (note) item.lastNote = note;
      if (hasNextStepInput) {
        item.nextStep = nextStep;
        item.nextStepUpdatedAt = nextStep ? nowFn().toISOString() : '';
      }
      if (resumeTarget !== undefined) item.resumeTarget = resumeTarget;
      item.status = pendingReview ? 'pending_review' : (opts.markFinished ? 'done' : 'active');
    } else if (bucket === 'daily') {
      item.doneDate = today;
      item.status = pendingReview ? 'pending_review' : 'done';
    } else {
      item.status = pendingReview ? 'pending_review' : 'done';
    }
    item.updatedAt = nowFn().toISOString();

    // 若当天处于 optimal 巅峰窗口，主线 EXP ×1.25
    const hasOptimalBuff = bucket === 'main' && q.events.some((e) => e.triggerCode === 'optimal' && e.date === today);
    const buffMult = hasOptimalBuff ? 1.25 : 1;

    // 计算无感物理铁证（文件变动 & 会话实测有效秒数；限制不超过未结算余量，防止跨流程重复计奖）
    const activeSess = q.activeSession && q.activeSession.questId === item.id ? q.activeSession : null;
    const alreadyAccountedValidSec = q.autoSettledDate === today ? Math.max(0, Number(q.autoSettledValidSec) || 0) : 0;
    let sessionValidSec = Math.max(0, Number(opts.sessionValidSec) || 0);
    if (!sessionValidSec && activeSess && opts.currentValidSec != null) {
      const curSec = Math.max(0, Number(opts.currentValidSec) || 0);
      const rawSessionSec = Math.max(0, curSec - (Number(activeSess.startValidSec) || 0));
      const unaccountedSec = Math.max(0, curSec - alreadyAccountedValidSec);
      sessionValidSec = Math.min(rawSessionSec, unaccountedSec);
    }
    let fileChanged = !!opts.fileChanged;
    const baselineTarget = activeSess ? String(activeSess.startResumeTarget || '').trim() : '';
    if (!fileChanged && activeSess && activeSess.startFileMtimeMs > 0 && baselineTarget) {
      const nowMtime = latestMtimeOfTarget(baselineTarget);
      if (nowMtime > activeSess.startFileMtimeMs) fileChanged = true;
    }

    // 读取当前已觉醒被动技能，让被动词条真实生效
    const curInsights = computeInsights(q, p);
    const perks = evaluatePerks({ profile: p, quests: q, artifacts: q.artifacts || [], insights: curInsights });
    const hasPerk = (pid) => perks.some((x) => x.id === pid && x.active);

    // 状态触发事件（如低耗休整协议）保持直接发放标准奖励；主线与日常走四级证据成色评定
    const ev = bucket === 'events'
      ? { trustTier: 'verified', label: '状态事件达成', budgetMult: 1, expMult: 1, proofs: ['状态协议完成'] }
      : evaluateEvidence(item, {
          ...opts,
          note,
          sessionValidSec,
          fileChanged,
          feynmanEyeActive: hasPerk('feynman-eye'),
          vitalShieldActive: hasPerk('vital-shield') && q.events.some((e) => e.triggerCode === 'low-energy' && e.date === today),
        });

    const perkExpMult = (ev.trustTier !== 'self_report' && hasPerk('flow-resonance')) ? 1.1 : 1;
    const perkBonusMin = (fileChanged && hasPerk('craft-seal')) ? 5 : 0;
    const critEligible = !pendingReview && (ev.trustTier === 'mastery' || (ev.trustTier === 'verified' && hasOptimalBuff));
    const crit = critEligible && (opts.forceCrit === true || (opts.forceCrit !== false && Math.random() < 0.22));
    const critMult = crit ? 1.5 : 1;
    const critBonusCoins = crit ? 15 : 0;

    const rewardExp = pendingReview ? 0 : Math.max(0, Math.round((Number(item.rewardExp) || 30) * ev.expMult * buffMult * perkExpMult * critMult));
    const rawRewardMin = pendingReview ? 0 : Math.max(0, Math.round((Number(item.rewardMin) || 0) * ev.budgetMult) + perkBonusMin);
    const softCapMin = (p.rules && p.rules.budgetSoftCapMin) || 180;
    const overflow = computeBudgetOverflow(opts.remainMin, rawRewardMin, softCapMin);
    const rewardMin = overflow.grantedMin;
    const baseCoins = (!pendingReview && ev.trustTier !== 'self_report') ? Math.max(8, Math.round(rewardExp * 0.4)) : 0;
    const rewardCoins = baseCoins + overflow.overflowCoins + critBonusCoins;

    const activeSessionElapsedMs = (q.activeSession && q.activeSession.questId === item.id && q.activeSession.startedAt)
      ? Math.max(0, ((q.activeSession.pausedAt ? Date.parse(q.activeSession.pausedAt) : nowFn().getTime()) || nowFn().getTime()) - (Date.parse(q.activeSession.startedAt) || nowFn().getTime()) - (Number(q.activeSession.pausedMs) || 0))
      : 0;
    const sessElapsedMin = (q.activeSession && q.activeSession.questId === item.id && q.activeSession.startedAt)
      ? Math.max(1, Math.round(activeSessionElapsedMs / 60_000))
      : 0;
    const autoDurationMin = Math.max(
      0,
      Math.round(Number(opts.durationMin) || sessElapsedMin || (sessionValidSec > 0 ? Math.round(sessionValidSec / 60) : 0))
    );
    const diffDelta = (fileChanged && baselineTarget) ? inspectLocalOutputDelta(baselineTarget) : null;
    const diffSummary = diffDelta && diffDelta.summary ? diffDelta.summary : '';
    const receipt = {
      version: 2,
      recordedAt: nowFn().toISOString(),
      input: {
        validSec: sessionValidSec,
        durationMin: autoDurationMin,
        source: sessionValidSec > 0 ? 'os_valid_time' : (sessElapsedMin > 0 ? 'session_timer' : (Number(opts.durationMin) > 0 ? 'manual_duration' : 'none')),
        summary: sessionValidSec > 0
          ? `实测有效学习 ${Math.max(1, Math.round(sessionValidSec / 60))} 分钟（${sessionValidSec} 秒）`
          : (autoDurationMin > 0 ? `记录会话时长 ${autoDurationMin} 分钟（待 OS 有效时长核验）` : '未记录有效学习时长'),
      },
      output: {
        confirmed: Boolean(note && evidenceType !== 'process'),
        note,
        fileChanged,
        diffDelta,
        diffSummary,
        resumeTarget: item.resumeTarget || '',
        summary: note
          ? `${fileChanged ? '关联文件有改动 · ' : ''}${diffSummary ? `${diffSummary} · ` : ''}用户确认产出：${note.slice(0, 80)}`
          : (diffSummary || (fileChanged ? '仅检测到关联文件时间变化（尚未提交用户确认产出）' : '未提交明确作品产出')),
      },
      mastery: {
        status: pendingReview ? 'pending_review' : (opts.feynmanPassed ? 'verified_check' : 'unverified'),
        feynmanPassed: Boolean(opts.feynmanPassed),
        nextDayRecallPassed: false,
        trialMatch: null,
        summary: pendingReview
          ? '待核对（尚未计入掌握）'
          : (opts.feynmanPassed ? '通过费曼口述抽查（已形成掌握证据）' : '掌握度待验证（需通过独立抽查或新题复测）'),
      },
      transfer: {
        status: 'none',
        linkedArtifactIds: [],
        verifiedAt: '',
        passed: false,
      },
    };
    receipt.growthScore = computeGrowthLayers(receipt);
    const rawAssistance = opts.assistanceLevel === undefined ? 'unknown' : opts.assistanceLevel;
    if (typeof rawAssistance !== 'string' || !Object.prototype.hasOwnProperty.call(ASSISTANCE_LEVELS, rawAssistance)) {
      throw new TypeError(`assistanceLevel must be one of ${Object.keys(ASSISTANCE_LEVELS).join(', ')}`);
    }
    const nowIso = nowFn().toISOString();
    const nowMs = nowFn().getTime();
    const delayedChecks = pendingReview
      ? []
      : DELAYED_CHECK_DAYS.map((day) => ({
          intervalDay: day,
          dueAt: new Date(nowMs + day * 86_400_000).toISOString(),
          status: 'pending',
          passed: null,
          assistanceLevel: null,
          note: '',
          checkedAt: '',
        }));
    const capabilityProof = computeCapabilityProof({
      receipt,
      assistanceLevel: rawAssistance,
      projectId: item.projectId || '',
      delayedChecks: [],
    });
    const artifact = {
      id: 'art_' + randomUUID().replace(/-/g, '').slice(0, 10),
      questId: item.id,
      questTitle: item.title,
      projectId: item.projectId || '',
      milestoneId: item.milestoneId || '',
      sessionId: activeSess ? activeSess.sessionId : '',
      kind: item.kind,
      attrId: item.attrId,
      evidenceType,
      assistanceLevel: rawAssistance,
      trustTier: pendingReview ? 'pending_review' : ev.trustTier,
      trustLabel: pendingReview ? '待核对' : ev.label,
      proofs: ev.proofs,
      receipt,
      capabilityProof,
      delayedChecks,
      note: note || (ev.trustTier === 'self_report' ? '仅口头勾选（未兑换娱乐预算）' : '已完成实测推进'),
      resumeTarget: item.resumeTarget || '',
      estMin: Math.max(0, Math.round(Number(item.estMin) || 0)),
      durationMin: autoDurationMin,
      status: pendingReview ? 'pending_review' : 'verified',
      ...(!pendingReview && ev.trustTier !== 'self_report' ? {
        memoryStability: 2,
        memoryDifficulty: 5,
        recallCount: 0,
        nextRecallAt: new Date(nowMs + 86_400_000).toISOString(),
      } : {}),
      rewardMin,
      rewardExp,
      rewardCoins,
      crit,
      ts: nowIso,
    };
    if (bucket === 'main') item.lastReceipt = receipt;
    q.artifacts.unshift(artifact);

    let attrResult = null;
    let totalCoins = p.coins || 0;
    if (!pendingReview && rewardExp > 0) {
      attrResult = addAttributeExp(item.attrId, rewardExp, item.title, q);
      if (rewardCoins > 0) totalCoins = addCoins(rewardCoins);
      const attrName = (attrResult.attr && attrResult.attr.name) || item.attrId;
      const critTag = crit ? '⚡ 灵感暴击 ×1.5｜' : '';
      const overflowTag = overflow.overflowMin > 0 ? `（${overflow.overflowMin}分溢出已转 +${overflow.overflowCoins}币）` : '';
      const reasonText = ev.trustTier === 'self_report'
        ? `仅口头勾选（娱乐预算 +0 分，建议推进实测或通过费曼追问兑换预算）`
        : `${critTag}${ev.label}｜+${rewardExp} ${attrName} EXP${rewardMin ? `、+${rewardMin} 分预算` : ''}${rewardCoins ? `、+${rewardCoins} 成长币` : ''}${overflowTag}`;
      pushFeed(q, p, `「${item.title}」${reasonText}`, ev.trustTier === 'self_report' ? 'system' : (crit ? 'levelup' : 'reward'));
    } else if (pendingReview) {
      pushFeed(q, p, `「${item.title}」已记为待核对，可随时补充成果或重新回答追问`, 'review');
    }

    // 仅当本次完成实际消耗 OS 有效学习时间并产生有效奖励时，才按本次会话实占秒数扣减，完整保留此前积累的无感余量
    if (!pendingReview && ev.trustTier !== 'self_report' && rewardMin > 0 && sessionValidSec > 0 && opts.currentValidSec != null) {
      const curSec = Math.max(0, Math.floor(Number(opts.currentValidSec) || 0));
      q.autoSettledDate = today;
      q.autoSettledValidSec = Math.min(curSec, alreadyAccountedValidSec + Math.floor(sessionValidSec));
    }
    if (q.activeSession && q.activeSession.questId === item.id) {
      const finishedSessionId = String(q.activeSession.sessionId || '').trim();
      if (!pendingReview && finishedSessionId) {
        const settledIds = Array.isArray(q.settledSessionIds) ? q.settledSessionIds : [];
        if (!settledIds.includes(finishedSessionId)) settledIds.push(finishedSessionId);
        q.settledSessionIds = settledIds.slice(-200);
      }
      q.activeSession = null;
    }
    saveQuests(q);
    let trialMatch = null;
    if (!pendingReview && artifact.trustTier !== 'self_report') {
      const proposal = proposeTrialMatch(item.title, artifact.id, 'quest');
      trialMatch = proposal;
    }
    const latestArtifact = trialMatch?.candidate
      ? loadQuests().artifacts.find((entry) => entry.id === artifact.id) || artifact
      : artifact;
    return {
      ok: true,
      item,
      artifact: latestArtifact,
      receipt: latestArtifact.receipt || receipt,
      trustTier: artifact.trustTier,
      trustLabel: artifact.trustLabel,
      proofs: ev.proofs,
      rewardMin,
      rewardExp,
      rewardCoins,
      overflowMin: overflow.overflowMin,
      overflowCoins: overflow.overflowCoins,
      crit,
      coins: totalCoins,
      attrResult,
      trialMatch,
      pendingReview,
    };
  }

  // 诚实撤销出口（“我其实没做”）：不羞辱、不额外罚钱，精确回滚已发 EXP 并返回需回滚的预算分钟
  function revokeArtifact(artifactId, { reason = '诚实撤回未实际完成的记录' } = {}) {
    const q = loadQuests();
    const p = loadProfile();
    const art = q.artifacts.find((a) => a.id === artifactId);
    if (!art) return { ok: false, error: 'artifact not found' };
    if (art.status === 'revoked') return { ok: true, alreadyRevoked: true, revertMin: 0, revertExp: 0 };

    const revertMin = Math.max(0, Math.round(Number(art.rewardMin) || 0));
    const revertExp = Math.max(0, Math.round(Number(art.rewardExp) || 0));
    const revertCoins = Math.max(0, Math.round(Number(art.rewardCoins) || 0));
    art.status = 'revoked';
    art.revokedAt = nowFn().toISOString();
    art.revokeReason = String(reason || '');

    // 若是日常支线，允许今天重新完成
    const hit = findQuest(q, art.questId);
    if (hit) {
      if (hit.bucket === 'daily') {
        hit.item.doneDate = '';
        hit.item.status = 'active';
      } else if (hit.bucket === 'main') {
        hit.item.progressCount = Math.max(0, (Number(hit.item.progressCount) || 1) - 1);
      }
    }

    // 扣回对应属性 EXP 与成长币
    let profileChanged = false;
    if (revertExp > 0) {
      const attr = p.attributes.find((a) => a.id === art.attrId) || p.attributes[0];
      if (attr) {
        Object.assign(attr, computeAttrLevel(Math.max(0, (Number(attr.exp) || 0) - revertExp)));
        profileChanged = true;
      }
    }
    if (revertCoins > 0) {
      p.coins = Math.max(0, (Number(p.coins) || 0) - revertCoins);
      profileChanged = true;
    }
    if (profileChanged) saveProfile(p);

    pushFeed(q, p, `已撤回「${art.questTitle}」（回滚 -${revertExp} EXP${revertMin ? ` / -${revertMin} 分` : ''}${revertCoins ? ` / -${revertCoins} 币` : ''}）。诚实面对自己，比假装完成更有力量。`, 'system');
    saveQuests(q);
    return { ok: true, artifact: art, revertMin, revertExp, revertCoins };
  }

  // 待核对出口：用户可确认核对或改按过程记录结算，不直接扣奖励
  function resolveReview(artifactId, { accept = true, note = '', remainMin = null } = {}) {
    const q = loadQuests();
    const p = loadProfile();
    const art = q.artifacts.find((a) => a.id === artifactId);
    if (!art || art.status !== 'pending_review') return { ok: false, error: 'pending artifact not found' };
    const hit = findQuest(q, art.questId);
    const item = hit ? hit.item : null;

    if (!accept) {
      art.status = 'dismissed';
      if (note) art.note = String(note);
      if (item && item.status === 'pending_review') item.status = 'active';
      saveQuests(q);
      return { ok: true, artifact: art, rewardMin: 0, rewardExp: 0 };
    }

    const rewardExp = Math.round(Number((item && item.rewardExp) || 30));
    const rawRewardMin = Math.round(Number((item && item.rewardMin) || 15));
    const softCapMin = (p.rules && p.rules.budgetSoftCapMin) || 180;
    const overflow = computeBudgetOverflow(remainMin, rawRewardMin, softCapMin);
    const rewardMin = overflow.grantedMin;
    if (overflow.overflowCoins > 0) addCoins(overflow.overflowCoins);
    art.status = 'verified';
    if (note) art.note = String(note);
    art.rewardExp = rewardExp;
    art.rewardMin = rewardMin;
    if (item && item.status === 'pending_review') {
      item.status = item.kind === 'main' ? 'active' : 'done';
    }
    const attrResult = addAttributeExp(art.attrId, rewardExp, art.questTitle, q);
    pushFeed(q, p, `已核对「${art.questTitle}」｜补发 +${rewardExp} EXP、+${rewardMin} 分钟预算`, 'reward');
    saveQuests(q);
    return { ok: true, artifact: art, rewardMin, rewardExp, overflowMin: overflow.overflowMin, overflowCoins: overflow.overflowCoins, attrResult };
  }

  function awaken({ templateId = 'general', hostName, personaStyle, constraintLevel, mainTitle } = {}) {
    const tpl = SYSTEM_TEMPLATES[templateId] || SYSTEM_TEMPLATES.general;
    const p = loadProfile();
    const style = PERSONA_PRESETS[personaStyle] ? personaStyle : p.persona.style;
    const attrs = tpl.attributes.map((a) => {
      const existing = p.attributes.find((x) => x.id === a.id);
      return { ...a, ...computeAttrLevel(existing ? existing.exp : 0) };
    });
    const nextProfile = saveProfile({
      ...p,
      hostName: String(hostName || p.hostName || '宿主').trim(),
      onboarded: true,
      persona: {
        style,
        tone: PERSONA_PRESETS[style].tone,
        customPrompt: p.persona.customPrompt || '',
      },
      attributes: attrs,
      rules: {
        ...p.rules,
        constraintLevel: ['gentle', 'balanced', 'strict'].includes(constraintLevel) ? constraintLevel : p.rules.constraintLevel,
      },
    });

    const q = loadQuests();
    const today = ymd(nowFn());
    const primaryAttr = attrs[0] ? attrs[0].id : 'craft';
    if (mainTitle && String(mainTitle).trim()) {
      // 若用户填写了自己的核心主线，自动清理未推进过的默认占位主线，避免重复堆积
      q.main = q.main.filter((m) => !(m.id === 'main_default_1' && (Number(m.progressCount) || 0) === 0));
      q.main.unshift({
        id: 'main_' + randomUUID().replace(/-/g, '').slice(0, 10),
        kind: 'main',
        title: String(mainTitle).trim(),
        template: templateId,
        attrId: primaryAttr,
        estMin: 25,
        rewardMin: 20,
        rewardExp: 40,
        resumeTarget: '',
        lastNote: '准备就绪，点「开始推进」即可计时并留痕',
        status: 'active',
        progressCount: 0,
        updatedAt: nowFn().toISOString(),
      });
    } else if (!q.main.length) {
      q.main.push({
        id: 'main_tpl_' + templateId,
        kind: 'main',
        title: tpl.mainTitle,
        template: templateId,
        attrId: primaryAttr,
        estMin: 25,
        rewardMin: 20,
        rewardExp: 40,
        resumeTarget: '',
        lastNote: '准备就绪',
        status: 'active',
        progressCount: 0,
        updatedAt: nowFn().toISOString(),
      });
    }
    q.daily = tpl.daily.map((d) => ({
      ...d,
      kind: 'daily',
      doneDate: '',
      status: 'active',
    }));
    q.date = today;
    pushFeed(q, nextProfile, `个人成长系统已觉醒（剧本：${tpl.name}），随时准备记录宿主进展`, 'system');
    saveQuests(q);
    return { ok: true, profile: nextProfile, quests: q };
  }

  function exportTemplate({ name = '', desc = '' } = {}) {
    const p = loadProfile();
    const q = loadQuests();
    return {
      schema: 'studyguard-system-template-v1',
      name: String(name || `${p.hostName}的专属成长系统`).trim(),
      desc: String(desc || `包含 ${p.attributes.length} 项成长维度与 ${q.daily.length} 条日常支线`).trim(),
      persona: {
        style: p.persona.style,
        tone: p.persona.tone,
      },
      rules: {
        constraintLevel: p.rules.constraintLevel,
        punishMode: p.rules.punishMode,
      },
      attributes: p.attributes.map((a) => ({ id: a.id, name: a.name, icon: a.icon || '◆' })),
      daily: q.daily.map((d) => ({
        title: d.title,
        attrId: d.attrId,
        estMin: d.estMin || 15,
        rewardMin: d.rewardMin || 10,
        rewardExp: d.rewardExp || 25,
      })),
    };
  }

  function importTemplate(tpl = {}) {
    if (!tpl || typeof tpl !== 'object' || !Array.isArray(tpl.attributes) || !tpl.attributes.length) {
      return { ok: false, error: '无效的系统剧本格式（缺少 attributes）' };
    }
    const p = loadProfile();
    const style = tpl.persona && PERSONA_PRESETS[tpl.persona.style] ? tpl.persona.style : p.persona.style;
    const attrs = tpl.attributes.slice(0, 8).map((a) => {
      const id = String(a.id || 'attr_' + randomUUID().slice(0, 6));
      const existing = p.attributes.find((x) => x.id === id);
      return {
        id,
        name: String(a.name || '自定义维度').trim(),
        icon: String(a.icon || '◆'),
        ...computeAttrLevel(existing ? existing.exp : 0),
      };
    });
    const nextProfile = saveProfile({
      ...p,
      onboarded: true,
      persona: {
        style,
        tone: String((tpl.persona && tpl.persona.tone) || PERSONA_PRESETS[style].tone),
        customPrompt: p.persona.customPrompt || '',
      },
      attributes: attrs,
      rules: {
        ...p.rules,
        constraintLevel: (tpl.rules && ['gentle', 'balanced', 'strict'].includes(tpl.rules.constraintLevel))
          ? tpl.rules.constraintLevel
          : p.rules.constraintLevel,
      },
    });
    const q = loadQuests();
    if (Array.isArray(tpl.daily) && tpl.daily.length) {
      q.daily = tpl.daily.slice(0, 8).map((d) => ({
        id: 'daily_' + randomUUID().replace(/-/g, '').slice(0, 8),
        kind: 'daily',
        title: String(d.title || '日常支线').trim(),
        attrId: String(d.attrId || (attrs[0] && attrs[0].id) || 'craft'),
        estMin: Math.max(5, Math.min(180, Math.round(Number(d.estMin) || 15))),
        rewardMin: Math.max(0, Math.min(60, Math.round(Number(d.rewardMin) || 10))),
        rewardExp: Math.max(5, Math.min(100, Math.round(Number(d.rewardExp) || 25))),
        doneDate: '',
        status: 'active',
      }));
    }
    pushFeed(q, nextProfile, `已载入系统剧本「${String(tpl.name || '自定义剧本')}」`, 'system');
    saveQuests(q);
    return { ok: true, profile: nextProfile, quests: q };
  }

  function resetGrowthData({ confirm = false, keepIdentity = true } = {}) {
    if (confirm !== true) {
      throw new TypeError('resetGrowthData requires confirm: true');
    }
    if (typeof keepIdentity !== 'boolean') {
      throw new TypeError('keepIdentity must be a boolean');
    }
    const now = nowFn();
    const today = ymd(now);
    const stamp = now.toISOString().replace(/[:.]/g, '-');
    const backupDir = path.join(dataDir, 'backups', `pre-reset-${stamp}`);
    mkdirSync(backupDir, { recursive: true });
    const prevProfile = loadProfile();
    const prevQuests = loadQuests();
    atomicWriteJson(path.join(backupDir, 'profile.json'), prevProfile);
    atomicWriteJson(path.join(backupDir, 'quests.json'), prevQuests);

    const baseAttrs = (keepIdentity && Array.isArray(prevProfile.attributes) && prevProfile.attributes.length
      ? prevProfile.attributes
      : DEFAULT_PROFILE.attributes
    ).map((a) => ({
      id: a.id,
      name: a.name,
      icon: a.icon || '◆',
      ...computeAttrLevel(0),
    }));

    const freshProfile = {
      ...DEFAULT_PROFILE,
      hostName: keepIdentity ? (prevProfile.hostName || DEFAULT_PROFILE.hostName) : DEFAULT_PROFILE.hostName,
      onboarded: false,
      persona: keepIdentity ? { ...DEFAULT_PROFILE.persona, ...(prevProfile.persona || {}) } : { ...DEFAULT_PROFILE.persona },
      rules: keepIdentity ? { ...DEFAULT_PROFILE.rules, ...(prevProfile.rules || {}) } : { ...DEFAULT_PROFILE.rules },
      sensors: keepIdentity ? { ...DEFAULT_PROFILE.sensors, ...(prevProfile.sensors || {}) } : { ...DEFAULT_PROFILE.sensors },
      attributes: baseAttrs,
      coins: 0,
      unlockedMilestones: [],
      lastRealmName: '',
      genome: { ...DEFAULT_PROFILE.genome },
      updatedAt: now.toISOString(),
    };

    const freshQuests = defaultQuests(today);
    freshQuests.feed = [{
      id: 'feed_' + randomUUID().replace(/-/g, '').slice(0, 8),
      ts: now.toISOString(),
      text: '已重置全部成长数据，从第 1 天重新开始（原数据已自动备份）',
      type: 'system',
    }];

    saveProfile(freshProfile);
    saveQuests(freshQuests);
    return {
      ok: true,
      resetAt: now.toISOString(),
      backupDir,
      profile: freshProfile,
      quests: freshQuests,
    };
  }

  function computeInsights(quests, profile) {
    const now = nowFn();
    const verified = (quests.artifacts || []).filter(a => a.status === 'verified' && !isAutomaticRecord(a));
    const dayCounts = {};
    const attrGains = {};
    for (const a of verified) {
      const day = a.ts ? ymd(new Date(a.ts)) : '';
      if (!day) continue;
      dayCounts[day] = (dayCounts[day] || 0) + 1;
      if (a.attrId) attrGains[a.attrId] = (attrGains[a.attrId] || 0) + (Number(a.rewardExp) || 0);
    }

    // 最近 7 天成果密度（北极星指标）
    const last7Days = [];
    let activeDays7 = 0;
    for (let i = 6; i >= 0; i--) {
      const dt = new Date(now);
      dt.setDate(dt.getDate() - i);
      const key = ymd(dt);
      const count = dayCounts[key] || 0;
      if (count > 0) activeDays7++;
      last7Days.push({
        date: key,
        label: `${dt.getMonth() + 1}/${dt.getDate()}`,
        count,
        met: count > 0,
      });
    }

    // 连续留痕天数（含 Lally 2010 防破罐破摔护盾：每累计 7 个真实活跃日获得 1 枚护签晶盾，最多持有 2 枚，自动吸收单日缺口）
    const totalActiveDays = Object.keys(dayCounts).length;
    const earnedShields = Math.min(2, Math.floor(totalActiveDays / 7));
    let shieldsLeft = earnedShields;
    let shieldsUsed = 0;
    let streak = 0;
    const todayKey = ymd(now);
    const startOffset = dayCounts[todayKey] > 0 ? 0 : 1;
    for (let i = startOffset; i < 60; i++) {
      const dt = new Date(now);
      dt.setDate(dt.getDate() - i);
      if (dayCounts[ymd(dt)] > 0) {
        streak++;
      } else if (shieldsLeft > 0) {
        const prev = new Date(now);
        prev.setDate(prev.getDate() - (i + 1));
        if (dayCounts[ymd(prev)] > 0) {
          shieldsLeft--;
          shieldsUsed++;
          continue;
        }
        break;
      } else {
        break;
      }
    }

    // 最活跃属性
    let topAttr = null;
    for (const a of profile.attributes || []) {
      const gain = attrGains[a.id] || 0;
      if (!topAttr || gain > topAttr.gain) topAttr = { id: a.id, name: a.name, icon: a.icon, gain };
    }

    const prefix = personaPrefix(profile);
    const reviewNote = activeDays7 >= 5
      ? `${prefix} 近 7 天有 ${activeDays7} 天留下真实成果，节奏非常稳健。保持住，别忘了按约定安心休息。`
      : activeDays7 >= 2
        ? `${prefix} 近 7 天推进了 ${activeDays7} 天${topAttr && topAttr.gain > 0 ? `，「${topAttr.name}」成长最明显` : ''}。下一轮只需先推 15 分钟小目标。`
        : `${prefix} 新的周期刚刚开始，先选一件 15 分钟能摸到边的小事，留下第一条真实成果。`;

    return {
      streak,
      activeDays7,
      autoRecords7: quests.artifacts.filter(a => a.status === 'verified' && isAutomaticRecord(a)
        && last7Days.some(d => d.date === ymd(new Date(a.ts)))).length,
      totalArtifacts: verified.length,
      freezeShields: { available: shieldsLeft, used: shieldsUsed, earned: earnedShields },
      last7Days,
      topAttr,
      reviewNote,
    };
  }

  function pickRecallCard(quests) {
    const now = nowFn();
    const today = ymd(now);
    if (quests.lastRecallDate === today) return null;
    const candidates = (quests.artifacts || []).filter((a) => {
      if (!a || a.status !== 'verified') return false;
      if (a.trustTier === 'self_report') return false;
      if (!isSubstantiveNote(a.note, 8)) return false;
      if (a.lastRecalledDate === today) return false;
      return true;
    });
    if (!candidates.length) return null;

    const scored = candidates.map((a) => {
      const refIso = a.lastRecalledAt || a.ts;
      const refMs = Date.parse(refIso || '') || now.getTime();
      const daysElapsed = Math.max(0.05, (now.getTime() - refMs) / 86400_000);
      const stability = Math.max(0.5, Number(a.memoryStability) || 2);
      const retention = fsrsRetention(daysElapsed, stability);
      return { a, daysElapsed, stability, retention };
    });
    // FSRS-4.5 黄金遗忘窗选卡（Target Retrievability R* = 0.80）：优先抽取最接近 80% 必要难度临界点的成果，避免抽到刚学完的 99% 或已彻底遗忘的死卡
    const TARGET_R = 0.80;
    scored.sort((x, y) => {
      const dx = Math.abs(x.retention - TARGET_R) + (x.retention > 0.93 ? 0.25 : 0);
      const dy = Math.abs(y.retention - TARGET_R) + (y.retention > 0.93 ? 0.25 : 0);
      return dx - dy || x.retention - y.retention;
    });
    const best = scored[0];
    return {
      artifactId: best.a.id,
      questTitle: best.a.questTitle,
      attrId: best.a.attrId,
      note: best.a.note,
      date: best.a.ts ? ymd(new Date(best.a.ts)) : today,
      recallCount: Number(best.a.recallCount) || 0,
      retentionPct: Math.round(best.retention * 100),
      stabilityDays: Math.round(best.stability * 10) / 10,
    };
  }

  function completeRecall(artifactId, { remembered = true, rating = null, allowMultiple = false } = {}) {
    const q = loadQuests();
    const p = loadProfile();
    const now = nowFn();
    const today = ymd(now);
    if (!allowMultiple && q.lastRecallDate === today) {
      return { ok: true, alreadyDone: true, rewardExp: 0 };
    }
    const art = (q.artifacts || []).find((a) => a.id === artifactId && a.status === 'verified');
    if (!art) return { ok: false, error: 'artifact not found' };
    if (allowMultiple && art.lastRecalledDate === today && (Number(art.sameDayRecallCount) || 0) >= 3) {
      return { ok: true, alreadyDone: true, rewardExp: 0 };
    }
    const alreadyRewardedToday = art.lastRecalledDate === today;

    // FSRS-6 DSR 必要难度与个性化遗忘曲线状态转移（兼容二元 remembered 与四档 rating 1..4）
    const prevS = Math.max(0.5, Number(art.memoryStability) || 2);
    const prevD = Math.max(1, Math.min(10, Number(art.memoryDifficulty) || 5));
    const refMs = Date.parse(art.lastRecalledAt || art.ts || '') || now.getTime();
    const elapsedDays = Math.max(0, (now.getTime() - refMs) / 86400_000);
    const effectiveRating = rating != null ? Number(rating) : (remembered ? 3 : 1);
    const sameDayCount = elapsedDays < 1 ? (Number(art.sameDayRecallCount) || 0) : 0;
    const fsrs6Prob = Math.max(0.001, Math.min(0.999, Number(fsrsRetention(elapsedDays, prevS).toFixed(6))));
    const memoryType = art.projectId ? 'project_practice' : (art.attrId === 'craft' ? 'coding_skill' : (art.attrId === 'logic' ? 'reasoning' : 'concept'));
    const fsrs7Prob = fsrs7Retention(elapsedDays, prevS, { sameDayCount, memoryType });
    const nextFsrs = fsrsNextState({
      stability: prevS,
      difficulty: prevD,
      elapsedDays,
      rating: effectiveRating,
      sameDay: elapsedDays < 1 && (Number(art.recallCount) || 0) > 0,
    });
    if (!Array.isArray(q.recallReviewLogs)) q.recallReviewLogs = [];
    q.recallReviewLogs.push({
      artifactId: art.id,
      memoryType,
      predictorVersion: SHADOW_PREDICTOR_VERSION,
      elapsedDays: Math.round(elapsedDays * 1000) / 1000,
      sameDayCount,
      stabilityDays: prevS,
      fsrs6Prob,
      shadowProb: fsrs7Prob,
      fsrs7Prob,
      rating: effectiveRating,
      actual: effectiveRating >= 2 ? 1 : 0,
      reviewedAt: now.toISOString(),
    });
    if (q.recallReviewLogs.length > 1000) q.recallReviewLogs = q.recallReviewLogs.slice(-1000);
    art.sameDayRecallCount = art.lastRecalledDate === today ? (Number(art.sameDayRecallCount) || 0) + 1 : 1;
    art.memoryStability = Math.min(180, Math.round(nextFsrs.stability * 10) / 10);
    art.memoryDifficulty = nextFsrs.difficulty;
    art.nextRecallAt = new Date(now.getTime() + nextFsrs.intervalDays * 86400_000).toISOString();
    art.recallCount = (Number(art.recallCount) || 0) + 1;
    art.lastRecalledDate = today;
    art.lastRecalledAt = now.toISOString();
    q.lastRecallDate = today;
    // 4.2 延迟掌握认证：距离产出 >= 18 小时且 FSRS 评分 >= 3（独立回忆通过）回写掌握层
    const createdMs = Date.parse(art.ts || '') || refMs;
    if (effectiveRating >= 3 && (now.getTime() - createdMs) >= 18 * 3600_000) {
      const receipt = ensureArtifactReceipt(art);
      receipt.mastery.nextDayRecallPassed = true;
      receipt.mastery.status = 'recall_passed';
      receipt.mastery.summary = '通过跨日独立回忆复测（已认证长期掌握）';
      receipt.growthScore = computeGrowthLayers(receipt);
      art.capabilityProof = computeCapabilityProof({
        receipt,
        assistanceLevel: art.assistanceLevel || 'unknown',
        projectId: art.projectId || '',
        delayedChecks: Array.isArray(art.delayedChecks) ? art.delayedChecks : [],
      });
    }

    // 主动回忆巩固奖励：记住了 +10 EXP；模糊但重新温习了 +15 EXP；已觉醒「记忆回响」额外 +5 EXP（同卡同日只发一次 EXP 防刷）
    const curInsights = computeInsights(q, p);
    const perks = evaluatePerks({ profile: p, quests: q, artifacts: q.artifacts || [], insights: curInsights });
    const echoBonus = perks.some((x) => x.id === 'streak-echo' && x.active) ? 5 : 0;
    const rewardExp = alreadyRewardedToday ? 0 : ((remembered ? 10 : 15) + echoBonus);
    const attrResult = rewardExp > 0
      ? addAttributeExp(art.attrId, rewardExp, `FSRS 间隔回忆：${art.questTitle}`, q)
      : { attr: { name: art.attrId || '' } };
    const attrName = (attrResult.attr && attrResult.attr.name) || art.attrId;
    pushFeed(
      q,
      p,
      remembered
        ? `FSRS 回忆通过「${art.questTitle}」（稳定度提升至 ${art.memoryStability} 天）${rewardExp > 0 ? `｜+${rewardExp} ${attrName} EXP` : ''}`
        : `重温遗忘临界点「${art.questTitle}」（已再巩固）${rewardExp > 0 ? `｜+${rewardExp} ${attrName} EXP` : ''}`,
      'reward'
    );
    saveQuests(q);
    return { ok: true, artifact: art, rewardExp, stabilityDays: art.memoryStability, attrResult };
  }

  function ensureArtifactReceipt(art) {
    if (art && art.receipt && typeof art.receipt === 'object') {
      if (!art.receipt.mastery || typeof art.receipt.mastery !== 'object') art.receipt.mastery = {};
      if (!art.receipt.transfer || typeof art.receipt.transfer !== 'object') {
        art.receipt.transfer = { status: 'none', linkedArtifactIds: [], passed: false };
      }
      return art.receipt;
    }
    const isPurePassive = isAutomaticRecord(art);
    for (const key of ['validSec', 'durationMin', 'estMin']) {
      if (art[key] !== undefined && (!Number.isFinite(art[key]) || art[key] < 0)) {
        throw new RangeError('invalid legacy artifact ' + key);
      }
    }
    // 只有无感结算的 estMin 是已测满的时间块，普通任务的预计时长不算投入。
    const measuredBlock = art.evidenceType === 'ambient_auto' && art.validSec === undefined && art.estMin !== undefined ? art.estMin : 0;
    const durationMin = art.durationMin === undefined ? measuredBlock : art.durationMin;
    const hasSubstantiveOutput = !isPurePassive && Boolean(
      art && (
        art.trustTier === 'mastery'
        || art.obsidianRelPath
        || art.fileChanged
        || art.gitChanged
        || (typeof art.note === 'string' && art.note.trim().length >= 8)
      )
    );
    const receipt = {
      version: 2,
      input: {
        validSec: art.validSec === undefined ? measuredBlock * 60 : art.validSec,
        durationMin,
      },
      output: {
        note: isPurePassive ? '' : String((art && art.note) || ''),
        confirmed: hasSubstantiveOutput,
      },
      mastery: {
        feynmanPassed: Boolean(art && art.trustTier === 'mastery'),
      },
      transfer: {
        status: 'none',
        linkedArtifactIds: [],
        passed: false,
      },
    };
    receipt.growthScore = computeGrowthLayers(receipt);
    if (art && typeof art === 'object') art.receipt = receipt;
    return receipt;
  }

  // 4.2 知识迁移认证：将旧成果与新问题/新项目产出关联，晋升为第 4 层「迁移」
  function linkArtifactTransfer(sourceArtifactId, targetArtifactId, note = '') {
    const srcId = typeof sourceArtifactId === 'string' ? sourceArtifactId.trim() : '';
    const dstId = typeof targetArtifactId === 'string' ? targetArtifactId.trim() : '';
    if (!srcId || !dstId) throw new TypeError('sourceArtifactId and targetArtifactId must be non-empty strings');
    if (srcId === dstId) throw new RangeError('sourceArtifactId and targetArtifactId must be distinct');
    const q = loadQuests();
    const src = (q.artifacts || []).find((a) => a && a.id === srcId && a.status === 'verified');
    const dst = (q.artifacts || []).find((a) => a && a.id === dstId && a.status === 'verified');
    if (!src || !dst) return { ok: false, error: 'artifact not found' };
    const receipt = ensureArtifactReceipt(src);
    const prevLinks = Array.isArray(receipt.transfer?.linkedArtifactIds) ? receipt.transfer.linkedArtifactIds : [];
    const nextLinks = [...new Set([...prevLinks, dstId])];
    receipt.transfer = {
      status: 'applied_new_problem',
      linkedArtifactIds: nextLinks,
      note: String(note || '').trim().slice(0, 200),
      verifiedAt: nowFn().toISOString(),
      passed: true,
    };
    receipt.growthScore = computeGrowthLayers(receipt);
    src.capabilityProof = computeCapabilityProof({
      receipt,
      assistanceLevel: src.assistanceLevel || 'unknown',
      projectId: src.projectId || '',
      delayedChecks: Array.isArray(src.delayedChecks) ? src.delayedChecks : [],
    });
    saveQuests(q);
    return { ok: true, artifact: src, growthScore: src.receipt.growthScore, capabilityProof: src.capabilityProof };
  }

  // 1 秒中断/结束微归因标签（卡住了 / 累了 / 没兴趣 / 忘我投入 / 例行应付）
  function recordFrictionTag({ tag, artifactId = '', questId = '', sessionId = '', note = '' } = {}) {
    if (typeof tag !== 'string' || !Object.prototype.hasOwnProperty.call(FRICTION_TAGS, tag)) {
      throw new TypeError(`tag must be one of ${Object.keys(FRICTION_TAGS).join(', ')}`);
    }
    const q = loadQuests();
    const entry = {
      id: 'fric_' + randomUUID().replace(/-/g, '').slice(0, 10),
      tag,
      label: FRICTION_TAGS[tag],
      artifactId: typeof artifactId === 'string' ? artifactId.trim() : '',
      questId: typeof questId === 'string' ? questId.trim() : '',
      sessionId: typeof sessionId === 'string' ? sessionId.trim() : '',
      note: typeof note === 'string' ? note.trim().slice(0, 200) : '',
      at: nowFn().toISOString(),
    };
    q.frictionTags = [...(q.frictionTags || []), entry].slice(-200);
    if (entry.artifactId) {
      const art = (q.artifacts || []).find((a) => a && a.id === entry.artifactId);
      if (art) art.frictionTag = { tag: entry.tag, label: entry.label, at: entry.at };
    }
    saveQuests(q);
    return { ok: true, entry };
  }

  // 现实世界反馈认证（自用中 / 有人在用 / 通过考核 / 收到反馈）→ 直接晋升第 4 层「迁移」
  function recordRealWorldFeedback(artifactId, { outcome, note = '' } = {}) {
    const aid = typeof artifactId === 'string' ? artifactId.trim() : '';
    if (!aid) throw new TypeError('artifactId must be a non-empty string');
    if (typeof outcome !== 'string' || !Object.prototype.hasOwnProperty.call(REAL_WORLD_OUTCOMES, outcome)) {
      throw new TypeError(`outcome must be one of ${Object.keys(REAL_WORLD_OUTCOMES).join(', ')}`);
    }
    const q = loadQuests();
    const art = (q.artifacts || []).find((a) => a && a.id === aid && a.status === 'verified');
    if (!art) return { ok: false, error: 'artifact not found' };
    const nowIso = nowFn().toISOString();
    const cleanNote = typeof note === 'string' ? note.trim().slice(0, 200) : '';
    art.realWorldFeedback = {
      outcome,
      label: REAL_WORLD_OUTCOMES[outcome],
      note: cleanNote,
      recordedAt: nowIso,
    };
    const receipt = ensureArtifactReceipt(art);
    const prevLinks = Array.isArray(receipt.transfer?.linkedArtifactIds) ? receipt.transfer.linkedArtifactIds : [];
    receipt.transfer = {
      status: 'real_world_validated',
      outcome,
      outcomeLabel: REAL_WORLD_OUTCOMES[outcome],
      linkedArtifactIds: prevLinks,
      note: cleanNote,
      verifiedAt: nowIso,
      passed: true,
    };
    receipt.growthScore = computeGrowthLayers(receipt);
    art.capabilityProof = computeCapabilityProof({
      receipt,
      assistanceLevel: art.assistanceLevel || 'unknown',
      projectId: art.projectId || '',
      delayedChecks: Array.isArray(art.delayedChecks) ? art.delayedChecks : [],
    });
    saveQuests(q);
    return { ok: true, artifact: art, growthScore: art.receipt.growthScore, capabilityProof: art.capabilityProof };
  }

  function getGrowthQualitySummary({ days = 30 } = {}) {
    if (typeof days !== 'number' || !Number.isFinite(days) || days <= 0) {
      throw new RangeError('days must be a positive finite number');
    }
    const q = loadQuests();
    const cutoff = nowFn().getTime() - days * 86_400_000;
    const recent = (q.artifacts || []).filter((a) => {
      if (!a || a.status !== 'verified') return false;
      const ts = Date.parse(a.ts || '');
      return !Number.isFinite(ts) || ts >= cutoff;
    });
    const counts = { unverified: 0, input_only: 0, output: 0, mastery: 0, transfer: 0 };
    let scoreSum = 0;
    for (const a of recent) {
      const receipt = a.receipt && typeof a.receipt === 'object' ? a.receipt : ensureArtifactReceipt({ ...a });
      const gs = receipt.growthScore || computeGrowthLayers(receipt);
      counts[gs.tier] = (counts[gs.tier] || 0) + 1;
      scoreSum += gs.score;
    }
    const total = recent.length;
    return {
      ok: true,
      days,
      total,
      counts,
      avgScore: total > 0 ? Math.round((scoreSum / total) * 10) / 10 : 0,
      realGrowthRatePct: total > 0 ? Math.round(((counts.output + counts.mastery + counts.transfer) / total) * 100) : 0,
    };
  }

  // StudyGuard 4.6 · 记录 1 / 7 / 30 天延迟能力抽查结果并重算 L1-L5 能力等级
  function recordDelayedCapabilityCheck(artifactId, {
    intervalDay,
    passed,
    assistanceLevel = 'independent',
    note = '',
  } = {}) {
    const aid = typeof artifactId === 'string' ? artifactId.trim() : '';
    if (!aid) throw new TypeError('artifactId must be a non-empty string');
    if (!DELAYED_CHECK_DAYS.includes(intervalDay)) {
      throw new RangeError(`intervalDay must be one of ${DELAYED_CHECK_DAYS.join(', ')}`);
    }
    if (typeof passed !== 'boolean') {
      throw new TypeError('passed must be a boolean');
    }
    if (typeof assistanceLevel !== 'string' || !Object.prototype.hasOwnProperty.call(ASSISTANCE_LEVELS, assistanceLevel)) {
      throw new TypeError(`assistanceLevel must be one of ${Object.keys(ASSISTANCE_LEVELS).join(', ')}`);
    }
    const q = loadQuests();
    const art = (q.artifacts || []).find((a) => a && a.id === aid && a.status === 'verified');
    if (!art) return { ok: false, error: 'artifact not found' };
    const nowIso = nowFn().toISOString();
    const createdMs = Date.parse(art.ts);
    if (!Number.isFinite(createdMs)) throw new RangeError('invalid artifact timestamp');
    if (!Array.isArray(art.delayedChecks) || !art.delayedChecks.length) {
      art.delayedChecks = DELAYED_CHECK_DAYS.map((day) => ({
        intervalDay: day,
        dueAt: new Date(createdMs + day * 86_400_000).toISOString(),
        status: 'pending',
        passed: null,
        assistanceLevel: null,
        note: '',
        checkedAt: '',
      }));
    }
    let slot = art.delayedChecks.find((c) => Number(c.intervalDay) === intervalDay);
    if (!slot) {
      slot = { intervalDay, dueAt: new Date(createdMs + intervalDay * 86_400_000).toISOString(), status: 'pending', passed: null, assistanceLevel: null, note: '', checkedAt: '' };
      art.delayedChecks.push(slot);
    }
    const nowMs = nowFn().getTime();
    const dueMs = Date.parse(slot.dueAt);
    if (!Number.isFinite(dueMs) || dueMs < createdMs + intervalDay * 86_400_000) {
      throw new RangeError('invalid delayed check deadline');
    }
    if (nowMs < dueMs) {
      return {
        ok: false,
        code: 'CHECK_NOT_DUE',
        error: `尚未到达第 ${intervalDay} 天延迟复测窗口，无法提前通过`,
        dueAt: new Date(dueMs).toISOString(),
      };
    }
    const checkedMs = Date.parse(slot.checkedAt || '');
    const isValidPriorPass = slot.status === 'passed' && slot.passed === true && checkedMs >= dueMs && checkedMs <= nowMs;
    if (isValidPriorPass) {
      return {
        ok: true,
        alreadyPassed: true,
        artifact: art,
        capabilityProof: art.capabilityProof,
      };
    }
    slot.status = passed ? 'passed' : 'retry';
    slot.passed = passed;
    slot.assistanceLevel = assistanceLevel;
    slot.note = typeof note === 'string' ? note.trim().slice(0, 200) : '';
    slot.checkedAt = nowIso;

    const receipt = ensureArtifactReceipt(art);
    if (passed && assistanceLevel === 'independent') {
      receipt.mastery.nextDayRecallPassed = true;
      receipt.mastery.status = 'recall_passed';
      receipt.growthScore = computeGrowthLayers(receipt);
    }
    art.capabilityProof = computeCapabilityProof({
      receipt,
      assistanceLevel: art.assistanceLevel || 'unknown',
      projectId: art.projectId || '',
      delayedChecks: art.delayedChecks,
    });
    saveQuests(q);
    return { ok: true, alreadyPassed: false, artifact: art, capabilityProof: art.capabilityProof };
  }

  function getFsrsShadowReport({ minSamples = 20 } = {}) {
    const q = loadQuests();
    return evaluateFsrsShadow(Array.isArray(q.recallReviewLogs) ? q.recallReviewLogs : [], { minSamples });
  }

  function getCapabilitySummary({ days = 30 } = {}) {
    if (typeof days !== 'number' || !Number.isFinite(days) || days <= 0) {
      throw new RangeError('days must be a positive finite number');
    }
    const q = loadQuests();
    const nowMs = nowFn().getTime();
    const cutoff = nowMs - days * 86_400_000;
    const verified = q.artifacts.filter(a => a?.status === 'verified' && Date.parse(a.ts) <= nowMs);
    const recent = verified.filter(a => Date.parse(a.ts) >= cutoff);
    const byLevel = { L1: 0, L2: 0, L3: 0, L4: 0, L5: 0 };
    let independentCount = 0;
    let crossSceneCount = 0;
    let aiAssistedCount = 0;
    const pendingDelayedChecks = [];
    for (const a of recent) {
      const receipt = a.receipt && typeof a.receipt === 'object' ? a.receipt : ensureArtifactReceipt({ ...a });
      const proof = computeCapabilityProof({
        receipt,
        assistanceLevel: a.assistanceLevel || 'unknown',
        projectId: a.projectId || '',
        delayedChecks: Array.isArray(a.delayedChecks) ? a.delayedChecks : [],
      });
      byLevel[proof.level] = (byLevel[proof.level] || 0) + 1;
      if (proof.independentVerified) independentCount += 1;
      if (proof.crossSceneVerified) crossSceneCount += 1;
      if (proof.needsIndependentRetest) {
        aiAssistedCount += 1;
      }
    }
    // A 30-day check remains actionable after its artifact leaves the reporting window.
    for (const a of verified) {
      for (const chk of (Array.isArray(a.delayedChecks) ? a.delayedChecks : [])) {
        if (chk && DELAYED_CHECK_DAYS.includes(chk.intervalDay) && (chk.status === 'pending' || chk.status === 'retry')
          && Date.parse(chk.dueAt) >= Date.parse(a.ts) + chk.intervalDay * 86_400_000 && Date.parse(chk.dueAt) <= nowMs) {
          pendingDelayedChecks.push({
            artifactId: a.id,
            title: a.questTitle || a.title || '',
            intervalDay: chk.intervalDay,
            dueAt: chk.dueAt,
            retry: chk.status === 'retry',
          });
        }
      }
    }
    const summaryText = `近 ${days} 天新增 ${independentCount} 项可独立使用能力，${crossSceneCount} 项通过跨场景/项目验证，${aiAssistedCount} 项仍依赖 AI 辅助`;
    return {
      ok: true,
      days,
      total: recent.length,
      byLevel,
      independentCount,
      crossSceneCount,
      aiAssistedCount,
      dueCheckCount: pendingDelayedChecks.length,
      pendingDelayedChecks: pendingDelayedChecks.sort((a,b) => Number(a.retry) - Number(b.retry) || Date.parse(a.dueAt) - Date.parse(b.dueAt)).slice(0, 20),
      summaryText,
    };
  }

  // 执行意图契约（Gollwitzer If-Then）：管理与践行记录
  function addProtocol({ ifTrigger = '', thenAction = '', attrId = 'focus' } = {}) {
    const cond = String(ifTrigger || '').trim();
    const act = String(thenAction || '').trim();
    if (!cond || !act) return { ok: false, error: '请填写完整的「如果…就…」条件与动作' };
    const q = loadQuests();
    const item = {
      id: 'proto_' + randomUUID().replace(/-/g, '').slice(0, 8),
      ifTrigger: cond,
      thenAction: act,
      attrId: String(attrId || 'focus'),
      hits: 0,
      lastHitDate: '',
    };
    q.protocols.unshift(item);
    q.protocols = q.protocols.slice(0, 8);
    saveQuests(q);
    return { ok: true, protocol: item };
  }

  function triggerProtocol(protocolId) {
    const q = loadQuests();
    const p = loadProfile();
    const today = ymd(nowFn());
    const item = (q.protocols || []).find((x) => x.id === protocolId);
    if (!item) return { ok: false, error: 'protocol not found' };
    // 每条契约每天最多计 1 次奖励，防刷分
    if (item.lastHitDate === today) {
      return { ok: true, alreadyHitToday: true, protocol: item, rewardExp: 0 };
    }
    item.hits = (Number(item.hits) || 0) + 1;
    item.lastHitDate = today;
    const rewardExp = 15;
    const attrResult = addAttributeExp(item.attrId, rewardExp, `践行契约：${item.ifTrigger}`, q);
    pushFeed(q, p, `践行 If-Then 契约（累计 ${item.hits} 次）：「如果${item.ifTrigger}，就${item.thenAction}」｜+${rewardExp} EXP`, 'reward');
    saveQuests(q);
    return { ok: true, protocol: item, rewardExp, attrResult };
  }

  function deleteProtocol(protocolId) {
    const q = loadQuests();
    const before = (q.protocols || []).length;
    q.protocols = (q.protocols || []).filter((x) => x.id !== protocolId);
    if (q.protocols.length === before) return { ok: false, error: 'protocol not found' };
    saveQuests(q);
    return { ok: true };
  }

  // 习惯回路自动重塑（Habit Loop Rewiring）：监测到某娱乐站点高频引发切屏分心时，自动铸造定向 If-Then 行为契约
  function autoForgeDistractionProtocol(hostname = '') {
    const p = loadProfile();
    if (p.rules && p.rules.autopilot === false) return { ok: true, forged: false, disabled: true };
    const cleanHost = String(hostname || '').trim().toLowerCase().replace(/^www\./, '').slice(0, 40);
    if (!cleanHost || cleanHost.length < 3) return { ok: false, forged: false };
    const q = loadQuests();
    const exists = (q.protocols || []).some(
      (pr) => pr && String(pr.ifTrigger || '').toLowerCase().includes(cleanHost)
    );
    if (exists) return { ok: true, forged: false, reason: 'already_exists' };

    const mainTop = (q.main || [])[0];
    const targetName = mainTop ? `「${String(mainTop.title || '').slice(0, 14)}」` : '当前主线';
    const item = {
      id: 'proto_' + randomUUID().replace(/-/g, '').slice(0, 8),
      ifTrigger: `下意识点开 ${cleanHost}`,
      thenAction: `先深呼吸 3 秒并立刻切回${targetName}`,
      attrId: 'focus',
      hits: 0,
      lastHitDate: '',
      autoForged: true,
    };
    q.protocols.unshift(item);
    q.protocols = q.protocols.slice(0, 8);
    pushFeed(q, p, `系统检测到高频分心源 ${cleanHost}，已自动进化铸造定向 If-Then 契约`, 'system');
    saveQuests(q);
    return { ok: true, forged: true, protocol: item };
  }

  // 昼夜节律 + 90 分钟超日节律（BRAC）建模：从宿主真实留痕时间分布反推「个体黄金时段」与神经疲劳窗口
  function computeChronobiology(quests, activeSession) {
    const now = nowFn();
    const curHour = now.getHours();
    const verified = quests.artifacts.filter(a => a.status === 'verified' && a.evidenceType !== 'git_commit');
    const buckets = CIRCADIAN_SLOTS.map((s) => ({ ...s, count: 0, score: 0 }));

    const nowMsForDecay = now.getTime();
    for (const a of verified) {
      if (!a.ts) continue;
      const dt = new Date(a.ts);
      if (Number.isNaN(dt.getTime())) continue;
      const h = dt.getHours();
      const idx = Math.min(5, Math.floor(h / 4));
      const daysOld = Math.max(0, (nowMsForDecay - dt.getTime()) / 86400_000);
      const recencyDecay = Math.exp(-daysOld / 21); // 21 天近因半衰，随宿主作息漂移自适应
      const qualityW = (a.trustTier === 'mastery' || a.evidenceType === 'epiphany') ? 2.0 : (a.trustTier === 'self_report' ? 0.3 : 1.2);
      const weight = qualityW * recencyDecay;
      buckets[idx].count += 1;
      buckets[idx].score = Math.round((buckets[idx].score + weight) * 100) / 100;
    }

    const maxScore = Math.max(0, ...buckets.map((b) => b.score));
    const slots = buckets.map((b) => ({
      ...b,
      pct: maxScore > 0 ? Math.round((b.score / maxScore) * 100) : 0,
      isCurrent: curHour >= b.start && curHour < b.end,
    }));
    const currentSlot = slots.find((s) => s.isCurrent) || slots[2];
    const goldenSlot = maxScore > 0
      ? slots.slice().sort((a, b) => b.score - a.score)[0]
      : null;

    const running = activeSession && !activeSession.pausedAt && !activeSession.decisionTimerOnly
      && Date.parse(activeSession.endAt) > now.getTime();
    const seconds = running && readFocusSec ? readFocusSec(Date.parse(activeSession.resumedAt || activeSession.startedAt)) : null;
    if (seconds !== null && (!Number.isSafeInteger(seconds) || seconds < 0 || seconds > 86400)) {
      throw new RangeError('invalid measured focus');
    }
    const continuousFocusMin = seconds === null ? 0 : Math.floor(seconds / 60);
    const ultradianAlert = continuousFocusMin >= 80;
    const isGoldenNow = !!(goldenSlot && goldenSlot.id === currentSlot.id && maxScore >= 2);

    const advice = ultradianAlert
      ? `本轮连续有效专注 ${continuousFocusMin} 分钟，建议离屏 10 分钟。`
      : isGoldenNow
        ? `当前正处于你的实证黄金时段（${goldenSlot.label} ${goldenSlot.id}），建议直接攻坚最硬核的主线或试炼节点。`
        : goldenSlot
          ? `宿主历史高产黄金窗为「${goldenSlot.label} ${goldenSlot.id}」，当前「${currentSlot.label}」适合稳步推进或复盘巩固。`
          : `系统正在采集你的昼夜高产时段样本（当前 ${verified.length} 条记录），持续留痕后将自动绘制个人节律曲线。`;

    return {
      slots,
      currentSlotId: currentSlot.id,
      currentSlotLabel: currentSlot.label,
      goldenSlot: goldenSlot ? { id: goldenSlot.id, label: goldenSlot.label, count: goldenSlot.count, score: goldenSlot.score } : null,
      isGoldenNow,
      continuousFocusMin,
      ultradianAlert,
      advice,
    };
  }

  // 本地零依赖中英双语语义记忆检索（BM25 + SQLite FTS5 + 可选本地 Embedding 向量 RRF 混合检索）
  function retrieveRelatedMemories(query, { limit = 3, queryEmbedding = null, model = '' } = {}) {
    const qTokens = tokenizeText(query);
    const hasVec = Array.isArray(queryEmbedding) && queryEmbedding.length > 0;
    if (!qTokens.length && !hasVec) return [];
    const q = loadQuests();
    const docs = [];
    for (const a of q.artifacts || []) {
      if (!a || a.status === 'revoked' || a.status === 'dismissed') continue;
      let emb = Array.isArray(a.embedding) ? a.embedding : null;
      if (!emb && hasVec && stateDb && typeof stateDb.getEmbedding === 'function' && a.id) {
        const cached = stateDb.getEmbedding(a.id, { model });
        if (cached && Array.isArray(cached.vector)) emb = cached.vector;
      }
      docs.push({
        id: a.id,
        kind: 'artifact',
        title: a.questTitle || '',
        note: a.note || '',
        attrId: a.attrId || '',
        date: a.ts ? ymd(new Date(a.ts)) : '',
        tsMs: a.ts ? (Date.parse(a.ts) || 0) : 0,
        highCraft: a.trustTier === 'mastery' || a.evidenceType === 'epiphany',
        embedding: emb,
        tokens: tokenizeText(`${a.questTitle || ''} ${a.note || ''} ${a.resumeTarget || ''}`),
      });
    }
    for (const c of q.chronicle || []) {
      if (!c) continue;
      docs.push({
        id: c.id,
        kind: 'chronicle',
        title: c.title || '',
        note: c.detail || '',
        attrId: '',
        date: c.date || '',
        tokens: tokenizeText(`${c.title || ''} ${c.detail || ''}`),
      });
    }
    if (!docs.length) return [];

    const N = docs.length;
    const df = new Map();
    for (const d of docs) {
      const uniq = new Set(d.tokens);
      for (const t of uniq) df.set(t, (df.get(t) || 0) + 1);
    }
    const avgLen = docs.reduce((s, d) => s + Math.max(1, d.tokens.length), 0) / N;
    const qSet = new Set(qTokens);
    const k1 = 1.2;
    const b = 0.75;

    const nowMs = nowFn().getTime();
    const scored = [];
    for (const d of docs) {
      const tf = new Map();
      for (const t of d.tokens) tf.set(t, (tf.get(t) || 0) + 1);
      let score = 0;
      const dl = Math.max(1, d.tokens.length);
      for (const qt of qSet) {
        const f = tf.get(qt) || 0;
        if (!f) continue;
        const nDoc = df.get(qt) || 0;
        const idf = Math.log(1 + (N - nDoc + 0.5) / (nDoc + 0.5));
        score += idf * ((f * (k1 + 1)) / (f + k1 * (1 - b + (b * dl) / avgLen)));
      }
      if (score > 0.15) {
        // 叠加近因衰减（Ebbinghaus 30日半衰）与高成色成果权重（mastery / epiphany）
        const daysOld = d.tsMs > 0 ? Math.max(0, (nowMs - d.tsMs) / 86400_000) : 15;
        const recencyBoost = 1 + 0.18 * Math.exp(-daysOld / 30);
        const craftBoost = d.highCraft ? 1.12 : 1;
        const finalScore = score * recencyBoost * craftBoost;
        scored.push({
          id: d.id,
          kind: d.kind,
          title: d.title,
          note: d.note,
          attrId: d.attrId,
          date: d.date,
          score: Math.round(finalScore * 100) / 100,
        });
      }
    }
    scored.sort((x, y) => y.score - x.score);
    const maxItems = Math.max(1, Math.min(10, Number(limit) || 3));
    if (hasVec) {
      const vecRanked = docs
        .filter((d) => Array.isArray(d.embedding) && d.embedding.length === queryEmbedding.length)
        .map((d) => ({
          id: d.id,
          kind: d.kind,
          title: d.title,
          note: d.note,
          attrId: d.attrId,
          date: d.date,
          score: Math.round(cosineSimilarity(queryEmbedding, d.embedding) * 1000) / 1000,
        }))
        .filter((d) => d.score > 0.25)
        .sort((x, y) => y.score - x.score);
      if (vecRanked.length) {
        return fuseHybridRanking(scored, vecRanked, { limit: maxItems });
      }
    }
    return scored.slice(0, maxItems);
  }

  // 系统未来推演引擎：近 7 日经验速率、下一境界突破预计天数、30 天复利等级预测与护签风险评估
  function computeForecast(quests, profile, insights, hostLevel, hostTitle) {
    const now = nowFn();
    const nowMs = now.getTime();
    const today = ymd(now);
    const hour = now.getHours();
    const verified = (quests.artifacts || []).filter((a) => a && a.status !== 'revoked' && a.status !== 'dismissed');

    let exp7d = 0;
    let todayCount = 0;
    for (const a of verified) {
      const tMs = Date.parse(a.ts || '');
      if (!Number.isFinite(tMs)) continue;
      if (a.status === 'verified' && !isAutomaticRecord(a) && ymd(new Date(tMs)) === today) todayCount++;
      if (nowMs - tMs >= 0 && nowMs - tMs <= 7 * 86400_000) {
        exp7d += Math.max(0, Number(a.rewardExp) || 0);
      }
    }

    const expPerDay = Math.round((exp7d / 7) * 10) / 10;
    const attrs = profile.attributes || [];
    const attrCount = Math.max(1, attrs.length);
    const projectLevel = (extraTotalExp) => {
      if (!attrs.length) return hostLevel;
      const perAttr = extraTotalExp / attrCount;
      const lvSum = attrs.reduce((s, a) => s + computeAttrLevel((Number(a.exp) || 0) + perAttr).level, 0);
      return Math.max(hostLevel, Math.floor(lvSum / attrCount));
    };
    const nextRealmMin = hostTitle && hostTitle.nextMin ? hostTitle.nextMin : null;
    const nextRealmName = hostTitle && hostTitle.nextName ? hostTitle.nextName : null;
    let daysToNextRealm = null;
    if (nextRealmMin && nextRealmMin > hostLevel && expPerDay > 0) {
      for (let d = 1; d <= 365; d++) {
        if (projectLevel(expPerDay * d) >= nextRealmMin) { daysToNextRealm = d; break; }
      }
      if (daysToNextRealm == null) daysToNextRealm = 365;
    }
    const projected30dLevel = expPerDay > 0 ? projectLevel(expPerDay * 30) : hostLevel;

    let streakRisk = { level: 'low', label: '平稳推进', message: '选定今日主线，稳步积累复利速率。' };
    if (todayCount > 0) {
      streakRisk = { level: 'safe', label: '今日已护签', message: `今日已留下 ${todayCount} 条真实成长成果，连击稳固。` };
    } else if ((insights.streak || 0) >= 2 && hour >= 20) {
      streakRisk = {
        level: 'high',
        label: '护签预警',
        message: `已连续推进 ${insights.streak} 天，今晚睡前推进 10 分钟即可保全连击。`,
      };
    } else if ((insights.streak || 0) >= 1 && hour >= 16) {
      streakRisk = {
        level: 'medium',
        label: '待续连击',
        message: `当前连击 ${insights.streak} 天，记得在今日结束前留下 1 条成果。`,
      };
    }

    const summary = expPerDay > 0
      ? `近 7 日均速 +${expPerDay} EXP/天${daysToNextRealm && nextRealmName ? ` · 预计 ${daysToNextRealm} 天突破「${nextRealmName}」` : ''} · 30 天预测 Lv.${projected30dLevel}`
      : `近 7 日尚无经验速率样本 · 完成 1 轮主线后系统将自动推演突破周期`;

    return {
      exp7d,
      expPerDay,
      nextRealmName,
      daysToNextRealm,
      projected30dLevel,
      todayCount,
      streakRisk,
      summary,
    };
  }

  // 上下文效用决策引擎（Contextual Utility Oracle）：综合体征、心魔雷达、休眠状态、行为节律估算与隐藏任务，给出当下唯一最高收益「系统首推动作」
  function computeNextBestAction({ quests, vitalState, flowChannel, chronobiology, forecast, recallCard, attentionCoherence, relapseRadar, dormancy, dopamineBaseline, hiddenQuest }) {
    const vCode = (vitalState && vitalState.code) || 'unavailable';
    const cohStatus = (attentionCoherence && attentionCoherence.status) || 'steady';
    const mainTop = (quests.main || [])[0] || null;
    const activeTrial = (quests.trials || []).find((t) => t && t.status !== 'cleared') || null;

    if (quests.activeSession && !chronobiology.ultradianAlert) {
      return {
        action: 'continue_session',
        title: `继续推进「${quests.activeSession.title}」`,
        reason: '当前已有进行中的专注计时，保持单线程推进直至结算。',
        ctaLabel: '保持专注',
        targetId: quests.activeSession.questId || '',
      };
    }
    if (
      (chronobiology && chronobiology.ultradianAlert)
      || vCode === 'high-stress'
      || cohStatus === 'fragmented'
      || (relapseRadar && relapseRadar.level === 'critical')
      || (dopamineBaseline && dopamineBaseline.state === 'overstimulated')
    ) {
      return {
        action: 'breathing_reset',
        title: '60 秒生理叹息神经重置',
        reason: (chronobiology && chronobiology.ultradianAlert)
          ? '本轮连续有效专注已达 80 分钟，建议先暂停休息。'
          : (relapseRadar && relapseRadar.level === 'critical'
            ? `心魔风险升至 ${relapseRadar.hazardScore}%（${(relapseRadar.triggers || []).join(' · ')}），先用 60 秒生理叹息稳住神经张力。`
            : (dopamineBaseline && dopamineBaseline.state === 'overstimulated'
              ? `行为估算提示刺激暴露偏高（${dopamineBaseline.score}/100，非生理测量），可先离屏休息 10 分钟。`
              : (cohStatus === 'fragmented'
                ? '检测到近 30 分钟切屏较密，先用 60 秒生理叹息清除注意力残留。'
                : '当前压力指标偏高，先用斯坦福生理叹息（双吸长呼）快速下调交感神经张力。'))),
        ctaLabel: '开启神经重置舱',
        targetId: '',
      };
    }
    if (dormancy && dormancy.dormant && mainTop) {
      return {
        action: 'start_main',
        title: `10 分钟破冰唤醒：「${mainTop.title}」`,
        reason: dormancy.message || '推进 10 分钟即可立即唤醒全部共鸣增益。',
        ctaLabel: '10 分唤醒系统',
        durationMin: 10,
        targetId: mainTop.id,
      };
    }
    if (recallCard && recallCard.retentionPct != null && recallCard.retentionPct <= 82) {
      return {
        action: 'recall',
        title: `FSRS 临界回忆：「${recallCard.questTitle}」`,
        reason: `该成果当前记忆保持率已降至 ${recallCard.retentionPct}%，此时主动提取巩固收益最高。`,
        ctaLabel: '立即回忆巩固',
        targetId: recallCard.artifactId,
      };
    }
    if (hiddenQuest && hiddenQuest.available && hiddenQuest.code === 'near_levelup') {
      return {
        action: 'accept_hidden_quest',
        title: hiddenQuest.title,
        reason: hiddenQuest.desc || '属性临门突破窗口已打开，接取并完成可立刻破境。',
        ctaLabel: '接取破境任务',
        targetId: '',
      };
    }
    if (forecast && forecast.streakRisk && forecast.streakRisk.level === 'high' && mainTop) {
      return {
        action: 'start_main',
        title: `10 分钟护签推进：「${mainTop.title}」`,
        reason: forecast.streakRisk.message,
        ctaLabel: '启动护签推进',
        durationMin: 10,
        targetId: mainTop.id,
      };
    }
    if (chronobiology && chronobiology.isGoldenNow && activeTrial) {
      return {
        action: 'focus_trial',
        title: `黄金窗攻坚试炼：「${activeTrial.title}」`,
        reason: `当前正处于你的实证高产黄金时段（${chronobiology.currentSlotLabel}），最适合攻克高价值试炼节点。`,
        ctaLabel: '前往试炼节点',
        targetId: activeTrial.id,
      };
    }
    if (mainTop) {
      const recMin = (flowChannel && flowChannel.recommendedMin) || mainTop.estMin || 25;
      return {
        action: 'start_main',
        title: `推进主线：「${mainTop.title}」`,
        reason: `当前处于「${(flowChannel && flowChannel.label) || '最佳心流通道'}」，建议单轮专注 ${recMin} 分钟。`,
        ctaLabel: `专注 ${recMin} 分`,
        durationMin: recMin,
        targetId: mainTop.id,
      };
    }
    return {
      action: 'breathing_reset',
      title: '60 秒生理叹息启动仪式',
      reason: '先完成 1 分钟神经聚焦重置，再立下今天的第一条主线。',
      ctaLabel: '开启重置舱',
      targetId: '',
    };
  }

  // 斯坦福生理叹息神经重置结算（每日限领 1 次 +15 精力/活力 EXP，防刷分）
  function completeNeuralReset({ method = 'physiological_sigh', durationSec = 54 } = {}) {
    const q = loadQuests();
    const p = loadProfile();
    const today = ymd(nowFn());
    if (q.lastNeuralResetDate === today) {
      return { ok: true, alreadyDoneToday: true, rewardExp: 0 };
    }
    q.lastNeuralResetDate = today;
    const vitAttr = (p.attributes || []).find((a) => a.id === 'vitality') || (p.attributes || [])[0];
    const attrId = vitAttr ? vitAttr.id : 'vitality';
    const rewardExp = 15;
    const attrResult = addAttributeExp(attrId, rewardExp, `神经重置（${method} · ${durationSec}s）`, q);
    pushFeed(q, p, `完成 60 秒生理叹息神经重置，交感神经压力下调｜+${rewardExp} ${(vitAttr && vitAttr.name) || attrId} EXP`, 'reward');
    saveQuests(q);
    return { ok: true, alreadyDoneToday: false, rewardExp, attrResult };
  }

  // ponytail: 规则估算仅用于系统内提示和奖励；这些信号不是经过验证的生理准备度模型。
  function computeReadinessScore({ vitalState, chronobiology, attentionCoherence, quests }) {
    const vCode = (vitalState && vitalState.code) || 'unavailable';
    let base = 78;
    const factors = [];
    if (vCode === 'optimal') { base = 92; factors.push('设备信号支持较高估算'); }
    else if (vCode === 'steady') { base = 82; factors.push('设备信号支持中等估算'); }
    else if (vCode === 'low-energy') { base = 58; factors.push('设备睡眠/恢复信号偏低'); }
    else if (vCode === 'high-stress') { base = 54; factors.push('设备压力指标偏高'); }
    else { factors.push('设备信号不足，按规则估算'); }

    // 超日 90 分钟连续专注带来的急性认知消耗
    const focusMin = (chronobiology && Number(chronobiology.continuousFocusMin)) || 0;
    if (focusMin >= 80) { base -= 16; factors.push(`连续高强度 ${focusMin} 分`); }
    else if (focusMin >= 45) { base -= 7; }

    // 注意力残留切屏损耗
    const switches = (attentionCoherence && Number(attentionCoherence.switches30m)) || 0;
    if (switches >= 4) { base -= 12; factors.push('切屏残留损耗'); }
    else if (attentionCoherence && attentionCoherence.status === 'deep') { base += 5; factors.push('深度心流加成'); }

    // 今日完成生理叹息神经重置回复精力
    const now = nowFn();
    const today = ymd(now);
    if (quests && quests.lastNeuralResetDate === today) {
      base += 10;
      factors.push('完成重置练习 +10');
    }

    // 以本地留痕时长作近 7 日与近 28 日周均负荷比较；这是启发式，不是临床 ACWR。
    const nowMs = now.getTime();
    let acute7Min = 0;
    let total28Min = 0;
    for (const a of (quests && quests.artifacts) || []) {
      if (!a || a.status === 'revoked' || a.status === 'dismissed' || !a.ts) continue;
      const ms = Date.parse(a.ts);
      if (!Number.isFinite(ms)) continue;
      const daysAgo = (nowMs - ms) / 86400_000;
      if (daysAgo < 0 || daysAgo > 28) continue;
      const measured = a.receipt?.input?.validSec;
      if (a.evidenceType === 'git_commit' || !Number.isFinite(measured) || measured <= 0) continue;
      const dur = measured / 60;
      total28Min += dur;
      if (daysAgo <= 7) acute7Min += dur;
    }
    const chronicWeekly = total28Min / 4;
    let acwr = null;
    if (chronicWeekly >= 60) {
      acwr = Math.round((acute7Min / chronicWeekly) * 100) / 100;
      if (acwr > 1.5) {
        base -= 8;
        factors.push(`急慢性负荷偏高 (ACWR ${acwr})`);
      } else if (acwr >= 0.8 && acwr <= 1.3) {
        base += 4;
        factors.push(`负荷甜蜜区 (ACWR ${acwr})`);
      }
    }

    const score = Math.max(15, Math.min(100, Math.round(base)));
    const tier = score >= 80 ? 'peak' : (score >= 55 ? 'steady' : 'conserve');
    const label = tier === 'peak' ? '估算偏高' : (tier === 'steady' ? '估算中等' : '估算偏低');
    return { score, tier, label, acwr, factors: factors.slice(0, 3), computedAt: now.toISOString() };
  }

  // 全自动无感托管引擎（Ambient Intelligence）：监测 OS 实测有效学习秒数，每满一轮自动结算 EXP 与娱乐预算，零手动点击
  function settleAmbientBlock({ currentValidSec = 0, blockMin = 25, contextLabel = '', contextUrl = '', synergyMult = 1, remainMin = null } = {}) {
    const p = loadProfile();
    if (p.rules && p.rules.autopilot === false) {
      return { ok: true, settled: false, disabled: true };
    }
    const q = loadQuests();
    // 显式专注会话进行中时，暂停无感托管自动结算，由会话结束时统一结算，避免同一段学习时间被两套流程重复奖励
    if (q.activeSession && q.activeSession.questId) {
      return { ok: true, settled: false, deferredToActiveSession: true };
    }
    const today = ymd(nowFn());
    const validSec = Math.max(0, Math.floor(Number(currentValidSec) || 0));
    const safeBlockMin = Math.max(10, Math.min(45, Math.round(Number(blockMin) || 25)));
    const blockSec = safeBlockMin * 60;

    if (q.autoSettledDate !== today) {
      q.autoSettledDate = today;
      q.autoSettledValidSec = 0;
      q.autoSettledSeq = 0;
    }
    // 防止跨重启时 validSec 低于上次已结算值造成死锁
    if (validSec < q.autoSettledValidSec) {
      q.autoSettledValidSec = validSec;
      saveQuests(q);
    }

    const deltaSec = validSec - q.autoSettledValidSec;
    if (deltaSec < blockSec) {
      return {
        ok: true,
        settled: false,
        deltaSec,
        blockSec,
        remainingSec: blockSec - deltaSec,
        progressPct: Math.min(99, Math.round((deltaSec / blockSec) * 100)),
      };
    }

    q.autoSettledValidSec += blockSec;
    q.autoSettledSeq = Math.max(0, Math.floor(Number(q.autoSettledSeq) || 0)) + 1;
    const blockIndex = q.autoSettledSeq;
    const eventId = `auto_deep:${today}:${blockIndex}`;

    const mainTop = focusTarget(q.main, contextUrl, contextLabel)?.task;
    const strat = computeLearningStrategy(q, p);
    const attrId = (mainTop && mainTop.attrId)
      || (strat.mode === 'interleave' && strat.suggestedAttrId)
      || ((p.attributes || [])[0] && p.attributes[0].id)
      || 'focus';
    const ctx = String(contextLabel || '').trim().slice(0, 36);
    const questTitle = mainTop
      ? `无感推进：${mainTop.title}`
      : (ctx ? `无感深度专注：${ctx}` : `无感深度专注第 ${blockIndex} 轮`);

    const safeMult = Math.max(1, Math.min(1.3, Number(synergyMult) || 1));
    const rewardExp = Math.max(15, Math.round(safeBlockMin * 1.4 * safeMult));
    const rawRewardMin = Math.max(8, Math.round(safeBlockMin * 0.6));
    const softCapMin = (p.rules && p.rules.budgetSoftCapMin) || 180;
    const overflow = computeBudgetOverflow(remainMin, rawRewardMin, softCapMin);
    const rewardMin = overflow.grantedMin;
    const rewardCoins = Math.max(10, Math.round(rewardExp * 0.4)) + overflow.overflowCoins;
    const attrResult = addAttributeExp(attrId, rewardExp, `无感实测专注 ${safeBlockMin} 分钟${safeMult > 1 ? `（共鸣 ×${safeMult}）` : ''}`, q);
    const totalCoins = addCoins(rewardCoins);
    const attrName = (attrResult.attr && attrResult.attr.name) || attrId;

    const passiveReceipt = {
      version: 2,
      input: { validSec: safeBlockMin * 60, durationMin: safeBlockMin },
      output: { note: '', confirmed: false, fileChanged: false, gitChanged: false },
      mastery: { feynmanPassed: false },
      transfer: { status: 'none', linkedArtifactIds: [], passed: false },
    };
    passiveReceipt.growthScore = computeGrowthLayers(passiveReceipt);

    const artifact = {
      id: 'art_' + randomUUID().replace(/-/g, '').slice(0, 10),
      questId: mainTop ? mainTop.id : eventId,
      questTitle,
      attrId,
      evidenceType: 'ambient_auto',
      trustTier: 'verified',
      trustLabel: '无感实测自动结算',
      note: `系统自动监测到连续有效学习满 ${safeBlockMin} 分钟${ctx ? `（场景：${ctx}）` : ''}，已无感入账。`,
      estMin: safeBlockMin,
      rewardExp,
      rewardMin,
      rewardCoins,
      status: 'verified',
      autoSettled: true,
      receipt: passiveReceipt,
      memoryStability: 2,
      ts: nowFn().toISOString(),
    };
    q.artifacts.unshift(artifact);
    q.artifacts = q.artifacts.slice(0, 500);
    // 零打字自动写回下次接续点（消除蔡格尼克效应）
    if (mainTop) {
      mainTop.progressCount = (Number(mainTop.progressCount) || 0) + 1;
      if (ctx) mainTop.lastNote = `上次无感推进：${ctx}`;
      if (!mainTop.resumeTarget && contextUrl && /^https?:\/\//i.test(String(contextUrl))) {
        mainTop.resumeTarget = String(contextUrl).slice(0, 240);
      }
      mainTop.updatedAt = nowFn().toISOString();
    }
    const ovTag = overflow.overflowMin > 0 ? `（${overflow.overflowMin}分溢出转 +${overflow.overflowCoins}币）` : '';
    pushFeed(
      q,
      p,
      `无感托管结算第 ${blockIndex} 轮（实测 ${safeBlockMin} 分钟）｜+${rewardExp} ${attrName} EXP · +${rewardMin} 分预算 · +${rewardCoins} 成长币${ovTag}`,
      'reward'
    );
    saveQuests(q);
    const trialMatch = proposeTrialMatch(questTitle, artifact.id, 'ambient');
    return {
      ok: true,
      settled: true,
      eventId,
      blockIndex,
      blockMin: safeBlockMin,
      rewardExp,
      rewardMin,
      rewardCoins,
      overflowMin: overflow.overflowMin,
      overflowCoins: overflow.overflowCoins,
      coins: totalCoins,
      artifact,
      attrResult,
      trialMatch,
    };
  }

  // Git 工程提交零点击实证自动结算（首轮建立基线不追溯旧提交，之后每次真实新 commit 自动入账）
  function settleGitCommit({ hash = '', message = '', synergyMult = 1, remainMin = null } = {}) {
    const p = loadProfile();
    if (p.rules && p.rules.autopilot === false) return { ok: true, settled: false, disabled: true };
    const cleanHash = String(hash || '').trim();
    if (cleanHash.length < 7) return { ok: false, settled: false };
    const q = loadQuests();
    if (!q.lastGitCommitHash) {
      q.lastGitCommitHash = cleanHash;
      saveQuests(q);
      return { ok: true, settled: false, baselineSet: true };
    }
    if (q.lastGitCommitHash === cleanHash) {
      return { ok: true, settled: false, duplicate: true };
    }

    q.lastGitCommitHash = cleanHash;
    const cleanMsg = String(message || '工程代码提交').trim().slice(0, 80);
    const attrs = p.attributes || [];
    const targetAttr = attrs.find((a) => a.id === 'shipping' || a.id === 'craft') || attrs[0] || { id: 'craft', name: '专业技能' };
    const safeMult = Math.max(1, Math.min(1.3, Number(synergyMult) || 1));
    const rewardExp = Math.round(40 * safeMult);
    const rawRewardMin = 15;
    const softCapMin = (p.rules && p.rules.budgetSoftCapMin) || 180;
    const overflow = computeBudgetOverflow(remainMin, rawRewardMin, softCapMin);
    const rewardMin = overflow.grantedMin;
    const rewardCoins = Math.max(15, Math.round(rewardExp * 0.45)) + overflow.overflowCoins;
    const eventId = `git_commit:${cleanHash.slice(0, 12)}`;
    const attrResult = addAttributeExp(targetAttr.id, rewardExp, `Git 提交：${cleanMsg}`, q);
    const totalCoins = addCoins(rewardCoins);

    const artifact = {
      id: 'art_' + randomUUID().replace(/-/g, '').slice(0, 10),
      questId: eventId,
      questTitle: `工程提交：${cleanMsg.slice(0, 32)}`,
      attrId: targetAttr.id,
      evidenceType: 'git_commit',
      trustTier: 'verified',
      trustLabel: 'Git 提交实证自动结算',
      note: `[${cleanHash.slice(0, 7)}] ${cleanMsg}`,
      rewardExp,
      rewardMin,
      rewardCoins,
      status: 'verified',
      autoSettled: true,
      memoryStability: 2,
      ts: nowFn().toISOString(),
    };
    q.artifacts.unshift(artifact);
    q.artifacts = q.artifacts.slice(0, 500);
    const mainTop = (q.main || [])[0] || null;
    if (mainTop) {
      mainTop.lastNote = `最新代码提交 [${cleanHash.slice(0, 7)}] ${cleanMsg.slice(0, 50)}`;
      mainTop.updatedAt = nowFn().toISOString();
    }
    pushFeed(q, p, `检测到 Git 提交「${cleanMsg}」｜+${rewardExp} ${targetAttr.name} EXP · +${rewardCoins} 成长币`, 'reward');
    saveQuests(q);
    const trialMatch = proposeTrialMatch(cleanMsg, artifact.id, 'git_commit');
    return { ok: true, settled: true, eventId, rewardExp, rewardMin, rewardCoins, coins: totalCoins, artifact, attrResult, trialMatch };
  }

  function proposeTrialMatch(title = '', artifactId = '', source = '') {
    const sourceTitle = String(title || '').trim();
    const clean = sourceTitle.replace(/^(无感推进：|试炼推进：|工程提交：)+/, '').trim();
    if (!clean) return null;
    const cleanTokens = new Set(tokenizeText(clean));
    const q = loadQuests();
    const existing = artifactId && q.trialMatches.find((item) => item.artifactId === artifactId);
    if (existing) return { ok: true, candidate: existing, duplicate: true };
    const choices = [];
    for (const trial of q.trials || []) {
      if (!trial || trial.status === 'cleared') continue;
      for (const step of trial.steps || []) {
        if (!step || step.done || step.failed || !step.title) continue;
        const stepTokens = new Set(tokenizeText(step.title));
        let score = 0;
        if (clean === step.title) score = 1;
        else if (clean.includes(step.title) || step.title.includes(clean)) score = 0.8;
        else if (cleanTokens.size >= 2 && stepTokens.size >= 2) {
          let shared = 0;
          for (const token of stepTokens) if (cleanTokens.has(token)) shared++;
          const dice = (2 * shared) / (cleanTokens.size + stepTokens.size);
          if (shared >= 2 && dice >= 0.45) score = dice;
        }
        if (score) choices.push({ trialId: trial.id, trialTitle: trial.title, stepId: step.id, stepTitle: step.title, score });
      }
    }
    choices.sort((a, b) => b.score - a.score);
    if (!choices.length) return null;
    const candidate = {
      id: 'match_' + randomUUID().replace(/-/g, '').slice(0, 10),
      artifactId,
      source,
      sourceTitle,
      status: 'pending',
      choices: choices.slice(0, 8),
      selectedTrialId: choices[0].trialId,
      selectedStepId: choices[0].stepId,
      createdAt: nowFn().toISOString(),
      resolvedAt: '',
    };
    q.trialMatches.unshift(candidate);
    const artifact = q.artifacts.find((item) => item.id === artifactId);
    if (artifact) {
      artifact.trialMatch = { id: candidate.id, status: 'pending', trialId: choices[0].trialId, stepId: choices[0].stepId };
      if (artifact.receipt) {
        artifact.receipt.mastery.trialMatch = { candidateId: candidate.id, status: 'pending', trialTitle: choices[0].trialTitle, stepTitle: choices[0].stepTitle };
        if (artifact.receipt.mastery.status !== 'verified_check') {
          artifact.receipt.mastery.status = 'candidate_trial_match';
          artifact.receipt.mastery.summary = `标题可能关联试炼节点「${choices[0].stepTitle}」，等待确认；候选关联不代表技能掌握`;
        }
        const hit = findQuest(q, artifact.questId);
        if (hit && hit.bucket === 'main') hit.item.lastReceipt = artifact.receipt;
      }
    }
    saveQuests(q);
    return { ok: true, candidate };
  }

  function resolveTrialMatch(matchId, { action = 'confirm', trialId = '', stepId = '', remainMin = null } = {}) {
    if (!['confirm', 'correct', 'reject'].includes(action)) throw new TypeError('action must be confirm, correct, or reject');
    const q = loadQuests();
    const candidate = q.trialMatches.find((item) => item.id === matchId);
    if (!candidate) return { ok: false, error: 'trial match not found' };
    if (candidate.status !== 'pending') return { ok: true, alreadyResolved: true, candidate };
    if (action === 'reject') {
      candidate.status = 'rejected';
      candidate.resolvedAt = nowFn().toISOString();
      updateTrialMatchArtifact(q, candidate, 'rejected');
      saveQuests(q);
      return { ok: true, candidate };
    }
    const targetTrialId = action === 'correct' ? String(trialId) : candidate.selectedTrialId;
    const targetStepId = action === 'correct' ? String(stepId) : candidate.selectedStepId;
    const targetTrial = (q.trials || []).find((item) => item.id === targetTrialId);
    const targetStep = targetTrial && (targetTrial.steps || []).find((item) => item.id === targetStepId && !item.failed);
    if (!targetStep) return { ok: false, error: 'active trial step not found' };
    const resolutionStatus = action === 'correct' ? 'corrected' : 'confirmed';
    if (targetStep.done) {
      candidate.status = resolutionStatus;
      candidate.selectedTrialId = targetTrialId;
      candidate.selectedStepId = targetStepId;
      candidate.resolvedAt = nowFn().toISOString();
      updateTrialMatchArtifact(q, candidate, resolutionStatus);
      saveQuests(q);
      return {
        ok: true,
        candidate,
        advance: { ok: true, alreadyDone: true, trial: targetTrial, step: targetStep, cleared: targetTrial.status === 'cleared', rewardExp: 0, rewardMin: 0 },
      };
    }
    const advance = advanceTrialStep(targetTrialId, targetStepId, {
      note: `用户${action === 'correct' ? '纠正' : '确认'}关联：${candidate.sourceTitle.slice(0, 48)}`,
      remainMin,
      trialMatchId: matchId,
      trialMatchStatus: resolutionStatus,
    });
    if (!advance.ok) return advance;
    return { ok: true, candidate: advance.trialMatch, advance };
  }

  function updateTrialMatchArtifact(quests, candidate, status) {
    const artifact = quests.artifacts.find((item) => item.id === candidate.artifactId);
    if (!artifact) return;
    artifact.trialMatch = { id: candidate.id, status, trialId: candidate.selectedTrialId, stepId: candidate.selectedStepId };
    if (artifact.receipt && artifact.receipt.mastery.trialMatch) {
      artifact.receipt.mastery.trialMatch = {
        ...artifact.receipt.mastery.trialMatch,
        status,
        trialTitle: (quests.trials.find((trial) => trial.id === candidate.selectedTrialId) || {}).title || '',
        stepTitle: ((quests.trials.find((trial) => trial.id === candidate.selectedTrialId) || {}).steps || []).find((step) => step.id === candidate.selectedStepId)?.title || '',
      };
      if (status === 'rejected' && artifact.receipt.mastery.status === 'candidate_trial_match') {
        artifact.receipt.mastery.status = 'unverified';
        artifact.receipt.mastery.summary = '试炼标题候选已否决；掌握度待独立抽查或新题复测';
      } else if (status === 'confirmed' || status === 'corrected') {
        artifact.receipt.mastery.status = artifact.receipt.mastery.feynmanPassed ? 'verified_check' : 'trial_association_confirmed';
        artifact.receipt.mastery.summary = artifact.receipt.mastery.feynmanPassed
          ? '已通过费曼抽查；试炼节点关联已由用户确认'
          : '试炼节点关联已由用户确认，但不等同于技能掌握';
      }
      const hit = findQuest(quests, artifact.questId);
      if (hit && hit.bucket === 'main') hit.item.lastReceipt = artifact.receipt;
    }
  }

  // 日常支线零点击自动打卡：依据真实 OS 有效学习时长与手表体征自动点亮匹配的日常支线
  function autoCompleteDailies({ currentValidSec = 0, vitalState = null, watchSleep = null, fusedSensor = null, remainMin = null } = {}) {
    const p = loadProfile();
    if (p.rules && p.rules.autopilot === false) return { ok: true, completed: [] };
    const q = loadQuests();
    const today = ymd(nowFn());
    const nowMs = nowFn().getTime();
    const validSec = Math.max(0, Math.floor(Number(currentValidSec) || 0));
    const vCode = (vitalState && vitalState.code) || 'unavailable';
    const effectiveSleep = watchSleep || (fusedSensor && fusedSensor.sleep ? {
      hours: fusedSensor.sleep.hours,
      score: fusedSensor.sleep.score,
      measuredAt: fusedSensor.sleep.measuredAt || '',
      stale: !!fusedSensor.sleep.stale,
    } : null);
    const sleepHours = Number(effectiveSleep && effectiveSleep.hours);
    const sleepScore = Number(effectiveSleep && effectiveSleep.score);
    const sleepMeasuredMs = effectiveSleep && effectiveSleep.measuredAt ? Date.parse(effectiveSleep.measuredAt) : 0;
    const sleepFresh = !!(effectiveSleep && !effectiveSleep.stale && (
      !sleepMeasuredMs ||
      ymd(new Date(sleepMeasuredMs)) === today ||
      (nowMs - sleepMeasuredMs) <= 18 * 3600_000
    ));
    const sleepPassed = sleepFresh && Number.isFinite(sleepHours) && sleepHours >= 6.5;
    const todayVerified = (q.artifacts || []).filter((a) => a && !isAutomaticRecord(a) && a.status === 'verified' && a.ts && ymd(new Date(a.ts)) === today).length;
    const softCapMin = (p.rules && p.rules.budgetSoftCapMin) || 180;
    let runningRemainMin = remainMin;

    const completed = [];
    for (const d of q.daily || []) {
      if (!d || d.status === 'done' || d.doneDate === today) continue;
      const title = String(d.title || '');
      let reason = '';
      if ((validSec >= 1800 || todayVerified >= 1) && /学习|推进|进展|记录|复盘|专注|开发|创作|笔记/.test(title)) {
        reason = validSec >= 1800 ? `实测有效学习达 ${Math.round(validSec / 60)} 分钟` : '今日已完成真实成果推进';
      } else if (/睡眠|作息|早睡|休整|精力|恢复/.test(title) && !parseTimeConstraint(title)) {
        if (sleepPassed) {
          reason = `手表实测今日睡眠 ${sleepHours.toFixed(1)} 小时${Number.isFinite(sleepScore) && sleepScore > 0 ? `（评分 ${Math.round(sleepScore)}）` : ''}`;
        } else if (vCode === 'optimal') {
          reason = '手表检测到今日睡眠与体征状态充沛';
        }
      }
      if (!reason) continue;

      d.status = 'done';
      d.doneDate = today;
      const rewardExp = Math.max(5, Number(d.rewardExp) || 20);
      const rawRewardMin = Math.max(0, Number(d.rewardMin) || 10);
      const overflow = computeBudgetOverflow(runningRemainMin, rawRewardMin, softCapMin);
      const rewardMin = overflow.grantedMin;
      if (runningRemainMin != null) runningRemainMin += rewardMin;
      if (overflow.overflowCoins > 0) addCoins(overflow.overflowCoins);
      const attrResult = addAttributeExp(d.attrId || 'focus', rewardExp, `自动打卡日常：${title}`, q);
      const attrName = (attrResult.attr && attrResult.attr.name) || d.attrId || 'focus';
      const eventId = `auto_daily:${today}:${d.id}`;
      pushFeed(q, p, `自动点亮日常「${title}」（${reason}）｜+${rewardExp} ${attrName} EXP · +${rewardMin} 分预算`, 'reward');
      completed.push({ id: d.id, title, reason, rewardExp, rewardMin, overflowMin: overflow.overflowMin, overflowCoins: overflow.overflowCoins, eventId });
    }
    if (completed.length) saveQuests(q);
    return { ok: true, completed };
  }

  // 主线零空窗自动续接引擎：当今日主线为空时，按「未完试炼节点 > 生锈技能温习 > 交错学习短板」自动生成下一条主线
  function autoReplenishMainQuest({ flowChannel = null } = {}) {
    const p = loadProfile();
    if (p.rules && p.rules.autopilot === false) return { ok: true, created: false, disabled: true };
    const q = loadQuests();
    if ((q.main || []).length > 0) return { ok: true, created: false, reason: 'already_has_main' };

    const baseMin = (flowChannel && flowChannel.recommendedMin) || 25;
    const cal = computeCalibration(q);
    const calFactor = cal.sampleCount >= 3 ? Math.max(0.85, Math.min(1.35, cal.biasRatio)) : 1;
    const recMin = Math.max(10, Math.min(45, Math.round((baseMin * calFactor) / 5) * 5));
    const activeTrial = (q.trials || []).find((t) => t && t.status !== 'cleared');
    const nextStep = activeTrial && (activeTrial.steps || []).find((s) => s && !s.done);
    let title = '';
    let attrId = '';
    let lastNote = '';

    if (activeTrial && nextStep) {
      title = `试炼推进：${nextStep.title}`;
      attrId = activeTrial.attrId || 'craft';
      lastNote = `系统自动从阶段试炼「${activeTrial.title}」提炼的当前关键节点`;
    } else {
      const strat = computeLearningStrategy(q, p);
      const attrs = p.attributes || [];
      const targetAttr = (strat.mode === 'interleave' && attrs.find((a) => a.id === strat.suggestedAttrId))
        || attrs.slice().sort((a, b) => (a.exp || 0) - (b.exp || 0))[0]
        || { id: 'focus', name: '专注力' };
      attrId = targetAttr.id;
      title = `推进「${targetAttr.name}」核心小目标（${recMin} 分钟）`;
      lastNote = strat.mode === 'interleave'
        ? strat.advice
        : `系统自动为你排定的短板补强主线，完成后自动结算奖励`;
    }

    const item = createQuest({
      kind: 'main',
      title,
      attrId,
      estMin: recMin,
      rewardMin: Math.max(10, Math.round(recMin * 0.6)),
      rewardExp: Math.max(20, Math.round(recMin * 1.4)),
      lastNote,
    });
    return { ok: true, created: true, item };
  }

  // 系统自我进化引擎（Closed-Loop Self-Evolution Kernel）：
  // 基于宿主真实长期数据自动演进自身基因参数（最佳专注块时长、生物钟黄金窗、干预灵敏度、新兴技能维度觉醒），
  // 每次进化递增代次（Gen N）、写入可审计进化日志并铭刻编年史。
  function evolveSystem({ force = false, vitalState = null, attentionCoherence = null } = {}) {
    const p = loadProfile();
    const q = loadQuests();
    const today = ymd(nowFn());
    const g = { ...DEFAULT_PROFILE.genome, ...(p.genome || {}) };
    if (!force && g.lastEvolvedDate === today) {
      return { ok: true, evolved: false, alreadyEvaluatedToday: true, genome: g };
    }

    const mutations = [];
    const verified = (q.artifacts || []).filter((a) => a && a.status === 'verified');
    const insights = computeInsights(q, p);
    const chrono = computeChronobiology(q, q.activeSession);
    const tel = computeSystemTelemetry(q, p, insights);
    const kg = buildKnowledgeGraph(q);

    // 进化维度 1：实证专注块时长自演化（从宿主真实完成的 durationMin 中位数演化 optimalBlockMin）
    const durSamples = verified
      .map((a) => Number(a.durationMin) || 0)
      .filter((d) => d >= 10 && d <= 60)
      .slice(0, 15)
      .sort((a, b) => a - b);
    if (durSamples.length >= 2) {
      const median = durSamples[Math.floor(durSamples.length / 2)];
      const rawTarget = Math.max(15, Math.min(40, Math.round(median / 5) * 5));
      // 阻尼比例控制（每次进化最多平滑微调 ±5 分钟，防止单日异常样本引起剧烈震荡）
      const delta = rawTarget - g.optimalBlockMin;
      const targetMin = Math.abs(delta) >= 5 ? g.optimalBlockMin + Math.sign(delta) * 5 : g.optimalBlockMin;
      if (targetMin !== g.optimalBlockMin) {
        mutations.push({
          field: 'optimalBlockMin',
          label: '最佳专注块时长阻尼自适应',
          before: `${g.optimalBlockMin} 分`,
          after: `${targetMin} 分`,
          reason: `基于近 ${durSamples.length} 次实测中位数（${median} 分）执行平滑负反馈微调`,
        });
        g.optimalBlockMin = targetMin;
      }
    }

    // 进化维度 2：个体昼夜生物钟基因锁定（preferredGoldenSlot）
    if (chrono.goldenSlot && chrono.goldenSlot.count >= 2 && g.preferredGoldenSlot !== `${chrono.goldenSlot.label} ${chrono.goldenSlot.id}`) {
      const nextSlot = `${chrono.goldenSlot.label} ${chrono.goldenSlot.id}`;
      mutations.push({
        field: 'preferredGoldenSlot',
        label: '生物钟黄金时段锁定',
        before: g.preferredGoldenSlot || '未锁定',
        after: nextSlot,
        reason: `该时段累计产出 ${chrono.goldenSlot.count} 条高成色成果，系统已将节奏模型对齐至你的真实节律`,
      });
      g.preferredGoldenSlot = nextSlot;
    }

    // 进化维度 3：强化学习干预灵敏度自适应（focusSensitivity）
    const protoHits = (q.protocols || []).reduce((s, pr) => s + (Number(pr.hits) || 0), 0);
    const selfReportRatio = verified.length
      ? verified.filter((a) => a.trustTier === 'self_report').length / verified.length
      : 0;
    let targetSens = g.focusSensitivity;
    let sensReason = '';
    if (protoHits >= 3 && tel.sdt.competence >= 65) {
      targetSens = 0.85;
      sensReason = '自律契约践行率与胜任感高，系统自动降低提醒侵入度，给予更高自主空间';
    } else if (selfReportRatio >= 0.4 || (attentionCoherence && attentionCoherence.status === 'fragmented')) {
      targetSens = 1.15;
      sensReason = '检测到切屏残留或口头勾选偏高，系统自动提高专注护盾灵敏度';
    } else if (g.focusSensitivity > 1.0 && selfReportRatio < 0.2) {
      targetSens = 1.0;
      sensReason = '宿主已恢复平稳节律，护盾灵敏度执行稳态负反馈回落至基准 1.0×';
    }
    if (Math.abs(targetSens - g.focusSensitivity) >= 0.1) {
      mutations.push({
        field: 'focusSensitivity',
        label: '干预灵敏度动态调谐',
        before: `${g.focusSensitivity}×`,
        after: `${targetSens}×`,
        reason: sensReason,
      });
      g.focusSensitivity = targetSens;
    }

    // 进化维度 4：从个人知识星图自动发现新兴高频技能维度（建议觉醒为新成长属性）
    const existingNames = new Set((p.attributes || []).map((a) => String(a.name || '').toLowerCase()));
    const emerging = (kg.nodes || []).find(
      (n) => n.weight >= 3 && n.label.length >= 2 && !existingNames.has(n.label.toLowerCase())
    );
    if (emerging && (!g.emergingAttrCandidate || g.emergingAttrCandidate.label !== emerging.label)) {
      g.emergingAttrCandidate = { label: emerging.label, weight: emerging.weight };
      mutations.push({
        field: 'emergingAttrCandidate',
        label: '发现新兴技能维度',
        before: '未发现',
        after: `「${emerging.label}」(出现 ${emerging.weight} 次)`,
        reason: '知识星图高频聚簇出独立领域，可一键觉醒为新的专属成长属性',
      });
    }

    g.lastEvolvedDate = today;
    if (mutations.length > 0) {
      g.generation = (Number(g.generation) || 1) + 1;
      const entry = {
        id: 'evo_' + randomUUID().replace(/-/g, '').slice(0, 8),
        generation: g.generation,
        date: today,
        ts: nowFn().toISOString(),
        mutations,
        summary: mutations.map((m) => `${m.label}(${m.before}→${m.after})`).join('；'),
      };
      q.evolutions = Array.isArray(q.evolutions) ? q.evolutions : [];
      q.evolutions.unshift(entry);
      q.evolutions = q.evolutions.slice(0, 40);
      recordChronicle(q, `系统自我进化：迈入 Gen ${g.generation}`, entry.summary, 'evolution');
      pushFeed(q, p, `🧬 系统完成自我进化（Gen ${g.generation}）：${entry.summary}`, 'levelup');
      p.genome = g;
      saveProfile(p);
      saveQuests(q);
      return { ok: true, evolved: true, generation: g.generation, entry, genome: g };
    }

    p.genome = g;
    saveProfile(p);
    return { ok: true, evolved: false, generation: g.generation, genome: g, reason: '当前基因参数与宿主节奏已高度契合，无需变异' };
  }

  function upsertExternalArtifact({
    id = '',
    obsidianRelPath = '',
    title = '',
    note = '',
    attrId = '',
    tags = [],
    mtimeMs = 0,
    source = 'obsidian',
  } = {}) {
    const cleanTitle = String(title || '').trim().slice(0, 120);
    const cleanNote = String(note || '').trim().slice(0, 2000);
    if (!cleanTitle && !cleanNote) return { ok: false, error: '内容为空' };
    const rel = String(obsidianRelPath || '').replace(/\\/g, '/').replace(/^\/+/, '');
    const q = loadQuests();
    q.artifacts = Array.isArray(q.artifacts) ? q.artifacts : [];
    const nowIso = mtimeMs > 0 ? new Date(mtimeMs).toISOString() : nowFn().toISOString();

    let hit = null;
    if (id) hit = q.artifacts.find((a) => a && a.id === id);
    if (!hit && rel) hit = q.artifacts.find((a) => a && a.obsidianRelPath === rel);

    if (hit) {
      if (cleanTitle) hit.questTitle = cleanTitle;
      if (cleanNote) hit.note = cleanNote;
      if (attrId && !hit.attrId) hit.attrId = attrId;
      if (Array.isArray(tags) && tags.length) hit.tags = [...new Set(tags.map((t) => String(t).trim()).filter(Boolean))].slice(0, 12);
      if (rel) hit.obsidianRelPath = rel;
      if (mtimeMs > 0) hit.obsidianMtimeMs = mtimeMs;
      if (hit.status === 'dismissed') hit.status = 'verified';
      saveQuests(q);
      return { ok: true, created: false, artifact: hit };
    }

    const p = loadProfile();
    const resolvedAttr = attrId || inferBestAttribute(`${cleanTitle} ${cleanNote} ${(tags || []).join(' ')}`) || (p.attributes && p.attributes[0] && p.attributes[0].id) || 'cognition';
    const nextRecallIso = new Date(nowFn().getTime() + 24 * 3600_000).toISOString();
    const art = {
      id: id || `obs_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      questId: '',
      questTitle: cleanTitle || 'Obsidian 笔记',
      attrId: resolvedAttr,
      note: cleanNote,
      tags: Array.isArray(tags) ? [...new Set(tags.map((t) => String(t).trim()).filter(Boolean))].slice(0, 12) : [],
      evidenceType: source === 'obsidian' ? 'obsidian' : 'note',
      trustTier: 'verified',
      trustLabel: source === 'obsidian' ? 'Obsidian 笔记' : 'StudyGuard 成果',
      obsidianRelPath: rel,
      obsidianMtimeMs: mtimeMs || Date.now(),
      durationMin: 0,
      exp: 0,
      budgetMin: 0,
      status: 'verified',
      ts: nowIso,
      recallCount: 0,
      nextRecallAt: nextRecallIso,
    };
    q.artifacts.unshift(art);
    q.artifacts = q.artifacts.slice(0, 500);
    saveQuests(q);
    return { ok: true, created: true, artifact: art };
  }

  function dismissExternalArtifact(artifactId) {
    if (!artifactId) return false;
    const q = loadQuests();
    const hit = (q.artifacts || []).find((a) => a && a.id === artifactId);
    if (!hit || hit.status === 'dismissed') return false;
    hit.status = 'dismissed';
    saveQuests(q);
    return true;
  }

  function setArtifactQuiz(artifactId, { quizQuestion = '', quizCheckpoints = [], quizContextualized } = {}) {
    if (!artifactId) return false;
    const q = loadQuests();
    const hit = (q.artifacts || []).find((a) => a && a.id === artifactId);
    if (!hit) return false;
    if (quizQuestion) hit.quizQuestion = String(quizQuestion).trim().slice(0, 240);
    if (Array.isArray(quizCheckpoints) && quizCheckpoints.length) {
      hit.quizCheckpoints = quizCheckpoints.map((x) => String(x || '').trim()).filter(Boolean).slice(0, 6);
    }
    if (typeof quizContextualized === 'boolean') {
      hit.quizContextualized = quizContextualized;
    }
    saveQuests(q);
    return true;
  }

  function recordArtifactMissedCheckpoints(artifactId, missed = []) {
    if (!artifactId || !Array.isArray(missed) || !missed.length) return false;
    const q = loadQuests();
    const hit = (q.artifacts || []).find((a) => a && a.id === artifactId);
    if (!hit) return false;
    const prev = Array.isArray(hit.missedCheckpoints) ? hit.missedCheckpoints : [];
    const clean = missed.map((x) => String(x || '').trim()).filter(Boolean);
    if (!clean.length) return false;
    hit.missedCheckpoints = [...new Set([...prev, ...clean])].slice(-12);
    saveQuests(q);
    return true;
  }

  function setArtifactObsidianLink(artifactId, { obsidianRelPath = '', obsidianMtimeMs = 0 } = {}) {
    if (!artifactId || !obsidianRelPath) return false;
    const q = loadQuests();
    const hit = (q.artifacts || []).find((a) => a && a.id === artifactId);
    if (!hit) return false;
    const rel = String(obsidianRelPath).replace(/\\/g, '/').replace(/^\/+/, '');
    if (hit.obsidianRelPath === rel && hit.obsidianMtimeMs === obsidianMtimeMs) return true;
    hit.obsidianRelPath = rel;
    if (obsidianMtimeMs > 0) hit.obsidianMtimeMs = obsidianMtimeMs;
    saveQuests(q);
    return true;
  }

  function searchArtifacts({ day, questId, query = '', attrId = '', includeRevoked = false, limit = 50 } = {}) {
    const q = loadQuests();
    if (day !== undefined && (typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day) ||
        !Number.isFinite(Date.parse(day)) || new Date(day).toISOString().slice(0,10) !== day)) {
      return { ok: false, error: 'invalid_day' };
    }
    if (questId !== undefined && (typeof questId !== 'string' || !questId.trim())) return { ok: false, error: 'invalid_quest' };
    const kw = String(query || '').trim().toLowerCase();
    const attr = String(attrId || '').trim();
    const list = (q.artifacts || []).filter((a) => {
      if (!a) return false;
      if (!includeRevoked && (a.status === 'revoked' || a.status === 'dismissed')) return false;
      if (day && (!a.ts || ymd(new Date(a.ts)) !== day)) return false;
      if (questId && a.questId !== questId) return false;
      if (attr && a.attrId !== attr) return false;
      if (kw) {
        const hay = `${a.questTitle || ''} ${a.note || ''} ${a.resumeTarget || ''}`.toLowerCase();
        if (!hay.includes(kw)) return false;
      }
      return true;
    });
    return { ok: true, total: list.length, items: list.slice(0, Math.max(1, Math.min(200, Number(limit) || 50))) };
  }

  function exportBundle({ quotaSummary = null, watchStatus = null } = {}) {
    return {
      schema: 'studyguard-growth-export-v1',
      exportedAt: nowFn().toISOString(),
      profile: loadProfile(),
      quests: loadQuests(),
      quotaSummary,
      watchStatus: watchStatus
        ? {
            hostVitalState: watchStatus.hostVitalState,
            studyState: watchStatus.studyState,
            lastSyncAt: watchStatus.lastSyncAt,
          }
        : null,
    };
  }

  // 生成 Obsidian / Logseq 兼容的纯本地 Markdown 宿主成长年鉴（含 YAML Frontmatter 与 [[WikiLinks]] 概念双链）
  function exportMarkdownAlmanac() {
    const dash = getDashboard();
    const p = dash.profile || {};
    const today = ymd(nowFn());
    const verified = (loadQuests().artifacts || []).filter((a) => a && a.status !== 'revoked' && a.status !== 'dismissed');
    const lines = [
      '---',
      `host: "${String(p.hostName || '宿主').replace(/"/g, '')}"`,
      `level: ${dash.hostLevel}`,
      `realm: "${(dash.hostTitle && dash.hostTitle.name) || '初醒宿主'}"`,
      `streak: ${(dash.insights && dash.insights.streak) || 0}`,
      `order_index: ${(dash.telemetry && dash.telemetry.orderIndex) || 0}`,
      `exported_at: "${nowFn().toISOString()}"`,
      'tags: [StudyGuard, 个人成长系统, 知识年鉴]',
      '---',
      '',
      `# ${p.hostName || '宿主'} · 成长年鉴（${today}）`,
      '',
      `> 当前境界：**${(dash.hostTitle && dash.hostTitle.name) || '初醒宿主'} · Lv.${dash.hostLevel}**｜连击 **${(dash.insights && dash.insights.streak) || 0} 天**｜秩序度 **${(dash.telemetry && dash.telemetry.orderIndex) || 0}/100**`,
      '',
      '## 一、多维成长属性（德雷福斯阶段）',
      '',
      '| 属性 | 等级 | 德雷福斯境界 | 累计 EXP |',
      '| :--- | :---: | :---: | ---: |',
      ...(p.attributes || []).map((a) => `| ${a.name} | Lv.${a.level} | ${(a.dreyfusStage && a.dreyfusStage.name) || '初窥门径'} | ${a.exp} |`),
      '',
      '## 二、If-Then 行为契约',
      '',
      ...((dash.protocols || []).length
        ? dash.protocols.map((pr) => `- **如果** ${pr.ifTrigger}，**就** ${pr.thenAction}（已践行 ${pr.hits || 0} 次）`)
        : ['- 暂无契约']),
      '',
      '## 三、宿主成长编年史',
      '',
      ...((dash.chronicle || []).length
        ? dash.chronicle.map((c) => `- **${c.date}** · ${c.title}${c.detail ? ` — ${c.detail}` : ''}`)
        : ['- 暂无编年史记录']),
      '',
      '## 四、已验证成长成果（含概念双链）',
      '',
      ...(verified.length
        ? verified.slice(0, 80).map((a) => {
            const concepts = extractConcepts(`${a.questTitle || ''} ${a.note || ''}`).slice(0, 4);
            const links = concepts.length ? ` · ${concepts.map((c) => `[[${c}]]`).join(' ')}` : '';
            return `- **${(a.ts || '').slice(0, 10)}** 「${a.questTitle}」${a.note ? `：${a.note}` : ''}${links}`;
          })
        : ['- 暂无成果留档']),
      '',
    ];
    return { filename: `StudyGuard-Almanac-${today}.md`, markdown: lines.join('\n') };
  }

  function recordChronicle(quests, title, detail = '', kind = 'milestone') {
    quests.chronicle = Array.isArray(quests.chronicle) ? quests.chronicle : [];
    quests.chronicle.unshift({
      id: 'chr_' + randomUUID().replace(/-/g, '').slice(0, 10),
      date: ymd(nowFn()),
      ts: nowFn().toISOString(),
      kind,
      title: String(title || '').trim(),
      detail: String(detail || '').trim(),
    });
    quests.chronicle = quests.chronicle.slice(0, 100);
  }

  // 宿主今日史官日结铭刻（同日重复生成时幂等更新，不产生重复垃圾记录）
  function inscribeDailyChronicle({ title = '', detail = '' } = {}) {
    const q = loadQuests();
    const p = loadProfile();
    const today = ymd(nowFn());
    const cleanTitle = String(title || `${today} 宿主修行纪要`).trim();
    const cleanDetail = String(detail || '').trim();
    if (!cleanDetail) return { ok: false, error: '纪要内容不能为空' };
    q.chronicle = Array.isArray(q.chronicle) ? q.chronicle : [];
    const existing = q.chronicle.find((c) => c && c.kind === 'daily_synthesis' && c.date === today);
    let entry;
    if (existing) {
      existing.title = cleanTitle;
      existing.detail = cleanDetail;
      existing.ts = nowFn().toISOString();
      entry = existing;
    } else {
      entry = {
        id: 'chr_' + randomUUID().replace(/-/g, '').slice(0, 10),
        date: today,
        ts: nowFn().toISOString(),
        kind: 'daily_synthesis',
        title: cleanTitle,
        detail: cleanDetail,
      };
      q.chronicle.unshift(entry);
      q.chronicle = q.chronicle.slice(0, 100);
    }
    pushFeed(q, p, `史官已铭刻「${cleanTitle}」至宿主编年史`, 'system');
    saveQuests(q);
    return { ok: true, entry };
  }

  function createTrial({ title = '', attrId = 'craft', steps = [], rewardExp = 120, rewardMin = 45, obstacle = '', counterPlan = '' } = {}) {
    const cleanTitle = String(title || '').trim();
    if (!cleanTitle) return { ok: false, error: '请输入试炼名称' };
    const nowIso = nowFn().toISOString();
    const cleanSteps = (Array.isArray(steps) ? steps : String(steps || '').split(/[\n,，]+/))
      .map((s) => String(s || '').trim())
      .filter(Boolean)
      .slice(0, 8)
      .map((s, i) => ({ id: `st_${i + 1}_${randomUUID().slice(0, 4)}`, title: s, done: false, doneAt: '', failed: false, failReason: '', createdAt: nowIso }));
    if (!cleanSteps.length) {
      cleanSteps.push(
        { id: 'st_1', title: '完成前期准备与拆解', done: false, doneAt: '' },
        { id: 'st_2', title: '攻克核心难点并留档', done: false, doneAt: '' },
        { id: 'st_3', title: '完成最终复盘与验收', done: false, doneAt: '' }
      );
    }
    const q = loadQuests();
    const p = loadProfile();
    const woopObstacle = String(obstacle || '').trim();
    const woopPlan = String(counterPlan || '').trim();
    const trial = {
      id: 'trial_' + randomUUID().replace(/-/g, '').slice(0, 10),
      title: cleanTitle,
      attrId: String(attrId || (p.attributes[0] && p.attributes[0].id) || 'craft'),
      steps: cleanSteps,
      rewardExp: Math.max(40, Math.min(300, Math.round(Number(rewardExp) || 120))),
      rewardMin: Math.max(0, Math.min(120, Math.round(Number(rewardMin) || 45))),
      woop: (woopObstacle || woopPlan) ? { obstacle: woopObstacle, plan: woopPlan } : null,
      status: 'active', // active | cleared
      createdAt: nowFn().toISOString(),
      clearedAt: '',
    };
    q.trials.unshift(trial);
    pushFeed(q, p, `立下阶段试炼「${trial.title}」（共 ${trial.steps.length} 个关键节点${trial.woop ? ' · 已配 WOOP 反制预案' : ''}）`, 'event');
    saveQuests(q);
    return { ok: true, trial };
  }

  function advanceTrialStep(trialId, stepId, { note = '', remainMin = null, trialMatchId = '', trialMatchStatus = '' } = {}) {
    const q = loadQuests();
    const p = loadProfile();
    const trial = (q.trials || []).find((t) => t.id === trialId);
    if (!trial) return { ok: false, error: 'trial not found' };
    const step = (trial.steps || []).find((s) => s.id === stepId);
    if (!step) return { ok: false, error: 'step not found' };
    let trialMatch = null;
    if (trialMatchId) {
      if (!['confirmed', 'corrected'].includes(trialMatchStatus)) throw new TypeError('trialMatchStatus must be confirmed or corrected');
      trialMatch = q.trialMatches.find((item) => item.id === trialMatchId && item.status === 'pending');
      if (!trialMatch) return { ok: false, error: 'pending trial match not found' };
      trialMatch.status = trialMatchStatus;
      trialMatch.selectedTrialId = trialId;
      trialMatch.selectedStepId = stepId;
      trialMatch.resolvedAt = nowFn().toISOString();
      updateTrialMatchArtifact(q, trialMatch, trialMatchStatus);
    }
    if (step.done) {
      if (trialMatch) saveQuests(q);
      return { ok: true, alreadyDone: true, trial, step, cleared: trial.status === 'cleared', rewardExp: 0, rewardMin: 0, trialMatch };
    }

    step.done = true;
    step.doneAt = nowFn().toISOString();
    if (note) step.note = String(note).trim();

    const allDone = trial.steps.every((s) => s.done);
    let rewardExp = 15;
    let rewardMin = 0;
    let cleared = false;
    let attrResult = null;

    if (allDone && trial.status !== 'cleared') {
      trial.status = 'cleared';
      trial.clearedAt = nowFn().toISOString();
      cleared = true;
      rewardExp = trial.rewardExp;
      const softCapMin = (p.rules && p.rules.budgetSoftCapMin) || 180;
      const overflow = computeBudgetOverflow(remainMin, trial.rewardMin, softCapMin);
      rewardMin = overflow.grantedMin;
      const rewardCoins = Math.max(30, Math.round(rewardExp * 0.5)) + overflow.overflowCoins;
      attrResult = addAttributeExp(trial.attrId, rewardExp, `攻克试炼：${trial.title}`, q);
      addCoins(rewardCoins);
      recordChronicle(q, `攻克阶段试炼「${trial.title}」`, `完成全部 ${trial.steps.length} 个节点，获得 +${rewardExp} EXP / +${rewardMin} 分钟预算 / +${rewardCoins} 成长币`, 'trial');
      pushFeed(q, p, `阶段试炼「${trial.title}」全部通关！获得 +${rewardExp} EXP、+${rewardMin} 分钟预算、+${rewardCoins} 成长币`, 'levelup');
    } else {
      attrResult = addAttributeExp(trial.attrId, rewardExp, `试炼节点：${step.title}`, q);
      addCoins(8);
      pushFeed(q, p, `推进试炼「${trial.title}」节点：${step.title}（+${rewardExp} EXP · +8 成长币）`, 'reward');
    }
    saveQuests(q);
    return { ok: true, trial, step, cleared, rewardExp, rewardMin, attrResult, trialMatch };
  }

  function deleteTrial(trialId) {
    const q = loadQuests();
    const before = (q.trials || []).length;
    q.trials = (q.trials || []).filter((t) => t.id !== trialId);
    if (q.trials.length === before) return { ok: false, error: 'trial not found' };
    saveQuests(q);
    return { ok: true };
  }

  function resetTrialStep(trialId, stepId) {
    const q = loadQuests();
    const trial = (q.trials || []).find((t) => t.id === trialId);
    if (!trial) return { ok: false, error: 'trial not found' };
    const step = (trial.steps || []).find((s) => s.id === stepId);
    if (!step) return { ok: false, error: 'step not found' };
    step.done = false;
    step.doneAt = '';
    step.failed = false;
    step.failedAt = '';
    step.failReason = '';
    step.autoVerified = false;
    step.createdAt = nowFn().toISOString();
    if (trial.status === 'cleared') trial.status = 'active';
    saveQuests(q);
    return { ok: true, trial, step };
  }

  // 主动智能时间/睡眠/离屏/文件自动裁决引擎：
  // 1) 识别试炼节点、日常支线与限时事件中的自然语言时间与作息规则（如「23:00前休息」「6:00起」「睡满7小时」）
  // 2) 截止前 30 分钟 / 10 分钟主动温和预警
  // 3) 结合手表睡眠/压力遥测、OS 离屏空闲、本地摄像头离座、手机用机铁证与主线绑定文件改动，全自动判定通过或超时失败
  function adjudicateTimedGoals({ watchLatest = null, pcIdleSec = 0, cameraAwaySec = 0, mobileRecentSec = 0, remainMin = null } = {}) {
    const p = loadProfile();
    if (p.rules && p.rules.autopilot === false) return { ok: true, passed: [], failed: [], warnings: [], rescues: [], disabled: true };
    const q = loadQuests();
    const now = nowFn();
    const nowMs = now.getTime();
    const today = ymd(now);
    const GRACE_MS = 15 * 60_000;
    const mobSec = Math.max(0, Number(mobileRecentSec) || 0);
    // 若离屏期间手机娱乐时长暴涨 >= 180 秒，说明在刷手机而非真正离屏休整
    const effectiveAwaySec = mobSec >= 180 ? 0 : Math.max(Number(pcIdleSec) || 0, Number(cameraAwaySec) || 0);
    const awaySourceTag = (Number(cameraAwaySec) || 0) >= (Number(pcIdleSec) || 0) && (Number(cameraAwaySec) || 0) > 0
      ? '📷 视觉离座铁证'
      : '🖥 系统离屏铁证';

    // 提取手表新鲜睡眠与压力/心率铁证
    const sleepMeta = watchLatest && watchLatest.metricMeta && watchLatest.metricMeta.sleep;
    const sleepData = watchLatest && watchLatest.metrics && watchLatest.metrics.sleep;
    const sleepFresh = !!(sleepData && sleepMeta && sleepMeta.quality === 'ok' && !sleepMeta.stale && Number(sleepData.hours) >= 0.5);
    const sleepHours = sleepFresh ? Number(sleepData.hours) : NaN;
    const sleepWakeMs = sleepFresh
      ? (Date.parse(sleepData.endTime || sleepMeta.measuredAt || watchLatest.capturedAt || '') || 0)
      : 0;
    const sleepBedMs = sleepFresh
      ? (Date.parse(sleepData.startTime || '') || (sleepWakeMs > 0 ? sleepWakeMs - sleepHours * 3600_000 : 0))
      : 0;
    const stressMeta = watchLatest && watchLatest.metricMeta && watchLatest.metricMeta.stress;
    const hrMeta = watchLatest && watchLatest.metricMeta && watchLatest.metricMeta.hr;
    const watchStressCalm = !!(
      watchLatest && watchLatest.metrics
      && stressMeta && stressMeta.quality === 'ok' && !stressMeta.stale
      && Number(watchLatest.metrics.stress) > 0 && Number(watchLatest.metrics.stress) < 45
      && (!hrMeta || hrMeta.stale || Number(watchLatest.metrics.hr) < 88)
    );

    const fmtHM = (ms) => {
      const d = new Date(ms);
      return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    };

    const warnings = [];
    function checkPreWarning(itemObj, title, constraint, createdMs) {
      if (!constraint || constraint.hour == null) return;
      const deadlineMs = computeNextDeadlineMs(constraint, createdMs);
      if (!deadlineMs) return;
      const remMin = (deadlineMs - nowMs) / 60_000;
      if (remMin > 25 && remMin <= 31 && itemObj.warned30Date !== today) {
        itemObj.warned30Date = today;
        warnings.push({ title, minutesLeft: 30, label: constraint.label, message: `距「${title}」（${constraint.label}）还有 30 分钟，建议开始收尾并保存进度` });
      } else if (remMin > 5 && remMin <= 11 && itemObj.warned10Date !== today) {
        itemObj.warned10Date = today;
        warnings.push({ title, minutesLeft: 10, label: constraint.label, message: `距「${title}」（${constraint.label}）仅剩 10 分钟，准备进入约定状态` });
      }
    }

    function judgeRule(constraint, createdMs) {
      if (!constraint) return null;
      if (constraint.kind === 'sleep_duration') {
        if (sleepFresh && sleepHours >= constraint.minHours) {
          return { verdict: 'pass', reason: `手表实测睡眠 ${sleepHours.toFixed(1)} 小时，自动达标` };
        }
        return null;
      }

      const deadlineMs = computeNextDeadlineMs(constraint, createdMs);
      if (!deadlineMs) return null;

      if (constraint.kind === 'sleep_before') {
        // 1) 手表睡眠记录已覆盖该晚（估算入睡时间落在截止前后 4 小时内）
        if (sleepFresh && sleepHours >= 4 && sleepBedMs > 0 && sleepBedMs >= deadlineMs - 4 * 3600_000 && sleepBedMs <= deadlineMs + 5 * 3600_000) {
          if (sleepBedMs <= deadlineMs + GRACE_MS) {
            return { verdict: 'pass', reason: `手表睡眠铁证：约 ${fmtHM(sleepBedMs)} 入睡（实测 ${sleepHours.toFixed(1)}h），早于 ${constraint.label} 约定` };
          }
          return { verdict: 'fail', reason: `手表检测约 ${fmtHM(sleepBedMs)} 才入睡，错过 ${constraint.label} 约定` };
        }
        // 2) 过点 15 分钟内仍活跃用电脑或刷手机 -> 当场判定超时未休整
        if (nowMs > deadlineMs + GRACE_MS && nowMs <= deadlineMs + 4 * 3600_000) {
          if (mobSec >= 120) {
            return { verdict: 'fail', reason: `📱 检测到过 ${constraint.label} 后仍在刷手机（+${Math.round(mobSec / 60)}分），系统自动判定超时` };
          }
          if (Number(pcIdleSec) < 300) {
            return { verdict: 'fail', reason: `已过 ${constraint.label}（+15分宽限）仍在活跃用机，系统自动判定超时` };
          }
        }
        // 3) 若已跨过次日清晨且无手表睡眠证明，判定超时未完成
        if (nowMs > deadlineMs + 10 * 3600_000) {
          return { verdict: 'fail', reason: `已过 ${constraint.label} 窗口未留下休整铁证，自动判定超时` };
        }
        return null;
      }

      if (constraint.kind === 'wake_by') {
        // 1) 手表苏醒时间戳落在该晨窗口内
        if (sleepFresh && sleepHours >= 3 && sleepWakeMs > 0 && sleepWakeMs >= deadlineMs - 3 * 3600_000 && sleepWakeMs <= deadlineMs + 8 * 3600_000) {
          if (sleepWakeMs <= deadlineMs + GRACE_MS) {
            return { verdict: 'pass', reason: `手表检测 ${fmtHM(sleepWakeMs)} 苏醒（睡满 ${sleepHours.toFixed(1)}h），达成 ${constraint.label} 早起约定` };
          }
          return { verdict: 'fail', reason: `手表检测 ${fmtHM(sleepWakeMs)} 才苏醒，晚于 ${constraint.label} 约定` };
        }
        // 2) 已过早起截止 +15 分钟宽限（且已过 45 分钟或检测到晚起活跃用机）
        if (nowMs > deadlineMs + GRACE_MS && (nowMs > deadlineMs + 45 * 60_000 || Number(pcIdleSec) < 600)) {
          return { verdict: 'fail', reason: `已过 ${constraint.label}（+15分宽限）未达成，系统自动判定超时失败` };
        }
        return null;
      }

      if (constraint.kind === 'deadline_before') {
        if (nowMs > deadlineMs + GRACE_MS) {
          return { verdict: 'fail', reason: `已过截止时间 ${constraint.label} 未完成，系统自动判定超时失败` };
        }
      }
      return null;
    }

    const passed = [];
    const failed = [];
    let dirty = false;

    // 1. 扫描进行中的阶段突破试炼节点（含事前 30/10 分提醒）
    for (const tr of q.trials || []) {
      if (!tr || tr.status === 'cleared') continue;
      for (const st of tr.steps || []) {
        if (!st || st.done || st.failed) continue;
        const constraint = parseTimeConstraint(st.title);
        if (!constraint) continue;
        const createdMs = Date.parse(st.createdAt || tr.createdAt || '') || nowMs;
        const beforeWarn = warnings.length;
        checkPreWarning(st, st.title, constraint, createdMs);
        if (warnings.length > beforeWarn) dirty = true;
        const res = judgeRule(constraint, createdMs);
        if (!res) continue;
        if (res.verdict === 'pass') {
          st.autoVerified = true;
          saveQuests(q);
          const adv = advanceTrialStep(tr.id, st.id, { note: res.reason, remainMin });
          passed.push({ scope: 'trial_step', trialId: tr.id, stepId: st.id, title: st.title, reason: res.reason, rewardExp: adv.rewardExp || 15, rewardMin: adv.rewardMin || 0 });
          return { ok: true, passed, failed, warnings }; // reload-safe single step per tick
        } else if (res.verdict === 'fail') {
          st.failed = true;
          st.failedAt = now.toISOString();
          st.failReason = res.reason;
          st.failCount = (Number(st.failCount) || 0) + 1;
          pushFeed(q, p, `⏰ 试炼节点「${st.title}」自动判定超时失败：${res.reason}（可随时点击重置再战）`, 'system');
          failed.push({ scope: 'trial_step', trialId: tr.id, stepId: st.id, title: st.title, reason: res.reason, failCount: st.failCount });
          dirty = true;
        }
      }
    }

    // 2. 扫描今日日常支线（时间/睡眠规则 + 离屏活动/休整自动裁决）
    const dayStartMs = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0).getTime();
    const offscreenRe = /离开屏幕|活动|散步|放松|闭目|减压|呼吸|拉伸/;
    for (const d of q.daily || []) {
      if (!d || d.status === 'done' || d.status === 'failed' || d.doneDate === today) continue;
      const constraint = parseTimeConstraint(d.title);
      let res = null;
      if (constraint) {
        const createdMs = Math.max(dayStartMs, Date.parse(d.createdAt || '') || dayStartMs);
        const beforeWarn = warnings.length;
        checkPreWarning(d, d.title, constraint, createdMs);
        if (warnings.length > beforeWarn) dirty = true;
        res = judgeRule(constraint, createdMs);
      } else if (offscreenRe.test(String(d.title || ''))) {
        const needMin = Math.max(5, Math.min(30, Number(d.estMin) || 10));
        const dailyCreatedMs = Math.max(dayStartMs, Date.parse(d.createdAt || '') || dayStartMs);
        const postCreateAwaySec = Math.min(effectiveAwaySec, Math.max(0, Math.round((nowMs - dailyCreatedMs) / 1000)));
        if (postCreateAwaySec >= needMin * 60) {
          res = { verdict: 'pass', reason: `${awaySourceTag}：连续离屏休整达 ${Math.round(postCreateAwaySec / 60)} 分钟` };
        }
      }
      if (!res) continue;
      if (res.verdict === 'pass') {
        d.status = 'done';
        d.doneDate = today;
        d.autoVerified = true;
        const rewardExp = Math.max(5, Number(d.rewardExp) || 25);
        const rewardMin = Math.max(0, Number(d.rewardMin) || 10);
        addAttributeExp(d.attrId || 'vitality', rewardExp, `自动裁决日常：${d.title}`, q);
        addCoins(Math.max(8, Math.round(rewardExp * 0.4)));
        pushFeed(q, p, `✓ 自动裁决通过日常「${d.title}」：${res.reason}｜+${rewardExp} EXP · +${rewardMin} 分预算`, 'reward');
        passed.push({ scope: 'daily', id: d.id, title: d.title, reason: res.reason, rewardExp, rewardMin, eventId: `auto_watch_daily:${today}:${d.id}` });
        dirty = true;
      } else if (res.verdict === 'fail') {
        d.status = 'failed';
        d.failReason = res.reason;
        pushFeed(q, p, `⏰ 日常支线「${d.title}」超时未达成：${res.reason}`, 'system');
        failed.push({ scope: 'daily', id: d.id, title: d.title, reason: res.reason });
        dirty = true;
      }
    }

    // 3. 扫描限时奇遇/状态事件（expiresAt 到期自动失败 + 减压缓冲事件必须由“触发后新产生的离屏/回落”才可自动通过，严防待机白刷）
    for (const evt of q.events || []) {
      if (!evt || evt.status !== 'active') continue;
      if (evt.triggerCode === 'high-stress' || offscreenRe.test(String(evt.title || ''))) {
        const needSec = Math.max(3, Number(evt.estMin) || 5) * 60;
        const evtCreatedMs = Date.parse(evt.createdAt || '') || nowMs;
        const elapsedSinceEvtSec = Math.max(0, Math.round((nowMs - evtCreatedMs) / 1000));
        const postEvtAwaySec = Math.min(effectiveAwaySec, elapsedSinceEvtSec);
        const passedReason = postEvtAwaySec >= needSec
          ? `${awaySourceTag}：触发后离屏放松达 ${Math.round(postEvtAwaySec / 60)} 分钟`
          : (evt.triggerCode === 'high-stress' && watchStressCalm && elapsedSinceEvtSec >= 60 ? '⌚ 手表检测到压力与心率已平稳回落' : '');
        if (passedReason) {
          evt.status = 'done';
          evt.autoVerified = true;
          const rewardExp = Math.max(10, Number(evt.rewardExp) || 25);
          const rewardMin = Math.max(0, Number(evt.rewardMin) || 10);
          addAttributeExp(evt.attrId || 'vitality', rewardExp, `自动裁决减压：${evt.title}`, q);
          addCoins(Math.max(8, Math.round(rewardExp * 0.4)));
          pushFeed(q, p, `✓ 自动裁决通过「${evt.title}」：${passedReason}｜+${rewardExp} EXP · +${rewardMin} 分预算`, 'reward');
          passed.push({ scope: 'event', id: evt.id, title: evt.title, reason: passedReason, rewardExp, rewardMin, eventId: `auto_evt:${evt.id}` });
          dirty = true;
          continue;
        }
      }
      const expMs = evt.expiresAt ? Date.parse(evt.expiresAt) : 0;
      if (expMs > 0 && nowMs > expMs) {
        evt.status = 'failed';
        evt.failReason = '限时窗口已过期';
        pushFeed(q, p, `⏰ 限时事件「${evt.title}」已过期失效`, 'system');
        failed.push({ scope: 'event', id: evt.id, title: evt.title, reason: '限时窗口已过期' });
        dirty = true;
      }
    }

    // 4. 扫描绑定了本地文件/目录的主线（无感检测到真实文件编辑自动推进，15 分钟冷却防刷）
    for (const m of q.main || []) {
      if (!m || m.status === 'done' || !m.resumeTarget || /^https?:\/\//i.test(m.resumeTarget)) continue;
      const curMtime = latestMtimeOfTarget(m.resumeTarget);
      if (!curMtime) continue;
      if (!m.lastKnownFileMtimeMs) {
        m.lastKnownFileMtimeMs = curMtime;
        dirty = true;
        continue;
      }
      const lastAutoMs = m.lastFileAutoSettleAt ? (Date.parse(m.lastFileAutoSettleAt) || 0) : 0;
      if (curMtime > m.lastKnownFileMtimeMs && nowMs - lastAutoMs >= 15 * 60_000) {
        m.lastKnownFileMtimeMs = curMtime;
        m.lastFileAutoSettleAt = now.toISOString();
        m.progressCount = (Number(m.progressCount) || 0) + 1;
        m.lastNote = `检测到绑定文件已更新（${fmtHM(curMtime)}）`;
        const rewardExp = 25;
        const rewardCoins = 10;
        addAttributeExp(m.attrId || 'craft', rewardExp, `文件实证推进：${m.title}`, q);
        addCoins(rewardCoins);
        q.artifacts.unshift({
          id: 'art_' + randomUUID().replace(/-/g, '').slice(0, 10),
          questId: m.id,
          questTitle: `无感文件推进：${m.title}`,
          kind: 'main',
          attrId: m.attrId || 'craft',
          evidenceType: 'file_auto',
          trustTier: 'verified',
          trustLabel: '文件变动无感推进',
          note: `监测到绑定产物路径 ${path.basename(m.resumeTarget)} 发生真实编辑，自动记入推进。`,
          estMin: 15,
          rewardExp,
          rewardMin: 0,
          rewardCoins,
          status: 'verified',
          autoSettled: true,
          ts: now.toISOString(),
        });
        pushFeed(q, p, `📄 监测到「${m.title}」绑定文件已更新｜+${rewardExp} EXP · +${rewardCoins} 成长币`, 'reward');
        passed.push({ scope: 'main_file', id: m.id, title: m.title, reason: `绑定文件 ${path.basename(m.resumeTarget)} 真实更新`, rewardExp, rewardMin: 0 });
        dirty = true;
      }
    }

    // 5. 卡顿主线/连败节点自动降阻护航（连续 3 天零推进自动把预估压低至 10 分钟微启动，零愧疚重启）
    const rescues = [];
    for (const m of q.main || []) {
      if (!m || m.status === 'done' || m.rescuedDate === today) continue;
      const refMs = Date.parse(m.updatedAt || m.createdAt || '') || nowMs;
      const daysStalled = Math.floor((nowMs - refMs) / 86400_000);
      if (daysStalled >= 3 && (Number(m.progressCount) || 0) === 0 && (Number(m.estMin) || 25) > 10) {
        m.estMin = 10;
        m.rescuedDate = today;
        m.lastNote = `系统检测到已静置 ${daysStalled} 天，已自动降阻为 10 分钟微启动步，先摸到边就算赢`;
        pushFeed(q, p, `🛟 自动降阻护航：「${m.title}」已静置 ${daysStalled} 天，系统自动将起步门槛降至 10 分钟`, 'system');
        rescues.push({ scope: 'main', id: m.id, title: m.title, daysStalled });
        dirty = true;
      }
    }

    if (dirty) saveQuests(q);
    return { ok: true, passed, failed, warnings, rescues };
  }

  // 浏览器深度阅读自动萃取（Passive Knowledge Capture）：同一学习页深度停留 >= 12 分钟自动沉淀为知识星图与 FSRS 留档
  function capturePassiveStudy({ title = '', url = '', tags = [], dwellMin = 12 } = {}) {
    const cleanTitle = String(title || '').trim().slice(0, 60);
    if (!cleanTitle) return { ok: false, error: 'missing title' };
    const q = loadQuests();
    const p = loadProfile();
    const today = ymd(nowFn());
    const cleanUrl = String(url || '').trim().slice(0, 240);
    const dup = (q.artifacts || []).some((a) => a && a.evidenceType === 'passive_study' && a.ts && ymd(new Date(a.ts)) === today && (a.resumeTarget === cleanUrl || a.questTitle.includes(cleanTitle.slice(0, 20))));
    if (dup) return { ok: true, duplicate: true };

    const tagStr = Array.isArray(tags) && tags.length ? tags.slice(0, 5).join('、') : '';
    const attrId = inferBestAttribute(`${cleanTitle} ${tagStr}`);
    const rewardExp = 15;
    const rewardCoins = 8;
    const attrResult = addAttributeExp(attrId, rewardExp, `深度阅读自动萃取：${cleanTitle}`, q);
    const totalCoins = addCoins(rewardCoins);
    const artifact = {
      id: 'art_' + randomUUID().replace(/-/g, '').slice(0, 10),
      questId: `passive_${today}`,
      questTitle: `深读留档：${cleanTitle}`,
      kind: 'main',
      attrId,
      evidenceType: 'passive_study',
      trustTier: 'verified',
      trustLabel: '深度阅读自动萃取',
      note: `深度研读「${cleanTitle}」达 ${Math.round(Number(dwellMin) || 12)} 分钟${tagStr ? `（核心概念：${tagStr}）` : ''}，已自动收录进知识星图与 FSRS 复习池。`,
      resumeTarget: cleanUrl,
      estMin: Math.round(Number(dwellMin) || 12),
      durationMin: Math.round(Number(dwellMin) || 12),
      rewardExp,
      rewardMin: 0,
      rewardCoins,
      status: 'verified',
      autoSettled: true,
      memoryStability: 2,
      ts: nowFn().toISOString(),
    };
    q.artifacts.unshift(artifact);
    pushFeed(q, p, `📚 深度阅读自动萃取「${cleanTitle}」入知识星图｜+${rewardExp} EXP · +${rewardCoins} 成长币`, 'reward');
    saveQuests(q);
    return { ok: true, artifact, rewardExp, rewardCoins, coins: totalCoins, attrResult };
  }

  // 每日限时奇遇任务（结合宿主当前体征与短板属性，每天最多触发 1 次，保持稀有惊喜感）
  function rollEncounter({ vitalState = null } = {}) {
    const q = loadQuests();
    const p = loadProfile();
    const today = ymd(nowFn());
    const existing = (q.events || []).find((e) => e.isEncounter && e.date === today);
    if (existing) return { ok: true, alreadyTriggered: true, event: existing };

    const attrs = p.attributes || [];
    // 优先针对当前最薄弱（exp 最低）的成长维度派发奇遇，帮宿主补齐短板
    const weakest = attrs.slice().sort((a, b) => (a.exp || 0) - (b.exp || 0))[0] || { id: 'focus', name: '专注力' };
    const vCode = (vitalState && vitalState.code) || 'steady';
    const lowMode = vCode === 'low-energy' || vCode === 'high-stress';

    const pool = lowMode
      ? [
          {
            title: `奇遇 · 低耗呼吸重置：远离屏幕闭目放松 5 分钟`,
            desc: `系统检测到当前状态偏紧绷，完成即可恢复节奏并获额外精力经验`,
            attrId: attrs.find((a) => a.id === 'vitality') ? 'vitality' : weakest.id,
            estMin: 5,
            rewardMin: 12,
            rewardExp: 35,
          },
          {
            title: `奇遇 · 轻量补短板：为「${weakest.name}」推进 10 分钟并留 1 句笔记`,
            desc: `当前「${weakest.name}」相对落后，10 分钟即可拉开新进度`,
            attrId: weakest.id,
            estMin: 10,
            rewardMin: 15,
            rewardExp: 45,
          },
        ]
      : [
          {
            title: `奇遇 · 闪电突破：专注推进「${weakest.name}」15 分钟并做 1 句总结`,
            desc: `系统捕捉到你的短板维度「${weakest.name}」，完成可享高额经验补强`,
            attrId: weakest.id,
            estMin: 15,
            rewardMin: 18,
            rewardExp: 55,
          },
          {
            title: `奇遇 · 费曼时刻：挑一个刚学过的概念，用大白话写清核心原理`,
            desc: `能讲清楚才算真正掌握，完成后结算高额输出经验与预算`,
            attrId: attrs.find((a) => a.id === 'output') ? 'output' : weakest.id,
            estMin: 10,
            rewardMin: 15,
            rewardExp: 50,
          },
        ];

    const pick = pool[Math.floor(Math.random() * pool.length)];
    const evt = {
      id: `enc_${today}_${randomUUID().replace(/-/g, '').slice(0, 6)}`,
      kind: 'event',
      isEncounter: true,
      triggerCode: 'encounter',
      date: today,
      ...pick,
      status: 'active',
      expiresAt: new Date(nowFn().getTime() + 2 * 3600_000).toISOString(),
      createdAt: nowFn().toISOString(),
    };
    q.events.unshift(evt);
    pushFeed(q, p, `触发今日限定奇遇「${evt.title}」（2 小时内有效）`, 'event');
    saveQuests(q);
    return { ok: true, alreadyTriggered: false, event: evt };
  }

  function buildHostOverview(profile, hostLevel, hostTitle, insights) {
    const attrs = profile.attributes || [];
    const totalExp = attrs.reduce((s, a) => s + (Number(a.exp) || 0), 0);
    const sorted = attrs.slice().sort((a, b) => (b.exp || 0) - (a.exp || 0));
    const strongest = sorted[0] || null;
    const weakest = sorted[sorted.length - 1] || null;
    const nextRealmGap = hostTitle && hostTitle.nextMin ? Math.max(1, hostTitle.nextMin - hostLevel) : 0;
    return {
      totalExp,
      realm: hostTitle ? hostTitle.name : '初醒宿主',
      realmMark: hostTitle ? hostTitle.mark : 'Ⅰ',
      nextRealm: hostTitle ? hostTitle.nextName : null,
      nextRealmGap,
      strongest: strongest ? { id: strongest.id, name: strongest.name, level: strongest.level } : null,
      weakest: weakest ? { id: weakest.id, name: weakest.name, level: weakest.level } : null,
      streak: (insights && insights.streak) || 0,
      totalArtifacts: (insights && insights.totalArtifacts) || 0,
    };
  }

  function buildDailyBriefing(quests, profile, vitalState, quotaSummary, insights, extra = {}) {
    const now = nowFn();
    const hour = now.getHours();
    const today = ymd(now);
    const records = quests.artifacts.filter(a => a.status === 'verified' && a.ts && ymd(new Date(a.ts)) === today);
    const todayArtifacts = records.filter(a => !isAutomaticRecord(a));
    const autoCount = records.length - todayArtifacts.length;
    const mainTop = (quests.main || [])[0] || null;
    const remainMin = quotaSummary && quotaSummary.remainMin != null ? quotaSummary.remainMin : null;
    const vCode = (vitalState && vitalState.code) || 'unavailable';
    const style = (profile && profile.persona && profile.persona.style) || 'calm-copilot';
    const prefix = personaPrefix(profile);
    const dopa = extra.dopamineBaseline;
    const rel = extra.relapseRadar;
    const chrono = extra.chronobiology;
    const arch = extra.archetype;

    let phase = 'day';
    let heading = '系统推进简报';
    if (hour >= 5 && hour < 12) {
      phase = 'morning';
      heading = '晨间启动协议';
    } else if (hour >= 19 || hour < 5) {
      phase = 'evening';
      heading = hour < 5 ? '夜间轻量复盘' : '晚间收官复盘';
    }

    const stateTag = rel && rel.level === 'critical'
      ? `心魔风险 ${rel.hazardScore}%，先稳住呼吸再行动。`
      : (dopa && !dopa.insufficientData && dopa.score >= 85
        ? `行为节律估分 ${dopa.score}/100（${dopa.label}，非生理测量）${chrono && chrono.isGoldenNow ? '，正值黄金窗' : ''}。`
        : (arch ? `流派「${arch.name}」运转平稳。` : ''));

    let body = '';
    if (style === 'sharp-coach') {
      if (todayArtifacts.length > 0) {
        body = `${prefix} ${stateTag}今日已拿下 ${todayArtifacts.length} 条实证产出${remainMin != null ? `，余量 ${remainMin} 分` : ''}。别松懈，趁势推进下一段。`;
      } else {
        body = `${prefix} ${stateTag}${mainTop ? `别在入口犹豫，立刻开启「${mainTop.title}」拿下今天第一条战果。` : '先立下今天最硬核的一条主线。'}`;
      }
    } else if (style === 'warm-partner') {
      if (todayArtifacts.length > 0) {
        body = `${prefix} ${stateTag}今天已经稳稳留下 ${todayArtifacts.length} 条真实进展${remainMin != null ? `，娱乐余量 ${remainMin} 分` : ''}，节奏很好，记得按约定安心休息。`;
      } else {
        body = `${prefix} ${stateTag}${mainTop ? `今天从轻松的 10–15 分钟起步就好，先陪你推一推「${mainTop.title}」。` : '不用追求完美，先挑一件小事慢慢进入状态。'}`;
      }
    } else if (phase === 'morning') {
      const vitalHint = vCode === 'low-energy'
        ? `检测到睡眠偏少，建议先用 15 分钟低阻力起步。`
        : (vCode === 'optimal' ? `体征充沛，适合直接攻坚核心主线。` : stateTag || `新的一天已就绪。`);
      body = `${prefix} ${vitalHint}${mainTop ? '建议先开始一轮专注，拆出第一步。' : '先设定今天最重要的一件小事。'}`;
    } else if (phase === 'evening') {
      body = todayArtifacts.length > 0
        ? `${prefix} ${stateTag}今日已留下 ${todayArtifacts.length} 条真实成长成果${remainMin != null ? `，当前娱乐余量 ${remainMin} 分` : ''}。可按约定放心休息，或生成战报卡收官。`
        : hour < 5
          ? `${prefix} ${stateTag}夜深了，今天暂未留下成长成果。若还在推进，只做一个 10 分钟微步即可；也可以先休息，醒来后再继续。`
          : `${prefix} ${stateTag}今晚尚未留下成长成果${mainTop ? `，花 10 分钟推进「${mainTop.title}」即可保住连击（当前 ${insights.streak || 0} 天）` : ''}。`;
    } else {
      body = todayArtifacts.length > 0
        ? `${prefix} ${stateTag}今日留下 ${todayArtifacts.length} 条成果，近 7 日节奏 ${insights.activeDays7 || 0}/7 天${remainMin != null ? `，余量 ${remainMin} 分` : ''}。`
        : `${prefix} ${stateTag}${mainTop ? '今日主线待启动，开始专注后将同步手表倒计时。' : '今日尚未设定主线，可先点击「新主线」设定今日目标。'}`;
    }

    return {
      phase,
      heading,
      body: autoCount ? `今日自动记录 ${autoCount} 条。${body}` : body,
      autoCount,
      todayCount: todayArtifacts.length,
      date: today,
    };
  }

  function getDashboard({ vitalState = null, quotaSummary = null, attentionCoherence = null, studyPage = null } = {}) {
    if (vitalState) syncVitalEvents(vitalState);
    const profile = loadProfile();
    const quests = loadQuests();
    // 技能生锈预警（Arthur 1998 技能衰减模型）：计算每个属性距上次真实演练的天数
    const nowMs = nowFn().getTime();
    const lastPracticeMs = {};
    for (const a of quests.artifacts || []) {
      if (!a || a.status === 'revoked' || a.status === 'dismissed' || !a.attrId || !a.ts) continue;
      const ms = Date.parse(a.ts);
      if (Number.isFinite(ms) && (!lastPracticeMs[a.attrId] || ms > lastPracticeMs[a.attrId])) {
        lastPracticeMs[a.attrId] = ms;
      }
    }
    profile.attributes = (profile.attributes || []).map((a) => {
      const lastMs = lastPracticeMs[a.id] || 0;
      const daysSincePractice = lastMs > 0 ? Math.max(0, Math.floor((nowMs - lastMs) / 86400_000)) : null;
      const rusty = daysSincePractice !== null && daysSincePractice >= 7 && (Number(a.exp) || 0) > 0;
      return {
        ...a,
        dreyfusStage: dreyfusStageOf(a.level || 1),
        daysSincePractice,
        rusty,
      };
    });
    const totalAttrLevel = profile.attributes.reduce((s, a) => s + (a.level || 1), 0);
    const hostLevel = Math.max(1, Math.floor(totalAttrLevel / Math.max(1, profile.attributes.length)));
    const hostTitle = hostTitleOf(hostLevel);
    const insights = computeInsights(quests, profile);
    const flowChannel = computeFlowChannel(quests, vitalState, insights, profile.genome);
    const chronobiology = computeChronobiology(quests, quests.activeSession);
    const telemetry = computeSystemTelemetry(quests, profile, insights);
    const knowledgeGraph = buildKnowledgeGraph(quests);
    const forecast = computeForecast(quests, profile, insights, hostLevel, hostTitle);
    const strategy = computeLearningStrategy(quests, profile);
    const recallCard = pickRecallCard(quests);
    const readiness = computeReadinessScore({ vitalState, chronobiology, attentionCoherence, quests });
    const calibration = computeCalibration(quests);
    const todayKey = ymd(nowFn());
    const todayAutoStats = {
      ambientBlocks: (quests.artifacts || []).filter((a) => a && a.autoSettled && a.ts && ymd(new Date(a.ts)) === todayKey).length,
      doneDailies: (quests.daily || []).filter((d) => d && (d.status === 'done' || d.doneDate === todayKey)).length,
      protocolHitsToday: (quests.protocols || []).filter((pr) => pr && pr.lastHitDate === todayKey).length,
    };
    const dormancy = computeDormancy(quests);
    const activeBuffs = computeActiveBuffs({ chronobiology, attentionCoherence, readiness, flowChannel, todayAutoStats, insights });
    if (dormancy.dormant) {
      activeBuffs.dormant = true;
      activeBuffs.expMultiplier = 1;
      activeBuffs.multiplier = 1;
      activeBuffs.totalBonusPct = 0;
      activeBuffs.dormantReason = dormancy.message;
    }
    const trajectorySandbox = computeTrajectorySandbox({ quests, profile, hostLevel, hostTitle, nowMs });
    const epiphanyBridges = computeEpiphanyBridges({ quests, profile, knowledgeGraph });
    const relapseRadar = computeRelapseRadar({ now: nowFn(), readiness, attentionCoherence, chronobiology, dormancy, insights, genome: profile.genome });
    const hiddenQuest = computeHiddenQuest({ profile, quests, dormancy, epiphanyBridges, chronobiology, today: todayKey });
    const archetype = computeHostArchetype({ profile, quests, chronobiology, insights });
    const cognitiveFingerprint = computeCognitiveFingerprint({ quests, profile, calibration, chronobiology, insights });
    const dopamineBaseline = computeDopamineBaseline({ quotaSummary, attentionCoherence, todayAutoStats, quests, today: todayKey });
    const agenda = partner?.next(quests);
    const match = profile.rules.autopilot !== false && focusTarget(quests.main, studyPage?.url ?? '', studyPage?.title ?? '');
    const planned = agenda?.selected;
    const target = planned || match;
    const nextTask = target?.task || quests.main.find(t => !t.doneToday && (!t.status || t.status === 'active') && t.id !== 'main_default_1');
    const conflict = Boolean(planned && match && match.task.id !== planned.task.id);
    const canAutoStart = !agenda?.rest && !conflict && match && (!planned ||
      (planned.basis !== 'upcoming' && match.basis !== 'only'));
    if (target && (!Number.isInteger(target.task.estMin) || target.task.estMin < 1 || target.task.estMin > 180)) {
      throw new TypeError('invalid focus task duration');
    }
    const nextBestAction = computeNextBestAction({
      quests: nextTask ? { ...quests, main: [nextTask] } : quests,
      vitalState,
      flowChannel,
      chronobiology,
      forecast,
      recallCard,
      attentionCoherence,
      relapseRadar,
      dormancy,
      dopamineBaseline,
      hiddenQuest,
    });
    const hostOverview = buildHostOverview(profile, hostLevel, hostTitle, insights);
    const dailyBriefing = buildDailyBriefing(quests, profile, vitalState, quotaSummary, insights, {
      archetype,
      dopamineBaseline,
      relapseRadar,
      chronobiology,
    });

    // 实时结算 3.0 里程碑徽章，新解锁自动写入系统播报
    const unlockedSet = new Set(Array.isArray(profile.unlockedMilestones) ? profile.unlockedMilestones : []);
    const ctx = { profile, quests, artifacts: quests.artifacts || [], insights };
    const perks = evaluatePerks(ctx);
    const masteryMult = masteryMultiplier(perks.some((perk) => perk.id === 'feynman-eye' && perk.active));
    const rewardRules = {
      budgetSoftCapMin: effectiveBudgetSoftCap(profile.rules?.budgetSoftCapMin),
      masteryBudgetMultiplier: masteryMult,
      masteryExpMultiplier: masteryMult,
      flowExpMultiplier: perks.some((perk) => perk.id === 'flow-resonance' && perk.active) ? 1.1 : 1,
      optimalWindowExpMultiplier: 1.25,
      verifiedBudgetMultiplier: 1,
      selfReport: { budgetMultiplier: 0, expMultiplier: 0.2 },
      critical: { chance: 0.22, expMultiplier: 1.5, bonusCoins: 15 },
      overflowCoinsPerMinute: 2,
    };
    let newlyUnlocked = false;
    const milestones = MILESTONES.map((m) => {
      const done = unlockedSet.has(m.id) || !!m.check(ctx);
      if (done && !unlockedSet.has(m.id)) {
        unlockedSet.add(m.id);
        newlyUnlocked = true;
        pushFeed(quests, profile, `解锁里程碑「${m.icon} ${m.name}」—— ${m.desc}`, 'levelup');
      }
      return { id: m.id, icon: m.icon, name: m.name, desc: m.desc, unlocked: done };
    });
    // 境界突破自动铭刻编年史（首轮记录基线，后续每次晋升新境界永久铭刻）
    let realmChanged = false;
    const prevRealm = String(profile.lastRealmName || '');
    if (hostTitle && hostTitle.name && prevRealm !== hostTitle.name) {
      if (prevRealm) {
        recordChronicle(
          quests,
          `境界突破：晋升「${hostTitle.mark} ${hostTitle.name}」`,
          `宿主综合等级达到 Lv.${hostLevel}，跨入「${hostTitle.name}」新阶段`,
          'realm'
        );
        pushFeed(quests, profile, `境界突破！宿主晋升至「${hostTitle.mark} ${hostTitle.name}」（Lv.${hostLevel}）`, 'levelup');
      }
      profile.lastRealmName = hostTitle.name;
      realmChanged = true;
    }

    if (newlyUnlocked || realmChanged) {
      if (newlyUnlocked) profile.unlockedMilestones = [...unlockedSet];
      saveProfile(profile);
      saveQuests(quests);
    }

    return {
      ok: true,
      hostLevel,
      hostTitle,
      hostOverview,
      flowChannel,
      chronobiology,
      telemetry,
      knowledgeGraph,
      forecast,
      strategy,
      readiness,
      calibration,
      activeBuffs,
      dormancy,
      reentry: { available: dormancy.dormant, taskMinutes: 10, reason: dormancy.message },
      rewardRules,
      trajectorySandbox,
      epiphanyBridges,
      relapseRadar,
      hiddenQuest,
      archetype,
      cognitiveFingerprint,
      dopamineBaseline,
      coins: Math.max(0, Math.round(Number(profile.coins) || 0)),
      budgetSoftCapMin: (profile.rules && profile.rules.budgetSoftCapMin) || 180,
      shop: quests.shop || [],
      shopLog: (quests.shopLog || []).slice(0, 15),
      todayAutoStats,
      nextBestAction,
      focusPlan: canAutoStart ? {
        questId: target.task.id, basis: match.basis,
        durationMin: Math.min(target.task.estMin, nextBestAction.action === 'start_main'
          ? nextBestAction.durationMin : flowChannel.recommendedMin),
      } : null,
      insights,
      dailyBriefing,
      perks,
      milestones,
      protocols: quests.protocols || [],
      profile,
      vitalState: vitalState || { code: 'unavailable', label: '未接入体征', reason: '', suggestion: '' },
      quota: quotaSummary || null,
      quests: {
        date: quests.date,
        nextTaskId: nextTask?.id,
        agenda: agenda ? {day:agenda.day, revision:agenda.revision, conflict, rest:agenda.rest,
          basis:planned?.basis, start:planned?.slot?.start, end:planned?.slot?.end} : null,
        main: quests.main,
        daily: quests.daily,
        events: quests.events,
      },
      trials: quests.trials || [],
      trialMatches: (quests.trialMatches || []).filter((match) => match.status === 'pending'),
      trialMatchesHistory: quests.trialMatches || [],
      chronicle: (quests.chronicle || []).slice(0, 30),
      genome: profile.genome || DEFAULT_PROFILE.genome,
      evolutions: (quests.evolutions || []).slice(0, 15),
      activeSession: quests.activeSession || null,
      recallCard,
      artifacts: quests.artifacts || [],
      recentArtifacts: quests.artifacts.slice(0, 8).map((a) => ({
        ...a,
        title: a.title || a.questTitle || '',
        at: a.at || a.ts || '',
      })),
      feed: quests.feed.slice(0, 12),
      personaPresets: Object.values(PERSONA_PRESETS),
      systemTemplates: Object.values(SYSTEM_TEMPLATES),
    };
  }

  return {
    getProfile,
    updateProfile,
    awaken,
    exportTemplate,
    importTemplate,
    resetGrowthData,
    exportBundle,
    exportMarkdownAlmanac,
    addAttributeExp,
    syncVitalEvents,
    rollEncounter,
    createTrial,
    advanceTrialStep,
    resolveTrialMatch,
    resetTrialStep,
    deleteTrial,
    adjudicateTimedGoals,
    capturePassiveStudy,
    inscribeDailyChronicle,
    addProtocol,
    triggerProtocol,
    deleteProtocol,
    autoForgeDistractionProtocol,
    addShopItem,
    deleteShopItem,
    redeemShopItem,
    quickRecharge,
    completeEpiphanyBridge,
    acceptHiddenQuest,
    computeBudgetOverflow,
    computeDormancy,
    retrieveRelatedMemories,
    inferBestAttribute,
    createQuest,
    createReentryQuest,
    updateQuest,
    deleteQuest,
    restoreQuest,
    reorderMain,
    startSession,
    pauseSession,
    resumeSession,
    clearSession,
    settleSession,
    settleExpiredSession,
    recordFeynmanPass,
    consumeFeynmanPass,
    completeQuest,
    revokeArtifact,
    completeRecall,
    linkArtifactTransfer,
    recordFrictionTag,
    recordRealWorldFeedback,
    getGrowthQualitySummary,
    recordDelayedCapabilityCheck,
    getCapabilitySummary,
    getFsrsShadowReport,
    completeNeuralReset,
    settleAmbientBlock,
    settleGitCommit,
    autoCompleteDailies,
    autoReplenishMainQuest,
    evolveSystem,
    upsertExternalArtifact,
    dismissExternalArtifact,
    setArtifactQuiz,
    recordArtifactMissedCheckpoints,
    setArtifactObsidianLink,
    searchArtifacts,
    resolveReview,
    getDashboard,
    partner,
    loadQuests,
  };
}
