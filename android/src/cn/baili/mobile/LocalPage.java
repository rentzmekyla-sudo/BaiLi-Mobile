package cn.baili.mobile;

import android.content.res.AssetManager;
import android.net.Uri;
import android.webkit.MimeTypeMap;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.util.HashMap;
import java.util.Map;

/** Keep browser storage on one private origin; the Java bridge must never be exposed to remote pages. */
final class LocalPage extends WebViewClient {
    private static final String DOMAIN = "appassets.androidplatform.net";
    static final String START = "https://" + DOMAIN + "/index.html";
    private static final String CSP = "default-src 'none'; base-uri 'none'; form-action 'none'; "
            + "frame-ancestors 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
            + "font-src 'self'; img-src 'self' data: blob:; connect-src 'none'";
    private final AssetManager files;
    private final Generated images;

    LocalPage(AssetManager files, Generated images) { this.files = files; this.images = images; }

    @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
        return true;
    }

    private static WebResourceResponse blocked() {
        return new WebResourceResponse("text/plain", "UTF-8", 404, "Not Found", null,
                new ByteArrayInputStream(new byte[0]));
    }

    @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
        Uri uri = request.getUrl();
        String path = uri.getEncodedPath();
        if (!"GET".equals(request.getMethod()) || !"https".equals(uri.getScheme())
                || !DOMAIN.equals(uri.getEncodedAuthority()) || path == null
                || !path.matches("/[a-zA-Z0-9_./-]+") || path.contains("..")) return blocked();
        String mime;
        if ("/index.html".equals(path) && request.isForMainFrame()) mime = "text/html";
        else if (request.isForMainFrame()) return blocked();
        else if (path.endsWith(".js")) mime = "application/javascript";
        else if (path.endsWith(".css")) mime = "text/css";
        else if (path.endsWith(".woff2")) mime = "font/woff2";
        else {
            mime = MimeTypeMap.getSingleton().getMimeTypeFromExtension(path.substring(path.lastIndexOf('.') + 1));
            if (mime == null || !mime.startsWith("image/")) return blocked();
        }
        Map<String,String> headers = new HashMap<>();
        headers.put("Content-Security-Policy", CSP);
        headers.put("X-Content-Type-Options","nosniff");
        headers.put("Referrer-Policy","no-referrer");
        headers.put("Cache-Control","no-store");
        String encoding = mime.startsWith("text/") || mime.contains("javascript") ? "UTF-8" : null;
        try {
            return new WebResourceResponse(mime, encoding, 200, "OK", headers,
                    path.startsWith("/generated/") ? images.open(path.substring("/generated/".length()))
                            : files.open(path.substring(1)));
        } catch (IOException e) { return blocked(); }
    }
}
