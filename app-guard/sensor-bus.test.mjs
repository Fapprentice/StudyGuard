import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createSensorBus, decodeMiBeacon } from './sensor-bus.mjs';
import { rc4Crypt, buildEncParams, createMijiaRadarBridge } from './mijia-radar.mjs';

test('sensor-bus: zero-config plug-and-play device registration and confidence-weighted fusion', () => {
  let now = Date.parse('2026-12-03T19:00:00Z');
  const bus = createSensorBus({ nowFn: () => now });

  // 1. 未知新设备（智能戒指 + 毫米波在座雷达 + iPad）零配置自动接入
  const r1 = bus.ingest({
    deviceId: 'oura-ring-1',
    deviceName: '智能戒指',
    deviceType: 'ring',
    capabilities: ['sleep', 'vital'],
    confidence: 0.95,
    ttlSec: 300,
    signals: { sleepHours: 7.4, sleepScore: 88, hr: 62, stress: 28 },
  });
  assert.equal(r1.ok, true);
  assert.equal(r1.autoRegistered, true);

  const r2 = bus.ingest({
    deviceId: 'desk-mmwave',
    deviceName: '书桌毫米波雷达',
    deviceType: 'radar',
    capabilities: ['presence'],
    confidence: 0.96,
    ttlSec: 60,
    signals: { present: false, awaySec: 960 },
  });
  assert.equal(r2.autoRegistered, true);

  const r3 = bus.ingest({
    deviceId: 'pc-camera',
    deviceName: '本地摄像头',
    deviceType: 'camera',
    ttlSec: 60,
    signals: { present: false, awaySec: 720, ambientLuma: 45, postureHint: 'normal' },
  });
  assert.equal(r3.autoRegistered, true);

  const r4 = bus.ingest({
    deviceId: 'ipad-pro',
    deviceName: 'iPad Pro',
    deviceType: 'tablet',
    ttlSec: 120,
    signals: { entertainSec: 120, studySec: 1800 },
  });
  assert.equal(r4.autoRegistered, true);

  // 多源融合校验：离座取保守最小值（720s），睡眠采纳高置信戒指，跨端专注/娱乐自动聚合
  const f1 = bus.fuse();
  assert.equal(f1.onlineCount, 4);
  assert.equal(f1.presence.present, false);
  assert.equal(f1.presence.awaySec, 720);
  assert.equal(f1.sleep.source, 'oura-ring-1');
  assert.equal(f1.sleep.hours, 7.4);
  assert.equal(f1.vitals.hr, 62);
  assert.equal(f1.environment.ambientLuma, 45);
  assert.equal(f1.mobileEntertainSec, 120);
  assert.equal(f1.crossDeviceStudySec, 1800);

  // 2. 任一在座传感器检测到人回座 -> 融合结果立即切为在座（awaySec = 0）
  bus.ingest({ deviceId: 'desk-mmwave', signals: { present: true, awaySec: 0 } });
  const f2 = bus.fuse();
  assert.equal(f2.presence.present, true);
  assert.equal(f2.presence.awaySec, 0);
});

test('sensor-bus: TTL graceful degradation, invalid input clamping and bounded memory eviction', () => {
  let now = Date.parse('2026-12-03T19:00:00Z');
  const bus = createSensorBus({ nowFn: () => now });

  // 异常输入不抛错且严格物理边界钳位
  assert.equal(bus.ingest(null).ok, false);
  assert.equal(bus.ingest({ deviceId: '' }).ok, false);
  const clamped = bus.ingest({
    deviceId: 'noisy-lamp',
    deviceType: 'lamp',
    ttlSec: 30,
    signals: { ambientLuma: 9999, hr: -50, sleepHours: NaN, postureHint: 'hacked_val' },
  });
  assert.equal(clamped.ok, true);
  assert.equal(clamped.device.signals.ambientLuma, 255);
  assert.equal(clamped.device.signals.hr, 25);
  assert.equal(clamped.device.signals.sleepHours, undefined);
  assert.equal(clamped.device.signals.postureHint, undefined);

  // 推进 45 秒超过 ttlSec=30 -> 自动降级为 stale 并退出实时融合
  now += 45_000;
  const mesh = bus.listDevices();
  assert.equal(mesh.online, 0);
  assert.equal(mesh.devices[0].status, 'stale');
  assert.equal(bus.fuse().environment, null);

  // 注入 70 台设备验证内存严格有界（<= 64）
  for (let i = 0; i < 70; i++) {
    now += 1000;
    bus.ingest({ deviceId: `dev-${i}`, signals: { ambientLuma: 100 } });
  }
  assert.ok(bus.listDevices().total <= 64);
});

test('sensor-bus: atomic persistence across restart, corrupt file recovery and self-describing schema', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-mesh-persist-'));
  try {
    let now = Date.parse('2026-12-03T19:00:00Z');
    const bus1 = createSensorBus({ dataDir: dir, nowFn: () => now });
    assert.equal(bus1.schema().schemaVersion, 'studyguard-sensor-mesh-v1');
    bus1.ingest({ deviceId: 'ha-desk-lamp', deviceName: '书桌台灯', deviceType: 'lamp', ttlSec: 300, signals: { ambientLuma: 135 } });

    // 重启后设备清单自动恢复，不丢失已接入设备
    const bus2 = createSensorBus({ dataDir: dir, nowFn: () => now + 60_000 });
    const mesh = bus2.listDevices();
    assert.equal(mesh.total, 1);
    assert.equal(mesh.online, 1);
    assert.equal(mesh.devices[0].deviceId, 'ha-desk-lamp');

    // 模拟 devices.json 损坏：启动优雅恢复为空网格，绝不崩溃
    writeFileSync(path.join(dir, 'devices.json'), '{broken json', 'utf8');
    const bus3 = createSensorBus({ dataDir: dir, nowFn: () => now });
    assert.equal(bus3.listDevices().total, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('mijia-radar: RC4-1024 round-trip and ES3BB MIoT property ingestion into SensorBus', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-mijia-'));
  try {
    // 1. 验证小米 RC4-1024 对称加解密自洽
    const key = Buffer.from('0123456789abcdef0123456789abcdef', 'hex');
    const plain = Buffer.from('{"did":"123","siid":2,"piid":1078}', 'utf8');
    const enc = rc4Crypt(key, plain);
    assert.notDeepEqual(enc, plain);
    assert.deepEqual(rc4Crypt(key, enc), plain);

    // 2. 验证 buildEncParams 生成完整签名字段
    const ssec = Buffer.from('abcdef0123456789').toString('base64');
    const { params } = buildEncParams('/miotspec/prop/get', ssec, { params: [] }, 1700000000000);
    assert.ok(params.data && params.rc4_hash__ && params.signature && params._nonce && params.ssecurity === ssec);

    // 3. 模拟已绑定 ES3BB 拉取 2.1078(有人=1) / 2.1005(光照=144lx) / 4.1003(电量=92%) 自动注入 SensorBus
    writeFileSync(path.join(dir, 'mijia.json'), JSON.stringify({
      userId: '10001',
      ssecurity: ssec,
      serviceToken: 'mock_token',
      selectedDid: 'es3_did_1',
      selectedName: '领普人体存在传感器ES3',
      selectedModel: 'linp.sensor_occupy.es2',
      devices: [{ did: 'es3_did_1', name: '领普人体存在传感器ES3', model: 'linp.sensor_occupy.es2', isOnline: true }],
    }));

    const bus = createSensorBus({ dataDir: dir });
    const mockFetch = async () => ({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({
        code: 0,
        result: [
          { did: 'es3_did_1', siid: 2, piid: 1078, code: 0, value: 1 },
          { did: 'es3_did_1', siid: 2, piid: 1079, code: 0, value: 0 },
          { did: 'es3_did_1', siid: 2, piid: 1005, code: 0, value: 144 },
          { did: 'es3_did_1', siid: 4, piid: 1003, code: 0, value: 92 },
        ],
      }),
    });

    const bridge = createMijiaRadarBridge({ dataDir: dir, sensorBus: bus, fetchImpl: mockFetch });
    const r = await bridge.pollNow();
    assert.equal(r.ok, true);
    assert.equal(r.reading.present, true);
    assert.equal(r.reading.lux, 144);
    assert.equal(r.reading.battery, 92);

    const fused = bus.fuse();
    assert.equal(fused.presence.present, true);
    assert.ok(fused.presence.sources.includes('mijia-es3_did_1'));
    assert.equal(fused.environment.ambientLuma, 120); // sqrt(144)*10 = 120
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('sensor-bus: local MiBeacon 0xFE95 BLE packet decoding and direct ingest', () => {
  // 构造明文 MiBeacon v5 (frameCtrl=0x5040: hasObject=1, version=5; productId=0x50FB; frameCnt=0x01; obj 0x1017 len=4 val=0(有人) + obj 0x1007 len=3 val=100lux)
  const pkt = Buffer.from([
    0x95, 0xFE,       // Service UUID 0xFE95
    0x40, 0x50,       // frameCtrl (hasObject=1, v5)
    0xFB, 0x50,       // productId (20731 = Linptech ES3BB)
    0x01,             // frameCnt
    0x17, 0x10, 0x04, 0x00, 0x00, 0x00, 0x00, // 0x1017 no-one=0 => present=true
    0x07, 0x10, 0x03, 0x64, 0x00, 0x00,       // 0x1007 lux=100 => ambientLuma=100
  ]).toString('hex');

  const dec = decodeMiBeacon('AA:BB:CC:DD:EE:FF', pkt);
  assert.ok(dec);
  assert.equal(dec.productId, 20731);
  assert.equal(dec.signals.present, true);
  assert.equal(dec.signals.awaySec, 0);
  assert.equal(dec.signals.ambientLuma, 100);

  const bus = createSensorBus();
  const res = bus.ingest({
    deviceId: 'ble-AABBCCDDEEFF',
    deviceName: '领普 ES3BB',
    deviceType: 'radar',
    bleMac: 'AA:BB:CC:DD:EE:FF',
    serviceDataHex: pkt,
  });
  assert.equal(res.ok, true);
  assert.equal(bus.fuse().presence.present, true);
  assert.equal(bus.fuse().environment.ambientLuma, 100);
});

test('mijia-radar: auto-refreshes expired serviceToken via passToken on HTTP 426 and retries poll', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-mijia-refresh-'));
  try {
    const oldSsec = Buffer.from('old_ssecurity_16').toString('base64');
    const newSsec = Buffer.from('new_ssecurity_16').toString('base64');
    writeFileSync(path.join(dir, 'mijia.json'), JSON.stringify({
      userId: '10001',
      ssecurity: oldSsec,
      serviceToken: 'expired_token',
      passToken: 'valid_pass_token',
      selectedDid: 'es3_did_1',
      selectedName: '领普人体存在传感器ES3',
      selectedModel: 'linp.sensor_occupy.es2',
      devices: [{ did: 'es3_did_1', name: '领普人体存在传感器ES3', model: 'linp.sensor_occupy.es2', isOnline: true }],
    }));

    const calls = [];
    const mockFetch = async (url, opts) => {
      calls.push({ url: String(url), cookie: opts?.headers?.Cookie || '' });
      if (String(url).includes('/miotspec/prop/get') && String(opts?.headers?.Cookie || '').includes('expired_token')) {
        return {
          ok: false,
          status: 426,
          text: async () => JSON.stringify({ code: 0, message: 'SERVICETOKEN_EXPIRED' }),
        };
      }
      if (String(url).includes('/pass/serviceLogin')) {
        return {
          ok: true,
          status: 200,
          text: async () => '&&&START&&&' + JSON.stringify({
            code: 0,
            ssecurity: newSsec,
            location: 'https://sts.api.io.mi.com/sts?ticket=ok',
            passToken: 'rotated_pass_token',
          }),
        };
      }
      if (String(url).includes('sts.api.io.mi.com')) {
        return {
          ok: false,
          status: 302,
          headers: {
            getSetCookie: () => ['serviceToken=fresh_token_123; Path=/; HttpOnly'],
            get: () => 'serviceToken=fresh_token_123; Path=/; HttpOnly',
          },
          text: async () => '',
        };
      }
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          code: 0,
          result: [
            { did: 'es3_did_1', siid: 2, piid: 1078, code: 0, value: 1 },
            { did: 'es3_did_1', siid: 2, piid: 1079, code: 0, value: 0 },
            { did: 'es3_did_1', siid: 2, piid: 1005, code: 0, value: 64 },
            { did: 'es3_did_1', siid: 4, piid: 1003, code: 0, value: 98 },
          ],
        }),
      };
    };

    const bus = createSensorBus({ dataDir: dir });
    const bridge = createMijiaRadarBridge({ dataDir: dir, sensorBus: bus, fetchImpl: mockFetch });
    const r = await bridge.pollNow();
    assert.equal(r.ok, true);
    assert.equal(r.reading.present, true);
    assert.equal(r.reading.lux, 64);
    assert.equal(r.reading.battery, 98);
    assert.equal(bridge.status().lastError, '');
    assert.equal(calls.filter((c) => c.url.includes('/pass/serviceLogin')).length, 1);
    assert.ok(calls.some((c) => c.url.includes('/miotspec/prop/get') && c.cookie.includes('fresh_token_123')));
    assert.equal(bus.fuse().presence.present, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('mijia-radar: expired token without passToken fails with clear error and enters backoff', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-mijia-expired-'));
  try {
    writeFileSync(path.join(dir, 'mijia.json'), JSON.stringify({
      userId: '10001',
      ssecurity: Buffer.from('old_ssecurity_16').toString('base64'),
      serviceToken: 'expired_token',
      selectedDid: 'es3_did_1',
    }));
    let fetchCount = 0;
    const bridge = createMijiaRadarBridge({
      dataDir: dir,
      fetchImpl: async () => {
        fetchCount += 1;
        return { ok: false, status: 426, text: async () => '{"code":0,"message":"SERVICETOKEN_EXPIRED"}' };
      },
    });
    const first = await bridge.pollNow();
    assert.equal(first.ok, false);
    assert.match(first.error, /重新扫码/);
    const second = await bridge.pollNow();
    assert.equal(second.ok, false);
    assert.equal(second.skipped, true);
    assert.equal(second.backoff, true);
    assert.equal(fetchCount, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
