// Aurora 成长战报卡、神经重置舱（斯坦福生理叹息）与系统战略周报弹窗

function initAuroraWellness() {
  const core = window.__sgCore;
  if (!core) return;
  const { api, esc, playSystemChime, refresh, getState } = core;

  // 1) Redesigned Aurora Growth Share Card PNG (Dark / Light themes)
  let shareTheme = 'dark';
  function rrect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, r);
  }
  function wrapLines(ctx, text, maxW, maxLines) {
    const lines = [];
    let cur = '';
    for (const ch of String(text || '')) {
      if (ch === '\n') { lines.push(cur); cur = ''; if (lines.length >= maxLines) break; continue; }
      const next = cur + ch;
      if (ctx.measureText(next).width > maxW && cur) {
        lines.push(cur);
        cur = ch;
        if (lines.length >= maxLines) break;
      } else {
        cur = next;
      }
    }
    if (cur && lines.length < maxLines) lines.push(cur);
    if (lines.length === maxLines && text.length > lines.join('').length) {
      lines[maxLines - 1] = lines[maxLines - 1].slice(0, -1) + '…';
    }
    return lines;
  }

  function drawGrowthCard() {
    const canvas = document.getElementById('cardCanvas');
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    const W = canvas.width, H = canvas.height;
    const dark = shareTheme === 'dark';
    const state = getState() || {};
    const p = state.profile || {};
    const ins = state.insights || {};
    const titleName = (state.hostTitle && state.hostTitle.name) || '初醒宿主';
    const quote = document.getElementById('cardQuote')?.value.trim() || '今天推进了一件重要的事。';
    const totalArt = (state.recentArtifacts || []).length || ins.activeDays7 || 0;
    const todayStr = new Date().toLocaleDateString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit' });

    // Background celestial gradient
    const bg = ctx.createLinearGradient(0, 0, W, H);
    if (dark) {
      bg.addColorStop(0, '#090e1f');
      bg.addColorStop(0.52, '#111938');
      bg.addColorStop(1, '#0b1024');
    } else {
      bg.addColorStop(0, '#eaf0ff');
      bg.addColorStop(0.5, '#f6f8ff');
      bg.addColorStop(1, '#e6eeff');
    }
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, W, H);

    // Aurora nebula glow orbs
    const blobs = dark ? [
      [W * 0.82, H * 0.14, 280, 'rgba(102,132,255,0.28)', 'rgba(102,132,255,0)'],
      [W * 0.16, H * 0.34, 240, 'rgba(164,96,238,0.22)', 'rgba(164,96,238,0)'],
      [W * 0.78, H * 0.84, 260, 'rgba(56,189,248,0.16)', 'rgba(56,189,248,0)'],
    ] : [
      [W * 0.82, H * 0.14, 290, 'rgba(255,204,230,0.58)', 'rgba(255,204,230,0)'],
      [W * 0.18, H * 0.36, 260, 'rgba(182,216,255,0.58)', 'rgba(182,216,255,0)'],
      [W * 0.78, H * 0.86, 250, 'rgba(196,204,255,0.45)', 'rgba(196,204,255,0)'],
    ];
    for (const [bx, by, br, c0, c1] of blobs) {
      const g = ctx.createRadialGradient(bx, by, 10, bx, by, br);
      g.addColorStop(0, c0);
      g.addColorStop(1, c1);
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, W, H);
    }

    // Subtle star dust (dark mode)
    if (dark) {
      const stars = [[94, 88, 2.2], [588, 92, 2.6], [640, 210, 1.8], [136, 290, 1.5], [612, 460, 1.8], [86, 640, 2], [628, 790, 2.2]];
      ctx.fillStyle = 'rgba(220,234,255,0.65)';
      for (const [sx, sy, sr] of stars) {
        ctx.beginPath(); ctx.arc(sx, sy, sr, 0, Math.PI * 2); ctx.fill();
      }
    }

    // Outer glass frame
    const ink = dark ? '#eff4ff' : '#171f36';
    const ink2 = dark ? '#b8c6e8' : '#425072';
    const muted = dark ? '#8293bc' : '#647496';
    const accent = dark ? '#8faeff' : '#425fd8';
    const gold = dark ? '#ffd46b' : '#d69722';
    const panelBg = dark ? 'rgba(24, 35, 68, 0.66)' : 'rgba(255, 255, 255, 0.78)';
    const panelStroke = dark ? 'rgba(168, 194, 255, 0.22)' : 'rgba(116, 140, 216, 0.28)';

    rrect(ctx, 24, 24, W - 48, H - 48, 30);
    ctx.strokeStyle = panelStroke;
    ctx.lineWidth = 1.5;
    ctx.stroke();

    // Header brand + date pill
    ctx.save();
    ctx.translate(58, 74);
    ctx.strokeStyle = accent;
    ctx.lineWidth = 2.6;
    ctx.beginPath(); ctx.ellipse(16, 12, 16, 6, -0.34, 0, Math.PI * 2); ctx.stroke();
    ctx.fillStyle = gold;
    ctx.beginPath(); ctx.arc(27, 4, 3.6, 0, Math.PI * 2); ctx.fill();
    ctx.restore();
    ctx.fillStyle = ink;
    ctx.font = '700 22px "Segoe UI", "Microsoft YaHei", sans-serif';
    ctx.fillText('StudyGuard', 102, 92);

    rrect(ctx, W - 196, 66, 140, 34, 17);
    ctx.fillStyle = panelBg;
    ctx.fill();
    ctx.strokeStyle = panelStroke;
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.fillStyle = ink2;
    ctx.font = '600 14px Consolas, monospace';
    ctx.textAlign = 'center';
    ctx.fillText(todayStr, W - 126, 88);
    ctx.textAlign = 'left';

    // Hero Identity + Level Crest
    const crestGrad = ctx.createLinearGradient(56, 134, 134, 212);
    crestGrad.addColorStop(0, dark ? '#5a78ff' : '#3550be');
    crestGrad.addColorStop(1, dark ? '#8a62ff' : '#6750e8');
    rrect(ctx, 56, 134, 78, 78, 22);
    ctx.fillStyle = crestGrad;
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'center';
    ctx.font = '700 13px "Segoe UI", sans-serif';
    ctx.fillText('LEVEL', 95, 162);
    ctx.font = '800 30px Consolas, "Segoe UI", sans-serif';
    ctx.fillText(String(state.hostLevel || 1), 95, 196);
    ctx.textAlign = 'left';

    ctx.fillStyle = ink;
    ctx.font = '700 32px "Microsoft YaHei", sans-serif';
    ctx.fillText(p.hostName || '宿主', 154, 172);
    ctx.fillStyle = gold;
    ctx.font = '600 17px "Microsoft YaHei", sans-serif';
    ctx.fillText(`✦ ${titleName}`, 154, 204);

    // 3 Stat Tiles
    const stats = [
      { label: '连续推进', val: `${ins.streak || 0} 天`, color: accent },
      { label: '近 7 日活跃', val: `${ins.activeDays7 || 0} / 7 天`, color: dark ? '#4ade80' : '#1f7a4c' },
      { label: '累计经验', val: `${p.totalExp || 0} EXP`, color: gold },
    ];
    const tileW = (W - 112 - 28) / 3;
    stats.forEach((st, i) => {
      const tx = 56 + i * (tileW + 14);
      rrect(ctx, tx, 238, tileW, 84, 18);
      ctx.fillStyle = panelBg;
      ctx.fill();
      ctx.strokeStyle = panelStroke;
      ctx.lineWidth = 1.2;
      ctx.stroke();
      ctx.fillStyle = muted;
      ctx.font = '500 13px "Microsoft YaHei", sans-serif';
      ctx.fillText(st.label, tx + 18, 266);
      ctx.fillStyle = st.color;
      ctx.font = '700 22px Consolas, "Microsoft YaHei", sans-serif';
      ctx.fillText(st.val, tx + 18, 302);
    });

    // Glass Quote Card
    rrect(ctx, 56, 344, W - 112, 152, 22);
    ctx.fillStyle = panelBg;
    ctx.fill();
    ctx.strokeStyle = panelStroke;
    ctx.lineWidth = 1.2;
    ctx.stroke();
    // Accent bar on left of quote card
    rrect(ctx, 74, 366, 4, 108, 2);
    ctx.fillStyle = accent;
    ctx.fill();

    ctx.fillStyle = accent;
    ctx.font = '600 13px "Microsoft YaHei", sans-serif';
    ctx.fillText('TODAY MILESTONE · 今日进展', 94, 384);
    ctx.fillStyle = ink;
    ctx.font = '600 22px "Microsoft YaHei", sans-serif';
    const lines = wrapLines(ctx, quote, W - 186, 3);
    lines.forEach((line, idx) => {
      ctx.fillText(line, 94, 422 + idx * 32);
    });

    // Attribute Progress Panel
    rrect(ctx, 56, 518, W - 112, 310, 22);
    ctx.fillStyle = panelBg;
    ctx.fill();
    ctx.strokeStyle = panelStroke;
    ctx.lineWidth = 1.2;
    ctx.stroke();
    ctx.fillStyle = ink;
    ctx.font = '700 17px "Microsoft YaHei", sans-serif';
    ctx.fillText('成长属性星轨', 82, 554);
    ctx.fillStyle = muted;
    ctx.font = '500 13px "Microsoft YaHei", sans-serif';
    ctx.textAlign = 'right';
    ctx.fillText(`留痕 ${totalArt} 项`, W - 82, 554);
    ctx.textAlign = 'left';

    const attrs = (p.attributes || []).slice(0, 4);
    attrs.forEach((a, idx) => {
      const y = 582 + idx * 58;
      const pct = Math.max(0, Math.min(100, Number(a.pct) || 0));
      ctx.fillStyle = ink;
      ctx.font = '600 16px "Microsoft YaHei", sans-serif';
      ctx.fillText(a.name, 82, y + 14);
      ctx.fillStyle = accent;
      ctx.font = '600 13px Consolas, monospace';
      ctx.fillText(`Lv.${a.level || 1}`, 82 + ctx.measureText(a.name).width + 12, y + 14);
      ctx.fillStyle = ink2;
      ctx.textAlign = 'right';
      ctx.fillText(`${pct}%`, W - 82, y + 14);
      ctx.textAlign = 'left';

      const barW = W - 164;
      rrect(ctx, 82, y + 26, barW, 10, 5);
      ctx.fillStyle = dark ? 'rgba(186,204,255,0.12)' : 'rgba(67,96,216,0.12)';
      ctx.fill();
      const fillW = Math.max(10, (barW * pct) / 100);
      const barGrad = ctx.createLinearGradient(82, 0, 82 + barW, 0);
      barGrad.addColorStop(0, dark ? '#5d7bff' : '#3a56c8');
      barGrad.addColorStop(1, dark ? '#9a70ff' : '#7b61ff');
      rrect(ctx, 82, y + 26, fillW, 10, 5);
      ctx.fillStyle = barGrad;
      ctx.fill();
    });

    // Footer
    ctx.fillStyle = muted;
    ctx.font = '500 13.5px "Segoe UI", "Microsoft YaHei", sans-serif';
    ctx.fillText('正事有进展 · 娱乐有边界', 56, H - 56);
    ctx.textAlign = 'right';
    ctx.fillStyle = accent;
    ctx.font = '600 13.5px "Segoe UI", sans-serif';
    ctx.fillText('STUDYGUARD AURORA', W - 56, H - 56);
    ctx.textAlign = 'left';
  }

  window.openShareCard = () => {
    const state = getState();
    const latest = (state && state.recentArtifacts && state.recentArtifacts[0]) || null;
    shareTheme = document.body.classList.contains('dark-theme') ? 'dark' : 'light';
    document.querySelectorAll('[data-share-theme]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.shareTheme === shareTheme);
    });
    const input = document.getElementById('cardQuote');
    if (input) input.value = (latest && (latest.questTitle || latest.note)) || '今日完成核心主线推进。';
    document.getElementById('shareCardDlg')?.showModal();
    drawGrowthCard();
  };
  document.querySelectorAll('[data-share-theme]').forEach((btn) => {
    btn.onclick = () => {
      shareTheme = btn.dataset.shareTheme === 'light' ? 'light' : 'dark';
      document.querySelectorAll('[data-share-theme]').forEach((b) => b.classList.toggle('active', b === btn));
      drawGrowthCard();
    };
  });
  const cardQuote = document.getElementById('cardQuote');
  if (cardQuote) cardQuote.oninput = () => drawGrowthCard();
  const cardDownloadBtn = document.getElementById('cardDownloadBtn');
  if (cardDownloadBtn) {
    cardDownloadBtn.onclick = () => {
      drawGrowthCard();
      const a = document.createElement('a');
      a.download = `studyguard-card-${new Date().toISOString().slice(0, 10)}.png`;
      a.href = document.getElementById('cardCanvas').toDataURL('image/png');
      a.click();
    };
  }

  // 2) Stanford Physiological Sigh 60s Breathing Reset Chamber
  let breathTimer = null;
  function stopBreathingLoop() {
    if (breathTimer) { clearTimeout(breathTimer); breathTimer = null; }
    const orb = document.getElementById('breathOrb');
    const stage = document.getElementById('breathStage');
    if (stage) stage.classList.remove('phase-inhale', 'phase-topup', 'phase-exhale');
    if (orb) { orb.style.transform = 'scale(1)'; orb.textContent = '准备'; }
  }

  window.openBreathingReset = () => {
    stopBreathingLoop();
    const ph = document.getElementById('breathPhase');
    const sub = document.getElementById('breathSub');
    const sb = document.getElementById('breathStartBtn');
    if (ph) ph.textContent = '点击下方开始 6 轮生理叹息';
    if (sub) sub.textContent = '完成后自动清除注意力残留并奖励 +15 精力 EXP';
    if (sb) { sb.disabled = false; sb.textContent = '开始重置（54 秒）'; }
    document.getElementById('breathDlg')?.showModal();
  };

  const breathCloseBtn = document.getElementById('breathCloseBtn');
  if (breathCloseBtn) {
    breathCloseBtn.onclick = () => {
      stopBreathingLoop();
      document.getElementById('breathDlg')?.close();
    };
  }
  document.getElementById('breathDlg')?.addEventListener('close', stopBreathingLoop);
  const breathStartBtn = document.getElementById('breathStartBtn');
  if (breathStartBtn) {
    breathStartBtn.onclick = () => {
      stopBreathingLoop();
      const sb = breathStartBtn;
      const orb = document.getElementById('breathOrb');
      const ph = document.getElementById('breathPhase');
      const sub = document.getElementById('breathSub');
      sb.disabled = true; sb.textContent = '重置进行中…';
      let cycle = 1;
      const totalCycles = 6;
      function runCycle() {
        const stage = document.getElementById('breathStage');
        if (cycle > totalCycles) {
          if (stage) stage.classList.remove('phase-inhale', 'phase-topup', 'phase-exhale');
          orb.style.transform = 'scale(1)';
          orb.textContent = '完成';
          ph.textContent = '神经重置完成 · 专注上下文已清空';
          playSystemChime();
          api('/api/growth/reset/complete', { method: 'POST', body: JSON.stringify({ method: 'physiological_sigh', durationSec: 54 }) })
            .then((r) => {
              sub.textContent = (r && r.rewardExp > 0) ? `已入账 +${r.rewardExp} 精力 EXP，注意力残留已清除` : '注意力残留已清除（今日 EXP 已领过）';
              sb.disabled = false; sb.textContent = '再来一轮';
              refresh();
            })
            .catch((err) => {
              sub.textContent = `结算上报失败：${err.message || err}`;
              sb.disabled = false; sb.textContent = '再来一轮';
            });
          return;
        }
        sub.textContent = `第 ${cycle} / ${totalCycles} 轮`;
        ph.textContent = '鼻子深吸气…';
        if (stage) { stage.classList.remove('phase-topup', 'phase-exhale'); stage.classList.add('phase-inhale'); }
        orb.style.transition = 'transform 2s ease-out';
        orb.style.transform = 'scale(1.36)';
        orb.textContent = '吸气';
        breathTimer = setTimeout(() => {
          ph.textContent = '再补吸一小口至肺满…';
          if (stage) { stage.classList.remove('phase-inhale'); stage.classList.add('phase-topup'); }
          orb.style.transition = 'transform 0.9s ease-out';
          orb.style.transform = 'scale(1.52)';
          orb.textContent = '补吸';
          breathTimer = setTimeout(() => {
            ph.textContent = '嘴部极其缓慢地长呼气…';
            if (stage) { stage.classList.remove('phase-topup'); stage.classList.add('phase-exhale'); }
            orb.style.transition = 'transform 5.8s ease-in-out';
            orb.style.transform = 'scale(0.9)';
            orb.textContent = '长呼';
            breathTimer = setTimeout(() => {
              cycle++;
              runCycle();
            }, 6000);
          }, 1000);
        }, 2000);
      }
      runCycle();
    };
  }

  // 3) Weekly Strategic Review Dialog
  window.openWeeklyReview = async () => {
    const dlg = document.getElementById('weeklyDlg');
    const body = document.getElementById('weeklyBody');
    const adoptBtn = document.getElementById('weeklyAdoptBtn');
    if (!dlg || !body || !adoptBtn) return;
    body.innerHTML = '<div class="muted">系统正在综合近 7 日遥测推演…</div>';
    adoptBtn.style.display = 'none';
    dlg.showModal();
    let r;
    try {
      r = await api('/api/growth/weekly/review', { method: 'POST', body: '{}' });
    } catch (err) {
      body.innerHTML = `<div class="muted">诊断拉取失败：${esc(err.message || err)}</div>`;
      return;
    }
    if (!r || !r.ok) {
      body.innerHTML = '<div class="muted">诊断暂时不可用，请稍后再试。</div>';
      return;
    }
    body.innerHTML = `
      <div style="padding:10px 12px; border-radius:8px; background:var(--surface-2); border:1px solid var(--line);">
        <div style="font-size:11.5px; color:var(--ok); font-weight:600; margin-bottom:3px;">✦ 亮点突破</div>
        <div style="font-size:13px;">${esc(r.highlight)}</div>
      </div>
      <div style="padding:10px 12px; border-radius:8px; background:var(--surface-2); border:1px solid var(--line);">
        <div style="font-size:11.5px; color:#b88a3e; font-weight:600; margin-bottom:3px;">◈ 结构短板</div>
        <div style="font-size:13px;">${esc(r.bottleneck)}</div>
      </div>
      <div style="padding:10px 12px; border-radius:8px; background:var(--ink); color:#f6f5f0;">
        <div style="font-size:11.5px; color:#d9b36c; font-weight:600; margin-bottom:3px;">⚡ 下周唯一高杠杆动作</div>
        <div style="font-size:13px;">${esc(r.nextLeverage)}</div>
      </div>
    `;
    if (r.suggestedQuest && r.suggestedQuest.title) {
      adoptBtn.style.display = 'inline-flex';
      adoptBtn.disabled = false;
      adoptBtn.textContent = '采纳杠杆为主线';
      adoptBtn.onclick = async () => {
        adoptBtn.disabled = true;
        try {
          await api('/api/growth/quests', {
            method: 'POST',
            body: JSON.stringify({
              kind: 'main',
              title: r.suggestedQuest.title,
              attrId: r.suggestedQuest.attrId || 'focus',
              estMin: r.suggestedQuest.estMin || 25,
              rewardMin: 15,
              rewardExp: 40,
              lastNote: '由系统战略周报诊断立项',
            }),
          });
          playSystemChime();
          adoptBtn.textContent = '已加入今日主线';
          await refresh();
        } catch (err) {
          adoptBtn.disabled = false;
          adoptBtn.textContent = '采纳失败 · 重试';
          console.warn('[aurora-wellness] adopt weekly quest failed:', err);
        }
      };
    }
  };
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initAuroraWellness, { once: true });
} else {
  initAuroraWellness();
}
