package cn.baili.mobile;

import com.google.zxing.BinaryBitmap;
import com.google.zxing.DecodeHintType;
import com.google.zxing.LuminanceSource;
import com.google.zxing.PlanarYUVLuminanceSource;
import com.google.zxing.ReaderException;
import com.google.zxing.common.GlobalHistogramBinarizer;
import com.google.zxing.common.HybridBinarizer;
import com.google.zxing.qrcode.QRCodeReader;
import java.util.Collections;
import org.json.JSONObject;

final class QrDecoder {
    private QrDecoder() {}

    static boolean isPairing(String text) {
        if (text == null || text.length() > 4096) return false;
        try {
            JSONObject qr = new JSONObject(text.trim());
            return qr.getInt("v") == 1 && qr.getString("url").startsWith("https://")
                    && qr.getString("pin").matches("[0-9a-f]{64}")
                    && qr.getString("code").matches("[A-Za-z0-9_-]{1,1024}");
        } catch (Exception notPairing) { return false; }
    }

    // The first width * height bytes are luminance for both NV21 and album images.
    static String decode(byte[] y, int width, int height) {
        if (y == null || width < 32 || height < 32 || y.length / width < height) return null;
        LuminanceSource full = new PlanarYUVLuminanceSource(y, width, height, 0, 0, width, height, false);
        int side = Math.min(width,height);
        LuminanceSource center = full.crop((width-side)/2,(height-side)/2,side,side);
        String text = read(center, true);
        if (text == null && width != height) text = read(full, true);
        if (text == null) text = read(full, false);
        // Averaging screen subpixels reduces moire on larger codes.
        if (text == null && side >= 480) {
            int w = width/2, h = height/2;
            byte[] reduced = new byte[w*h];
            for (int row=0; row<h; row++) {
                int pos = 2*row*width;
                for (int x=0; x<w; x++, pos+=2)
                    reduced[row*w+x]=(byte)(((y[pos]&255)+(y[pos+1]&255)
                            +(y[pos+width]&255)+(y[pos+width+1]&255))>>2);
            }
            text = read(new PlanarYUVLuminanceSource(reduced,w,h,0,0,w,h,false), true);
        }
        return text;
    }

    private static String read(LuminanceSource source, boolean adaptive) {
        try {
            BinaryBitmap bitmap = new BinaryBitmap(adaptive
                    ? new HybridBinarizer(source) : new GlobalHistogramBinarizer(source));
            return new QRCodeReader().decode(bitmap,
                    Collections.singletonMap(DecodeHintType.TRY_HARDER,Boolean.TRUE)).getText();
        } catch (ReaderException | IllegalArgumentException missing) { return null; }
    }
}
