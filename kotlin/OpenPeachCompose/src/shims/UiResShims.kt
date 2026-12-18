package androidx.compose.ui.res

/**
 * Clean-room `androidx.compose.ui.res` compatibility shims (`stringResource`, `painterResource`).
 */

data class Painter(val resourcePath: String)

fun stringResource(id: String): String = id

fun stringResource(id: String, vararg formatArgs: Any): String =
    try {
        String.format(id, *formatArgs)
    } catch (_: Throwable) {
        id
    }

fun painterResource(id: String): Painter = Painter(id)
