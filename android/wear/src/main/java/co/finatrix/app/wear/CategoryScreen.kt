package co.finatrix.app.wear

import android.view.HapticFeedbackConstants
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.res.stringResource
import androidx.wear.compose.foundation.lazy.TransformingLazyColumn
import androidx.wear.compose.foundation.lazy.rememberTransformingLazyColumnState
import androidx.wear.compose.material3.AlertDialog
import androidx.wear.compose.material3.EdgeButton
import androidx.wear.compose.material3.FilledTonalButton
import androidx.wear.compose.material3.ListHeader
import androidx.wear.compose.material3.ScreenScaffold
import androidx.wear.compose.material3.Text

/**
 * The user's own most-used spending categories first (the phone orders them).
 * One tap saves. [onPick] returns false if the entry could not be kept.
 */
@Composable
fun CategoryScreen(
    symbol: String,
    amount: Double?,
    categories: List<WatchCategory>,
    onPick: (String) -> Boolean,
) {
    val view = LocalView.current
    // A second tap during the exit animation must not add a second expense.
    var saved by remember { mutableStateOf(false) }
    var full by remember { mutableStateOf(false) }

    val list = rememberTransformingLazyColumnState()
    ScreenScaffold(scrollState = list) { padding ->
        TransformingLazyColumn(state = list, contentPadding = padding) {
            item { ListHeader { Text(symbol + amount?.let(::formatAmount).orEmpty()) } }
            items(categories.size) { index ->
                val category = categories[index]
                FilledTonalButton(
                    onClick = {
                        if (!saved) {
                            saved = onPick(category.k)
                            full = !saved
                            view.performHapticFeedback(
                                if (saved) HapticFeedbackConstants.CONFIRM else HapticFeedbackConstants.REJECT,
                            )
                        }
                    },
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Text(category.l, maxLines = 2)
                }
            }
        }
    }

    AlertDialog(
        visible = full,
        onDismissRequest = { full = false },
        edgeButton = { EdgeButton(onClick = { full = false }) { Text(stringResource(R.string.ok)) } },
        title = { Text(stringResource(R.string.queue_full)) },
        text = { Text(stringResource(R.string.queue_full_detail)) },
    )
}
