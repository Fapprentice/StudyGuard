import { exportBackupArchive, restoreBackupArchive } from './backup-diagnostics.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createServer } from 'node:http';
import { studyWindow, dailyGuidance, createBehaviorArchive } from './behavior-archive.mjs';
import { createMemoryStore } from './memory-store.mjs';
import { openStateDb } from './state-db.mjs';

function setup(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-archive-'));
  const state = openStateDb(':memory:');
  t.after(() => {
    state.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const write = (name, data) => writeFileSync(path.join(dir, name + '.json'), JSON.stringify(data));
  return { dir, state, write, archive: createBehaviorArchive(state, dir) };
}

test('档案：跨年、不同来源不叠加、缺失天不补零，过期逐日记录不冲掉报告', t => {
  const { archive: a, state, write } = setup(t);
  const day = '2026-01-01';
  const at = new Date(2026, 0, 1, 12).getTime();
  write('study', { date: day, minutes: 20, history: [{ date: '2025-12-31', minutes: 0 }] });
  write('mobile-state', { rows: { a: { date: day, rawSec: 60, launches: 3, category: 'video' } } });
  write('validtime', { day, settledSec: 120, pendingSec: 15, restCount: 1 });
  write('watch-state', { snapshots: [{ capturedAt: new Date(at).toISOString(), metrics: { sleep: { hours: 7 } } }] });
  const phone = { at, offset: -new Date(at).getTimezoneOffset(), usage: { seconds: 60, launches: 2, hourly: Array(24).fill(1), top: [['private.app',60,2]] } };
  a.phone(phone);
  assert.equal(a.view().samples, 0);
  a.phone({ ...phone, archive: true });
  a.phone({ ...phone, at: at + 1, archive: true, usage: { ...phone.usage, seconds: 80 } });
  a.sample('switch', at, { from: 'study', to: 'entertain' });
  a.sample('switch', at, { from: 'study', to: 'entertain' });
  a.refresh(at);
  a.refresh(at);
  const v = a.view();
  assert.equal(v.samples, 3);
  assert.equal(JSON.stringify(state.db.prepare('SELECT * FROM behavior_samples').all()).includes('private.app'), false);
  assert.deepEqual(v.days[day], { manualMin: 20, validSec: 135, restCount: 1, relaySec: 60, relayLaunches: 3, relayLeisureSec: 60, watchSleepHours: 7, switches: 1, phoneSec: 80, phoneLaunches: 2, phoneChanges: 24 });
  const week = v.reports.find(r => r.period === '周 2025-12-29');
  assert.deepEqual(week.stats.manualMin, { days: 2, total: 20, mean: 10 });
  assert.equal(week.stats.phoneSec.days, 1);
  assert.equal(week.end, '2026-01-04');
  assert.equal(week.previous, '周 2025-12-22');
  assert.equal(v.reports.find(r => r.period === '月 2026-01').previous, '月 2025-12');
  assert.equal(a.pending('2026-01-01'), '月 2025-12');
  a.refresh(new Date(2026, 0, 31, 12).getTime());
  assert.equal(a.view().samples, 0);
  assert.equal(a.view().days[day].phoneSec, 80);
  a.refresh(new Date(2027, 0, 1, 12).getTime());
  assert.deepEqual(a.view().days, {});
  assert.deepEqual(a.view().reports, v.reports);
});

test('档案：拒绝非法数据，记忆需明确确认，可修改和遗忘，清空不回填旧日', async t => {
  const { archive: a, dir, write } = setup(t);
  const memory = createMemoryStore({ dataDir: dir });
  const at = new Date(2025, 2, 1, 12).getTime();
  assert.throws(() => a.control('reset'), /无效/);
  assert.throws(() => a.sample('pc', at, { validSec: -1 }), /非负/);
  assert.throws(() => a.sample('switch', at, { from: 'study', to: 'study' }), /无效/);
  write('study', { date: '2025-02-30', minutes: 2, history: [] });
  assert.throws(() => a.refresh(at), /日期/);
  write('study', { date: '2025-03-01', minutes: 2, history: [] });
  a.refresh(at);
  const period = '月 2025-03';
  assert.throws(() => a.remember(memory, period, ''), /记忆/);
  assert.equal(memory.listMemories().items.length, 0);
  a.remember(memory, period, '早上学习');
  a.remember(memory, period, '下午学习');
  assert.equal(memory.listMemories().items.length, 1);
  const item = a.view(memory).reports.find(r => r.period === period).memory;
  assert.equal(item.summary, '下午学习');
  memory.forgetMemory(item.id, { hardDelete: true });
  assert.equal(a.view(memory).reports.find(r => r.period === period).memory, undefined);
  await assert.rejects(a.analyze(period, { enabled: true, local: true, baseUrl: 'https://example.com', model: 'test' }), /回环/);
  a.control('pause');
  a.sample('switch', at, { from: 'study', to: 'entertain' });
  assert.equal(a.view().samples, 0);
  a.control('clear');
  a.control('resume');
  a.refresh(at);
  assert.equal(a.view().reports.length, 0);
});

test('档案：回环分析可落库，晚到数据重算，清除后并发结果不得复活', async t => {
  const { archive: a, write } = setup(t);
  const at = new Date(2026, 0, 1, 12).getTime();
  const period = '月 2026-01';
  let truncated = true;
  const server = createServer((req, res) => {
    req.resume();
    res.end(JSON.stringify({ choices: [{ finish_reason: truncated ? 'length' : 'stop', message: { content: '已整理' } }] }));
  });
  // Windows may assign a low ephemeral port blocked by fetch.
  await new Promise((resolve, reject) => {
    let port = 39370;
    function bind() {
      server.once('error', error => {
        if (error.code === 'EADDRINUSE' && port < 39380) bind();
        else reject(error);
      });
      server.listen(port++, '127.0.0.1');
    }
    server.once('listening', resolve);
    bind();
  });
  t.after(() => server.close());
  const cfg = { enabled: true, local: true, model: 'test', baseUrl: 'http://127.0.0.1:' + server.address().port };
  write('study', { date: '2026-01-01', minutes: 2, history: [] });
  a.refresh(at);
  await assert.rejects(a.analyze(period, cfg), /截断/);
  assert.equal(a.view().reports.find(r => r.period === period).analysis, null);
  truncated = false;
  await a.analyze(period, cfg);
  assert.equal(a.view().reports.find(r => r.period === period).analysis, '已整理');
  write('study', { date: '2026-01-01', minutes: 3, history: [] });
  a.refresh(at);
  assert.equal(a.view().reports.find(r => r.period === period).analysis, null);
  const pending = a.analyze(period, cfg);
  a.control('clear');
  await pending;
  assert.deepEqual(a.view().reports, []);
});

test('behavior backup round trip and invalid sample rollback', t => {
  const from = setup(t), to = setup(t);
  from.archive.sample('switch',Date.now(),{from:'study',to:'entertain'});
  from.archive.refresh();
  from.archive.control('pause');
  const {archive} = exportBackupArchive({dataDir:from.dir,behavior:from.archive,passphrase:'strong-password'});
  assert.equal(restoreBackupArchive({dataDir:to.dir,behavior:to.archive,archive,passphrase:'strong-password'}).ok,true);
  const data = from.archive.snapshot();
  assert.deepEqual(to.archive.snapshot(),data);
  assert.throws(()=>to.archive.restore({...data,samples:[...data.samples,...data.samples]},()=>{}),/重复/);
  assert.deepEqual(to.archive.snapshot(),data);
});

test('study window requires repeated evidence without bridging long sampling gaps', () => {
  const rows = [10,11,12].flatMap(day => {
    const at = new Date(2026,11,day,8).getTime();
    return [0,15,90].map((min,i)=>({day:'2026-12-'+day,at:at+min*60000,seconds:i*720}));
  });
  assert.equal(studyWindow(rows.slice(0,6)),null);
  assert.deepEqual(studyWindow(rows),{hour:8,days:3,observed:3});
  rows[7].seconds=0;
  assert.equal(studyWindow(rows),null);
  assert.throws(()=>studyWindow([{...rows[0],seconds:-1}]),RangeError);
});

test('daily guidance separates missing data, stale sources and due checks', () => {
  const input = { today:'2026-12-17',days:{'2026-12-10':{validSec:600},'2026-12-12':{validSec:0},
    '2026-12-13':{validSec:1200},'2026-12-14':{validSec:3600},'2026-12-17':{validSec:1}},
    mobile:{enabled:true,configured:true,lastUsageDay:'2026-12-13'},watch:{enabled:true},
    valid:{frontSec:0,validSec:0},due:0,lift:{status:'insufficient_data',treatmentCount:1,controlCount:0,
      unavailableControlCount:0,unavailableTreatmentCount:1} };
  const r = dailyGuidance(input);
  assert.equal(r.alerts.length,3);
  assert.equal(r.activeDays,3);
  assert.match(r.advice,/20 分钟/);
  assert.equal(r.experiment.lift,null);
  assert.equal(dailyGuidance({...input,due:1}).due,1);
  assert.match(r.coverageText,/手机用量 0 天/);
  assert.throws(()=>dailyGuidance({...input,due:-1}),/复测/);
  for (const row of Object.values(input.days)) row.switches = 4;
  assert.match(dailyGuidance(input).friction,/3 个学习日/);
  assert.throws(()=>dailyGuidance({...input,today:'invalid'}),/日期/);
});
