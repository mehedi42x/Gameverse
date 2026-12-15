package com.gameverse.app.ui.theme

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color

private val GameVerseColors = darkColorScheme(
    primary = Color(0xFF7C5CFF),
    onPrimary = Color.White,
    secondary = Color(0xFF00C2A8),
    background = Color(0xFF0B1020),
    onBackground = Color(0xFFF2F4FF),
    surface = Color(0xFF161D33),
    onSurface = Color(0xFFF2F4FF),
    surfaceVariant = Color(0xFF202A47),
    onSurfaceVariant = Color(0xFFB9C2E0),
    error = Color(0xFFFF6B81),
)

@Composable
fun GameVerseTheme(content: @Composable () -> Unit) {
    MaterialTheme(colorScheme = GameVerseColors, content = content)
}
