package co.finatrix.app.watch;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONException;

/**
 * `FxWatch` (src/native/watch.ts): the web layer's door to WatchBridge. The iOS
 * twin is ios/App/App/FxWatchPlugin.swift.
 *
 *   publish({ payload })  the app's WatchContext JSON, for the watch
 *   drain()               expenses from the watch not yet acknowledged
 *   ack({ ids })          these are saved: forget them and tell the watch
 *
 * The context is worked out by the app (src/tools/lib/watchData.ts) and expenses
 * are saved by it (src/tools/lib/watchInbox.ts); nothing here reads or changes one.
 */
@CapacitorPlugin(name = "FxWatch")
public class WatchPlugin extends Plugin {

    /** drain() waits on the system, so it keeps off the thread all plugins share. */
    private final ExecutorService worker = Executors.newSingleThreadExecutor();

    @Override
    public void load() {
        WatchBridge.inboxListener = () -> notifyListeners("watchExpenses", new JSObject());
    }

    @Override
    protected void handleOnDestroy() {
        WatchBridge.inboxListener = null;
        worker.shutdown();
    }

    @PluginMethod
    public void publish(PluginCall call) {
        String payload = call.getString("payload");
        if (payload == null) {
            call.reject("payload is required");
            return;
        }
        WatchBridge.publish(getContext(), payload);
        call.resolve();
    }

    @PluginMethod
    public void drain(PluginCall call) {
        worker.execute(() -> {
            WatchBridge.sweep(getContext());
            JSArray items = new JSArray();
            for (String json : WatchBridge.inbox(getContext())) items.put(json);
            JSObject result = new JSObject();
            result.put("items", items);
            call.resolve(result);
        });
    }

    @PluginMethod
    public void ack(PluginCall call) {
        JSArray array = call.getArray("ids");
        if (array == null) {
            call.reject("ids is required");
            return;
        }
        List<String> ids = new ArrayList<>();
        try {
            for (Object id : array.toList()) {
                if (id instanceof String) ids.add((String) id);
            }
        } catch (JSONException e) {
            call.reject("ids must be a list of strings");
            return;
        }
        WatchBridge.acknowledge(getContext(), ids);
        call.resolve();
    }
}
