// Personal, explicit, offline paired pilot. No enrollment, notifications or network on import.
const DAY = 86400000;
const HOUR = 3600000;
const V = 'paired-logic-2026.12-v1';
const ARMS = ['清单','挑战'];
const SCORE = ['有可执行判断分支','识别能解释结果的反例或替代解释','据此限缩判断或提出可区分的检查'];
const BANK = [
  ['票据归档','到件记录：书名和编号相同→已登记；同书名不同编号→另册；编号空白→人工核对。请给新到两册同名书写一条登记办法，并说明何时不确定。','虚构节目录音单：昨天编号 T5 标「重播」，今天 T5 时长增加 8 分钟；另一个相同标题编号 U3。负责人断言标题一致即可合并。你会如何处置两条？指出一种替代解释，提出一项会改变判断的检查。'],
  ['图章目录','同一作品不同印次需分条；同印次多张照片合并；印次无法读出→待查。给两张同图不同颜色的照片写一条归档办法，并说明何时不确定。','虚构苗木登记：标签 L6 和 L7 图像相同、栽植日期相隔一年；另有 L6 两个相同日期但不同方位的照片。有人要按图像去重。你怎么分组？说一个例外和一项可以推翻你的新观察。'],
  ['排练调度','甲场仅在道具与照明都到位后开始；乙场无道具需求但共用照明。今天道具迟到，照明按时。给出调整顺序及一个使计划失效的条件。','虚构书展：布展 P 须先完成登记 D 和运输 T，讲座 Q 只需 D。现在 D 已完成、T 状态未知，同事说两个活动都应等 T。写下一个可执行决定与一个会让相反决定更合理的例外，怎样核实？'],
  ['展板安装','展板 X 要等场地和支架就绪；展板 Y 只需场地。支架暂未到货。给出先做哪件及一种意外情况，不要求猜唯一答案。','虚构社区剧场：转场 M 需服装到位且音响调好，朗读 N 原本只需座位。座位齐了，街边临时施工。导演认为 N 必定可以先做。你如何决定？补一个有区分力的现场观察，说明何时改计划。']
];
function insist(v,msg){if(!v) throw new Error(msg);}
function enumOf(x,options){return options.includes(x);}
function validTime(x){return Number.isSafeInteger(x)&&x>0&&x<8640000000000000;}
function short(x,n=1200){return typeof x==='string' && x===x.trim() && x.length>0 && x.length<=n;}
function exact(x,keys){insist(x && typeof x==='object' && !Array.isArray(x) && Object.keys(x).sort().join() === keys.slice().sort().join(),'记录字段不一致，未写入。');}
function randomId(){return globalThis.crypto.randomUUID();}
function shuffled(items,draw){const out=items.slice();for(let j=out.length-1;j>0;j--){const k=draw()%(j+1);[out[j],out[k]]=[out[k],out[j]];}return out;}
function randomByte(){return globalThis.crypto.getRandomValues(new Uint8Array(1))[0];}
export function startPairs({id=randomId(),direction,minutes,days,now=Date.now(),draw=randomByte}){
  const first=draw()%2;
  const order=[...shuffled([0,1],draw),...shuffled([2,3],draw)];
  return checkPairs({v:V,id,direction,minutes,days,created:now,first,order,blindOrder:shuffled([0,1,2,3],draw),events:[]});
}
function stateOf(r){return {rounds:r.order.map((bank,i)=>({bank,arm:ARMS[[r.first,1-r.first,1-r.first,r.first][i]],practice:null,answer:null,rating:null,skip:false,challengeHelp:false,shownAt:null,holdAt:null})),choice:null,stopped:false};}
const EKEY={
  show:[], help:[], practice:['support','wait','burden'], hold:[], answer:['body','support','conditions','allowReview'], skip:[], rate:['marks','reasons','role'], choice:['value'], stop:[], dispute:[]
};
function apply(r,s,e){
  insist(Object.hasOwn(EKEY,e.type),'未知操作。');exact(e,['type','i','at',...EKEY[e.type]]);
  insist(validTime(e.at)&&e.at>=r.created,'本机时间异常，未写入。');
  insist(!s.stopped,'这次对照已结束。');
  if(e.type==='stop'){insist(e.i===-1,'记录索引有误。');s.stopped=true;return;}
  if(e.type==='choice'){insist(e.i===-1 && enumOf(e.value,['yes','no','unknown'])&&s.rounds.every(x=>x.answer||x.skip),'请先完成或跳过四轮。');s.choice=e.value;return;}
  insist(Number.isInteger(e.i)&&e.i>=0&&e.i<4,'轮次无效。');const q=s.rounds[e.i];
  insist(!q.skip,'已跳过，结果未知。');
  const orderReady=s.rounds.slice(0,e.i).every(x=>x.skip||x.practice);
  if(e.type==='show'){insist(orderReady && q.shownAt===null,'不符合冻结顺序。');q.shownAt=e.at;return;}
  if(e.type==='skip'){insist(orderReady&&!q.answer,'已提交的首次答案不能跳过。');q.skip=true;return;}
  if(e.type==='help'){insist(q.shownAt!==null&&!q.practice&&!q.challengeHelp,'只有练习阶段可打开一次提示。');q.challengeHelp=true;return;}
  if(e.type==='practice'){
    insist(q.shownAt!==null&&!q.practice,'请先打开这轮练习。');
    insist(enumOf(e.support,['none','outside','unknown'])&&enumOf(e.burden,[0,1,2,3,null])&&(e.wait===null||(Number.isInteger(e.wait)&&e.wait>=0&&e.wait<=1440)),'练习记录不完整。');
    q.practice=e;return;
  }
  if(e.type==='hold'){insist(q.practice&&!q.answer&&q.holdAt===null&&e.at>=q.practice.at+r.days*DAY,'复测未到约定时间。');q.holdAt=e.at;return;}
  if(e.type==='answer'){
    insist(q.holdAt!==null&&!q.answer&&e.at>=q.holdAt,'首次答案已封存或尚未到期。');
    insist((e.body===null||short(e.body))&&enumOf(e.support,['none','help','seen','unknown'])&&enumOf(e.conditions,['same','different','unknown'])&&typeof e.allowReview==='boolean'&&(!e.allowReview||e.body!==null),'请选择帮助、可比条件和本机评阅授权。');
    q.answer=e;return;
  }
  if(e.type==='rate'){
    insist(s.rounds.every(x=>x.answer||x.skip)&&q.answer?.allowReview && !q.rating,'不可评阅或已评阅。');
    insist(e.role==='independent-blind' && Array.isArray(e.marks)&&e.marks.length===3&&e.marks.every(x=>enumOf(x,[0,1,null]))&&Array.isArray(e.reasons)&&e.reasons.length===3&&e.reasons.every(x=>short(x,240)),'三项证据与理由都需填写，无把握请标待复核。');
    q.rating=e;return;
  }
  if(e.type==='dispute'){insist(q.rating&&!q.disputed,'没有可申诉的评阅。');q.disputed=true;}
}
export function checkPairs(r){
  exact(r,['v','id','direction','minutes','days','created','first','order','blindOrder','events']);
  insist(r.v===V&&short(r.id,80)&&short(r.direction,80)&&validTime(r.created)&&enumOf(r.minutes,[10,15,20])&&Number.isInteger(r.days)&&r.days>=2&&r.days<=7&&enumOf(r.first,[0,1]),'版本、时间或预注册条件不正确。');
  const perm=x=>Array.isArray(x)&&x.length===4&&[...x].sort().join()==='0,1,2,3';
  insist(perm(r.order)&&r.order[0]<2&&r.order[1]<2&&perm(r.blindOrder)&&Array.isArray(r.events)&&r.events.length<=80,'冻结的题包或记录有误。');
  const s=stateOf(r);let last=r.created;
  for(const e of r.events){insist(e.at>=last,'时钟倒退，请检查本机时间。');apply(r,s,e);last=e.at;}
  return r;
}
export function recordPair(r,e){return checkPairs({...r,events:[...r.events,e]});}
export function pairState(r){checkPairs(r);const s=stateOf(r);for(const e of r.events)apply(r,s,e);return s;}
function raw(q,minutes){
 if(!q.answer?.allowReview||q.answer.at-q.holdAt>minutes*60000||!q.rating||q.disputed||q.rating.marks.some(x=>x===null)||q.answer.support!=='none'||q.answer.conditions!=='same'||q.practice.support!=='none')return null;
 const sum=q.rating.marks.reduce((a,b)=>a+b,0);return {sum,pass:q.rating.marks[0]===1&&sum>=2};
}
export function pairResult(r){
 const s=pairState(r), comparisons=[0,2].map(i=>{
   const a=s.rounds[i],b=s.rounds[i+1],g=a.arm==='挑战'?a:b,c=a===g?b:a;
   const gr=raw(g,r.minutes),cr=raw(c,r.minutes);
   const lag=x=>x.answer.at-x.practice.at;
   if(!gr||!cr||g.challengeHelp!==c.challengeHelp||Math.abs(lag(g)-lag(c))>DAY||Math.max(lag(g),lag(c))>7*DAY+HOUR||g.practice.burden===null||c.practice.burden===null)return null;
   return {guided:gr,list:cr,burdenOk:g.practice.burden<=c.practice.burden};
 });
 const enough=!s.stopped&&comparisons.every(Boolean);
 const signal=enough&&comparisons.some(c=>c.guided.pass&&!c.list.pass)&&comparisons.every(c=>c.guided.sum>=c.list.sum&&(!c.list.pass||c.guided.pass)&&c.burdenOk)&&s.choice==='yes';
 return {matchedRule:signal,eligibleToExpand:false,comparable:comparisons.filter(Boolean).length,comparisons,attempted:s.rounds.filter(q=>q.answer).length,rated:s.rounds.filter(q=>q.rating).length,unknown:s.rounds.filter(q=>raw(q,r.minutes)===null).length};
}
export function forgetPairBody(r,i){
  const s=pairState(r);insist(Number.isInteger(i)&&s.rounds[i]?.answer?.body,'没有已存正文。');
  const events=r.events.filter(e=>e.i!==i||!['rate','dispute'].includes(e.type)).map(e=>e.i===i&&e.type==='answer'?{...e,body:null,allowReview:false}:e);
  return checkPairs({...r,events});
}
export async function openPairStore(idb){
  insist(idb,'此环境没有本机数据库。');
  const db=await new Promise((ok,fail)=>{const req=idb.open('sg-local-growth-paired-v1',1);
    req.onupgradeneeded=()=>req.result.createObjectStore('local');req.onsuccess=()=>ok(req.result);
    req.onblocked=()=>fail(new Error('请关闭其他试验窗口后重试。'));req.onerror=()=>fail(req.error);});
  db.onversionchange=()=>db.close();
  function run(current,fn,write){
    return new Promise((ok,fail)=>{
      const tx=db.transaction('local',write?'readwrite':'readonly',write?{durability:'strict'}:undefined);
      const obj=tx.objectStore('local'),read=obj.get('paired');let out,error;
      tx.oncomplete=()=>ok(out);tx.onabort=()=>fail(error||tx.error||new Error('未保存。'));
      read.onsuccess=()=>{try{
        const old=read.result===undefined?null:read.result;
        if(old){exact(old,['rev','record']);insist(Number.isSafeInteger(old.rev)&&old.rev>=1,'记录版本有误。');checkPairs(old.record);}
        if(!write){out=old;return;}
        insist((old?.rev??null)===(current?.rev??null)&&(old?.record.id??null)===(current?.record.id??null),'另一个窗口已更新，未覆盖。请关闭重开。');
        const next=fn(old?.record??null);
        out=next===null?null:{record:checkPairs(next),rev:(old?.rev??0)+1};
        if(out)obj.put(out,'paired');else obj.delete('paired');
      }catch(e){error=e;tx.abort();}};
    });
  }
  return {load:()=>run(null,null,false),modify:(old,fn)=>run(old,fn,true),close:()=>db.close()};
}
const esc=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const btn=(action,label)=>'<button class="simple-btn-soft" type="button" data-pa="'+action+'">'+esc(label)+'</button>';
const sel=(id,label,options)=>'<label>'+esc(label)+' <select data-p="'+id+'">'+options.map(([k,v])=>'<option value="'+esc(k)+'">'+esc(v)+'</option>').join('')+'</select></label>';
const checks=(id,label)=>'<label><input type="checkbox" data-p="'+id+'"> '+esc(label)+'</label>';
const txt=(id,label,max)=>'<label>'+esc(label)+'<br><textarea rows="2" data-p="'+id+'" maxlength="'+max+'" style="width:100%"></textarea></label>';
const localDate=t=>new Date(t).toLocaleString('zh-CN',{hour12:false});
const statsText=z=>'已知同意 1 人 · 未记录邀请总人数（不推算拒绝率） · 预计四轮 · 已交复测 '+z.attempted+'/4 · 经评阅 '+z.rated+'/4 · 独立判据未知 '+z.unknown+'/4 · 可比 '+z.comparable+'/2 对。拒绝、缺测不记零。';
export async function openGrowthPairs({doc=document,idb=window.indexedDB,clock=Date.now}={}){
  if(doc.querySelector('[data-growth-pairs-dialog]'))return;
  const d=doc.createElement('dialog');d.dataset.growthPairsDialog='';d.setAttribute('aria-label','两周个人对照');
  d.style.cssText='width:min(600px,90vw);max-height:85vh;overflow:auto;padding:clamp(14px,3vw,24px);color:var(--ink);background:var(--surface);border:1px solid var(--hairline-strong);border-radius:14px';
  d.innerHTML='<header><strong>两周个人对照 · 仅本机</strong> '+btn('close','关闭')+'</header><div data-p-body></div><p role="status" aria-live="polite"></p>';
  doc.body.appendChild(d);d.showModal();
  const body=d.querySelector('[data-p-body]'),status=d.querySelector('[role="status"]');
  let store,entry=null,screen='home',index=-1,confirming='',busy=false,closed=false,dirty=false;
  const mayLeave=()=>!dirty||doc.defaultView.confirm('有尚未保存的输入。放弃这些输入吗？');
  const unload=e=>{if(dirty){e.preventDefault();e.returnValue='';}};
  doc.defaultView.addEventListener('beforeunload',unload);
  d.addEventListener('input',()=>{dirty=true;});
  const field=k=>d.querySelector('[data-p="'+k+'"]'),value=k=>field(k).value.trim();
  d.addEventListener('close',()=>{closed=true;doc.defaultView.removeEventListener('beforeunload',unload);store?.close();d.remove();},{once:true});
  d.addEventListener('cancel',ev=>{if(busy||!mayLeave())ev.preventDefault();});
  async function act(e){
    const r=entry.record;entry=await store.modify(entry,()=>recordPair(r,e));
  }
  function draw(){
    const r=entry?.record,s=r?pairState(r):null;let html='';
    if(!r){
      html='<h3>用清单，还是用挑战提示？</h3><p>用四轮不同的合成逻辑练习和四道不同的新题对照。每对各试一种方式，第二对对调顺序。题包、审阅量尺和预算在开始时锁定。不是考试，也不算成长积分。</p><p>仅这台电脑保存；可不留作品，可随时跳过或删除。若认识题目、外援不同或没有不知分组的本地评阅人，结果可能一直是未知。</p>'+
      txt('direction','你想验证的方向（限可检验规则／约束推理，不填公司资料）',80)+'<p>'+sel('minutes','每次相同预算',[['15','15 分钟'],['10','10 分钟'],['20','20 分钟']])+' '+sel('days','四轮各自相隔',[['2','2 天'],['3','3 天'],['7','7 天']])+'</p><p>'+checks('consent','我自愿在本机冻结这轮；不邀请、不通知其他人')+'</p>'+btn('start','冻结题包与顺序，开始');
    }else if(screen==='review'){
      const eligible=r.blindOrder.filter(i=>s.rounds[i].answer?.allowReview && !s.rounds[i].rating);
      const i=eligible[0];index=i;
      if(i===undefined){html='<p>没有已授权的未评作品。</p>'+btn('home','退出评阅');}
      else{
        const q=s.rounds[i],a=q.answer;html='<h3>独立本地评阅 · 随机顺序</h3><p>请把本机交给另一位事先不知道分组的人。以下不显示方式、序号、日期或参与者身份；正文里若泄露条件请标待复核。无人可评就退出。</p><p>'+esc(BANK[q.bank][2])+'</p><blockquote style="white-space:pre-wrap">'+esc(a.body)+'</blockquote>'+
        SCORE.map((label,j)=>'<p>'+sel('mark'+j,label,[['','请选择'],['1','有证据'],['0','无证据'],['?','待复核']])+'</p>'+txt('reason'+j,'依据 '+(j+1)+'（指出答中的依据或缺口）',240)).join('')+'<p>'+checks('blind','我是非参与者，未见分组，依据首次答案评阅；无法盲判请退出')+'</p>'+btn('rate','封存三项评阅')+' '+btn('home','退出评阅');
      }
    }else if(screen==='practice'&&!s.stopped){
      const q=s.rounds[index],b=BANK[q.bank];html='<h3>练习：'+esc(b[0])+' · '+q.arm+'</h3><p>'+esc(b[1])+'</p><p>时间预算 '+r.minutes+' 分钟。可在纸上进行，不要求交作品。</p>'+
      (q.arm==='挑战'?'<p>把要验证的判断先写成一句话；能反驳它的情形是什么？不用这个步骤也行。</p>':'<p>按普通待办自行完成上面的任务。</p>')+
      (q.challengeHelp?'<p>通用参考：给结论注明成立的条件，别把未知写成肯定。本次已记录打开参考。</p>':btn('help','可选通用参考（两种方式相同）'))+
      '<p>'+sel('ps','训练实际外援',[['unknown','不记录／不确定'],['none','无额外帮助'],['outside','用了他人或额外资料']])+'</p><p>'+sel('burden','被打扰程度',[['unknown','不记录'],['0','0 无'],['1','1 轻'],['2','2 中'],['3','3 重']])+'</p><label>从准备到开始等待几分钟（选填） <input type="number" min="0" max="1440" data-p="wait"></label><p>'+btn('practice-save','结束这次练习，约定延迟复测')+' '+btn('home','稍后回来')+'</p>';
    }else if(screen==='answer'&&!s.stopped){
      const q=s.rounds[index];html='<h3>独立新题 · 首次作答</h3><p>'+esc(BANK[q.bank][2])+'</p><p>本页没有参考答案。从第一次展示题目起（包括关闭窗口的时间）计入约定预算，超时可以作答，但本轮不能作为可比的独立试次。可用纸笔，只填合成题，内容仅本机。</p>'+txt('answer','首次答复（可以不填，不填则不可判）',1200)+'<p>'+sel('aid','实际条件',[['unknown','不记录／不确定'],['none','未见过此题或解法，也无提示、外援'],['help','使用提示或实质外援'],['seen','此前见过本题、解法或强烈迁移提示']])+'</p><p>'+sel('conditions','与配对轮次所约定的预算／资料／难度',[['unknown','不确定'],['same','相近，未发现明显差异'],['different','明显不同（含疲劳／已学会前题套路）']])+'</p><p>'+checks('allow','允许另一位盲评人仅在本机查看本次答复（可撤回）')+'</p>'+btn('seal','封存首次答复')+' '+btn('home','稍后回来');
    }else{
      const z=pairResult(r);
      html='<h3>'+esc(r.direction)+'</h3><p>方案 '+V+' · 每轮 '+r.minutes+' 分钟 · 延迟 '+r.days+' 天；两对交叉顺序已冻结。候选题是合成练习，难度配平还须实际验证。参与者知道方式，只有评阅者应盲判。</p>';
      html+=s.rounds.map((q,i)=>{
        const ix=':'+i,b= BANK[q.bank],ready=s.rounds.slice(0,i).every(x=>x.skip||x.practice);
        let controls='',desc=q.skip?'已跳过，不算失败':q.answer?'首次答复已封存':q.practice?'复测开放：'+localDate(q.practice.at+r.days*DAY):ready?'可以练习':'按冻结顺序等待';
        if(!s.stopped&&!q.skip&&!q.answer&&ready){if(!q.practice){controls+=btn('practice'+ix,q.shownAt===null?'打开练习':'继续练习');}else if(clock()>=q.practice.at+r.days*DAY){controls+=btn('hold'+ix,'打开独立新题');}controls+=' '+btn('skip'+ix,'跳过这轮');}
        if(q.answer?.body)controls+=' '+btn('forget'+ix,'撤回本轮作品及评阅');
        if(q.rating){desc+=' · '+(q.disputed?'评阅有争议，待复核':'三项原始记录：'+q.rating.marks.map(x=>x===null?'?':x).join('/')+'。'+q.rating.reasons.join('；'));if(!s.stopped&&!q.disputed)controls+=' '+btn('dispute'+ix,'评阅有争议');}
        const myAnswer=q.answer?.body?'<details><summary>查看我的封存首答（不等于授权评阅）</summary><blockquote style="white-space:pre-wrap">'+esc(q.answer.body)+'</blockquote></details>':'';
        if(q.answer&&q.answer.at-q.holdAt>r.minutes*60000)desc+=' · 展题至提交超预算，不纳入独立比较';
        return '<section><p><strong>第 '+(i+1)+' 轮 · '+(!q.practice&&!ready?'未展示':esc(b[0]))+'</strong>　'+esc(desc)+'</p>'+controls+myAnswer+'</section>';
      }).join('');
      html+='<hr><p>'+statsText(z)+'</p>';
      if(s.rounds.every(q=>q.answer||q.skip)&&!s.stopped){
        html+=btn('review','进入独立评阅模式')+'<p>你还愿意再选挑战吗？ '+btn('yes','愿意')+' '+btn('no','不愿意')+' '+btn('unknown','不表态')+'</p>';
      }
      const userChoice={yes:'愿意',no:'不愿意',unknown:'不表态'};
      html+='<p>意愿：'+(userChoice[s.choice]||'未记录')+'。'+(s.stopped?'试验已停止，不作增益推断。':z.matchedRule?'两对记录命中事先约定的试算条件。题目难度尚未经独立校准，不能据此扩大试用或推断学习成效。':z.comparable===2?'本机已有两对可比观察；未达到或未确认下一轮自愿试用线。':'证据不足；缺测、无法盲评、见题或条件不等不算失败。')+'</p>'+
        '<p>题目不同、顺序效应、评阅者主观和自报偏差都可能影响结果。请勿据此认定能力或扩大推送。</p>'+(!s.stopped?btn('stop','停止此对照')+' ':'')+btn('delete','删除全部对照记录');
    }
    if(confirming)html+='<p role="group">确认'+(confirming==='delete'?'删除这次对照的全部本机记录':confirming==='stop'?'结束但保留已有记录':confirming.startsWith('forget')?'只清除本轮正文与评阅，不再纳入有效比较':'跳过此轮并记为未知')+'？ '+btn('confirm','确认')+' '+btn('cancel','取消')+'</p>';
    body.innerHTML=html;dirty=false;
  }
  d.addEventListener('click',async ev=>{
    const node=ev.target.closest('[data-pa]');if(!node||busy)return;
    const action=node.dataset.pa;status.textContent='';
    if(action==='close'){if(mayLeave())d.close();return;}
    if(!store)return;if((action==='home'||action==='help')&&!mayLeave())return;busy=true;
    try{
      if(action==='home'){screen='home';confirming='';}
      else if(action==='start'){insist(field('consent').checked,'需要自愿同意；也可以直接关闭。');const rec=startPairs({direction:value('direction'),days:+value('days'),minutes:+value('minutes'),now:clock()});entry=await store.modify(null,()=>rec);}
      else if(action==='cancel')confirming='';
      else if(action==='delete'||action==='stop'||action.startsWith('forget:')||action.startsWith('skip:'))confirming=action;
      else if(action==='confirm'){
        const [kind,n]=confirming.split(':');const i=n===undefined?-1:Number(n);
        if(kind==='delete')entry=await store.modify(entry,()=>null);
        else if(kind==='forget')entry=await store.modify(entry,r=>forgetPairBody(r,i));
        else if(kind==='skip'||kind==='stop')await act({type:kind,i,at:clock()});
        confirming='';screen='home';
      }else if(action.startsWith('practice:')){
        index=+action.split(':')[1];if(pairState(entry.record).rounds[index].shownAt===null)await act({type:'show',i:index,at:clock()});screen='practice';
      }else if(action==='help'){await act({type:'help',i:index,at:clock()});}
      else if(action==='practice-save'){const w=value('wait'),b=value('burden');await act({type:'practice',i:index,at:clock(),support:value('ps'),wait:w===''?null:+w,burden:b==='unknown'?null:+b});screen='home';}
      else if(action.startsWith('hold:')){index=+action.split(':')[1];if(pairState(entry.record).rounds[index].holdAt===null)await act({type:'hold',i:index,at:clock()});screen='answer';}
      else if(action==='seal'){await act({type:'answer',i:index,at:clock(),body:value('answer')||null,allowReview:field('allow').checked,support:value('aid'),conditions:value('conditions')});screen='home';}
      else if(action==='review'){screen='review';}
      else if(action==='rate'){await act({type:'rate',i:index,at:clock(),role:field('blind').checked?'independent-blind':'unconfirmed',marks:[0,1,2].map(j=>{const v=value('mark'+j);insist(v!=='','请逐项标记；不确定选待复核。');return v==='?'?null:+v;}),reasons:[0,1,2].map(j=>value('reason'+j))});}
      else if(action.startsWith('dispute:'))await act({type:'dispute',i:+action.split(':')[1],at:clock()});
      else if(enumOf(action,['yes','no','unknown']))await act({type:'choice',i:-1,at:clock(),value:action});
      draw();
    }catch(error){status.textContent=error.message;}finally{busy=false;}
  });
  try{store=await openPairStore(idb);if(closed){store.close();return;}entry=await store.load();if(!closed)draw();}
  catch(e){status.textContent='无法安全读取本机对照，未写入：'+e.message;}
}
