// This is a manual, local review, not an execution surface. No fetch on import.
const watchAvailability = Object.freeze({
  watch_not_authorized:'手表尚未授权',
  watch_time_unknown:'手表有读数，但无法确认测量时间，本次不采用。同步时间不能代替测量时间。',
  watch_expired:'手表读数已过期，本次不采用。可在手表上手动测量后再试。',
  watch_no_reading:'没有可用的手表读数。可在手表上手动测量后再试。',
  watch_not_configured:'手表未配置或设备不可用，请检查连接。',
  watch_no_signal:'已有近期手表读数，但不足以提出调整建议。'
});

export function watchUnavailableText(code) {
  return typeof code==='string' && Object.hasOwn(watchAvailability,code) ? watchAvailability[code] : '暂时无法核对手表读数。';
}

const captions = Object.freeze({
  ...watchAvailability,
  due_review:'原复习日已到',reserved:'手机已临时预留提醒名额',unavailable:'暂时无法核对提醒条件',coordinator:'协调器',main:'主线',knowledge:'知识练习',memory:'记忆',twin:'时长对照',multimodal:'场景','personal-state':'个人状态',
  review_saved_step:'查看已存下一步',review_shorter_step:'考虑缩小下一步',review_practice:'安排一次练习',review_context:'核对记忆',
  review_scenarios:'比较不同时长',clarify_context:'确认场景',none:'暂不建议行动',
  working:'工作中',quiet:'静默时段',break:'休息中',deep_focus:'正在专注',work_status_unknown:'工作状态未知',
  hourly_limit:'已达上限',cooldown:'冷却中',disabled:'建议已关闭',unknown_context:'缺少上下文',no_step:'没有可用断点',
  invalid_project:'项目已变化',no_fresh_step:'没有近期断点',active_project_step:'当前项目有近期断点',recent_main_step:'主线有近期断点',
  confirmed_context:'找到匹配记忆',no_matches:'未找到匹配记录',no_reliable_data:'缺少可靠数据',insufficient_data:'样本不足',
  compare_scenarios:'可比较不同时长',confirm_context:'场景需要确认',reading:'阅读',coding:'编程',spreadsheet:'表格',
  no_adjustment:'不建议调整',offer_shorter_step:'可以先试更小一步',first_probe:'先独立尝试一次',
  without_aid:'去掉提示再试一次',retry:'复盘错误后再试',repeat:'换一道同类题复测',delayed_transfer:'间隔至少一天后换陌生可比样例',
  maintain:'保留练习，按原计划复习',no_practice:'缺少练习记录',rest_day_respected:'休息日',attention_veto:'暂时不打扰',
  deep_focus_protection:'专注保护',consecutive_decline_cooldown:'连续跳过后冷却',advisor_stage_quiet_default:'静默保护',
  workingMemory:'短期',episodic:'经历',semantic:'知识',procedural:'方法',stage:'阶段',
  user_stated:'本人记录',observed:'观察',ai_inferred:'推测',unknown:'未知',steady:'保持当前节奏',ease:'适当减量',
  ai_hint:'提示',ai_generated:'代做',ai_collab:'协作',independent:'自报独立',
});
const label = k => Object.hasOwn(captions,k) ? captions[k] : '暂不可用';
const percent = p => Number.isFinite(p) && p >= 0 && p <= 1 ? (p * 100).toFixed(0) + '%' : '暂无估计';
const escape = s => String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const btn = (key,text) => `<button type="button" class="simple-btn-soft" data-review-act="${key}">${text}</button>`;
const options = (items) => items.map(([k,v]) => `<option value="${escape(k)}">${escape(v)}</option>`).join('');
const section = (title,body,open='') => `<details name="sg-review" ${open} style="padding:12px 0;border-top:1px solid var(--hairline-strong)"><summary style="cursor:pointer;font-weight:600">${title}</summary>${body}</details>`;

// The current policy is not evidence a notification was attempted. Show only
// allowlisted, process-local outcomes, never arbitrary backend text or IDs.
export function dispatchMessage(dispatch) {
  const missing='暂时无法读取提醒回执，不能据此判断是否发出。';
  if (dispatch?.scope !== 'process' || !Array.isArray(dispatch.receipts) || dispatch.receipts.length > 4) return missing;
  if (!dispatch.receipts.length) return '本次运行暂无提醒回执。';
  const names={evolution:'策略建议',proactive:'主动建议',notifier:'系统提醒',phone:'手机学习提醒'};
  const channels={sse:'界面通道',inbox:'本机收件箱',phone:'手机通道'};
  const vetoes=['quiet','working','work_status_unknown','break','deep_focus','hourly_limit','cooldown','disabled','attention_veto','reserved','unavailable'];
  const seen=new Set(), lines=[];
  for (const item of dispatch.receipts) {
    const {source,channel,status,reason}=item || {};
    if (typeof source!=='string' || typeof channel!=='string' || typeof status!=='string' ||
        !Object.hasOwn(names,source) || !Object.hasOwn(channels,channel) || seen.has(source)) return missing;
    if ((source==='phone') !== (channel==='phone')) return missing;
    seen.add(source);
    const outcomes={
      duplicate:'重复提醒，已跳过',no_receiver:'没有可用接收端',failed:'写入失败',
      channel_accepted:channel==='sse'?'通道已接受写入':'已存入收件箱'
    };
    let result;
    if (status==='veto' && vetoes.includes(reason)) result='未发出：'+label(reason);
    else if (source==='phone' && status===reason && status==='reserved') result='临时预留，尚未确认发送';
    else if (source==='phone' && status===reason && status==='expired') result='预留已过期，发送状态未知';
    else if (source==='phone' && status===reason && status==='failed') result='手机报告发送失败';
    else if (source==='phone' && status===reason && status==='channel_accepted') result='手机报告通道已接受，不代表已读';
    else if (status===reason && Object.hasOwn(outcomes,status)) result=outcomes[status];
    else return missing;
    lines.push(names[source]+' · '+channels[channel]+'：'+result);
  }
  return lines.join('\n');
}

export function phoneBudgetMessage(policy) {
  if (policy?.unavailable || typeof policy?.mobileOptIn !== 'boolean') return '无法确认电脑端共享设置。';
  if (!policy.mobileOptIn) return '电脑端共享已关闭。';
  const reservation = policy.reserved===1 ? '本次读取时已预留 1 次，已从剩余次数中扣除。' :
    policy.reserved===0 ? '本次读取时没有预留。' : '暂时无法确认预留。';
  return '电脑端允许共享，不代表手机已连接或启用。'+reservation;
}

export function confirmedBudget(policy,submitted) {
  if (!policy || policy.unavailable || !Number.isSafeInteger(submitted?.revision) || policy.revision!==submitted.revision+1) return false;
  return ['hourlyLimit','cooldownMin','workMode','dailyOptIn','mobileOptIn'].every(key=>
    !Object.hasOwn(submitted,key) || submitted[key]===policy[key]);
}

function priorityLines({arbitration:a,decision:d}) {
  const unknown=['无法核对练习计划和主线，本次不排优先级。'];
  if (!Array.isArray(a?.candidates) || a.candidates.length!==2) return unknown;
  const main=a.candidates.find(c=>c?.source==='main')?.status;
  const practice=a.candidates.find(c=>c?.source==='knowledge')?.status;
  const state={future:'练习计划还没到时间',stale:'练习依据已变化，原计划需重新核对',
    unconfirmed:'没有已确认的练习计划',unavailable:'暂时无法核对练习计划',held:'练习建议暂缓'};
  if (!main || !practice) return unknown;
  const review=d.outcome==='proposal' && d.permission==='review_only';
  if (a.selected==='knowledge' && practice==='selected' && review && d.source==='knowledge' &&
      d.nextAction==='review_practice' && d.reason==='confirmed_due' && ['deferred','missing','stale','unavailable'].includes(main)) {
    return ['优先看练习：你确认的计划已到时间，见“技能、前置要求与复测”。',
      ...(main==='deferred'?['主线断点仍在主界面，本次排在练习之后。']:main==='unavailable'?['主线断点暂时无法核对。']:[])];
  }
  if (!Object.hasOwn(state,practice)) return unknown;
  if (a.selected==='main' && main==='selected' && review) {
    if (d.source==='personal-state' && d.nextAction==='review_shorter_step') {
      return ['主线有近期断点。结合本次状态，建议把下一步缩小一点。',state[practice]+'。'];
    }
    if (d.source==='main' && d.nextAction==='review_saved_step') {
      return ['优先看主线：主界面有近期保存的下一步。',state[practice]+'。'];
    }
  }
  if (a.selected==='none' && !['deferred','selected'].includes(main)) {
    if (d.outcome==='hold' && d.nextAction==='none') {
      if (main==='unavailable' && d.reason==='unavailable') return ['暂时无法核对主线，本次不排优先级。'];
      if ((d.attentionVeto && d.reason===d.attentionVeto) || main==='held') return ['本次暂缓：'+label(d.reason)+'。'];
      return [state[practice]+'。'+(main==='missing' || main==='stale'?'主线没有可用的近期断点。':'本次暂不排序。')];
    }
    if (review && !['knowledge','main'].includes(d.source)) return [label(d.nextAction)+' · '+label(d.source)+'：'+label(d.reason),state[practice]+'。'];
  }
  return unknown;
}

export function reviewMessage(result,withPractice=false) {
  const d=result.decision;
  const headline=withPractice?priorityLines(result):[label(d.nextAction)+' · '+label(d.source)+'：'+label(d.reason)];
  const evidence=result.evidence.filter(e=>e.status!=='not_requested' && (!withPractice || e.source!=='knowledge')).map(e=>{
    if (withPractice && ['offer_shorter_step','compare_scenarios','clarify_context'].includes(e.reason)) {
      return label(e.source)+'：'+(e.reason==='clarify_context'?'场景不确定':'已参考');
    }
    return label(e.source)+'：'+label(e.reason);
  });
  const notice=d.attentionVeto && (!withPractice || d.reason!==d.attentionVeto)?
    '当前限制主动提醒：'+label(d.attentionVeto) : withPractice?'仅本次复盘，不改计划或复习日。':'仍需手动确认，不会代执行';
  return [...headline,notice,...evidence].join('\n');
}

const when = value => new Date(value).toLocaleString();
export function actionReceiptLines(items) {
  const actions={confirm:'已保存计划',postpone:'计划已延期',withdraw:'已撤回计划'};
  const validTime=t=>Number.isSafeInteger(t) && t>0 && t<=8640000000000000;
  if (!Array.isArray(items) || items.length>120) throw new Error('unavailable');
  return items.map(item=>{
    const timer=item?.source==='timer' && item.reason==='queued_step' && item.action==='start';
    const plan=item?.source==='knowledge' && item.reason==='practice_plan' &&
      typeof item.action==='string' && Object.hasOwn(actions,item.action);
    const uncertain=timer && item.status==='uncertain';
    const recovered=timer && item.status==='verified_started' && item.recovery==='check_timer' &&
      validTime(item.atMs) && validTime(item.expiresAtMs) && item.atMs<item.expiresAtMs;
    if ((!plan && !timer) || item.permission!=='explicit' || item.risk!=='local' ||
        (!uncertain && !recovered && item.status!=='verified') || (!validTime(item.atMs) && !(uncertain && item.atMs===null))) {
      throw new Error('unavailable');
    }
    const time=item.atMs===null?'时间未知':when(item.atMs);
    const timerStatus=uncertain?'待核实：启动结果未确认。没有可核对的记录不代表未启动，请先查看主界面计时，勿重复启动。':
      recovered?'已核对启动记录 · 5 分钟计时':'已启动 5 分钟计时';
    const change=timer ? '来自待行动 · '+timerStatus :
      '来自练习建议 · '+actions[item.action];
    return time+' · 本机手动确认\n'+change;
  });
}

export function proposalMessage(p,name) {
  const source=p.useArtifacts?'自报练习及已授权的关联成果':'仅自报练习';
  const certainty=p.uncertainty==='no_independent_data'?'缺少独立练习记录':p.uncertainty==='limited'?'样本较少':'仅为模型估计';
  return [(p.prerequisite?'目标的前置条件尚未满足，先练':'建议练习')+'「'+name+'」：'+label(p.reason),
    source+'：独立 '+p.evidence.independent+' 次，辅助 '+p.evidence.aided+' 次。'+certainty+'，不代表能力。',
    '建议时间：'+when(p.dueAt)+'。原 FSRS 复习日：'+(p.evidence.nextRecallAt?when(p.evidence.nextRecallAt):'暂无可用日期')+'。'].join('\n');
}

export function planRequest(decision,record,proposal,date,now=Date.now()) {
  const plan=record?.plan;
  if (!Number.isSafeInteger(record?.revision)) throw new Error('conflict');
  const base={action:'plan',decision,revision:record.revision};
  if (decision==='withdraw' && plan?.proposalId) return {...base,proposalId:plan.proposalId};
  if (!proposal?.canConfirm || !proposal.proposalId || typeof proposal.useArtifacts!=='boolean' ||
      !['confirm','postpone'].includes(decision) ||
      (decision==='postpone' && (plan?.proposalId!==proposal.proposalId || plan.status!=='confirmed'))) throw new Error('conflict');
  if (date && decision==='confirm') {
    const time=Date.parse(date);
    if (!Number.isFinite(time) || time<Math.max(now,Date.parse(proposal.dueAt)) || time>now+30*86400000) throw new Error('date');
    base.dueAt=new Date(time).toISOString();
  }
  return {...base,proposalId:proposal.proposalId,useArtifacts:proposal.useArtifacts};
}

export function tutorRequest(action,session,ids=[],external='') {
  if (action==='start') return {action};
  if (!session?.token || !Number.isSafeInteger(session.revision)) throw new Error('conflict');
  const {token,revision}=session;
  const practice=session.stage==='practice';
  const allowed={submit:(practice || session.stage==='transfer') && session.canSubmit,
    hint:practice && session.attempts===1 && session.correct===false && session.external===false && session.canHint,
    solution:practice && session.attempts>=2 && session.correct===false && session.canSolution,
    transfer:practice && (session.correct===true || session.attempts>=2) && session.canTransfer,end:true};
  if (!Object.hasOwn(allowed,action) || allowed[action]!==true) throw new Error('conflict');
  if (action!=='submit') return {action,token,revision};
  if (!ids.length || new Set(ids).size!==ids.length || !ids.every(id=>session.fixture.rows.some(r=>r.id===id))) throw new Error('rows');
  if (!['yes','no'].includes(external)) throw new Error('assistance');
  return {action,token,revision,ids,external:external==='yes'};
}

export function tutorSummary(stage,result) {
  const stageName=stage==='practice'?'初试':stage==='delayed'?'延迟复测':'换题';
  if (typeof result?.correct!=='boolean') return stageName+'：未提交';
  return stageName+'：'+(result.correct?'所选行与规则一致':'所选行与规则不一致')+
    ' · 应用内提示或解法：'+(result.helped?'已查看':'未查看')+
    ' · 外部协助（自报）：'+(result.external===true?'有':result.external===false?'无':'未知');
}

export function delayedRequest(action,state,tutor,ids=[],help='') {
  const body={action:'delayed-'+action,delayedConsent:true};
  if (action==='status') return body;
  if (!Number.isSafeInteger(state?.delayedRevision)) throw new Error('conflict');
  body.delayedRevision=state.delayedRevision;
  if (action==='enroll' && state.status==='none' && tutor?.stage==='done') {
    return {...body,token:tutor.token,revision:tutor.revision};
  }
  if (action==='launch' && state.status==='due') return body;
  if (action==='clear' && state.status!=='none') return body;
  if (action!=='submit' || state.status!=='active') throw new Error('conflict');
  if (!ids.length || new Set(ids).size!==ids.length || !ids.every(id=>state.fixture.rows.some(r=>r.id===id))) throw new Error('rows');
  if (!['yes','no'].includes(help)) throw new Error('assistance');
  return {...body,ids,external:help==='yes'};
}

const memoryStatus={
  active:'在有效期内，可参与本机联合复盘，不代表本次已采用',
  inferred:'未确认的推测，默认不用于联合复盘',
  expired:'已过期，不再参与复盘',
  scheduled:'尚未生效，目前不参与复盘',
  disabled:'已停用，不参与本机复盘；记录仍保留',
};
const memoryPrompts={
  disable:'停用这一条本机记忆？它将不再参与本机搜索与联合复盘。只停用，不删除记录；不改旧库、其他功能或备份。',
  correct:'将改写的内容保存为本人更正？保留原版本历史，之后按新内容检索。',
  forget:'移除本机这条记忆及其更正链？旧库和备份不受影响。',
};

function memoryAllows(m,key) {
  if (!m || m.legacy!==false || typeof m.id!=='string' || !m.id || !/^[0-9a-f]{64}$/.test(m.token) ||
      !Object.hasOwn(memoryStatus,m.status) || m.status==='disabled') return false;
  if (key==='disable') return m.canDisable===true;
  if (!['active','inferred'].includes(m.status)) return false;
  return key==='correct'?m.canCorrect===true:key==='forget' && m.canForget===true;
}

export function memoryChange(key,m,summary='') {
  if (!memoryAllows(m,key)) throw new Error('conflict');
  const body={action:key,id:m.id,token:m.token,confirmed:true};
  if (key==='correct') {
    body.summary=summary.trim();
    if (!body.summary || body.summary===m.summary || body.summary.length>320) throw new Error('summary');
  }
  return body;
}

export function memoryRow(m,i,review) {
  const type=m.type==='working'?'短期':label(m.type);
  const origin=review?(m.legacy?'旧库来源 · ':'本机时序记录 · '):'';
  const details=review && Object.hasOwn(memoryStatus,m.status)?memoryStatus[m.status]:'';
  const controls=[];
  if (review && m.legacy && m.status!=='disabled') controls.push('<small>旧库迁移项只读，须在原记忆处处理。</small>');
  if (review && memoryAllows(m,'disable')) controls.push(btn('disable','不再采用此条'));
  if (review && memoryAllows(m,'correct')) {
    controls.push('<label>更正为 <input maxlength="320" value="'+escape(m.summary)+'"></label>',btn('correct','保存更正'));
  }
  if (review && memoryAllows(m,'forget')) controls.push(btn('forget','遗忘此条及更正链'));
  const date=t=>Number.isFinite(Date.parse(t))?when(t):'时间未知';
  const summary=m.status==='disabled'?'摘要已隐藏':escape(m.summary);
  return '<div data-row="'+i+'" style="padding:8px 0;overflow-wrap:anywhere"><strong>'+summary+'</strong><br><small>'+
    origin+type+' · '+label(m.provenance)+' · '+date(m.validFrom)+' 起，'+
    (m.expiresAt===null?'未设到期日':date(m.expiresAt)+' 到期')+'</small>'+
    (details?'<p>'+details+'</p>':'')+controls.join(' ')+'</div>';
}

const ruleName='按数值大于或等于阈值选行';
function hasExample(s) {
  return s?.status==='done' && s.correct===true && s.external===false;
}

export function exampleRequest(action,s,example) {
  if (!hasExample(s) || !Number.isSafeInteger(s.delayedRevision)) throw new Error('conflict');
  const body={action:'delayed-'+action,delayedConsent:true,evidenceConsent:true,delayedRevision:s.delayedRevision};
  if (action==='evidence') return body;
  if (example?.skillId!=='row_gte_threshold' || example.skillName!==ruleName ||
      example.delayedRevision!==s.delayedRevision || !/^[a-f0-9]{32}$/.test(example.binding) ||
      !((action==='archive' && example.status==='eligible') || (action==='withdraw' && example.status==='archived'))) {
    throw new Error('conflict');
  }
  return {...body,binding:example.binding};
}

export function exampleBody(r) {
  if (r?.stage!=='evidence' || r.skillId!=='row_gte_threshold' || r.skillName!==ruleName) throw new Error('unavailable');
  if (r.status==='expired') return '已过登记期限，无法新增证据。不改变本次结果。';
  if (!['eligible','archived'].includes(r.status)) return '无法核实本次题目来源，不能保存证据。这不代表答错。';
  if (!Number.isFinite(Date.parse(r.submittedAt))) throw new Error('unavailable');
  const detail='<p>'+ruleName+' · '+when(r.submittedAt)+'<br>单个陌生样例选行正确。无外援为本人自报，不代表掌握。</p>';
  if (r.status==='eligible') return detail+btn('delayed-archive','保存这条本机技能证据');
  if (!Number.isFinite(Date.parse(r.archivedAt))) throw new Error('unavailable');
  return detail+'已于 '+when(r.archivedAt)+' 保存。'+btn('delayed-withdraw','撤回技能证据，保留复测');
}

export function delayedBody(s,canEnroll) {
  if (s.status==='none') return canEnroll?btn('delayed-enroll','确认登记延迟复测'):'暂无登记。完成即时换题后可选。';
  const parts=[];
  if (s.status==='done') {
    parts.push('<p>'+tutorSummary('delayed',s)+'。仅说明本次新题的结果，不代表独立掌握。</p>');
    if (hasExample(s)) {
      parts.push('<small>登记后 14 天内可另存为单个陌生样例的证据，外援情况为自报。不改复习安排、技能估计或积分。已有证据到期后仍可查阅、撤回。</small>',
        btn('delayed-evidence','查看本机技能证据或保存资格'),'<div data-example></div>');
    } else {
      parts.push('<p>不能保存技能证据：需本次选行正确且明确自报无外援。缺少信息不算答错。</p>');
    }
    parts.push('<p>本机只留一条复测。登记新题前须清除旧复测，已保存的对应证据也会删除。</p>');
  } else if (s.status==='expired') {
    parts.push('<p>已过期，未提交不算答错，不能保存技能证据。</p>');
  } else {
    parts.push('<p>可作答：'+when(s.dueAt)+' 至 '+when(s.expiresAt)+'（不含截止时刻）。</p>');
    if (s.status==='waiting') parts.push('还没到时间，请到时再读取。');
    else if (s.status==='due') parts.push(btn('delayed-launch','开始延迟复测'));
    else if (s.status==='active') {
      const f=s.fixture;
      parts.push('<p>无提示，仅一次。选出「'+escape(f.field)+'」大于或等于 '+escape(f.threshold)+' 的全部行。</p>',
        answerFields(f,'delayed'),btn('delayed-submit','提交并保存本次结果'));
    } else throw new Error('unavailable');
  }
  parts.push(btn('delayed-clear',s.status==='done'||s.status==='expired'?'清除延迟复测记录':'撤回延迟复测'));
  return parts.join(' ');
}

function answerFields(f,prefix) {
  return '<fieldset><legend>可多选，至少一行</legend>'+f.rows.map(row=>
      '<label style="display:inline-block;padding:6px"><input data-'+prefix+'-row type="checkbox" value="'+escape(row.id)+'"> '+escape(row.id)+'：'+escape(row.value)+'</label>').join('')+
      '</fieldset><p><label>本题是否借助他人或其他工具？ <select data-'+prefix+'-help><option value="">请选择</option><option value="no">没有</option><option value="yes">有</option></select></label></p>';
}

function tutorBody(s) {
  if (!s) return btn('tutor-start','开始或继续一次练习');
  const practice=s.stage==='practice', done=s.stage==='done';
  const parts=[];
  if (!practice) parts.push('<p>'+tutorSummary('practice',s.practice)+'</p>');
  if (!done) {
    const f=s.fixture;
    parts.push('<strong>'+(practice?'初试 · 最多两次不同答案':'换题 · 无提示，仅一次')+'</strong>',
      '<p>按行号选出「'+escape(f.field)+'」大于或等于 '+escape(f.threshold)+' 的全部行。</p>');
  }
  if (practice && !s.canSubmit) parts.push('<p>'+s.fixture.rows.map(r=>escape(r.id)+'：'+escape(r.value)).join(' · ')+'</p>');
  if (s.attempts>0) parts.push('<p>'+tutorSummary(s.stage,s)+'</p>');
  if (practice && s.hint) parts.push('<p>提示：'+escape(s.hint)+'</p>');
  if (practice && s.attempts>=2 && s.solution) parts.push('<p>解法：'+escape(s.solution)+'</p>');
  if (!done && s.canSubmit) {
    parts.push(answerFields(s.fixture,'tutor'),
      btn('tutor-submit',practice && s.attempts?'提交不同答案':practice?'提交初试':'提交换题结果'));
  }
  if (practice && s.canHint && s.attempts===1 && s.external===false && !s.correct) parts.push(btn('tutor-hint','看一次提示'));
  if (practice && s.canSolution && s.attempts>=2 && !s.correct) parts.push(btn('tutor-solution','查看解法'));
  if (practice && s.canTransfer && (s.correct || s.attempts>=2)) parts.push(btn('tutor-transfer','换个场景试一次'));
  if (done) parts.push('<p>只说明这两道题的选行结果，不代表已独立掌握。可在结束前读取下方延迟复测状态，再决定是否登记。</p>');
  parts.push('<small>本轮有效至 '+when(s.expiresAt)+'</small>');
  parts.push(btn('tutor-end','结束并清除即时练习'));
  return parts.join(' ');
}

export function recallMessage(r) {
  const fields=['retained','expected','eligible','warmup','excluded','holdout','holdoutCards','holdoutDays'];
  if (r?.ok!==true || r.source!=='ts-fsrs@6.0.1' || r.scheduleChanged!==false || r.recommendSwitch!==false ||
      fields.some(k=>!Number.isSafeInteger(r[k]) || r[k]<0) || !Number.isFinite(r.coverage) ||
      r.coverage<0 || r.coverage>1) throw new Error('unavailable');
  const lines=[
    '按时间回放同一批记录。只用历史完整的卡片，首次用于初始化；按 UTC 日期留出最后约四分之一检验。',
    `已保留 ${r.retained} 条，按次数应有 ${r.expected} 条 · 完整记录覆盖 ${r.expected?percent(r.coverage):'暂无'}（含初始化 ${r.warmup} 条）`,
    `可评 ${r.eligible} 条，检验样本 ${r.holdout} 条 · ${r.holdoutCards} 张卡 · ${r.holdoutDays} 天`,
    '当前 FSRS-6 ｜ 实验 exp-subday-v1 ｜ 上游 FSRS-7（ts-fsrs@6.0.1）',
  ];
  const reasons={coverage:'完整记录覆盖不足',samples:'检验样本、卡片或日期不足',outcomes:'两类结果样本不足'};
  if (r.status==='insufficient') {
    lines.push((Object.hasOwn(reasons,r.reason)?reasons[r.reason]:'样本不足')+'，不判断哪种模型更准。');
  } else {
    if (r.status!=='ready' || r.reason!=='ready' || r.coverage<0.8 || r.holdout<30 ||
        r.holdoutCards<5 || r.holdoutDays<3 || r.holdout>r.retained) throw new Error('unavailable');
    lines.push('预测误差（越低越好） · Log Loss / Brier');
    for (const [key,name] of [['fsrs6','FSRS-6'],['expSubday','exp-subday-v1'],['fsrs7','FSRS-7']]) {
      const m=r.metrics?.[key];
      if (!Number.isFinite(m?.logLoss) || m.logLoss<0 || !Number.isFinite(m.brier) || m.brier<0 || m.brier>1) throw new Error('unavailable');
      lines.push(name+'：'+m.logLoss.toFixed(4)+' / '+m.brier.toFixed(4));
    }
    lines.push('差异很小时不分高下。历史误差不能说明换模型后会学得更好。');
  }
  lines.push('结果来自自评（评分 ≥ 2 算记得），不改变复习安排。');
  return lines.join('\n');
}

export function practiceMessage(result) {
  const c = result.calibration;
  const next = result.skills.find(s => s.id === result.nextPractice.skillId);
  const lines = [`${result.nextPractice.prerequisite ? '先练前置技能' : '下一步'}：${next.name} · ${label(result.nextPractice.reason)}`];
  for (const s of result.skills) {
    const e = s.evidence;
    lines.push(`${s.name}：自报独立通过 ${e.passed}/${e.independent}，有辅助 ${e.aided}，未知 ${e.unknown}，延迟迁移尝试 ${e.delayedTransfer}。下次同类答对概率（实验）：${percent(s.retrievalProbability)}。FSRS 原复习日：${s.nextRecallAt?.slice(0,10) || '无关联日期'}`);
  }
  lines.push(`按时间留出 ${c.heldOutCount} 条；冷启动未评分 ${c.coldStartCount} 条。`+
    (c.status === 'insufficient' ? '样本不足，不下结论。' : `对数损失（越低越好）：BKT ${c.model.logLoss}，整体通过率基线 ${c.baseline.logLoss}。`));
  return lines.join('\n');
}

export function imagePermissions(ambiguous,context,safe,ocr,vision) {
  if (ambiguous!==true || context!=='unknown' || safe!==true || ocr!==true) throw new Error('png');
  return {consent:true,mime:'image/png',ocrConsent:true,visionConsent:vision===true};
}

export function sceneMessage(r) {
  const source=r.source==='metadata'?'手选场景（仅所选类别）':r.source==='ocr'?'Windows 本机 OCR':
    r.source==='image' && ['ambiguous','unavailable'].includes(r.ocrStatus)?
      (r.ocrStatus==='unavailable'?'OCR 不可用':'OCR 未判明')+'，改用本机 Ollama 视觉模型':null;
  const tips={spreadsheet:'表格。试着找一条容易遗漏的边界规则。',coding:'代码。试着用一个例子解释逻辑。',
    reading:'阅读。试着用自己的话概括一个观点。',unknown:'无法判断，可手动选择场景。'};
  if (!source || !Object.hasOwn(tips,r.label)) return '场景来源未确认，暂不判断。';
  return source+' · '+(r.label==='unknown'?'':'可能是')+tips[r.label];
}

const groupName=group=>group==='study'?'学习':group==='project'?'项目':'未分类';
const outcomes={finished:'按时完成',unfinished:'未按时完成',unknown:'结果不确定',withdrawn:'撤回本次'};

const effortLabels={easy:'轻松',moderate:'适中',hard:'吃力'};

export function effortMessage(log) {
  const c=log.effortCounts;
  if (!c) throw new Error('unconfirmed');
  const lines=[`自报感受 ${c.rated} 条：轻松 ${c.easy} · 适中 ${c.moderate} · 吃力 ${c.hard}。明确结果但未填感受 ${c.missing} 条。`];
  for (const s of log.scenarios) {
    const e=s.effort;
    if (e?.coverage==null) continue;
    const supported=e.status==='sufficient' && !e.reason && Number.isFinite(e.estimate) &&
      Array.isArray(e.uncertainty) && e.uncertainty.length===2 && e.uncertainty.every(Number.isFinite);
    const detail=supported?'已填中自报吃力占比 '+percent(e.estimate)+'（约 95% 区间 '+e.uncertainty.map(percent).join(' 至 ')+'）':
      e.reason==='poor_holdout'?'未通过后期样本检验，暂不估计':'证据不足，暂不估计';
    lines.push(groupName(s.group)+' '+s.minutes+' 分钟 · 已填 '+e.sampleCount+' 条 · 覆盖 '+percent(e.coverage)+' · '+detail);
  }
  lines.push('覆盖以全部已结计划为分母，包括不确定和撤回。仅描述自选填写的感受，不能归因于时长。');
  return lines.join('\n');
}

export function completionRequest(action,log,group,minutes,effort='') {
  if (action==='effort') return {action:'completion-list',effortConsent:true};
  if (action==='list') return {action:'completion-list'};
  if (!Number.isSafeInteger(log?.revision) || log.scope!=='declared_plan_completion') throw new Error('conflict');
  const {revision,pending}=log;
  if (action==='clear-effort') return {action:'completion-clear-effort',revision,effortConsent:true};
  if (action==='clear') return {action:'completion-clear',revision};
  if (action==='plan') {
    if (pending || ![15,25,35].includes(minutes) || !['study','project'].includes(group)) throw new Error('intent');
    return {action:'completion-plan',revision,minutes,group};
  }
  if (!Object.hasOwn(outcomes,action) || !pending?.id ||
    (['finished','unfinished'].includes(action) && pending.canReport!==true)) throw new Error('conflict');
  const req={action:'completion-outcome',revision,id:pending.id,outcome:action};
  if (effort && ['finished','unfinished'].includes(action)) {
    if (!Object.hasOwn(effortLabels,effort)) throw new Error('invalid');
    return {...req,effort,effortConsent:true};
  }
  return req;
}

export function completionMessage(log) {
  const c=log.counts;
  const lines=[`按时 ${c.finished} · 未按时 ${c.unfinished} · 不确定 ${c.unknown}（含逾期未报 ${c.unreported}）· 撤回 ${c.withdrawn} · 待报告 ${c.pending}`];
  const reasons={low_coverage:'报告覆盖不足',one_sided:'结果只有一类',poor_holdout:'未通过后期样本检验'};
  for (const s of log.scenarios) {
    if (!s.sampleCount && s.coverage==null) continue;
    const valid=s.status==='sufficient' && !s.reason && Number.isFinite(s.estimate) &&
      Array.isArray(s.uncertainty) && s.uncertainty.length===2 && s.uncertainty.every(Number.isFinite);
    const note=valid?'历史按时比例 '+percent(s.estimate)+'（约 95% 区间 '+s.uncertainty.map(percent).join(' 至 ')+'）':
      Object.hasOwn(reasons,s.reason)?reasons[s.reason]:'样本不足';
    lines.push(groupName(s.group)+' '+s.minutes+' 分钟 · 已报告 '+s.sampleCount+' 条 · 覆盖 '+percent(s.coverage)+' · '+note);
  }
  lines.push('覆盖仅看已结记录中有明确结果的占比。区间不校正选择性报告。');
  return lines.join('\n');
}

export function scenarioMessage(r) {
  return [r.summary, ...r.scenarios.map(s => `${s.minutes} 分钟 · ${s.sampleCount} 条 · ${s.status === 'sufficient' && !s.reason ? percent(s.estimate) : '证据不足'}${r.sampleCount ? ' · 匹配覆盖 '+percent(s.coverage) : ''}`),r.assumptions].join('\n');
}

export function reviewRequest(sources) {
  return Object.keys(sources).length ? ['evidence/review',{sources,consent:true}] : ['review'];
}

export function sharedSources(selected) {
  const sources = {};
  if (selected.includes('knowledge')) sources.knowledge = { consent:true,action:'review' };
  if (selected.includes('memory')) sources.memory = { consent:true,action:'search' };
  if (selected.includes('twin')) sources.twin = { consent:true };
  return sources;
}

export function openDecisionReview() {
  if (document.querySelector('[data-growth-review]')) return;
  const box = document.createElement('dialog');
  box.dataset.growthReview = '';
  box.setAttribute('aria-label','成长建议复盘');
  box.style.cssText = 'width:min(560px,90vw);max-height:86vh;overflow:auto;padding:20px;border-radius:16px;border:1px solid var(--hairline-strong);background:var(--surface);color:var(--ink);line-height:1.7;overflow-wrap:anywhere';
  box.innerHTML = `
    <div class="simple-card-head"><strong>成长建议复盘</strong><button class="simple-link-btn" type="button" data-close autofocus>关闭</button></div>
    <p class="simple-card-sub">由你选择本次参考的信息。只给建议，不改计划、发奖励或启动任务。</p>
    <p role="status" data-status></p>
    ${section('建议来源与打扰限制', `
      <p data-decision></p>
      <div>本次另参考：<label><input type="checkbox" value="memory" data-source>本机记忆</label>
      <label><input type="checkbox" value="knowledge" data-source>已存练习（核对到期计划与主线优先顺序）</label>
      <label><input type="checkbox" value="twin" data-source>主线历史</label>
      <label><input type="checkbox" value="multimodal" data-source>下方手选场景（不含图片）</label>
      <label><input type="checkbox" value="personal-state" data-source>下方本人自报（不含手表）</label>
      <label><input type="checkbox" data-include-watch>仅本次合并本人自报和已授权手表的近期信号</label> ${btn('combine','重新分析')}</div>
      <div class="simple-card-sub">
        <strong>最近提醒回执</strong>
        <div data-dispatch>等待读取回执…</div>
        <small>仅在本次运行中按来源各留最新一条，最多四条。关闭预览或重启后清空。通道接受写入不代表你已看到或已读。</small>
      </div>
      <p data-budget></p>
      <fieldset data-policy disabled>
        <label>每小时最多 <input type="number" min="0" max="4" data-limit style="width:4em"> 次</label>
        <label>间隔 <input type="number" min="0" max="120" data-gap style="width:5em"> 分钟</label>
        <select data-work aria-label="工作状态"><option value="unknown">未知</option><option value="working">工作中</option><option value="off_work">非工作（8 小时）</option></select>
        <div data-mobile-box hidden>
          <label><input type="checkbox" data-mobile>与手机共享普通学习提醒次数和冷却时间</label>
          <div class="simple-card-sub" data-mobile-status></div>
          <small>需局域网配对，并在手机开启“与电脑共享学习提醒额度”。手机未开启时沿用原提醒；已开启但未获许可时不发。关闭预览会撤销电脑端共享，已发许可可能短时有效。不影响手表、安全提醒或使用时长额度。</small>
        </div>
        <div data-daily-box hidden><label><input type="checkbox" data-daily>本机只统计今天发出的普通主动提醒次数（不存内容，不代表已读，不含手动回执和紧急消息；从开启起统计，关闭统计或预览会清空）</label>
          <small data-count></small></div>
        ${btn('budget','保存打扰限制')}
      </fieldset>
      <small>未知或工作中不主动打扰。保存非工作状态会重新计算 8 小时。</small> ${btn('refresh','读取当前限制')}`,'open')}
    ${section('本机行动回执', `
      <p>点击后只读本机回执；如有待核实的关联操作，会核对本机计时历史，不会重新启动或停止计时。计时最多 100 条，显示至对应步骤过期；练习计划最多 20 条。</p>
      ${btn('receipts','读取并核对本机行动回执')}
      <p data-receipts role="status"></p>
      <details data-older hidden><summary>查看其余回执</summary><p data-rest></p></details>
      <small>已启动不等于正在计时或已完成。历史回执不覆盖所有手动计时或旧记录，请回主界面核对任务和计时，计时中可点“停止计时”；尚未启动的项目在“本机待行动”暂停或取消。</small>
      <p><small>计划变更不代表完成练习。到“技能、前置要求与复测”读取本机技能与练习，可撤回当前计划，不删除学习记录。</small></p>`)}
    ${section('本机记忆', `
      <p>仅管理本机时序记忆，旧库迁移项只读。短期记忆默认 24 小时。更正保留历史。停用不是永久删除，不清理备份；若要移除本机时序记录及其更正链，请在停用前选择遗忘。</p>
      <select data-type aria-label="记忆类型"><option value="working">短期</option><option value="episodic">经历</option><option value="semantic">知识</option><option value="procedural">方法</option><option value="stage">阶段</option></select>
      <input data-summary maxlength="320" placeholder="手动输入摘要，勿填敏感信息"> ${btn('remember','保存记忆')}
      <p><input data-query maxlength="100" placeholder="关键词，留空查近期"> ${btn('search','搜索记忆')}</p>
      <p>${btn('inspect-memory','查看来源与状态（含推测）')} 按摘要关键词筛选，留空看近期 20 条。推测默认不参与联合复盘。</p>
      <p role="status" data-memory-note></p><div data-results></div>`)}
    ${section('技能、前置要求与复测', `
      <p>自报结果只用于估计下次同类练习表现，不认证能力，不调整复习日。</p>
      <details style="margin-bottom:12px">
        <summary>选行练习 · 先试再看提示</summary>
        <p>两张虚构表格，不读你的文件。初试答对即可换题；首次未答对且未借助外部帮助时可看提示。两次不同答案都未答对才可看解法。</p>
        <small>即时练习只在本机服务保留 15 分钟，关窗口不等于结束。每题只要有一次自报外部协助就标为有。不计分，不改计划或复习日。</small>
        <div data-tutor>${btn('tutor-start','开始或继续一次练习')}</div>
        <p role="status" data-tutor-note></p>
        <p><strong>延迟复测（可选）</strong> · 登记满 24 小时可做新题，满 14 天过期。不提醒，不改计划、复习日、能力估计或奖励。</p>
        <small>每轮仅可登记一次。本机仅留一条：时间、开题后暂存的出题种子，提交后保留结果与协助自报，不存所选行。结束即时练习或关闭预览不会删除；重新开启后可撤回或清除，保留版本号。未做或撤回不算答错。</small>
        <p>${btn('delayed-status','读取本机延迟复测状态')}</p>
        <div data-delayed></div>
        <p role="status" data-delayed-note></p>
      </details>
      <details style="margin-bottom:12px">
        <summary>回忆预测对照（只读）</summary>
        <p>本次只比较本机回忆历史，以成果标识、复测次数和最后复测时间核对完整性。不上传记录，不改复习日或模型。</p>
        ${btn('recall','本次比较回忆预测')}
        <p data-recall-report role="status"></p>
      </details>
      ${btn('list','读取本机技能与练习')}
      <div data-skills hidden>
        <p><input data-name maxlength="60" placeholder="技能名，如区间判断"> <label>前置 <select data-requires></select></label>
        ${btn('add','保存新技能')}</p>
        <p><label>当前目标 <select data-skill></select></label> ${btn('remove','移除技能及记录')}</p>
        <p><select data-help aria-label="辅助方式"><option value="unknown">辅助未知</option><option value="independent">自报独立</option><option value="ai_hint">使用提示</option><option value="ai_collab">协作</option><option value="ai_generated">代做</option></select>
        <label><input type="checkbox" data-transfer>陌生、可比的新场景</label>
        ${btn('pass','记录通过')}${btn('miss','记录未通过')}</p>
        <p><label>历史结果 <select data-past></select></label>${btn('remove-event','删除选中记录')}</p>
        <p><label><input type="checkbox" data-use>本次参考关联成果的延迟复测与复习日</label></p>
        <input data-ref placeholder="可选：本机成果 ID" maxlength="64"> ${btn('link','关联成果')} ${btn('unlink','解除本技能所有关联')}
        <p>${btn('practice','查看练习建议与校准')} ${btn('clear','清空技能和练习')}</p>
        <p data-plan-current></p>
        <span data-withdraw hidden>${btn('withdraw','撤回计划')}</span>
        ${btn('preview-plan','核对已保存目标的练习计划')}
        <small>本机仅保留一项。修改技能或记录会清除旧计划。不会创建任务、发送提醒或更改 FSRS 复习日。</small>
        <p data-proposal></p>
        <div data-confirm hidden>
          <label>练习时间 <input type="datetime-local" data-date></label>
          <small>可留空采用建议时间；自选时间不早于建议时间且在未来 30 天内。</small>
          ${btn('confirm','确认加入练习计划')}
        </div>
        <span data-postpone hidden>${btn('postpone','推迟一天')}</span>
        <p data-report></p>
      </div>`)}
    ${section('时长对照', `
      <p><strong>已完成主线的产出</strong> · 在已完成的主线里，有多少由你确认产出？按预计时长分组，不是完成率。</p>
      ${btn('compare','比较主线时长')}<p data-scenarios></p>
      <p><strong>自报按时完成</strong> · 先登记打算用多久，再回来报告是否按时完成。一次一项，本机保留最近 240 条，可清空，不启动计时、不建任务、不提醒、不评分。</p>
      ${btn('log-list','读取或刷新完成记录')}
      <div data-log hidden>
        <div data-intent>
          <label>类别 <select data-group><option value="">请选择</option><option value="study">学习</option><option value="project">项目</option></select></label>
          <label>计划时长 <select data-minutes><option value="">请选择</option><option value="15">15 分钟</option><option value="25">25 分钟</option><option value="35">35 分钟</option></select></label>
          ${btn('log-plan','登记从现在起的计划')}
        </div>
        <div data-awaiting hidden>
          <p data-deadline></p>
          <div data-outcome hidden>
            <p><label>本次感受（可选） <select data-effort><option value="">跳过，不记录</option><option value="easy">轻松</option><option value="moderate">适中</option><option value="hard">吃力</option></select></label>
            <small>仅随明确的按时或未按时结果一起确认，不影响完成统计。</small></p>
            ${btn('log-finished','按时完成')} ${btn('log-unfinished','未按时完成')}</div>
          ${btn('log-unknown','结果不确定')} ${btn('log-withdrawn','撤回本次')}
        </div>
        <p data-coverage></p>
        <small>比较同类、同计划时长的自报结果，不测实际用时。历史关联不代表改变时长就能改善表现。待报告、不确定或撤回都不算未完成。</small>
        <p>${btn('log-effort','本次查看费力程度')} ${btn('log-clear-effort','仅清除感受')}</p>
        <small>感受单独保存在本机，仅主动查看时汇总，不自动调整计划。清除不影响已有的系统备份。</small>
        <p data-effort-summary hidden></p>
        <p>${btn('log-clear','清空本机完成记录')}</p>
      </div>`)}
    ${section('手动提供场景或图片', `
      <p>只分析你选的类别，不截屏。新版图片分析须授权本机 OCR，也可以不发图片。</p>
      <select data-context aria-label="场景"><option value="unknown">不确定</option><option value="sheet">表格</option><option value="editor">编辑器</option><option value="article">文章</option></select>
      ${btn('context','仅分析场景')}<p data-scene></p>
      <div data-photo hidden>
        <small>仅限无附加信息的 RGB(A) 8 位非交错 PNG，≤96 KiB、单边≤2048、总计≤100 万像素。需 Windows OCR 和已安装的识别语言。</small>
        <p><input type="file" data-png accept="image/png"></p>
        <label><input type="checkbox" data-safe>确认图片不含敏感信息</label><br>
        <label><input type="checkbox" data-ocr>仅此一次将所选图片交给本机服务做文字识别（OCR）</label>
        <fieldset data-fallback disabled>
          <label><input type="checkbox" data-vision>仅当 OCR 不可用或无法判断时，允许本机 Ollama 视觉模型分析这张图</label>
          <small>可选，需已配置视觉模型并停用云端。</small>
        </fieldset>
        ${btn('image','本机分析这张图片')} ${btn('reset-image','取消并清空')}
      </div>`)}
    ${section('当前状态（可选）', `
      <p>不用于健康判断。自报单独不足以判断。需选择本人状态、单次授权，才会读取近期手表信号。</p>
      <p data-watch-config>手表默认关闭。如需使用：在托盘选择“打开数据目录”，将 config.json 顶层 personalState 中的 watchOptIn 设为 true 后重启；关闭改回 false。</p>
      <select data-hint aria-label="本人状态"><option value="">不提供自报</option><option value="ease">想减轻负担</option><option value="steady">维持节奏</option></select>
      ${btn('manual','仅看手动预览')} ${btn('device','本次参考已授权手表')}<p data-state></p>`)}
  `;
  document.body.appendChild(box);
  const el = key => box.querySelector('[data-'+key+']');
  const text = (key,s) => { el(key).style.whiteSpace='pre-line'; el(key).textContent=s; };
  let busy=false, policy=null, record=null, hits=[];
  function personal(mode) {
    const hint=el('hint').value;
    if (!hint) throw new Error('hint');
    return {mode,signals:[{source:'self',kind:'self_report',hint,atMs:Date.now(),authorized:true,confidence:0.8}]};
  }
  const consented = (lane,payload) => request('evidence/'+lane,{...payload,consent:true});
  async function request(route,payload) {
    const res = await fetch('/api/growth/decision-'+route,{
      cache:'no-store',mode:'same-origin',redirect:'error',signal:AbortSignal.timeout(route.endsWith('multimodal-image') ? 60000 : 6000),
      ...(payload ? {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)} : {})
    });
    const result=await res.json();
    if (!box.open) throw new Error('closed');
    if (route==='evidence/personal-state' && payload?.mode==='device' && res.status===503 &&
        result?.ok===false && result.error==='unavailable') {
      return result;
    }
    if (!res.ok || result?.ok !== true) throw new Error(res.status === 403 ? 'disabled' : result?.error || 'unavailable');
    return result;
  }
  function display(r,withPractice=false) {
    policy=r.attention;
    el('watch-config').hidden=policy.watchOptIn===true;
    text('decision',reviewMessage(r,withPractice));
    text('dispatch',dispatchMessage(r.dispatch));
    text('budget',`近一小时已用 ${policy.used} 次，还可用 ${policy.remaining} 次；冷却剩余 ${policy.cooldownRemainingSec} 秒。`);
    el('mobile-box').hidden=typeof policy.mobileOptIn!=='boolean';
    el('mobile').checked=policy.mobileOptIn===true;
    text('mobile-status',phoneBudgetMessage(policy));
    el('daily-box').hidden=typeof policy.dailyOptIn!=='boolean';
    el('daily').checked=policy.dailyOptIn===true;
    text('count',policy.dailyOptIn && Number.isInteger(policy.dailyEmitted)?'今日已发 '+policy.dailyEmitted+' 次':'');
    el('limit').value=policy.hourlyLimit;
    el('gap').value=policy.cooldownMin;
    el('work').value=policy.workMode;
    el('policy').disabled=Boolean(policy.unavailable);
  }
  function memoryRows(items,review=false) {
    hits=review?items:[];
    el('results').innerHTML=items.map((m,i)=>memoryRow(m,i,review)).join('') || '暂无匹配记忆';
  }
  function invalidateReview() {
    text('decision','记忆可能已变化，上次建议已清除。需要时请重新复盘。');
  }
  async function changeMemory(key,target) {
    const row=target.closest('[data-row]'), item=hits[Number(row.dataset.row)];
    const body=memoryChange(key,item,row.querySelector('input')?.value);
    const warning=memoryPrompts[key];
    if (!window.confirm(warning)) return;
    const result=await consented('memory',body);
    if (key==='disable' && result.disabled!==true) throw new Error('unavailable');
    invalidateReview();
    row.replaceChildren();
    row.textContent=key==='correct'?'已保存更正。':key==='forget'?'已移除这条时序记忆及更正链。':'已停用，并未永久删除。';
    text('memory-note','需要最新状态时，请再次查看来源与状态。');
  }
  let proposal=null;
  function resetProposal() {
    proposal=null;
    text('proposal','');
    el('confirm').hidden=el('postpone').hidden=true;
  }
  function showPlan() {
    const p=record.plan;
    el('withdraw').hidden=!p;
    text('plan-current',p ? (p.status==='postponed'?'已延期':'已计划')+'：'+
      (record.skills.find(s=>s.id===p.skillId)?.name || '待核对')+' · '+when(p.dueAt)+'（上次保存）' : '暂无已保存计划。');
  }
  async function previewPlan(useArtifacts) {
    resetProposal();
    if (record.targetId!==el('skill').value && record.skills.length) throw new Error('target');
    if (!record.skills.length) throw new Error('select');
    const r=await consented('knowledge',{action:'review',useArtifacts});
    if (r.revision!==record.revision) throw new Error('conflict');
    const p=r.proposal, skill=record.skills.find(s=>s.id===p?.skillId);
    if (!skill || !p.canConfirm || (p.useArtifacts && !useArtifacts)) throw new Error('unavailable');
    proposal=p;
    record.plan=r.plan;
    const same=!r.planStale && r.plan?.proposalId===p.proposalId;
    text('proposal',(r.planStale?'旧计划的依据有变化或未获授权，请重新核对后确认或撤回。\n':'')+
      proposalMessage(p,skill.name));
    el('postpone').hidden=!same || r.plan.status!=='confirmed';
    el('confirm').hidden=same;
    showPlan();
  }
  async function changePlan(decision) {
    if (decision==='confirm' && !el('date').checkValidity()) throw new Error('date');
    const request=planRequest(decision,record,proposal,el('date').value);
    const target=decision==='confirm'?proposal:record.plan;
    const skill=record.skills.find(s=>s.id===target.skillId);
    const action=decision==='withdraw'?'撤回':decision==='postpone'?'推迟一天':record.plan?'替换旧计划，改为':'保存';
    if (!skill || !window.confirm(action+'「'+skill.name+'」'+(decision==='confirm'?' · '+when(request.dueAt||target.dueAt):'')+'？仅更新本机练习计划。')) return;
    const r=await consented('knowledge',request);
    if (r.scheduleChanged!==false || !Number.isSafeInteger(r.revision) || r.revision<=record.revision ||
      (decision==='withdraw'?r.plan!==null:r.plan?.proposalId!==request.proposalId ||
        r.plan.status!==(decision==='confirm'?'confirmed':'postponed'))) throw new Error('unconfirmed');
    record.revision=r.revision;
    record.plan=r.plan;
    resetProposal();
    el('date').value='';
    showPlan();
    text('status',decision==='withdraw'?'已撤回本机练习计划。':'已保存本机练习计划。');
  }
  function selectedSkill() {
    const skill=record.skills.find(s=>s.id===el('skill').value);
    if (!skill) throw new Error('select');
    return skill;
  }
  function history() {
    resetProposal();
    showPlan();
    const events=record.events.filter(e=>e.skillId===el('skill').value).reverse();
    el('past').innerHTML=options(events.map(e=>[e.id,new Date(e.atMs).toLocaleString()+' · '+label(e.assistanceLevel)+(e.passed?' · 通过':' · 未通过')]));
    text('report','');
  }
  function drawSkills() {
    el('skills').hidden=false;
    const skills=record.skills.map(s=>[s.id,s.name]);
    el('skill').innerHTML=options(skills);
    el('skill').value=record.targetId || '';
    el('requires').innerHTML=options([['','无'],...skills]);
    history();
  }
  function payload(copy) {
    return {skills:copy.skills,events:copy.events,targetId:copy.targetId};
  }
  async function knowledge(action) {
    const useArtifacts=el('use').checked;
    if (action==='preview-plan') return previewPlan(useArtifacts);
    if (['withdraw','confirm','postpone'].includes(action)) return changePlan(action);
    if (action==='list') {
      record=await consented('knowledge',{action});
      drawSkills();
      return;
    }
    if (action==='clear') {
      if (!window.confirm('清空本机技能图、全部练习记录和练习计划？原成果不会删除。')) return;
      const r=await consented('knowledge',{action,revision:record.revision});
      record={revision:r.revision,skills:[],events:[],targetId:null};
      drawSkills();
      return;
    }
    const copy=structuredClone(record);
    if (action==='add') {
      const name=el('name').value.trim();
      if (!name || copy.skills.some(s=>s.name===name)) throw new Error('name');
      copy.targetId=crypto.randomUUID();
      copy.skills.push({id:copy.targetId,name,requires:el('requires').value ? [el('requires').value] : [],artifactIds:[]});
    } else {
      const id=selectedSkill().id;
      copy.targetId=id;
      const skill=copy.skills.find(s=>s.id===id);
      if (action==='practice') {
        const result=await consented('knowledge',{action:'review',...payload(copy),useArtifacts});
        text('report',practiceMessage(result));
        return;
      } else if (action==='remove') {
        if (copy.skills.length===1) return knowledge('clear');
        if (!window.confirm('移除此技能、前置关联和该技能下的练习记录？')) return;
        copy.skills=copy.skills.filter(s=>s.id!==id);
        for (const s of copy.skills) s.requires=s.requires.filter(key=>key!==id);
        copy.events=copy.events.filter(e=>e.skillId!==id);
        copy.targetId=copy.skills[0].id;
      } else if (action==='remove-event') {
        if (!el('past').value || !window.confirm('删除选中记录？之后可重新填写。')) return;
        copy.events=copy.events.filter(e=>e.id!==el('past').value);
      } else if (action==='link') {
        if (!el('ref').value || !useArtifacts) throw new Error('reference');
        skill.artifactIds.push(el('ref').value.trim());
      } else if (action==='unlink') skill.artifactIds=[];
      else if (action==='pass' || action==='miss') {
        const transfer=el('transfer').checked;
        copy.events.push({skillId:id,id:crypto.randomUUID(),atMs:Date.now(),passed:action==='pass',
          assistanceLevel:el('help').value,...(transfer ? {kind:'transfer',comparable:true,unfamiliar:true}:{kind:'retrieval'})});
      } else throw new Error('invalid');
    }
    if (copy.skills.some(s=>s.artifactIds.length) && !useArtifacts) throw new Error('reference');
    if (record.plan && !window.confirm('保存这项修改会清除原练习计划。继续吗？')) return;
    const r=await consented('knowledge',{action:'save',revision:copy.revision,...payload(copy),useArtifacts});
    if (record.plan) text('status','已保存修改并清除原练习计划，请重新核对后再加入。');
    record={...copy,revision:r.revision,plan:null};
    el('name').value=el('ref').value='';
    el('transfer').checked=false;
    el('help').value='unknown';
    drawSkills();
    text('report',practiceMessage(r));
  }
  let log=null;
  async function completion(action) {
    const req=completionRequest(action,log,el('group').value,Number(el('minutes').value),el('effort').value);
    const p=log?.pending;
    if (action==='plan' && !window.confirm('从现在起计划用 '+req.minutes+' 分钟进行'+groupName(req.group)+'？仅登记意向，不启动计时。')) return;
    if (action==='clear-effort' && !window.confirm('仅清除本机所有感受记录？保留计划和完成结果。')) return;
    if (action==='clear' && !window.confirm('清空全部自报完成记录、感受和待报告计划？不删除主线和产出。')) return;
    const rating=req.effort?'同时保存感受「'+effortLabels[req.effort]+'」。':'不记录感受。';
    if (req.outcome && !window.confirm(groupName(p.group)+' '+p.minutes+' 分钟 · '+when(p.plannedAt)+'：确认「'+outcomes[action]+'」？'+rating+'提交后不能改填。')) return;
    const reading=req.action==='completion-list';
    el('effort').value='';
    el('effort-summary').hidden=true;
    text('effort-summary','');
    const result=await consented('twin',req);
    if (result.scope!=='declared_plan_completion' || !Number.isSafeInteger(result.revision) ||
        (!reading && result.revision!==req.revision+1)) throw new Error('unconfirmed');
    log=result;
    const pending=log.pending;
    el('intent').hidden=!!pending;
    el('awaiting').hidden=!pending;
    el('outcome').hidden=pending?.canReport!==true;
    if (pending) {
      text('deadline',groupName(pending.group)+' · '+pending.minutes+' 分钟，从 '+when(pending.plannedAt)+' 开始。'+
        '请在 '+when(pending.dueAt)+' 至 '+when(pending.reportUntil)+' 之间刷新并报告是否按时完成。逾期未报按不确定处理。');
    }
    text('coverage',completionMessage(log));
    el('log').hidden=false;
    if (action==='effort') {
      text('effort-summary',effortMessage(log));
      el('effort-summary').hidden=false;
    }
    if (!reading) {
      el('group').value=el('minutes').value='';
      text('status',action==='clear-effort'?'已清除感受，完成记录保留。':action==='clear'?'已清空自报完成记录。':action==='plan'?'已登记意向，未启动计时。':'已记录：'+outcomes[action]+'。');
    }
  }
  let delayed=null, enrolledToken=null, example=null;
  async function runExample(action) {
    const body=exampleRequest(action,delayed,example);
    if (action==='archive' && !window.confirm('保存「'+ruleName+'」的单个陌生样例证据？无外援仅为自报。证据随本机复测一起保存，清除复测时一并删除。')) return;
    if (action==='withdraw' && !window.confirm('仅撤回这条技能证据？延迟复测的结果和自报仍保留。')) return;
    const r=await consented('tutor',body);
    if (!Number.isSafeInteger(r.delayedRevision) || r.delayedRevision<delayed.delayedRevision ||
        (action==='archive' && r.status!=='archived') ||
        (action==='withdraw' && !['eligible','expired'].includes(r.status))) throw new Error('unavailable');
    el('example').innerHTML=exampleBody(r);
    delayed.delayedRevision=r.delayedRevision;
    example=r;
    text('delayed-note',action==='withdraw'?'已撤回证据，保留本次复测结果。':'');
  }
  async function runDelayed(action) {
    if (['evidence','archive','withdraw'].includes(action)) return runExample(action);
    const ids=[...el('delayed').querySelectorAll('[data-delayed-row]:checked')].map(n=>n.value);
    const body=delayedRequest(action,delayed,tutor,ids,el('delayed-help')?.value);
    if (action==='clear' && !window.confirm('清除本机这条延迟复测及其结果？如有对应技能证据，也会一并删除。不会改动即时练习。')) return;
    if (action==='submit' && !window.confirm('确认提交？这道新题只能答一次，本机保存是否答对与外部协助自报。')) return;
    const result=await consented('tutor',body);
    if (result.stage!=='delayed') throw new Error('unavailable');
    if (action==='enroll') enrolledToken=body.token;
    delayed=result;
    example=null;
    el('delayed').innerHTML=delayedBody(result,tutor?.stage==='done' && tutor.token!==enrolledToken && action==='status');
    text('delayed-note',action==='clear'?'已清除延迟复测。':'');
  }
  let tutor=null;
  async function runTutor(action) {
    const ids=[...el('tutor').querySelectorAll('[data-tutor-row]:checked')].map(n=>n.value);
    const help=el('tutor-help')?.value;
    const body=tutorRequest(action,tutor,ids,help);
    const result=await consented('tutor',body);
    if (action==='end' ? result.stage!=='ended' : !['practice','transfer','done'].includes(result.stage)) throw new Error('unavailable');
    tutor=result.stage==='ended'?null:result;
    el('tutor').innerHTML=tutorBody(tutor);
    if (delayed?.status==='none') text('delayed','请重新读取本机延迟复测状态。');
    if (action==='hint') {
      for (const input of el('tutor').querySelectorAll('[data-tutor-row]')) input.checked=ids.includes(input.value);
      if (help) el('tutor-help').value=help;
    }
    text('tutor-note',!tutor?'本次练习已清除。':'');
  }
  async function perform(key,target) {
    if (key.startsWith('delayed-')) return runDelayed(key.slice(8));
    if (key.startsWith('tutor-')) return runTutor(key.slice(6));
    if (key==='recall') {
      text('recall-report','正在比较本机记录…');
      text('recall-report',recallMessage(await consented('recall-comparison',{action:'compare'})));
      return;
    }
    if (key==='receipts') {
      el('older').hidden=true;
      el('older').open=false;
      text('rest','');
      text('receipts','正在读取…');
      const lines=actionReceiptLines((await consented('receipts',{})).items);
      text('receipts',lines.slice(0,6).join('\n\n') || '暂无可显示的行动回执，不能据此判断计时是否启动。');
      text('rest',lines.slice(6).join('\n\n'));
      el('older').hidden=lines.length<=6;
      return;
    }
    if (key.startsWith('log-')) return completion(key.slice(4));
    if (key==='refresh') {
      display(await request('review'));
    } else if (key==='combine') {
      const selected=[...box.querySelectorAll('[data-source]:checked')].map(i=>i.value);
      const sources=sharedSources(selected);
      if (selected.includes('multimodal')) sources.multimodal={consent:true,manual:true,sensitive:false,context:el('context').value};
      const watch=el('include-watch').checked;
      el('include-watch').checked=false;
      if (watch || selected.includes('personal-state')) sources['personal-state']={consent:true,...personal(watch ? 'device' : 'manual_preview')};
      display(await request(...reviewRequest(sources)),Object.hasOwn(sources,'knowledge'));
    } else if (key==='budget') {
      if (!policy || !el('limit').checkValidity() || !el('gap').checkValidity()) throw new Error('invalid');
      const submitted={revision:policy.revision,hourlyLimit:el('limit').valueAsNumber,
        cooldownMin:el('gap').valueAsNumber,workMode:el('work').value,
        ...(typeof policy.mobileOptIn==='boolean'?{mobileOptIn:el('mobile').checked}:{}),
        ...(typeof policy.dailyOptIn==='boolean'?{dailyOptIn:el('daily').checked}:{})};
      const next = await request('attention',submitted);
      if (!confirmedBudget(next.attention,submitted)) throw new Error('unconfirmed');
      display(next);
      text('status','已保存本机打扰限制。');
    } else if (key==='search' || key==='inspect-memory') {
      const review=key==='inspect-memory';
      const body=review?{action:'review',limit:20}:{action:'search'};
      const result=await consented('memory',{...body,query:el('query').value.trim()});
      memoryRows(result.items,review);
      text('memory-note',review?(result.hasMore?'仅列出最近 20 条，可输入更具体的关键词。':'状态以本次读取为准。'):'如需更正或停用，请查看来源与状态。');
    } else if (key==='remember') {
      const result=await consented('memory',{action:key,type:el('type').value,summary:el('summary').value.trim()});
      invalidateReview();
      memoryRows([result.item]);
      text('memory-note','已保存。如需更正或停用，请查看来源与状态。');
      el('summary').value='';
    } else if (Object.hasOwn(memoryPrompts,key)) {
      await changeMemory(key,target);
    } else if (key==='compare') {
      text('scenarios','');
      text('scenarios',scenarioMessage(await consented('twin',{})));
    } else if (key==='reset-image') {
      resetImage();
    } else if (key==='context') {
      resetImage();
      text('scene','');
      const context=el('context').value;
      const r=await consented('multimodal',{manual:true,sensitive:false,context});
      text('scene',sceneMessage(r));
      el('photo').hidden=!(context==='unknown' && r.source==='metadata' && r.label==='unknown');
    } else if (key==='image') {
      const file=el('png').files?.[0];
      const image=imagePermissions(!el('photo').hidden,el('context').value,el('safe').checked,el('ocr').checked,el('vision').checked);
      if (!file || file.type!=='image/png' || !file.size || file.size>98304) throw new Error('png');
      resetImage();
      text('scene','');
      const bytes=new Uint8Array(await file.arrayBuffer());
      if (!box.open) { bytes.fill(0); return; }
      let binary='';
      for (const byte of bytes) binary+=String.fromCharCode(byte);
      bytes.fill(0);
      image.base64=btoa(binary);
      binary='';
      const r=await consented('multimodal-image',{manual:true,sensitive:false,context:'unknown',image});
      text('scene',sceneMessage(r));
    } else if (key==='device' || key==='manual') {
      text('state','');
      const result=await consented('personal-state',personal(key==='device'?'device':'manual_preview'));
      if (!result.ok) {
        text('state',watchUnavailableText(result.availability));
        return;
      }
      text('state',(result.inputMode==='device'?'设备参考':'手动预览')+'：'+label(result.state)+
        (result.adviceAllowed ? '。仅供参考。' : '。当前不做调整，请核对工作状态、静默时段和数据可用性。'));
    } else await knowledge(key);
  }
  async function handle(key,target) {
    if (busy) return;
    busy=true;
    text('status','正在核对…');
    const inputs=[...box.querySelectorAll('button:not([data-close]),input,select')].filter(n=>!n.disabled);
    for (const control of inputs) control.disabled=true;
    try {
      await perform(key,target);
      if (el('status').textContent==='正在核对…') text('status','');
    } catch (error) {
      if (!box.open) return;
      if ((Object.hasOwn(memoryPrompts,key) || ['inspect-memory','search','remember'].includes(key)) && error.message!=='disabled') {
        if (error.message==='summary') text('memory-note','请填入与原文不同的新摘要。');
        else {
          invalidateReview();
          hits=[];
          el('results').querySelectorAll('button').forEach(n=>n.remove());
          text('memory-note',error.message==='conflict'?'记录已变化或过期，未覆盖。请重新查看来源与状态。':'暂时无法核实，以下如有内容为旧快照。请重新查看来源与状态。');
        }
        text('status','');
        return;
      }
      if (key.startsWith('delayed-') && error.message!=='disabled') {
        if (error.message==='rows') text('delayed-note','请至少选择一行。');
        else if (error.message==='assistance') text('delayed-note','请说明是否借助外部帮助。');
        else {
          delayed=null;
          example=null;
          text('delayed','');
          text('delayed-note',error.message==='conflict'?'状态已变、操作重复或练习已过期，请重新读取复测状态核对。':'暂时无法确认结果，请先重新读取，不要重复提交。');
        }
        return;
      }
      if (key.startsWith('tutor-') && error.message!=='disabled') {
        const notices={rows:'请至少选择一行。',assistance:'请先说明是否借助外部帮助。',invalid:'请检查选行和协助情况。',
          conflict:'答案重复、练习状态已变化或已过期。可换一个答案，或重新核对本次练习。'};
        text('tutor-note',Object.hasOwn(notices,error.message)?notices[error.message]:'暂时无法核对练习结果，请稍后再试。');
        if (tutor && !['rows','assistance','invalid'].includes(error.message)) {
          el('tutor-note').insertAdjacentHTML('beforeend',' '+btn('tutor-start','读取当前练习或过期后新开'));
        }
        text('status','');
        return;
      }
      if (key==='recall' && error.message!=='disabled') {
        text('recall-report','暂时无法核对本机回忆记录，不作比较。');
        text('status','');
        return;
      }
      if (key==='receipts' && error.message!=='disabled') {
        text('receipts','暂时无法核对回执，不代表计时未启动。请先查看主界面计时，勿重复启动。');
        text('status','');
        return;
      }
      if (key.startsWith('log-') && error.message!=='intent') {
        log=null;
        el('log').hidden=true;
        text('coverage','');
      }
      if (key==='image') resetImage();
      if (['refresh','combine','budget'].includes(key)) {
        text('dispatch',dispatchMessage(null));
        text('decision','暂时无法核对此次建议，请重新读取。');
      }
      if (key==='budget' || key==='refresh') {
        el('policy').disabled=true;
        text('mobile-status','当前设置未确认，请重新读取。');
      }
      if (['confirm','postpone','withdraw','preview-plan'].includes(key) && error.message!=='date') {
        resetProposal();
        if (['unavailable','unconfirmed','conflict'].includes(error.message)) {
          text('plan-current','计划尚未核对，请重新读取本机技能与练习，再核对计划。');
          el('withdraw').hidden=true;
        }
      }
      if (error.message==='disabled') {
        box.querySelectorAll('details').forEach(item=>item.remove());
      }
      const errors={intent:'请选择类别与计划时长。',date:'请填写不早于建议时间的未来 30 天内时间，或留空。',target:'请切回已保存目标，或重新读取本机技能与练习。',disabled:'预览已关闭。请重新打开设置。',invalid:'输入不符合要求，请检查后再试。',
        conflict:'记录或设置有变化，未覆盖。请重新读取。',name:'请填写不重复的技能名。',hint:'请先选择本人状态。',
        reference:'关联成果需有效 ID 并勾选本次授权。',select:'请先添加技能。',png:'请先核对不确定场景，选择合规 PNG，确认非敏感并授权 OCR。'};
      const fallback=key==='device'?'手表未授权或近期信号不可用。':key==='image'?'本机 OCR 或所选视觉模型不可用，未确认场景。':'暂时无法确认结果，请重新读取。';
      text('status',key==='image' && error.message==='invalid' ? '图片格式或附加信息不符合要求，请选择符合限制的 PNG。' :
        Object.hasOwn(errors,error.message)?errors[error.message]:fallback);
      el('status').scrollIntoView({block:'nearest'});
    } finally {
      for (const control of inputs) control.disabled=false;
      busy=false;
    }
  }
  el('mobile').onchange=()=>text('mobile-status',policy?.mobileOptIn===el('mobile').checked ?
    phoneBudgetMessage(policy) : '尚未保存。点击“保存打扰限制”后生效。');
  el('include-watch').onchange=()=>{ if (el('include-watch').checked) box.querySelector('[value="personal-state"]').checked=false; };
  box.querySelector('[value="personal-state"]').onchange=()=>{el('include-watch').checked=false;};
  function resetImage(clear=true) {
    if (clear) {
      el('photo').hidden=true;
      el('png').value='';
    }
    el('safe').checked=el('ocr').checked=el('vision').checked=false;
    el('fallback').disabled=true;
  }
  el('context').onchange=()=>{resetImage();text('scene','');};
  el('png').onchange=()=>resetImage(false);
  el('ocr').onchange=()=>{
    el('vision').checked=false;
    el('fallback').disabled=!el('ocr').checked;
  };
  el('skill').onchange=history;
  el('use').onchange=resetProposal;
  el('close').onclick=()=>box.close();
  box.onclose=()=>{resetImage();box.remove();};
  box.onclick=e=>{
    const target=e.target.closest('[data-review-act]');
    if (target?.isConnected && !target.disabled) handle(target.dataset.reviewAct,target);
  };
  box.showModal();
  handle('refresh');
}
