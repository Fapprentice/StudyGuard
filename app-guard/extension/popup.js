const $ = (id) => document.getElementById(id);
const NAMES = { study: '学习', neutral: '中性', entertain: '娱乐' };
let cur = null;
let isUser = false;

function paintVote(v) {
  for (const b of document.querySelectorAll('button[data-v]')) {
    b.classList.toggle('on', b.dataset.v === v);
  }
}

chrome.storage.local.get(['last', 'lastVote']).then((s) => {
  const last = s.last;
  if (!last || !last.at) {
    $('dot').className = 'dot bad';
    $('state').textContent = '还没有上报过';
    $('tip').textContent = '先打开一个网页，等几秒再看这里。若一直没数据，检查守护进程是否在运行。';
    return;
  }

  const age = Math.round((Date.now() - last.at) / 1000);
  const fresh = age < 300;
  $('dot').className = 'dot ' + (last.error ? 'bad' : fresh ? 'ok' : '');
  $('state').textContent = last.error ? '守护未响应' : fresh ? '正在跟踪' : age < 3600 ? `${Math.round(age / 60)} 分钟前` : '很久没上报';

  let host = '';
  try { host = new URL(last.url).hostname; } catch { host = last.url || ''; }
  $('host').textContent = host;
  $('title').textContent = last.title || '(无标题)';

  const r = last.result;
  cur = r ? r.tier : null;
  isUser = !!(r && r.layer === 'USER');
  const tierEl = $('tier');
  const reasonsEl = $('reasons');
  reasonsEl.textContent = '';
  if (last.error) {
    tierEl.className = 'tier neutral';
    tierEl.textContent = '连不上守护进程';
    const li1 = document.createElement('li');
    li1.className = 'err';
    li1.textContent = String(last.error);
    const li2 = document.createElement('li');
    li2.textContent = '确认 guard.mjs 正在运行，且端口一致。';
    reasonsEl.append(li1, li2);
  } else if (r) {
    const safeTier = ['study', 'neutral', 'entertain'].includes(r.tier) ? r.tier : 'neutral';
    tierEl.className = 'tier ' + safeTier;
    tierEl.textContent = NAMES[safeTier] || String(r.tier || '');
    const layerSpan = document.createElement('span');
    layerSpan.className = 'layer';
    layerSpan.textContent = `${r.layer || ''} 层${r.cached ? ' · 缓存' : ''}${r.ms != null ? ' · ' + r.ms + 'ms' : ''}`;
    tierEl.appendChild(layerSpan);
    const list = (r.reasons || []).slice(0, 5);
    if (list.length) {
      for (const x of list) {
        const li = document.createElement('li');
        li.textContent = String(x);
        reasonsEl.appendChild(li);
      }
    } else {
      const li = document.createElement('li');
      li.textContent = '没有明显线索';
      reasonsEl.appendChild(li);
    }
  }

  if (s.lastVote && s.lastVote.tier) paintVote(s.lastVote.tier);
});

async function loadHost3Mini() {
  let port = 39100;
  try {
    const s = await chrome.storage.local.get('port');
    if (Number(s.port) > 0) port = Number(s.port);
  } catch (err) { console.warn('[sg-ext]', err); }
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/growth/dashboard`);
    const d = await res.json();
    if (!d || !d.ok) return;
    $('hostBar').style.display = 'block';
    const title = d.hostTitle ? d.hostTitle.name : '';
    $('extHost').textContent = `${(d.profile && d.profile.hostName) || '宿主'} · Lv.${d.hostLevel || 1}${title ? ' ' + title : ''}`;
    $('extBudget').textContent = `余量 ${d.quota ? d.quota.remainMin : '--'} 分`;
    if (d.activeSession && d.activeSession.endAt) {
      const diff = Math.round((Date.parse(d.activeSession.endAt) - Date.now()) / 1000);
      const clock = diff >= 0
        ? `${String(Math.floor(diff / 60)).padStart(2, '0')}:${String(diff % 60).padStart(2, '0')}`
        : `+${String(Math.floor(-diff / 60)).padStart(2, '0')}:${String(-diff % 60).padStart(2, '0')}`;
      $('extSession').textContent = `▶ 推进中 ${clock} · ${d.activeSession.title}`;
    } else {
      const ins = d.insights || {};
      const fl = d.flowChannel ? d.flowChannel.label : '';
      const coh = d.attentionCoherence ? d.attentionCoherence.label : '';
      $('extSession').textContent = `连击 ${ins.streak || 0} 天 · ${fl || '心流就绪'}${coh ? ' · ' + coh : ''}`;
    }
    if (d.nextBestAction && d.nextBestAction.title) {
      $('extOracle').style.display = 'block';
      $('extOracle').textContent = `⚡ 首推：${d.nextBestAction.title}`;
    }
  } catch (err) { console.warn('[sg-ext]', err); }
}
loadHost3Mini();

document.getElementById('openPanel').addEventListener('click', async () => {
  let port = 39100;
  try {
    const s = await chrome.storage.local.get('port');
    if (Number(s.port) > 0) port = Number(s.port);
  } catch (err) { console.warn('[sg-ext]', err); }
  chrome.tabs.create({ url: `http://127.0.0.1:${port}/host3` });
  window.close();
});

for (const b of document.querySelectorAll('button[data-v]')) {
  b.addEventListener('click', async () => {
    const tier = b.dataset.v;
    const cancel = tier === cur && isUser;
    if (cur === tier && !isUser) {
      $('tip').textContent = '现在就是按「' + NAMES[tier] + '」算的，不用改。';
      return;
    }
    let host = '';
    try {
      const s = await chrome.storage.local.get('last');
      host = new URL(s.last.url).hostname;
    } catch (err) { console.warn('[sg-ext]', err); }
    if (!host) return;
    b.textContent = '…';
    chrome.runtime.sendMessage({ type: 'vote', data: { host, tier: cancel ? null : tier } }, (res) => {
      b.textContent = NAMES[tier];
      if (res && res.ok) {
        if (cancel) {
          paintVote(null);
          cur = null;
          isUser = false;
          $('tier').className = 'tier neutral';
          $('tier').innerHTML = '已取消标记<span class="layer">下次刷新按自动判定</span>';
          $('tip').textContent = '已取消：' + host + ' 恢复自动判断。';
        } else {
          paintVote(tier);
          cur = tier;
          isUser = true;
          $('tier').className = 'tier ' + tier;
          $('tier').innerHTML = NAMES[tier] + '<span class="layer">你手动标记</span>';
          $('tip').textContent = '已记住：' + host + ' 按「' + NAMES[tier] + '」算。';
        }
      } else {
        $('tip').textContent = '没保存成功：' + ((res && res.msg) || '守护进程没响应');
      }
    });
  });
}
