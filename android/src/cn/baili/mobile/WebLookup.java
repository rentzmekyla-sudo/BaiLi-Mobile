package cn.baili.mobile;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.StringReader;
import java.net.CookieHandler;
import java.net.SocketTimeoutException;
import java.net.URI;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.HashSet;
import java.util.Set;
import java.util.Timer;
import java.util.TimerTask;
import java.util.concurrent.TimeUnit;
import javax.net.ssl.HttpsURLConnection;
import org.json.JSONArray;
import org.json.JSONObject;
import org.xmlpull.v1.XmlPullParser;
import org.xmlpull.v1.XmlPullParserFactory;

/** Isolated public RSS lookup; no chat API settings, page fetches or redirects. */
final class WebLookup {
    private static final String ENDPOINT = "https://cn.bing.com/search?format=rss&q=";
    private static final int MAX_BYTES = 512 * 1024;
    private static final String INVALID = "搜索服务未返回可用的结果，请稍后再试。";

    static JSONObject search(Connection conn, String raw) throws Exception {
        String query = raw.trim();
        if (query.isEmpty() || query.length() > 500)
            throw new ClientProblem("搜索词请填写 1 到 500 个字符。");
        if (conn.cancelled) throw new ClientProblem("已取消");
        if (CookieHandler.getDefault() != null)
            throw new ClientProblem("当前无法发起无 Cookie 的搜索。");
        URL url = new URL(ENDPOINT + URLEncoder.encode(query, "UTF-8"));
        HttpsURLConnection net = (HttpsURLConnection)url.openConnection();
        net.setConnectTimeout(6000);
        net.setReadTimeout(8000);
        net.setUseCaches(false);
        net.setInstanceFollowRedirects(false);
        net.setRequestProperty("Accept", "application/rss+xml, application/xml, text/xml");
        long start = System.nanoTime();
        Timer abort = new Timer("WebLookup-timeout", true);
        abort.schedule(new TimerTask() {
            @Override public void run() {
                if (conn.cancelled || System.nanoTime() - start >= TimeUnit.SECONDS.toNanos(15)) {
                    cancel();
                    net.disconnect();
                }
            }
        }, 200L, 200L);
        try {
            if (conn.cancelled) throw new ClientProblem("已取消");
            int status = net.getResponseCode();
            if (status != 200) throw new ClientProblem("搜索服务暂不可用（" + status + "），请稍后再试。");
            if (net.getContentLengthLong() > MAX_BYTES) throw new ClientProblem(INVALID);
            ByteArrayOutputStream data = new ByteArrayOutputStream();
            try (InputStream in = net.getInputStream()) {
                byte[] buf = new byte[8192];
                for (int n; (n = in.read(buf)) != -1; ) {
                    if (conn.cancelled) throw new ClientProblem("已取消");
                    if (System.nanoTime() - start >= TimeUnit.SECONDS.toNanos(15)) throw new SocketTimeoutException();
                    if (data.size() + n > MAX_BYTES) throw new ClientProblem(INVALID);
                    data.write(buf, 0, n);
                }
            }
            return parse(data.toString("UTF-8"));
        } catch (ClientProblem e) {
            throw e;
        } catch (Exception e) {
            if (conn.cancelled) throw new ClientProblem("已取消");
            if (e instanceof SocketTimeoutException || System.nanoTime() - start >= TimeUnit.SECONDS.toNanos(15))
                throw new ClientProblem("搜索超时，请稍后重试。");
            throw new ClientProblem(INVALID);
        } finally {
            abort.cancel();
            net.disconnect();
        }
    }

    static JSONObject parse(String xml) throws Exception {
        if (xml.length() > MAX_BYTES || xml.contains("<!DOCTYPE") || xml.contains("<!ENTITY"))
            throw new ClientProblem(INVALID);
        XmlPullParser parser = XmlPullParserFactory.newInstance().newPullParser();
        parser.setInput(new StringReader(xml));
        Set<URI> seen = new HashSet<>();
        JSONArray sources = new JSONArray();
        String title = "", link = "", snippet = "";
        boolean item = false, channel = false;
        for (int e = parser.next(); e != XmlPullParser.END_DOCUMENT; e = parser.next()) {
            int depth = parser.getDepth();
            if (depth > 20) throw new ClientProblem(INVALID);
            String tag = parser.getName();
            if (e == XmlPullParser.START_TAG) {
                if (depth == 1 && !"rss".equals(tag)) throw new ClientProblem(INVALID);
                if (depth == 2) channel = "channel".equals(tag);
                if (channel && depth == 3 && "item".equals(tag)) {
                    item = true;
                    title = link = snippet = "";
                } else if (item && depth == 4) {
                    if ("title".equals(tag)) title = clean(parser.nextText(), 200);
                    if ("link".equals(tag)) link = parser.nextText().trim();
                    if ("description".equals(tag)) snippet = clean(parser.nextText(), 600);
                }
            } else if (e == XmlPullParser.END_TAG && depth == 3 && item) {
                item = false;
                if (link.length() > 4096 || title.isEmpty()) continue;
                URI uri;
                try { uri = new URI(link).normalize(); }
                catch (java.net.URISyntaxException invalid) { continue; }
                if (!("https".equalsIgnoreCase(uri.getScheme()) || "http".equalsIgnoreCase(uri.getScheme()))
                        || uri.getHost() == null || uri.getUserInfo() != null || !seen.add(uri)) continue;
                sources.put(new JSONObject().put("title", title).put("url", link).put("snippet", snippet));
                if (sources.length() == 8) break;
            }
        }
        if (!channel) throw new ClientProblem(INVALID);
        return new JSONObject().put("sources", sources);
    }

    private static String clean(String value, int max) {
        String text = value.replaceAll("[\\p{Cntrl}\\p{Cf}\\s]+", " ").trim();
        if (text.length() <= max) return text;
        if (Character.isHighSurrogate(text.charAt(max - 1))) max--;
        return text.substring(0, max) + "…";
    }
}
