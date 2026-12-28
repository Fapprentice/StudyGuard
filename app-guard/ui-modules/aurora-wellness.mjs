// Aurora 成长战报卡、神经重置舱（斯坦福生理叹息）与系统战略周报弹窗

function initAuroraWellness() {
  const core = window.__sgCore;
  if (!core) return;
  const { api, esc, playSystemChime, refresh, getState } = core;

  // 1) Growth Share Card PNG
  function drawGrowthCard() {
    const canvas = document.getElementById('cardCanvas');
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    const W = canvas.width, H = canvas.height;
    const state = getState() || {};
    const p = state.profile || {};
    const ins = state.insights || {};
    const titleName = (state.hostTitle && state.hostTitle.name) || '初醒宿主';
    const quote = document.getElementById('cardQuote')?.value.trim() || '正事有进展，娱乐有边界。';

    ctx.fillStyle = '#F6F5F0'; ctx.fillRect(0, 0, W, H);
    ctx.strokeStyle = '#18181B'; ctx.lineWidth = 3; ctx.strokeRect(24, 24, W - 48, H - 48);
    ctx.fillStyle = '#18181B'; ctx.fillRect(44, 44, W - 88, 128);
    ctx.strokeStyle = '#F6F5F0'; ctx.lineWidth = 4;
    ctx.beginPath(); ctx.arc(96, 108, 22, -0.7, 4.1); ctx.stroke();
    ctx.fillStyle = '#D9B36C'; ctx.beginPath(); ctx.arc(112, 92, 4.5, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#F6F5F0'; ctx.font = '600 24px "Microsoft YaHei", sans-serif';
    ctx.fillText('STUDYGUARD', 138, 100);
    ctx.fillStyle = '#D4D4D8'; ctx.font = '14px "Microsoft YaHei", sans-serif';
    ctx.fillText(`个人成长系统战报 · ${new Date().toLocaleDateString('zh-CN')}`, 138, 130);

    ctx.fillStyle = '#18181B'; ctx.font = '600 28px "Microsoft YaHei", sans-serif';
    ctx.fillText(`${p.hostName || '宿主'} · Lv.${state.hostLevel || 1} ${titleName}`, 48, 220);
    ctx.fillStyle = '#52525B'; ctx.font = '15px "Microsoft YaHei", sans-serif';
    ctx.fillText(`连续推进 ${ins.streak || 0} 天 · 近 7 日成果密度 ${ins.activeDays7 || 0} / 7 天`, 48, 250);

    ctx.fillStyle = '#FFFFFF'; ctx.fillRect(48, 276, W - 96, 120);
    ctx.strokeStyle = 'rgba(24,24,27,0.18)'; ctx.lineWidth = 1.5; ctx.strokeRect(48, 276, W - 96, 120);
    ctx.fillStyle = '#76767F'; ctx.font = '13px "Microsoft YaHei", sans-serif';
    ctx.fillText('今日真实进展', 68, 306);
    ctx.fillStyle = '#18181B'; ctx.font = '600 20px "Microsoft YaHei", sans-serif';
    const l1 = quote.slice(0, 22), l2 = quote.slice(22, 44);
    ctx.fillText(`「${l1}${l2 ? '' : '」'}`, 68, 344);
    if (l2) ctx.fillText(`${l2}」`, 84, 376);

    ctx.fillStyle = '#18181B'; ctx.font = '600 16px "Microsoft YaHei", sans-serif';
    ctx.fillText('成长属性面板', 48, 440);
    (p.attributes || []).slice(0, 4).forEach((a, idx) => {
      const y = 466 + idx * 54;
      ctx.fillStyle = '#18181B'; ctx.font = '15px "Microsoft YaHei", sans-serif';
      ctx.fillText(`${a.name} · Lv.${a.level}`, 48, y + 16);
      ctx.fillStyle = '#76767F'; ctx.font = '13px monospace';
      ctx.fillText(`${a.pct || 0}%`, W - 92, y + 16);
      ctx.fillStyle = 'rgba(24,24,27,0.1)'; ctx.fillRect(48, y + 26, W - 96, 8);
      ctx.fillStyle = '#18181B'; ctx.fillRect(48, y + 26, Math.max(8, ((W - 96) * (a.pct || 0)) / 100), 8);
    });

    ctx.strokeStyle = 'rgba(24,24,27,0.14)'; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(48, H - 108); ctx.lineTo(W - 48, H - 108); ctx.stroke();
    ctx.fillStyle = '#18181B'; ctx.font = '600 16px "Microsoft YaHei", sans-serif';
    ctx.fillText('正事有进展，娱乐有边界', 48, H - 74);
    ctx.fillStyle = '#76767F'; ctx.font = '13.5px "Microsoft YaHei", sans-serif';
    ctx.fillText('明天一起把下一节推进完？ · StudyGuard', 48, H - 48);
  }

  window.openShareCard = () => {
    const state = getState();
    const latest = (state && state.recentArtifacts && state.recentArtifacts[0]) || null;
    const input = document.getElementById('cardQuote');
    if (input) input.value = (latest && latest.note) || '今天推进了核心主线，今晚按约定放心休息。';
    document.getElementById('shareCardDlg')?.showModal();
    drawGrowthCard();
  };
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
