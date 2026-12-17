package com.gameverse.app.ui.theme

import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Shapes
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

/**
 * Exact design tokens from the shipping Capacitor app
 * (apps/android/www/index.html :root), so the native shell is the
 * same product visually, not a generic Material theme.
 */
object GvColors {
    val Bg = Color(0xFF0B0620)
    val BgNav = Color(0xF00D0726)
    val Card = Color(0xFF171038)
    val Card2 = Color(0xFF1E1450)
    val Line = Color(0xFF33256E)
    val Purple = Color(0xFF7C3AED)
    val Violet = Color(0xFFA855F7)
    val Magenta = Color(0xFFC026D3)
    val Pink = Color(0xFFE879F9)
    val Text = Color(0xFFF4F1FF)
    val Muted = Color(0xFFA99FD6)
    val ChipText = Color(0xFFD6CCFF)
    val NavMuted = Color(0xFF8F83C4)
    val Gold = Color(0xFFFBBF24)
    val Sky = Color(0xFF38BDF8)
    val ErrorBg = Color(0xFF4A1030)
    val ErrorText = Color(0xFFFFB3C8)
    val Outline = Color(0xFF5B3EA8)

    val PrimaryGradient = Brush.horizontalGradient(listOf(Purple, Violet))
    val CardGradient = Brush.linearGradient(listOf(Card2, Card))
    val WalletGradient = Brush.linearGradient(listOf(Color(0xFF6D28D9), Violet, Magenta))
    val AvatarGradient = Brush.linearGradient(listOf(Color(0xFFF59E0B), Color(0xFFEC4899), Purple))
}

private val GameVerseColors = darkColorScheme(
    primary = GvColors.Purple,
    onPrimary = Color.White,
    secondary = GvColors.Violet,
    onSecondary = Color.White,
    tertiary = GvColors.Gold,
    background = GvColors.Bg,
    onBackground = GvColors.Text,
    surface = GvColors.Card,
    onSurface = GvColors.Text,
    surfaceVariant = GvColors.Card2,
    onSurfaceVariant = GvColors.Muted,
    outline = GvColors.Line,
    error = GvColors.ErrorText,
    onError = GvColors.ErrorBg,
)

private val GameVerseTypography = Typography(
    headlineLarge = TextStyle(
        fontFamily = FontFamily.SansSerif, fontWeight = FontWeight.Black,
        fontSize = 28.sp, lineHeight = 34.sp,
    ),
    headlineMedium = TextStyle(
        fontFamily = FontFamily.SansSerif, fontWeight = FontWeight.Black,
        fontSize = 24.sp, lineHeight = 30.sp,
    ),
    headlineSmall = TextStyle(
        fontFamily = FontFamily.SansSerif, fontWeight = FontWeight.Black,
        fontSize = 20.sp, lineHeight = 26.sp,
    ),
    titleLarge = TextStyle(
        fontFamily = FontFamily.SansSerif, fontWeight = FontWeight.ExtraBold,
        fontSize = 19.sp, lineHeight = 24.sp,
    ),
    titleMedium = TextStyle(
        fontFamily = FontFamily.SansSerif, fontWeight = FontWeight.ExtraBold,
        fontSize = 16.sp, lineHeight = 21.sp,
    ),
    bodyLarge = TextStyle(
        fontFamily = FontFamily.SansSerif, fontSize = 16.sp, lineHeight = 23.sp,
    ),
    bodyMedium = TextStyle(
        fontFamily = FontFamily.SansSerif, fontSize = 14.sp, lineHeight = 21.sp,
    ),
    bodySmall = TextStyle(
        fontFamily = FontFamily.SansSerif, fontSize = 12.5.sp, lineHeight = 17.sp,
    ),
    labelLarge = TextStyle(
        fontFamily = FontFamily.SansSerif, fontWeight = FontWeight.ExtraBold,
        fontSize = 15.sp,
    ),
)

private val GameVerseShapes = Shapes(
    extraSmall = RoundedCornerShape(12.dp),
    small = RoundedCornerShape(16.dp),
    medium = RoundedCornerShape(20.dp),
    large = RoundedCornerShape(22.dp),
    extraLarge = RoundedCornerShape(24.dp),
)

@Composable
fun GameVerseTheme(content: @Composable () -> Unit) {
    MaterialTheme(
        colorScheme = GameVerseColors,
        typography = GameVerseTypography,
        shapes = GameVerseShapes,
        content = content,
    )
}
