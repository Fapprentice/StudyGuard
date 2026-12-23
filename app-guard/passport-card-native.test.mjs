import assert from 'node:assert/strict';
import test from 'node:test';
import { encodePT37, pngSize } from './ui-modules/passport-card-ui.mjs';
import { passportToolCall } from './shared-tasks-badge.mjs';
const badge={host:'192.168.1.9',did:'001122334455'};
test('device card: target is pinned for both reads and writes before any tool starts',async()=>{
  for(const op of ['profile_read','profile_save']){
    for(const target of [null,{...badge,host:'192.168.1.10'},{...badge,did:'aabbccddeeff'}]){
      await assert.rejects(passportToolCall(badge,{operation:op,trustedLan:true,expectedTarget:target},{root:null}),/profile_target_changed/);
    }
    await assert.rejects(passportToolCall(badge,{operation:op,trustedLan:false,expectedTarget:badge},{root:null}),/trusted_lan_required/);
    await assert.rejects(passportToolCall(badge,{operation:op,trustedLan:true,expectedTarget:badge},{root:null}),/studio_bridge_not_configured/);
  }
});
test('portrait: PT37 wire format contains exactly the RGB565 LE pixels and opaque mask',()=>{
  const pix=new Uint8ClampedArray(96*138*4);pix.set([255,0,0,255,0,255,0,255,0,0,255,255]);
  const out=encodePT37(pix);
  assert.equal(out.length,28160);assert.deepEqual([...out.slice(0,14)],[80,84,51,55,0,100,0,0,0,248,224,7,31,0]);
  assert.ok(out.slice(-1656).every(v=>v===255));assert.equal(out[28160-1657],0);
  assert.throws(()=>encodePT37(new Uint8ClampedArray(100)),/invalid_portrait_pixels/);
});
test('portrait: reject non-PNG, empty or very large inputs before decoder',()=>{
  function header(w,h){const b=new Uint8Array(24);b.set([137,80,78,71,13,10,26,10,0,0,0,13,73,72,68,82]);const v=new DataView(b.buffer);v.setUint32(16,w);v.setUint32(20,h);return b;}
  assert.deepEqual(pngSize(header(96,138),100),[96,138]);
  for(const [hdr,size] of [[header(0,100),100],[header(4097,1),100],[header(4096,4096),100],[header(96,138),4194305],[new Uint8Array(24),100]])assert.throws(()=>pngSize(hdr,size));
});