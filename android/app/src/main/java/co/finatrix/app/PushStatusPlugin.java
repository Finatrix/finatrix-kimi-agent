package co.finatrix.app;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * Says whether this build has Firebase configured, for group notifications
 * (src/native/push.ts). Without it, asking the push plugin to register throws
 * "Default FirebaseApp is not initialized" and takes the app down, so the web
 * side asks here first and does nothing more when the answer is no.
 *
 * `google_app_id` is the string the google-services Gradle plugin generates
 * from android/app/google-services.json (app/build.gradle applies it only when
 * that file exists), and the one Firebase itself reads at start. Guide:
 * docs/PUSH.md.
 */
@CapacitorPlugin(name = "FxPush")
public class PushStatusPlugin extends Plugin {

    @PluginMethod
    public void status(PluginCall call) {
        int id = getContext().getResources().getIdentifier("google_app_id", "string", getContext().getPackageName());
        boolean configured = id != 0 && !getContext().getString(id).trim().isEmpty();
        call.resolve(new JSObject().put("configured", configured));
    }
}
