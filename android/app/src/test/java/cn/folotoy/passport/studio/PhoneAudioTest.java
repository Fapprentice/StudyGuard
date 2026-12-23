package cn.folotoy.passport.studio;

import org.junit.Test;
import java.util.Arrays;
import static org.junit.Assert.*;

public class PhoneAudioTest {
    @Test public void generatedTestSoundIsBoundedAndSelfEnding(){
        short[] pcm=PhoneAudio.samples();int n=4320,gap=1440;
        assertEquals(10080,pcm.length);
        assertEquals(0,pcm[0]);assertEquals(0,pcm[n-1]);assertEquals(0,pcm[n+gap]);assertEquals(0,pcm[pcm.length-1]);
        for(int i=n;i<n+gap;i++)assertEquals(0,pcm[i]);
        int max=0,low=0,high=0;
        for(int i=0;i<pcm.length;i++)max=Math.max(max,Math.abs(pcm[i]));
        for(int i=1;i<n;i++)if(pcm[i]>0&&pcm[i-1]<=0)low++;
        for(int i=n+gap+1;i<pcm.length;i++)if(pcm[i]>0&&pcm[i-1]<=0)high++;
        assertTrue(max>=4500&&max<=5000);assertTrue(low>=92&&low<=96);assertTrue(high>=138&&high<=144);
    }
}