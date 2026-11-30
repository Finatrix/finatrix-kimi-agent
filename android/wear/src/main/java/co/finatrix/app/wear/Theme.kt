package co.finatrix.app.wear

import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color
import androidx.wear.compose.material3.ColorScheme
import androidx.wear.compose.material3.MaterialTheme

// Colours from src/styles/tokens.css, as on the phone widget and the Apple Watch.
private val Gold = Color(0xFFD4AF37)
private val GoldDim = Color(0xFFB8962E)
private val OnGold = Color(0xFF0A0A0A)

@Composable
fun FinatriXTheme(content: @Composable () -> Unit) {
    MaterialTheme(
        colorScheme = ColorScheme().copy(primary = Gold, primaryDim = GoldDim, onPrimary = OnGold),
        content = content,
    )
}
