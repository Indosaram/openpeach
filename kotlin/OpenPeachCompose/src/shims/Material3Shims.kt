package androidx.compose.material3

import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.RowScope
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.Painter
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.TextUnit
import openpeach.compose.ColorScheme
import openpeach.compose.ComposeScope
import openpeach.compose.CompositionContext
import openpeach.compose.MutableState
import openpeach.compose.SceneNode
import openpeach.compose.SceneStyle
import openpeach.compose.Typography
import openpeach.compose.mutableStateOf
import openpeach.compose.remember

/**
 * Clean-room `androidx.compose.material3` compatibility shims:
 * `MaterialTheme`, `Text`, `Button`, `OutlinedButton`, `TextButton`, `TextField`,
 * `OutlinedTextField`, `Switch`, `Card`, `Surface`, `Scaffold`, `TopAppBar`,
 * `CenterAlignedTopAppBar`, `NavigationBar`, `NavigationBarItem`, `ModalBottomSheet`,
 * `AlertDialog`, `DropdownMenu`, `DropdownMenuItem`, `Slider`, `Checkbox`, `RadioButton`,
 * `Icon`, `Icons`, Coil-compatible `AsyncImage`, and `NavHost` / `NavController` / `rememberNavController`.
 */

private object MaterialRowScope : RowScope
private object MaterialColumnScope : ColumnScope

data class PaddingValues(
    val start: Dp = Dp(0.0),
    val top: Dp = Dp(0.0),
    val end: Dp = Dp(0.0),
    val bottom: Dp = Dp(0.0)
) {
    constructor(all: Dp) : this(all, all, all, all)
    constructor(horizontal: Dp = Dp(0.0), vertical: Dp = Dp(0.0)) : this(horizontal, vertical, horizontal, vertical)
}

fun Modifier.padding(paddingValues: PaddingValues): Modifier {
    val horiz = maxOf(paddingValues.start.value, paddingValues.end.value)
    val vert = maxOf(paddingValues.top.value, paddingValues.bottom.value)
    val base = this.toOpenPeach()
    return Modifier(
        base.padding(
            horizontal = if (horiz > 0.0) horiz else null,
            vertical = if (vert > 0.0) vert else null
        )
    )
}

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

// ---------------------------------------------------------------------------
// Expanded Material 3 Layout & Chrome Shims
// ---------------------------------------------------------------------------

@Composable
fun Scaffold(
    modifier: Modifier = Modifier,
    topBar: @Composable () -> Unit = {},
    bottomBar: @Composable () -> Unit = {},
    snackbarHost: @Composable () -> Unit = {},
    floatingActionButton: @Composable () -> Unit = {},
    containerColor: Color = Color.Unspecified,
    contentColor: Color = Color.Unspecified,
    content: @Composable (PaddingValues) -> Unit
) {
    val parentScope = CompositionContext.requireScope()
    val base = modifier.toOpenPeach()
    val bg = if (containerColor.isSpecified) {
        containerColor.hex
    } else {
        openpeach.compose.MaterialTheme.colorScheme.background
    }
    val topNodes = captureSlot("scaffold_top") { topBar() }
    val bottomNodes = captureSlot("scaffold_bottom") { bottomBar() }
    val snackNodes = captureSlot("scaffold_snackbar") { snackbarHost() }
    val fabNodes = captureSlot("scaffold_fab") { floatingActionButton() }
    val innerPadding = PaddingValues(
        top = Dp(if (topNodes.isNotEmpty()) 56.0 else 0.0),
        bottom = Dp(if (bottomNodes.isNotEmpty()) 64.0 else 0.0)
    )
    val bodyNodes = captureSlot("scaffold_content") { content(innerPadding) }

    val scaffoldChildren = mutableListOf<SceneNode>()
    scaffoldChildren.addAll(topNodes)
    scaffoldChildren.add(
        SceneNode(
            type = "View",
            testID = base.testTag?.let { "$it-content" },
            style = SceneStyle(
                flexDirection = "column",
                flex = 1.0,
                color = if (contentColor.isSpecified) contentColor.hex else null
            ),
            children = bodyNodes
        )
    )
    scaffoldChildren.addAll(snackNodes)
    scaffoldChildren.addAll(fabNodes)
    scaffoldChildren.addAll(bottomNodes)

    parentScope.children.add(
        SceneNode(
            type = "View",
            testID = base.testTag,
            accessibilityRole = "main",
            props = mapOf("component" to "Scaffold"),
            style = base.style.copy(
                flexDirection = "column",
                flex = base.style.flex ?: 1.0,
                backgroundColor = base.style.backgroundColor ?: bg
            ),
            children = scaffoldChildren,
            onClick = base.onClick
        )
    )
}

@Composable
fun TopAppBar(
    title: @Composable () -> Unit,
    modifier: Modifier = Modifier,
    navigationIcon: @Composable () -> Unit = {},
    actions: @Composable RowScope.() -> Unit = {},
    containerColor: Color = Color.Unspecified
) {
    val parentScope = CompositionContext.requireScope()
    val base = modifier.toOpenPeach()
    val bg = if (containerColor.isSpecified) {
        containerColor.hex
    } else {
        openpeach.compose.MaterialTheme.colorScheme.surface
    }
    val navNodes = captureSlot("topappbar_nav") { navigationIcon() }
    val titleNodes = captureSlot("topappbar_title") { title() }
    val actionNodes = captureSlot("topappbar_actions") { MaterialRowScope.actions() }
    val label = titleNodes.firstOrNull { it.text != null }?.text

    val barChildren = mutableListOf<SceneNode>()
    barChildren.addAll(navNodes)
    barChildren.add(
        SceneNode(
            type = "View",
            style = SceneStyle(flexDirection = "row", flex = 1.0, alignItems = "center"),
            children = titleNodes
        )
    )
    if (actionNodes.isNotEmpty()) {
        barChildren.add(
            SceneNode(
                type = "View",
                style = SceneStyle(flexDirection = "row", gap = 8.0, alignItems = "center"),
                children = actionNodes
            )
        )
    }

    parentScope.children.add(
        SceneNode(
            type = "View",
            testID = base.testTag,
            accessibilityRole = "header",
            accessibilityLabel = label,
            props = mapOf("component" to "TopAppBar"),
            style = base.style.copy(
                flexDirection = "row",
                alignItems = base.style.alignItems ?: "center",
                gap = base.style.gap ?: 12.0,
                paddingHorizontal = base.style.paddingHorizontal ?: 16.0,
                paddingVertical = base.style.paddingVertical ?: 12.0,
                height = base.style.height ?: 56.0,
                backgroundColor = base.style.backgroundColor ?: bg
            ),
            children = barChildren,
            onClick = base.onClick
        )
    )
}

@Composable
fun CenterAlignedTopAppBar(
    title: @Composable () -> Unit,
    modifier: Modifier = Modifier,
    navigationIcon: @Composable () -> Unit = {},
    actions: @Composable RowScope.() -> Unit = {},
    containerColor: Color = Color.Unspecified
) {
    TopAppBar(
        title = title,
        modifier = modifier,
        navigationIcon = navigationIcon,
        actions = actions,
        containerColor = containerColor
    )
}

@Composable
fun NavigationBar(
    modifier: Modifier = Modifier,
    containerColor: Color = Color.Unspecified,
    content: @Composable RowScope.() -> Unit
) {
    val parentScope = CompositionContext.requireScope()
    val base = modifier.toOpenPeach()
    val bg = if (containerColor.isSpecified) {
        containerColor.hex
    } else {
        openpeach.compose.MaterialTheme.colorScheme.surface
    }
    val items = captureSlot("navbar") { MaterialRowScope.content() }
    parentScope.children.add(
        SceneNode(
            type = "View",
            testID = base.testTag,
            accessibilityRole = "tablist",
            props = mapOf("component" to "NavigationBar"),
            style = base.style.copy(
                flexDirection = "row",
                justifyContent = base.style.justifyContent ?: "space-around",
                alignItems = base.style.alignItems ?: "center",
                height = base.style.height ?: 64.0,
                paddingHorizontal = base.style.paddingHorizontal ?: 8.0,
                backgroundColor = base.style.backgroundColor ?: bg
            ),
            children = items,
            onClick = base.onClick
        )
    )
}

@Composable
fun NavigationBarItem(
    selected: Boolean,
    onClick: () -> Unit,
    icon: @Composable () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    label: (@Composable () -> Unit)? = null,
    alwaysShowLabel: Boolean = true
) {
    val parentScope = CompositionContext.requireScope()
    val base = modifier.toOpenPeach()
    val iconNodes = captureSlot("navitem_icon") { icon() }
    val labelNodes = if (label != null && (alwaysShowLabel || selected)) {
        captureSlot("navitem_label") { label() }
    } else {
        emptyList()
    }
    val textLabel = labelNodes.firstOrNull { it.text != null }?.text
        ?: iconNodes.firstOrNull { it.accessibilityLabel != null }?.accessibilityLabel

    parentScope.children.add(
        SceneNode(
            type = "Button",
            testID = base.testTag,
            text = textLabel,
            accessibilityRole = "tab",
            accessibilityLabel = textLabel,
            props = mapOf(
                "component" to "NavigationBarItem",
                "selected" to selected,
                "enabled" to enabled
            ),
            style = base.style.copy(
                flexDirection = "column",
                alignItems = "center",
                justifyContent = "center",
                gap = 4.0,
                padding = base.style.padding ?: 8.0,
                backgroundColor = base.style.backgroundColor ?: if (selected) {
                    openpeach.compose.MaterialTheme.colorScheme.surfaceVariant
                } else {
                    "transparent"
                },
                borderRadius = base.style.borderRadius ?: 16.0,
                opacity = base.style.opacity ?: if (enabled) null else 0.5
            ),
            children = iconNodes + labelNodes,
            onClick = if (enabled) onClick else null
        )
    )
}

@Composable
fun ModalBottomSheet(
    onDismissRequest: () -> Unit,
    modifier: Modifier = Modifier,
    containerColor: Color = Color.Unspecified,
    content: @Composable ColumnScope.() -> Unit
) {
    val parentScope = CompositionContext.requireScope()
    val base = modifier.toOpenPeach()
    val bg = if (containerColor.isSpecified) {
        containerColor.hex
    } else {
        openpeach.compose.MaterialTheme.colorScheme.surface
    }
    val sheetContent = captureSlot("bottom_sheet") { MaterialColumnScope.content() }
    val handleNode = SceneNode(
        type = "View",
        style = SceneStyle(
            width = 36.0,
            height = 4.0,
            borderRadius = 2.0,
            backgroundColor = openpeach.compose.MaterialTheme.colorScheme.outline
        )
    )
    parentScope.children.add(
        SceneNode(
            type = "View",
            testID = base.testTag,
            accessibilityRole = "dialog",
            props = mapOf(
                "component" to "ModalBottomSheet",
                "overlayRole" to "sheet",
                "dismissible" to true
            ),
            style = base.style.copy(
                flexDirection = "column",
                padding = base.style.padding ?: 16.0,
                gap = base.style.gap ?: 12.0,
                backgroundColor = base.style.backgroundColor ?: bg,
                borderRadius = base.style.borderRadius ?: 24.0
            ),
            children = listOf(handleNode) + sheetContent,
            onClick = base.onClick ?: onDismissRequest
        )
    )
}

@Composable
fun AlertDialog(
    onDismissRequest: () -> Unit,
    confirmButton: @Composable () -> Unit,
    modifier: Modifier = Modifier,
    dismissButton: (@Composable () -> Unit)? = null,
    icon: (@Composable () -> Unit)? = null,
    title: (@Composable () -> Unit)? = null,
    text: (@Composable () -> Unit)? = null,
    containerColor: Color = Color.Unspecified
) {
    val parentScope = CompositionContext.requireScope()
    val base = modifier.toOpenPeach()
    val bg = if (containerColor.isSpecified) {
        containerColor.hex
    } else {
        openpeach.compose.MaterialTheme.colorScheme.surface
    }
    val children = mutableListOf<SceneNode>()
    if (icon != null) children.addAll(captureSlot("alert_icon") { icon() })
    val titleNodes = if (title != null) captureSlot("alert_title") { title() } else emptyList()
    children.addAll(titleNodes)
    if (text != null) children.addAll(captureSlot("alert_text") { text() })

    val buttonNodes = mutableListOf<SceneNode>()
    if (dismissButton != null) buttonNodes.addAll(captureSlot("alert_dismiss") { dismissButton() })
    buttonNodes.addAll(captureSlot("alert_confirm") { confirmButton() })
    children.add(
        SceneNode(
            type = "View",
            style = SceneStyle(flexDirection = "row", justifyContent = "flex-end", gap = 8.0),
            children = buttonNodes
        )
    )

    parentScope.children.add(
        SceneNode(
            type = "View",
            testID = base.testTag,
            accessibilityRole = "alertdialog",
            accessibilityLabel = titleNodes.firstOrNull { it.text != null }?.text,
            props = mapOf(
                "component" to "AlertDialog",
                "overlayRole" to "alert"
            ),
            style = base.style.copy(
                flexDirection = "column",
                padding = base.style.padding ?: 24.0,
                gap = base.style.gap ?: 12.0,
                backgroundColor = base.style.backgroundColor ?: bg,
                borderRadius = base.style.borderRadius ?: 20.0,
                borderWidth = base.style.borderWidth ?: 1.0,
                borderColor = base.style.borderColor ?: openpeach.compose.MaterialTheme.colorScheme.outline
            ),
            children = children,
            onClick = base.onClick ?: onDismissRequest
        )
    )
}

@Composable
fun DropdownMenu(
    expanded: Boolean,
    onDismissRequest: () -> Unit,
    modifier: Modifier = Modifier,
    content: @Composable ColumnScope.() -> Unit
) {
    if (!expanded) return
    val parentScope = CompositionContext.requireScope()
    val base = modifier.toOpenPeach()
    val menuItems = captureSlot("dropdown_menu") { MaterialColumnScope.content() }
    parentScope.children.add(
        SceneNode(
            type = "View",
            testID = base.testTag,
            accessibilityRole = "menu",
            props = mapOf(
                "component" to "DropdownMenu",
                "expanded" to true
            ),
            style = base.style.copy(
                flexDirection = "column",
                padding = base.style.padding ?: 6.0,
                gap = base.style.gap ?: 2.0,
                backgroundColor = base.style.backgroundColor ?: openpeach.compose.MaterialTheme.colorScheme.surface,
                borderRadius = base.style.borderRadius ?: 8.0,
                borderWidth = base.style.borderWidth ?: 1.0,
                borderColor = base.style.borderColor ?: openpeach.compose.MaterialTheme.colorScheme.outline
            ),
            children = menuItems,
            onClick = base.onClick ?: onDismissRequest
        )
    )
}

@Composable
fun DropdownMenuItem(
    text: @Composable () -> Unit,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    leadingIcon: (@Composable () -> Unit)? = null,
    trailingIcon: (@Composable () -> Unit)? = null,
    enabled: Boolean = true
) {
    val parentScope = CompositionContext.requireScope()
    val base = modifier.toOpenPeach()
    val children = mutableListOf<SceneNode>()
    if (leadingIcon != null) children.addAll(captureSlot("menuitem_lead") { leadingIcon() })
    val textNodes = captureSlot("menuitem_text") { text() }
    children.addAll(textNodes)
    if (trailingIcon != null) children.addAll(captureSlot("menuitem_trail") { trailingIcon() })
    val label = textNodes.firstOrNull { it.text != null }?.text

    parentScope.children.add(
        SceneNode(
            type = "Button",
            testID = base.testTag,
            text = label,
            accessibilityRole = "menuitem",
            accessibilityLabel = label,
            props = mapOf("component" to "DropdownMenuItem", "enabled" to enabled),
            style = base.style.copy(
                flexDirection = "row",
                alignItems = "center",
                gap = 8.0,
                paddingHorizontal = base.style.paddingHorizontal ?: 12.0,
                paddingVertical = base.style.paddingVertical ?: 10.0,
                backgroundColor = base.style.backgroundColor ?: "transparent",
                opacity = base.style.opacity ?: if (enabled) null else 0.5
            ),
            children = children,
            onClick = if (enabled) onClick else null
        )
    )
}

@Composable
fun Slider(
    value: Float,
    onValueChange: (Float) -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    valueRange: ClosedFloatingPointRange<Float> = 0f..1f,
    steps: Int = 0,
    onValueChangeFinished: (() -> Unit)? = null
) {
    val parentScope = CompositionContext.requireScope()
    val base = modifier.toOpenPeach()
    val clamped = value.coerceIn(valueRange.start, valueRange.endInclusive)
    val span = (valueRange.endInclusive - valueRange.start).takeIf { it > 0f } ?: 1f
    val stepDelta = if (steps > 0) span / (steps + 1) else span * 0.1f

    val valueHandler: ((String) -> Unit)? = if (enabled) {
        { raw ->
            val parsed = raw.toFloatOrNull()
            if (parsed != null) {
                onValueChange(parsed.coerceIn(valueRange.start, valueRange.endInclusive))
                onValueChangeFinished?.invoke()
            }
        }
    } else null

    val tapStepHandler: (() -> Unit)? = if (enabled) {
        {
            val next = (clamped + stepDelta).coerceIn(valueRange.start, valueRange.endInclusive)
            onValueChange(next)
            onValueChangeFinished?.invoke()
        }
    } else null

    parentScope.children.add(
        SceneNode(
            type = "Slider",
            testID = base.testTag,
            text = clamped.toString(),
            accessibilityRole = "slider",
            accessibilityLabel = "Slider ${clamped}",
            props = mapOf(
                "component" to "Slider",
                "value" to clamped.toDouble(),
                "min" to valueRange.start.toDouble(),
                "max" to valueRange.endInclusive.toDouble(),
                "steps" to steps,
                "enabled" to enabled
            ),
            style = base.style.copy(
                height = base.style.height ?: 32.0,
                backgroundColor = base.style.backgroundColor ?: openpeach.compose.MaterialTheme.colorScheme.surfaceVariant,
                borderRadius = base.style.borderRadius ?: 16.0,
                opacity = base.style.opacity ?: if (enabled) null else 0.5
            ),
            onClick = tapStepHandler,
            onValueChange = valueHandler
        )
    )
}

@Composable
fun Checkbox(
    checked: Boolean,
    onCheckedChange: ((Boolean) -> Unit)?,
    modifier: Modifier = Modifier,
    enabled: Boolean = true
) {
    val parentScope = CompositionContext.requireScope()
    val base = modifier.toOpenPeach()
    val toggle: (() -> Unit)? = if (enabled && onCheckedChange != null) {
        { onCheckedChange(!checked) }
    } else null

    parentScope.children.add(
        SceneNode(
            type = "Checkbox",
            testID = base.testTag,
            text = if (checked) "true" else "false",
            accessibilityRole = "checkbox",
            accessibilityLabel = if (checked) "Checked" else "Unchecked",
            props = mapOf("component" to "Checkbox", "checked" to checked, "enabled" to enabled),
            style = base.style.copy(
                width = base.style.width ?: 24.0,
                height = base.style.height ?: 24.0,
                backgroundColor = base.style.backgroundColor ?: if (checked) {
                    openpeach.compose.MaterialTheme.colorScheme.primary
                } else {
                    "transparent"
                },
                borderRadius = base.style.borderRadius ?: 4.0,
                borderWidth = base.style.borderWidth ?: 2.0,
                borderColor = base.style.borderColor ?: openpeach.compose.MaterialTheme.colorScheme.primary,
                opacity = base.style.opacity ?: if (enabled) null else 0.5
            ),
            onClick = toggle
        )
    )
}

@Composable
fun RadioButton(
    selected: Boolean,
    onClick: (() -> Unit)?,
    modifier: Modifier = Modifier,
    enabled: Boolean = true
) {
    val parentScope = CompositionContext.requireScope()
    val base = modifier.toOpenPeach()
    parentScope.children.add(
        SceneNode(
            type = "RadioButton",
            testID = base.testTag,
            text = if (selected) "true" else "false",
            accessibilityRole = "radio",
            accessibilityLabel = if (selected) "Selected" else "Not selected",
            props = mapOf("component" to "RadioButton", "selected" to selected, "enabled" to enabled),
            style = base.style.copy(
                width = base.style.width ?: 24.0,
                height = base.style.height ?: 24.0,
                backgroundColor = base.style.backgroundColor ?: if (selected) {
                    openpeach.compose.MaterialTheme.colorScheme.primary
                } else {
                    "transparent"
                },
                borderRadius = base.style.borderRadius ?: 12.0,
                borderWidth = base.style.borderWidth ?: 2.0,
                borderColor = base.style.borderColor ?: openpeach.compose.MaterialTheme.colorScheme.primary,
                opacity = base.style.opacity ?: if (enabled) null else 0.5
            ),
            onClick = if (enabled) onClick else null
        )
    )
}

// ---------------------------------------------------------------------------
// Icons & Coil-Compatible AsyncImage
// ---------------------------------------------------------------------------

data class ImageVector(val name: String)

object Icons {
    object Filled {
        val Home = ImageVector("home")
        val Search = ImageVector("search")
        val Settings = ImageVector("settings")
        val Add = ImageVector("add")
        val ArrowBack = ImageVector("arrow_back")
        val Close = ImageVector("close")
        val Menu = ImageVector("menu")
        val Check = ImageVector("check")
        val Favorite = ImageVector("favorite")
        val Person = ImageVector("person")
        val Delete = ImageVector("delete")
        val Edit = ImageVector("edit")
        val Share = ImageVector("share")
        val Info = ImageVector("info")
        val Warning = ImageVector("warning")
        val MoreVert = ImageVector("more_vert")
    }

    val Default = Filled
    val Outlined = Filled
}

@Composable
fun Icon(
    imageVector: ImageVector,
    contentDescription: String?,
    modifier: Modifier = Modifier,
    tint: Color = Color.Unspecified
) {
    val parentScope = CompositionContext.requireScope()
    val base = modifier.toOpenPeach()
    val resolvedTint = if (tint.isSpecified) tint.hex else openpeach.compose.MaterialTheme.colorScheme.onSurface
    parentScope.children.add(
        SceneNode(
            type = "Image",
            testID = base.testTag,
            imagePath = "icon://${imageVector.name}",
            contentMode = "contain",
            accessibilityRole = "image",
            accessibilityLabel = contentDescription ?: imageVector.name,
            props = mapOf(
                "component" to "Icon",
                "iconName" to imageVector.name,
                "tint" to resolvedTint
            ),
            style = base.style.copy(
                width = base.style.width ?: 24.0,
                height = base.style.height ?: 24.0,
                color = base.style.color ?: resolvedTint
            ),
            onClick = base.onClick
        )
    )
}

@Composable
fun Icon(
    painter: Painter,
    contentDescription: String?,
    modifier: Modifier = Modifier,
    tint: Color = Color.Unspecified
) {
    val parentScope = CompositionContext.requireScope()
    val base = modifier.toOpenPeach()
    val resolvedTint = if (tint.isSpecified) tint.hex else openpeach.compose.MaterialTheme.colorScheme.onSurface
    parentScope.children.add(
        SceneNode(
            type = "Image",
            testID = base.testTag,
            imagePath = painter.resourcePath,
            contentMode = "contain",
            accessibilityRole = "image",
            accessibilityLabel = contentDescription,
            props = mapOf(
                "component" to "Icon",
                "tint" to resolvedTint
            ),
            style = base.style.copy(
                width = base.style.width ?: 24.0,
                height = base.style.height ?: 24.0,
                color = base.style.color ?: resolvedTint
            ),
            onClick = base.onClick
        )
    )
}

object ContentScale {
    const val Crop: String = "cover"
    const val Fit: String = "contain"
    const val FillBounds: String = "fill"
    const val Inside: String = "contain"
    const val None: String = "center"
}

@Composable
fun AsyncImage(
    model: Any?,
    contentDescription: String?,
    modifier: Modifier = Modifier,
    placeholder: Painter? = null,
    error: Painter? = null,
    contentScale: Any? = ContentScale.Crop
) {
    val parentScope = CompositionContext.requireScope()
    val base = modifier.toOpenPeach()
    val rawModel = model?.toString()?.trim().orEmpty()
    val resolvedSrc = when {
        rawModel.isEmpty() -> placeholder?.resourcePath ?: error?.resourcePath ?: ""
        rawModel.startsWith("http://") ||
            rawModel.startsWith("https://") ||
            rawModel.startsWith("data:") ||
            rawModel.startsWith("/assets/android/") -> rawModel
        else -> "/assets/android/${rawModel.removePrefix("/")}"
    }
    val mode = when (contentScale?.toString()?.lowercase()) {
        "fit", "contain", "inside" -> "contain"
        "fill", "fillbounds" -> "fill"
        else -> "cover"
    }
    parentScope.children.add(
        SceneNode(
            type = "Image",
            testID = base.testTag,
            imagePath = resolvedSrc,
            contentMode = mode,
            accessibilityRole = "image",
            accessibilityLabel = contentDescription,
            props = mapOf(
                "component" to "AsyncImage",
                "model" to rawModel
            ),
            style = base.style,
            onClick = base.onClick
        )
    )
}

// ---------------------------------------------------------------------------
// Jetpack Navigation Compose Shims (NavHost / NavController / rememberNavController)
// ---------------------------------------------------------------------------

data class NavBackStackEntry(
    val route: String,
    val arguments: Map<String, String> = emptyMap()
)

class NavOptionsBuilder {
    var launchSingleTop: Boolean = false
    internal var popUpToRoute: String? = null
    internal var popUpToInclusive: Boolean = false

    fun popUpTo(route: String, inclusive: Boolean = false) {
        popUpToRoute = route
        popUpToInclusive = inclusive
    }
}

class NavController internal constructor(
    private val stackState: MutableState<List<String>>
) {
    val backStack: List<String> get() = stackState.value

    val currentRoute: String? get() = stackState.value.lastOrNull()

    val currentBackStackEntry: NavBackStackEntry?
        get() = currentRoute?.let { NavBackStackEntry(it) }

    internal fun ensureStartDestination(startDestination: String) {
        if (stackState.value.isEmpty() && startDestination.isNotEmpty()) {
            stackState.value = listOf(startDestination)
        }
    }

    fun navigate(route: String, builder: (NavOptionsBuilder.() -> Unit)? = null) {
        val opts = NavOptionsBuilder()
        builder?.invoke(opts)
        val next = stackState.value.toMutableList()
        val popTarget = opts.popUpToRoute
        if (popTarget != null) {
            val idx = next.indexOfLast { it == popTarget }
            if (idx >= 0) {
                val keepCount = if (opts.popUpToInclusive) idx else idx + 1
                while (next.size > keepCount) next.removeAt(next.size - 1)
            }
        }
        if (opts.launchSingleTop && next.lastOrNull() == route) {
            stackState.value = next
            return
        }
        next.add(route)
        stackState.value = next
    }

    fun popBackStack(): Boolean {
        val current = stackState.value
        if (current.size <= 1) return false
        stackState.value = current.dropLast(1)
        return true
    }

    fun popBackStack(route: String, inclusive: Boolean = false): Boolean {
        val current = stackState.value
        val idx = current.indexOfLast { it == route }
        if (idx < 0) return false
        val keepCount = if (inclusive) idx else idx + 1
        if (keepCount <= 0) return false
        stackState.value = current.take(keepCount)
        return true
    }

    fun navigateUp(): Boolean = popBackStack()
}

@Composable
fun rememberNavController(key: String = "openpeach_nav_controller"): NavController {
    val stackState = remember(key) { mutableStateOf(emptyList<String>()) }
    return NavController(stackState)
}

class NavGraphBuilder {
    internal data class Destination(
        val pattern: String,
        val content: @Composable (NavBackStackEntry) -> Unit
    )

    internal val destinations = mutableListOf<Destination>()

    fun composable(
        route: String,
        content: @Composable (NavBackStackEntry) -> Unit
    ) {
        destinations.add(Destination(route, content))
    }
}

private fun matchNavRoute(pattern: String, route: String): Map<String, String>? {
    if (pattern == route) return emptyMap()
    val pSegs = pattern.split("/")
    val rSegs = route.split("/")
    if (pSegs.size != rSegs.size) return null
    val args = LinkedHashMap<String, String>()
    for (i in pSegs.indices) {
        val p = pSegs[i]
        val r = rSegs[i]
        if (p.startsWith("{") && p.endsWith("}") && p.length > 2) {
            args[p.substring(1, p.length - 1)] = r
        } else if (p != r) {
            return null
        }
    }
    return args
}

@Composable
fun NavHost(
    navController: NavController,
    startDestination: String,
    modifier: Modifier = Modifier,
    builder: NavGraphBuilder.() -> Unit
) {
    val parentScope = CompositionContext.requireScope()
    val base = modifier.toOpenPeach()
    navController.ensureStartDestination(startDestination)

    val graph = NavGraphBuilder()
    graph.builder()

    val activeRoute = navController.currentRoute ?: startDestination
    var matchedDest: NavGraphBuilder.Destination? = null
    var matchedArgs: Map<String, String> = emptyMap()
    for (dest in graph.destinations) {
        val args = matchNavRoute(dest.pattern, activeRoute)
        if (args != null) {
            matchedDest = dest
            matchedArgs = args
            break
        }
    }
    if (matchedDest == null) {
        matchedDest = graph.destinations.firstOrNull { it.pattern == startDestination }
            ?: graph.destinations.firstOrNull()
    }

    val screenChildren = if (matchedDest != null) {
        captureSlot("nav_$activeRoute") {
            matchedDest.content(NavBackStackEntry(activeRoute, matchedArgs))
        }
    } else {
        emptyList()
    }

    parentScope.children.add(
        SceneNode(
            type = "View",
            testID = base.testTag,
            props = mapOf(
                "component" to "NavHost",
                "currentRoute" to activeRoute,
                "backStackDepth" to navController.backStack.size
            ),
            style = base.style.copy(
                flexDirection = "column",
                flex = base.style.flex ?: 1.0
            ),
            children = screenChildren,
            onClick = base.onClick
        )
    )
}

// ---------------------------------------------------------------------------
// Internal Slot Helpers
// ---------------------------------------------------------------------------

private fun captureSlot(scopeTag: String, block: () -> Unit): List<SceneNode> {
    val store = CompositionContext.currentStateStore()
    store?.pushScope(scopeTag)
    val tempScope = ComposeScope()
    CompositionContext.pushScope(tempScope)
    try {
        block()
    } finally {
        CompositionContext.popScope()
        store?.popScope()
    }
    return tempScope.children.toList()
}

private fun extractOptionalText(slot: (@Composable () -> Unit)?): String? {
    if (slot == null) return null
    val tempScope = ComposeScope()
    CompositionContext.pushScope(tempScope)
    try {
        slot()
    } finally {
        CompositionContext.popScope()
    }
    return tempScope.children.firstOrNull { it.text != null }?.text
}
