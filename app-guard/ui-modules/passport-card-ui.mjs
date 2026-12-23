/* Local editor. No timers, persistence, device polling, or upload of source images. */
const fields = { name: ['姓名', 31], signature: ['签名', 95], city: ['城市', 47] };
const isText = (v, limit) => typeof v === 'string' && !/[\p{C}\p{Zl}\p{Zp}]/u.test(v) && new TextEncoder().encode(v).length <= limit;
const validProfile = p => p && Number.isInteger(p.version) && p.version >= 0 && p.version <= 0xffffffff && Object.entries(fields).every(([k,[,n]]) => isText(p[k],n));
export function encodePT37(rgba) {
  if (!(rgba instanceof Uint8ClampedArray) || rgba.length !== 96*138*4) throw Error('invalid_portrait_pixels');
  const out = new Uint8Array(8 + 96*138*2 + 96*138/8);
  out.set([80,84,51,55,0,100,0,0]); out.fill(255,8+96*138*2);
  for(let i=0,j=8;i<rgba.length;i+=4,j+=2) {
    const n=(rgba[i]&248)<<8 | (rgba[i+1]&252)<<3 | rgba[i+2]>>3;
    out[j]=n&255; out[j+1]=n>>8;
  }
  return out;
}
export function pngSize(header,bytes) {
  const sig=[137,80,78,71,13,10,26,10,0,0,0,13,73,72,68,82];
  if(!(header instanceof Uint8Array)||header.length<24||!sig.every((v,i)=>header[i]===v)||bytes>4194304||bytes<33)throw Error('请选择 4 MiB 以内的 PNG 图片。');
  const view=new DataView(header.buffer,header.byteOffset,header.byteLength), w=view.getUint32(16),h=view.getUint32(20);
  if(!w||!h||w>4096||h>4096||w*h>8000000)throw Error('图片过大：最长边 4096 像素，最多 800 万像素。');
  return [w,h];
}
function portrait({doc,root,put,input,button,post,target,guard}) {
  const area=put(doc,root,'fieldset');put(doc,area,'legend','头像工作台 · 本地裁切');
  put(doc,area,'p','选 PNG 后调节构图。预览和导出都不联网，原图、路径与元数据不发送给工牌。');
  const file=input(area,'选择 PNG 原图','file');file.accept='image/png';file.dataset.cardPortrait='file';
  const sliders=[['缩放',100,300,100],['水平位置',-100,100,0],['垂直位置',-100,100,0]].map(([label,min,max,value])=>{
    const s=input(area,label,'range',String(value));s.min=String(min);s.max=String(max);s.value=String(value);return s;});
  const canvas=put(doc,area,'canvas');canvas.width=96;canvas.height=138;canvas.style.cssText='width:144px;height:207px;image-rendering:pixelated;display:block';canvas.setAttribute('aria-label','工牌 96×138 像素头像预览');
  const status=put(doc,area,'p','未选择图片。'),link=put(doc,area,'a','导出工牌头像（PT37）');link.download='passport-portrait.pt37';link.hidden=true;
  const png=put(doc,area,'a','导出 PNG 给原 Studio');png.download='passport-portrait.png';png.hidden=true;png.style.marginInlineStart='1em';
  put(doc,area,'small','要走原版 Studio：选择导出的 PNG，用真彩模式、100% 缩放、居中，不会二次改变构图。');
  const net=put(doc,area,'fieldset');put(doc,net,'legend','发送到配对工牌 · 单次授权');
  const active=input(net,'允许对这台工牌进行本次安全头像操作','checkbox');
  put(doc,net,'p',target?'工牌 '+target.did+' · '+target.host+'。仅传已裁好的像素，不会发送原照片。':'先在设备设置中绑定工牌；本地预览和导出仍可用。');
  let prepared=null,revision=0,blob=null;
  const note=put(doc,net,'p','默认不连接工牌。此操作需要支持安全头像的新固件和本机桥。');note.setAttribute('role','status');note.dataset.portraitStatus='';
  const op=(operation,payload)=>post({action:'device_tool',operation,payload,expectedTarget:target,trustedLan:true});
  const wording=e=>({portrait_target_changed:'绑定目标已更换，请重新打开设备页。',pair_first:'请先完成设备配对。',upgrade_or_unreachable:'设备不支持安全头像或无法连接；未降级到旧传图方式。',secure_portrait_bridge_missing:'本机未安装安全头像桥。仍可预览和导出。',badge_busy:'设备忙，请稍后再核对。',storage_unavailable:'工牌存储不可用。'}[e.message]);
  const prepare=button(net,'核对设备（不传图片）',async()=>{
    const rev=++revision;prepared=null;send.disabled=true;
    if(!blob||!active.checked||!target){note.textContent='请先选图、核对目标并勾选单次授权。';return;}
    const selected=blob;note.textContent='正在核对安全头像能力；尚未传图。';
    try{
      const ack=await op('portrait_probe',{}),bytes=new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256',selected));
      if(rev!==revision||blob!==selected||!active.checked||!net.isConnected)return;
      if(ack.version!==1)throw Error('portrait_not_confirmed');
      const sha256=[...bytes].map(b=>b.toString(16).padStart(2,'0')).join('');
      prepared={sha256,bytes:selected,at:Date.now()};send.disabled=false;note.textContent='已确认工牌支持安全头像，尚未传图。请核对画面及目标后发送。';
    }catch(e){if(rev===revision)note.textContent=wording(e)||'未能验证设备能力，没有传图。';}
  });
  const send=button(net,'确认发送预览中的头像',async()=>{
    const selected=prepared;invalidate();if(!selected||!active.checked||!target||!net.isConnected||selected.bytes!==blob||Date.now()-selected.at>120000){note.textContent='确认已失效；请重新核对。';return;}
    if(!globalThis.confirm('把当前 96×138 像素头像发送到 '+target.did+'（'+target.host+'）并替换工牌头像？只传预览中的画面。')){note.textContent='已取消，没有发送头像。';return;}
    const dispatched=revision;active.checked=false;prepare.disabled=true;note.textContent='正在传输并核对设备回执。中断后不自动重发。';
    try{
      const result=await op('portrait_send',{confirm:true,portrait:btoa(String.fromCharCode(...selected.bytes)),sha256:selected.sha256});
      if(result.version!==1||result.sha256!==selected.sha256)throw Error('portrait_not_confirmed');
      note.textContent=(dispatched===revision?'工牌已核对保存的头像与此次发送内容一致':'上一张头像已核对保存，当前新预览未发送')+'（非实屏截图）。';
    }catch(e){note.textContent=wording(e)||'未能确认保存结果：可能已写入，请先检查工牌；不会自动重发。';}
  });send.disabled=true;prepare.disabled=true;
  function invalidate(){revision++;prepared=null;send.disabled=true;}
  function changed(){invalidate();prepare.disabled=!blob||!active.checked||!target;note.textContent='预览或授权已改变，需重新核对设备。';}
  active.onchange=changed;
  let picture=null,seq=0,href=null;
  const release=()=>{blob=null;changed();if(href)URL.revokeObjectURL(href);href=null;link.removeAttribute('href');link.hidden=true;png.removeAttribute('href');png.hidden=true;};
  const clear=()=>{seq++;release();if(picture){picture.close();picture=null;canvas.getContext('2d').clearRect(0,0,96,138);}};
  const draw=()=>{
    release();if(!picture)return;
    const ctx=canvas.getContext('2d'),s=Math.max(96/picture.width,138/picture.height)*Number(sliders[0].value)/100;
    const w=picture.width*s,h=picture.height*s,x=(96-w)*(1+Number(sliders[1].value)/100)/2,y=(138-h)*(1+Number(sliders[2].value)/100)/2;
    ctx.fillStyle='#101418';ctx.fillRect(0,0,96,138);ctx.drawImage(picture,x,y,w,h);
    const pixels=ctx.getImageData(0,0,96,138),bytes=encodePT37(pixels.data);
    for(let i=0;i<pixels.data.length;i+=4){const p=pixels.data;p[i]=(p[i]&248)|(p[i]>>5);p[i+1]=(p[i+1]&252)|(p[i+1]>>6);p[i+2]=(p[i+2]&248)|(p[i+2]>>5);}
    ctx.putImageData(pixels,0,0);
    href=URL.createObjectURL(new Blob([bytes],{type:'application/octet-stream'}));link.href=href;link.hidden=false;png.href=canvas.toDataURL('image/png');png.hidden=false;
    blob=bytes;changed();status.textContent='已在本机生成 96×138 RGB565 头像；没有发送。';
  };
  file.onchange=()=>{clear();const id=seq,src=file.files?.[0];status.textContent='未选择可预览的图片。';
    if(!src)return;
    const load=async()=>{pngSize(new Uint8Array(await src.slice(0,24).arrayBuffer()),src.size);
      const bitmap=await globalThis.createImageBitmap(src);if(id!==seq||!area.isConnected){bitmap.close();return;}picture=bitmap;draw();};
    load().catch(e=>{if(id===seq&&area.isConnected){clear();status.textContent='图片未采用：'+e.message;}});
  };
  for(const s of sliders)s.oninput=()=>{if(picture)draw();};
  return clear;
}
export function mountPassportCard({doc,device,put,input,button,post,badge,guard}){
  const root=put(doc,device,'details');root.dataset.passportCard='';put(doc,root,'summary','名片与头像');
  const box=put(doc,root,'fieldset');put(doc,box,'legend','工牌名片');
  const labels={},checks={};let baseline=null,preview=null,consentEpoch=0;
  const target=badge?{host:badge.host,did:badge.did}:null;
  put(doc,box,'p',target?'目标：'+target.did+' · '+target.host:'未配置工牌：仍可本地拟稿和裁切头像。');
  put(doc,box,'p','只改勾选的字段。留空并勾选表示清除；读取和写入都由你手动发起。');
  const trust=input(box,'这是可信局域网；名片内容经过签名但不加密','checkbox');
  const status=put(doc,box,'p','未读取设备，也未发送。');status.setAttribute('role','status');status.dataset.cardStatus='';
  const review=put(doc,box,'pre');review.style.whiteSpace='pre-wrap';
  const invalidate=()=>{preview=null;review.textContent='';send.disabled=true;};
  for(const [k,[label,limit]] of Object.entries(fields)){
    const row=put(doc,box,'div');
    checks[k]=input(row,'修改'+label,'checkbox');labels[k]=input(row,label+'（最多 '+limit+' 字节）','text');
    labels[k].dataset.cardField=k;checks[k].dataset.cardCheck=k;
    labels[k].oninput=checks[k].onchange=()=>{invalidate();status.textContent='草稿已更改，请重新预览。';};
  }
  const op=(operation,payload)=>{if(!target||!trust.checked)throw Error('请先配置工牌并确认可信局域网。');
    return post({action:'device_tool',operation,payload,trustedLan:true,expectedTarget:target});};
  const read=button(box,'读取工牌当前名片',async()=>{
    invalidate();baseline=null;
    if(!trusted())return;
    const epoch=consentEpoch,r=await op('profile_read',{});if(epoch!==consentEpoch||!trust.checked||!box.isConnected)return;
    if(!validProfile(r.profile))throw Error('工牌名片回复没有通过核对。');
    baseline={...r.profile};for(const k of Object.keys(fields))if(!checks[k].checked)labels[k].value=baseline[k];
    status.textContent='已读取：勾选要修改的字段，预览后再发送。';
  });read.disabled=!target;
  function trusted(){if(target&&trust.checked)return true;status.textContent='请先配置工牌并确认可信局域网。';return false;}
  const collect=()=>{const changes={};for(const [k,[label,n]] of Object.entries(fields)){
    if(!checks[k].checked)continue;const v=labels[k].value;
    if(!isText(v,n))throw Error(label+'超出字节限制，或含不可显示字符。');
    if(!baseline||v!==baseline[k])changes[k]=v;
  }return changes;};
  const describe=c=>Object.entries(c).map(([k,v])=>fields[k][0]+'：'+(v||'（清除）')).join('\n');
  button(box,'在本机预览改动',()=>{
    invalidate();const changes=collect();if(!Object.keys(changes).length){status.textContent='没有选中需要更改的字段。';return;}
    review.textContent=describe(changes);status.textContent=baseline?'尚未发送。请核对上方目标和以下内容。':'仅本地预览；发送前须手动读取工牌，再预览一次。';
    if(baseline&&target&&trust.checked){preview={changes,baseline:{...baseline},at:Date.now()};send.disabled=false;}
  });
  const send=button(box,'确认发送这次改动',async()=>{
    const approved=preview;if(!approved||!trusted())return;
    const same=JSON.stringify(collect())===JSON.stringify(approved.changes);
    invalidate();if(!same||Date.now()-approved.at>120000){status.textContent='预览已变化或过期；请重新核对。';return;}
    if(!globalThis.confirm('发送到 '+target.did+'（'+target.host+'）？\n'+describe(approved.changes)+'\n名片将在可信局域网中以未加密形式传输。')){status.textContent='已取消，没有发送。';return;}
    const epoch=consentEpoch;baseline=null;status.textContent='正在发送并回读；若中断，请先重新读取，不要盲目重试。';
    try{
      const {profile:p}=await op('profile_save',{confirm:true,baseline:approved.baseline,changes:approved.changes});
      if(epoch!==consentEpoch||!trust.checked||!box.isConnected)return;
      const wanted={...approved.baseline,...approved.changes};
      if(!validProfile(p)||Object.keys(fields).some(k=>p[k]!==wanted[k]))throw Error('profile_unverified');
      baseline=p;for(const k of Object.keys(fields)){if(labels[k].value===p[k])checks[k].checked=false;}
      status.textContent='名片已发送，工牌回读内容一致。';
    }catch(e){status.textContent=e.message==='profile_changed'||e.message==='profile_target_changed'?'工牌目标或原名片已经变化，未写入。请重新读取。':'未能确认写入结果：可能已经生效。请先重新读取工牌，不要直接重试。';throw e;}
  });send.disabled=true;
  trust.onchange=()=>{consentEpoch++;invalidate();baseline=null;status.textContent='授权已变化。需要发送时请重新读取。';};
  button(box,'取消预览',()=>{invalidate();status.textContent='已取消，没有发送。';});
  const dispose=portrait({doc,root,put,input,button,post,target,guard});return ()=>{consentEpoch++;invalidate();dispose();};
}
