package openpeach.compose

import java.io.BufferedReader
import java.io.File
import java.io.InputStreamReader
import java.io.PrintStream
import java.lang.reflect.InvocationTargetException
import java.lang.reflect.Method
import java.lang.reflect.Modifier as JavaModifier
import java.net.URL
import java.net.URLClassLoader

/**
 * OpenPeachRuntimeHost — Persistent NDJSON stdio server for hot-swappable
 * Kotlin / Jetpack Compose Scene IR evaluation.
 *
 * Isolation invariant:
 *   - User `classesDir` is strictly excluded from the parent JVM classpath.
 *   - Each `load` command instantiates a fresh child `URLClassLoader` for the
 *     newly compiled user classes and closes the previous `URLClassLoader` on swap.
 *   - Compatible `remember` state is preserved across reloads via `StateStore`.
 */
class OpenPeachRuntimeHost(
    private val protocolOut: PrintStream = System.out
) {
    private val stateStore = StateStore()
    private val handlerRegistry = HandlerRegistry()

    private var activeClassLoader: URLClassLoader? = null
    private var activeEntryClass: Class<*>? = null
    private var activeEntryMethod: Method? = null
    private var activeEntryInstance: Any? = null
    private var classLoaderId: Int = 0

    fun handleRequestLine(rawLine: String): String {
        val trimmed = rawLine.trim()
        if (trimmed.isEmpty()) return ""

        val req: Map<String, Any?> = try {
            MiniJson.parseObject(trimmed)
        } catch (e: Throwable) {
            return errorResponse(null, "evaluate", "Malformed JSON request: ${e.message ?: e::class.simpleName}")
        }

        val id = req["id"]
        val cmd = req["cmd"] as? String
            ?: return errorResponse(id, "evaluate", "Missing required 'cmd' field")

        return when (cmd) {
            "load" -> handleLoad(id, req)
            "render" -> handleRender(id)
            "input" -> handleInput(id, req)
            "shutdown" -> handleShutdown(id)
            else -> errorResponse(id, "evaluate", "Unknown command: $cmd")
        }
    }

    private fun handleLoad(id: Any?, req: Map<String, Any?>): String {
        val classesDir = req["classesDir"] as? String
        if (classesDir.isNullOrBlank()) {
            return errorResponse(id, "evaluate", "Missing required 'classesDir' for load command")
        }
        val entryClassName = req["entryClass"] as? String
        if (entryClassName.isNullOrBlank()) {
            return errorResponse(id, "evaluate", "Missing required 'entryClass' for load command")
        }
        val entryFunction = (req["entryFunction"] as? String)?.takeIf { it.isNotBlank() }

        val dirFile = File(classesDir)
        if (!dirFile.exists()) {
            return errorResponse(id, "evaluate", "classesDir does not exist: $classesDir")
        }

        val urls = mutableListOf<URL>()
        urls.add(dirFile.toURI().toURL())
        val extraClasspath = req["classpath"] as? List<*>
        if (extraClasspath != null) {
            for (item in extraClasspath) {
                val p = item as? String ?: continue
                val f = File(p)
                if (f.exists()) urls.add(f.toURI().toURL())
            }
        }

        val newLoader = URLClassLoader(urls.toTypedArray(), OpenPeachRuntimeHost::class.java.classLoader)
        val resolvedClass: Class<*>
        val resolvedEntry: ResolvedEntry
        try {
            resolvedClass = newLoader.loadClass(entryClassName)
            resolvedEntry = resolveEntryMethod(resolvedClass, entryFunction)
                ?: throw NoSuchMethodException(
                    "No compatible entry Composable '${entryFunction ?: "App/MainScreen/OpenPeachEntry"}' found on $entryClassName"
                )
        } catch (e: Throwable) {
            safeClose(newLoader)
            val unwrapped = unwrapError(e)
            return errorResponse(id, "evaluate", unwrapped.message ?: unwrapped.toString())
        }

        // Snapshot prior state before applying incoming snapshot so we can roll back if render fails
        val previousSnapshot = stateStore.snapshotMap()
        @Suppress("UNCHECKED_CAST")
        val incomingSnapshot = req["stateSnapshot"] as? Map<String, Any?>
        if (incomingSnapshot != null) {
            stateStore.restoreFromMap(incomingSnapshot)
        }

        val renderedScene: SceneNode
        try {
            renderedScene = invokeEntry(resolvedEntry.method, resolvedEntry.instance)
        } catch (e: Throwable) {
            // Keep previous classloader & state intact on render failure
            stateStore.restoreFromMap(previousSnapshot)
            safeClose(newLoader)
            val unwrapped = unwrapError(e)
            return errorResponse(id, "render", unwrapped.message ?: unwrapped.toString())
        }

        // Swap succeeded: close the previous URLClassLoader to avoid FD / class leaks
        val oldLoader = activeClassLoader
        activeClassLoader = newLoader
        activeEntryClass = resolvedClass
        activeEntryMethod = resolvedEntry.method
        activeEntryInstance = resolvedEntry.instance
        classLoaderId += 1
        safeClose(oldLoader)

        val statePreserved = stateStore.hasPriorState && stateStore.restoredMatches > 0
        return successSceneResponse(
            id = id,
            scene = renderedScene,
            statePreserved = statePreserved,
            extraFields = mapOf("classLoaderId" to classLoaderId)
        )
    }

    private fun handleRender(id: Any?): String {
        val method = activeEntryMethod
            ?: return errorResponse(id, "evaluate", "No composable loaded; call 'load' first")
        return try {
            val scene = invokeEntry(method, activeEntryInstance)
            val statePreserved = stateStore.hasPriorState && stateStore.restoredMatches > 0
            successSceneResponse(id = id, scene = scene, statePreserved = statePreserved)
        } catch (e: Throwable) {
            val unwrapped = unwrapError(e)
            errorResponse(id, "render", unwrapped.message ?: unwrapped.toString())
        }
    }

    private fun handleInput(id: Any?, req: Map<String, Any?>): String {
        val method = activeEntryMethod
            ?: return errorResponse(id, "evaluate", "No composable loaded; call 'load' first")
        val inputType = (req["type"] as? String)?.lowercase()
            ?: return errorResponse(id, "evaluate", "Missing required 'type' for input command")
        val targetId = req["targetId"] as? String
        val nodePath = req["nodePath"] as? String

        val handled: Boolean = try {
            when (inputType) {
                "tap", "click", "press" -> handlerRegistry.dispatchClick(targetId, nodePath)
                "text", "input", "changetext", "change_text" -> {
                    val text = req["text"] as? String ?: ""
                    handlerRegistry.dispatchText(targetId, nodePath, text)
                }
                "scroll" -> {
                    val deltaY = (req["deltaY"] as? Number)?.toDouble() ?: 0.0
                    handlerRegistry.dispatchScroll(targetId, nodePath, deltaY)
                }
                else -> false
            }
        } catch (e: Throwable) {
            val unwrapped = unwrapError(e)
            return errorResponse(id, "render", "Input handler threw: ${unwrapped.message ?: unwrapped}")
        }

        return try {
            val scene = invokeEntry(method, activeEntryInstance)
            val statePreserved = stateStore.hasPriorState && stateStore.restoredMatches > 0
            successSceneResponse(
                id = id,
                scene = scene,
                statePreserved = statePreserved,
                extraFields = mapOf("handled" to handled)
            )
        } catch (e: Throwable) {
            val unwrapped = unwrapError(e)
            errorResponse(id, "render", unwrapped.message ?: unwrapped.toString())
        }
    }

    private fun handleShutdown(id: Any?): String {
        safeClose(activeClassLoader)
        activeClassLoader = null
        activeEntryClass = null
        activeEntryMethod = null
        activeEntryInstance = null
        stateStore.clear()
        handlerRegistry.clear()
        val idPart = if (id != null) "\"id\":${MiniJson.stringify(id)}," else ""
        return "{${idPart}\"ok\":true,\"shutdown\":true}"
    }

    private data class ResolvedEntry(val method: Method, val instance: Any?)

    private fun resolveEntryMethod(clazz: Class<*>, requestedName: String?): ResolvedEntry? {
        val candidateInstance = try {
            val field = clazz.getField("INSTANCE")
            if (JavaModifier.isStatic(field.modifiers)) field.get(null) else null
        } catch (_: Throwable) {
            null
        }

        val methods = clazz.declaredMethods.filter { JavaModifier.isPublic(it.modifiers) }
        val namesToTry = if (requestedName != null) {
            listOf(requestedName)
        } else {
            listOf("App", "MainScreen", "OpenPeachEntry", "render")
        }

        for (name in namesToTry) {
            // 1. Static zero-arg
            val staticZero = methods.firstOrNull {
                it.name == name && JavaModifier.isStatic(it.modifiers) && it.parameterCount == 0
            }
            if (staticZero != null) return ResolvedEntry(staticZero, null)

            // 2. Static ComposeScope receiver (fun ComposeScope.App())
            val staticScope = methods.firstOrNull {
                it.name == name &&
                    JavaModifier.isStatic(it.modifiers) &&
                    it.parameterCount == 1 &&
                    it.parameterTypes[0] == ComposeScope::class.java
            }
            if (staticScope != null) return ResolvedEntry(staticScope, null)

            // 3. Kotlin object singleton method
            if (candidateInstance != null) {
                val instZero = methods.firstOrNull {
                    it.name == name && !JavaModifier.isStatic(it.modifiers) && it.parameterCount == 0
                }
                if (instZero != null) return ResolvedEntry(instZero, candidateInstance)

                val instScope = methods.firstOrNull {
                    it.name == name &&
                        !JavaModifier.isStatic(it.modifiers) &&
                        it.parameterCount == 1 &&
                        it.parameterTypes[0] == ComposeScope::class.java
                }
                if (instScope != null) return ResolvedEntry(instScope, candidateInstance)
            }
        }

        // Fallback: any public static zero-arg method annotated with @Composable
        if (requestedName == null) {
            val composableFallback = methods.firstOrNull { method ->
                JavaModifier.isStatic(method.modifiers) &&
                    method.parameterCount == 0 &&
                    method.annotations.any { it.annotationClass.simpleName == "Composable" }
            }
            if (composableFallback != null) {
                return ResolvedEntry(composableFallback, null)
            }
        }

        return null
    }

    private fun invokeEntry(method: Method, instance: Any?): SceneNode {
        return CompositionContext.withComposition(stateStore, handlerRegistry) { rootScope ->
            val result = if (method.parameterCount == 1 && method.parameterTypes[0] == ComposeScope::class.java) {
                method.invoke(instance, rootScope)
            } else {
                method.invoke(instance)
            }
            val scene = when (result) {
                is SceneNode -> result
                else -> wrapRootChildren(rootScope.children)
            }
            handlerRegistry.registerTree(scene)
            scene
        }
    }

    private fun successSceneResponse(
        id: Any?,
        scene: SceneNode,
        statePreserved: Boolean,
        extraFields: Map<String, Any?> = emptyMap()
    ): String {
        val parts = mutableListOf<String>()
        if (id != null) parts.add("\"id\":${MiniJson.stringify(id)}")
        parts.add("\"ok\":true")
        parts.add("\"scene\":${SceneSerializer.encodeCompactJson(scene)}")
        parts.add("\"stateSnapshot\":${stateStore.snapshotToJson()}")
        parts.add("\"statePreserved\":$statePreserved")
        for ((k, v) in extraFields) {
            parts.add("${MiniJson.quote(k)}:${MiniJson.stringify(v)}")
        }
        return "{${parts.joinToString(",")}}"
    }

    private fun errorResponse(id: Any?, phase: String, message: String): String {
        val parts = mutableListOf<String>()
        if (id != null) parts.add("\"id\":${MiniJson.stringify(id)}")
        parts.add("\"ok\":false")
        parts.add("\"phase\":${MiniJson.quote(phase)}")
        parts.add("\"error\":${MiniJson.quote(message)}")
        return "{${parts.joinToString(",")}}"
    }

    private fun unwrapError(t: Throwable): Throwable {
        var cur = t
        while (cur is InvocationTargetException && cur.targetException != null) {
            cur = cur.targetException
        }
        return cur
    }

    private fun safeClose(loader: URLClassLoader?) {
        if (loader == null) return
        try {
            loader.close()
        } catch (_: Throwable) {
            // Ignore close errors during cleanup
        }
    }

    fun runStdioLoop() {
        val reader = BufferedReader(InputStreamReader(System.`in`, Charsets.UTF_8))
        while (true) {
            val line = reader.readLine() ?: break
            val trimmed = line.trim()
            if (trimmed.isEmpty()) continue
            val response = handleRequestLine(trimmed)
            if (response.isNotEmpty()) {
                protocolOut.println(response)
                protocolOut.flush()
            }
            if (trimmed.contains("\"shutdown\"")) {
                // Check if this was actually a shutdown command
                try {
                    val parsed = MiniJson.parseObject(trimmed)
                    if (parsed["cmd"] == "shutdown") break
                } catch (_: Throwable) {
                    // Continue loop on non-shutdown malformed JSON
                }
            }
        }
    }
}

fun main() {
    val protocolOut = System.out
    // Redirect user println() output to stderr so NDJSON stdout stays strictly well-formed
    System.setOut(System.err)
    val host = OpenPeachRuntimeHost(protocolOut)
    host.runStdioLoop()
}
