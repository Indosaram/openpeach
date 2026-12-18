package com.openpeach.demo

import androidx.compose.foundation.layout.Column
import androidx.compose.material3.Button
import androidx.compose.material3.Text
import androidx.compose.material3.TextField
import androidx.compose.runtime.Composable
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import openpeach.compose.ComposeScope

@Composable
fun ComposeScope.MainScreen() {
    val count = remember("counter") { mutableStateOf(0) }
    val name = remember("name") { mutableStateOf("") }

    Column(modifier = Modifier.testTag("root-col")) {
        Text(
            text = "OpenPeach Compose Demo",
            modifier = Modifier.testTag("title-label")
        )
        Text(
            text = "Count: " + count.value,
            modifier = Modifier.testTag("counter-label")
        )
        Text(
            text = "Hello " + (if (name.value.isEmpty()) "Android" else name.value),
            modifier = Modifier.testTag("greeting-label")
        )
        Button(
            onClick = { count.value = count.value + 1 },
            modifier = Modifier.testTag("increment-btn")
        ) {
            Text(text = "Increment")
        }
        TextField(
            value = name.value,
            onValueChange = { next -> name.value = next },
            modifier = Modifier.testTag("name-input")
        )
    }
}
