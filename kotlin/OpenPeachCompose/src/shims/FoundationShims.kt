package androidx.compose.foundation

import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.Painter
import androidx.compose.ui.unit.Dp
import openpeach.compose.CompositionContext

/**
 * Clean-room `androidx.compose.foundation` compatibility shims.
 */

fun Modifier.background(color: Color): Modifier =
    if (color.isSpecified) Modifier(this.toOpenPeach().background(color.hex)) else this

fun Modifier.clickable(enabled: Boolean = true, onClick: () -> Unit): Modifier =
    if (enabled) Modifier(this.toOpenPeach().clickable(onClick)) else this

fun Modifier.border(width: Dp, color: Color): Modifier =
    if (color.isSpecified) Modifier(this.toOpenPeach().border(width.value, color.hex)) else this

@Composable
fun Image(
    painter: Painter,
    contentDescription: String?,
    modifier: Modifier = Modifier
) {
    CompositionContext.requireScope().Image(
        src = painter.resourcePath,
        contentDescription = contentDescription,
        modifier = modifier.toOpenPeach()
    )
}
