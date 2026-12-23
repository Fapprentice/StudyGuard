package cn.folotoy.passport.studio;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.ActivityNotFoundException;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.Canvas;
import android.graphics.Paint;
import android.graphics.Path;
import android.net.Uri;
import android.view.View;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.Switch;
import android.widget.TextView;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.text.DateFormat;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Date;
import java.util.List;

/** On-demand phone-side insights. No background polling, uploads, or firmware writes. */
final class PhoneInsights {
    static final int PICK_FIRMWARE = 7300;
    private static final String PREFS = "passport-insights-v1";
    private static final Object STORE = new Object();
    private static final int MAX_READINGS = 48, MAX_DEVICES = 4;
    private static final long RETENTION_MS = 7L * 24 * 3600_000;
    private static final int[] THRESHOLDS = {10, 15, 20, 25, 30, 40, 50};
    private final MainActivity a;
    private final long generation;
    private final AlertGate alertGate = new AlertGate();
    private TextView source, current, log, low, fileInfo;
    private Button refresh, choose, threshold;
    private BatteryTrend trend;
    private boolean fetching, inspecting;

    PhoneInsights(MainActivity a) {
        this.a = a;
        generation = a.generation;
    }

    View build() {
        ScrollView sc = new ScrollView(a);
        LinearLayout col = new LinearLayout(a);
        col.setOrientation(LinearLayout.VERTICAL);
        col.setPadding(a.dp(16), a.dp(8), a.dp(16), a.dp(18));
        sc.addView(col);
        LinearLayout health = a.card(col, "工牌电量与信号",
                "只有已配对工牌才会记录。工牌状态响应不带独立签名，读数仅供参考，不用于估算续航。");
        source = a.label("", 13, false);
        health.addView(source);
        current = a.label("", 20, true);
        health.addView(current);
        trend = new BatteryTrend(a);
        health.addView(trend, new LinearLayout.LayoutParams(-1, a.dp(64)));
        log = a.label("", 13, false);
        health.addView(log);
        refresh = a.button("主动刷新工牌读数", this::refresh);
        health.addView(refresh);
        health.addView(a.button("清除本机遥测记录", () -> a.confirm("清除这个手机上的电量和信号历史？不影响工牌或电脑。", () -> {
            forget(a);
            alertGate.reset();
            render();
            source.setText("本机记录已清除。");
        })));

        LinearLayout battery = a.card(col, "低电提示",
                "只在你于本页刷新并读到低电时提示；不在后台轮询或推送，也不修改工牌设置。");
        Switch enabled = new Switch(a);
        enabled.setText("启用本页低电提示");
        enabled.setChecked(prefs(a).getBoolean("alert", false));
        battery.addView(enabled);
        enabled.setOnCheckedChangeListener((v, on) -> {
            prefs(a).edit().putBoolean("alert", on).apply();
            alertGate.reset();
            render();
        });
        threshold = a.button("", this::chooseThreshold);
        battery.addView(threshold);
        low = a.label("", 14, true);
        battery.addView(low);

        LinearLayout diag = a.card(col, "固件文件 · 只读诊断",
                "主动选择一份 ESP32-C3 应用镜像或 Passport OS 合并镜像。仅检查结构与校验值，不证明来源可信，不上传、不刷机。");
        choose = a.button("选择本机固件文件", this::pickFirmware);
        diag.addView(choose);
        fileInfo = a.label("尚未选择文件。支持最高 8 MiB 的明文 .bin 镜像。", 14, false);
        fileInfo.setTextIsSelectable(true);
        diag.addView(fileInfo);
        render();
        if (!history(a).isEmpty()) source.setText("历史快照 · 刷新才能确认当前读数");
        return sc;
    }

    private boolean live() { return a.generation == generation && !a.isFinishing(); }
    private static SharedPreferences prefs(Context ctx) {
        return ctx.getApplicationContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }
    private int limit() {
        int n = prefs(a).getInt("threshold", 20);
        for (int allowed : THRESHOLDS) if (allowed == n) return n;
        return 20;
    }

    private void chooseThreshold() {
        String[] choices = new String[THRESHOLDS.length];
        for (int i = 0; i < choices.length; i++) choices[i] = THRESHOLDS[i] + "%";
        new AlertDialog.Builder(a).setTitle("本页低电阈值").setItems(choices, (d, i) -> {
            prefs(a).edit().putInt("threshold", THRESHOLDS[i]).apply();
            alertGate.reset();
            render();
        }).setNegativeButton("取消", null).show();
    }

    private void render() {
        List<Reading> rows = history(a);
        threshold.setText("提示阈值：" + limit() + "%");
        trend.setRows(rows);
        if (rows.isEmpty()) {
            source.setText("没有本机记录。请先在「工牌直连」配对，然后手动刷新。");
            current.setText("暂无读数");
            log.setText("");
        } else {
            Reading r = rows.get(rows.size() - 1);
            source.setText("本机记录时间：" + time(r.time));
            current.setText(r.percent < 0 ? "电量未知" : r.percent + "% 电量");
            log.setText(secondary(r) + "\n最近 " + rows.size() + " 条（最多 " + MAX_READINGS + " 条，仅显示近 7 天）\n" + recent(rows));
        }
        low.setText(!prefs(a).getBoolean("alert", false) ? "本页低电提示已关闭。"
                : "刷新读到低于或等于 " + limit() + "% 时提示。历史读数不会触发。");
        low.setTextColor(MainActivity.INK);
    }

    private static String time(long epoch) {
        return DateFormat.getDateTimeInstance(DateFormat.SHORT, DateFormat.SHORT).format(new Date(epoch));
    }

    private static String secondary(Reading r) {
        return (r.mv < 0 ? "电压未知" : r.mv + " mV") + " · " + (r.rssi == 0 ? "信号未知" : r.rssi + " dBm");
    }

    private static String recent(List<Reading> rows) {
        StringBuilder detail = new StringBuilder();
        for (int i = rows.size() - 1; i >= Math.max(0, rows.size() - 4); i--) {
            Reading r = rows.get(i);
            if (detail.length() != 0) detail.append('\n');
            detail.append(time(r.time)).append(" · ").append(r.percent < 0 ? "电量未知" : r.percent + "%")
                    .append(" · ").append(secondary(r));
        }
        return detail.toString();
    }

    private void refresh() {
        if (fetching || !live()) return;
        fetching = true;
        refresh.setEnabled(false);
        source.setText("正在读取配对工牌…");
        a.workers.execute(() -> {
            JSONObject response = null;
            try { response = a.lan.call("status", new JSONObject().put("readOnlyStatus", true)); }
            catch (Exception ignored) { /* No credential, LAN address or provider text in UI. */ }
            JSONObject answer = response;
            a.runOnUiThread(() -> {
                if (!live()) return;
                fetching = false;
                refresh.setEnabled(true);
                Reading fresh = record(a, answer);
                if (fresh == null) {
                    source.setText("未确认新的电量读数。请检查工牌配对和同一 Wi-Fi；旧读数不是当前状态。");
                    return;
                }
                render();
                boolean enabled = prefs(a).getBoolean("alert", false);
                if (enabled && fresh.percent >= 0 && fresh.percent <= limit()) {
                    low.setText("低电 · 本次工牌上报 " + fresh.percent + "%，可安排充电。");
                    low.setTextColor(0xff83471a);
                }
                if (alertGate.observe(enabled, limit(), fresh.percent) && a.foreground)
                    a.toast("工牌电量 " + fresh.percent + "%，建议充电。");
            });
        });
    }

    private void pickFirmware() {
        Intent i = new Intent(Intent.ACTION_OPEN_DOCUMENT);
        i.addCategory(Intent.CATEGORY_OPENABLE);
        // Vendors register .bin inconsistently; byte-level validation never trusts MIME or basename.
        i.setType("*/*");
        i.putExtra(Intent.EXTRA_LOCAL_ONLY, true);
        i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        try { a.startActivityForResult(i, PICK_FIRMWARE); }
        catch (ActivityNotFoundException e) { a.toast("系统文件选择器不可用。"); }
    }

    void result(int request, int result, Intent data) {
        if (request != PICK_FIRMWARE || result != Activity.RESULT_OK || data == null || !live()
                || inspecting || fileInfo == null) return;
        Uri uri = data.getData();
        if (uri == null || !"content".equals(uri.getScheme())) { fileInfo.setText("未取得只读文件授权。"); return; }
        inspecting = true;
        choose.setEnabled(false);
        fileInfo.setText("正在核对文件结构和摘要…");
        a.workers.execute(() -> {
            String resultText;
            try (InputStream input = a.getContentResolver().openInputStream(uri)) {
                if (input == null) throw new IOException();
                FirmwareInspection.View inspected = FirmwareInspection.read(input);
                resultText = inspected.label + "\nESP32-C3 · " + inspected.bytes + " 字节\nSHA-256\n"
                        + inspected.sha256 + "\n仅确认本文件结构完整；不证明来源可信或适合这台工牌。";
            } catch (FirmwareInspection.Invalid error) {
                resultText = "未通过诊断：" + error.getMessage();
            } catch (Exception ex) {
                resultText = "无法读取文件。请重新选择可访问的本机 .bin 文件。";
            }
            String text = resultText;
            a.runOnUiThread(() -> {
                if (!live()) return;
                inspecting = false;
                choose.setEnabled(true);
                fileInfo.setText(text);
            });
        });
    }

    /** A paired-session observation (not a MAC-verified status payload). */
    static Reading record(Context ctx, JSONObject response) {
        if (response == null || !Boolean.TRUE.equals(response.opt("ok")) ||
                !Boolean.TRUE.equals(response.opt("paired")) ||
                !Boolean.TRUE.equals(response.opt("known")) || integer(response, "auth", 1, 1, 0) != 1) return null;
        Object rawDid = response.opt("did"), rawBinding = response.opt("binding");
        if (!(rawDid instanceof String) || !((String) rawDid).matches("[0-9a-f]{12}") ||
                !(rawBinding instanceof String) || !((String) rawBinding).matches("[0-9a-f]{64}")) return null;
        Reading r = new Reading(System.currentTimeMillis(),
                integer(response, "battery", 0, 100, -1),
                integer(response, "battery_mv", 2000, 5000, -1),
                integer(response, "rssi", -127, -1, 0));
        if (!r.hasReading()) return null;
        String key = FirmwareInspection.hex(FirmwareInspection.digest("SHA-256",
                ("passport-insights-history:" + rawBinding).getBytes(StandardCharsets.US_ASCII)));
        synchronized (STORE) {
            SharedPreferences p = prefs(ctx);
            List<Reading> rows = load(p, key, r.time);
            add(rows, r);
            List<String> owners = owners(p);
            owners.remove(key);
            owners.add(key);
            SharedPreferences.Editor edit = p.edit();
            while (owners.size() > MAX_DEVICES) edit.remove("readings_" + owners.remove(0));
            JSONArray packed = new JSONArray();
            for (Reading n : rows) packed.put(new JSONArray().put(n.time).put(n.percent).put(n.mv).put(n.rssi));
            edit.putString("owners", String.join(",", owners)).putString("active", key)
                    .putString("readings_" + key, packed.toString()).apply();
        }
        return r;
    }

    private static int integer(JSONObject o, String key, int lo, int hi, int invalid) {
        Object v = o.opt(key);
        if (!(v instanceof Integer || v instanceof Long)) return invalid;
        long raw = ((Number) v).longValue();
        return raw >= lo && raw <= hi ? (int) raw : invalid;
    }

    private static List<String> owners(SharedPreferences p) {
        List<String> list = new ArrayList<>();
        for (String key : p.getString("owners", "").split(","))
            if (key.matches("[0-9a-f]{64}") && !list.contains(key)) list.add(key);
        return list;
    }

    static void forget(Context ctx) {
        synchronized (STORE) {
            SharedPreferences p = prefs(ctx);
            SharedPreferences.Editor edit = p.edit();
            for (String key : owners(p)) edit.remove("readings_" + key);
            edit.remove("active").remove("owners").apply();
        }
    }

    private static List<Reading> history(Context ctx) {
        synchronized (STORE) {
            SharedPreferences p = prefs(ctx);
            return load(p, p.getString("active", ""), System.currentTimeMillis());
        }
    }

    private static List<Reading> load(SharedPreferences p, String key, long now) {
        List<Reading> rows = new ArrayList<>();
        if (!key.matches("[0-9a-f]{64}")) return rows;
        String encoded = p.getString("readings_" + key, "[]");
        if (encoded.length() > 8192) return rows;
        try {
            JSONArray data = new JSONArray(encoded);
            for (int i = Math.max(0, data.length() - MAX_READINGS); i < data.length(); i++) {
                JSONArray e = data.getJSONArray(i);
                Reading r = new Reading(e.getLong(0), e.getInt(1), e.getInt(2), e.getInt(3));
                if (r.valid() && r.time >= now - RETENTION_MS && r.time <= now) add(rows, r);
            }
        } catch (JSONException e) {
            rows.clear();
        }
        return rows;
    }

    static void add(List<Reading> rows, Reading r) {
        if (!r.valid() || (!rows.isEmpty() && r.time < rows.get(rows.size() - 1).time)) return;
        if (!rows.isEmpty() && r.time / 60_000 == rows.get(rows.size() - 1).time / 60_000)
            rows.set(rows.size() - 1, r);
        else rows.add(r);
        while (rows.size() > MAX_READINGS) rows.remove(0);
    }

    static final class Reading {
        final long time;
        final int percent, mv, rssi;
        Reading(long time, int percent, int mv, int rssi) {
            this.time = time; this.percent = percent; this.mv = mv; this.rssi = rssi;
        }
        boolean hasReading() { return percent >= 0 || mv > 0 || rssi < 0; }
        boolean valid() {
            return time > 0 && percent >= -1 && percent <= 100 && (mv == -1 || (mv >= 2000 && mv <= 5000))
                    && rssi >= -127 && rssi <= 0 && hasReading();
        }
    }

    static final class AlertGate {
        private boolean shown;
        void reset() { shown = false; }
        boolean observe(boolean enabled, int threshold, int percent) {
            if (!enabled || percent < 0 || percent > 100) return false;
            if (percent >= threshold + 3) shown = false;
            if (percent > threshold || shown) return false;
            shown = true;
            return true;
        }
    }

    private static final class BatteryTrend extends View {
        private final Paint ink = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Path path = new Path();
        private final int dp;
        private final List<Reading> points = new ArrayList<>();
        BatteryTrend(MainActivity a) { super(a); dp = a.dp(8); }
        void setRows(List<Reading> rows) {
            points.clear();
            for (Reading r : rows) if (r.percent >= 0) points.add(r);
            setContentDescription(points.size() < 2 ? "至少两条电量记录才能显示趋势图" : "电量历史趋势图");
            invalidate();
        }
        @Override protected void onDraw(Canvas canvas) {
            super.onDraw(canvas);
            int w = getWidth(), h = getHeight();
            if (w <= 2*dp || h <= 2*dp) return;
            ink.setColor(0xffd1dfd8);
            ink.setStrokeWidth(1);
            for (int i = 0; i < 3; i++) {
                float y = dp + (h - 2f * dp) * i / 2f;
                canvas.drawLine(dp, y, w - dp, y, ink);
            }
            if (points.size() < 2) return;
            path.reset();
            long first = points.get(0).time, span = Math.max(1, points.get(points.size()-1).time-first);
            for (int i = 0; i < points.size(); i++) {
                Reading r = points.get(i);
                float x = dp + (w - 2f * dp) * (r.time-first) / span;
                float y = h - dp - (h - 2f * dp) * r.percent / 100f;
                if (i == 0) path.moveTo(x,y); else path.lineTo(x,y);
            }
            ink.setColor(MainActivity.GREEN); ink.setStyle(Paint.Style.STROKE);
            ink.setStrokeWidth(Math.max(2, dp/3f)); canvas.drawPath(path, ink);
            ink.setStyle(Paint.Style.FILL);
        }
    }
}

/** Local static image inspection; callers never receive bytes or an authorization to flash. */
final class FirmwareInspection {
    static final int MAX = 8 * 1024 * 1024, APP = 0x10000, APP_MAX = 0x400000;
    static final int TABLE = 0x8000, TABLE_BYTES = 0xc00;
    static final class Invalid extends IOException {
        Invalid(String explanation) { super(explanation); }
    }
    static final class View {
        final String label, sha256;
        final int bytes;
        View(String label, int bytes, String digest) { this.label = label; this.bytes = bytes; this.sha256 = digest; }
    }
    private FirmwareInspection() {}

    static View read(InputStream source) throws IOException {
        byte[] buffer = new byte[MAX];
        try {
            int size = 0;
            while (size < buffer.length) {
                if (Thread.currentThread().isInterrupted()) throw new IOException("interrupted");
                int n = source.read(buffer, size, buffer.length - size);
                if (n < 0) break;
                if (n == 0) {
                    int b = source.read();
                    if (b < 0) break;
                    buffer[size++] = (byte)b;
                } else size += n;
            }
            if (size == MAX && source.read() >= 0) throw new Invalid("文件超过 8 MiB 上限。");
            return inspect(buffer, size);
        } finally {
            Arrays.fill(buffer, (byte)0);
        }
    }

    static View inspect(byte[] data, int size) throws Invalid {
        if (size < 64 || size > MAX || size > data.length || b(data,0) != 0xe9)
            throw new Invalid("不是受支持的 ESP 明文镜像。");
        final String type;
        if (u32(data,0x20) == 0xabcd5432L) {
            if (size > APP_MAX || image(data,0,size)!=size) throw new Invalid("应用镜像越界或包含尾随数据。");
            type = "应用镜像 · 结构与校验通过";
        } else {
            if (size < APP + 64 || b(data,APP)!=0xe9 || u32(data,APP+0x20)!=0xabcd5432L)
                throw new Invalid("没有可识别的工牌应用段。");
            partitions(data);
            // Reject full board backups, populated NVS/cardid/storage, and unrelated trailing payload.
            requirePadding(data,image(data,0,TABLE),TABLE);
            requirePadding(data,TABLE+TABLE_BYTES,APP);
            int end = image(data,APP,Math.min(size,APP+APP_MAX));
            requirePadding(data,end,size);
            type = "Passport OS 合并镜像 · 结构与校验通过";
        }
        MessageDigest sha = md("SHA-256");
        sha.update(data,0,size);
        return new View(type,size,hex(sha.digest()));
    }

    private static int image(byte[] data, int start, int end) throws Invalid {
        if (end-start < 32 || b(data,start)!=0xe9 || u16(data,start+12)!=5)
            throw new Invalid("镜像目标芯片不是 ESP32-C3，或头部损坏。");
        int segments=b(data,start+1), appended=b(data,start+23), cursor=start+24, check=0xef;
        if (segments<1 || segments>16 || appended>1) throw new Invalid("无效镜像头部。");
        for (int i=0;i<segments;i++) {
            if (cursor>end-8) throw new Invalid("镜像段头不完整。");
            long length = u32(data,cursor+4); cursor+=8;
            if (length > end-cursor || length%4!=0) throw new Invalid("镜像段大小无效。");
            int next=cursor+(int)length;
            for (;cursor<next;cursor++) check^=b(data,cursor);
        }
        int aligned=start+(((cursor-start)+16)&~15);
        if (aligned>end || b(data,aligned-1)!=check) throw new Invalid("ESP 镜像校验字节不匹配。");
        if (appended==0) return aligned;
        if (end-aligned<32) throw new Invalid("镜像摘要缺失。");
        MessageDigest hash=md("SHA-256");hash.update(data,start,aligned-start);
        if (!MessageDigest.isEqual(hash.digest(),Arrays.copyOfRange(data,aligned,aligned+32)))
            throw new Invalid("镜像内部 SHA-256 不匹配。");
        return aligned+32;
    }

    private static void partitions(byte[] data) throws Invalid {
        String[] labels={"nvs","phy_init","factory","cardid","storage","recovery"};
        int[] kind={1,1,0,1,1,0}, sub={2,1,0,2,0x82,0x20};
        int[] base={0x9000,0xf000,APP,0x410000,0x420000,0x700000};
        int[] size={0x6000,0x1000,APP_MAX,0x4000,0x200000,0x100000};
        int used=0;
        for (int at=TABLE; at<TABLE+TABLE_BYTES; at+=32) {
            int magic=u16(data,at);
            if (magic==0xebeb) {
                if ((used&31)!=31) throw new Invalid("工牌标准分区不完整。");
                requirePadding(data,at+2,at+16);
                MessageDigest md5=md("MD5");md5.update(data,TABLE,at-TABLE);
                if (!MessageDigest.isEqual(md5.digest(),Arrays.copyOfRange(data,at+16,at+32)))
                    throw new Invalid("分区表 MD5 不匹配。");
                requirePadding(data,at+32,TABLE+TABLE_BYTES);
                return;
            }
            if (magic!=0x50aa) throw new Invalid("没有可验证的工牌分区表。");
            int len=0;while(len<16 && b(data,at+12+len)!=0) len++;
            int i=Arrays.asList(labels).indexOf(new String(data,at+12,len,StandardCharsets.US_ASCII));
            if (i<0 || (used&(1<<i))!=0 || b(data,at+2)!=kind[i] || b(data,at+3)!=sub[i]
                    || u32(data,at+4)!=base[i] || u32(data,at+8)!=size[i] || u32(data,at+28)!=0)
                throw new Invalid("分区布局与本工牌标准不一致。");
            used|=1<<i;
        }
        throw new Invalid("分区摘要缺失。");
    }

    private static void requirePadding(byte[] data,int begin,int end) throws Invalid {
        for (int i=begin;i<end;i++)
            if (b(data,i)!=0xff) throw new Invalid("镜像含额外区域数据或整机备份；本工具不展开内容。");
    }
    static MessageDigest md(String algorithm) {
        try { return MessageDigest.getInstance(algorithm); } catch (NoSuchAlgorithmException e) { throw new AssertionError(e); }
    }
    static byte[] digest(String algorithm, byte[] input) { return md(algorithm).digest(input); }
    static String hex(byte[] bytes) {
        StringBuilder out = new StringBuilder(bytes.length*2);
        final String digits="0123456789abcdef";
        for (byte value:bytes) { int u=value&255;out.append(digits.charAt(u>>>4)).append(digits.charAt(u&15)); }
        return out.toString();
    }
    private static int b(byte[] data,int i) { return data[i]&255; }
    private static int u16(byte[] data,int i) { return b(data,i)|(b(data,i+1)<<8); }
    private static long u32(byte[] data,int i) { return (long)u16(data,i)|((long)u16(data,i+2)<<16); }
}
