package cn.folotoy.passport.studio;

import java.nio.*;
import java.util.*;

/** Fixed firmware dimensions, sequence-indexed writes. Never displays an incomplete frame/portrait. */
final class BadgeStrips {
    static final int W=240,H=320;
    static boolean validSize(int n){return n==28160||n==6664||n==4976;}
    static int u16(byte[] p,int i){return (p[i]&255)|((p[i+1]&255)<<8);}
    static int u32(byte[] p,int i){return u16(p,i)|(u16(p,i+2)<<16);}
    static void portrait(byte[] p){
        int n=p.length;
        if(!validSize(n)||p[0]!='P'||p[1]!='T'||p[2]!='3'||p[6]!=0||p[7]!=0||
           !(p[3]=='7'&&n==28160&&p[4]==0&&(p[5]&255)<=100||
             p[3]=='6'&&n==6664&&(p[4]&255)<=5&&(p[5]&255)<=100||
             p[3]=='5'&&n==4976&&(p[4]&255)<=3&&p[5]==0))
            throw new IllegalArgumentException("invalid_portrait");
    }
    static final class Screen{
        final int fid; final byte[] pixels=new byte[W*H*2];final BitSet seen=new BitSet(H/2);
        Screen(int fid){this.fid=fid;}
        void accept(byte[] p,int len){
            if(len!=965||p[0]!=(byte)0xA2||(p[1]&255)!=fid||p[4]!=2)return;
            int row=u16(p,2);if(row>=H||row%2!=0||seen.get(row/2))return;
            System.arraycopy(p,5,pixels,W*2*row,960);seen.set(row/2);
        }
        boolean complete(){return seen.cardinality()==H/2;}
    }
    static final class Avatar{
        byte[] data; final BitSet seen=new BitSet();
        void accept(byte[] p,int len){
            if(len<9||p[0]!=(byte)0xA3)return;
            int total=u32(p,3),seq=u16(p,1),n=u16(p,7),start=seq*1024;
            if(!validSize(total)||start>=total||n!=Math.min(1024,total-start)||len!=9+n||seen.get(seq))return;
            if(data==null)data=new byte[total];if(data.length!=total)throw new IllegalArgumentException("portrait_changed");
            System.arraycopy(p,9,data,start,n);seen.set(seq);
        }
        boolean complete(){return data!=null&&seen.cardinality()==(data.length+1023)/1024;}
    }
    static byte[] chunk(byte[] p,int seq){
        int off=seq*1024,n=Math.min(1024,p.length-off);
        return ByteBuffer.allocate(10+n).order(ByteOrder.LITTLE_ENDIAN).put((byte)0xA1)
            .put((byte)((seq==0?1:0)|(off+n==p.length?2:0))).putShort((short)seq).putInt(p.length)
            .putShort((short)n).put(p,off,n).array();
    }
    private BadgeStrips(){}
}