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
import com.gameverse.app.ui.components.EmptyState
import com.gameverse.app.ui.components.SectionTitle

@Composable
fun FriendsScreen(state: AppState) {
    if (!state.isSignedIn) {
        SignedOutPrompt(state, "Sign in to see your friends.")
        return
    }
    var query by remember { mutableStateOf("") }
    val friends = state.friends

    LazyColumn(
        modifier = Modifier.fillMaxSize(),
        contentPadding = PaddingValues(16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        item {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                OutlinedTextField(
                    value = query,
                    onValueChange = { query = it },
                    label = { Text("Search players") },
                    singleLine = true,
                    modifier = Modifier.weight(1f),
                )
                Button(onClick = { state.searchUsers(query) }) { Text("Search") }
            }
        }
        items(state.searchResults, key = { "search-${it.id}" }) { result ->
            Card(modifier = Modifier.fillMaxWidth()) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(16.dp),
                    horizontalArrangement = Arrangement.SpaceBetween,
                ) {
                    Column {
                        Text(result.username, fontWeight = FontWeight.Bold)
                        Text(
                            text = result.relation,
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                    if (result.relation == "none") {
                        Button(onClick = { state.sendFriendRequest(result.id) }) {
                            Text("Add friend")
                        }
                    }
                }
            }
        }

        if (friends == null) {
            item { EmptyState("Loading friends…") }
        } else {
            if (friends.incoming.isNotEmpty()) {
                item { SectionTitle("Friend requests") }
                items(friends.incoming, key = { "in-${it.id}" }) { entry ->
                    Card(modifier = Modifier.fillMaxWidth()) {
                        Column(modifier = Modifier.padding(16.dp)) {
                            Text(entry.username, fontWeight = FontWeight.Bold)
                            Row(
                                modifier = Modifier.padding(top = 8.dp),
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
                                Button(onClick = { state.respondFriendRequest(entry.id, true) }) {
                                    Text("Accept")
                                }
                                OutlinedButton(
                                    onClick = { state.respondFriendRequest(entry.id, false) },
                                ) {
                                    Text("Decline")
                                }
                            }
                        }
                    }
                }
            }
            item { SectionTitle("Friends") }
            if (friends.friends.isEmpty()) {
                item { EmptyState("No friends yet. Search for a player above.") }
            } else {
                items(friends.friends, key = { "friend-${it.id}" }) { entry ->
                    Card(modifier = Modifier.fillMaxWidth()) {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(16.dp),
                            horizontalArrangement = Arrangement.SpaceBetween,
                        ) {
                            Column {
                                Text(entry.username, fontWeight = FontWeight.Bold)
                                Text(
                                    text = when {
                                        entry.inGameTitle != null -> "Playing ${entry.inGameTitle}"
                                        entry.online -> "Online"
                                        else -> "Offline"
                                    },
                                    style = MaterialTheme.typography.bodySmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                )
                            }
                            OutlinedButton(onClick = { state.removeFriend(entry.id) }) {
                                Text("Remove")
                            }
                        }
                    }
                }
            }
            if (friends.outgoing.isNotEmpty()) {
                item { SectionTitle("Sent requests") }
                items(friends.outgoing, key = { "out-${it.id}" }) { entry ->
                    Text(entry.username, modifier = Modifier.padding(vertical = 4.dp))
                }
            }
        }
    }
}

@Composable
fun ProfileScreen(state: AppState) {
    val user = state.user
    if (!state.isSignedIn || user == null) {
        SignedOutPrompt(state, "Sign in to see your profile.")
        return
    }
    var displayName by remember(user.id) { mutableStateOf(user.displayName ?: "") }
    var bio by remember(user.id) { mutableStateOf(user.bio ?: "") }

    LazyColumn(
        modifier = Modifier.fillMaxSize(),
        contentPadding = PaddingValues(16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        item {
            Text(
                text = user.displayName?.ifEmpty { null } ?: user.username,
                style = MaterialTheme.typography.headlineSmall,
                fontWeight = FontWeight.Bold,
            )
            Text(
                text = "@${user.username} · ${user.email}",
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            state.gvBalance?.let { balance ->
                Text(
                    text = "GV Coin: $balance",
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.secondary,
                    modifier = Modifier.padding(top = 4.dp),
                )
            }
            if (user.developerEnabled) {
                Text(
                    text = "Developer account enabled",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
        item { SectionTitle("Character") }
        item {
            // Exactly two protected default characters; movement/animation
            // stay platform-controlled in the runtime.
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                listOf("boy" to "Boy", "girl" to "Girl").forEach { (value, label) ->
                    if (user.characterType == value) {
                        Button(onClick = {}) { Text("$label ✓") }
                    } else {
                        OutlinedButton(onClick = { state.setCharacter(value) }) { Text(label) }
                    }
                }
            }
        }
        item { SectionTitle("Edit profile") }
        item {
            Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                OutlinedTextField(
                    value = displayName,
                    onValueChange = { displayName = it },
                    label = { Text("Display name") },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                )
                OutlinedTextField(
                    value = bio,
                    onValueChange = { bio = it },
                    label = { Text("Bio") },
                    modifier = Modifier.fillMaxWidth(),
                )
                Button(onClick = { state.saveProfile(displayName, bio) }) {
                    Text("Save profile")
                }
            }
        }
        item {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                OutlinedButton(onClick = { state.openSettings() }) { Text("Settings") }
                OutlinedButton(onClick = { state.logout() }) { Text("Sign out") }
            }
        }
    }
}
