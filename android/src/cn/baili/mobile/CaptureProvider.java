package cn.baili.mobile;

import android.content.ContentProvider;
import android.content.ContentValues;
import android.content.Context;
import android.database.Cursor;
import android.database.MatrixCursor;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import android.provider.OpenableColumns;
import java.io.File;
import java.io.FileNotFoundException;
import java.io.IOException;
import java.util.UUID;

/** Exposes only a pre-created temporary JPEG to the camera via a single URI grant. */
public final class CaptureProvider extends ContentProvider {
    private static final String AUTHORITY = "cn.baili.mobile.capture";
    private static final String NAME = "[0-9a-f]{32}\\.jpg";

    private static File directory(Context context) {
        return new File(context.getCacheDir(), "captures");
    }

    static Uri prepare(Context context) throws IOException {
        File dir = directory(context);
        if (!dir.isDirectory() && !dir.mkdir()) throw new IOException();
        String name = UUID.randomUUID().toString().replace("-", "") + ".jpg";
        if (!new File(dir, name).createNewFile()) throw new IOException();
        return new Uri.Builder().scheme("content").authority(AUTHORITY).appendPath(name).build();
    }

    private static File file(Context context, Uri uri) {
        if (uri == null || !AUTHORITY.equals(uri.getAuthority()) || uri.getPathSegments().size() != 1)
            return null;
        String name = uri.getLastPathSegment();
        if (name == null || !name.matches(NAME)) return null;
        File f = new File(directory(context), name);
        return f.isFile() ? f : null;
    }

    static void discard(Context context, Uri uri) {
        File f = file(context, uri);
        if (f != null) f.delete();
    }

    @Override public boolean onCreate() {
        // This provider starts once per app process. Clear captures left after a process death.
        File[] stale = directory(getContext()).listFiles();
        if (stale != null) for (File f : stale) if (f.getName().matches(NAME)) f.delete();
        return true;
    }

    @Override public ParcelFileDescriptor openFile(Uri uri, String mode) throws FileNotFoundException {
        File f = file(getContext(), uri);
        if (f == null) throw new FileNotFoundException();
        return ParcelFileDescriptor.open(f, ParcelFileDescriptor.parseMode(mode) & ~ParcelFileDescriptor.MODE_CREATE);
    }

    @Override public String getType(Uri uri) {
        return file(getContext(), uri) == null ? null : "image/jpeg";
    }

    @Override public Cursor query(Uri uri, String[] projection, String selection, String[] args, String sort) {
        File f = file(getContext(), uri);
        String[] columns = projection != null ? projection
                : new String[]{OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE};
        MatrixCursor result = new MatrixCursor(columns, 1);
        if (f != null) {
            MatrixCursor.RowBuilder row = result.newRow();
            for (String key : columns) {
                if (OpenableColumns.DISPLAY_NAME.equals(key)) row.add(f.getName());
                else if (OpenableColumns.SIZE.equals(key)) row.add(f.length());
                else row.add(null);
            }
        }
        return result;
    }

    @Override public Uri insert(Uri uri, ContentValues values) { throw new UnsupportedOperationException(); }
    @Override public int update(Uri uri, ContentValues values, String where, String[] args) {
        throw new UnsupportedOperationException();
    }
    @Override public int delete(Uri uri, String where, String[] args) { throw new UnsupportedOperationException(); }
}
