package cn.folotoy.passport.studio;

import android.content.Context;
import android.net.*;
import android.os.SystemClock;
import org.json.*;
import java.io.*;
import java.net.*;
import java.nio.ByteBuffer;
import java.nio.charset.*;
import java.util.*;

/** Pick a real Wi-Fi/Ethernet IPv4 link (not a VPN/cellular default), bind each socket to it. */
final class BadgeRoute {
    static final int PORT=33334;
    final Network network; final int local,prefix;
    BadgeRoute(Network n,int ip,int p){network=n;local=ip;prefix=p;}
    static List<BadgeRoute> links(Context c){
        ConnectivityManager cm=(ConnectivityManager)c.getSystemService(Context.CONNECTIVITY_SERVICE);
        List<BadgeRoute> out=new ArrayList<>();
        for(Network n:cm.getAllNetworks()){
            NetworkCapabilities caps=cm.getNetworkCapabilities(n);LinkProperties lp=cm.getLinkProperties(n);
            if(caps==null||lp==null||caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN)||
                    !(caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)||caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET)))continue;
            for(LinkAddress la:lp.getLinkAddresses()){
                if(!(la.getAddress() instanceof Inet4Address)||la.getPrefixLength()<1||la.getPrefixLength()>30)continue;
                try{out.add(new BadgeRoute(n,BadgeWire.ipv4(la.getAddress().getHostAddress()),la.getPrefixLength()));}
                catch(IllegalArgumentException ignored){/* other address scopes intentionally not supported */}
            }
        }
        if(out.isEmpty())throw new IllegalStateException("wifi_lan_required");return out;
    }
    static InetAddress addr(int ip)throws UnknownHostException{return InetAddress.getByAddress(ByteBuffer.allocate(4).putInt(ip).array());}
    DatagramSocket open(int ip,boolean broadcast)throws Exception{
        if(!broadcast&&!BadgeWire.hostOnLink(ip,local,prefix))throw new SecurityException("not_on_local_link");
        DatagramSocket s=new DatagramSocket(null);
        try{network.bindSocket(s);s.setBroadcast(broadcast);s.bind(new InetSocketAddress(addr(local),0));
            if(!broadcast)s.connect(addr(ip),PORT);return s;
        }catch(Exception e){s.close();throw e;}
    }
    JSONObject rpc(int ip,int id,byte[] data,int ms)throws Exception{
        try(DatagramSocket s=open(ip,false)){
            s.send(new DatagramPacket(data,data.length));long end=SystemClock.elapsedRealtime()+ms;
            byte[] block=new byte[8193];
            while(SystemClock.elapsedRealtime()<end){
                s.setSoTimeout((int)Math.max(1,end-SystemClock.elapsedRealtime()));DatagramPacket p=new DatagramPacket(block,block.length);s.receive(p);
                JSONObject jo=decode(p,id);if(jo!=null)return jo;
            }
        }throw new SocketTimeoutException("badge_timeout");
    }
    static JSONObject decode(DatagramPacket p,int id){
        if(p.getPort()!=PORT||p.getLength()<2||p.getLength()>8192)return null;
        try{
            String text=StandardCharsets.UTF_8.newDecoder().onMalformedInput(CodingErrorAction.REPORT).decode(
                    ByteBuffer.wrap(p.getData(),p.getOffset(),p.getLength())).toString();
            JSONTokener t=new JSONTokener(text);Object value=t.nextValue();
            if(!(value instanceof JSONObject)||t.nextClean()!=0)return null; JSONObject j=(JSONObject)value;
            Object rid=j.opt("id");
            return (rid instanceof Integer||rid instanceof Long)&&((Number)rid).longValue()==id&&
                    j.opt("ok") instanceof Boolean?j:null;
        }catch(JSONException|java.nio.charset.CharacterCodingException e){return null;}
    }
    void scan(byte[] data,int id,List<BadgeLan.Peer> found)throws Exception{
        int bcast=local|~(-1<<(32-prefix));
        try(DatagramSocket s=open(bcast,true)){
            s.send(new DatagramPacket(data,data.length,addr(bcast),PORT));
            long end=SystemClock.elapsedRealtime()+750;byte[] block=new byte[2049];
            while(SystemClock.elapsedRealtime()<end){
                s.setSoTimeout((int)Math.max(1,end-SystemClock.elapsedRealtime()));DatagramPacket p=new DatagramPacket(block,block.length);
                try{s.receive(p);}catch(SocketTimeoutException e){break;}
                JSONObject j=decode(p,id);if(j==null)continue;
                try{
                    int host=BadgeWire.ipv4(p.getAddress().getHostAddress());
                    if(BadgeWire.hostOnLink(host,local,prefix))found.add(new BadgeLan.Peer(this,host,j));
                }catch(IllegalArgumentException ignored){/* not a Passport discovery response */}
                if(found.size()>32)throw new IOException("too_many_lan_replies");
            }
        }
    }
}