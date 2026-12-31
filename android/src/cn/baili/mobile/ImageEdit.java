package cn.baili.mobile;

import android.graphics.BitmapFactory;
import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.Base64;
import java.util.UUID;
import java.util.function.BooleanSupplier;
import org.json.JSONObject;

/** One gallery JPEG or an unmodified generated image. Only image API fields are forwarded. */
final class ImageEdit {
    final String type;
    private final byte[] header, footer, reference;
    private final File original;
    private final int size;

    private static byte[] gallery(String data) throws ClientProblem {
        String prefix = "data:image/jpeg;base64,";
        byte[] jpeg;
        try {
            if (!data.startsWith(prefix) || data.length() > 1400000) throw new IllegalArgumentException();
            jpeg = Base64.getDecoder().decode(data.substring(prefix.length()));
            if (jpeg.length < 4 || jpeg[0] != -1 || jpeg[1] != -40 || jpeg[jpeg.length-2] != -1 ||
                    jpeg[jpeg.length-1] != -39) throw new IllegalArgumentException();
            return jpeg;
        } catch (IllegalArgumentException invalid) {
            throw new ClientProblem("参考图不可用，请重新选择。");
        }
    }

    ImageEdit(JSONObject fields, JSONObject params, Generated images) throws ClientProblem {
        String filename, mime;
        if (params.has("editFile")) {
            if (params.has("referenceData")) throw new ClientProblem("修改成图时不能同时使用人设参考图。");
            BitmapFactory.Options options = new BitmapFactory.Options();
            original = images.original(params.optString("editFile"), options);
            reference = null;
            mime = options.outMimeType;
            filename = "original" + original.getName().substring(original.getName().lastIndexOf('.'));
            long length = original.length();
            if (length <= 0 || length > Generated.MAX) throw new ClientProblem("原图已失效，请重新选择。");
            size = (int)length;
        } else {
            original = null;
            reference = gallery(params.optString("referenceData"));
            mime = "image/jpeg";
            filename = "reference.jpg";
            size = reference.length;
        }
        String boundary = "Baili" + UUID.randomUUID().toString().replace("-", "");
        type = "multipart/form-data; boundary=" + boundary;
        StringBuilder start = new StringBuilder();
        String part = "--" + boundary + "\r\nContent-Disposition: form-data; name=\"";
        for (String key : new String[]{"model","prompt","n","size","quality","output_format","background"}) {
            if (!fields.isNull(key))
                start.append(part).append(key).append("\"\r\n\r\n").append(fields.optString(key)).append("\r\n");
        }
        header = start.append(part).append("image\"; filename=\"").append(filename)
                .append("\"\r\nContent-Type: ").append(mime).append("\r\n\r\n").toString().getBytes(StandardCharsets.UTF_8);
        footer = ("\r\n--" + boundary + "--\r\n").getBytes(StandardCharsets.US_ASCII);
    }

    boolean editsOriginal() { return original != null; }
    int length() { return header.length + size + footer.length; }

    void writeTo(OutputStream out, BooleanSupplier cancelled) throws IOException, ClientProblem {
        if (cancelled.getAsBoolean()) throw new ClientProblem("已取消");
        if (original != null && original.length() != size) throw new ClientProblem("原图已失效，请重新选择。");
        out.write(header);
        if (original == null) {
            out.write(reference);
        } else {
            try (FileInputStream in = new FileInputStream(original)) {
                byte[] buf = new byte[32768];
                for (int left = size; left > 0; ) {
                    if (cancelled.getAsBoolean()) throw new ClientProblem("已取消");
                    int n = in.read(buf, 0, Math.min(buf.length, left));
                    if (n < 0) throw new ClientProblem("原图已失效，请重新选择。");
                    out.write(buf, 0, n);
                    left -= n;
                }
                if (original.length() != size) throw new ClientProblem("原图已失效，请重新选择。");
            }
        }
        if (cancelled.getAsBoolean()) throw new ClientProblem("已取消");
        out.write(footer);
    }
}
