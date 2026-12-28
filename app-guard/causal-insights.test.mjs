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
  const daily = [5400, 4800, 1200, 5000].map((validSec, i) => {
    const pcSec = [900,1200,3600,0][i];
    const studyHours = Array(24).fill(0);
    const entertainHours = Array(24).fill(0);
    studyHours[9] = Math.min(validSec, 3600);
    studyHours[10] = validSec - studyHours[9];
    entertainHours[15] = pcSec;
    return { verifiedOutputs:0, day:day(i+1,9).slice(0,10), validSec, pcSec, entertainSec:pcSec, studyHours, entertainHours,
      sleepHours:[7.5,7.2,5.2,7.8][i] };
  });
  const ledgerEvents = daily.map(d => ({ts:d.day+'T09:00:00',type:'earn',source:'git_commit',deltaSec:5400}));
  assert.equal(computeCausalInsights({ledgerEvents, nowMs:now}).daysCollected, 0);
  const res = computeCausalInsights({ daily, ledgerEvents, nowMs: now });
  assert.equal(res.metrics.avgStudyMin, 68);
  assert.equal(res.metrics.avgEntertainMin, 24);
  assert.throws(() => computeCausalInsights({daily:[...daily,daily[0]], nowMs:now}), /duplicate/);
  assert.throws(() => computeCausalInsights({daily:[{...daily[0],validSec:-1}], nowMs:now}), /seconds/);
  assert.equal(res.insufficientData, false);
  assert.ok(res.findings.some((f) => f.id === 'sleep_threshold'));
  assert.ok(res.findings.some((f) => f.id === 'relapse_hotspot'));
  assert.ok(res.findings.some((f) => f.id === 'golden_focus_window'));
  assert.ok(res.recommendations.length >= 2);
});
