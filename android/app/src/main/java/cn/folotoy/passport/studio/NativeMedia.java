package cn.folotoy.passport.studio;

import android.app.Activity;
import android.content.Intent;
import android.graphics.*;
import android.net.Uri;
import android.util.Base64;
import android.view.*;
import android.widget.*;
import java.io.*;
import org.json.JSONObject;

/** No camera/Photos permission or broad storage access. Only URIs explicitly selected via the system picker. */
final class NativeMedia {
    private static final int PICK=7201,SAVE=7202;
    final DirectScreen s;final MainActivity a;
    ImageView screen,photo;TextView caption;Spinner style;
    SeekBar zoom,x,y,retention;Button save;
    byte[] lastScreenshot,candidate,savePending;Bitmap source;
    int choice=0;long serial;boolean ready;
    NativeMedia(DirectScreen screen){s=screen;a=s.a;a.media=this;}
    void addControls(LinearLayout col){
        LinearLayout sc=a.card(col,"工牌实屏","只在按下截图时读取一帧，不开启后台镜像。保存时由你选择位置。");
        screen=image(sc,124);
        s.row(sc,"截取当前画面",()->s.run("screen_capture",DirectScreen.j(),r->{
            try{byte[] p=Base64.decode(r.getString("png"),Base64.NO_WRAP);Bitmap bmp=BitmapFactory.decodeByteArray(p,0,p.length);
                if(bmp==null||bmp.getWidth()!=240||bmp.getHeight()!=320)throw new IOException();lastScreenshot=p;screen.setImageBitmap(bmp);save.setEnabled(true);
            }catch(Exception ex){a.toast("截图数据不完整，未保存");}}));
        save=a.button("保存这张 PNG…",()->{if(lastScreenshot==null)return;savePending=lastScreenshot;
            Intent i=new Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType("image/png").putExtra(Intent.EXTRA_TITLE,"passport-screen.png");
            try{a.startActivityForResult(i,SAVE);}catch(android.content.ActivityNotFoundException e){savePending=null;a.toast("系统文件选择器不可用");}});
        save.setEnabled(false);sc.addView(save);
        LinearLayout pc=a.card(col,"首页头像","先选图，调整取景与像素样式，再确认同步。读取只预览，不会改动工牌。");
        pc.addView(a.button("选择本地图片…",()->{Intent i=new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
            .setType("image/*").putExtra(Intent.EXTRA_LOCAL_ONLY,true);try{a.startActivityForResult(i,PICK);}catch(android.content.ActivityNotFoundException e){a.toast("系统图片选择器不可用");}}));
        photo=image(pc,160);caption=a.label("还未选图",13,false);pc.addView(caption);
        style=s.spinner(pc,new String[]{"原彩 RGB565","墨点 · 抖动","墨点 · 四阶","墨点 · 混合"});
        zoom=slider(pc,"取景放大",200,0);x=slider(pc,"左右取景",200,100);y=slider(pc,"上下取景",200,100);retention=slider(pc,"原彩保留量",100,100);
        style.setOnItemSelectedListener(new AdapterView.OnItemSelectedListener(){
            public void onItemSelected(AdapterView<?> p,View v,int pos,long id){choice=pos;if(ready)render();}
            public void onNothingSelected(AdapterView<?> p){}
        });ready=true;
        s.row(pc,"将当前预览写入工牌",()->{
            if(candidate==null){a.toast("请先选图并预览");return;}final byte[] explicit=candidate.clone();
            a.confirm("替换当前工牌首页头像？图片会经已配对的局域网发送，传输签名但不加密。",()->s.run("avatar_upload",
                DirectScreen.j("confirmed",true,"base64",Base64.encodeToString(explicit,Base64.NO_WRAP)),r->caption.setText("已上传，逐字节回读一致")));
        });
        s.row(pc,"读取工牌现有头像",()->s.run("avatar_pull",DirectScreen.j(),r->{
            if(!r.optBoolean("has_avatar")){a.toast("工牌还没有保存头像");return;}
            try{byte[] b=Base64.decode(r.getString("base64"),Base64.NO_WRAP);Bitmap bmp=preview(b);ImageView iv=new ImageView(a);
                iv.setScaleType(ImageView.ScaleType.FIT_CENTER);iv.setImageBitmap(bmp);iv.setMinimumHeight(a.dp(200));
                new android.app.AlertDialog.Builder(a).setTitle("工牌当前头像").setView(iv).setPositiveButton("关闭",null).show();
            }catch(Exception ex){a.toast("工牌头像格式不受支持");}}));
    }
    ImageView image(LinearLayout parent,int h){ImageView v=new ImageView(a);v.setScaleType(ImageView.ScaleType.FIT_CENTER);v.setBackgroundColor(0xff162924);
        parent.addView(v,new LinearLayout.LayoutParams(-1,a.dp(h)));return v;}
    SeekBar slider(LinearLayout p,String name,int max,int value){
        p.addView(a.label(name,13,false));SeekBar b=new SeekBar(a);b.setContentDescription(name);b.setMax(max);b.setProgress(value);p.addView(b);
        b.setOnSeekBarChangeListener(new SeekBar.OnSeekBarChangeListener(){public void onProgressChanged(SeekBar b,int v,boolean user){if(user&&ready)render();}
            public void onStartTrackingTouch(SeekBar b){}public void onStopTrackingTouch(SeekBar b){}
        });return b;
    }
    static Bitmap preview(byte[] b){return Bitmap.createBitmap(BadgePortrait.read(b),96,138,Bitmap.Config.ARGB_8888);}
    void render(){
        if(source==null)return;
        int w=source.getWidth(),h=source.getHeight();float scale=Math.max(96f/w,138f/h)*(1+zoom.getProgress()/100f);
        float sw=96f/scale,sh=138f/scale,left=(w-sw)*x.getProgress()/200f,top=(h-sh)*y.getProgress()/200f;
        Matrix transform=new Matrix();transform.setRectToRect(new RectF(left,top,left+sw,top+sh),new RectF(0,0,96,138),Matrix.ScaleToFit.FILL);
        Bitmap crop=Bitmap.createBitmap(96,138,Bitmap.Config.ARGB_8888);
        new Canvas(crop).drawBitmap(source,transform,new Paint(Paint.FILTER_BITMAP_FLAG));int[] px=new int[96*138];
        crop.getPixels(px,0,96,0,0,96,138);crop.recycle();byte[] b=BadgePortrait.make(px,choice,retention.getProgress());
        candidate=b;retention.setEnabled(choice==0);photo.setImageBitmap(preview(b));
        caption.setText("96 × 138  ·  "+(choice==0?"原彩":"四阶")+"  ·  "+(100+zoom.getProgress())+"%  ·  "+b.length+" 字节");
    }
    void result(int req,int res,Intent data){
        if(req!=PICK&&req!=SAVE)return;
        byte[] toSave=savePending;if(req==SAVE)savePending=null;
        if(res!=Activity.RESULT_OK||data==null||data.getData()==null)return; Uri uri=data.getData();
        if(!"content".equalsIgnoreCase(uri.getScheme())){a.toast("请选择系统文件提供器中的文件");return;}
        if(req==SAVE&&toSave==null)return;
        long ticket=++serial;
        a.workers.execute(()->{
            try{
                if(req==SAVE){try(OutputStream out=a.getContentResolver().openOutputStream(uri,"wt")){if(out==null)throw new IOException();out.write(toSave);}
                    ui(ticket,()->a.toast("截图已保存"));return;}
                // ImageDecoder honors EXIF orientation. Bound source geometry, reject partial images and downsample before allocation.
                if(android.os.Build.VERSION.SDK_INT<28)throw new java.io.IOException("requires_android_9");
                ImageDecoder.Source handle=ImageDecoder.createSource(a.getContentResolver(),uri);
                Bitmap bmp=ImageDecoder.decodeBitmap(handle,(dec,info,src)->{
                    int w=info.getSize().getWidth(),h=info.getSize().getHeight();
                    if(w<=0||h<=0||(long)w*h>80_000_000L||Math.max(w,h)>32000)throw new IllegalArgumentException("image_too_large");
                    double f=Math.min(1,1024.0/Math.max(w,h));
                    dec.setTargetSize(Math.max(1,(int)(w*f)),Math.max(1,(int)(h*f)));dec.setAllocator(ImageDecoder.ALLOCATOR_SOFTWARE);
                });
                ui(ticket,()->{source=bmp;zoom.setProgress(0);x.setProgress(100);y.setProgress(100);render();});
            }catch(Exception e){ui(ticket,()->a.toast(req==SAVE?"保存失败，请重新选择目标文件":"图片无法读取或尺寸过大"));}
        });
    }
    void ui(long n,Runnable r){a.runOnUiThread(()->{if(a.media==this&&n==serial&&s.generation==a.generation&&!a.isDestroyed())r.run();});}
}