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

    async handleRoute(req, res, { port, cors, originOk, readBody, isPluginActive = null }) {
      if (!originOk(req, port)) {
        sendJson(res, 403, { ok: false, msg: '只接受本机调用' }, cors);
        return true;
      }
      const body = await readBody(req);
      if (typeof isPluginActive === 'function' && !isPluginActive()) {
        sendJson(res, 503, {
          ok: false,
          error: 'plugin_disabled',
          pluginId: 'vision-camera',
          msg: '能力插件「摄像头视觉感知」当前已关闭，请在插件管理中启用。',
        }, cors);
        return true;
      }
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        sendJson(res, 400, { ok: false, error: 'invalid_payload', msg: '请求体必须是 JSON 对象' }, cors);
        return true;
      }
      if (body.enabled !== undefined && typeof body.enabled !== 'boolean') {
        sendJson(res, 400, { ok: false, error: 'invalid_payload', msg: 'enabled 必须是布尔值' }, cors);
        return true;
      }
      if (body.present !== undefined && typeof body.present !== 'boolean') {
        sendJson(res, 400, { ok: false, error: 'invalid_payload', msg: 'present 必须是布尔值' }, cors);
        return true;
      }
      const active = body.enabled === undefined ? true : body.enabled;
      let awaySec = 0;
      if (body.awaySec !== undefined && body.awaySec !== null) {
        if (typeof body.awaySec !== 'number' || !Number.isFinite(body.awaySec) || body.awaySec < 0) {
          sendJson(res, 400, { ok: false, error: 'invalid_payload', msg: 'awaySec 必须是非负有限数值' }, cors);
          return true;
        }
        awaySec = Math.round(body.awaySec);
      }
      let ambientLuma = 120;
      if (body.ambientLuma !== undefined && body.ambientLuma !== null) {
        if (typeof body.ambientLuma !== 'number' || !Number.isFinite(body.ambientLuma) || body.ambientLuma < 0 || body.ambientLuma > 255) {
          sendJson(res, 400, { ok: false, error: 'invalid_payload', msg: 'ambientLuma 必须是 0~255 之间的有限数值' }, cors);
          return true;
        }
        ambientLuma = Math.round(body.ambientLuma);
      }
      let postureHint = 'normal';
      if (body.postureHint !== undefined && body.postureHint !== null) {
        if (!['normal', 'too_close', 'dark_room'].includes(body.postureHint)) {
          sendJson(res, 400, { ok: false, error: 'invalid_payload', msg: 'postureHint 仅允许 normal / too_close / dark_room' }, cors);
          return true;
        }
        postureHint = body.postureHint;
      }
      cameraState.enabled = active;
      cameraState.present = active ? Boolean(body.present) : false;
      cameraState.awaySec = awaySec;
      cameraState.ambientLuma = ambientLuma;
      cameraState.postureHint = postureHint;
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
