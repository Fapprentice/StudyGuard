package cn.folotoy.passport.studio;

import android.app.AlertDialog;
import android.app.DatePickerDialog;
import android.app.TimePickerDialog;
import android.content.Context;
import android.content.SharedPreferences;
import android.content.res.ColorStateList;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.RippleDrawable;
import android.text.InputFilter;
import android.text.InputType;
import android.text.TextUtils;
import android.view.Gravity;
import android.view.View;
import android.view.inputmethod.EditorInfo;
import android.view.inputmethod.InputMethodManager;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import java.io.IOException;
import java.time.Instant;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.LocalTime;
import java.time.ZoneId;
import java.time.ZonedDateTime;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.List;
import java.util.LinkedHashMap;
import java.util.Map;
import org.json.JSONArray;
import org.json.JSONObject;

import static cn.folotoy.passport.studio.LocalTasks.*;

public final class LocalTaskScreen {
    private static final int INK = 0xff172031, MUTED = 0xff506174, BLUE = 0xff2852a3;
    private static final int WHITE = Color.WHITE, PAGE = 0xffeef3fa, STROKE = 0xffd6dfeb;
    private static final int GREEN = 0xff176446, RED = 0xff962d37, MAUVE = 0xff683d84;
    private static final DateTimeFormatter DATE = DateTimeFormatter.ofPattern("M月d日 HH:mm");
    private static LocalTasks phoneStore;
    private final MainActivity a;
    private final LocalTasks store;
    private final PhoneTodoSync sync;
    private Button syncButton, bleButton, forgetSync;
    private boolean syncing;
    private LocalTasks.View data;
    private ScrollView scroll;
    private LinearLayout body, tasks;
    private EditText title;
    private TextView formTitle, notice, stats;
    private Button date, time, clearDate, save, cancel;
    private final Button[] kindButtons = new Button[Kind.values().length];
    private final Button[] repeatButtons = new Button[Repeat.values().length];
    private final Button[] filters = new Button[4];
    private final List<Countdown> counters = new ArrayList<>();
    private Kind kind = Kind.NONE;
    private Repeat repeat = Repeat.ONCE;
    private int filter;
    private boolean showDone;
    private long editing, editRevision, originalDue;
    private LocalDateTime deadline, originalLocal;
    private record Countdown(TextView label, long due) { }

    public LocalTaskScreen(MainActivity a) {
        this.a = a;
        SharedPreferences prefs = a.getSharedPreferences("local-tasks-v1", Context.MODE_PRIVATE);
        store = storeFor(prefs);
        sync = new PhoneTodoSync(store, () -> prefs.getString("badge-binding", null),
                                  value -> commitPref(prefs,"badge-binding",value), new TodoWire());
    }

    public View build() {
        scroll = new ScrollView(a);
        scroll.setFillViewport(true);
        scroll.setBackgroundColor(PAGE);
        body = column();
        body.setPadding(dp(16), dp(12), dp(16), dp(24));
        scroll.addView(body);
        TextView heading = label("手机独立待办", 25, INK, true);
        body.addView(heading);
        TextView subtitle = label("默认仅保存在手机。不会读取电脑任务；可手动与空闲工牌建立同步。", 13, MUTED, false);
        gap(body, subtitle, 4);
        stats = label("", 14, BLUE, true);
        gap(body, stats, 7);
        notice = label("", 14, RED, false);
        notice.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        notice.setVisibility(View.GONE);
        gap(body, notice, 8);
        LinearLayout syncActions = row();
        gap(body, syncActions, 7);
        syncButton = addButton(syncActions, "局域网同步", 1);
        bleButton = addButton(syncActions, "蓝牙同步", 1);
        bleButton.setOnClickListener(v -> requestBle());
        forgetSync = addButton(syncActions, "取消手机关联", 1);
        syncButton.setOnClickListener(v -> syncBadge(null,false,null));
        gap(body,label("蓝牙仅在本次操作时开启。首次请先用局域网配对；之后在工牌任务页开启蓝牙同步，再点这里，并按系统提示输入工牌上显示的数字。",12,MUTED,false),5);
        forgetSync.setOnClickListener(v -> new AlertDialog.Builder(a).setTitle("取消手机端任务关联？")
              .setMessage("只移除此手机的同步记录。不删除手机任务、配对或工牌上的现有任务。")
              .setNegativeButton("取消", null).setPositiveButton("取消关联", (d,w) -> forgetBadge()).show());
        updateSync();

        LinearLayout form = card();
        gap(body, form, 14);
        formTitle = label("快速新建", 17, INK, true);
        form.addView(formTitle);
        title = new EditText(a);
        title.setTextColor(INK);
        title.setHintTextColor(MUTED);
        title.setTextSize(16);
        title.setSingleLine(true);
        title.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_CAP_SENTENCES);
        title.setImeOptions(EditorInfo.IME_ACTION_DONE);
        title.setFilters(new InputFilter[]{new InputFilter.LengthFilter(16)});
        title.setHint("任务标题 · 最多 16 字");
        title.setContentDescription("任务标题，最多十六字");
        title.setPadding(dp(12), 0, dp(12), 0);
        title.setBackground(box(0xfff6f8fc, STROKE));
        title.setOnEditorActionListener((v, action, e) -> {
            if (action != EditorInfo.IME_ACTION_DONE) return false;
            submit(); return true;
        });
        LinearLayout.LayoutParams titleParams = new LinearLayout.LayoutParams(-1, dp(48));
        titleParams.topMargin = dp(10);
        form.addView(title, titleParams);

        gap(form, label("任务类型", 12, MUTED, true), 12);
        LinearLayout kinds = row();
        gap(form, kinds, 4);
        for (Kind k : Kind.values()) {
            Button b = addButton(kinds, kindText(k), 1);
            kindButtons[k.ordinal()] = b;
            b.setOnClickListener(v -> { kind = k; updateForm(); });
        }
        gap(form, label("截止时间", 12, MUTED, true), 12);
        LinearLayout quick = row();
        gap(form, quick, 4);
        addButton(quick, "今晚", 1).setOnClickListener(v -> quick(0));
        addButton(quick, "明晚", 1).setOnClickListener(v -> quick(1));
        clearDate = addButton(quick, "无截止", 1);
        clearDate.setOnClickListener(v -> { deadline = null; updateForm(); });
        LinearLayout dates = row();
        gap(form, dates, 4);
        date = addButton(dates, "选日期", 1.3f);
        date.setOnClickListener(v -> chooseDate());
        time = addButton(dates, "选时间", 1);
        time.setOnClickListener(v -> chooseTime());

        gap(form, label("重复方式", 12, MUTED, true), 12);
        LinearLayout repeatRow = row();
        gap(form, repeatRow, 4);
        for (Repeat r : Repeat.values()) {
            Button b = addButton(repeatRow, repeatText(r), 1);
            repeatButtons[r.ordinal()] = b;
            b.setOnClickListener(v -> { repeat = r; updateForm(); });
        }
        TextView repeatHelp = label("有截止时间才能重复；每次完成后只产生下一期。", 12, MUTED, false);
        gap(form, repeatHelp, 4);
        LinearLayout commands = row();
        gap(form, commands, 10);
        cancel = addButton(commands, "取消编辑", 1);
        cancel.setOnClickListener(v -> { resetForm(); say(""); });
        save = addButton(commands, "添加任务", 1.4f);
        save.setOnClickListener(v -> submit());
        style(save, true);
        gap(body, label("任务清单", 18, INK, true), 20);
        LinearLayout headings = row();
        gap(body, headings, 6);
        String[] filterNames = {"全部", "主线", "支线", "未分类"};
        for (int i = 0; i < filterNames.length; i++) {
            final int choice = i;
            filters[i] = addButton(headings, filterNames[i], 1);
            filters[i].setOnClickListener(v -> { filter = choice; renderTasks(); });
        }
        tasks = column();
        gap(body, tasks, 10);
        updateForm();
        refresh();

        scroll.addOnAttachStateChangeListener(new View.OnAttachStateChangeListener() {
            @Override public void onViewAttachedToWindow(View v) { scroll.post(ticker); }
            @Override public void onViewDetachedFromWindow(View v) { scroll.removeCallbacks(ticker); }
        });
        body.setFocusableInTouchMode(true);
        body.requestFocus();
        return scroll;
    }

    private final Runnable ticker = new Runnable() {
        @Override public void run() {
            if (scroll == null || !scroll.isAttachedToWindow()) return;
            if (a.foreground) updateCountdowns();
            scroll.postDelayed(this, 15_000);
        }
    };

    // Reopening the screen while an old sync is in flight must share the same task
    // transaction lock. This retains preferences, not the Activity.
    private static synchronized LocalTasks storeFor(SharedPreferences prefs) {
        if (phoneStore == null) phoneStore = new LocalTasks(() -> prefs.getString("records", null),
                                                    value -> commitPref(prefs,"records",value));
        return phoneStore;
    }

    private static void commitPref(SharedPreferences prefs, String key, String value) throws IOException {
        String old = prefs.getString(key, null);
        if (!prefs.edit().putString(key,value).commit()) {
            // SharedPreferences can change its in-process cache even on a disk error.
            // Restore that cache to the last readable value before reporting failure.
            prefs.edit().putString(key,old).commit();
            throw new IOException("Task settings not persisted");
        }
    }

    private final class TodoWire implements PhoneTodoSync.Wire {
        private final BleTaskLink link;
        TodoWire(){link=null;}
        TodoWire(BleTaskLink link){this.link=link;}
        JSONObject call(String op,JSONObject args)throws Exception{
            return link==null?a.lan.call(op,args):link.call(op,args);
        }
        @Override public PhoneTodoSync.Peer peer() throws Exception {
            // The preflight must be read-only, including the badge clock. Use a
            // signed TODO pull, not status (status may also send the phone time).
            JSONObject r = checked(call("passport_todo_pull2", new JSONObject()));
            if (!Boolean.TRUE.equals(r.opt("reply_verified"))) throw new PhoneTodoSync.Refused("unverified");
            return new PhoneTodoSync.Peer(r.getString("did"),r.getString("binding"));
        }
        private JSONObject context(PhoneTodoSync.Peer peer) throws Exception {
            return new JSONObject().put("expectDid", peer.did()).put("expectBinding", peer.binding());
        }
        private JSONObject checked(JSONObject r) throws Exception {
            if (!Boolean.TRUE.equals(r.opt("ok"))) throw new PhoneTodoSync.Refused(r.optString("error","offline"));
            return r;
        }
        private JSONObject verified(JSONObject r, PhoneTodoSync.Peer peer) throws Exception {
            checked(r);
            if (!Boolean.TRUE.equals(r.opt("reply_verified")) || !peer.did().equals(r.optString("did"))
                    || !peer.binding().equals(r.optString("binding")))
                throw new PhoneTodoSync.Refused("unverified");
            return r;
        }
        @Override public PhoneTodoSync.Snapshot pull(PhoneTodoSync.Peer peer) throws Exception {
            JSONObject reply=verified(call("passport_todo_pull2", context(peer)),peer);
            Map<Long,Boolean> changes=new LinkedHashMap<>();
            JSONArray list=reply.getJSONArray("changes");
            for(int i=0;i<list.length();i++){
                JSONObject item=list.getJSONObject(i);
                changes.put(item.getLong("id"),item.getBoolean("done"));
            }
            return new PhoneTodoSync.Snapshot(reply.getInt("rev"),changes);
        }
        @Override public void push(PhoneTodoSync.Peer peer, PhoneTodoSync.Flight f) throws Exception {
            JSONArray rows=new JSONArray();
            for(var item:f.rows()){
                String kind=switch(item.kind()) { case MAIN -> "main"; case SIDE -> "side"; case NONE -> ""; };
                rows.put(new JSONObject().put("id",item.id()).put("text",item.title())
                        .put("kind",kind).put("due",item.due()).put("done",item.done()));
            }
            JSONArray expect=new JSONArray();
            for(var item:f.base().changes().entrySet()) expect.put(new JSONObject().put("id",item.getKey())
                .put("done",item.getValue()));
            JSONObject r=verified(call("passport_todo_push2",context(peer).put("rev",f.rev())
                .put("base",f.base().rev()).put("ack",true).put("items",rows).put("expect",expect)),peer);
            if(r.getInt("rev")!=f.rev()||r.getJSONArray("changes").length()!=0)
                throw new PhoneTodoSync.Refused("unverified");
        }
    }

    private void updateSync() {
        syncButton.setEnabled(!syncing);
        forgetSync.setEnabled(!syncing);
        bleButton.setEnabled(!syncing);
        syncButton.setText("局域网同步");
    }
    private void forgetBadge() {
        if (syncing) return;
        syncing=true;
        updateSync();
        a.workers.execute(() -> {
            String message;
            try { sync.forget(); message="已清除手机端关联，任务未删除"; }
            catch (IOException | ClassCastException e) { message="未能清除关联，请重试"; }
            String answer=message;
            a.runOnUiThread(() -> {
                if (!scroll.isAttachedToWindow()) return;
                syncing=false;
                updateSync();
                a.toast(answer);
            });
        });
    }
    private void requestBle(){
        if(syncing)return;
        if(new BadgeVault(a).did().isEmpty()){
            say("首次使用蓝牙需要先用局域网配对。返回首页 → 连接我的工牌；完成后再来这里，不需要电脑。");
            return;
        }
        if(!BleTaskLink.permitted(a)){
            long g=a.generation;
            a.grantedBle=()->{if(g==a.generation && scroll.isAttachedToWindow())syncBadge(null,true,null);};
            a.requestPermissions(BleTaskLink.permissions(),7501);
        } else syncBadge(null,true,null);
    }
    private void syncBadge(PhoneTodoSync.Peer confirmed, boolean bluetooth, BleTaskLink previous) {
        if (syncing || (bluetooth && a.bleStopped)) return;
        syncing = true;
        updateSync();
        long generation = a.generation;
        final BleTaskLink channel=bluetooth?(previous==null?new BleTaskLink(a):previous):null;
        if(bluetooth)a.activeBle=channel;
        if(bluetooth)say("正在连接工牌；若弹出系统配对框，请核对工牌上显示的数字。");
        a.workers.execute(() -> {
            PhoneTodoSync.Result result;
            try {
                if(channel==null)result=sync.sync(confirmed);
                else{
                    if(previous==null)channel.open();else if(!channel.active())throw BleTaskLink.refuse("ble_ended");
                    SharedPreferences prefs=a.getSharedPreferences("local-tasks-v1",Context.MODE_PRIVATE);
                    PhoneTodoSync session=new PhoneTodoSync(store,()->prefs.getString("badge-binding",null),
                        value->commitPref(prefs,"badge-binding",value),new TodoWire(channel));
                    result=session.sync(confirmed);
                }
            }
            catch (PhoneTodoSync.Refused e) { result=new PhoneTodoSync.Result(e.status,null); }
            catch (SecurityException e) { result=new PhoneTodoSync.Result("unverified",null); }
            catch (Exception e) { result=new PhoneTodoSync.Result("offline",null); }
            if(channel!=null && result.claim()==null)channel.close();
            PhoneTodoSync.Result finalResult=result;
            a.runOnUiThread(() -> {
                if (a.generation!=generation || !scroll.isAttachedToWindow()){if(channel!=null)channel.close();return;}
                if(bluetooth&&finalResult.claim()==null&&a.activeBle==channel)a.activeBle=null;
                syncing=false;
                updateSync();
                refresh();
                if(bluetooth)say("");
                if (finalResult.claim()!=null) {
                    if(bluetooth && (!channel.active()||a.activeBle!=channel)){a.toast("本次蓝牙窗口已结束，请重新开始。");return;}
                    new AlertDialog.Builder(a).setTitle("让手机管理空闲工牌的任务？")
                        .setMessage("我已停止电脑 Studio 的任务同步，并允许手机把这份清单发给当前工牌。" +
                            (bluetooth?"蓝牙同步不会合并手机和电脑清单。":"局域网消息签名但不加密，请勿同步敏感标题。")+"工牌重启后需要重新确认。")
                        .setOnCancelListener(d->{if(bluetooth && a.activeBle==channel)a.closeBle();})
                        .setNegativeButton("只保留在手机",(d,w)->{if(bluetooth && a.activeBle==channel)a.closeBle();})
                        .setPositiveButton("确认同步",(d,w)->syncBadge(finalResult.claim(),bluetooth,channel)).show();
                    return;
                }
                String feedback=switch(finalResult.status()) {
                    case "synced" -> "已与工牌同步";
                    case "pending" -> "手机任务已保存，点击重试以同步后续变更";
                    case "occupied", "todo_bound_elsewhere" -> "工牌由其他客户端管理，未接管或覆盖";
                    case "conflict" -> "工牌列表已变化，未覆盖；请重新核对后同步";
                    case "not_paired" -> "首次请在同一 Wi-Fi 下到「连接我的工牌」配对，之后可离线用蓝牙。";
                    case "ble_disabled" -> "请检查手机蓝牙已开启。";
                    case "ble_permission" -> "未取得蓝牙权限，可继续使用局域网。";
                    case "ble_location" -> "Android 10/11 扫描需要开启系统定位；应用不记录位置。";
                    case "ble_multiple" -> "附近有多个工牌正在请求蓝牙同步，请只在你的工牌上开启窗口后重试。";
                    case "ble_not_found" -> "未找到工牌。请在新版工牌任务页开启蓝牙同步，再重试。";
                    case "ble_timeout","ble_ended" -> "蓝牙窗口已关闭或连接超时，请在工牌重新开启。";
                    case "ble_pair_failed" -> "蓝牙配对未完成；请在系统提示中输入工牌本次显示的数字。";
                    case "ble_link_error","ble_old_firmware" -> "蓝牙连接未确认；请核对工牌固件、配对码，再手动重试。";
                    case "unknown_op", "unsupported_op" -> "当前工牌固件不支持新任务同步";
                    case "different_binding", "different_badge" -> "检测到另一台工牌或新配对，请先取消旧手机关联";
                    case "unverified" -> "无法验证同步回执，手机保留待确认记录";
                    default -> "工牌未确认同步。手机任务已保留，可重新核对";
                };
                if(bluetooth && !finalResult.status().equals("synced"))say(feedback);
                a.toast(feedback);
            });
        });
    }

    private void updateForm() {
        formTitle.setText(editing > 0 ? "编辑任务" : "快速新建");
        cancel.setVisibility(editing > 0 ? View.VISIBLE : View.GONE);
        save.setText(editing > 0 ? "保存更改" : "添加任务");
        for (Kind k : Kind.values()) style(kindButtons[k.ordinal()], k == kind);
        for (Repeat r : Repeat.values()) style(repeatButtons[r.ordinal()], r == repeat);
        date.setText(deadline == null ? "选日期" :
                deadline.toLocalDate().format(DateTimeFormatter.ofPattern("M月d日")));
        time.setText(deadline == null ? "选时间" :
                deadline.toLocalTime().format(DateTimeFormatter.ofPattern("HH:mm")));
        time.setEnabled(deadline != null);
        clearDate.setEnabled(deadline != null);
        boolean ready = data != null && (editing > 0 || data.items().size() < CAPACITY);
        save.setEnabled(ready);
        save.setAlpha(ready ? 1 : 0.56f);
    }
    private void resetForm() {
        editing = editRevision = originalDue = 0;
        originalLocal = deadline = null;
        kind = Kind.NONE; repeat = Repeat.ONCE;
        title.setText("");
        updateForm();
    }

    private void quick(int day) {
        LocalDateTime now = LocalDateTime.now();
        LocalDateTime selected = now.toLocalDate().plusDays(day).atTime(21, 0);
        if (!selected.isAfter(now)) { chooseDate(); return; }
        deadline = selected;
        updateForm();
    }
    private void chooseDate() {
        LocalDate selected = deadline == null ? LocalDate.now() : deadline.toLocalDate();
        DatePickerDialog dialog = new DatePickerDialog(a, (p,y,m,d) -> {
            deadline = LocalDate.of(y, m+1, d).atTime(deadline == null ? LocalTime.of(21,0) : deadline.toLocalTime());
            updateForm();
        }, selected.getYear(), selected.getMonthValue()-1, selected.getDayOfMonth());
        dialog.getDatePicker().setMinDate(LocalDate.of(2020,1,1).atStartOfDay(ZoneId.systemDefault()).toInstant().toEpochMilli());
        dialog.getDatePicker().setMaxDate(LocalDate.of(2099,12,31).atStartOfDay(ZoneId.systemDefault()).toInstant().toEpochMilli());
        dialog.show();
    }
    private void chooseTime() {
        if (deadline == null) return;
        new TimePickerDialog(a, (p,h,m) -> {
            deadline = deadline.toLocalDate().atTime(h,m);
            updateForm();
        }, deadline.getHour(), deadline.getMinute(), true).show();
    }
    private void submit() {
        if (data == null || !save.isEnabled()) return;
        title.setError(null);
        String name = title.getText().toString().trim();
        if (name.isEmpty() || !name.matches("[ -~\\u4e00-\\u9fff]{1,16}")) {
            title.setError("填写 1–16 个常用汉字或英文字符"); title.requestFocus(); return;
        }
        if (repeat != Repeat.ONCE && deadline == null) { say("周期任务需要首个截止日期和时间。"); return; }
        long due = 0;
        if (deadline != null) {
            var offsets = ZoneId.systemDefault().getRules().getValidOffsets(deadline);
            if (editing > 0 && deadline.equals(originalLocal)) due = originalDue;
            else if (offsets.isEmpty()) { say("所选时间位于夏令时跳过的时段，请换一个时间。"); return; }
            else due = deadline.toEpochSecond(offsets.get(0));
            if (due < MIN_DUE || due > MAX_DUE) { say("请选择 2020 至 2099 年范围内的时间。"); return; }
        }
        try {
            data = store.put(editing == 0 ? data.revision() : editRevision, editing, new Input(name, kind, due, repeat));
            hideKeyboard();
            resetForm();
            say("");
            renderTasks();
            a.toast("已保存到此手机");
        } catch (Changed e) { conflict(); }
        catch (IOException | IllegalStateException e) { say("无法保存，编辑内容保留在上方。"); }
    }

    private void edit(Item item) {
        if (editing > 0 && editing != item.id()) {
            new AlertDialog.Builder(a).setTitle("放弃当前草稿？").setMessage("切换编辑会放弃尚未保存的修改。")
                    .setNegativeButton("继续编辑", null).setPositiveButton("切换", (d,w) -> loadEdit(item)).show();
        } else if (editing != item.id()) {
            if (editing == 0 && title.length() > 0) new AlertDialog.Builder(a)
                .setTitle("放弃新任务草稿？").setNegativeButton("保留草稿", null)
                .setPositiveButton("编辑任务", (d,w) -> loadEdit(item)).show();
            else loadEdit(item);
        }
    }

    private void loadEdit(Item item) {
        if (data == null || data.items().stream().noneMatch(i -> i.equals(item))) { conflict(); return; }
        editing = item.id();
        editRevision = data.revision();
        Input input = item.input();
        kind = input.kind(); repeat = input.repeat();
        title.setText(input.title());
        originalDue = input.due();
        originalLocal = deadline = originalDue == 0 ? null :
                LocalDateTime.ofInstant(Instant.ofEpochSecond(originalDue), ZoneId.systemDefault());
        updateForm();
        say("");
        scroll.smoothScrollTo(0,0);
    }

    private void refresh() {
        try {
            data = store.view();
            renderTasks();
        } catch (IOException | ClassCastException e) {
            data = null;
            tasks.removeAllViews();
            counters.clear();
            stats.setText("待办不可读取");
            updateForm();
            say("本机任务数据损坏或不可读取，原数据未覆盖。");
        }
    }

    private void conflict() {
        refresh();
        if (data != null && editing > 0) {
            // Leave the visible draft intact. Never replay it automatically.
            say("清单已变化，未保存。退出编辑后，可按新的内容重新编辑。");
        } else if (data != null) say("清单已变化，请按刷新后的内容重试。");
    }

    private void change(Item item, long rev, boolean remove) {
        try {
            data = remove ? store.delete(rev, item.id()) : store.set(rev, item.id(), !item.done());
            if (editing > 0) say("上方草稿还在。清单已更新，请重新打开编辑后再保存。");
            else say("");
            renderTasks();
            if (!remove && !item.done()) {
                boolean advanced = data.items().stream().noneMatch(i -> i.id() == item.id());
                a.toast(advanced ? "本期已完成，下一期已安排" : "已完成");
            }
        } catch (Changed e) { conflict(); }
        catch (IOException | IllegalStateException e) { say("任务状态未更新，请重试。"); }
    }

    private void renderTasks() {
        if (data == null) return;
        updateForm();
        for (int i = 0; i < filters.length; ++i) style(filters[i], i == filter);
        tasks.removeAllViews(); counters.clear();
        long open = data.items().stream().filter(i -> !i.done()).count();
        stats.setText(open + " 项待做  ·  已用 " + data.items().size() + " / " + CAPACITY);
        if (data.items().size() == CAPACITY && editing == 0) {
            tasks.addView(label("清单已满。仍可编辑、完成或删除现有任务。",13, MUTED,false));
        }
        List<Item> visible = data.items().stream().filter(i -> filter == 0 ||
                i.input().kind() == (filter == 1 ? Kind.MAIN : filter == 2 ? Kind.SIDE : Kind.NONE)).collect(java.util.stream.Collectors.toList());
        List<Item> done = new ArrayList<>();
        for (Item i : visible) {
            if (i.done()) done.add(i);
            else gap(tasks, task(i, data.revision()), 8);
        }
        if (visible.size() == done.size()) gap(tasks, label(
                data.items().isEmpty() ? "还没有任务。写下你想完成的一件事。" :
                filter == 0 ? "没有未完成任务。" : "此分类没有未完成任务。",14,MUTED,false), 8);
        if (!done.isEmpty()) {
            Button doneFold = button(showDone ? "收起已完成 ("+done.size()+")" : "展开已完成 ("+done.size()+")");
            gap(tasks, doneFold, 12);
            doneFold.setOnClickListener(v -> { showDone = !showDone; renderTasks(); });
            if (showDone) for (Item i : done) gap(tasks, task(i, data.revision()), 8);
        }
        updateCountdowns();
    }

    private View task(Item item, long rev) {
        LinearLayout view = card();
        Input input = item.input();
        LinearLayout heading = row();
        view.addView(heading);
        TextView name = label(input.title(), 17, item.done() ? MUTED : INK, true);
        heading.addView(name, new LinearLayout.LayoutParams(0,-2,1));
        if (input.kind() != Kind.NONE) {
            int color = input.kind() == Kind.MAIN ? BLUE : MAUVE;
            TextView badge = label(kindText(input.kind()), 12, color, true);
            badge.setPadding(dp(7),dp(4),dp(7),dp(4));
            badge.setBackground(box(input.kind() == Kind.MAIN ? 0xffedf2ff : 0xfff5effb,STROKE));
            heading.addView(badge);
        }
        if (input.due() != 0) {
            String prefix = input.repeat() == Repeat.ONCE ? "截止 " : repeatText(input.repeat()) + " · 本期截止 ";
            gap(view, label(prefix + format(input.due()), 13, MUTED, false), 6);
            if (!item.done()) {
                TextView remaining = label("", 13, BLUE, true);
                gap(view, remaining, 3);
                counters.add(new Countdown(remaining,input.due()));
            }
        }
        if (item.lastCompletedDue() > 0) gap(view,
                label("最近完成一期 · 原截止 " + format(item.lastCompletedDue()), 12, GREEN, false), 4);
        LinearLayout actions = row();
        gap(view, actions, 9);
        Button complete = addButton(actions, item.done() ? "恢复待做" : "完成", 1.2f);
        style(complete, !item.done());
        complete.setContentDescription((item.done() ? "恢复待做：" : "完成：") + input.title());
        complete.setOnClickListener(v -> change(item, rev, false));
        Button edit = addButton(actions, "编辑", 1);
        edit.setContentDescription("编辑：" + input.title());
        edit.setOnClickListener(v -> edit(item));
        Button delete = addButton(actions, "删除", 1);
        delete.setContentDescription("删除：" + input.title());
        delete.setOnClickListener(v -> new AlertDialog.Builder(a).setTitle("删除「"+input.title()+"」？")
                .setMessage(input.repeat() == Repeat.ONCE ? "仅删除此手机上的任务。" : "删除当前任务，同时停止安排下一期。")
                .setNegativeButton("取消", null).setPositiveButton("删除", (d,w) -> change(item, rev, true)).show());
        return view;
    }

    private void updateCountdowns() {
        long now = Instant.now().getEpochSecond();
        for (Countdown counter : counters) {
            long delta = counter.due() - now;
            String msg;
            if (delta == 0) msg = "到期";
            else {
                long left = Math.abs(delta);
                long minutes = (left + 59) / 60;
                String duration = minutes >= 1440 ? minutes/1440 + " 天 " + ((minutes%1440)/60) + " 小时" :
                    minutes >= 60 ? minutes/60 + " 小时 " + minutes%60 + " 分钟" :
                    left < 60 ? "不到 1 分钟" : minutes + " 分钟";
                msg = (delta < 0 ? "已逾期 " : "剩余 ") + duration;
            }
            counter.label().setTextColor(delta <= 0 ? RED : BLUE);
            counter.label().setText(msg);
        }
    }

    private int dp(int size) { return a.dp(size); }
    private void say(String text) { notice.setText(text); notice.setVisibility(text.isEmpty()?View.GONE:View.VISIBLE); }
    private void hideKeyboard() {
        InputMethodManager service = a.getSystemService(InputMethodManager.class);
        if (service != null) service.hideSoftInputFromWindow(title.getWindowToken(),0);
        title.clearFocus();
    }
    private String format(long stamp) {
        ZonedDateTime local = Instant.ofEpochSecond(stamp).atZone(ZoneId.systemDefault());
        return local.getYear() == LocalDate.now().getYear() ? DATE.format(local) :
                local.format(DateTimeFormatter.ofPattern("yyyy年M月d日 HH:mm"));
    }
    private static String kindText(Kind k) { return switch(k) {
        case NONE -> "未分类"; case MAIN -> "主线"; case SIDE -> "支线";
    }; }
    private static String repeatText(Repeat r) { return switch(r) {
        case ONCE -> "一次"; case DAILY -> "每天"; case WEEKDAYS -> "工作日"; case WEEKLY -> "每周";
    }; }
    private TextView label(String value, int size, int color, boolean bold) {
        TextView text = new TextView(a);
        text.setText(value); text.setTextSize(size); text.setTextColor(color);
        if (bold) text.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        return text;
    }
    private LinearLayout column() {
        LinearLayout l = new LinearLayout(a);
        l.setOrientation(LinearLayout.VERTICAL);
        return l;
    }
    private LinearLayout row() {
        LinearLayout l = new LinearLayout(a);
        l.setGravity(Gravity.CENTER_VERTICAL);
        return l;
    }
    private LinearLayout card() {
        LinearLayout l = column();
        l.setPadding(dp(13),dp(12),dp(13),dp(12));
        l.setBackground(box(WHITE, STROKE));
        return l;
    }
    private GradientDrawable box(int color, int stroke) {
        GradientDrawable d = new GradientDrawable();
        d.setColor(color); d.setStroke(dp(1),stroke); d.setCornerRadius(dp(7));
        return d;
    }
    private void gap(LinearLayout layout, View view, int pixels) {
        LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(-1,-2);
        params.topMargin = dp(pixels);
        layout.addView(view,params);
    }
    private Button button(String text) {
        Button b = new Button(a);
        b.setText(text); b.setTextSize(13); b.setAllCaps(false);
        b.setMinWidth(0); b.setMinimumWidth(0);
        b.setMinHeight(dp(48)); b.setMinimumHeight(dp(48));
        b.setPadding(dp(2),dp(3),dp(2),dp(3));
        b.setMaxLines(2); b.setEllipsize(TextUtils.TruncateAt.END);
        style(b, false);
        return b;
    }
    private Button addButton(LinearLayout row, String text, float weight) {
        Button b = button(text);
        LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(0,-2,weight);
        if (row.getChildCount() > 0) params.leftMargin = dp(6);
        row.addView(b,params);
        return b;
    }
    private void style(Button b, boolean selected) {
        b.setTextColor(selected ? WHITE : INK);
        b.setBackground(new RippleDrawable(ColorStateList.valueOf(0x30205bab),
                box(selected ? BLUE : 0xfff1f5fb, selected ? BLUE : STROKE),null));
    }
}

