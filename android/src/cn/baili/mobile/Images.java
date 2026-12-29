package cn.baili.mobile;

import android.content.ContentResolver;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Matrix;
import android.media.ExifInterface;
import android.net.Uri;
import android.util.Base64;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import org.json.JSONObject;

final class Images {
    private static final int PHOTO_EDGE = 2048;
    private static final int PHOTO_BYTES = 2 * 1024 * 1024;

    private static Bitmap decode(ContentResolver files, Uri uri, int limit) throws Exception {
        BitmapFactory.Options opts = new BitmapFactory.Options();
        opts.inJustDecodeBounds = true;
        try (InputStream in = files.openInputStream(uri)) { BitmapFactory.decodeStream(in, null, opts); }
        int max = Math.max(opts.outWidth, opts.outHeight);
        if (max <= 0 || max > 65535) throw new ClientProblem("这张图片无法读取，请换一张。");
        opts.inSampleSize = 1;
        while (max / opts.inSampleSize >= limit * 2) opts.inSampleSize *= 2;
        // A typical 4032 × 3024 camera image can be sampled directly at 2016 × 1512.
        if (limit == PHOTO_EDGE && (long)opts.outWidth * opts.outHeight
                / opts.inSampleSize / opts.inSampleSize > 8L * 1024 * 1024)
            opts.inSampleSize *= 2;
        opts.inJustDecodeBounds = false;
        Bitmap src;
        try (InputStream in = files.openInputStream(uri)) { src = BitmapFactory.decodeStream(in, null, opts); }
        if (src == null) throw new ClientProblem("没有读到图片，请重新选择。");
        int w = src.getWidth(), h = src.getHeight();
        if (Math.max(w,h) <= limit) return src;
        float scale = (float)limit / Math.max(w,h);
        Bitmap small = Bitmap.createScaledBitmap(src, Math.max(1, Math.round(w*scale)),
                Math.max(1, Math.round(h*scale)), true);
        if (small != src) src.recycle();
        return small;
    }

    private static Matrix orientation(ContentResolver files, Uri uri) {
        Matrix m = new Matrix();
        try (InputStream in = files.openInputStream(uri)) {
            int tag = new ExifInterface(in).getAttributeInt(ExifInterface.TAG_ORIENTATION, 1);
            switch (tag) {
                case 2: m.setScale(-1,1); break;
                case 3: m.setRotate(180); break;
                case 4: m.setScale(1,-1); break;
                case 5: m.setRotate(90); m.postScale(-1,1); break;
                case 6: m.setRotate(90); break;
                case 7: m.setRotate(-90); m.postScale(-1,1); break;
                case 8: m.setRotate(-90); break;
            }
        } catch (Exception ignored) {}
        return m;
    }

    static JSONObject image(ContentResolver files, Uri uri) throws Exception {
        Bitmap raw = decode(files, uri, PHOTO_EDGE);
        Bitmap image = Bitmap.createBitmap(raw, 0, 0, raw.getWidth(), raw.getHeight(), orientation(files, uri), true);
        if (raw != image) raw.recycle();
        if (image.hasAlpha()) {
            Bitmap opaque = Bitmap.createBitmap(image.getWidth(), image.getHeight(), Bitmap.Config.ARGB_8888);
            Canvas canvas = new Canvas(opaque);
            canvas.drawColor(Color.WHITE);
            canvas.drawBitmap(image,0,0,null);
            image.recycle();
            image = opaque;
        }
        ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        try {
            for (int quality : new int[]{90, 78, 65}) {
                bytes.reset();
                if (!image.compress(Bitmap.CompressFormat.JPEG, quality, bytes))
                    throw new ClientProblem("图片压缩失败，请换一张。");
                if (bytes.size() <= PHOTO_BYTES) break;
            }
            if (bytes.size() > PHOTO_BYTES)
                throw new ClientProblem("图片过大，请裁剪后重试。");
            return new JSONObject().put("data","data:image/jpeg;base64," +
                    Base64.encodeToString(bytes.toByteArray(), Base64.NO_WRAP));
        } finally { image.recycle(); }
    }

    static String scan(ContentResolver files, Uri uri) throws Exception {
        Bitmap image = decode(files, uri, 2880);
        int w = image.getWidth(), h = image.getHeight();
        byte[] y = new byte[w*h];
        int[] row = new int[w];
        try {
            for (int j=0; j<h; j++) {
                image.getPixels(row,0,w,0,j,w,1);
                for (int i=0; i<w; i++) {
                    int c=row[i];
                    y[j*w+i]=(byte)((Color.red(c)+2*Color.green(c)+Color.blue(c))>>2);
                }
            }
        } finally { image.recycle(); }
        String text=QrDecoder.decode(y,w,h);
        if (text==null) throw new ClientProblem("图片中没找到二维码，请选取清晰、带白边的完整配对码。");
        if (!QrDecoder.isPairing(text)) throw new ClientProblem("请使用白璃电脑端生成的配对码。");
        return text;
    }
}
