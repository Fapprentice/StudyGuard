import { mountPassportCard } from './passport-card-ui.mjs';
const put=(d,p,tag,txt='')=>{const e=d.createElement(tag);if(txt)e.textContent=txt;p.append(e);return e;};
const dateIn=(ms)=>{if(ms==null)return '';const x=new Date(ms);return new Date(ms-x.getTimezoneOffset()*60000).toISOString().slice(0,16);};
const statusName={peer_received:'另一授权端已取（不代表已读）',local:'仅本机',pending:'等待发送',cloud_received:'云已收（不代表另一端已取）',revocation_pending:'本机已停，远端撤权待处理',blocked:'发送受阻',conflict:'存在冲突'};
export async function openSharedTasks({doc=document,call:post=async data=>{const res=await fetch('/api/shared-tasks',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});const r=await res.json();if(!r.ok)throw new Error(r.error);return r;}}={}){
  if(doc.querySelector('[data-shared-workspace]'))return;
  const dialog=put(doc,doc.body,'dialog');dialog.dataset.sharedWorkspace='';dialog.setAttribute('aria-label','只管待办');dialog.style.cssText='width:min(680px,95vw);max-height:88vh;overflow:auto;border:1px solid #788995;border-radius:12px;padding:1.2em;color:#202730;background:#fafafa;';
  let disposeCard;
  dialog.addEventListener('close',()=>{disposeCard?.();dialog.remove();});dialog.showModal();
  const heading=put(doc,dialog,'h2','只管待办');heading.style.marginTop='0';
  const msg=put(doc,dialog,'p','本机优先 · 不记录学习表现');msg.setAttribute('role','status');
  const body=put(doc,dialog,'div');let state,busy=false;
  function button(p,txt,act){const e=put(doc,p,'button',txt);e.type='button';e.style.cssText='padding:.35em .65em;margin:.2em';e.onclick=()=>guard(act);return e;}
  async function guard(fn){if(busy)return;busy=true;try{await fn();}catch(e){const errors={protected_storage_required:'Windows 凭据保护不可用，已停止联网。仅本机任务不受影响。',read_again:'工牌上的按键设置在预览后已改变。请重新读取再保存。',screen_incomplete:'截图未完整收齐，没有显示残缺画面。',trusted_lan_required:'请先确认目前使用自己的可信局域网。',backup_too_large:'本机任务超过单份可恢复备份容量，未生成无法恢复的文件。',handoff_pending_receipt:'还有工牌操作未回传，请先在原管理端同步并核对。',legacy_backup_required:'请先备份并预览原清单，填写对应的已同步版本；有待回传操作时不能接管。',clear_owned_projection_first:'先在当前管理端撤下卡片并同步，确认设备已收；本机任务不会删除。',invalid_handoff_epoch:'交接代数或接收目标与已登记的交接不匹配。',handoff_in_progress:'工牌正在交接，完成或取消后再同步。',confirm_on_badge:'请在工牌任务页按提示长按下键确认，然后再认领。',todo_bound_elsewhere:'另一管理端仍持有工牌，请先在那一端发起交接。',share_active_occurrence_instead:'此期已完成，请选择当前待做的下期共享，以免重复生成。',studio_bridge_not_configured:'安全设备桥未配置，卡片仅保存在本机。',enroll_v3_required:'尚未启用加密单写协议。请先在设备工具完成带实体确认的交接；不会降级为明文。',existing_board_must_migrate:'已有工牌任务，请先在原管理端核对，未覆盖。',six_cards_full:'工牌六张已满，请先撤下另一张。',short_title_1_to_16:'工牌短标题只支持 1–16 个常用汉字或可打印英文字符，不能用表情。',badge_due_out_of_range:'工牌截止时间须为 2020–2099 年；可先撤下卡片，再改本机日期。',not_connected:'请先完成独立任务授权；仍可只存本机。',stale_view:'另一窗口已更改任务。请刷新后核对。',scope_changed:'授权已改变。旧操作不会改用新授权发送。',scope_denied:'当前授权不足。未将操作标成已送达。',conflict:'修改冲突，请分别核对。',invalid_dedicated_grant:'需要独立的任务授权，不能使用用量或健康凭据。',service_unavailable:'服务未升级或未开启；本机任务仍可用。',invalid_endpoint:'请输入 HTTPS Relay 根地址。',fetch_failed:'无法联系 Relay，操作保存在本机。'};msg.textContent=errors[e.message]||('操作没有完成：'+e.message);}finally{busy=false;}}
  const refresh=async()=>{state=await post({action:'snapshot'});render();};
  const send=async(x)=>{state=await post(x);render();};
  function input(p,label,type,value=''){const l=put(doc,p,'label',label+' ');const e=put(doc,l,'input');e.type=type;e.value=value;l.style.cssText='display:inline-block;margin:.25em';return e;}
  function select(p,label,options,value){const l=put(doc,p,'label',label+' '),s=put(doc,l,'select');for(const [v,t] of options){const o=put(doc,s,'option',t);o.value=v;}s.value=value;return s;}
  function form(p,r){const f=put(doc,p,'form'),d=r?.doc||{title:'',kind:'none',due:null,done:false};const title=input(f,'任务','text',d.title);title.maxLength=160;title.required=true;
    const k=select(f,'类型',[['none','无标签'],['main','主线'],['side','支线']],d.kind);
    const due=input(f,'截止','datetime-local',dateIn(d.due));const repeat=select(f,'重复',[['','不重复'],['daily','每天'],['weekdays','工作日'],['weekly','每周']],d.recurrence?.frequency||'');
    const tz=d.recurrence?.timeZone||Intl.DateTimeFormat().resolvedOptions().timeZone||'UTC';
    put(doc,f,'small','周期时区：'+tz);
    const save=put(doc,f,'button',r?'保存修改':'添加本机任务');save.type='submit';
    f.onsubmit=e=>{e.preventDefault();guard(async()=>{if(repeat.value&&!due.value)throw new Error('周期任务需要截止时间。');
      const fields={title:title.value.trim(),kind:k.value,due:due.value?new Date(due.value).getTime():null,done:d.done};
      if(repeat.value)fields.recurrence={frequency:repeat.value,timeZone:tz};
      await send(r?{action:'edit',id:r.id,ver:r.ver,doc:fields}:{action:'create',doc:fields});});};return f;
  }
  function render(){disposeCard?.();disposeCard=null;body.replaceChildren();msg.textContent='只管待办：云任务共享和显示到工牌分别选择；不上传作品或学习证据。';
    const ctl=put(doc,body,'section');button(ctl,'关闭',()=>dialog.close());button(ctl,'刷新本机',refresh);if(state.config)button(ctl,'立即同步云任务',()=>send({action:'sync'}));
    if(state.clearReceipts?.length){const receipts=put(doc,ctl,'details');put(doc,receipts,'summary','撤回与删除回执');for(const r of state.clearReceipts){const phase=!r.server?'本机已停，服务尚未确认':r.known===0?'服务已处理；没有可核实的对端清理回执':r.acked<r.known?'服务已处理；'+(r.known-r.acked)+' 个已知对端尚待取清理指令':'已知对端已取清理指令';put(doc,receipts,'p',(r.kind==='delete'?'删除':'撤回')+' · '+r.label+'：'+phase+'。不代表外部备份已擦除。');}}
    const cloud=put(doc,ctl,'details');put(doc,cloud,'summary','跨端任务授权（可选）');
    if(!state.config){put(doc,cloud,'p','使用管理员单独分配给本机的任务凭据。仅点击“验证授权”时连接；不会共享现有本机事项。');
      const base=input(cloud,'HTTPS 服务根地址','url'),dev=input(cloud,'授权设备 ID','text'),key=input(cloud,'专用令牌','password');key.autocomplete='off';
      button(cloud,'验证授权',()=>send({action:'connect',endpoint:base.value.trim(),deviceId:dev.value.trim(),token:key.value.trim()}));}
    else {put(doc,cloud,'p',state.config.disconnect?'已在本机停止，远端撤权待确认':('任务已单独授权：'+state.config.endpoint));if(!state.config.disconnect)button(cloud,state.config.auto?'关闭 90 秒自动同步':'启用 90 秒自动同步',()=>send({action:'autosync',enabled:!state.config.auto}));if(!state.config.disconnect)button(cloud,'停止本机共享',async()=>{if(globalThis.confirm('立即停止本机发送，从本机移除仅接收的副本，保留自己建立或明确另存的任务。需再同步一次停用设备授权；尚未结清的逐项撤回须另核对。其他端已持有的副本不会被远程抹掉。'))await send({action:'disconnect'});});}
    if(state.config?.disconnect)button(cloud,'仅忘记本机凭据（不确认远端）',async()=>{if(globalThis.confirm('远端撤权可能尚未办理。请联系管理员核实；确定只清除本机授权和待转交队列？'))await send({action:'forget'});});
    if(state.unconfirmedRemote)put(doc,cloud,'p','有一次远端撤权未经确认，请在服务管理端复核。');
    const device=put(doc,ctl,'details');put(doc,device,'summary','设备 · AI Passport');
    put(doc,device,'p','默认只在你点击时连接；可单独启用局域网工牌自动同步，不开云。旧版 LAN 只签名、不加密，请在原伴侣中确认可信网络；本入口不降级。凭据沿用原伴侣，不在这里输入。');
    const host=input(device,'已配对工牌的局域网 IPv4','text',state.badge?.host||''),did=input(device,'设备 ID（12 位）','text',state.badge?.did||'');
    button(device,'绑定这个地址',()=>send({action:'configure_badge',host:host.value.trim(),did:did.value.trim().toLowerCase(),confirm:true}));
    disposeCard=mountPassportCard({doc,device,put,input,button,post,badge:state.badge,guard});
    if(state.badge){
      button(device,'同步选中的卡片',()=>send({action:'badge_sync'}));
      if(state.badge.epoch>0&&!state.badge.offer)button(device,state.badge.auto?'关闭工牌自动同步':'启用工牌 90 秒自动同步（仅局域网）',()=>send({action:'badge_autosync',enabled:!state.badge.auto}));
      const tools=put(doc,device,'details');put(doc,tools,'summary','工牌遥控、截图、番茄与按键');
      put(doc,tools,'p','这些旧设备命令通过已配对的局域网连接；请求签名但内容/屏幕不加密。只在可信网络按需操作，无后台抓屏、不会上传，也不计学习成效。');
      const trusted=input(tools,'这是可信局域网，允许本页的手动操作','checkbox'),out=put(doc,tools,'p'),view=put(doc,tools,'div');
      const run=(operation,payload={})=>{if(!trusted.checked)throw new Error('trusted_lan_required');return post({action:'device_tool',operation,payload,trustedLan:true});};
      const apps=select(tools,'打开工牌应用',[['6','首页'],['22','工牌任务'],['19','StudyGuard'],['20','四级词卡'],['21','倒计时'],['12','番茄'],['23','四级挑战'],['3','小智'],['0','应用抽屉']],'6');
      button(tools,'打开所选应用',async()=>{await run('open',{app:Number(apps.value)});out.textContent='工牌接口已接受打开请求。';});
      button(tools,'抓取一张屏幕',async()=>{view.replaceChildren();if(!globalThis.confirm('仅手动读取当前工牌屏幕一次。画面可能含私人内容，不会上传。'))return;const r=await run('screen');const im=put(doc,view,'img');im.width=180;im.height=240;im.alt='本次工牌快照';im.src='data:image/png;base64,'+r.image;
        const save=put(doc,view,'a','保存这张截图');save.href=im.src;save.download='passport-screen.png';});
      const pomo=select(tools,'番茄计时',[['query','查看'],['start','开始专注'],['pause','暂停'],['resume','继续'],['reset','重置']],'query');
      button(tools,'执行计时操作',async()=>{if(pomo.value==='reset'&&!globalThis.confirm('要重置工牌当前番茄计时？'))return;const r=await run('pomo',{verb:pomo.value});out.textContent='番茄：'+(['待开始','运行中','暂停','已结束'][r.status]||'未知')+'，剩余 '+Math.floor(r.remaining/60)+'分'+r.remaining%60+'秒。';});
      const opts=[['default','原有功能'],['studyguard','StudyGuard'],['pomodoro','番茄'],['none','无操作']];const up=select(tools,'上键短按',opts,'default'),down=select(tools,'下键短按',opts,'default');let before=null;
      button(tools,'读取当前按键',async()=>{const r=await run('keys_read');before={expectedUp:r.up,expectedDown:r.down,at:Date.now()};up.value=r.up;down.value=r.down;out.textContent='已读取；只改短按，长按不变。';});
      button(tools,'保存并回读短按设置',async()=>{if(!before||Date.now()-before.at>120000)throw new Error('read_again');if(!globalThis.confirm('只改这台工牌上/下键的短按动作？'))return;const r=await run('keys_save',{up:up.value,down:down.value,expectedUp:before.expectedUp,expectedDown:before.expectedDown});before=null;out.textContent='工牌回读：上键 '+(opts.find(x=>x[0]===r.up)?.[1]||r.up)+'，下键 '+(opts.find(x=>x[0]===r.down)?.[1]||r.down)+'。';});
      const hand=put(doc,device,'details');put(doc,hand,'summary','安全接管／移交工牌');
      put(doc,hand,'p','发起→在工牌任务页长按下键→在接收端认领。普通交接前请在当前端撤下已发送卡片并同步；不清除本机任务。旧清单可先用下方迁移预览核对并备份，再填原版号。');
      const target=input(hand,'接收端配对 ID（本机填 self）','text','self'),base=input(hand,'旧清单已同步版本（可选）','number');
      button(hand,'发起实体确认',async()=>{if(!globalThis.confirm('工牌将交给指定的已配对设备。旧清单迁移须已备份并核对原文件，未回传或不一致将拒绝。继续？'))return;
        const q={action:'badge_offer',target:target.value.trim(),confirm:true};if(base.value!=='')q.legacyBase=Number(base.value);await send(q);});
      if(state.badge.offer)put(doc,hand,'p','本机有交接请求，交接代数 '+state.badge.offer.epoch+'；请在工牌确认。未确认不等于成功。');
      const prior=input(hand,'原管理端显示的交接代数','number',state.badge.offer?String(state.badge.offer.epoch):'');
      button(hand,'实体确认后认领',async()=>{if(prior.value===''||!globalThis.confirm('已在手持工牌确认交接？只接受本机配对身份和下一代的空清单。'))return;await send({action:'badge_claim',epoch:Number(prior.value),confirm:true});});
      if(state.badge.offer)button(hand,'终止本机等待',async()=>{if(globalThis.confirm('仅取消本机等待，不撤销设备上的交接。未实际交接时，请等待工牌请求过期后再同步。'))await send({action:'badge_cancel',confirm:true});});
    }
    put(doc,device,'p','设备工具：原伴侣仍提供设备遥控与截图、摘要、番茄、首页按键、名片头像、桌宠、手动音频和固件维护。此入口是打开既有程序，不是静默启用同步。');
    button(device,'打开原有设备工具',()=>send({action:'studio_tools'}));
    const migration=put(doc,body,'details');put(doc,migration,'summary','从原桌面伴侣导入（先预览，不接管设备）');
    put(doc,migration,'p','手选原 badge-todo.json，只读预览活动清单。只导入勾选项到本机，保留原文件，不共享、不投卡、不按同名合并。');
    button(migration,'导出本机任务备份（明文）',async()=>{if(!globalThis.confirm('导出的 JSON 含任务标题和日期，不含凭据、作品或投卡权。仅保存到可信位置。'))return;
      const data=await post({action:'export_portable'}),url=URL.createObjectURL(new Blob([JSON.stringify(data.backup)],{type:'application/json'}));
      const link=put(doc,migration,'a','下载本机任务备份');link.href=url;link.download='StudyGuard-local-tasks.json';link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),2000);});
    const sg=put(doc,migration,'details');put(doc,sg,'summary','从 StudyGuard 原学习任务中另存普通事项');put(doc,sg,'p','只读预览现有任务标题、是否主线和完成状态；不读取作品文件，不带提交正文、奖励、健康、评语或原凭据。不改变学习计划。');
    const oldSg=put(doc,sg,'div');button(sg,'预览本机原学习任务',async()=>{const v=await post({action:'preview_studyguard'});oldSg.replaceChildren();if(!v.items.length){put(doc,oldSg,'p','没有带稳定编号、可导入的原任务。');return;}
      const pick=v.items.map(x=>({id:x.id,c:input(oldSg,x.fields.title+(x.fields.done?'（已完成）':''),'checkbox')}));button(oldSg,'仅将勾选的原任务另存为本机待办',()=>send({action:'import_studyguard',revision:v.revision,ids:pick.filter(x=>x.c.checked).map(x=>x.id)}));});
    const trans=put(doc,migration,'details');put(doc,trans,'summary','与 Android 交换选定的本机任务文件');
    put(doc,trans,'p','不经过云。先勾选要导出的任务；明文含所选标题、类型、期限、状态、重复。另一台导入后是独立副本，不会同步更改、投卡或传凭据。');
    const selected=state.rows.filter(r=>!r.deleted).map(r=>({id:r.id,c:input(trans,r.doc.title,'checkbox')}));
    button(trans,'导出勾选项给另一端',async()=>{const ids=selected.filter(x=>x.c.checked).map(x=>x.id);if(!ids.length)throw new Error('请先选择导出项。');if(!globalThis.confirm('将 '+ids.length+' 个选定任务另存为明文文件？'))return;
      const data=await post({action:'export_transfer',ids}),url=URL.createObjectURL(new Blob([JSON.stringify(data.backup)],{type:'application/json'}));const a=put(doc,trans,'a');a.href=url;a.download='StudyGuard-task-transfer.json';a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),2000);});
    const other=input(trans,'选择另一端导出的任务文件','file'),pick=put(doc,trans,'div');other.accept='.json,application/json';
    other.onchange=()=>guard(async()=>{pick.replaceChildren();const f=other.files?.[0];if(!f)return;if(f.size>510000)throw new Error('任务文件超过本地容量。');const x=JSON.parse(await f.text());if(x.format!=='studyguard-task-transfer-v1'||!Array.isArray(x.items)||x.items.length>2000)throw new Error('不是有效的跨端任务文件。');
      const choices=x.items.map(i=>({item:i,c:input(pick,String(i.fields?.title||'无标题'),'checkbox')}));
      button(pick,'仅把选中的任务导入本机',async()=>{const items=choices.filter(y=>y.c.checked).map(y=>y.item);if(!items.length)throw new Error('请先选择导入项。');await send({action:'import_transfer',data:{format:x.format,sourceId:x.sourceId,items}});});});
    const restore=input(migration,'恢复本机备份','file');restore.accept='.json,application/json';
    restore.onchange=()=>guard(async()=>{const f=restore.files?.[0];if(!f)return;if(f.size>510000)throw new Error('备份超出当前恢复容量。');const data=JSON.parse(await f.text());
      if(data.format!=='studyguard-local-tasks/1'||!Array.isArray(data.rows))throw new Error('不是 StudyGuard 本机备份。');
      if(globalThis.confirm('备份含 '+data.rows.length+' 项。仅补入缺少的本机任务；已有或在本机删除的 ID 不覆盖，不恢复共享/投卡授权。'))await send({action:'restore_portable',data});});
    const file=input(migration,'原 Studio 清单文件','file');file.accept='.json,application/json';const preview=put(doc,migration,'div');
    file.onchange=()=>guard(async()=>{preview.replaceChildren();const f=file.files?.[0];if(!f)return;if(f.size>1048576)throw new Error('文件超过预览容量。');
      const data=JSON.parse(await f.text()),src=data.active;if(!/^[a-f0-9]{64}$/.test(src)||!data.lists||!Object.hasOwn(data.lists,src))throw new Error('没有有效的活动清单。');
      const old=data.lists[src];if(!Array.isArray(old.items)||old.items.length>6||old.flight||old.seq!==old.sent)throw new Error('旧清单有未发送更改或资料不完整。请先用原伴侣同步。');
      put(doc,preview,'p','已核对清单版本：'+old.sent+' · 共 '+old.items.length+' 项。');const tz=Intl.DateTimeFormat().resolvedOptions().timeZone||'UTC',rows=[];for(const r of old.items){
        if(!Number.isSafeInteger(r.id)||r.id<1||typeof r.text!=='string'||typeof r.done!=='boolean')throw new Error('任务格式无效。');
        const c=input(preview,r.text,'checkbox'),fields={title:r.text,kind:r.kind||'none',due:r.due?r.due*1000:null,done:r.done};
        if(r.repeat)fields.recurrence={frequency:r.repeat,timeZone:tz};rows.push({c,legacyId:r.id,doc:fields});}
      put(doc,preview,'p','原版本地周期时区按 '+tz+' 解释。导入的任务与原清单彼此独立。');
      button(preview,'仅将勾选项导入到本机',()=>send({action:'import_legacy',source:src,rows:rows.filter(x=>x.c.checked).map(({legacyId,doc})=>({legacyId,doc}))}));});
    put(doc,body,'h3','新建');form(body);put(doc,body,'h3','我的任务');
    if(!state.rows.length)put(doc,body,'p','暂无任务。输入标题并按 Enter 即可保存本机。');
    for(const r of state.rows){const row=put(doc,body,'article');row.dataset.taskId=r.id;row.style.cssText='border-top:1px solid #ccd2d8;padding:.7em 0';const action=(a,extras={})=>send({action:a,id:r.id,ver:r.ver,...extras});
      put(doc,row,'strong',(r.deleted?'已删除 · ':r.doc.done?'已完成 · ':'')+r.doc.title);
      put(doc,row,'p',[statusName[r.status]||r.status, r.error||'',r.card?(r.cardError?'卡片字段超范围 · 保留原投影':r.cardAck?'工牌已收':'已选卡 · 待送'):'未选卡',r.doc.kind==='none'?'':r.doc.kind==='main'?'主线':'支线',r.doc.due?new Date(r.doc.due).toLocaleString():'',r.doc.recurrence?.frequency||''].filter(Boolean).join(' · '));
      if(r.conflict){put(doc,row,'p','本机：'+JSON.stringify(r.conflict.local));put(doc,row,'p','远端：'+JSON.stringify(r.conflict.remote.fields||r.conflict.remote.state));button(row,'使用远端版本',()=>action('resolve',{choice:'remote'}));if(r.conflict.remote.state==='live')button(row,'明确保留本机版本',()=>action('resolve',{choice:'local'}));button(row,'另存本机副本',()=>action('resolve',{choice:'copy'}));}
      if(r.deleted)continue;
      button(row,r.doc.done?'标为未完成':'标为完成',()=>action('edit',{doc:{...r.doc,done:!r.doc.done}}));
      const editor=put(doc,row,'details');put(doc,editor,'summary','编辑标题／截止／重复');form(editor,r);
      if(r.receivedOnly&&r.sharing)button(row,'另存一份独立本机副本',async()=>{if(globalThis.confirm('建立独立副本？之后远端撤回不会删除你明确另存的这份。'))await action('copy_local');});
      if(r.sharing)button(row,'停止共享此项',()=>action('withdraw'));else if(!r.conflict&&state.config&&!state.config.disconnect&&r.status!=='revocation_pending')button(row,'仅共享此任务到云',()=>action('share'));
      if(r.card){const short=input(row,'卡片短名','text',r.card.title);button(row,'更新卡片短名',()=>action('card',{shortTitle:short.value.trim()}));button(row,'撤下卡片（保留任务）',()=>action('card',{shortTitle:null}));}else{const short=input(row,'工牌短标题','text',[...r.doc.title].length<=16?r.doc.title:'');button(row,'选择上卡',()=>action('card',{shortTitle:short.value.trim()}));}
      button(row,'删除任务',()=>{if(globalThis.confirm('删除这项任务？工牌撤下和云删除须另获接收回执。'))return action('delete');});
    }
  }
  await guard(refresh);
}