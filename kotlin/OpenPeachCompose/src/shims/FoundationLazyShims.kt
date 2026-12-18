package androidx.compose.foundation.lazy

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import openpeach.compose.CompositionContext

/**
 * Clean-room `androidx.compose.foundation.lazy` compatibility shims (`LazyColumn`, `LazyListScope`).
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

@Composable
fun LazyColumn(
    modifier: Modifier = Modifier,
    verticalArrangement: Any = Arrangement.Top,
    content: LazyListScope.() -> Unit
) {
    val spacing = when (verticalArrangement) {
        is Arrangement.HorizontalOrVertical -> verticalArrangement.spacingDp ?: 8.0
        is Arrangement.Vertical -> verticalArrangement.spacingDp ?: 8.0
        else -> 8.0
    }
    CompositionContext.requireScope().LazyColumn(
        modifier = modifier.toOpenPeach(),
        verticalSpacing = spacing
    ) {
        val wrapper = LazyListScope(this)
        wrapper.content()
    }
}
