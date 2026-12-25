// Pure Aurora native dialogs: AI Hub (Local AI / Cloud AI / CLI Agents / Backup) & Feynman Unlock

async function apiJson(url, opts = {}) {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
    ...opts,
  });
  const data = await res.json();
  if (!res.ok && data && data.ok === undefined) return { ok: false, error: data.error || data.msg || `HTTP ${res.status}` };
  return data;
}

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function toast(msg, ms = 2200) {
  if (typeof window.showToast === 'function') window.showToast(msg, ms);
}

function downloadJson(filename, obj) {
  const blob = new Blob([JSON.stringify(obj, null, 2)], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function initAuroraHub() {
  const hubDlg = document.getElementById('aiHubDlg');
  const hubBody = document.getElementById('aiHubBody');
  const hubTabs = document.getElementById('aiHubTabs');
  const feynmanDlg = document.getElementById('feynmanUnlockDlg');
  const feynmanBody = document.getElementById('feynmanUnlockBody');
  if (!hubDlg || !hubBody || !hubTabs) return;

  let activeTab = 'localai';

  function setTabActive(tab) {
    activeTab = tab;
    for (const btn of hubTabs.querySelectorAll('[data-hub-tab]')) {
      const on = btn.dataset.hubTab === tab;
      btn.setAttribute('aria-pressed', String(on));
      btn.classList.toggle('active', on);
    }
  }

  async function renderLocalAiTab() {
    hubBody.innerHTML = '<div class="muted">正在检测本地 AI 运行时状态…</div>';
    let st;
    try {
      st = await apiJson('/api/ai/runtime/status');
    } catch (err) {
      hubBody.innerHTML = `<div class="muted">读取本地 AI 状态失败：${esc(err.message)}</div>`;
      return;
    }
    const rt = st || {};
    const cfg = rt.config || {};
    const running = Boolean(rt.reachable || rt.running);
    const modelLabel = rt.activeModel || rt.configuredModel || '未配置模型';
    const baseUrl = rt.baseUrl || '';
    const argsStr = Array.isArray(cfg.args) ? cfg.args.join(' ') : '';
    hubBody.innerHTML = `
      <div class="aurora-hub-card">
        <div class="aurora-hub-row">
          <div>
            <strong>${running ? '本地 AI 服务在线' : '本地 AI 服务未运行'}</strong>
            <div class="muted" style="font-size:12px;margin-top:3px;">模型：${esc(modelLabel)}${baseUrl ? ` · 端点：${esc(baseUrl)}` : ''}</div>
          </div>
          <span class="pill ${running ? 'ok' : ''}">${running ? '已就绪' : '离线'}</span>
        </div>
        <div class="aurora-hub-actions">
          <button type="button" class="primary" id="hubLocalStart">${running ? '重新检测 / 启动' : '启动本地 AI'}</button>
          <button type="button" class="ghost" id="hubLocalStop" ${running ? '' : 'disabled'}>停止本地 AI</button>
          <button type="button" class="ghost" id="hubLocalRefresh">刷新状态</button>
        </div>
      </div>
      <div class="aurora-hub-card">
        <strong style="font-size:13.5px;">本地启动命令配置（Ollama / LM Studio / llama.cpp / STRATA）</strong>
        <label for="hubLocalExe">可执行文件路径</label>
        <input id="hubLocalExe" value="${esc(cfg.executable || '')}" placeholder="例如：D:\\tools\\llama-server.exe 或 ollama" />
        <label for="hubLocalArgs">启动参数（空格分隔）</label>
        <input id="hubLocalArgs" value="${esc(argsStr)}" placeholder="例如：serve 或 -m model.gguf --port 11434" />
        <label for="hubLocalCwd">工作目录（可选）</label>
        <input id="hubLocalCwd" value="${esc(cfg.cwd || '')}" placeholder="留空使用默认目录" />
        <div class="aurora-hub-actions">
          <button type="button" class="primary" id="hubLocalSave">保存启动配置</button>
        </div>
      </div>
    `;
    document.getElementById('hubLocalRefresh').onclick = () => void renderLocalAiTab();
    document.getElementById('hubLocalStart').onclick = async () => {
      const r = await apiJson('/api/ai/runtime/start', { method: 'POST', body: '{}' });
      toast(r.ok ? '已触发启动本地 AI 服务' : (r.error || '启动失败'));
      window.refreshLocalAiBadge?.();
      await renderLocalAiTab();
    };
    document.getElementById('hubLocalStop').onclick = async () => {
      const r = await apiJson('/api/ai/runtime/stop', { method: 'POST', body: '{}' });
      toast(r.ok ? '已停止本地 AI 服务' : (r.error || '停止失败'));
      window.refreshLocalAiBadge?.();
      await renderLocalAiTab();
    };
    document.getElementById('hubLocalSave').onclick = async () => {
      const executable = document.getElementById('hubLocalExe').value.trim();
      const rawArgs = document.getElementById('hubLocalArgs').value.trim();
      const args = rawArgs ? rawArgs.split(/\s+/).filter(Boolean) : [];
      const cwd = document.getElementById('hubLocalCwd').value.trim();
      const r = await apiJson('/api/ai/runtime/config', { method: 'POST', body: JSON.stringify({ executable, args, cwd }) });
      toast(r.ok ? '本地 AI 启动配置已保存' : (r.error || '保存失败'));
      await renderLocalAiTab();
    };
  }

  async function renderCloudTab() {
    hubBody.innerHTML = '<div class="muted">正在读取云端 AI 设置…</div>';
    let st;
    try {
      st = await apiJson('/api/ai/cloud-chat');
    } catch (err) {
      hubBody.innerHTML = `<div class="muted">读取云端设置失败：${esc(err.message)}</div>`;
      return;
    }
    const mode = st.mode || 'local';
    const routeMode = st.routeMode || 'auto';
    const providers = Array.isArray(st.providers) ? st.providers : [
      { id: 'openai', label: 'OpenAI 兼容' },
      { id: 'deepseek', label: 'DeepSeek' },
      { id: 'anthropic', label: 'Anthropic Claude' },
      { id: 'gemini', label: 'Google Gemini' },
      { id: 'custom', label: '自定义端点' },
    ];
    const scopes = new Set(Array.isArray(st.scopes) ? st.scopes : ['tasks', 'notes']);
    const usage = st.usage || {};
    hubBody.innerHTML = `
      <div class="aurora-hub-card">
        <div class="aurora-hub-row">
          <div>
            <strong>云端大模型副脑</strong>
            <div class="muted" style="font-size:12px;margin-top:2px;">状态：${st.enabled ? (st.hasKey ? '已启用且已保存密钥' : '已启用但未填密钥') : '未启用'} · 今日调用 ${Number(usage.calls || 0)} 次</div>
          </div>
          <label style="display:flex;align-items:center;gap:6px;margin:0;cursor:pointer;">
            <input type="checkbox" id="hubCloudEnabled" style="width:auto;" ${st.enabled ? 'checked' : ''} /> 启用云端
          </label>
        </div>
        <div class="aurora-hub-grid2">
          <div>
            <label for="hubCloudProvider">服务商</label>
            <select id="hubCloudProvider">
              ${providers.map((p) => `<option value="${esc(p.id)}" ${p.id === st.provider ? 'selected' : ''}>${esc(p.label || p.id)}</option>`).join('')}
            </select>
          </div>
          <div>
            <label for="hubCloudMode">副脑模式</label>
            <select id="hubCloudMode">
              <option value="local" ${mode === 'local' ? 'selected' : ''}>仅本地</option>
              <option value="ask" ${mode === 'ask' ? 'selected' : ''}>手动切换</option>
              <option value="cloud" ${mode === 'cloud' ? 'selected' : ''}>优先云端</option>
            </select>
          </div>
        </div>
        <div class="aurora-hub-grid2">
          <div>
            <label for="hubCloudModel">模型名称</label>
            <input id="hubCloudModel" value="${esc(st.model || '')}" placeholder="如 deepseek-chat / gpt-4o-mini" />
          </div>
          <div>
            <label for="hubCloudRoute">模块路由策略</label>
            <select id="hubCloudRoute">
              <option value="off" ${routeMode === 'off' ? 'selected' : ''}>仅副脑对话</option>
              <option value="auto" ${routeMode === 'auto' ? 'selected' : ''}>自动协同（推荐）</option>
              <option value="always" ${routeMode === 'always' ? 'selected' : ''}>全部模块优先云端</option>
            </select>
          </div>
        </div>
        <label for="hubCloudBase">API 端点 URL（可选）</label>
        <input id="hubCloudBase" value="${esc(st.baseUrl || '')}" placeholder="https://api.deepseek.com/v1" />
        <label for="hubCloudKey">API Key（本机加密存储，留空保留已存密钥）</label>
        <input id="hubCloudKey" type="password" placeholder="${st.hasKey ? '已安全保存（输入新密钥可覆盖）' : '请输入 API Key'}" />
        <div style="display:flex;gap:14px;flex-wrap:wrap;margin-top:10px;font-size:12.5px;">
          <label style="display:flex;align-items:center;gap:5px;margin:0;"><input type="checkbox" id="hubScopeTasks" style="width:auto;" ${scopes.has('tasks') ? 'checked' : ''} /> 允许携带主线与额度状态</label>
          <label style="display:flex;align-items:center;gap:5px;margin:0;"><input type="checkbox" id="hubScopeNotes" style="width:auto;" ${scopes.has('notes') ? 'checked' : ''} /> 允许携带相关笔记摘录</label>
        </div>
        <div class="aurora-hub-actions">
          <button type="button" class="primary" id="hubCloudSave">保存设置</button>
          <button type="button" class="ghost" id="hubCloudTest">测试连通</button>
          ${st.hasKey ? '<button type="button" class="ghost" id="hubCloudClearKey">清除密钥</button>' : ''}
        </div>
      </div>
    `;
    const collectCloud = () => {
      const nextScopes = [];
      if (document.getElementById('hubScopeTasks').checked) nextScopes.push('tasks');
      if (document.getElementById('hubScopeNotes').checked) nextScopes.push('notes');
      const payload = {
        action: 'save',
        enabled: document.getElementById('hubCloudEnabled').checked,
        provider: document.getElementById('hubCloudProvider').value,
        mode: document.getElementById('hubCloudMode').value,
        routeMode: document.getElementById('hubCloudRoute').value,
        model: document.getElementById('hubCloudModel').value.trim(),
        baseUrl: document.getElementById('hubCloudBase').value.trim(),
        scopes: nextScopes,
      };
      const key = document.getElementById('hubCloudKey').value.trim();
      if (key) payload.apiKey = key;
      return payload;
    };
    document.getElementById('hubCloudSave').onclick = async () => {
      const r = await apiJson('/api/ai/cloud-chat', { method: 'POST', body: JSON.stringify(collectCloud()) });
      toast(r.ok === false ? (r.error || '保存失败') : '云端 AI 设置已保存');
      if (r && r.ok !== false) window.dispatchEvent(new CustomEvent('sg:cloud-change', { detail: r }));
      window.refreshCloudBadge?.();
      await renderCloudTab();
    };
    document.getElementById('hubCloudTest').onclick = async () => {
      toast('正在测试云端模型连通性…', 1500);
      const r = await apiJson('/api/ai/cloud-chat', { method: 'POST', body: JSON.stringify({ action: 'test' }) });
      toast(r.ok === false ? (r.error || '连通测试失败') : `云端连通成功${r.ms ? `（${r.ms}ms）` : ''}`);
    };
    const clearBtn = document.getElementById('hubCloudClearKey');
    if (clearBtn) {
      clearBtn.onclick = async () => {
        const r = await apiJson('/api/ai/cloud-chat', { method: 'POST', body: JSON.stringify({ action: 'clearKey' }) });
        toast(r.ok === false ? (r.error || '清除失败') : '已清除云端 API Key');
        window.refreshCloudBadge?.();
        await renderCloudTab();
      };
    }
  }

  async function renderCliAgentsTab(refresh = false) {
    hubBody.innerHTML = '<div class="muted">正在检测本机 CLI Agent（Codex / Claude Code / Gemini CLI 等）…</div>';
    let st;
    try {
      st = await apiJson(`/api/ai/cli-agents${refresh ? '?refresh=1' : ''}`);
    } catch (err) {
      hubBody.innerHTML = `<div class="muted">读取本机 Agent 失败：${esc(err.message)}</div>`;
      return;
    }
    const agents = Array.isArray(st.agents) ? st.agents : [];
    const routeMode = st.routeMode || 'off';
    const selectedId = st.selectedId || '';
    hubBody.innerHTML = `
      <div class="aurora-hub-card">
        <div class="aurora-hub-row">
          <div>
            <strong>本机 CLI Agent 调度</strong>
            <div class="muted" style="font-size:12px;margin-top:2px;">已检测到 ${agents.filter((a) => a.installed).length} 个本机 CLI Agent · 路由模式：${esc(routeMode)}</div>
          </div>
          <button type="button" class="ghost" id="hubAgentScan">↻ 重新扫描</button>
        </div>
        <div class="aurora-hub-grid2" style="margin-top:8px;">
          <div>
            <label for="hubAgentSelect">默认 Agent</label>
            <select id="hubAgentSelect">
              <option value="">不指定</option>
              ${agents.map((a) => `<option value="${esc(a.id)}" ${a.id === selectedId ? 'selected' : ''}>${esc(a.name)} ${a.installed ? '(已安装)' : '(未检测到)'}</option>`).join('')}
            </select>
          </div>
          <div>
            <label for="hubAgentRoute">接入模式</label>
            <select id="hubAgentRoute">
              <option value="off" ${routeMode === 'off' ? 'selected' : ''}>关闭</option>
              <option value="ask" ${routeMode === 'ask' ? 'selected' : ''}>仅副脑手动切换</option>
              <option value="auto" ${routeMode === 'auto' ? 'selected' : ''}>自动协作（推荐）</option>
              <option value="always" ${routeMode === 'always' ? 'selected' : ''}>优先使用本机 Agent</option>
            </select>
          </div>
        </div>
        <div class="aurora-hub-actions">
          <button type="button" class="primary" id="hubAgentSave">保存 Agent 设置</button>
          <button type="button" class="ghost" id="hubAgentTest">测试当前 Agent</button>
        </div>
      </div>
      <div style="display:grid;gap:8px;margin-top:10px;">
        ${agents.map((a) => `
          <div class="aurora-hub-card" style="padding:10px 12px;">
            <div class="aurora-hub-row">
              <strong>${esc(a.name)}</strong>
              <span class="pill ${a.installed ? 'ok' : ''}">${a.installed ? (a.version || '已就绪') : '未安装'}</span>
            </div>
            <div class="muted" style="font-size:11.5px;margin-top:4px;">${esc(a.command || a.path || '未在 PATH 中发现可执行文件')}</div>
          </div>
        `).join('') || '<div class="muted">未发现已注册的本机 CLI Agent。</div>'}
      </div>
    `;
    document.getElementById('hubAgentScan').onclick = () => void renderCliAgentsTab(true);
    document.getElementById('hubAgentSave').onclick = async () => {
      const r = await apiJson('/api/ai/cli-agents', {
        method: 'POST',
        body: JSON.stringify({
          action: 'save',
          enabled: document.getElementById('hubAgentRoute').value !== 'off',
          selectedId: document.getElementById('hubAgentSelect').value,
          routeMode: document.getElementById('hubAgentRoute').value,
        }),
      });
      toast(r.ok === false ? (r.error || '保存失败') : '本机 Agent 配置已保存');
      if (r && r.ok !== false) window.dispatchEvent(new CustomEvent('sg:cli-agents-change', { detail: r }));
      window.refreshCloudBadge?.();
      await renderCliAgentsTab(false);
    };
    document.getElementById('hubAgentTest').onclick = async () => {
      const id = document.getElementById('hubAgentSelect').value;
      toast('正在测试本机 Agent…', 1500);
      const r = await apiJson('/api/ai/cli-agents', { method: 'POST', body: JSON.stringify({ action: 'test', id }) });
      toast(r.ok === false ? (r.error || '测试失败') : `本机 Agent 响应正常${r.ms ? `（${r.ms}ms）` : ''}`);
    };
  }

  async function renderBackupTab() {
    hubBody.innerHTML = `
      <div class="aurora-hub-card">
        <strong>加密备份导出（PBKDF2 + AES-256-GCM）</strong>
        <div class="muted" style="font-size:12px;margin-top:3px;">备份白名单内的档案、主线、成果、账本与配置。设置口令将启用端到端加密。</div>
        <label for="hubBkPass">备份加密口令（留空则导出明文脱敏 JSON）</label>
        <input id="hubBkPass" type="password" placeholder="推荐设置 8 位以上口令" />
        <div class="aurora-hub-actions">
          <button type="button" class="primary" id="hubBkExport">导出备份文件</button>
          <button type="button" class="ghost" id="hubDiagBtn">下载脱敏诊断包</button>
        </div>
      </div>
      <div class="aurora-hub-card">
        <strong>从备份安全恢复</strong>
        <div class="muted" style="font-size:12px;margin-top:3px;">恢复前会自动在本地留存 pre-restore 快照，并立即重载运行态。</div>
        <label for="hubBkFile">选择备份文件（.json / .enc.json）</label>
        <input id="hubBkFile" type="file" accept=".json,application/json" />
        <label for="hubBkRestorePass">解密口令（若备份已加密）</label>
        <input id="hubBkRestorePass" type="password" placeholder="明文备份可留空" />
        <div class="aurora-hub-actions">
          <button type="button" class="primary" id="hubBkRestore">执行安全恢复</button>
        </div>
      </div>
    `;
    document.getElementById('hubDiagBtn').onclick = () => {
      window.location.href = '/api/system/diagnostics?download=1';
    };
    document.getElementById('hubBkExport').onclick = async () => {
      const passphrase = document.getElementById('hubBkPass').value.trim();
      const r = await apiJson('/api/system/backup/export', { method: 'POST', body: JSON.stringify({ passphrase, includeSecrets: false }) });
      if (!r.ok) return toast(r.error || '备份导出失败');
      downloadJson(r.filename || 'studyguard-backup.json', r.archive);
      toast(`备份已导出（${r.archive?.fileCount || 0} 个文件）`);
    };
    document.getElementById('hubBkRestore').onclick = async () => {
      const file = document.getElementById('hubBkFile').files?.[0];
      if (!file) return toast('请先选择一个备份 JSON 文件');
      let archive;
      try {
        archive = JSON.parse(await file.text());
      } catch {
        return toast('备份文件不是有效的 JSON');
      }
      const passphrase = document.getElementById('hubBkRestorePass').value.trim();
      const r = await apiJson('/api/system/backup/restore', { method: 'POST', body: JSON.stringify({ archive, passphrase }) });
      if (!r.ok) return toast(r.error || '恢复失败');
      toast(`已安全恢复 ${r.restored?.length || 0} 个文件并重载状态`);
      hubDlg.close();
      window.refreshDashboardNow?.();
    };
  }

  async function switchTab(tab) {
    setTabActive(tab);
    if (tab === 'localai') return renderLocalAiTab();
    if (tab === 'cloud') return renderCloudTab();
    if (tab === 'cliagents') return renderCliAgentsTab(false);
    if (tab === 'backup') return renderBackupTab();
  }

  function openHub(tab = 'localai') {
    if (!hubDlg.open) hubDlg.showModal();
    void switchTab(tab);
  }

  hubTabs.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-hub-tab]');
    if (!btn) return;
    void switchTab(btn.dataset.hubTab);
  });

  // Feynman Unlock Dialog
  let currentCandidate = null;
  async function loadFeynmanCandidate({ refresh = false, skipId = '' } = {}) {
    if (!feynmanBody) return;
    feynmanBody.innerHTML = '<div class="muted">正在从你的学习成果与 Obsidian 笔记抽取费曼实战题…</div>';
    const qs = new URLSearchParams();
    if (refresh) qs.set('refresh', '1');
    if (skipId) qs.set('skipId', skipId);
    let r;
    try {
      r = await apiJson(`/api/ai/feynman/unlock-candidate${qs.toString() ? '?' + qs.toString() : ''}`);
    } catch (err) {
      feynmanBody.innerHTML = `<div class="muted">加载题目失败：${esc(err.message)}</div>`;
      return;
    }
    if (!r.ok) {
      currentCandidate = null;
      feynmanBody.innerHTML = `<div class="muted">${esc(r.error || '暂无可用考题，先完成一条主线或沉淀一条笔记。')}</div>`;
      return;
    }
    currentCandidate = r;
    feynmanBody.innerHTML = `
      <div class="aurora-hub-card">
        <div class="aurora-hub-row">
          <strong>${esc(r.title)}</strong>
          <span class="pill ok">通过 +${Number(r.rewardMin || 10)} 分钟</span>
        </div>
        ${r.contextMainTitle ? `<div class="muted" style="font-size:11.5px;margin-top:4px;">结合主线：${esc(r.contextMainTitle)}</div>` : ''}
        <p style="margin:10px 0 0;font-size:13.5px;line-height:1.65;">${esc(r.question)}</p>
      </div>
      <label for="feynmanUnlockAns">用你自己的大白话回答（支持本地 AI 与纯离线双核验，每日上限 ${Number(r.dailyLimit || 4)} 次）</label>
      <textarea id="feynmanUnlockAns" rows="4" placeholder="合上笔记，讲清它的核心机制、关键条件或应用场景…"></textarea>
      <div id="feynmanUnlockResult" class="muted" style="font-size:12.5px;margin-top:8px;"></div>
      <div class="dlg-actions">
        <button type="button" class="ghost" id="feynmanUnlockSkip">换一题</button>
        <button type="button" class="primary" id="feynmanUnlockSubmit">提交核验并解锁</button>
      </div>
    `;
    document.getElementById('feynmanUnlockSkip').onclick = () => void loadFeynmanCandidate({ refresh: true, skipId: currentCandidate?.artifactId || '' });
    document.getElementById('feynmanUnlockSubmit').onclick = async () => {
      const answer = document.getElementById('feynmanUnlockAns').value.trim();
      const resBox = document.getElementById('feynmanUnlockResult');
      if (answer.length < 8) {
        resBox.textContent = '请至少写出 8 个字的实质解释。';
        return;
      }
      const btn = document.getElementById('feynmanUnlockSubmit');
      btn.disabled = true;
      resBox.textContent = '正在核验回答…';
      try {
        const resp = await apiJson('/api/ai/feynman/unlock', {
          method: 'POST',
          body: JSON.stringify({
            artifactId: currentCandidate.artifactId,
            question: currentCandidate.question,
            answer,
          }),
        });
        if (!resp.ok) {
          resBox.textContent = resp.error || '核验失败';
          btn.disabled = false;
          return;
        }
        const g = resp.grade || {};
        if (resp.passed) {
          resBox.textContent = `✓ 通过（${g.score ?? '--'} 分）：${g.feedback || '解释清晰'} · 已解锁 +${resp.unlockedMin || 10} 分钟（今日剩余 ${resp.remainingToday} 次）`;
          toast(`费曼通关！已解锁 +${resp.unlockedMin || 10} 分钟自由额度`);
          window.refreshDashboardNow?.();
        } else {
          resBox.textContent = `尚未通过（${g.score ?? '--'} 分）：${g.feedback || '请补充更具体的核心要点后再试'}`;
          btn.disabled = false;
        }
      } catch (err) {
        resBox.textContent = `提交失败：${err.message}`;
        btn.disabled = false;
      }
    };
  }

  function openFeynmanUnlock() {
    if (!feynmanDlg) return;
    if (!feynmanDlg.open) feynmanDlg.showModal();
    void loadFeynmanCandidate({ refresh: false });
  }

  window.openLocalAiHub = () => openHub('localai');
  window.openCloudHub = () => openHub('cloud');
  window.openCliAgentsHub = () => openHub('cliagents');
  window.openCliAgentHub = window.openCliAgentsHub;
  window.openBackupModal = () => openHub('backup');
  window.openFeynmanUnlock = openFeynmanUnlock;
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initAuroraHub, { once: true });
} else {
  initAuroraHub();
}
