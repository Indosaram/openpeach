package androidx.compose.ui.graphics

/**
 * Clean-room `androidx.compose.ui.graphics` compatibility shims (`Color`).
 */

data class Color(val hex: String) {
    constructor(argb: Long) : this(argbToHex(argb))
    constructor(argb: Int) : this(argbToHex(argb.toLong() and 0xFFFFFFFFL))

    companion object {
        val Unspecified = Color("")
        val Transparent = Color("#00000000")
        val Black = Color("#000000")
        val DarkGray = Color("#444444")
        val Gray = Color("#888888")
        val LightGray = Color("#CCCCCC")
        val White = Color("#FFFFFF")
        val Red = Color("#FF3B30")
        val Green = Color("#34C759")
        val Blue = Color("#007AFF")
        val Yellow = Color("#FFCC00")
        val Cyan = Color("#32ADE6")
        val Magenta = Color("#FF2D55")

        private fun argbToHex(argb: Long): String {
            val a = (argb ushr 24) and 0xFF
            val r = (argb ushr 16) and 0xFF
            val g = (argb ushr 8) and 0xFF
            val b = argb and 0xFF
            return if (a == 0xFFL || (argb <= 0xFFFFFFL && a == 0L)) {
                String.format("#%02X%02X%02X", r, g, b)
            } else {
                String.format("#%02X%02X%02X%02X", r, g, b, a)
            }
        }
    }

    val isSpecified: Boolean get() = hex.isNotEmpty()
}
