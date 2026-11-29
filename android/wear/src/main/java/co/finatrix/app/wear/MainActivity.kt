package co.finatrix.app.wear

import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.core.splashscreen.SplashScreen.Companion.installSplashScreen
import java.time.LocalDate

/** The one screen host: today's figure, then amount and category for a quick add. */
class MainActivity : ComponentActivity() {

    /** The watch's own day. Read again on every return, so yesterday's figure never lingers. */
    private var today by mutableStateOf(LocalDate.now())

    /** Set when the tile's Add opened the app; cleared once the keypad is up. */
    private var addRequested by mutableStateOf(false)

    override fun onCreate(savedInstanceState: Bundle?) {
        installSplashScreen()
        super.onCreate(savedInstanceState)
        if (savedInstanceState == null) {
            read(intent)
            // Anything the phone has not confirmed goes again; it ignores repeats.
            PhoneLink.resendWaiting(this)
        }
        val store = WatchStore(this)
        setContent {
            FinatriXTheme {
                FinatriXApp(store, today, addRequested, onAddHandled = { addRequested = false })
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        read(intent)
    }

    override fun onResume() {
        super.onResume()
        today = LocalDate.now()
        PhoneLink.refresh(this)
    }

    private fun read(intent: Intent?) {
        if (intent?.getStringExtra(EXTRA_SCREEN) == SCREEN_ADD) addRequested = true
    }

    companion object {
        const val EXTRA_SCREEN = "fx_screen"
        const val SCREEN_ADD = "add"
    }
}
