const {api, esc, refresh, showToast} = window.__sgCore;
const dialog = document.getElementById('projectDialog');
const tabs = document.getElementById('projectTabs');
const body = document.getElementById('projectBody');
const errorBox = document.getElementById('projectError');
let data;
let schedData = null;
let busy = false;
let currentTab = 1;
const selected = on => on ? ' selected' : '';
const checked = on => on ? ' checked' : '';
const date = ms => new Date(ms - new Date(ms).getTimezoneOffset()*60000).toISOString().slice(0,10);
const stamp = ms => new Date(ms).toLocaleString('zh-CN',{hour12:false});
const options = id => data.card.sources.map(t => `<option value="${esc(t.id)}"${selected(id === t.id)}>${esc(t.title)}</option>`).join('');
const values = ['自用','兴趣','学习','作品','收入'];
const field = (label,key,value,attrs='') => `<label>${label}<input required maxlength="300" name="${key}" value="${esc(value)}" ${attrs}></label>`;

function projectForm() {
  const c = data.card;
  const week = date(Date.now()+6*86400000);
  if (!data.tasks.length && !c) return '<p>先在任务页添加一条未完成的主线，再回来确认项目。</p>';
  return `<form id="projectForm">
    <p>${c ? '目标 v'+c.version+' · '+(data.active ? '本人确认于 '+stamp(c.since) : '已过期或关联主线已变更，请重新确认') : '只保存在本机，确认后才开始记录。'}</p>
    <b>关联主线</b>
    <div class="projectRow">${data.tasks.map(t => `<label><input type="checkbox" name="task" value="${esc(t.id)}"${checked(c?.taskIds.includes(t.id))}> ${esc(t.title)}</label>`).join('')}</div>
    <div class="projectRow"><button type="button" id="projectDraft">用本机 AI 起草</button><small>仅使用所选主线标题和下一步。草稿待你确认。</small></div>
    ${field('项目名','title',c?.title)}
    <b>01　你为什么做这件事？</b>
    <div class="projectRow">${values.map(v => `<label><input type="checkbox" name="values" value="${v}"${checked(c?.values.includes(v))}> ${v}</label>`).join('')}
    <label>最重要 <select name="primary" required><option value="">请选择</option>${values.map(v => `<option${selected(c?.primary === v)}>${v}</option>`).join('')}</select></label></div>
    <b>02　这一周做到什么才值得？</b>
    ${field('可核对的结果','goal',c?.goal)}
    ${field('怎么验收','measure',c?.measure)}
    <b>03　愿意投入多少时间？</b>
    <div class="projectGrid">${field('本期预算（分钟）','budgetMin',c?.budgetMin,'type="number" min="1"')}
    <label>每天保护时段（可留空）<input name="rest" placeholder="12:00-13:00,18:00-19:00" value="${c ? c.rest.map(r => r.start+'-'+r.end).join(',') : ''}"></label></div>
    ${field('不能动的事项与例外条件','exceptions',c?.exceptions,'placeholder="如周三晚课，或填无"')}
    <b>04　何时继续、缩小或暂停？</b>
    ${field('判断条件','decision',c?.decision)}
    <div class="projectGrid">${field('复查日','review',c?.review || week,'type="date"') + field('有效至','expires',c?.expires || week,'type="date"')}</div>
    <div class="projectRow"><button class="primary">${c ? '确认新版本' : '确认并保存在本机'}</button>${c ? '<button type="button" id="projectForget">停用并删除项目记忆</button>' : ''}</div>
    ${c ? '<small>确认新版本会清空本期项目证据和今日安排，原始学习记录不变。</small>' : ''}
  </form>`;
}

function planForm() {
  const {plan,card,commitments} = data;
  return `<form id="projectPlan">
    <b>${esc(card.title)} · ${data.day}</b><p>时间按本机计算。仅手动调整，不会重排原主线。固定时段保存后不可移动。</p>
    ${card.rest.length ? '<small>每日保护　'+card.rest.map(r => r.start+'–'+r.end).join('、')+'</small>' : ''}
    ${commitments.length ? '<small>今日固定派发（只读，无指定时段）　'+esc(commitments.join('、'))+'</small>' : ''}
    ${[1,2].map(id => {
      const s = plan.slots.find(v => v.id === id);
      const locked = s && (s.fixed || s.from <= Date.now() || data.locked.includes(s.taskId));
      return `<fieldset data-slot="${id}" ${locked ? 'disabled' : ''}><legend>时段 ${id}${locked ? ' · 已锁定' : ''}</legend>
        <select name="task" aria-label="时段 ${id} 主线"><option value="">不安排</option>${options(s?.taskId)}</select>
        <div class="projectRow"><label>开始 <input type="time" name="start" value="${s?.start || ''}"></label>
        <label>结束 <input type="time" name="end" value="${s?.end || ''}"></label>
        <label><input name="fixed" type="checkbox"${checked(s?.fixed)}> 固定</label></div></fieldset>`;
    }).join('')}
    ${plan.choice ? '<small>首页已指定主线，保存后恢复按时段推荐。</small>' : ''}
    <button class="primary">保存今日安排</button></form>`;
}

function evidencePanel() {
  const {proof,card} = data;
  return `<p>${esc(data.explanation)}</p>
    <small>${data.observing ? '采样中' : '当前采样未知'} · ${data.lastAt ? '最近观测 '+stamp(data.lastAt) : '今日无观测'} · 运行版 ${esc(data.runtimeId)}</small>
    <details><summary>版本与计时口径</summary><p>${data.versions.map(v => stamp(v.at)+'　'+esc(v.runtimeId || '旧版未标记')).join('<br>')}
    仅统计本人开启专注后通过有效分钟判定的连续采样，显示可信下界。离线时间须单独确认。排除只影响本项目，不改变原始学时、额度或网站分类。</p></details>
    <form id="projectManual"><b>确认线下投入</b>
      <select name="taskId" aria-label="线下主线">${options()}</select>
      <div class="projectGrid">${field('开始','start','','type="datetime-local" step="1"') + field('结束','end','','type="datetime-local" step="1"')}</div>
      ${field('投入说明','note','')}<button>添加线下记录</button>
    </form>
    <b>证据明细 · ${proof.items.length}</b>
    ${proof.items.map(i => {
      const title = card.sources.find(t => t.id === i.taskId).title;
      return `<div class="projectRecord"><div><b>${{measured:'会话实测',manual:'线下确认',receipt:'交付回执'}[i.kind]} · ${esc(title)}${i.excluded ? ' · 已排除' : ''}</b>
        <small>${stamp(i.at)} ${i.ranges ? '至 '+stamp(i.ranges.at(-1)[1]) : ''}　${esc(i.note || i.sessionId || i.id)}</small></div>
        <button data-proof="${esc(i.id)}">${i.excluded ? '恢复' : '排除'}</button></div>`;
    }).join('')}`;
}

function slotTitle(taskId) {
  return data?.card?.sources?.find(t => t.id === taskId)?.title || taskId;
}

function renderDiffRows(before, after) {
  if (!Array.isArray(before) || !Array.isArray(after)) return '';
  return `<div class="schedDiff">
    <div><small>原计划</small>${before.map(s => `<div class="schedSlotRow"><span>${esc(s.start)}–${esc(s.end)}</span><b>${esc(slotTitle(s.taskId))}</b></div>`).join('')}</div>
    <div><small>调整后</small>${after.map(s => `<div class="schedSlotRow"><span>${esc(s.start)}–${esc(s.end)}</span><b>${esc(slotTitle(s.taskId))}</b></div>`).join('')}</div>
  </div>`;
}

function schedulePanel() {
  const {card} = data;
  const s = schedData;
  if (!s || !s.active) return '<p>正在读取排程授权与执行记录…</p>';
  const auth = s.auth;
  const maxExp = date(Math.min(Date.now() + 7 * 86400000, Date.parse(card.expires + 'T00:00:00')));
  const defaultFrom = auth?.fromTaskId || card.taskIds[0] || '';
  const defaultTo = auth?.toTaskId || card.taskIds.find(id => id !== defaultFrom) || card.taskIds[0] || '';
  const modeVal = auth?.mode || 'confirm';
  const authStatus = !auth ? '未配置（默认关闭，不会改动任何计划）'
    : auth.revokedAt ? `已撤权（v${s.authVersion}）`
    : !auth.enabled ? `已保存但未启用（v${s.authVersion}）`
    : auth.pausedDay === s.day ? `今日已暂停（v${s.authVersion}）`
    : `${auth.mode === 'auto' ? '限权自动交换已启用' : '单次确认模式已启用'}（v${s.authVersion} · 有效至 ${auth.expires}）`;

  const sim = s.simulation;
  const simHtml = sim ? (sim.feasible
    ? `<div class="debateBox schedSimOk" id="scheduleSimBox">
        <div class="projectRow"><span class="debateBadge">模拟可行</span><small>移动 ${sim.shiftMin} 分钟 · 总工时与休息不变</small></div>
        <p>${esc(sim.summary)}</p>
        ${renderDiffRows(sim.before, sim.after)}
        ${auth?.enabled && !auth.revokedAt && auth.mode === 'confirm' && !s.proposal ? '<div class="projectRow"><button type="button" id="scheduleProposeBtn">生成待确认提案</button></div>' : ''}
      </div>`
    : `<div class="debateBox" id="scheduleSimBox">
        <div class="projectRow"><span class="debateBadge">当前不触发 / 冲突</span><small>${esc(sim.code || '')}</small></div>
        <p>${esc(sim.reason)}</p>
      </div>`) : '';

  const prop = s.proposal;
  const propHtml = prop ? `<div class="debateBox schedProposalBox">
    <div class="projectRow"><span class="debateBadge">待单次确认</span><small>授权 v${prop.authVersion} · 截止 ${stamp(prop.expiresAt)}</small></div>
    <p><b>${esc(prop.summary)}</b></p>
    <small>${esc(prop.basis)}</small>
    ${renderDiffRows(prop.before, prop.after)}
    <div class="projectRow">
      <button type="button" class="primary" data-sched-confirm="${esc(prop.id)}">单次确认执行</button>
      <button type="button" data-sched-dismiss="${esc(prop.id)}">忽略本次</button>
    </div>
  </div>` : '';

  const receiptsHtml = s.receipts?.length
    ? `<b>近期排程回执 · ${s.receipts.length}</b>${[...s.receipts].reverse().map(r => {
      const undoInfo = r.undo || {};
      const statusText = r.status === 'undone' ? '已撤销' : '已生效';
      return `<div class="debateBox schedReceiptRow">
        <div class="projectRow">
          <span class="debateBadge">${r.auto ? '限权自动交换' : '单次确认'} · ${statusText}</span>
          <small>${stamp(r.appliedAt)}${r.undoneAt ? ' · 撤销于 ' + stamp(r.undoneAt) : ''}</small>
        </div>
        <p>${esc(r.summary)}</p>
        <small>${esc(r.basis)}</small>
        ${renderDiffRows(r.before, r.after)}
        <div class="projectRow">
          ${undoInfo.canUndo ? `<button type="button" data-sched-undo="${esc(r.id)}">一键撤销调整</button>` : `<small>${esc(undoInfo.reason || '')}</small>`}
        </div>
      </div>`;
    }).join('')}`
    : '<small>暂无排程执行回执。</small>';

  return `${card.taskIds.length < 2 ? '<div class="debateBox"><p>当前项目卡仅关联了 1 条主线；需要至少关联 2 条同项目主线并安排两个等长弹性时段，才能启用时段交换。</p></div>' : ''}
    <form id="scheduleAuthForm" class="debateBox">
      <div class="projectRow"><b>窄授权规则（仅同项目两个等长弹性时段）</b><small>${esc(authStatus)}</small></div>
      <div class="projectGrid">
        <label>预算用尽时顺延主线 <select name="fromTaskId">${options(defaultFrom)}</select></label>
        <label>优先提前的验证主线 <select name="toTaskId">${options(defaultTo)}</select></label>
      </div>
      <div class="projectGrid">
        <label>允许窗口开始 <input type="time" name="windowStart" required value="${esc(auth?.windowStart || '19:00')}"></label>
        <label>允许窗口结束 <input type="time" name="windowEnd" required value="${esc(auth?.windowEnd || '21:00')}"></label>
      </div>
      <div class="projectGrid">
        <label>单时段最大移动（1–30 分）<input type="number" name="maxShiftMin" min="1" max="30" required value="${auth?.maxShiftMin || 30}"></label>
        <label>授权有效至（最多 7 天）<input type="date" name="expires" required value="${esc(auth?.expires || maxExp)}"></label>
      </div>
      <div class="projectRow">
        <label>执行方式 <select name="mode">
          <option value="confirm"${selected(modeVal === 'confirm')}>先模拟并单次确认（推荐先试用）</option>
          <option value="auto"${selected(modeVal === 'auto')}>命中本条窄授权直接交换</option>
        </select></label>
        <label><input type="checkbox" name="enabled"${checked(Boolean(auth?.enabled && !auth?.revokedAt))}> 启用本条窄授权</label>
      </div>
      <small>硬边界：每天至多 1 次；只换今日未开始、等长、非固定、非核心锁定且在窗口内的两个时段；不削减休息、不拉长工时、不修改原主线；普通聊天与外部指令无权改授权。</small>
      ${s.debateFrozen?.frozen ? `<small>当前冻结状态：${esc(s.debateFrozen.reason)}，暂不自动排程。</small>` : ''}
      <div class="projectRow">
        <button type="button" id="scheduleSimulateBtn">模拟检查</button>
        <button type="submit" class="primary">保存授权规则</button>
        ${auth && auth.enabled && !auth.revokedAt ? '<button type="button" id="schedulePauseTodayBtn">暂停今天</button>' : ''}
        ${auth && !auth.revokedAt ? '<button type="button" id="scheduleRevokeBtn">立即撤权</button>' : ''}
        <button type="button" id="scheduleStopAllBtn">关闭全部主动行为</button>
      </div>
    </form>
    ${propHtml}
    ${simHtml}
    ${receiptsHtml}`;
}

function render(tab) {
  currentTab = tab;
  errorBox.textContent = '';
  tabs.innerHTML = (data.active ? ['项目卡','今日时段','凭什么这么说','计划调整'] : ['项目卡']).map((title,i) =>
    `<button type="button" data-tab="${i}" aria-pressed="${tab === i}">${title}</button>`).join('');
  body.innerHTML = [projectForm,planForm,evidencePanel,schedulePanel][tab]();
  dialog.scrollTop = 0;
}

async function postSchedule(payload) {
  return api('/api/growth/partner/schedule',{method:'POST',body:JSON.stringify(payload)});
}

async function request(action,fields,tab) {
  if (busy) return;
  busy = true;
  dialog.setAttribute('aria-busy','true');
  body.inert = true;
  errorBox.textContent = '';
  try {
    const result = await api('/api/growth/partner',{method:'POST',body:JSON.stringify({action,day:data?.day,revision:data?.revision,...fields})});
    if (!dialog.open) return;
    if (!result.ok) throw new Error(result.error || result.msg);
    if (action === 'draft') {
      const form = body.querySelector('form');
      for (const [key,value] of Object.entries(result.suggestion)) form.elements[key].value = value;
      showToast('本机草稿已填入，请核对后确认');
      return;
    }
    data = result;
    if (data.active && tab === 3) {
      const sRes = await postSchedule({action:'read'});
      if (sRes.ok) schedData = sRes;
    }
    render(data.active ? tab : 0);
    if (action !== 'view') {
      showToast(action === 'forget' ? '已删除本机项目卡与证据' : '已保存');
      await refresh();
      syncSchedule();
    }
  } catch (error) {
    errorBox.textContent = error.message;
    dialog.scrollTop = 0;
  } finally {
    body.inert = false;
    busy = false;
    dialog.removeAttribute('aria-busy');
  }
}

async function scheduleAction(action, fields = {}) {
  if (busy) return;
  busy = true;
  dialog.setAttribute('aria-busy','true');
  body.inert = true;
  errorBox.textContent = '';
  try {
    const payload = ['read','simulate','stopAll'].includes(action)
      ? {action, ...fields}
      : {action, day:schedData?.day || data?.day, revision:schedData?.revision ?? data?.revision, seq:schedData?.seq, ...fields};
    const res = await postSchedule(payload);
    if (!res.ok) throw new Error(res.error || res.msg);
    schedData = res;
    if (['confirm','undo','stopAll'].includes(action)) {
      const fresh = await api('/api/growth/partner',{method:'POST',body:JSON.stringify({action:'view'})});
      if (fresh.ok) data = fresh;
    }
    if (dialog.open) render(data?.active ? 3 : 0);
    renderScheduleSurfaces();
    if (action === 'saveAuth') showToast('排程授权已保存');
    else if (action === 'simulate') showToast(res.simulation?.feasible ? '模拟可行：可预览差异' : '模拟完成：当前有冲突或不满足条件');
    else if (action === 'pauseToday') showToast('今日已暂停自动排程');
    else if (action === 'revoke') showToast('已撤回排程授权并作废排队提案');
    else if (action === 'stopAll') { showToast('已关闭全部 L4 主动质疑与排程'); syncDebate(); }
    else if (action === 'propose') showToast('已生成待确认提案');
    else if (action === 'confirm') { showToast(res.idempotent ? '该提案已执行过，未重复写入' : '已按确认执行时段交换'); await refresh(); }
    else if (action === 'dismiss') showToast('已忽略本次提案，今日不再重复推送同一方案');
    else if (action === 'undo') { showToast('已一键恢复原时段安排'); await refresh(); }
  } catch (error) {
    errorBox.textContent = error.message;
    dialog.scrollTop = 0;
  } finally {
    body.inert = false;
    busy = false;
    dialog.removeAttribute('aria-busy');
  }
}

function openProject(tab = 1) {
  if (busy) return showToast('上次请求尚未结束，请稍候');
  if (deskSettings?.matches(':popover-open')) deskSettings.hidePopover();
  body.replaceChildren();
  tabs.replaceChildren();
  dialog.showModal();
  request('view',{},tab);
}
document.getElementById('projectOpen').onclick = () => openProject(1);
const scheduleOpenBtn = document.getElementById('scheduleOpen');
if (scheduleOpenBtn) scheduleOpenBtn.onclick = () => openProject(3);
document.getElementById('projectClose').onclick = () => dialog.close();
dialog.onclose = () => { body.replaceChildren(); data = null; };
tabs.onclick = e => {
  if (busy || !e.target.dataset.tab) return;
  const nextTab = Number(e.target.dataset.tab);
  if (nextTab === 3) {
    request('view',{},3);
  } else {
    render(nextTab);
  }
};
body.onchange = e => {
  if (e.target.name !== 'task' || e.target.type !== 'checkbox' || !e.target.checked) return;
  const form = e.target.form;
  const task = data.tasks.find(t => t.id === e.target.value);
  if (!form.elements.title.value) form.elements.title.value = task.title;
  if (!form.elements.goal.value && task.nextStep) form.elements.goal.value = task.nextStep;
};
function readAuthForm(form) {
  return {
    fromTaskId: form.elements.fromTaskId.value,
    toTaskId: form.elements.toTaskId.value,
    windowStart: form.elements.windowStart.value,
    windowEnd: form.elements.windowEnd.value,
    maxShiftMin: Number(form.elements.maxShiftMin.value),
    maxPerDay: 1,
    expires: form.elements.expires.value,
    mode: form.elements.mode.value,
    enabled: form.elements.enabled.checked,
  };
}
body.onclick = e => {
  if (busy) return;
  const target = e.target;
  if (target.id === 'projectDraft') request('draft',{taskIds:new FormData(target.form).getAll('task')});
  if (target.id === 'projectForget' && window.confirm('删除项目记忆、项目证据和今日安排？原始主线和学习记录保留。')) request('forget',{},0);
  if (target.dataset.proof) {
    const row = data.proof.items.find(i => i.id === target.dataset.proof);
    request('correct',{id:row.id,exclude:!row.excluded},2);
  }
  if (target.id === 'scheduleSimulateBtn') scheduleAction('simulate', {auth: readAuthForm(target.form)});
  if (target.id === 'schedulePauseTodayBtn') scheduleAction('pauseToday');
  if (target.id === 'scheduleRevokeBtn' && window.confirm('立即撤回排程授权并作废排队中的提案？')) scheduleAction('revoke');
  if (target.id === 'scheduleStopAllBtn' && window.confirm('关闭全部 L4 主动质疑与排程授权？原有手动任务与成果不变。')) scheduleAction('stopAll');
  if (target.id === 'scheduleProposeBtn') scheduleAction('propose');
  if (target.dataset.schedConfirm) scheduleAction('confirm', {proposalId: target.dataset.schedConfirm, authVersion: schedData?.authVersion});
  if (target.dataset.schedDismiss) scheduleAction('dismiss', {proposalId: target.dataset.schedDismiss});
  if (target.dataset.schedUndo) scheduleAction('undo', {receiptId: target.dataset.schedUndo});
};
body.onsubmit = e => {
  e.preventDefault();
  const form = e.target;
  const input = new FormData(form);
  const fields = Object.fromEntries(input);
  if (form.id === 'projectForm') {
    if (data.card && !window.confirm('确认新版本并清空本期项目证据和今日安排？')) return;
    const rest = fields.rest.trim() ? fields.rest.split(/[,，]/).map(v => {
      const [start,...end] = v.trim().split('-');
      return {start,end:end.join('-')};
    }) : [];
    request('confirm',{card:{...fields,rest,taskIds:input.getAll('task'),values:input.getAll('values'),budgetMin:Number(fields.budgetMin)}},1);
  } else if (form.id === 'projectPlan') {
    const slots = [...form.querySelectorAll('fieldset')].filter(f => f.elements.task.value).map(f => ({
      id:Number(f.dataset.slot), taskId:f.elements.task.value, start:f.elements.start.value, end:f.elements.end.value, fixed:f.elements.fixed.checked,
    }));
    request('plan',{slots},1);
  } else if (form.id === 'projectManual') {
    request('manual',{...fields,start:Date.parse(fields.start),end:Date.parse(fields.end)},2);
  } else if (form.id === 'scheduleAuthForm') {
    scheduleAction('saveAuth', {auth: readAuthForm(form)});
  }
};

// Phase 2: proactive objection card, multi-turn debate, and scheduled review
const auroraHome = document.getElementById('auroraHome');
const deskSettings = document.getElementById('deskSettings');
const debateCard = document.getElementById('debateCard');
const debateOpen = document.getElementById('debateOpen');
const debateDialog = document.getElementById('debateDialog');
const debateClose = document.getElementById('debateClose');
const debateBody = document.getElementById('debateBody');
const debateError = document.getElementById('debateError');

const topicLabel = {review:'约定复查',value:'项目价值复核',budget:'预算核对',start:'启动提醒',delay:'反复延期'};
const kindLabel = {fact:'新事实',blocker:'具体阻碍',preference:'偏好 / 兴趣 / 休息',opinion:'意见分歧'};
const stanceLabel = {revise:'调整判断',stand:'保留原判断',uncertain:'暂不判定'};
const decisionLabel = {adopt:'采纳建议',insist:'坚持原计划',later:'稍后讨论',wrong:'判定 AI 有误',met:'已达标',missed:'未达标',dependency:'受外部依赖影响'};
const ratingLabel = {unrated:'暂不评价',helpful:'有帮助',wrong:'事实/判断有误',timing:'时机不当'};

let debate = null;
let debateBusy = false;
let syncingDebate = false;
let pendingSync = false;
let ephemeralTurns = {id:null, items:new Map()};

const isDeskVisible = () => !document.hidden && Boolean(auroraHome) && !auroraHome.hidden;

function renderDebateCard() {
  if (!debateCard) return;
  const item = debate?.active && debate.enabled && debate.safe ? debate.item : null;
  if (!item) {
    debateCard.hidden = true;
    debateCard.replaceChildren();
    return;
  }
  debateCard.innerHTML = `<span class="debateCardHead"><span>${esc(topicLabel[item.topic] || item.topic)}</span><span>点击展开讨论 ↗</span></span>
    <span class="debateCardFact">${esc(item.fact)}</span>`;
  debateCard.hidden = false;
}

function renderTurn(turn, index, itemId) {
  const detail = turn.detail || (ephemeralTurns.id === itemId ? ephemeralTurns.items.get(index) : null);
  const head = `<div class="projectRow"><span class="debateBadge">${esc(kindLabel[turn.kind] || turn.kind)}</span>
    <span class="debateBadge">${esc(stanceLabel[turn.stance] || turn.stance)}</span>
    <small>${turn.model ? '本机 AI' : '本地规则'}${turn.detail ? '' : ' · 未落盘原文'}</small></div>`;
  if (!detail) return `<div class="debateTurn">${head}<p>已保存本轮结构化结论，原文未保留。</p></div>`;
  const r = detail.reply;
  return `<div class="debateTurn">${head}
    <p><b>你的反驳：</b>${esc(detail.text)}</p>
    <p><b>最强理由复述：</b>${esc(r.strongest)}</p>
    <p><b>依据与代价：</b>${esc(r.reason)}</p>
    <p><b>限时小实验：</b>${esc(r.alternative)}</p>
    <p><b>可推翻条件：</b>${esc(r.condition)}</p>
  </div>`;
}

function renderDebateDialog() {
  debateError.textContent = '';
  if (!debate?.active) {
    debateBody.innerHTML = `<div class="debateBox"><p>目前没有有效的项目卡。请先在任务页确认一个项目，再开启副脑质疑与复查。</p>
      <div class="projectRow"><button type="button" class="primary" id="debateOpenProject">打开项目与时段</button></div></div>`;
    return;
  }
  const {item, log} = debate;
  if (!item || ephemeralTurns.id !== item.id) ephemeralTurns = {id:item?.id || null, items:new Map()};
  const statusText = !debate.enabled ? '已关闭（不会主动提示或弹出）'
    : debate.safe ? '当前处于可呈现窗口' : '专注 / 休息 / 静默或暂停托管中，暂不打扰';
  const reviewText = debate.reviewAt ? '下次约定复查：' + stamp(debate.reviewAt) : '未设置下次复查';
  const settingsHtml = `<form id="debateSettingsForm" class="debateBox">
    <b>提醒与原文保留</b>
    <div class="projectRow">
      <label><input type="checkbox" name="enabled"${checked(debate.enabled)}> 开启主动质疑与复查</label>
      <label><input type="checkbox" name="retain"${checked(debate.retain)}> 在本机保留讨论原文</label>
      <button type="submit">保存设置</button>
    </div>
    <small>${esc(statusText)} · ${esc(reviewText)}</small>
    <small>讨论期间自动冻结相关排程提案；明确坚持或纠错后立即作废冲突提案。排程授权可在「计划调整」单独管理，暂不启用强制拦截。</small>
  </form>`;

  let itemHtml = `<div class="debateBox"><p>${debate.enabled
    ? '当前没有待处理的质疑或复查。仅在非专注、非休息、非静默时段呈现，每天最多 2 次，同一主题至少间隔 24 小时。'
    : '主动质疑与复查当前已关闭。开启后将依据项目卡与可核对证据在合适时机提示。'}</p></div>`;

  if (item) {
    const decisionOptions = item.topic === 'review'
      ? ['met','missed','dependency','later','wrong']
      : ['adopt','insist','later','wrong'];
    itemHtml = `<div class="debateBox">
      <div class="projectRow"><span class="debateBadge">${esc(topicLabel[item.topic] || item.topic)}</span>
        <small>${item.shown ? '已呈现' : '尚未在首页呈现'} · 已主动追问 ${item.questions}/2 轮</small></div>
      <div class="debateLines">
        <p><b>你的目标：</b>${esc(item.goal)}（例外：${esc(item.exceptions)}）</p>
        <p><b>可核对事实：</b>${esc(item.fact)}</p>
        <p><b>我的判断及代价：</b>${esc(item.advice)}</p>
        <p><b>能改变判断的问题：</b>${esc(item.question)}</p>
      </div>
      <details><summary>看依据</summary>
        <p>${esc(item.basis)}</p>
        <div class="projectRow"><button type="button" id="debateGoEvidence">纠正记录 / 核对证据</button></div>
      </details>
      ${item.turns.length ? `<b>讨论过程 · ${item.turns.length} 轮</b>${item.turns.map((t, i) => renderTurn(t, i, item.id)).join('')}` : ''}
      ${item.questions >= 2 ? '<small>已完成 2 轮主动追问；你仍可主动继续提问，或直接保存本次结论。</small>' : ''}
      <form id="debateReplyForm">
        <b>提出反驳或补充事实</b>
        <label>反驳类型 <select name="kind">${Object.entries(kindLabel).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}</select></label>
        <label>理由与事实（1–300 字）<textarea name="text" required maxlength="300" placeholder="写下新事实、具体阻碍、偏好或反对理由"></textarea></label>
        <div class="projectRow">
          <button type="submit" data-mode="reply">本地规则回应</button>
          <button type="submit" data-mode="replyAI">用本机 AI 辩论</button>
        </div>
        <small>本机 AI 仅接收当前目标、事实与本次反驳，无工具执行权限，不改动任何计划。</small>
      </form>
      <form id="debateCloseForm">
        <b>保存结论与复查</b>
        <div class="projectGrid">
          <label>本次决定 <select name="decision">${decisionOptions.map(k => `<option value="${k}">${decisionLabel[k]}</option>`).join('')}</select></label>
          <label>这条质疑对你有用吗 <select name="rating">${Object.entries(ratingLabel).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}</select></label>
        </div>
        <label id="debateCheckedWrap" hidden><input type="checkbox" name="checked"> 我已核对线下成果、反例和外部依赖</label>
        <label>下次复查时间（选择「稍后」时必填，其他可选）<input type="datetime-local" name="reviewAt"></label>
        <div class="projectRow"><button type="submit" class="primary">保存结论</button></div>
      </form>
    </div>`;
  }

  const logHtml = log?.length ? `<b>近期复查与讨论记录 · ${log.length}</b>${[...log].reverse().map(entry =>
    `<div class="debateLogRow"><div class="projectRow"><b>${esc(topicLabel[entry.topic] || entry.topic)} · ${esc(decisionLabel[entry.decision] || entry.decision)}</b>
      <small>${stamp(entry.at)}</small></div>
      <small>评价：${esc(ratingLabel[entry.rating] || entry.rating)} · ${entry.turns.length} 轮讨论${entry.reviewAt ? ' · 下次复查 ' + stamp(entry.reviewAt) : ''}</small></div>`
  ).join('')}` : '';

  debateBody.innerHTML = settingsHtml + itemHtml + logHtml;
  const closeForm = debateBody.querySelector('#debateCloseForm');
  if (closeForm) syncCloseFormState(closeForm);
  debateDialog.scrollTop = 0;
}

function syncCloseFormState(form) {
  const decision = form.elements.decision.value;
  const checkedWrap = form.querySelector('#debateCheckedWrap');
  if (checkedWrap) checkedWrap.hidden = decision !== 'missed';
  form.elements.reviewAt.required = decision === 'later';
}

async function postDebate(payload) {
  return api('/api/growth/partner/debate',{method:'POST',body:JSON.stringify(payload)});
}

async function syncDebate() {
  if (!debateCard) return;
  if (syncingDebate || debateBusy) {
    pendingSync = true;
    return;
  }
  syncingDebate = true;
  pendingSync = false;
  try {
    const res = await postDebate({action:'read'});
    if (!res.ok) return;
    debate = res;
    renderDebateCard();
    if (debate.active && debate.enabled && debate.item && !debate.item.shown && debate.safe && isDeskVisible()) {
      const ack = await postDebate({action:'shown',day:debate.day,revision:debate.revision,seq:debate.seq,id:debate.item.id});
      if (ack.ok) {
        debate = ack;
        renderDebateCard();
      } else {
        const fresh = await postDebate({action:'read'});
        if (fresh.ok) {
          debate = fresh;
          renderDebateCard();
        } else {
          debateCard.hidden = true;
        }
      }
    }
    if (debateDialog?.open && !debateBusy) renderDebateDialog();
  } catch (error) {
    console.warn('[partner-debate]', error);
  } finally {
    syncingDebate = false;
    if (pendingSync && !debateBusy) {
      pendingSync = false;
      syncDebate();
    }
  }
}

async function debateRequest(action, fields = {}) {
  if (debateBusy) return;
  debateBusy = true;
  debateDialog.setAttribute('aria-busy','true');
  debateBody.inert = true;
  debateError.textContent = '';
  try {
    const payload = action === 'read' ? {action} : {action, day:debate?.day, revision:debate?.revision, seq:debate?.seq, ...fields};
    const res = await postDebate(payload);
    if (!debateDialog.open) return;
    if (!res.ok) throw new Error(res.error || res.msg);
    if (action === 'settings' && !res.retain) ephemeralTurns = {id:res.item?.id || null, items:new Map()};
    if ((action === 'reply' || action === 'replyAI') && res.item && res.detail) {
      if (ephemeralTurns.id !== res.item.id) ephemeralTurns = {id:res.item.id, items:new Map()};
      ephemeralTurns.items.set(res.item.turns.length - 1, res.detail);
    }
    if (action === 'close') ephemeralTurns = {id:null, items:new Map()};
    debate = res;
    renderDebateCard();
    renderDebateDialog();
    if (action === 'settings') showToast(res.enabled ? '已开启副脑质疑与复查' : '已关闭副脑质疑与复查');
    if (action === 'close') {
      showToast('已保存本次结论');
      await refresh();
    }
  } catch (error) {
    debateError.textContent = error.message;
    debateDialog.scrollTop = 0;
  } finally {
    debateBody.inert = false;
    debateBusy = false;
    debateDialog.removeAttribute('aria-busy');
    if (pendingSync) {
      pendingSync = false;
      syncDebate();
    }
  }
}

function openDebateModal() {
  if (debateBusy) return showToast('上次请求尚未结束，请稍候');
  if (deskSettings?.matches(':popover-open')) deskSettings.hidePopover();
  debateBody.replaceChildren();
  debateError.textContent = '';
  debateDialog.showModal();
  debateRequest('read');
}

if (debateOpen) debateOpen.onclick = openDebateModal;
if (debateCard) debateCard.onclick = openDebateModal;
if (debateClose) debateClose.onclick = () => debateDialog.close();
if (debateDialog) {
  debateDialog.onclose = () => {
    debateBody.replaceChildren();
    debateError.textContent = '';
    ephemeralTurns = {id:null, items:new Map()};
    if (debate?.item && !debate.item.shown) syncDebate();
  };
}
if (debateBody) {
  debateBody.onclick = e => {
    if (debateBusy) return;
    if (e.target.id === 'debateOpenProject') {
      debateDialog.close();
      openProject(0);
    } else if (e.target.id === 'debateGoEvidence') {
      debateDialog.close();
      openProject(2);
    }
  };
  debateBody.onchange = e => {
    if (e.target.form?.id === 'debateCloseForm' && e.target.name === 'decision') {
      syncCloseFormState(e.target.form);
    }
  };
  debateBody.onsubmit = e => {
    e.preventDefault();
    if (debateBusy) return;
    const form = e.target;
    if (form.id === 'debateSettingsForm') {
      debateRequest('settings', {enabled:form.elements.enabled.checked, retain:form.elements.retain.checked});
    } else if (form.id === 'debateReplyForm') {
      const mode = e.submitter?.dataset?.mode === 'replyAI' ? 'replyAI' : 'reply';
      debateRequest(mode, {id:debate.item.id, kind:form.elements.kind.value, text:form.elements.text.value});
    } else if (form.id === 'debateCloseForm') {
      const rawAt = form.elements.reviewAt.value.trim();
      const reviewAt = rawAt ? Date.parse(rawAt) : null;
      debateRequest('close', {
        id:debate.item.id,
        decision:form.elements.decision.value,
        rating:form.elements.rating.value,
        reviewAt,
        checked:form.elements.checked.checked,
      });
    }
  };
}

// Phase 3: Home & Tasks live schedule banner (pending proposal or today's swap receipt)
const scheduleCard = document.getElementById('scheduleCard');
const taskScheduleStrip = document.getElementById('taskScheduleStrip');
let syncingSchedule = false;

function renderScheduleSurfaces() {
  const s = schedData;
  const prop = s?.active ? s.proposal : null;
  const latestApplied = s?.active ? [...(s.todayReceipts || [])].reverse().find(r => r.status === 'applied') : null;
  const activeItem = prop || latestApplied;

  const buildHtml = () => {
    if (prop) {
      return `<div class="schedCardHead"><span>待确认 · 计划调整建议</span><span>授权 v${prop.authVersion}</span></div>
        <div class="schedCardText">${esc(prop.summary)}</div>
        <div class="schedActions">
          <button type="button" data-quick-open-sched="1">查看差异并确认</button>
          <button type="button" data-quick-dismiss="${esc(prop.id)}">忽略本次</button>
        </div>`;
    }
    return `<div class="schedCardHead"><span>${latestApplied.auto ? '已按授权自动调整今晚计划' : '已确认调整今日计划'}</span><span>${stamp(latestApplied.appliedAt)}</span></div>
      <div class="schedCardText">${esc(latestApplied.summary)}</div>
      <div class="schedActions">
        <button type="button" data-quick-open-sched="1">查看依据</button>
        ${latestApplied.undo?.canUndo ? `<button type="button" data-quick-undo="${esc(latestApplied.id)}">撤销调整</button>` : ''}
        ${s.auth?.enabled && !s.auth?.revokedAt && s.auth?.pausedDay !== s.day ? '<button type="button" data-quick-pause="1">暂停今天</button>' : ''}
      </div>`;
  };

  for (const el of [scheduleCard, taskScheduleStrip]) {
    if (!el) continue;
    if (!activeItem) {
      el.hidden = true;
      el.replaceChildren();
    } else {
      el.innerHTML = buildHtml();
      el.hidden = false;
    }
  }
}

async function syncSchedule() {
  if (syncingSchedule) return;
  syncingSchedule = true;
  try {
    const res = await postSchedule({action:'read'});
    if (!res.ok) return;
    schedData = res;
    renderScheduleSurfaces();
    if (dialog.open && currentTab === 3 && !busy && data?.active) render(3);
  } catch (error) {
    console.warn('[partner-schedule]', error);
  } finally {
    syncingSchedule = false;
  }
}

async function handleQuickScheduleClick(e) {
  const t = e.target.closest('button');
  if (!t) return;
  if (t.dataset.quickOpenSched) {
    openProject(3);
  } else if (t.dataset.quickUndo) {
    try {
      const res = await postSchedule({action:'undo', day:schedData.day, revision:schedData.revision, seq:schedData.seq, receiptId:t.dataset.quickUndo});
      if (!res.ok) throw new Error(res.error || res.msg);
      schedData = res;
      renderScheduleSurfaces();
      showToast('已恢复原时段安排');
      await refresh();
    } catch (err) {
      showToast(err.message);
      syncSchedule();
    }
  } else if (t.dataset.quickPause) {
    try {
      const res = await postSchedule({action:'pauseToday', day:schedData.day, revision:schedData.revision, seq:schedData.seq});
      if (!res.ok) throw new Error(res.error || res.msg);
      schedData = res;
      renderScheduleSurfaces();
      showToast('今日已暂停自动排程');
    } catch (err) {
      showToast(err.message);
    }
  } else if (t.dataset.quickDismiss) {
    try {
      const res = await postSchedule({action:'dismiss', day:schedData.day, revision:schedData.revision, seq:schedData.seq, proposalId:t.dataset.quickDismiss});
      if (!res.ok) throw new Error(res.error || res.msg);
      schedData = res;
      renderScheduleSurfaces();
      showToast('已忽略本次提案');
    } catch (err) {
      showToast(err.message);
    }
  }
}

if (scheduleCard) scheduleCard.onclick = handleQuickScheduleClick;
if (taskScheduleStrip) taskScheduleStrip.onclick = handleQuickScheduleClick;

window.addEventListener('sg:desk', () => { syncDebate(); syncSchedule(); });
window.addEventListener('sg:reconnected', () => { syncDebate(); syncSchedule(); });
window.addEventListener('sg:pulse', ev => {
  const kind = ev.detail?.kind;
  if (kind === 'debate_changed' || kind === 'session_changed' || kind === 'session_settled') syncDebate();
  if (kind === 'schedule_changed' || kind === 'debate_changed' || kind === 'session_changed' || kind === 'session_settled') {
    syncSchedule();
    if (kind === 'schedule_changed') refresh();
  }
});
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) { syncDebate(); syncSchedule(); }
});
syncDebate();
syncSchedule();
