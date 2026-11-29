package co.finatrix.app.wear

import androidx.concurrent.futures.CallbackToFutureAdapter
import androidx.wear.protolayout.ActionBuilders
import androidx.wear.protolayout.LayoutElementBuilders
import androidx.wear.protolayout.ResourceBuilders
import androidx.wear.protolayout.TimelineBuilders
import androidx.wear.protolayout.material3.ColorScheme
import androidx.wear.protolayout.material3.Typography
import androidx.wear.protolayout.material3.materialScope
import androidx.wear.protolayout.material3.primaryLayout
import androidx.wear.protolayout.material3.text
import androidx.wear.protolayout.material3.textEdgeButton
import androidx.wear.protolayout.modifiers.LayoutModifier
import androidx.wear.protolayout.modifiers.clickable
import androidx.wear.protolayout.modifiers.contentDescription
import androidx.wear.protolayout.types.argb
import androidx.wear.protolayout.types.layoutString
import androidx.wear.tiles.RequestBuilders
import androidx.wear.tiles.TileBuilders
import androidx.wear.tiles.TileService
import com.google.common.util.concurrent.ListenableFuture
import java.time.LocalDate
import java.time.ZoneId

/**
 * The FinatriX tile: today's safe-to-spend and an Add button. A tile is a swipe
 * from the watch face and stays on screen for anyone nearby to read, so it
 * follows the same rule as the complication (the lock-screen rule).
 */
class SafeSpendTileService : TileService() {

    override fun onTileRequest(requestParams: RequestBuilders.TileRequest): ListenableFuture<TileBuilders.Tile> =
        immediate(tile(requestParams))

    override fun onTileResourcesRequest(
        requestParams: RequestBuilders.ResourcesRequest,
    ): ListenableFuture<ResourceBuilders.Resources> =
        immediate(ResourceBuilders.Resources.Builder().setVersion(RESOURCES_VERSION).build())

    private fun tile(request: RequestBuilders.TileRequest): TileBuilders.Tile {
        val context = WatchStore(this).context()
        if (context == null) PhoneLink.refresh(this)
        val canAdd = !context?.categories.isNullOrEmpty()
        val zone = ZoneId.systemDefault()

        // The default covers any day without a figure; one dated entry per day with one.
        val timeline = TimelineBuilders.Timeline.Builder().addTimelineEntry(
            TimelineBuilders.TimelineEntry.Builder()
                .setLayout(layout(request, glanceShown(context, NO_FIGURE_DAY), canAdd))
                .build(),
        )
        for (key in context?.widget?.days?.keys.orEmpty()) {
            val day = runCatching { LocalDate.parse(key) }.getOrNull() ?: continue
            timeline.addTimelineEntry(
                TimelineBuilders.TimelineEntry.Builder()
                    .setValidity(
                        TimelineBuilders.TimeInterval.Builder()
                            .setStartMillis(day.atStartOfDay(zone).toInstant().toEpochMilli())
                            .setEndMillis(day.plusDays(1).atStartOfDay(zone).toInstant().toEpochMilli())
                            .build(),
                    )
                    .setLayout(layout(request, glanceShown(context, day), canAdd))
                    .build(),
            )
        }
        return TileBuilders.Tile.Builder()
            .setResourcesVersion(RESOURCES_VERSION)
            .setTileTimeline(timeline.build())
            .build()
    }

    private fun layout(
        request: RequestBuilders.TileRequest,
        shown: Shown,
        canAdd: Boolean,
    ): LayoutElementBuilders.Layout {
        val headline = when (shown) {
            is Shown.Amount -> shown.text
            is Shown.Hidden -> shown.mask
            Shown.NoBudget -> getString(R.string.set_budget)
            Shown.OpenPhone -> getString(R.string.open_phone)
        }
        val isFigure = shown is Shown.Amount || shown is Shown.Hidden
        val open = clickable(action = launch(addScreen = canAdd), id = if (canAdd) "add" else "open")
        val root = materialScope(
            context = this,
            deviceConfiguration = request.deviceConfiguration,
            allowDynamicTheme = false,
            defaultColorScheme = ColorScheme(primary = GOLD.argb, onPrimary = ON_GOLD.argb),
        ) {
            primaryLayout(
                titleSlot = { text(getString(R.string.long_title).layoutString) },
                mainSlot = {
                    text(
                        headline.layoutString,
                        typography = if (isFigure) Typography.DISPLAY_SMALL else Typography.TITLE_MEDIUM,
                        color = colorScheme.primary,
                        maxLines = 2,
                        modifier = LayoutModifier.contentDescription(shown.spoken(this@SafeSpendTileService)),
                    )
                },
                bottomSlot = {
                    textEdgeButton(
                        onClick = open,
                        modifier = LayoutModifier.contentDescription(
                            getString(if (canAdd) R.string.add_expense else R.string.open_app),
                        ),
                        labelContent = {
                            text(getString(if (canAdd) R.string.add else R.string.short_open).layoutString)
                        },
                    )
                },
            )
        }
        return LayoutElementBuilders.Layout.Builder().setRoot(root).build()
    }

    private fun launch(addScreen: Boolean): ActionBuilders.LaunchAction {
        val activity = ActionBuilders.AndroidActivity.Builder()
            .setPackageName(packageName)
            .setClassName(MainActivity::class.java.name)
        if (addScreen) {
            activity.addKeyToExtraMapping(
                MainActivity.EXTRA_SCREEN,
                ActionBuilders.AndroidStringExtra.Builder().setValue(MainActivity.SCREEN_ADD).build(),
            )
        }
        return ActionBuilders.LaunchAction.Builder().setAndroidActivity(activity.build()).build()
    }

    private fun <T : Any> immediate(value: T): ListenableFuture<T> =
        CallbackToFutureAdapter.getFuture { completer ->
            completer.set(value)
            "fx-tile"
        }

    private companion object {
        const val RESOURCES_VERSION = "1"
        val NO_FIGURE_DAY: LocalDate = LocalDate.of(1970, 1, 1)
        // src/styles/tokens.css, as in Theme.kt.
        const val GOLD = 0xFFD4AF37.toInt()
        const val ON_GOLD = 0xFF0A0A0A.toInt()
    }
}
