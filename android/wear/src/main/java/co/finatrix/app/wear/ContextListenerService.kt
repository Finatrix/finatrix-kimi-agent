package co.finatrix.app.wear

import com.google.android.gms.wearable.DataEvent
import com.google.android.gms.wearable.DataEventBuffer
import com.google.android.gms.wearable.WearableListenerService

/** Woken by the system when the phone writes a new context, whether or not the app is open. */
class ContextListenerService : WearableListenerService() {
    override fun onDataChanged(events: DataEventBuffer) {
        for (event in events) {
            if (event.type == DataEvent.TYPE_CHANGED) {
                PhoneLink.apply(this, event.dataItem)
            } else if (event.type == DataEvent.TYPE_DELETED) {
                WatchStore(this).clearContext()
                refreshSurfaces(this)
                // Another phone's item may remain.
                PhoneLink.refresh(this)
            }
        }
    }
}
