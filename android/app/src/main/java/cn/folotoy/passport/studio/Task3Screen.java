package cn.folotoy.passport.studio;
import android.app.AlertDialog;
import android.os.SystemClock;
import android.text.InputType;
import android.widget.*;
import com.lianyue.studyguard.mobile.SharedTaskBook;
import org.json.JSONObject;

/** BLE3 only: never retries a modern task operation as v2 or cleartext LAN. */
final class Task3Screen {
    final MainActivity a;
    final SharedTaskBook book;
    EditText epoch,target;
    TextView state; boolean busy;
    Task3Screen(MainActivity a){this.a=a;this.book=SharedTaskBook.Companion.open(a);}
    void show(){
        a.layout("工牌安全同步",6);
        LinearLayout col=a.content();state=a.label("只发送你在「我的任务」选中的短标题、类型、截止与状态。旧工牌不支持此入口，不会降级为明文。",15,false);col.addView(state);
        col.addView(a.button("1 · 配对和准备",()->a.dialog("首次准备","先在设备中心用可信局域网配对。工牌任务页长按上键打开一次性 60 秒蓝牙窗；没有 Wi-Fi 也可用于后续同步。")));
        col.addView(a.button("2 · 同步已选卡片",()->start("sync")));
        col.addView(a.button("首次设置本手机为管理端",()->a.confirm("仅可设置尚无管理端、没有旧清单和积压的工牌。操作后请在工牌显示提示时长按下键确认。",()->start("enroll"))));
        LinearLayout hand=a.card(col,"管理端交接","只在已配对目标、原端已排空投卡及回执、工牌物理确认后完成。不能远程抢占。");
        BadgeVault v=new BadgeVault(a);hand.addView(a.label("本机配对身份："+(v.did().isEmpty()?"先配对":BadgeWire.hex(v.cid())),14,false));
        target=a.input(hand,"接收端配对身份（16位）");hand.addView(a.button("原管理端发起移交",()->a.confirm("请核对目标身份并先撤下投卡、同步一次。继续后须在工牌上确认。",()->start("offer"))));
        epoch=a.input(hand,"原管理端显示的交接代次");epoch.setInputType(InputType.TYPE_CLASS_NUMBER);hand.addView(a.button("接收已确认的移交",()->start("claim")));
    }
    void start(String mode){
        if(busy)return;
        if(!BleTaskLink.permitted(a)){a.grantedBle=()->start(mode);a.requestPermissions(BleTaskLink.permissions(),7501);return;}
        if(new BadgeVault(a).did().isEmpty()){state.setText("先在设备中心配对这台工牌。不会自动申请配对或覆盖现有清单。");return;}
        final int from;final String dest=target.getText().toString().trim();
        if(mode.equals("claim"))try{from=Integer.parseInt(epoch.getText().toString());if(from<0)throw new NumberFormatException();}catch(NumberFormatException e){state.setText("请输入交接时原管理端显示的代次。");return;}else from=0;
        if(mode.equals("offer")&&!dest.matches("[0-9a-f]{16}")){state.setText("请输入接收设备的16位配对身份。");return;}
        long view=a.generation;busy=true;a.closeBle();BleTaskLink link=new BleTaskLink(a);a.activeBle=link;state.setText("寻找你开启窗口的工牌…");
        a.workers.execute(()->{String result;
            try{link.open();if(!a.foreground||a.generation!=view)throw new IllegalStateException("closed");
                if(mode.equals("claim")){claim(link,from);result="工牌已确认交接。可以显式同步投卡。";}
                else {JSONObject snap=good(link.call("passport_todo_pull3",new JSONObject()));int current=snap.getInt("epoch");
                    if(mode.equals("enroll")||mode.equals("offer")){
                        if(mode.equals("enroll")&&snap.getBoolean("enrolled"))throw new IllegalStateException("already_owner");
                        String to=mode.equals("enroll")?BadgeWire.hex(new BadgeVault(a).cid()):dest;
                        good(link.call("passport_todo_offer3",new JSONObject().put("epoch",current).put("seq",snap.getInt("seq")).put("target",to)));
                        if(mode.equals("enroll")){a.runOnUiThread(()->{if(a.generation==view)state.setText("请在工牌上长按下键，确认本手机身份。");});claim(link,current);result="工牌已确认。点击同步发送已选卡片。";}
                        else result="工牌已接受交接申请，代次 "+current+"。请在工牌上长按下键确认，再由目标端接收。";
                    }else{if(!snap.getBoolean("enrolled"))throw new IllegalStateException("not_owner");
                        String binding=snap.getString("binding");JSONObject flight=book.stageBadge(binding,snap);
                        JSONObject reply=good(link.call("passport_todo_push3",flight));book.ackBadge(binding,reply);result="工牌已收到，本机已持久记录回传。不代表设备已阅读或学会。";}
                }
            }catch(Exception e){String v=String.valueOf(e.getMessage());result=switch(v){
                case "not_owner","handoff_required","already_owner","todo_bound_elsewhere","unknown_badge_revision","different_epoch","different_binding"->"管理端或版本不匹配。不会覆盖工牌；请由原管理端同步并明确交接。";
                case "handoff_not_drained"->"原端未排空现有卡片或回执，未移交。";
                case "confirm_on_badge"->"缺少工牌上的按键确认，未移交。";
                case "unsupported_op","unsupported_operation","unknown_op"->"需要 v3 工牌固件。不会改用旧明文接口。";
                case "bad_short_title","bad_badge_due","invalid_todo"->"短标题字形或字段不受工牌支持，未发送。请修改所选短标题。";
                default ->"未获得工牌确认；手机记录保留，核对配对/60秒窗口后重试。";
            };}finally{link.close();}
            final String msg=result;a.runOnUiThread(()->{if(a.activeBle==link)a.activeBle=null;busy=false;if(a.generation==view)state.setText(msg);});
        });
    }
    private JSONObject good(JSONObject r)throws Exception{
        if(!r.optBoolean("ok"))throw new IllegalStateException(r.optString("error","unverified"));
        if(r.getInt("v")!=3||!r.optBoolean("reply_verified"))throw new IllegalStateException("unverified");return r;
    }
    private void claim(BleTaskLink l,int e)throws Exception{
        for(int i=0;i<25&&l.active()&&a.foreground;i++){
            JSONObject r=l.call("passport_todo_claim3",new JSONObject().put("epoch",e));
            if(r.optBoolean("ok")){good(r);if(r.getInt("epoch")!=Math.addExact(e,1)||!r.getBoolean("enrolled"))throw new IllegalStateException("unverified");book.confirmedNewOwner(r.getString("binding"),r);return;}
            if(!r.optString("error").equals("confirm_on_badge"))throw new IllegalStateException(r.optString("error","unverified"));
            SystemClock.sleep(750);
        }throw new IllegalStateException("confirm_on_badge");
    }
}
