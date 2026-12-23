// content script：只抽「判断页面类型需要的东西」，不传全文、不传截图
//
// 关键取舍：正文只在明确是文章容器时才取。绝不退回 body.innerText，
// 因为视频站的推荐流里全是「热门」「推荐」这类词，会把学习页判成娱乐页。

(function () {
  const MIN_GAP = 60 * 1000;
  const MAX_TEXT = 1000;
  let lastUrl = '';
  let lastAt = 0;
  let pending = null;
  let retryAt = 0;
  let timer = null;

  function clean(s, max) {
    return String(s || '').replace(/\s+/g, ' ').trim().slice(0, max || 200);
  }

  function metaVal(sel) {
    const el = document.querySelector(sel);
    if (!el) return '';
    return clean(el.getAttribute('content') || el.innerText || '', 400);
  }

  const TEXT_SELECTORS = [
    'article',
    'main article',
    '.article-content',
    '.post-content',
    '.entry-content',
    '.markdown-body',
    '.theme-default-content',
    '.doc-content',
    '.RichText',
    '#js_content',
    '.video-desc',
    '.desc-info',
  ];

  function bodyText() {
    for (const sel of TEXT_SELECTORS) {
      const el = document.querySelector(sel);
      if (el && el.innerText && el.innerText.trim().length > 80) {
        return clean(el.innerText, MAX_TEXT);
      }
    }
    return '';
  }

  const TAG_SELECTORS = [
    'a[rel="tag"]',
    '.tags a',
    '.tag',
    '.video-tag',
    '[class*="tag-item"]',
    '[class*="tagItem"]',
    '[class*="keyword"]',
    'a[href*="/tag/"]',
    'a[href*="search_query"]',
  ];

  function collectTags() {
    const out = [];
    const seen = new Set();
    for (const sel of TAG_SELECTORS) {
      let nodes;
      try { nodes = document.querySelectorAll(sel); } catch { continue; }
      for (const n of nodes) {
        const t = clean(n.innerText || n.textContent || '', 16);
        if (!t || t.length < 2 || t.length > 16) continue;
        if (seen.has(t)) continue;
        seen.add(t);
        out.push(t);
        if (out.length >= 12) return out;
      }
    }
    const kw = metaVal('meta[name="keywords"]');
    if (kw) {
      for (const part of kw.split(/[,，;；|]/)) {
        const t = clean(part, 16);
        if (t.length >= 2 && !seen.has(t)) { seen.add(t); out.push(t); }
        if (out.length >= 12) break;
      }
    }
    return out;
  }

  function browserName() {
    const ua = navigator.userAgent || '';
    if (/Edg\//.test(ua)) return 'msedge';
    if (/OPR\/|Opera/.test(ua)) return 'opera';
    if (/Firefox\//.test(ua)) return 'firefox';
    if (/Brave/.test(ua)) return 'brave';
    if (/Chrome\//.test(ua)) return 'chrome';
    return 'default';
  }

  function sanitizeUrl(raw) {
    try {
      const u = new URL(raw);
      const sensitive = /(token|secret|key|auth|pass|pwd|session|sid|cookie|sig|code|ticket|jwt|bearer)/i;
      for (const k of [...u.searchParams.keys()]) {
        if (sensitive.test(k)) u.searchParams.delete(k);
      }
      u.hash = '';
      return u.toString();
    } catch {
      return '';
    }
  }

  function safeHostUrl(raw) {
    try {
      const u = new URL(raw || '');
      if (u.protocol === 'http:' && (u.hostname === '127.0.0.1' || u.hostname === 'localhost')) {
        return u.toString();
      }
    } catch (err) { console.warn('[sg-ext]', err); }
    return 'http://127.0.0.1:39100/host3';
  }

  function extract() {
    if (!/^https?:/.test(location.href)) return null;
    const h1 = document.querySelector('h1');
    return {
      url: sanitizeUrl(location.href),
      title: clean(document.title, 300),
      ogTitle: metaVal('meta[property="og:title"]'),
      desc: metaVal('meta[name="description"]') || metaVal('meta[property="og:description"]'),
      h1: h1 ? clean(h1.innerText, 120) : '',
      tags: collectTags(),
      text: bodyText(),
      browser: browserName(),
      visible: document.visibilityState === 'visible',
      ts: Date.now(),
    };
  }

  // StudyGuard 3.0 JITAI 温和分心刹车 + If-Then 行为契约即时践行胶囊（closed Shadow DOM 隔离）
  let lastBrakeAt = 0;
  function showMindBrake(info) {
    const now = Date.now();
    if (now - lastBrakeAt < 10 * 60 * 1000) return;
    if (document.getElementById('sg3-mind-brake-host')) return;
    lastBrakeAt = now;

    const host = document.createElement('div');
    host.id = 'sg3-mind-brake-host';
    host.style.cssText = 'position:fixed;top:16px;right:16px;z-index:2147483647;';
    const shadow = host.attachShadow({ mode: 'closed' });
    const sess = info && info.activeSession;
    const rem = info && info.remainMin;
    const proto = info && info.protocol;
    const targetHostUrl = safeHostUrl(info && info.hostUrl);
    const esc = (s) => String(s || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
    const rel = info && info.relapseRadar;
    const dopa = info && info.dopamineScore;
    const dopaTag = dopa == null ? '' : (info.dopamineInsufficientData ? ' · 行为节律待采样' : ` · 行为估分 ${dopa}/100`);
    const msg = sess
      ? `正在推进「${String(sess.title || '').slice(0, 18)}」${dopaTag} · 当前娱乐页按 ×2 扣预算`
      : (rel && rel.level === 'critical'
        ? `⚠ ${rel.label} ${rel.hazardScore}%${dopaTag} · 建议先践行契约再决定`
        : `娱乐余量仅剩 ${rem != null ? rem : '--'} 分钟${dopaTag} · 当前页按 ×2 扣预算`);
    const protoHtml = proto
      ? `<div class="proto">契约触发：如果${esc(proto.ifTrigger)}，就<strong>${esc(proto.thenAction)}</strong></div>`
      : '';

    const shownAt = Date.now();
    let feedbackSent = false;
    function sendBrakeFeedback(action) {
      if (feedbackSent) return;
      feedbackSent = true;
      try {
        chrome.runtime.sendMessage({
          type: 'proactive_feedback',
          kind: 'mind_brake',
          action,
          contextKey: `ext:${location.hostname}`,
          latencyMs: Math.max(0, Date.now() - shownAt),
        }).catch(() => {});
      } catch (err) { console.warn('[sg-ext]', err); }
    }

    shadow.innerHTML = `
      <style>
        @keyframes sgBrakeIn {
          from { opacity:0; transform:translateY(-10px) scale(0.97); }
          to { opacity:1; transform:none; }
        }
        @keyframes sgBrakeDecay { from { transform:scaleX(1); } to { transform:scaleX(0); } }
        .pill {
          position:relative; overflow:hidden;
          display:flex; flex-direction:column; gap:8px; max-width:430px;
          background:linear-gradient(140deg,#fffffffa,#edf1fffa 65%,#fff3f8fa); color:#202133; border:1px solid rgba(96,119,230,0.52);
          border-radius:22px; padding:18px 20px;
          box-shadow:0 16px 40px rgba(23,44,110,0.21), inset 0 1px 0 rgba(255,255,255,0.06);
          backdrop-filter:blur(10px);
          font:13px/1.45 -apple-system,BlinkMacSystemFont,"Segoe UI","Microsoft YaHei",sans-serif;
          animation:sgBrakeIn .22s cubic-bezier(.16,1,.3,1);
        }
        .decay {
          position:absolute; left:0; right:0; bottom:0; height:2px;
          background:linear-gradient(90deg,#4058ca,rgba(96,119,230,0.3));
          transform-origin:0 50%; animation:sgBrakeDecay 22s linear forwards;
        }
        .pill:hover .decay { animation-play-state:paused; }
        .top { display:flex; align-items:flex-start; gap:8px; }
        .star { color:#4058ca; font-size:15px; flex:0 0 auto; margin-top:1px; }
        .txt { flex:1; }
        .proto {
          font-size:12px; color:#4058ca; background:rgba(96,119,230,0.1);
          border:1px solid rgba(96,119,230,0.28); border-radius:8px; padding:6px 9px;
        }
        .btns { display:flex; gap:6px; justify-content:flex-end; }
        button {
          cursor:pointer; border-radius:8px; padding:6px 11px; font:600 12px/1 inherit;
          border:1px solid rgba(82,98,160,0.22); background:transparent; color:#303750;
          transition:background .12s ease, border-color .12s ease, transform .08s ease;
        }
        button:hover { background:rgba(255,255,255,0.08); border-color:rgba(96,119,230,0.55); }
        button:active { transform:translateY(0.5px); }
        button.go { background:#202133; color:white; border-color:#202133; }
        button.go:hover { background:#4058ca; }
        button.honor { background:#1f6b45; color:#f6f5f0; border-color:#1f6b45; }
        button.honor:hover { background:#257d51; }

@media(prefers-reduced-motion:no-preference) {
  button:enabled { transition:scale .22s cubic-bezier(.18,.9,.3,1.45),box-shadow .2s,background-color .18s,color .18s }
  button:enabled:active { scale:.94; transition-duration:65ms }
  button:focus-visible { outline:2px solid #758aff; outline-offset:2px }
  @media(hover:hover) {
    button:enabled:hover { box-shadow:0 4px 14px #576ed52e }
    button:hover svg { rotate:-7deg; scale:1.1 }
  }
  button svg { transition:rotate .25s,scale .25s }
}
        @media(prefers-reduced-motion:reduce) {
          .pill,.decay { animation:none }
          button { transition:none }
        }
      </style>
      <div class="pill" id="sgPill">
        <div class="top">
          <span class="star">✦</span>
          <span class="txt" id="sgMsg">${esc(msg)}</span>
        </div>
        ${protoHtml}
        <div class="btns">
          ${proto && !proto.alreadyHitToday ? '<button class="honor" id="sgHonor">✓ 践行契约 (+15 EXP)</button>' : ''}
          <button class="go" id="sgGo">回到系统</button>
          <button id="sgClose">继续看</button>
        </div>
        <div class="decay"></div>
      </div>
    `;
    const honorBtn = shadow.getElementById('sgHonor');
    if (honorBtn && proto) {
      honorBtn.onclick = () => {
        sendBrakeFeedback('engaged');
        honorBtn.disabled = true;
        honorBtn.textContent = '结算中…';
        try {
          chrome.runtime.sendMessage({ type: 'hit_protocol', protocolId: proto.id }, (r) => {
            const msgEl = shadow.getElementById('sgMsg');
            if (r && r.ok) {
              if (msgEl) msgEl.textContent = r.alreadyHitToday ? '今日已践行此契约，正在回到系统…' : `✓ 践行契约成功！+${r.rewardExp || 15} EXP 已入账，正在回到系统…`;
              setTimeout(() => { window.location.href = targetHostUrl; }, 750);
            } else {
              window.location.href = targetHostUrl;
            }
          });
        } catch {
          window.location.href = targetHostUrl;
        }
      };
    }
    shadow.getElementById('sgGo').onclick = () => {
      sendBrakeFeedback('engaged');
      window.location.href = targetHostUrl;
    };
    shadow.getElementById('sgClose').onclick = () => {
      sendBrakeFeedback('dismissed');
      host.remove();
    };
    document.documentElement.appendChild(host);
    let hideTimer = setTimeout(() => {
      sendBrakeFeedback('ignored');
      try { host.remove(); } catch (err) { console.warn('[sg-ext]', err); }
    }, 22000);
    const pillEl = shadow.getElementById('sgPill');
    if (pillEl) {
      pillEl.addEventListener('mouseenter', () => { clearTimeout(hideTimer); });
      pillEl.addEventListener('mouseleave', () => {
        hideTimer = setTimeout(() => {
          sendBrakeFeedback('ignored');
          try { host.remove(); } catch (err) { console.warn('[sg-ext]', err); }
        }, 8000);
      });
    }
  }

  try {
    chrome.runtime.onMessage.addListener((msg) => {
      if (msg && msg.type === 'mind_brake') showMindBrake(msg.data);
    });
  } catch (err) { console.warn('[sg-ext]', err); }

  async function send(force) {
    if (document.visibilityState !== 'visible') return;
    const url = sanitizeUrl(location.href);
    if (!url || pending?.url === url) return;
    const now = Date.now();
    if (!force && (now < retryAt || (url === lastUrl && now >= lastAt && now - lastAt < MIN_GAP))) return;
    const d = extract();
    if (!d) return;
    pending = d;
    try {
      const ack = await chrome.runtime.sendMessage({ type: 'page', data: d });
      if (ack?.ok !== true) throw new Error(ack?.error || 'No page acknowledgement');
      if (pending === d) {
        lastUrl = url;
        lastAt = Date.now();
        retryAt = 0;
      }
    } catch (error) {
      console.warn('[sg-ext] 页面上报失败', error.message);
      if (pending === d) {
        lastUrl = '';
        retryAt = Date.now() + 10000;
      }
    } finally {
      if (pending === d) pending = null;
    }
  }

  function tick() {
    if (document.visibilityState === 'visible') send(false);
  }

  send(true);
  window.addEventListener('focus', () => send(true));
  window.addEventListener('pageshow', () => send(true));
  window.addEventListener('online', () => send(true));
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') send(true);
  });
  window.addEventListener('popstate', () => send(true));
  window.addEventListener('hashchange', () => send(true));
  if (!timer) timer = setInterval(tick, 4000);
})();
