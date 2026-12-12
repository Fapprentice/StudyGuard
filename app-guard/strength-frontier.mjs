import fs from 'node:fs';
import path from 'node:path';
import { STRENGTH_CATALOG } from './ui-modules/strength-engine.mjs';
import { stripThinkingTags } from './pagebrain.mjs';

const VALID_IDS = new Set(STRENGTH_CATALOG.map((s) => s.id));

function buildBaselineState(nowMs = Date.now(), ttlDays = 30) {
  const year = new Date(nowMs).getFullYear();
  const directions = {};
  for (const s of STRENGTH_CATALOG) {
    directions[s.id] = {
      era: `${year} · 前沿基准`,
      direction: s.frontier.direction,
      why: s.frontier.why,
      stretchPrompt: s.frontier.stretchPrompt,
    };
  }
  return {
    eraYear: year,
    updatedAt: new Date(nowMs).toISOString(),
    ttlDays,
    source: 'baseline',
    directions,
  };
}

function parseAiJsonPayload(raw) {
  if (raw && typeof raw === 'object') return raw;
  const text = stripThinkingTags(raw).trim();
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : text;
  try {
    return JSON.parse(candidate);
  } catch (err) {
    const start = candidate.indexOf('{');
    const end = candidate.lastIndexOf('}');
    if (start >= 0 && end > start && (start > 0 || end < candidate.length - 1)) {
      return JSON.parse(candidate.slice(start, end + 1));
    }
    throw err;
  }
}

export function validateFrontierDirections(raw, eraYear) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new TypeError('frontier directions must be a plain object');
  }
  const normalized = {};
  let validCount = 0;
  for (const id of VALID_IDS) {
    const entry = raw[id];
    if (!entry) continue;
    if (typeof entry !== 'object' || Array.isArray(entry)) {
      throw new TypeError(`invalid frontier entry for ${id}`);
    }
    const direction = typeof entry.direction === 'string' ? entry.direction.trim() : '';
    const why = typeof entry.why === 'string' ? entry.why.trim() : '';
    const stretchPrompt = typeof entry.stretchPrompt === 'string' ? entry.stretchPrompt.trim() : '';
    if (!direction || !why) {
      throw new TypeError(`frontier entry for ${id} requires non-empty direction and why`);
    }
    normalized[id] = {
      era: typeof entry.era === 'string' && entry.era.trim() ? entry.era.trim() : `${eraYear} · 实时前沿`,
      direction: direction.slice(0, 80),
      why: why.slice(0, 180),
      stretchPrompt: (stretchPrompt || direction).slice(0, 120),
    };
    validCount += 1;
  }
  if (validCount === 0) {
    throw new TypeError('frontier directions contained zero valid strength ids');
  }
  return normalized;
}

export function createStrengthFrontierStore({ dataDir, aiCall = null, ttlDays = 30 } = {}) {
  if (typeof dataDir !== 'string' || !dataDir.trim()) {
    throw new TypeError('createStrengthFrontierStore requires a non-empty dataDir');
  }
  if (!Number.isFinite(ttlDays) || ttlDays <= 0) {
    throw new TypeError('ttlDays must be a positive number');
  }
  const filePath = path.join(dataDir, 'strength-frontier.json');

  function readPersisted() {
    if (!fs.existsSync(filePath)) return null;
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || !parsed.directions) {
      throw new Error('corrupted strength-frontier.json');
    }
    return parsed;
  }

  function writePersisted(state) {
    fs.mkdirSync(dataDir, { recursive: true });
    const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(state, null, 2), 'utf8');
    fs.renameSync(tmpPath, filePath);
  }

  function getState(nowMs = Date.now()) {
    if (!Number.isFinite(nowMs)) throw new TypeError('nowMs must be a finite timestamp');
    const currentYear = new Date(nowMs).getFullYear();
    const persisted = readPersisted();
    if (!persisted) {
      const base = buildBaselineState(nowMs, ttlDays);
      return { ...base, ageDays: 0, stale: false, persisted: false };
    }
    const updatedMs = Date.parse(persisted.updatedAt);
    const ageDays = Number.isFinite(updatedMs)
      ? Math.max(0, Math.round(((nowMs - updatedMs) / 86_400_000) * 10) / 10)
      : ttlDays;
    const stale = ageDays >= (persisted.ttlDays || ttlDays) || Number(persisted.eraYear) !== currentYear;
    return {
      ...persisted,
      ageDays,
      stale,
      persisted: true,
    };
  }

  async function refresh({ recentArtifacts = [], nowMs = Date.now(), force = false, cloudConsent = false } = {}) {
    if (!Number.isFinite(nowMs)) throw new TypeError('nowMs must be a finite timestamp');
    if (typeof force !== 'boolean') throw new TypeError('force must be a boolean');
    if (typeof cloudConsent !== 'boolean') throw new TypeError('cloudConsent must be a boolean');
    const current = getState(nowMs);
    if (!force && current.persisted && !current.stale) {
      return { ok: true, refreshed: false, reason: 'fresh', state: current };
    }

    const year = new Date(nowMs).getFullYear();
    if (typeof aiCall !== 'function') {
      const next = buildBaselineState(nowMs, ttlDays);
      writePersisted(next);
      return { ok: true, refreshed: false, reason: 'baseline-updated', state: getState(nowMs) };
    }

    const recentSummary = Array.isArray(recentArtifacts)
      ? recentArtifacts.slice(0, 6).map((a) => (a && (a.title || a.questTitle) ? String(a.title || a.questTitle) : '')).filter(Boolean).join('；')
      : '';
    const prompt = [
      `当前年份：${year}年。`,
      recentSummary ? `用户近期真实产出：${recentSummary}。` : '',
      '请针对以下 6 个全年龄能力方向（create, logic, visual, express, explore, body），给出当下时代最具长期杠杆的前沿发展方向，返回严格 JSON 对象，键为方向 id，值为 { "direction": "25字内前沿方向", "why": "60字内时代原因", "stretchPrompt": "40字内刻意练习建议" }。',
    ].filter(Boolean).join('\n');

    const aiRaw = await aiCall(prompt, { cloudConsent, hasPersonalArtifacts: Boolean(recentSummary) });
    if (aiRaw === null || aiRaw === undefined) {
      const next = buildBaselineState(nowMs, ttlDays);
      writePersisted(next);
      return { ok: true, refreshed: false, reason: 'ai-not-configured', state: getState(nowMs) };
    }
    const jsonObj = parseAiJsonPayload(aiRaw);
    const validated = validateFrontierDirections(jsonObj, year);

    const base = buildBaselineState(nowMs, ttlDays);
    const mergedDirections = { ...base.directions, ...validated };
    const nextState = {
      eraYear: year,
      updatedAt: new Date(nowMs).toISOString(),
      ttlDays,
      source: 'ai',
      directions: mergedDirections,
    };
    writePersisted(nextState);
    return { ok: true, refreshed: true, reason: 'ai-refreshed', state: getState(nowMs) };
  }

  return { getState, refresh, filePath };
}
