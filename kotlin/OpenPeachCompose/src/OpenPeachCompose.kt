package openpeach.compose

/**
 * OpenPeachCompose — Clean-room Jetpack Compose-style Kotlin DSL
 * emitting OpenPeach Scene IR JSON compatible with `@openpeach/core`.
 */

data class SceneStyle(
    val flexDirection: String? = null,
    val padding: Double? = null,
    val paddingHorizontal: Double? = null,
    val paddingVertical: Double? = null,
    val gap: Double? = null,
    val width: Double? = null,
    val height: Double? = null,
    val flex: Double? = null,
    val alignItems: String? = null,
    val backgroundColor: String? = null,
    val color: String? = null,
    val fontSize: Double? = null,
    val fontWeight: String? = null,
    val borderRadius: Double? = null,
    val overflow: String? = null,
    val position: String? = null,
    val opacity: Double? = null
)

data class SceneNode(
    val type: String,
    val testID: String? = null,
    val text: String? = null,
    val accessibilityRole: String? = null,
    val accessibilityLabel: String? = null,
    val scrollOffset: Double? = null,
    val style: SceneStyle = SceneStyle(),
    val children: List<SceneNode> = emptyList(),
    val onClick: (() -> Unit)? = null
)

/**
 * Clean-room Jetpack Compose-style Modifier chain.
 */
data class Modifier(
    val style: SceneStyle = SceneStyle(),
    val testTag: String? = null,
    val onClick: (() -> Unit)? = null
) {
    fun padding(all: Double): Modifier = copy(style = style.copy(padding = all))

    fun padding(horizontal: Double? = null, vertical: Double? = null): Modifier =
        copy(
            style = style.copy(
                paddingHorizontal = horizontal ?: style.paddingHorizontal,
                paddingVertical = vertical ?: style.paddingVertical
            )
        )

    fun width(dp: Double): Modifier = copy(style = style.copy(width = dp))

    fun height(dp: Double): Modifier = copy(style = style.copy(height = dp))

    fun weight(flex: Double): Modifier = copy(style = style.copy(flex = flex))

    fun fillMaxWidth(): Modifier = copy(style = style.copy(flex = style.flex ?: 1.0))

    fun background(hexColor: String): Modifier =
        copy(style = style.copy(backgroundColor = hexColor))

    fun cornerRadius(dp: Double): Modifier =
        copy(style = style.copy(borderRadius = dp))

    fun alpha(opacity: Double): Modifier =
        copy(style = style.copy(opacity = opacity))

    fun testTag(id: String): Modifier = copy(testTag = id)

    fun clickable(action: () -> Unit): Modifier = copy(onClick = action)

    companion object {
        val Empty = Modifier()
    }
}

class LazyListScope {
    internal val nodes = mutableListOf<SceneNode>()

    fun item(key: String? = null, content: ComposeScope.() -> Unit) {
        val scope = ComposeScope()
        scope.content()
        for (child in scope.children) {
            nodes.add(if (key != null && child.testID == null) child.copy(testID = key) else child)
        }
    }

    fun <T> items(data: List<T>, itemContent: ComposeScope.(index: Int, item: T) -> Unit) {
        data.forEachIndexed { index, element ->
            val scope = ComposeScope()
            scope.itemContent(index, element)
            nodes.addAll(scope.children)
        }
    }
}

class ComposeScope {
    internal val children = mutableListOf<SceneNode>()

    fun Column(
        modifier: Modifier = Modifier.Empty,
        verticalSpacing: Double? = null,
        content: ComposeScope.() -> Unit
    ) {
        val inner = ComposeScope()
        inner.content()
        children.add(
            SceneNode(
                type = "View",
                testID = modifier.testTag,
                style = modifier.style.copy(
                    flexDirection = "column",
                    gap = verticalSpacing ?: modifier.style.gap
                ),
                children = inner.children.toList(),
                onClick = modifier.onClick
            )
        )
    }

    fun Row(
        modifier: Modifier = Modifier.Empty,
        horizontalSpacing: Double? = null,
        content: ComposeScope.() -> Unit
    ) {
        val inner = ComposeScope()
        inner.content()
        children.add(
            SceneNode(
                type = "View",
                testID = modifier.testTag,
                style = modifier.style.copy(
                    flexDirection = "row",
                    gap = horizontalSpacing ?: modifier.style.gap
                ),
                children = inner.children.toList(),
                onClick = modifier.onClick
            )
        )
    }

    fun Box(
        modifier: Modifier = Modifier.Empty,
        content: ComposeScope.() -> Unit
    ) {
        val inner = ComposeScope()
        inner.content()
        children.add(
            SceneNode(
                type = "View",
                testID = modifier.testTag,
                style = modifier.style.copy(position = "relative"),
                children = inner.children.toList(),
                onClick = modifier.onClick
            )
        )
    }

    fun Text(
        text: String,
        modifier: Modifier = Modifier.Empty,
        fontSize: Double = 16.0,
        color: String = "#1C1C1E",
        fontWeight: String? = null
    ) {
        children.add(
            SceneNode(
                type = "Text",
                testID = modifier.testTag,
                text = text,
                accessibilityRole = "text",
                accessibilityLabel = text,
                style = modifier.style.copy(
                    fontSize = fontSize,
                    color = color,
                    fontWeight = fontWeight
                )
            )
        )
    }

    fun Button(
        onClick: () -> Unit,
        modifier: Modifier = Modifier.Empty,
        text: String? = null,
        content: (ComposeScope.() -> Unit)? = null
    ) {
        val inner = ComposeScope()
        if (content != null) {
            inner.content()
        } else if (text != null) {
            inner.Text(text = text, fontSize = 16.0, color = "#FFFFFF", fontWeight = "600")
        }

        val label = text ?: inner.children.firstOrNull { it.type == "Text" }?.text
        children.add(
            SceneNode(
                type = "Button",
                testID = modifier.testTag,
                accessibilityRole = "button",
                accessibilityLabel = label,
                style = modifier.style.copy(
                    padding = modifier.style.padding ?: 12.0,
                    alignItems = modifier.style.alignItems ?: "center",
                    backgroundColor = modifier.style.backgroundColor ?: "#6750A4",
                    borderRadius = modifier.style.borderRadius ?: 12.0
                ),
                children = inner.children.toList(),
                onClick = onClick
            )
        )
    }

    fun LazyColumn(
        modifier: Modifier = Modifier.Empty,
        verticalSpacing: Double = 8.0,
        scrollOffset: Double = 0.0,
        content: LazyListScope.() -> Unit
    ) {
        val listScope = LazyListScope()
        listScope.content()
        children.add(
            SceneNode(
                type = "ScrollView",
                testID = modifier.testTag,
                accessibilityRole = "list",
                scrollOffset = scrollOffset,
                style = modifier.style.copy(
                    flexDirection = "column",
                    gap = verticalSpacing,
                    overflow = "hidden"
                ),
                children = listScope.nodes.toList()
            )
        )
    }
}

fun composeScene(content: ComposeScope.() -> Unit): SceneNode {
    val root = ComposeScope()
    root.content()
    return when (root.children.size) {
        1 -> root.children.first()
        else -> SceneNode(
            type = "View",
            style = SceneStyle(flexDirection = "column"),
            children = root.children.toList()
        )
    }
}

object SceneSerializer {
    fun encodeToJson(node: SceneNode, indent: Int = 0): String {
        val pad = "  ".repeat(indent)
        val innerPad = "  ".repeat(indent + 1)
        val fields = mutableListOf<String>()

        fields.add("${innerPad}\"type\": ${quote(node.type)}")
        node.testID?.let { fields.add("${innerPad}\"testID\": ${quote(it)}") }
        node.text?.let { fields.add("${innerPad}\"text\": ${quote(it)}") }
        node.accessibilityRole?.let { fields.add("${innerPad}\"accessibilityRole\": ${quote(it)}") }
        node.accessibilityLabel?.let { fields.add("${innerPad}\"accessibilityLabel\": ${quote(it)}") }
        node.scrollOffset?.let { fields.add("${innerPad}\"scrollOffset\": ${formatNumber(it)}") }

        fields.add("${innerPad}\"style\": ${encodeStyle(node.style, indent + 1)}")

        if (node.children.isEmpty()) {
            fields.add("${innerPad}\"children\": []")
        } else {
            val renderedChildren = node.children.joinToString(",\n") { child ->
                encodeToJson(child, indent + 2)
            }
            fields.add("${innerPad}\"children\": [\n$renderedChildren\n${innerPad}]")
        }

        return "${pad}{\n${fields.joinToString(",\n")}\n${pad}}"
    }

    private fun encodeStyle(style: SceneStyle, indent: Int): String {
        val pad = "  ".repeat(indent)
        val innerPad = "  ".repeat(indent + 1)
        val entries = mutableListOf<String>()

        style.flexDirection?.let { entries.add("${innerPad}\"flexDirection\": ${quote(it)}") }
        style.padding?.let { entries.add("${innerPad}\"padding\": ${formatNumber(it)}") }
        style.paddingHorizontal?.let { entries.add("${innerPad}\"paddingHorizontal\": ${formatNumber(it)}") }
        style.paddingVertical?.let { entries.add("${innerPad}\"paddingVertical\": ${formatNumber(it)}") }
        style.gap?.let { entries.add("${innerPad}\"gap\": ${formatNumber(it)}") }
        style.width?.let { entries.add("${innerPad}\"width\": ${formatNumber(it)}") }
        style.height?.let { entries.add("${innerPad}\"height\": ${formatNumber(it)}") }
        style.flex?.let { entries.add("${innerPad}\"flex\": ${formatNumber(it)}") }
        style.alignItems?.let { entries.add("${innerPad}\"alignItems\": ${quote(it)}") }
        style.backgroundColor?.let { entries.add("${innerPad}\"backgroundColor\": ${quote(it)}") }
        style.color?.let { entries.add("${innerPad}\"color\": ${quote(it)}") }
        style.fontSize?.let { entries.add("${innerPad}\"fontSize\": ${formatNumber(it)}") }
        style.fontWeight?.let { entries.add("${innerPad}\"fontWeight\": ${quote(it)}") }
        style.borderRadius?.let { entries.add("${innerPad}\"borderRadius\": ${formatNumber(it)}") }
        style.overflow?.let { entries.add("${innerPad}\"overflow\": ${quote(it)}") }
        style.position?.let { entries.add("${innerPad}\"position\": ${quote(it)}") }
        style.opacity?.let { entries.add("${innerPad}\"opacity\": ${formatNumber(it)}") }

        if (entries.isEmpty()) return "{}"
        return "{\n${entries.joinToString(",\n")}\n${pad}}"
    }

    private fun formatNumber(value: Double): String {
        return if (value % 1.0 == 0.0) value.toLong().toString() else value.toString()
    }

    private fun quote(raw: String): String {
        val escaped = buildString(raw.length + 2) {
            append('"')
            for (ch in raw) {
                when (ch) {
                    '\\' -> append("\\\\")
                    '"' -> append("\\\"")
                    '\n' -> append("\\n")
                    '\r' -> append("\\r")
                    '\t' -> append("\\t")
                    else -> append(ch)
                }
            }
            append('"')
        }
        return escaped
    }
}

private fun findByTestId(node: SceneNode, target: String): SceneNode? {
    if (node.testID == target) return node
    for (child in node.children) {
        val found = findByTestId(child, target)
        if (found != null) return found
    }
    return null
}

fun main() {
    var clicks = 0
    val tasks = listOf("Compile Scene IR", "Run Layout Engine", "Capture QA Snapshot")

    val screen = composeScene {
        Column(
            modifier = Modifier.Empty
                .padding(16.0)
                .background("#F6F5F8")
                .testTag("android-home"),
            verticalSpacing = 12.0
        ) {
            Box(
                modifier = Modifier.Empty
                    .padding(12.0)
                    .background("#EDE7F6")
                    .cornerRadius(16.0)
                    .testTag("hero-banner")
            ) {
                Text(
                    text = "OpenPeach Compose",
                    modifier = Modifier.Empty.testTag("hero-title"),
                    fontSize = 22.0,
                    color = "#1C1B1F",
                    fontWeight = "700"
                )
            }

            Row(
                modifier = Modifier.Empty.testTag("action-row"),
                horizontalSpacing = 10.0
            ) {
                Button(
                    onClick = { clicks += 1 },
                    modifier = Modifier.Empty.testTag("run-btn"),
                    text = "Run Check"
                )
                Button(
                    onClick = { clicks += 10 },
                    modifier = Modifier.Empty.background("#4A4458").testTag("reset-btn")
                ) {
                    Text(text = "Reset", color = "#FFFFFF", fontWeight = "600")
                }
            }

            LazyColumn(
                modifier = Modifier.Empty.testTag("task-list"),
                verticalSpacing = 6.0
            ) {
                item(key = "task-header") {
                    Text(text = "Pipeline Tasks", fontSize = 14.0, color = "#49454F")
                }
                items(tasks) { index, title ->
                    Row(
                        modifier = Modifier.Empty
                            .padding(horizontal = 12.0, vertical = 8.0)
                            .background("#FFFFFF")
                            .cornerRadius(10.0)
                            .testTag("task-row-$index"),
                        horizontalSpacing = 8.0
                    ) {
                        Text(text = "${index + 1}. $title", modifier = Modifier.Empty.testTag("task-text-$index"))
                    }
                }
            }
        }
    }

    val json = SceneSerializer.encodeToJson(screen)

    // Verify key assertions
    check(screen.type == "View") { "Expected root View" }
    check(screen.testID == "android-home") { "Expected root testID android-home" }
    check(screen.style.flexDirection == "column") { "Expected column flexDirection" }

    val runBtn = requireNotNull(findByTestId(screen, "run-btn")) { "Missing run-btn" }
    check(runBtn.type == "Button") { "Expected Button node" }
    runBtn.onClick?.invoke()
    check(clicks == 1) { "Expected Button onClick to increment clicks" }

    val listNode = requireNotNull(findByTestId(screen, "task-list")) { "Missing task-list" }
    check(listNode.type == "ScrollView") { "Expected LazyColumn to emit ScrollView" }
    check(listNode.accessibilityRole == "list") { "Expected list accessibilityRole" }
    check(listNode.children.size == 4) { "Expected 1 header + 3 items in LazyColumn" }

    check(json.contains("\"testID\": \"android-home\"")) { "JSON missing root testID" }
    check(json.contains("\"text\": \"OpenPeach Compose\"")) { "JSON missing hero title" }
    check(json.contains("\"accessibilityRole\": \"list\"")) { "JSON missing list role" }
    check(json.contains("\"text\": \"3. Capture QA Snapshot\"")) { "JSON missing third task" }

    println(json)
}
