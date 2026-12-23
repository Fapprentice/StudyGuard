import {ordinarySeed} from './growth-h1-ordinary.mjs';
import {openGrowthContinuation} from './growth-continuation-ui.mjs';
import { startLab, advanceLab, caseCard, provenance } from './growth-lab-core.mjs';
import { openLabStore } from './growth-lab-store.mjs';

const esc=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const button=(key,label,primary=false)=>'<button type="button" data-lab-act="'+key+'" class="'+(primary?'simple-btn-primary':'simple-btn-soft')+'">'+esc(label)+'</button>';
const date=v=>new Date(v).toLocaleString('zh-CN',{hour12:false});
const select=(key,label,opts,initial)=>'<label>'+label+' <select data-field="'+key+'">'+opts.map(([v,n])=>'<option value="'+v+'"'+(initial===v?' selected':'')+'>'+n+'</option>').join('')+'</select></label>';
const modes=[['guided','挑战：可主动打开一个提示'],['list','普通清单：只列任务，不给提示']];
const routes=[['rule','把经验写成可执行规则'],['counter','找出反例，设计检查']];
const help=[['unknown','未说明／不确定'],['none','自述没有外援'],['outside','用过资料、他人或 AI 帮助']];
const describeHelp=r=> (r.hint?'开过提示':'未打开本应用提示')+'；'+({none:'自述无外援',outside:'用过资料、他人或 AI',unknown:'外援未说明'}[r.help])+'；'+({new:'自述未见',seen:'已见',unknown:'熟悉度未知'}[r.seen]);
const seen=[['unknown','不确定／不说明'],['seen','见过这题或对应答案'],['new','自述未见这题或对应答案']];
function sampleHtml(card){
  return '<p><strong>'+esc(card.heading)+' · 合成材料</strong>（不涉及真实工艺）</p><table style="width:100%;text-align:left"><thead><tr>'+
    card.columns.map(h=>'<th scope="col">'+esc(h)+'</th>').join('')+'</tr></thead><tbody>'+
    [...card.rows,...card.probes].map(row=>'<tr>'+row.map(cell=>'<td>'+esc(cell)+'</td>').join('')+'</tr>').join('')+'</tbody></table><p>'+esc(card.ask)+'</p>';
}
function receipt(label,record,key,editable=true){
  if(!record) return '';
  return '<details><summary>'+label+' · '+esc(date(record.at))+'</summary><p>'+esc(describeHelp(record))+'</p><p>'+esc(provenance(record))+
    '</p>'+(record.material?'<blockquote style="white-space:pre-wrap;overflow-wrap:anywhere">'+esc(record.answer)+'</blockquote>'+(editable?button('forget-'+key,'删除此份作品正文'):''):'<p>没有保留正文。</p>')+'</details>';
}
export async function openGrowthLab({doc=document, idb=window.indexedDB, clock=Date.now}={}){
  if(doc.querySelector('[data-growth-lab-dialog]'))return;
  const dialog=doc.createElement('dialog');
  dialog.dataset.growthLabDialog='';
  dialog.setAttribute('aria-label','本机成长试验');
  dialog.style.cssText='width:min(580px,90vw);max-height:85vh;overflow:auto;padding:clamp(14px,3vw,25px);color:var(--ink);background:var(--surface);border:1px solid var(--hairline-strong);border-radius:14px';
  dialog.innerHTML='<header class="simple-card-head"><strong>本机成长试验</strong>'+button('close','关闭')+'</header><div data-content></div><p data-status role="status" aria-live="polite"></p>';
  doc.body.appendChild(dialog);dialog.showModal();
  const body=dialog.querySelector('[data-content]'), status=dialog.querySelector('[data-status]');
  const field=k=>dialog.querySelector('[data-field="'+k+'"]');
  let continuationPending=false,archive=[], selectedArchive=null, store,record=null,preview=null,busy=false,confirming='',closed=false;
  const dirty=()=>Boolean(field('answer')?.value.trim() || (field('note') && field('note').value!==(record?.correction||'')));
  const mayClose=()=>!busy && (!dirty() || window.confirm('放弃本页尚未提交的文字？已保存的记录不会改变。'));
  const close=()=>{if(mayClose())dialog.close();};
  dialog.addEventListener('close',()=>{closed=true;store?.close();dialog.remove();},{once:true});
  dialog.addEventListener('cancel',ev=>{if(!mayClose())ev.preventDefault();});
  dialog.addEventListener('keydown',ev=>ev.stopPropagation());
  const warn='只在当前电脑、当前应用资料目录保存；不上云、不传 AI、不采集文件、不产生奖励。不要填入真实业务资料。';
  function draw(){
    let html='';
    if(!record && !preview) {
      html='<h3>想验证哪件事？</h3><p>把一个猜想变成一次小尝试，再在新情境中检验。约 10–15 分钟，可只用纸笔；不做也不会记失败。</p>'+
        '<p>'+select('route','选方向',routes,'rule')+'</p><p>'+select('mode','练习方式',modes,'guided')+'</p>'+
        '<p><label>我的问题（可选，100 字内） <input class="simple-input" data-field="goal" maxlength="100" placeholder="例如：我能解释一种误判吗？"></label></p>'+
        '<p>'+select('delay','何时愿意复测',[['2','2 天后'],['3','3 天后'],['7','7 天后'],['no','这轮不复测']],'3')+'</p>'+
        '<p>'+warn+'</p>'+button('preview','先看题目，不保存',true)+button('close','这轮不试');
    }else if(!record) {
      html='<h3>题目预览 · 尚未保存</h3>'+sampleHtml(caseCard(preview,'practice'))+'<p>'+warn+'</p>'+button('start','开始并在本机保存进度',true)+button('back','换方向／不保存');
    }else {
      const s=record;
      html='<p class="simple-card-sub">'+(s.mode==='list'?'普通清单':'自选挑战')+' · '+esc(s.goal)+'</p>';
      if(s.phase==='practice'||s.phase==='transfer'){
        const card=caseCard(s,s.phase);
        html+='<h3>'+(s.phase==='practice'?'第一次试试':'延迟复测 · 换个情境')+'</h3>'+sampleHtml(card)+
          (s.mode==='guided'?(s.hinted?'<p><strong>本次已用提示：</strong>'+esc(card.hint)+'</p>':button('hint','看一条提示（记为已用）')):'')+
          '<p><label>我的首次作答（可用纸笔，不留正文也能继续）<br><textarea data-field="answer" rows="3" maxlength="1200" style="width:100%" autocomplete="off" spellcheck="false"></textarea></label></p>'+
          '<p><label><input data-field="keep" type="checkbox"> 允许仅在本机保存这份正文</label></p><p>'+select('help','实际帮助',help,'unknown')+'</p><p>'+select('seen','题目熟悉度',seen,'unknown')+'</p>'+
          button('submit','封存本次记录',true)+'<small> 首次提交后不能覆盖；可更正说明或删除。</small>';
      }else if(s.phase==='wait'){
        html+='<h3>已记录，先放一放</h3><p>约定复测：'+esc(date(s.due))+'。到时自己回来即可，不会推送提醒。</p><p>'+esc(caseCard(s,'practice').review)+'</p>'+
          (clock()>=s.due?button('unlock','开始换情境复测',true):button('refresh','刷新可用时间'));
      }else{
        html+='<h3>'+(s.phase==='reflect'?'复盘 · 还想继续吗？':'这次试验已结束')+'</h3>'+
          '<p>只记录这次尝试，不判断天赋或能力。开放答案不会自动获得分数。</p>'+
          (s.transfer?'<p>'+esc(caseCard(s,'transfer').review)+'</p>':'')+
          (s.phase==='reflect'?button('continue','下次还想试')+button('change','想换方向')+button('stop','到这里为止'):
          '<p>你的选择：'+({continue:'还想试',change:'换方向',stop:'到这里为止'}[s.choice])+'。没有自动创建任务。</p>'+button('archive','保留记录，开始下一轮',true));
      }
      html+=receipt('首次尝试',s.practice,'practice')+receipt('延迟复测',s.transfer,'transfer');
      html+='<details><summary>更正说明／补充反例</summary><p><label>仅本机保存，不改写封存的原答。<br><textarea data-field="note" maxlength="400" rows="2" style="width:100%">'+esc(s.correction)+'</textarea></label></p>'+button('correct','保存说明')+'</details>';
      html+='<hr><p class="simple-card-sub">'+warn+'</p>'+
        (!['reflect','closed'].includes(s.phase)?button('stop','结束本轮，不判失败'):'')+button('delete','清除整轮记录');
    }
    if(archive.length){
      html+='<details data-history><summary>已保留的试验（'+archive.length+'/8）</summary>'+
        archive.map(a=>'<section><strong>'+esc(a.goal)+'</strong><p>'+esc(date(a.start))+' · '+({stop:'已停止',continue:'愿再试',change:'换方向'}[a.choice])+'</p>'+
          receipt('首次尝试',a.practice,'',false)+receipt('延迟复测',a.transfer,'',false)+
          (a.correction?'<p>用户更正：'+esc(a.correction)+'</p>':'')+button('remove:'+a.id,'删除这轮历史')+'</section>').join('')+'</details>';
    }
    if(confirming)html+='<div data-confirm role="group"><strong>'+esc(confirming==='delete'||confirming==='remove-archive'?'要删除本机这轮所有记录和作品吗？此操作不能撤销。':confirming==='stop'?'结束当前尝试？未提交的草稿不保存。':'仅删除此份正文，保留尝试时间和条件？')+'</strong> '+button('confirm','确认')+button('cancel','取消')+'</div>';
    body.innerHTML=html+(continuationPending?'<p role="status">原答封存于本机；跨端首答标记待登记，重新打开后可重试。</p>':'')+(record&&ordinarySeed(record,clock())?button('h1-same','续接当前这道题到自己的另一设备'):'')+button('h1','跨端续接管理／另选公开练习');
    if(confirming)body.querySelector('[data-confirm] button')?.focus();
  }
  function answerDraft(){
    return field('answer')?{answer:field('answer').value,keep:field('keep').checked,help:field('help').value,seen:field('seen').value}:null;
  }
  function restore(d){
    if(!d||!field('answer'))return;
    for(const k of ['answer','help','seen'])field(k).value=d[k];field('keep').checked=d.keep;
  }
  dialog.addEventListener('click',async ev=>{
    const act=ev.target.closest('button')?.dataset.labAct;
    if(!act||busy)return;
    if(act==='close'){close();return;}
    if(act==='h1'||act==='h1-same'){const source=act==='h1-same'&&record?ordinarySeed(record,clock()):null;const beforeLink=source?async(channel)=>{record=await store.change(record,current=>{if(!current||ordinarySeed(current,clock())?.stage!==source.stage)throw new Error('原题阶段已改变，请重新打开。');const existing=current.h1Stages?.[source.stage];if(existing&&existing!==channel)throw new Error('这一步已绑定另一传输，不会把原授权静默改投。');return {...current,rev:current.rev+1,h1Stages:{...current.h1Stages,[source.stage]:channel}};});}:null;await openGrowthContinuation({doc,source,beforeLink});return;}
    status.textContent='';
    try{
      if(!store)throw new Error('存储尚未就绪。');
      if(act==='recover'){
        if(!store.canRecover()||!window.confirm('仅删除当前损坏的本机试验，不删除其他账户、任务或已归档试验。确认？'))return;
        busy=true;record=await store.recover();archive=await store.history();draw();status.textContent='已清除损坏的本轮记录。';return;
      }
      if(act.startsWith('remove:')){if(confirming)return;selectedArchive=archive.find(a=>a.id===act.slice(7));
        if(!selectedArchive)return;confirming='remove-archive';const draft=answerDraft();draw();restore(draft);return;}
      if(act==='archive'){busy=true;record=await store.archive(record);archive=await store.history();draw();status.textContent='本轮已保留，可开始下一轮。';return;}
      if(act==='preview'){
        const seed=window.crypto.getRandomValues(new Uint32Array(1))[0], id=window.crypto.randomUUID();
        const route=field('route').value,mode=field('mode').value,val=field('delay').value;
        preview=startLab({id,seed,route,mode,delay:val==='no'?3:Number(val),retest:val!=='no',goal:field('goal').value.trim()||routes.find(r=>r[0]===route)[1]},clock());
        draw();return;
      }
      if(act==='back'){preview=null;draw();return;}
      if(act==='refresh'){draw();return;}
      if(act==='cancel'){confirming='';body.querySelector('[data-confirm]')?.remove();return;}
      if(['delete','stop','forget-practice','forget-transfer'].includes(act)){
        if(confirming)return;
        confirming=act;
        const d=answerDraft();const note=field('note')?.value;draw();restore(d);if(field('note')&&note!==undefined)field('note').value=note;return;
      }
      if(confirming && act!=='confirm')return;
      const kind=act==='confirm'?confirming:act;
      if(kind==='remove-archive'){
        busy=true;await store.removeArchive(selectedArchive);archive=await store.history();selectedArchive=null;confirming='';
        const draft=answerDraft();draw();restore(draft);status.textContent='已删除该轮历史。';return;
      }
      const d=answerDraft();const note=field('note')?.value;
      if(kind==='submit'&&d.answer.trim()&&!d.keep&&!window.confirm('你未勾选保存正文。本次仅记录帮助条件，文字将清除。继续吗？'))return;
      if(kind==='submit'&&d.keep&&!d.answer.trim())throw new Error('没有要保存的正文，可取消勾选。');
      busy=true;
      const prev=record;
      record=await store.change(prev,current=>{
        if(kind==='start'&&preview&&!current)return preview;
        if(kind==='delete'&&current)return null;
        if(kind==='submit')return advanceLab(current,{type:kind,...d},clock());
        if(kind==='correct')return advanceLab(current,{type:kind,note},clock());
        if(kind==='continue'||kind==='change')return advanceLab(current,{type:'choose',choice:kind},clock());
        if(kind.startsWith('forget-'))return advanceLab(current,{type:'forget',stage:kind.slice(7)},clock());
        return advanceLab(current,{type:kind},clock());
      });
      if(kind==='submit'&&prev)await noteFirst(prev.phase==='practice'?'practice':'followup',prev.phase==='practice'?record.practice:record.transfer);
      preview=null;confirming='';draw();if(['hint','correct'].includes(kind))restore(d);
      if(kind==='hint'&&field('note')&&note!==undefined)field('note').value=note;
      status.textContent=record?'已保存到本机。':'已清除本轮的本机记录。';
    }catch(err){status.textContent=err.message||'本机操作未确认，请关闭后重试。';}finally{busy=false;}
  });
  async function noteFirst(stage,first,origin=record){
    // The original IndexedDB is canonical. Retry this idempotent local marker on reopen;
    // no personal question, work, correction, hint text or answer is sent to the H1 API.
    if(!origin?.h1Stages?.[stage]||!first)return;const lan=origin.h1Stages[stage]==='lan',command={action:'source-first',attemptId:origin.id,stage,help:first.hint?'hint':first.help==='outside'?'external':first.help==='none'?'none':'unknown'};try{const response=await fetch(lan?'/api/growth-h1-lan':'/api/growth-continuation',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(lan?{action:'workspace',command}:command)});if(!response.ok)continuationPending=true;}catch{continuationPending=true;}
  }
  try{
    store=await openLabStore(idb);if(closed){store.close();return;}
    record=await store.load();archive=await store.history();for(const a of archive){if(a.h1Stages){await noteFirst('practice',a.practice,a);await noteFirst('followup',a.transfer,a);}}if(record?.practice)await noteFirst('practice',record.practice);if(record?.transfer)await noteFirst('followup',record.transfer);if(!closed)draw();
  }catch(err){status.textContent='无法读取本机试验，不会覆盖旧记录：'+err.message;if(store?.canRecover())body.innerHTML=button('recover','仅清除损坏的本轮记录');}
}

