import test from 'node:test';
import assert from 'node:assert/strict';
import { memoryChange, memoryRow, exampleRequest, exampleBody, delayedRequest, delayedBody, tutorRequest, tutorSummary, recallMessage, actionReceiptLines, watchUnavailableText, effortMessage, completionRequest, completionMessage, reviewRequest, sceneMessage, imagePermissions, planRequest, proposalMessage, phoneBudgetMessage, confirmedBudget, dispatchMessage, sharedSources, reviewMessage, scenarioMessage, practiceMessage } from './ui-modules/decision-review-ui.mjs';
import { knowledgeAction } from './knowledge-tracking.mjs';

test('combined review excludes unselected sources, device, image and note contents',()=>{
  assert.deepEqual(sharedSources([]),{});
  assert.deepEqual(sharedSources(['memory','knowledge','image','device']),{
    memory:{consent:true,action:'search'},knowledge:{consent:true,action:'review'}
  });
  const text=reviewMessage({decision:{source:'main',reason:'active_project_step',nextAction:'review_saved_step',attentionVeto:'working'},
    evidence:[{source:'memory',status:'available',reason:'confirmed_context',summary:'private note'},{source:'twin',status:'not_requested'}]});
  assert.match(text,/主线.*断点/);
  assert.match(text,/工作中/);
  assert.doesNotMatch(text,/private note|时长对照/);
});

test('knowledge and scenario displays suppress false zero probabilities on insufficient evidence',()=>{
  const empty=knowledgeAction({getJson:(_,v)=>v},{consent:true,action:'review',targetId:'test',skills:[{id:'test'}]});
  const text=practiceMessage(empty);
  assert.match(text,/暂无估计/);
  assert.match(text,/样本不足/);
  assert.doesNotMatch(text,/%/);
  const scenarios=scenarioMessage({summary:'时长比较',assumptions:'仅供参考',scenarios:[
    {minutes:15,status:'insufficient_data',estimate:null,sampleCount:2},{minutes:25,status:'sufficient',estimate:.7,sampleCount:100}
  ]});
  assert.match(scenarios,/15 分钟 · 2 条 · 证据不足/);
  assert.match(scenarios,/25 分钟 · 100 条 · 70%/);
});

test('reminder receipts distinguish veto, delivery, duplicate and missing; no private text or synthetic read status',()=>{
  const item={source:'evolution',channel:'sse',status:'veto',reason:'quiet',title:'private-title',path:'private-path'};
  const show=(...receipts)=>dispatchMessage({scope:'process',receipts});
  const rows=show(item,{source:'proactive',channel:'sse',status:'channel_accepted',reason:'channel_accepted'},
    {source:'notifier',channel:'inbox',status:'channel_accepted',reason:'channel_accepted'});
  assert.match(rows,/静默时段/);
  assert.match(rows,/通道已接受写入/);
  assert.match(rows,/已存入收件箱/);
  assert.doesNotMatch(rows,/已读|已看到|完成|private/);
  for (const [status,pattern] of [['duplicate',/重复/],['no_receiver',/没有可用接收端/],['failed',/写入失败/]]) {
    assert.match(show({...item,status,reason:status}),pattern);
  }
  assert.match(show(),/暂无提醒回执/);
  for (const s of [dispatchMessage(null),show(item,item),show({...item,reason:'private'}),
    show({...item,source:'constructor'}),show({...item,channel:'private'}),show({...item,status:'channel_accepted'})]) {
    assert.match(s,/无法读取/);
    assert.doesNotMatch(s,/private|已接受/);
  }
});

test('phone budget acknowledgement requires exact revision and explicit intent; no inferred connection',()=>{
  const submitted={revision:11,hourlyLimit:2,cooldownMin:15,workMode:'working',dailyOptIn:false,mobileOptIn:true};
  const policy={...submitted,revision:12,reserved:1};
  assert.ok(confirmedBudget(policy,submitted));
  for (const mismatch of [{revision:11},{revision:13},{mobileOptIn:undefined},{mobileOptIn:false},{unavailable:true}]) {
    assert.equal(confirmedBudget({...policy,...mismatch},submitted),false);
  }
  assert.match(phoneBudgetMessage(policy),/不代表手机已连接.*已预留 1 次/);
  assert.match(phoneBudgetMessage({...policy,mobileOptIn:false}),/已关闭/);
  assert.match(phoneBudgetMessage({}),/无法确认/);
});

test('phone process receipt never treats a reservation or channel acceptance as a read',()=>{
  const show=(status,reason=status,channel='phone')=>dispatchMessage({scope:'process',receipts:[
    ...['evolution','notifier','proactive'].map(source=>({source,channel:source==='notifier'?'inbox':'sse',status:'duplicate',reason:'duplicate'})),
    {source:'phone',channel,status,reason,title:'sensitive',token:'secret'}
  ]});
  assert.match(show('reserved'),/尚未确认发送/);
  assert.match(show('expired'),/发送状态未知/);
  assert.match(show('failed'),/报告发送失败/);
  assert.match(show('channel_accepted'),/手机报告通道已接受，不代表已读/);
  assert.match(show('veto','unavailable'),/无法核对/);
  assert.match(show('veto','reserved'),/预留/);
  assert.match(show('channel_accepted','channel_accepted','inbox'),/无法读取/);
  assert.doesNotMatch(show('channel_accepted'),/sensitive|secret|已看到|已完成/);
});

test('plan request keeps saved IDs only, checks eligibility, dates and known plan state',()=>{
  const now=Date.UTC(2026,1,1), date=new Date(now+60000).toISOString();
  const p={proposalId:'a'.repeat(32),canConfirm:true,useArtifacts:false,skillId:'skill',dueAt:date,
    reason:'first_probe',prerequisite:true,uncertainty:'no_independent_data',evidence:{independent:0,aided:1},secret:'raw'};
  const record={revision:2,plan:null};
  assert.match(proposalMessage(p,'规则'),/前置条件.*规则.*\n仅自报练习.*缺少独立练习记录/);
  assert.deepEqual(planRequest('confirm',record,p,date,now),{
    action:'plan',decision:'confirm',revision:2,proposalId:p.proposalId,useArtifacts:false,dueAt:date});
  for(const time of [new Date(now).toISOString(),new Date(now+31*86400000).toISOString(),'bad'])
    assert.throws(()=>planRequest('confirm',record,p,time,now),/date/);
  assert.throws(()=>planRequest('confirm',record,{...p,canConfirm:false}),/conflict/);
  assert.throws(()=>planRequest('postpone',record,p),/conflict/);
  record.plan={proposalId:p.proposalId,status:'confirmed'};
  assert.equal(planRequest('postpone',record,p).decision,'postpone');
  assert.throws(()=>planRequest('postpone',record,{...p,proposalId:'stale'}),/conflict/);
  assert.deepEqual(planRequest('withdraw',record,null),{
    action:'plan',decision:'withdraw',revision:2,proposalId:p.proposalId});
});

test('one-shot PNG requires ambiguous metadata, safety confirmation and OCR; local vision is independent',()=>{
  for (const args of [[false,'unknown',true,true],[true,'sheet',true,true],[true,'unknown',false,true],[true,'unknown',true,false,true]])
    assert.throws(()=>imagePermissions(...args),/png/);
  const yes=[true,'unknown',true,true];
  assert.deepEqual(imagePermissions(...yes),{consent:true,mime:'image/png',ocrConsent:true,visionConsent:false});
  assert.equal(imagePermissions(...yes,true).visionConsent,true);
  const answer={label:'coding',suggestion:'secret',evidence:'secret'};
  assert.match(sceneMessage({...answer,source:'metadata'}),/手选场景/);
  assert.match(sceneMessage({...answer,source:'ocr'}),/本机 OCR/);
  assert.match(sceneMessage({...answer,source:'image',ocrStatus:'ambiguous'}),/未判明.*Ollama/);
  assert.match(sceneMessage({...answer,source:'image',ocrStatus:'unavailable'}),/不可用.*Ollama/);
  assert.doesNotMatch(sceneMessage({...answer,source:'image',ocrStatus:'matched'}),/secret|Ollama|代码/);
  assert.doesNotMatch(sceneMessage({...answer,source:'ocr'}),/secret/);
});

test('review routes by final consented source set, including watch without any data-source selections',()=>{
  const sources=sharedSources([]);
  assert.deepEqual(reviewRequest(sources),['review']);
  const personal={consent:true,mode:'device',signals:[{source:'self',hint:'ease'}]};
  sources['personal-state']=personal;
  assert.deepEqual(reviewRequest(sources),['evidence/review',{consent:true,sources:{'personal-state':personal}}]);
  const mixed={...sharedSources(['memory']),'personal-state':personal};
  assert.deepEqual(reviewRequest(mixed),['evidence/review',{consent:true,sources:{
    memory:{consent:true,action:'search'},'personal-state':personal}}]);
  assert.deepEqual(reviewRequest(sharedSources([])),['review']);
});

test('completion is opt-in and never records a pending plan as a failure',()=>{
  const log={scope:'declared_plan_completion',revision:7,pending:null};
  assert.deepEqual(completionRequest('list'),{action:'completion-list'});
  assert.throws(()=>completionRequest('plan',log,'',15),/intent/);
  assert.throws(()=>completionRequest('plan',log,'study',20),/intent/);
  assert.deepEqual(completionRequest('plan',log,'project',25),{action:'completion-plan',revision:7,group:'project',minutes:25});
  log.pending={id:'synthetic',canReport:false};
  assert.throws(()=>completionRequest('plan',log,'study',15));
  for (const outcome of ['finished','unfinished']) assert.throws(()=>completionRequest(outcome,log),/conflict/);
  for (const outcome of ['unknown','withdrawn']) assert.equal(completionRequest(outcome,log).outcome,outcome);
  log.pending.canReport=true;
  assert.deepEqual(completionRequest('finished',log),{action:'completion-outcome',revision:7,id:'synthetic',outcome:'finished'});
  assert.deepEqual(completionRequest('clear',log),{action:'completion-clear',revision:7});
});

test('completion covers known reports, not confirmed outputs, rejects poor holdout and private text',()=>{
  const log={counts:{finished:4,unfinished:3,unknown:2,withdrawn:1,pending:1,unreported:1},
    summary:'private',scenarios:[{group:'study',minutes:15,status:'insufficient_data',
      sampleCount:7,estimate:.73,coverage:.7,uncertainty:[.5,.9],reason:'poor_holdout'}]};
  const message=completionMessage(log);
  assert.match(message,/不确定 2（含逾期未报 1）· 撤回 1 · 待报告 1/);
  assert.match(message,/覆盖 70% · 未通过后期样本检验/);
  assert.doesNotMatch(message,/private|73%|95%|产出/);
  Object.assign(log.scenarios[0],{status:'sufficient',reason:undefined});
  assert.match(completionMessage(log),/历史按时比例 73%.*50% 至 90%/);
});

test('effort is separate opt-in for report, reading and erasure',()=>{
  const log={scope:'declared_plan_completion',revision:3,pending:{id:'p',canReport:true}};
  const send=(action,rating='')=>completionRequest(action,log,'project',25,rating);
  assert.deepEqual(send('list','hard'),{action:'completion-list'});
  assert.deepEqual(send('effort'),{action:'completion-list',effortConsent:true});
  assert.deepEqual(send('clear-effort'),{action:'completion-clear-effort',revision:3,effortConsent:true});
  for(const outcome of ['finished','unfinished','unknown','withdrawn']){
    const expected={action:'completion-outcome',revision:3,id:'p',outcome};
    assert.deepEqual(send(outcome),expected);
    for(const effort of ['easy','moderate','hard'])
      assert.deepEqual(send(outcome,effort),['unknown','withdrawn'].includes(outcome)?expected:{...expected,effortConsent:true,effort});
  }
  assert.throws(()=>send('finished','other'),/invalid/);
});

test('effort coverage is not completion; insufficient evidence or failed holdout never gets a rate',()=>{
  const effort={coverage:.5,sampleCount:3,estimate:.63,uncertainty:[.3,.9],status:'insufficient_data'};
  const log={effortCounts:{rated:3,easy:1,moderate:1,hard:1,missing:2},scenarios:[
    {group:'project',minutes:35,status:'sufficient',estimate:.99,effort}]};
  assert.match(effortMessage(log),/已填 3 条 · 覆盖 50% · 证据不足/);
  effort.status='sufficient';
  effort.reason='poor_holdout';
  assert.doesNotMatch(effortMessage(log),/63%|99%/);
  delete effort.reason;
  assert.match(effortMessage(log),/自报吃力占比 63%/);
  assert.throws(()=>effortMessage({}),/unconfirmed/);
});

test('watch timing unknown is distinct from expired, unavailable and uninformative data',()=>{
  for (const [reason,caption] of Object.entries({
    watch_time_unknown:'无法确认测量时间',watch_expired:'读数已过期',watch_no_reading:'没有可用',
    watch_not_authorized:'尚未授权',watch_not_configured:'未配置',watch_no_signal:'不足以提出调整建议'
  })) {
    const combined=reviewMessage({decision:{nextAction:'none',source:'main',reason:'no_step'},
      evidence:[{source:'personal-state',status:'unavailable',reason,raw:'private'}]});
    assert.ok(watchUnavailableText(reason).includes(caption));
    assert.ok(combined.includes(caption));
    assert.doesNotMatch(combined,/private/);
  }
  assert.match(watchUnavailableText('watch_time_unknown'),/同步时间不能代替测量时间/);
  for(const raw of ['private',null,'__proto__',['watch_expired']]) assert.equal(watchUnavailableText(raw),'暂时无法核对手表读数。');
});

test('explicit local action receipts distinguish an unconfirmed start and plan changes without raw fields',()=>{
  const timer={source:'timer',action:'start',status:'verified',reason:'queued_step',permission:'explicit',
    risk:'local',atMs:1777636800000,title:'raw-private',id:'private-id',path:'private-path'};
  const plan={...timer,source:'knowledge',action:'confirm',reason:'practice_plan'};
  const lines=actionReceiptLines([timer,{...timer,status:'uncertain',atMs:null},plan,
    {...plan,action:'postpone'},{...plan,action:'withdraw'}]);
  assert.match(lines[0],/本机手动确认.*\n来自待行动 · 已启动 5 分钟计时/);
  assert.match(lines[1],/时间未知.*\n.*启动结果未确认/);
  assert.doesNotMatch(lines[1],/已启动/);
  assert.match(lines[2],/已保存计划/);
  assert.match(lines[3],/已延期/);
  assert.match(lines[4],/已撤回计划/);
  assert.doesNotMatch(lines.join(''),/private|已完成|正在计时/);
  assert.deepEqual(actionReceiptLines([]),[]);
  for (const rows of [null,Array(121).fill(timer),[null],[{...timer,permission:'auto'}],
    [{...timer,action:'confirm'}],[{...timer,atMs:null}],[{...plan,status:'uncertain'}],[{...plan,action:'__proto__'}]])
    assert.throws(()=>actionReceiptLines(rows),/unavailable/);
});

test('timer recovery label requires a verified matching start, not a claim or ordinary receipt',()=>{
  const timer={source:'timer',action:'start',status:'verified_started',reason:'queued_step',permission:'explicit',
    risk:'local',atMs:1777636800000,expiresAtMs:1777636805000,recovery:'check_timer',title:'private-title'};
  const [verified,unknown,normal]=actionReceiptLines([timer,{...timer,status:'uncertain',atMs:null},{...timer,status:'verified'}]);
  assert.match(verified,/已核对启动记录/);
  assert.match(unknown,/待核实.*不代表未启动/);
  assert.doesNotMatch(normal+unknown,/已核对启动记录/);
  assert.doesNotMatch(verified+unknown+normal,/private|已完成|正在计时/);
  for(const patch of [{atMs:null},{atMs:timer.expiresAtMs},{recovery:'none'},
    {source:'knowledge',action:'confirm',reason:'practice_plan'}])
    assert.throws(()=>actionReceiptLines([{...timer,...patch}]),/unavailable/);
});

test('explicit practice arbitration shows a single priority, keeps the deferred step and never repeats a second recommendation',()=>{
  const review={decision:{outcome:'proposal',permission:'review_only',source:'knowledge',reason:'confirmed_due',nextAction:'review_practice'},
    evidence:[{source:'knowledge',reason:'repeat',status:'available'},{source:'personal-state',status:'tentative',reason:'offer_shorter_step'}],
    arbitration:{selected:'knowledge',candidates:[{source:'main',status:'deferred',title:'private'},{source:'knowledge',status:'selected'}]}};
  const output=reviewMessage(review,true);
  assert.match(output,/优先看练习.*计划已到时间/);
  assert.match(output,/主线断点仍在主界面/);
  assert.doesNotMatch(output,/private|换一道|可以先试|优先看主线/);
  assert.doesNotMatch(reviewMessage(review),/计划已到时间|主线断点/);
  review.arbitration.candidates[0].status='unavailable';
  assert.match(reviewMessage(review,true),/优先看练习.*\n主线断点暂时无法核对/);
  review.arbitration.selected='main';
  assert.match(reviewMessage(review,true),/不排优先级/);
  Object.assign(review.decision,{source:'main',reason:'recent_main_step',nextAction:'review_saved_step'});
  review.arbitration.candidates[0].status='selected';
  for(const [status,caption] of [['future','还没到时间'],['stale','重新核对'],['unconfirmed','没有已确认'],['unavailable','无法核对']]){
    review.arbitration.candidates[1].status=status;
    const msg=reviewMessage(review,true);
    assert.match(msg,/优先看主线/);
    assert.ok(msg.includes(caption));
    assert.doesNotMatch(msg,/优先看练习/);
  }
  Object.assign(review.decision,{source:'personal-state',nextAction:'review_shorter_step',reason:'offer_shorter_step'});
  assert.match(reviewMessage(review,true),/缩小一点/);
  Object.assign(review.decision,{source:'coordinator',outcome:'hold',permission:'none',reason:'quiet',attentionVeto:'quiet',nextAction:'none'});
  review.arbitration.selected='none';
  review.arbitration.candidates.forEach(c=>{c.status='held';});
  assert.match(reviewMessage(review,true),/本次暂缓：静默时段/);
  assert.doesNotMatch(reviewMessage(review,true),/优先看|先试/);
});

test('manual recall comparison separates the legacy subday curve from upstream and never ranks or leaks history',()=>{
  const data={ok:true,source:'ts-fsrs@6.0.1',status:'ready',reason:'ready',retained:180,expected:200,eligible:170,
    warmup:10,excluded:0,coverage:.9,holdout:42,holdoutCards:8,holdoutDays:4,scheduleChanged:false,recommendSwitch:false,
    metrics:{fsrs6:{logLoss:.482,brier:.2},expSubday:{logLoss:.481,brier:.201},fsrs7:{logLoss:.48,brier:.202}},
    title:'sensitive',history:['private-id']};
  const result=recallMessage(data);
  assert.match(result,/检验样本 42 条 · 8 张卡 · 4 天/);
  assert.match(result,/覆盖 90%/);
  assert.match(result,/ts-fsrs@6\.0\.1/);
  assert.match(result,/FSRS-6：0\.4820 \/ 0\.2000\nexp-subday-v1：0\.4810 \/ 0\.2010\nFSRS-7：0\.4800 \/ 0\.2020/);
  assert.match(result,/不分高下/);
  assert.doesNotMatch(result,/sensitive|private-id|建议切换/);
  for(const reason of ['coverage','outcomes','samples']){
    const sparse=recallMessage({...data,status:'insufficient',reason});
    assert.match(sparse,/不足/);
    assert.doesNotMatch(sparse,/Brier|0\.48/);
  }
  for(const patch of [{metrics:null},{holdout:1},{coverage:.1},{recommendSwitch:true},{source:'private-id'}])
    assert.throws(()=>recallMessage({...data,...patch}),/unavailable/);
});

test('tutor explicitly submits only selected row IDs, requires a separate help declaration and never forces errors',()=>{
  const session={stage:'practice',token:'local',revision:0,fixture:{rows:[{id:'O1'},{id:'O2'}]},attempts:0,
    canSubmit:true,canSolution:true,canTransfer:true,canHint:true};
  assert.deepEqual(tutorRequest('start'),{action:'start'});
  assert.throws(()=>tutorRequest('submit',session,['O1']),/assistance/);
  for (const ids of [[],['O1','O1'],['Q2']]) assert.throws(()=>tutorRequest('submit',session,ids,'no'),/rows/);
  assert.deepEqual(tutorRequest('submit',session,['O1'],'yes'),
    {action:'submit',token:'local',revision:0,ids:['O1'],external:true});
  for (const k of ['hint','solution','transfer']) assert.throws(()=>tutorRequest(k,session),/conflict/);
  const wrong={...session,attempts:1,correct:false,external:false};
  assert.equal(tutorRequest('hint',wrong).action,'hint');
  assert.throws(()=>tutorRequest('hint',{...wrong,external:true}));
  assert.throws(()=>tutorRequest('solution',wrong));
  assert.equal(tutorRequest('solution',{...wrong,attempts:2}).action,'solution');
  assert.equal(tutorRequest('transfer',{...wrong,correct:true}).action,'transfer');
  for(const k of ['hint','solution']) assert.throws(()=>tutorRequest(k,{...wrong,stage:'transfer',attempts:2}));
  assert.throws(()=>tutorRequest('submit',{...session,stage:'done'},['O1'],'no'));
  assert.match(tutorSummary('practice',{correct:false,helped:true,external:false}),/不一致.*已查看.*自报.*无/);
  assert.match(tutorSummary('done',{correct:true,helped:false,external:true}),/换题.*一致.*未查看.*自报.*有/);
});

test('delayed practice requires explicit status, fresh version, done transfer, then due launch',()=>{
  const none={status:'none',delayedRevision:2}, session={stage:'done',token:'local',revision:4};
  assert.deepEqual(delayedRequest('status'),{action:'delayed-status',delayedConsent:true});
  assert.throws(()=>delayedRequest('enroll',none,{stage:'transfer'}),/conflict/);
  assert.deepEqual(delayedRequest('enroll',none,session),{action:'delayed-enroll',delayedConsent:true,delayedRevision:2,token:'local',revision:4});
  assert.throws(()=>delayedRequest('launch',{...none,status:'waiting'}),/conflict/);
  assert.equal(delayedRequest('launch',{...none,status:'due'}).delayedRevision,2);
  assert.throws(()=>delayedRequest('clear',none),/conflict/);
  assert.equal(delayedRequest('clear',{...none,status:'expired'}).action,'delayed-clear');
  assert.match(delayedBody(none,true),/确认登记/);
  assert.doesNotMatch(delayedBody(none,false),/delayed-enroll/);
});

test('one delayed answer, no hint or default, aid separately reported, no grade for expiry',()=>{
  const s={status:'active',delayedRevision:3,fixture:{rows:[{id:'D1',value:2}],threshold:2,field:'<tag>'},dueAt:1,expiresAt:2};
  assert.doesNotMatch(delayedBody(s),/checked|selected|tutor-hint|tutor-solution|<tag>/);
  assert.throws(()=>delayedRequest('submit',s,null,['D1']),/assistance/);
  assert.throws(()=>delayedRequest('submit',s,null,['D2'],'no'),/rows/);
  assert.deepEqual(delayedRequest('submit',s,null,['D1'],'yes'),{action:'delayed-submit',delayedConsent:true,delayedRevision:3,ids:['D1'],external:true});
  for (const status of ['done','expired','waiting','due']) {
    assert.throws(()=>delayedRequest('submit',{...s,status},null,['D1'],'no'),/conflict/);
  }
  assert.match(delayedBody({status:'done',correct:true,external:true}),/一致.*自报.*有.*不代表独立掌握/);
  assert.match(delayedBody({status:'expired'}),/未提交不算答错/);
});

test('single delayed example requires explicit no-assistance, matching rule, revision and binding',()=>{
  const s={status:'done',correct:true,external:false,delayedRevision:4};
  const r={stage:'evidence',status:'eligible',delayedRevision:4,binding:'a'.repeat(32),
    skillId:'row_gte_threshold',skillName:'按数值大于或等于阈值选行',submittedAt:'2026-12-10T12:00:00Z'};
  for (const patch of [{external:true},{external:null},{correct:false},{status:'expired'}]) {
    assert.throws(()=>exampleRequest('evidence',{...s,...patch}),/conflict/);
    assert.doesNotMatch(delayedBody({...s,...patch}),/delayed-evidence/);
  }
  const read={action:'delayed-evidence',delayedConsent:true,evidenceConsent:true,delayedRevision:4};
  assert.deepEqual(exampleRequest('evidence',s),read);
  assert.deepEqual(exampleRequest('archive',s,r),{...read,action:'delayed-archive',binding:r.binding});
  for (const patch of [{skillId:'other'},{skillName:'other'},{delayedRevision:3},{binding:null},{status:'archived'}]) {
    assert.throws(()=>exampleRequest('archive',s,{...r,...patch}),/conflict/);
  }
  assert.match(delayedBody(s),/delayed-evidence/);
  assert.doesNotMatch(delayedBody(s),/delayed-archive/);
  assert.match(exampleBody(r),/单个陌生样例.*自报.*不代表掌握.*delayed-archive/);
  const saved={...r,status:'archived',archivedAt:r.submittedAt};
  assert.equal(exampleRequest('withdraw',s,saved).action,'delayed-withdraw');
  assert.match(exampleBody(saved),/delayed-withdraw/);
  for (const status of ['expired','unavailable','ineligible']) {
    assert.doesNotMatch(exampleBody({...r,status}),/delayed-archive|delayed-withdraw/);
  }
  assert.throws(()=>exampleBody({...r,skillName:'<bad>'}),/unavailable/);
});

test('memory review distinguishes eligibility, inference, expiry and deactivation without exposing tokens',()=>{
  const m={type:'working',provenance:'user_stated',validFrom:'2026-12-12T12:00:00Z',expiresAt:'2026-12-13T12:00:00Z',
    id:'private-id',token:'a'.repeat(64),legacy:false,canDisable:true,canCorrect:true,canForget:true,status:'active',summary:'<html>"'};
  const html=memoryRow(m,0,true);
  assert.match(html,/本人记录.*到期.*不代表本次已采用.*不再采用此条/);
  assert.ok(!html.includes(m.token) && !html.includes(m.id) && !html.includes('<html>'));
  assert.doesNotMatch(memoryRow(m,0,false),/data-review-act/);
  assert.match(memoryRow({...m,status:'inferred',provenance:'ai_inferred'},0,true),/推测.*默认不用于/);
  assert.match(memoryRow({...m,status:'expired'},0,true),/已过期/);
  assert.match(memoryRow({...m,status:'scheduled'},0,true),/尚未生效/);
  const disabled={...m,status:'disabled'};
  assert.doesNotMatch(memoryRow(disabled,0,true),/data-review-act|&lt;html/);
  assert.deepEqual(memoryChange('disable',m),{action:'disable',id:m.id,token:m.token,confirmed:true});
  assert.equal(memoryChange('correct',m,'  新说明 ').summary,'新说明');
  assert.throws(()=>memoryChange('correct',m,m.summary),/summary/);
  assert.throws(()=>memoryChange('forget',{...m,legacy:true}),/conflict/);
  assert.throws(()=>memoryChange('disable',{...m,legacy:true}),/conflict/);
  assert.doesNotMatch(memoryRow({...m,legacy:true},0,true),/data-review-act/);
  assert.match(memoryRow({...m,legacy:true},0,true),/只读/);
  assert.throws(()=>memoryChange('disable',{...m,token:null}),/conflict/);
  assert.throws(()=>memoryChange('disable',disabled),/conflict/);
});
