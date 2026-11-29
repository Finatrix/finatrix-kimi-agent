package co.finatrix.app.wear

import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.wear.compose.material3.MaterialTheme
import androidx.wear.compose.material3.Text

/**
 * One centred line of supporting text. [color] false keeps the surrounding
 * content colour (inside a button); [announce] reads it out when it appears.
 */
@Composable
fun Line(text: String, modifier: Modifier = Modifier, color: Boolean = true, announce: Boolean = false) {
    val spoken = if (announce) Modifier.semantics { liveRegion = LiveRegionMode.Polite } else Modifier
    Text(
        text,
        style = if (color) MaterialTheme.typography.bodySmall else MaterialTheme.typography.labelMedium,
        color = if (color) MaterialTheme.colorScheme.onSurfaceVariant else Color.Unspecified,
        textAlign = TextAlign.Center,
        modifier = modifier.fillMaxWidth().then(spoken),
    )
}
