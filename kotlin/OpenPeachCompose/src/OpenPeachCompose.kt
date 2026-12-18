package openpeach.compose

import kotlin.reflect.KProperty

/**
 * OpenPeachCompose — Clean-room Jetpack Compose-style Kotlin DSL,
 * JSON-serializable StateStore (`remember` / `mutableStateOf`),
 * interactive handler registry, and Scene IR JSON serializer
 * compatible with `@openpeach/core`.
 */

// ---------------------------------------------------------------------------
// Minimal Zero-Dependency JSON Parser & Serializer
// ---------------------------------------------------------------------------

object MiniJson {
    fun quote(raw: String): String {
        val sb = StringBuilder(raw.length + 2)
        sb.append('"')
        for (ch in raw) {
            when (ch) {
                '\\' -> sb.append("\\\\")
                '"' -> sb.append("\\\"")
                '\n' -> sb.append("\\n")
                '\r' -> sb.append("\\r")
                '\t' -> sb.append("\\t")
                '\b' -> sb.append("\\b")
                '\u000C' -> sb.append("\\f")
                else -> {
                    if (ch.code < 0x20) {
                        sb.append("\\u")
                        sb.append(ch.code.toString(16).padStart(4, '0'))
                    } else {
                        sb.append(ch)
                    }
                }
            }
        }
        sb.append('"')
        return sb.toString()
    }

    fun formatNumber(value: Double): String {
        if (value.isNaN() || value.isInfinite()) return "0"
        return if (value % 1.0 == 0.0 && value >= Long.MIN_VALUE.toDouble() && value <= Long.MAX_VALUE.toDouble()) {
            value.toLong().toString()
        } else {
            value.toString()
        }
    }

    fun stringify(value: Any?): String {
        return when (value) {
            null -> "null"
            is Boolean -> if (value) "true" else "false"
            is Int -> value.toString()
            is Long -> value.toString()
            is Float -> formatNumber(value.toDouble())
            is Double -> formatNumber(value)
            is Number -> formatNumber(value.toDouble())
            is String -> quote(value)
            is Map<*, *> -> {
                val entries = value.entries.joinToString(",") { (k, v) ->
                    "${quote(k.toString())}:${stringify(v)}"
                }
                "{$entries}"
            }
            is Iterable<*> -> {
                val items = value.joinToString(",") { stringify(it) }
                "[$items]"
            }
            is Array<*> -> {
                val items = value.joinToString(",") { stringify(it) }
                "[$items]"
            }
            else -> quote(value.toString())
        }
    }

    fun parse(input: String): Any? {
        val parser = Parser(input)
        val value = parser.parseValue()
        parser.skipWhitespace()
        if (!parser.isEnd()) {
            throw IllegalArgumentException("Unexpected trailing JSON content at index ${parser.pos}")
        }
        return value
    }

    @Suppress("UNCHECKED_CAST")
    fun parseObject(input: String): Map<String, Any?> {
        val parsed = parse(input)
        return parsed as? Map<String, Any?>
            ?: throw IllegalArgumentException("Expected JSON object")
    }

    private class Parser(private val s: String) {
        var pos: Int = 0

        fun isEnd(): Boolean = pos >= s.length

        fun skipWhitespace() {
            while (pos < s.length && s[pos].isWhitespace()) pos++
        }

        fun parseValue(): Any? {
            skipWhitespace()
            if (isEnd()) throw IllegalArgumentException("Unexpected end of JSON")
            return when (val ch = s[pos]) {
                '{' -> parseObjectInternal()
                '[' -> parseArrayInternal()
                '"' -> parseStringInternal()
                't' -> {
                    expectLiteral("true")
                    true
                }
                'f' -> {
                    expectLiteral("false")
                    false
                }
                'n' -> {
                    expectLiteral("null")
                    null
                }
                '-', in '0'..'9' -> parseNumberInternal()
                else -> throw IllegalArgumentException("Unexpected character '$ch' at index $pos")
            }
        }

        private fun expectLiteral(lit: String) {
            if (!s.startsWith(lit, pos)) {
                throw IllegalArgumentException("Expected '$lit' at index $pos")
            }
            pos += lit.length
        }

        private fun parseObjectInternal(): Map<String, Any?> {
            pos++ // '{'
            skipWhitespace()
            val result = LinkedHashMap<String, Any?>()
            if (!isEnd() && s[pos] == '}') {
                pos++
                return result
            }
            while (true) {
                skipWhitespace()
                if (isEnd() || s[pos] != '"') {
                    throw IllegalArgumentException("Expected string key at index $pos")
                }
                val key = parseStringInternal()
                skipWhitespace()
                if (isEnd() || s[pos] != ':') {
                    throw IllegalArgumentException("Expected ':' at index $pos")
                }
                pos++
                val value = parseValue()
                result[key] = value
                skipWhitespace()
                if (isEnd()) throw IllegalArgumentException("Unterminated JSON object")
                when (s[pos]) {
                    ',' -> pos++
                    '}' -> {
                        pos++
                        return result
                    }
                    else -> throw IllegalArgumentException("Expected ',' or '}' at index $pos")
                }
            }
        }

        private fun parseArrayInternal(): List<Any?> {
            pos++ // '['
            skipWhitespace()
            val result = ArrayList<Any?>()
            if (!isEnd() && s[pos] == ']') {
                pos++
                return result
            }
            while (true) {
                result.add(parseValue())
                skipWhitespace()
                if (isEnd()) throw IllegalArgumentException("Unterminated JSON array")
                when (s[pos]) {
                    ',' -> pos++
                    ']' -> {
                        pos++
                        return result
                    }
                    else -> throw IllegalArgumentException("Expected ',' or ']' at index $pos")
                }
            }
        }

        private fun parseStringInternal(): String {
            pos++ // '"'
            val sb = StringBuilder()
            while (pos < s.length) {
                val ch = s[pos++]
                when (ch) {
                    '"' -> return sb.toString()
                    '\\' -> {
                        if (pos >= s.length) throw IllegalArgumentException("Unterminated escape sequence")
                        when (val esc = s[pos++]) {
                            '"' -> sb.append('"')
                            '\\' -> sb.append('\\')
                            '/' -> sb.append('/')
                            'b' -> sb.append('\b')
                            'f' -> sb.append('\u000C')
                            'n' -> sb.append('\n')
                            'r' -> sb.append('\r')
                            't' -> sb.append('\t')
                            'u' -> {
                                if (pos + 4 > s.length) throw IllegalArgumentException("Invalid unicode escape")
                                val hex = s.substring(pos, pos + 4)
                                sb.append(hex.toInt(16).toChar())
                                pos += 4
                            }
                            else -> throw IllegalArgumentException("Invalid escape '\\$esc'")
                        }
                    }
                    else -> sb.append(ch)
                }
            }
            throw IllegalArgumentException("Unterminated JSON string")
        }

        private fun parseNumberInternal(): Number {
            val start = pos
            if (s[pos] == '-') pos++
            var isFloat = false
            while (pos < s.length && s[pos] in '0'..'9') pos++
            if (pos < s.length && s[pos] == '.') {
                isFloat = true
                pos++
                while (pos < s.length && s[pos] in '0'..'9') pos++
            }
            if (pos < s.length && (s[pos] == 'e' || s[pos] == 'E')) {
                isFloat = true
                pos++
                if (pos < s.length && (s[pos] == '+' || s[pos] == '-')) pos++
                while (pos < s.length && s[pos] in '0'..'9') pos++
            }
            val token = s.substring(start, pos)
            return if (isFloat) {
                token.toDouble()
            } else {
                val longVal = token.toLong()
                if (longVal in Int.MIN_VALUE..Int.MAX_VALUE) longVal.toInt() else longVal
            }
        }
    }
}

// ---------------------------------------------------------------------------
// State & Remember Store (Explicit Key + Positional scopePath + slotIndex)
// ---------------------------------------------------------------------------

interface State<out T> {
    val value: T
}

interface MutableState<T> : State<T> {
    override var value: T
}

operator fun <T> State<T>.getValue(thisObj: Any?, property: KProperty<*>?): T = value

operator fun <T> MutableState<T>.setValue(thisObj: Any?, property: KProperty<*>?, value: T) {
    this.value = value
}

open class MutableStateImpl<T>(initialValue: T) : MutableState<T> {
    override var value: T = initialValue
}

class StoreBackedMutableState<T>(
    private val store: StateStore,
    val storeKey: String,
    private val templateValue: T
) : MutableState<T> {
    override var value: T
        @Suppress("UNCHECKED_CAST")
        get() {
            val stored = store.getRaw(storeKey)
            return coerceValue(stored, templateValue)
        }
        set(newValue) {
            store.putRaw(storeKey, newValue)
        }
}

@Suppress("UNCHECKED_CAST")
internal fun <T> coerceValue(stored: Any?, template: T): T {
    if (stored == null) {
        return if (template == null) null as T else template
    }
    return when (template) {
        is Int -> when (stored) {
            is Number -> stored.toInt() as T
            else -> template
        }
        is Long -> when (stored) {
            is Number -> stored.toLong() as T
            else -> template
        }
        is Double -> when (stored) {
            is Number -> stored.toDouble() as T
            else -> template
        }
        is Float -> when (stored) {
            is Number -> stored.toFloat() as T
            else -> template
        }
        is Boolean -> (stored as? Boolean ?: template) as T
        is String -> (stored as? String ?: template) as T
        is List<*> -> (stored as? List<*> ?: template) as T
        is Map<*, *> -> (stored as? Map<*, *> ?: template) as T
        else -> {
            if (template != null && template::class.isInstance(stored)) {
                stored as T
            } else if (template == null) {
                stored as T
            } else {
                template
            }
        }
    }
}

internal fun isTypeCompatible(stored: Any?, template: Any?): Boolean {
    if (stored == null || template == null) return true
    return when (template) {
        is Int, is Long, is Double, is Float -> stored is Number
        is Boolean -> stored is Boolean
        is String -> stored is String
        is List<*> -> stored is List<*>
        is Map<*, *> -> stored is Map<*, *>
        else -> template::class.isInstance(stored)
    }
}

class StateStore {
    private val entries = LinkedHashMap<String, Any?>()
    private val scopeStack = ArrayDeque<String>()
    private val slotCounters = HashMap<String, Int>()
    private val priorKeys = HashSet<String>()

    var hasPriorState: Boolean = false
        private set
    var restoredMatches: Int = 0
        private set

    fun beginComposition() {
        scopeStack.clear()
        scopeStack.addLast("root")
        slotCounters.clear()
        restoredMatches = 0
        priorKeys.clear()
        priorKeys.addAll(entries.keys)
        hasPriorState = priorKeys.isNotEmpty()
    }

    fun pushScope(segment: String) {
        val parent = scopeStack.lastOrNull() ?: "root"
        scopeStack.addLast("$parent/$segment")
    }

    fun popScope() {
        if (scopeStack.size > 1) {
            scopeStack.removeLast()
        }
    }

    fun currentScopePath(): String = scopeStack.lastOrNull() ?: "root"

    fun nextSlotKey(explicitKey: String?): String {
        if (explicitKey != null && explicitKey.isNotEmpty()) {
            return "key:$explicitKey"
        }
        val path = currentScopePath()
        val slotIndex = slotCounters.getOrDefault(path, 0)
        slotCounters[path] = slotIndex + 1
        return "pos:$path:$slotIndex"
    }

    fun getRaw(key: String): Any? = entries[key]

    fun putRaw(key: String, value: Any?) {
        entries[key] = value
    }

    fun hasKey(key: String): Boolean = entries.containsKey(key)

    @Suppress("UNCHECKED_CAST")
    fun <T> remember(key: String? = null, calculation: () -> T): T {
        val storeKey = nextSlotKey(key)
        val initial = calculation()

        if (initial is MutableState<*>) {
            val templateVal = initial.value
            if (entries.containsKey(storeKey)) {
                val existing = entries[storeKey]
                if (isTypeCompatible(existing, templateVal)) {
                    if (priorKeys.contains(storeKey)) {
                        restoredMatches++
                    }
                } else {
                    entries[storeKey] = templateVal
                }
            } else {
                entries[storeKey] = templateVal
            }
            return StoreBackedMutableState(this, storeKey, templateVal) as T
        }

        if (entries.containsKey(storeKey)) {
            val existing = entries[storeKey]
            if (isTypeCompatible(existing, initial)) {
                if (priorKeys.contains(storeKey)) {
                    restoredMatches++
                }
                return coerceValue(existing, initial)
            }
        }

        if (isJsonSerializable(initial)) {
            entries[storeKey] = initial
        }
        return initial
    }

    fun snapshotMap(): Map<String, Any?> {
        val out = LinkedHashMap<String, Any?>()
        for ((k, v) in entries) {
            if (isJsonSerializable(v)) {
                out[k] = v
            }
        }
        return out
    }

    fun snapshotToJson(): String = MiniJson.stringify(snapshotMap())

    fun restoreFromMap(map: Map<String, Any?>) {
        entries.clear()
        for ((k, v) in map) {
            entries[k] = v
        }
    }

    fun restoreFromJson(json: String) {
        val parsed = MiniJson.parseObject(json)
        restoreFromMap(parsed)
    }

    fun clear() {
        entries.clear()
        priorKeys.clear()
        slotCounters.clear()
        scopeStack.clear()
        hasPriorState = false
        restoredMatches = 0
    }

    private fun isJsonSerializable(value: Any?): Boolean {
        return when (value) {
            null, is Boolean, is Number, is String -> true
            is List<*> -> value.all { isJsonSerializable(it) }
            is Map<*, *> -> value.entries.all { (k, v) -> k is String && isJsonSerializable(v) }
            else -> false
        }
    }
}

fun <T> mutableStateOf(value: T): MutableState<T> = MutableStateImpl(value)

fun <T> remember(key: String? = null, calculation: () -> T): T {
    val store = CompositionContext.currentStateStore()
    return store?.remember(key, calculation) ?: calculation()
}

// ---------------------------------------------------------------------------
// Interactive Handler Registry (keyed by testID and deterministic node path)
// ---------------------------------------------------------------------------

class HandlerRegistry {
    private val clickHandlers = LinkedHashMap<String, () -> Unit>()
    private val valueChangeHandlers = LinkedHashMap<String, (String) -> Unit>()
    private val scrollHandlers = LinkedHashMap<String, (Double) -> Unit>()

    fun clear() {
        clickHandlers.clear()
        valueChangeHandlers.clear()
        scrollHandlers.clear()
    }

    fun registerTree(root: SceneNode) {
        clear()
        visit(root, "root")
    }

    private fun visit(node: SceneNode, nodePath: String) {
        node.onClick?.let { handler ->
            clickHandlers[nodePath] = handler
            node.testID?.let { clickHandlers[it] = handler }
        }
        node.onValueChange?.let { handler ->
            valueChangeHandlers[nodePath] = handler
            node.testID?.let { valueChangeHandlers[it] = handler }
        }
        node.onScroll?.let { handler ->
            scrollHandlers[nodePath] = handler
            node.testID?.let { scrollHandlers[it] = handler }
        }
        node.children.forEachIndexed { index, child ->
            visit(child, "$nodePath/$index")
        }
    }

    fun dispatchClick(targetId: String?, nodePath: String?): Boolean {
        val handler = (if (!targetId.isNullOrEmpty()) clickHandlers[targetId] else null)
            ?: (if (!nodePath.isNullOrEmpty()) clickHandlers[nodePath] else null)
            ?: return false
        handler.invoke()
        return true
    }

    fun dispatchText(targetId: String?, nodePath: String?, text: String): Boolean {
        val handler = (if (!targetId.isNullOrEmpty()) valueChangeHandlers[targetId] else null)
            ?: (if (!nodePath.isNullOrEmpty()) valueChangeHandlers[nodePath] else null)
            ?: return false
        handler.invoke(text)
        return true
    }

    fun dispatchScroll(targetId: String?, nodePath: String?, deltaY: Double): Boolean {
        val handler = (if (!targetId.isNullOrEmpty()) scrollHandlers[targetId] else null)
            ?: (if (!nodePath.isNullOrEmpty()) scrollHandlers[nodePath] else null)
            ?: return false
        handler.invoke(deltaY)
        return true
    }

    fun registeredClickKeys(): Set<String> = clickHandlers.keys.toSet()
    fun registeredValueChangeKeys(): Set<String> = valueChangeHandlers.keys.toSet()
    fun registeredScrollKeys(): Set<String> = scrollHandlers.keys.toSet()
}

// ---------------------------------------------------------------------------
// Active Composition Context (bridges receiver DSL & @Composable shims)
// ---------------------------------------------------------------------------

object CompositionContext {
    private val stateStoreLocal = ThreadLocal<StateStore?>()
    private val scopeStackLocal = ThreadLocal<ArrayDeque<ComposeScope>?>()
    private val handlerRegistryLocal = ThreadLocal<HandlerRegistry?>()

    fun currentStateStore(): StateStore? = stateStoreLocal.get()

    fun currentScope(): ComposeScope? = scopeStackLocal.get()?.lastOrNull()

    fun requireScope(): ComposeScope =
        currentScope() ?: throw IllegalStateException("No active ComposeScope in CompositionContext")

    fun currentHandlerRegistry(): HandlerRegistry? = handlerRegistryLocal.get()

    fun pushScope(scope: ComposeScope) {
        var stack = scopeStackLocal.get()
        if (stack == null) {
            stack = ArrayDeque()
            scopeStackLocal.set(stack)
        }
        stack.addLast(scope)
    }

    fun popScope() {
        val stack = scopeStackLocal.get()
        if (stack != null && stack.isNotEmpty()) {
            stack.removeLast()
        }
    }

    fun <T> withComposition(
        stateStore: StateStore,
        handlerRegistry: HandlerRegistry? = null,
        block: (ComposeScope) -> T
    ): T {
        val prevStore = stateStoreLocal.get()
        val prevStack = scopeStackLocal.get()
        val prevRegistry = handlerRegistryLocal.get()

        stateStoreLocal.set(stateStore)
        val stack = ArrayDeque<ComposeScope>()
        val rootScope = ComposeScope()
        stack.addLast(rootScope)
        scopeStackLocal.set(stack)
        if (handlerRegistry != null) {
            handlerRegistryLocal.set(handlerRegistry)
        }
        stateStore.beginComposition()

        return try {
            block(rootScope)
        } finally {
            stateStoreLocal.set(prevStore)
            scopeStackLocal.set(prevStack)
            handlerRegistryLocal.set(prevRegistry)
        }
    }
}

// ---------------------------------------------------------------------------
// Material 3 Design Tokens
// ---------------------------------------------------------------------------

data class ColorScheme(
    val primary: String = "#6750A4",
    val onPrimary: String = "#FFFFFF",
    val secondary: String = "#625B71",
    val onSecondary: String = "#FFFFFF",
    val background: String = "#FFFBFE",
    val onBackground: String = "#1C1B1F",
    val surface: String = "#F6F5F8",
    val onSurface: String = "#1C1B1F",
    val surfaceVariant: String = "#EDE7F6",
    val onSurfaceVariant: String = "#49454F",
    val outline: String = "#79747E",
    val error: String = "#B3261E",
    val onError: String = "#FFFFFF"
)

data class Typography(
    val headlineLarge: Double = 32.0,
    val headlineMedium: Double = 28.0,
    val headlineSmall: Double = 24.0,
    val titleLarge: Double = 22.0,
    val titleMedium: Double = 16.0,
    val titleSmall: Double = 14.0,
    val bodyLarge: Double = 16.0,
    val bodyMedium: Double = 14.0,
    val bodySmall: Double = 12.0,
    val labelLarge: Double = 14.0,
    val labelMedium: Double = 12.0,
    val labelSmall: Double = 11.0
)

object MaterialTheme {
    var colorScheme: ColorScheme = ColorScheme()
    var typography: Typography = Typography()
}

// ---------------------------------------------------------------------------
// Scene IR Model & Modifier Chain
// ---------------------------------------------------------------------------

data class SceneStyle(
    val flexDirection: String? = null,
    val padding: Double? = null,
    val paddingHorizontal: Double? = null,
    val paddingVertical: Double? = null,
    val margin: Double? = null,
    val marginHorizontal: Double? = null,
    val marginVertical: Double? = null,
    val gap: Double? = null,
    val width: Double? = null,
    val height: Double? = null,
    val flex: Double? = null,
    val alignItems: String? = null,
    val justifyContent: String? = null,
    val backgroundColor: String? = null,
    val color: String? = null,
    val fontSize: Double? = null,
    val fontWeight: String? = null,
    val borderRadius: Double? = null,
    val borderWidth: Double? = null,
    val borderColor: String? = null,
    val overflow: String? = null,
    val position: String? = null,
    val opacity: Double? = null
)

data class SceneNode(
    val type: String,
    val testID: String? = null,
    val text: String? = null,
    val placeholder: String? = null,
    val imagePath: String? = null,
    val contentMode: String? = null,
    val editable: Boolean? = null,
    val accessibilityRole: String? = null,
    val accessibilityLabel: String? = null,
    val scrollOffset: Double? = null,
    val props: Map<String, Any?>? = null,
    val style: SceneStyle = SceneStyle(),
    val children: List<SceneNode> = emptyList(),
    val onClick: (() -> Unit)? = null,
    val onValueChange: ((String) -> Unit)? = null,
    val onScroll: ((Double) -> Unit)? = null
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

    fun size(dp: Double): Modifier = copy(style = style.copy(width = dp, height = dp))

    fun size(width: Double, height: Double): Modifier = copy(style = style.copy(width = width, height = height))

    fun weight(flex: Double): Modifier = copy(style = style.copy(flex = flex))

    fun fillMaxWidth(): Modifier = copy(style = style.copy(flex = style.flex ?: 1.0))

    fun fillMaxHeight(): Modifier = copy(style = style.copy(flex = style.flex ?: 1.0))

    fun fillMaxSize(): Modifier = copy(style = style.copy(flex = style.flex ?: 1.0))

    fun background(hexColor: String): Modifier =
        copy(style = style.copy(backgroundColor = hexColor))

    fun cornerRadius(dp: Double): Modifier =
        copy(style = style.copy(borderRadius = dp))

    fun border(width: Double, color: String): Modifier =
        copy(style = style.copy(borderWidth = width, borderColor = color))

    fun alpha(opacity: Double): Modifier =
        copy(style = style.copy(opacity = opacity))

    fun testTag(id: String): Modifier = copy(testTag = id)

    fun clickable(action: () -> Unit): Modifier = copy(onClick = action)

    companion object {
        val Empty = Modifier()
    }
}

// ---------------------------------------------------------------------------
// ComposeScope & Primitives
// ---------------------------------------------------------------------------

class LazyListScope {
    internal val nodes = mutableListOf<SceneNode>()

    fun item(key: String? = null, content: ComposeScope.() -> Unit) {
        val store = CompositionContext.currentStateStore()
        val scopeSegment = key ?: "item_${nodes.size}"
        store?.pushScope(scopeSegment)
        val scope = ComposeScope()
        CompositionContext.pushScope(scope)
        try {
            scope.content()
        } finally {
            CompositionContext.popScope()
            store?.popScope()
        }
        for (child in scope.children) {
            nodes.add(if (key != null && child.testID == null) child.copy(testID = key) else child)
        }
    }

    fun <T> items(data: List<T>, itemContent: ComposeScope.(index: Int, item: T) -> Unit) {
        val store = CompositionContext.currentStateStore()
        data.forEachIndexed { index, element ->
            store?.pushScope("items_$index")
            val scope = ComposeScope()
            CompositionContext.pushScope(scope)
            try {
                scope.itemContent(index, element)
            } finally {
                CompositionContext.popScope()
                store?.popScope()
            }
            nodes.addAll(scope.children)
        }
    }

    fun items(count: Int, itemContent: ComposeScope.(index: Int) -> Unit) {
        val store = CompositionContext.currentStateStore()
        for (index in 0 until count) {
            store?.pushScope("items_$index")
            val scope = ComposeScope()
            CompositionContext.pushScope(scope)
            try {
                scope.itemContent(index)
            } finally {
                CompositionContext.popScope()
                store?.popScope()
            }
            nodes.addAll(scope.children)
        }
    }
}

class ComposeScope {
    internal val children = mutableListOf<SceneNode>()

    private inline fun withChildScope(tag: String, block: ComposeScope.() -> Unit): ComposeScope {
        val store = CompositionContext.currentStateStore()
        val index = children.size
        store?.pushScope("${tag}_$index")
        val inner = ComposeScope()
        CompositionContext.pushScope(inner)
        try {
            inner.block()
        } finally {
            CompositionContext.popScope()
            store?.popScope()
        }
        return inner
    }

    fun Column(
        modifier: Modifier = Modifier.Empty,
        verticalSpacing: Double? = null,
        content: ComposeScope.() -> Unit
    ) {
        val inner = withChildScope("col", content)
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
        val inner = withChildScope("row", content)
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
        val inner = withChildScope("box", content)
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

    fun Card(
        modifier: Modifier = Modifier.Empty,
        backgroundColor: String = MaterialTheme.colorScheme.surface,
        cornerRadius: Double = 12.0,
        content: ComposeScope.() -> Unit
    ) {
        val inner = withChildScope("card", content)
        children.add(
            SceneNode(
                type = "View",
                testID = modifier.testTag,
                style = modifier.style.copy(
                    flexDirection = modifier.style.flexDirection ?: "column",
                    padding = modifier.style.padding ?: 14.0,
                    backgroundColor = modifier.style.backgroundColor ?: backgroundColor,
                    borderRadius = modifier.style.borderRadius ?: cornerRadius,
                    borderWidth = modifier.style.borderWidth ?: 1.0,
                    borderColor = modifier.style.borderColor ?: MaterialTheme.colorScheme.outline
                ),
                children = inner.children.toList(),
                onClick = modifier.onClick
            )
        )
    }

    fun Spacer(modifier: Modifier = Modifier.Empty) {
        children.add(
            SceneNode(
                type = "View",
                testID = modifier.testTag,
                style = modifier.style
            )
        )
    }

    fun Text(
        text: String,
        modifier: Modifier = Modifier.Empty,
        fontSize: Double = MaterialTheme.typography.bodyLarge,
        color: String = MaterialTheme.colorScheme.onBackground,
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
                ),
                onClick = modifier.onClick
            )
        )
    }

    fun Button(
        onClick: () -> Unit,
        modifier: Modifier = Modifier.Empty,
        text: String? = null,
        enabled: Boolean = true,
        content: (ComposeScope.() -> Unit)? = null
    ) {
        val inner = withChildScope("btn") {
            if (content != null) {
                content()
            } else if (text != null) {
                Text(
                    text = text,
                    fontSize = MaterialTheme.typography.bodyLarge,
                    color = MaterialTheme.colorScheme.onPrimary,
                    fontWeight = "600"
                )
            }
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
                    backgroundColor = modifier.style.backgroundColor ?: MaterialTheme.colorScheme.primary,
                    borderRadius = modifier.style.borderRadius ?: 12.0,
                    opacity = modifier.style.opacity ?: if (enabled) null else 0.5
                ),
                children = inner.children.toList(),
                onClick = if (enabled) onClick else null
            )
        )
    }

    fun TextField(
        value: String,
        onValueChange: (String) -> Unit,
        modifier: Modifier = Modifier.Empty,
        placeholder: String? = null,
        label: String? = null,
        enabled: Boolean = true
    ) {
        val resolvedPlaceholder = placeholder ?: label
        children.add(
            SceneNode(
                type = "TextInput",
                testID = modifier.testTag,
                text = value,
                placeholder = resolvedPlaceholder,
                editable = enabled,
                accessibilityRole = "textbox",
                accessibilityLabel = label ?: resolvedPlaceholder ?: value,
                style = modifier.style.copy(
                    padding = modifier.style.padding ?: 12.0,
                    backgroundColor = modifier.style.backgroundColor ?: "#FFFFFF",
                    color = modifier.style.color ?: MaterialTheme.colorScheme.onSurface,
                    fontSize = modifier.style.fontSize ?: MaterialTheme.typography.bodyLarge,
                    borderRadius = modifier.style.borderRadius ?: 8.0,
                    borderWidth = modifier.style.borderWidth ?: 1.0,
                    borderColor = modifier.style.borderColor ?: MaterialTheme.colorScheme.outline
                ),
                onValueChange = if (enabled) onValueChange else null
            )
        )
    }

    fun Switch(
        checked: Boolean,
        onCheckedChange: ((Boolean) -> Unit)?,
        modifier: Modifier = Modifier.Empty,
        enabled: Boolean = true
    ) {
        val toggleAction: (() -> Unit)? = if (enabled && onCheckedChange != null) {
            { onCheckedChange.invoke(!checked) }
        } else {
            null
        }
        children.add(
            SceneNode(
                type = "Switch",
                testID = modifier.testTag,
                text = if (checked) "true" else "false",
                accessibilityRole = "switch",
                accessibilityLabel = if (checked) "On" else "Off",
                props = mapOf("checked" to checked, "enabled" to enabled),
                style = modifier.style.copy(
                    width = modifier.style.width ?: 52.0,
                    height = modifier.style.height ?: 32.0,
                    backgroundColor = modifier.style.backgroundColor
                        ?: if (checked) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.surfaceVariant,
                    borderRadius = modifier.style.borderRadius ?: 16.0,
                    opacity = modifier.style.opacity ?: if (enabled) null else 0.5
                ),
                onClick = toggleAction
            )
        )
    }

    fun Image(
        src: String,
        contentDescription: String? = null,
        modifier: Modifier = Modifier.Empty,
        contentMode: String = "cover"
    ) {
        val normalizedSrc = when {
            src.startsWith("/assets/android/") -> src
            src.startsWith("http://") || src.startsWith("https://") || src.startsWith("data:") -> src
            else -> "/assets/android/${src.removePrefix("/")}"
        }
        children.add(
            SceneNode(
                type = "Image",
                testID = modifier.testTag,
                imagePath = normalizedSrc,
                contentMode = contentMode,
                accessibilityRole = "image",
                accessibilityLabel = contentDescription,
                style = modifier.style,
                onClick = modifier.onClick
            )
        )
    }

    fun LazyColumn(
        modifier: Modifier = Modifier.Empty,
        verticalSpacing: Double = 8.0,
        scrollOffset: Double = 0.0,
        onScroll: ((Double) -> Unit)? = null,
        content: LazyListScope.() -> Unit
    ) {
        val store = CompositionContext.currentStateStore()
        val scrollKey = modifier.testTag?.let { "scroll:$it" }
            ?: "scroll:${store?.currentScopePath() ?: "root"}:${children.size}"
        val trackedOffset = remember(scrollKey) { mutableStateOf(scrollOffset) }
        val effectiveOffset = if (scrollOffset != 0.0 && trackedOffset.value == 0.0) {
            scrollOffset
        } else {
            trackedOffset.value
        }

        val listScope = LazyListScope()
        listScope.content()

        val scrollHandler: (Double) -> Unit = { deltaY ->
            val next = (trackedOffset.value + deltaY).coerceAtLeast(0.0)
            trackedOffset.value = next
            onScroll?.invoke(deltaY)
        }

        children.add(
            SceneNode(
                type = "ScrollView",
                testID = modifier.testTag,
                accessibilityRole = "list",
                scrollOffset = effectiveOffset,
                style = modifier.style.copy(
                    flexDirection = "column",
                    gap = verticalSpacing,
                    overflow = "hidden"
                ),
                children = listScope.nodes.toList(),
                onScroll = scrollHandler
            )
        )
    }

    fun MaterialTheme(
        colorScheme: ColorScheme = MaterialTheme.colorScheme,
        typography: Typography = MaterialTheme.typography,
        content: ComposeScope.() -> Unit
    ) {
        val prevColors = MaterialTheme.colorScheme
        val prevType = MaterialTheme.typography
        MaterialTheme.colorScheme = colorScheme
        MaterialTheme.typography = typography
        try {
            this.content()
        } finally {
            MaterialTheme.colorScheme = prevColors
            MaterialTheme.typography = prevType
        }
    }
}

fun composeScene(content: ComposeScope.() -> Unit): SceneNode {
    val activeStore = CompositionContext.currentStateStore()
    return if (activeStore != null) {
        val root = ComposeScope()
        CompositionContext.pushScope(root)
        try {
            root.content()
        } finally {
            CompositionContext.popScope()
        }
        wrapRootChildren(root.children)
    } else {
        val transientStore = StateStore()
        CompositionContext.withComposition(transientStore) { root ->
            root.content()
            wrapRootChildren(root.children)
        }
    }
}

internal fun wrapRootChildren(children: List<SceneNode>): SceneNode {
    return when (children.size) {
        1 -> children.first()
        else -> SceneNode(
            type = "View",
            style = SceneStyle(flexDirection = "column"),
            children = children.toList()
        )
    }
}

// ---------------------------------------------------------------------------
// Scene IR JSON Serializer
// ---------------------------------------------------------------------------

object SceneSerializer {
    fun encodeToJson(node: SceneNode, indent: Int = 0): String {
        val pad = "  ".repeat(indent)
        val innerPad = "  ".repeat(indent + 1)
        val fields = mutableListOf<String>()

        fields.add("${innerPad}\"type\": ${MiniJson.quote(node.type)}")
        node.testID?.let { fields.add("${innerPad}\"testID\": ${MiniJson.quote(it)}") }
        node.text?.let { fields.add("${innerPad}\"text\": ${MiniJson.quote(it)}") }
        node.placeholder?.let { fields.add("${innerPad}\"placeholder\": ${MiniJson.quote(it)}") }
        node.imagePath?.let { fields.add("${innerPad}\"imagePath\": ${MiniJson.quote(it)}") }
        node.contentMode?.let { fields.add("${innerPad}\"contentMode\": ${MiniJson.quote(it)}") }
        node.editable?.let { fields.add("${innerPad}\"editable\": $it") }
        node.accessibilityRole?.let { fields.add("${innerPad}\"accessibilityRole\": ${MiniJson.quote(it)}") }
        node.accessibilityLabel?.let { fields.add("${innerPad}\"accessibilityLabel\": ${MiniJson.quote(it)}") }
        node.scrollOffset?.let { fields.add("${innerPad}\"scrollOffset\": ${MiniJson.formatNumber(it)}") }
        node.props?.takeIf { it.isNotEmpty() }?.let {
            fields.add("${innerPad}\"props\": ${MiniJson.stringify(it)}")
        }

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

    fun encodeCompactJson(node: SceneNode): String {
        val fields = mutableListOf<String>()
        fields.add("\"type\":${MiniJson.quote(node.type)}")
        node.testID?.let { fields.add("\"testID\":${MiniJson.quote(it)}") }
        node.text?.let { fields.add("\"text\":${MiniJson.quote(it)}") }
        node.placeholder?.let { fields.add("\"placeholder\":${MiniJson.quote(it)}") }
        node.imagePath?.let { fields.add("\"imagePath\":${MiniJson.quote(it)}") }
        node.contentMode?.let { fields.add("\"contentMode\":${MiniJson.quote(it)}") }
        node.editable?.let { fields.add("\"editable\":$it") }
        node.accessibilityRole?.let { fields.add("\"accessibilityRole\":${MiniJson.quote(it)}") }
        node.accessibilityLabel?.let { fields.add("\"accessibilityLabel\":${MiniJson.quote(it)}") }
        node.scrollOffset?.let { fields.add("\"scrollOffset\":${MiniJson.formatNumber(it)}") }
        node.props?.takeIf { it.isNotEmpty() }?.let { fields.add("\"props\":${MiniJson.stringify(it)}") }
        fields.add("\"style\":${encodeStyleCompact(node.style)}")
        val childrenJson = node.children.joinToString(",") { encodeCompactJson(it) }
        fields.add("\"children\":[$childrenJson]")
        return "{${fields.joinToString(",")}}"
    }

    private fun encodeStyle(style: SceneStyle, indent: Int): String {
        val pad = "  ".repeat(indent)
        val innerPad = "  ".repeat(indent + 1)
        val entries = styleEntries(style).map { (k, v) -> "${innerPad}\"$k\": $v" }
        if (entries.isEmpty()) return "{}"
        return "{\n${entries.joinToString(",\n")}\n${pad}}"
    }

    private fun encodeStyleCompact(style: SceneStyle): String {
        val entries = styleEntries(style).map { (k, v) -> "\"$k\":$v" }
        return "{${entries.joinToString(",")}}"
    }

    private fun styleEntries(style: SceneStyle): List<Pair<String, String>> {
        val entries = mutableListOf<Pair<String, String>>()
        style.flexDirection?.let { entries.add("flexDirection" to MiniJson.quote(it)) }
        style.padding?.let { entries.add("padding" to MiniJson.formatNumber(it)) }
        style.paddingHorizontal?.let { entries.add("paddingHorizontal" to MiniJson.formatNumber(it)) }
        style.paddingVertical?.let { entries.add("paddingVertical" to MiniJson.formatNumber(it)) }
        style.margin?.let { entries.add("margin" to MiniJson.formatNumber(it)) }
        style.marginHorizontal?.let { entries.add("marginHorizontal" to MiniJson.formatNumber(it)) }
        style.marginVertical?.let { entries.add("marginVertical" to MiniJson.formatNumber(it)) }
        style.gap?.let { entries.add("gap" to MiniJson.formatNumber(it)) }
        style.width?.let { entries.add("width" to MiniJson.formatNumber(it)) }
        style.height?.let { entries.add("height" to MiniJson.formatNumber(it)) }
        style.flex?.let { entries.add("flex" to MiniJson.formatNumber(it)) }
        style.alignItems?.let { entries.add("alignItems" to MiniJson.quote(it)) }
        style.justifyContent?.let { entries.add("justifyContent" to MiniJson.quote(it)) }
        style.backgroundColor?.let { entries.add("backgroundColor" to MiniJson.quote(it)) }
        style.color?.let { entries.add("color" to MiniJson.quote(it)) }
        style.fontSize?.let { entries.add("fontSize" to MiniJson.formatNumber(it)) }
        style.fontWeight?.let { entries.add("fontWeight" to MiniJson.quote(it)) }
        style.borderRadius?.let { entries.add("borderRadius" to MiniJson.formatNumber(it)) }
        style.borderWidth?.let { entries.add("borderWidth" to MiniJson.formatNumber(it)) }
        style.borderColor?.let { entries.add("borderColor" to MiniJson.quote(it)) }
        style.overflow?.let { entries.add("overflow" to MiniJson.quote(it)) }
        style.position?.let { entries.add("position" to MiniJson.quote(it)) }
        style.opacity?.let { entries.add("opacity" to MiniJson.formatNumber(it)) }
        return entries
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
