// background：负责把页面信息发给本地守护进程，并把判定结果画到图标角标上
//
// 上报必须从这里发而不是 content script：content script 的 fetch 带着页面本身的 origin，
// 会被 CORS 挡住；service worker 有 host_permissions，可以直接访问 127.0.0.1。
//
// 一键安装时守护会往扩展目录写 config.json（记录当前端口），并给 manifest 补上对应端口
// 的 host_permissions。这里按「手动设置的 port → config.json → 39100」的顺序取端口，
// 所以改过守护端口也不用手动改代码。

const DEFAULT_PORT = 39100;
const EXT_VERSION = (() => { try { return chrome.runtime.getManifest().version; } catch { return '?'; } })();
const BROWSER = (() => { try { return /Edg\//.test(navigator.userAgent) ? 'edge' : 'chrome'; } catch { return ''; } })();

function validPort(v) {
  const p = Number(v);
  return Number.isInteger(p) && p >= 1 && p <= 65535 ? p : 0;
}

async function getPort() {
  try {
    const s = await chrome.storage.local.get(['port']);
    const p = validPort(s.port);
    if (p) return p;
  } catch (err) { console.warn('[sg-ext]', err); }
  try {
    const r = await fetch(chrome.runtime.getURL('config.json'));
    const c = await r.json();
    const p = validPort(c.port);
    if (p) return p;
  } catch (err) { console.warn('[sg-ext]', err); }
  return DEFAULT_PORT;
}

function localToday() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function extTag(port) {
  return { v: EXT_VERSION, port, b: BROWSER };
}

function badge(tier, note) {
  const map = {
    study: { text: '学', color: '#1D9E75' },
    neutral: { text: '中', color: '#888780' },
    entertain: { text: '娱', color: '#D85A30' },
  };
  const m = map[tier];
  if (!m) {
    chrome.action.setBadgeText({ text: '!' });
    chrome.action.setBadgeBackgroundColor({ color: '#A32D2D' });
    return;
  }
  chrome.action.setBadgeText({ text: note || m.text });
  chrome.action.setBadgeBackgroundColor({ color: m.color });
}

async function post(pathname, body) {
  const port = await getPort();
  const payload = { ...(body || {}), ext: extTag(port) };
  const r = await fetch(`http://127.0.0.1:${port}${pathname}`, {
    method: 'POST',
    ...(pathname === '/api/page' && { signal: AbortSignal.timeout(15000) }),
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return r.json();
}

// 装好/浏览器启动/service worker 唤醒时主动报一次到，界面据此自动显示「已装好」
async function hello() {
  try { await post('/api/ext/hello', {}); } catch (err) { console.warn('[sg-ext]', err); }
}
chrome.runtime.onInstalled.addListener(hello);
chrome.runtime.onStartup.addListener(hello);
hello();

let lastSent = { url: '', at: 0 };

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || msg.type !== 'page' || !msg.data) return;
  const d = msg.data;
  if (d.visible !== true || !d.url) {
    sendResponse({ ok: false, error: 'invalid or hidden page' });
    return;
  }
  const now = Date.now();
  if (d.url === lastSent.url && now >= lastSent.at && now - lastSent.at < 20000) {
    sendResponse({ ok: true });
    return;
  }

  post('/api/page', d)
    .then(async (res) => {
      if (res?.ok !== true || res.layer === 'ERR') throw new Error('Page classification failed');
      lastSent = { url: d.url, at: Date.now() };
      badge(res.tier);
      chrome.storage.local.set({ last: { ...d, text: undefined, result: res, at: now }, online: true });
      sendResponse({ ok: true });
      // JITAI 系统心声分心拦截：当打开娱乐页面且正在推进主线或娱乐预算告急时，携带宿主的 If-Then 行为契约触发轻柔干预
      if (res && res.tier === 'entertain' && sender && sender.tab && sender.tab.id != null) {
        try {
          const port = await getPort();
          const dashRes = await fetch(`http://127.0.0.1:${port}/api/ext/brake-context`);
          const dash = await dashRes.json();
          const activeSession = dash && dash.activeSession;
          const remainMin = dash && dash.quota ? Number(dash.quota.remainMin) : 999;
          const today = localToday();
          const protocols = (dash && Array.isArray(dash.protocols)) ? dash.protocols : [];
          const hostLower = String((res && res.host) || '').toLowerCase();
          const hostMatched = hostLower
            ? protocols.find((p) => p && !p.archived && String(p.ifTrigger || '').toLowerCase().includes(hostLower))
            : null;
          const activeProto = (hostMatched && hostMatched.lastHitDate !== today ? hostMatched : null)
            || hostMatched
            || protocols.find((p) => p && !p.archived && p.lastHitDate !== today)
            || protocols[0]
            || null;
          const relapseCritical = !!(dash && dash.relapseRadar && dash.relapseRadar.level === 'critical');
          if (activeSession || (Number.isFinite(remainMin) && remainMin <= 15) || relapseCritical) {
            chrome.tabs.sendMessage(sender.tab.id, {
              type: 'mind_brake',
              data: {
                hostUrl: `http://127.0.0.1:${port}/host3`,
                activeSession: activeSession || null,
                remainMin: Number.isFinite(remainMin) ? remainMin : null,
                relapseRadar: dash && dash.relapseRadar ? {
                  level: dash.relapseRadar.level,
                  hazardScore: dash.relapseRadar.hazardScore,
                  label: dash.relapseRadar.label,
                } : null,
                dopamineScore: dash && dash.dopamineBaseline ? dash.dopamineBaseline.score : null,
                dopamineInsufficientData: !!(dash && dash.dopamineBaseline && dash.dopamineBaseline.insufficientData),
                protocol: activeProto ? {
                  id: activeProto.id,
                  ifTrigger: activeProto.ifTrigger,
                  thenAction: activeProto.thenAction,
                  alreadyHitToday: activeProto.lastHitDate === today,
                } : null,
                flowChannel: dash && dash.flowChannel ? dash.flowChannel.label : '',
              },
            }).catch(() => {});
          }
        } catch (err) { console.warn('[sg-ext]', err); }
      }
    })
    .catch((e) => {
      sendResponse({ ok: false, error: String(e.message || e) });
      badge(null);
      chrome.storage.local.set({ last: { ...d, text: undefined, error: String(e.message || e), at: now }, online: false });
    });
  return true;
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || !sender || sender.id !== chrome.runtime.id) return;
  if (msg.type === 'vote') {
    const extPrefix = chrome.runtime.getURL('');
    if (!sender.url || !sender.url.startsWith(extPrefix)) {
      sendResponse({ ok: false, msg: 'forbidden sender' });
      return true;
    }
    post('/api/page/vote', msg.data || {})
      .then((r) => {
        chrome.storage.local.set({ lastVote: { ...msg.data, result: r, at: Date.now() } });
        if (msg.data && msg.data.tier) badge(msg.data.tier);
        sendResponse(r);
      })
      .catch((e) => sendResponse({ ok: false, msg: String(e.message || e) }));
    return true;
  }
  if (msg.type === 'proactive_feedback') {
    if (!sender.tab || sender.tab.id == null) {
      sendResponse({ ok: false, msg: 'forbidden sender' });
      return true;
    }
    post('/api/proactive/feedback', {
      kind: msg.kind || 'mind_brake',
      action: msg.action || 'dismissed',
      contextKey: msg.contextKey || '',
      latencyMs: msg.latencyMs != null ? Number(msg.latencyMs) : null,
    })
      .then((r) => sendResponse(r))
      .catch((e) => sendResponse({ ok: false, msg: String(e.message || e) }));
    return true;
  }
  if (msg.type === 'hit_protocol') {
    if (!sender.tab || sender.tab.id == null) {
      sendResponse({ ok: false, msg: 'forbidden sender' });
      return true;
    }
    post('/api/growth/protocols/hit', { id: msg.protocolId || '' })
      .then((r) => sendResponse(r))
      .catch((e) => sendResponse({ ok: false, msg: String(e.message || e) }));
    return true;
  }
});

// StudyGuard 3.1：网页划词右键 -> 本地 AI 大白话拆解 + 自动写入 Obsidian 与费曼题库
function setupContextMenu() {
  if (!chrome.contextMenus) return;
  try {
    chrome.contextMenus.removeAll(() => {
      void chrome.runtime.lastError;
      chrome.contextMenus.create({
        id: 'sg-explain-selection',
        title: '✦ StudyGuard 副脑大白话拆解并入库',
        contexts: ['selection'],
      }, () => { void chrome.runtime.lastError; });
    });
  } catch (err) { console.warn('[sg-ext]', err); }
}

chrome.runtime.onInstalled.addListener(setupContextMenu);
chrome.runtime.onStartup.addListener(setupContextMenu);

if (chrome.contextMenus && chrome.contextMenus.onClicked) {
  chrome.contextMenus.onClicked.addListener((info, tab) => {
    if (info.menuItemId !== 'sg-explain-selection') return;
    const text = String(info.selectionText || '').trim();
    if (text.length < 6) return;
    post('/api/ai/explain-selection', {
      selectionText: text,
      pageTitle: (tab && tab.title) || '',
      pageUrl: (tab && tab.url) || '',
      commit: true,
    })
      .then((r) => {
        if (r && r.ok) {
          chrome.action.setBadgeText({ text: '入' });
          chrome.action.setBadgeBackgroundColor({ color: '#1f6b45' });
          setTimeout(() => chrome.action.setBadgeText({ text: '' }), 3500);
        }
      })
      .catch(() => {});
  });
}
