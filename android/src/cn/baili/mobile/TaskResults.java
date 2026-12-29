package cn.baili.mobile;

import android.content.Context;
import java.io.File;
import java.io.FileOutputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.StandardCopyOption;
import java.util.concurrent.TimeUnit;
import java.util.regex.Pattern;
import org.json.JSONObject;

/** Completed task replies awaiting acknowledgement from the chat page. */
final class TaskResults {
    private static final Pattern KEY = Pattern.compile("[a-zA-Z0-9_-]{8,100}");
    private static final int MAX_BYTES = 16 * 1024 * 1024;
    private static final long TTL = TimeUnit.DAYS.toMillis(2);
    private static final Object LOCK = new Object();
    private final File folder;
    private long lastSweep;

    TaskResults(Context ctx) {
        File root = ctx.getNoBackupFilesDir();
        folder = root == null ? null : new File(root, "task-results");
    }

    // All instances in this process share the same directory, including after activity recreation.
    private File target(String key) {
        if (folder == null || key == null || !KEY.matcher(key).matches()) return null;
        if ((!folder.isDirectory() && !folder.mkdirs()) || Files.isSymbolicLink(folder.toPath())) return null;
        long now = System.currentTimeMillis();
        if (lastSweep == 0 || now < lastSweep || now - lastSweep >= TimeUnit.HOURS.toMillis(1)) {
            lastSweep = now;
            File[] saved = folder.listFiles();
            if (saved != null) {
                for (File f : saved) {
                    if ((f.getName().endsWith(".json") || f.getName().endsWith(".part"))
                            && f.lastModified() < now - TTL) f.delete();
                }
            }
        }
        return new File(folder, key + ".json");
    }

    void put(String key, JSONObject payload) {
        if (payload == null) return;
        synchronized (LOCK) {
            File temp = null;
            try {
                File file = target(key);
                if (file == null) return;
                String json = payload.toString();
                if (json == null || json.length() > MAX_BYTES) return;
                byte[] bytes = json.getBytes(StandardCharsets.UTF_8);
                if (bytes.length > MAX_BYTES) return;
                temp = File.createTempFile("reply-", ".part", folder);
                try (FileOutputStream out = new FileOutputStream(temp)) {
                    out.write(bytes);
                    out.getFD().sync();
                }
                Files.move(temp.toPath(), file.toPath(), StandardCopyOption.ATOMIC_MOVE,
                        StandardCopyOption.REPLACE_EXISTING);
                temp = null;
            } catch (Exception ignored) {
                // The live task can still deliver its in-memory result.
            } finally {
                if (temp != null) {
                    try { temp.delete(); } catch (SecurityException ignored) {}
                }
            }
        }
    }

    JSONObject get(String key) {
        synchronized (LOCK) {
            try {
                File file = target(key);
                if (file == null || !Files.isRegularFile(file.toPath(), LinkOption.NOFOLLOW_LINKS)) return null;
                if (file.lastModified() < System.currentTimeMillis() - TTL
                        || file.length() == 0 || file.length() > MAX_BYTES) {
                    file.delete();
                    return null;
                }
                return new JSONObject(new String(Files.readAllBytes(file.toPath()), StandardCharsets.UTF_8));
            } catch (Exception ignored) {
                return null;
            }
        }
    }

    void remove(String key) {
        synchronized (LOCK) {
            try {
                File file = target(key);
                if (file != null) file.delete();
            } catch (SecurityException ignored) {}
        }
    }
}
