package co.finatrix.app.wear

import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import androidx.wear.tiles.TileService
import androidx.wear.watchface.complications.datasource.ComplicationDataSourceUpdateRequester

/** Asks the system to redraw the tile and any watch face carrying the complication. */
fun refreshSurfaces(context: Context) {
    // The tile update binds to a system service, which Android refuses (and
    // crashes the app) on the context a broadcast receiver is handed.
    val app = context.applicationContext
    TileService.getUpdater(app).requestUpdate(SafeSpendTileService::class.java)
    ComplicationDataSourceUpdateRequester
        .create(app, ComponentName(app, SafeSpendComplicationService::class.java))
        .requestUpdateAll()
}

/** Tapping the complication opens the app. */
fun openAppIntent(context: Context): PendingIntent = PendingIntent.getActivity(
    context,
    0,
    Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
    PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
)

/** The sentence a screen reader says for a figure. */
fun Shown.spoken(context: Context): String = when (this) {
    is Shown.Amount -> context.getString(R.string.safe_today_amount, text)
    is Shown.Hidden -> context.getString(R.string.safe_today_hidden)
    Shown.NoBudget -> context.getString(R.string.spoken_no_budget)
    Shown.OpenPhone -> context.getString(R.string.spoken_open_phone)
}

/** The day a figure belongs to is the watch's own: redraw when its clock or time zone changes. */
class ClockChangeReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action == Intent.ACTION_TIME_CHANGED || intent.action == Intent.ACTION_TIMEZONE_CHANGED) {
            refreshSurfaces(context)
        }
    }
}
