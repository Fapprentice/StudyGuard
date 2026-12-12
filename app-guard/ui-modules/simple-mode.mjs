const STORAGE_MODE_KEY = 'sg_ui_mode_v4';
const STORAGE_STRENGTH_KEY = 'sg_strength_profile_v1';
const STORAGE_VOICE_KEY = 'sg_simple_voice_v1';

const STRENGTH_KEYWORDS = Object.freeze({
  create: ['代码', '程序', '开发', '制作', '手工', '积木', '作品', '搭建', '设计', '工程', '项目', '修', '造', 'craft', 'build'],
  logic: ['数学', '算法', '错题', '逻辑', '推理', '物理', '化学', '解题', '计算', '题', '公式', '分析', 'logic', 'math'],
  visual: ['画', '图', '色彩', '配色', '视觉', '界面', 'UI', '剪辑', '摄影', '排版', '美', 'art', 'design'],
  express: ['写', '写作', '故事', '日记', '复盘', '总结', '演讲', '表达', '英语', '背', '读后感', '文章', '笔记', 'write'],
  explore: ['看书', '阅读', '书', '查资料', '学习', '研究', '课程', '概念', '百科', '探索', '知', 'read', 'study'],
  body: ['运动', '跑步', '跳绳', '健身', '休整', '睡眠', '散步', '球', '锻炼', '体能', '休息', 'health', 'body'],
});

export const STRENGTH_CATALOG = Object.freeze([
  {
    id: 'create',
    name: '动手创造',
    tagline: '喜欢做小东西、搭积木、写程序或亲手做出作品',
    quickIdeas: ['亲手做完一个小作品', '给作品加一个新点子'],
    ladder: [
      { stage: '萌芽', goal: '安静动手 15 分钟，完成一个小作品雏形' },
      { stage: '拿手', goal: '在作品里加入 1 个完全属于自己的小创意' },
      { stage: '出众', goal: '把做法讲给别人听，或整理成步骤清单' },
      { stage: '超越', goal: '独立挑战一个比平时难一点的完整作品' },
    ],
  },
  {
    id: 'logic',
    name: '动脑解谜',
    tagline: '喜欢算数、推理、找规律、把难题一步步拆开',
    quickIdeas: ['独立解开一道难题', '把易错规律整理出来'],
    ladder: [
      { stage: '萌芽', goal: '专注 15 分钟，独立想通 1 道卡住的题' },
      { stage: '拿手', goal: '用第二种不同的方法再解一遍同一道题' },
      { stage: '出众', goal: '用自己的话写出 3 句解题小口诀' },
      { stage: '超越', goal: '自己设计一道类似的新题目去考别人' },
    ],
  },
  {
    id: 'visual',
    name: '画画设计',
    tagline: '喜欢涂鸦、配色、排版、用画面表达心里的想法',
    quickIdeas: ['画一幅今天最想画的图', '尝试一种新的配色搭配'],
    ladder: [
      { stage: '萌芽', goal: '专注 15 分钟，完整画完一张喜欢的小画' },
      { stage: '拿手', goal: '刻意练习一个细节（光影、线条或配色）' },
      { stage: '出众', goal: '围绕同一个主题连续创作第 2 张系列作品' },
      { stage: '超越', goal: '挑出最满意的画，做成一张展示封面' },
    ],
  },
  {
    id: 'express',
    name: '表达写作',
    tagline: '喜欢讲故事、写日记、聊天分享、把想法说清楚',
    quickIdeas: ['写下今天最有趣的一件事', '用 3 句话讲清一个道理'],
    ladder: [
      { stage: '萌芽', goal: '用 3 句大白话写下今天最有意思的发现' },
      { stage: '拿手', goal: '给这段文字加上 1 个生动的例子或比喻' },
      { stage: '出众', goal: '大声流畅地讲一遍，让听的人一听就懂' },
      { stage: '超越', goal: '写一篇可以帮到别人的清晰小指南' },
    ],
  },
  {
    id: 'explore',
    name: '阅读探索',
    tagline: '喜欢看书、问为什么、查资料、发现世界的新秘密',
    quickIdeas: ['安静看书 15 分钟', '弄懂一个好奇的问题'],
    ladder: [
      { stage: '萌芽', goal: '安静阅读 15 分钟，记住 1 个最棒的新知识' },
      { stage: '拿手', goal: '针对刚看的内容，提出 1 个「为什么」并查出答案' },
      { stage: '出众', goal: '把学到的知识画成一张简单的关系小图' },
      { stage: '超越', goal: '把新知识和生活联系起来，写出自己的新看法' },
    ],
  },
  {
    id: 'body',
    name: '运动活力',
    tagline: '喜欢奔跑、跳绳、打球、享受身体越来越有力量',
    quickIdeas: ['快乐运动 15 分钟', '练习一个新动作'],
    ladder: [
      { stage: '萌芽', goal: '开开心心运动 15 分钟，让身体微微出汗' },
      { stage: '拿手', goal: '比上一次多坚持 2 分钟，或多做 5 个' },
      { stage: '出众', goal: '专注打磨 1 个标准动作，做到又稳又轻松' },
      { stage: '超越', goal: '刷新一次属于自己的最好成绩记录' },
    ],
  },
]);

function readStrengthProfile() {
  try {
    const raw = localStorage.getItem(STORAGE_STRENGTH_KEY);
    if (!raw) return { primaryId: '', counts: {} };
    const parsed = JSON.parse(raw);
    return {
      primaryId: typeof parsed.primaryId === 'string' ? parsed.primaryId : '',
      counts: parsed.counts && typeof parsed.counts === 'object' ? parsed.counts : {},
    };
  } catch (err) {
    console.warn('[SimpleMode] strength profile reset:', err.message);
    return { primaryId: '', counts: {} };
  }
}

function saveStrengthProfile(profile) {
  localStorage.setItem(STORAGE_STRENGTH_KEY, JSON.stringify(profile));
}

function playGentleChime() {
  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  if (!AudioCtx) return;
  try {
    const ctx = new AudioCtx();
    const now = ctx.currentTime;
    const notes = [523.25, 659.25, 783.99];
    notes.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now + idx * 0.085);
      gain.gain.setValueAtTime(0.001, now + idx * 0.085);
      gain.gain.exponentialRampToValueAtTime(0.06, now + idx * 0.085 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.085 + 0.36);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + idx * 0.085);
      osc.stop(now + idx * 0.085 + 0.38);
    });
    setTimeout(() => {
      if (ctx.state !== 'closed') ctx.close();
    }, 900);
  } catch (err) {
    console.warn('[SimpleMode] chime skipped:', err.message);
  }
}

async function apiJson(url, opts = {}) {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json' },
    ...opts,
  });
  return res.json();
}

function speakEncouragement(text) {
  if (typeof window === 'undefined' || !window.speechSynthesis || typeof SpeechSynthesisUtterance === 'undefined') return;
  try {
    window.speechSynthesis.cancel();
    const utter = new SpeechSynthesisUtterance(String(text || ''));
    utter.lang = 'zh-CN';
    utter.rate = 1.02;
    utter.pitch = 1.06;
    window.speechSynthesis.speak(utter);
  } catch (err) {
    console.warn('[SimpleMode] speech skipped:', err.message);
  }
}

function analyzeRealStrengths(dash, strengthProfile) {
  const scores = {};
  for (const s of STRENGTH_CATALOG) {
    scores[s.id] = Number((strengthProfile && strengthProfile.counts && strengthProfile.counts[s.id]) || 0) * 2;
  }
  const texts = [];
  const arts = (dash && dash.recentArtifacts) || [];
  for (const a of arts) {
    if (a && a.title) texts.push(String(a.title));
    if (a && a.note) texts.push(String(a.note));
  }
  const doneDaily = ((dash && dash.quests && dash.quests.daily) || []).filter((q) => q && q.doneToday);
  const mainQuests = (dash && dash.quests && dash.quests.main) || [];
  for (const q of [...doneDaily, ...mainQuests]) {
    if (q && q.title) texts.push(String(q.title));
  }

  for (const text of texts) {
    const lower = text.toLowerCase();
    for (const [id, words] of Object.entries(STRENGTH_KEYWORDS)) {
      for (const w of words) {
        if (lower.includes(w.toLowerCase())) {
          scores[id] += 1;
          break;
        }
      }
    }
  }

  const ranked = STRENGTH_CATALOG
    .map((s) => ({ item: s, score: scores[s.id] || 0 }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score);

  return {
    scores,
    topDiscovered: ranked[0] ? ranked[0].item : null,
    secondDiscovered: ranked[1] ? ranked[1].item : null,
  };
}

function getStrengthStageIndex(count) {
  if (count >= 12) return 3;
  if (count >= 6) return 2;
  if (count >= 2) return 1;
  return 0;
}

function escText(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function initSimpleMode() {
  if (typeof window === 'undefined' || typeof document === 'undefined') return null;

  let mode = localStorage.getItem(STORAGE_MODE_KEY) || 'simple';
  let voiceOn = localStorage.getItem(STORAGE_VOICE_KEY) === '1';
  let listening = false;
  let activeRecognizer = null;
  let strengthProfile = readStrengthProfile();
  let pickingStrength = false;
  let selectedMinutes = 15;
  let lastDashboard = null;
  let tickTimer = null;
  let undoTimer = null;
  let lastUndo = null;

  const root = document.createElement('section');
  root.id = 'simpleModeRoot';
  root.className = 'simple-shell';
  root.setAttribute('aria-label', '极简成长主界面');
  document.body.insertBefore(root, document.body.firstChild);

  // Add a clean "返回简单模式" button inside Pro Mode topbar
  const proTopRight = document.querySelector('.topbar-right');
  if (proTopRight && !document.getElementById('enterSimpleModeBtn')) {
    const backBtn = document.createElement('button');
    backBtn.id = 'enterSimpleModeBtn';
    backBtn.type = 'button';
    backBtn.className = 'ghost';
    backBtn.textContent = '✦ 简单模式';
    backBtn.title = '切换回零门槛极简界面';
    backBtn.addEventListener('click', () => setMode('simple'));
    proTopRight.insertBefore(backBtn, proTopRight.firstChild);
  }

  function applyModeClass() {
    const isSimple = mode === 'simple';
    document.body.classList.toggle('simple-mode', isSimple);
    root.style.display = isSimple ? 'block' : 'none';
  }

  function setMode(nextMode) {
    mode = nextMode === 'pro' ? 'pro' : 'simple';
    localStorage.setItem(STORAGE_MODE_KEY, mode);
    applyModeClass();
    if (mode === 'simple') {
      loadAndRender();
    } else if (typeof window.refresh === 'function') {
      window.refresh();
    }
  }

  function triggerCelebration(label, subtitle, spokenText) {
    playGentleChime();
    if (voiceOn && spokenText) {
      speakEncouragement(spokenText);
    }
    if (window.StudyGuardAstrolabeCeremony && typeof window.StudyGuardAstrolabeCeremony.play === 'function') {
      window.StudyGuardAstrolabeCeremony.play({ label, subtitle });
    }
  }

  function startVoiceTaskCapture() {
    const Rec = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!Rec) return;
    if (listening && activeRecognizer) {
      activeRecognizer.stop();
      listening = false;
      activeRecognizer = null;
      render();
      return;
    }
    try {
      const rec = new Rec();
      rec.lang = 'zh-CN';
      rec.interimResults = false;
      rec.maxAlternatives = 1;
      activeRecognizer = rec;
      listening = true;
      render();
      rec.onresult = async (ev) => {
        const transcript = ev.results && ev.results[0] && ev.results[0][0] ? ev.results[0][0].transcript : '';
        listening = false;
        activeRecognizer = null;
        if (transcript && transcript.trim()) {
          await addSimpleTask(transcript.trim());
        } else {
          render();
        }
      };
      rec.onerror = () => {
        listening = false;
        activeRecognizer = null;
        render();
      };
      rec.onend = () => {
        if (listening) {
          listening = false;
          activeRecognizer = null;
          render();
        }
      };
      rec.start();
    } catch (err) {
      console.warn('[SimpleMode] voice capture failed:', err.message);
      listening = false;
      activeRecognizer = null;
      render();
    }
  }

  function showUndoNotice(message, artifactId) {
    if (undoTimer) {
      clearTimeout(undoTimer);
      undoTimer = null;
    }
    lastUndo = { message, artifactId };
    render();
    undoTimer = setTimeout(() => {
      lastUndo = null;
      render();
    }, 6000);
  }

  function getActiveSessionInfo(dash) {
    const sess = dash && dash.activeSession;
    if (!sess || !sess.questId || !sess.startedAt) return null;
    const startedMs = Date.parse(sess.startedAt) || Date.now();
    const durationMin = Math.max(5, Number(sess.durationMin) || selectedMinutes);
    const elapsedSec = Math.max(0, Math.floor((Date.now() - startedMs) / 1000));
    const remainSec = Math.max(0, durationMin * 60 - elapsedSec);
    const pct = Math.min(100, Math.round((elapsedSec / (durationMin * 60)) * 100));
    return {
      questId: sess.questId,
      title: sess.title || '专注这一件事',
      durationMin,
      remainSec,
      pct,
    };
  }

  function formatMMSS(sec) {
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }

  function pickTopTasks(dash) {
    const main = (dash && dash.quests && dash.quests.main) || [];
    const daily = (dash && dash.quests && dash.quests.daily) || [];
    const activeMain = main.filter((q) => !q.doneToday);
    const activeDaily = daily.filter((q) => !q.doneToday);
    const merged = [...activeMain, ...activeDaily];
    return merged.slice(0, 4);
  }

  function getCurrentStrength() {
    if (!strengthProfile.primaryId) return null;
    return STRENGTH_CATALOG.find((s) => s.id === strengthProfile.primaryId) || null;
  }

  async function startFocusTask(quest, minutes) {
    let targetId = quest && quest.id;
    if (!targetId) {
      const created = await apiJson('/api/growth/quests', {
        method: 'POST',
        body: JSON.stringify({
          kind: 'main',
          title: '专注做好眼前这一件事',
          estMin: minutes,
          rewardMin: 15,
          rewardExp: 30,
        }),
      });
      targetId = created && created.quest && created.quest.id;
    }
    if (!targetId) return;
    await apiJson('/api/growth/session/start', {
      method: 'POST',
      body: JSON.stringify({ id: targetId, durationMin: minutes }),
    });
    await loadAndRender();
  }

  async function stopFocusSession() {
    await apiJson('/api/growth/session/stop', { method: 'POST', body: '{}' });
    await loadAndRender();
  }

  async function completeTask(quest) {
    if (!quest || !quest.id) return;
    const res = await apiJson('/api/growth/quests/complete', {
      method: 'POST',
      body: JSON.stringify({ id: quest.id, evidenceType: 'process' }),
    });
    const curStrength = getCurrentStrength();
    if (curStrength) {
      strengthProfile.counts[curStrength.id] = (strengthProfile.counts[curStrength.id] || 0) + 1;
      saveStrengthProfile(strengthProfile);
    }
    const rewardMin = Number(quest.rewardMin || 15);
    const strengthNote = curStrength ? ` · 「${curStrength.name}」更强了` : '';
    const spoken = curStrength
      ? `太棒了！你完成了${quest.title}，你的${curStrength.name}又变强了，奖励你${rewardMin}分钟自由时间！`
      : `太棒了！你完成了${quest.title}，奖励你${rewardMin}分钟自由时间！`;
    triggerCelebration('破壁', curStrength ? `${curStrength.name} · +1` : 'ORDER · ALIGNED', spoken);
    const artId = res && res.artifact && res.artifact.id ? res.artifact.id : null;
    showUndoNotice(`太棒了！完成「${quest.title}」+${rewardMin} 分钟可玩时间${strengthNote}`, artId);
    await loadAndRender();
  }

  async function undoLastCompletion() {
    if (!lastUndo || !lastUndo.artifactId) {
      lastUndo = null;
      render();
      return;
    }
    await apiJson('/api/growth/quests/revoke', {
      method: 'POST',
      body: JSON.stringify({ artifactId: lastUndo.artifactId }),
    });
    lastUndo = null;
    if (undoTimer) {
      clearTimeout(undoTimer);
      undoTimer = null;
    }
    await loadAndRender();
  }

  async function acceptStrengthChallenge(strength) {
    const count = strengthProfile.counts[strength.id] || 0;
    const stageIdx = getStrengthStageIndex(count);
    const step = strength.ladder[stageIdx] || strength.ladder[0];
    const created = await apiJson('/api/growth/quests', {
      method: 'POST',
      body: JSON.stringify({
        kind: 'main',
        title: `【${strength.name}】${step.goal}`,
        estMin: selectedMinutes,
        rewardMin: 15,
        rewardExp: 40,
      }),
    });
    const q = created && created.quest;
    if (q && q.id) {
      await apiJson('/api/growth/session/start', {
        method: 'POST',
        body: JSON.stringify({ id: q.id, durationMin: selectedMinutes }),
      });
    }
    await loadAndRender();
  }

  async function addSimpleTask(rawTitle) {
    const title = String(rawTitle || '').trim();
    if (!title) return;
    await apiJson('/api/growth/quests', {
      method: 'POST',
      body: JSON.stringify({
        kind: 'daily',
        title,
        estMin: selectedMinutes,
        rewardMin: 15,
        rewardExp: 30,
      }),
    });
    await loadAndRender();
  }

  function syncCountdownTimer() {
    if (tickTimer) {
      clearInterval(tickTimer);
      tickTimer = null;
    }
    const sess = getActiveSessionInfo(lastDashboard);
    if (mode === 'simple' && sess) {
      tickTimer = setInterval(() => {
        if (mode !== 'simple') {
          clearInterval(tickTimer);
          tickTimer = null;
          return;
        }
        const live = getActiveSessionInfo(lastDashboard);
        const timerEl = root.querySelector('#simpleCountdown');
        const barEl = root.querySelector('#simpleProgressFill');
        if (!live || !timerEl) return;
        timerEl.textContent = formatMMSS(live.remainSec);
        if (barEl) barEl.style.width = `${live.pct}%`;
      }, 1000);
    }
  }

  function render() {
    if (mode !== 'simple') return;
    const dash = lastDashboard || {};
    const remainMin = dash.quota && dash.quota.remainMin != null ? Math.round(Number(dash.quota.remainMin)) : 0;
    const activeSess = getActiveSessionInfo(dash);
    const tasks = pickTopTasks(dash);
    const primaryTask = tasks[0] || null;
    const strength = getCurrentStrength();
    const discovery = analyzeRealStrengths(dash, strengthProfile);
    const hasSpeechRec = Boolean(window.SpeechRecognition || window.webkitSpeechRecognition);

    let heroHtml = '';
    if (activeSess) {
      heroHtml = `
        <div class="simple-hero is-running">
          <div class="simple-status-badge running">● 正在专注中</div>
          <h2 class="simple-hero-title">${escText(activeSess.title)}</h2>
          <div class="simple-countdown" id="simpleCountdown">${formatMMSS(activeSess.remainSec)}</div>
          <div class="simple-progress-track">
            <div class="simple-progress-fill" id="simpleProgressFill" style="width:${activeSess.pct}%"></div>
          </div>
          <div class="simple-hero-actions">
            <button type="button" class="simple-btn-primary" data-simple-act="finish-active">✓ 我做完了</button>
            <button type="button" class="simple-btn-soft" data-simple-act="stop-active">先休息一下</button>
          </div>
        </div>`;
    } else {
      const heroTitle = primaryTask ? primaryTask.title : '挑一件你喜欢的事，专注做一会儿吧';
      const heroTip = strength
        ? `现在状态不错，先用 ${selectedMinutes} 分钟把你的「${strength.name}」再练强一点！`
        : `不用想太多，点下面大按钮，先专心做 ${selectedMinutes} 分钟就好。`;
      heroHtml = `
        <div class="simple-hero">
          <div class="simple-status-badge">✦ 现在只做这一件事</div>
          <h2 class="simple-hero-title">${escText(heroTitle)}</h2>
          <p class="simple-hero-tip">${escText(heroTip)}</p>
          <div class="simple-duration-row" role="group" aria-label="选择专注分钟数">
            ${[10, 15, 25].map((m) => `
              <button type="button" class="simple-dur-pill ${selectedMinutes === m ? 'active' : ''}" data-simple-dur="${m}">${m} 分钟</button>
            `).join('')}
          </div>
          <div class="simple-hero-actions">
            <button type="button" class="simple-btn-primary" data-simple-act="start-hero">▶ 开始专注 ${selectedMinutes} 分钟</button>
            ${primaryTask ? '<button type="button" class="simple-btn-soft" data-simple-act="done-hero">✓ 我已经做完了</button>' : ''}
          </div>
        </div>`;
    }

    let strengthHtml = '';
    if (!strength || pickingStrength) {
      const autoTip = discovery.topDiscovered
        ? `💡 我从你最近的记录里悄悄发现：你在「${discovery.topDiscovered.name}」上特别投入，推荐先点它试试！`
        : '点一个你做起来最开心、最容易忘记时间的方向，我来陪你把它练到超厉害';
      strengthHtml = `
        <div class="simple-card simple-strength-card">
          <div class="simple-card-head">
            <div>
              <h3>✨ 发现你的闪光点</h3>
              <p class="simple-card-sub">${escText(autoTip)}</p>
            </div>
            ${strength ? '<button type="button" class="simple-link-btn" data-simple-act="cancel-pick">返回</button>' : ''}
          </div>
          <div class="simple-strength-grid">
            ${STRENGTH_CATALOG.map((s) => {
              const isAutoTop = discovery.topDiscovered && discovery.topDiscovered.id === s.id;
              return `
              <button type="button" class="simple-strength-tile ${strength && strength.id === s.id ? 'selected' : ''} ${isAutoTop ? 'recommended' : ''}" data-simple-strength="${s.id}">
                <div class="simple-strength-tile-top">
                  <strong>${escText(s.name)}</strong>
                  ${isAutoTop ? '<span class="simple-auto-tag">★ 发现潜力</span>' : ''}
                </div>
                <span>${escText(s.tagline)}</span>
              </button>`;
            }).join('')}
          </div>
        </div>`;
    } else {
      const count = strengthProfile.counts[strength.id] || 0;
      const stageIdx = getStrengthStageIndex(count);
      const step = strength.ladder[stageIdx] || strength.ladder[0];
      const hiddenSpark = discovery.topDiscovered && discovery.topDiscovered.id !== strength.id
        ? discovery.topDiscovered
        : (discovery.secondDiscovered && discovery.secondDiscovered.id !== strength.id ? discovery.secondDiscovered : null);
      strengthHtml = `
        <div class="simple-card simple-strength-card">
          <div class="simple-card-head">
            <div>
              <h3>✨ 你的闪光点：${escText(strength.name)}</h3>
              <p class="simple-card-sub">已累计练习 ${count} 次 · 当前处于「${escText(step.stage)}」阶段</p>
            </div>
            <button type="button" class="simple-link-btn" data-simple-act="repick-strength">换一个方向</button>
          </div>
          <div class="simple-ladder">
            ${strength.ladder.map((lv, idx) => `
              <div class="simple-ladder-step ${idx <= stageIdx ? 'reached' : ''} ${idx === stageIdx ? 'current' : ''}">
                <span class="simple-ladder-dot"></span>
                <span>${escText(lv.stage)}</span>
              </div>
            `).join('')}
          </div>
          <div class="simple-challenge-box">
            <div class="simple-challenge-text">
              <span class="simple-challenge-tag">下一步进阶小挑战</span>
              <strong>${escText(step.goal)}</strong>
            </div>
            <button type="button" class="simple-btn-accent" data-simple-act="accept-challenge">接受挑战</button>
          </div>
          ${hiddenSpark ? `<div class="simple-hidden-spark">💡 另外发现：你最近在「${escText(hiddenSpark.name)}」上也很有天赋，随时可以点右上角切换探索。</div>` : ''}
        </div>`;
    }

    const undoHtml = lastUndo ? `
      <div class="simple-undo-bar" role="status">
        <span>${escText(lastUndo.message)}</span>
        ${lastUndo.artifactId ? '<button type="button" class="simple-undo-btn" data-simple-act="undo-last">点错了，撤回</button>' : ''}
      </div>` : '';

    const quickChips = strength
      ? strength.quickIdeas
      : ['安静看书 15 分钟', '完成今天最重要的作业', '快乐运动 15 分钟'];

    const tasksHtml = `
      <div class="simple-card">
        <div class="simple-card-head">
          <div>
            <h3>今天要做</h3>
            <p class="simple-card-sub">做完点一下左边圆圈，立刻领可玩时间</p>
          </div>
        </div>
        <div class="simple-task-list">
          ${tasks.length ? tasks.map((q) => `
            <div class="simple-task-item">
              <button type="button" class="simple-check-btn" data-simple-done="${escText(q.id)}" aria-label="完成：${escText(q.title)}">✓</button>
              <div class="simple-task-body">
                <strong>${escText(q.title)}</strong>
                <span>完成后奖励 +${Number(q.rewardMin || 15)} 分钟可玩时间</span>
              </div>
              <button type="button" class="simple-task-go" data-simple-go="${escText(q.id)}">去专注</button>
            </div>
          `).join('') : '<div class="simple-empty">今天安排的事情都完成啦！可以安心玩一会儿，或者接受上面的进阶挑战。</div>'}
        </div>
        <div class="simple-quick-add">
          <div class="simple-chip-row">
            ${quickChips.map((idea) => `
              <button type="button" class="simple-idea-chip" data-simple-idea="${escText(idea)}">+ ${escText(idea)}</button>
            `).join('')}
          </div>
          <div class="simple-input-row">
            <input type="text" id="simpleNewTaskInput" class="simple-input" placeholder="或者写一句想做的事，回车添加…" maxlength="60" />
            ${hasSpeechRec ? `<button type="button" class="simple-btn-soft ${listening ? 'is-listening' : ''}" data-simple-act="voice-add">${listening ? '正在听…' : '🎤 说话'}</button>` : ''}
            <button type="button" class="simple-btn-soft" data-simple-act="add-task">添加</button>
          </div>
        </div>
      </div>`;

    root.innerHTML = `
      <header class="simple-topbar">
        <div class="simple-brand">
          <span class="simple-brand-dot"></span>
          <strong>StudyGuard</strong>
          <span class="simple-brand-sub">成长小伙伴</span>
        </div>
        <div class="simple-topbar-actions">
          <span class="simple-play-pill" title="完成专注就能攒更多自由娱乐时间">可玩时间 <strong>${remainMin}</strong> 分钟</span>
          <button type="button" class="simple-icon-btn ${voiceOn ? 'active' : ''}" data-simple-act="toggle-voice" title="完成任务时播放温柔语音鼓励">${voiceOn ? '🔊 鼓励开' : '🔇 鼓励关'}</button>
          <button type="button" class="simple-icon-btn" data-simple-act="toggle-theme" title="切换护眼亮暗色">☀/🌙</button>
          <button type="button" class="simple-icon-btn" data-simple-act="open-pro" title="展开全部高级数据与工具">专业版</button>
        </div>
      </header>
      <main class="simple-main">
        ${undoHtml}
        ${heroHtml}
        ${strengthHtml}
        ${tasksHtml}
      </main>
    `;

    syncCountdownTimer();
  }

  root.addEventListener('click', async (e) => {
    const target = e.target.closest('button');
    if (!target) return;

    const dur = target.getAttribute('data-simple-dur');
    if (dur) {
      selectedMinutes = Number(dur) || 15;
      render();
      return;
    }

    const strengthId = target.getAttribute('data-simple-strength');
    if (strengthId) {
      strengthProfile.primaryId = strengthId;
      pickingStrength = false;
      saveStrengthProfile(strengthProfile);
      render();
      return;
    }

    const doneId = target.getAttribute('data-simple-done');
    if (doneId) {
      const q = pickTopTasks(lastDashboard).find((x) => x.id === doneId);
      if (q) await completeTask(q);
      return;
    }

    const goId = target.getAttribute('data-simple-go');
    if (goId) {
      const q = pickTopTasks(lastDashboard).find((x) => x.id === goId);
      if (q) await startFocusTask(q, selectedMinutes);
      return;
    }

    const idea = target.getAttribute('data-simple-idea');
    if (idea) {
      await addSimpleTask(idea);
      return;
    }

    const act = target.getAttribute('data-simple-act');
    if (act === 'open-pro') {
      setMode('pro');
    } else if (act === 'toggle-voice') {
      voiceOn = !voiceOn;
      localStorage.setItem(STORAGE_VOICE_KEY, voiceOn ? '1' : '0');
      if (voiceOn) speakEncouragement('语音鼓励已开启，每完成一件事我都会为你加油！');
      render();
    } else if (act === 'voice-add') {
      startVoiceTaskCapture();
    } else if (act === 'toggle-theme') {
      const btn = document.getElementById('themeBtn');
      if (btn) btn.click();
    } else if (act === 'start-hero') {
      const top = pickTopTasks(lastDashboard)[0] || null;
      await startFocusTask(top, selectedMinutes);
    } else if (act === 'done-hero') {
      const top = pickTopTasks(lastDashboard)[0] || null;
      if (top) await completeTask(top);
    } else if (act === 'finish-active') {
      const activeSess = getActiveSessionInfo(lastDashboard);
      if (activeSess) {
        const all = ((lastDashboard && lastDashboard.quests && lastDashboard.quests.main) || [])
          .concat((lastDashboard && lastDashboard.quests && lastDashboard.quests.daily) || []);
        const q = all.find((x) => x.id === activeSess.questId) || { id: activeSess.questId, title: activeSess.title, rewardMin: 15 };
        await stopFocusSession();
        await completeTask(q);
      }
    } else if (act === 'stop-active') {
      await stopFocusSession();
    } else if (act === 'repick-strength') {
      pickingStrength = true;
      render();
    } else if (act === 'cancel-pick') {
      pickingStrength = false;
      render();
    } else if (act === 'accept-challenge') {
      const s = getCurrentStrength();
      if (s) await acceptStrengthChallenge(s);
    } else if (act === 'undo-last') {
      await undoLastCompletion();
    } else if (act === 'add-task') {
      const inp = root.querySelector('#simpleNewTaskInput');
      if (inp && inp.value.trim()) {
        await addSimpleTask(inp.value.trim());
      }
    }
  });

  root.addEventListener('keydown', async (e) => {
    if (e.key === 'Enter' && e.target && e.target.id === 'simpleNewTaskInput') {
      e.preventDefault();
      if (e.target.value.trim()) {
        await addSimpleTask(e.target.value.trim());
      }
    }
  });

  async function loadAndRender() {
    try {
      const dash = await apiJson('/api/growth/dashboard');
      if (dash && dash.ok) {
        lastDashboard = dash;
      }
    } catch (err) {
      console.warn('[SimpleMode] dashboard fetch failed:', err.message);
    }
    render();
  }

  applyModeClass();
  if (mode === 'simple') {
    loadAndRender();
  }

  const controller = {
    getMode: () => mode,
    setMode,
    refresh: loadAndRender,
  };
  window.StudyGuardSimpleMode = controller;
  return controller;
}

if (typeof window !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => initSimpleMode(), { once: true });
  } else {
    initSimpleMode();
  }
}
