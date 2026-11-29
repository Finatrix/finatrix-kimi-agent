package co.finatrix.app.wear

import android.view.HapticFeedbackConstants
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.TextAutoSize
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.wear.compose.material3.MaterialTheme
import androidx.wear.compose.material3.ScreenScaffold
import androidx.wear.compose.material3.Text

private const val DELETE = '<'
private val KEYS = listOf("123", "456", "789", ".0$DELETE")

/**
 * The keypad. It fills the round screen without scrolling, so an amount is
 * never typed half out of view: the amount on top is the button that goes on to
 * the categories, and each key's touch area is its whole cell (about 41-47 x
 * 33 dp on the smallest watch, more on larger ones).
 */
@Composable
fun AmountScreen(
    symbol: String,
    entry: AmountEntry,
    onEdit: ((AmountEntry) -> AmountEntry) -> Unit,
    onNext: () -> Unit,
) {
    val view = LocalView.current
    val ready = entry.value != null
    val amount = symbol + entry.display
    val spoken =
        if (ready) stringResource(R.string.amount_next, amount) else stringResource(R.string.amount_empty)

    // No clock here: the amount needs the top of the screen.
    ScreenScaffold(timeText = {}) {
        BoxWithConstraints(Modifier.fillMaxSize()) {
            val side = maxHeight
            Column(
                Modifier.fillMaxSize().padding(top = side * 0.05f, bottom = side * 0.05f),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(2.dp),
            ) {
                val colors = MaterialTheme.colorScheme
                Box(
                    Modifier
                        .fillMaxWidth(0.62f)
                        .height(side * 0.19f)
                        .clip(CircleShape)
                        .background(if (ready) colors.primary else colors.surfaceContainerLow)
                        .clickable(enabled = ready, role = Role.Button, onClick = onNext)
                        .semantics { contentDescription = spoken },
                    contentAlignment = Alignment.Center,
                ) {
                    val style = MaterialTheme.typography.titleLarge
                    // Shrinks to fit: money is never printed cut off, however
                    // long the amount or large the user's text size.
                    BasicText(
                        if (ready) "$amount ›" else amount,
                        style = style.copy(
                            color = if (ready) colors.onPrimary else colors.onSurfaceVariant,
                            textAlign = TextAlign.Center,
                        ),
                        maxLines = 1,
                        autoSize = TextAutoSize.StepBased(minFontSize = 8.sp, maxFontSize = style.fontSize),
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 10.dp)
                            .clearAndSetSemantics {},
                    )
                }
                Column(Modifier.fillMaxWidth().weight(1f), horizontalAlignment = Alignment.CenterHorizontally) {
                    for (row in KEYS) {
                        // The bottom row sits where the round screen narrows.
                        val width = if (row == KEYS.last()) 0.64f else 0.74f
                        Row(Modifier.fillMaxWidth(width).weight(1f)) {
                            for (key in row) {
                                Key(key, Modifier.weight(1f).fillMaxHeight()) {
                                    view.performHapticFeedback(HapticFeedbackConstants.KEYBOARD_TAP)
                                    onEdit { if (key == DELETE) it.backspace() else it.press(key) }
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun Key(key: Char, modifier: Modifier, onClick: () -> Unit) {
    val name = when (key) {
        DELETE -> stringResource(R.string.key_delete)
        '.' -> stringResource(R.string.key_point)
        else -> key.toString()
    }
    Box(
        modifier
            .clip(CircleShape)
            .clickable(role = Role.Button, onClick = onClick)
            .semantics { contentDescription = name }
            .padding(1.dp)
            .background(MaterialTheme.colorScheme.surfaceContainer, CircleShape),
        contentAlignment = Alignment.Center,
    ) {
        Text(
            if (key == DELETE) "⌫" else key.toString(),
            style = MaterialTheme.typography.titleLarge,
            modifier = Modifier.clearAndSetSemantics {},
        )
    }
}
