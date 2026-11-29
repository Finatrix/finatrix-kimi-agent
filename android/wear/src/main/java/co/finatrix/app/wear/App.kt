package co.finatrix.app.wear

import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalContext
import androidx.wear.compose.material3.AppScaffold
import androidx.wear.compose.navigation.SwipeDismissableNavHost
import androidx.wear.compose.navigation.composable
import androidx.wear.compose.navigation.rememberSwipeDismissableNavController
import java.time.LocalDate

private const val HOME = "home"
private const val AMOUNT = "amount"
private const val CATEGORY = "category"

/**
 * Three screens, swipe to go back: today's figure, the amount, the category.
 * What the phone sent is re-read whenever it changes on disk.
 */
@Composable
fun FinatriXApp(store: WatchStore, today: LocalDate, addRequested: Boolean, onAddHandled: () -> Unit) {
    var context by remember { mutableStateOf(store.context()) }
    var waiting by remember { mutableStateOf(store.queue().items.size) }
    DisposableEffect(store) {
        fun read() {
            context = store.context()
            waiting = store.queue().items.size
        }
        val stop = store.observe(::read)
        read() // anything written between the first read and now
        onDispose { stop() }
    }
    var typed by rememberSaveable { mutableStateOf("") }
    val android = LocalContext.current
    val nav = rememberSwipeDismissableNavController()
    val canAdd = !context?.categories.isNullOrEmpty()

    fun openKeypad(prefilled: String) {
        typed = prefilled
        nav.popBackStack(HOME, false)
        nav.navigate(AMOUNT)
    }

    AppScaffold {
        SwipeDismissableNavHost(navController = nav, startDestination = HOME) {
            composable(HOME) {
                HomeScreen(
                    context = context,
                    today = today,
                    waiting = waiting,
                    onAdd = { openKeypad("") },
                    onSaid = { openKeypad(AmountEntry.of(it).text) },
                )
            }
            composable(AMOUNT) {
                AmountScreen(
                    symbol = context?.symbol.orEmpty(),
                    entry = AmountEntry(typed),
                    // Applied to the latest text, so two quick taps both count.
                    onEdit = { edit -> typed = edit(AmountEntry(typed)).text },
                    onNext = { nav.navigate(CATEGORY) },
                )
            }
            composable(CATEGORY) {
                // Held for the screen's life, so clearing the keypad after saving does not blank it mid-exit.
                val amount = remember { AmountEntry(typed).value }
                CategoryScreen(
                    symbol = context?.symbol.orEmpty(),
                    amount = amount,
                    categories = context?.categories.orEmpty(),
                    onPick = { category ->
                        val entry = amount?.let { store.add(it, category) }
                        if (entry != null) {
                            PhoneLink.send(android, entry)
                            typed = ""
                            nav.popBackStack(HOME, false)
                        }
                        entry != null
                    },
                )
            }
        }
    }

    LaunchedEffect(addRequested) {
        if (addRequested) {
            if (canAdd) openKeypad("")
            onAddHandled()
        }
    }
}
