package cn.folotoy.passport.studio;

import java.util.Arrays;

/** Pure pixel codec for the public home_portrait.h formats. px[] already cropped to the device frame. */
final class BadgePortrait {
    static final int W=96,H=138,N=W*H,M=N/8;
    private static final int[] BAYER={0,8,2,10,12,4,14,6,3,11,1,9,15,7,13,5};
    private static final int[] TONES={0xff0a120d,0xff1d472b,0xff4a9c62,0xffd8f5e0};
    static byte[] make(int[] px,int style,int retention){
        if(px.length!=N||style<0||style>3||retention<0||retention>100)throw new IllegalArgumentException("portrait_arguments");
        boolean mono=style!=0;byte[] b=new byte[mono?4976:28160];b[0]='P';b[1]='T';b[2]='3';b[3]=(byte)(mono?'5':'7');b[4]=(byte)style;b[5]=(byte)(mono?0:retention);
        int mask=b.length-M;
        for(int i=0;i<N;i++){
            int c=px[i],r=c>>>16&255,g=c>>>8&255,bl=c&255;
            if((c>>>24)>=128)b[mask+(i>>>3)]|=(byte)(128>>>(i&7));
            if(mono){
                double l=(.299*r+.587*g+.114*bl)/255.0;int t;
                if(style==2)t=l<.25?0:l<.52?1:l<.78?2:3;
                else{if(style==3)l=Math.rint(l*5)/5;double sc=l*3;int f=(int)sc;
                    double threshold=(BAYER[((i/W)&3)*4+(i%W&3)]+.5)/16;t=Math.min(3,f+(sc-f>threshold?1:0));}
                b[8+(i>>>2)]|=(byte)(t<<(6-2*(i&3)));
            }else{int v=(r&248)<<8|(g&252)<<3|bl>>>3;b[8+2*i]=(byte)v;b[9+2*i]=(byte)(v>>>8);}
        }return b;
    }
    static int rgb(int v){return 0xff000000|((v>>>11)*255/31)<<16|((v>>>5&63)*255/63)<<8|(v&31)*255/31;}
    static int[] read(byte[] b){
        BadgeStrips.portrait(b);int[] px=new int[N];
        for(int i=0;i<N;i++){
            if(b[3]=='6'){int idx=((b[40+(i>>>1)]&255)>>(i%2==0?4:0))&15;px[i]=idx==0?0:rgb(BadgeStrips.u16(b,8+2*idx));}
            else if((b[b.length-M+(i>>>3)]&(128>>>(i&7)))==0)px[i]=0;
            else if(b[3]=='5')px[i]=TONES[(b[8+(i>>>2)]>>>(6-2*(i&3)))&3];
            else px[i]=rgb(BadgeStrips.u16(b,8+2*i));
        }return px;
    }
    private BadgePortrait(){}
}