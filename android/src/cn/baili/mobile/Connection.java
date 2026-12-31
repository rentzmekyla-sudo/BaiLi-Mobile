package cn.baili.mobile;

import android.util.Base64;
import android.util.Base64InputStream;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.URI;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.cert.CertificateException;
import java.security.cert.X509Certificate;
import java.util.function.Consumer;
import javax.net.ssl.HttpsURLConnection;
import javax.net.ssl.SSLContext;
import javax.net.ssl.TrustManager;
import javax.net.ssl.X509TrustManager;
import org.json.JSONObject;

final class Connection {
    private final Vault vault;
    private volatile HttpsURLConnection active;
    volatile boolean cancelled;

    Connection(Vault vault) { this.vault = vault; }

    void cancel() {
        cancelled = true;
        HttpsURLConnection live = active;
        if (live != null) live.disconnect();
    }

    static void checkBase(String base, boolean computer) throws ClientProblem {
        try {
            URI uri = new URI(base);
            if ("https".equals(uri.getScheme()) && uri.getHost() != null && uri.getUserInfo() == null
                    && uri.getQuery() == null && uri.getFragment() == null && uri.getPort() <= 65535
                    && uri.getPort() != 0 && !uri.getRawPath().contains("%")
                    && (!computer || uri.getRawPath().isEmpty())) return;
        } catch (Exception ignored) {}
        throw new ClientProblem(computer ? "电脑地址不正确，请重新扫描。" : "请填写完整的 HTTPS 接口地址，去掉参数和账号信息。");
    }

    private static final class Pinned implements X509TrustManager {
        private final byte[] digest = new byte[32];
        Pinned(String pin) throws ClientProblem {
            if (!pin.matches("[a-f0-9]{64}")) throw new ClientProblem("配对码缺少有效的电脑证书指纹。");
            for (int i=0; i<32; i++) digest[i] = (byte)Integer.parseInt(pin.substring(i*2, i*2+2),16);
        }
        public X509Certificate[] getAcceptedIssuers() { return new X509Certificate[0]; }
        public void checkClientTrusted(X509Certificate[] chain, String authType) throws CertificateException {
            throw new CertificateException("Client certificate unsupported");
        }
        public void checkServerTrusted(X509Certificate[] chain, String authType) throws CertificateException {
            try {
                if (chain.length > 0 && MessageDigest.isEqual(digest,
                        MessageDigest.getInstance("SHA-256").digest(chain[0].getEncoded()))) {
                    chain[0].checkValidity();
                    return;
                }
            } catch (Exception error) { throw new CertificateException(error); }
            throw new CertificateException("Computer fingerprint mismatch");
        }
    }

    private HttpsURLConnection open(String base, String path, String pin, String method,
                                     String token, JSONObject payload) throws Exception {
        return open(base, path, pin, method, token, payload, null, null);
    }

    private HttpsURLConnection open(String base, String path, String pin, String method,
                                     String token, JSONObject payload, ChatUpload upload, ImageEdit edit) throws Exception {
        if (cancelled) throw new ClientProblem("已取消");
        boolean pc = pin != null;
        checkBase(base, pc);
        URL target = new URL(base + path);
        HttpsURLConnection net = (HttpsURLConnection)target.openConnection();
        active = net;
        net.setUseCaches(false);
        net.setInstanceFollowRedirects(false);
        net.setConnectTimeout(pc ? 8000 : 20000);
        boolean editing = edit != null;
        boolean drawing = editing || path.equals("/images/generations");
        boolean account = path.equals("/usage");
        net.setReadTimeout(pc ? 45000 : account ? 15000 : drawing ? 600000 : 240000);
        net.setRequestMethod(method);
        if (pc) {
            Pinned trust = new Pinned(pin);
            SSLContext tls = SSLContext.getInstance("TLS");
            tls.init(null, new TrustManager[]{trust}, null);
            net.setSSLSocketFactory(tls.getSocketFactory());
            // A paired computer may change IP. Bind this exact target to its QR certificate.
            net.setHostnameVerifier((host, session) -> {
                if (!target.getHost().equalsIgnoreCase(host)) return false;
                try {
                    trust.checkServerTrusted(new X509Certificate[]{
                            (X509Certificate)session.getPeerCertificates()[0]}, "");
                    return true;
                } catch (Exception rejected) { return false; }
            });
        }
        if (!token.isEmpty()) net.setRequestProperty("Authorization", "Bearer " + token);
        if (payload != null || upload != null || editing) {
            byte[] body = payload != null ? payload.toString().getBytes(StandardCharsets.UTF_8) : null;
            boolean stream = upload != null ? upload.stream : payload != null && payload.optBoolean("stream");
            net.setRequestProperty("Content-Type", edit != null ? edit.type : "application/json; charset=utf-8");
            net.setRequestProperty("Accept", stream ? "text/event-stream" : "application/json");
            net.setDoOutput(true);
            net.setFixedLengthStreamingMode(editing ? edit.length() : upload != null ? upload.length() : body.length);
            if (cancelled) throw new ClientProblem("已取消");
            try (OutputStream out = net.getOutputStream()) {
                if (editing) edit.writeTo(out, () -> cancelled);
                else if (upload != null) upload.writeTo(out, () -> cancelled);
                else out.write(body);
            }
        }
        int status = net.getResponseCode();
        if (status >= 200 && status < 300) return net;
        if (pc) {
            String reason = "";
            try (InputStream err = net.getErrorStream()) {
                if (err != null) reason = json(err, 16384).optString("error");
            } catch (Exception ignored) {}
            if (!reason.isEmpty() && reason.length() <= 250) throw new ClientProblem(reason);
            throw new ClientProblem(status == 401 ? "电脑拒绝了连接，请重新配对。" : "电脑请求失败（" + status + "）。");
        }
        if (account) throw OrangeUsage.failure(status);
        if (!drawing) {
            JSONObject details = null;
            if (status == 400 || status == 422) {
                try (InputStream err = net.getErrorStream()) {
                    if (err != null) details = json(err, 16384);
                } catch (Exception ignored) { /* Keep the HTTP status even with an unreadable error body. */ }
            }
            throw ChatFailure.http(status, details, net.getHeaderField("X-Request-Id"));
        }
        if (status == 401 || status == 403)
            throw new ClientProblem((Vault.PICPI.equals(base) ? "PicPi" : "生图服务") +
                    "拒绝了请求（" + status + "），请核对生图密钥和模型权限。");
        if (status == 429) throw new ClientProblem("请求太频繁或额度不足，请稍后重试。");
        if (editing && (status == 400 || status == 404 || status == 405 || status == 413 ||
                status == 415 || status == 422 || status == 501)) {
            if (edit.editsOriginal())
                throw new ClientProblem("原图修改请求未被接受（" + status + "）。请检查图片大小、模型和接口是否支持图片编辑。");
            throw new ClientProblem("带参考图的请求未被接受（" + status + "）。请检查模型、参数和图片编辑接口，或在「编辑重试」中选「不用」再生成。");
        }
        if (status == 404) throw new ClientProblem("找不到接口或模型，请核对地址和模型名称。");
        if (status == 502 || status == 503 || status == 504) {
            String request = net.getHeaderField("X-Request-Id");
            String suffix = request != null && request.matches("[a-zA-Z0-9._:-]{1,128}")
                    ? "\n请求 ID：" + request : "";
            throw new ClientProblem("模型服务暂时没有响应（" + status + "），请稍后重试。" + suffix);
        }
        if (status >= 300 && status < 400) throw new ClientProblem("接口要求跳转，请填写最终的 HTTPS 地址。");
        throw new ClientProblem("生图请求失败（" + status + "），请检查模型、尺寸、画质和服务状态。");
    }

    void transfer(InputStream in, OutputStream out, long maximum) throws Exception {
        byte[] buf = new byte[32768];
        long total = 0;
        for (int n; (n = in.read(buf)) != -1; ) {
            total += n;
            if (cancelled) throw new ClientProblem("已取消");
            if (total > maximum) throw new ClientProblem("返回内容超过大小限制。");
            out.write(buf, 0, n);
        }
    }

    private JSONObject json(InputStream in, int maximum) throws Exception {
        try (InputStream src = in) {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            transfer(src, out, maximum);
            return out.size() == 0 ? new JSONObject() : new JSONObject(out.toString("UTF-8"));
        }
    }

    JSONObject chat(JSONObject params, ChatUpload upload, Consumer<String> delta) throws Exception {
        String endpoint = upload != null ? upload.endpoint : params.getString("endpoint");
        if (!endpoint.equals("chat/completions") && !endpoint.equals("responses"))
            throw new ClientProblem("请检查接口类型。");
        JSONObject api;
        try { api = vault.get("api"); }
        catch (IOException local) { throw new ClientProblem("手机无法读取聊天设置，请重新保存聊天密钥。"); }
        String expectedBase = upload != null ? upload.expectedBase : params.optString("expectedBase", null);
        if (expectedBase != null && !expectedBase.equals(api.optString("base")))
            throw new ClientProblem("聊天服务地址已变更，请确认服务后重新发送。");
        if (api.optString("key").isEmpty()) throw new ClientProblem("先在设置中填入 API 密钥。");
        boolean reading = false;
        try {
            JSONObject body = upload == null ? params.getJSONObject("body") : null;
            JSONObject options = body != null ? body.optJSONObject("stream_options") : null;
            boolean trailer = endpoint.equals("chat/completions") && (upload != null ? upload.stream
                    : body.optBoolean("stream") && options != null && options.optBoolean("include_usage"));
            HttpsURLConnection net = open(api.getString("base"), "/" + endpoint, null, "POST",
                    api.getString("key"), body, upload, null);
            reading = true;
            return new ChatReply(delta, trailer ? net::disconnect : null).readAndClose(net.getInputStream());
        } catch (IOException error) {
            if (cancelled) throw new ClientProblem("已取消");
            throw ChatFailure.network(error, reading);
        } catch (org.json.JSONException malformed) {
            throw new ClientProblem("聊天接口返回内容不完整或格式无效，请检查接口类型。");
        }
    }

    JSONObject orangeUsage() throws Exception {
        JSONObject api = vault.get("api");
        if (!OrangeUsage.BASE.equals(api.optString("base")))
            throw new ClientProblem("仅支持查询橘子聊天接口的账单。");
        String key = api.optString("key", "");
        if (key.isEmpty()) throw new ClientProblem("请在聊天设置中保存橘子 API 密钥。");
        HttpsURLConnection net = open(OrangeUsage.BASE, "/usage", null, "GET", key, null);
        try {
            return OrangeUsage.summary(json(net.getInputStream(), 65536));
        } catch (org.json.JSONException malformed) {
            throw new ClientProblem("橘子账单返回格式无效，请稍后重试。");
        }
    }

    JSONObject generate(JSONObject params, Generated images) throws Exception {
        if (cancelled) throw new ClientProblem("已取消");
        boolean picpi = "picpi".equals(params.optString("provider"));
        JSONObject api = vault.get(picpi ? "picpiApi" : params.getBoolean("useChat") ? "api" : "imageApi");
        if (picpi && !Vault.PICPI.equals(api.optString("base")))
            throw new ClientProblem("请先在生图设置中保存 PicPi 密钥。");
        String key = api.optString("key");
        if (key.isEmpty()) throw new ClientProblem("请先在设置里配置所选接口的密钥。");
        String prompt = params.optString("prompt").trim();
        String model = params.optString("model").trim();
        if (prompt.isEmpty() || model.isEmpty()) throw new ClientProblem("请填写生图模型和画面描述。");
        JSONObject body = new JSONObject().put("prompt", prompt).put("model", model).put("n", 1);
        for (String field : new String[]{"size", "quality", "output_format", "background"}) {
            if (params.isNull(field)) continue;
            String value = params.optString(field).trim();
            if (!value.isEmpty()) body.put(field, value);
        }
        if ("jpeg".equalsIgnoreCase(body.optString("output_format"))
                && "transparent".equalsIgnoreCase(body.optString("background")))
            throw new ClientProblem("JPEG 不支持透明背景，请改用 PNG 或 WebP，或选择不透明背景。");
        boolean original = params.has("editFile");
        if (original || params.has("expectedBase")) {
            if (!original || !(params.opt("editFile") instanceof String))
                throw new ClientProblem("请选择要修改的成图。");
            if (!api.optString("base").equals(params.opt("expectedBase")))
                throw new ClientProblem("生图服务地址已变更，请确认服务后重新选择成图。");
        }
        boolean editing = original || params.has("referenceData");
        ImageEdit edit = editing ? new ImageEdit(body, params, images) : null;
        HttpsURLConnection net = open(api.getString("base"), editing ? "/images/edits" : "/images/generations",
                null, "POST", key, editing ? null : body, null, edit);
        JSONObject item;
        Usage usage = new Usage();
        try {
            JSONObject response = json(net.getInputStream(), 17 * 1024 * 1024);
            item = response.getJSONArray("data").getJSONObject(0);
            usage.accept(response);
        } catch (org.json.JSONException malformed) {
            if (original) throw new ClientProblem("服务没有返回修改后的图片，请确认当前接口和模型支持图片编辑。");
            throw new ClientProblem(editing ? "服务没有返回图片，请确认当前模型支持参考图。"
                    : "服务没有返回图片，请核对生图模型和接口是否支持文生图。");
        } finally { close(); }
        if (cancelled) throw new ClientProblem("已取消");
        String data = item.optString("b64_json");
        if (!item.isNull("b64_json") && !data.isEmpty()) {
            if (data.startsWith("data:image/")) data = data.substring(data.indexOf(',') + 1);
            try (InputStream decoded = new Base64InputStream(
                    new ByteArrayInputStream(data.getBytes(StandardCharsets.US_ASCII)), Base64.DEFAULT)) {
                return usage.attach(images.store(this, decoded));
            } catch (IOException invalid) {
                throw new ClientProblem("无法读取或保存图片，请检查手机空间与生图接口。");
            }
        }
        if (item.isNull("url") || item.optString("url").isEmpty())
            throw new ClientProblem("没有收到图片，请修改画面描述或检查模型。");
        HttpsURLConnection image = PublicImage.open(item.getString("url"));
        active = image;
        if (cancelled) throw new ClientProblem("已取消");
        if (image.getResponseCode() != 200)
            throw new ClientProblem("图片地址已失效或无法访问，请到服务商处查看生成记录。");
        if (image.getContentLengthLong() > Generated.MAX) throw new ClientProblem("单张原图不能超过 12 MB。");
        try (InputStream input = image.getInputStream()) { return usage.attach(images.store(this, input)); }
    }

    JSONObject pair(String raw) throws Exception {
        String url, pin, code;
        try {
            JSONObject qr = new JSONObject(raw.trim());
            url = qr.getString("url").replaceFirst("/+$", "");
            pin = qr.getString("pin");
            code = qr.getString("code");
            if (qr.getInt("v") != 1 || code.isEmpty() || code.length() > 1024)
                throw new IllegalArgumentException();
        } catch (Exception e) {
            throw new ClientProblem("请使用白璃电脑端显示的配对二维码。");
        }
        // Preserve the transport error for the phone's network-specific pairing hints.
        HttpsURLConnection net = open(url, "/pair", pin, "POST", "", new JSONObject().put("code", code));
        JSONObject result = json(net.getInputStream(), 65536);
        String token = result.optString("token");
        if (!token.matches("[!-~]{1,1024}")) throw new ClientProblem("电脑没有返回有效的配对凭据。");
        try {
            return vault.setPc(new JSONObject().put("url", url).put("pin", pin).put("token",token)
                    .put("name",result.getString("name")).put("workspace",result.getString("workspace")));
        } catch (IOException e) {
            throw new ClientProblem("电脑已接受配对，但手机无法保存配对信息。请在电脑端解除配对后重试。");
        }
    }

    private HttpsURLConnection computer(String path, String method, JSONObject payload) throws Exception {
        JSONObject pc = vault.get("pc");
        if (!pc.has("token")) throw new ClientProblem("请先连接电脑。");
        return open(pc.getString("url"), path, pc.getString("pin"), method, pc.getString("token"), payload);
    }

    JSONObject request(JSONObject params) throws Exception {
        String path = params.getString("path");
        String method = params.optString("method","GET");
        boolean allowed = ("GET".equals(method) && path.equals("/status"))
                || (("GET".equals(method) || "DELETE".equals(method)) && path.matches("/jobs/[a-zA-Z0-9_-]+"))
                || ("POST".equals(method) && path.equals("/jobs"));
        if (!allowed) throw new ClientProblem("不支持此电脑操作。");
        JSONObject body = "POST".equals(method) ? params.getJSONObject("body") : null;
        return json(computer(path, method, body).getInputStream(), 8 * 1024 * 1024);
    }

    void download(String path, OutputStream out) throws Exception {
        if (!path.matches("/jobs/[a-zA-Z0-9_-]+/files/[a-zA-Z0-9_-]+"))
            throw new ClientProblem("文件地址无效。");
        HttpsURLConnection net = computer(path,"GET",null);
        long maximum = 50L * 1024 * 1024;
        if (net.getContentLengthLong() > maximum) throw new ClientProblem("文件超过 50 MB，请在电脑上查看。");
        try (InputStream in = net.getInputStream()) {
            transfer(in, out, maximum);
        }
    }

    void close() {
        HttpsURLConnection live = active;
        active = null;
        if (live != null) live.disconnect();
    }
}
