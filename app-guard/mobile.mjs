// Android 手机用量 → 云端 Relay → 本机月度池
//
// 云端只提供“当日累计秒数”；这里保存每行已经核对/扣过的值，只对增量扣费。
// 先落 mobile-state.json，再补扣 quota2 的 usedMobile；即使中间崩溃，下次也只补扣差额。

import { createHash, createHmac, randomUUID } from 'node:crypto';
import { existsSync, readFileSync, renameSync, writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';

const DEFAULT_MULTIPLIERS = { study: 0, video: 2, game: 3, entertainment: 1 };

export const MOBILE_DEFAULT = {
  enabled: false,
  relayBaseUrl: '',
  device: '',
  publishDevices: [],
  pollSec: 60,
  lookbackDays: 2,
  timeoutMs: 10000,
  crossMonthPolicy: 'current',
  categories: {
    default: 'entertainment',
    multipliers: { ...DEFAULT_MULTIPLIERS },
    overrides: {},
    rules: [
      { category: 'study', exact: true, match: ['com.duolingo', 'com.anki', 'org.khanacademy.android'] },
      {
        category: 'video',
        exact: true,
        match: [
          'com.google.android.youtube',
          'com.ss.android.ugc.aweme',
          'tv.danmaku.bili',
          'com.tencent.qqlive',
          'com.youku.phone',
          'com.instagram.android',
        ],
      },
      {
        category: 'game',
        exact: false,
        match: ['com.tencent.tmgp.', 'com.miHoYo.', 'com.supercell.', 'com.roblox.client'],
      },
    ],
  },
};

function ymd(d = new Date()) {
  const dt = d instanceof Date ? d : new Date(d);
  return dt.getFullYear() + '-' +
    String(dt.getMonth() + 1).padStart(2, '0') + '-' +
    String(dt.getDate()).padStart(2, '0');
}

function addDays(base, n) {
  const d = new Date(base);
  d.setDate(d.getDate() + n);
  return d;
}

function monthKeyOf(d = new Date()) {
  const dt = d instanceof Date ? d : new Date(d);
  return dt.getFullYear() + '-' + String(dt.getMonth() + 1).padStart(2, '0');
}

function sha256Hex(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

function signatureHeaders({ token, device, body }) {
  const timestamp = Math.floor(Date.now() / 1000);
  const nonce = randomUUID().replace(/-/g, '');
  const bodyHash = sha256Hex(body || Buffer.alloc(0));
  const signature = createHmac('sha256', token)
    .update(`${timestamp}\n${nonce}\n${device}\n${bodyHash}`)
    .digest('hex');
  return {
    Authorization: `Bearer ${token}`,
    'X-Device-Id': device,
    'X-Timestamp': String(timestamp),
    'X-Nonce': nonce,
    'X-Signature': signature,
  };
}

function categoryOf(pkg, mobileCfg = {}) {
  const categories = mobileCfg.categories || {};
  const overrides = categories.overrides || {};
  if (overrides[pkg]) return overrides[pkg];
  for (const rule of categories.rules || []) {
    const matches = Array.isArray(rule.match) ? rule.match : [];
    const exact = rule.exact !== false;
    const hit = matches.some((m) => exact ? pkg === m : pkg.startsWith(m));
    if (hit) return rule.category || categories.default || 'entertainment';
  }
  return categories.default || 'entertainment';
}

export function classifyMobilePackage(pkg, mobileCfg = MOBILE_DEFAULT) {
  const normalized = String(pkg || '').trim();
  if (!normalized) throw new Error('pkg must be a non-empty string');
  const category = categoryOf(normalized, mobileCfg);
  const mult = multiplierOf(category, mobileCfg);
  return { category, mult };
}

export function listMobileEntertainPackages(mobileCfg = MOBILE_DEFAULT) {
  const cfg = mobileCfg || MOBILE_DEFAULT;
  const categories = cfg.categories || MOBILE_DEFAULT.categories;
  const out = new Set([
    'com.ss.android.ugc.aweme',
    'com.smile.gifmaker',
    'tv.danmaku.bili',
    'com.xingin.xhs',
    'com.tencent.tmgp.sgame',
    'com.tencent.tmgp.pubgmhd',
    'com.miHoYo.Yuanshen',
  ]);
  const overrides = categories.overrides || {};
  for (const [pkg, cat] of Object.entries(overrides)) {
    const mult = multiplierOf(cat, cfg);
    if (mult > 0) out.add(pkg);
    else out.delete(pkg);
  }
  for (const rule of categories.rules || []) {
    const mult = multiplierOf(rule.category || categories.default || 'entertainment', cfg);
    const matches = Array.isArray(rule.match) ? rule.match : [];
    if (rule.exact === false) continue;
    for (const m of matches) {
      if (mult > 0) out.add(m);
      else out.delete(m);
    }
  }
  return [...out];
}

function multiplierOf(category, mobileCfg = {}) {
  const map = { ...DEFAULT_MULTIPLIERS, ...((mobileCfg.categories || {}).multipliers || {}) };
  const n = Number(map[category]);
  return Number.isFinite(n) ? n : 1;
}

export function createMobileSync({
  dataDir,
  getConfig,
  quota,
  secretStore = null,
  getExtraQuota = () => ({}),
  onRemoteCommand = null,
  audit = () => {},
  log = () => {},
  fetchImpl = globalThis.fetch,
}) {
  const statePath = path.join(dataDir, 'mobile-state.json');
  const tokenPath = path.join(dataDir, 'mobile.json');
  let busy = false;

  function mobileCfg() {
    return (getConfig() || {}).mobile || {};
  }

  function relaySignal({ timeoutMs = MOBILE_DEFAULT.timeoutMs }) {
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0) throw new TypeError('invalid mobile timeoutMs');
    return AbortSignal.timeout(timeoutMs);
  }

  function loadToken() {
    if (process.env.STUDYGUARD_MOBILE_PC_TOKEN) return String(process.env.STUDYGUARD_MOBILE_PC_TOKEN);
    try {
      const raw = JSON.parse(readFileSync(tokenPath, 'utf8'));
      const val = String((raw && raw.pcToken) || '');
      if (!val) return '';
      if (secretStore) {
        if (!val.startsWith('enc:v1:')) {
          const tmp = `${tokenPath}.${process.pid}.tmp`;
          writeFileSync(tmp, JSON.stringify({ ...raw, pcToken: secretStore.encryptString(val) }, null, 2), 'utf8');
          renameSync(tmp, tokenPath);
          return val;
        }
        return secretStore.decryptString(val);
      }
      return val;
    } catch (error) {
      if (error.code === 'ENOENT') return '';
      throw error;
    }
  }

  function loadState() {
    try {
      const s = JSON.parse(readFileSync(statePath, 'utf8'));
      return {
        version: 1,
        initialized: s.initialized ?? Boolean(s.lastSyncAt),
        resetAt: s.resetAt,
        ledgerEpoch: Number(s && s.ledgerEpoch) || 0,
        rows: s && typeof s.rows === 'object' && s.rows ? s.rows : {},
        pausedByMonth: s && typeof s.pausedByMonth === 'object' && s.pausedByMonth ? s.pausedByMonth : {},
        pendingCommandReceipts: Array.isArray(s && s.pendingCommandReceipts) ? s.pendingCommandReceipts : [],
        lastSyncAt: s && s.lastSyncAt || '',
        commandError: s.commandError,
        quotaError: s.quotaError,
        lastError: s && s.lastError || '',
      };
    } catch (error) {
      if (error.code === 'ENOENT') return { version: 1, ledgerEpoch: 0, rows: {}, pausedByMonth: {}, pendingCommandReceipts: [], lastSyncAt: '', lastError: '' };
      throw error;
    }
  }

  function saveState(state) {
    const cutoff = ymd(addDays(new Date(), -21));
    for (const [key, row] of Object.entries(state.rows)) {
      if (row && row.date && row.date < cutoff) delete state.rows[key];
    }
    mkdirSync(dataDir, { recursive: true });
    const tmp = statePath + '.tmp';
    writeFileSync(tmp, JSON.stringify(state, null, 2));
    renameSync(tmp, statePath);
  }

  function configured() {
    const cfg = mobileCfg();
    return !!(cfg.enabled && cfg.relayBaseUrl && cfg.device && loadToken());
  }

  async function pullRows() {
    const cfg = mobileCfg();
    const token = loadToken();
    if (!cfg.enabled) throw new Error('手机同步未启用');
    if (!cfg.relayBaseUrl || !cfg.device) throw new Error('缺少 relay 地址或设备名');
    if (!token) throw new Error('缺少 PC token');

    const until = ymd();
    const since = ymd(addDays(new Date(), -Math.max(1, Number(cfg.lookbackDays) || 2)));
    const base = String(cfg.relayBaseUrl).replace(/\/+$/, '');
    const u = new URL(base + '/v1/pull');
    u.searchParams.set('since', since);
    u.searchParams.set('until', until);
    u.searchParams.set('device', cfg.device);

    const headers = signatureHeaders({ token, device: cfg.device, body: Buffer.alloc(0) });
    const res = await fetchImpl(u, { headers, signal: relaySignal(cfg) });
    const data = await res.json();
    if (!res.ok || data.ok === false) {
      throw new Error(`relay ${res.status}: ${data.error || data.msg || '请求失败'}`);
    }
    if (!Array.isArray(data.rows)) throw new Error('invalid relay usage rows');
    return { rows: data.rows, since, until };
  }

  async function reportRemoteCommand(base, token, commandId, status, result) {
    const body = Buffer.from(JSON.stringify({ status, result }));
    const headers = signatureHeaders({ token, device: 'pc', body });
    const res = await fetchImpl(`${base}/v1/command/${encodeURIComponent(commandId)}/receipt`, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body,
      signal: relaySignal(mobileCfg()),
    });
    const data = await res.json();
    if (!res.ok || data.ok !== true || !data.command) {
      throw new Error(`relay command receipt ${res.status}: ${data.error || 'invalid_receipt_response'}`);
    }
    return data.command;
  }

  function recoverInterruptedCommandReceipts(state) {
    let changed = false;
    for (const receipt of state.pendingCommandReceipts) {
      if (receipt.status === 'processing') {
        receipt.status = 'failed';
        receipt.result = { error: 'command_execution_interrupted' };
        changed = true;
      }
    }
    if (changed) saveState(state);
  }

  async function deliverPendingCommandReceipts(state, base, token) {
    for (const receipt of [...state.pendingCommandReceipts]) {
      try {
        await reportRemoteCommand(base, token, receipt.id, receipt.status, receipt.result);
        state.pendingCommandReceipts = state.pendingCommandReceipts.filter((item) => item.id !== receipt.id);
        saveState(state);
      } catch (error) {
        log('MOBILE-CMD-RECEIPT', receipt.id, error.message || String(error));
      }
    }
  }

  function queueCommandReceipt(state, receipt) {
    state.pendingCommandReceipts = state.pendingCommandReceipts.filter((item) => item.id !== receipt.id);
    state.pendingCommandReceipts.push(receipt);
    saveState(state);
  }

  async function publishQuota() {
    const cfg = mobileCfg();
    const token = loadToken();
    if (!cfg.enabled || !cfg.relayBaseUrl || !cfg.device || !token) return false;
    const q = quota.summary();
    let extra = {};
    try {
      const e = getExtraQuota();
      if (e && typeof e === 'object') extra = e;
    } catch (error) {
      log('MOBILE-QUOTA-READ', '', error.message || String(error));
    }
    const devices = [...new Set([cfg.device, ...(Array.isArray(cfg.publishDevices) ? cfg.publishDevices : [])]
      .filter((d) => typeof d === 'string' && d.trim())
      .map((d) => d.trim()))];
    const base = String(cfg.relayBaseUrl).replace(/\/+$/, '');
    for (const device of devices) {
      const body = Buffer.from(JSON.stringify({
        device,
        quota: {
          monthKey: q.monthKey,
          baseMin: q.baseMin,
          carryMin: q.carryMin,
          earnedMin: q.earnedMin,
          bonusMin: q.bonusMin,
          penaltyMin: q.penaltyMin,
          usedMin: q.usedMin,
          usedMobileMin: q.usedMobileMin,
          usedMobileSec: q.usedMobileSec,
          totalMin: q.totalMin,
          remainMin: q.remainMin,
          ...extra,
          updatedAt: new Date().toISOString(),
        },
      }));
      const headers = {
        ...signatureHeaders({ token, device, body }),
        'Content-Type': 'application/json',
      };
      const res = await fetchImpl(base + '/v1/quota', {
        method: 'POST',
        headers,
        body,
        signal: relaySignal(cfg),
      });
      if (!res.ok) {
        const data = await res.json();
        throw new Error(`quota publish ${device} ${res.status}: ${data.error || data.msg || '失败'}`);
      }
    }
    return true;
  }

  function applyRows(state, rows, { persist = true } = {}) {
    const cfg = mobileCfg();
    const now = new Date();
    const month = monthKeyOf(now);
    const policy = cfg.crossMonthPolicy === 'skip' ? 'skip' : 'current';
    let changed = false;

    for (const r of rows) {
      const pkg = String(r.package || '');
      if (!pkg) continue;
      const key = `${r.device || cfg.device}|${r.date}|${pkg}|${r.epoch || 'e1'}`;
      const foregroundSec = Math.max(0, Number(r.foregroundSec) || 0);
      const launches = Math.max(0, Number(r.launches) || 0);
      const category = categoryOf(pkg, cfg);
      const mult = multiplierOf(category, cfg);

      let prev = state.rows[key];
      const resetPending = state.resetAt && r.date <= ymd(new Date(state.resetAt)) && prev?.baselineAt !== state.resetAt;
      const snapshotAt = r.lastEventAt || r.uploadedAt;
      if (resetPending && snapshotAt) {
        const captured = Date.parse(snapshotAt);
        if (!Number.isFinite(captured)) throw new Error('invalid mobile snapshot time');
        if (captured < state.resetAt) continue;
      }
      if (!prev) {
        prev = state.rows[key] = {
          device: r.device || cfg.device,
          date: r.date,
          package: pkg,
          label: r.label || '',
          epoch: r.epoch || 'e1',
          accountedSec: state.initialized ? 0 : foregroundSec,
          rawSec: foregroundSec,
          launches,
          category,
          mult,
          chargedByMonth: {},
          chargedByDay: {},
          updatedAt: now.toISOString(),
        };
        changed = true;
      }
      if (resetPending) {
        prev.baselineAt = state.resetAt;
        prev.accountedSec = foregroundSec;
        changed = true;
      }

      if (foregroundSec < prev.accountedSec - 60) {
        log('MOBILE-STATE', pkg, `累计回退 ${prev.accountedSec}→${foregroundSec}，跳过`);
        continue;
      }
      const delta = Math.max(0, foregroundSec - prev.accountedSec);
      prev.accountedSec = Math.max(prev.accountedSec, foregroundSec);
      prev.rawSec = foregroundSec;
      prev.launches = launches;
      prev.label = r.label || prev.label;
      prev.category = category;
      prev.mult = mult;
      prev.updatedAt = now.toISOString();
      changed = true;
      if (!delta || mult <= 0) continue;

      const charged = Math.round(delta * mult);
      if (!charged) continue;
      if (policy === 'skip' && r.date.slice(0, 7) !== month) continue;
      prev.chargedByMonth[month] = (Number(prev.chargedByMonth[month]) || 0) + charged;
      prev.chargedByDay[r.date] = (Number(prev.chargedByDay[r.date]) || 0) + charged;
    }

    state.initialized = true;
    if (changed && persist) {
      state.lastSyncAt = now.toISOString();
      state.lastError = '';
      saveState(state);
    }
    return month;
  }

  function targetSec(state, month) {
    let total = 0;
    for (const row of Object.values(state.rows)) {
      total += Number((row.chargedByMonth || {})[month]) || 0;
    }
    const paused = Number((state.pausedByMonth || {})[month]) || 0;
    return Math.max(0, Math.round(total - paused));
  }

  function developerPaused() {
    const root = getConfig() || {};
    return !!(root.developer && root.developer.quotaPaused);
  }

  function isQuotaPaused() {
    if (developerPaused()) return true;
    try {
      if (typeof quota.isPaused === 'function' && quota.isPaused({ scope: 'consume' })) return true;
    } catch (error) {
      log('MOBILE-PAUSE-READ', '', error.message || String(error));
      throw error;
    }
    return false;
  }

  function rebaseMonthInState(state, month) {
    state.resetAt = Date.now();
    let rows = 0;
    for (const row of Object.values(state.rows || {})) {
      let touched = false;
      if (row.rawSec != null && Number.isFinite(Number(row.rawSec))) {
        row.accountedSec = Number(row.rawSec);
        touched = true;
      }
      if (row.chargedByMonth && Object.prototype.hasOwnProperty.call(row.chargedByMonth, month)) {
        delete row.chargedByMonth[month];
        touched = true;
      }
      if (row.chargedByDay) {
        for (const day of Object.keys(row.chargedByDay)) {
          if (String(day).startsWith(month)) {
            delete row.chargedByDay[day];
            touched = true;
          }
        }
      }
      if (touched) rows++;
    }
    if (state.pausedByMonth && Object.prototype.hasOwnProperty.call(state.pausedByMonth, month)) {
      delete state.pausedByMonth[month];
    }
    return rows;
  }

  function settle(state, month, { persist = true, preview = false } = {}) {
    const qSummary = quota.summary();
    const currentEpoch = Number(qSummary.epoch) || 0;
    if (currentEpoch > 0) {
      if (state.ledgerEpoch > 0 && state.ledgerEpoch !== currentEpoch) {
        const rebased = rebaseMonthInState(state, month);
        state.ledgerEpoch = currentEpoch;
        if (!preview && persist) saveState(state);
        log('MOBILE-EPOCH', '', `检测到账本代次变化 → epoch ${currentEpoch}，已重设手机本月基线（${rebased} 行）`);
      } else if (!state.ledgerEpoch) {
        state.ledgerEpoch = currentEpoch;
      }
    }

    const target = targetSec(state, month);
    const usedMobile = Math.max(0, Number(qSummary.usedMobileSec) || 0);
    const deficit = target - usedMobile;
    if (isQuotaPaused() && deficit > 0) {
      if (!preview) {
        state.pausedByMonth = state.pausedByMonth || {};
        state.pausedByMonth[month] = (Number(state.pausedByMonth[month]) || 0) + deficit;
        if (persist) saveState(state);
        log('MOBILE-PAUSE', '', `额度已暂停，跳过手机补扣 ${Math.round(deficit / 60)} 分钟`);
      }
      return { targetSec: target, usedMobileSec: usedMobile, deficitSec: 0, paused: true, skippedSec: deficit };
    }
    if (!preview && deficit > 0) {
      const eventId = `mobile:${mobileCfg().device || 'default'}:${month}:e${currentEpoch || 1}:t${target}`;
      if (typeof quota.applyEvent === 'function') {
        const res = quota.applyEvent({
          eventId,
          type: 'consume_mobile',
          deltaSec: deficit,
          epoch: currentEpoch || undefined,
          source: 'mobile',
          meta: { device: mobileCfg().device || '', month, targetSec: target },
        }, { persist: true });
        if (!res.ok) {
          throw new Error(`ledger write failed: ${res.error || 'unknown'}`);
        }
        if (res.paused || res.staleEpoch || res.duplicate) {
          return { targetSec: target, usedMobileSec: usedMobile, deficitSec: 0, ...res };
        }
      } else {
        quota.consumeSec(deficit, { mobile: true });
        quota.flush();
      }
      audit('consume_mobile', -Math.round(deficit / 60), '手机消费', {
        sec: deficit,
        device: mobileCfg().device || '',
        month,
        epoch: currentEpoch || 1,
        eventId,
      });
      log('MOBILE-CHARGE', '', `手机用量补扣 ${Math.round(deficit / 60)} 分钟`);
    }
    return { targetSec: target, usedMobileSec: usedMobile, deficitSec: Math.max(0, deficit) };
  }

  async function sync({ preview = false } = {}) {
    if (busy) return { ok: false, msg: '正在同步' };
    if (!configured()) return { ok: false, msg: '手机同步未启用或配置不完整' };
    busy = true;
    try {
      const { rows, since, until } = await pullRows();
      const state = loadState();
      // 跨重置边界的累计量无法按秒拆分，首个新快照只用于校准。
      const qSummaryPre = quota.summary();
      const preEpoch = Number(qSummaryPre && qSummaryPre.epoch) || 0;
      const curMonth = monthKeyOf();
      if (preEpoch > 0 && state.ledgerEpoch > 0 && state.ledgerEpoch !== preEpoch) {
        const rebased = rebaseMonthInState(state, curMonth);
        state.ledgerEpoch = preEpoch;
        if (!preview) saveState(state);
        log('MOBILE-EPOCH', '', `检测到账本代次变化 → epoch ${preEpoch}，已重设手机本月基线（${rebased} 行）`);
      } else if (preEpoch > 0 && !state.ledgerEpoch) {
        state.ledgerEpoch = preEpoch;
      }
      const month = applyRows(state, rows, { persist: !preview });
      const result = settle(state, month, { persist: !preview, preview });
      if (!preview) {
        state.lastSyncAt = new Date().toISOString();
        state.lastError = '';
        saveState(state);
        let commandError = '';
        let quotaError = '';
        // 顺带拉取手机/手表发来的远程双向指令并交由宿主执行
        if (typeof onRemoteCommand === 'function') {
          try {
            const cfg = mobileCfg();
            const token = loadToken();
            const base = String(cfg.relayBaseUrl || '').replace(/\/+$/, '');
            if (base && token) {
              recoverInterruptedCommandReceipts(state);
              await deliverPendingCommandReceipts(state, base, token);
              if (!state.pendingCommandReceipts.length) {
                const cmdHeaders = signatureHeaders({ token, device: 'pc', body: Buffer.alloc(0) });
                const cmdRes = await fetchImpl(`${base}/v1/commands`, {
                  method: 'GET', headers: cmdHeaders, signal: relaySignal(cfg),
                });
                if (!cmdRes.ok) throw new Error('relay commands HTTP ' + cmdRes.status);
                const cmdJson = await cmdRes.json();
                if (!Array.isArray(cmdJson.commands)) throw new Error('invalid relay commands');
                for (const cmd of cmdJson.commands) {
                  queueCommandReceipt(state, { id: cmd.id, status: 'processing', result: {} });
                  let receiptStatus = 'failed';
                  let receiptResult;
                  try {
                    const outcome = await onRemoteCommand(cmd);
                    if (outcome && typeof outcome === 'object' && outcome.ok === true) {
                      receiptStatus = 'completed';
                      receiptResult = { message: String(outcome.message || '命令已执行').slice(0, 1000) };
                    } else {
                      receiptResult = { error: String((outcome && outcome.error) || 'command_handler_rejected').slice(0, 1000) };
                    }
                  } catch (error) {
                    receiptResult = { error: String(error.message || error).slice(0, 1000) };
                  }
                  queueCommandReceipt(state, { id: cmd.id, status: receiptStatus, result: receiptResult });
                }
                await deliverPendingCommandReceipts(state, base, token);
              }
            }
          } catch (ce) {
            commandError = ce.message || String(ce);
            log('MOBILE-CMD', '', commandError);
          }
        }
        try {
          if (!await publishQuota()) throw new Error('额度发布配置不完整');
        } catch (error) {
          quotaError = error.message || String(error);
          log('MOBILE-QUOTA', '', quotaError);
        }
        if (commandError !== state.commandError || quotaError !== state.quotaError) {
          saveState({ ...loadState(), commandError, quotaError });
        }
        if (commandError || quotaError) {
          return { ...result, ok: false, usageSynced: true, commandError, quotaError, msg: [commandError, quotaError].filter(Boolean).join(' / '),
            since, until, rows: rows.length, preview };
        }
      }
      return { ok: true, since, until, rows: rows.length, preview, ...result };
    } catch (e) {
      const state = loadState();
      state.lastError = e.message || String(e);
      try { saveState(state); } catch (saveError) {
        log('MOBILE-ERROR-STATE', '', saveError.message || String(saveError));
      }
      log('MOBILE-ERROR', '', state.lastError);
      return { ok: false, msg: state.lastError };
    } finally {
      busy = false;
    }
  }

  // 开发重置月度额度时，把手机账本里“本月已扣”清零，并同步最新账本代次，避免下一次 sync 把旧用量重新补扣。
  function resetAccounting(month = monthKeyOf()) {
    const state = loadState();
    const rows = rebaseMonthInState(state, month);
    const currentEpoch = Number((quota.summary() || {}).epoch) || 0;
    if (currentEpoch > 0) state.ledgerEpoch = currentEpoch;
    saveState(state);
    return rows;
  }

  function todayApps(state) {    const today = ymd();
    const cfg = mobileCfg();
    const apps = [];
    for (const row of Object.values(state.rows)) {
      if (row.date !== today) continue;
      apps.push({
        package: row.package,
        label: row.label || row.package,
        category: categoryOf(row.package, cfg),
        mult: multiplierOf(categoryOf(row.package, cfg), cfg),
        seconds: Number(row.rawSec) || 0,
        launches: Number(row.launches) || 0,
        chargedSec: Number((row.chargedByDay || {})[today]) || 0,
      });
    }
    apps.sort((a, b) => b.seconds - a.seconds);
    return apps;
  }

  function status() {
    const state = loadState();
    const cfg = mobileCfg();
    const apps = todayApps(state);
    const q = quota.summary();
    return {
      ok: true,
      enabled: !!cfg.enabled,
      configured: configured(),
      device: cfg.device || '',
      relayBaseUrl: cfg.relayBaseUrl || '',
      pollSec: Number(cfg.pollSec) || 60,
      lookbackDays: Number(cfg.lookbackDays) || 2,
      crossMonthPolicy: cfg.crossMonthPolicy === 'skip' ? 'skip' : 'current',
      lastSyncAt: state.lastSyncAt || '',
      commandError: state.commandError,
      quotaError: state.quotaError,
      lastError: state.lastError || '',
      lastUsageDay: Object.values(state.rows).reduce((latest, row) =>
        row.device === cfg.device && row.date > latest ? row.date : latest, ''),
      today: {
        date: ymd(),
        totalSec: apps.reduce((a, x) => a + x.seconds, 0),
        launches: apps.reduce((a, x) => a + x.launches, 0),
        apps,
      },
      month: {
        usedMobileSec: q.usedMobileSec,
        usedMobileMin: q.usedMobileMin,
        usedSec: q.usedSec,
      },
      categories: {
        default: (cfg.categories || {}).default || 'entertainment',
        multipliers: { ...DEFAULT_MULTIPLIERS, ...(((cfg.categories || {}).multipliers) || {}) },
        overrides: { ...(((cfg.categories || {}).overrides) || {}) },
        rules: ((cfg.categories || {}).rules || []).slice(),
      },
    };
  }

  function classifyPackage(pkg) {
    return classifyMobilePackage(pkg, mobileCfg());
  }

  function entertainPackages() {
    return listMobileEntertainPackages(mobileCfg());
  }

  return { sync, publishQuota, status, configured, categoryOf, classifyPackage, entertainPackages, resetAccounting };
}
