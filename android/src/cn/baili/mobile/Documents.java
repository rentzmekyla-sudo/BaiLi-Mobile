package cn.baili.mobile;

import android.content.ContentResolver;
import android.database.Cursor;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.graphics.pdf.PdfRenderer;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import android.provider.OpenableColumns;
import android.util.Base64;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.nio.ByteBuffer;
import java.nio.charset.CharacterCodingException;
import java.nio.charset.Charset;
import java.nio.charset.StandardCharsets;
import java.util.Locale;
import org.json.JSONObject;

/** Reads only the selected document. No persistent access to the provider is needed. */
final class Documents {
    private static final int MAX_BYTES = 6 * 1024 * 1024;
    private static final String TOO_LARGE = "单个文件最多 6 MB，请压缩或拆分后添加。";
    private static final String TEXT_EXT = "txt|md|markdown|csv|tsv|json|jsonl|xml|html?|css|scss|js|mjs|cjs|jsx|ts|tsx|vue|svelte|sql|py|ipynb|java|kt|kts|c|cpp|cc|cxx|h|hpp|cs|go|rs|swift|rb|php|dart|lua|r|sh|bat|ps1|tex|log|ini|cfg|conf|properties|toml|ya?ml|gradle|diff|patch|srt|vtt";

    static JSONObject read(ContentResolver files, Uri uri) throws Exception {
        try {
            return readSelected(files, uri);
        } catch (ClientProblem e) {
            throw e;
        } catch (Exception e) {
            throw new ClientProblem("无法读取所选文件，请先下载到手机后重新选择。");
        }
    }

    private static JSONObject readSelected(ContentResolver files, Uri uri) throws Exception {
        String name = null;
        long size = -1;
        try (Cursor c = files.query(uri, new String[]{OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE}, null, null, null)) {
            if (c != null && c.moveToFirst()) {
                int n = c.getColumnIndex(OpenableColumns.DISPLAY_NAME), s = c.getColumnIndex(OpenableColumns.SIZE);
                if (n >= 0) name = c.getString(n);
                if (s >= 0 && !c.isNull(s)) size = c.getLong(s);
            }
        } catch (RuntimeException ignored) { /* Some providers only support reading the stream. */ }
        if (size > MAX_BYTES) throw new ClientProblem(TOO_LARGE);
        if (name == null) name = "";
        name = name.replaceAll("[\\p{Cntrl}\\p{Cf}/\\\\:*?\"<>|]", "_").trim();
        if (name.length() > 180) name = "…" + name.substring(name.length() - 179);
        String mime = files.getType(uri);
        if (mime == null) mime = "";
        mime = mime.toLowerCase(Locale.ROOT).split(";", 2)[0].trim();
        String ext = name.contains(".") ? name.substring(name.lastIndexOf('.') + 1).toLowerCase(Locale.ROOT) : "";
        if (mime.startsWith("image/") || ext.matches("png|jpe?g|gif|heif|heic|webp|bmp|avif"))
            return Images.image(files, uri);
        if ("application/pdf".equals(mime)) ext = "pdf";
        else if ("application/vnd.openxmlformats-officedocument.wordprocessingml.document".equals(mime)) ext = "docx";
        else if ("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet".equals(mime)) ext = "xlsx";
        else if ("application/vnd.openxmlformats-officedocument.presentationml.presentation".equals(mime)) ext = "pptx";

        boolean pdf = ext.equals("pdf"), office = ext.matches("docx|xlsx|pptx");
        if (!pdf && !office && !ext.matches(TEXT_EXT) && !mime.startsWith("text/")
                && !mime.matches("application/(json|xml|yaml|javascript|x-yaml)"))
            throw new ClientProblem("暂不支持这种文件，请转换为 PDF、DOCX、XLSX、PPTX 或纯文本后添加。");
        if (name.isEmpty() || name.matches("\\.+")) name = "附件." + (pdf || office ? ext : "txt");
        if (pdf && !name.toLowerCase(Locale.ROOT).endsWith(".pdf")) name += ".pdf";
        byte[] bytes;
        try (InputStream input = files.openInputStream(uri)) {
            if (input == null) throw new ClientProblem("文件无法打开，请重新选择。");
            ByteArrayOutputStream out = new ByteArrayOutputStream(size > 0 ? (int)size : 8192);
            byte[] buf = new byte[16384];
            for (int n; (n = input.read(buf)) != -1; ) {
                if (out.size() + n > MAX_BYTES) throw new ClientProblem(TOO_LARGE);
                out.write(buf, 0, n);
            }
            bytes = out.toByteArray();
        }
        if (bytes.length == 0) throw new ClientProblem("所选文件是空的，请换一个文件。");
        if (size > 0 && bytes.length < size) throw new ClientProblem("文件没有读取完整，请下载到手机后重试。");
        JSONObject result = new JSONObject().put("name", name).put("size", bytes.length);
        if (pdf) {
            if (!new String(bytes, 0, Math.min(1024, bytes.length), StandardCharsets.ISO_8859_1).contains("%PDF-"))
                throw new ClientProblem("未能识别 PDF，请重新导出文件后添加。");
            previewPdf(files, uri, result);
            return result.put("mime", "application/pdf").put("data",
                    "data:application/pdf;base64," + Base64.encodeToString(bytes, Base64.NO_WRAP));
        }
        String text = office ? OfficeText.extract(bytes, ext) : plain(bytes);
        if (text.trim().isEmpty()) throw new ClientProblem("没有可读取的文字。扫描件或图片文档请另存为 PDF 或照片。");
        if (mime.isEmpty() || mime.equals("application/octet-stream")) mime = office ? "application/octet-stream" : "text/plain";
        return result.put("mime", mime).put("text", text);
    }

    private static void previewPdf(ContentResolver files, Uri uri, JSONObject result) {
        try (ParcelFileDescriptor fd = files.openFileDescriptor(uri, "r")) {
            if (fd == null || fd.getStatSize() < 0 || fd.getStatSize() > MAX_BYTES) return;
            try (PdfRenderer pdf = new PdfRenderer(fd)) {
                result.put("pages", pdf.getPageCount());
                if (pdf.getPageCount() == 0) return;
                try (PdfRenderer.Page page = pdf.openPage(0)) {
                    int w = page.getWidth(), h = page.getHeight();
                    if (w <= 0 || h <= 0) return;
                    float scale = 960f / Math.max(w, h);
                    Bitmap thumb = Bitmap.createBitmap(Math.max(1, Math.round(w * scale)),
                            Math.max(1, Math.round(h * scale)), Bitmap.Config.ARGB_8888);
                    try {
                        thumb.eraseColor(Color.WHITE);
                        page.render(thumb, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY);
                        ByteArrayOutputStream jpeg = new ByteArrayOutputStream();
                        if (thumb.compress(Bitmap.CompressFormat.JPEG, 80, jpeg))
                            result.put("preview", "data:image/jpeg;base64," +
                                    Base64.encodeToString(jpeg.toByteArray(), Base64.NO_WRAP));
                    } finally { thumb.recycle(); }
                }
            }
        } catch (Exception ignored) { /* Previews are optional, e.g. for a non-seekable provider. */ }
    }

    private static String plain(byte[] bytes) throws ClientProblem {
        if (bytes.length > 4 * OfficeText.MAX_TEXT + 3) throw new ClientProblem(OfficeText.TOO_LONG);
        String text;
        try {
            boolean utf16 = bytes.length >= 2 && ((bytes[0] == -1 && bytes[1] == -2) || (bytes[0] == -2 && bytes[1] == -1));
            try {
                text = (utf16 ? StandardCharsets.UTF_16 : StandardCharsets.UTF_8).newDecoder()
                        .decode(ByteBuffer.wrap(bytes)).toString();
            } catch (CharacterCodingException e) {
                if (utf16) throw e;
                text = Charset.forName("GB18030").newDecoder().decode(ByteBuffer.wrap(bytes)).toString();
            }
        } catch (CharacterCodingException | IllegalArgumentException e) {
            throw new ClientProblem("无法识别文字编码，请另存为 UTF-8 文本后添加。");
        }
        if (text.startsWith("\uFEFF")) text = text.substring(1);
        if (text.length() > OfficeText.MAX_TEXT) throw new ClientProblem(OfficeText.TOO_LONG);
        for (int i = 0; i < text.length(); i++) {
            char c = text.charAt(i);
            if (Character.isISOControl(c) && !Character.isWhitespace(c))
                throw new ClientProblem("文件包含非文本内容，请转换为纯文本或 PDF 后添加。");
        }
        return text;
    }
}
