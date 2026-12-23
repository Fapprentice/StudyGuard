import {openGrowthContinuation} from './growth-continuation-ui.mjs';
const words={select_local_private_interface:'请选择当前实际连接的私网 IPv4 接口。',selected_address_changed:'此配对绑定的是此前选用的局域网地址。请恢复原地址，或先在原会话停止授权再重新登记。',window_closed:'接收窗口已关闭。',open_window_first:'请先手动打开一次窗口，建立专用于直连的身份。',local_exchange_failed:'无法开启直连，请检查选中的地址和端口。不会自动切换到云或明文。'};
export async function openGrowthH1Lan({doc=document,source=null,beforeLink=null,post=async b=>{const r=await fetch('/api/growth-h1-lan',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(b)});const x=await r.json();if(!x.ok)throw Error(words[x.error]||x.error);return x;}}={}){
 if(doc.querySelector('[data-h1-lan]'))return;const d=doc.createElement('dialog');d.dataset.h1Lan='';doc.body.append(d);d.style.cssText='width:min(580px,92vw);max-height:83vh;overflow:auto';
 const add=(tag,txt,p=d)=>{const x=doc.createElement(tag);x.textContent=txt;p.append(x);return x;};
 add('h2','仅同一局域网 · 手机直连电脑');add('p','无需云授权。只在你选中的当前私网地址开启 5 分钟专用加密窗口。工牌、任务服务和成长原文不会暴露。云端和局域网的既有尝试不可相互迁移。');
 let view=add('section',''),err=add('p',''),busy=false,secretTimer;err.setAttribute('role','status');
 const button=(p,name,fn)=>{const b=add('button',name,p);b.type='button';b.onclick=async()=>{if(busy)return;busy=true;err.textContent='';try{await fn();}catch(e){err.textContent=String(e.message||'操作未完成');}finally{busy=false;}};};
 async function show(){clearTimeout(secretTimer);view.replaceChildren();const v=await post({action:'state'});const pick=add('select','',view);
  for(const n of v.interfaces){const opt=add('option',n.name+' · '+n.ip,pick);opt.value=n.ip;if(v.ip===n.ip)opt.selected=true;}pick.setAttribute('aria-label','选择私网地址');if(!v.interfaces.length)add('p','未检测到可用私网接口。',view);
  if(!v.active&&v.interfaces.length)button(view,'开启 5 分钟连接窗口',async()=>{if(doc.defaultView.confirm('只在选中网络临时开放续接，直到手动关闭或五分钟结束？')){await post({action:'open-window',ip:pick.value,confirm:true});await show();}});
  if(v.active){add('p','已开启，结束时间：'+new Date(v.expiresAt).toLocaleTimeString(),view);button(view,'立即关闭窗口',async()=>{await post({action:'close-window'});await show();});button(view,'当面显示手机专用邀请',async()=>{
    if(!doc.defaultView.confirm('邀请包含单台手机的本地传输凭据，仅当面或通过你控制的离线方式交给这台手机。不要发到聊天或云盘。'))return;
    const g=await post({action:'show-invite',confirm:true});view.querySelector('textarea')?.remove();const a=add('textarea','',view);a.readOnly=true;a.setAttribute('aria-label','手机专用邀请');a.value=JSON.stringify(g.invitation);clearTimeout(secretTimer);secretTimer=setTimeout(()=>{a.value='';a.remove();},30000);
   });}
  button(view,'打开此次局域网的挑战与回执',async()=>{const send=command=>post({action:'workspace',command});await send({action:'snapshot'});d.close();await openGrowthContinuation({doc,post:send,mode:'lan',source,beforeLink});});
  button(view,'重置已停止的直连配对',async()=>{if(doc.defaultView.confirm('仅对已经停止的直连授权重新登记。未完成撤回会阻止重置，原作答记录仍保留。')){await post({action:'reset-transport',confirm:true});await show();}});
  button(view,'关闭面板',()=>d.close());}
 d.addEventListener('close',()=>{clearTimeout(secretTimer);d.remove();},{once:true});d.showModal();try{await show();}catch(e){err.textContent=String(e.message);button(view,'关闭',()=>d.close());}
}