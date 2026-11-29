package co.finatrix.app.watch;

import com.google.android.gms.wearable.DataEvent;
import com.google.android.gms.wearable.DataEventBuffer;
import com.google.android.gms.wearable.WearableListenerService;

/** Woken by the system when a watch adds an expense, whether or not the app is open. */
public class WatchListenerService extends WearableListenerService {

    @Override
    public void onDataChanged(DataEventBuffer events) {
        boolean added = false;
        for (DataEvent event : events) {
            if (event.getType() == DataEvent.TYPE_CHANGED) {
                added |= WatchBridge.receive(this, event.getDataItem());
            }
        }
        if (added) WatchBridge.notifyInbox();
    }
}
