package cn.baili.mobile;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.StringReader;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;
import javax.xml.parsers.SAXParserFactory;
import org.xml.sax.Attributes;
import org.xml.sax.InputSource;
import org.xml.sax.SAXException;
import org.xml.sax.helpers.DefaultHandler;

/** Reads the text parts of modern Office files, without unpacking them to disk. */
final class OfficeText extends DefaultHandler {
    static final int MAX_TEXT = 100000;
    static final String TOO_LONG = "正文超过 10 万字符，请拆分为较小的文件后添加。";
    private static final String TOO_BIG = "文档展开后过大，请拆分或导出为 PDF 试试。";
    private static final String INVALID = "文档无法读取，请解除加密或重新导出为 Office 文档或 PDF。";
    private final StringBuilder out = new StringBuilder(), value = new StringBuilder();
    private final Map<String,String> targets = new HashMap<>();
    private final List<String> names = new ArrayList<>(), ids = new ArrayList<>(), shared = new ArrayList<>();
    private boolean sharedTable, sheet, reading, formula, hasText;
    private String cellType, cellRef, expression;
    private int sharedSize;
    private final SAXParserFactory factory = SAXParserFactory.newInstance();

    static String extract(byte[] bytes, String ext) throws ClientProblem {
        try {
            OfficeText reader = new OfficeText();
            reader.factory.setNamespaceAware(true);
            reader.load(unzip(bytes), ext);
            return reader.hasText ? reader.out.toString().trim() : "";
        } catch (ClientProblem e) {
            throw e;
        } catch (Exception e) {
            if (TOO_LONG.equals(e.getMessage()) || TOO_BIG.equals(e.getMessage()))
                throw new ClientProblem(e.getMessage());
            throw new ClientProblem(INVALID);
        }
    }

    private static Map<String,byte[]> unzip(byte[] bytes) throws Exception {
        Map<String,byte[]> parts = new HashMap<>();
        try (ZipInputStream zip = new ZipInputStream(new ByteArrayInputStream(bytes))) {
            int count = 0, total = 0, kept = 0;
            byte[] buf = new byte[16384];
            for (ZipEntry entry; (entry = zip.getNextEntry()) != null; ) {
                if (++count > 2048) throw new ClientProblem(TOO_BIG);
                String key = entry.getName();
                boolean use = key.matches("word/document\\.xml|xl/(workbook\\.xml|_rels/workbook\\.xml\\.rels|sharedStrings\\.xml|worksheets/sheet\\d+\\.xml)|ppt/(presentation\\.xml|_rels/presentation\\.xml\\.rels|slides/slide\\d+\\.xml)");
                ByteArrayOutputStream part = use ? new ByteArrayOutputStream() : null;
                for (int n; (n = zip.read(buf)) != -1; ) {
                    if ((total += n) > 32 * 1024 * 1024) throw new ClientProblem(TOO_BIG);
                    if (use) {
                        if ((kept += n) > 10 * 1024 * 1024) throw new ClientProblem(TOO_BIG);
                        part.write(buf, 0, n);
                    }
                }
                if (use) parts.put(key, part.toByteArray());
            }
        }
        return parts;
    }

    private void load(Map<String,byte[]> parts, String ext) throws Exception {
        if ("docx".equals(ext)) {
            parse(parts.get("word/document.xml"));
            return;
        }
        boolean excel = "xlsx".equals(ext);
        String folder = excel ? "xl/" : "ppt/";
        String master = excel ? "workbook.xml" : "presentation.xml";
        parse(parts.get(folder + "_rels/" + master + ".rels"));
        parse(parts.get(folder + master));
        if (excel && parts.containsKey("xl/sharedStrings.xml")) {
            sharedTable = true;
            parse(parts.get("xl/sharedStrings.xml"));
            sharedTable = false;
        }
        sheet = excel;
        for (int i = 0; i < ids.size(); i++) {
            String target = targets.get(ids.get(i));
            if (target == null) throw new ClientProblem(INVALID);
            String path = target.startsWith("/") ? target.substring(1) : folder + target;
            append(excel ? "\n【工作表：" + names.get(i) + "】\n" : "\n【第 " + (i + 1) + " 页】\n");
            parse(parts.get(path));
        }
    }

    private void parse(byte[] xml) throws Exception {
        if (xml == null) throw new ClientProblem(INVALID);
        boolean utf16 = xml.length >= 2 && ((xml[0] == -1 && xml[1] == -2) || (xml[0] == -2 && xml[1] == -1));
        String text = (utf16 ? StandardCharsets.UTF_16 : StandardCharsets.UTF_8).newDecoder()
                .decode(ByteBuffer.wrap(xml)).toString();
        if (text.startsWith("\uFEFF")) text = text.substring(1);
        // The parser consumes exactly the checked characters, without re-detecting an encoding.
        if (text.contains("<!DOCTYPE") || text.contains("<!ENTITY")) throw new ClientProblem(INVALID);
        factory.newSAXParser().parse(new InputSource(new StringReader(text)), this);
    }

    @Override public InputSource resolveEntity(String publicId, String systemId) throws SAXException {
        throw new SAXException(INVALID);
    }

    private void append(String text) throws SAXException {
        if (out.length() + text.length() > MAX_TEXT) throw new SAXException(TOO_LONG);
        out.append(text);
    }

    @Override public void startElement(String uri, String tag, String qName, Attributes a) throws SAXException {
        switch (tag) {
            case "Relationship":
                if (targets.size() > 4096) throw new SAXException(TOO_BIG);
                if (!"External".equals(a.getValue("TargetMode"))) targets.put(a.getValue("Id"), a.getValue("Target"));
                break;
            case "sheet": case "sldId":
                if (ids.size() >= 2048) throw new SAXException(TOO_BIG);
                for (int i = 0; i < a.getLength(); i++) {
                    if ("id".equals(a.getLocalName(i)) && !a.getURI(i).isEmpty()) {
                        ids.add(a.getValue(i));
                        names.add(a.getValue("name"));
                        break;
                    }
                }
                break;
            case "c":
                if (sheet) {
                    value.setLength(0);
                    cellType = a.getValue("t");
                    cellRef = a.getValue("r");
                    expression = "";
                }
                break;
            case "si": if (sharedTable) value.setLength(0); break;
            case "f": if (sheet) formula = true; break;
            case "v": if (sheet) reading = true; break;
            case "t": reading = true; break;
            case "tab": case "br":
                if (!sheet && !sharedTable) append("tab".equals(tag) ? "\t" : "\n");
                break;
        }
    }

    @Override public void characters(char[] ch, int start, int length) throws SAXException {
        if (!reading && !formula) return;
        if (sheet || sharedTable) {
            if (value.length() + length > MAX_TEXT) throw new SAXException(TOO_LONG);
            value.append(ch, start, length);
        } else {
            String s = new String(ch, start, length);
            if (!s.trim().isEmpty()) hasText = true;
            append(s);
        }
    }

    @Override public void endElement(String uri, String tag, String qName) throws SAXException {
        if ("t".equals(tag) || "v".equals(tag)) reading = false;
        if (sharedTable) {
            if ("si".equals(tag)) {
                if ((sharedSize += value.length() + 1) > MAX_TEXT * 2) throw new SAXException(TOO_BIG);
                shared.add(value.toString());
            }
        } else if (sheet) {
            if ("f".equals(tag)) {
                expression = value.toString();
                value.setLength(0);
                formula = false;
            } else if ("c".equals(tag)) {
                String s = value.toString();
                if (!s.isEmpty() && "s".equals(cellType)) s = shared.get(Integer.parseInt(s.trim()));
                else if (!s.isEmpty() && "b".equals(cellType)) s = s.equals("1") ? "TRUE" : "FALSE";
                if (s.isEmpty() && !expression.isEmpty()) s = "=" + expression;
                if (!s.trim().isEmpty()) {
                    append((cellRef == null ? "" : cellRef + ": ") + s + "\t");
                    hasText = true;
                }
            } else if ("row".equals(tag)) append("\n");
        } else if ("p".equals(tag)) append("\n");
        else if ("tc".equals(tag)) {
            int end = out.length() - 1;
            if (end >= 0 && out.charAt(end) == '\n') out.setLength(end);
            append("\t");
        } else if ("tr".equals(tag)) append("\n");
    }
}
