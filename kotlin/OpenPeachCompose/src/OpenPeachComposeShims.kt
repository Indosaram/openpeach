package androidx.compose.runtime

import kotlin.reflect.KProperty
import openpeach.compose.MutableState as OpenPeachMutableState
import openpeach.compose.State as OpenPeachState

/**
 * Clean-room `androidx.compose.runtime` compatibility shims delegating directly
 * to `openpeach.compose.*` so real Jetpack Compose code compiles via `kotlinc`
 * without Android SDK JARs.
 */

@Target(
    AnnotationTarget.FUNCTION,
    AnnotationTarget.TYPE,
    AnnotationTarget.TYPE_PARAMETER,
    AnnotationTarget.PROPERTY_GETTER
)
@Retention(AnnotationRetention.RUNTIME)
annotation class Composable

@Target(AnnotationTarget.CLASS)
@Retention(AnnotationRetention.RUNTIME)
annotation class Stable

@Target(AnnotationTarget.CLASS)
@Retention(AnnotationRetention.RUNTIME)
annotation class Immutable

typealias State<T> = OpenPeachState<T>
typealias MutableState<T> = OpenPeachMutableState<T>

fun <T> mutableStateOf(value: T): MutableState<T> =
    openpeach.compose.mutableStateOf(value)

fun mutableIntStateOf(value: Int): MutableState<Int> =
    openpeach.compose.mutableStateOf(value)

fun mutableDoubleStateOf(value: Double): MutableState<Double> =
    openpeach.compose.mutableStateOf(value)

fun mutableFloatStateOf(value: Float): MutableState<Float> =
    openpeach.compose.mutableStateOf(value)

fun <T> remember(calculation: () -> T): T =
    openpeach.compose.remember(key = null, calculation = calculation)

fun <T> remember(key1: Any?, calculation: () -> T): T =
    openpeach.compose.remember(key = key1?.toString(), calculation = calculation)

fun <T> remember(key1: Any?, key2: Any?, calculation: () -> T): T =
    openpeach.compose.remember(key = "${key1?.toString() ?: ""}|${key2?.toString() ?: ""}", calculation = calculation)

fun <T> rememberSaveable(key: String? = null, init: () -> T): T =
    openpeach.compose.remember(key = key, calculation = init)

fun <T> derivedStateOf(calculation: () -> T): State<T> = object : State<T> {
    override val value: T get() = calculation()
}

operator fun <T> State<T>.getValue(thisObj: Any?, property: KProperty<*>?): T = value

operator fun <T> MutableState<T>.setValue(thisObj: Any?, property: KProperty<*>?, value: T) {
    this.value = value
}

fun SideEffect(effect: () -> Unit) {
    effect()
}

fun LaunchedEffect(key1: Any?, block: () -> Unit) {
    // No-op in synchronous Scene IR pass; state mutations happen via interactive events.
}
