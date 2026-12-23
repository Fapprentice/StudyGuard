package cn.folotoy.passport.studio;
import java.io.ByteArrayOutputStream;
import java.security.GeneralSecurityException;
import java.util.*;
import org.junit.Test;
import static org.junit.Assert.*;

public class BleTaskFramesTest {
    private final byte[] key=seq(0,32),cid=seq(32,8),did=seq(48,6),dn=seq(64,8),iv=seq(80,12);
    // Independent cryptography AESGCM + Python stdlib HMAC pinned vectors, no device data.
    private static final String REQUEST="b62021222324252627505152535455565758595a5b1f9ac847a56d72547f29b9718db3404d8bad561fcda45607c7c6cdf9729c3f47df10fe17a4600fc79d350aa3cae889e660b0cb748573efe617d0aa26af3088be018f218d08ff0108a2f380a412b90c1d";
    private static final String REPLY="b72021222324252627505152535455565758595a5bb685050637463092f2ce444b6a95eb8223fb8e08d2b9069141b934036ace01a3d1477f";
    private static byte[] seq(int start,int length){byte[] b=new byte[length];for(int i=0;i<length;i++)b[i]=(byte)(start+i);return b;}
    private static byte[] hex(String s){return BadgeWire.hex(s,s.length()/2);}
    private static byte[] other(byte[] a){byte[] b=a.clone();b[0]^=1;return b;}
    @Test public void fixedVectors()throws Exception{
        assertEquals(REQUEST,BadgeWire.hex(BleTaskFrames.wrap(key,cid,did,dn,iv,seq(0,64))));
        assertArrayEquals(BadgeWire.bytes("{\"id\":73,\"ok\":true}"),BleTaskFrames.unwrap(key,cid,did,dn,hex(REPLY)));
    }
    @Test public void independentFirmwareCombinedPacketVector()throws Exception{
        byte[] wireCid=hex("0605040302010007"), wireDid=hex("0a0b0c0d0e0f"), wireBoot=hex("1c1d1e1f20212223");
        byte[] cmd=BadgeWire.bytes("{\"op\":\"passport_todo_pull2\",\"id\":7,\"challenge\":\"0011223344556677\"}");
        byte[] pp=BadgeWire.envelope(key,wireCid,wireBoot,3,cmd);
        byte[] out=BleTaskFrames.wrap(key,wireCid,wireDid,wireBoot,seq(0,12),pp);
        assertEquals("8dfb16f5ed2fab0cd20f914939ba29d8aa70c289b9d94846bff98415b5514abd",
                BadgeWire.hex(java.security.MessageDigest.getInstance("SHA-256").digest(out)));
        byte[] rep=hex("b70605040302010007101112131415161718191a1b55bf372ac045d9354d7e1c01fbe2df3a8359ebcdec3c86c510fc5e19b1d7f1919b35");
        assertArrayEquals(BadgeWire.bytes("{\"id\":7,\"ok\":true}"),BleTaskFrames.unwrap(key,wireCid,wireDid,wireBoot,rep));
    }
    @Test public void everyByteOfReplyAuthenticated()throws Exception{
        byte[] clean=hex(REPLY);
        for(int i=0;i<clean.length;i++){byte[] v=clean.clone();v[i]^=1;
            assertThrows(GeneralSecurityException.class,()->BleTaskFrames.unwrap(key,cid,did,dn,v));}
    }
    @Test public void rejectsWrongPeerBootKeyOrDirection()throws Exception{
        byte[] rep=hex(REPLY);
        assertThrows(GeneralSecurityException.class,()->BleTaskFrames.unwrap(key,cid,other(did),dn,rep));
        assertThrows(GeneralSecurityException.class,()->BleTaskFrames.unwrap(key,cid,did,other(dn),rep));
        assertThrows(GeneralSecurityException.class,()->BleTaskFrames.unwrap(other(key),cid,did,dn,rep));
        assertThrows(GeneralSecurityException.class,()->BleTaskFrames.unwrap(key,other(cid),did,dn,rep));
        byte[] reflected=hex(REQUEST);reflected[0]=(byte)0xb7;
        assertThrows(GeneralSecurityException.class,()->BleTaskFrames.unwrap(key,cid,did,dn,reflected));
    }
    @Test public void everyMtuSmallLargeAndBoundarySizes()throws Exception{
        for(int mtu:new int[]{23,24,48,125,185,247,512,517})for(int n:new int[]{1,18,19,20,21,244,245,510,511,512,1494,1535,1572}){
            byte[] original=seq(0,n);List<byte[]> frames=BleTaskFrames.split(original,mtu);
            ByteArrayOutputStream b=new ByteArrayOutputStream();
            for(int i=0;i<frames.size();i++){byte[] f=frames.get(i);
                assertEquals((i==0?1:0)|(i==frames.size()-1?2:0),f[0]);
                assertTrue(f.length>=2 && f.length<=Math.min(256,mtu-3));b.write(f,1,f.length-1);}
            assertArrayEquals(original,b.toByteArray());
        }
    }
    @Test public void malformedAndExcessLengthsFailClosed(){
        assertThrows(IllegalArgumentException.class,()->BleTaskFrames.split(new byte[1573],247));
        assertThrows(IllegalArgumentException.class,()->BleTaskFrames.split(new byte[0],247));
        assertThrows(IllegalArgumentException.class,()->BleTaskFrames.split(new byte[1],22));
        assertThrows(GeneralSecurityException.class,()->BleTaskFrames.unwrap(key,cid,did,dn,new byte[513]));
        assertThrows(GeneralSecurityException.class,()->BleTaskFrames.unwrap(key,cid,did,dn,new byte[37]));
        assertThrows(IllegalArgumentException.class,()->BleTaskFrames.wrap(key,cid,did,dn,iv,new byte[1536]));
    }
    @Test public void infoRequiresExactKnownDidAndVersion(){
        byte[] ok=BadgeWire.join(new byte[]{1},did,dn);
        assertArrayEquals(dn,BleTaskFrames.nonce(ok,BadgeWire.hex(did)));
        assertThrows(IllegalArgumentException.class,()->BleTaskFrames.nonce(ok,BadgeWire.hex(other(did))));
        assertThrows(IllegalArgumentException.class,()->BleTaskFrames.nonce(Arrays.copyOf(ok,14),BadgeWire.hex(did)));
        ok[0]=2;assertThrows(IllegalArgumentException.class,()->BleTaskFrames.nonce(ok,BadgeWire.hex(did)));
    }
}