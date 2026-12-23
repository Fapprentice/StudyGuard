// A fresh synthetic input for a user's own checker. No access to the user's
// workbook, clipboard contents, project storage or artifact/reward machinery.
export function deliverySample(seed) {
  if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff) throw new TypeError('Invalid sample seed');
  let n = seed;
  const draw = limit => {
    n = (Math.imul(1664525, n) + 1013904223) >>> 0;
    return Math.floor(n / 4294967296 * limit);
  };
  const values = [14, 15, 30, 31, 16 + draw(14), 1 + draw(13), 32 + draw(20), draw(2) ? 14 : 31];
  for (let i = values.length - 1; i > 0; i--) {
    const j = draw(i + 1);
    [values[i], values[j]] = [values[j], values[i]];
  }
  const prefix = 'D' + seed.toString(36).toUpperCase().padStart(7, '0');
  const rows = values.map((minutes, i) => ({ id: prefix + '-' + (i + 1), minutes }));
  return { seed, rows, csv: ['row_id,minutes', ...rows.map(r => r.id + ',' + r.minutes)].join('\r\n') };
}

export function compareDelivery(sample, text) {
  if (typeof text !== 'string' || !text.trim() || text.length > 500) {
    return { error: '请只填本批的异常行编号，最多 500 字。若没有输出，填“无”。' };
  }
  const ids = text.trim() === '无' ? [] : text.trim().toUpperCase().split(/[\s,，、;；]+/).filter(Boolean);
  const known = new Set(sample.rows.map(r => r.id));
  if ((!ids.length && text.trim() !== '无') || ids.some(id => !known.has(id))) {
    return { error: '编号不属于本批。请只粘贴当前样例的 row_id，不含表头、时长、公式或真实数据。' };
  }
  const supplied = new Set(ids);
  if (supplied.size !== ids.length) return { error: '有重复编号。请检查是否重复输出了同一行。' };
  const outside = r => r.minutes < 15 || r.minutes > 30;
  const missed = sample.rows.filter(r => outside(r) && !supplied.has(r.id));
  const extra = sample.rows.filter(r => !outside(r) && supplied.has(r.id));
  return { matches: !missed.length && !extra.length, missed, extra };
}

export const DELIVERY_VERSION = 'delivery-15-30-v1';

// The reference identifies a fixed exercise template, never a verified learner
// artifact. Plans are built locally on both sides; answers stay in the page.
export function logicProjectPlan(track) {
  if (track === 'transfer') return {
    ref: 'logic-bounds:v1:transfer',
    title: '做一个配送时长异常检查器',
    milestones: [
      '新建模拟配送表，填入 14、15、22、30、31 分钟；先手标超出 15 至 30 分钟的记录。',
      '写一条可复用的判断公式，用手标结果核对，特别检查 15 和 30。',
      '换成自拟的上下限和新数据复测，把公式、错例和适用范围整理成一页说明。'
    ]
  };
  if (track === 'practice') return {
    ref: 'logic-bounds:v1:practice',
    title: '做一张越界判断练习卡',
    milestones: [
      '在纸上写下模拟库存 4、5、8、9，圈出不在 5 至 8 件范围内的数量。',
      '写一句判断规则，解释为什么等于上下限不算越界，再自编两个数检验。'
    ]
  };
  // Keep the existing project wire contract; the template namespace separates
  // expression and logic projects, including retries after a restart.
  if (track === 'express-transfer') return {
    ref: 'express-guide:v1:transfer',
    title: '写一份三句话的新手指南',
    milestones: [
      '选一个熟悉的功能，不看例句，写清当前状态、下一步动作和成功标志。',
      '在模拟场景中按文字逐句复走，补上遗漏条件，保留修改前后的指南。无需发布或发送。'
    ]
  };
  if (track === 'express-practice') return {
    ref: 'express-guide:v1:practice',
    title: '把一条提示改成三句说明',
    milestones: [
      '模拟提示：文件过大，压缩后再上传，显示“上传完成”才成功。圈出三个关键信息。',
      '不照抄原文，分别写一句现状、动作和成功标志，核对有没有多作承诺。无需实际上传。'
    ]
  };
  return null;
}

// Local, stateless adapter. Supply fresh consent and a buildStrengthHypotheses
// entry on each call. Inputs must come from the trusted local evaluator, not UI
// assertions. Does not update scoring, quests, profile, or existing receipts.
const clean = x => typeof x === 'string' ? x.trim() : '';
const levels = ['independent', 'ai_hint', 'ai_collab', 'ai_generated'];
const allowed = (h, consent) => consent === true && clean(h?.id) &&
  ['active', 'exploring'].includes(h.status) && h.userCorrection?.action !== 'not_my_strength';

export function offerTrial({ consent, hypothesis: h, reason, challenge, transfer, criterion } = {}) {
  if (!allowed(h, consent)) return null;
  const first = clean(challenge) || clean(h.nextExperiment);
  const second = clean(transfer);
  if (!first || !second || first === second || !clean(criterion) || !clean(reason)) return null;
  const sourceIds = Array.isArray(h.evidence)
    ? [...new Set(h.evidence.map(a => clean(a?.id)).filter(Boolean))] : [];
  return {
    strengthId: clean(h.id), sourceIds, reason: clean(reason), criterion: clean(criterion),
    challenge: first, transfer: second, phase: 'offer', attempts: [],
    support: sourceIds.length ? 'candidate' : 'no_evidence', wantsMore: null,
    choices: ['try', 'skip']
  };
}

// A skipped offer or withdrawn permission produces no further suggestion.
// "supported" means evidence for THIS criterion in this pair only, never a trait.
export function advanceTrial(state, { consent, hypothesis: h, action, artifact, check } = {}) {
  if (!state || !allowed(h, consent) || clean(h.id) !== state.strengthId) return null;
  if (!state.choices.includes(action)) throw new RangeError('Action not offered');
  if (action === 'skip' || action === 'stop' || action === 'continue') {
    return { ...state, phase: 'closed', choices: [], suggestion: null,
      wantsMore: action === 'skip' ? null : action === 'continue' };
  }
  if (action === 'try' || action === 'try_transfer') {
    return { ...state, suggestion: null, phase: action === 'try' ? 'challenge' : 'transfer',
      choices: ['record', 'skip'] };
  }
  const artifactId = clean(artifact?.id);
  if (!artifactId || artifact.status !== 'verified' || state.sourceIds.includes(artifactId) ||
      state.attempts.some(a => a.artifactId === artifactId)) {
    throw new TypeError('Expected a fresh verified work sample');
  }
  if (check?.artifactId !== artifactId || check.task !== state[state.phase] ||
      check.criterion !== state.criterion || typeof check.passed !== 'boolean') {
    throw new TypeError('Missing or mismatched task evaluation');
  }
  const assistanceLevel = levels.includes(artifact.assistanceLevel) ? artifact.assistanceLevel : 'unknown';
  const attempt = {
    task: check.task, artifactId, assistanceLevel, passed: check.passed,
    unfamiliar: check.unfamiliar === true, comparable: check.comparable === true,
    independent: assistanceLevel === 'independent' && check.hintsUsed === false,
    hintsUsed: typeof check.hintsUsed === 'boolean' ? check.hintsUsed : null
  };
  const transfer = state.phase === 'transfer';
  const supported = transfer && state.attempts[0]?.passed === true && attempt.passed &&
    attempt.independent && attempt.comparable && attempt.unfamiliar;
  const observed = attempt.passed && assistanceLevel !== 'ai_generated';
  const suggestTransfer = !transfer && observed;
  return {
    ...state, attempts: [...state.attempts, attempt],
    support: supported ? 'supported' : observed ? 'candidate' : state.support,
    suggestion: suggestTransfer ? state.transfer : supported
      ? '自选一个真实案例，独立应用同一方法并解释边界。'
      : '先选一个熟悉的例子，按同一标准再试一次，按需使用提示。',
    phase: suggestTransfer ? 'review' : 'reflection',
    choices: suggestTransfer ? ['try_transfer', 'stop'] : ['continue', 'stop']
  };
}
