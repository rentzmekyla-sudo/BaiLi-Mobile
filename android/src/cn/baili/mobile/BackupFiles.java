package cn.baili.mobile;

import android.content.ContentResolver;
import android.content.Context;
import android.net.Uri;
import android.provider.DocumentsContract;
import java.io.BufferedInputStream;
import java.io.BufferedOutputStream;
import java.io.BufferedReader;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.security.DigestOutputStream;
import java.security.MessageDigest;
import java.util.Arrays;
import java.util.UUID;
import org.json.JSONArray;
import org.json.JSONObject;

/** Private scratch space; no URI, password, or imported name is used as a local path. */
final class BackupFiles {
    private final ContentResolver resolver;
    private final Generated images;
    private final File stage, journal, writing;
    private Uri source;
    private String reading;
    private BufferedReader reader;
    private JSONObject prepared;
    private long total;
    private boolean exporting;

    BackupFiles(Context context, Generated images) {
        this.images = images;
        resolver = context.getContentResolver();
        File dir = context.getNoBackupFilesDir();
        stage = new File(dir, "backup-stage");
        journal = new File(dir, "backup-images.json");
        writing = new File(dir, "backup-writing");
    }

    boolean pending() { return stage.exists() || journal.exists() || writing.exists(); }

    private static void require(boolean ok) throws ClientProblem {
        if (!ok) throw new ClientProblem("备份资料已变化或不完整，请重新选择。");
    }

    private void closeReader() throws IOException {
        if (reader != null) reader.close();
        reader = null;
        reading = null;
    }

    private void clearStage() throws Exception {
        closeReader();
        exporting = false;
        prepared = null;
        total = 0;
        if (stage.exists()) {
            File[] entries = stage.listFiles();
            require(entries != null);
            for (File item : entries) require(item.isFile() && item.delete());
            require(stage.delete());
        }
    }

    private void start(boolean export) throws Exception {
        require(!journal.exists());
        clearStage();
        require(stage.mkdir());
        exporting = export;
    }

    private void reserve(long size) throws ClientProblem {
        if (size <= 0 || size + total > BackupArchive.MAX_TOTAL)
            throw new ClientProblem("备份超过 1 GB 或有空文件，请检查资料或使用精简备份。");
        if (stage.getUsableSpace() < size + (16L << 20))
            throw new ClientProblem("手机空间不足，请清理后再试。");
        total += size;
    }

    private File document(String name) throws ClientProblem {
        require(name.endsWith(".json") && BackupArchive.maxFileBytes(name) > 0);
        return new File(stage, name);
    }

    private void append(JSONObject p) throws Exception {
        require(exporting);
        File file = document(p.getString("name"));
        long offset = p.getLong("offset");
        String text = p.getString("text");
        require(text.length() <= 131072 && file.length() == offset && (offset != 0 || !file.exists()));
        byte[] bytes = text.getBytes(StandardCharsets.UTF_8);
        if (offset + bytes.length > BackupArchive.maxFileBytes(file.getName()))
            throw new ClientProblem("单项资料过大，请尝试精简备份。");
        reserve(bytes.length);
        try (FileOutputStream out = new FileOutputStream(file, true)) { out.write(bytes); }
    }

    private JSONObject readPart(String name) throws Exception {
        require(prepared != null);
        if (reader == null) {
            reader = new BufferedReader(new InputStreamReader(new FileInputStream(document(name)),
                    StandardCharsets.UTF_8.newDecoder()));
            reading = name;
        }
        require(name.equals(reading));
        char[] chunk = new char[96 * 1024 + 1];
        int n = reader.read(chunk, 0, chunk.length - 1);
        if (n < 0) {
            closeReader();
            return new JSONObject().put("done", true);
        }
        if (Character.isHighSurrogate(chunk[n - 1])) {
            int c = reader.read();
            require(c >= 0 && Character.isLowSurrogate((char)c));
            chunk[n++] = (char)c;
        }
        return new JSONObject().put("text", new String(chunk, 0, n));
    }

    private JSONObject pictures(JSONArray names) throws Exception {
        require(names.length() <= 256);
        JSONObject sizes = new JSONObject();
        for (int i = 0; i < names.length(); i++) {
            String name = names.getString(i);
            File image = images.resolve(name);
            long size = 0;
            if (image.isFile()) {
                try { images.checkBackupImage(image); size = image.length(); }
                catch (ClientProblem missing) { /* Present an explicit omission before export. */ }
            }
            sizes.put(name, size);
        }
        return sizes;
    }

    private void copyImage(JSONObject p) throws Exception {
        String name = p.getString("name"), original = p.getString("file");
        require(exporting && name.startsWith("g") && BackupArchive.maxFileBytes(name) > 0 &&
                name.endsWith(original.substring(original.lastIndexOf('.'))));
        File file = images.resolve(original);
        images.checkBackupImage(file);
        reserve(file.length());
        Files.copy(file.toPath(), new File(stage, name).toPath());
    }

    private static long verify(InputStream in, byte[] expected) throws Exception {
        if (in == null) throw new IOException();
        MessageDigest sha = MessageDigest.getInstance("SHA-256");
        byte[] buf = new byte[65536];
        long size = 0;
        for (int n; (n = in.read(buf)) != -1;) {
            if ((size += n) > BackupArchive.MAX_TOTAL + (8L << 20) || Thread.interrupted()) throw new IOException();
            sha.update(buf, 0, n);
        }
        if (!MessageDigest.isEqual(expected, sha.digest())) throw new IOException();
        return size;
    }

    private static char[] password(JSONObject p) throws Exception {
        String value = p.getString("password");
        p.remove("password");
        if (value.length() < 8 || value.length() > 128 || value.trim().isEmpty())
            throw new ClientProblem("请输入 8 至 128 个字符的备份口令。");
        return value.toCharArray();
    }

    synchronized JSONObject save(Uri uri, char[] key) throws Exception {
        boolean complete = false;
        String problem = "写入或回读核验失败，请换一个可读写的保存位置。";
        try {
            require(exporting && writing.createNewFile());
            MessageDigest sha = MessageDigest.getInstance("SHA-256");
            try (OutputStream raw = resolver.openOutputStream(uri, "wt")) {
                if (raw == null) throw new IOException();
                try (DigestOutputStream out = new DigestOutputStream(new BufferedOutputStream(raw), sha)) {
                    try { BackupArchive.write(stage, out, key); }
                    catch (IOException e) { problem = e.getMessage(); throw e; }
                }
            }
            long bytes;
            try (InputStream input = resolver.openInputStream(uri)) {
                bytes = verify(input, sha.digest());
            }
            complete = true;
            return new JSONObject().put("bytes", bytes);
        } catch (Exception failure) {
            boolean removed = false;
            try { removed = DocumentsContract.deleteDocument(resolver, uri); }
            catch (Exception ignored) {}
            throw new ClientProblem(problem + (removed ? "" : " 文件未完成，请删除刚才的文件。"));
        } finally {
            Arrays.fill(key, '\0');
            writing.delete();
            if (complete) clearStage();
        }
    }

    synchronized void select(Uri uri) { source = uri; }

    private JSONObject unpack(char[] key) throws Exception {
        try {
            require(source != null);
            start(false);
            try (InputStream raw = resolver.openInputStream(source)) {
                if (raw == null) throw new IOException();
                try { BackupArchive.read(new BufferedInputStream(raw), stage, key); }
                catch (IOException e) { throw new ClientProblem(e.getMessage()); }
            }
            JSONObject lengths = new JSONObject(), renamed = new JSONObject();
            File[] files = stage.listFiles();
            require(files != null);
            long jsonSize = 0;
            for (File f : files) {
                String name = f.getName();
                lengths.put(name, f.length());
                if (name.startsWith("g")) {
                    images.checkBackupImage(f);
                    String target = UUID.randomUUID().toString().replace("-", "") + name.substring(name.lastIndexOf('.'));
                    require(!images.exists(target));
                    renamed.put(name, target);
                } else jsonSize += f.length();
            }
            if (stage.getUsableSpace() < jsonSize * 2 + (16L << 20))
                throw new ClientProblem("手机空间不足，无法安全恢复资料。");
            prepared = renamed;
            return new JSONObject().put("lengths", lengths).put("images", renamed);
        } catch (Exception e) {
            clearStage();
            throw e;
        } finally {
            Arrays.fill(key, '\0');
        }
    }

    // Persist the complete set of new random names BEFORE moving the first file.
    private void install(String slot) throws Exception {
        require(prepared != null && slot.matches("baili-[a-f0-9]{32}") && !journal.exists());
        JSONObject record = new JSONObject().put("slot", slot).put("images", prepared);
        File tmp = new File(stage, "move.tmp");
        try (FileOutputStream out = new FileOutputStream(tmp)) {
            out.write(record.toString().getBytes(StandardCharsets.UTF_8));
            out.getFD().sync();
        }
        require(tmp.renameTo(journal));
        JSONArray names = prepared.names();
        for (int i = 0; names != null && i < names.length(); i++) {
            if (Thread.currentThread().isInterrupted()) throw new ClientProblem("已取消");
            String key = names.getString(i);
            images.installBackupImage(new File(stage, key), prepared.getString(key));
        }
        prepared = null;
    }

    private JSONObject recover(String currentSlot, boolean checkOnly) throws Exception {
        JSONObject result = new JSONObject();
        if (journal.isFile()) {
            require(journal.length() < (2L << 20));
            JSONObject record = new JSONObject(new String(Files.readAllBytes(journal.toPath()), StandardCharsets.UTF_8));
            boolean keep = currentSlot.equals(record.getString("slot"));
            JSONObject names = record.getJSONObject("images");
            JSONArray keys = names.names();
            if (checkOnly) require(keep);
            for (int i = 0; keys != null && i < keys.length(); i++) {
                String file = names.getString(keys.getString(i));
                if (!keep) images.delete(file);
                else if (checkOnly) images.checkBackupImage(images.resolve(file));
            }
            result.put("images", names.length());
            if (!checkOnly) require(journal.delete());
        } else if (checkOnly) throw new ClientProblem("没有找到完整的恢复记录。");
        if (!checkOnly) {
            source = null;
            clearStage();
            if (writing.exists()) {
                result.put("incomplete", true);
                writing.delete();
            }
        }
        return result;
    }

    static char[] exportKey(JSONObject p) throws Exception { return password(p); }

    synchronized JSONObject perform(JSONObject p) throws Exception {
        try {
            switch (p.getString("action")) {
                case "begin": start(true); break;
                case "sizes": return pictures(p.getJSONArray("files"));
                case "append":
                    append(p);
                    return new JSONObject().put("offset", document(p.getString("name")).length());
                case "copy": copyImage(p); break;
                case "unpack": return unpack(password(p));
                case "read": return readPart(p.getString("name"));
                case "install": install(p.getString("slot")); break;
                case "check": return recover(p.optString("slot"), true);
                case "finish": return recover(p.optString("slot"), false);
                case "discard": require(!journal.exists()); source = null; clearStage(); break;
                default: throw new ClientProblem("备份操作不可用。");
            }
            return new JSONObject();
        } catch (ClientProblem problem) {
            throw problem;
        } catch (Exception e) {
            throw new ClientProblem("无法读取或保存备份资料，请检查文件及手机空间。");
        }
    }
}
