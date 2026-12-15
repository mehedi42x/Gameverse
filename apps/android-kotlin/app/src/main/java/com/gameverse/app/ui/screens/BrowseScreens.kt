package com.gameverse.app.ui.screens

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.gameverse.app.ui.AppState
import com.gameverse.app.ui.Destination
import com.gameverse.app.ui.components.EmptyState
import com.gameverse.app.ui.components.GameCard
import com.gameverse.app.ui.components.LoadingRow
import com.gameverse.app.ui.components.SectionTitle

@Composable
fun HomeScreen(state: AppState) {
    LazyColumn(
        modifier = Modifier.fillMaxSize(),
        contentPadding = PaddingValues(16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        item {
            Text(
                text = state.user?.let { "Welcome back, ${it.username}" } ?: "Welcome to GameVerse",
                style = MaterialTheme.typography.headlineSmall,
                fontWeight = FontWeight.Bold,
            )
            state.gvBalance?.let { balance ->
                Text(
                    text = "GV Coin balance: $balance",
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.secondary,
                )
            }
            if (!state.isSignedIn) {
                Button(
                    onClick = { state.openAuth() },
                    modifier = Modifier.padding(top = 12.dp),
                ) {
                    Text("Sign in")
                }
            }
        }
        if (state.installedGames.isNotEmpty()) {
            item { SectionTitle("Continue playing") }
            items(state.installedGames, key = { it.gameId }) { installed ->
                val game = state.games.firstOrNull { it.id == installed.gameId }
                Card(modifier = Modifier.fillMaxWidth()) {
                    Column(modifier = Modifier.padding(16.dp)) {
                        Text(installed.title, fontWeight = FontWeight.Bold)
                        Text(
                            text = if (installed.updateAvailable) {
                                "Update available: v${installed.version} → v${installed.currentVersion}"
                            } else {
                                "Installed v${installed.version}"
                            },
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                        if (game != null) {
                            Button(
                                onClick = { state.openGame(game) },
                                modifier = Modifier.padding(top = 8.dp),
                            ) {
                                Text(if (installed.updateAvailable) "Update & play" else "Play")
                            }
                        }
                    }
                }
            }
        }
        item { SectionTitle("Popular games") }
        if (state.loading && state.games.isEmpty()) {
            item { LoadingRow() }
        } else if (state.games.isEmpty()) {
            item { EmptyState("No published games yet.") }
        } else {
            items(state.games.take(10), key = { it.id }) { game ->
                GameCard(game) { state.openGame(game) }
            }
        }
    }
}

@Composable
fun DiscoverScreen(state: AppState) {
    var query by remember { mutableStateOf("") }
    var category by remember { mutableStateOf<String?>(null) }
    val categories = remember(state.games) {
        state.games.map { it.category }.distinct().sorted()
    }
    val visible = state.games.filter { game ->
        (category == null || game.category == category) &&
            (query.isBlank() ||
                game.title.contains(query, ignoreCase = true) ||
                game.description.contains(query, ignoreCase = true))
    }

    LazyColumn(
        modifier = Modifier.fillMaxSize(),
        contentPadding = PaddingValues(16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        item {
            OutlinedTextField(
                value = query,
                onValueChange = { query = it },
                label = { Text("Search games") },
                singleLine = true,
                modifier = Modifier.fillMaxWidth(),
            )
        }
        item {
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                OutlinedButton(onClick = { category = null }) { Text("All") }
                categories.take(4).forEach { name ->
                    OutlinedButton(onClick = { category = name }) { Text(name) }
                }
            }
        }
        if (state.loading && state.games.isEmpty()) {
            item { LoadingRow() }
        } else if (visible.isEmpty()) {
            item { EmptyState("No games match your search.") }
        } else {
            items(visible, key = { it.id }) { game ->
                GameCard(game) { state.openGame(game) }
            }
        }
    }
}

/** "My games": server install records merged with local package state. */
@Composable
fun GamesScreen(state: AppState) {
    if (!state.isSignedIn) {
        SignedOutPrompt(state, "Sign in to see your installed games.")
        return
    }
    LazyColumn(
        modifier = Modifier.fillMaxSize(),
        contentPadding = PaddingValues(16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        item { SectionTitle("Installed games") }
        if (state.installedGames.isEmpty()) {
            item {
                EmptyState("Nothing installed yet. Find a game in Discover.")
                Button(onClick = { state.navigate(Destination.DISCOVER) }) {
                    Text("Discover games")
                }
            }
        } else {
            items(state.installedGames, key = { it.gameId }) { installed ->
                val game = state.games.firstOrNull { it.id == installed.gameId }
                val localVersion = state.localVersion(installed.gameId)
                Card(modifier = Modifier.fillMaxWidth()) {
                    Column(modifier = Modifier.padding(16.dp)) {
                        Text(installed.title, fontWeight = FontWeight.Bold)
                        Text(
                            text = buildString {
                                append("v${installed.version}")
                                if (installed.updateAvailable) {
                                    append(" · update to v${installed.currentVersion} available")
                                }
                                if (localVersion == null) append(" · not downloaded on this device")
                            },
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                        Row(
                            modifier = Modifier.padding(top = 8.dp),
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            if (game != null) {
                                Button(onClick = { state.openGame(game) }) { Text("Play") }
                            }
                            OutlinedButton(onClick = { state.deleteInstalled(installed.gameId) }) {
                                Text("Remove")
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
fun SignedOutPrompt(state: AppState, text: String) {
    Column(modifier = Modifier.padding(16.dp)) {
        EmptyState(text)
        Button(onClick = { state.openAuth() }) { Text("Sign in") }
    }
}
