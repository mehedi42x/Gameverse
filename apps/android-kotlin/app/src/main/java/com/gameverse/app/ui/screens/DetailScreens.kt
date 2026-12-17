package com.gameverse.app.ui.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Slider
import androidx.compose.material3.SliderDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.gameverse.app.core.AppConfig
import com.gameverse.app.data.model.Game
import com.gameverse.app.data.settings.GraphicsQuality
import com.gameverse.app.nativebridge.NativeRuntime
import com.gameverse.app.ui.AppState
import com.gameverse.app.ui.Destination
import com.gameverse.app.ui.components.AssetImage
import com.gameverse.app.ui.components.GameChips
import com.gameverse.app.ui.components.GameThumb
import com.gameverse.app.ui.components.GvButton
import com.gameverse.app.ui.components.GvCard
import com.gameverse.app.ui.components.GvChip
import com.gameverse.app.ui.components.GvIcon
import com.gameverse.app.ui.components.GvIconButton
import com.gameverse.app.ui.components.GvOutlineButton
import com.gameverse.app.ui.components.GvRow
import com.gameverse.app.ui.components.GvSwitch
import com.gameverse.app.ui.components.GvTextField
import com.gameverse.app.ui.components.GvTopBar
import com.gameverse.app.ui.components.LogoImage
import com.gameverse.app.ui.components.RemoteImage
import com.gameverse.app.ui.components.SectionTitle
import com.gameverse.app.ui.components.gameGradient
import com.gameverse.app.ui.theme.GvColors

/**
 * Login / Register / Game details / Settings, mirroring the
 * Capacitor screens (logo header, pill buttons, hero + chips +
 * Play with Friend + Private toggle, settings row list).
 */
@Composable
fun AuthScreen(
    state: AppState,
    initialRegisterMode: Boolean = false,
    onGuest: () -> Unit = {},
) {
    var registerMode by remember(initialRegisterMode) { mutableStateOf(initialRegisterMode) }
    var email by remember { mutableStateOf("") }
    var username by remember { mutableStateOf("") }
    var password by remember { mutableStateOf("") }
    var mfaCode by remember { mutableStateOf("") }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(horizontal = 18.dp, vertical = 18.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Spacer(Modifier.height(if (registerMode) 28.dp else 44.dp))
        LogoImage(size = 92.dp, corner = 26.dp)
        Text(
            text = "GAMEVERSE",
            color = GvColors.Text,
            fontSize = 30.sp,
            fontWeight = FontWeight.Black,
            letterSpacing = 2.sp,
            modifier = Modifier.padding(top = 18.dp),
        )
        Text(
            text = if (registerMode) {
                "ONE ACCOUNT · PLAYER + DEVELOPER"
            } else {
                "YOUR WORLD. YOUR GAMES."
            },
            color = Color(0xFFC4B5FD),
            fontSize = 12.sp,
            fontWeight = FontWeight.Bold,
            letterSpacing = 3.sp,
            modifier = Modifier.padding(top = 6.dp, bottom = 8.dp),
        )
        GvTextField(
            label = "Email",
            value = email,
            onValueChange = { email = it },
            placeholder = "you@example.com",
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Email),
        )
        if (registerMode) {
            GvTextField(
                label = "Username",
                value = username,
                onValueChange = { username = it },
                placeholder = "3-20 letters, numbers, _",
            )
        }
        GvTextField(
            label = "Password",
            value = password,
            onValueChange = { password = it },
            placeholder = if (registerMode) "At least 8 characters" else "Your password",
            password = true,
        )
        if (!registerMode) {
            GvTextField(
                label = "Authenticator code (if enabled)",
                value = mfaCode,
                onValueChange = { input -> mfaCode = input.filter { it.isDigit() }.take(8) },
                placeholder = "6-digit code",
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.NumberPassword),
            )
        }
        Spacer(Modifier.height(16.dp))
        GvButton(
            text = if (registerMode) "Sign up" else "Log in",
            onClick = {
                if (registerMode) {
                    state.register(email, username, password)
                } else {
                    state.login(email, password, mfaCode.ifBlank { null })
                }
            },
            enabled = !state.loading && email.isNotBlank() && password.isNotBlank() &&
                (!registerMode || username.isNotBlank()),
        )
        Spacer(Modifier.height(16.dp))
        if (registerMode) {
            Text(
                text = "Already have an account? Log in",
                color = Color(0xFFC4B5FD),
                fontSize = 15.sp,
                fontWeight = FontWeight.Bold,
                modifier = Modifier
                    .clickable { registerMode = false }
                    .padding(10.dp),
            )
        } else {
            GvOutlineButton("Create account", onClick = { registerMode = true })
            Text(
                text = "Play as guest",
                color = Color(0xFFC4B5FD),
                fontSize = 15.sp,
                fontWeight = FontWeight.Bold,
                modifier = Modifier
                    .clickable { onGuest() }
                    .padding(10.dp),
            )
        }
    }
}

@Composable
fun GameDetailsScreen(state: AppState, game: Game) {
    var privateRoom by remember(game.id) { mutableStateOf(false) }
    var favorite by remember(game.id) { mutableStateOf(false) }
    var showRating by remember(game.id) { mutableStateOf(false) }
    var pickedStars by remember(game.id) { mutableStateOf(0) }
    val localVersion = state.localVersion(game.id)

    LazyColumn(
        modifier = Modifier.fillMaxSize(),
        contentPadding = PaddingValues(start = 18.dp, end = 18.dp, bottom = 24.dp),
    ) {
        item {
            Column(modifier = Modifier.padding(top = 6.dp)) {
                GvIconButton("back", "Back") { state.closeGame() }
                Spacer(Modifier.height(14.dp))
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(230.dp)
                        .shadow(20.dp, RoundedCornerShape(24.dp), ambientColor = Color.Black)
                        .clip(RoundedCornerShape(24.dp))
                        .background(gameGradient(game))
                        .border(1.5.dp, GvColors.Line, RoundedCornerShape(24.dp)),
                    contentAlignment = Alignment.Center,
                ) {
                    if (!game.thumbnailUrl.isNullOrBlank()) {
                        RemoteImage(game.thumbnailUrl, game.title, Modifier.fillMaxSize())
                    } else {
                        GvIcon("controller", size = 74.dp)
                    }
                    Box(
                        modifier = Modifier
                            .fillMaxSize()
                            .background(
                                Brush.verticalGradient(
                                    listOf(Color(0x140B0620), Color(0x660B0620)),
                                ),
                            ),
                    )
                }
            }
            Spacer(Modifier.height(18.dp))
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(
                    text = game.title,
                    color = GvColors.Text,
                    fontSize = 28.sp,
                    lineHeight = 34.sp,
                    fontWeight = FontWeight.Black,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f, fill = false),
                )
                Text(
                    text = " ✔",
                    color = GvColors.Sky,
                    fontSize = 20.sp,
                    fontWeight = FontWeight.Black,
                )
            }
            Text(
                text = "By ${game.developerUsername} · ▶ ${game.playCount} plays",
                color = GvColors.Muted,
                fontSize = 14.sp,
            )
            Row(
                modifier = Modifier.padding(top = 12.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                Row(
                    modifier = Modifier
                        .clip(RoundedCornerShape(999.dp))
                        .background(Color(0xBF1E1450))
                        .border(1.5.dp, GvColors.Line, RoundedCornerShape(999.dp))
                        .clickable { showRating = !showRating }
                        .padding(horizontal = 16.dp, vertical = 10.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(7.dp),
                ) {
                    Text("★", color = GvColors.Gold, fontSize = 18.sp)
                    Text(
                        text = if (game.ratingAvg != null && game.ratingCount > 0) {
                            "${"%.1f".format(game.ratingAvg)} (${game.ratingCount})"
                        } else {
                            "No ratings yet"
                        },
                        color = Color.White,
                        fontSize = 14.5.sp,
                        fontWeight = FontWeight.ExtraBold,
                    )
                }
                RoundAction(
                    text = if (favorite) "★" else "☆",
                    active = favorite,
                    onClick = {
                        favorite = !favorite
                        state.message = if (favorite) {
                            "Added to favorites"
                        } else {
                            "Removed from favorites"
                        }
                    },
                )
                RoundAction(
                    text = "⤴",
                    active = false,
                    onClick = { state.message = "Share link: gameverse://game/${game.id}" },
                )
            }
            if (showRating) {
                GvCard(modifier = Modifier.padding(top = 14.dp)) {
                    Text(
                        "Rate ${game.title}",
                        color = GvColors.Text,
                        fontSize = 19.sp,
                        fontWeight = FontWeight.ExtraBold,
                        textAlign = TextAlign.Center,
                        modifier = Modifier.fillMaxWidth(),
                    )
                    Text(
                        "Tap a star — 5 is best.",
                        color = GvColors.Muted,
                        fontSize = 14.sp,
                        textAlign = TextAlign.Center,
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(top = 4.dp),
                    )
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(vertical = 14.dp),
                        horizontalArrangement = Arrangement.Center,
                    ) {
                        (1..5).forEach { stars ->
                            Text(
                                text = "★",
                                color = if (stars <= pickedStars) {
                                    GvColors.Gold
                                } else {
                                    GvColors.Line
                                },
                                fontSize = 40.sp,
                                modifier = Modifier
                                    .clickable { pickedStars = stars }
                                    .padding(horizontal = 4.dp),
                            )
                        }
                    }
                    GvButton(
                        "Submit rating",
                        onClick = {
                            if (pickedStars > 0) {
                                state.rateGame(game, pickedStars)
                                showRating = false
                            }
                        },
                        enabled = pickedStars > 0,
                    )
                    Spacer(Modifier.height(12.dp))
                    GvOutlineButton("Cancel", onClick = { showRating = false })
                }
            }
            GameChips(game)
            if (game.maxPlayers > 1) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(top = 16.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    Row(
                        modifier = Modifier
                            .weight(1f)
                            .clip(RoundedCornerShape(999.dp))
                            .background(Color(0x99171038))
                            .border(1.5.dp, GvColors.Outline, RoundedCornerShape(999.dp))
                            .clickable { state.navigate(Destination.FRIENDS) }
                            .padding(horizontal = 18.dp, vertical = 14.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.Center,
                    ) {
                        GvIcon("friends", size = 22.dp)
                        Spacer(Modifier.size(8.dp))
                        Text(
                            "Play with Friend",
                            color = GvColors.Text,
                            fontSize = 15.sp,
                            fontWeight = FontWeight.ExtraBold,
                            maxLines = 1,
                        )
                    }
                    Column(horizontalAlignment = Alignment.CenterHorizontally) {
                        Text(
                            "Private",
                            color = GvColors.Text,
                            fontSize = 13.sp,
                            fontWeight = FontWeight.Bold,
                        )
                        Text(
                            if (privateRoom) "On · invited only" else "Off · public fill",
                            color = GvColors.Muted,
                            fontSize = 10.5.sp,
                        )
                    }
                    GvSwitch(privateRoom, onCheckedChange = { privateRoom = it })
                }
            }
            Spacer(Modifier.height(16.dp))
            GvButton(
                text = when {
                    !state.isSignedIn -> "▶ Play"
                    localVersion != null && localVersion == game.currentVersion -> "▶ Play"
                    localVersion != null -> "▶ Update & Play"
                    else -> "▶ Play"
                },
                onClick = { state.playGame(game) },
            )
            SectionTitle("Screenshots")
            LazyRow(horizontalArrangement = Arrangement.spacedBy(14.dp)) {
                items(listOf(0, 1), key = { "shot-$it" }) { index ->
                    Box(
                        modifier = Modifier
                            .size(width = 252.dp, height = 148.dp)
                            .clip(RoundedCornerShape(18.dp))
                            .background(gameGradient(game))
                            .border(1.5.dp, GvColors.Line, RoundedCornerShape(18.dp)),
                        contentAlignment = Alignment.Center,
                    ) {
                        when {
                            index == 0 && !game.thumbnailUrl.isNullOrBlank() ->
                                RemoteImage(
                                    game.thumbnailUrl,
                                    "${game.title} screenshot",
                                    Modifier.fillMaxSize(),
                                )
                            index == 1 ->
                                AssetImage(
                                    "welcome.webp",
                                    "${game.title} screenshot",
                                    Modifier.fillMaxSize(),
                                    contentScale = ContentScale.Crop,
                                )
                            else -> GameThumb(game, Modifier.fillMaxSize())
                        }
                    }
                }
            }
            SectionTitle("About game")
            Text(
                text = game.description.ifBlank { "No description yet." },
                color = GvColors.Muted,
                fontSize = 14.sp,
                lineHeight = 21.sp,
            )
        }
    }
}

@Composable
private fun RoundAction(text: String, active: Boolean, onClick: () -> Unit) {
    Box(
        modifier = Modifier
            .size(44.dp)
            .then(
                if (active) {
                    Modifier.shadow(10.dp, CircleShape, spotColor = GvColors.Gold)
                } else {
                    Modifier
                },
            )
            .clip(CircleShape)
            .background(Color(0xBF1E1450))
            .border(
                1.5.dp,
                if (active) GvColors.Gold else GvColors.Line,
                CircleShape,
            )
            .clickable { onClick() },
        contentAlignment = Alignment.Center,
    ) {
        Text(
            text,
            color = if (active) GvColors.Gold else Color.White,
            fontSize = 21.sp,
        )
    }
}

private data class SettingEntry(
    val key: String,
    val icon: String,
    val title: String,
    val subtitle: String,
)

private val settingEntries = listOf(
    SettingEntry("account", "profile", "Account", "Username, Email, Password"),
    SettingEntry("security", "settings", "Security / MFA", "Two-factor authentication"),
    SettingEntry("privacy", "settings", "Privacy", "Online Status, Permissions"),
    SettingEntry("notifications", "chat", "Notifications", "Notification Preferences"),
    SettingEntry("appearance", "controller", "Appearance", "Dark Theme, Language"),
    SettingEntry("help", "chat", "Help & Support", "Get help and report issue"),
    SettingEntry("about", "trophy", "About GameVerse", "App Version 1.0.0"),
)

@Composable
fun SettingsScreen(state: AppState) {
    val settings = state.settings
    var openKey by remember { mutableStateOf<String?>(null) }

    LazyColumn(
        modifier = Modifier.fillMaxSize(),
        contentPadding = PaddingValues(start = 18.dp, end = 18.dp, bottom = 24.dp),
    ) {
        item {
            GvTopBar(title = "Settings", onBack = { state.closeSettings() })
            GvCard(padding = 0.dp) {
                Column(modifier = Modifier.padding(horizontal = 18.dp)) {
                    settingEntries.forEachIndexed { index, entry ->
                        GvRow(
                            icon = entry.icon,
                            title = entry.title,
                            subtitle = entry.subtitle,
                            onClick = { openKey = if (openKey == entry.key) null else entry.key },
                        )
                        if (index < settingEntries.lastIndex) {
                            HorizontalDivider(color = Color(0x734A3496))
                        }
                    }
                }
            }
        }
        item {
            when (openKey) {
                "account" -> GvCard(modifier = Modifier.padding(top = 14.dp)) {
                    Text("Account", color = GvColors.Text, fontWeight = FontWeight.Bold)
                    Text(
                        text = "Username: ${state.user?.username ?: "Guest"}\n" +
                            (state.user?.let { "Email: ${it.email}\n" } ?: "Guest account\n") +
                            "Change password on the GameVerse website.",
                        color = GvColors.Muted,
                        fontSize = 14.sp,
                        lineHeight = 21.sp,
                        modifier = Modifier.padding(top = 8.dp),
                    )
                }
                "security" -> GvCard(modifier = Modifier.padding(top = 14.dp)) {
                    Text(
                        "Security / MFA",
                        color = GvColors.Text,
                        fontWeight = FontWeight.Bold,
                    )
                    Text(
                        text = if (state.isSignedIn) {
                            "Two-factor authentication is managed on the GameVerse website. " +
                                "Authenticator codes are accepted at sign-in."
                        } else {
                            "Log in to manage two-factor authentication."
                        },
                        color = GvColors.Muted,
                        fontSize = 14.sp,
                        lineHeight = 21.sp,
                        modifier = Modifier.padding(top = 8.dp),
                    )
                }
                "privacy" -> GvCard(modifier = Modifier.padding(top = 14.dp), padding = 0.dp) {
                    Column(modifier = Modifier.padding(horizontal = 18.dp)) {
                        GvRow(
                            icon = null,
                            title = "Proximity voice",
                            subtitle = "Ask before using mic in voice chat",
                            trailing = {
                                GvSwitch(settings.voiceEnabled) {
                                    state.updateSettings(settings.copy(voiceEnabled = it))
                                }
                            },
                        )
                        HorizontalDivider(color = Color(0x734A3496))
                        GvRow(
                            icon = null,
                            title = "Smooth camera follow",
                            subtitle = "Camera gradually follows movement",
                            trailing = {
                                GvSwitch(settings.smoothCameraFollow) {
                                    state.updateSettings(
                                        settings.copy(smoothCameraFollow = it),
                                    )
                                }
                            },
                        )
                    }
                }
                "notifications" -> GvCard(
                    modifier = Modifier.padding(top = 14.dp),
                    padding = 0.dp,
                ) {
                    Column(modifier = Modifier.padding(horizontal = 18.dp)) {
                        GvRow(
                            icon = null,
                            title = "Push notifications",
                            subtitle = "Not available yet — no push provider is connected. " +
                                "Alerts appear in the in-app list instead.",
                            trailing = { GvSwitch(false, {}, enabled = false) },
                        )
                        HorizontalDivider(color = Color(0x734A3496))
                        GvRow(
                            icon = null,
                            title = "Offers & events",
                            subtitle = "In-app offers and special events",
                            trailing = {
                                GvSwitch(settings.notificationsEnabled) {
                                    state.updateSettings(
                                        settings.copy(notificationsEnabled = it),
                                    )
                                }
                            },
                        )
                    }
                }
                "appearance" -> GvCard(modifier = Modifier.padding(top = 14.dp), padding = 0.dp) {
                    Column(modifier = Modifier.padding(horizontal = 18.dp)) {
                        GvRow(
                            icon = null,
                            title = "Dark theme",
                            subtitle = "GameVerse purple dark theme",
                            trailing = { GvSwitch(true, {}, enabled = false) },
                        )
                        HorizontalDivider(color = Color(0x734A3496))
                        Column(modifier = Modifier.padding(vertical = 12.dp)) {
                            Text(
                                "Graphics quality",
                                color = GvColors.Text,
                                fontSize = 15.5.sp,
                                fontWeight = FontWeight.Bold,
                            )
                            Spacer(Modifier.height(10.dp))
                            Row(horizontalArrangement = Arrangement.spacedBy(9.dp)) {
                                GraphicsQuality.entries.forEach { quality ->
                                    GvChip(
                                        text = quality.name.lowercase()
                                            .replaceFirstChar { it.uppercase() },
                                        selected = settings.graphicsQuality == quality,
                                        onClick = {
                                            state.updateSettings(
                                                settings.copy(graphicsQuality = quality),
                                            )
                                        },
                                    )
                                }
                            }
                            Spacer(Modifier.height(16.dp))
                            Text(
                                "Camera distance: ${settings.cameraDistancePercent}%",
                                color = GvColors.Text,
                                fontSize = 15.5.sp,
                                fontWeight = FontWeight.Bold,
                            )
                            Slider(
                                value = settings.cameraDistancePercent.toFloat(),
                                onValueChange = {
                                    state.updateSettings(
                                        settings.copy(cameraDistancePercent = it.toInt()),
                                    )
                                },
                                valueRange = 50f..200f,
                                steps = 29,
                                colors = SliderDefaults.colors(
                                    thumbColor = Color.White,
                                    activeTrackColor = GvColors.Violet,
                                    inactiveTrackColor = Color(0xFF2A1A5E),
                                ),
                            )
                            GvRow(
                                icon = null,
                                title = "Music",
                                subtitle = "Background music in games",
                                trailing = {
                                    GvSwitch(settings.musicEnabled) {
                                        state.updateSettings(settings.copy(musicEnabled = it))
                                    }
                                },
                            )
                            HorizontalDivider(color = Color(0x734A3496))
                            GvRow(
                                icon = null,
                                title = "Sound effects",
                                subtitle = "Game sound effects",
                                trailing = {
                                    GvSwitch(settings.soundEffectsEnabled) {
                                        state.updateSettings(
                                            settings.copy(soundEffectsEnabled = it),
                                        )
                                    }
                                },
                            )
                        }
                    }
                }
                "help" -> GvCard(modifier = Modifier.padding(top = 14.dp)) {
                    Text(
                        "Help & Support",
                        color = GvColors.Text,
                        fontWeight = FontWeight.Bold,
                    )
                    Text(
                        text = "Visit the GameVerse website Help page, or report an " +
                            "issue to the platform team.",
                        color = GvColors.Muted,
                        fontSize = 14.sp,
                        lineHeight = 21.sp,
                        modifier = Modifier.padding(top = 8.dp),
                    )
                }
                "about" -> GvCard(modifier = Modifier.padding(top = 14.dp)) {
                    Text(
                        "About GameVerse",
                        color = GvColors.Text,
                        fontWeight = FontWeight.Bold,
                    )
                    Text(
                        text = "Your World. Your Games.\nApp Version 1.0.0\n" +
                            "Every game is deployed by a developer account — " +
                            "the app has no built-in games.",
                        color = GvColors.Muted,
                        fontSize = 14.sp,
                        lineHeight = 21.sp,
                        modifier = Modifier.padding(top = 8.dp),
                    )
                }
            }
        }
        item {
            SectionTitle("Native host")
            GvCard {
                Text(
                    text = "Vulkan available: ${NativeRuntime.vulkanAvailable()}\n" +
                        "Renderer: ${NativeRuntime.rendererStatus()}\n" +
                        "Audio: ${NativeRuntime.audioStatus()}",
                    color = GvColors.Muted,
                    fontSize = 12.5.sp,
                    lineHeight = 18.sp,
                )
                Spacer(Modifier.height(12.dp))
                GvOutlineButton(
                    "Open native host test",
                    onClick = { state.openNativeHostTest() },
                )
            }
            Text(
                text = "GameVerse ${AppConfig.APP_VERSION} · ${NativeRuntime.version()}",
                color = GvColors.Muted,
                fontSize = 12.sp,
                textAlign = TextAlign.Center,
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(top = 14.dp),
            )
        }
    }
}
