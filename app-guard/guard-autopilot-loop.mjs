// 60 秒无感成长托管巡检、滚动快照备份与深度阅读自动萃取
// 通过显式 start()/stop() 管理定时生命周期，确保 --ui / 截图模式与短命令不会触发后台巡检副作用。

import { execFile } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readdirSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { verifiedWatchSleepHours } from './watch.mjs';
import { finalizeSettledSession, suggestPostSessionAction } from './routes-growth.mjs';
import { deviceTask, readyForAutoFocus } from './growth.mjs';

export function createAutopilotLoop(deps) {
  if (!deps || typeof deps !== 'object') {
    throw new TypeError('createAutopilotLoop requires a dependencies object');
  }
  if (typeof deps.dataDir !== 'string' || !deps.dataDir.trim()) {
    throw new TypeError('createAutopilotLoop requires a non-empty dataDir');
  }
  const requiredFns = [
    'todayStr', 'readPage', 'decisionContext', 'activeWatch', 'activeCameraState',
    'getAttentionCoherence', 'settleValidStudy', 'emitSystemPulse', 'publishWatchQuota',
    'quotaAudit', 'getLastIdleMs', 'getIntervalMs', 'log',
  ];
  for (const name of requiredFns) {
    if (typeof deps[name] !== 'function') {
      throw new TypeError(`createAutopilotLoop requires function dependency: ${name}`);
    }
  }
  for (const objName of ['validTime', 'growth', 'quota2', 'activity', 'health', 'sensorBus']) {
    if (!deps[objName] || typeof deps[objName] !== 'object') {
      throw new TypeError(`createAutopilotLoop requires object dependency: ${objName}`);
    }
  }

  const {
    dataDir,
    todayStr,
    readPage,
    decisionContext,
    activeWatch,
    activeCameraState,
    getAttentionCoherence,
    settleValidStudy,
    emitSystemPulse,
    publishWatchQuota,
    quotaAudit,
    getLastIdleMs,
    getIntervalMs,
    validTime,
    growth,
    quota2,
    activity,
    health,
    sensorBus,
    log,
  } = deps;

  let timer = null;
  let lastMorningPulseDate = '';
  let lastUltradianPulseAt = 0;
  let lastStreakGuardDate = '';
  let lastAutoEncounterDate = '';
  let lastAutoChronicleDate = '';
  const studyPageTrack = { url: '', title: '', tags: [], firstSeenAt: 0, captured: false };

  function runRollingBackup(today = todayStr()) {
    const backupRoot = path.join(dataDir, 'backups');
    const targetDir = path.join(backupRoot, today);
    mkdirSync(targetDir, { recursive: true });
    const files = ['profile.json', 'quests.json', 'monthly.json'];
    let copied = 0;
    for (const f of files) {
      const src = path.join(dataDir, f);
      if (existsSync(src)) {
        try { copyFileSync(src, path.join(targetDir, f)); copied++; } catch (err) { log('GUARD-WARN', '', (err && err.message) || String(err)); }
      }
    }
    try {
      const dirs = readdirSync(backupRoot).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort();
      while (dirs.length > 7) {
        const old = dirs.shift();
        const oldPath = path.join(backupRoot, old);
        for (const f of readdirSync(oldPath)) try { unlinkSync(path.join(oldPath, f)); } catch (err) { log('GUARD-WARN', '', (err && err.message) || String(err)); }
      }
    } catch (err) { log('GUARD-WARN', '', (err && err.message) || String(err)); }
    return { ok: true, targetDir, copied };
  }

  function currentStudyPage() {
    const page = readPage();
    return page?.fresh && page.ageSec >= 0 && page.tier === 'study' && page.url && page.title ? page : null;
  }

  function getAutopilotProgress(dash) {
    const enabled = !(dash && dash.profile && dash.profile.rules && dash.profile.rules.autopilot === false);
    const blockMin = (dash && dash.flowChannel && dash.flowChannel.recommendedMin) || 25;
    const validSec = (validTime.summary() || {}).validSec || 0;
    const q = growth.loadQuests();
    const today = todayStr();
    const settledSec = q.autoSettledDate === today ? (Number(q.autoSettledValidSec) || 0) : 0;
    const deltaSec = Math.max(0, validSec - settledSec);
    const blockSec = blockMin * 60;
    const remainingMin = Math.max(1, Math.ceil((blockSec - (deltaSec % blockSec)) / 60));
    const progressPct = Math.min(99, Math.round(((deltaSec % blockSec) / blockSec) * 100));
    const context = decisionContext(Date.now(), { activeSession: dash.activeSession, attentionCoherence: dash.attentionCoherence });
    const reviewAllowed = enabled && !context.quiet && !context.paused && !context.focused;
    return { enabled, blockMin, validSec, progressPct, remainingMin, reviewAllowed };
  }

  function pollGitCommit(dash, autopilotOn) {
    const watchRepo = String((dash.profile && dash.profile.sensors && dash.profile.sensors.watchRepo) || '').trim();
    const isSafeLocalRepo = watchRepo && !/^(\\\\|\/\/)/.test(watchRepo) && path.isAbsolute(watchRepo) && existsSync(watchRepo) && (() => {
      try {
        return statSync(watchRepo).isDirectory();
      } catch (err) {
        log('AUTOPILOT-GIT-WARN', '', (err && err.message) || String(err));
        return false;
      }
    })();
    if (!autopilotOn || !isSafeLocalRepo) return;
    const synergyMult = (dash.activeBuffs && dash.activeBuffs.expMultiplier) || 1;
    execFile('git', ['-C', watchRepo, 'log', '-1', '--format=%H%n%s'], { encoding: 'utf8', timeout: 2000, windowsHide: true }, (err, stdout) => {
      if (err) {
        log('AUTOPILOT-GIT-WARN', '', (err && err.message) || String(err));
        return;
      }
      if (!stdout) return;
      const [hash, message] = String(stdout).trim().split(/\r?\n/);
      if (!hash) return;
      const gr = growth.settleGitCommit({ hash, message: message || '代码提交', synergyMult, remainMin: (quota2.summary() || {}).remainMin });
      if (gr && gr.settled) {
        let got = 0;
        if (gr.rewardMin > 0) {
          got = quota2.addEarned(gr.rewardMin, { eventId: gr.eventId, source: 'git_commit', meta: { hash } });
          if (got > 0) quotaAudit('earn_quest', got, `Git 提交自动结算：${message || hash.slice(0, 7)}`, { eventId: gr.eventId });
        }
        publishWatchQuota();
        emitSystemPulse('git_commit', `✦ 检测到真实代码提交「${String(message || '').slice(0, 26)}」· +${gr.rewardExp} EXP / 到账 ${got} 分，可用 ${quota2.summary().remainMin} 分 / +${gr.rewardCoins || 0} 币`, { priority: 'high' });
      }
    });
  }

  function tick() {
    try {
      const watchSvc = activeWatch();
      const watchSt = watchSvc.status();
      const coh = getAttentionCoherence();
      const studyPage = currentStudyPage();
      const dash = growth.getDashboard({ vitalState: watchSt.hostVitalState, quotaSummary: quota2.summary(), attentionCoherence: coh, studyPage });
      const now = new Date();
      const nowMs = now.getTime();
      const today = todayStr(now);
      const autopilotOn = !(dash.profile && dash.profile.rules && dash.profile.rules.autopilot === false);
      const valid = validTime.summary();
      const validSec = valid.validSec;

      if (autopilotOn && validSec >= 60 && now.getHours() >= 6 && now.getHours() < 12 && lastMorningPulseDate !== today) {
        lastMorningPulseDate = today;
        const rd = dash.readiness ? `状态规则估算 ${dash.readiness.score}/100` : '';
        const gw = (dash.chronobiology && dash.chronobiology.goldenSlot) ? `黄金窗 ${dash.chronobiology.goldenSlot.label}` : '';
        const nba = dash.nextBestAction ? `首推「${dash.nextBestAction.title}」` : '';
        emitSystemPulse('morning_awaken', `☀ 晨间觉醒：${[rd, gw, nba].filter(Boolean).join(' · ')}`);
      }

      if (dash.activeSession && dash.activeSession.endAt) {
        const endMs = Date.parse(dash.activeSession.endAt);
        if (Number.isFinite(endMs) && nowMs >= endMs && !dash.activeSession.decisionTimerOnly) {
          settleValidStudy(true);
        }
        const latestValidSec = (validTime.summary() || {}).validSec || 0;
        const wLatest = (activeWatch().status() || {}).latest;
        const sleepMeta = wLatest && wLatest.metricMeta && wLatest.metricMeta.sleep;
        const watchSleepHours = (sleepMeta && sleepMeta.quality === 'ok' && !sleepMeta.stale)
          ? Number(wLatest.metrics && wLatest.metrics.sleep && wLatest.metrics.sleep.hours)
          : NaN;
        const expRes = growth.settleExpiredSession({
          nowMs: now.getTime(),
          currentValidSec: latestValidSec,
          watchSleepHours,
          remainMin: (quota2.summary() || {}).remainMin,
        });
        if (expRes && expRes.ok && expRes.settled) {
          const afterQuests = growth.loadQuests();
          const dueReviewCount = (afterQuests.artifacts || []).filter((a) => {
            const dueAt = a && (a.nextRecallAt || a.nextReviewAt);
            return Boolean(a && a.status === 'verified' && dueAt && Date.parse(dueAt) <= nowMs);
          }).length;
          const nextTask = deviceTask({...afterQuests, nextTaskId:growth.partner?.next(afterQuests)?.selected?.task.id}, null, autopilotOn ? studyPage : null, nowMs);
          const nextSuggestion = suggestPostSessionAction({
            continuousFocusMin: Number((dash.chronobiology && dash.chronobiology.continuousFocusMin) || 0),
            ultradianAlert: !!(dash.chronobiology && dash.chronobiology.ultradianAlert),
            vitalState: watchSt.hostVitalState || null,
            dueReviewCount,
            nextTaskTitle: nextTask.nextConcreteStep || nextTask.title || '',
          });
          finalizeSettledSession(expRes, {
            log,
            QUOTA2: quota2,
            WATCH: activeWatch(),
            quotaAudit,
            emitSystemPulse,
            nextSuggestion,
          });
        }
      }

      deps.scanDebate?.();
      if (autopilotOn && validSec > 0) {
        const ctxLabel = studyPage ? studyPage.title : '';
        const ctxUrl = studyPage ? studyPage.url : '';
        const blockMin = (dash.flowChannel && dash.flowChannel.recommendedMin) || 25;
        const synergyMult = (dash.activeBuffs && dash.activeBuffs.expMultiplier) || 1;
        const curRemainMin = (quota2.summary() || {}).remainMin;
        const autoRes = growth.settleAmbientBlock({ currentValidSec: validSec, blockMin, contextLabel: ctxLabel, contextUrl: ctxUrl, synergyMult, remainMin: curRemainMin });
        if (autoRes && autoRes.settled) {
          let creditedMin = 0;
          if (autoRes.rewardMin > 0) {
            creditedMin = quota2.addEarned(autoRes.rewardMin, {
              eventId: autoRes.eventId,
              source: 'ambient_autopilot',
              meta: { blockIndex: autoRes.blockIndex, blockMin: autoRes.blockMin },
            });
            if (creditedMin > 0) quotaAudit('earn_quest', creditedMin, `无感托管自动结算第 ${autoRes.blockIndex} 轮`, { eventId: autoRes.eventId });
          }
          publishWatchQuota();
          emitSystemPulse(
            'ambient_settle',
            `✦ 无感结算第 ${autoRes.blockIndex} 轮（实测 ${autoRes.blockMin} 分）：+${autoRes.rewardExp} EXP · +${creditedMin} 分预算，可用 ${quota2.summary().remainMin} 分 · +${autoRes.rewardCoins || 0} 成长币`,
            { priority: 'high', rewardExp: autoRes.rewardExp, rewardMin: creditedMin, rewardCoins: autoRes.rewardCoins || 0 },
          );
        }
      }

      pollGitCommit(dash, autopilotOn);

      if (autopilotOn) {
        const watchTimeFor = (key) => {
          const meta = watchSt?.latest?.metricMeta?.[key];
          const stamp = watchSt?.latest?.metricTimes?.[key];
          return watchSt?.enabled === true && meta?.quality === 'ok' && meta.stale === false
            && meta.fromFallback === false && typeof stamp === 'string' && stamp === meta.measuredAt
            && Date.parse(stamp) <= nowMs ? stamp : null;
        };
        const latestSleep = watchSt?.latest?.metrics?.sleep;
        const measuredSleep = watchTimeFor('sleep');
        const watchSleepPayload = measuredSleep && latestSleep && Number.isFinite(Number(latestSleep.hours))
          ? {
            hours: Number(latestSleep.hours),
            score: Number(latestSleep.score) || 0,
            measuredAt: measuredSleep,
            stale: false,
          }
          : null;
        const autoD = growth.autoCompleteDailies({
          currentValidSec: validSec,
          vitalState: watchSt.hostVitalState,
          watchSleep: watchSleepPayload,
          remainMin: Number((quota2.summary() || {}).remainMin),
        });
        if (autoD && autoD.completed && autoD.completed.length) {
          for (const item of autoD.completed) {
            let got = 0;
            if (item.rewardMin > 0) {
              got = quota2.addEarned(item.rewardMin, { eventId: item.eventId, source: 'auto_daily', meta: { id: item.id } });
              if (got > 0) quotaAudit('earn_quest', got, `自动点亮日常：${item.title}`, { eventId: item.eventId });
            }
            emitSystemPulse('auto_daily', `✓ 自动点亮日常「${item.title}」：+${item.rewardExp} EXP · 到账 ${got} 分，可用 ${quota2.summary().remainMin} 分`);
          }
          publishWatchQuota();
        }

        const camNow = activeCameraState();
        const camFresh = camNow.enabled && (Date.now() - camNow.updatedAt < 30_000);
        const qNow = quota2.summary() || {};
        const lastIdleMs = getLastIdleMs();
        const pcIdleSecNow = (typeof lastIdleMs === 'number' && lastIdleMs > 0) ? Math.round(lastIdleMs / 1000) : 0;

        sensorBus.ingest({
          deviceId: 'pc-os',
          deviceName: '本机桌面',
          deviceType: 'pc',
          capabilities: ['presence', 'activity'],
          ttlSec: 180,
          confidence: 0.85,
          signals: { present: pcIdleSecNow < 120, awaySec: pcIdleSecNow },
        });
        if (watchSt && watchSt.latest && watchSt.latest.metrics) {
          const wm = watchSt.latest.metrics;
          const sigs = {};
          if (watchSleepPayload) {
            sigs.sleepHours = wm.sleep.hours;
            sigs.sleepScore = wm.sleep.score;
            sigs.sleepWakeMs = Date.parse(measuredSleep);
          }
          if (wm.hr && watchTimeFor('hr')) sigs.hr = wm.hr;
          if (wm.stress != null && watchTimeFor('stress')) sigs.stress = wm.stress;
          if (Object.keys(sigs).length) {
            sensorBus.ingest({
              deviceId: 'watch-primary',
              deviceName: '智能手表',
              deviceType: 'watch',
              capabilities: ['sleep', 'vital'],
              ttlSec: 600,
              confidence: 0.92,
              signals: sigs,
            });
          }
        }

        const fused = sensorBus.fuse();
        let effectiveWatchLatest = watchSt.latest;
        if (fused.sleep && fused.sleep.source !== 'watch-primary') {
          const wakeIso = fused.sleep.wakeMs ? new Date(fused.sleep.wakeMs).toISOString() : new Date().toISOString();
          effectiveWatchLatest = {
            capturedAt: wakeIso,
            metrics: {
              ...(watchSt.latest && watchSt.latest.metrics ? watchSt.latest.metrics : {}),
              sleep: {
                hours: fused.sleep.hours,
                score: fused.sleep.score ?? 80,
                startTime: fused.sleep.bedMs ? new Date(fused.sleep.bedMs).toISOString() : undefined,
                endTime: wakeIso,
              },
              ...(fused.vitals && fused.vitals.stress != null ? { stress: fused.vitals.stress } : {}),
              ...(fused.vitals && fused.vitals.hr != null ? { hr: fused.vitals.hr } : {}),
            },
            metricMeta: {
              ...(watchSt.latest && watchSt.latest.metricMeta ? watchSt.latest.metricMeta : {}),
              sleep: { quality: 'ok', stale: false, measuredAt: wakeIso },
            },
          };
        }

        const adj = growth.adjudicateTimedGoals({
          watchLatest: effectiveWatchLatest,
          pcIdleSec: pcIdleSecNow,
          cameraAwaySec: fused.presence.present === false ? fused.presence.awaySec : (camFresh ? (Number(camNow.awaySec) || 0) : 0),
          mobileRecentSec: 0,
          remainMin: qNow.remainMin,
        });
        if (adj && ((adj.passed && adj.passed.length) || (adj.failed && adj.failed.length) || (adj.warnings && adj.warnings.length) || (adj.rescues && adj.rescues.length))) {
          for (const w of adj.warnings || []) emitSystemPulse('deadline_warning', `⏳ ${w.message}`, { priority: 'high' });
          for (const r of adj.rescues || []) emitSystemPulse('auto_rescue', `🛟 自动降阻护航：「${r.title}」已静置 ${r.daysStalled} 天，已将起步门槛降至 10 分钟`, { priority: 'high' });
          for (const item of adj.passed || []) {
            if (item.rewardMin > 0) {
              const eid = item.eventId || `auto_adj:${item.trialId || item.id}:${item.stepId || ''}`;
              const got = quota2.addEarned(item.rewardMin, { eventId: eid, source: 'auto_adjudicate', meta: item });
              if (got > 0) quotaAudit('earn_quest', got, `自动裁决达标：${item.title}`, { eventId: eid });
            }
            emitSystemPulse('auto_adjudicate_pass', `✦ 系统自动裁决通过「${item.title}」：${item.reason}`, { priority: 'high' });
          }
          for (const item of adj.failed || []) emitSystemPulse('auto_adjudicate_fail', `⏰ 「${item.title}」已自动判定超时失败：${item.reason}`, { priority: 'high' });
          publishWatchQuota();
        }

        const pgNow = studyPage;
        if (pgNow) {
          if (studyPageTrack.url !== pgNow.url) {
            studyPageTrack.url = pgNow.url;
            studyPageTrack.title = pgNow.title;
            studyPageTrack.tags = Array.isArray(pgNow.tags) ? pgNow.tags : [];
            studyPageTrack.firstSeenAt = nowMs;
            studyPageTrack.captured = false;
          } else if (!studyPageTrack.captured && nowMs - studyPageTrack.firstSeenAt >= 12 * 60_000) {
            studyPageTrack.captured = true;
            const cap = growth.capturePassiveStudy({
              title: studyPageTrack.title,
              url: studyPageTrack.url,
              tags: studyPageTrack.tags,
              dwellMin: Math.round((nowMs - studyPageTrack.firstSeenAt) / 60_000),
            });
            if (cap && cap.ok && !cap.duplicate) {
              emitSystemPulse('passive_study', `📚 深度阅读自动萃取「${studyPageTrack.title.slice(0, 24)}」入知识库 · +${cap.rewardExp} EXP`);
            }
          }
        } else {
          studyPageTrack.url = '';
        }

        const plan = dash.focusPlan;
        if (plan && !dash.activeSession && dash.nextBestAction.action !== 'breathing_reset'
            && coh.switches30m === 0 && readyForAutoFocus(valid, nowMs)
            && validTime.studySecToday(getIntervalMs() + 5000) !== null) {
          const context = decisionContext(nowMs, { activeSession: null, reminder: true });
          if (!context.quiet && !context.paused && !context.focused) {
            const st = growth.startSession(plan.questId, { validSec, durationMin: plan.durationMin, source: 'automatic' });
            if (st.ok) {
              publishWatchQuota();
              emitSystemPulse('auto_focus', `已检测到 5 分钟有效学习，自动开始「${st.session.title}」${st.session.estMin} 分钟。`);
            } else if (st.error !== 'automatic_focus_blocked') throw new Error(st.error);
          }
        }
      }

      if (autopilotOn && (!dash.quests || !dash.quests.main || dash.quests.main.length === 0)) {
        const rep = growth.autoReplenishMainQuest({ flowChannel: dash.flowChannel });
        if (rep && rep.created && rep.item) {
          publishWatchQuota();
          emitSystemPulse('auto_quest', `✦ 系统已为你自动续接主线：「${rep.item.title}」`);
        }
      }

      if (autopilotOn && validSec >= 300 && lastAutoEncounterDate !== today) {
        lastAutoEncounterDate = today;
        const enc = growth.rollEncounter({ vitalState: watchSt.hostVitalState });
        if (enc && enc.ok && !enc.alreadyTriggered && enc.event) {
          publishWatchQuota();
          emitSystemPulse('auto_encounter', `✦ 今日限定奇遇已自动觉醒：「${enc.event.title}」`);
        }
      }

      if (autopilotOn && (now.getHours() > 21 || (now.getHours() === 21 && now.getMinutes() >= 30)) && lastAutoChronicleDate !== today) {
        const todayArts = (dash.recentArtifacts || []).filter((a) => a && a.status === 'verified' && String(a.ts || '').startsWith(today));
        const alreadyHas = (dash.chronicle || []).some((c) => c && c.kind === 'daily_synthesis' && c.date === today);
        if (todayArts.length > 0 && !alreadyHas) {
          lastAutoChronicleDate = today;
          const p = dash.profile || {};
          const detail = `${p.hostName || '宿主'}今日共沉淀 ${todayArts.length} 条真实成长成果（代表：「${todayArts[0].questTitle}」），系统在「${(dash.flowChannel && dash.flowChannel.label) || '稳健通道'}」下自动封存本日纪要。`;
          const ins = growth.inscribeDailyChronicle({ title: `${today} 宿主修行纪要`, detail });
          if (ins && ins.ok) emitSystemPulse('auto_chronicle', `史官已自动封存「${today} 宿主修行纪要」`);
          try {
            const vaultDir = path.join(dataDir, 'vault');
            mkdirSync(vaultDir, { recursive: true });
            const alm = growth.exportMarkdownAlmanac();
            writeFileSync(path.join(vaultDir, alm.filename), alm.markdown, 'utf8');
            runRollingBackup(today);
          } catch (err) { log('GUARD-WARN', '', (err && err.message) || String(err)); }
        }
      }

      if (dash.chronobiology && dash.chronobiology.ultradianAlert && nowMs - lastUltradianPulseAt >= 90 * 60_000) {
        lastUltradianPulseAt = nowMs;
        emitSystemPulse(
          'ultradian_rest',
          `⚡ 本轮连续有效专注 ${dash.chronobiology.continuousFocusMin} 分钟，建议离屏休息 10 分钟`,
          { priority: 'high' },
        );
      }
      if (dash.forecast && dash.forecast.streakRisk && dash.forecast.streakRisk.level === 'high' && lastStreakGuardDate !== today) {
        lastStreakGuardDate = today;
        emitSystemPulse('streak_guard', `🛡️ ${dash.forecast.streakRisk.message}`, { priority: 'high' });
      }
      health.recordOk('autopilot', `有效学习 ${Math.round(validSec / 60)} 分 · 余量 ${(quota2.summary() || {}).remainMin || 0} 分`, '成长无感巡检');
      health.recordOk('quota', `月度余量 ${(quota2.summary() || {}).remainMin || 0} 分`, 'P0 账本守护');
      const sleepHours = verifiedWatchSleepHours(watchSt);
      if (sleepHours !== null && watchSt.latest.metricTimes?.sleep) {
        activity.sleep(Date.parse(watchSt.latest.metricTimes.sleep), sleepHours);
      }
      const wLast = watchSt && watchSt.lastSyncAt ? watchSt.lastSyncAt : '';
      if (watchSt && watchSt.lastError) {
        health.recordError('watch', watchSt.lastError, '智能手表体征');
      } else if (wLast) {
        const vitalCode = watchSt.hostVitalState && watchSt.hostVitalState.code;
        const vitalLabel = (watchSt.hostVitalState && watchSt.hostVitalState.label) || '已同步';
        if (vitalCode === 'unavailable') health.recordWarn('watch', vitalLabel, '智能手表体征');
        else health.recordOk('watch', vitalLabel, '智能手表体征');
      }
      if (sensorBus && typeof sensorBus.listDevices === 'function') {
        const meshNow = sensorBus.listDevices();
        health.recordOk('sensorBus', `在线 ${meshNow.online || 0}/${meshNow.total || 0} 台设备`, '通用感知总线');
      }
    } catch (e) {
      health.recordError('autopilot', e, '成长无感巡检');
      log('AUTOPILOT-ERR', '', e && e.message ? e.message : String(e));
    }
  }

  function start(intervalMs = 60_000) {
    if (!Number.isFinite(intervalMs) || intervalMs < 1000) {
      throw new RangeError('createAutopilotLoop.start intervalMs must be >= 1000');
    }
    stop();
    timer = setInterval(tick, intervalMs);
    timer.unref();
  }

  function stop() {
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
  }

  return {
    runRollingBackup,
    currentStudyPage,
    getAutopilotProgress,
    tick,
    start,
    stop,
  };
}
