package cn.baili.mobile;

import android.content.Context;
import android.graphics.BitmapFactory;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.UUID;
import org.json.JSONObject;

final class Generated {
    private final File folder;
    static final int MAX = 12 * 1024 * 1024;

    Generated(Context context) {
        folder = new File(context.getNoBackupFilesDir(), "generated");
    }

    private File resolve(String name) throws IOException {
        if (!name.matches("[a-f0-9]{32}\\.(png|jpg|webp)")) throw new IOException("Invalid filename");
        return new File(folder, name);
    }

    InputStream open(String name) throws IOException {
        return new FileInputStream(resolve(name));
    }

    boolean exists(String name) {
        try { return resolve(name).isFile(); }
        catch (IOException e) { return false; }
    }

    JSONObject delete(String name) throws Exception {
        File image = resolve(name);
        if (!image.delete() && image.exists()) throw new ClientProblem("图片没有删除成功，请稍后重试。");
        return new JSONObject();
    }

    void export(String name, OutputStream out) throws ClientProblem {
        try (InputStream in = open(name)) {
            byte[] buffer = new byte[32768];
            for (int n; (n = in.read(buffer)) != -1;) out.write(buffer, 0, n);
        } catch (IOException e) {
            throw new ClientProblem("无法保存原图，请检查图片是否还在以及保存位置是否可用。");
        }
    }

    JSONObject store(Connection request, InputStream source) throws Exception {
        if (!folder.isDirectory() && !folder.mkdirs() && !folder.isDirectory())
            throw new ClientProblem("无法创建图片目录，请检查手机存储空间。");
        File temporary = File.createTempFile("drawing", ".part", folder);
        try {
            try (OutputStream stream = new FileOutputStream(temporary)) {
                request.transfer(source, stream, MAX);
            }
            BitmapFactory.Options options = new BitmapFactory.Options();
            options.inJustDecodeBounds = true;
            BitmapFactory.decodeFile(temporary.getPath(), options);
            String type = options.outMimeType;
            String ext = "image/png".equals(type) ? "png" : "image/jpeg".equals(type) ? "jpg"
                    : "image/webp".equals(type) ? "webp" : null;
            if (ext == null || options.outWidth <= 0 || options.outHeight <= 0)
                throw new ClientProblem("未收到有效图片，目前支持 PNG、JPEG 和 WebP。");
            if (options.outWidth > 8192 || options.outHeight > 8192 ||
                    (long)options.outWidth * options.outHeight > 16777216)
                throw new ClientProblem("图片分辨率过高，请调低生成尺寸。");
            String name = UUID.randomUUID().toString().replace("-", "") + "." + ext;
            if (request.cancelled) throw new ClientProblem("已取消");
            if (!temporary.renameTo(resolve(name))) throw new ClientProblem("无法保存图片，请检查手机剩余空间。");
            return new JSONObject().put("file", name);
        } finally { temporary.delete(); }
    }
}
