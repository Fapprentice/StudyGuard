package cn.folotoy.passport.studio;

import android.content.Context;
import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import java.nio.ByteBuffer;
import java.security.*;
import java.util.*;
import javax.crypto.*;
import javax.crypto.spec.GCMParameterSpec;

/** One deliberately selected badge per install. No network or private prefs fallback on failure. */
final class BadgeVault {
    private static final String ALIAS="PassportStudio.Badge.v1";
    private final SharedPreferences prefs;
    private static long counter,ceiling; // all operations serialized by BadgeLan.CLIENT_LOCK
    BadgeVault(Context c){prefs=c.getSharedPreferences("paired_badge_v1",Context.MODE_PRIVATE);}
    static void save(SharedPreferences.Editor e){if(!e.commit())throw new IllegalStateException("credential_store_failed");}
    byte[] cid(){
        String id=prefs.getString("cid","");
        if(id.isEmpty()){id=BadgeWire.hex(BadgeWire.random(8));save(prefs.edit().putString("cid",id));}
        return BadgeWire.hex(id,8);
    }
    String did(){return prefs.getString("did","");}
    String host(){return prefs.getString("host","");}
    void seen(String host){if(!host.equals(host()))save(prefs.edit().putString("host",host));}
    private SecretKey secret(boolean create)throws Exception{
        KeyStore ks=KeyStore.getInstance("AndroidKeyStore");ks.load(null);
        if(ks.containsAlias(ALIAS))return (SecretKey)ks.getKey(ALIAS,null);
        if(!create)throw new KeyStoreException("credential_unavailable");
        KeyGenerator gen=KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES,"AndroidKeyStore");
        gen.init(new KeyGenParameterSpec.Builder(ALIAS,KeyProperties.PURPOSE_ENCRYPT|KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).setKeySize(256).build());
        return gen.generateKey();
    }
    void adopt(String did,String host,byte[] key)throws Exception{
        Cipher c=Cipher.getInstance("AES/GCM/NoPadding");c.init(Cipher.ENCRYPT_MODE,secret(true));
        c.updateAAD(BadgeWire.join(cid(),BadgeWire.hex(did,6)));byte[] cipher=c.doFinal(key);
        save(prefs.edit().putString("key",BadgeWire.hex(cipher)).putString("iv",BadgeWire.hex(c.getIV()))
                .putString("host",host).putString("did",did));
    }
    byte[] key(String did)throws Exception{
        if(did.isEmpty()||!did.equals(did()))throw new SecurityException("not_paired");
        Cipher c=Cipher.getInstance("AES/GCM/NoPadding");
        c.init(Cipher.DECRYPT_MODE,secret(false),new GCMParameterSpec(128,BadgeWire.hex(prefs.getString("iv",""),12)));
        c.updateAAD(BadgeWire.join(cid(),BadgeWire.hex(did,6)));
        return c.doFinal(BadgeWire.hex(prefs.getString("key",""),48));
    }
    void forget()throws Exception{
        save(prefs.edit().remove("did").remove("host").remove("key").remove("iv"));
        KeyStore ks=KeyStore.getInstance("AndroidKeyStore");ks.load(null);
        if(ks.containsAlias(ALIAS))ks.deleteEntry(ALIAS);
    }
    long next(){
        if(counter>=ceiling){
            long previous=prefs.getLong("ceiling",0);
            long floor=Math.max(previous,System.currentTimeMillis()*1000L);
            if(floor<0||floor>Long.MAX_VALUE-4096)throw new IllegalStateException("counter_invalid");
            long newCeiling=floor+4096;
            save(prefs.edit().putLong("ceiling",newCeiling));counter=floor;ceiling=newCeiling;
        }
        return ++counter;
    }
}