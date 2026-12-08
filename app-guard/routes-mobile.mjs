import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createReadStream, existsSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { sendJson } from './http-utils.mjs';

const pendingPairTokens = new Map();

export function validPairToken(token) {
  return pendingPairTokens.has(token) && pendingPairTokens.get(token) > Date.now();
}

export function isAllowedLanRequest({ url, method, req, lanToken, tokenOk }) {
  const lanAuthorized = tokenOk(req, lanToken);
  const apkDownload = url === '/download/mobile.apk' || url === '/download/watch.apk';
  const pairToken = new URL(req.url, `http://${req.headers.host || 'localhost'}`).searchParams.get('pairToken') || '';
  return (url === '/api/devices/schema' && method === 'GET')
    || (apkDownload && (method === 'GET' || method === 'HEAD') && (lanAuthorized || validPairToken(pairToken)))
    || (url === '/mobile-snap' && method === 'GET')
    || (url === '/api/devices/ingest' && method === 'POST' && lanAuthorized)
    || (url === '/api/mobile/lan-sync' && method === 'POST' && lanAuthorized)
    || (url === '/api/mobile/complete-pair' && method === 'POST')
    || (url === '/api/mobile/jitai-policy' && method === 'GET' && lanAuthorized)
    || (url === '/api/ai/vision-note' && method === 'POST' && lanAuthorized)
    || (url === '/api/ai/icebreaker' && method === 'POST' && lanAuthorized);
}

function findLatestApk(projectRoot, kind = 'mobile') {
  if (!projectRoot) return null;
  const androidDir = path.join(projectRoot, 'android');
  const candidates = kind === 'watch'
    ? [
        path.join(androidDir, 'watch', 'build', 'outputs', 'apk', 'release', 'watch-release.apk'),
        path.join(androidDir, 'watch', 'build', 'outputs', 'apk', 'debug', 'watch-debug.apk'),
      ]
    : [
        path.join(androidDir, 'app', 'build', 'outputs', 'apk', 'release', 'app-release.apk'),
        path.join(androidDir, 'app', 'build', 'outputs', 'apk', 'debug', 'app-debug.apk'),
      ];

  try {
    for (const name of readdirSync(androidDir)) {
      if (!name.toLowerCase().endsWith('.apk')) continue;
      const lower = name.toLowerCase();
      if (kind === 'watch' && lower.includes('watch') && !lower.includes('probe')) {
        candidates.push(path.join(androidDir, name));
      } else if (kind === 'mobile' && lower.includes('mobile')) {
        candidates.push(path.join(androidDir, name));
      }
    }
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }

  let best = null;
  for (const abs of candidates) {
    let st;
    try {
      st = statSync(abs);
    } catch (error) {
      if (error.code === 'ENOENT') continue;
      throw error;
    }
    if (!st.isFile() || st.size <= 0) continue;
    if (!best || st.mtimeMs > best.mtimeMs) {
      best = {
        path: abs,
        filename: path.basename(abs),
        sizeBytes: st.size,
        sizeKb: Math.round(st.size / 1024),
        updatedAt: st.mtime.toISOString(),
        mtimeMs: st.mtimeMs,
      };
    }
  }
  return best;
}

export async function handleMobileRoutes(req, res, { url, port, cors, originOk, tokenOk, readBody, detectBestLanIp, AGENT, HEALTH, GROWTH, QUOTA2, WATCH, AI_AUTOPILOT, EVOLUTION, dataDir, projectRoot, spawnProcess = spawn, platform = process.platform }) {
    // 8) 移动端局域网直连、一键扫码配对与 JITAI 契约下发（免自建云 Relay 即可三端联动）
    if (url === '/api/mobile/lan-pair' && req.method === 'GET') {
      if (!originOk(req, port)) return sendJson(res, 403, { ok: false, msg: '只接受本机调用' }, cors);
      const lanIp = detectBestLanIp();
      const lanUrl = `http://${lanIp}:${port}`;
      const now = Date.now();
      for (const [key, expiresAt] of pendingPairTokens) if (expiresAt <= now) pendingPairTokens.delete(key);
      const pairToken = randomBytes(24).toString('base64url');
      pendingPairTokens.set(pairToken, now + 60_000);
      const pairUri = `studyguard://pair?lanUrl=${encodeURIComponent(lanUrl)}&pairToken=${encodeURIComponent(pairToken)}`;
      const snapUrl = `${lanUrl}/mobile-snap?pairToken=${encodeURIComponent(pairToken)}`;
      return sendJson(res, 200, {
        ok: true,
        lanUrl,
        syncUrl: `${lanUrl}/api/mobile/lan-sync`,
        policyUrl: `${lanUrl}/api/mobile/jitai-policy`,
        snapUrl,
        mobileApkUrl: `${lanUrl}/download/mobile.apk?pairToken=${encodeURIComponent(pairToken)}`,
        watchApkUrl: `${lanUrl}/download/watch.apk?pairToken=${encodeURIComponent(pairToken)}`,
        pairUri,
        pairExpiresInSec: 60,
        note: '同 Wi-Fi 下手机可直接扫码或粘贴配对码直连本机，无需部署云 Relay 服务器。',
      }, cors);
    }
  
    if (url === '/api/mobile/complete-pair' && req.method === 'POST') {
      const body = await readBody(req, 4096);
      const pairToken = String((body && body.pairToken) || '');
      const expiresAt = pendingPairTokens.get(pairToken);
      if (!expiresAt || expiresAt <= Date.now()) {
        pendingPairTokens.delete(pairToken);
        return sendJson(res, 403, { ok: false, error: '配对码无效或已过期，请重新扫码' }, { ...cors, 'Cache-Control': 'no-store' });
      }
      pendingPairTokens.delete(pairToken);
      return sendJson(res, 200, { ok: true, lanUrl: `http://${detectBestLanIp()}:${port}`, token: AGENT.lanToken }, { ...cors, 'Cache-Control': 'no-store' });
    }
  
    if (url === '/api/mobile/jitai-policy' && req.method === 'GET') {
      if (!originOk(req, port) && !tokenOk(req, AGENT.lanToken)) {
        return sendJson(res, 403, { ok: false, msg: '需要本机调用或 Bearer Token' }, cors);
      }
      const qSum = QUOTA2.summary() || {};
      const q = GROWTH.loadQuests();
      const contracts = (q.contracts || []).slice(0, 6).map((c) => ({
        id: c.id,
        trigger: c.trigger,
        action: c.action,
        hits: Number(c.hits || 0),
      }));
      const aiIce = AI_AUTOPILOT && AI_AUTOPILOT.getCache().icebreaker;
      if (aiIce && aiIce.microStep) {
        contracts.unshift({
          id: 'ai_icebreaker',
          trigger: '分心切屏到娱乐 App',
          action: `${aiIce.nudge} ▶ ${aiIce.microStep}`,
          hits: 0,
        });
      }
      const wSt = WATCH && typeof WATCH.status === 'function' ? WATCH.status() : {};
      const vitalState = (wSt.hostVitalState && wSt.hostVitalState.state) || 'unavailable';
      const evoPick = EVOLUTION ? EVOLUTION.selectAction({ vitalState, recordEpisode: false }) : null;
      return sendJson(res, 200, {
        ok: true,
        remainMin: Number(qSum.remainMin || 0),
        paused: !!qSum.paused,
        warnThresholdMin: 15,
        vitalState,
        recommendedIntervention: evoPick ? evoPick.selected : null,
        gentleOverride: !!(evoPick && evoPick.gentleOverride),
        contracts,
        entertainPackages: [
          'com.ss.android.ugc.aweme',
          'com.smile.gifmaker',
          'tv.danmaku.bili',
          'com.xingin.xhs',
          'com.tencent.tmgp.sgame',
          'com.tencent.tmgp.pubgmhd',
          'com.miHoYo.Yuanshen',
        ],
      }, cors);
    }
  
    if (url === '/api/mobile/lan-sync' && req.method === 'POST') {
      if (!originOk(req, port) && !tokenOk(req, AGENT.lanToken)) {
        return sendJson(res, 403, { ok: false, msg: '需要本机调用或 Bearer Token' }, cors);
      }
      const body = await readBody(req);
      const deviceId = String((body && body.deviceId) || 'mobile-lan').slice(0, 64);
      const rows = Array.isArray(body && body.rows) ? body.rows : [];
      const batchId = String((body && body.batchId) || '').trim().slice(0, 120);
      if (!batchId || rows.length > 100) return sendJson(res, 400, { ok: false, error: 'batchId 必填且最多 100 行' }, cors);
  
      let chargedSec = 0;
      const entertainPkgs = new Set(['com.ss.android.ugc.aweme','com.smile.gifmaker','tv.danmaku.bili','com.xingin.xhs','com.tencent.tmgp.sgame','com.tencent.tmgp.pubgmhd','com.miHoYo.Yuanshen']);
      for (let i = 0; i < rows.length; i++) {
        const r = rows[i] || {};
        const pkg = String(r.pkg || '').trim();
        const deltaSec = Math.max(0, Math.min(7200, Math.round(Number(r.deltaSec || 0))));
        if (!pkg || deltaSec <= 0) continue;
        const mult = entertainPkgs.has(pkg) ? 2 : 0;
        if (mult > 0 && QUOTA2 && typeof QUOTA2.addUsedSec === 'function') {
          const resAdd = QUOTA2.addUsedSec(deltaSec * mult, {
            eventId: `mobile_lan:${batchId}:${i}:${pkg}`,
            source: 'mobile_lan',
            note: `手机局域网直连 ${pkg}`,
          });
          if (resAdd && resAdd.applied) chargedSec += deltaSec * mult;
        }
      }
      HEALTH.recordOk('mobileLan', `设备 ${deviceId} 局域网直连同步 ${rows.length} 条（扣减 ${Math.round(chargedSec / 60)} 分）`, '手机局域网直连');
  
      const qSum = QUOTA2.summary() || {};
      const q = GROWTH.loadQuests();
      return sendJson(res, 200, {
        ok: true,
        deviceId,
        acceptedRows: rows.length,
        chargedMin: Math.round((chargedSec / 60) * 10) / 10,
        remainMin: Number(qSum.remainMin || 0),
        paused: !!qSum.paused,
        contracts: (q.contracts || []).slice(0, 4).map((c) => ({ trigger: c.trigger, action: c.action })),
      }, cors);
    }
  
    // 9) 局域网 OTA 扫码下载/更新 Android APK（手机端 & 手表端）
    if (url === '/api/mobile/apk-info' && req.method === 'GET') {
      const lanIp = detectBestLanIp();
      const lanUrl = `http://${lanIp}:${port}`;
      let mob;
      let wat;
      try {
        mob = findLatestApk(projectRoot, 'mobile');
        wat = findLatestApk(projectRoot, 'watch');
      } catch (error) {
        const code = error.code || 'UNKNOWN';
        console.warn(`[apk] catalog read failed (${code})`);
        return sendJson(res, 500, { ok: false, error: '无法读取 APK 构建目录', code }, cors);
      }
      return sendJson(res, 200, {
        ok: true,
        lanUrl,
        mobile: mob ? {
          available: true,
          filename: mob.filename,
          sizeKb: mob.sizeKb,
          updatedAt: mob.updatedAt,
          downloadUrl: `${lanUrl}/download/mobile.apk`,
        } : { available: false },
        watch: wat ? {
          available: true,
          filename: wat.filename,
          sizeKb: wat.sizeKb,
          updatedAt: wat.updatedAt,
          downloadUrl: `${lanUrl}/download/watch.apk`,
        } : { available: false },
      }, cors);
    }
  
    if ((url === '/download/mobile.apk' || url === '/download/watch.apk') && (req.method === 'GET' || req.method === 'HEAD')) {
      const kind = url.includes('watch') ? 'watch' : 'mobile';
      let apk;
      try {
        apk = findLatestApk(projectRoot, kind);
      } catch (error) {
        const code = error.code || 'UNKNOWN';
        console.warn(`[apk] ${kind} lookup failed (${code})`);
        return sendJson(res, 500, { ok: false, error: '无法读取 APK 构建目录', code }, cors);
      }
      if (!apk) {
        return sendJson(res, 404, { ok: false, error: `未找到可用的 ${kind} APK 文件` }, cors);
      }
      const headers = {
        'Content-Type': 'application/vnd.android.package-archive',
        'Content-Length': apk.sizeBytes,
        'Content-Disposition': `attachment; filename="${apk.filename}"`,
        'Cache-Control': 'no-store',
      };
      if (req.method === 'HEAD') {
        res.writeHead(200, headers);
        res.end();
        return true;
      }
      const stream = createReadStream(apk.path);
      stream.once('open', () => {
        res.writeHead(200, headers);
        stream.pipe(res);
      });
      stream.once('error', (error) => {
        const code = error.code || 'UNKNOWN';
        console.warn(`[apk] ${kind} read failed (${code})`);
        if (res.headersSent) res.destroy();
        else sendJson(res, 500, { ok: false, error: '无法读取 APK 文件', code }, cors);
      });
      return true;
    }
    // #5 手机浏览器免装包扫码即用：局域网拍照直传 PC 本地多模态识图入库
    if (url === '/mobile-snap' && req.method === 'GET') {
      const u = new URL(req.url, 'http://127.0.0.1');
      const pairToken = String(u.searchParams.get('pairToken') || '');
      if (!pendingPairTokens.has(pairToken) || pendingPairTokens.get(pairToken) <= Date.now()) {
        res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('invalid or missing token');
        return true;
      }
      const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"/>
  <title>StudyGuard 4.0 · 拍照入库</title>
  <style>
  :root{color-scheme:light dark;--bg:#f5f4ef;--surface:#fff;--ink:#18181b;--muted:#62626b;--line:rgba(24,24,27,.12);--gold:#8b5f18;--gold-soft:rgba(184,138,62,.14)}
  @media(prefers-color-scheme:dark){:root{--bg:#101012;--surface:#1a1a1e;--ink:#f4f2ec;--muted:#8b8a92;--line:rgba(244,242,236,.12);--gold:#d9b36c;--gold-soft:rgba(217,179,108,.16)}}
  *{box-sizing:border-box}
  body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC",sans-serif;background:var(--bg);color:var(--ink);margin:0;padding:calc(20px + env(safe-area-inset-top)) 16px calc(24px + env(safe-area-inset-bottom))}
  .card{background:var(--surface);border:1px solid var(--line);border-radius:16px;padding:20px;box-shadow:0 10px 30px rgba(0,0,0,.08);max-width:460px;margin:0 auto}
  .tag{display:inline-block;font-size:11px;font-weight:600;color:var(--gold);background:var(--gold-soft);padding:2px 8px;border-radius:6px;margin-bottom:8px}
  .drop{display:block;border:1.5px dashed var(--line);border-radius:12px;padding:14px;text-align:center;margin-top:12px;cursor:pointer}
  #preview{display:none;width:100%;max-height:220px;object-fit:contain;border-radius:10px;margin-top:10px;border:1px solid var(--line)}
  input[type=text],button{width:100%;padding:12px;border-radius:10px;font-size:15px;margin-top:10px}
  input[type=text]{border:1px solid var(--line);background:var(--bg);color:var(--ink)}
  button{background:var(--ink);color:var(--bg);border:0;font-weight:600;cursor:pointer}
  button:disabled{opacity:.5;cursor:wait}
  .muted{font-size:13px;color:var(--muted);line-height:1.55}
  </style></head>
  <body><div class="card">
  <span class="tag">STUDYGUARD 4.0 · 零云端上传</span>
  <h2 style="margin:0 0 6px;font-size:18px">纸质书 / 白板拍照入库</h2>
  <div class="muted">照片仅在局域网内传给本机 PC 本地视觉模型，自动转为结构化 Markdown 写入 Obsidian 并加入 FSRS-6 复习池。</div>
  <label class="drop">点击拍照或从相册选图<input id="file" type="file" accept="image/*" capture="environment" style="display:none"/></label>
  <img id="preview" alt="照片预览"/>
  <input id="hint" type="text" placeholder="可选：补充章节/主题提示（如：系统设计第3章）"/>
  <button id="go">上传给 PC 本地 AI 识图入库</button>
  <div id="msg" class="muted" style="margin-top:12px"></div>
  </div>
  <script>
  let TOKEN = '';
  fetch('/api/mobile/complete-pair',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({pairToken:${JSON.stringify(pairToken)}})}).then(r=>r.json()).then(j=>{if(j.ok)TOKEN=j.token;else document.getElementById('msg').textContent=j.error||'配对失败，请重新扫码';}).catch(()=>{});
  document.getElementById('file').addEventListener('change',(e)=>{const f=e.target.files&&e.target.files[0];const p=document.getElementById('preview');if(f){p.src=URL.createObjectURL(f);p.style.display='block';}else{p.style.display='none';}});
  function compress(file){return new Promise((res,rej)=>{const img=new Image();img.onload=()=>{const max=1280;let w=img.width,h=img.height;if(w>max||h>max){const r=Math.min(max/w,max/h);w=Math.round(w*r);h=Math.round(h*r);}const c=document.createElement('canvas');c.width=w;c.height=h;c.getContext('2d').drawImage(img,0,0,w,h);res(c.toDataURL('image/jpeg',0.82));};img.onerror=rej;img.src=URL.createObjectURL(file);});}
  document.getElementById('go').onclick=async()=>{const btn=document.getElementById('go');const f=document.getElementById('file').files[0];const m=document.getElementById('msg');if(!TOKEN){m.textContent='配对码已过期或无效，请重新扫码';return;}if(!f){m.textContent='请先拍照或选择一张图片';return;}btn.disabled=true;btn.textContent='压缩并识图中…';m.textContent='正在压缩并传送给 PC 本地视觉模型…';try{const dataUrl=await compress(f);const r=await fetch('/api/ai/vision-note',{method:'POST',headers:{'Content-Type':'application/json','Authorization':'Bearer '+TOKEN},body:JSON.stringify({imageDataUrl:dataUrl,hint:document.getElementById('hint').value,folder:'手机拍照摘录'})});const j=await r.json();m.textContent=j.ok?('入库成功：《'+j.note.title+'》已写入 Obsidian 并生成费曼考题！'):('入库失败：'+(j.error||j.msg||'请重试'));}catch(e){m.textContent='错误：'+e.message;}finally{btn.disabled=false;btn.textContent='上传给 PC 本地 AI 识图入库';}};
  </script></body></html>`;
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(html);
      return true;
    }
  

  return false;
}
