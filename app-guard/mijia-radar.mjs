// StudyGuard 3.0 内置米家设备直连模块（零第三方软件、纯 Node.js 零依赖）
//
// 能力：
//   1. 米家官方二维码扫码授权（account.xiaomi.com/longPolling/loginUrl），凭据仅存于本机 DATA_DIR/mijia.json
//   2. 自动发现名下的领普 ES3BB（linp.sensor_occupy.es2）及其他人体存在/光照传感器
//   3. 每 15 秒通过 MIoT RC4 签名接口拉取真实在座状态（2.1078）、无人时长（2.1079）、光照度（2.1005）与电量（4.1003）
//   4. 自动写入 SENSOR_BUS 通用设备感知总线，无缝驱动纸质书离线学习续计、离座休整自动裁决与夜间暗光护眼

import { createHash, randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync, renameSync, unlinkSync, mkdirSync } from 'node:fs';
import path from 'node:path';

const MI_UA = 'Android-7.1.1-1.0.0-ONEPLUS A3010-136-136-1080-1920-com.xiaomi.smarthome-7.1.1-123456';

// 标准小米 RC4-1024 加解密（KSA + 丢弃前 1024 字节密钥流）
export function rc4Crypt(keyBuf, dataBuf) {
  const S = new Uint8Array(256);
  for (let i = 0; i < 256; i++) S[i] = i;
  let j = 0;
  for (let i = 0; i < 256; i++) {
    j = (j + S[i] + keyBuf[i % keyBuf.length]) & 255;
    const tmp = S[i]; S[i] = S[j]; S[j] = tmp;
  }
  let i = 0;
  j = 0;
  // 丢弃前 1024 字节（Xiaomi MIoT 协议要求）
  for (let k = 0; k < 1024; k++) {
    i = (i + 1) & 255;
    j = (j + S[i]) & 255;
    const tmp = S[i]; S[i] = S[j]; S[j] = tmp;
  }
  const out = Buffer.allocUnsafe(dataBuf.length);
  for (let k = 0; k < dataBuf.length; k++) {
    i = (i + 1) & 255;
    j = (j + S[i]) & 255;
    const tmp = S[i]; S[i] = S[j]; S[j] = tmp;
    out[k] = dataBuf[k] ^ S[(S[i] + S[j]) & 255];
  }
  return out;
}

export function generateNonce(nowMs = Date.now()) {
  const rand = randomBytes(8);
  const mins = Math.floor(nowMs / 60000);
  const tsBuf = Buffer.alloc(4);
  tsBuf.writeUInt32BE(mins >>> 0, 0);
  return Buffer.concat([rand, tsBuf]).toString('base64');
}

export function computeSignedNonce(ssecurityB64, nonceB64) {
  const h = createHash('sha256');
  h.update(Buffer.from(ssecurityB64, 'base64'));
  h.update(Buffer.from(nonceB64, 'base64'));
  return h.digest('base64');
}

export function generateEncSignature(method, uri, signedNonceB64, params) {
  const cleanUri = String(uri || '').replace(/^\/app/, '');
  const parts = [String(method || 'POST').toUpperCase(), cleanUri];
  for (const k of Object.keys(params).sort()) {
    parts.push(`${k}=${params[k]}`);
  }
  parts.push(signedNonceB64);
  return createHash('sha1').update(parts.join('&'), 'utf8').digest('base64');
}

export function buildEncParams(uri, ssecurityB64, dataObj, nowMs = Date.now()) {
  const nonce = generateNonce(nowMs);
  const signedNonce = computeSignedNonce(ssecurityB64, nonce);
  const keyBuf = Buffer.from(signedNonce, 'base64');
  const params = { data: JSON.stringify(dataObj) };
  params.rc4_hash__ = generateEncSignature('POST', uri, signedNonce, params);
  for (const k of Object.keys(params)) {
    params[k] = rc4Crypt(keyBuf, Buffer.from(String(params[k]), 'utf8')).toString('base64');
  }
  params.signature = generateEncSignature('POST', uri, signedNonce, params);
  params.ssecurity = ssecurityB64;
  params._nonce = nonce;
  return { params, signedNonce };
}

function stripMiPrefix(text) {
  return String(text || '').replace(/^&&&START&&&/, '').trim();
}

function luxToLuma(lux) {
  const v = Number(lux);
  if (!Number.isFinite(v) || v < 0) return 120;
  return Math.max(0, Math.min(255, Math.round(Math.sqrt(v) * 10)));
}

export function createMijiaRadarBridge({
  dataDir,
  sensorBus,
  secretStore = null,
  fetchImpl = globalThis.fetch,
  log = () => {},
  onEvent = () => {},
}) {
  const credPath = path.join(dataDir, 'mijia.json');
  const SECRET_FIELDS = ['serviceToken', 'ssecurity', 'passToken'];
  let cred = null;
  let qrSession = null; // { status, qrUrl, loginUrl, startedAt, error }
  let lastReading = null;
  let lastError = '';
  let pollingBusy = false;
  let backoffUntilMs = 0;

  function loadCred() {
    try {
      const raw = JSON.parse(readFileSync(credPath, 'utf8'));
      if (raw && raw.userId && raw.ssecurity && raw.serviceToken) {
        const hadPlaintext = secretStore && SECRET_FIELDS.some((f) => typeof raw[f] === 'string' && raw[f] && !raw[f].startsWith('enc:v1:'));
        cred = secretStore ? secretStore.unprotectFields(raw, SECRET_FIELDS) : raw;
        if (hadPlaintext) saveCred(cred); // 自动将旧版明文凭据升级为 DPAPI/AES 密文落盘
      }
    } catch {
      cred = null;
    }
    return cred;
  }

  function saveCred(next) {
    cred = next;
    try {
      mkdirSync(path.dirname(credPath), { recursive: true });
      const tmp = `${credPath}.${process.pid}.tmp`;
      const diskObj = secretStore ? secretStore.protectFields(next, SECRET_FIELDS) : next;
      writeFileSync(tmp, JSON.stringify(diskObj, null, 2), 'utf8');
      renameSync(tmp, credPath);
    } catch (e) {
      log('MIJIA-SAVE-ERR', '', e.message);
    }
  }

  loadCred();

  function parseMiotError(status, rawText) {
    const trimmed = String(rawText || '').trim();
    let parsed = null;
    if (trimmed.startsWith('{')) {
      try { parsed = JSON.parse(trimmed); } catch (err) {
        if (!(err instanceof SyntaxError)) throw err;
      }
    }
    const msg = String((parsed && (parsed.message || parsed.desc)) || trimmed || '').slice(0, 160);
    const code = parsed && parsed.code !== undefined ? parsed.code : null;
    const tokenExpired = status === 401
      || status === 426
      || code === -8
      || /SERVICETOKEN_EXPIRED|serviceToken.*expired|unauthorized/i.test(msg);
    return {
      code,
      message: msg || `MIoT HTTP ${status}`,
      tokenExpired,
    };
  }

  async function refreshServiceToken() {
    if (!cred || !cred.userId || !cred.passToken) {
      throw new Error('米家登录凭证已过期，请重新扫码授权');
    }
    const loginRes = await fetchImpl('https://account.xiaomi.com/pass/serviceLogin?sid=xiaomiio&_json=true', {
      headers: {
        'User-Agent': MI_UA,
        Cookie: `userId=${cred.userId}; passToken=${cred.passToken}`,
      },
      signal: AbortSignal.timeout(10000),
    });
    const loginText = stripMiPrefix(await loginRes.text());
    let loginData = null;
    try { loginData = JSON.parse(loginText); } catch (err) {
      if (!(err instanceof SyntaxError)) throw err;
    }
    if (!loginRes.ok || !loginData || loginData.code !== 0 || !loginData.location || !loginData.ssecurity) {
      throw new Error('米家登录凭证已过期，请重新扫码授权');
    }
    const stRes = await fetchImpl(loginData.location, {
      headers: { 'User-Agent': MI_UA },
      redirect: 'manual',
      signal: AbortSignal.timeout(10000),
    });
    const setCookies = typeof stRes.headers.getSetCookie === 'function'
      ? stRes.headers.getSetCookie()
      : [stRes.headers.get('set-cookie') || ''];
    let serviceToken = '';
    for (const c of setCookies) {
      const m = String(c).match(/serviceToken=([^;]+)/);
      if (m && m[1]) { serviceToken = m[1]; break; }
    }
    if (!serviceToken) {
      throw new Error('未能刷新米家 serviceToken，请重新扫码授权');
    }
    saveCred({
      ...cred,
      ssecurity: String(loginData.ssecurity),
      serviceToken,
      passToken: String(loginData.passToken || cred.passToken),
      refreshedAt: new Date().toISOString(),
    });
    backoffUntilMs = 0;
    log('MIJIA-TOKEN-REFRESH', '', '自动刷新米家 serviceToken 成功');
    return true;
  }

  async function miotPost(uri, dataObj, { allowRefresh = true } = {}) {
    if (!cred || !cred.ssecurity || !cred.serviceToken || !cred.userId) {
      throw new Error('未授权米家账号');
    }
    const { params, signedNonce } = buildEncParams(uri, cred.ssecurity, dataObj);
    const body = new URLSearchParams(params).toString();
    const cookie = [
      `userId=${cred.userId}`,
      `yetAnotherServiceToken=${cred.serviceToken}`,
      `serviceToken=${cred.serviceToken}`,
      `locale=zh_CN`,
      `timezone=GMT+08:00`,
      `is_daylight=0`,
      `dst_offset=0`,
      `channel=MI_APP_STORE`,
    ].join('; ');
    const res = await fetchImpl(`https://api.io.mi.com/app${uri}`, {
      method: 'POST',
      headers: {
        'User-Agent': MI_UA,
        'x-xiaomi-protocal-flag-cli': 'PROTOCAL-HTTP2',
        'MIOT-ENCRYPT-ALGORITHM': 'ENCRYPT-RC4',
        'Content-Type': 'application/x-www-form-urlencoded',
        Cookie: cookie,
      },
      body,
      signal: AbortSignal.timeout(12000),
    });
    const rawText = await res.text();
    if (!res.ok) {
      const errInfo = parseMiotError(res.status, rawText);
      if (errInfo.tokenExpired) {
        if (allowRefresh && cred.passToken) {
          try {
            await refreshServiceToken();
            return miotPost(uri, dataObj, { allowRefresh: false });
          } catch (refreshErr) {
            backoffUntilMs = Date.now() + 5 * 60_000;
            throw refreshErr;
          }
        }
        backoffUntilMs = Date.now() + 5 * 60_000;
        throw new Error('米家登录凭证已过期，请重新扫码授权');
      }
      throw new Error(`MIoT HTTP ${res.status}: ${errInfo.message}`);
    }
    const trimmed = rawText.trim();
    const decrypted = trimmed.startsWith('{')
      ? trimmed
      : rc4Crypt(Buffer.from(signedNonce, 'base64'), Buffer.from(trimmed, 'base64')).toString('utf8');
    const parsed = JSON.parse(decrypted);
    if (parsed.code !== 0 && parsed.code !== undefined) {
      const errInfo = parseMiotError(res.status, decrypted);
      if (errInfo.tokenExpired && allowRefresh && cred.passToken) {
        try {
          await refreshServiceToken();
          return miotPost(uri, dataObj, { allowRefresh: false });
        } catch (refreshErr) {
          backoffUntilMs = Date.now() + 5 * 60_000;
          throw refreshErr;
        }
      }
      if (errInfo.tokenExpired) backoffUntilMs = Date.now() + 5 * 60_000;
      throw new Error(`MIoT code ${parsed.code}: ${parsed.message || '请求失败'}`);
    }
    backoffUntilMs = 0;
    return parsed.result || parsed;
  }

  async function discoverDevices() {
    const result = await miotPost('/home/device_list', { getVirtualModel: false, getHuamiDevices: 0 });
    const list = Array.isArray(result && result.list) ? result.list : [];
    const presenceList = list.filter((d) => {
      const m = String((d && d.model) || '').toLowerCase();
      const n = String((d && d.name) || '');
      return m.includes('occupy') || m.includes('es2') || m.includes('es3') || m.includes('motion') || /存在|人体|雷达|ES3/i.test(n);
    });
    const mapped = presenceList.map((d) => ({
      did: String(d.did),
      name: String(d.name || d.model || d.did),
      model: String(d.model || ''),
      isOnline: !!d.isOnline,
    }));
    if (cred) {
      const target = mapped.find((d) => /es2|es3|occupy/i.test(d.model) || /ES3|存在/i.test(d.name)) || mapped[0] || null;
      saveCred({
        ...cred,
        devices: mapped,
        selectedDid: (cred.selectedDid && mapped.some((x) => x.did === cred.selectedDid)) ? cred.selectedDid : (target ? target.did : ''),
        selectedName: target ? target.name : (cred.selectedName || ''),
        selectedModel: target ? target.model : (cred.selectedModel || ''),
      });
    }
    return mapped;
  }

  async function startQrLogin() {
    const url = `https://account.xiaomi.com/longPolling/loginUrl?_group=DEFAULT&_qrsize=240&qs=${encodeURIComponent('?sid=xiaomiio&_json=true')}&biz=&sid=xiaomiio&_hasLogo=false&_sign=&serviceParam=&_locale=zh_CN&_dc=${Date.now()}`;
    const res = await fetchImpl(url, {
      headers: { 'User-Agent': MI_UA },
      signal: AbortSignal.timeout(10000),
    });
    const data = JSON.parse(stripMiPrefix(await res.text()));
    if (!data || !data.qr || !data.lp) {
      return { ok: false, error: '获取米家登录二维码失败' };
    }
    const sessionId = randomBytes(6).toString('hex');
    qrSession = {
      id: sessionId,
      status: 'waiting', // waiting | confirmed | expired | error
      qrUrl: data.qr,
      loginUrl: data.loginUrl || '',
      startedAt: Date.now(),
      timeoutSec: Number(data.timeout) || 300,
      error: '',
    };

    // 后台长轮询等待手机米家 App 扫码确认
    (async () => {
      try {
        const lpRes = await fetchImpl(data.lp, {
          headers: { 'User-Agent': MI_UA },
          signal: AbortSignal.timeout(Math.min(280_000, (qrSession.timeoutSec || 240) * 1000)),
        });
        const lpData = JSON.parse(stripMiPrefix(await lpRes.text()));
        if (!qrSession || qrSession.id !== sessionId) return;
        if (!lpData || !lpData.location || !lpData.ssecurity || !lpData.userId) {
          qrSession.status = 'expired';
          qrSession.error = '二维码已过期，请重新获取';
          return;
        }
        // 换取 serviceToken Cookie
        const stRes = await fetchImpl(lpData.location, {
          headers: { 'User-Agent': MI_UA },
          redirect: 'manual',
          signal: AbortSignal.timeout(10000),
        });
        const setCookies = typeof stRes.headers.getSetCookie === 'function'
          ? stRes.headers.getSetCookie()
          : [stRes.headers.get('set-cookie') || ''];
        let serviceToken = '';
        for (const c of setCookies) {
          const m = String(c).match(/serviceToken=([^;]+)/);
          if (m && m[1]) { serviceToken = m[1]; break; }
        }
        if (!serviceToken) {
          qrSession.status = 'error';
          qrSession.error = '未能换取米家 serviceToken';
          return;
        }
        saveCred({
          userId: String(lpData.userId),
          cUserId: String(lpData.cUserId || ''),
          ssecurity: String(lpData.ssecurity),
          serviceToken,
          passToken: String(lpData.passToken || ''),
          boundAt: new Date().toISOString(),
          devices: [],
          selectedDid: '',
        });
        qrSession.status = 'confirmed';
        try {
          const found = await discoverDevices();
          onEvent('mijia_bound', `🔌 米家授权成功，已发现 ${found.length} 个存在感知设备${cred.selectedName ? `（已锁定「${cred.selectedName}」）` : ''}`);
          await pollNow();
        } catch (e) {
          log('MIJIA-DISC-ERR', '', e.message);
        }
      } catch (e) {
        if (qrSession && qrSession.id === sessionId && qrSession.status === 'waiting') {
          qrSession.status = 'expired';
          qrSession.error = e.name === 'TimeoutError' ? '扫码超时，请重新获取二维码' : (e.message || '扫码轮询中断');
        }
      }
    })();

    return { ok: true, qrUrl: data.qr, loginUrl: data.loginUrl || '', timeoutSec: qrSession.timeoutSec };
  }

  async function pollNow({ force = false } = {}) {
    if (pollingBusy || !cred || !cred.selectedDid) return { ok: false, skipped: true };
    if (!force && backoffUntilMs > Date.now()) {
      return { ok: false, skipped: true, backoff: true, error: lastError };
    }
    pollingBusy = true;
    try {
      const did = cred.selectedDid;
      // 领普 ES3BB（linp.sensor_occupy.es2）核心 MIoT 属性 + 通用存在传感器回退属性
      const reqProps = [
        { did, siid: 2, piid: 1078 }, // occupancy (0/1)
        { did, siid: 2, piid: 1079 }, // no-one duration
        { did, siid: 2, piid: 1005 }, // illuminance (lux)
        { did, siid: 4, piid: 1003 }, // battery (%)
        { did, siid: 2, piid: 1 },    // fallback occupancy
      ];
      const res = await miotPost('/miotspec/prop/get', { params: reqProps });
      const rows = Array.isArray(res) ? res : (Array.isArray(res && res.list) ? res.list : []);
      const getVal = (siid, piid) => {
        const hit = rows.find((r) => r && r.siid === siid && r.piid === piid && r.code === 0);
        return hit ? hit.value : undefined;
      };
      const occRaw = getVal(2, 1078) ?? getVal(2, 1);
      const noOneRaw = getVal(2, 1079);
      const luxRaw = getVal(2, 1005);
      const batRaw = getVal(4, 1003);

      const present = occRaw !== undefined ? (occRaw === true || Number(occRaw) >= 1) : null;
      const awaySec = present === false && Number.isFinite(Number(noOneRaw))
        ? Math.max(0, Math.round(Number(noOneRaw) * (Number(noOneRaw) <= 120 ? 60 : 1)))
        : 0;
      const ambientLuma = luxRaw !== undefined ? luxToLuma(luxRaw) : undefined;

      const signals = {};
      if (present !== null) {
        signals.present = present;
        signals.awaySec = awaySec;
      }
      if (ambientLuma !== undefined) {
        signals.ambientLuma = ambientLuma;
        if (ambientLuma < 28) signals.postureHint = 'dark_room';
      }

      if (Object.keys(signals).length && sensorBus) {
        sensorBus.ingest({
          deviceId: `mijia-${did}`,
          deviceName: cred.selectedName || '领普 ES3 书桌雷达',
          deviceType: 'radar',
          capabilities: ['presence', 'environment'],
          confidence: 0.96,
          ttlSec: 180,
          signals,
        });
      }
      lastReading = {
        did,
        name: cred.selectedName || '领普 ES3',
        present,
        awaySec,
        lux: luxRaw ?? null,
        ambientLuma: ambientLuma ?? null,
        battery: batRaw ?? null,
        updatedAt: new Date().toISOString(),
      };
      lastError = '';
      return { ok: true, reading: lastReading };
    } catch (e) {
      lastError = e.message || String(e);
      log('MIJIA-POLL-ERR', '', lastError);
      return { ok: false, error: lastError };
    } finally {
      pollingBusy = false;
    }
  }

  function selectDevice(did) {
    if (!cred) return { ok: false, error: '未授权米家' };
    const found = (cred.devices || []).find((d) => d.did === String(did));
    if (!found) return { ok: false, error: '设备不存在' };
    saveCred({ ...cred, selectedDid: found.did, selectedName: found.name, selectedModel: found.model });
    return { ok: true, selected: found };
  }

  function logout() {
    cred = null;
    qrSession = null;
    lastReading = null;
    lastError = '';
    backoffUntilMs = 0;
    try { unlinkSync(credPath); } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    return { ok: true };
  }

  function status() {
    return {
      bound: !!(cred && cred.serviceToken),
      userId: cred ? cred.userId : '',
      boundAt: cred ? cred.boundAt : '',
      selectedDid: cred ? (cred.selectedDid || '') : '',
      selectedName: cred ? (cred.selectedName || '') : '',
      devices: cred ? (cred.devices || []) : [],
      qr: qrSession ? {
        status: qrSession.status,
        qrUrl: qrSession.qrUrl,
        error: qrSession.error,
      } : null,
      lastReading,
      lastError,
    };
  }

  return {
    startQrLogin,
    discoverDevices,
    pollNow,
    selectDevice,
    logout,
    status,
  };
}
