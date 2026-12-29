// Aurora 终端白名单、小米手表体征与系统运行健康诊断弹窗

function initAuroraDevices() {
  const core = window.__sgCore;
  if (!core) return;
  const { api, esc, fmtTime, motion, refresh, getState } = core;

  const vitalPill = document.getElementById('vitalPill');
  if (vitalPill) vitalPill.onclick = () => window.openDevices('watch');

  async function loadAppsTab() {
    const box = document.getElementById('devTabApps');
    if (!box) return;
    box.innerHTML = '<div class="muted">正在读取运行中应用…</div>';
    let st;
    try {
      st = await api('/api/snapshot');
    } catch (err) {
      box.innerHTML = `<div class="muted">读取应用列表失败：${esc(err.message || err)}</div>`;
      return;
    }
    const apps = (st && (st.groups || st.apps)) || [];
    const q = getState()?.quota;
    box.innerHTML = apps.map((a) => `
      <div class="item-row">
        <div>
          <strong>${esc(a.label || a.name || a.key)}</strong>
          <div class="muted">${esc(a.key || '')} · ${a.state === 'whitelist' ? '白名单（不扣额度）' : (a.state === 'system' ? '系统应用' : a.counting ? '前台娱乐计费中' : '当前不计费')}</div>
        </div>
        ${a.state === 'system'
          ? '<span class="pill">系统</span>'
          : `<button class="icon-btn" data-click="toggleWhitelist" data-a0="${esc(a.key)}" data-b1="${a.state !== 'whitelist'}">${a.state === 'whitelist' ? '移出白名单' : '加入白名单'}</button>`}
      </div>
    `).join('') || '<div class="muted">未检测到窗口应用</div>';
    const summary = document.createElement('p');
    summary.textContent = Number.isFinite(q?.usedPcSec)
      ? (q.paused ? '计费暂停' : '守护计费中') + ' · 本月电脑加权用量 ' + Math.round(q.usedPcSec / 60) + ' 分钟'
      : '额度状态未同步';
    box.prepend(summary);
  }

  async function loadWatchTab() {
    const box = document.getElementById('devTabWatch');
    if (!box) return;
    box.innerHTML = '<div class="muted">加载手表体征中…</div>';
    let w;
    try {
      w = await api('/api/watch/status');
    } catch (err) {
      box.innerHTML = `<div class="muted">加载手表体征失败：${esc(err.message || err)}</div>`;
      return;
    }
    if (w && w.error === 'plugin_disabled') {
      box.innerHTML = `<div class="muted">${esc(w.msg || '手表同步插件已关闭，可在「能力插件管理」中重新启用。')}</div>`;
      return;
    }
    const latest = (w && w.latest) || null;
    const m = (latest && latest.metrics) || {};
    const meta = (latest && latest.metricMeta) || {};
    const vs = (w && w.hostVitalState) || {};
    const items = [
      ['心率', m.hr != null ? `${m.hr} bpm` : '—', meta.hr],
      ['睡眠', m.sleep && m.sleep.hours ? `${Number(m.sleep.hours).toFixed(1)} 小时${m.sleep.score ? '（评分 ' + m.sleep.score + '）' : ''}` : '—', meta.sleep],
      ['压力', m.stress != null ? `${m.stress}` : '—', meta.stress],
      ['血氧', m.spo2 != null ? `${m.spo2}%` : '—', meta.spo2],
      ['皮温', m.skinTempC != null ? `${Number(m.skinTempC).toFixed(1)} °C` : '—', meta.skinTempC],
      ['血压', m.bp && m.bp.systolic ? `${m.bp.systolic}/${m.bp.diastolic || '-'}` : '设备未提供 / 暂不支持', meta.bp],
    ];
    box.innerHTML = `
      <div class="item-row">
        <div>
          <strong>${esc(vs.label || '未接入体征')}</strong>
          <div class="muted">${esc(vs.reason || '')}${vs.suggestion ? ' · ' + esc(vs.suggestion) : ''}</div>
        </div>
        <button data-click="syncWatchNow">立即同步</button>
      </div>
      <p>${esc(w.lastError || (w.sourceConfigured ? '已配置同步' : '尚未连接'))} · 上次同步 ${w.lastSyncAt ? esc(new Date(w.lastSyncAt).toLocaleString()) : '暂无'}</p>
      <p>近期心率（bpm）</p>
      <div class="heartSamples">${w.heartTrend?.map(([ts, hr]) => `<span title="${esc(new Date(ts).toLocaleString())}">${esc(hr)}</span>`).join(' → ') || '暂无带测量时间的样本'}</div>
      ${latest ? `<div class="muted" style="font-size:11px;padding:3px 0 7px;">快照来源设备 ${esc(latest.device || '未知')} · 收到于 ${esc(latest.receivedAt ? new Date(latest.receivedAt).toLocaleString() : '未知时间')}；各指标按自己的测量时间展示，历史回退保留原测量时间。</div>` : ''}
      ${items.map(([name, val, mt]) => {
        const t = mt && mt.measuredAt ? fmtTime(mt.measuredAt) : '无记录';
        const tag = !mt ? '' : (mt.quality === 'unsupported' ? '不支持' : (mt.stale ? '已过期' : (mt.fromFallback ? '历史回退' : '新鲜')));
        return `<div class="item-row"><div><strong>${name}</strong> <span class="muted" style="margin-left:8px;">测量 ${esc(t)}</span></div><div><strong>${esc(val)}</strong> ${tag ? `<span class="pill" style="margin-left:6px;">${tag}</span>` : ''}</div></div>`;
      }).join('')}
    `;
  }

  async function syncDevice(button, device, reload) {
    button.disabled = true;
    button.textContent = '同步中…';
    button.setAttribute('aria-busy', 'true');
    try {
      const result = await api('/api/' + device + '/sync', { method: 'POST', body: '{}' });
      if (!result.ok) throw Error(result.error || result.msg || '同步未完成，请检查连接');
      const parent = button.closest('[id^=devTab]');
      await reload();
      const info = document.createElement('p');
      info.setAttribute('role', 'status');
      info.textContent = '✓ 已同步 · ' + new Date().toLocaleTimeString();
      if (parent) parent.prepend(info);
      await refresh();
    } catch (err) {
      button.title = err.message;
      button.textContent = '同步失败 · 重试';
      button.disabled = false;
      motion(button, [{ translate: '-4px' }, { translate: '4px' }, { translate: '0' }], 190);
    } finally {
      button.removeAttribute('aria-busy');
    }
  }

  window.openDevices = async (tab = 'apps') => {
    document.getElementById('devicesDlg')?.showModal();
    await window.switchDevTab(tab);
  };
  window.switchDevTab = async (tab) => {
    const safeTab = tab === 'watch' ? 'watch' : 'apps';
    for (const k of ['apps', 'watch']) {
      const panelEl = document.getElementById('devTab' + k[0].toUpperCase() + k.slice(1));
      const btn = document.getElementById('tab' + k[0].toUpperCase() + k.slice(1) + 'Btn');
      if (panelEl) panelEl.style.display = (k === safeTab ? 'block' : 'none');
      if (btn) {
        btn.style.background = k === safeTab ? 'var(--ink)' : 'var(--surface)';
        btn.style.color = k === safeTab ? '#fff' : 'var(--ink-2)';
      }
    }
    if (safeTab === 'apps') await loadAppsTab();
    if (safeTab === 'watch') await loadWatchTab();
  };
  window.toggleWhitelist = async (key, allow) => {
    await api('/api/action', { method: 'POST', body: JSON.stringify({ type: allow ? 'allow' : 'deny', key }) });
    await loadAppsTab();
  };
  window.syncWatchNow = function () { return syncDevice(this, 'watch', loadWatchTab); };

  async function refreshHealthPill() {
    let h;
    try {
      h = await api('/api/system/health');
      if (!h?.ok) throw new Error(h?.error || '未返回健康数据');
    } catch (error) {
      const metaEl = document.getElementById('healthSecurityMeta');
      if (metaEl) metaEl.textContent = '检测失败，请刷新重试。' + error.message;
      document.getElementById('healthNodeList')?.replaceChildren();
      const errWrap = document.getElementById('healthErrWrap');
      if (errWrap) errWrap.style.display = 'none';
      return null;
    }
    return h;
  }

  window.refreshHealthModal = async () => {
    const h = await refreshHealthPill();
    const meta = document.getElementById('healthSecurityMeta');
    const list = document.getElementById('healthNodeList');
    const errWrap = document.getElementById('healthErrWrap');
    const errList = document.getElementById('healthErrList');
    if (!h || !h.ok || !list) return;
    const encTxt = h.security && h.security.secretStoreMode === 'dpapi'
      ? 'Windows DPAPI + AES-256-GCM 密文保护'
      : '本机绑定加密存储';
    if (meta) meta.textContent = `凭据加密：${encTxt} · 局域网零信任隔离已启用 · 检测时间 ${new Date(h.checkedAt).toLocaleTimeString('zh-CN', { hour12: false })}`;
    const fmtTs = (iso) => {
      if (!iso) return '暂无';
      const d = new Date(iso);
      if (!Number.isFinite(d.getTime())) return '暂无';
      const pad = (n) => String(n).padStart(2, '0');
      return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
    };
    const badgeMap = { ok: '<span class="pill ok">正常</span>', warn: '<span class="pill">提醒</span>', error: '<span class="pill warn">异常</span>', idle: '<span class="pill">待激活</span>' };
    const rows = Array.isArray(h.modules) && h.modules.length
      ? h.modules
      : (h.nodes || []).map((n) => ({
        name: n.label || n.name,
        status: n.status,
        lastSuccessAt: n.lastOkAt || '',
        lastErrorAt: n.lastErrorAt || '',
        errorReason: n.lastError || '',
        detail: n.detail || '等待首次心跳',
      }));
    const priority = { error: 0, warn: 1, ok: 2, idle: 3 };
    rows.sort((a, b) => (priority[a.status] ?? 99) - (priority[b.status] ?? 99));
    list.innerHTML = rows.map((m) => {
      const okTs = fmtTs(m.lastSuccessAt);
      const errTs = m.lastErrorAt ? `（${fmtTs(m.lastErrorAt)}）` : '';
      const errHtml = m.errorReason
        ? `<div style="font-size:11.5px; margin-top:3px; color:var(--warn);">异常原因：${esc(m.errorReason)}${esc(errTs)}</div>`
        : '';
      return `
        <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:10px; padding:9px 11px; border:1px solid var(--line); border-radius:8px; background:var(--surface-2);">
          <div style="min-width:0; flex:1;">
            <div style="font-size:13px; font-weight:600;">${esc(m.name)} ${badgeMap[m.status] || ''}</div>
            <div class="muted" style="font-size:11.5px; margin-top:2px;">${esc(m.detail || '')}</div>
            ${errHtml}
          </div>
          <div class="muted" style="font-size:11px; white-space:nowrap; text-align:right;">最后成功<br>${esc(okTs)}</div>
        </div>
      `;
    }).join('');
    if (h.recentErrors && h.recentErrors.length) {
      if (errWrap) errWrap.style.display = 'block';
      if (errList) errList.innerHTML = h.recentErrors.map((e) => `<div><code>${esc(String(e.ts || '').slice(11, 19))}</code> [${esc(e.label)}] ${esc(e.message)}</div>`).join('');
    } else if (errWrap) {
      errWrap.style.display = 'none';
    }
  };

  window.openHealthModal = async () => {
    const dlg = document.getElementById('healthDlg');
    if (!dlg) return;
    dlg.showModal();
    await window.refreshHealthModal();
  };

  const refreshHealthWhenOpen = () => {
    if (document.hidden || !document.getElementById('healthDlg')?.open) return;
    void window.refreshHealthModal();
  };
  const healthTimer = setInterval(refreshHealthWhenOpen, 45_000);
  document.addEventListener('visibilitychange', refreshHealthWhenOpen);
  window.addEventListener('pagehide', () => clearInterval(healthTimer));
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initAuroraDevices, { once: true });
} else {
  initAuroraDevices();
}
