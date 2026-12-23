package cn.folotoy.passport.studio;

import android.graphics.Bitmap;
import android.os.SystemClock;
import android.util.Base64;
import org.json.*;
import java.io.*;
import java.net.*;
import java.security.MessageDigest;

/** Explicit single captures only. Pixel data and ACKs in firmware v1 are not encrypted or MACed. */
final class BadgeMedia {
    interface Sign { byte[] frame(byte[] payload)throws Exception; }
    static JSONObject run(String op,JSONObject args,BadgeLan.Peer peer,Sign sign)throws Exception{
        if(op.equals("avatar_upload")){
            if(!Boolean.TRUE.equals(args.opt("confirmed")))return BadgeLan.fail("confirmation_required");
            String b=args.getString("base64");if(b.length()>37548)throw new IllegalArgumentException("invalid_portrait");
            byte[] blob=Base64.decode(b,Base64.NO_WRAP);BadgeStrips.portrait(blob);
            JSONObject up=upload(peer,sign,blob);if(!Boolean.TRUE.equals(up.opt("ok")))return up;
            JSONObject read=receive(false,peer,sign);
            if(!Boolean.TRUE.equals(read.opt("ok"))||!read.has("base64")||
               !MessageDigest.isEqual(blob,Base64.decode(read.getString("base64"),Base64.NO_WRAP)))
                return BadgeLan.fail("portrait_readback_not_confirmed");
            return new JSONObject().put("ok",true).put("bytes",blob.length).put("readback_match",true).put("reply_verified",false);
        }
        return receive(op.equals("screen_capture"),peer,sign);
    }
    private static JSONObject receive(boolean screen,BadgeLan.Peer peer,Sign sign)throws Exception{
        int id=BadgeLan.id(),fid=1+BadgeWire.RNG.nextInt(254);
        JSONObject req=BadgeLan.req(id,screen?"screen_capture":"avatar_pull");
        if(screen)req.put("frame_id",fid).put("automatic",false);
        byte[] raw=sign.frame(BadgeWire.bytes(req.toString()));BadgeStrips.Screen frame=screen?new BadgeStrips.Screen(fid):null;
        BadgeStrips.Avatar pic=screen?null:new BadgeStrips.Avatar();JSONObject ack=null;
        try(DatagramSocket sock=peer.route.open(peer.ip,false)){
            sock.setReceiveBufferSize(262144);sock.send(new DatagramPacket(raw,raw.length));long end=SystemClock.elapsedRealtime()+3200;
            byte[] buf=new byte[8193];
            while(SystemClock.elapsedRealtime()<end){
                sock.setSoTimeout((int)Math.max(1,end-SystemClock.elapsedRealtime()));DatagramPacket p=new DatagramPacket(buf,buf.length);
                try{sock.receive(p);}catch(SocketTimeoutException e){break;}
                if(p.getLength()==0)continue;
                if(buf[0]=='{'){
                    JSONObject r=BadgeRoute.decode(p,id); if(r==null)continue;
                    if(!r.getBoolean("ok"))return r;
                    if(screen&&(r.optInt("frame_id")!=fid||r.optInt("packets")!=160||r.optInt("w")!=240||r.optInt("h")!=320))
                        throw new IOException("screen_metadata_mismatch");
                    if(!screen&&Boolean.FALSE.equals(r.opt("has_avatar")))return r.put("reply_verified",false);
                    ack=r;
                }else if(screen)frame.accept(buf,p.getLength());else pic.accept(buf,p.getLength());
                if(ack!=null && (screen?frame.complete():pic.complete()))break;
            }
        }
        if(ack==null||!(screen?frame.complete():pic.complete()))throw new IOException("incomplete_media");
        if(!screen){
            if(ack.optInt("bytes")!=pic.data.length||ack.optInt("chunks")!=pic.seen.cardinality())throw new IOException("portrait_metadata_mismatch");
            BadgeStrips.portrait(pic.data);return ack.put("base64",Base64.encodeToString(pic.data,Base64.NO_WRAP)).put("reply_verified",false);
        }
        int[] colors=new int[240*320];for(int i=0;i<colors.length;i++){
            int v=BadgeStrips.u16(frame.pixels,i*2);colors[i]=0xff000000|(((v>>>11)*255/31)<<16)|(((v>>>5&63)*255/63)<<8)|((v&31)*255/31);
        }
        Bitmap bm=Bitmap.createBitmap(colors,240,320,Bitmap.Config.ARGB_8888);ByteArrayOutputStream bytes=new ByteArrayOutputStream();
        try{if(!bm.compress(Bitmap.CompressFormat.PNG,100,bytes))throw new IOException("png_failed");}finally{bm.recycle();}
        return ack.put("png",Base64.encodeToString(bytes.toByteArray(),Base64.NO_WRAP)).put("reply_verified",false);
    }
    private static JSONObject upload(BadgeLan.Peer peer,Sign sign,byte[] blob)throws Exception{
        int count=(blob.length+1023)/1024;
        try(DatagramSocket sock=peer.route.open(peer.ip,false)){
            byte[] buf=new byte[2049];
            for(int seq=0;seq<count;seq++){
                byte[] raw=sign.frame(BadgeStrips.chunk(blob,seq));sock.send(new DatagramPacket(raw,raw.length));long end=SystemClock.elapsedRealtime()+1400;
                boolean ok=false;
                while(SystemClock.elapsedRealtime()<end){
                    sock.setSoTimeout((int)Math.max(1,end-SystemClock.elapsedRealtime()));DatagramPacket p=new DatagramPacket(buf,buf.length);
                    try{sock.receive(p);}catch(SocketTimeoutException e){break;}
                    if(p.getLength()==0||p.getLength()>2048||buf[0]!='{')continue;
                    JSONObject r;try{r=new JSONObject(new String(buf,0,p.getLength(),java.nio.charset.StandardCharsets.UTF_8));}catch(JSONException ex){continue;}
                    if(Boolean.FALSE.equals(r.opt("ok")))return r;
                    if(Boolean.TRUE.equals(r.opt("ok"))&&r.optInt("avatar_seq",-1)==seq&&Boolean.valueOf(seq==count-1).equals(r.opt("done"))){ok=true;break;}
                }
                if(!ok){if(seq==count-1)break;throw new IOException("portrait_upload_not_confirmed");}
            }
        }
        return new JSONObject().put("ok",true); // callers must perform readback before reporting success
    }
}