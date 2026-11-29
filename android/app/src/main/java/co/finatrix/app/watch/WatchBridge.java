package co.finatrix.app.watch;

import android.content.Context;
import android.content.SharedPreferences;
import android.net.Uri;
import com.google.android.gms.tasks.Tasks;
import com.google.android.gms.wearable.DataClient;
import com.google.android.gms.wearable.DataItem;
import com.google.android.gms.wearable.DataItemBuffer;
import com.google.android.gms.wearable.DataMapItem;
import com.google.android.gms.wearable.PutDataMapRequest;
import com.google.android.gms.wearable.Wearable;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * The phone's end of the Wear OS link (docs/WATCH.md); the iPhone twin is
 * ios/App/App/WatchBridge.swift.
 *
 * A watch can wake the app's process to deliver an expense when no screen is
 * running, so this holds its state in SharedPreferences rather than in the
 * Capacitor plugin. It does three things and no maths:
 *
 *  1. Keeps expenses from the watch in an inbox (by id) until the web layer has
 *     saved them through the app's own path and acknowledged them.
 *  2. Remembers the ids it was told were saved and sends them to the watch with
 *     the latest context, so the watch can drop them.
 *  3. Sends the context JSON the app worked out (WatchContext) to the watch.
 *
 * It never reads or edits an amount. Without Google Play services or a watch,
 * every Data Layer call fails quietly and nothing else changes.
 *
 * Both preference files are left out of cloud backup (res/xml/).
 */
final class WatchBridge {

    private static final String STATE = "fx_watch";
    private static final String KEY_CONTEXT = "context";
    private static final String KEY_ACKED = "acked";
    /** id to expense JSON. */
    private static final String INBOX = "fx_watch_inbox";
    /** Long enough for a slow first connection; the entries are picked up next time otherwise. */
    private static final long SWEEP_SECONDS = 5;

    private static final Object LOCK = new Object();

    /** Set while the web layer is running, to hear about new entries. */
    static volatile Runnable inboxListener;

    static void publish(Context context, String contextJson) {
        synchronized (LOCK) {
            state(context).edit().putString(KEY_CONTEXT, contextJson).apply();
        }
        push(context);
    }

    static List<String> inbox(Context context) {
        synchronized (LOCK) {
            Map<String, String> sorted = new TreeMap<>();
            for (Map.Entry<String, ?> e : entries(context).getAll().entrySet()) {
                if (e.getValue() instanceof String) sorted.put(e.getKey(), (String) e.getValue());
            }
            return new ArrayList<>(sorted.values());
        }
    }

    /** One data item from a watch. True if the inbox now holds it. The same entry twice is one entry. */
    static boolean receive(Context context, DataItem item) {
        String path = item.getUri().getPath();
        if (path == null || !path.startsWith(WatchPaths.EXPENSE_PREFIX)) return false;
        String pathId = path.substring(WatchPaths.EXPENSE_PREFIX.length());
        String json = DataMapItem.fromDataItem(item).getDataMap().getString(WatchPaths.KEY_EXPENSE);
        if (json == null) return false;
        String id;
        try {
            id = new JSONObject(json).optString("id", null);
        } catch (JSONException e) {
            return false;
        }
        if (!WatchInbox.accepts(pathId, id)) return false;
        synchronized (LOCK) {
            if (acked(context).contains(id)) {
                // Already saved, and the watch evidently has not heard: say so again.
                delete(context, id);
                push(context);
                return false;
            }
            SharedPreferences inbox = entries(context);
            if (!WatchInbox.hasRoom(inbox.getAll().size(), inbox.contains(id))) return false;
            // commit: the process may be stopped as soon as the listener returns.
            return inbox.edit().putString(id, json).commit();
        }
    }

    /**
     * Takes in every expense item the system is holding, including any that
     * arrived while no listener ran (the app was just installed, or an earlier
     * delivery failed). Blocks: call off the main thread.
     */
    static void sweep(Context context) {
        Uri prefix = new Uri.Builder().scheme("wear").path(WatchPaths.EXPENSE_PREFIX).build();
        try {
            DataItemBuffer items = Tasks.await(
                Wearable.getDataClient(context).getDataItems(prefix, DataClient.FILTER_PREFIX),
                SWEEP_SECONDS, TimeUnit.SECONDS);
            try {
                for (DataItem item : items) receive(context, item);
            } finally {
                items.release();
            }
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        } catch (ExecutionException | TimeoutException e) {
            // No Play services or no Wear support on this phone: nothing to collect.
        }
    }

    static void acknowledge(Context context, List<String> ids) {
        synchronized (LOCK) {
            SharedPreferences.Editor inbox = entries(context).edit();
            for (String id : ids) inbox.remove(id);
            inbox.commit();
            state(context).edit()
                .putString(KEY_ACKED, WatchInbox.writeIds(WatchInbox.acknowledge(acked(context), ids)))
                .commit();
        }
        push(context);
        for (String id : ids) {
            if (WatchInbox.accepts(id, id)) delete(context, id);
        }
    }

    static void notifyInbox() {
        Runnable listener = inboxListener;
        if (listener != null) listener.run();
    }

    /** Latest context plus the acknowledged ids. The time makes every write a change, so it is delivered. */
    private static void push(Context context) {
        PutDataMapRequest request = PutDataMapRequest.create(WatchPaths.CONTEXT);
        synchronized (LOCK) {
            String json = state(context).getString(KEY_CONTEXT, null);
            if (json != null) request.getDataMap().putString(WatchPaths.KEY_CONTEXT, json);
            request.getDataMap().putStringArrayList(WatchPaths.KEY_ACKED, new ArrayList<>(acked(context)));
        }
        request.getDataMap().putLong(WatchPaths.KEY_SENT, System.currentTimeMillis());
        // A failure (no Wear support here) needs nothing: the next publish tries again.
        Wearable.getDataClient(context).putDataItem(request.asPutDataRequest().setUrgent());
    }

    /** No host in the URI: the item is removed whichever watch wrote it. */
    private static void delete(Context context, String id) {
        Uri uri = new Uri.Builder().scheme("wear").path(WatchPaths.EXPENSE_PREFIX + id).build();
        Wearable.getDataClient(context).deleteDataItems(uri);
    }

    private static List<String> acked(Context context) {
        return WatchInbox.readIds(state(context).getString(KEY_ACKED, null));
    }

    private static SharedPreferences state(Context context) {
        return context.getSharedPreferences(STATE, Context.MODE_PRIVATE);
    }

    private static SharedPreferences entries(Context context) {
        return context.getSharedPreferences(INBOX, Context.MODE_PRIVATE);
    }

    private WatchBridge() {}
}
