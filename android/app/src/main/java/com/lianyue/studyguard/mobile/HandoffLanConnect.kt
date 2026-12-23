package com.lianyue.studyguard.mobile

import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.net.Proxy
import java.net.URI
import java.security.KeyStore
import java.security.MessageDigest
import java.security.cert.CertificateFactory
import java.security.cert.X509Certificate
import java.util.Base64
import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec
import javax.net.ssl.HttpsURLConnection
import javax.net.ssl.SSLContext
import javax.net.ssl.TrustManagerFactory
import org.json.JSONObject

/** Each scoped connection bypasses proxies and trusts only the leaf received
 * from the explicitly selected nearby Windows device. No global TLS changes. */
internal object HandoffLanConnect {
    private fun addr(host:String):Boolean {
        val p=host.split('.');if(p.size!=4||p.any{!it.matches(Regex("0|[1-9][0-9]{0,2}"))||it.toInt()>255})return false
        val a=p[0].toInt();val b=p[1].toInt()
        return a==10||(a==172&&b in 16..31)||(a==192&&b==168)
    }
    fun checkedOrigin(s:String):URI {val u=URI(s);require(u.scheme=="https"&&u.host!=null&&addr(u.host)&&u.port in 1024..65535&&u.userInfo==null&&u.path.isNullOrEmpty()&&u.query==null&&u.fragment==null&&u.toASCIIString()=="https://"+u.host+":"+u.port){"private_ipv4_required"};return u}
    private fun cert(c:JSONObject):X509Certificate{
        val x=c.getString("certDer");require(x.length in 200..8192)
        val b=Base64.getDecoder().decode(x);require(Base64.getEncoder().encodeToString(b)==x)
        val leaf=CertificateFactory.getInstance("X.509").generateCertificate(ByteArrayInputStream(b)) as X509Certificate
        val ip=checkedOrigin(c.getString("url")).host
        require(MessageDigest.isEqual(leaf.encoded,b)&&leaf.subjectAlternativeNames?.any{it.size==2&&it[0]==7&&it[1]==ip}==true){"wrong_peer_certificate"}
        leaf.checkValidity();return leaf
    }
    fun invite(json:String):JSONObject {
        require(json.length in 100..12288)
        val g=JSONObject(json);HandoffCodec.exact(g,"purpose","endpoint","accountId","deviceId","peerId","scopeEpoch","token","certDer")
        require(g.getString("purpose")=="growth-h1-lan-v1"&&g.getLong("scopeEpoch")==1L)
        val c=JSONObject().put("url",checkedOrigin(g.getString("endpoint")).toString()).put("account",HandoffCodec.id(g.getString("accountId")))
          .put("device",HandoffCodec.id(g.getString("deviceId"))).put("peer",HandoffCodec.id(g.getString("peerId")))
          .put("scope",1).put("token",g.getString("token")).put("certDer",g.getString("certDer")).put("confirmed",false)
        require(c.getString("device")!=c.getString("peer")&&c.getString("token").matches(Regex("[A-Za-z0-9_-]{43}")))
        val r=wire(c).send(JSONObject().put("action","status"))
        require(r.getInt("protocol")==1&&r.getString("deviceId")==c.getString("device")&&r.getString("accountId")==c.getString("account")&&r.getLong("scopeEpoch")==1L)
        return c.put("pair",HandoffPair.generate())
    }
    private fun hex(x:ByteArray)=x.joinToString(""){"%02x".format(it.toInt() and 255)}
    fun wire(c:JSONObject):TaskWire {
        val origin=checkedOrigin(c.getString("url"));val x=cert(c)
        val ks=KeyStore.getInstance(KeyStore.getDefaultType()).apply{load(null);setCertificateEntry("explicit-local-peer",x)}
        val trust=TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm()).apply{init(ks)}
        val ssl=SSLContext.getInstance("TLS").apply{init(null,trust.trustManagers,null)}
        return object:TaskWire{override fun send(cmd:JSONObject):JSONObject{
            x.checkValidity()
            val bytes=cmd.toString().toByteArray(Charsets.UTF_8);require(bytes.size<=16384)
            val id=HandoffCodec.id(c.getString("device"));val token=c.getString("token");require(token.matches(Regex("[A-Za-z0-9_-]{43}")))
            val ts=(System.currentTimeMillis()/1000).toString();val nonce=SharedTaskBook.uid()
            val mac=Mac.getInstance("HmacSHA256").apply{init(SecretKeySpec(token.toByteArray(),"HmacSHA256"))}
            val signature=hex(mac.doFinal(listOf(ts,nonce,id,hex(MessageDigest.getInstance("SHA-256").digest(bytes))).joinToString("\n").toByteArray()))
            val conn=origin.resolve("/v1/continuations").toURL().openConnection(Proxy.NO_PROXY) as HttpsURLConnection
            try{conn.sslSocketFactory=ssl.socketFactory;conn.hostnameVerifier=javax.net.ssl.HostnameVerifier{hostname,session->hostname==origin.host&&MessageDigest.isEqual(session.peerCertificates.first().encoded,x.encoded)}
                conn.requestMethod="POST";conn.instanceFollowRedirects=false;conn.useCaches=false;conn.connectTimeout=5000;conn.readTimeout=7000;conn.doOutput=true
                conn.setRequestProperty("Content-Type","application/json");conn.setRequestProperty("Authorization","Bearer "+token)
                conn.setRequestProperty("X-Device-Id",id);conn.setRequestProperty("X-Timestamp",ts);conn.setRequestProperty("X-Nonce",nonce);conn.setRequestProperty("X-Signature",signature)
                conn.setFixedLengthStreamingMode(bytes.size);conn.outputStream.use{it.write(bytes)}
                val status=conn.responseCode;if(status in 300..399)throw TaskReply(status,"redirect_blocked")
                val stream=(if(status in 200..299)conn.inputStream else conn.errorStream)?:throw TaskReply(status,"unavailable")
                val raw=stream.use{sin->val out=ByteArrayOutputStream();val buf=ByteArray(2048);while(true){val n=sin.read(buf);if(n<0)break;require(n+out.size()<=131072);out.write(buf,0,n)};out.toByteArray()}
                val r=JSONObject(String(raw,Charsets.UTF_8));if(status !in 200..299||!r.optBoolean("ok"))throw TaskReply(status,r.optString("error").takeIf{it.matches(Regex("[a-z0-9_]{1,60}"))}?:"unavailable")
                return r
            }finally{conn.disconnect()}
        }}
    }
}