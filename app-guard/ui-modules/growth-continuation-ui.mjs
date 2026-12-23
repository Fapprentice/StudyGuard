import {ordinaryText,canAnswer,WIN_PACK} from './growth-h1-ordinary.mjs';
const make=(d,p,tag,txt)=>{const el=d.createElement(tag);if(txt!==undefined)el.textContent=txt;p.append(el);return el;};
const helps=[['unknown','不确定 / 不说明'],['none','独立，无提示'],['material','查资料'],['hint','看提示'],['example','看示例'],['external','外部帮助']];
const stages=[['practice','练习'],['waiting','等待复测'],['followup','复测'],['reflection','复盘']];
const textFor=(pairs,k)=>pairs.find(p=>p[0]===k)?.[1]??'未知';
export async function openGrowthContinuation({doc=document,source=null,beforeLink=null,mode='cloud',post=async command=>{const r=await fetch('/api/growth-continuation',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(command)});const out=await r.json();if(!out.ok)throw Error(out.error);return out;}}={}){
 if(doc.querySelector('[data-h1-dialog]'))return;
 const dlg=make(doc,doc.body,'dialog');dlg.dataset.h1Dialog='';dlg.setAttribute('aria-label','跨端续做一次挑战');dlg.style.cssText='width:min(620px,92vw);max-height:85vh;overflow:auto;padding:20px;border-radius:12px';
 make(doc,dlg,'h2',mode==='lan'?'仅同网直连 · 不经过云':source?'续接本机当前的同一道题':'跨端续做');make(doc,dlg,'p','独立于任务同步。只传选择的题号、阶段和实际帮助，不传答案、作品或能力判断。不是正式盲测。');
 const msg=make(doc,dlg,'p','');msg.setAttribute('role','status');const body=make(doc,dlg,'div');let busy=false,state;
 const confirm=label=>doc.defaultView.confirm(label);
 function button(p,label,fn){const b=make(doc,p,'button',label);b.type='button';b.style.cssText='margin:3px;padding:4px 10px';b.onclick=async()=>{if(busy)return;busy=true;msg.textContent='';try{await fn();}catch(e){const reasons={close_previous_stage_first:'同一尝试的上一阶段仍在交接。请先撤回上一阶段并收取远端确认，再发起新阶段；不会丢弃原作答。',protected_storage_required:'本机保护存储不可用。',wrong_grant:'授权不是本账号或本机。',invalid_public_key:'请输入另一设备的 43 位公开钥匙。',physical_confirmation_required:'请先在两台设备上分别核对公开指纹。',confirm_fingerprint_in_person:'两端指纹未确认一致。',unsupported_pack:'此设备没有对应题包，未签收。',handoff_denied:'对方未同意、权限已撤或已过期。',first_answer_required:'请输入首次作答，不会发到另一端。',already_sealed:'本项已封存，不能覆盖。',service_unavailable:'服务未启用，或暂时离线。',independent_grant_required:'需要专用 growth-h1 授权资料。'};msg.textContent='未完成：'+(reasons[e.message]||e.message);}finally{busy=false;}};return b;}
 const field=(p,label,val='',type='text')=>{const l=make(doc,p,'label',label+' '),x=make(doc,l,'input');x.type=type;x.value=val;x.autocomplete='off';return x;};
 const choice=(p,label,opts)=>{const l=make(doc,p,'label',label+' '),x=make(doc,l,'select');for(const [k,t] of opts){const o=make(doc,x,'option',t);o.value=k;}return x;};
 const call=async p=>{state=await post(p);draw();};
 const row=(p)=>make(doc,p,'p');
 function draw(){body.replaceChildren();button(body,'关闭',()=>dlg.close());if(state.revocationsPending)make(doc,body,'p','已删本机资料；另有 '+state.revocationsPending+' 个远端撤权待确认或自然到期。');
  if(mode==='cloud')button(body,'不用云：打开同网直连',async()=>{const {openGrowthH1Lan}=await import('./growth-h1-lan-ui.mjs');dlg.close();await openGrowthH1Lan({doc,source,beforeLink});});make(doc,body,'small','切换传输不复制已有续接。');
  if(!state.config&&mode==='lan'){make(doc,body,'p','请先在局域网入口完成显式登记。');}
  else if(!state.config){const b=make(doc,body,'details');make(doc,b,'summary','连接专用续接服务（默认关闭）');make(doc,b,'p','仅接受本人管理的 HTTPS 服务签发的独立 growth-h1 JSON。不要粘贴原手机用量、任务凭据或作品。');
   const g=field(row(b),'专用授权 JSON','','password');button(b,'仅配置并核对本设备',async()=>{let grant;try{grant=JSON.parse(g.value);}catch{throw Error('授权资料不是 JSON');}if(!confirm('同意使用此独立续接授权？此步不会发送挑战。'))return;await call({action:'configure',grant,confirm:true});});
  }else{
   const c=state.config;make(doc,body,'p','本机 '+c.deviceId+' → 对端 '+c.peerId+' · '+(c.verified?'已人工核对':'尚未核对公钥'));
   if(!c.verified&&!c.disconnecting){
    make(doc,body,'p','当面交给另一端的公开钥匙（不是私钥）：');make(doc,body,'code',c.pub);const pk=field(row(body),'另一端公开钥匙');
    button(body,'生成本机核对指纹',()=>call({action:'peer-key',publicKey:pk.value.trim()}));
    if(c.sas){make(doc,body,'p','本机指纹：'+c.sas.match(/.{4}/g).join('-')+'。请在另一台的屏幕比对，在此输入对方显示的指纹。');
     const code=field(row(body),'另一端显示的指纹');button(body,'已当面核实一致',()=>call({action:'verify',code:code.value.trim(),confirm:confirm('已查看另一端屏幕且指纹完全一致？')}));}
   }else if(!c.disconnecting){button(body,'手动收发及核对回执',()=>call({action:'sync'}));if(source){const n=make(doc,body,'section');make(doc,n,'h3','接续原本机尝试，而不是新开题');make(doc,n,'p','同一尝试 '+source.attemptId+' · '+textFor(stages,source.stage));const preview=make(doc,n,'pre',ordinaryText(source));preview.style.whiteSpace='pre-wrap';const sel=choice(row(n),'实际帮助',helps);sel.value=source.help;if(source.help==='hint')sel.disabled=true;const perm=field(row(n),'允许配对端回传三项评阅结果（不含原答）','','checkbox');button(n,'授权接续上面的原题',async()=>{if(confirm('只发同一尝试 ID、题包标识、阶段与所选帮助；不发自填目标、草稿或原答。对方须另行确认。')){await beforeLink?.(mode);await call({action:'offer-ordinary',...source,help:source.help==='hint'?'hint':sel.value,allowRubric:perm.checked,confirm:true});}});}const box=make(doc,body,'details');make(doc,box,'summary','发起一个公开练习');
    const prompt=choice(row(box),'公开题目',Object.entries(state.cases)),st=choice(row(box),'继续阶段',stages),help=choice(row(box),'实际帮助',helps),score=field(row(box),'允许对端回传三项评阅结果（不含原答）','','checkbox');
    button(box,'确认本次范围并存为待送',async()=>{if(confirm('本次只发送上述题号、阶段与帮助条件；对方也要同意，点击手动收发才联系服务。'))await call({action:'offer',challengeId:prompt.value,stage:st.value,help:help.value,allowRubric:score.checked,confirm:true});});
    for(const z of state.offers){const p=make(doc,body,'section');make(doc,p,'h3','待接受：'+z.from);make(doc,p,'p','尝试 '+z.attemptId+' · 来源仅为已配对设备。接受后可收取公开题包进度，'+(z.allowRubric?'允许回传三项量尺。':'不回送量尺。'));
     button(p,'同意这一次',async()=>{if(confirm('同意此设备本次续接及上面列出的量尺选项？'))await call({action:'accept',handoffId:z.handoffId,allowRubric:z.allowRubric,confirm:true});});}
   }
   button(body,c.disconnecting?'重试撤销设备授权':'停用此设备续接授权',async()=>{if(confirm('在本机立即停用，并尝试向服务端撤权？离线时不代表远端已清除。原答仍属于本机。'))await call({action:'disconnect'});});
  }
  for(const h of state.attempts){const s=make(doc,body,'section'),z=h.seed,hid=z.handoffId;
   const native=h.remoteMark?ordinaryText(h.remoteMark):null;make(doc,s,'h3',native?'原设备的普通本机尝试':h.remoteMark?state.cases[h.remoteMark.challengeId]:'本次续接');if(native){const original=make(doc,s,'pre',native);original.style.whiteSpace='pre-wrap';}make(doc,s,'small','尝试 '+z.attemptId);
   make(doc,s,'p',h.blocked==='another_stage_active'?'此待送项遇到另一有效阶段，已暂停；请核对原阶段，不影响其他尝试。':h.blocked?'授权结束：'+h.blocked:h.revoked?'本机已停；远端撤权待确认':h.active?'双方已同意 · 待发 '+h.pending+'，对端已取 '+h.deviceConfirmed+'（不代表已读）':'等待发送或对端同意');
   if(h.remoteMark)make(doc,s,'p',textFor(stages,h.remoteMark.stage)+'；'+textFor(helps,h.remoteMark.help));
   if(h.ownFirst){make(doc,s,'p','本机首答已封存 · '+textFor(helps,h.ownFirst.help));if(h.ownFirst.answer){const d=make(doc,s,'details');make(doc,d,'summary','查看本机保留的首答');make(doc,d,'p',h.ownFirst.answer);button(d,'只删除首答正文',async()=>{if(confirm('删除仅存本机的这份正文？'))await call({action:'forget',handoffId:hid});});}}
   if(h.peerFirst)make(doc,s,'p','另一设备报告已封存首答；本机没有看到其正文。');
   if(h.conflict)make(doc,s,'p','两端各有一份首答，独立性未核查；保留两份，不合并、不择高分。');
   if(h.review)make(doc,s,'p','对端所报告 · '+h.review.rubricVersion+' · '+h.review.marks.map(x=>x??'未知').join('／')+'（本机未看原作）');
   if(!h.blocked&&!h.revoked){if(native&&h.remoteMark.packVersion===WIN_PACK&&z.from===state.config?.deviceId)make(doc,s,'p','本机首答请返回原普通练习封存，不会生成第二份答案。');if(h.remoteMark&&canAnswer(h.remoteMark.stage)&&!(native&&h.remoteMark.packVersion===WIN_PACK&&z.from===state.config?.deviceId)&&!h.ownFirst&&!h.peerFirst){const ans=make(doc,s,'textarea');ans.maxLength=1200;ans.setAttribute('aria-label','本机首次作答');const help=choice(row(s),'实际帮助',helps),keep=field(row(s),'仅在本机保留首答文字','','checkbox');button(s,'封存首答，只发送封存标识',async()=>{if(confirm('封存不可覆盖。正文不会发送；未勾选保留时不保存正文。'))await call({action:'seal',handoffId:hid,answer:ans.value,help:help.value,keep:keep.checked,confirm:true});});}
    if(h.ownFirst?.answer&&z.allowRubric&&state.config?.deviceId===z.to){const m=['条件描述','论据','解释'].map(t=>choice(row(s),t,[['?','未知'],['0','未满足'],['1','满足']]));button(s,'授权回送这三项量尺',async()=>{if(confirm('回送最小三项量尺，绝不附作品？'))await call({action:'rubric',handoffId:hid,marks:m.map(x=>x.value==='?'?null:Number(x.value)),confirm:true});});}
    button(s,'撤回本次续接（不删原答）',async()=>{if(confirm('停止本次授权，丢弃待发及关联摘要，之后手动收发以确认远端？'))await call({action:'revoke',handoffId:hid});});
   }else if(h.blocked||h.revoked){button(s,'删除此轮本机副本',async()=>{if(confirm('清除本机此轮全部记录及本机首答？'))await call({action:'purge',handoffId:hid});});}
  }
 }
 dlg.addEventListener('close',()=>dlg.remove(),{once:true});dlg.addEventListener('keydown',ev=>ev.stopPropagation());dlg.showModal();try{await call({action:'snapshot'});}catch{msg.textContent='无法读取本机续接模块。';button(body,'关闭',()=>dlg.close());}
}
