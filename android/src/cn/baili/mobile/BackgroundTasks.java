package cn.baili.mobile;

import android.content.Context;
import android.os.Handler;
import android.os.Looper;
import java.io.IOException;
import java.lang.ref.WeakReference;
import java.net.SocketTimeoutException;
import java.security.GeneralSecurityException;
import java.util.HashMap;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import javax.net.ssl.SSLException;
import org.json.JSONObject;

/** Network work belongs to the application. Activities are replaceable observers. */
final class BackgroundTasks {
    private static final Handler main = new Handler(Looper.getMainLooper());
    private static final ExecutorService workers = Executors.newFixedThreadPool(4);
    private static final ExecutorService storage = Executors.newSingleThreadExecutor();
    private static final ExecutorService interrupts = Executors.newCachedThreadPool();
    private static final Map<String,Job> live = new HashMap<>(); // main thread only
    private static TaskResults results;

    private static final class Observer {
        final WeakReference<MainActivity> activity;
        final String id;
        Observer(MainActivity owner, String id) {
            activity = new WeakReference<>(owner);
            this.id = id;
        }
        void send(JSONObject value, String error, String delta) {
            MainActivity owner = activity.get();
            if (owner != null) owner.reply(id, value, error, delta);
        }
        void deliver(JSONObject packet) {
            if (packet == null) {
                send(null, "未找到原任务，可能已被系统结束。请确认后再重试。", null);
                return;
            }
            send(packet.optJSONObject("value"), packet.optString("error", null), null);
        }
    }

    private static final class Job {
        final Context app;
        final String key, label;
        final Connection connection;
        volatile Observer observer;
        volatile boolean expired;
        JSONObject packet;
        Job(MainActivity owner, String id, String key, String method) {
            app = owner.getApplicationContext();
            connection = new Connection(new Vault(app));
            this.key = key;
            observer = new Observer(owner, id);
            label = "generate".equals(method) ? "正在画图" : "webLookup".equals(method) ? "正在搜索" : "正在回复";
        }
        void execute(String method, JSONObject params, ChatUpload upload) {
            JSONObject packet = new JSONObject();
            try {
                JSONObject value;
                if (connection.cancelled) throw new ClientProblem("已取消");
                switch (method) {
                    case "chat":
                        value = connection.chat(params, upload, delta -> {
                            if (!connection.cancelled) observer.send(null, null, delta);
                        });
                        break;
                    case "webLookup": value = WebLookup.search(connection, params.optString("query")); break;
                    case "generate": value = connection.generate(params, new Generated(app)); break;
                    default: throw new ClientProblem("未知任务类型。");
                }
                if (connection.cancelled) {
                    if ("generate".equals(method)) new Generated(app).delete(value.optString("file"));
                    throw new ClientProblem("已取消");
                }
                packet.put("value", value);
            } catch (Exception error) {
                String message;
                if (expired) message = "系统已结束超时的后台任务。";
                else if (connection.cancelled) message = "已取消";
                else if (error instanceof ClientProblem) message = error.getMessage();
                else if (error instanceof SocketTimeoutException) message = "请求超时，请检查网络和服务状态。";
                else if (error instanceof SSLException) message = "无法验证服务证书。";
                else if (error instanceof GeneralSecurityException) message = "无法读取加密设置，请检查密钥。";
                else if (error instanceof IOException) message = "请求中断，请检查网络和服务状态。";
                else message = "未能完成请求，请检查接口设置。";
                try { packet.put("error", message); } catch (Exception ignored) { }
            } finally {
                connection.close();
                if (upload != null) upload.close();
            }
            storage.execute(() -> {
                results.put(key, packet);
                main.post(() -> completed(this, packet));
            });
        }
    }

    static void init(Context context) {
        if (results == null) results = new TaskResults(context.getApplicationContext());
    }

    static boolean busy() {
        for (Job job : live.values()) if (job.packet == null) return true;
        return false;
    }

    private static void update(Context app) {
        int count = 0;
        String label = "";
        for (Job job : live.values()) if (job.packet == null) {
            count++;
            label = job.label;
        }
        TransferService.update(app, count, label);
    }

    static void start(MainActivity owner, String id, String key, String method, JSONObject params, ChatUpload upload) {
        if (!key.matches("[a-zA-Z0-9_-]{8,100}") || live.containsKey(key)) {
            if (upload != null) upload.close();
            if (live.containsKey(key)) watch(owner, id, key);
            else owner.reply(id, null, "任务编号无效。", null);
            return;
        }
        Job job = new Job(owner, id, key, method);
        live.put(key, job);
        update(job.app);
        workers.execute(() -> job.execute(method, params, upload));
    }

    private static void completed(Job job, JSONObject packet) {
        job.packet = packet;
        update(job.app);
        workers.execute(() -> job.observer.deliver(packet));
        main.postDelayed(() -> live.remove(job.key, job), 60000);
    }

    static void watch(MainActivity owner, String id, String key) {
        Job job = live.get(key);
        Observer observer = new Observer(owner, id);
        if (job != null) {
            job.observer = observer;
            JSONObject packet = job.packet;
            if (packet != null) workers.execute(() -> observer.deliver(packet));
        } else {
            storage.execute(() -> {
                JSONObject packet = results.get(key);
                workers.execute(() -> observer.deliver(packet));
            });
        }
    }

    static void ack(String key) {
        Job job = live.get(key);
        if (job != null && job.packet == null) return;
        live.remove(key);
        storage.execute(() -> results.remove(key));
    }

    static void cancel(String key) {
        Job job = live.get(key);
        if (job == null || job.packet != null) return;
        job.connection.cancelled = true;
        interrupts.execute(job.connection::cancel);
    }

    static void timeout() {
        for (Job job : live.values()) if (job.packet == null) {
            job.expired = true;
            cancel(job.key);
        }
    }
}
