package androidx.compose.ui.platform

import androidx.compose.ui.Modifier

/**
 * Clean-room `androidx.compose.ui.platform` compatibility shims (`testTag`).
 */

fun Modifier.testTag(tag: String): Modifier =
    Modifier(this.toOpenPeach().testTag(tag))
