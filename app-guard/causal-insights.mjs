// StudyGuard 3.1 跨周多源因果洞察引擎 & 离线费曼兜底评分器（纯计算、零文件 I/O）
// - 融合：手表睡眠/压力、有效专注与成果、娱乐消费与分心切屏时间分布
// - 严格恪守数据诚实边界：有效天数不足 3 天时返回 insufficientData: true，绝不编造规律
// - 离线费曼批改：无本地/云端大模型时，基于中英双语概念提取计算核心概念覆盖率

import { extractConcepts } from './growth-science.mjs';

function localDayKey(isoOrMs) {
  if (!isoOrMs) return '';
  const d = new Date(isoOrMs);
  if (Number.isNaN(d.getTime())) return '';
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function localHourOf(isoOrMs) {
  const d = new Date(isoOrMs);
  if (Number.isNaN(d.getTime())) return -1;
  return d.getHours();
}

function mean(arr) {
  if (!arr || !arr.length) return 0;
  return arr.reduce((a, b) => a + b, 0) / arr.length;
}

function extractTokensForRecall(text = '') {
  const clean = String(text || '').toLowerCase();
  const tokens = new Set();
  // 英文单词/术语
  for (const m of clean.matchAll(/[a-z][a-z0-9_-]{2,}/g)) {
    tokens.add(m[0]);
  }
  // 中文 2-gram（去除常见虚词）
  const zhChunks = clean.match(/[\u4e00-\u9fa5]{2,}/g) || [];
  const stop = new Set(['的是', '可以', '因为', '所以', '为了', '一个', '这个', '那个', '需要', '进行', '以及', '如果', '但是', '什么', '怎么', '自己']);
  for (const chunk of zhChunks) {
    for (let i = 0; i < chunk.length - 1; i++) {
      const bg = chunk.slice(i, i + 2);
      if (!stop.has(bg)) tokens.add(bg);
    }
  }
  return [...tokens];
}

export function gradeFeynmanOffline({ title = '', note = '', userAnswer = '', checkpoints = [] } = {}) {
  const ans = String(userAnswer || '').trim();
  if (ans.length < 6) {
    return {
      ok: false,
      error: '请至少写一句完整的个人理解（不少于 6 个字）',
    };
  }
  const sourceText = [title, note, ...(Array.isArray(checkpoints) ? checkpoints : [])].filter(Boolean).join('\n');
  const keyConcepts = extractConcepts(sourceText, 10);
  const ansLower = ans.toLowerCase();
  const covered = [];
  const missing = [];

  for (const c of keyConcepts) {
    if (!c) continue;
    if (ansLower.includes(c.toLowerCase())) {
      covered.push(c);
    } else {
      missing.push(c);
    }
  }

  const srcTokens = extractTokensForRecall(sourceText);
  const ansTokens = new Set(extractTokensForRecall(ans));
  let tokenHits = 0;
  for (const t of srcTokens) {
    if (ansTokens.has(t)) tokenHits += 1;
  }

  const conceptRatio = keyConcepts.length > 0 ? covered.length / Math.min(keyConcepts.length, 5) : 0;
  const tokenRatio = srcTokens.length > 0 ? Math.min(1, tokenHits / Math.min(srcTokens.length, 8)) : 0;
  const combinedRatio = Math.max(conceptRatio, tokenRatio);
  const lengthBonus = Math.min(18, Math.floor(ans.length / 4));
  const score = (keyConcepts.length > 0 || srcTokens.length > 0)
    ? Math.min(96, Math.round(combinedRatio * 78 + lengthBonus))
    : (ans.length >= 20 ? 78 : 65);

  const passed = score >= 60;
  return {
    ok: true,
    offline: true,
    passed,
    score,
    covered: covered.slice(0, 5),
    missing: missing.slice(0, 4),
    feedback: passed
      ? `离线概念核验通过（综合匹配度 ${Math.round(combinedRatio * 100)}%），表达清晰。`
      : `核心概念覆盖不足（综合匹配度 ${Math.round(combinedRatio * 100)}%），建议回顾：${missing.slice(0, 3).join('、') || '笔记核心要点'}。`,
  };
}

export function computeCausalInsights({
  artifacts = [],
  ledgerEvents = [],
  watchSnapshots = [],
  relapseLogs = [],
  nowMs = Date.now(),
  windowDays = 14,
} = {}) {
  const cutoffMs = nowMs - Math.max(3, Number(windowDays) || 14) * 86400000;
  const byDay = new Map();
  const studyByHour = new Array(24).fill(0);
  const entertainByHour = new Array(24).fill(0);

  function ensureDay(day) {
    if (!byDay.has(day)) {
      byDay.set(day, {
        day,
        studyMin: 0,
        entertainMin: 0,
        artifactCount: 0,
        relapseCount: 0,
        sleepHours: null,
        stressAvg: null,
      });
    }
    return byDay.get(day);
  }

  for (const a of Array.isArray(artifacts) ? artifacts : []) {
    if (!a || a.status === 'revoked') continue;
    const ts = Date.parse(a.createdAt || a.updatedAt || '');
    if (!Number.isFinite(ts) || ts < cutoffMs) continue;
    const day = localDayKey(ts);
    const row = ensureDay(day);
    row.artifactCount += 1;
    const hr = localHourOf(ts);
    if (hr >= 0) studyByHour[hr] += 15;
  }

  for (const ev of Array.isArray(ledgerEvents) ? ledgerEvents : []) {
    if (!ev) continue;
    const ts = Date.parse(ev.ts || ev.at || '');
    if (!Number.isFinite(ts) || ts < cutoffMs) continue;
    const day = localDayKey(ts);
    const row = ensureDay(day);
    const hr = localHourOf(ts);
    const sec = Math.abs(Number(ev.deltaSec || 0));
    const min = sec > 0 ? sec / 60 : Math.abs(Number(ev.deltaMin || 0));
    if (ev.type === 'earn' || ev.type === 'earn_study' || ev.source === 'study') {
      row.studyMin += min;
      if (hr >= 0) studyByHour[hr] += min;
    } else if (ev.type === 'consume' || ev.type === 'use' || ev.source === 'pc' || ev.source === 'mobile') {
      row.entertainMin += min;
      if (hr >= 0) entertainByHour[hr] += min;
    }
  }

  for (const r of Array.isArray(relapseLogs) ? relapseLogs : []) {
    const ts = Date.parse((r && (r.ts || r.at)) || '');
    if (!Number.isFinite(ts) || ts < cutoffMs) continue;
    const day = localDayKey(ts);
    ensureDay(day).relapseCount += 1;
    const hr = localHourOf(ts);
    if (hr >= 0) entertainByHour[hr] += 10;
  }

  for (const w of Array.isArray(watchSnapshots) ? watchSnapshots : []) {
    if (!w) continue;
    const ts = Date.parse(w.ts || w.receivedAt || w.measuredAt || '');
    if (!Number.isFinite(ts) || ts < cutoffMs) continue;
    const day = localDayKey(ts);
    const row = ensureDay(day);
    const sh = Number(w.sleepHours ?? (w.sleepMin ? w.sleepMin / 60 : NaN));
    if (Number.isFinite(sh) && sh > 0 && sh <= 16) row.sleepHours = sh;
    const st = Number(w.stress);
    if (Number.isFinite(st) && st > 0 && st <= 100) row.stressAvg = st;
  }

  const days = [...byDay.values()].sort((a, b) => a.day.localeCompare(b.day));
  const activeDays = days.filter((d) => d.studyMin > 0 || d.entertainMin > 0 || d.artifactCount > 0 || d.sleepHours !== null);

  if (activeDays.length < 3) {
    return {
      ok: true,
      insufficientData: true,
      daysCollected: activeDays.length,
      minDays: 3,
      windowDays,
      summary: `已收集 ${activeDays.length}/3 天有效多源行为数据，满 3 天后自动解锁跨周因果归因。`,
      findings: [],
      recommendations: [],
    };
  }

  const findings = [];
  const recommendations = [];

  // 1) 睡眠门槛效应分析
  const sleepDays = activeDays.filter((d) => d.sleepHours !== null);
  const lowSleep = sleepDays.filter((d) => d.sleepHours < 6.5);
  const goodSleep = sleepDays.filter((d) => d.sleepHours >= 6.5);
  if (lowSleep.length >= 1 && goodSleep.length >= 1) {
    const lowStudy = Math.round(mean(lowSleep.map((d) => d.studyMin)));
    const goodStudy = Math.round(mean(goodSleep.map((d) => d.studyMin)));
    const lowEnt = Math.round(mean(lowSleep.map((d) => d.entertainMin)));
    const goodEnt = Math.round(mean(goodSleep.map((d) => d.entertainMin)));
    if (goodStudy > lowStudy || lowEnt > goodEnt) {
      findings.push({
        id: 'sleep_threshold',
        category: 'vital',
        title: '睡眠门槛显著影响专注与抗分心能力',
        evidence: `睡眠 ≥6.5h 日均专注 ${goodStudy} 分、娱乐消耗 ${goodEnt} 分；睡眠 <6.5h 日均专注 ${lowStudy} 分、娱乐消耗 ${lowEnt} 分。`,
        confidence: Math.min(0.95, 0.55 + sleepDays.length * 0.05),
      });
      recommendations.push({
        id: 'rec_low_sleep_mode',
        action: '睡眠不足日自动将单轮心流目标下调 25%，优先安排低摩擦复习支线',
        impact: '减少疲劳期破防切屏',
      });
    }
  }

  // 2) 高分心时段热力归因（2 小时滑窗）
  let worstWinStart = -1;
  let worstWinVal = 0;
  for (let h = 0; h < 23; h++) {
    const v = entertainByHour[h] + entertainByHour[h + 1];
    if (v > worstWinVal) {
      worstWinVal = v;
      worstWinStart = h;
    }
  }
  if (worstWinStart >= 0 && worstWinVal >= 15) {
    const label = `${String(worstWinStart).padStart(2, '0')}:00–${String(worstWinStart + 2).padStart(2, '0')}:00`;
    findings.push({
      id: 'relapse_hotspot',
      category: 'attention',
      title: `高频娱乐分心窗口集中在 ${label}`,
      evidence: `近 ${windowDays} 天该 2 小时窗口累计产生 ${Math.round(worstWinVal)} 分钟娱乐/切屏消耗。`,
      confidence: 0.78,
    });
    recommendations.push({
      id: 'rec_contract_hotspot',
      action: `为 ${label} 铸造一条专属 If-Then 行为契约（触发时先做 1 道费曼回忆）`,
      impact: '在惯性摸鱼前截断习惯回路',
    });
  }

  // 3) 黄金专注产出时段
  let bestWinStart = -1;
  let bestWinVal = 0;
  for (let h = 0; h < 23; h++) {
    const v = studyByHour[h] + studyByHour[h + 1];
    if (v > bestWinVal) {
      bestWinVal = v;
      bestWinStart = h;
    }
  }
  if (bestWinStart >= 0 && bestWinVal >= 20) {
    const label = `${String(bestWinStart).padStart(2, '0')}:00–${String(bestWinStart + 2).padStart(2, '0')}:00`;
    findings.push({
      id: 'golden_focus_window',
      category: 'chronobiology',
      title: `你的实测黄金专注时段为 ${label}`,
      evidence: `近 ${windowDays} 天该窗口有效专注与成果产出密度最高（分值 ${Math.round(bestWinVal)}）。`,
      confidence: 0.82,
    });
    recommendations.push({
      id: 'rec_schedule_main',
      action: `把最难的硬核主线固定排在 ${label}，避开低谷期硬刚`,
      impact: '提升单位时间认知转化率',
    });
  }

  const avgStudy = Math.round(mean(activeDays.map((d) => d.studyMin)));
  const avgEnt = Math.round(mean(activeDays.map((d) => d.entertainMin)));
  const totalArtifacts = activeDays.reduce((s, d) => s + d.artifactCount, 0);

  return {
    ok: true,
    insufficientData: false,
    daysCollected: activeDays.length,
    windowDays,
    metrics: {
      avgStudyMin: avgStudy,
      avgEntertainMin: avgEnt,
      totalArtifacts,
      sleepSampleDays: sleepDays.length,
    },
    summary: `近 ${activeDays.length} 个活跃日均有效专注 ${avgStudy} 分钟、沉淀 ${totalArtifacts} 份成果，识别出 ${findings.length} 条可执行因果规律。`,
    findings,
    recommendations,
  };
}
