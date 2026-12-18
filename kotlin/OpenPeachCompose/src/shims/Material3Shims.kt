package androidx.compose.material3

import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.RowScope
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.TextUnit
import openpeach.compose.ColorScheme
import openpeach.compose.CompositionContext
import openpeach.compose.Typography

/**
 * Clean-room `androidx.compose.material3` compatibility shims
 * (`Text`, `Button`, `TextField`, `Switch`, `Card`, `Surface`, `MaterialTheme`).
 */

private object MaterialRowScope : RowScope
private object MaterialColumnScope : ColumnScope

object MaterialTheme {
    val colorScheme: ColorScheme get() = openpeach.compose.MaterialTheme.colorScheme
    val typography: Typography get() = openpeach.compose.MaterialTheme.typography
}

@Composable
fun MaterialTheme(
    colorScheme: ColorScheme = openpeach.compose.MaterialTheme.colorScheme,
    typography: Typography = openpeach.compose.MaterialTheme.typography,
    content: @Composable () -> Unit
) {
    CompositionContext.requireScope().MaterialTheme(colorScheme, typography) {
        content()
    }
}

@Composable
fun Text(
    text: String,
    modifier: Modifier = Modifier,
    color: Color = Color.Unspecified,
    fontSize: TextUnit = TextUnit.Unspecified,
    fontWeight: String? = null
) {
    val resolvedColor = if (color.isSpecified) color.hex else openpeach.compose.MaterialTheme.colorScheme.onBackground
    val resolvedSize = if (fontSize.isSpecified) fontSize.value else openpeach.compose.MaterialTheme.typography.bodyLarge
    CompositionContext.requireScope().Text(
        text = text,
        modifier = modifier.toOpenPeach(),
        fontSize = resolvedSize,
        color = resolvedColor,
        fontWeight = fontWeight
    )
}

@Composable
fun Button(
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    content: @Composable RowScope.() -> Unit
) {
    CompositionContext.requireScope().Button(
        onClick = onClick,
        modifier = modifier.toOpenPeach(),
        enabled = enabled
    ) {
        MaterialRowScope.content()
    }
}

@Composable
fun OutlinedButton(
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    content: @Composable RowScope.() -> Unit
) {
    val base = modifier.toOpenPeach()
    val styled = base.copy(
        style = base.style.copy(
            backgroundColor = base.style.backgroundColor ?: "transparent",
            borderWidth = base.style.borderWidth ?: 1.0,
            borderColor = base.style.borderColor ?: openpeach.compose.MaterialTheme.colorScheme.outline
        )
    )
    CompositionContext.requireScope().Button(
        onClick = onClick,
        modifier = styled,
        enabled = enabled
    ) {
        MaterialRowScope.content()
    }
}

@Composable
fun TextButton(
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    content: @Composable RowScope.() -> Unit
) {
    val base = modifier.toOpenPeach()
    val styled = base.copy(
        style = base.style.copy(
            backgroundColor = base.style.backgroundColor ?: "transparent"
        )
    )
    CompositionContext.requireScope().Button(
        onClick = onClick,
        modifier = styled,
        enabled = enabled
    ) {
        MaterialRowScope.content()
    }
}

@Composable
fun TextField(
    value: String,
    onValueChange: (String) -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    label: (@Composable () -> Unit)? = null,
    placeholder: (@Composable () -> Unit)? = null
) {
    val placeholderText = extractOptionalText(placeholder) ?: extractOptionalText(label)
    val labelText = extractOptionalText(label)
    CompositionContext.requireScope().TextField(
        value = value,
        onValueChange = onValueChange,
        modifier = modifier.toOpenPeach(),
        placeholder = placeholderText,
        label = labelText,
        enabled = enabled
    )
}

@Composable
fun OutlinedTextField(
    value: String,
    onValueChange: (String) -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    label: (@Composable () -> Unit)? = null,
    placeholder: (@Composable () -> Unit)? = null
) {
    TextField(
        value = value,
        onValueChange = onValueChange,
        modifier = modifier,
        enabled = enabled,
        label = label,
        placeholder = placeholder
    )
}

@Composable
fun Switch(
    checked: Boolean,
    onCheckedChange: ((Boolean) -> Unit)?,
    modifier: Modifier = Modifier,
    enabled: Boolean = true
) {
    CompositionContext.requireScope().Switch(
        checked = checked,
        onCheckedChange = onCheckedChange,
        modifier = modifier.toOpenPeach(),
        enabled = enabled
    )
}

@Composable
fun Card(
    modifier: Modifier = Modifier,
    content: @Composable ColumnScope.() -> Unit
) {
    CompositionContext.requireScope().Card(modifier = modifier.toOpenPeach()) {
        MaterialColumnScope.content()
    }
}

@Composable
fun Surface(
    modifier: Modifier = Modifier,
    color: Color = Color.Unspecified,
    content: @Composable () -> Unit
) {
    val base = modifier.toOpenPeach()
    val bg = if (color.isSpecified) color.hex else openpeach.compose.MaterialTheme.colorScheme.background
    val styled = base.copy(style = base.style.copy(backgroundColor = base.style.backgroundColor ?: bg))
    CompositionContext.requireScope().Column(modifier = styled) {
        content()
    }
}

private fun extractOptionalText(slot: (@Composable () -> Unit)?): String? {
    if (slot == null) return null
    val tempScope = openpeach.compose.ComposeScope()
    CompositionContext.pushScope(tempScope)
    try {
        slot()
    } finally {
        CompositionContext.popScope()
    }
    return tempScope.children.firstOrNull { it.text != null }?.text
}
