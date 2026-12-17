package com.gameverse.app.ui.screens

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
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.gameverse.app.ui.AppState
import com.gameverse.app.ui.components.AssetImage
import com.gameverse.app.ui.components.CharacterCard
import com.gameverse.app.ui.components.EmptyState
import com.gameverse.app.ui.components.GvAvatar
import com.gameverse.app.ui.components.GvButton
import com.gameverse.app.ui.components.GvCard
import com.gameverse.app.ui.components.GvChip
import com.gameverse.app.ui.components.GvIconButton
import com.gameverse.app.ui.components.GvOutlineButton
import com.gameverse.app.ui.components.GvRow
import com.gameverse.app.ui.components.GvSearchField
import com.gameverse.app.ui.components.GvSmallButton
import com.gameverse.app.ui.components.GvTextField
import com.gameverse.app.ui.components.GvTopBar
import com.gameverse.app.ui.components.SectionTitle
import com.gameverse.app.ui.theme.GvColors

/**
 * Friends / Profile, mirroring the Capacitor screens: search +
 * tabs + friend rows; big avatar, stats, Boy/Girl cards, menu rows.
 */
@Composable
fun FriendsScreen(state: AppState) {
    var query by remember { mutableStateOf("") }
    var tab by remember { mutableStateOf("Friends") }
    val friends = state.friends

    LazyColumn(
        modifier = Modifier.fillMaxSize(),
        contentPadding = PaddingValues(start = 18.dp, end = 18.dp, bottom = 24.dp),
    ) {
        item {
            Text(
                "Friends",
                color = GvColors.Text,
                fontSize = 28.sp,
                fontWeight = FontWeight.Black,
                modifier = Modifier.padding(top = 6.dp),
            )
            Spacer(Modifier.height(16.dp))
            GvSearchField(query, { query = it }, "Search friends…")
            if (query.trim().length >= 2) {
                Spacer(Modifier.height(10.dp))
                GvSmallButton("Search players", onClick = { state.searchUsers(query) })
            }
            Row(
                horizontalArrangement = Arrangement.spacedBy(9.dp),
                modifier = Modifier.padding(top = 16.dp, bottom = 6.dp),
            ) {
                val friendCount = friends?.friends?.size ?: 0
                val requestCount = friends?.incoming?.size ?: 0
                GvChip(
                    "Friends ($friendCount)",
                    selected = tab == "Friends",
                    onClick = { tab = "Friends" },
                )
                GvChip(
                    "Requests ($requestCount)",
                    selected = tab == "Requests",
                    onClick = { tab = "Requests" },
                )
            }
        }
        if (!state.isSignedIn) {
            item {
                GvCard(modifier = Modifier.padding(top = 14.dp), padding = 0.dp) {
                    EmptyState(
                        text = "Sign in to see your friends.",
                        icon = "friends",
                    )
                }
                Spacer(Modifier.height(16.dp))
                GvButton("Sign in", onClick = { state.openAuth() })
            }
        } else {
            items(state.searchResults, key = { "search-${it.id}" }) { result ->
                GvCard(modifier = Modifier.padding(top = 14.dp), padding = 14.dp) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(14.dp),
                    ) {
                        GvAvatar(result.username)
                        Column(modifier = Modifier.weight(1f)) {
                            Text(
                                result.username,
                                color = GvColors.Text,
                                fontWeight = FontWeight.ExtraBold,
                            )
                            Text(
                                result.relation,
                                color = GvColors.Muted,
                                fontSize = 12.5.sp,
                            )
                        }
                        if (result.relation == "none") {
                            GvSmallButton(
                                "Add friend",
                                onClick = { state.sendFriendRequest(result.id) },
                            )
                        }
                    }
                }
            }
            if (friends == null) {
                item {
                    GvCard(modifier = Modifier.padding(top = 14.dp), padding = 0.dp) {
                        EmptyState(text = "Loading friends…", icon = "friends")
                    }
                }
            } else if (tab == "Requests") {
                if (friends.incoming.isEmpty() && friends.outgoing.isEmpty()) {
                    item {
                        GvCard(modifier = Modifier.padding(top = 14.dp), padding = 0.dp) {
                            EmptyState(text = "No friend requests.", icon = "friends")
                        }
                    }
                }
                items(friends.incoming, key = { "in-${it.id}" }) { entry ->
                    GvCard(modifier = Modifier.padding(top = 14.dp), padding = 14.dp) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(14.dp),
                        ) {
                            GvAvatar(entry.username)
                            Text(
                                entry.username,
                                color = GvColors.Text,
                                fontWeight = FontWeight.ExtraBold,
                                modifier = Modifier.weight(1f),
                            )
                        }
                        Spacer(Modifier.height(12.dp))
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            GvSmallButton(
                                "Accept",
                                onClick = { state.respondFriendRequest(entry.id, true) },
                            )
                            GvSmallButton(
                                "Decline",
                                onClick = { state.respondFriendRequest(entry.id, false) },
                                outline = true,
                            )
                        }
                    }
                }
                if (friends.outgoing.isNotEmpty()) {
                    item { SectionTitle("Sent requests") }
                    items(friends.outgoing, key = { "out-${it.id}" }) { entry ->
                        GvCard(modifier = Modifier.padding(bottom = 14.dp), padding = 14.dp) {
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(14.dp),
                            ) {
                                GvAvatar(entry.username)
                                Column {
                                    Text(
                                        entry.username,
                                        color = GvColors.Text,
                                        fontWeight = FontWeight.ExtraBold,
                                    )
                                    Text(
                                        "Request sent",
                                        color = GvColors.Muted,
                                        fontSize = 12.5.sp,
                                    )
                                }
                            }
                        }
                    }
                }
            } else {
                if (friends.friends.isEmpty()) {
                    item {
                        GvCard(modifier = Modifier.padding(top = 14.dp), padding = 0.dp) {
                            EmptyState(
                                text = "No friends yet.",
                                icon = "friends",
                                subText = "Search for a player above.",
                            )
                        }
                    }
                } else {
                    items(friends.friends, key = { "friend-${it.id}" }) { entry ->
                        GvCard(modifier = Modifier.padding(top = 14.dp), padding = 14.dp) {
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(14.dp),
                            ) {
                                GvAvatar(entry.username)
                                Column(modifier = Modifier.weight(1f)) {
                                    Text(
                                        entry.username,
                                        color = GvColors.Text,
                                        fontWeight = FontWeight.ExtraBold,
                                    )
                                    Text(
                                        text = when {
                                            entry.inGameTitle != null ->
                                                "Playing ${entry.inGameTitle}"
                                            entry.online -> "Online"
                                            else -> "Offline"
                                        },
                                        color = if (entry.online) {
                                            androidx.compose.ui.graphics.Color(0xFF4ADE80)
                                        } else {
                                            GvColors.Muted
                                        },
                                        fontSize = 12.5.sp,
                                    )
                                }
                                GvSmallButton(
                                    "Remove",
                                    onClick = { state.removeFriend(entry.id) },
                                    outline = true,
                                )
                            }
                        }
                    }
                }
            }
            item {
                Spacer(Modifier.height(16.dp))
                GvOutlineButton(
                    "＋ Add Friend",
                    onClick = {
                        if (query.trim().length >= 2) {
                            state.searchUsers(query)
                        } else {
                            state.message = "Type a username above to search"
                        }
                    },
                )
            }
        }
    }
}

@Composable
fun ProfileScreen(state: AppState) {
    val user = state.user
    LazyColumn(
        modifier = Modifier.fillMaxSize(),
        contentPadding = PaddingValues(start = 18.dp, end = 18.dp, bottom = 24.dp),
    ) {
        item {
            GvTopBar(title = "Profile") {
                GvIconButton("settings", "Settings") { state.openSettings() }
            }
        }
        if (!state.isSignedIn || user == null) {
            item {
                Box(
                    modifier = Modifier.fillMaxWidth(),
                    contentAlignment = Alignment.Center,
                ) {
                    GvAvatar("P", size = 104.dp)
                }
                Text(
                    "Player",
                    color = GvColors.Text,
                    fontSize = 19.sp,
                    fontWeight = FontWeight.ExtraBold,
                    textAlign = TextAlign.Center,
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(top = 6.dp),
                )
                Text(
                    "ID: —",
                    color = GvColors.Muted,
                    fontSize = 12.5.sp,
                    textAlign = TextAlign.Center,
                    modifier = Modifier.fillMaxWidth(),
                )
                Spacer(Modifier.height(16.dp))
                GvButton("Sign in", onClick = { state.openAuth() })
            }
        } else {
            item {
                var displayName by remember(user.id) {
                    mutableStateOf(user.displayName ?: "")
                }
                var bio by remember(user.id) { mutableStateOf(user.bio ?: "") }

                Box(
                    modifier = Modifier.fillMaxWidth(),
                    contentAlignment = Alignment.Center,
                ) {
                    GvAvatar(user.username, size = 104.dp)
                }
                Text(
                    text = user.displayName?.ifEmpty { null } ?: user.username,
                    color = GvColors.Text,
                    fontSize = 19.sp,
                    fontWeight = FontWeight.ExtraBold,
                    textAlign = TextAlign.Center,
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(top = 6.dp),
                )
                Text(
                    text = "@${user.username} · ${user.email}",
                    color = GvColors.Muted,
                    fontSize = 12.5.sp,
                    textAlign = TextAlign.Center,
                    modifier = Modifier.fillMaxWidth(),
                )
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(top = 20.dp, bottom = 6.dp),
                    horizontalArrangement = Arrangement.SpaceAround,
                ) {
                    ProfileStat("${state.friends?.friends?.size ?: 0}", "Friends")
                    ProfileStat("${state.installedGames.size}", "Games Played")
                    ProfileStat("${state.gvBalance ?: 0} GV", "GV Coin")
                }
                Spacer(Modifier.height(14.dp))
                Row(horizontalArrangement = Arrangement.spacedBy(14.dp)) {
                    CharacterCard(
                        label = "Boy",
                        assetPath = "boy.webp",
                        selected = user.characterType != "girl",
                        onClick = { state.setCharacter("boy") },
                        modifier = Modifier.weight(1f),
                    )
                    CharacterCard(
                        label = "Girl",
                        assetPath = "girl.webp",
                        selected = user.characterType == "girl",
                        onClick = { state.setCharacter("girl") },
                        modifier = Modifier.weight(1f),
                    )
                }
                Spacer(Modifier.height(14.dp))
                GvCard(padding = 0.dp) {
                    Column(modifier = Modifier.padding(horizontal = 18.dp)) {
                        GvRow(
                            icon = "bag",
                            title = "Inventory",
                            onClick = {
                                state.message = "Inventory is empty — items you earn " +
                                    "in games will appear here."
                            },
                        )
                        HorizontalDivider(color = androidx.compose.ui.graphics.Color(0x734A3496))
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(vertical = 15.dp, horizontal = 4.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(14.dp),
                        ) {
                            AssetImage(
                                path = "gv-coin.webp",
                                contentDescription = null,
                                modifier = Modifier
                                    .size(46.dp)
                                    .padding(0.dp),
                            )
                            Column(modifier = Modifier.weight(1f)) {
                                Text(
                                    "GV Economy",
                                    color = GvColors.Text,
                                    fontSize = 15.5.sp,
                                    fontWeight = FontWeight.Bold,
                                )
                                Text(
                                    "${state.gvBalance ?: 0} GV available",
                                    color = GvColors.Muted,
                                    fontSize = 12.5.sp,
                                )
                            }
                            Text("›", color = GvColors.Muted, fontSize = 20.sp)
                        }
                        HorizontalDivider(color = androidx.compose.ui.graphics.Color(0x734A3496))
                        GvRow(
                            icon = "coin",
                            title = "Transaction History",
                            onClick = {
                                state.message = "Transaction history is on the " +
                                    "GameVerse website."
                            },
                        )
                        HorizontalDivider(color = androidx.compose.ui.graphics.Color(0x734A3496))
                        GvRow(
                            icon = "settings",
                            title = "Settings",
                            onClick = { state.openSettings() },
                        )
                        if (user.developerEnabled) {
                            HorizontalDivider(
                                color = androidx.compose.ui.graphics.Color(0x734A3496),
                            )
                            GvRow(
                                icon = "controller",
                                title = "Developer Studio",
                                subtitle = "Create. Build. Publish. (website)",
                                onClick = {
                                    state.message = "Developer Studio opens on the " +
                                        "GameVerse website."
                                },
                            )
                        }
                    }
                }
                SectionTitle("Edit profile")
                GvCard {
                    GvTextField(
                        label = "Display name",
                        value = displayName,
                        onValueChange = { displayName = it },
                        placeholder = user.username,
                    )
                    GvTextField(
                        label = "Bio",
                        value = bio,
                        onValueChange = { bio = it },
                        placeholder = "Tell players about yourself",
                    )
                    Spacer(Modifier.height(16.dp))
                    GvButton(
                        "Save profile",
                        onClick = { state.saveProfile(displayName, bio) },
                    )
                }
                Spacer(Modifier.height(16.dp))
                GvOutlineButton("Log out", onClick = { state.logout() })
            }
        }
    }
}

@Composable
private fun ProfileStat(value: String, label: String) {
    Column(horizontalAlignment = Alignment.CenterHorizontally) {
        Text(
            value,
            color = GvColors.Text,
            fontSize = 21.sp,
            fontWeight = FontWeight.ExtraBold,
        )
        Text(label, color = GvColors.Muted, fontSize = 12.5.sp)
    }
}
