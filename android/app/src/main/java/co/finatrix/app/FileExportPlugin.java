package co.finatrix.app;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.net.Uri;
import android.provider.DocumentsContract;
import android.util.Base64;
import androidx.activity.result.ActivityResult;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Writes only to a destination the user chooses; no storage permission is needed.
 *
 * The bytes are staged in the app's cache before the picker opens and the
 * base64 is dropped from the call. Capacitor keeps the call's options in the
 * saved instance state while the picker is in front (Bridge.saveInstanceState),
 * and a report of a few hundred KB there exceeded Android's 1 MB Binder limit:
 * TransactionTooLargeException, a crash as the picker opened. Staged on disk,
 * the export also survives Android ending the app while the picker is open:
 * the restored call finds the file and finishes the save.
 */
@CapacitorPlugin(name = "FxFileExport")
public class FileExportPlugin extends Plugin {
    private static final String STAGE_DIR = "exports";
    private final AtomicBoolean exportPending = new AtomicBoolean(false);

    @PluginMethod
    public void saveFile(PluginCall call) {
        String data = call.getString("data");
        String filename = call.getString("filename", "finatrix-export");
        String mimeType = call.getString("mimeType", "application/octet-stream");
        if (data == null || filename.isEmpty() || filename.contains("/") || filename.contains("\\")) {
            call.reject("Invalid export file.");
            return;
        }
        if (!exportPending.compareAndSet(false, true)) {
            call.reject("Finish the current export before starting another.");
            return;
        }
        File staged = null;
        try {
            File dir = new File(getContext().getCacheDir(), STAGE_DIR);
            if (!dir.isDirectory() && !dir.mkdirs()) throw new IOException("No cache folder");
            File[] old = dir.listFiles();
            if (old != null) for (File f : old) f.delete();
            staged = new File(dir, UUID.randomUUID().toString());
            try (FileOutputStream out = new FileOutputStream(staged)) {
                out.write(Base64.decode(data, Base64.DEFAULT));
            }
            call.getData().remove("data");
            call.getData().put("staged", staged.getAbsolutePath());
            Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
            intent.addCategory(Intent.CATEGORY_OPENABLE);
            intent.setType(mimeType.isEmpty() ? "application/octet-stream" : mimeType);
            intent.putExtra(Intent.EXTRA_TITLE, filename);
            startActivityForResult(call, intent, "saveFileResult");
        } catch (Exception | OutOfMemoryError error) {
            if (staged != null) staged.delete();
            exportPending.set(false);
            call.reject(error instanceof ActivityNotFoundException
                ? "This phone has no app to save files with."
                : "Could not prepare the file. Please try again.");
        }
    }

    @ActivityCallback
    private void saveFileResult(PluginCall call, ActivityResult result) {
        Uri destination = result.getData() == null ? null : result.getData().getData();
        if (call == null) {
            // Nothing left to write (the call was lost with the app): remove the
            // empty document the picker already created, rather than leave it.
            exportPending.set(false);
            if (result.getResultCode() == Activity.RESULT_OK && destination != null) deleteQuietly(destination);
            return;
        }
        String stagedPath = call.getString("staged");
        File staged = stagedPath == null ? null : new File(stagedPath);
        if (result.getResultCode() != Activity.RESULT_OK || destination == null) {
            if (staged != null) staged.delete();
            exportPending.set(false);
            call.resolve(new JSObject().put("saved", false));
            return;
        }
        // Providers can write to local storage or a cloud drive. Keep that I/O
        // off the main thread so a slow provider never freezes the app.
        execute(() -> {
            boolean written = false;
            try (OutputStream stream = getContext().getContentResolver().openOutputStream(destination, "wt")) {
                if (stream == null || staged == null || !staged.isFile()) throw new IOException("Nothing to write");
                try (FileInputStream in = new FileInputStream(staged)) {
                    byte[] buffer = new byte[64 * 1024];
                    for (int n; (n = in.read(buffer)) != -1; ) stream.write(buffer, 0, n);
                }
                stream.flush();
                written = true;
            } catch (Exception error) {
                deleteQuietly(destination);
            } finally {
                if (staged != null) staged.delete();
                exportPending.set(false);
            }
            if (written) call.resolve(new JSObject().put("saved", true));
            else call.reject("Could not save the file. Please choose another location and try again.");
        });
    }

    private void deleteQuietly(Uri document) {
        try {
            DocumentsContract.deleteDocument(getContext().getContentResolver(), document);
        } catch (Exception ignored) {
            // The provider may not allow deletes; an empty file is the worst case.
        }
    }
}
