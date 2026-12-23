package cn.folotoy.passport.studio;

import org.junit.Test;

import java.io.ByteArrayInputStream;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;

import static org.junit.Assert.*;

public class PhoneInsightsTest {
    private static void u32(byte[] out,int at,long v) {
        for(int i=0;i<4;i++)out[at+i]=(byte)(v>>>(8*i));
    }
    private static byte[] image(boolean app) {
        byte[] img=new byte[112];
        img[0]=(byte)0xe9; img[1]=1; img[12]=5; img[23]=1;
        u32(img,24,0x3fc80000L); u32(img,28,32);
        if (app) u32(img,32,0xabcd5432L);
        img[43]=42;
        int xor=0xef;
        for(int i=32;i<64;i++)xor^=img[i]&255;
        img[79]=(byte)xor;
        byte[] digest=FirmwareInspection.digest("SHA-256",Arrays.copyOf(img,80));
        System.arraycopy(digest,0,img,80,32);
        return img;
    }
    private static int part(byte[] img, int at, int kind, int sub, int off, int size, String name) {
        Arrays.fill(img,at,at+32,(byte)0);
        img[at]=(byte)0xaa;img[at+1]=0x50;img[at+2]=(byte)kind;img[at+3]=(byte)sub;
        u32(img,at+4,off);u32(img,at+8,size);
        byte[] label=name.getBytes(StandardCharsets.US_ASCII);
        System.arraycopy(label,0,img,at+12,label.length);
        return at+32;
    }
    private static byte[] merged() {
        byte[] boot=image(false), app=image(true), img=new byte[0x10000+app.length];
        Arrays.fill(img,(byte)0xff);
        System.arraycopy(boot,0,img,0,boot.length);
        System.arraycopy(app,0,img,0x10000,app.length);
        int i=part(img,0x8000,1,2,0x9000,0x6000,"nvs");
        i=part(img,i,1,1,0xf000,0x1000,"phy_init");
        i=part(img,i,0,0,0x10000,0x400000,"factory");
        i=part(img,i,1,2,0x410000,0x4000,"cardid");
        i=part(img,i,1,0x82,0x420000,0x200000,"storage");
        img[i]=(byte)0xeb;img[i+1]=(byte)0xeb;
        byte[] md5=FirmwareInspection.digest("MD5",Arrays.copyOfRange(img,0x8000,i));
        System.arraycopy(md5,0,img,i+16,16);
        return img;
    }
    @Test public void validSyntheticAppAndMerged() throws Exception {
        byte[] app=image(true);FirmwareInspection.View raw=FirmwareInspection.read(new ByteArrayInputStream(app));
        assertEquals(112,raw.bytes);assertTrue(raw.label.startsWith("应用镜像"));
        assertEquals(FirmwareInspection.hex(FirmwareInspection.digest("SHA-256",app)),raw.sha256);
        byte[] full=merged();FirmwareInspection.View check=FirmwareInspection.inspect(full,full.length);
        assertEquals(full.length,check.bytes);assertTrue(check.label.contains("合并镜像"));
    }
    private static void reject(byte[] bytes,String expected) throws Exception {
        try { FirmwareInspection.inspect(bytes,bytes.length);fail("accepted incorrect image"); }
        catch (FirmwareInspection.Invalid e) {assertTrue(e.getMessage(),e.getMessage().contains(expected));}
    }
    @Test public void corruptionWrongChipAndTruncationRejected() throws Exception {
        byte[] app=image(true);app[12]=0;reject(app,"ESP32-C3");
        app=image(true);app[37]^=1;reject(app,"校验字节");
        app=image(true);app[87]^=1;reject(app,"SHA-256");
        reject(Arrays.copyOf(image(true),100),"摘要缺失");
        app=image(true);u32(app,28,0xffffffffL);reject(app,"大小");
        reject(Arrays.copyOf(image(true),113),"尾随");
        reject(new byte[0],"明文镜像");
    }
    @Test public void anythingThatCouldBeADeviceBackupIsNotExpanded() throws Exception {
        byte[] img=merged();img[0x9000]=2;reject(img,"额外区域数据");
        img=merged();img[0x8004]^=1;reject(img,"分区布局");
        img=merged();img[0x8000+5*32+16]^=1;reject(img,"MD5");
        img=Arrays.copyOf(merged(),0x420001);Arrays.fill(img,0x10070,img.length,(byte)0xff);
        img[0x410100]=7;reject(img,"整机备份");
    }
    @Test public void rejectsOversizeWithoutReadingPastTheLimit() throws Exception {
        final int[] length={0};
        InputStream input=new InputStream(){
            public int read(){length[0]++;return 0;}
            public int read(byte[] out,int start,int len){length[0]+=len;return len;}
        };
        try { FirmwareInspection.read(input);fail(); }
        catch (FirmwareInspection.Invalid e) {assertTrue(e.getMessage().contains("8 MiB"));}
        assertEquals(FirmwareInspection.MAX+1,length[0]);
    }
    @Test public void historyCoalescesWithinMinuteAndBoundsSamples() {
        List<PhoneInsights.Reading> readings=new ArrayList<>();
        for (int i=0;i<55;i++)PhoneInsights.add(readings,new PhoneInsights.Reading(60_000L*(i+1),90,3900,-45));
        assertEquals(48,readings.size());assertEquals(8*60_000L,readings.get(0).time);
        PhoneInsights.add(readings,new PhoneInsights.Reading(55*60_000L+30,81,3800,-50));
        assertEquals(48,readings.size());assertEquals(81,readings.get(47).percent);
        PhoneInsights.add(readings,new PhoneInsights.Reading(60_000L,91,3910,-44));
        PhoneInsights.add(readings,new PhoneInsights.Reading(56*60_000L,-1,-1,0));
        assertEquals(48,readings.size());assertEquals(81,readings.get(47).percent);
    }
    @Test public void batteryWarningOnlyOnObservedCrossingAfterHysteresis() {
        PhoneInsights.AlertGate gate=new PhoneInsights.AlertGate();
        assertFalse(gate.observe(false,20,19));
        assertFalse(gate.observe(true,20,-1));
        assertFalse(gate.observe(true,20,21));
        assertTrue(gate.observe(true,20,20));
        assertFalse(gate.observe(true,20,18));
        assertFalse(gate.observe(true,20,22));
        assertFalse(gate.observe(true,20,20));
        assertFalse(gate.observe(true,20,23));
        assertTrue(gate.observe(true,20,18));
        assertFalse(gate.observe(true,20,17));
        gate.reset();
        assertTrue(gate.observe(true,20,16));
    }
}
