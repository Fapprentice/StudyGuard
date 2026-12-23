// StudyGuard 4.0 前端模块化扩展（零构建原生 ES Module）
// 极简原则：所有后台全自动运行的 AI 能力（人格播报、跨界顿悟、破冰预热、动态奇遇、分心策略采样、因果统计）
// 全部退隐幕后静默服务并直接融入主屏/副脑/手机端；中枢 UI 仅保留真正需要用户「确认、扫码、答题或回滚」的入口。

import { renderQrSvg } from './qrcode-svg.mjs';

function esc(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

async function apiJson(url, opts = {}) {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
    ...opts,
  });
  return res.json();
}

function downloadJson(filename, obj) {
  const blob = new Blob([JSON.stringify(obj, null, 2)], { type: 'application/json;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    URL.revokeObjectURL(a.href);
    a.remove();
  }, 500);
}

function initStudyGuard40() {
  if (document.getElementById('sg31-dock')) return;

  // 费曼解锁归入「感知与控制」Popover 额度调控区，顶部主栏仅保留克制的进化中枢入口
  const dock = document.createElement('div');
  dock.id = 'sg31-dock';
  dock.className = 'sg31-dock';
  dock.innerHTML = '<button type="button" class="sg31-pill" id="sg31-btn-hub">进化中枢</button>';
  document.querySelector('.topbar-right').appendChild(dock);

  const feynmanBtn = document.createElement('button');
  feynmanBtn.type = 'button';
  feynmanBtn.className = 'ghost';
  feynmanBtn.id = 'sg31-btn-feynman';
  feynmanBtn.textContent = '费曼解锁';
  const popActions = document.querySelector('#sensorTrayPopover .sensor-popover-actions');
  if (popActions) popActions.appendChild(feynmanBtn);
  else dock.prepend(feynmanBtn);

  const mask = document.createElement('div');
  mask.id = 'sg31-modal-mask';
  mask.className = 'sg31-modal-mask';
  mask.innerHTML = `
    <div class="sg31-modal" role="dialog" aria-modal="true" aria-labelledby="sg31-title">
      <div class="sg31-head">
        <strong id="sg31-title" style="font-size:15px;">StudyGuard 4.0 · 自主进化中枢</strong>
        <button type="button" class="sg31-btn secondary" id="sg31-close">关闭</button>
      </div>
      <div class="sg31-tabs" id="sg31-tabs">
        <button type="button" class="sg31-pill active" data-tab="inbox">✨ 待你确认</button>
        <button type="button" class="sg31-pill" data-tab="evolution">🌱 演化与回滚</button>
        <button type="button" class="sg31-pill" data-tab="feynman">🔓 费曼换娱乐</button>
        <button type="button" class="sg31-pill" data-tab="archive">行为档案</button>
        <button type="button" class="sg31-pill" data-tab="lan">📱 局域网直连</button>
        <button type="button" class="sg31-pill" data-tab="localai">🤖 本地 AI</button>
        <button type="button" class="sg31-pill" data-tab="cliagents">⚡ 本机 Agent</button>
        <button type="button" class="sg31-pill" data-tab="cloud">☁ 云端 AI</button>
        <button type="button" class="sg31-pill" data-tab="system">🛡️ 剧本与备份</button>
      </div>
      <div id="sg31-body"></div>
    </div>
  `;
  document.body.appendChild(mask);

  const bodyEl = document.getElementById('sg31-body');

  const closeBtn = document.getElementById('sg31-close');
  let opener;
  const background = [];
  function closeHub() {
    mask.classList.remove('open');
    for (const el of background.splice(0)) el.inert = false;
    if (opener?.isConnected) opener.focus({preventScroll:true});
    if (activeTab === 'cloud' || activeTab === 'cliagents') bodyEl.replaceChildren();
    if (activeTab === 'localai') window.dispatchEvent(new Event('sg:ai-refresh'));
  }
  mask.addEventListener('keydown', e => {
    if (e.isComposing) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      closeHub();
    }
    if (e.key !== 'Tab') return;
    const controls = [...mask.querySelectorAll('button,input,select,summary,textarea,a[href],[tabindex="0"]')]
      .filter(el => !el.disabled && el.getClientRects().length);
    if (e.shiftKey && document.activeElement === controls[0]) {
      e.preventDefault();
      controls.at(-1).focus();
    } else if (!e.shiftKey && document.activeElement === controls.at(-1)) {
      e.preventDefault();
      closeBtn.focus();
    }
  });
  function openHub(tab = 'inbox') {
    if (!mask.classList.contains('open')) {
      opener = document.activeElement;
      mask.classList.add('open');
      closeBtn.focus();
      for (const el of document.body.children) {
        if (el !== mask && el instanceof window.HTMLElement && !el.inert && !el.matches('script,dialog,#toastHost')) {
          background.push(el);
          el.inert = true;
        }
      }
    }
    switchTab(tab);
  }

  document.getElementById('sg31-btn-feynman').addEventListener('click', () => openHub('feynman'));
  window.openCloudHub = () => openHub('cloud');
  window.openCliAgentHub = () => openHub('cliagents');
  window.openLocalAiHub = () => openHub('localai');
  window.openLanHub = () => { document.getElementById('devicesDlg').close(); openHub('lan'); };
  document.getElementById('sg31-btn-hub').addEventListener('click', () => openHub('inbox'));
  closeBtn.addEventListener('click', closeHub);
  mask.addEventListener('click', (e) => { if (e.target === mask) closeHub(); });

  document.getElementById('sg31-tabs').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-tab]');
    if (!btn) return;
    switchTab(btn.dataset.tab);
  });

  // 静默把后台自动算好的 AI 播报与跨界顿悟无缝注入主屏（完全零手动介入）
  async function applyAmbientAiToMainScreen() {
    try {
      const cache = await apiJson('/api/ai/autopilot');
      if (!cache || !cache.ok) return;

      if (cache.briefing && cache.briefing.briefing) {
        const pulseMsg = document.getElementById('pulseMsg') || document.querySelector('.pulse-msg, #heroBriefing');
        if (pulseMsg && !pulseMsg.dataset.sgAiApplied) {
          pulseMsg.dataset.sgAiApplied = '1';
          pulseMsg.textContent = `${cache.briefing.briefing} ✨ AI 实时播报`;
        }
      }

      if (cache.epiphany && cache.epiphany.title) {
        const cards = document.querySelectorAll('.card, .event-card, .quest-row, #eventsList > div, #sideList > div');
        for (const el of cards) {
          if (el.dataset.sgEpiApplied) continue;
          const txt = el.textContent || '';
          if (txt.includes('突触连接') || txt.includes('跨界顿悟')) {
            const titleNode = el.querySelector('strong, .q-title, .title, h4, b');
            const descNode = el.querySelector('.muted, .q-sub, .desc, p');
            if (titleNode && titleNode.textContent.includes('突触连接')) {
              titleNode.textContent = `✨ ${cache.epiphany.title}`;
              if (descNode) descNode.textContent = cache.epiphany.prompt;
              el.dataset.sgEpiApplied = '1';
            }
          }
        }
      }
    } catch (err) {
      console.warn('[sg31] ambient sync failed', err);
    }
  }
  const syncAmbientAi = () => {
    if (!document.hidden) void applyAmbientAiToMainScreen();
  };
  setTimeout(syncAmbientAi, 1200);
  const ambientTimer = setInterval(syncAmbientAi, 45000);
  document.addEventListener('visibilitychange', syncAmbientAi);
  window.addEventListener('pagehide', () => clearInterval(ambientTimer), { once: true });

  let activeTab;
  async function switchTab(tab) {
    activeTab = tab;
    document.querySelectorAll('#sg31-tabs [data-tab]').forEach((b) => {
      b.classList.toggle('active', b.dataset.tab === tab);
    });
    bodyEl.innerHTML = '<div class="sg31-muted">加载中…</div>';

    if (tab === 'inbox') return renderInboxTab();
    if (tab === 'evolution') return renderEvolutionTab();
    if (tab === 'feynman') return renderFeynmanTab();
    if (tab === 'archive') return renderArchive();
    if (tab === 'lan') return renderLanTab();
    if (tab === 'cloud') return renderCloudTab();
    if (tab === 'cliagents') return renderCliAgentsTab();
    if (tab === 'localai') return renderLocalAiTab();
    if (tab === 'system') return renderSystemTab();
  }

  async function renderArchive() {
    const root = document.createElement('div');
    bodyEl.replaceChildren(root);
    const labels = {
      phoneFocusObserved: '检测到手机专注', phoneBreakObserved: '检测到手机休息',
      manualMin: '手工学习 · 分', validSec: '有效学习 · 分', restCount: '休息次数', switches: '学习与娱乐切换',
      pcEntertainmentSec: '电脑娱乐 · 分', pcGameSec: '电脑游戏 · 分', relaySec: '手机 Relay · 分',
      relayLeisureSec: 'Relay 娱乐 · 分', relayLaunches: 'Relay 启动次数', phoneSec: '手机摘要 · 分',
      phoneLaunches: '手机启动', phoneChanges: '手机前台切换', unlocks: '解锁', wakes: '亮屏',
      phoneSleepHours: '手机睡眠 · 时', watchSleepHours: '手表睡眠 · 时', steps24h: '近 24 小时步数',
    };
    const fmt = (key, n) => Number((key.endsWith('Sec') ? n / 60 : n).toFixed(1));
    root.innerHTML = `<div class="sg31-card">
      <strong>长期行为档案</strong>
      <p id="ba-status" role="status">正在读取…</p>
      <p id="ba-quality" style="white-space:pre-line"></p>
      <p id="ba-impact" class="sg31-muted"></p>
      <button id="ba-desktop" class="sg31-pill" type="button">桌面干预实验</button>
      <p class="sg31-muted">归档开启且标记为非工作时，前台游戏连续 3 分钟可触发随机提醒或静默对照。遵守专注、休息、静音和提醒预算，10 分钟后观察有效学习。关闭后停止新桌面实验。</p>
      <div class="sg31-muted">采样保留 30 天，逐日统计保留 365 天，周一开始的周报和自然月报长期保留。缺失日不补零。恢复后会从原有业务记录补齐可用数据，清除后不回填清除日之前的记录。</div>
      <p><button id="ba-toggle" class="sg31-pill">暂停</button> <button id="ba-refresh" class="sg31-pill">刷新</button> <button id="ba-clear" class="sg31-pill">清除并暂停</button></p>
    </div><div class="sg31-card"><label>报告周期 <select id="ba-period" class="sg31-pill"></select></label>
      <div id="ba-report"></div></div>`;
    const el = id => root.querySelector('#ba-' + id);
    const select = el('period');
    let archive;
    async function update(action, extra = {}) {
      const period = select.value;
      root.querySelectorAll('button,select').forEach(b => { b.disabled = true; });
      el('status').textContent = action === 'analyze' ? '等待本机模型整理…' : '正在更新…';
      try {
        const post = payload => ({ method: 'POST', body: JSON.stringify(payload) });
        if (action === 'forget') {
          const result = await apiJson('/api/memory/forget', post(extra));
          if (!result.ok) throw new Error(result.error);
        }
        const next = await apiJson('/api/behavior', action && action !== 'forget' ? post({ action, period, ...extra }) : {});
        if (!next.ok) throw new Error(next.error || next.msg);
        archive = next;
        const { alerts, advice, experiment: e } = next.guidance;
        el('quality').textContent = [next.guidance.coverageText, ...alerts, advice, next.guidance.friction].filter(Boolean).join('\n') || '暂未发现采集异常';
        el('impact').textContent = '全部实验 · 提醒组 ' + e.treatment + ' · 对照组 ' + e.control + ' · 无法判定 ' + e.unknown +
          (Number.isFinite(e.lift) ? ' · 学习达标率加权差 ' + (100 * e.lift).toFixed(1) + ' 个百分点' : ' · 样本不足，暂不判断效果');
        el('desktop').textContent = next.desktopExperiments ? '关闭桌面干预实验' : '开启桌面干预实验';
        el('desktop').setAttribute('aria-pressed', String(next.desktopExperiments));
        el('status').textContent = [next.enabled ? '归档中' : '已暂停', Object.keys(next.days).length + ' 天有记录', next.samples + ' 条采样', next.busy ? '本机分析中，请稍后刷新' : next.error].filter(Boolean).join(' · ');
        el('toggle').textContent = next.enabled ? '暂停' : '恢复';
        select.replaceChildren(...next.reports.map(r => new window.Option(r.period + (r.analysis ? ' · 有分析' : ''), r.period)));
        if (next.reports.some(r => r.period === period)) select.value = period;
        draw();
      } catch (e) {
        el('status').textContent = e.message;
      } finally {
        root.querySelectorAll('button,select').forEach(b => { b.disabled = false; });
      }
    }
    function draw() {
      const r = archive.reports.find(x => x.period === select.value);
      const box = el('report');
      if (!r) { box.textContent = '暂无记录'; return; }
      const start = r.period.slice(2);
      const dates = Object.keys(archive.days).filter(d => start.length === 7 ? d.startsWith(start) :
        d >= start && Date.parse(d) - Date.parse(start) < 7 * 86400000).sort().reverse();
      const prior = archive.reports.find(x => x.period === r.previous);
      const rows = Object.entries(r.stats).map(([key, stat]) =>
        `<tr><td>${esc(labels[key])}</td><td>${stat.days}</td><td>${fmt(key, stat.mean)}</td><td>${prior?.stats[key] ? fmt(key, prior.stats[key].mean) : '—'}</td><td>${key.endsWith('Hours') || key === 'steps24h' ? '—' : fmt(key, stat.total)}</td></tr>`).join('');
      box.innerHTML = `<p>${esc(r.start)} 至 ${esc(r.end)} · ${esc(r.status)}</p><table style="width:100%;text-align:left;line-height:1.9;margin:12px 0">
        <thead><tr><th>指标</th><th>记录天数</th><th>日均</th><th>上期日均</th><th>合计</th></tr></thead><tbody>${rows}</tbody></table>
        <details><summary>逐日明细 · ${dates.length} 天可查看</summary>${dates.map(d => '<p><b>' + esc(d) + '</b><br>' +
          Object.entries(archive.days[d]).map(([k,v]) => esc(labels[k]) + ' ' + fmt(k,v)).join('　') + '</p>').join('')}</details>
        <p class="sg31-muted">AI 观察 · 请对照上表核实。仅统计有记录的日期，手机摘要与 Relay 可能重叠。</p>
        <p style="white-space:pre-wrap">${esc(r.analysis || '本地 AI 自动整理近期已结束的周期，当前周期可手动分析。')}</p>
        ${archive.enabled && !archive.busy && dates.length ? '<button id="ba-analyze" class="sg31-btn">本机分析</button>' : ''}
        <p><label>确认或纠正一条行为规律<textarea id="ba-pattern" maxlength="320" rows="3" style="width:100%;box-sizing:border-box"></textarea></label></p>
        <p class="sg31-muted">只有点保存才会写入通用长期记忆。已保存的记忆可能用于其他 AI 对话，清除档案时单独保留。</p>
        <button id="ba-save" class="sg31-pill">保存到长期记忆</button>
        ${r.memory ? '<button id="ba-forget" class="sg31-pill">遗忘这条记忆</button>' : ''}`;
      el('pattern').value = r.memory?.summary || '';
      el('save').onclick = () => update('remember', { summary: el('pattern').value });
      if (r.memory) el('forget').onclick = () => update('forget', { id: r.memory.id, hardDelete: true });
      if (el('analyze')) el('analyze').onclick = () => update('analyze');
    }
    select.onchange = draw;
    el('refresh').onclick = () => update();
    el('desktop').onclick = () => update(archive.desktopExperiments ? 'desktop-off' : 'desktop-on');
    el('toggle').onclick = () => update(archive.enabled ? 'pause' : 'resume');
    el('clear').onclick = () => {
      if (confirm('清除采样、每日统计及全部周月报告并暂停？原始业务记录和已确认的长期记忆会保留。')) update('clear');
    };
    await update();
  }

  const cloudUrl = '/api/ai/cloud-chat';
  const cliAgentsUrl = '/api/ai/cli-agents';
  function syncCloudButton(state) {
    if (!state.ok) throw Error(state.error);
    window.dispatchEvent(new window.CustomEvent('sg:cloud-change',{detail:state}));
  }
  function syncCliAgentsButton(state) {
    if (!state.ok) throw Error(state.error);
    window.dispatchEvent(new window.CustomEvent('sg:cli-agents-change', { detail: state }));
  }
  apiJson(cloudUrl).then(syncCloudButton).catch(err=>console.warn('[cloud] 无法读取设置',err.message));
  apiJson(cliAgentsUrl).then(syncCliAgentsButton).catch(err=>console.warn('[cli-agents] 无法读取设置',err.message));

  async function renderCliAgentsTab(refresh = false) {
    let state;
    try {
      state = await apiJson(refresh ? `${cliAgentsUrl}?refresh=1` : cliAgentsUrl);
      if (!state.ok) throw Error(state.error);
    } catch (err) {
      if (activeTab === 'cliagents') bodyEl.textContent = '无法读取本机 Agent 状态：' + err.message;
      return;
    }
    if (activeTab !== 'cliagents' || !mask.classList.contains('open')) return;
    syncCliAgentsButton(state);
    const usage = state.usage || { requests: 0 };
    const capText = state.dailyLimit > 0 ? ` / ${state.dailyLimit}` : '（不限）';
    const agentRows = (state.agents || []).map((a) => `
      <div class="cli-agent-row ${a.installed ? 'installed' : 'missing'}" data-agent-id="${esc(a.id)}">
        <div class="cli-agent-head">
          <div class="cli-agent-title">
            <label class="cloud-toggle">
              <input type="checkbox" class="cli-agent-enable" data-id="${esc(a.id)}" ${a.enabled ? 'checked' : ''} ${a.installed ? '' : 'disabled'}>
              <strong>${esc(a.name)}</strong>
            </label>
            <span class="cli-agent-badge ${a.installed ? 'ok' : 'off'}">${a.installed ? '● 已安装' : '○ 未安装'}</span>
            ${a.version ? `<small class="cli-agent-ver">${esc(a.version)}</small>` : ''}
          </div>
          <div class="cli-agent-actions">
            <label class="cloud-toggle cli-agent-radio">
              <input type="radio" name="activeAgent" value="${esc(a.id)}" ${state.activeAgent === a.id ? 'checked' : ''} ${(a.installed && a.enabled) ? '' : 'disabled'}>
              实际使用
            </label>
            ${a.installed ? `<button type="button" class="sg31-pill cli-agent-test-one" data-test-id="${esc(a.id)}">测试</button>` : ''}
          </div>
        </div>
        <small>${esc(a.desc)}${a.executable ? ` · 路径：${esc(a.executable)}` : ` · 命令：${esc(a.bin)}`}</small>
        ${a.installed ? `<div class="cli-agent-model-box">
          <div class="cloud-models">
            <select class="sg31-input cli-agent-model-select" data-model-select="${esc(a.id)}" aria-label="${esc(a.name)} 模型列表">
              <option value="">默认（沿用 ${esc(a.name)} 默认配置）</option>
            </select>
            <button type="button" class="sg31-btn secondary cli-agent-refresh-models" data-refresh-models="${esc(a.id)}">刷新模型</button>
          </div>
          <small class="cli-agent-model-hint" data-model-hint="${esc(a.id)}" role="status"></small>
          <input type="text" class="sg31-input cli-agent-model" data-model-id="${esc(a.id)}" maxlength="120" placeholder="可选模型覆盖（从上方下拉选择，或手动填写模型 ID）" value="${esc(a.model || '')}">
        </div>` : ''}
      </div>
    `).join('');

    bodyEl.innerHTML = `<form class="sg31-card cloud-settings" autocomplete="off">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
        <h3>⚡ 本机已安装 Agent 复用</h3>
        <button type="button" class="sg31-btn secondary" id="cliRescanBtn">重新探测本机</button>
      </div>
      <p class="sg31-muted">自动探测本机已安装的主流 CLI Agent，无需额外 API Key 即可复用已登录订阅。支持三档工具权限按需切换，默认以安全纯推理模式运行，自动脱敏且敏感信息留本地。</p>
      <div class="cloud-usage-card">
        <div><strong>探测结果</strong> · 已安装 <span>${esc(String(state.installedCount))}</span> / ${esc(String((state.agents || []).length))} 个 · 当前启用 <span>${esc(String((state.enabledAgents || []).length))}</span> 个 · 今日调用 <span>${esc(String(usage.requests))}${esc(capText)}</span> 次</div>
        <small>${state.ready ? `当前主用：${esc(state.activeName)}（模式：${state.routeMode === 'agent' ? '本机 Agent 直连' : state.routeMode === 'hybrid' ? '智能混合协同' : '已就绪待切换'} · 工具权限：${state.toolPolicy === 'full' ? '完整工具权限' : state.toolPolicy === 'readonly' ? '只读与联网工具' : '安全纯推理'}）` : '勾选至少 1 个已安装的 Agent 并启用后，即可在首页模式按钮中直接切换。'}</small>
      </div>
      <label class="cloud-toggle"><input type="checkbox" name="enabled" ${state.enabled ? 'checked' : ''}>启用本机 Agent 复用</label>
      <label>调度模式
        <select class="sg31-input" name="routeMode">
          <option value="agent" ${state.routeMode === 'agent' ? 'selected' : ''}>本机 Agent 直连（副脑与已授权模块直接使用当前选中的 Agent）</option>
          <option value="hybrid" ${state.routeMode === 'hybrid' ? 'selected' : ''}>智能混合协同（日常与敏感内容走本地模型，深度推理/离线补位走当前 Agent）</option>
          <option value="local" ${state.routeMode === 'local' ? 'selected' : ''}>保持本地模式（仅保存勾选，稍后在首页切换）</option>
        </select>
      </label>
      <label>Agent 工具权限（三档可切换）
        <select class="sg31-input" name="toolPolicy">
          <option value="none" ${(state.toolPolicy || 'none') === 'none' ? 'selected' : ''}>🔒 安全纯推理（默认 · 禁用/锁定只读，不调用外部写入工具，仅执行 StudyGuard 内部指令）</option>
          <option value="readonly" ${state.toolPolicy === 'readonly' ? 'selected' : ''}>🔎 只读与联网工具（允许查资料、读文件与非破坏性工具，禁止修改本机文件）</option>
          <option value="full" ${state.toolPolicy === 'full' ? 'selected' : ''}>⚡ 完整 Agent 工具权限（允许非交互执行 Agent 内置工具、终端命令与 MCP · 需勾选确认）</option>
        </select>
      </label>
      <div class="copilot-confirm-card" id="cliFullToolsConfirmBox" ${state.toolPolicy === 'full' ? '' : 'hidden'}>
        <strong>⚠️ 高权限风险提示：完整 Agent 工具权限</strong>
        <p>开启后，所选本机 Agent（DSH / Codex / Claude / Gemini / Agy 等）将以自动审批模式运行其内置工具（文件读写、命令执行、联网检索、MCP 等）。日常使用建议保持「安全纯推理」或「只读与联网工具」。</p>
        <label class="cloud-toggle"><input type="checkbox" name="confirmFullTools" ${state.toolPolicy === 'full' ? 'checked' : ''}>我已了解上述风险，明确授权启用完整 Agent 工具权限</label>
      </div>
      <div class="cli-agent-list">${agentRows}</div>
      <label class="cloud-toggle"><input type="checkbox" name="fallbackOrder" ${state.fallbackOrder !== false ? 'checked' : ''}>启用多个 Agent 时，当前主用失败或额度不足自动按顺序回退到下一个已启用 Agent</label>
      <label>每日调用上限（次，0=不限）<input class="sg31-input" name="dailyLimit" type="number" min="0" max="5000" step="1" value="${esc(String(state.dailyLimit || 0))}"></label>
      <fieldset><legend>本机 Agent 共享授权 · 可随时调整</legend>
        <small>所有内容先经隐私脱敏，含密码/密钥/禁止主题的内容在混合模式下自动留在本地。</small>
        <label class="cloud-toggle"><input type="checkbox" name="scope_tasks">主线、试炼和学习进度</label>
        <label class="cloud-toggle"><input type="checkbox" name="scope_memory">相关长期记忆摘要与跨模型加密多轮对话</label>
        <label class="cloud-toggle"><input type="checkbox" name="scope_notes">Obsidian 笔记节选</label>
        <label class="cloud-toggle"><input type="checkbox" name="scope_modules">独立 AI 模块统一调度（任务拆解、费曼考官、盲区诊断、顿悟、周报等）</label>
        <label class="cloud-toggle"><input type="checkbox" name="scope_background">单独授权后台自动托管调用</label>
      </fieldset>
      <div class="sg31-row">
        <button type="button" class="sg31-btn secondary" id="cliTestActiveBtn">测试当前主用 Agent</button>
        <button type="submit" class="sg31-btn">保存设置</button>
      </div>
      <output id="cliAgentOut" role="status"></output>
    </form>`;

    const form = bodyEl.querySelector('form');
    const out = form.querySelector('#cliAgentOut');
    const scopeNames = ['tasks', 'memory', 'notes', 'modules', 'background'];
    for (const s of scopeNames) form.elements[`scope_${s}`].checked = Boolean(state.scopes?.includes(s));

    const enableBoxes = [...form.querySelectorAll('.cli-agent-enable')];
    const radioBtns = [...form.querySelectorAll('input[name="activeAgent"]')];

    function syncRadios() {
      const checkedIds = enableBoxes.filter((cb) => cb.checked).map((cb) => cb.dataset.id);
      let hasCheckedRadio = false;
      for (const radio of radioBtns) {
        const allow = checkedIds.includes(radio.value);
        radio.disabled = !allow;
        if (!allow) radio.checked = false;
        if (radio.checked) hasCheckedRadio = true;
      }
      if (!hasCheckedRadio && checkedIds.length > 0) {
        const first = radioBtns.find((r) => r.value === checkedIds[0]);
        if (first) first.checked = true;
      }
    }
    syncRadios();
    for (const cb of enableBoxes) {
      cb.onchange = () => {
        if (cb.checked && !form.elements.enabled.checked) {
          form.elements.enabled.checked = true;
          if (form.elements.routeMode.value === 'local') form.elements.routeMode.value = 'agent';
        }
        syncRadios();
      };
    }

    const toolPolicySel = form.elements.toolPolicy;
    const fullConfirmBox = form.querySelector('#cliFullToolsConfirmBox');
    const syncFullConfirm = () => {
      if (!fullConfirmBox || !toolPolicySel) return;
      const isFull = toolPolicySel.value === 'full';
      fullConfirmBox.hidden = !isFull;
      if (!isFull && form.elements.confirmFullTools) form.elements.confirmFullTools.checked = false;
    };
    if (toolPolicySel) toolPolicySel.onchange = syncFullConfirm;
    syncFullConfirm();

    function setBusy(busy) {
      form.setAttribute('aria-busy', busy ? 'true' : 'false');
      for (const el of form.querySelectorAll('button,input,select')) {
        if (busy) el.dataset.prevDisabled = String(el.disabled);
        el.disabled = busy ? true : el.dataset.prevDisabled === 'true';
      }
      if (!busy) syncRadios();
    }

    form.querySelector('#cliRescanBtn').onclick = async () => {
      setBusy(true);
      out.textContent = '正在重新扫描本机已安装的 CLI Agent…';
      try {
        await renderCliAgentsTab(true);
      } catch (err) {
        out.textContent = err.message;
        setBusy(false);
      }
    };

    async function testOne(agentId) {
      setBusy(true);
      const inp = agentId ? form.querySelector(`.cli-agent-model[data-model-id="${agentId}"]`) : null;
      const model = inp ? inp.value.trim() : '';
      out.textContent = `正在测试 ${agentId || '当前主用 Agent'}${model ? ` (${model})` : ''}（只读沙箱）…`;
      try {
        const res = await apiJson(cliAgentsUrl, {
          method: 'POST',
          body: JSON.stringify({ action: 'test', agentId, model, revision: state.revision }),
        });
        if (!res.ok) throw Error(res.error);
        out.textContent = `✓ ${res.agentName} 响应正常（${res.elapsedMs} ms）：${res.reply}`;
      } catch (err) {
        out.textContent = `测试失败：${err.message}`;
      } finally {
        setBusy(false);
      }
    }

    for (const btn of form.querySelectorAll('.cli-agent-test-one')) {
      btn.onclick = () => void testOne(btn.dataset.testId);
    }

    async function loadAgentModels(agentId, forceRefresh = false) {
      const sel = form.querySelector(`.cli-agent-model-select[data-model-select="${agentId}"]`);
      const inp = form.querySelector(`.cli-agent-model[data-model-id="${agentId}"]`);
      const hint = form.querySelector(`.cli-agent-model-hint[data-model-hint="${agentId}"]`);
      const btn = form.querySelector(`.cli-agent-refresh-models[data-refresh-models="${agentId}"]`);
      if (!sel || !inp || !hint || !btn) return;
      const agentMeta = (state.agents || []).find((a) => a.id === agentId);
      btn.disabled = true;
      btn.textContent = '获取中…';
      hint.textContent = '正在自动获取模型列表…';
      try {
        const res = await apiJson(cliAgentsUrl, {
          method: 'POST',
          body: JSON.stringify({ action: 'models', agentId, refresh: forceRefresh }),
        });
        if (!form.isConnected) return;
        if (!res.ok) throw Error(res.error || '获取失败');
        const defLabel = res.defaultModel
          ? `默认（当前：${res.defaultModel}）`
          : `默认（沿用 ${agentMeta ? agentMeta.name : agentId} 默认配置）`;
        sel.replaceChildren(new window.Option(defLabel, ''));
        const list = Array.isArray(res.models) ? res.models : [];
        for (const item of list) {
          sel.add(new window.Option(item.label || item.id, item.id));
        }
        const cur = inp.value.trim();
        if (cur && list.some((m) => m.id === cur)) {
          sel.value = cur;
        } else {
          sel.value = '';
        }
        hint.textContent = list.length
          ? `已获取到 ${list.length} 个可用模型${res.defaultModel ? ` · 默认 ${res.defaultModel}` : ''}`
          : '未探测到模型列表，可留空沿用默认或手动输入模型 ID';
      } catch (err) {
        if (form.isConnected) hint.textContent = `获取模型失败：${err.message}，可手动填写模型 ID`;
      } finally {
        if (form.isConnected) {
          btn.disabled = false;
          btn.textContent = '刷新模型';
        }
      }
    }

    for (const sel of form.querySelectorAll('.cli-agent-model-select')) {
      const id = sel.dataset.modelSelect;
      const inp = form.querySelector(`.cli-agent-model[data-model-id="${id}"]`);
      sel.onchange = () => {
        if (inp) inp.value = sel.value;
      };
      if (inp) {
        inp.oninput = () => {
          const val = inp.value.trim();
          const hasOpt = [...sel.options].some((o) => o.value === val);
          sel.value = hasOpt ? val : '';
        };
      }
    }
    for (const btn of form.querySelectorAll('.cli-agent-refresh-models')) {
      btn.onclick = () => void loadAgentModels(btn.dataset.refreshModels, true);
    }
    for (const agent of (state.agents || [])) {
      if (agent.installed) void loadAgentModels(agent.id, false);
    }

    form.querySelector('#cliTestActiveBtn').onclick = () => {
      const selected = radioBtns.find((r) => r.checked)?.value || state.activeAgent;
      void testOne(selected);
    };

    form.onsubmit = async (ev) => {
      ev.preventDefault();
      setBusy(true);
      out.textContent = '正在保存本机 Agent 设置…';
      try {
        const enabledAgents = enableBoxes.filter((cb) => cb.checked).map((cb) => cb.dataset.id);
        const activeAgent = radioBtns.find((r) => r.checked)?.value || enabledAgents[0] || '';
        const models = {};
        for (const inp of form.querySelectorAll('.cli-agent-model')) {
          const val = inp.value.trim();
          if (val) models[inp.dataset.modelId] = val;
        }
        const scopes = scopeNames.filter((s) => form.elements[`scope_${s}`].checked);
        const toolPolicy = form.elements.toolPolicy ? form.elements.toolPolicy.value : 'none';
        const confirmFullTools = Boolean(form.elements.confirmFullTools && form.elements.confirmFullTools.checked);
        const res = await apiJson(cliAgentsUrl, {
          method: 'POST',
          body: JSON.stringify({
            action: 'save',
            revision: state.revision,
            enabled: form.elements.enabled.checked,
            routeMode: form.elements.routeMode.value,
            toolPolicy,
            confirmFullTools,
            enabledAgents,
            activeAgent,
            fallbackOrder: form.elements.fallbackOrder.checked,
            dailyLimit: Number(form.elements.dailyLimit.value || 0),
            scopes,
            models,
          }),
        });
        if (!res.ok) throw Error(res.error);
        state = res;
        syncCliAgentsButton(state);
        const tierLabel = state.toolPolicy === 'full' ? '完整工具权限' : state.toolPolicy === 'readonly' ? '只读与联网工具' : '安全纯推理';
        out.textContent = state.ready
          ? `✓ 已保存：主用 ${state.activeName}（共启用 ${state.enabledAgents.length} 个 · ${tierLabel}）`
          : '✓ 已保存：本机 Agent 复用已停用';
      } catch (err) {
        out.textContent = err.message;
      } finally {
        setBusy(false);
      }
    };
  }

  async function renderCloudTab() {
    let state;
    try {
      state = await apiJson(cloudUrl);
      if (!state.ok) throw Error(state.error);
    } catch (err) {
      if (activeTab === 'cloud') bodyEl.textContent = '无法读取云端设置，请确认后台已更新并重新启动。'+err.message;
      return;
    }
    if (activeTab !== 'cloud' || !mask.classList.contains('open')) return;
    syncCloudButton(state);
    const usage = state.usage || { requests: 0, tokens: 0, reported: 0 };
    const journal = state.journal || { enabled: true, count: 0, revision: null };
    const reqCap = state.dailyLimit > 0 ? ` / ${state.dailyLimit}` : '（不限）';
    const tokCap = state.dailyTokenLimit > 0 ? ` / ${state.dailyTokenLimit.toLocaleString()}` : '（不限）';
    bodyEl.innerHTML = `<form class="sg31-card cloud-settings" autocomplete="off">
      <h3>云端 AI · 智能混合调度</h3>
      <p class="sg31-muted">接入 OpenAI 兼容接口。本地模式纯离线；云端模式使用云端推理；智能混合由本机处理日常监督与敏感内容，深度分析与长期规划在预算内优先走云端，本机离线时自动补位。任务指令始终在本机执行。</p>
      <div class="cloud-usage-card">
        <div><strong>今日云端用量</strong> · 调用 <span>${esc(String(usage.requests))}${esc(reqCap)}</span> 次 · Token <span>${esc(usage.tokens.toLocaleString())}${esc(tokCap)}</span></div>
        <small>含敏感凭据（密码、密钥、验证码、证件号等）与禁止记录主题不会发往云端；其余外发文本自动脱敏。</small>
      </div>
      <label>API 基础地址<input class="sg31-input" name="base" type="url" required placeholder="https://api.example.com/v1" value="${esc(state.baseUrl)}"></label>
      <small>填写可信的 HTTPS 地址。粘贴密钥或输入后离开密钥框，自动获取 /models，提问使用 /chat/completions。</small>
      <label>API Key<input class="sg31-input" name="key" type="password" autocomplete="new-password" maxlength="4096" placeholder="${state.configured?'已加密保存，留空沿用原密钥':'仅在本机加密保存'}"></label>
      <div class="cloud-models"><select id="cloudModelList" class="sg31-input" aria-label="云端模型列表"><option value="">选择模型或手动填写</option></select>
        <button type="button" class="sg31-btn secondary" id="refreshModels">刷新列表</button></div>
      <small id="modelHint" role="status"></small>
      <label>模型 ID<input class="sg31-input" name="model" required maxlength="200" placeholder="服务商提供的模型名称" value="${esc(state.model)}"></label>
      <div class="cloud-budget-grid">
        <label>每日调用上限（次，0=不限）<input class="sg31-input" name="dailyLimit" type="number" min="0" max="10000" step="1" value="${esc(String(state.dailyLimit || 0))}"></label>
        <label>每日 Token 预算（0=不限）<input class="sg31-input" name="dailyTokenLimit" type="number" min="0" max="10000000" step="1000" value="${esc(String(state.dailyTokenLimit || 0))}"></label>
      </div>
      <label class="cloud-toggle"><input type="checkbox" name="enabled" ${state.enabled?'checked':''}>启用云端 AI，打开设置时自动获取列表</label>
      <fieldset><legend>云端授权 · 可随时取消并保存</legend>
      <small>默认仅发送当前问题。自动遮盖常见密钥、电话、邮箱与证件号。下列授权范围按模块独立生效。</small>
      <label class="cloud-toggle"><input type="checkbox" name="tasks">主线、试炼和学习进度</label>
      <label class="cloud-toggle"><input type="checkbox" name="memory">相关长期记忆摘要与跨模型多轮对话上下文</label>
      <label class="cloud-toggle"><input type="checkbox" name="notes">Obsidian 笔记节选</label>
      <label class="cloud-toggle"><input type="checkbox" name="modules">独立 AI 模块统一调度（任务拆解、费曼考官、知识盲区、顿悟、史官周报、伙伴对话与识图）</label>
      <label class="cloud-toggle"><input type="checkbox" name="background">单独授权后台托管自动调用，可能持续计费</label>
      <small>后台可独立发送任务、项目、网页学习记录、成果与笔记、分心来源、体征和环境摘要，用于简报、破冰及托管建议。</small></fieldset>
      <small>测试会发送固定短句，可能产生少量费用。更换地址需重新填写密钥。</small>
      <div class="sg31-row"><button class="sg31-btn secondary" type="button" id="cloudTest">测试连接</button>
        <button class="sg31-btn" type="submit" value="save">保存设置</button>
        <button class="sg31-btn secondary" type="button" id="forgetCloud" ${state.configured?'':'hidden'}>清除配置</button></div>
      <output role="status"></output>
    </form>
    <div class="sg31-card cloud-settings cloud-journal-box">
      <h3>本机加密多轮对话</h3>
      <p class="sg31-muted">副脑对话使用 AES-256-GCM 与本机 DPAPI 主密钥单独加密保存，切换本地 / 云端 / 智能混合模型时自动延续上下文。当前已加密保存 <strong id="journalCount">${esc(String(journal.count))}</strong> 轮。</p>
      <label class="cloud-toggle"><input type="checkbox" id="journalEnabled" ${journal.enabled?'checked':''}>启用跨模型加密多轮对话（含敏感词或黑名单主题自动跳过记录）</label>
      <div class="sg31-row"><button type="button" class="sg31-btn secondary" id="clearJournalBtn">清除加密对话历史</button></div>
      <output id="journalOut" role="status"></output>
    </div>`;
    const form = bodyEl.querySelector('form');
    const field = form.elements;
    const scopes = ['tasks','memory','notes','modules','background'];
    const syncScopes = () => { for (const name of scopes) field[name].checked = Boolean(state.scopes?.includes(name)); };
    syncScopes();
    const journalEnabledEl = bodyEl.querySelector('#journalEnabled');
    const clearJournalBtn = bodyEl.querySelector('#clearJournalBtn');
    const journalCountEl = bodyEl.querySelector('#journalCount');
    const journalOut = bodyEl.querySelector('#journalOut');
    async function updateJournal(enabled, clear) {
      journalEnabledEl.disabled = clearJournalBtn.disabled = true;
      journalOut.textContent = '正在更新对话存储…';
      try {
        const result = await apiJson(cloudUrl, {
          method: 'POST',
          body: JSON.stringify({ action: 'journal', enabled, clear, journalRevision: state.journal?.revision ?? null }),
        });
        if (!result.ok) throw Error(result.error);
        state = result;
        syncCloudButton(state);
        journalEnabledEl.checked = Boolean(state.journal?.enabled);
        journalCountEl.textContent = String(state.journal?.count ?? 0);
        journalOut.textContent = clear ? '✓ 已彻底清除本机加密对话历史' : (state.journal?.enabled ? '✓ 已启用跨模型加密多轮对话' : '✓ 已关闭并清空多轮对话缓存');
      } catch (err) {
        journalOut.textContent = err.message;
        journalEnabledEl.checked = Boolean(state.journal?.enabled);
      } finally {
        journalEnabledEl.disabled = clearJournalBtn.disabled = false;
      }
    }
    journalEnabledEl.onchange = () => void updateJournal(journalEnabledEl.checked, false);
    clearJournalBtn.onclick = () => {
      if (window.confirm('确认彻底清除本机加密保存的副脑多轮对话历史？长期记忆与笔记不受影响。')) {
        void updateJournal(journalEnabledEl.checked, true);
      }
    };
    const out = form.querySelector('output');
    const forget = form.querySelector('#forgetCloud');
    out.textContent = state.configured ? (state.enabled?'已启用 · ':'已停用 · ')+state.model : '尚未配置';
    const select = form.querySelector('#cloudModelList');
    const refresh = form.querySelector('#refreshModels');
    const hint = form.querySelector('#modelHint');
    let lookup;
    let pasted = false;
    function resetModels() {
      lookup?.abort();
      lookup = null;
      select.replaceChildren(new window.Option('选择模型或手动填写',''));
      hint.textContent = '';
      refresh.textContent = '刷新列表';
    }
    async function loadModels() {
      resetModels();
      const baseUrl = field.base.value.trim();
      const apiKey = field.key.value.trim();
      if (!field.base.reportValidity()) return;
      if (!apiKey && baseUrl.replace(/\/+$/,'') !== state.baseUrl) {
        hint.textContent = '请先填写此地址的 API Key';
        return;
      }
      const controller = new window.AbortController();
      lookup = controller;
      refresh.textContent = '获取中…';
      try {
        const result = await apiJson(cloudUrl,{
          method:'POST',signal:controller.signal,
          body:JSON.stringify({action:'models',baseUrl,apiKey,revision:state.revision})
        });
        if (controller.signal.aborted || !form.isConnected) return;
        if (!result.ok) throw Error(result.error);
        const models = result.models;
        for (const id of models) select.add(new window.Option(id,id));
        if (models.includes(field.model.value)) select.value = field.model.value;
        hint.textContent = models.length ? '获取到 '+models.length+' 个模型，需选择支持对话的模型' : '未返回可用模型，可手动填写 ID';
      } catch (err) {
        if (!controller.signal.aborted) hint.textContent = err.message+'，可手动填写模型 ID';
      } finally {
        if (lookup === controller) refresh.textContent = '刷新列表';
      }
    }
    refresh.onclick = loadModels;
    field.base.oninput = () => {
      for (const name of scopes) field[name].checked = false;
      resetModels();
      if (field.key.value) {
        field.key.value = '';
        hint.textContent = '地址已更改，请重新填写密钥';
      }
    };
    field.key.oninput = e => {
      for (const name of scopes) field[name].checked = false;
      resetModels();
      pasted = e.inputType === 'insertFromPaste' && field.base.validity.valid && Boolean(field.key.value.trim());
      if (pasted) void loadModels();
    };
    field.key.onchange = () => {
      if (!pasted && field.base.validity.valid && field.key.value.trim()) void loadModels();
      pasted = false;
    };
    select.onchange = () => { if (select.value) field.model.value = select.value; };
    field.model.oninput = () => { select.value = field.model.value; };
    if (state.enabled) void loadModels();
    async function submit(action) {
      if (form.getAttribute('aria-busy') === 'true') return;
      const data = {action,revision:state.revision};
      if (action !== 'clear') Object.assign(data,{
        baseUrl:field.base.value.trim(),model:field.model.value.trim(),
        apiKey:field.key.value.trim(),enabled:field.enabled.checked,scopes:scopes.filter(name=>field[name].checked),
        dailyLimit:Number(field.dailyLimit.value || 0),dailyTokenLimit:Number(field.dailyTokenLimit.value || 0)
      });
      form.setAttribute('aria-busy','true');
      for (const el of field) if (el.tagName !== 'OUTPUT') el.disabled = true;
      out.textContent = action === 'test' ? '连接测试中…' : '正在更新…';
      const started = Date.now();
      try {
        const result = await apiJson(cloudUrl,{method:'POST',body:JSON.stringify(data)});
        if (!result.ok) throw Error(result.error);
        if (action === 'test') {
          out.textContent = '✓ 模型已回复 · '+(Date.now()-started)+' ms · 测试未保存设置';
          return;
        }
        resetModels();
        state = result;
        syncScopes();
        syncCloudButton(state);
        field.key.value = '';
        field.key.placeholder = state.configured ? '已加密保存，留空沿用原密钥' : '仅在本机加密保存';
        forget.hidden = !state.configured;
        if (!state.configured) {
          field.base.value = field.model.value = '';
          field.dailyLimit.value = field.dailyTokenLimit.value = '0';
          field.enabled.checked = false;
        } else if (state.enabled) void loadModels();
        out.textContent = !state.configured ? '已清除云端配置' : state.enabled ? '✓ 已保存，云端提问已启用' : '✓ 已保存，云端提问已停用';
      } catch (err) {
        out.textContent = err.message;
      } finally {
        form.removeAttribute('aria-busy');
        for (const el of field) if (el.tagName !== 'OUTPUT') el.disabled = false;
      }
    }
    form.querySelector('#cloudTest').onclick = () => { if (form.reportValidity()) submit('test'); };
    form.onsubmit = event => {
      event.preventDefault();
      submit('save');
    };
    forget.onclick = () => {
      if (window.confirm('清除本机云端设置和保存的密钥？')) submit('clear');
    };
  }

  async function renderLocalAiTab() {
    const st = await apiJson('/api/ai/runtime/status').catch((e) => ({ ok: false, error: e.message }));
    if (activeTab !== 'localai') return;
    if (!st || !st.ok) {
      bodyEl.innerHTML = `<div class="sg31-card"><div class="sg31-muted">读取本地 AI 状态失败：${esc((st && st.error) || '未知错误')}</div></div>`;
      return;
    }
    const cfg = st.config || {};
    const badge = st.reachable
      ? '<span style="color:#4ade80;font-weight:700;">● 在线运行中</span>'
      : (st.managed ? '<span style="color:#fbbf24;font-weight:700;">◐ 进程已启动（等待端口就绪）</span>' : '<span style="color:#94a3b8;font-weight:700;">○ 未运行</span>');
    const modelsHtml = Array.isArray(st.loadedModels) && st.loadedModels.length
      ? st.loadedModels.map((m) => `<span class="sg31-pill" style="cursor:default;font-size:11px;">${esc(m)}</span>`).join(' ')
      : '<span class="sg31-muted">暂无已加载模型</span>';

    bodyEl.innerHTML = `
      <div class="sg31-card">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
          <div>
            <strong>🤖 本地 AI 模型运行状态</strong>
            <div style="margin-top:4px;font-size:13px;">${badge}${st.latencyMs != null ? ` · 延迟 ${st.latencyMs}ms` : ''}${st.managedPid ? ` · PID ${st.managedPid}` : ''}</div>
          </div>
          <div class="sg31-row" style="gap:6px;">
            <button type="button" class="sg31-btn" id="sg31-ai-start" ${st.running ? 'disabled' : ''}>▶ 启动本地 AI</button>
            <button type="button" class="sg31-btn secondary" id="sg31-ai-stop" ${st.running ? '' : 'disabled'}>⏹ 停止本地 AI</button>
            <button type="button" class="sg31-btn secondary" id="sg31-ai-refresh">🔄 刷新</button>
          </div>
        </div>
        <div class="sg31-muted" style="margin-top:8px;font-size:12px;">
          系统内存占用：${st.systemMemoryPercent}%（整机）<br>端点：<code>${esc(st.endpoint || '未配置 baseUrl')}</code> · 配置模型：<code>${esc(st.configuredModel || '未配置')}</code>
          ${st.probeError && !st.reachable ? `<br/>探测信息：${esc(st.probeError)}` : ''}
          ${st.lastError ? `<br/>最近启动错误：${esc(st.lastError)}` : ''}
        </div>
        <div style="margin-top:8px;">
          <div class="sg31-muted" style="font-size:12px;margin-bottom:4px;">当前服务端可用模型：</div>
          <div style="display:flex;gap:6px;flex-wrap:wrap;">${modelsHtml}</div>
        </div>
        <div id="sg31-ai-msg" class="sg31-muted" style="margin-top:8px;font-size:12px;"></div>
      </div>

      <div class="sg31-card" style="margin-top:10px;">
        <strong>⚙️ 启动命令配置（本地安全直启，无 shell 注入）</strong>
        <div class="sg31-muted" style="font-size:12px;margin:4px 0 8px;">例如：可执行文件填 <code>ollama</code>，参数填 <code>serve</code>；或 <code>llama-server.exe</code> 配 <code>-m model.gguf --port 8080</code>。</div>
        <div style="display:grid;gap:8px;">
          <input id="sg31-ai-exec" class="sg31-input" placeholder="可执行文件（如 ollama 或 D:\\llm\\llama-server.exe）" value="${esc(cfg.executable || '')}" />
          <input id="sg31-ai-args" class="sg31-input" placeholder="启动参数（空格分隔，如 serve 或 -m model.gguf --port 8080）" value="${esc(Array.isArray(cfg.args) ? cfg.args.join(' ') : '')}" />
          <input id="sg31-ai-cwd" class="sg31-input" placeholder="工作目录（可选，留空默认当前目录）" value="${esc(cfg.cwd || '')}" />
          <div>
            <button type="button" class="sg31-btn secondary" id="sg31-ai-save">💾 保存启动配置</button>
          </div>
        </div>
      </div>
    `;

    const msgEl = document.getElementById('sg31-ai-msg');
    const getFormPayload = () => ({
      executable: (document.getElementById('sg31-ai-exec').value || '').trim(),
      args: (document.getElementById('sg31-ai-args').value || '').trim(),
      cwd: (document.getElementById('sg31-ai-cwd').value || '').trim(),
    });

    document.getElementById('sg31-ai-refresh').addEventListener('click', () => renderLocalAiTab());
    for (const action of ['save','start','stop']) {
      const button = document.getElementById('sg31-ai-'+action);
      button.onclick = async () => {
        const controls = [...bodyEl.querySelectorAll('button,input,textarea')].filter(el=>!el.disabled);
        controls.forEach(el=>{el.disabled=true;});
        const label = button.textContent;
        const started = Date.now();
        let phase = {save:'保存配置',start:'启动服务',stop:'停止服务'}[action];
        const report = () => { msgEl.textContent = phase+' · '+Math.floor((Date.now()-started)/1000)+' 秒'; };
        report();
        const clock = setInterval(report,1000);
        try {
          const payload = action === 'stop' ? {} : getFormPayload();
          const res = await apiJson('/api/ai/runtime/'+(action==='save'?'config':action),
            {method:'POST',body:JSON.stringify(payload)});
          if (!res.ok) throw Error(res.error || '服务请求失败');
          if (action === 'save') {
            msgEl.textContent = '启动配置已保存';
            button.textContent = '✓ 已保存';
            setTimeout(()=>{button.textContent=label;},1500);
            return;
          }
          if (action === 'start' && !res.status?.reachable) {
            phase = '等待模型端口就绪';
            while (mask.classList.contains('open') && button.isConnected && Date.now()-started < 60000) {
              await new Promise(resolve=>setTimeout(resolve,2000));
              if (!button.isConnected || !mask.classList.contains('open')) return;
              const state = await apiJson('/api/ai/runtime/status');
              if (!state.ok) throw Error(state.error || '无法读取模型状态');
              if (state.reachable || !state.managed) break;
            }
          }
          if (button.isConnected && mask.classList.contains('open')) await renderLocalAiTab();
        } catch (err) {
          msgEl.textContent = phase+'失败 · '+err.message;
        } finally {
          clearInterval(clock);
          controls.forEach(el=>{el.disabled=false;});
        }
      };
    }
  }

  // Tab 1：仅呈现真正需要用户拍板/触发的动作（全自动运行的均退隐幕后）
  async function renderInboxTab() {
    const [pair, cache] = await Promise.all([
      apiJson('/api/mobile/lan-pair').catch(() => ({ ok: false })),
      apiJson('/api/ai/autopilot').catch(() => ({ ok: false })),
    ]);
    if (activeTab !== 'inbox') return;

    const cards = [];

    // 1) 自动草拟好的 Obsidian 知识卡（需你确认是否入库）
    if (cache && cache.autoDraft && !cache.autoDraft.committed) {
      cards.push(`
        <div class="sg31-card">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
            <strong>📝 待入库知识卡：《${esc(cache.autoDraft.title)}》</strong>
            <button type="button" class="sg31-btn" id="sg31-draft-commit">确认写入 Obsidian</button>
          </div>
          <pre style="white-space:pre-wrap;font-size:12px;margin:8px 0 0;padding:8px 10px;border-radius:8px;background:var(--surface-2,#f4f2ec);color:var(--ink);">${esc(cache.autoDraft.markdown)}</pre>
        </div>
      `);
    }

    // 2) 知识盲区立项建议（需你决定是否立项为主线）
    const blindspots = (cache && cache.blindspots && Array.isArray(cache.blindspots.blindspots)) ? cache.blindspots.blindspots : [];
    if (blindspots.length) {
      cards.push(`
        <div class="sg31-card">
          <strong>🔍 发现 ${blindspots.length} 个知识盲区（可选立项为主线）</strong>
          <div class="sg31-muted" style="margin:4px 0 8px;">${esc(cache.blindspots.summary || '')}</div>
          ${blindspots.map((b, i) => `
            <div style="margin-top:6px;padding:8px;border-radius:8px;background:var(--surface-2,#f4f2ec);display:flex;justify-content:space-between;align-items:center;gap:8px;">
              <div><b style="color:var(--ink);">${esc(b.topic)}</b><div class="sg31-muted">${esc(b.reason)}</div></div>
              <button type="button" class="sg31-btn secondary" data-spawn-blind="${i}" style="white-space:nowrap;">立项为主线</button>
            </div>
          `).join('')}
        </div>
      `);
    }

    // 3) Obsidian 语义补链建议（需你确认写入原笔记）
    const semLinks = (cache && cache.semanticLinks && Array.isArray(cache.semanticLinks.links))
      ? cache.semanticLinks.links.filter((l) => l && l.fromRelPath)
      : [];
    if (semLinks.length) {
      cards.push(`
        <div class="sg31-card">
          <strong>🕸️ Obsidian 语义双链建议</strong>
          ${semLinks.map((l, i) => `
            <div style="margin-top:6px;padding:8px;border-radius:8px;background:var(--surface-2,#f4f2ec);display:flex;justify-content:space-between;align-items:center;gap:8px;">
              <div><b style="color:var(--ink);">《${esc(l.fromTitle)}》 ↔ [[${esc(l.concept)}]]</b><div class="sg31-muted">${esc(l.reason)}</div></div>
              <button type="button" class="sg31-btn secondary" data-apply-link="${i}" style="white-space:nowrap;">写入双链</button>
            </div>
          `).join('')}
        </div>
      `);
    }

    // 4) 需主动触发的物理/代码动作：Git Diff 自动留痕 & 手机拍照入库
    const snapQr = (pair && pair.ok && pair.snapUrl)
      ? renderQrSvg(pair.snapUrl, { pixelSize: 120, fg: '#18181b', bg: '#ffffff', quiet: 4 })
      : '';
    cards.push(`
      <div class="sg31-card">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
          <strong>💻 本地代码 / 文档改动一键生成进展留痕</strong>
          <button type="button" class="sg31-btn secondary" id="sg31-diff-go">读取 Git Diff 写留痕</button>
        </div>
        <div id="sg31-diff-out" class="sg31-muted" style="margin-top:6px;">100% 本地分析当前目录改动，零代码上传。</div>
      </div>
      <div class="sg31-card">
        <strong>📷 手机拍纸质书 / 白板直传本地 AI 入库</strong>
        <div style="display:flex;gap:14px;align-items:center;margin-top:8px;flex-wrap:wrap;">
          ${snapQr ? `<div style="background:#fff;padding:6px;border-radius:10px;border:1px solid var(--hairline-strong,rgba(24,24,27,0.16));line-height:0;">${snapQr}</div>` : ''}
          <div style="flex:1;min-width:180px;" class="sg31-muted">
            手机自带相机/浏览器扫码即拍，照片仅走局域网直传本机视觉模型，自动转 Markdown 写入 Obsidian 并生成费曼题。
          </div>
        </div>
      </div>
    `);

    bodyEl.innerHTML = cards.join('');

    const commitBtn = document.getElementById('sg31-draft-commit');
    if (commitBtn) {
      commitBtn.addEventListener('click', async () => {
        commitBtn.textContent = '写入中…';
        const r = await apiJson('/api/ai/auto-draft', { method: 'POST', body: JSON.stringify({ commit: true }) });
        commitBtn.textContent = r.ok ? '已写入 Obsidian ✓' : '写入失败';
      });
    }

    bodyEl.querySelectorAll('[data-spawn-blind]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const item = blindspots[Number(btn.dataset.spawnBlind)];
        if (!item) return;
        const cr = await apiJson('/api/growth/quests', {
          method: 'POST',
          body: JSON.stringify({ kind: 'main', title: item.suggestedQuest }),
        });
        btn.textContent = cr.ok ? '已立项 ✓' : '失败';
      });
    });

    bodyEl.querySelectorAll('[data-apply-link]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const l = semLinks[Number(btn.dataset.applyLink)];
        if (!l) return;
        const r = await apiJson('/api/ai/semantic-links', { method: 'POST', body: JSON.stringify({ apply: true, ...l }) });
        btn.textContent = r.ok ? '已写入 ✓' : '失败';
      });
    });

    document.getElementById('sg31-diff-go').addEventListener('click', async () => {
      const out = document.getElementById('sg31-diff-out');
      out.textContent = '正在本地分析改动…';
      const r = await apiJson('/api/ai/diff-trace', { method: 'POST', body: '{}' });
      out.innerHTML = r.ok
        ? `<div style="color:var(--ink);"><b>进展留痕：</b>${esc(r.trace)}</div>${r.pitfall ? `<div style="margin-top:4px;">⚠️ 提示：${esc(r.pitfall)}</div>` : ''}`
        : `❌ ${esc(r.error || '未检测到改动')}`;
    });
  }

  // Tab 2：演化透明视图 + 生活事件记忆 + 演化回滚（无多余手动采样按钮）
  async function renderEvolutionTab() {
    const [st, cache] = await Promise.all([
      apiJson('/api/evolution/state').catch(() => ({ ok: false })),
      apiJson('/api/ai/autopilot').catch(() => ({ ok: false })),
    ]);
    if (activeTab !== 'evolution') return;
    if (!st || !st.ok) {
      bodyEl.innerHTML = `<div class="sg31-card">${esc((st && st.error) || '自主进化引擎暂未就绪')}</div>`;
      return;
    }

    const skillsHtml = (st.skills || []).length
      ? st.skills.map((sk) => `
          <span style="display:inline-flex;align-items:center;gap:6px;padding:4px 10px;border-radius:999px;background:var(--gold-soft,rgba(184,138,62,0.14));font-size:12px;margin:4px 6px 0 0;">
            🏆 <b>${esc(sk.name)}</b> <span class="sg31-muted">${esc(sk.winRatePct)}% (${esc(sk.pulls)}次)</span>
          </span>
        `).join('')
      : '<div class="sg31-muted" style="margin-top:4px;">策略经客观验收满 3 次且胜率 ≥65% 时自动晋升。</div>';

    const armsHtml = (st.globalArms || []).map((a) => `
      <div style="margin-top:7px;">
        <div style="display:flex;justify-content:space-between;font-size:12px;margin-bottom:2px;">
          <span><b>${esc(a.name)}</b></span>
          <span><b>${esc(a.winRatePct)}%</b> <span class="sg31-muted">(${esc(a.rewards)}/${esc(a.pulls)})</span></span>
        </div>
        <div style="height:5px;border-radius:999px;background:var(--surface-2,#f4f2ec);overflow:hidden;">
          <div style="height:100%;width:${Math.max(4, Math.min(100, a.winRatePct))}%;background:var(--ink,#18181b);border-radius:999px;"></div>
        </div>
      </div>
    `).join('');

    const lcHtml = (st.lifeContexts || []).length
      ? st.lifeContexts.map((c) => `
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;padding:6px 8px;border-radius:8px;background:var(--surface-2,#f4f2ec);margin-top:6px;">
            <div><b>${esc(c.label)}</b> <span class="sg31-muted">[${c.mode === 'gentle_override' ? '温柔保护' : (c.mode === 'sprint' ? '冲刺期' : '备忘')}] · 至 ${esc((c.expiresAt || '').slice(0, 10))}</span></div>
            <button type="button" class="sg31-btn secondary" data-del-lc="${esc(c.id)}">移除</button>
          </div>
        `).join('')
      : '<div class="sg31-muted" style="margin-top:6px;">也可直接对左侧副脑说「感冒了 / 出差4天 / 冲刺DDL」自动记录。</div>';

    // 仅当有未生效的强约束/调参提案时展示确认卡片
    const pendingTune = cache && cache.tuning && !cache.tuning.applied ? cache.tuning : null;
    const tuneCard = pendingTune ? `
      <div class="sg31-card" style="background:var(--gold-soft,rgba(184,138,62,0.08));">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
          <strong>⚙️ 待批准的规则变更：${esc(pendingTune.headline)}</strong>
          <button type="button" class="sg31-btn" id="sg31-tune-apply">批准生效</button>
        </div>
        <div class="sg31-muted" style="margin-top:4px;">${esc(pendingTune.rationale)}（心流 ${esc(pendingTune.recommendedFlowMin)} 分 · 约束 ${esc(pendingTune.constraintLevel)}）</div>
      </div>
    ` : '';

    const logsHtml = (st.logs || []).length
      ? st.logs.slice(0, 10).map((l) => `
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;padding:6px 0;border-bottom:1px dashed var(--hairline,rgba(24,24,27,0.1));font-size:12px;">
            <div><span class="sg31-muted">${esc((l.ts || '').slice(5, 16).replace('T', ' '))}</span> · ${esc(l.summary || l.kind)}</div>
            ${l.reversible ? `<button type="button" class="sg31-btn secondary" data-rb-id="${esc(l.id)}">回滚</button>` : ''}
          </div>
        `).join('')
      : '<div class="sg31-muted" style="margin-top:6px;">系统静默运行中，客观验收与自动微调记录会自动出现在这里。</div>';

    bodyEl.innerHTML = `
      ${tuneCard}
      <div class="sg31-card">
        <div style="display:flex;justify-content:space-between;align-items:center;">
          <strong>🏆 个人高胜率技能 & 策略胜率（全自动客观学习）</strong>
          <span class="sg31-muted">已验收 <b>${esc(st.historyCount || 0)}</b> 次</span>
        </div>
        <div style="margin:6px 0 8px;">${skillsHtml}</div>
        ${armsHtml}
      </div>

      <div class="sg31-card">
        <strong>🩺 生活事件记忆（告知系统特殊阶段，自动切换保护）</strong>
        <div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:8px;">
          <button type="button" class="sg31-pill" data-add-lc="感冒/身体恢复期|gentle_override|3">+ 🤒 感冒恢复</button>
          <button type="button" class="sg31-pill" data-add-lc="出差/旅途奔波|gentle_override|4">+ ✈️ 出差</button>
          <button type="button" class="sg31-pill" data-add-lc="项目/考试冲刺 DDL|sprint|5">+ 🔥 冲刺 DDL</button>
        </div>
        ${lcHtml}
      </div>

      <div class="sg31-card">
        <strong>📜 演化审计与一键回滚</strong>
        <div style="margin-top:4px;">${logsHtml}</div>
      </div>
    `;

    const tuneBtn = document.getElementById('sg31-tune-apply');
    if (tuneBtn && pendingTune) {
      tuneBtn.addEventListener('click', async () => {
        const r = await apiJson('/api/ai/tuning-apply', { method: 'POST', body: JSON.stringify(pendingTune) });
        tuneBtn.textContent = r.ok ? '已生效 ✓' : '失败';
      });
    }

    bodyEl.querySelectorAll('[data-add-lc]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const [label, mode, ttlDays] = btn.dataset.addLc.split('|');
        await apiJson('/api/evolution/life-context', { method: 'POST', body: JSON.stringify({ label, mode, ttlDays: Number(ttlDays) }) });
        renderEvolutionTab();
      });
    });

    bodyEl.querySelectorAll('[data-del-lc]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        await apiJson('/api/evolution/life-context', { method: 'POST', body: JSON.stringify({ deleteId: btn.dataset.delLc }) });
        renderEvolutionTab();
      });
    });

    bodyEl.querySelectorAll('[data-rb-id]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const r = await apiJson('/api/evolution/rollback', { method: 'POST', body: JSON.stringify({ entryId: btn.dataset.rbId }) });
        btn.textContent = r.ok ? '已回滚 ✓' : '失败';
      });
    });
  }

  // Tab 3：费曼换娱乐
  async function renderFeynmanTab({ refresh = false, skipId = '' } = {}) {
    bodyEl.innerHTML = `<div class="sg31-card"><div class="sg31-muted">${refresh ? '🧠 正在结合你当前主线进度，由本地 AI 生成新的实战题目…' : '🧠 正在拉取贴合当前进度的费曼实战题…'}</div></div>`;
    const qs = new URLSearchParams();
    if (refresh) qs.set('refresh', '1');
    if (skipId) qs.set('skipId', skipId);
    const data = await apiJson(`/api/ai/feynman/unlock-candidate${qs.toString() ? `?${qs.toString()}` : ''}`);
    if (activeTab !== 'feynman') return;
    if (!data.ok) {
      bodyEl.innerHTML = `<div class="sg31-card">${esc(data.error || '暂无可用成果卡片')}</div>`;
      return;
    }
    const ctxBadge = data.contextMainTitle
      ? `<span class="sg31-muted" style="display:inline-block;margin-left:8px;padding:2px 8px;border-radius:999px;background:var(--gold-soft,rgba(184,138,62,0.12));color:var(--ink);">结合进度：${esc(data.contextMainTitle)}</span>`
      : '';
    bodyEl.innerHTML = `
      <div class="sg31-card">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:6px;">
          <div><strong>题目来源：${esc(data.title)}</strong>${ctxBadge}</div>
          <div style="display:flex;gap:6px;">
            <button type="button" class="sg31-btn secondary" id="sg31-feynman-regen">✨ AI 重出一题</button>
            <button type="button" class="sg31-btn secondary" id="sg31-feynman-next">换一条笔记</button>
          </div>
        </div>
        <div style="font-size:14px;line-height:1.65;margin:10px 0;">${esc(data.question)}</div>
        <div class="sg31-muted">通过后立刻解锁 <b>+${esc(data.rewardMin || 10)} 分钟</b> 娱乐放行额度 + 完成今日 FSRS 复习 + 20 属性经验。</div>
        <textarea id="sg31-feynman-ans" class="sg31-textarea" placeholder="结合场景，用你自己的大白话写出解法或核心要点…"></textarea>
        <button type="button" class="sg31-btn" id="sg31-feynman-submit">提交核验并解锁 +10 分钟</button>
        <div id="sg31-feynman-res" class="sg31-muted" style="margin-top:10px;"></div>
      </div>
    `;
    document.getElementById('sg31-feynman-regen').addEventListener('click', () => renderFeynmanTab({ refresh: true }));
    document.getElementById('sg31-feynman-next').addEventListener('click', () => renderFeynmanTab({ refresh: true, skipId: data.artifactId }));
    document.getElementById('sg31-feynman-submit').addEventListener('click', async () => {
      const ans = document.getElementById('sg31-feynman-ans').value.trim();
      const resEl = document.getElementById('sg31-feynman-res');
      resEl.textContent = '正在核验理解…';
      const r = await apiJson('/api/ai/feynman/unlock', {
        method: 'POST',
        body: JSON.stringify({ artifactId: data.artifactId, question: data.question, answer: ans, rewardMin: 10 }),
      });
      if (!r.ok) { resEl.textContent = `❌ ${r.error || '核验失败'}`; return; }
      const g = r.grade || {};
      resEl.innerHTML = r.passed
        ? `✅ <b>通关（${esc(g.score)} 分）</b>：${esc(g.feedback || '')}｜已发放 <b>+${esc(r.unlockedMin || 10)} 分钟</b>（今日剩余 ${esc(r.remainingToday)} 次）`
        : `⚠️ <b>未通过（${esc(g.score)} 分）</b>：${esc(g.feedback || '')}`;
    });
  }

  // Tab 4：局域网直连配对 & 扫码更新 APK
  async function renderLanTab() {
    const [d, apkInfo] = await Promise.all([
      apiJson('/api/mobile/lan-pair'),
      apiJson('/api/mobile/apk-info').catch(() => ({ ok: false })),
    ]);
    if (activeTab !== 'lan') return;
    if (!d.ok) {
      bodyEl.innerHTML = `<div class="sg31-card">${esc(d.msg || '获取局域网配对信息失败')}</div>`;
      return;
    }
    const qrSvg = renderQrSvg(d.pairUri, { pixelSize: 164, fg: '#18181b', bg: '#ffffff', quiet: 4 });
    const mobApk = apkInfo && apkInfo.mobile && apkInfo.mobile.available ? apkInfo.mobile : null;
    const watApk = apkInfo && apkInfo.watch && apkInfo.watch.available ? apkInfo.watch : null;
    let activeApkKind = mobApk ? 'mobile' : (watApk ? 'watch' : '');

    function apkCardHtml(kind) {
      const target = kind === 'watch' ? watApk : mobApk;
      if (!target) return '<div class="sg31-muted">未检测到已编译的 APK 文件。</div>';
      const dlQr = renderQrSvg(target.downloadUrl, { pixelSize: 164, fg: '#18181b', bg: '#ffffff', quiet: 4 });
      return `
        <div style="display:flex;gap:18px;align-items:center;flex-wrap:wrap;">
          <div style="background:#fff;padding:10px;border-radius:12px;border:1px solid var(--hairline-strong,rgba(24,24,27,0.16));line-height:0;">${dlQr}</div>
          <div style="flex:1;min-width:210px;">
            <div style="font-weight:600;margin-bottom:6px;">${kind === 'watch' ? '手表端' : '手机端'}：${esc(target.filename)}（${esc(target.sizeKb)} KB）</div>
            <div class="sg31-muted" style="margin-bottom:8px;">同 Wi-Fi 下手机自带浏览器/相机扫码，免数据线直接覆盖更新安装。</div>
            <a class="sg31-btn secondary" href="${esc(target.downloadUrl)}" target="_blank" style="text-decoration:none;display:inline-block;">直接下载 APK</a>
          </div>
        </div>
      `;
    }

    bodyEl.innerHTML = `
      <div class="sg31-card">
        <div style="font-weight:700;margin-bottom:8px;">1. 扫码一键直连配对（免云 Relay）</div>
        <div style="display:flex;gap:18px;align-items:center;flex-wrap:wrap;">
          <div style="background:#fff;padding:10px;border-radius:12px;border:1px solid var(--hairline-strong,rgba(24,24,27,0.16));line-height:0;">${qrSvg}</div>
          <div style="flex:1;min-width:210px;">
            <div class="sg31-muted" style="margin-bottom:8px;">局域网地址：<b>${esc(d.lanUrl)}</b>（二维码纯本地生成）</div>
            <button type="button" class="sg31-btn" id="sg31-copy-pair">复制配对码</button>
          </div>
        </div>
      </div>
      <div class="sg31-card">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:10px;flex-wrap:wrap;">
          <strong>2. 局域网扫码更新 Android 安装包</strong>
          <div style="display:flex;gap:6px;">
            ${mobApk ? `<button type="button" class="sg31-pill ${activeApkKind === 'mobile' ? 'active' : ''}" data-apk-kind="mobile">📱 手机端</button>` : ''}
            ${watApk ? `<button type="button" class="sg31-pill ${activeApkKind === 'watch' ? 'active' : ''}" data-apk-kind="watch">⌚ 手表端</button>` : ''}
          </div>
        </div>
        <div id="sg31-apk-slot">${apkCardHtml(activeApkKind)}</div>
      </div>
      <div class="sg31-card">
        <strong>手机摘要 · 电脑本地 AI</strong>
        <p class="sg31-muted">用上方二维码重新配对，在手机「连接与系统」勾选摘要。此处保留最近一次。另行授权的归档请在「行为档案」管理。</p>
        <div id="sg-phone-report" style="white-space:pre-wrap;overflow-wrap:anywhere;margin-bottom:12px"></div>
        <button class="sg31-btn secondary" id="sg-phone-refresh">刷新</button>
        <button class="sg31-btn secondary" id="sg-phone-retry">重新分析</button>
        <button class="sg31-btn secondary" id="sg-phone-clear">清除摘要和分析</button>
      </div>
    `;

    const output = document.getElementById('sg-phone-report');
    async function showPhone(method) {
      try {
        const result = await apiJson('/api/mobile/lan-report', { method });
        if (!result.ok) throw new Error(result.error);
        if (method === 'POST') return showPhone('GET');
        const item = result.entry;
        output.textContent = item ? [new Date(item.data.at).toLocaleString(), item.status, item.error, item.report].filter(Boolean).join('\n') : '尚未收到摘要';
        if (item) {
          const details = document.createElement('details');
          details.innerHTML = '<summary>查看本次输入</summary>';
          details.append(JSON.stringify(item.data, null, 2));
          output.append(details);
        }
      } catch (error) {
        output.textContent = error.message;
      }
    }
    document.getElementById('sg-phone-refresh').onclick = () => showPhone('GET');
    document.getElementById('sg-phone-retry').onclick = () => showPhone('POST');
    document.getElementById('sg-phone-clear').onclick = () => showPhone('DELETE');
    void showPhone('GET');
    document.getElementById('sg31-copy-pair').addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(d.pairUri);
        document.getElementById('sg31-copy-pair').textContent = '已复制 ✓';
      } catch (err) {
        console.warn('[sg31] clipboard copy failed', err);
        document.getElementById('sg31-copy-pair').textContent = '复制失败';
      }
    });
    bodyEl.querySelectorAll('[data-apk-kind]').forEach((btn) => {
      btn.addEventListener('click', () => {
        activeApkKind = btn.dataset.apkKind;
        bodyEl.querySelectorAll('[data-apk-kind]').forEach((b) => b.classList.toggle('active', b.dataset.apkKind === activeApkKind));
        document.getElementById('sg31-apk-slot').innerHTML = apkCardHtml(activeApkKind);
      });
    });
  }

  // Tab 5：系统剧本切换 + 加密备份与脱敏诊断
  async function renderSystemTab() {
    const d = await apiJson('/api/system/templates').catch(() => ({ templates: [] }));
    if (activeTab !== 'system') return;
    const list = d.templates || [];
    bodyEl.innerHTML = `
      <div class="sg31-card">
        <strong>🎭 切换系统剧本</strong>
        <div style="margin-top:8px;">
          ${list.map((t) => `
            <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;padding:7px 0;border-bottom:1px dashed var(--hairline,rgba(24,24,27,0.1));">
              <div><b>${esc(t.name)}</b> <span class="sg31-muted">[${esc(t.badge || t.id)}]</span><div class="sg31-muted">${esc(t.desc)}</div></div>
              <button type="button" class="sg31-btn secondary" data-apply-tpl="${esc(t.id)}" style="white-space:nowrap;">应用</button>
            </div>
          `).join('')}
        </div>
        <div id="sg31-tpl-msg" class="sg31-muted" style="margin-top:6px;"></div>
      </div>

      <div class="sg31-card">
        <strong>🛡️ 一键加密备份 / 恢复 & 脱敏诊断包</strong>
        <input id="sg31-bak-pass" type="password" class="sg31-input" placeholder="可选：输入备份加密口令（PBKDF2 + AES-256-GCM）" />
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <button type="button" class="sg31-btn" id="sg31-bak-export">导出备份</button>
          <button type="button" class="sg31-btn secondary" id="sg31-diag-export">下载脱敏诊断包</button>
        </div>
        <input id="sg31-bak-file" type="file" accept=".json" class="sg31-input" style="margin-top:10px;" />
        <button type="button" class="sg31-btn secondary" id="sg31-bak-restore">校验并恢复备份</button>
        <div id="sg31-bak-msg" class="sg31-muted" style="margin-top:6px;"></div>
      </div>
    `;

    bodyEl.querySelectorAll('[data-apply-tpl]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const r = await apiJson('/api/growth/awaken', { method: 'POST', body: JSON.stringify({ templateId: btn.dataset.applyTpl }) });
        document.getElementById('sg31-tpl-msg').textContent = r.ok ? `✅ 已切换剧本「${btn.dataset.applyTpl}」，刷新生效。` : `❌ 切换失败`;
      });
    });

    document.getElementById('sg31-bak-export').addEventListener('click', async () => {
      const r = await apiJson('/api/system/backup/export', { method: 'POST', body: JSON.stringify({ passphrase: document.getElementById('sg31-bak-pass').value }) });
      if (r.ok) downloadJson(r.filename, r.archive);
    });

    document.getElementById('sg31-diag-export').addEventListener('click', () => {
      window.open('/api/system/diagnostics?download=1', '_blank');
    });

    document.getElementById('sg31-bak-restore').addEventListener('click', async () => {
      const msg = document.getElementById('sg31-bak-msg');
      const file = document.getElementById('sg31-bak-file').files[0];
      if (!file) { msg.textContent = '请先选择备份 JSON 文件'; return; }
      try {
        const archive = JSON.parse(await file.text());
        const r = await apiJson('/api/system/backup/restore', {
          method: 'POST',
          body: JSON.stringify({ archive, passphrase: document.getElementById('sg31-bak-pass').value }),
        });
        msg.textContent = r.ok ? `✅ 已恢复 ${r.restored.length} 个文件，刷新生效。` : `❌ ${r.error || '恢复失败'}`;
      } catch (e) {
        msg.textContent = `❌ ${e.message}`;
      }
    });
  }
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initStudyGuard40);
} else {
  initStudyGuard40();
}
