// Aurora 前端插件模块：纯本地零上传摄像头视觉感知（对应后端 plugin-camera.mjs）

function initAuroraVision() {
  const core = window.__sgCore;
  const deskVisionBtn = document.getElementById('deskVision');
  if (!core || !deskVisionBtn) return;

  const { api, showToast, panel } = core;
  let visionStatusText = '◉ 视觉感知：关';
  function syncDeskVision(mode, label) {
    visionStatusText = label;
    deskVisionBtn.dataset.vision = mode;
    deskVisionBtn.setAttribute('aria-pressed', String(mode !== 'off'));
    deskVisionBtn.setAttribute('aria-label', label);
  }

  let stream = null;
  let video = null;
  let canvas = null;
  let ctx = null;
  let timer = null;
  let firstSampleTimer = null;
  let wantCam = false;
  let starting = false;
  let sampling = false;
  let prevFrame = null;
  let lastPresentAt = Date.now();
  let faceDet = null;
  try {
    if (typeof FaceDetector !== 'undefined') faceDet = new FaceDetector({ fastMode: true, maxDetectedFaces: 1 });
  } catch (err) { console.warn('[aurora-vision]', err); }

  async function sampleFrame() {
    if (sampling || !video || !ctx || video.readyState < 2) return;
    sampling = true;
    try {
      ctx.drawImage(video, 0, 0, 160, 120);
      const img = ctx.getImageData(0, 0, 160, 120).data;

      let lumaSum = 0;
      let diffSum = 0;
      let centerCount = 0;
      let darkSkinOrFg = 0;
      const curGray = new Uint8Array(160 * 120);
      for (let y = 0; y < 120; y++) {
        for (let x = 0; x < 160; x++) {
          const idx = (y * 160 + x) * 4;
          const g = Math.round(img[idx] * 0.299 + img[idx + 1] * 0.587 + img[idx + 2] * 0.114);
          curGray[y * 160 + x] = g;
          lumaSum += g;
          if (x >= 35 && x <= 125 && y >= 15 && y <= 110) {
            centerCount++;
            if (prevFrame) diffSum += Math.abs(g - prevFrame[y * 160 + x]);
            const r = img[idx], gr = img[idx + 1], b = img[idx + 2];
            if (r > 70 && gr > 40 && b > 25 && r > gr && r > b && (r - Math.min(gr, b)) > 15) {
              darkSkinOrFg++;
            }
          }
        }
      }
      const ambientLuma = Math.round(lumaSum / (160 * 120));
      const avgDiff = prevFrame && centerCount ? diffSum / centerCount : 0;
      const fgRatio = centerCount ? darkSkinOrFg / centerCount : 0;
      prevFrame = curGray;

      let present = avgDiff > 3.2 || fgRatio > 0.06;
      let postureHint = ambientLuma < 28 ? 'dark_room' : 'normal';
      if (faceDet) {
        try {
          const faces = await faceDet.detect(canvas);
          if (faces && faces.length > 0) {
            present = true;
            const box = faces[0].boundingBox;
            if (box && box.width / 160 > 0.44) postureHint = 'too_close';
          } else if (avgDiff < 2.2) {
            present = false;
          }
        } catch (err) { console.warn('[aurora-vision]', err); }
      }

      const now = Date.now();
      if (present) lastPresentAt = now;
      const awaySec = present ? 0 : Math.max(0, Math.round((now - lastPresentAt) / 1000));

      syncDeskVision(
        present ? 'on' : 'away',
        present
          ? `视觉感知：在座 · 光照 ${ambientLuma}`
          : `视觉感知：离座 ${awaySec >= 60 ? Math.floor(awaySec / 60) + '分' : awaySec + '秒'}`
      );

      try {
        const res = await api('/api/camera/pulse', {
          method: 'POST',
          body: JSON.stringify({ enabled: true, present, awaySec, ambientLuma, postureHint }),
        });
        if (res && res.error === 'plugin_disabled') {
          showToast('摄像头视觉感知插件已关闭，已停止采集');
          await stopCam(true);
        }
      } catch (err) { console.warn('[aurora-vision]', err); }
    } finally {
      sampling = false;
    }
  }

  async function stopCam(silent = false) {
    wantCam = false;
    starting = false;
    clearInterval(timer);
    clearTimeout(firstSampleTimer);
    timer = null;
    firstSampleTimer = null;
    if (video) {
      try { video.pause(); } catch (err) { console.warn('[aurora-vision]', err); }
      try { video.srcObject = null; } catch (err) { console.warn('[aurora-vision]', err); }
      video = null;
    }
    if (stream) {
      stream.getTracks().forEach((t) => { try { t.stop(); } catch (err) { console.warn('[aurora-vision]', err); } });
      stream = null;
    }
    prevFrame = null;
    localStorage.setItem('sg3_cam_on', '0');
    syncDeskVision('off', '视觉感知：已关闭');
    if (!silent) {
      try {
        await api('/api/camera/pulse', { method: 'POST', body: JSON.stringify({ enabled: false }) });
      } catch (err) { console.warn('[aurora-vision]', err); }
    }
  }

  async function startCam() {
    if (starting || stream) return;
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      showToast('当前环境不支持摄像头接口');
      return;
    }
    wantCam = true;
    starting = true;
    syncDeskVision('starting', '视觉感知：正在启动…');
    try {
      const acquired = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 2, max: 5 } },
        audio: false,
      });
      if (!wantCam) {
        acquired.getTracks().forEach((t) => { try { t.stop(); } catch (err) { console.warn('[aurora-vision]', err); } });
        starting = false;
        return;
      }
      stream = acquired;
      video = document.createElement('video');
      video.srcObject = stream;
      video.muted = true;
      video.playsInline = true;
      await video.play();
      if (!wantCam) {
        await stopCam(true);
        return;
      }
      canvas = document.createElement('canvas');
      canvas.width = 160;
      canvas.height = 120;
      ctx = canvas.getContext('2d', { willReadFrequently: true });
      lastPresentAt = Date.now();
      starting = false;
      localStorage.setItem('sg3_cam_on', '1');
      syncDeskVision('on', '视觉感知：已开启（本地离线分析）');
      timer = setInterval(sampleFrame, 5000);
      firstSampleTimer = setTimeout(sampleFrame, 800);
      showToast('◉ 本地视觉感知已开启（纯离线内存分析，绝不存图或上传）');
    } catch (e) {
      starting = false;
      const reason = e && e.name === 'NotFoundError'
        ? '没有检测到摄像头，请检查设备连接后重试'
        : (e && e.name === 'NotAllowedError'
          ? '没有摄像头访问权限，请在系统设置中允许后重试'
          : (e && e.name === 'NotReadableError'
            ? '摄像头无法读取，可能正被其他应用占用'
            : '摄像头启动失败，请检查设备和系统权限'));
      showToast(`${reason}；视觉感知保持关闭`);
      await stopCam(true);
    }
  }

  deskVisionBtn.onclick = () => {
    const active = Boolean(stream || starting || wantCam);
    const body = panel('视觉感知', [visionStatusText, '本机分析在座状态、环境光与距离。只提交检测结果，不存储或上传画面。'], {
      [active ? '关闭感知' : '开启感知']: () => (active ? stopCam(false) : startCam()),
    });
    const permission = document.createElement('p');
    body.append(permission);
    permission.textContent = '摄像头权限 · 系统未提供查询';
    if (navigator.permissions) navigator.permissions.query({ name: 'camera' }).then((p) => {
      permission.textContent = '摄像头权限 · ' + ({ granted: '已授权', denied: '已拒绝', prompt: '开启时询问' })[p.state];
    }, (err) => { permission.textContent = '权限查询失败 · ' + err.message; });
  };

  window.__captureVisionFrame = () => {
    if (!stream || !video || video.readyState < 2) return null;
    const vw = video.videoWidth || 320;
    const vh = video.videoHeight || 240;
    const scale = Math.min(1, 640 / Math.max(vw, vh));
    const snap = document.createElement('canvas');
    snap.width = Math.max(1, Math.round(vw * scale));
    snap.height = Math.max(1, Math.round(vh * scale));
    const snapCtx = snap.getContext('2d');
    snapCtx.drawImage(video, 0, 0, snap.width, snap.height);
    return snap.toDataURL('image/jpeg', 0.82);
  };

  syncDeskVision('off', '视觉感知：已关闭');
  window.addEventListener('sg:camera-force-stop', () => { void stopCam(true); });
  window.addEventListener('storage', (ev) => {
    if (ev.key === 'sg3_cam_on' && ev.newValue === '0') void stopCam(true);
  });
  window.addEventListener('pagehide', () => { void stopCam(true); });
  window.addEventListener('beforeunload', () => { void stopCam(true); });
  localStorage.setItem('sg3_cam_on', '0');
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initAuroraVision, { once: true });
} else {
  initAuroraVision();
}
