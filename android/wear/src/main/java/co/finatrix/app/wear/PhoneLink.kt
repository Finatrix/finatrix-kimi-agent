package co.finatrix.app.wear

import android.content.Context
import android.net.Uri
import co.finatrix.app.watch.WatchPaths
import com.google.android.gms.wearable.DataClient
import com.google.android.gms.wearable.DataItem
import com.google.android.gms.wearable.DataMapItem
import com.google.android.gms.wearable.PutDataMapRequest
import com.google.android.gms.wearable.Wearable

/**
 * The watch's link to the phone app over the Wearable Data Layer (docs/WATCH.md).
 *
 * Up: each quick add becomes one data item named after its id. The system keeps
 * it and delivers it whenever the phone can be reached, even hours later. The
 * entry stays in the watch's queue until the phone lists its id as taken in; at
 * each launch anything still waiting is put again. The same item twice is one
 * item, and the phone ignores an id it already has.
 *
 * Down: the phone keeps one item holding the latest context and those ids.
 */
object PhoneLink {

    fun send(context: Context, entry: PendingExpense) {
        val request = PutDataMapRequest.create(WatchPaths.EXPENSE_PREFIX + entry.id)
        request.dataMap.putString(WatchPaths.KEY_EXPENSE, entry.toJson())
        // A failure needs nothing here: the entry is still queued and goes again at the next launch.
        Wearable.getDataClient(context).putDataItem(request.asPutDataRequest().setUrgent())
    }

    fun resendWaiting(context: Context) {
        WatchStore(context).queue().items.forEach { send(context, it) }
    }

    /** Takes in the phone's context item and, if the figures changed, redraws the tile and watch face. */
    fun apply(context: Context, item: DataItem) {
        if (item.uri.path != WatchPaths.CONTEXT) return
        val map = DataMapItem.fromDataItem(item).dataMap
        val changed = WatchStore(context).apply(
            map.getString(WatchPaths.KEY_CONTEXT),
            map.getStringArrayList(WatchPaths.KEY_ACKED).orEmpty(),
        )
        // Only on a change: the tile and complication call refresh() while they
        // have nothing to show, so redrawing regardless would loop.
        if (changed) refreshSurfaces(context)
    }

    /**
     * Reads the context the system already holds: it is there even if it arrived
     * before this app was installed, when no listener ran.
     */
    fun refresh(context: Context) {
        val app = context.applicationContext
        val uri = Uri.Builder().scheme("wear").path(WatchPaths.CONTEXT).build()
        Wearable.getDataClient(app).getDataItems(uri, DataClient.FILTER_LITERAL).addOnSuccessListener { items ->
            try {
                // One per phone that has ever written it; the newest wins.
                items.maxByOrNull { DataMapItem.fromDataItem(it).dataMap.getLong(WatchPaths.KEY_SENT) }
                    ?.let { apply(app, it) }
            } finally {
                items.release()
            }
        }
    }
}
