package com.gameverse.app.ui

import androidx.compose.foundation.layout.padding
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import com.gameverse.app.ui.screens.AuthScreen
import com.gameverse.app.ui.screens.DiscoverScreen
import com.gameverse.app.ui.screens.FriendsScreen
import com.gameverse.app.ui.screens.GameDetailsScreen
import com.gameverse.app.ui.screens.GamesScreen
import com.gameverse.app.ui.screens.HomeScreen
import com.gameverse.app.ui.screens.ProfileScreen
import com.gameverse.app.ui.screens.SettingsScreen

// Text labels for now; the generated icon set from the Capacitor app
// (apps/android/www/assets/icons) gets ported with the design pass.
private val Destination.iconLabel: String
    get() = when (this) {
        Destination.HOME -> "⌂"
        Destination.DISCOVER -> "◎"
        Destination.GAMES -> "▦"
        Destination.FRIENDS -> "☺"
        Destination.PROFILE -> "◉"
    }

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun GameVerseApp(state: AppState) {
    val snackbarHostState = remember { SnackbarHostState() }

    LaunchedEffect(state.message) {
        val message = state.message ?: return@LaunchedEffect
        snackbarHostState.showSnackbar(message)
        state.message = null
    }

    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text("GameVerse", fontWeight = FontWeight.Bold) },
                actions = {
                    if (state.isSignedIn) {
                        state.gvBalance?.let { balance ->
                            Text("GV $balance")
                        }
                    } else {
                        TextButton(onClick = { state.openAuth() }) { Text("Sign in") }
                    }
                    TextButton(onClick = { state.openSettings() }) { Text("Settings") }
                },
            )
        },
        bottomBar = {
            NavigationBar {
                Destination.entries.forEach { destination ->
                    NavigationBarItem(
                        selected = state.destination == destination &&
                            state.selectedGame == null && !state.showSettings,
                        onClick = { state.navigate(destination) },
                        icon = { Text(destination.iconLabel) },
                        label = { Text(destination.label) },
                    )
                }
            }
        },
        snackbarHost = { SnackbarHost(snackbarHostState) },
    ) { padding ->
        androidx.compose.foundation.layout.Box(modifier = Modifier.padding(padding)) {
            val selectedGame = state.selectedGame
            when {
                state.showAuth -> AuthScreen(state)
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
    }
}
