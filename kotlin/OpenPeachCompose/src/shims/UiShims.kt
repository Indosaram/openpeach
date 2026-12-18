package androidx.compose.ui

import androidx.compose.ui.unit.Dp

/**
 * Clean-room `androidx.compose.ui` compatibility shims (`Modifier`, `Alignment`).
 */

open class Modifier(
    internal val delegate: openpeach.compose.Modifier = openpeach.compose.Modifier.Empty
) {
    fun toOpenPeach(): openpeach.compose.Modifier = delegate

    fun alpha(alpha: Float): Modifier = Modifier(delegate.alpha(alpha.toDouble()))

    fun clip(cornerRadius: Dp): Modifier = Modifier(delegate.cornerRadius(cornerRadius.value))

    fun background(hex: String): Modifier = Modifier(delegate.background(hex))

    companion object : Modifier(openpeach.compose.Modifier.Empty)
}

object Alignment {
    interface Horizontal
    interface Vertical

    object Start : Horizontal
    object CenterHorizontally : Horizontal
    object End : Horizontal

    object Top : Vertical
    object CenterVertically : Vertical
    object Bottom : Vertical

    object Center : Horizontal, Vertical
    object TopStart : Horizontal, Vertical
    object TopCenter : Horizontal, Vertical
    object TopEnd : Horizontal, Vertical
    object BottomStart : Horizontal, Vertical
    object BottomCenter : Horizontal, Vertical
    object BottomEnd : Horizontal, Vertical
}
