// Opt-in local exercise notes. These are never learner scores or verified artifacts.
export const LAB_KEY = 'rule-experiment-v1';
export const DAY = 86400000;
const word = (v, allowed) => allowed.includes(v);
function requireValue(ok, msg) { if (!ok) throw new TypeError(msg); }
const text = (x, max) => typeof x === 'string' && x.length <= max;
const time = x => Number.isSafeInteger(x) && x >= 0 && x <= 8640000000000000 - 7 * DAY;
const allowedHelp = ['none','outside','unknown'];
const validFirst = (x, name) => {
  if (x === null) return true;
  return x && typeof x === 'object' && time(x.at) && text(x.answer,1200)
    && word(x.help, allowedHelp) && word(x.seen,['new','seen','unknown'])
    && typeof x.material === 'boolean' && typeof x.hint === 'boolean'
    && (x.material === Boolean(x.answer)) && (!x.answer || x.answer.trim() === x.answer) && x.stage === name;
};
export function checkRecord(s) {
  requireValue(s && s.schema === LAB_KEY && typeof s.id === 'string' && /^[a-z0-9-]{8,80}$/i.test(s.id)
    && Number.isSafeInteger(s.rev) && s.rev > 0 && Number.isInteger(s.seed) && s.seed >= 0 && s.seed <= 0xffffffff
    && word(s.route,['rule','counter']) && word(s.mode,['list','guided']) && word(s.delay,[2,3,7])
    && word(s.phase,['practice','wait','transfer','reflect','closed'])
    && typeof s.retest === 'boolean' && typeof s.hinted === 'boolean'
    && time(s.start) && text(s.goal,100) && s.goal.trim() && text(s.correction,400)
    && validFirst(s.practice,'practice') && validFirst(s.transfer,'transfer')
    && word(s.choice,[null,'continue','change','stop'])
    && (s.phase !== 'closed' || s.choice !== null) && (s.phase === 'closed' || s.choice === null)
    && (!s.practice ? s.due === null : (s.retest ? s.due === s.practice.at + s.delay*DAY : s.due === null))
    && (!s.practice || s.practice.at >= s.start)
    && (!s.transfer || (s.retest && s.practice && s.transfer.at >= s.due))
    && (s.phase !== 'practice' || (!s.practice && !s.transfer))
    && (!['wait','transfer'].includes(s.phase) || (s.retest && s.practice && !s.transfer))
    && (s.phase !== 'reflect' || (s.practice && (!s.retest || s.transfer))), '本机记录格式异常，请勿覆盖原记录。');
  return s;
}
export function startLab({id,seed,route,mode,delay,retest,goal}, now) {
  requireValue(typeof goal === 'string','请写下本次想验证的问题。');
  return checkRecord({schema:LAB_KEY,id,seed,route,mode,delay,retest,goal:goal.trim(),start:now,rev:1,phase:'practice',
    hinted:false,practice:null,transfer:null,due:null,choice:null,correction:''});
}
// The case text is synthesized locally and not the already published document example.
// Many answers are possible; do not grade open text or infer ability from interaction.
const contexts = [
  ['外观初筛','局部偏差','复拍仍在','同批光照改变','返看'],
  ['印刷复核','墨量偏差','复印仍在','同批换纸','复核'],
  ['装盒抽查','尺寸偏差','复量仍在','同批换量具','重检'],
  ['仓位核对','数量差','复点仍在','同批刚导入','盘点'],
  ['运输排班','延迟量','次日仍有','当日调班','追查'],
  ['书目录入','条目差','二录仍有','全册刚换版','核查']
];
export function caseCard(s, stage) {
  checkRecord(s);
  requireValue(stage === 'practice' || (stage === 'transfer' && ['transfer','reflect','closed'].includes(s.phase) && s.retest
    && (s.phase === 'transfer' || s.transfer)), '尚未开放这张题卡。');
  return ordinaryCardTemplate(s.seed,s.route,stage);
}
// Public ordinary practice only. No held-out paired comparison uses these templates.
export function ordinaryCardTemplate(seed,route,stage){
  requireValue(Number.isInteger(seed)&&seed>=0&&seed<=0xffffffff&&word(route,['rule','counter'])&&word(stage,['practice','transfer']),'未知普通题包');
  const s={seed,route};const transfer=stage==='transfer';
  const bits = transfer ? Math.imul(s.seed ^ 0x1717,2654435761)>>>0 : s.seed;
  if (transfer) {
    // Do not copy the practice rule/shape into a nominally different story.
    // Here an apparent high total can be many duplicate reports or independent evidence.
    const original = 4+bits%5, unique = 2+((bits>>>7)%3);
    const topic = (bits>>>10)%2 ? ['读者报错调查','书目条目','来自不同读者','已更换版本','查证']
      : ['设备工单分流','工单记录','独立站点数','共用同一采集器','走访'];
    const [heading,count,sources,conf,check]=topic;
    const rows=[[original+6,1,'是','暂缓'],[original,unique+1,'否',check],[original-1,1,'否','待补证'],[original+2,unique,'否',check],[original+3,unique,'是','样本矛盾']];
    const offset=(bits>>>1)%rows.length;
    return {heading,columns:[count,sources,conf,'既有处理'],rows:rows.slice(offset).concat(rows.slice(0,offset)),
      probes:[[original+8,1,'是','？'],[original+1,unique+2,'是','？']],
      ask:s.route==='rule'?'两个新案例先处理哪一个？给出你的分流条件，指出一条之前的判断在这里为什么可能失效，以及要核实的独立证据。':
        '同一批报错很多，可能是同源重复，也可能有多个独立来源。用新案例设计一次区分检验，并说明一个暂不能判定的情况。',
      hint:'总条数可能是重复消息。比较来源的独立性；观察到矛盾时，不要硬套上次规则。',
      review:'再看自己的原答：分流条件是否可执行？有没有解释两种来源并指出反例？什么独立核实能改变决定？对开放答案不提供唯一评分。'};
  }
  const [heading,a,b,c,verb]=contexts[(bits%3)+(transfer ? 3 : 0)];
  const lo=2+bits%4, hi=lo+3+((bits>>>7)%4);
  const known=[[hi,'是','否',verb],[lo,'否','是','暂不处理'],[hi+1,'否','是','暂不处理'],[lo-1,'是','否','暂不处理']];
  const by=(bits>>>5)%4;
  return {heading,columns:[a,b,c,'人工标记'],rows:known.slice(by).concat(known.slice(0,by)),
    probes:[[hi+2,'是','否','？'],[hi+2,'是','是','？']],
    ask:s.route==='rule'?'写下可执行的判断条件，预测两个问号。哪个更不确定？给出能推翻规则的一种情况。':
      '先提出两种都能解释观察的理由。用两个问号举出分歧，并设计一次能区分它们的检查。',
    hint:s.route==='rule'?'比较数值相近但复查条件不同的行。条件相互冲突时，你还缺哪条信息？':
      '试试让两种解释对同一个未标样例给出不同预测。下一次只改变一项条件。',
    review:'对照自己的原答：是否写出可执行的分支、识别另一个合理解释、提出可区分两种解释的检查？标签有限，不存在唯一答案。'};
}
export function advanceLab(state, a, now) {
  const s=checkRecord(state);
  requireValue(a && time(now),'无效操作或时间。');
  const next={...s,rev:s.rev+1};
  if(a.type==='stop') {
    requireValue(s.phase!=='closed','本次试验已结束。'); next.phase='closed';next.choice='stop';
  }else if(a.type==='correct'){
    requireValue(text(a.note,400),'更正最多 400 字。'); next.correction=a.note.trim();
  }else if(a.type==='forget'){
    requireValue(word(a.stage,['practice','transfer']) && s[a.stage], '不存在本阶段作答。');
    next[a.stage]={...s[a.stage],answer:'',material:false};
  }else if(a.type==='hint'){
    requireValue(['practice','transfer'].includes(s.phase) && !s.hinted && s.mode==='guided','不能打开提示。'); next.hinted=true;
  }else if(a.type==='submit'){
    requireValue(['practice','transfer'].includes(s.phase) && now >= s.start && (s.phase!=='transfer' || now>=s.due),'目前不能提交这张卡。');
    requireValue(word(a.help,allowedHelp) && word(a.seen,['new','seen','unknown']) && typeof a.keep==='boolean' && text(a.answer,1200),'请明确是否见过或使用帮助，正文最多 1200 字。');
    requireValue(!a.keep || a.answer.trim().length>0,'如不想保存作品，请取消保存正文。');
    next[s.phase]={stage:s.phase,at:now,material:a.keep,answer:a.keep?a.answer.trim():'',help:a.help,seen:a.seen,hint:s.hinted};
    next.hinted=false;
    if(s.phase==='practice' && s.retest){next.due=now+s.delay*DAY;next.phase='wait';}
    else next.phase='reflect';
  }else if(a.type==='unlock'){
    requireValue(s.phase==='wait' && now>=s.due,'还没到约定的复测时间。');next.phase='transfer';
  }else if(a.type==='choose'){
    requireValue(s.phase==='reflect' && word(a.choice,['continue','change','stop']),'请选择下一步。');next.phase='closed';next.choice=a.choice;
  }else throw new RangeError('未知的试验操作。');
  return checkRecord(next);
}
export function provenance(attempt) {
  if(!attempt || !attempt.material) return '未留作品，独立证据：未知';
  if(attempt.hint || attempt.help==='outside') return '使用过帮助，不能算独立表现';
  if(attempt.help==='unknown' || attempt.seen!=='new') return '熟悉度或外援不满足盲测，不能判独立';
  return '自述未见、未用帮助；首次正文已封存，尚未独立评阅';
}

