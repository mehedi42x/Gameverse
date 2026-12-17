package com.gameverse.app.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.Snackbar
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.gameverse.app.ui.components.AssetImage
import com.gameverse.app.ui.components.GvBackground
import com.gameverse.app.ui.components.GvButton
import com.gameverse.app.ui.components.GvIcon
import com.gameverse.app.ui.components.GvOutlineButton
import com.gameverse.app.ui.components.SplashLoadBar
import com.gameverse.app.ui.components.SplashRing
import com.gameverse.app.ui.screens.AuthScreen
import com.gameverse.app.ui.screens.DiscoverScreen
import com.gameverse.app.ui.screens.FriendsScreen
import com.gameverse.app.ui.screens.GameDetailsScreen
import com.gameverse.app.ui.screens.GamesScreen
import com.gameverse.app.ui.screens.HomeScreen
import com.gameverse.app.ui.screens.ProfileScreen
import com.gameverse.app.ui.screens.SettingsScreen
import com.gameverse.app.ui.theme.GvColors
import kotlinx.coroutines.delay

/** Bottom-nav icon assets, same generated set as the Capacitor app. */
private val Destination.iconName: String
    get() = when (this) {
        Destination.HOME -> "home"
        Destination.DISCOVER -> "compass"
        Destination.GAMES -> "controller"
        Destination.FRIENDS -> "friends"
        Destination.PROFILE -> "profile"
    }

/**
 * Native shell with the exact Capacitor flow and design:
 * splash (min 4s) -> welcome (signed out) -> login/register/guest ->
 * navy/purple screens with the generated-icon bottom nav.
 */
@Composable
fun GameVerseApp(state: AppState) {
    val snackbarHostState = remember { SnackbarHostState() }
    var splashDone by remember { mutableStateOf(false) }
    var entered by remember { mutableStateOf(false) }
    var authRegisterMode by remember { mutableStateOf(false) }
    var wasSignedIn by remember { mutableStateOf(false) }

    LaunchedEffect(state.message) {
        val message = state.message ?: return@LaunchedEffect
        snackbarHostState.showSnackbar(message)
        state.message = null
    }
    LaunchedEffect(Unit) {
        // Capacitor splash minimum: 4 seconds, then welcome or home.
        delay(4000)
        splashDone = true
    }
    LaunchedEffect(state.isSignedIn) {
        if (state.isSignedIn) {
            wasSignedIn = true
            entered = true
        } else if (wasSignedIn) {
            // Logged out: back to welcome, like the Capacitor app.
            wasSignedIn = false
            entered = false
        }
    }

    GvBackground {
        Box(modifier = Modifier.fillMaxSize()) {
            when {
                !splashDone -> SplashScreen()
                state.showAuth -> AuthScreen(
                    state = state,
                    initialRegisterMode = authRegisterMode,
                    onGuest = {
                        state.closeAuth()
                        entered = true
                    },
                )
                !entered -> WelcomeScreen(
                    onGetStarted = {
                        authRegisterMode = true
                        state.openAuth()
                    },
                    onLogin = {
                        authRegisterMode = false
                        state.openAuth()
                    },
                    onGuest = { entered = true },
                )
                else -> MainShell(state)
            }

            // Resource loading bar (download/update on Play), styled
            // like the Capacitor #resourceLoading sheet.
            state.downloadProgress?.let { progress ->
                Column(
                    modifier = Modifier
                        .align(Alignment.BottomCenter)
                        .navigationBarsPadding()
                        .padding(horizontal = 16.dp, vertical = 18.dp)
                        .widthIn(max = 520.dp)
                        .fillMaxWidth()
                        .shadow(24.dp, RoundedCornerShape(20.dp), ambientColor = Color.Black)
                        .clip(RoundedCornerShape(20.dp))
                        .background(Color(0xF5140B38))
                        .border(1.5.dp, Color(0xA6A855F7), RoundedCornerShape(20.dp))
                        .padding(horizontal = 18.dp, vertical = 15.dp),
                ) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                    ) {
                        Text(
                            "Resource loading",
                            color = GvColors.Text,
                            fontSize = 14.5.sp,
                            fontWeight = FontWeight.ExtraBold,
                        )
                        Text(
                            "${(progress.fraction * 100).toInt()}%",
                            color = GvColors.Text,
                            fontSize = 14.5.sp,
                            fontWeight = FontWeight.ExtraBold,
                        )
                    }
                    Spacer(Modifier.height(9.dp))
                    LinearProgressIndicator(
                        progress = { progress.fraction },
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(10.dp)
                            .clip(RoundedCornerShape(99.dp)),
                        color = GvColors.Pink,
                        trackColor = Color(0xFF2A1A5E),
                    )
                }
            }

            SnackbarHost(
                hostState = snackbarHostState,
                modifier = Modifier
                    .align(Alignment.BottomCenter)
                    .navigationBarsPadding()
                    .padding(bottom = 92.dp, start = 16.dp, end = 16.dp),
            ) { data ->
                Snackbar(
                    containerColor = Color(0xF5140B38),
                    contentColor = GvColors.Text,
                    shape = RoundedCornerShape(16.dp),
                ) {
                    Text(data.visuals.message)
                }
            }
        }
    }
}

@Composable
private fun MainShell(state: AppState) {
    Column(modifier = Modifier.fillMaxSize()) {
        Box(
            modifier = Modifier
                .weight(1f)
                .fillMaxWidth()
                .statusBarsPadding(),
        ) {
            val selectedGame = state.selectedGame
            when {
                state.showSettings -> SettingsScreen(state)
                selectedGame != null -> GameDetailsScreen(state, selectedGame)
                else -> when (state.destination) {
                    Destination.HOME -> HomeScreen(state)
                    Destination.DISCOVER -> DiscoverScreen(state)
                    Destination.GAMES -> GamesScreen(state)
                    Destination.FRIENDS -> FriendsScreen(state)
                    Destination.PROFILE -> ProfileScreen(state)
                }
            }
        }
        BottomNav(state)
    }
}

/** Generated-icon bottom nav (.bottomNav), navy blur bar + glow. */
@Composable
private fun BottomNav(state: AppState) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .background(GvColors.BgNav)
            .border(1.5.dp, GvColors.Line)
            .navigationBarsPadding()
            .padding(horizontal = 8.dp, vertical = 9.dp),
    ) {
        Destination.entries.forEach { destination ->
            val selected = state.destination == destination &&
                state.selectedGame == null && !state.showSettings
            Column(
                modifier = Modifier
                    .weight(1f)
                    .clickable { state.navigate(destination) }
                    .padding(vertical = 4.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                GvIcon(
                    destination.iconName,
                    size = 31.dp,
                    modifier = Modifier
                        .alpha(if (selected) 1f else 0.72f)
                        .graphicsLayer {
                            if (selected) {
                                scaleX = 1.14f
                                scaleY = 1.14f
                            }
                        },
                )
                Text(
                    text = destination.label,
                    color = if (selected) Color.White else GvColors.NavMuted,
                    fontSize = 11.5.sp,
                    fontWeight = FontWeight.Bold,
                )
            }
        }
    }
}

@Composable
private fun SplashScreen() {
    Column(
        modifier = Modifier
            .fillMaxSize()
            .statusBarsPadding()
            .padding(horizontal = 18.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Spacer(Modifier.height(88.dp))
        SplashRing()
        Text(
            text = "GAMEVERSE",
            color = GvColors.Text,
            fontSize = 40.sp,
            fontWeight = FontWeight.Black,
            letterSpacing = 2.sp,
            modifier = Modifier.padding(top = 26.dp),
        )
        Text(
            text = "YOUR WORLD. YOUR GAMES.",
            color = Color(0xFFC4B5FD),
            fontSize = 12.sp,
            fontWeight = FontWeight.Bold,
            letterSpacing = 3.sp,
            modifier = Modifier.padding(top = 6.dp),
        )
        Spacer(Modifier.height(70.dp))
        SplashLoadBar()
        Text(
            text = "Loading GameVerse…",
            color = GvColors.Muted,
            fontSize = 14.sp,
            modifier = Modifier.padding(top = 12.dp),
        )
    }
}

@Composable
private fun WelcomeScreen(
    onGetStarted: () -> Unit,
    onLogin: () -> Unit,
    onGuest: () -> Unit,
) {
    Column(
        modifier = Modifier
            .fillMaxSize()
            .statusBarsPadding()
            .navigationBarsPadding()
            .verticalScroll(rememberScrollState())
            .padding(horizontal = 18.dp, vertical = 18.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        AssetImage(
            path = "welcome.webp",
            contentDescription = "GameVerse Boy and Girl characters",
            modifier = Modifier
                .fillMaxWidth()
                .height(380.dp)
                .shadow(26.dp, RoundedCornerShape(30.dp), spotColor = GvColors.Purple)
                .clip(RoundedCornerShape(30.dp))
                .border(1.5.dp, Color(0x8CA855F7), RoundedCornerShape(30.dp)),
            contentScale = ContentScale.Crop,
        )
        Spacer(Modifier.height(22.dp))
        Text(
            text = "Welcome to\nGameVerse",
            color = GvColors.Text,
            fontSize = 28.sp,
            lineHeight = 34.sp,
            fontWeight = FontWeight.Black,
            textAlign = TextAlign.Center,
        )
        Text(
            text = "Discover thousands of games\nand play together!",
            color = GvColors.Muted,
            fontSize = 14.sp,
            lineHeight = 21.sp,
            textAlign = TextAlign.Center,
            modifier = Modifier.padding(top = 12.dp),
        )
        Text(
            text = "●○○",
            color = GvColors.Violet,
            letterSpacing = 8.sp,
            modifier = Modifier.padding(top = 22.dp, bottom = 4.dp),
        )
        GvButton("Get Started", onGetStarted)
        Spacer(Modifier.height(16.dp))
        GvOutlineButton("Login", onLogin)
        Text(
            text = "Play as guest",
            color = Color(0xFFC4B5FD),
            fontSize = 15.sp,
            fontWeight = FontWeight.Bold,
            modifier = Modifier
                .clickable { onGuest() }
                .padding(10.dp),
        )
        Spacer(Modifier.size(8.dp))
    }
}
