package cn.baili.mobile;

import android.Manifest;
import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.ImageFormat;
import android.graphics.Matrix;
import android.graphics.Paint;
import android.graphics.SurfaceTexture;
import android.hardware.Camera;
import android.os.Bundle;
import android.os.SystemClock;
import android.view.Gravity;
import android.view.TextureView;
import android.view.View;
import android.widget.FrameLayout;
import android.widget.TextView;
import java.io.IOException;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

@SuppressWarnings("deprecation")
public final class ScanActivity extends Activity implements TextureView.SurfaceTextureListener {
    private static final int PERMISSION = 15;
    private static final String HINT = "对准电脑上的白璃配对码";
    private final ExecutorService decoder = Executors.newSingleThreadExecutor();
    private TextureView preview;
    private TextView hint;
    private Camera camera;
    private boolean resumed;
    private int displayWidth, displayHeight;

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(0xff100f1b);
        preview = new TextureView(this);
        preview.setSurfaceTextureListener(this);
        root.addView(preview);
        root.addView(new Finder());
        TextView title = label("连接电脑", 18);
        root.addView(title, new FrameLayout.LayoutParams(-2, dp(60), Gravity.TOP | Gravity.CENTER_HORIZONTAL));
        TextView back = label("返回", 16);
        back.setOnClickListener(v -> finish());
        root.addView(back, new FrameLayout.LayoutParams(dp(80), dp(60), Gravity.TOP | Gravity.START));
        TextView album = label("相册", 16);
        album.setOnClickListener(v -> {
            setResult(RESULT_FIRST_USER);
            finish();
        });
        root.addView(album, new FrameLayout.LayoutParams(dp(80), dp(60), Gravity.TOP | Gravity.END));
        hint = label(HINT, 15);
        hint.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        root.addView(hint, new FrameLayout.LayoutParams(-1, -2));
        root.addOnLayoutChangeListener((v,l,t,r,b,oldL,oldT,oldR,oldB) ->
            hint.setY(Math.min(b - t - hint.getHeight() - dp(8),
                    (b - t + frameSize(r - l, b - t)) / 2f + dp(24))));
        setContentView(root);
        if (checkSelfPermission(Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED)
            requestPermissions(new String[]{Manifest.permission.CAMERA}, PERMISSION);
    }

    private int dp(int value) {
        return Math.round(getResources().getDisplayMetrics().density * value);
    }

    private TextView label(String text, int size) {
        TextView view = new TextView(this);
        view.setText(text);
        view.setTextSize(size);
        view.setGravity(Gravity.CENTER);
        view.setTextColor(Color.WHITE);
        view.setShadowLayer(dp(4), 0, dp(1), Color.BLACK);
        return view;
    }

    private float frameSize(int width, int height) {
        return Math.min(dp(340), Math.min(width * .75f, height * .52f));
    }

    private final class Finder extends View {
        private final Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);
        Finder() { super(ScanActivity.this); }

        @Override protected void onDraw(Canvas canvas) {
            int w = getWidth(), h = getHeight();
            float side = frameSize(w, h), x = (w - side) / 2, y = (h - side) / 2;
            paint.setColor(0x9c0c081b);
            canvas.drawRect(0,0,w,y,paint);
            canvas.drawRect(0,y+side,w,h,paint);
            canvas.drawRect(0,y,x,y+side,paint);
            canvas.drawRect(x+side,y,w,y+side,paint);
            paint.setStrokeCap(Paint.Cap.ROUND);
            paint.setStrokeWidth(dp(4));
            paint.setColor(0xffe8d9ff);
            canvas.save();
            for (int i=0;i<4;i++) {
                canvas.drawLine(x,y,x+dp(26),y,paint);
                canvas.drawLine(x,y,x,y+dp(26),paint);
                canvas.rotate(90,w/2f,h/2f);
            }
            canvas.restore();
        }
    }

    @Override public void onRequestPermissionsResult(int request, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(request,permissions,results);
        if (request != PERMISSION) return;
        if (results.length == 0 || results[0] != PackageManager.PERMISSION_GRANTED)
            fail("未获相机权限。请在应用设置里允许使用相机，或从相册选择二维码。");
        else start();
    }

    @Override protected void onResume() { super.onResume(); resumed = true; start(); }
    @Override protected void onPause() { resumed = false; stop(); super.onPause(); }
    @Override protected void onDestroy() { decoder.shutdownNow(); super.onDestroy(); }
    @Override public boolean onSurfaceTextureDestroyed(SurfaceTexture s) { stop(); return true; }
    @Override public void onSurfaceTextureAvailable(SurfaceTexture s, int w, int h) { start(); }
    @Override public void onSurfaceTextureSizeChanged(SurfaceTexture s, int w, int h) { scale(); }
    @Override public void onSurfaceTextureUpdated(SurfaceTexture s) { }

    private void fail(String error) {
        if (isFinishing()) return;
        setResult(RESULT_CANCELED, new Intent().putExtra("error",error));
        finish();
    }

    private void stop() {
        Camera current = camera;
        camera = null;
        if (current == null) return;
        try {
            current.setPreviewCallbackWithBuffer(null);
            current.stopPreview();
        } catch (RuntimeException ignored) { }
        current.release();
    }

    private void start() {
        if (!resumed || isFinishing() || camera != null || !preview.isAvailable()
                || checkSelfPermission(Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) return;
        try {
            Camera.CameraInfo info = new Camera.CameraInfo();
            int id = 0, count = Camera.getNumberOfCameras();
            while (id < count) {
                Camera.getCameraInfo(id, info);
                if (info.facing == Camera.CameraInfo.CAMERA_FACING_BACK) break;
                id++;
            }
            if (id == count) {
                fail("未找到后置相机，请从相册选择二维码。");
                return;
            }
            camera = Camera.open(id);
            camera.setErrorCallback((error,source) -> {
                if (source == camera) fail("相机已中断，请重新扫码。");
            });
            Camera.Parameters params = camera.getParameters();
            Camera.Size best = params.getPreviewSize();
            for (Camera.Size option : params.getSupportedPreviewSizes()) {
                if (score(option) < score(best)) best = option;
            }
            params.setPreviewSize(best.width,best.height);
            params.setPreviewFormat(ImageFormat.NV21);
            List<String> modes = params.getSupportedFocusModes();
            for (String focus : new String[]{Camera.Parameters.FOCUS_MODE_CONTINUOUS_PICTURE,
                    Camera.Parameters.FOCUS_MODE_CONTINUOUS_VIDEO, Camera.Parameters.FOCUS_MODE_AUTO}) {
                if (modes != null && modes.contains(focus)) {
                    params.setFocusMode(focus);
                    break;
                }
            }
            camera.setParameters(params);
            Camera.Size size = camera.getParameters().getPreviewSize();
            int rotation = getWindowManager().getDefaultDisplay().getRotation() * 90;
            int degrees = (info.orientation - rotation + 360) % 360;
            camera.setDisplayOrientation(degrees);
            displayWidth = degrees % 180 == 0 ? size.width : size.height;
            displayHeight = degrees % 180 == 0 ? size.height : size.width;
            scale();
            camera.setPreviewTexture(preview.getSurfaceTexture());
            int width = size.width, height = size.height;
            camera.setPreviewCallbackWithBuffer((frame, source) -> scan(frame,source,width,height));
            camera.addCallbackBuffer(new byte[width * height * 3 / 2]);
            camera.startPreview();
            if (Camera.Parameters.FOCUS_MODE_AUTO.equals(params.getFocusMode())) focus(camera);
        } catch (IOException | RuntimeException error) {
            stop();
            fail("无法打开后置相机。请关闭其他占用相机的应用，或从相册选择二维码。");
        }
    }

    private static int score(Camera.Size size) {
        int w = Math.max(size.width, size.height), h = Math.min(size.width, size.height);
        return Math.abs(w - 1280) + Math.abs(h - 720) + (w < 1280 || h < 720 ? 1500 : 0);
    }

    private void scale() {
        float w = preview.getWidth(), h = preview.getHeight();
        if (displayWidth == 0 || w == 0 || h == 0) return;
        float scale = Math.max(w / displayWidth, h / displayHeight);
        Matrix matrix = new Matrix();
        matrix.setScale(displayWidth * scale / w, displayHeight * scale / h, w / 2, h / 2);
        preview.setTransform(matrix);
    }

    private void focus(Camera source) {
        if (source != camera || isFinishing()) return;
        try {
            source.cancelAutoFocus();
            source.autoFocus((ok, device) -> {});
        } catch (RuntimeException ignored) { }
        preview.postDelayed(() -> focus(source), 2000);
    }

    // A single callback buffer stays off the camera queue until decoding is done.
    private void scan(byte[] frame, Camera source, int width, int height) {
        if (source != camera || isFinishing()) return;
        if (frame == null || frame.length < width * height) {
            fail("相机画面无法读取，请改用相册识别。");
            return;
        }
        long next = SystemClock.uptimeMillis() + 160;
        decoder.execute(() -> {
            try {
                String raw = QrDecoder.decode(frame,width,height);
                if (raw != null && QrDecoder.isPairing(raw)) {
                    runOnUiThread(() -> {
                        if (source != camera || isFinishing()) return;
                        setResult(RESULT_OK, new Intent().putExtra("raw",raw));
                        finish();
                    });
                    return;
                }
                if (raw != null) runOnUiThread(() -> {
                    if (source == camera) hint.setText("请扫描白璃电脑端的配对码");
                });
            } catch (Exception ignored) { }
            runOnUiThread(() -> {
                if (source != camera || isFinishing()) return;
                preview.postDelayed(() -> {
                    if (source != camera || isFinishing()) return;
                    try { source.addCallbackBuffer(frame); }
                    catch (RuntimeException error) { fail("相机预览已中断，请重新扫码。"); }
                }, Math.max(0L,next - SystemClock.uptimeMillis()));
            });
        });
    }
}
