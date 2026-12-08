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
    <div class="sg31-modal" role="dialog" aria-modal="true">
      <div class="sg31-head">
        <strong id="sg31-title" style="font-size:15px;">StudyGuard 4.0 · 自主进化中枢</strong>
        <button type="button" class="sg31-btn secondary" id="sg31-close">关闭</button>
      </div>
      <div class="sg31-tabs" id="sg31-tabs">
        <button type="button" class="sg31-pill active" data-tab="inbox">✨ 待你确认</button>
        <button type="button" class="sg31-pill" data-tab="evolution">🌱 演化与回滚</button>
        <button type="button" class="sg31-pill" data-tab="feynman">🔓 费曼换娱乐</button>
        <button type="button" class="sg31-pill" data-tab="lan">📱 局域网直连</button>
        <button type="button" class="sg31-pill" data-tab="system">🛡️ 剧本与备份</button>
      </div>
      <div id="sg31-body"></div>
    </div>
  `;
  document.body.appendChild(mask);

  const bodyEl = document.getElementById('sg31-body');

  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && mask.classList.contains('open')) {
      mask.classList.remove('open');
    }
  });

  function openHub(tab = 'inbox') {
    mask.classList.add('open');
    switchTab(tab);
  }

  document.getElementById('sg31-btn-feynman').addEventListener('click', () => openHub('feynman'));
  document.getElementById('sg31-btn-hub').addEventListener('click', () => openHub('inbox'));
  document.getElementById('sg31-close').addEventListener('click', () => mask.classList.remove('open'));
  mask.addEventListener('click', (e) => { if (e.target === mask) mask.classList.remove('open'); });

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

  async function switchTab(tab) {
    document.querySelectorAll('#sg31-tabs [data-tab]').forEach((b) => {
      b.classList.toggle('active', b.dataset.tab === tab);
    });
    bodyEl.innerHTML = '<div class="sg31-muted">加载中…</div>';

    if (tab === 'inbox') return renderInboxTab();
    if (tab === 'evolution') return renderEvolutionTab();
    if (tab === 'feynman') return renderFeynmanTab();
    if (tab === 'lan') return renderLanTab();
    if (tab === 'system') return renderSystemTab();
  }

  // Tab 1：仅呈现真正需要用户拍板/触发的动作（全自动运行的均退隐幕后）
  async function renderInboxTab() {
    const [pair, cache] = await Promise.all([
      apiJson('/api/mobile/lan-pair').catch(() => ({ ok: false })),
      apiJson('/api/ai/autopilot').catch(() => ({ ok: false })),
    ]);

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
    `;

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
