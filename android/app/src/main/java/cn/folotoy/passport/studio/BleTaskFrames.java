package cn.folotoy.passport.studio;

import java.util.*;
import java.security.*;
import javax.crypto.*;
import javax.crypto.spec.*;

/** Fixed GATT contract; MTU includes ATT header. No task titles in advertisements. */
final class BleTaskFrames {
    static final UUID SERVICE=uuid(1), INFO=uuid(2), RX=uuid(3), REPLY=uuid(4);
    static UUID uuid(int n){ return UUID.fromString("949ac00"+n+"-3b11-49ae-b94f-03c9757dd580"); }
    static byte[] nonce(byte[] info, String expectedDid) {
        if(info==null||info.length!=15||info[0]!=1)throw new IllegalArgumentException("ble_old_firmware");
        if(!Arrays.equals(Arrays.copyOfRange(info,1,7),BadgeWire.hex(expectedDid,6)))
            throw new IllegalArgumentException("different_badge");
        return Arrays.copyOfRange(info,7,15);
    }
    // Only standard AES-GCM; separate keys for each direction. The inner signed RPC
    // still authenticates the operation, monotonic counter, binding and response.
    static byte[] wrap(byte[] key,byte[] cid,byte[] did,byte[] dn,byte[] iv,byte[] plain) throws GeneralSecurityException{
        if(plain==null || plain.length<1 || plain.length>1535)throw new IllegalArgumentException("ble_request_size");
        return crypt(true,key,cid,did,dn,iv,plain);
    }
    static byte[] unwrap(byte[] key,byte[] cid,byte[] did,byte[] dn,byte[] wire) throws GeneralSecurityException{
        if(wire==null||wire.length<=37||wire.length>512||wire[0]!=(byte)0xb7 ||
            !MessageDigest.isEqual(cid,Arrays.copyOfRange(wire,1,9)))throw new GeneralSecurityException("unverified_ble_reply");
        return crypt(false,key,cid,did,dn,Arrays.copyOfRange(wire,9,21),Arrays.copyOfRange(wire,21,wire.length));
    }
    private static byte[] crypt(boolean encrypt,byte[] key,byte[] cid,byte[] did,byte[] dn,byte[] iv,byte[] input) throws GeneralSecurityException {
        if(key.length!=32 || cid.length!=8 || did.length!=6 || dn.length!=8 || iv.length!=12)
            throw new IllegalArgumentException("ble_auth_parameters");
        byte[] marker={(byte)(encrypt?0xb6:0xb7)},prefix=BadgeWire.join(marker,cid);
        byte[] derived=BadgeWire.mac(key,BadgeWire.bytes(encrypt?"PPv1-ble-task-aead-v1":"PPv1-ble-task-reply-v1"));
        try{
            Cipher c=Cipher.getInstance("AES/GCM/NoPadding");
            c.init(encrypt?Cipher.ENCRYPT_MODE:Cipher.DECRYPT_MODE,new SecretKeySpec(derived,"AES"),new GCMParameterSpec(128,iv));
            c.updateAAD(BadgeWire.join(prefix,did,dn));
            byte[] value=c.doFinal(input);
            return encrypt?BadgeWire.join(prefix,iv,value):value;
        }finally{Arrays.fill(derived,(byte)0);}
    }
    static List<byte[]> split(byte[] packet,int mtu){
        if(packet==null||packet.length<1||packet.length>1572||mtu<23||mtu>517)
            throw new IllegalArgumentException("ble_invalid_frame");
        int capacity=Math.min(256,mtu-3)-1; // firmware accepts at most 256 bytes per write
        List<byte[]> parts=new ArrayList<>();int pos=0;
        while(pos<packet.length){
            int n=Math.min(capacity,packet.length-pos);byte[] out=new byte[n+1];
            out[0]=(byte)((pos==0?1:0)|(pos+n==packet.length?2:0));
            System.arraycopy(packet,pos,out,1,n);parts.add(out);pos+=n;
        }
        return parts;
    }
}