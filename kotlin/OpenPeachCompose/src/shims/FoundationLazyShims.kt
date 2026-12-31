package androidx.compose.foundation.lazy

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.Dp
import openpeach.compose.CompositionContext
import openpeach.compose.SceneNode
import openpeach.compose.SceneStyle
import openpeach.compose.mutableStateOf
import openpeach.compose.remember

/**
 * Clean-room `androidx.compose.foundation.lazy` compatibility shims:
 * `LazyColumn`, `LazyRow`, `LazyListScope`, `LazyVerticalGrid`, `LazyGridScope`,
 * `GridCells`, and `Canvas` (`DrawScope`: `drawRect`, `drawRoundRect`, `drawCircle`, `drawLine`).
 */

class LazyListScope(internal val delegate: openpeach.compose.LazyListScope) {
    fun item(key: Any? = null, content: @Composable () -> Unit) {
        delegate.item(key = key?.toString()) {
            content()
        }
    }

    fun items(count: Int, itemContent: @Composable (index: Int) -> Unit) {
        delegate.items(count) { index ->
            itemContent(index)
        }
    }
}

fun <T> LazyListScope.items(items: List<T>, itemContent: @Composable (item: T) -> Unit) {
    delegate.items(items) { _, item ->
        itemContent(item)
    }
}

fun <T> LazyListScope.itemsIndexed(items: List<T>, itemContent: @Composable (index: Int, item: T) -> Unit) {
    delegate.items(items) { index, item ->
        itemContent(index, item)
    }
}

private fun extractSpacing(arrangement: Any?, defaultDp: Double): Double = when (arrangement) {
    is Arrangement.HorizontalOrVertical -> arrangement.spacingDp ?: defaultDp
    is Arrangement.Vertical -> arrangement.spacingDp ?: defaultDp
    is Arrangement.Horizontal -> arrangement.spacingDp ?: defaultDp
    else -> defaultDp
}

@Composable
fun LazyColumn(
    modifier: Modifier = Modifier,
    verticalArrangement: Any = Arrangement.Top,
    content: LazyListScope.() -> Unit
) {
    val spacing = extractSpacing(verticalArrangement, 8.0)
    CompositionContext.requireScope().LazyColumn(
        modifier = modifier.toOpenPeach(),
        verticalSpacing = spacing
    ) {
        val wrapper = LazyListScope(this)
        wrapper.content()
    }
}

@Composable
fun LazyRow(
    modifier: Modifier = Modifier,
    horizontalArrangement: Any = Arrangement.Start,
    content: LazyListScope.() -> Unit
) {
    val parentScope = CompositionContext.requireScope()
    val base = modifier.toOpenPeach()
    val spacing = extractSpacing(horizontalArrangement, 8.0)
    val store = CompositionContext.currentStateStore()
    val scrollKey = base.testTag?.let { "hscroll:$it" }
        ?: "hscroll:${store?.currentScopePath() ?: "root"}:${parentScope.children.size}"
    val trackedOffset = remember(scrollKey) { mutableStateOf(0.0) }

    val listDelegate = openpeach.compose.LazyListScope()
    LazyListScope(listDelegate).content()

    val scrollHandler: (Double) -> Unit = { delta ->
        trackedOffset.value = (trackedOffset.value + delta).coerceAtLeast(0.0)
    }

    parentScope.children.add(
        SceneNode(
            type = "ScrollView",
            testID = base.testTag,
            accessibilityRole = "list",
            scrollOffset = trackedOffset.value,
            props = mapOf("component" to "LazyRow", "horizontal" to true),
            style = base.style.copy(
                flexDirection = "row",
                gap = spacing,
                overflow = "hidden"
            ),
            children = listDelegate.nodes.toList(),
            onScroll = scrollHandler
        )
    )
}

// ---------------------------------------------------------------------------
// LazyVerticalGrid & GridCells
// ---------------------------------------------------------------------------

sealed class GridCells {
    data class Fixed(val count: Int) : GridCells()
    data class Adaptive(val minSize: Dp) : GridCells()
    data class FixedSize(val size: Dp) : GridCells()
}

class LazyGridScope(internal val delegate: openpeach.compose.LazyListScope) {
    fun item(key: Any? = null, content: @Composable () -> Unit) {
        delegate.item(key = key?.toString()) {
            content()
        }
    }

    fun items(count: Int, itemContent: @Composable (index: Int) -> Unit) {
        delegate.items(count) { index ->
            itemContent(index)
        }
    }
}

fun <T> LazyGridScope.items(items: List<T>, itemContent: @Composable (item: T) -> Unit) {
    delegate.items(items) { _, item ->
        itemContent(item)
    }
}

fun <T> LazyGridScope.itemsIndexed(items: List<T>, itemContent: @Composable (index: Int, item: T) -> Unit) {
    delegate.items(items) { index, item ->
        itemContent(index, item)
    }
}

@Composable
fun LazyVerticalGrid(
    columns: GridCells,
    modifier: Modifier = Modifier,
    verticalArrangement: Any = Arrangement.Top,
    horizontalArrangement: Any = Arrangement.Start,
    content: LazyGridScope.() -> Unit
) {
    val parentScope = CompositionContext.requireScope()
    val base = modifier.toOpenPeach()
    val vSpacing = extractSpacing(verticalArrangement, 8.0)
    val hSpacing = extractSpacing(horizontalArrangement, 8.0)
    val store = CompositionContext.currentStateStore()
    val scrollKey = base.testTag?.let { "gridscroll:$it" }
        ?: "gridscroll:${store?.currentScopePath() ?: "root"}:${parentScope.children.size}"
    val trackedOffset = remember(scrollKey) { mutableStateOf(0.0) }

    val colCount = when (columns) {
        is GridCells.Fixed -> maxOf(1, columns.count)
        is GridCells.Adaptive -> maxOf(1, (360.0 / maxOf(1.0, columns.minSize.value)).toInt())
        is GridCells.FixedSize -> maxOf(1, (360.0 / maxOf(1.0, columns.size.value)).toInt())
    }
    val gridMode = when (columns) {
        is GridCells.Fixed -> "fixed"
        is GridCells.Adaptive -> "adaptive"
        is GridCells.FixedSize -> "fixedSize"
    }

    val listDelegate = openpeach.compose.LazyListScope()
    LazyGridScope(listDelegate).content()
    val allItems = listDelegate.nodes.toList()

    // Chunk cells into flexbox rows of `colCount` so OpenPeach layout produces a real multi-column grid
    val rows = mutableListOf<SceneNode>()
    var idx = 0
    var rowIndex = 0
    while (idx < allItems.size) {
        val rowCells = mutableListOf<SceneNode>()
        for (c in 0 until colCount) {
            if (idx < allItems.size) {
                val cell = allItems[idx++]
                rowCells.add(
                    cell.copy(
                        style = cell.style.copy(flex = cell.style.flex ?: 1.0)
                    )
                )
            }
        }
        rows.add(
            SceneNode(
                type = "View",
                testID = base.testTag?.let { "$it-row-$rowIndex" },
                style = SceneStyle(flexDirection = "row", gap = hSpacing),
                children = rowCells
            )
        )
        rowIndex += 1
    }

    val scrollHandler: (Double) -> Unit = { delta ->
        trackedOffset.value = (trackedOffset.value + delta).coerceAtLeast(0.0)
    }

    parentScope.children.add(
        SceneNode(
            type = "ScrollView",
            testID = base.testTag,
            accessibilityRole = "grid",
            scrollOffset = trackedOffset.value,
            props = mapOf(
                "component" to "LazyVerticalGrid",
                "columns" to colCount,
                "gridMode" to gridMode,
                "itemCount" to allItems.size
            ),
            style = base.style.copy(
                flexDirection = "column",
                gap = vSpacing,
                overflow = "hidden"
            ),
            children = rows,
            onScroll = scrollHandler
        )
    )
}

// ---------------------------------------------------------------------------
// Canvas & DrawScope (drawRect / drawRoundRect / drawCircle / drawLine)
// ---------------------------------------------------------------------------

data class Offset(val x: Float, val y: Float) {
    companion object {
        val Zero = Offset(0f, 0f)
    }
}

data class Size(val width: Float, val height: Float) {
    companion object {
        val Zero = Size(0f, 0f)
    }
}

data class CornerRadius(val x: Float, val y: Float = x) {
    companion object {
        val Zero = CornerRadius(0f, 0f)
    }
}

sealed class DrawStyle
object Fill : DrawStyle()
data class Stroke(
    val width: Float = 1f,
    val miter: Float = 4f,
    val cap: String = "butt",
    val join: String = "miter"
) : DrawStyle()

class DrawScope(val size: Size) {
    internal val ops = mutableListOf<Map<String, Any?>>()

    private fun buildPaint(color: Color, alpha: Float, style: DrawStyle): Map<String, Any?> {
        val hex = if (color.isSpecified) color.hex else "#000000"
        val paint = LinkedHashMap<String, Any?>()
        when (style) {
            is Fill -> {
                paint["fill"] = hex
                if (alpha < 1f) paint["fillOpacity"] = alpha.toDouble()
            }
            is Stroke -> {
                paint["stroke"] = hex
                paint["strokeWidth"] = style.width.toDouble()
                paint["strokeMiterLimit"] = style.miter.toDouble()
                paint["strokeLineCap"] = style.cap
                paint["strokeLineJoin"] = style.join
                if (alpha < 1f) paint["strokeOpacity"] = alpha.toDouble()
            }
        }
        return paint
    }

    fun drawRect(
        color: Color,
        topLeft: Offset = Offset.Zero,
        size: Size = this.size,
        alpha: Float = 1f,
        style: DrawStyle = Fill
    ) {
        ops.add(
            mapOf(
                "type" to "rect",
                "x" to topLeft.x.toDouble(),
                "y" to topLeft.y.toDouble(),
                "width" to size.width.toDouble(),
                "height" to size.height.toDouble(),
                "opacity" to alpha.toDouble(),
                "paint" to buildPaint(color, alpha, style)
            )
        )
    }

    fun drawRoundRect(
        color: Color,
        topLeft: Offset = Offset.Zero,
        size: Size = this.size,
        cornerRadius: CornerRadius = CornerRadius.Zero,
        alpha: Float = 1f,
        style: DrawStyle = Fill
    ) {
        ops.add(
            mapOf(
                "type" to "rect",
                "x" to topLeft.x.toDouble(),
                "y" to topLeft.y.toDouble(),
                "width" to size.width.toDouble(),
                "height" to size.height.toDouble(),
                "rx" to cornerRadius.x.toDouble(),
                "ry" to cornerRadius.y.toDouble(),
                "opacity" to alpha.toDouble(),
                "paint" to buildPaint(color, alpha, style)
            )
        )
    }

    fun drawCircle(
        color: Color,
        radius: Float = minOf(size.width, size.height) / 2f,
        center: Offset = Offset(size.width / 2f, size.height / 2f),
        alpha: Float = 1f,
        style: DrawStyle = Fill
    ) {
        ops.add(
            mapOf(
                "type" to "circle",
                "cx" to center.x.toDouble(),
                "cy" to center.y.toDouble(),
                "r" to radius.toDouble(),
                "opacity" to alpha.toDouble(),
                "paint" to buildPaint(color, alpha, style)
            )
        )
    }

    fun drawLine(
        color: Color,
        start: Offset,
        end: Offset,
        strokeWidth: Float = 1f,
        alpha: Float = 1f
    ) {
        ops.add(
            mapOf(
                "type" to "line",
                "x1" to start.x.toDouble(),
                "y1" to start.y.toDouble(),
                "x2" to end.x.toDouble(),
                "y2" to end.y.toDouble(),
                "opacity" to alpha.toDouble(),
                "paint" to buildPaint(color, alpha, Stroke(width = strokeWidth))
            )
        )
    }
}

@Composable
fun Canvas(
    modifier: Modifier,
    onDraw: DrawScope.() -> Unit
) {
    val parentScope = CompositionContext.requireScope()
    val base = modifier.toOpenPeach()
    val w = base.style.width ?: 100.0
    val h = base.style.height ?: 100.0
    val drawScope = DrawScope(Size(w.toFloat(), h.toFloat()))
    drawScope.onDraw()

    val vectorDrawList = mapOf(
        "viewBox" to mapOf("x" to 0.0, "y" to 0.0, "width" to w, "height" to h),
        "ops" to drawScope.ops.toList()
    )

    parentScope.children.add(
        SceneNode(
            type = "View",
            testID = base.testTag,
            accessibilityRole = "image",
            props = mapOf(
                "component" to "Canvas",
                "vectorDrawList" to vectorDrawList
            ),
            style = base.style.copy(
                width = base.style.width ?: w,
                height = base.style.height ?: h
            ),
            onClick = base.onClick
        )
    )
}
