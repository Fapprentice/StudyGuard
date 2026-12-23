package cn.folotoy.passport.studio;
import java.io.*;import java.net.*;import java.nio.charset.StandardCharsets;import java.security.*;import java.security.cert.*;import java.util.*;import javax.crypto.Mac;import javax.crypto.spec.SecretKeySpec;import javax.net.ssl.*;import javax.security.auth.x500.X500Principal;
final class UsbSession{
 static final int MAX=8*1024*1024; final String code; final int port; private final SSLSocketFactory tls; volatile boolean closed;
 UsbSession(String value)throws Exception{this(value,38476);} UsbSession(String value,int port)throws Exception{this.port=port;
  code=value.replace("-","").replace(" ","").trim().toUpperCase(Locale.ROOT); if(!code.matches("[A-Z2-7]{16}"))throw new IllegalArgumentException("请输入电脑显示的 4 组联动码");
  X509TrustManager tm=new X509TrustManager(){public void checkClientTrusted(X509Certificate[] c,String a)throws CertificateException{throw new CertificateException("clients not supported");}public X509Certificate[] getAcceptedIssuers(){return new X509Certificate[0];}public void checkServerTrusted(X509Certificate[] c,String a)throws CertificateException{
   if(c==null||c.length!=1)throw new CertificateException("unexpected chain");X509Certificate leaf=c[0];leaf.checkValidity();
   try{if(!leaf.getPublicKey().getAlgorithm().equals("EC"))throw new CertificateException("unexpected key");leaf.verify(leaf.getPublicKey());Mac mac=Mac.getInstance("HmacSHA256");mac.init(new SecretKeySpec(code.getBytes(StandardCharsets.US_ASCII),"HmacSHA256"));mac.update("Passport-USB-v1\0".getBytes(StandardCharsets.US_ASCII));byte[] tag=mac.doFinal(leaf.getPublicKey().getEncoded());StringBuilder hex=new StringBuilder();for(int i=0;i<16;i++)hex.append(String.format(Locale.ROOT,"%02x",tag[i]&255));if(!leaf.getSubjectX500Principal().equals(new X500Principal("CN=Passport-"+hex)))throw new CertificateException("wrong session");}catch(GeneralSecurityException ex){throw new CertificateException("session identity mismatch",ex);}
  }};SSLContext ctx=SSLContext.getInstance("TLS");ctx.init(null,new TrustManager[]{tm},new SecureRandom());tls=ctx.getSocketFactory();
 }
 static class Result{final int status;final byte[] bytes;final String type;Result(int s,String t,byte[] b){status=s;type=t;bytes=b;}String text(){return new String(bytes,StandardCharsets.UTF_8);}}
 Result send(String method,String path,byte[] body)throws Exception{
  if(closed)throw new IOException("会话已关闭");if(!path.matches("/(?:api|bridge)/[A-Za-z0-9_./-]+(?:\\?[0-9A-Za-z&=_.%-]+)?")||path.contains("..")||path.contains("//")||path.length()>512)throw new IOException("地址不可用");
  HttpsURLConnection c=(HttpsURLConnection)new URL("https://127.0.0.1:"+port+path).openConnection(Proxy.NO_PROXY);c.setSSLSocketFactory(tls);c.setInstanceFollowRedirects(false);c.setUseCaches(false);c.setConnectTimeout(3000);c.setReadTimeout(40000);c.setRequestProperty("Authorization","Bearer "+code);c.setRequestMethod(method);
  try{if(body!=null){if(body.length>MAX)throw new IOException("数据过大");c.setDoOutput(true);c.setFixedLengthStreamingMode(body.length);c.setRequestProperty("Content-Type","application/json");try(OutputStream out=c.getOutputStream()){out.write(body);}}
   int status=c.getResponseCode();String t=c.getContentType();try(InputStream in=status>=400?c.getErrorStream():c.getInputStream()){ByteArrayOutputStream b=new ByteArrayOutputStream();byte[] buf=new byte[8192];int n;if(in!=null)while((n=in.read(buf))!=-1){if(n+b.size()>MAX)throw new IOException("回复过大");b.write(buf,0,n);}return new Result(status,t==null?"application/octet-stream":t.split(";")[0],b.toByteArray());}
  }finally{c.disconnect();}
 }
}
