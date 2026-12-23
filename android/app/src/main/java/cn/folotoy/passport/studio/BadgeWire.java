package cn.folotoy.passport.studio;

import java.nio.*;
import java.nio.charset.StandardCharsets;
import java.security.*;
import java.security.spec.X509EncodedKeySpec;
import java.util.Arrays;
import javax.crypto.KeyAgreement;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;

/** Firmware companion_auth.h / Studio pairing.py, protocol v1. No plaintext fallback. */
final class BadgeWire {
    static final SecureRandom RNG = new SecureRandom();
    static final byte[] PREFIX = hex("302a300506032b656e032100", 12); // X25519 SPKI (RFC 8410)
    static byte[] bytes(String s) { return s.getBytes(StandardCharsets.UTF_8); }
    static byte[] random(int n) { byte[] b = new byte[n]; RNG.nextBytes(b); return b; }
    static String hex(byte[] a) {
        char[] out=new char[2*a.length]; String d="0123456789abcdef";
        for(int i=0;i<a.length;i++){out[2*i]=d.charAt((a[i]&255)>>>4);out[2*i+1]=d.charAt(a[i]&15);}
        return new String(out);
    }
    static byte[] hex(String s,int n){
        if(s==null || s.length()!=n*2 || !s.matches("[0-9a-fA-F]+"))throw new IllegalArgumentException("invalid_hex");
        byte[] v=new byte[n]; for(int i=0;i<n;i++)v[i]=(byte)Integer.parseInt(s.substring(2*i,2*i+2),16); return v;
    }
    static byte[] mac(byte[] key,byte[]... parts) throws GeneralSecurityException {
        Mac h=Mac.getInstance("HmacSHA256");h.init(new SecretKeySpec(key,"HmacSHA256"));
        for(byte[] p:parts) h.update(p); return h.doFinal();
    }
    static byte[] join(byte[]... parts){
        int n=0;for(byte[] p:parts)n+=p.length;ByteBuffer b=ByteBuffer.allocate(n);for(byte[] p:parts)b.put(p);return b.array();
    }
    static byte[] envelope(byte[] key,byte[] cid,byte[] nonce,long ctr,byte[] body)throws GeneralSecurityException{
        if(key.length!=32||cid.length!=8||nonce.length!=8||ctr<=0||body.length==0||body.length>1494)
            throw new IllegalArgumentException("invalid_envelope");
        byte[] h=ByteBuffer.allocate(25).order(ByteOrder.LITTLE_ENDIAN).put((byte)0xA5).put(cid).put(nonce).putLong(ctr).array();
        return join(h,Arrays.copyOf(mac(key,bytes("PPv1-req"),h,body),16),body);
    }
    static final class Pair {
        final KeyPair kp; final byte[] raw; final String algo;
        Pair() throws GeneralSecurityException{
            KeyPairGenerator gen;
            try{gen=KeyPairGenerator.getInstance("X25519");}catch(NoSuchAlgorithmException e){gen=KeyPairGenerator.getInstance("XDH");}
            algo=gen.getAlgorithm(); kp=gen.generateKeyPair(); byte[] enc=kp.getPublic().getEncoded();
            if(enc==null||enc.length!=44||!Arrays.equals(PREFIX,Arrays.copyOf(enc,12)))throw new InvalidKeyException("X25519 unavailable");
            raw=Arrays.copyOfRange(enc,12,44);
        }
        byte[][] derive(byte[] cid,byte[] remote,String code) throws GeneralSecurityException{
            if(remote.length!=32||cid.length!=8||!code.matches("[0-9]{6}"))throw new IllegalArgumentException("invalid_pair");
            KeyAgreement x=KeyAgreement.getInstance(algo); x.init(kp.getPrivate());
            x.doPhase(KeyFactory.getInstance(algo).generatePublic(new X509EncodedKeySpec(join(PREFIX,remote))),true);
            byte[] shared=x.generateSecret();try{return keys(shared,cid,raw,remote,code);}finally{Arrays.fill(shared,(byte)0);}
        }
    }
    static byte[][] keys(byte[] shared,byte[] cid,byte[] local,byte[] remote,String code)throws GeneralSecurityException{
        if(shared.length!=32||MessageDigest.isEqual(shared,new byte[32])||cid.length!=8||local.length!=32||remote.length!=32||!code.matches("[0-9]{6}"))
            throw new InvalidKeyException("invalid_pair");
        byte[] transcript=join(cid,local,remote),digits=bytes(code),key=mac(shared,bytes("PPv1-key"),digits,transcript);
        return new byte[][]{mac(shared,bytes("PPv1-proof"),digits,transcript),key,mac(key,bytes("PPv1-confirm"),transcript)};
    }
    static int ipv4(String s){
        if(s==null||s.length()>15)throw new IllegalArgumentException("private_ipv4_required");
        String[] v=s.split("\\.",-1); if(v.length!=4)throw new IllegalArgumentException("private_ipv4_required");
        int a=0;for(String p:v){if(!p.matches("0|[1-9][0-9]{0,2}"))throw new IllegalArgumentException("private_ipv4_required");int n=Integer.parseInt(p);if(n>255)throw new IllegalArgumentException("private_ipv4_required");a=(a<<8)|n;}
        if((a>>>24)!=10 && (a>>>20)!=0xac1 && (a>>>16)!=0xc0a8)throw new IllegalArgumentException("private_ipv4_required");
        return a;
    }
    static boolean hostOnLink(int host,int local,int prefix){
        if(prefix<1||prefix>30)return false;
        int mask=-1<<(32-prefix);
        return host!=local && (host&mask)==(local&mask) && (host&~mask)!=0 && (host&~mask)!=~mask;
    }
    private BadgeWire(){}
}