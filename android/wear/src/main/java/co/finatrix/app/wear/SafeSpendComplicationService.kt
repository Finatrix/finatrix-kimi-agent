package co.finatrix.app.wear

import androidx.wear.watchface.complications.data.ComplicationData
import androidx.wear.watchface.complications.data.ComplicationType
import androidx.wear.watchface.complications.data.LongTextComplicationData
import androidx.wear.watchface.complications.data.PlainComplicationText
import androidx.wear.watchface.complications.data.ShortTextComplicationData
import androidx.wear.watchface.complications.datasource.ComplicationDataSourceService
import androidx.wear.watchface.complications.datasource.ComplicationDataTimeline
import androidx.wear.watchface.complications.datasource.ComplicationRequest
import androidx.wear.watchface.complications.datasource.TimeInterval
import androidx.wear.watchface.complications.datasource.TimelineEntry
import java.time.LocalDate
import java.time.ZoneId

/**
 * Today's safe-to-spend on the watch face. It prints what the phone wrote and
 * follows the lock-screen rule: a face is seen by anyone nearby, so the amount
 * shows only once the user has turned it on in the phone app, and never while
 * Hide amounts is on.
 *
 * One entry per day the phone wrote a figure for, so the face moves on at
 * midnight by itself; any other time reads as the default.
 */
class SafeSpendComplicationService : ComplicationDataSourceService() {

    override fun onComplicationRequest(request: ComplicationRequest, listener: ComplicationRequestListener) {
        val context = WatchStore(this).context()
        if (context == null) PhoneLink.refresh(this)
        val type = request.complicationType
        val default = data(type, glanceShown(context, NO_FIGURE_DAY))
        if (default == null) {
            listener.onComplicationData(null)
            return
        }
        val zone = ZoneId.systemDefault()
        val days = context?.widget?.days?.keys.orEmpty().mapNotNull { key ->
            val day = runCatching { LocalDate.parse(key) }.getOrNull() ?: return@mapNotNull null
            val shown = data(type, glanceShown(context, day)) ?: return@mapNotNull null
            val start = day.atStartOfDay(zone).toInstant()
            TimelineEntry(TimeInterval(start, day.plusDays(1).atStartOfDay(zone).toInstant()), shown)
        }
        listener.onComplicationDataTimeline(ComplicationDataTimeline(default, days))
    }

    /** The picker shows the mask, never a made-up figure. */
    override fun getPreviewData(type: ComplicationType): ComplicationData? =
        data(type, Shown.Hidden(getString(R.string.preview_mask)))

    private fun data(type: ComplicationType, shown: Shown): ComplicationData? {
        val spoken = plain(shown.spoken(this))
        val tap = openAppIntent(this)
        return when (type) {
            ComplicationType.SHORT_TEXT -> {
                val text = when (shown) {
                    // An amount too long for the slot is replaced, never cut off.
                    is Shown.Amount -> shown.text.takeIf(::fitsShortText) ?: getString(R.string.short_open)
                    is Shown.Hidden -> shown.mask.takeIf(::fitsShortText) ?: getString(R.string.short_mask)
                    Shown.NoBudget -> getString(R.string.short_budget)
                    Shown.OpenPhone -> getString(R.string.short_open)
                }
                ShortTextComplicationData.Builder(plain(text), spoken)
                    .setTitle(plain(getString(R.string.short_title)))
                    .setTapAction(tap)
                    .build()
            }
            ComplicationType.LONG_TEXT -> {
                val text = when (shown) {
                    is Shown.Amount -> shown.text
                    is Shown.Hidden -> shown.mask
                    Shown.NoBudget -> getString(R.string.set_budget)
                    Shown.OpenPhone -> getString(R.string.open_phone)
                }
                LongTextComplicationData.Builder(plain(text), spoken)
                    .setTitle(plain(getString(R.string.long_title)))
                    .setTapAction(tap)
                    .build()
            }
            else -> null
        }
    }

    private fun plain(text: String) = PlainComplicationText.Builder(text).build()

    private companion object {
        /** A day the phone can never have written a figure for: gives the "no entry today" state. */
        val NO_FIGURE_DAY: LocalDate = LocalDate.of(1970, 1, 1)
    }
}
