package cn.baili.mobile;

import android.Manifest;
import android.app.Activity;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.ConnectivityManager;
import android.net.NetworkCapabilities;
import android.net.Uri;
import android.system.ErrnoException;
import android.system.OsConstants;
import android.os.Build;
import android.os.Bundle;
import android.os.TransactionTooLargeException;
import android.provider.MediaStore;
import android.util.Log;
import android.webkit.JavascriptInterface;
import android.webkit.MimeTypeMap;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.webkit.WebView;
import java.io.IOException;
import java.io.OutputStream;
import java.io.OutputStreamWriter;
import java.net.ConnectException;
import java.net.SocketTimeoutException;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import javax.net.ssl.SSLException;
import org.json.JSONObject;

public final class MainActivity extends Activity {
    private final ExecutorService workers = Executors.newFixedThreadPool(4);
    private final ExecutorService aborts = Executors.newSingleThreadExecutor();
    private final Map<String,Connection> active = new ConcurrentHashMap<>();
    private final Map<String,ChatUpload> uploads = new ConcurrentHashMap<>();
    private final Map<String,String> uploadKeys = new ConcurrentHashMap<>();
    private final Bridge bridge = new Bridge();
    private volatile boolean destroyed;
    private WebView page;
    private Vault vault;
    private Generated generated;
    private BackupFiles backups;
    private char[] backupKey;
    private static final int IMAGE = 101, SCAN = 102, QR_CAMERA = 103, SAVE = 104, SAVE_IMAGE = 105,
            PHOTO = 106, DOCUMENT = 107, PHOTO_PERMISSION = 108, SAVE_TEXT = 110,
            OPEN_BACKUP = 111, SAVE_BACKUP = 112;
    private static final int PHOTO_ACCESS = Intent.FLAG_GRANT_READ_URI_PERMISSION
            | Intent.FLAG_GRANT_WRITE_URI_PERMISSION;
    // A plain text clip uses UTF-16 in Binder's shared 1 MiB transaction buffer.
    private static final int MAX_CLIP_CHARS = 480 * 1024;
    private static final int MAX_SAVE_CHARS = 32 * 1024 * 1024;
    private static final String CLIP_TOO_LONG = "内容过长，请分段复制或保存为 TXT。";
    private Uri captureUri;
    private String pickerId;
    private int pickerLimit = 1;
    private String downloadPath;
    private List<String> textToSave;

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        BackgroundTasks.init(this);
        vault = new Vault(this);
        generated = new Generated(this);
        backups = new BackupFiles(this, generated);
        page = new WebView(this);
        page.setBackgroundColor(0xfffbfaff);
        page.setImportantForAutofill(WebView.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS);
        WebSettings settings = page.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowContentAccess(false);
        settings.setAllowFileAccess(false);
        settings.setGeolocationEnabled(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        page.setWebViewClient(new LocalPage(getAssets(), generated));
        page.setWebChromeClient(new WebChromeClient());
        page.addJavascriptInterface(bridge, "Baili");
        setContentView(page);
        page.loadUrl(LocalPage.START);
    }

    @Override public void onBackPressed() {
        page.evaluateJavascript("if (typeof window.bailiBack === 'function') {window.bailiBack(); true} else {false}",
                handled -> { if (!"true".equals(handled)) moveTaskToBack(true); });
    }

    @Override protected void onDestroy() {
        destroyed = true;
        bridge.clearText();
        clearBackupKey();
        textToSave = null;
        discardCapture();
        for (Connection conn : active.values()) aborts.execute(conn::cancel);
        for (ChatUpload upload : uploads.values()) upload.close();
        uploads.clear();
        aborts.shutdown();
        workers.shutdownNow();
        page.removeJavascriptInterface("Baili");
        page.destroy();
        page = null;
        super.onDestroy();
    }

    private static String js(String value) {
        return value == null ? "null" : JSONObject.quote(value)
                .replace("\u2028", "\\u2028").replace("\u2029", "\\u2029");
    }

    void reply(String id, JSONObject result, String error, String delta) {
        if (destroyed) return;
        String text = delta != null ? delta : result != null ? result.toString() : null;
        if (text != null && text.length() > 128 * 1024) {
            replyParts(id, text, delta != null);
            return;
        }
        String data = result == null ? "null" : "JSON.parse(" + js(text) + ")";
        String code = "window.bailiReply(" + js(id) + "," + data + "," + js(error) + "," + js(delta) + ")";
        runOnUiThread(() -> { if (page != null) page.evaluateJavascript(code, null); });
    }

    // Large replies originate on a worker. Keep only one escaped chunk queued per attachment.
    private void replyParts(String id, String text, boolean delta) {
        for (int start = 0; start < text.length() && !destroyed; ) {
            int end = Math.min(start + 128 * 1024, text.length());
            if (end < text.length() && Character.isHighSurrogate(text.charAt(end - 1))) end--;
            String code = "window.bailiPart(" + js(id) + "," + js(text.substring(start, end))
                    + "," + delta + "," + (end == text.length()) + ")";
            CountDownLatch sent = new CountDownLatch(1);
            runOnUiThread(() -> {
                if (page == null) sent.countDown();
                else page.evaluateJavascript(code, unused -> sent.countDown());
            });
            try {
                if (!sent.await(30, TimeUnit.SECONDS)) {
                    fail(id, "附件传输超时，请重新添加。");
                    return;
                }
            } catch (InterruptedException stopped) {
                Thread.currentThread().interrupt();
                return;
            }
            start = end;
        }
    }

    private void fail(String id, String message) { reply(id, null, message, null); }
    private void success(String id) { reply(id, new JSONObject(), null, null); }

    private final class Bridge {
        // The page sends each text synchronously. Keep only one partial transfer and
        // remember its ID after failure so a late suffix cannot overwrite the clipboard.
        private String textId, textMethod;
        private int textLength;
        private List<String> textParts;
        private Runnable textTimeout;

        private synchronized void clearText() {
            textParts = null;
            textMethod = null;
            if (textTimeout != null) {
                Runnable timer = textTimeout;
                textTimeout = null;
                runOnUiThread(() -> { if (page != null) page.removeCallbacks(timer); });
            }
        }

        private synchronized void expireText(String id) {
            if (textParts != null && id.equals(textId)) {
                clearText();
                fail(id, "文字传输超时，请重试。");
            }
        }

        @JavascriptInterface public synchronized void textPart(String id, String method, String chunk, boolean last) {
            if (destroyed || id == null || !id.matches("[0-9]{1,20}")) return;
            if (!id.equals(textId)) {
                // client.js uses increasing decimal IDs. Discard tails of superseded requests.
                if (textId != null && (id.length() < textId.length()
                        || (id.length() == textId.length() && id.compareTo(textId) < 0))) return;
                if (textParts != null) {
                    clearText();
                    fail(textId, "文字传输中断，请重试。");
                }
                textId = id;
                textMethod = method;
                textLength = 0;
                textParts = new ArrayList<>();
                if (!last) {
                    Runnable timer = () -> expireText(id);
                    textTimeout = timer;
                    runOnUiThread(() -> { if (page != null) page.postDelayed(timer, 60000); });
                }
            }
            if (textParts == null) return;
            boolean copy = "copy".equals(method);
            if ((!copy && !"saveText".equals(method)) || !method.equals(textMethod)
                    || chunk == null || chunk.length() > 16 * 1024 || textParts.size() >= 4096) {
                clearText();
                fail(id, "文字传输不完整，请重试。");
                return;
            }
            textLength += chunk.length();
            if (textLength > (copy ? MAX_CLIP_CHARS : MAX_SAVE_CHARS)) {
                clearText();
                fail(id, copy ? CLIP_TOO_LONG : "文字过长，请分段保存。");
                return;
            }
            textParts.add(chunk);
            if (!last) return;
            List<String> parts = textParts;
            clearText();
            if (textLength == 0) {
                fail(id, copy ? "没有可复制的文字。" : "没有可保存的文字。");
            } else if (copy) {
                String text = String.join("", parts);
                runOnUiThread(() -> { if (page != null) copyText(id, text); });
            } else {
                runOnUiThread(() -> {
                    if (page == null) return;
                    if (pickerId != null) {
                        fail(id, "请先完成当前的选择。");
                        return;
                    }
                    pickerId = id;
                    textToSave = parts;
                    pick(SAVE_TEXT, new JSONObject());
                });
            }
        }

        @JavascriptInterface public void callPart(String id, String chunk, boolean last) {
            if (destroyed || id == null || !id.matches("[0-9]{1,20}") || chunk == null) return;
            ChatUpload upload = uploads.get(id);
            try {
                if (upload == null) {
                    if (last || active.containsKey(id)) return;
                    if (chunk.length() > 16 * 1024) {
                        fail(id, "消息头过长，请检查聊天服务地址。");
                        return;
                    }
                    JSONObject header = new JSONObject(chunk);
                    ChatUpload pending = new ChatUpload(getCacheDir(), header.getString("endpoint"),
                            header.getBoolean("stream"), header.optString("expectedBase", null));
                    uploads.put(id, pending);
                    uploadKeys.put(id, header.optString("task",""));
                    if (destroyed) {
                        discardUpload(id);
                        return;
                    }
                    runOnUiThread(() -> {
                        if (page != null) page.postDelayed(() -> {
                            if (!pending.ready() && uploads.remove(id, pending)) {
                                uploadKeys.remove(id);
                                pending.close();
                                fail(id, "附件准备超时，请重新发送。");
                            }
                        }, 120000);
                    });
                    return;
                }
                upload.append(chunk, last);
                if (last) runOnUiThread(() -> {
                    if (page == null || uploads.get(id) != upload) return;
                    String key = uploadKeys.remove(id);
                    if (key != null && !key.isEmpty()) {
                        uploads.remove(id);
                        startTask(id, key, "chat", null, upload);
                    } else chat(id, null, upload);
                });
            } catch (Exception error) {
                discardUpload(id);
                fail(id, error instanceof ClientProblem ? error.getMessage() :
                        "无法暂存消息，请检查手机空间并重新发送。");
            }
        }

        @JavascriptInterface public void call(String input) {
            try {
                JSONObject call = new JSONObject(input);
                String id = call.getString("id");
                String method = call.optString("method");
                JSONObject params = call.optJSONObject("params");
                String key = call.optString("task", "");
                runOnUiThread(() -> {
                    if (page == null) return;
                    if (!key.isEmpty() && ("chat".equals(method) || "generate".equals(method) || "webLookup".equals(method)))
                        startTask(id, key, method, params, null);
                    else dispatch(id, method, params == null ? new JSONObject() : params);
                });
            } catch (org.json.JSONException ignored) {
                // Malformed input has no routable request ID.
            }
        }
    }

    private void discardUpload(String id) {
        uploadKeys.remove(id);
        ChatUpload upload = uploads.remove(id);
        if (upload != null) upload.close();
    }

    private void startTask(String id, String key, String method, JSONObject params, ChatUpload upload) {
        BackgroundTasks.start(this, id, key, method, params, upload);
        if (Build.VERSION.SDK_INT >= 33 && hasWindowFocus()
                && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
                && !getPreferences(MODE_PRIVATE).getBoolean("notificationAsked", false)) {
            getPreferences(MODE_PRIVATE).edit().putBoolean("notificationAsked", true).apply();
            requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, 109);
        }
    }

    private void chat(String id, JSONObject params, ChatUpload upload) {
        async(id, conn -> {
            try {
                return conn.chat(params, upload, delta -> {
                    if (!conn.cancelled) reply(id, null, null, delta);
                });
            } finally {
                if (upload != null) discardUpload(id);
            }
        });
    }

    interface Operation { JSONObject run(Connection conn) throws Exception; }

    private void async(String id, Operation operation) {
        Connection network = new Connection(vault);
        if (active.putIfAbsent(id, network) != null) return;
        workers.execute(() -> {
            try {
                JSONObject result = operation.run(network);
                if (network.cancelled) fail(id, "已取消");
                else reply(id, result, null, null);
            } catch (Exception error) {
                String reason;
                if (network.cancelled) reason = "已取消";
                else if (error instanceof ClientProblem) reason = error.getMessage();
                else if (error instanceof SocketTimeoutException) reason = "连接超时，请检查网络和服务状态。";
                else if (error instanceof SSLException) reason = "无法验证服务证书。请核对地址或重新配对电脑。";
                else if (error instanceof GeneralSecurityException) reason = "手机无法读取加密设置，请重新保存密钥或配对电脑。";
                else if (error instanceof IOException) reason = "连接中断，请检查网络以及电脑或接口是否在线。";
                else reason = "未能完成操作，请检查设置或服务返回的内容。";
                fail(id, reason);
            } finally {
                active.remove(id, network);
                network.close();
            }
        });
    }

    private JSONObject pairComputer(Connection conn, String payload) throws Exception {
        try {
            return conn.pair(payload);
        } catch (IOException error) {
            if (conn.cancelled) throw error;
            boolean tlsFailure = false;
            for (Throwable cause = error; cause != null; cause = cause.getCause()) {
                if (cause instanceof SSLException) tlsFailure = true;
                int errno = cause instanceof ErrnoException ? ((ErrnoException)cause).errno : 0;
                if (errno == OsConstants.ECONNREFUSED || (cause instanceof ConnectException
                        && String.valueOf(cause.getMessage()).toLowerCase(Locale.ROOT).contains("refused")))
                    throw new ClientProblem("电脑拒绝连接。请打开白璃电脑端，选对网络地址后重新生成配对码。");
                if (cause instanceof SocketTimeoutException || errno == OsConstants.ETIMEDOUT)
                    throw new ClientProblem("已读到配对码，连接电脑超时。" + pairingNetworkHint());
            }
            if (tlsFailure) throw new ClientProblem("与电脑建立安全连接失败。请检查两端时间，重新扫码验证证书。");
            throw new ClientProblem("已读到配对码，无法连接电脑。" + pairingNetworkHint());
        }
    }

    private String pairingNetworkHint() {
        try {
            ConnectivityManager manager = getSystemService(ConnectivityManager.class);
            NetworkCapabilities network = manager == null ? null
                    : manager.getNetworkCapabilities(manager.getActiveNetwork());
            if (network != null) {
                if (network.hasTransport(NetworkCapabilities.TRANSPORT_VPN))
                    return "请确认 VPN 可访问电脑所在网络，并刷新配对码。";
                if (network.hasTransport(NetworkCapabilities.TRANSPORT_WIFI))
                    return "请确认两端同网。校园网可能隔离设备，可让电脑连手机热点后刷新配对码。";
                if (network.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR))
                    return "手机正在用移动数据。请连电脑所在的 Wi-Fi，或让电脑连手机热点后刷新配对码。";
            }
        } catch (SecurityException ignored) { }
        return "请确认电脑端已启动、两端网络互通，再刷新配对码。";
    }

    private void dispatch(String id, String method, JSONObject params) {
        switch (method) {
            case "watchTask":
                BackgroundTasks.watch(this, id, params.optString("key"));
                break;
            case "ackTask":
                BackgroundTasks.ack(params.optString("key"));
                success(id);
                break;
            case "info": async(id, conn -> vault.info().put("backupPending", backups.pending())); break;
            case "backup":
                if (BackgroundTasks.busy() && "idle".equals(params.optString("action"))) {
                    fail(id, "请等后台任务完成后再备份或恢复。");
                } else if ("idle".equals(params.optString("action"))) success(id);
                else async(id, conn -> backups.perform(params));
                break;
            case "backupChoose":
            case "backupSave":
                if (pickerId != null || BackgroundTasks.busy()) {
                    fail(id, "请先完成当前选择或后台任务。");
                    return;
                }
                if ("backupSave".equals(method)) {
                    try { backupKey = BackupFiles.exportKey(params); }
                    catch (Exception invalid) { fail(id, "请重新输入备份口令。"); return; }
                }
                pickerId = id;
                pick(backupKey == null ? OPEN_BACKUP : SAVE_BACKUP, params);
                break;
            case "orangeUsage": async(id, Connection::orangeUsage); break;
            case "saveApi": async(id, conn -> vault.saveApi(params)); break;
            case "saveImageApi": async(id, conn -> vault.saveImageApi(params)); break;
            case "generate": async(id, conn -> conn.generate(params, generated)); break;
            case "previewGenerated": async(id, conn -> generated.preview(conn, params.optString("file"))); break;
            case "deleteGenerated": async(id, conn -> generated.delete(params.optString("file"))); break;
            case "chat": chat(id, params, null); break;
            case "webLookup": async(id, conn -> WebLookup.search(conn, params.optString("query"))); break;
            case "cancel":
                if (params.has("key")) {
                    BackgroundTasks.cancel(params.optString("key"));
                    success(id);
                    break;
                }
                String targetId = params.optString("id");
                Connection target = active.get(targetId);
                if (target != null) {
                    target.cancelled = true;
                    aborts.execute(target::cancel);
                } else if (uploads.containsKey(targetId)) fail(targetId, "已取消");
                discardUpload(targetId);
                success(id);
                break;
            case "pair": async(id, conn -> pairComputer(conn, params.optString("raw"))); break;
            case "unpair": async(id, conn -> vault.setPc(null)); break;
            case "request": async(id, conn -> conn.request(params)); break;
            case "image":
            case "camera":
            case "document":
            case "scan":
            case "scanAlbum":
            case "saveGenerated":
            case "download":
                if (pickerId != null) {
                    fail(id, "请先完成当前的选择。");
                    return;
                }
                pickerId = id;
                if ("camera".equals(method)) pick(PHOTO, params);
                else if ("document".equals(method)) pick(DOCUMENT, params);
                else if ("scan".equals(method)) pick(QR_CAMERA, params);
                else if ("scanAlbum".equals(method)) pick(SCAN, params);
                else pick("image".equals(method) ? IMAGE : "saveGenerated".equals(method) ? SAVE_IMAGE : SAVE, params);
                break;
            case "openSource":
                java.net.URI source = SearchSources.webUrl(params.optString("url"));
                if (source == null) {
                    fail(id, "无效的网页链接。");
                    break;
                }
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(source.toString()).normalizeScheme())
                            .addCategory(Intent.CATEGORY_BROWSABLE));
                    success(id);
                } catch (android.content.ActivityNotFoundException | SecurityException unavailable) {
                    fail(id, "无法打开网页，请检查系统浏览器。");
                }
                break;
            case "copy": copyText(id, params.opt("text")); break;
            case "exit":
                success(id);
                moveTaskToBack(true);
                break;
            default: fail(id, "暂不支持此操作。");
        }
    }

    private void copyText(String id, Object value) {
        if (!(value instanceof String) || ((String)value).isEmpty()) {
            fail(id, "没有可复制的文字。");
            return;
        }
        String text = (String)value;
        if (text.length() > MAX_CLIP_CHARS) {
            fail(id, CLIP_TOO_LONG);
            return;
        }
        try {
            ClipboardManager clipboard = getSystemService(ClipboardManager.class);
            if (clipboard == null) {
                Log.w("Baili", "Clipboard service unavailable");
                fail(id, "剪贴板暂不可用，请稍后重试。");
                return;
            }
            clipboard.setPrimaryClip(ClipData.newPlainText("白璃", text));
        } catch (RuntimeException error) {
            // Exception messages from the system may contain the clip itself.
            Throwable cause = error.getCause() == null ? error : error.getCause();
            Log.w("Baili", "Clipboard write failed: " + cause.getClass().getSimpleName());
            if (cause instanceof TransactionTooLargeException) fail(id, CLIP_TOO_LONG);
            else if (error instanceof SecurityException || cause instanceof SecurityException)
                fail(id, "系统拒绝了复制，请检查剪贴板权限。");
            else fail(id, "剪贴板暂不可用，请稍后重试。");
            return;
        }
        success(id);
    }

    private void saveText(String id, Uri uri, List<String> parts) {
        try {
            OutputStream stream = getContentResolver().openOutputStream(uri, "w");
            if (stream == null) throw new IOException();
            try (OutputStreamWriter writer = new OutputStreamWriter(stream, StandardCharsets.UTF_8.newEncoder())) {
                for (String part : parts) writer.write(part);
            }
        } catch (IOException | RuntimeException error) {
            fail(id, "未能保存完整的 TXT 文件，请检查剩余空间或换一个保存位置。");
            return;
        }
        success(id);
    }

    private void clearBackupKey() {
        if (backupKey != null) java.util.Arrays.fill(backupKey, '\0');
        backupKey = null;
    }

    private void endPicker(String reason) {
        clearBackupKey();
        discardCapture();
        if (pickerId != null) fail(pickerId, reason);
        pickerId = null;
        downloadPath = null;
        textToSave = null;
    }

    private void discardCapture() {
        if (captureUri == null) return;
        revokeUriPermission(captureUri, PHOTO_ACCESS);
        CaptureProvider.discard(this, captureUri);
        captureUri = null;
    }

    @Override public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grants) {
        super.onRequestPermissionsResult(requestCode, permissions, grants);
        if (requestCode != PHOTO_PERMISSION || pickerId == null) return;
        if (grants.length == 0 || grants[0] != PackageManager.PERMISSION_GRANTED) {
            endPicker("拍照需要相机权限。可在系统设置中允许，或直接从相册选择。");
            return;
        }
        pick(PHOTO, new JSONObject());
    }

    private void pick(int action, JSONObject params) {
        Intent intent;
        pickerLimit = action == IMAGE || action == DOCUMENT
                ? Math.max(1, Math.min(20, params.optInt("limit", 1))) : 1;
        try {
            if (action == QR_CAMERA) {
                intent = new Intent(this, ScanActivity.class);
            } else if (action == PHOTO) {
                if (checkSelfPermission(Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {
                    requestPermissions(new String[]{Manifest.permission.CAMERA}, PHOTO_PERMISSION);
                    return;
                }
                captureUri = CaptureProvider.prepare(this);
                intent = new Intent(MediaStore.ACTION_IMAGE_CAPTURE)
                        .putExtra(MediaStore.EXTRA_OUTPUT, captureUri)
                        .addFlags(PHOTO_ACCESS);
                intent.setClipData(ClipData.newRawUri("photo", captureUri));
            } else if (action == DOCUMENT) {
                intent = new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
                        .setType("*/*").putExtra(Intent.EXTRA_ALLOW_MULTIPLE, pickerLimit > 1);
            } else if (action == OPEN_BACKUP || action == SAVE_BACKUP) {
                intent = new Intent(action == OPEN_BACKUP ? Intent.ACTION_OPEN_DOCUMENT : Intent.ACTION_CREATE_DOCUMENT)
                        .addCategory(Intent.CATEGORY_OPENABLE).putExtra(Intent.EXTRA_LOCAL_ONLY, true)
                        .setType(action == OPEN_BACKUP ? "*/*" : "application/octet-stream");
                if (action == SAVE_BACKUP) intent.putExtra(Intent.EXTRA_TITLE,
                        "白璃-" + new java.text.SimpleDateFormat("yyyyMMdd-HHmm", Locale.ROOT)
                                .format(new java.util.Date()) + ".baili");
            } else if (action == SAVE_TEXT) {
                intent = new Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
                        .putExtra(Intent.EXTRA_TITLE, "白璃文字.txt").setType("text/plain");
            } else if (action == SAVE || action == SAVE_IMAGE) {
                downloadPath = params.optString(action == SAVE ? "path" : "file");
                if (action == SAVE_IMAGE && !generated.exists(downloadPath)) {
                    endPicker("这张图已不在手机里了。");
                    return;
                }
                String name = params.optString("name").replaceAll("[\\p{Cntrl}/\\\\:*?\"<>|]", "_").trim();
                if (name.isEmpty() || name.equals(".") || name.equals("..")) name = "白璃文件";
                if (action == SAVE_IMAGE) name = "白璃-" + downloadPath;
                String extension = name.substring(name.lastIndexOf('.') + 1).toLowerCase(Locale.ROOT);
                String mime = MimeTypeMap.getSingleton().getMimeTypeFromExtension(extension);
                intent = new Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
                        .putExtra(Intent.EXTRA_TITLE, name).setType(mime == null ? "application/octet-stream" : mime);
            } else {
                if (Build.VERSION.SDK_INT >= 33 && MediaStore.getPickImagesMaxLimit() >= pickerLimit) {
                    intent = new Intent(MediaStore.ACTION_PICK_IMAGES);
                    if (pickerLimit > 1) intent.putExtra(MediaStore.EXTRA_PICK_IMAGES_MAX, pickerLimit);
                } else {
                    intent = new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
                            .putExtra(Intent.EXTRA_ALLOW_MULTIPLE, pickerLimit > 1);
                }
                intent.setType("image/*");
            }
            startActivityForResult(intent, action);
        } catch (IOException storage) {
            endPicker("无法保存临时照片，请检查手机剩余空间。");
        } catch (Exception unavailable) {
            if (action == PHOTO) {
                endPicker("无法打开系统相机，请从相册选择图片。");
            } else if (action == QR_CAMERA) {
                endPicker("无法打开相机，请从相册选择二维码。");
            } else endPicker("无法打开系统文件选择器。");
        }
    }

    private JSONObject readAttachment(int action, Uri uri) throws Exception {
        if (uri == null || !"content".equals(uri.getScheme()))
            throw new ClientProblem("没有找到可用的文件。");
        try {
            if (action == DOCUMENT) return Documents.read(getContentResolver(), uri);
            return Images.image(getContentResolver(), uri);
        } catch (IOException | SecurityException unavailable) {
            throw new ClientProblem(action == PHOTO ? "没有读到照片，请重新拍摄。"
                    : "无法读取所选文件，请下载到手机后重新选择。");
        } finally {
            if (action == PHOTO) CaptureProvider.discard(this, uri);
        }
    }

    private JSONObject readBatch(String id, Connection conn, int action, ClipData files, int limit) throws Exception {
        int count = files.getItemCount();
        for (int i = 0; i < Math.min(count, limit); i++) {
            if (conn.cancelled) throw new ClientProblem("已取消");
            JSONObject item;
            try {
                item = readAttachment(action, files.getItemAt(i).getUri());
            } catch (Exception error) {
                String reason = error instanceof ClientProblem ? error.getMessage() : "无法读取，请重新选择。";
                item = new JSONObject().put("error", "第 " + (i + 1) + " 项：" + reason);
            }
            if (conn.cancelled) throw new ClientProblem("已取消");
            reply(id, null, null, item.toString());
        }
        if (count > limit) {
            String reason = "已选 " + count + " 项，超出剩余名额的 " + (count - limit) + " 项未添加。";
            reply(id, null, null, new JSONObject().put("error", reason).toString());
        }
        return new JSONObject().put("batch", true);
    }

    @Override protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if ((requestCode < IMAGE || requestCode > DOCUMENT) && requestCode != SAVE_TEXT &&
                requestCode != OPEN_BACKUP && requestCode != SAVE_BACKUP) return;
        if (pickerId == null) return;
        if ((requestCode == SAVE_TEXT) != (textToSave != null)) return;
        if ((requestCode == SAVE_BACKUP) != (backupKey != null)) return;
        if (requestCode == QR_CAMERA) {
            if (resultCode == RESULT_FIRST_USER) {
                pick(SCAN, new JSONObject());
                return;
            }
            if (resultCode != RESULT_OK || data == null) {
                String error = data == null ? null : data.getStringExtra("error");
                endPicker(error == null ? "已取消" : error);
                return;
            }
            String payload = data.getStringExtra("raw");
            String scanId = pickerId;
            pickerId = null;
            async(scanId, conn -> pairComputer(conn, payload));
            return;
        }
        if (resultCode != RESULT_OK) {
            endPicker("已取消");
            return;
        }
        ClipData files = data != null && (requestCode == IMAGE || requestCode == DOCUMENT)
                ? data.getClipData() : null;
        if (files != null && files.getItemCount() > 1) {
            String batchId = pickerId;
            int limit = pickerLimit;
            pickerId = null;
            async(batchId, conn -> readBatch(batchId, conn, requestCode, files, limit));
            return;
        }
        // Cameras writing EXTRA_OUTPUT usually return a null result intent.
        Uri uri = requestCode == PHOTO ? captureUri
                : files != null && files.getItemCount() == 1 ? files.getItemAt(0).getUri()
                : data == null ? null : data.getData();
        if (uri == null || !"content".equals(uri.getScheme())) {
            endPicker("没有找到可用的文件。");
            return;
        }
        String id = pickerId;
        String path = downloadPath;
        if (requestCode == PHOTO) {
            revokeUriPermission(uri, PHOTO_ACCESS);
            captureUri = null;
        }
        pickerId = null;
        downloadPath = null;
        if (requestCode == OPEN_BACKUP) {
            backups.select(uri);
            success(id);
            return;
        }
        if (requestCode == SAVE_BACKUP) {
            char[] key = backupKey;
            backupKey = null;
            async(id, conn -> backups.save(uri, key));
            return;
        }
        if (requestCode == SAVE_TEXT) {
            List<String> parts = textToSave;
            textToSave = null;
            workers.execute(() -> saveText(id, uri, parts));
            return;
        }
        async(id, conn -> {
            if (requestCode == SAVE || requestCode == SAVE_IMAGE) {
                try (OutputStream out = getContentResolver().openOutputStream(uri, "w")) {
                    if (out == null) throw new ClientProblem("无法写入，请换一个保存位置。");
                    if (requestCode == SAVE_IMAGE) generated.export(path, out);
                    else conn.download(path, out);
                }
                return new JSONObject();
            }
            if (requestCode == PHOTO || requestCode == IMAGE || requestCode == DOCUMENT)
                return readAttachment(requestCode, uri);
            return pairComputer(conn, Images.scan(getContentResolver(), uri));
        });
    }
}
