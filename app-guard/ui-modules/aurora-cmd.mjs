// Aurora 快捷命令面板（Ctrl+K）：模糊检索与最近使用记录

function initAuroraCmd() {
  const core = window.__sgCore;
  if (!core) return;
  const { esc, getState, toggleFocusNoise, openProfileDlg } = core;

  let cmdItems = [];
  let cmdIdx = 0;

  function buildCommands() {
    const state = getState();
    const mainTop = state && state.quests && state.quests.main && state.quests.main[0];
    return [
      ...(mainTop ? [{ label: `开始推进：${mainTop.title}`, sub: '主线倒计时并同步手表', run: () => window.startQuest(mainTop.id) }] : []),
      { label: '返回今日工作台（Aurora）', sub: '快捷键 0 · 专注核心与副脑', run: () => window.deskHome() },
      { label: '本地 AI 运行时设置', sub: 'Ollama / LM Studio / llama.cpp 启停与检测', run: () => window.openLocalAiHub?.() },
      { label: '云端 AI 与本机 Agent 设置', sub: '切换本地 / 云端 / 本机 CLI Agent', run: () => window.openCloudHub?.() },
      { label: '微内核能力插件管理', sub: '按需启停摄像头、手表、Obsidian 与 AI 引擎', run: () => window.openPluginsHub?.() },
      { label: '费曼考题换娱乐', sub: '基于成果与 Obsidian 笔记答题解锁自由时间', run: () => window.openFeynmanUnlock?.() },
      { label: '加密备份与安全恢复', sub: 'PBKDF2 + AES-256-GCM 备份与诊断包导出', run: () => window.openBackupModal?.() },
      { label: '查看键盘快捷键速查表', sub: '快捷键 ? · 视图切换与全局呼出', run: () => document.getElementById('shortcutsDlg')?.showModal() },
      { label: 'AI 拆解新目标', sub: '结合体征拆出今天最小一步', run: () => document.getElementById('aiDecomposeBtn')?.click() },
      { label: '探测今日限定奇遇', sub: '针对短板属性生成 2 小时限时奇遇', run: () => window.triggerEncounter() },
      { label: '立下新的阶段试炼', sub: '多节点 Boss 战役与编年史铭刻', run: () => window.openTrialDlg() },
      { label: '新建主线任务', sub: '添加新的长期目标', run: () => window.openQuestEditor('main') },
      { label: '新建日常支线', sub: '添加习惯或体能项', run: () => window.openQuestEditor('daily') },
      { label: '切换日间晴空 / 深墨护眼主题', sub: 'Morning Aurora · Midnight Obsidian', run: () => window.toggleTheme() },
      { label: '系统全域自检与即时备份', sub: '校验 P0 账本、AI 副脑与本地 7 日快照', run: () => window.runSelfCheck() },
      { label: '神经重置舱（斯坦福生理叹息 60 秒）', sub: '清除注意力残留 +15 EXP', run: () => window.openBreathingReset?.() },
      { label: '切换系统语音播报（Web Speech TTS）', sub: '突破与高优先级脉冲语音提示', run: () => window.toggleSystemTts() },
      { label: '切换专注底噪（书房雨声）', sub: 'Web Audio 环境音', run: () => toggleFocusNoise(false) },
      { label: '生成今日战报卡', sub: '导出高清 PNG 海报', run: () => window.openShareCard?.() },
      { label: '查看时间钱包与账本流水', sub: 'P0 事件账本', run: () => window.openLedgerModal() },
      { label: '打开应用白名单与手表体征', sub: '应用白名单 / 小米手表体征', run: () => window.openDevices?.('apps') },
      { label: '应急放行 15 分钟', sub: '登记原因临时放行', run: () => document.getElementById('emergencyBtn')?.click() },
      { label: '定制系统配置', sub: '称呼 / 人格 / 约束强度 / 补偿', run: () => openProfileDlg() },
      { label: '导出我的系统剧本', sub: '脱敏分享个人系统模板', run: () => window.exportSystemTemplate() },
    ];
  }

  function fuzzyScore(text, query) {
    if (!query) return 1;
    const t = text.toLowerCase();
    const idx = t.indexOf(query);
    if (idx >= 0) return 100 - idx;
    let qi = 0;
    let streak = 0;
    let score = 0;
    for (let i = 0; i < t.length && qi < query.length; i++) {
      if (t[i] === query[qi]) {
        qi++;
        streak++;
        score += 2 + streak;
      } else {
        streak = 0;
      }
    }
    return qi === query.length ? score : 0;
  }

  function highlightMatch(text, query) {
    const safe = esc(text);
    if (!query) return safe;
    const idx = text.toLowerCase().indexOf(query);
    if (idx < 0) return safe;
    return esc(text.slice(0, idx))
      + `<mark class="cmd-hit">${esc(text.slice(idx, idx + query.length))}</mark>`
      + esc(text.slice(idx + query.length));
  }

  function getRecentCmds() {
    try { return JSON.parse(localStorage.getItem('sg3_cmd_recent') || '[]'); } catch { return []; }
  }

  function recordRecentCmd(label) {
    try {
      const next = [label, ...getRecentCmds().filter((x) => x !== label)].slice(0, 6);
      localStorage.setItem('sg3_cmd_recent', JSON.stringify(next));
    } catch (err) { console.warn('[cmd-recent]', err); }
  }

  function executeCmdItem(item) {
    document.getElementById('cmdDlg')?.close();
    recordRecentCmd(item.label);
    item.run();
  }

  function renderCmdList(q) {
    const kw = q.trim().toLowerCase();
    const recent = getRecentCmds();
    const filtered = cmdItems
      .map((c) => {
        const s1 = fuzzyScore(c.label, kw) * 2;
        const s2 = fuzzyScore(c.sub, kw);
        const recIdx = recent.indexOf(c.label);
        const recBoost = !kw && recIdx >= 0 ? (20 - recIdx * 2) : 0;
        return { c, score: Math.max(s1, s2) + recBoost, recent: !kw && recIdx >= 0 };
      })
      .filter((x) => !kw || x.score > 0)
      .sort((a, b) => b.score - a.score);
    if (cmdIdx >= filtered.length) cmdIdx = 0;
    const box = document.getElementById('cmdList');
    if (!box) return;
    box.innerHTML = filtered.map((x, i) => {
      const lbl = x.c.label || '';
      const dotCls = /主动|记忆|延迟/.test(lbl) ? 'proactive' : (/主线|奇遇|试炼|拆解/.test(lbl) ? 'quest' : '');
      return `
        <button class="cmd-item ${i === cmdIdx ? 'sel' : ''}" data-i="${i}">
          <span><span class="cmd-dot ${dotCls}" aria-hidden="true"></span>${highlightMatch(lbl, kw)}${x.recent ? ' <span class="kbd">最近</span>' : ''}</span>
          <span class="cmd-sub">${highlightMatch(x.c.sub, kw)}</span>
        </button>
      `;
    }).join('') || '<div class="muted" style="padding:12px;">没有匹配的命令</div>';
    box.querySelectorAll('.cmd-item').forEach((btn) => {
      btn.onclick = () => executeCmdItem(filtered[Number(btn.dataset.i)].c);
    });
    box._filtered = filtered.map((x) => x.c);
  }

  window.openCmdPalette = () => {
    cmdItems = buildCommands();
    cmdIdx = 0;
    const inp = document.getElementById('cmdInput');
    const dlg = document.getElementById('cmdDlg');
    if (!inp || !dlg) return;
    inp.value = '';
    renderCmdList('');
    dlg.showModal();
    inp.focus();
  };

  const cmdInput = document.getElementById('cmdInput');
  if (cmdInput) {
    cmdInput.oninput = (e) => { cmdIdx = 0; renderCmdList(e.target.value); };
    cmdInput.onkeydown = (e) => {
      const filtered = document.getElementById('cmdList')?._filtered || [];
      if (e.key === 'ArrowDown') { e.preventDefault(); cmdIdx = (cmdIdx + 1) % Math.max(1, filtered.length); renderCmdList(e.target.value); }
      if (e.key === 'ArrowUp') { e.preventDefault(); cmdIdx = (cmdIdx - 1 + filtered.length) % Math.max(1, filtered.length); renderCmdList(e.target.value); }
      if (e.key === 'Enter' && filtered[cmdIdx]) { e.preventDefault(); executeCmdItem(filtered[cmdIdx]); }
    };
  }
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initAuroraCmd, { once: true });
} else {
  initAuroraCmd();
}
