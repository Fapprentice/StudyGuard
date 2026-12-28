// 能力插件：本地摄像头视觉感知（vision-camera）
// 纯内存遥测，绝不保存或上传图像帧；关闭插件时清零全部遥测并从感知总线移除，拒绝 /api/camera/pulse。

import { sendJson } from './http-utils.mjs';

export function createCameraPlugin({ sensorBus, emitSystemPulse }) {
  if (!sensorBus || typeof sensorBus.ingest !== 'function') {
    throw new TypeError('createCameraPlugin requires sensorBus with ingest()');
  }
  if (typeof emitSystemPulse !== 'function') {
    throw new TypeError('createCameraPlugin requires emitSystemPulse function');
  }

  const cameraState = {
    enabled: false,
    present: false,
    awaySec: 0,
    ambientLuma: 120,
    postureHint: 'normal',
    updatedAt: 0,
  };
  let lastCameraCarePulseAt = 0;

  function resetState() {
    cameraState.enabled = false;
    cameraState.present = false;
    cameraState.awaySec = 0;
    cameraState.ambientLuma = 120;
    cameraState.postureHint = 'normal';
    cameraState.updatedAt = 0;
  }

  return {
    id: 'vision-camera',
    name: '摄像头视觉感知',
    description: '按需开启本机摄像头监测在座、坐姿与环境光，支持向副脑抓拍单帧画面（数据不出本机）。',
    category: 'sensor',
    uiSlots: ['deskVision', 'deskCamSnapBtn'],
    service: cameraState,

    getStatus(enabled) {
      if (!enabled) return { state: 'disabled', label: '插件已关闭' };
      const fresh = cameraState.enabled && (Date.now() - cameraState.updatedAt < 30_000);
      return {
        state: fresh ? 'active' : 'standby',
        label: fresh ? (cameraState.present ? '在座感知中' : `离开 ${cameraState.awaySec}s`) : '待机（点击顶栏眼睛开启）',
      };
    },

    onDisable() {
      resetState();
      if (typeof sensorBus.removeDevice === 'function') {
        sensorBus.removeDevice('pc-camera');
      }
      emitSystemPulse('camera_disabled', '', { enabled: false });
    },

    dispose() {
      resetState();
      if (typeof sensorBus.removeDevice === 'function') {
        sensorBus.removeDevice('pc-camera');
      }
    },

    matchesRoute(url, method) {
      return url === '/api/camera/pulse' && method === 'POST';
    },

    async handleRoute(req, res, { port, cors, originOk, readBody }) {
      if (!originOk(req, port)) {
        sendJson(res, 403, { ok: false, msg: '只接受本机调用' }, cors);
        return true;
      }
      const body = await readBody(req);
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        sendJson(res, 400, { ok: false, error: 'invalid_payload', msg: '请求体必须是 JSON 对象' }, cors);
        return true;
      }
      const active = body.enabled !== false;
      const rawLuma = body.ambientLuma === undefined || body.ambientLuma === null ? 120 : Number(body.ambientLuma);
      const rawAway = body.awaySec === undefined || body.awaySec === null ? 0 : Number(body.awaySec);
      cameraState.enabled = active;
      cameraState.present = Boolean(body.present);
      cameraState.awaySec = Number.isFinite(rawAway) ? Math.max(0, Math.round(rawAway)) : 0;
      cameraState.ambientLuma = Number.isFinite(rawLuma) ? Math.max(0, Math.min(255, Math.round(rawLuma))) : 120;
      cameraState.postureHint = ['normal', 'too_close', 'dark_room'].includes(body.postureHint) ? body.postureHint : 'normal';
      cameraState.updatedAt = Date.now();

      if (!active) {
        if (typeof sensorBus.removeDevice === 'function') sensorBus.removeDevice('pc-camera');
        emitSystemPulse('camera_disabled', '', { enabled: false });
      } else {
        sensorBus.ingest({
          deviceId: 'pc-camera',
          deviceName: '本地视觉感知',
          deviceType: 'camera',
          capabilities: ['presence', 'environment'],
          ttlSec: 30,
          confidence: 0.9,
          signals: {
            present: cameraState.present,
            awaySec: cameraState.awaySec,
            ambientLuma: cameraState.ambientLuma,
            postureHint: cameraState.postureHint,
          },
        });
      }

      const nowMs = Date.now();
      if (active && cameraState.present && nowMs - lastCameraCarePulseAt >= 20 * 60_000) {
        if (cameraState.postureHint === 'too_close') {
          lastCameraCarePulseAt = nowMs;
          emitSystemPulse('camera_care', '◉ 视觉护眼提醒：距离屏幕偏近，建议微微后仰放松颈椎与睫状肌', { priority: 'low' });
        } else if (cameraState.ambientLuma < 28 && (new Date().getHours() >= 19 || new Date().getHours() < 6)) {
          lastCameraCarePulseAt = nowMs;
          emitSystemPulse('camera_care', '◉ 环境光偏暗（亮度 ' + cameraState.ambientLuma + '）：建议打开台灯，避免夜间用眼疲劳', { priority: 'low' });
        }
      }
      sendJson(res, 200, { ok: true, cameraState }, cors);
      return true;
    },
  };
}
