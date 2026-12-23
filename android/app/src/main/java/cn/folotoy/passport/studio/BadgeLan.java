package cn.folotoy.passport.studio;

import android.content.Context;
import android.os.SystemClock;
import org.json.*;
import java.net.*;
import java.security.*;
import java.util.*;

/** Synchronous direct companion client. Call from a worker, NOT the Android UI thread.
 * LAN messages are authenticated requests, NOT encrypted. Ordinary firmware replies
 * are source + request-id matched, not cryptographic receipts; TODO2 replies are MACed.
 * This class never starts a voice lease or a poller. */
public final class BadgeLan {
    private final Context ctx; private final BadgeVault vault;
    private Peer last,pendingPeer; private BadgeWire.Pair pending; private byte[] remote; private long expires;
    private static final Set<String> ALLOWED=new HashSet<>(Arrays.asList("app_open","app_set_enabled","settings_set",
        "home_keys_get","home_keys_set","pomodoro","profile_get","profile_set","xiaozhi_converse","xiaozhi_end",
        "music_netease","studyguard_sync","studyguard_next","passport_todo_pull2","passport_todo_push2","screen_capture","avatar_pull","avatar_upload"));
    public BadgeLan(Context ctx){this.ctx=ctx.getApplicationContext();vault=new BadgeVault(this.ctx);}
    static final class Peer{
        final BadgeRoute route;final int ip;final String host,did;final byte[] nonce;final JSONObject meta;
        Peer(BadgeRoute route,int ip,JSONObject d){
            if(!Boolean.TRUE.equals(d.opt("ok"))||!(d.opt("auth") instanceof Number)||d.optInt("auth")!=1)
                throw new IllegalArgumentException("signed_firmware_required");
            this.route=route;this.ip=ip;
            try{host=BadgeRoute.addr(ip).getHostAddress();}catch(Exception e){throw new IllegalArgumentException("bad_address",e);}
            if(!host.equals(d.optString("ip")))throw new IllegalArgumentException("address_mismatch");
            did=BadgeWire.hex(BadgeWire.hex(d.optString("did"),6));nonce=BadgeWire.hex(d.optString("dn"),8);meta=d;
        }
    }
    static int id(){return 1+BadgeWire.RNG.nextInt(Integer.MAX_VALUE-1);}
    static JSONObject req(int id,String op)throws JSONException{return new JSONObject().put("id",id).put("op",op);}
    static JSONObject fail(String e)throws JSONException{return new JSONObject().put("ok",false).put("error",e);}
    private Peer resolve(String host)throws Exception{
        List<BadgeRoute> links=BadgeRoute.links(ctx);int rid=id();JSONObject d=req(rid,"discover").put("cid",BadgeWire.hex(vault.cid()));
        byte[] msg=BadgeWire.bytes(d.toString());
        String saved=vault.did(),preferred=!host.isEmpty()?host:!vault.host().isEmpty()?vault.host():last==null?"":last.host;
        if(!preferred.isEmpty()){
            int ip=BadgeWire.ipv4(preferred);boolean candidate=false;
            for(BadgeRoute route:links)if(BadgeWire.hostOnLink(ip,route.local,route.prefix)){
                candidate=true;
                try{
                    Peer p=new Peer(route,ip,route.rpc(ip,rid,msg,900));
                    if(saved.isEmpty()||saved.equals(p.did))return last=p;
                    if(!host.isEmpty())throw new SecurityException("different_badge_forget_first");
                }catch(SocketTimeoutException ignored){/* rediscover after DHCP changes */}
            }
            if(!host.isEmpty())throw new IllegalStateException(candidate?"device_offline":"not_on_local_link");
        }
        ArrayList<Peer> replies=new ArrayList<>();Map<String,Peer> matches=new LinkedHashMap<>();
        for(BadgeRoute route:links)route.scan(msg,rid,replies);
        for(Peer p:replies)if(saved.isEmpty()||saved.equals(p.did))matches.put(p.did+"@"+p.host,p);
        if(matches.isEmpty())throw new IllegalStateException("device_offline");
        if(matches.size()!=1)throw new IllegalStateException("multiple_badges_enter_ip");
        return last=matches.values().iterator().next();
    }
    /** 'status' discovers even before pairing. pair_begin is always an explicit caller action.
     * 'forget' only removes credentials on this phone. All other allowed ops are signed. */
    static final Object CLIENT_LOCK=new Object();
    public JSONObject call(String op,JSONObject args)throws Exception{synchronized(CLIENT_LOCK){return dispatch(op,args);}}
    private JSONObject dispatch(String op,JSONObject args)throws Exception{
        if(args==null)args=new JSONObject();
        if(op.equals("forget")){vault.forget();last=null;clearPair();return new JSONObject().put("ok",true);}
        String host=args.optString("host","").trim();
        if(op.equals("pair_finish"))return finish(host,args.optString("code",""));
        if(!(op.equals("status")||op.equals("pair_begin")||ALLOWED.contains(op)))return fail("unsupported_operation");
        Peer peer=resolve(host);
        if(args.has("expectDid")&&!peer.did.equals(args.getString("expectDid")))return fail("different_badge");
        if(op.equals("pair_begin")){
            if(peer.did.equals(vault.did())&&Boolean.TRUE.equals(peer.meta.opt("known")))return fail("already_paired");
            clearPair(); BadgeWire.Pair candidate;
            try{candidate=new BadgeWire.Pair();}catch(GeneralSecurityException e){return fail("system_x25519_unavailable");}
            int rid=id();JSONObject q=req(rid,op).put("cid",BadgeWire.hex(vault.cid())).put("pub",BadgeWire.hex(candidate.raw)).put("name","Android Studio");
            JSONObject r=peer.route.rpc(peer.ip,rid,BadgeWire.bytes(q.toString()),2500);
            if(!r.getBoolean("ok"))return r;
            byte[] pub=BadgeWire.hex(r.getString("pub"),32);int ttl=r.optInt("ttl",0);
            if(ttl<1||ttl>60)throw new SecurityException("invalid_pair_ttl");
            pending=candidate;pendingPeer=peer;remote=pub;expires=SystemClock.elapsedRealtime()+ttl*1000L;
            return new JSONObject().put("ok",true).put("ttl",ttl).put("did",peer.did).put("host",peer.host);
        }
        if(!peer.did.equals(vault.did()) || !Boolean.TRUE.equals(peer.meta.opt("known"))){
            if(!op.equals("status"))return fail("not_paired");
            return new JSONObject().put("ok",true).put("paired",false).put("host",peer.host).put("did",peer.did)
                    .put("fw",peer.meta.optString("fw")).put("reply_verified",false);
        }
        byte[] key=vault.key(peer.did);
        try{
            String binding=BadgeWire.hex(BadgeWire.mac(key,BadgeWire.bytes("PPv1-local-binding"),vault.cid(),BadgeWire.hex(peer.did,6)));
            if(args.has("expectBinding")&&!binding.equals(args.getString("expectBinding")))return fail("different_binding");
            if(op.equals("screen_capture")||op.equals("avatar_pull")||op.equals("avatar_upload"))return BadgeMedia.run(op,args,peer,payload->BadgeWire.envelope(key,vault.cid(),peer.nonce,vault.next(),payload));
            int rid=id();JSONObject q=req(rid,op);Iterator<String> it=args.keys();
            while(it.hasNext()){
                String k=it.next();if(k.equals("host")||k.equals("expectDid")||k.equals("expectBinding")||k.equals("readOnlyStatus")||k.equals("epoch"))continue;
                if(Arrays.asList("op","id","cid","did","dn","challenge","proof","voice_challenge","voice_realtime","code").contains(k))
                    throw new IllegalArgumentException("reserved_parameter");
                q.put(k,args.get(k));
            }
            if(op.equals("status")&&!Boolean.TRUE.equals(args.opt("readOnlyStatus")))q.put("epoch",System.currentTimeMillis()/1000);
            boolean todo=op.startsWith("passport_todo_");String challenge=todo?BadgeWire.hex(BadgeWire.random(8)):"";
            if(todo)q.put("challenge",challenge);
            JSONObject r=signed(peer,rid,q,key);
            if(!r.getBoolean("ok"))return r; // do not auto-retry a mutation after an ambiguous UDP result
            if(todo){
                verifyTodo(key,challenge,r);
                if(op.endsWith("push2")&&(strictInt(q,"rev",1)!=strictInt(r,"rev",1)||r.getJSONArray("changes").length()!=0))
                    throw new SecurityException("wrong_todo_ack");
            }
            if(op.equals("status")){
                if(!peer.did.equals(r.optString("did"))||!BadgeWire.hex(peer.nonce).equals(r.optString("dn"))||
                        !(r.opt("auth") instanceof Number)||r.optInt("auth")!=1||!Boolean.TRUE.equals(r.opt("known")))throw new SecurityException("status_identity_changed");
                vault.seen(peer.host);r.put("paired",true).put("host",peer.host);
            }
            return r.put("reply_verified",todo).put("did",peer.did).put("binding",binding);
        }finally{Arrays.fill(key,(byte)0);}
    }
    private JSONObject signed(Peer p,int id,JSONObject q,byte[] key)throws Exception{
        byte[] packet=BadgeWire.envelope(key,vault.cid(),p.nonce,vault.next(),BadgeWire.bytes(q.toString()));
        return p.route.rpc(p.ip,id,packet,1500);
    }
    private void clearPair(){pending=null;pendingPeer=null;remote=null;expires=0;}
    private JSONObject finish(String host,String code)throws Exception{
        if(!code.matches("[0-9]{6}"))return fail("bad_format");
        if(pending==null||pendingPeer==null||SystemClock.elapsedRealtime()>=expires){clearPair();return fail("pairing_expired");}
        Peer p=pendingPeer;
        if(!host.isEmpty()&&!p.host.equals(host))return fail("different_pairing_target");
        byte[][] triple=pending.derive(vault.cid(),remote,code);
        try{
            int rid=id();JSONObject q=req(rid,"pair_finish").put("cid",BadgeWire.hex(vault.cid())).put("proof",BadgeWire.hex(triple[0]));
            JSONObject r=p.route.rpc(p.ip,rid,BadgeWire.bytes(q.toString()),2000);
            if(!r.getBoolean("ok")){
                if(!"bad_code".equals(r.optString("error"))||r.optInt("left",0)<=0)clearPair();return r;
            }
            if(!MessageDigest.isEqual(BadgeWire.hex(r.optString("confirm"),32),triple[2])){clearPair();throw new SecurityException("confirmation_mismatch");}
            vault.adopt(p.did,p.host,triple[1]);clearPair();
            return new JSONObject().put("ok",true).put("paired",true).put("did",p.did).put("host",p.host);
        }finally{for(byte[] b:triple)Arrays.fill(b,(byte)0);}
    }
    static int strictInt(JSONObject j,String field,int min){
        Object n=j.opt(field);
        if(!(n instanceof Integer||n instanceof Long)||((Number)n).longValue()<min||((Number)n).longValue()>Integer.MAX_VALUE)
            throw new IllegalArgumentException("malformed_reply");
        return ((Number)n).intValue();
    }
    static void verifyTodo(byte[] key,String c,JSONObject r)throws Exception{
        if(!c.matches("[0-9a-f]{16}"))throw new SecurityException("invalid_challenge");
        int rev=strictInt(r,"rev",0);JSONArray changes=r.getJSONArray("changes");if(changes.length()>6)throw new SecurityException("too_many_changes");
        StringBuilder b=new StringBuilder("todo2:").append(c).append(':').append(rev).append(':');Set<Integer> ids=new HashSet<>();
        for(int i=0;i<changes.length();i++){
            JSONObject row=changes.getJSONObject(i);int n=strictInt(row,"id",1);
            if(!(row.opt("done") instanceof Boolean)||row.length()!=2||!ids.add(n))throw new SecurityException("malformed_change");
            if(i>0)b.append(',');b.append(n).append('=').append(row.getBoolean("done")?1:0);
        }
        if(!MessageDigest.isEqual(BadgeWire.mac(key,BadgeWire.bytes(b.toString())),BadgeWire.hex(r.optString("proof"),32)))
            throw new SecurityException("unverified_task_reply");
    }
}