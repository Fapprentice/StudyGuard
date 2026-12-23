package cn.folotoy.passport.studio;

import android.graphics.Color;
import android.net.Uri;
import android.view.View;
import android.webkit.CookieManager;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.TextView;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Map;
import java.util.Set;

/** App-only 3D pet. Its WebView has no native bridge or transport to a badge/PC. */
final class PhonePet {
    static final String HOST = "pet.passport.invalid";
    static final String URL = "https://" + HOST + "/pet.html";
    private static final Set<String> ASSETS = new HashSet<>(Arrays.asList(
        "/pet.html", "/phone-pet.js", "/phone-pet.css",
        "/assets/vendor/three.module.min.js", "/assets/pet/portraits.webp",
        "/assets/pet/pet_app.js", "/assets/pet/pet_audio.js",
        "/assets/pet/pet_characters.js", "/assets/pet/pet_plush.js", "/assets/pet/pet_props.js",
        "/assets/pet/char_cat.js", "/assets/pet/char_shiba.js", "/assets/pet/char_rabbit.js",
        "/assets/pet/char_penguin.js", "/assets/pet/char_xiaozhi.js"
    ));
    private final MainActivity owner;
    private final FrameLayout area;
    private WebView web;
    private boolean closed;

    PhonePet(MainActivity owner) {
        this.owner = owner;
        area = new FrameLayout(owner);
        area.setBackgroundColor(0xffe4f0e9);
    }

    View build() {
        resume();
        return area;
    }

    void resume() {
        if (closed || web != null) return;
        area.removeAllViews();
        final WebView created = new WebView(owner);
        web = created;
        created.setBackgroundColor(Color.TRANSPARENT);
        WebSettings w = created.getSettings();
        w.setJavaScriptEnabled(true);
        w.setDomStorageEnabled(true); // app-private, pet-specific Web origin
        w.setAllowFileAccess(false);
        w.setAllowContentAccess(false);
        w.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        w.setJavaScriptCanOpenWindowsAutomatically(false);
        w.setSupportMultipleWindows(false);
        w.setMediaPlaybackRequiresUserGesture(true);
        w.setCacheMode(WebSettings.LOAD_NO_CACHE);
        CookieManager.getInstance().setAcceptThirdPartyCookies(created, false);
        created.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return true;
            }
            @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                String file = assetFor(request.getMethod(), uri.getScheme(), uri.getEncodedAuthority(),
                    uri.getEncodedPath(), uri.getEncodedQuery(), uri.getEncodedFragment(),
                    request.isForMainFrame());
                if (file == null) return response(403, "text/plain", empty());
                try {
                    InputStream asset = owner.getAssets().open("passport-center/"+file);
                    if (file.equals("pet.html")) {
                        try (asset) {
                            ByteArrayOutputStream buffer = new ByteArrayOutputStream();
                            byte[] chunk = new byte[4096];
                            for (int n; (n = asset.read(chunk)) >= 0; ) buffer.write(chunk, 0, n);
                            String html = new String(buffer.toByteArray(), StandardCharsets.UTF_8);
                            final String entry = "<script type=\"module\" src=\"/assets/pet/pet_app.js\"></script>";
                            if (!html.contains(entry) || !html.contains("</head>"))
                                return response(503, "text/plain", text("内置宠物界面不兼容。"));
                            html = html.replace("</head>", "<link rel=\"stylesheet\" href=\"/phone-pet.css\"></head>")
                                .replace(entry, "<script src=\"/phone-pet.js\"></script>" + entry);
                            return response(200, "text/html", text(html));
                        }
                    }
                    return response(200, mime(file), asset);
                } catch (IOException unavailable) {
                    return response(503, "text/plain", text("内置宠物资源不可用。"));
                }
            }
            @Override public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
                final boolean wasCurrent = web == view;
                if (wasCurrent) web = null;
                area.removeView(view);
                view.destroy();
                if (!closed && wasCurrent) {
                    TextView fallback = new TextView(owner);
                    fallback.setText("宠物画面已停止。返回首页后可重新打开。");
                    fallback.setTextColor(MainActivity.INK);
                    fallback.setTextSize(16);
                    fallback.setPadding(owner.dp(18), owner.dp(20), owner.dp(18), 0);
                    area.addView(fallback);
                }
                return true;
            }
        });
        area.addView(created, new FrameLayout.LayoutParams(-1, -1));
        created.loadUrl(URL);
    }

    void pause() {
        WebView old = web;
        if (old == null) return;
        web = null;
        // Release animation, GPU, Web Audio, and JS with the page, not a process-wide timer toggle.
        old.onPause();
        old.stopLoading();
        area.removeView(old);
        old.destroy();
    }

    void destroy() {
        closed = true;
        pause();
        area.removeAllViews();
    }

    static String assetFor(String method, String scheme, String authority, String path,
                           String query, String fragment, boolean mainFrame) {
        if (!"GET".equals(method) || !"https".equals(scheme) || !HOST.equals(authority)
                || path == null || !ASSETS.contains(path) || query != null || fragment != null
                || mainFrame != path.equals("/pet.html")) return null;
        return path.substring(1);
    }

    private static String mime(String file) {
        if (file.endsWith(".css")) return "text/css";
        if (file.endsWith(".webp")) return "image/webp";
        return "application/javascript";
    }

    private static InputStream empty() { return new ByteArrayInputStream(new byte[0]); }
    private static InputStream text(String s) {
        return new ByteArrayInputStream(s.getBytes(StandardCharsets.UTF_8));
    }

    private static WebResourceResponse response(int status, String mime, InputStream body) {
        Map<String,String> headers = new HashMap<>();
        headers.put("Cache-Control", "no-store");
        headers.put("X-Content-Type-Options", "nosniff");
        headers.put("Content-Security-Policy", "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'");
        return new WebResourceResponse(mime, mime.equals("image/webp") ? null : "UTF-8",
            status, status == 200 ? "OK" : "Unavailable", headers, body);
    }
}
