package com.gameverse.app.ui.screens

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.material3.Button
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Slider
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import com.gameverse.app.core.AppConfig
import com.gameverse.app.data.model.Game
import com.gameverse.app.data.settings.GraphicsQuality
import com.gameverse.app.nativebridge.NativeRuntime
import com.gameverse.app.ui.AppState
import com.gameverse.app.ui.components.GameChips
import com.gameverse.app.ui.components.SectionTitle

@Composable
fun AuthScreen(state: AppState) {
    var registerMode by remember { mutableStateOf(false) }
    var email by remember { mutableStateOf("") }
    var username by remember { mutableStateOf("") }
    var password by remember { mutableStateOf("") }
    var mfaCode by remember { mutableStateOf("") }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .padding(24.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        TextButton(onClick = { state.closeAuth() }) { Text("← Back") }
        Text(
            text = if (registerMode) "Create your account" else "Sign in",
            style = MaterialTheme.typography.headlineSmall,
            fontWeight = FontWeight.Bold,
        )
        Text(
            text = "One account for playing and developing.",
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        OutlinedTextField(
            value = email,
            onValueChange = { email = it },
            label = { Text("Email") },
            singleLine = true,
            modifier = Modifier.fillMaxWidth(),
        )
        if (registerMode) {
            OutlinedTextField(
                value = username,
                onValueChange = { username = it },
                label = { Text("Username") },
                singleLine = true,
                modifier = Modifier.fillMaxWidth(),
            )
        }
        OutlinedTextField(
            value = password,
            onValueChange = { password = it },
            label = { Text("Password") },
            singleLine = true,
            visualTransformation = PasswordVisualTransformation(),
            modifier = Modifier.fillMaxWidth(),
        )
        if (!registerMode) {
            // Optional and only sent when filled in. The backend does not
            // enforce MFA yet; the field is ready for accounts that enable
            // an authenticator once server-side MFA lands.
            OutlinedTextField(
                value = mfaCode,
                onValueChange = { input ->
                    mfaCode = input.filter { it.isDigit() }.take(8)
                },
                label = { Text("Authenticator code (if enabled)") },
                singleLine = true,
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.NumberPassword),
                modifier = Modifier.fillMaxWidth(),
            )
        }
        Button(
            onClick = {
                if (registerMode) {
                    state.register(email, username, password)
                } else {
                    state.login(email, password, mfaCode.ifBlank { null })
                }
            },
            enabled = !state.loading && email.isNotBlank() && password.isNotBlank() &&
                (!registerMode || username.isNotBlank()),
            modifier = Modifier.fillMaxWidth(),
        ) {
            Text(if (registerMode) "Create account" else "Sign in")
        }
        TextButton(onClick = { registerMode = !registerMode }) {
            Text(
                if (registerMode) {
                    "Already have an account? Sign in"
                } else {
                    "New to GameVerse? Create an account"
                },
            )
        }
    }
}

@Composable
fun GameDetailsScreen(state: AppState, game: Game) {
    val progress = state.downloadProgress?.takeIf { it.gameId == game.id }
    val localVersion = state.localVersion(game.id)

    LazyColumn(
        modifier = Modifier.fillMaxSize(),
        contentPadding = PaddingValues(16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        item {
            TextButton(onClick = { state.closeGame() }) { Text("← Back") }
            Text(
                text = game.title,
                style = MaterialTheme.typography.headlineMedium,
                fontWeight = FontWeight.Bold,
            )
            Text(
                text = "by ${game.developerUsername} · ${game.playCount} plays" +
                    (game.ratingAvg?.let { " · ★ $it (${game.ratingCount})" } ?: ""),
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
        item { GameChips(game) }
        item {
            if (progress != null) {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text("Resource loading… ${(progress.fraction * 100).toInt()}%")
                    LinearProgressIndicator(
                        progress = { progress.fraction },
                        modifier = Modifier.fillMaxWidth(),
                    )
                    OutlinedButton(onClick = { state.cancelDownload(game.id) }) {
                        Text("Cancel download")
                    }
                }
            } else {
                Button(
                    onClick = { state.playGame(game) },
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Text(
                        when {
                            !state.isSignedIn -> "Sign in to play"
                            localVersion != null && localVersion == game.currentVersion -> "Play"
                            localVersion != null -> "Update & play"
                            else -> "Download & play"
                        },
                    )
                }
            }
        }
        item {
            SectionTitle("Rate this game")
            Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                (1..5).forEach { stars ->
                    OutlinedButton(onClick = { state.rateGame(game, stars) }) {
                        Text("$stars ★")
                    }
                }
            }
        }
        item {
            SectionTitle("About")
            Text(
                text = game.description.ifBlank { "No description yet." },
                style = MaterialTheme.typography.bodyMedium,
            )
        }
    }
}

@Composable
fun SettingsScreen(state: AppState) {
    val settings = state.settings

    LazyColumn(
        modifier = Modifier.fillMaxSize(),
        contentPadding = PaddingValues(16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        item {
            TextButton(onClick = { state.closeSettings() }) { Text("← Back") }
            Text(
                text = "Settings",
                style = MaterialTheme.typography.headlineSmall,
                fontWeight = FontWeight.Bold,
            )
        }
        item { SectionTitle("Graphics quality") }
        item {
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                GraphicsQuality.entries.forEach { quality ->
                    if (settings.graphicsQuality == quality) {
                        Button(onClick = {}) { Text("${quality.name.lowercase()} ✓") }
                    } else {
                        OutlinedButton(
                            onClick = {
                                state.updateSettings(settings.copy(graphicsQuality = quality))
                            },
                        ) {
                            Text(quality.name.lowercase())
                        }
                    }
                }
            }
        }
        item {
            Column {
                Text("Camera distance: ${settings.cameraDistancePercent}%")
                Slider(
                    value = settings.cameraDistancePercent.toFloat(),
                    onValueChange = {
                        state.updateSettings(
                            settings.copy(cameraDistancePercent = it.toInt()),
                        )
                    },
                    valueRange = 50f..200f,
                    steps = 29,
                )
            }
        }
        item {
            SettingSwitch("Smooth camera follow", settings.smoothCameraFollow) {
                state.updateSettings(settings.copy(smoothCameraFollow = it))
            }
            SettingSwitch("Music", settings.musicEnabled) {
                state.updateSettings(settings.copy(musicEnabled = it))
            }
            SettingSwitch("Sound effects", settings.soundEffectsEnabled) {
                state.updateSettings(settings.copy(soundEffectsEnabled = it))
            }
            SettingSwitch("Proximity voice", settings.voiceEnabled) {
                state.updateSettings(settings.copy(voiceEnabled = it))
            }
            SettingSwitch("Notifications", settings.notificationsEnabled) {
                state.updateSettings(settings.copy(notificationsEnabled = it))
            }
        }
        item {
            SectionTitle("Native host")
            Text(
                text = "Vulkan available: ${NativeRuntime.vulkanAvailable()}\n" +
                    "Renderer: ${NativeRuntime.rendererStatus()}\n" +
                    "Audio: ${NativeRuntime.audioStatus()}",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            OutlinedButton(onClick = { state.openNativeHostTest() }) {
                Text("Open native host test")
            }
        }
        item {
            SectionTitle("About this build")
            Text(
                text = "GameVerse Kotlin shell ${AppConfig.APP_VERSION}\n" +
                    "Native runtime: ${NativeRuntime.version()}\n" +
                    "This build runs beside the current GameVerse app; " +
                    "it does not replace it yet.",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
    }
}

@Composable
private fun SettingSwitch(label: String, checked: Boolean, onChange: (Boolean) -> Unit) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(vertical = 4.dp),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(label)
        Switch(checked = checked, onCheckedChange = onChange)
    }
}
