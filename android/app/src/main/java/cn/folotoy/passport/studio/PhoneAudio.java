package cn.folotoy.passport.studio;

import android.content.Context;
import android.media.AudioAttributes;
import android.media.AudioFormat;
import android.media.AudioTrack;
import android.media.AudioManager;
import android.media.AudioFocusRequest;
import android.os.Handler;
import android.os.Looper;
import android.widget.LinearLayout;

/** Locally generated, one-shot sound. Never uses microphone, phone/file recording or badge commands. */
final class PhoneAudio {
    static final int RATE=24000; 
    private final MainActivity a;
    private final Handler ui=new Handler(Looper.getMainLooper());
    private final Runnable expire=this::stop;
    private AudioTrack track;
    private AudioFocusRequest focus;
    PhoneAudio(MainActivity a){this.a=a;a.phoneAudio=this;}
    void addControls(LinearLayout col){
        LinearLayout card=a.card(col,"本机声音测试","仅在手机当前媒体输出播放短提示音，与工牌麦克风、录音和电脑虚拟麦克风无关。");
        card.addView(a.button("播放本机测试音",this::play));
    }
    private AudioManager manager(){return (AudioManager)a.getSystemService(Context.AUDIO_SERVICE);}
    void play(){
        if(!a.foreground)return;
        stop();
        AudioManager m=manager();
        if(m==null){a.toast("本机声音服务不可用");return;}
        if(m.isMusicActive()){a.toast("有其他音频正在播放，请暂停后再测试");return;}
        AudioAttributes attrs=new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA)
            .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC).build();
        focus=new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT)
            .setAudioAttributes(attrs).setOnAudioFocusChangeListener(v->{if(v<0)stop();},ui).build();
        if(m.requestAudioFocus(focus)!=AudioManager.AUDIOFOCUS_REQUEST_GRANTED){focus=null;a.toast("当前无法播放测试音");return;}
        try{
            short[] pcm=samples();
            track=new AudioTrack.Builder().setAudioAttributes(attrs).setTransferMode(AudioTrack.MODE_STATIC)
                .setBufferSizeInBytes(pcm.length*2).setAudioFormat(new AudioFormat.Builder().setSampleRate(RATE)
                    .setEncoding(AudioFormat.ENCODING_PCM_16BIT).setChannelMask(AudioFormat.CHANNEL_OUT_MONO).build()).build();
            if(track.write(pcm,0,pcm.length)!=pcm.length)throw new IllegalStateException("audio_output_failed");
            track.play();ui.postDelayed(expire,600); // static 0.42-second buffer; can't continue when UI timer slips
        }catch(RuntimeException ex){stop();a.toast("测试音播放失败");}
    }
    void stop(){
        ui.removeCallbacks(expire);
        AudioTrack t=track;track=null;
        if(t!=null)t.release();
        AudioFocusRequest f=focus;focus=null;if(f!=null&&manager()!=null)manager().abandonAudioFocusRequest(f);
    }
    static short[] samples(){
        int note=RATE*18/100,gap=RATE*6/100,fade=RATE*2/100;
        short[] pcm=new short[2*note+gap];
        for(int i=0;i<note;i++){
            double gain=Math.min(1,Math.min(i,note-1-i)/(double)fade)*5000;
            pcm[i]=(short)(gain*Math.sin(2*Math.PI*523.25*i/RATE));
            pcm[note+gap+i]=(short)(gain*Math.sin(2*Math.PI*783.99*i/RATE));
        }
        return pcm;
    }
}