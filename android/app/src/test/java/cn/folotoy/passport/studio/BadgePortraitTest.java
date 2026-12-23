package cn.folotoy.passport.studio;
import java.security.*;
import static org.junit.Assert.*;
import org.junit.Test;
public class BadgePortraitTest {
    @Test public void allFourOutputsByteMatchExistingWindowsEncoder()throws Exception{
        int[] px=new int[96*138];
        for(int i=0;i<px.length;i++)px[i]=0xff000000 | (i*13&255)<<16 | (i*47&255)<<8 | i*17&255;
        // Generated offline by companion-sync-modes-staged/portrait_encoder.py, synthetic RGB input.
        String[] sha={"ea20e380a592af8a7237920a091e244e28f43a6f4352ead96a9adfaa31f4ed6e",
            "fcb8328a3d60feb9943fbf589344b028e5d4419ecfe3b97f82cfe69d8ca8cf52",
            "8beeffd6e7f5e3b68074814eeb56ae2e25ba0fd1872a54ae4bad22bdf040c456",
            "aec732c8681dbf21758331ffa745d22b89fb1eee1a048f3cc77384f328679963"};
        for(int i=0;i<4;i++){byte[] data=BadgePortrait.make(px,i,100);BadgeStrips.portrait(data);
            assertEquals(sha[i],BadgeWire.hex(MessageDigest.getInstance("SHA-256").digest(data)));
            assertEquals(px.length,BadgePortrait.read(data).length);}
    }
    @Test public void transparentMaskPaletteAndRgbEndianness(){
        int[] px=new int[96*138];px[0]=0xff00ff00;px[1]=0xffff0000;int[] out=BadgePortrait.read(BadgePortrait.make(px,0,100));
        assertEquals(px[0],out[0]);assertEquals(px[1],out[1]);assertEquals(0,out[2]);
        byte[] indexed=new byte[6664];indexed[0]='P';indexed[1]='T';indexed[2]='3';indexed[3]='6';
        indexed[10]=(byte)0xe0;indexed[11]=7;indexed[40]=0x10;out=BadgePortrait.read(indexed);
        assertEquals(0xff00ff00,out[0]);assertEquals(0,out[1]);
    }
}