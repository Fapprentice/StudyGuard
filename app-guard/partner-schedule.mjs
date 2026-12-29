import { randomUUID } from 'node:crypto';
import { dayOf } from './validtime.mjs';
import { clock, inspectUndo, planSwap, validateScheduleAuth, validateSlots } from './day-plan.mjs';

const KEY = 'partner:schedule';

function emptyState() {
  return {
    seq: 0,
    authVersion: 0,
    auth: null,
    proposal: null,
    receipts: [],
    blocked: {day: null, signatures: []},
  };
}

export function createSchedule(store, view, debate, internals, nowFn = Date.now) {
  const readState = () => store.getJson(KEY) || emptyState();

  function persist(state, action, meta = {}) {
    state.seq++;
    store.setJson(KEY, state);
    store.appendEvent('schedule.' + action, {at: nowFn(), seq: state.seq, ...meta});
  }

  function reset(wipeAll = false) {
    if (wipeAll) {
      store.deleteKey(KEY);
      return;
    }
    const state = readState();
    if (!state.auth && !state.proposal) return;
    state.auth = null;
    state.proposal = null;
    state.authVersion++;
    state.blocked = {day: null, signatures: []};
    persist(state, 'reset');
  }

  function invalidatePending(reason) {
    const state = readState();
    if (!state.proposal) return false;
    const id = state.proposal.id;
    state.proposal = null;
    persist(state, 'invalidated', {proposalId: id, reason});
    return true;
  }

  function pruneDay(state, day) {
    if (state.blocked.day !== day) state.blocked = {day, signatures: []};
    if (state.proposal && state.proposal.day !== day) state.proposal = null;
  }

  function todayReceiptsOf(state, day) {
    return state.receipts.filter(r => r.day === day);
  }

  function evaluate(info, quests, state, candidateAuth, now) {
    const locked = info.locked || [];
    const freeze = debate.freezeStatus(info.day);
    const auth = candidateAuth !== undefined ? candidateAuth : state.auth;
    const blockedSignatures = state.blocked.day === info.day ? state.blocked.signatures : [];
    return planSwap({
      plan: info.plan,
      card: info.card,
      quests,
      locked,
      auth,
      proof: info.proof,
      now,
      debateFrozen: freeze.frozen,
      todayReceipts: todayReceiptsOf(state, info.day),
      blockedSignatures,
    });
  }

  function applySwapTx(info, quests, state, planResult, {auto, proposalId}) {
    const now = nowFn();
    const {day, card} = info;
    const locked = info.locked || [];
    const before = planResult.before.map(s => ({...s}));
    const after = validateSlots(planResult.after, info.plan.slots, card, quests, locked, now);
    const nextRevision = internals.commitSlots(day, card, after);
    const receipt = {
      id: randomUUID(),
      proposalId: proposalId || randomUUID(),
      day,
      cardVersion: card.version,
      authVersion: state.authVersion,
      beforeRevision: info.revision,
      afterRevision: nextRevision,
      signature: planResult.signature,
      shiftMin: planResult.shiftMin,
      auto: Boolean(auto),
      status: 'applied',
      appliedAt: now,
      undoneAt: null,
      before,
      after,
      fromTitle: planResult.fromTitle,
      toTitle: planResult.toTitle,
      summary: planResult.summary,
      basis: `${card.title} v${card.version} 预算 ${card.budgetMin} 分钟已用尽（可核对至少 ${info.proof.usedSec} 秒，0 条回执），命中授权 v${state.authVersion}`,
    };
    state.proposal = null;
    state.receipts = [...state.receipts.slice(-19), receipt];
    persist(state, auto ? 'auto_applied' : 'confirmed', {
      receiptId: receipt.id,
      proposalId: receipt.proposalId,
      authVersion: state.authVersion,
      beforeRevision: info.revision,
      afterRevision: nextRevision,
    });
    return receipt;
  }

  function snapshot(info, quests, allowed, state) {
    const now = nowFn();
    const safe = allowed === true && !quests.activeSession &&
      !info.card.rest.some(r => clock(info.day, r.start) <= now && now < clock(info.day, r.end));
    const sim = state.auth ? evaluate(info, quests, state, state.auth, now) : null;
    const proposal = state.proposal && state.proposal.day === info.day &&
      state.proposal.cardVersion === info.card.version &&
      state.proposal.authVersion === state.authVersion &&
      state.proposal.planRevision === info.revision &&
      now < state.proposal.expiresAt &&
      sim?.feasible && sim.signature === state.proposal.signature
      ? state.proposal
      : null;
    const recentReceipts = state.receipts.slice(-5).map(r => ({
      ...r,
      undo: inspectUndo({receipt: r, plan: info.plan, info, quests, locked: info.locked || [], now}),
    }));
    const todayReceipts = recentReceipts.filter(r => r.day === info.day);
    return {
      active: true,
      day: info.day,
      revision: info.revision,
      seq: state.seq,
      authVersion: state.authVersion,
      auth: state.auth,
      safe,
      debateFrozen: debate.freezeStatus(info.day),
      simulation: sim,
      proposal,
      receipts: recentReceipts,
      todayReceipts,
    };
  }

  function scan(quests, allowed) {
    const currentState = readState();
    if (!currentState.auth?.enabled || currentState.auth.revokedAt) return false;
    return store.transaction(() => {
      const info = view(quests);
      if (!info.active) {
        reset(false);
        return true;
      }
      const now = nowFn();
      const state = readState();
      pruneDay(state, info.day);
      const safe = allowed === true && !quests.activeSession &&
        !info.card.rest.some(r => clock(info.day, r.start) <= now && now < clock(info.day, r.end));
      const res = evaluate(info, quests, state, state.auth, now);

      if (!res.feasible) {
        if (!state.proposal) return false;
        state.proposal = null;
        persist(state, 'expired', {reason: res.code});
        return true;
      }

      if (!safe) return false;

      if (state.auth.mode === 'auto') {
        applySwapTx(info, quests, state, res, {auto: true, proposalId: state.proposal?.id});
        return true;
      }

      if (state.proposal && state.proposal.signature === res.signature &&
          state.proposal.planRevision === info.revision && state.proposal.authVersion === state.authVersion) {
        return false;
      }
      state.proposal = {
        id: randomUUID(),
        day: info.day,
        cardVersion: info.card.version,
        authVersion: state.authVersion,
        planRevision: info.revision,
        signature: res.signature,
        shiftMin: res.shiftMin,
        before: res.before,
        after: res.after,
        fromTitle: res.fromTitle,
        toTitle: res.toTitle,
        summary: res.summary,
        basis: `${info.card.title} v${info.card.version} 预算 ${info.card.budgetMin} 分钟已用尽（可核对至少 ${info.proof.usedSec} 秒，0 条回执），待你单次确认`,
        createdAt: now,
        expiresAt: res.before[0].from,
      };
      persist(state, 'proposed', {proposalId: state.proposal.id});
      return true;
    });
  }

  function handle(body, quests, allowed) {
    return store.transaction(() => {
      const info = view(quests);
      const {action} = body || {};
      if (action === 'stopAll') {
        const state = readState();
        if (state.auth) {
          state.auth = {...state.auth, enabled: false, revokedAt: nowFn()};
          state.authVersion++;
        }
        state.proposal = null;
        persist(state, 'stop_all');
        debate.disableAll();
        return info.active ? snapshot(info, quests, allowed, state) : {active: false, auth: null, proposal: null, receipts: []};
      }
      if (!info.active) {
        if (action === 'read') return {active: false, auth: null, proposal: null, receipts: []};
        throw new RangeError('请先确认有效的项目卡');
      }
      const now = nowFn();
      const state = readState();
      pruneDay(state, info.day);

      if (action === 'read') {
        return snapshot(info, quests, allowed, state);
      }

      if (action === 'simulate') {
        const candidate = body.auth ? validateScheduleAuth(body.auth, info.card, now) : state.auth;
        const sim = evaluate(info, quests, state, candidate, now);
        return {...snapshot(info, quests, allowed, state), simulation: sim};
      }

      // Idempotent confirm check before revision check: repeating an already-applied proposalId succeeds once without double-writing
      if (action === 'confirm') {
        if (typeof body.proposalId !== 'string' || !body.proposalId) throw new TypeError('缺少提案 ID');
        const existing = state.receipts.find(r => r.proposalId === body.proposalId && r.day === info.day);
        if (existing) {
          if (existing.status === 'undone') throw new RangeError('该排程提案已撤销，不能重复执行');
          return {...snapshot(info, quests, allowed, state), idempotent: true, receipt: existing};
        }
      }

      if (body.day !== info.day || body.revision !== info.revision || body.seq !== state.seq) {
        throw new RangeError('项目、计划或授权状态已变化，请刷新后再操作');
      }

      if (action === 'saveAuth') {
        const nextAuth = validateScheduleAuth(body.auth, info.card, now);
        state.authVersion++;
        state.auth = {...nextAuth, authVersion: state.authVersion, pausedDay: null, revokedAt: null};
        state.proposal = null;
        persist(state, 'auth_saved', {authVersion: state.authVersion, mode: nextAuth.mode, enabled: nextAuth.enabled});
        return snapshot(info, quests, allowed, state);
      }

      if (action === 'pauseToday') {
        if (!state.auth) throw new RangeError('尚未配置排程授权');
        state.auth = {...state.auth, pausedDay: info.day};
        state.proposal = null;
        persist(state, 'paused_today', {day: info.day});
        return snapshot(info, quests, allowed, state);
      }

      if (action === 'revoke') {
        if (!state.auth) throw new RangeError('尚未配置排程授权');
        state.authVersion++;
        state.auth = {...state.auth, enabled: false, revokedAt: now};
        state.proposal = null;
        persist(state, 'revoked', {authVersion: state.authVersion});
        return snapshot(info, quests, allowed, state);
      }

      if (action === 'propose') {
        if (!state.auth || state.auth.revokedAt) throw new RangeError('请先保存有效的排程授权');
        if (!state.auth.enabled) throw new RangeError('排程授权未启用');
        const res = evaluate(info, quests, state, state.auth, now);
        if (!res.feasible) throw new RangeError(res.reason);
        state.proposal = {
          id: randomUUID(),
          day: info.day,
          cardVersion: info.card.version,
          authVersion: state.authVersion,
          planRevision: info.revision,
          signature: res.signature,
          shiftMin: res.shiftMin,
          before: res.before,
          after: res.after,
          fromTitle: res.fromTitle,
          toTitle: res.toTitle,
          summary: res.summary,
          basis: `${info.card.title} v${info.card.version} 预算 ${info.card.budgetMin} 分钟已用尽（可核对至少 ${info.proof.usedSec} 秒，0 条回执），待你单次确认`,
          createdAt: now,
          expiresAt: res.before[0].from,
        };
        persist(state, 'proposed', {proposalId: state.proposal.id});
        return snapshot(info, quests, allowed, state);
      }

      if (action === 'confirm') {
        const prop = state.proposal;
        if (!prop || prop.id !== body.proposalId) throw new RangeError('排程提案已失效或不存在');
        if (body.authVersion !== state.authVersion || prop.authVersion !== state.authVersion) {
          throw new RangeError('授权版本已变更，提案已作废');
        }
        if (prop.day !== info.day || now >= prop.expiresAt || prop.planRevision !== info.revision) {
          throw new RangeError('提案已过期或计划已变化');
        }
        if (!state.auth?.enabled || state.auth.revokedAt || state.auth.pausedDay === info.day) {
          throw new RangeError('排程授权已停用、撤回或今日已暂停');
        }
        const res = evaluate(info, quests, state, state.auth, now);
        if (!res.feasible || res.signature !== prop.signature) {
          state.proposal = null;
          persist(state, 'invalidated', {proposalId: prop.id, reason: res.code || 'changed'});
          throw new RangeError(res.reason || '条件已变化，提案已作废');
        }
        const receipt = applySwapTx(info, quests, state, res, {auto: false, proposalId: prop.id});
        const freshInfo = view(quests);
        return {...snapshot(freshInfo, quests, allowed, state), receipt};
      }

      if (action === 'dismiss') {
        const prop = state.proposal;
        if (!prop || prop.id !== body.proposalId) throw new RangeError('排程提案已失效');
        if (!state.blocked.signatures.includes(prop.signature)) {
          state.blocked.signatures.push(prop.signature);
        }
        state.proposal = null;
        persist(state, 'dismissed', {proposalId: prop.id});
        return snapshot(info, quests, allowed, state);
      }

      if (action === 'undo') {
        if (typeof body.receiptId !== 'string' || !body.receiptId) throw new TypeError('缺少回执 ID');
        const receipt = state.receipts.find(r => r.id === body.receiptId);
        if (!receipt) throw new RangeError('未找到对应的排程回执');
        const check = inspectUndo({receipt, plan: info.plan, info, quests, locked: info.locked || [], now});
        if (!check.canUndo) throw new RangeError(check.reason);
        const restored = validateSlots(receipt.before, info.plan.slots, info.card, quests, info.locked || [], now);
        const nextRevision = internals.commitSlots(info.day, info.card, restored);
        receipt.status = 'undone';
        receipt.undoneAt = now;
        receipt.undoRevision = nextRevision;
        if (!state.blocked.signatures.includes(receipt.signature)) {
          state.blocked.signatures.push(receipt.signature);
        }
        state.proposal = null;
        persist(state, 'undone', {receiptId: receipt.id, undoRevision: nextRevision});
        const freshInfo = view(quests);
        return {...snapshot(freshInfo, quests, allowed, state), receipt};
      }

      throw new TypeError('未知排程操作');
    });
  }

  return {scan, handle, reset, invalidatePending};
}
