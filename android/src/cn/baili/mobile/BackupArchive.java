package cn.baili.mobile;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.DataInputStream;
import java.io.DataOutputStream;
import java.io.EOFException;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.regex.Pattern;
import javax.crypto.BadPaddingException;
import javax.crypto.Cipher;
import javax.crypto.SecretKeyFactory;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.PBEKeySpec;
import javax.crypto.spec.SecretKeySpec;

/**
 * .baili v1, big endian: BAILIBAK | version | salt | nonce prefix | index length |
 * sealed index | sealed data frames in index order | sealed SHA-256 table | EOF.
 * The native layer handles only these app-generated leaf names; JSON relationships
 * are checked separately before the staging area can become live.
 */
final class BackupArchive {
    static final int MAX_ENTRIES = 16384;
    static final long MAX_TOTAL = 1L << 30;
    private static final int MIB = 1024 * 1024, BLOCK = 256 * 1024;
    private static final int VERSION = 1, ITERATIONS = 600000, TAG_BYTES = 16;
    private static final byte[] MAGIC = "BAILIBAK".getBytes(StandardCharsets.US_ASCII);
    private static final int SALT = MAGIC.length + 1, PREFIX = SALT + 16, HEADER = PREFIX + 8;
    private static final int INDEX = 1, DATA = 2, END = 3;
    private static final String MANIFEST = "manifest.json";
    private static final Pattern LEAF = Pattern.compile("(?:[tr](?:0|[1-9][0-9]{0,5})\\.json|g(?:0|[1-9][0-9]{0,5})\\.(?:png|jpg|webp))");

    private BackupArchive() {}

    static int maxFileBytes(String name) {
        if (MANIFEST.equals(name)) return 8 * MIB;
        if (name == null || name.length() > 13 || !LEAF.matcher(name).matches()) return 0;
        return name.charAt(0) == 't' ? 128 * MIB : name.charAt(0) == 'r' ? 2 * MIB : 12 * MIB;
    }

    private static final class Problem extends IOException {
        Problem(String reason) { super(reason); }
    }

    private static void check(boolean ok) throws Problem {
        if (!ok) throw new Problem("备份内容不完整或格式错误，请选择原始备份文件。");
    }

    private static void checkRunning() throws Problem {
        if (Thread.currentThread().isInterrupted()) throw new Problem("已取消");
    }

    private static final class Frames {
        private final byte[] header;
        private final SecretKeySpec key;
        private final Cipher cipher;
        private int index;

        Frames(byte[] header, char[] password) throws GeneralSecurityException, Problem {
            if (password == null || password.length < 8) throw new Problem("备份口令至少需要 8 个字符。");
            checkRunning();
            this.header = header;
            PBEKeySpec spec = new PBEKeySpec(password, Arrays.copyOfRange(header, SALT, PREFIX), ITERATIONS, 256);
            try {
                byte[] secret = SecretKeyFactory.getInstance("PBKDF2WithHmacSHA256")
                        .generateSecret(spec).getEncoded();
                try { key = new SecretKeySpec(secret, "AES"); }
                finally { Arrays.fill(secret, (byte) 0); }
            } finally {
                spec.clearPassword();
            }
            cipher = Cipher.getInstance("AES/GCM/NoPadding");
        }

        // The authenticated index fixes all subsequent frame lengths and file boundaries.
        byte[] process(int mode, int kind, int plainLength, byte[] bytes) throws GeneralSecurityException, Problem {
            checkRunning();
            byte[] nonce = ByteBuffer.allocate(12).put(header, PREFIX, 8).putInt(index).array();
            cipher.init(mode, key, new GCMParameterSpec(TAG_BYTES * 8, nonce));
            cipher.updateAAD(header);
            cipher.updateAAD(ByteBuffer.allocate(9).putInt(index++).put((byte) kind).putInt(plainLength).array());
            return cipher.doFinal(bytes, 0, plainLength + (mode == Cipher.ENCRYPT_MODE ? 0 : TAG_BYTES));
        }

        byte[] open(DataInputStream in, int kind, int length, byte[] buffer) throws IOException, GeneralSecurityException {
            in.readFully(buffer, 0, length + TAG_BYTES);
            return process(Cipher.DECRYPT_MODE, kind, length, buffer);
        }
    }

    private static final class Entry {
        final File file;
        final int size;
        Entry(File file, int size) { this.file = file; this.size = size; }
    }

    private static final class Inventory {
        final List<Entry> entries = new ArrayList<>();
        final Set<String> ids = new HashSet<>();
        long total;

        void add(File root, String name, long size) throws IOException {
            int limit = maxFileBytes(name);
            check(limit != 0 && size > 0 && ids.add(name.substring(0, name.indexOf('.'))));
            if (size > limit || (total += size) > MAX_TOTAL)
                throw new Problem("单项资料过大或备份超过 1 GB，请使用精简备份或减少附件。");
            File file = new File(root, name);
            check(file.equals(file.getCanonicalFile()));
            entries.add(new Entry(file, (int) size));
        }

        byte[] encode(File root) throws IOException {
            File[] files = root.listFiles();
            check(files != null && files.length > 0);
            if (files.length > MAX_ENTRIES) throw new Problem("备份文件数量超过 16,384 个，请减少需备份的图片。");
            ByteArrayOutputStream bytes = new ByteArrayOutputStream();
            DataOutputStream out = new DataOutputStream(bytes);
            out.writeInt(files.length);
            for (File file : files) {
                checkRunning();
                check(file.isFile());
                add(root, file.getName(), file.length());
                byte[] name = file.getName().getBytes(StandardCharsets.US_ASCII);
                out.writeByte(name.length);
                out.write(name);
                out.writeInt(entries.get(entries.size() - 1).size);
            }
            check(ids.contains("manifest"));
            return bytes.toByteArray();
        }

        void decode(File root, byte[] bytes) throws IOException {
            DataInputStream in = new DataInputStream(new ByteArrayInputStream(bytes));
            int count = in.readInt();
            check(count > 0 && count <= MAX_ENTRIES);
            for (int i = 0; i < count; i++) {
                checkRunning();
                int n = in.readUnsignedByte();
                check(n > 0 && n <= 13);
                byte[] name = new byte[n];
                in.readFully(name);
                add(root, new String(name, StandardCharsets.US_ASCII), in.readInt());
            }
            check(in.read() == -1 && ids.contains("manifest"));
            if (root.getUsableSpace() < total + 16L * MIB)
                throw new Problem("手机空间不足，请先腾出空间再恢复。");
        }
    }

    private static boolean matches(byte[] b, int off, String ascii) {
        for (int i = 0; i < ascii.length(); i++)
            if ((b[off + i] & 255) != ascii.charAt(i)) return false;
        return true;
    }

    private static void checkType(String name, byte[] data, int n) throws Problem {
        if (name.endsWith(".json")) return; // The app validates the schema and referenced fields.
        if (name.endsWith(".jpg")) check(n >= 3 && matches(data, 0, "\u00ff\u00d8\u00ff"));
        else if (name.endsWith(".png")) check(n >= 8 && matches(data, 0, "\u0089PNG\r\n\u001a\n"));
        else check(n >= 12 && matches(data, 0, "RIFF") && matches(data, 8, "WEBP"));
    }

    static void write(File folder, OutputStream out, char[] password) throws IOException {
        try {
            Inventory files = new Inventory();
            byte[] index = files.encode(folder.getCanonicalFile());
            byte[] header = new byte[HEADER];
            new SecureRandom().nextBytes(header);
            System.arraycopy(MAGIC, 0, header, 0, MAGIC.length);
            header[MAGIC.length] = VERSION;
            Frames frames = new Frames(header, password);
            DataOutputStream dest = new DataOutputStream(out);
            dest.write(header);
            dest.writeInt(index.length);
            dest.write(frames.process(Cipher.ENCRYPT_MODE, INDEX, index.length, index));

            MessageDigest sha = MessageDigest.getInstance("SHA-256");
            ByteArrayOutputStream hashes = new ByteArrayOutputStream();
            byte[] buffer = new byte[BLOCK];
            for (Entry e : files.entries) {
                try (DataInputStream in = new DataInputStream(new FileInputStream(e.file))) {
                    for (int left = e.size; left > 0; left -= BLOCK) {
                        int n = Math.min(left, BLOCK);
                        in.readFully(buffer, 0, n);
                        if (left == e.size) checkType(e.file.getName(), buffer, n);
                        sha.update(buffer, 0, n);
                        dest.write(frames.process(Cipher.ENCRYPT_MODE, DATA, n, buffer));
                    }
                    check(in.read() == -1);
                    hashes.write(sha.digest());
                }
            }
            dest.write(frames.process(Cipher.ENCRYPT_MODE, END, hashes.size(), hashes.toByteArray()));
            dest.flush();
        } catch (Problem e) {
            throw e;
        } catch (GeneralSecurityException e) {
            throw new IOException("无法加密备份，请检查系统支持后重试。", e);
        } catch (IOException e) {
            throw new IOException("备份未写完，请检查原文件、手机空间和保存位置。", e);
        }
    }

    static void read(InputStream in, File emptyFolder, char[] password) throws IOException {
        List<File> created = new ArrayList<>();
        boolean complete = false;
        try {
            File root = emptyFolder.getCanonicalFile();
            String[] contents = root.list();
            if (contents == null || contents.length != 0) throw new Problem("恢复暂存区不可用，请重试。");
            DataInputStream source = new DataInputStream(in);
            byte[] header = new byte[HEADER];
            source.readFully(header);
            if (!MessageDigest.isEqual(MAGIC, Arrays.copyOf(header, MAGIC.length)))
                throw new Problem("请选择白璃的 .baili 备份文件。");
            if (header[MAGIC.length] != VERSION) throw new Problem("不支持此备份版本，请更新白璃后重试。");
            int length = source.readInt();
            check(length > 0 && length <= 4 + MAX_ENTRIES * (1 + 13 + 4));
            Frames frames = new Frames(header, password);
            Inventory files = new Inventory();
            files.decode(root, frames.open(source, INDEX, length, new byte[length + TAG_BYTES]));

            MessageDigest sha = MessageDigest.getInstance("SHA-256");
            ByteArrayOutputStream hashes = new ByteArrayOutputStream();
            byte[] buffer = new byte[BLOCK + TAG_BYTES];
            for (Entry e : files.entries) {
                check(e.file.createNewFile());
                created.add(e.file);
                try (FileOutputStream dest = new FileOutputStream(e.file)) {
                    for (int left = e.size; left > 0; left -= BLOCK) {
                        int n = Math.min(left, BLOCK);
                        byte[] data = frames.open(source, DATA, n, buffer);
                        if (left == e.size) checkType(e.file.getName(), data, n);
                        sha.update(data);
                        dest.write(data);
                    }
                    hashes.write(sha.digest());
                }
            }
            byte[] expected = frames.open(source, END, hashes.size(), new byte[hashes.size() + TAG_BYTES]);
            check(MessageDigest.isEqual(hashes.toByteArray(), expected) && source.read() == -1);
            complete = true;
        } catch (Problem e) {
            throw e;
        } catch (EOFException e) {
            throw new IOException("备份文件未写完或已损坏，请重新选择。", e);
        } catch (BadPaddingException e) {
            throw new IOException("备份口令不正确或文件已损坏。", e);
        } catch (GeneralSecurityException e) {
            throw new IOException("无法解密备份，请检查系统支持和文件完整性。", e);
        } catch (IOException e) {
            throw new IOException("无法读取或暂存备份，请检查文件和手机空间。", e);
        } finally {
            if (!complete) for (File file : created) file.delete();
        }
    }
}
