package cn.baili.mobile;

import java.io.ByteArrayOutputStream;
import java.nio.charset.StandardCharsets;
import java.util.Base64;
import java.util.UUID;
import org.json.JSONObject;

/** One JPEG reference per request. Only image API fields are forwarded. */
final class ImageEdit {
    final String type;
    final byte[] body;

    ImageEdit(JSONObject fields) throws Exception {
        String data = fields.getString("referenceData");
        String prefix = "data:image/jpeg;base64,";
        byte[] jpeg;
        try {
            if (!data.startsWith(prefix) || data.length() > 1400000) throw new IllegalArgumentException();
            jpeg = Base64.getDecoder().decode(data.substring(prefix.length()));
            if (jpeg.length < 4 || jpeg[0] != -1 || jpeg[1] != -40 || jpeg[jpeg.length-2] != -1 ||
                    jpeg[jpeg.length-1] != -39) throw new IllegalArgumentException();
        } catch (IllegalArgumentException invalid) {
            throw new ClientProblem("参考图不可用，请重新选择。");
        }
        String boundary = "Baili" + UUID.randomUUID().toString().replace("-", "");
        type = "multipart/form-data; boundary=" + boundary;
        ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        String part = "--" + boundary + "\r\nContent-Disposition: form-data; name=\"";
        for (String key : new String[]{"model","prompt","n","size","quality","output_format","background"}) {
            if (!fields.isNull(key))
                bytes.write((part + key + "\"\r\n\r\n" + fields.optString(key) + "\r\n").getBytes(StandardCharsets.UTF_8));
        }
        bytes.write((part + "image\"; filename=\"reference.jpg\"\r\nContent-Type: image/jpeg\r\n\r\n")
                .getBytes(StandardCharsets.US_ASCII));
        bytes.write(jpeg);
        bytes.write(("\r\n--" + boundary + "--\r\n").getBytes(StandardCharsets.US_ASCII));
        body = bytes.toByteArray();
    }
}
