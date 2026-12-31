package cn.baili.mobile;

import java.io.File;
import java.io.IOException;
import java.io.OutputStream;
import java.io.RandomAccessFile;
import java.nio.charset.StandardCharsets;
import java.util.function.BooleanSupplier;

/** Spools one serialized chat body without materializing an attachment array on the Java heap. */
final class ChatUpload implements AutoCloseable {
    static final int LIMIT = 32 * 1024 * 1024;
    final String endpoint;
    final boolean stream;
    final String expectedBase; // Bridge metadata, never part of the uploaded JSON.
    private final File path;
    private final RandomAccessFile file;
    private int size;
    private volatile boolean ready;

    ChatUpload(File cache, String endpoint, boolean stream) throws Exception {
        this(cache, endpoint, stream, null);
    }

    ChatUpload(File cache, String endpoint, boolean stream, String expectedBase) throws Exception {
        if (!"responses".equals(endpoint) && !"chat/completions".equals(endpoint))
            throw new ClientProblem("请检查接口类型。");
        this.endpoint = endpoint;
        this.stream = stream;
        this.expectedBase = expectedBase;
        path = File.createTempFile("chat-", ".tmp", cache);
        try {
            file = new RandomAccessFile(path, "rw");
        } finally {
            // On Android the descriptor remains usable after unlink, including across GC.
            // The OS reclaims the bytes even if the app is killed before close().
            path.delete();
        }
    }

    void append(String chunk, boolean last) throws Exception {
        if (ready) throw new ClientProblem("消息已经提交。");
        byte[] bytes = chunk.getBytes(StandardCharsets.UTF_8);
        if (bytes.length > LIMIT - size)
            throw new ClientProblem("本次请求超过 32 MiB，请减少附件或分批发送。");
        file.write(bytes);
        size += bytes.length;
        if (last) {
            if (size == 0) throw new ClientProblem("没有收到消息内容。");
            file.seek(0);
            ready = true;
        }
    }

    boolean ready() { return ready; }
    int length() { return size; }

    void writeTo(OutputStream out, BooleanSupplier cancelled) throws Exception {
        if (!ready) throw new ClientProblem("消息还未准备好。");
        byte[] buf = new byte[32768];
        for (int left = size; left > 0; ) {
            if (cancelled.getAsBoolean()) throw new ClientProblem("已取消");
            int n = Math.min(left, buf.length);
            file.readFully(buf, 0, n);
            out.write(buf, 0, n);
            left -= n;
        }
    }

    @Override public void close() {
        try { file.close(); } catch (IOException ignored) {}
        path.delete();
    }
}
