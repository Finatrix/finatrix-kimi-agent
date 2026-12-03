package co.finatrix.app;

import android.app.Activity;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Matrix;
import android.media.ExifInterface;
import android.net.Uri;
import android.os.Environment;
import android.provider.MediaStore;
import android.util.Base64;
import androidx.activity.result.ActivityResult;
import androidx.core.content.FileProvider;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayOutputStream;
import java.io.File;

/**
 * The receipt camera (src/native/receiptCamera.ts).
 *
 * Why not the web view's own file input: Android may end FinatriX while the
 * camera app is in front. The web view's chooser callback dies with the
 * process, so the photo was lost. Started through startActivityForResult, the
 * call is kept in the saved instance state; after the restart Capacitor runs
 * {@link #photoResult} with the restored call and the page receives the photo
 * as an `appRestoredResult` event. The call's options carry only the photo's
 * path, so the saved state stays tiny.
 *
 * No camera permission is declared or needed: the system camera app takes the
 * picture and writes it to a file in this app's own Pictures folder, which is
 * what res/xml/file_paths.xml shares with it.
 */
@CapacitorPlugin(name = "FxReceiptCamera")
public class ReceiptCameraPlugin extends Plugin {
    /** Long enough to read a till receipt; small enough to cross the bridge quickly. */
    private static final int MAX_SIDE = 2048;

    @PluginMethod
    public void takePhoto(PluginCall call) {
        try {
            File dir = getContext().getExternalFilesDir(Environment.DIRECTORY_PICTURES);
            if (dir == null) throw new IllegalStateException("No pictures folder");
            File[] old = dir.listFiles((d, name) -> name.startsWith("receipt-"));
            if (old != null) for (File f : old) f.delete();
            File photo = new File(dir, "receipt-" + System.currentTimeMillis() + ".jpg");
            Uri uri = FileProvider.getUriForFile(getContext(), getContext().getPackageName() + ".fileprovider", photo);
            Intent intent = new Intent(MediaStore.ACTION_IMAGE_CAPTURE);
            intent.putExtra(MediaStore.EXTRA_OUTPUT, uri);
            intent.addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION | Intent.FLAG_GRANT_READ_URI_PERMISSION);
            // Kept in the call so a restored call still knows where the photo went.
            call.getData().put("path", photo.getAbsolutePath());
            startActivityForResult(call, intent, "photoResult");
        } catch (Exception error) {
            call.reject("The camera could not open.");
        }
    }

    @ActivityCallback
    private void photoResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        String path = call.getString("path");
        File photo = path == null ? null : new File(path);
        if (result.getResultCode() != Activity.RESULT_OK || photo == null || !photo.isFile() || photo.length() == 0) {
            if (photo != null) photo.delete();
            call.resolve(new JSObject());
            return;
        }
        execute(() -> {
            try {
                call.resolve(new JSObject().put("data", encode(photo)).put("mimeType", "image/jpeg"));
            } catch (Exception | OutOfMemoryError error) {
                call.reject("The photo could not be read. Please try again.");
            } finally {
                photo.delete();
            }
        });
    }

    /** Scaled down to {@link #MAX_SIDE}, turned upright, as JPEG, base64. */
    private static String encode(File photo) throws java.io.IOException {
        BitmapFactory.Options bounds = new BitmapFactory.Options();
        bounds.inJustDecodeBounds = true;
        BitmapFactory.decodeFile(photo.getAbsolutePath(), bounds);
        int sample = 1;
        while (Math.max(bounds.outWidth, bounds.outHeight) / (sample * 2) >= MAX_SIDE) sample *= 2;
        BitmapFactory.Options options = new BitmapFactory.Options();
        options.inSampleSize = sample;
        Bitmap bitmap = BitmapFactory.decodeFile(photo.getAbsolutePath(), options);
        if (bitmap == null) throw new IllegalStateException("Unreadable photo");
        // Cameras record "which way up" in EXIF rather than turning the pixels;
        // the re-encoded copy would lose it, so turn the pixels here.
        int degrees;
        switch (new ExifInterface(photo.getAbsolutePath()).getAttributeInt(ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL)) {
            case ExifInterface.ORIENTATION_ROTATE_90: degrees = 90; break;
            case ExifInterface.ORIENTATION_ROTATE_180: degrees = 180; break;
            case ExifInterface.ORIENTATION_ROTATE_270: degrees = 270; break;
            default: degrees = 0;
        }
        if (degrees != 0) {
            Matrix matrix = new Matrix();
            matrix.postRotate(degrees);
            Bitmap upright = Bitmap.createBitmap(bitmap, 0, 0, bitmap.getWidth(), bitmap.getHeight(), matrix, true);
            if (upright != bitmap) bitmap.recycle();
            bitmap = upright;
        }
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        bitmap.compress(Bitmap.CompressFormat.JPEG, 88, out);
        bitmap.recycle();
        return Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP);
    }
}
