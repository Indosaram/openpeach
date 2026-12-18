package androidx.compose.ui.unit

/**
 * Clean-room `androidx.compose.ui.unit` compatibility shims (`Dp`, `TextUnit`, `.dp`, `.sp`).
 */

data class Dp(val value: Double) {
    operator fun plus(other: Dp): Dp = Dp(value + other.value)
    operator fun minus(other: Dp): Dp = Dp(value - other.value)
    operator fun times(factor: Int): Dp = Dp(value * factor)
    operator fun times(factor: Double): Dp = Dp(value * factor)
    operator fun div(divisor: Int): Dp = Dp(value / divisor)
}

data class TextUnit(val value: Double) {
    companion object {
        val Unspecified = TextUnit(Double.NaN)
    }
    val isSpecified: Boolean get() = !value.isNaN()
}

val Int.dp: Dp get() = Dp(this.toDouble())
val Double.dp: Dp get() = Dp(this)
val Float.dp: Dp get() = Dp(this.toDouble())

val Int.sp: TextUnit get() = TextUnit(this.toDouble())
val Double.sp: TextUnit get() = TextUnit(this)
val Float.sp: TextUnit get() = TextUnit(this.toDouble())
