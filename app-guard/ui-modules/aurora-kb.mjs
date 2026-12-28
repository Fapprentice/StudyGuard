// Aurora 知识库双栏阅读器、Obsidian 双向同步、星座知识星图、识图入库与 AI 费曼考官

function initAuroraKb() {
  const core = window.__sgCore;
  if (!core) return;
  const { api, esc, fmtTime, showToast, panel, refresh } = core;

  let OBSIDIAN_STATE = null;
  async function loadObsidianStatus() {
    if (document.getElementById('obsidianBar')?.dataset.pluginHidden === '1') return;
    const r = await api('/api/obsidian/status');
    if (!r || !r.ok) return;
    OBSIDIAN_STATE = r;
    const pill = document.getElementById('obsidianStatusPill');
    const meta = document.getElementById('obsidianMetaText');
    if (!pill || !meta) return;
    const dirMap = { bidirectional: '双向同步', push: '仅推送', pull: '仅吸收' };
    if (r.enabled && r.vaultPath) {
      pill.className = 'pill ok';
      pill.textContent = `Obsidian ${dirMap[r.direction] || '双向同步'} · ${r.vaultName || '已绑定'}`;
      const tsTxt = r.lastSyncAt ? new Date(r.lastSyncAt).toLocaleTimeString('zh-CN', { hour12: false }) : '待同步';
      const linked = (r.stats && r.stats.totalLinked) || 0;
      meta.textContent = `${r.vaultPath} · 已关联 ${linked} 篇 · 上次同步 ${tsTxt}${r.watching ? ' · 实时监听中' : ''}`;
    } else {
      pill.className = 'pill';
      pill.textContent = 'Obsidian 未绑定';
      meta.textContent = '点击「绑定设置」选择本机 Obsidian 仓库目录';
    }
  }
  window.loadObsidianStatus = loadObsidianStatus;

  window.syncObsidianNow = async () => {
    showToast('正在执行 Obsidian 双向同步…');
    const r = await api('/api/obsidian/sync', { method: 'POST', body: '{}' }).catch((err) => ({ ok: false, error: err.message }));
    if (r && r.ok) {
      showToast(`Obsidian 同步完成：吸收 ${r.pulled || 0} 篇 / 推送 ${r.pushed || 0} 篇（共 ${r.totalLinked || 0} 篇）`);
      await loadObsidianStatus();
      await loadKbList();
      await refresh();
    } else {
      panel('Obsidian 同步失败', [r.error || '请检查仓库连接'], { 重试: window.syncObsidianNow });
    }
  };

  window.openObsidianConfig = async () => {
    await loadObsidianStatus();
    const dlg = document.getElementById('obsidianDlg');
    const sel = document.getElementById('obsVaultSelect');
    const inp = document.getElementById('obsVaultPathInput');
    const dir = document.getElementById('obsDirectionSelect');
    if (!dlg || !sel || !inp || !dir) return;
    const vaults = (OBSIDIAN_STATE && OBSIDIAN_STATE.discoveredVaults) || [];
    sel.innerHTML = '<option value="">-- 自定义路径或从本机仓库选择 --</option>' + vaults.map((v) =>
      `<option value="${esc(v.path)}">${esc(v.name)}${v.open ? '（当前打开）' : ''} — ${esc(v.path)}</option>`
    ).join('');
    sel.onchange = () => { if (sel.value) inp.value = sel.value; };
    inp.value = (OBSIDIAN_STATE && OBSIDIAN_STATE.vaultPath) || '';
    dir.value = (OBSIDIAN_STATE && OBSIDIAN_STATE.direction) || 'bidirectional';
    dlg.showModal();
  };

  window.saveObsidianConfig = async () => {
    const vaultPath = document.getElementById('obsVaultPathInput').value.trim();
    const direction = document.getElementById('obsDirectionSelect').value;
    const r = await api('/api/obsidian/config', {
      method: 'POST',
      body: JSON.stringify({ vaultPath, enabled: !!vaultPath, direction }),
    });
    document.getElementById('obsidianDlg')?.close();
    if (r && r.ok) {
      const s = r.sync || {};
      showToast(`已绑定 Obsidian：吸收 ${s.pulled || 0} 篇 / 推送 ${s.pushed || 0} 篇`);
      await loadObsidianStatus();
      await loadKbList();
      await refresh();
    } else {
      showToast((r && r.error) || '保存失败');
    }
  };

  window.openObsidianFolder = async () => {
    const r = await api('/api/obsidian/open', { method: 'POST', body: JSON.stringify({ mode: 'folder' }) });
    if (!r?.ok) showToast(r?.error || '无法打开 Obsidian 目录');
  };

  window.openInObsidian = async (relPath) => {
    const r = await api('/api/obsidian/open', { method: 'POST', body: JSON.stringify({ relPath }) });
    if (!r?.ok) showToast(r?.error || '无法拉起 Obsidian，请确认仓库路径有效');
  };

  let kbRequest = 0;
  let requestedNote;
  window.setRequestedKbNote = (id) => { requestedNote = id; };
  const library = document.getElementById('kbList');

  function selectArtifact(id) {
    const entries = [...library.querySelectorAll('[data-note]')];
    if (!entries.some((entry) => entry.dataset.note === id)) throw new RangeError('成果不在筛选结果中');
    for (const entry of entries) entry.setAttribute('aria-current', String(entry.dataset.note === id));
    for (const article of library.querySelectorAll('[data-reader]')) article.hidden = article.dataset.reader !== id;
  }

  async function loadKbList() {
    if (!library) return;
    const request = ++kbRequest;
    void loadObsidianStatus();
    const selTxt = window.getSelection ? String(window.getSelection() || '').trim() : '';
    if (selTxt && library.contains(window.getSelection().anchorNode)) return;
    const oldReader = library.querySelector('article:not([hidden])');
    const oldScroll = oldReader?.scrollTop;
    const oldNav = library.querySelector('nav')?.scrollTop;
    const q = document.getElementById('kbQuery')?.value.trim() || '';
    const attrId = document.getElementById('kbAttr')?.value || '';
    const clrBtn = document.getElementById('kbClearBtn');
    if (clrBtn) clrBtn.style.display = (q || attrId) ? 'inline-flex' : 'none';
    const r = await api(`/api/growth/artifacts?q=${encodeURIComponent(q)}&attrId=${encodeURIComponent(attrId)}&limit=80`);
    if (request !== kbRequest) return;
    const items = (r && r.items) || [];
    const metaEl = document.getElementById('kbMeta');
    if (metaEl) {
      metaEl.textContent = (q || attrId)
        ? `筛选命中 ${items.length} 条成果`
        : `共沉淀 ${items.length} 条真实成长成果`;
    }
    const requested = requestedNote;
    requestedNote = undefined;
    const previous = requested || library.querySelector('[data-note][aria-current=true]')?.dataset.note;
    if (!items.length) {
      library.textContent = '没有找到匹配的成果记录。';
      if (q || attrId) {
        const clear = document.createElement('button');
        clear.textContent = '清空筛选';
        clear.onclick = window.clearKbQuery;
        library.append(clear);
      }
      library.classList.remove('reading');
      return;
    }
    const keep = items.some((a) => a.id === previous);
    if (!keep) library.classList.remove('reading');
    library.innerHTML = '<nav aria-label="成果索引">' + items.map((a) => `
      <button data-note="${esc(a.id)}">
        <small>${esc((a.ts || '').slice(0, 10))}</small>
        <strong>${esc(a.questTitle)}</strong>
        <span>${esc((a.note || '').slice(0, 80))}</span>
      </button>`).join('') + '</nav>' + items.map((a) => `
      <article data-reader="${esc(a.id)}" tabindex="-1" hidden>
        <button class="library-back">← 返回列表</button>
        <div style="display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap;">
          <div>
            <span class="ts">${esc((a.ts || '').slice(0, 10))} ${fmtTime(a.ts)}</span>
            <strong>${esc(a.questTitle)}</strong>
            <span class="pill" style="margin-left:4px;">${esc(a.trustLabel || a.evidenceType)}</span>
            ${a.recallCount ? `<span class="pill ok" style="margin-left:4px;">已回忆 ${a.recallCount} 次</span>` : ''}
          </div>
          <div style="display:flex; gap:5px; align-items:center;">
            <button class="ghost feynman-quiz-btn" style="padding:2px 8px; font-size:11.5px;" data-feynman-id="${esc(a.id)}" data-feynman-title="${esc(a.questTitle)}">AI 抽考</button>
            ${a.obsidianRelPath ? `<button class="ghost obs-open-btn" style="padding:2px 8px; font-size:11.5px;" data-obs-rel="${esc(a.obsidianRelPath)}">Obsidian ↗</button>` : ''}
          </div>
        </div>
        <div class="note-body">${esc(a.note || '')}</div>
      </article>
    `).join('');
    selectArtifact(keep ? previous : items[0].id);
    if (keep && !requested && oldReader) {
      library.querySelector('article:not([hidden])').scrollTop = oldScroll;
      library.querySelector('nav').scrollTop = oldNav;
    }
    if (q) {
      const needle = q.toLowerCase();
      for (const el of library.querySelectorAll('[data-note] strong,[data-note] span,.note-body')) {
        const text = el.textContent;
        const lower = text.toLowerCase();
        let start = 0;
        let at = lower.indexOf(needle);
        if (at === -1) continue;
        el.replaceChildren();
        while (at !== -1) {
          const mark = document.createElement('mark');
          mark.textContent = text.slice(at, at + q.length);
          el.append(text.slice(start, at), mark);
          start = at + q.length;
          at = lower.indexOf(needle, start);
        }
        el.append(text.slice(start));
      }
    }
    if (requested && keep) library.classList.add('reading');
    if (requested && !keep) showToast('这条成果已不在当前列表中');
  }
  window.loadKbList = loadKbList;

  window.clearKbQuery = () => {
    const inp = document.getElementById('kbQuery');
    const sel = document.getElementById('kbAttr');
    if (inp) inp.value = '';
    if (sel) sel.value = '';
    void loadKbList();
    inp?.focus();
  };

  let kbDebounceTimer = null;
  document.getElementById('kbQuery')?.addEventListener('input', () => {
    clearTimeout(kbDebounceTimer);
    kbDebounceTimer = setTimeout(loadKbList, 220);
  });
  document.getElementById('kbAttr')?.addEventListener('change', loadKbList);

  if (library) {
    library.addEventListener('click', (e) => {
      const note = e.target.closest('[data-note]');
      if (note) {
        selectArtifact(note.dataset.note);
        library.classList.add('reading');
        const reader = library.querySelector('article:not([hidden])');
        const nav = library.querySelector('nav');
        const last = nav.querySelector('.reading-line');
        const line = last || document.createElement('i');
        line.className = 'reading-line';
        if (!last) nav.append(line);
        line.style.translate = '0 ' + note.offsetTop + 'px';
        line.style.height = note.offsetHeight + 'px';
        reader.focus({ preventScroll: true });
        if (library.querySelector('nav').offsetWidth === 0) library.scrollIntoView({ block: 'start' });
        return;
      }
      if (e.target.closest('.library-back')) {
        library.classList.remove('reading');
        library.querySelector('[aria-current=true]')?.focus();
        return;
      }
      const obsBtn = e.target && e.target.closest ? e.target.closest('.obs-open-btn') : null;
      if (obsBtn && obsBtn.dataset && obsBtn.dataset.obsRel) {
        void window.openInObsidian(obsBtn.dataset.obsRel);
        return;
      }
      const fBtn = e.target && e.target.closest ? e.target.closest('.feynman-quiz-btn') : null;
      if (fBtn && fBtn.dataset && fBtn.dataset.feynmanId) {
        void window.openFeynmanAiModal(fBtn.dataset.feynmanId, fBtn.dataset.feynmanTitle || '');
      }
    });
  }

  // Knowledge Constellation Graph interaction
  const graph = document.getElementById('kgWrap');
  if (graph) {
    function highlightEdges(e) {
      const active = e.target.closest('[data-node]')?.dataset.node;
      const svg = graph.querySelector('.kg-svg');
      if (svg) svg.classList.toggle('has-focus', Boolean(active));
      const linked = new Set(active ? [active] : []);
      for (const edge of graph.querySelectorAll('.sg-kg-edge')) {
        const hit = Boolean(active && (edge.dataset.source === active || edge.dataset.target === active));
        edge.classList.toggle('related', hit);
        if (hit) {
          linked.add(edge.dataset.source);
          linked.add(edge.dataset.target);
        }
      }
      for (const node of graph.querySelectorAll('.sg-kg-node')) {
        node.classList.toggle('active-node', Boolean(active && node.dataset.node === active));
        node.classList.toggle('related-node', Boolean(active && linked.has(node.dataset.node)));
      }
    }
    graph.onpointerover = graph.onfocusin = highlightEdges;
    graph.onpointerleave = () => highlightEdges({ target: graph });
    graph.onfocusout = graph.onpointerleave;
    graph.onkeydown = (e) => {
      if (e.target.dataset.node && ['Enter', ' '].includes(e.key)) {
        e.preventDefault();
        window.filterKbByConcept(e.target.dataset.a0);
      }
    };
  }
  window.filterKbByConcept = (concept) => {
    const inp = document.getElementById('kbQuery');
    if (inp) {
      inp.value = concept || '';
      const mapEl = document.querySelector('.knowledge-map');
      if (mapEl) mapEl.open = false;
      inp.focus();
      void loadKbList();
    }
  };

  // Vision-Note Multimodal Ingestion Modal
  let visionImageDataUrl = '';
  function setVisionPreview(dataUrl) {
    visionImageDataUrl = dataUrl || '';
    const img = document.getElementById('visionPreviewImg');
    const hint = document.getElementById('visionDropHint');
    if (!img || !hint) return;
    if (visionImageDataUrl) {
      img.src = visionImageDataUrl;
      img.style.display = 'block';
      hint.textContent = '图片已就绪（可重新粘贴或点击更换）';
    } else {
      img.style.display = 'none';
      hint.textContent = '点击选择图片 / 拖拽至此 / 直接 Ctrl+V 粘贴截图';
    }
  }
  function readImageFileToVision(file) {
    if (!file || !file.type || !file.type.startsWith('image/')) return;
    const fr = new FileReader();
    fr.onload = () => setVisionPreview(String(fr.result || ''));
    fr.readAsDataURL(file);
  }
  const visionFileInput = document.getElementById('visionFileInput');
  if (visionFileInput) {
    visionFileInput.onchange = (e) => {
      if (e.target && e.target.files && e.target.files[0]) readImageFileToVision(e.target.files[0]);
    };
  }
  const vDrop = document.getElementById('visionDropZone');
  if (vDrop) {
    vDrop.ondragover = (e) => { e.preventDefault(); };
    vDrop.ondrop = (e) => {
      e.preventDefault();
      if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0]) readImageFileToVision(e.dataTransfer.files[0]);
    };
  }
  window.addEventListener('paste', (e) => {
    const dlg = document.getElementById('visionNoteDlg');
    if (!dlg || !dlg.open) return;
    const items = (e.clipboardData && e.clipboardData.items) || [];
    for (const it of items) {
      if (it.type && it.type.startsWith('image/')) {
        readImageFileToVision(it.getAsFile());
        break;
      }
    }
  });
  window.openVisionNoteModal = () => {
    setVisionPreview('');
    const hintInp = document.getElementById('visionHintInput');
    if (hintInp) hintInp.value = '';
    const st = document.getElementById('visionStatusBox');
    if (st) {
      st.style.display = 'none';
      st.textContent = '';
    }
    document.getElementById('visionNoteDlg')?.showModal();
  };
  window.submitVisionNote = async () => {
    if (!visionImageDataUrl) { showToast('请先粘贴截图或选择一张照片'); return; }
    const btn = document.getElementById('visionSubmitBtn');
    const st = document.getElementById('visionStatusBox');
    btn.disabled = true;
    st.style.display = 'block';
    st.textContent = '本地 STRATA 多模态模型正在识图并整理 Markdown…';
    const r = await api('/api/ai/vision-note', {
      method: 'POST',
      body: JSON.stringify({
        imageDataUrl: visionImageDataUrl,
        hint: document.getElementById('visionHintInput').value.trim(),
        folder: document.getElementById('visionFolderInput').value.trim() || '视觉摘录',
      }),
    });
    btn.disabled = false;
    if (r && r.ok && r.note) {
      st.textContent = `✓ 已提炼「${r.note.title}」并写入 Obsidian（${(r.written && r.written.relPath) || '知识库'}）\n摘要：${r.note.summary}\n自动生成考题：${r.note.quizQuestion}`;
      showToast(`📷 识图沉淀成功：「${r.note.title}」(+30 EXP · +10 分)`);
      await loadKbList();
      await refresh();
    } else {
      st.textContent = `识图失败：${(r && r.error) || '请确认本地 STRATA 服务已启动'}`;
    }
  };

  // AI Feynman Examiner Modal
  let activeFeynmanId = '';
  let activeFeynmanQuestion = '';
  async function loadFeynmanQuiz(force = false) {
    const qBox = document.getElementById('feynmanAiQuestion');
    const gBox = document.getElementById('feynmanAiGradeBox');
    if (!qBox || !gBox) return;
    gBox.style.display = 'none';
    qBox.textContent = '正在用本地 STRATA 生成主动回忆考题…';
    const r = await api('/api/ai/feynman/quiz', {
      method: 'POST',
      body: JSON.stringify({ artifactId: activeFeynmanId, force }),
    });
    if (r && r.ok) {
      activeFeynmanQuestion = r.question || '';
      qBox.innerHTML = `<div><strong>考题：</strong>${esc(r.question)}</div>${r.cached ? '<div class="muted" style="font-size:11px; margin-top:4px;">已复用缓存考题（点「换一题」可重新出题）</div>' : ''}`;
    } else {
      qBox.textContent = (r && r.error) || '出题失败，请确认本地 STRATA 已启动';
    }
  }
  window.openFeynmanAiModal = async (artifactId, title) => {
    activeFeynmanId = artifactId;
    activeFeynmanQuestion = '';
    const titleEl = document.getElementById('feynmanAiTitle');
    if (titleEl) titleEl.textContent = `🧠 AI 费曼考官 · ${title || '知识抽考'}`;
    const ansEl = document.getElementById('feynmanAiAnswer');
    if (ansEl) ansEl.value = '';
    document.getElementById('feynmanAiDlg')?.showModal();
    await loadFeynmanQuiz(false);
  };
  window.regenFeynmanQuiz = () => loadFeynmanQuiz(true);
  window.submitFeynmanGrade = async () => {
    const ans = document.getElementById('feynmanAiAnswer').value.trim();
    if (ans.length < 4) { showToast('请至少写一句自己的理解'); return; }
    const btn = document.getElementById('feynmanGradeBtn');
    const gBox = document.getElementById('feynmanAiGradeBox');
    btn.disabled = true;
    gBox.style.display = 'block';
    gBox.textContent = '本地 STRATA 正在对照原笔记语义批改…';
    const r = await api('/api/ai/feynman/grade', {
      method: 'POST',
      body: JSON.stringify({ artifactId: activeFeynmanId, question: activeFeynmanQuestion, answer: ans }),
    });
    btn.disabled = false;
    if (r && r.ok && r.grade) {
      const g = r.grade;
      const cov = (g.covered && g.covered.length) ? `<div>✓ 命中要点：${esc(g.covered.join('、'))}</div>` : '';
      const mis = (g.missing && g.missing.length) ? `<div style="color:var(--warn);">⚠ 遗漏要点：${esc(g.missing.join('、'))}</div>` : '';
      gBox.innerHTML = `
        <div><strong>${g.passed ? '✓ 判定通过' : '✗ 需再巩固'} · 得分 ${g.score}/100</strong></div>
        <div>${esc(g.feedback)}</div>
        ${cov}${mis}
        <div class="muted" style="font-size:11.5px; margin-top:4px;">已同步更新 FSRS-4.5 遗忘曲线稳定度</div>
      `;
      await loadKbList();
      await refresh();
    } else {
      gBox.textContent = (r && r.error) || '批改失败';
    }
  };
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initAuroraKb, { once: true });
} else {
  initAuroraKb();
}
