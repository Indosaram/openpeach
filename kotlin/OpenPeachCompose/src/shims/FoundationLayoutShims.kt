package androidx.compose.foundation.layout

import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.Dp
import openpeach.compose.CompositionContext

/**
 * Clean-room `androidx.compose.foundation.layout` compatibility shims
 * (`Column`, `Row`, `Box`, `Spacer`, `Arrangement`, layout `Modifier` extensions).
 */

object Arrangement {
    open class Vertical(val spacingDp: Double? = null, val justify: String? = null)
    open class Horizontal(val spacingDp: Double? = null, val justify: String? = null)
    open class HorizontalOrVertical(val spacingDp: Double? = null, val justify: String? = null)

    val Top = Vertical(justify = "flex-start")
    val Bottom = Vertical(justify = "flex-end")
    val Start = Horizontal(justify = "flex-start")
    val End = Horizontal(justify = "flex-end")
    val Center = HorizontalOrVertical(justify = "center")
    val SpaceBetween = HorizontalOrVertical(justify = "space-between")
    val SpaceAround = HorizontalOrVertical(justify = "space-around")
    val SpaceEvenly = HorizontalOrVertical(justify = "space-evenly")

    fun spacedBy(space: Dp): HorizontalOrVertical = HorizontalOrVertical(spacingDp = space.value)
}

fun Modifier.padding(all: Dp): Modifier =
    Modifier(this.toOpenPeach().padding(all.value))

fun Modifier.padding(horizontal: Dp = Dp(0.0), vertical: Dp = Dp(0.0)): Modifier =
    Modifier(
        this.toOpenPeach().padding(
            horizontal = if (horizontal.value != 0.0) horizontal.value else null,
            vertical = if (vertical.value != 0.0) vertical.value else null
        )
    )

fun Modifier.width(width: Dp): Modifier =
    Modifier(this.toOpenPeach().width(width.value))

fun Modifier.height(height: Dp): Modifier =
    Modifier(this.toOpenPeach().height(height.value))

fun Modifier.size(size: Dp): Modifier =
    Modifier(this.toOpenPeach().size(size.value))

fun Modifier.size(width: Dp, height: Dp): Modifier =
    Modifier(this.toOpenPeach().size(width.value, height.value))

fun Modifier.fillMaxWidth(fraction: Float = 1f): Modifier =
    Modifier(this.toOpenPeach().fillMaxWidth())

fun Modifier.fillMaxHeight(fraction: Float = 1f): Modifier =
    Modifier(this.toOpenPeach().fillMaxHeight())

fun Modifier.fillMaxSize(fraction: Float = 1f): Modifier =
    Modifier(this.toOpenPeach().fillMaxSize())

interface ColumnScope {
    fun Modifier.weight(weight: Float, fill: Boolean = true): Modifier =
        Modifier(this.toOpenPeach().weight(weight.toDouble()))
}

interface RowScope {
    fun Modifier.weight(weight: Float, fill: Boolean = true): Modifier =
        Modifier(this.toOpenPeach().weight(weight.toDouble()))
}

interface BoxScope

private object ColumnScopeImpl : ColumnScope
private object RowScopeImpl : RowScope
private object BoxScopeImpl : BoxScope

private fun extractSpacing(arrangement: Any?): Double? = when (arrangement) {
    is Arrangement.Vertical -> arrangement.spacingDp
    is Arrangement.Horizontal -> arrangement.spacingDp
    is Arrangement.HorizontalOrVertical -> arrangement.spacingDp
    else -> null
}

private fun extractJustify(arrangement: Any?): String? = when (arrangement) {
    is Arrangement.Vertical -> arrangement.justify
    is Arrangement.Horizontal -> arrangement.justify
    is Arrangement.HorizontalOrVertical -> arrangement.justify
    else -> null
}

private fun alignmentToFlex(alignment: Any?): String? = when (alignment) {
    Alignment.CenterHorizontally, Alignment.CenterVertically, Alignment.Center -> "center"
    Alignment.Start, Alignment.Top, Alignment.TopStart -> "flex-start"
    Alignment.End, Alignment.Bottom, Alignment.BottomEnd -> "flex-end"
    else -> null
}

@Composable
fun Column(
    modifier: Modifier = Modifier,
    verticalArrangement: Any = Arrangement.Top,
    horizontalAlignment: Alignment.Horizontal = Alignment.Start,
    content: @Composable ColumnScope.() -> Unit
) {
    val base = modifier.toOpenPeach()
    val align = alignmentToFlex(horizontalAlignment)
    val justify = extractJustify(verticalArrangement)
    val styled = base.copy(
        style = base.style.copy(
            alignItems = align ?: base.style.alignItems,
            justifyContent = justify ?: base.style.justifyContent
        )
    )
    CompositionContext.requireScope().Column(
        modifier = styled,
        verticalSpacing = extractSpacing(verticalArrangement)
    ) {
        ColumnScopeImpl.content()
    }
}

@Composable
fun Row(
    modifier: Modifier = Modifier,
    horizontalArrangement: Any = Arrangement.Start,
    verticalAlignment: Alignment.Vertical = Alignment.Top,
    content: @Composable RowScope.() -> Unit
) {
    val base = modifier.toOpenPeach()
    val align = alignmentToFlex(verticalAlignment)
    val justify = extractJustify(horizontalArrangement)
    val styled = base.copy(
        style = base.style.copy(
            alignItems = align ?: base.style.alignItems,
            justifyContent = justify ?: base.style.justifyContent
        )
    )
    CompositionContext.requireScope().Row(
        modifier = styled,
        horizontalSpacing = extractSpacing(horizontalArrangement)
    ) {
        RowScopeImpl.content()
    }
}

@Composable
fun Box(
    modifier: Modifier = Modifier,
    contentAlignment: Any = Alignment.TopStart,
    content: @Composable BoxScope.() -> Unit
) {
    val base = modifier.toOpenPeach()
    val align = alignmentToFlex(contentAlignment)
    val styled = if (align != null) {
        base.copy(style = base.style.copy(alignItems = align))
    } else {
        base
    }
    CompositionContext.requireScope().Box(modifier = styled) {
        BoxScopeImpl.content()
    }
}

@Composable
fun Spacer(modifier: Modifier) {
    CompositionContext.requireScope().Spacer(modifier = modifier.toOpenPeach())
}
