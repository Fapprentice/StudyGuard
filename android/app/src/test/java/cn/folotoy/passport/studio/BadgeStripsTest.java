package cn.folotoy.passport.studio;
import org.junit.Test;
import static org.junit.Assert.*;
import java.nio.*;
import java.util.*;
public class BadgeStripsTest{
    @Test public void reorderedFramesNeverMixAndAllowOnlyAllUniqueRows(){
        BadgeStrips.Screen f=new BadgeStrips.Screen(14);byte[] p=new byte[965];p[0]=(byte)0xA2;p[1]=14;p[4]=2;
        for(int n=159;n>=1;n--){p[2]=(byte)(2*n);p[3]=(byte)(2*n>>8);p[5]=(byte)n;f.accept(p,p.length);f.accept(p,p.length);}
        assertFalse(f.complete());p[2]=0;p[3]=0;p[1]=13;f.accept(p,p.length);assertFalse(f.complete());
        p[1]=14;f.accept(p,p.length-1);assertFalse(f.complete());p[5]=0;f.accept(p,p.length);assertTrue(f.complete());
        assertEquals((byte)159,f.pixels[159*960]);
    }
    @Test public void uploadsMatchDesktopChunkHeadersAndRejectBadPortraits(){
        byte[] b=new byte[4976];b[0]='P';b[1]='T';b[2]='3';b[3]='5';BadgeStrips.portrait(b);
        byte[] c=BadgeStrips.chunk(b,0);assertEquals((byte)0xA1,c[0]);assertEquals(1,c[1]);assertEquals(4976,BadgeStrips.u32(c,4));
        assertEquals(1024,BadgeStrips.u16(c,8));assertEquals(1034,c.length);c=BadgeStrips.chunk(b,4);
        assertEquals(2,c[1]);assertEquals(4,BadgeStrips.u16(c,2));assertEquals(880,BadgeStrips.u16(c,8));
        b[3]='7';assertThrows(IllegalArgumentException.class,()->BadgeStrips.portrait(b));
    }
    @Test public void boundedAvatarReassemblyRejectsGapsBogusLengthsAndCrossTransferSize(){
        int n=28160;BadgeStrips.Avatar avatar=new BadgeStrips.Avatar();
        for(int i=(n-1)/1024;i>=0;i--){
            int k=Math.min(1024,n-1024*i);byte[] p=ByteBuffer.allocate(k+9).order(ByteOrder.LITTLE_ENDIAN).put((byte)0xa3)
                .putShort((short)i).putInt(n).putShort((short)k).array();p[9]=(byte)i;
            avatar.accept(p,p.length-1);assertFalse(avatar.complete());avatar.accept(p,p.length);avatar.accept(p,p.length);
        }
        assertTrue(avatar.complete());assertEquals(27,avatar.data[27*1024]);
        BadgeStrips.Avatar bad=new BadgeStrips.Avatar();byte[] p=new byte[1033];p[0]=(byte)0xa3;Arrays.fill(p,3,7,(byte)255);bad.accept(p,p.length);assertNull(bad.data);
    }
}