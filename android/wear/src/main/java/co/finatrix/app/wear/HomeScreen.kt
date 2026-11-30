package co.finatrix.app.wear

import android.app.Activity
import android.app.RemoteInput
import android.content.ActivityNotFoundException
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.annotation.StringRes
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.wear.compose.foundation.lazy.TransformingLazyColumn
import androidx.wear.compose.foundation.lazy.rememberTransformingLazyColumnState
import androidx.wear.compose.material3.Button
import androidx.wear.compose.material3.FilledTonalButton
import androidx.wear.compose.material3.MaterialTheme
import androidx.wear.compose.material3.ScreenScaffold
import androidx.wear.compose.material3.Text
import androidx.wear.input.RemoteInputIntentHelper
import java.time.LocalDate

private const val SPOKEN_KEY = "fx_amount"

/** Today's safe-to-spend, one primary action (Add), and how many entries are waiting for the phone. */
@Composable
fun HomeScreen(
    context: WatchContext?,
    today: LocalDate,
    waiting: Int,
    onAdd: () -> Unit,
    onSaid: (Double) -> Unit,
) {
    val android = LocalContext.current
    // Same rule as the phone's home screen: the amount, unless Hide amounts is on.
    val shown = homeShown(context, today)
    val canAdd = !context?.categories.isNullOrEmpty()
    var problem by remember { mutableStateOf<Int?>(null) }

    val prompt = stringResource(R.string.say_amount_prompt)
    val voice = rememberLauncherForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
        if (result.resultCode == Activity.RESULT_OK) {
            val said = result.data?.let { RemoteInput.getResultsFromIntent(it) }?.getCharSequence(SPOKEN_KEY)
            // Shown on the keypad to correct before anything is saved.
            val value = said?.let { SpokenAmount.parse(it.toString()) }
            if (value != null) onSaid(value) else problem = R.string.no_amount_heard
        }
    }
    fun say() {
        problem = null
        val intent = RemoteInputIntentHelper.createActionRemoteInputIntent()
        RemoteInputIntentHelper.putRemoteInputsExtra(
            intent,
            listOf(RemoteInput.Builder(SPOKEN_KEY).setLabel(prompt).build()),
        )
        try {
            voice.launch(intent)
        } catch (_: ActivityNotFoundException) {
            problem = R.string.voice_unavailable
        }
    }

    val headline = when (shown) {
        is Shown.Amount -> shown.text
        is Shown.Hidden -> shown.mask
        Shown.NoBudget -> stringResource(R.string.set_budget)
        Shown.OpenPhone -> stringResource(if (context == null) R.string.app_name else R.string.open_phone)
    }
    @StringRes val detail = when (shown) {
        is Shown.Amount, is Shown.Hidden -> null
        Shown.NoBudget -> R.string.set_budget_detail
        Shown.OpenPhone -> if (context == null) R.string.connect_phone else R.string.refresh_phone
    }
    val spoken = shown.spoken(android)

    val list = rememberTransformingLazyColumnState()
    ScreenScaffold(scrollState = list) { padding ->
        TransformingLazyColumn(state = list, contentPadding = padding) {
            item {
                // The figure's spoken sentence says this already. Inset because the
                // round screen is narrow up here: large text wraps instead of clipping.
                Line(
                    stringResource(R.string.safe_today),
                    Modifier.padding(horizontal = 12.dp).clearAndSetSemantics {},
                )
            }
            item {
                Text(
                    headline,
                    style = MaterialTheme.typography.displaySmall,
                    color = MaterialTheme.colorScheme.primary,
                    textAlign = TextAlign.Center,
                    maxLines = 2,
                    modifier = Modifier.fillMaxWidth().semantics { contentDescription = spoken },
                )
            }
            if (detail != null) item { Line(stringResource(detail)) }
            item {
                Button(onClick = onAdd, enabled = canAdd, modifier = Modifier.fillMaxWidth()) {
                    Line(stringResource(R.string.add), color = false)
                }
            }
            item {
                FilledTonalButton(onClick = ::say, enabled = canAdd, modifier = Modifier.fillMaxWidth()) {
                    Line(stringResource(R.string.say_amount), color = false)
                }
            }
            problem?.let { message -> item { Line(stringResource(message), announce = true) } }
            if (waiting > 0) item { Line(pluralStringResource(R.plurals.waiting, waiting, waiting)) }
        }
    }
}
