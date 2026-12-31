package cn.baili.mobile;

import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.Rect;
import android.util.Base64;
import java.io.ByteArrayOutputStream;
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
    private static final int PREVIEW_EDGE = 1280;
    private static final int PREVIEW_BYTES = 1024 * 1024;

    Generated(Context context) {
        folder = new File(context.getNoBackupFilesDir(), "generated");
    }

    File resolve(String name) throws IOException {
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

    void checkBackupImage(File image) throws ClientProblem {
        if (!image.isFile() || image.length() == 0 || image.length() > MAX ||
                !image.getName().endsWith("." + inspect(image, new BitmapFactory.Options())))
            throw new ClientProblem("备份中的图片不可用，请检查原图。");
    }

    void installBackupImage(File image, String name) throws IOException {
        File target = resolve(name);
        if (!folder.isDirectory() && !folder.mkdirs()) throw new IOException();
        if (target.exists() || !image.renameTo(target)) throw new IOException();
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

    private static String inspect(File image, BitmapFactory.Options options) throws ClientProblem {
        options.inJustDecodeBounds = true;
        BitmapFactory.decodeFile(image.getPath(), options);
        String type = options.outMimeType;
        String ext = "image/png".equals(type) ? "png" : "image/jpeg".equals(type) ? "jpg"
                : "image/webp".equals(type) ? "webp" : null;
        if (ext == null || options.outWidth <= 0 || options.outHeight <= 0)
            throw new ClientProblem("未收到有效图片，目前支持 PNG、JPEG 和 WebP。");
        if (options.outWidth > 8192 || options.outHeight > 8192 ||
                (long)options.outWidth * options.outHeight > 16777216)
            throw new ClientProblem("图片分辨率过高，请调低生成尺寸。");
        return ext;
    }

    File original(String name, BitmapFactory.Options options) throws ClientProblem {
        try {
            File image = resolve(name);
            if (!image.isFile() || image.length() == 0)
                throw new ClientProblem("这张成图已丢失或无法读取，请重新选择。");
            if (image.length() > MAX) throw new ClientProblem("单张原图不能超过 12 MB。");
            String ext = inspect(image, options);
            if (!name.endsWith("." + ext)) throw new ClientProblem("成图格式不符，请重新选择。");
            return image;
        } catch (IOException | RuntimeException e) {
            throw new ClientProblem("无法读取这张成图，请重新选择。");
        }
    }

    JSONObject preview(Connection request, String name) throws Exception {
        Bitmap source = null, preview = null;
        try {
            if (request.cancelled) throw new ClientProblem("已取消");
            BitmapFactory.Options options = new BitmapFactory.Options();
            File image = original(name, options);
            options.inJustDecodeBounds = false;
            int edge = Math.max(options.outWidth, options.outHeight);
            options.inSampleSize = 1;
            while (edge / options.inSampleSize >= 2 * PREVIEW_EDGE) options.inSampleSize *= 2;
            if (request.cancelled) throw new ClientProblem("已取消");
            source = BitmapFactory.decodeFile(image.getPath(), options);
            if (source == null) throw new ClientProblem("无法读取这张成图，请重新选择。");
            if (request.cancelled) throw new ClientProblem("已取消");

            // Resize and flatten onto white together, without allocating another full-size bitmap.
            int w = source.getWidth(), h = source.getHeight();
            float scale = Math.min(1f, (float) PREVIEW_EDGE / Math.max(w, h));
            int width = Math.max(1, Math.round(w * scale)), height = Math.max(1, Math.round(h * scale));
            preview = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888);
            Canvas canvas = new Canvas(preview);
            canvas.drawColor(Color.WHITE);
            canvas.drawBitmap(source, null, new Rect(0, 0, width, height), new Paint(Paint.FILTER_BITMAP_FLAG));
            source.recycle();
            source = null;

            ByteArrayOutputStream bytes = new ByteArrayOutputStream();
            for (int quality : new int[]{88, 76, 62, 45}) {
                if (request.cancelled) throw new ClientProblem("已取消");
                bytes.reset();
                if (!preview.compress(Bitmap.CompressFormat.JPEG, quality, bytes) || bytes.size() == 0)
                    throw new ClientProblem("回看图片压缩失败，请重新选择。");
                if (bytes.size() > PREVIEW_BYTES) continue;
                if (request.cancelled) throw new ClientProblem("已取消");
                if (!image.isFile()) throw new ClientProblem("这张成图已删除，请重新选择。");
                return new JSONObject().put("data", "data:image/jpeg;base64," +
                        Base64.encodeToString(bytes.toByteArray(), Base64.NO_WRAP)).put("size", bytes.size());
            }
            throw new ClientProblem("回看图片压缩后仍超过 1 MiB，请换一张。");
        } catch (RuntimeException e) {
            throw new ClientProblem("无法读取这张成图，请重新选择。");
        } catch (OutOfMemoryError e) {
            throw new ClientProblem("手机可用内存不足，请稍后重新选择成图。");
        } finally {
            if (source != null) source.recycle();
            if (preview != null) preview.recycle();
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
            String ext = inspect(temporary, new BitmapFactory.Options());
            String name = UUID.randomUUID().toString().replace("-", "") + "." + ext;
            if (request.cancelled) throw new ClientProblem("已取消");
            if (!temporary.renameTo(resolve(name))) throw new ClientProblem("无法保存图片，请检查手机剩余空间。");
            return new JSONObject().put("file", name);
        } finally { temporary.delete(); }
    }
}
