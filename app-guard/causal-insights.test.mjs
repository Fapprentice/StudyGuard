import test from 'node:test';
import assert from 'node:assert/strict';
import { computeCausalInsights, gradeFeynmanOffline } from './causal-insights.mjs';
import { PROVIDERS, resolveT2 } from './pagebrain.mjs';

test('pagebrain exposes local STRATA/Ollama/LMStudio providers for offline T2 classification', () => {
  assert.equal(PROVIDERS.strata.local, true);
  assert.equal(PROVIDERS.ollama.local, true);
  assert.equal(PROVIDERS.lmstudio.local, true);
  const resolved = resolveT2({ t2: { provider: 'strata', baseUrl: 'http://127.0.0.1:8080/v1', model: 'qwen-local' } });
  assert.equal(resolved.local, true);
  assert.equal(resolved.model, 'qwen-local');
});

test('gradeFeynmanOffline passes conceptual paraphrase and flags insufficient recall', () => {
  const pass = gradeFeynmanOffline({
    title: 'TCP 三次握手与四次挥手',
    note: '三次握手确认双方发送和接收能力正常，避免失效连接请求导致资源浪费；四次挥手因为全双工需要分别关闭两个方向。',
    userAnswer: '三次握手是为了确认双方发送和接收能力都正常，防止失效连接浪费资源；全双工所以挥手需要四次分别关闭。',
  });
  assert.equal(pass.ok, true);
  assert.equal(pass.passed, true);
  assert.ok(pass.score >= 60);

  const fail = gradeFeynmanOffline({
    title: 'TCP 三次握手与四次挥手',
    note: '三次握手确认双方发送和接收能力正常，避免失效连接请求导致资源浪费；四次挥手因为全双工需要分别关闭两个方向。',
    userAnswer: '不太记得了好像跟网络有关',
  });
  assert.equal(fail.ok, true);
  assert.equal(fail.passed, false);
});

test('computeCausalInsights enforces cold-start restraint and detects sleep & hotspot patterns', () => {
  const cold = computeCausalInsights({ artifacts: [], ledgerEvents: [] });
  assert.equal(cold.insufficientData, true);
  assert.equal(cold.findings.length, 0);

  const now = Date.parse('2026-12-05T12:00:00Z');
  const day = (offset, hour) => new Date(now - offset * 86400000).toISOString().slice(0, 10) + `T${String(hour).padStart(2, '0')}:15:00`;
  const ledgerEvents = [
    { ts: day(1, 9), type: 'earn', deltaSec: 5400 },
    { ts: day(1, 15), type: 'consume', deltaSec: 900 },
    { ts: day(2, 9), type: 'earn', deltaSec: 4800 },
    { ts: day(2, 15), type: 'consume', deltaSec: 1200 },
    { ts: day(3, 10), type: 'earn', deltaSec: 1200 },
    { ts: day(3, 15), type: 'consume', deltaSec: 3600 },
    { ts: day(4, 9), type: 'earn', deltaSec: 5000 },
  ];
  const watchSnapshots = [
    { ts: day(1, 8), sleepHours: 7.5 },
    { ts: day(2, 8), sleepHours: 7.2 },
    { ts: day(3, 8), sleepHours: 5.2 },
    { ts: day(4, 8), sleepHours: 7.8 },
  ];
  const res = computeCausalInsights({ ledgerEvents, watchSnapshots, nowMs: now });
  assert.equal(res.insufficientData, false);
  assert.ok(res.findings.some((f) => f.id === 'sleep_threshold'));
  assert.ok(res.findings.some((f) => f.id === 'relapse_hotspot'));
  assert.ok(res.findings.some((f) => f.id === 'golden_focus_window'));
  assert.ok(res.recommendations.length >= 2);
});
