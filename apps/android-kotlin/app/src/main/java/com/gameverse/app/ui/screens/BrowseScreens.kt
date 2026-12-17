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
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.gameverse.app.ui.AppState
import com.gameverse.app.ui.Destination
import com.gameverse.app.ui.components.CharacterCard
import com.gameverse.app.ui.components.EmptyState
import com.gameverse.app.ui.components.GameCard
import com.gameverse.app.ui.components.GameHero
import com.gameverse.app.ui.components.GameThumb
import com.gameverse.app.ui.components.GvAvatar
import com.gameverse.app.ui.components.GvBalancePill
import com.gameverse.app.ui.components.GvButton
import com.gameverse.app.ui.components.GvCard
import com.gameverse.app.ui.components.GvChip
import com.gameverse.app.ui.components.GvIconButton
import com.gameverse.app.ui.components.GvOutlineButton
import com.gameverse.app.ui.components.GvSearchField
import com.gameverse.app.ui.components.GvSmallButton
import com.gameverse.app.ui.components.GvTopBar
import com.gameverse.app.ui.components.LoadingRow
import com.gameverse.app.ui.components.SectionTitle
import com.gameverse.app.ui.theme.GvColors

/**
 * Home / Discover / My Games, mirroring the Capacitor screens:
 * brand top bar, GV pill, featured hero, trending rail, friends
 * card, Boy/Girl character cards, search + filter chips + grid.
 */
@Composable
fun HomeScreen(state: AppState) {
    LazyColumn(
        modifier = Modifier.fillMaxSize(),
        contentPadding = PaddingValues(start = 18.dp, end = 18.dp, bottom = 24.dp),
    ) {
        item {
            GvTopBar {
                GvIconButton("compass", "Discover") { state.navigate(Destination.DISCOVER) }
                GvIconButton("chat", "Notifications") { state.navigate(Destination.FRIENDS) }
                GvAvatar(
                    initial = state.user?.username ?: "P",
                    onClick = { state.navigate(Destination.PROFILE) },
                )
            }
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(top = 4.dp, bottom = 18.dp),
                contentAlignment = Alignment.Center,
            ) {
                GvBalancePill(state.gvBalance ?: 0) { state.navigate(Destination.PROFILE) }
            }
            val featured = state.games.firstOrNull()
            GameHero(featured) {
                if (featured != null) state.playGame(featured)
            }
        }
        item { SectionTitle("Trending Games", icon = "trophy") }
        if (state.loading && state.games.isEmpty()) {
            item { LoadingRow() }
        } else if (state.games.isEmpty()) {
            item {
                Text(
                    "No games published yet — developers deploy games from the website.",
                    color = GvColors.Muted,
                    fontSize = 14.sp,
                )
            }
        } else {
            item {
                LazyRow(
                    horizontalArrangement = Arrangement.spacedBy(14.dp),
                    contentPadding = PaddingValues(horizontal = 2.dp, vertical = 2.dp),
                ) {
                    items(state.games, key = { "popular-${it.id}" }) { game ->
                        GameCard(
                            game = game,
                            onClick = { state.openGame(game) },
                            modifier = Modifier.width(158.dp),
                        )
                    }
                }
            }
        }
        if (state.installedGames.isNotEmpty()) {
            item { SectionTitle("Continue playing") }
            items(state.installedGames, key = { "installed-${it.gameId}" }) { installed ->
                val game = state.games.firstOrNull { it.id == installed.gameId }
                GvCard(modifier = Modifier.padding(bottom = 14.dp), padding = 14.dp) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(14.dp),
                    ) {
                        if (game != null) {
                            GameThumb(
                                game,
                                modifier = Modifier
                                    .size(64.dp)
                                    .clip(RoundedCornerShape(16.dp)),
                                iconSize = 40.dp,
                            )
                        }
                        Column(modifier = Modifier.weight(1f)) {
                            Text(
                                installed.title,
                                color = GvColors.Text,
                                fontWeight = FontWeight.ExtraBold,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                            Text(
                                text = if (installed.updateAvailable) {
                                    "Update available: v${installed.version} → v${installed.currentVersion}"
                                } else {
                                    "Installed v${installed.version}"
                                },
                                color = if (installed.updateAvailable) {
                                    GvColors.Gold
                                } else {
                                    GvColors.Muted
                                },
                                fontSize = 12.5.sp,
                            )
                        }
                        if (game != null) {
                            GvSmallButton(
                                if (installed.updateAvailable) "Update" else "Play",
                                onClick = { state.playGame(game) },
                            )
                        }
                    }
                }
            }
        }
        item {
            SectionTitle("Friends Playing Now")
            GvCard(padding = 0.dp) {
                val playing = state.friends?.friends?.filter { it.inGameTitle != null }
                    .orEmpty()
                if (playing.isEmpty()) {
                    EmptyState(
                        text = "No friends playing yet.",
                        icon = "friends",
                        subText = "Friends are coming soon — invite players to GameVerse.",
                    )
                } else {
                    Column(modifier = Modifier.padding(18.dp)) {
                        playing.forEach { friend ->
                            Text(
                                "${friend.username} · Playing ${friend.inGameTitle}",
                                color = GvColors.Text,
                                fontSize = 14.sp,
                                modifier = Modifier.padding(vertical = 4.dp),
                            )
                        }
                    }
                }
            }
            SectionTitle("Choose Your Character")
            Text(
                text = "Boy and Girl are the official GameVerse characters — " +
                    "movement and animation are controlled by the platform in every game.",
                color = GvColors.Muted,
                fontSize = 14.sp,
                lineHeight = 21.sp,
            )
            Spacer(Modifier.height(14.dp))
            Row(horizontalArrangement = Arrangement.spacedBy(14.dp)) {
                CharacterCard(
                    label = "Boy",
                    assetPath = "boy.webp",
                    selected = state.user?.characterType != "girl",
                    onClick = {
                        if (state.isSignedIn) state.setCharacter("boy") else state.openAuth()
                    },
                    modifier = Modifier.weight(1f),
                )
                CharacterCard(
                    label = "Girl",
                    assetPath = "girl.webp",
                    selected = state.user?.characterType == "girl",
                    onClick = {
                        if (state.isSignedIn) state.setCharacter("girl") else state.openAuth()
                    },
                    modifier = Modifier.weight(1f),
                )
            }
        }
    }
}

@Composable
fun DiscoverScreen(state: AppState) {
    var query by remember { mutableStateOf("") }
    var filter by remember { mutableStateOf("All") }
    val chips = listOf(
        "Trending", "Popular", "Newest", "All",
        "Adventure", "Obby", "Racing", "Simulator",
    )
    val visible = remember(state.games, query, filter) {
        val filtered = state.games.filter { game ->
            (query.isBlank() ||
                game.title.contains(query, ignoreCase = true) ||
                game.description.contains(query, ignoreCase = true)) &&
                (filter in listOf("All", "Trending", "Popular", "Newest") ||
                    game.category.equals(filter, ignoreCase = true))
        }
        if (filter == "Popular" || filter == "Trending") {
            filtered.sortedByDescending { it.playCount }
        } else {
            filtered
        }
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .padding(horizontal = 18.dp),
    ) {
        GvTopBar {
            GvIconButton("chat", "Notifications") { state.navigate(Destination.FRIENDS) }
            GvAvatar(
                initial = state.user?.username ?: "P",
                onClick = { state.navigate(Destination.PROFILE) },
            )
        }
        GvSearchField(query, { query = it }, "Search games…")
        LazyRow(
            horizontalArrangement = Arrangement.spacedBy(9.dp),
            contentPadding = PaddingValues(vertical = 14.dp),
        ) {
            items(chips, key = { "chip-$it" }) { chip ->
                GvChip(chip, selected = filter == chip, onClick = { filter = chip })
            }
        }
        if (state.loading && state.games.isEmpty()) {
            LoadingRow()
        } else if (visible.isEmpty()) {
            GvCard(padding = 0.dp) {
                EmptyState(
                    text = "No games found.",
                    icon = "controller",
                    subText = "Developers deploy games from the website.",
                )
            }
        } else {
            LazyVerticalGrid(
                columns = GridCells.Fixed(2),
                horizontalArrangement = Arrangement.spacedBy(14.dp),
                verticalArrangement = Arrangement.spacedBy(14.dp),
                contentPadding = PaddingValues(bottom = 24.dp),
                modifier = Modifier.fillMaxSize(),
            ) {
                items(visible, key = { "discover-${it.id}" }) { game ->
                    GameCard(game, onClick = { state.openGame(game) })
                }
            }
        }
    }
}

/** "My Games": tabs, installed rows, storage card (Capacitor layout). */
@Composable
fun GamesScreen(state: AppState) {
    var tab by remember { mutableStateOf("Installed") }
    LazyColumn(
        modifier = Modifier.fillMaxSize(),
        contentPadding = PaddingValues(start = 18.dp, end = 18.dp, bottom = 24.dp),
    ) {
        item {
            GvTopBar(
                title = "My Games",
                onBack = { state.navigate(Destination.HOME) },
            ) {
                GvIconButton("controller", "Discover games") {
                    state.navigate(Destination.DISCOVER)
                }
            }
            Row(
                horizontalArrangement = Arrangement.spacedBy(9.dp),
                modifier = Modifier.padding(vertical = 6.dp),
            ) {
                listOf("Installed", "Favorites", "Updates").forEach { name ->
                    GvChip(name, selected = tab == name, onClick = { tab = name })
                }
            }
        }
        if (!state.isSignedIn) {
            item {
                GvCard(modifier = Modifier.padding(top = 14.dp), padding = 0.dp) {
                    EmptyState(
                        text = "Sign in to see your installed games.",
                        icon = "controller",
                    )
                }
                Spacer(Modifier.height(16.dp))
                GvButton("Sign in", onClick = { state.openAuth() })
            }
        } else {
            val entries = when (tab) {
                "Updates" -> state.installedGames.filter { it.updateAvailable }
                "Favorites" -> emptyList()
                else -> state.installedGames
            }
            if (entries.isEmpty()) {
                item {
                    GvCard(modifier = Modifier.padding(top = 14.dp), padding = 0.dp) {
                        EmptyState(
                            text = when (tab) {
                                "Updates" -> "Everything is up to date."
                                "Favorites" -> "No favorites yet."
                                else -> "No games installed yet — tap Play on a game to download it."
                            },
                            icon = if (tab == "Favorites") "trophy" else "controller",
                        )
                    }
                }
            } else {
                items(entries, key = { "mygames-${it.gameId}" }) { installed ->
                    val game = state.games.firstOrNull { it.id == installed.gameId }
                    val localVersion = state.localVersion(installed.gameId)
                    GvCard(modifier = Modifier.padding(top = 14.dp), padding = 14.dp) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(14.dp),
                        ) {
                            if (game != null) {
                                GameThumb(
                                    game,
                                    modifier = Modifier
                                        .size(64.dp)
                                        .clip(RoundedCornerShape(16.dp)),
                                    iconSize = 40.dp,
                                )
                            }
                            Column(modifier = Modifier.weight(1f)) {
                                Text(
                                    installed.title,
                                    color = GvColors.Text,
                                    fontWeight = FontWeight.ExtraBold,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                                Text(
                                    text = buildString {
                                        append("Installed v${installed.version}")
                                        append(
                                            if (game?.offlineSupported == true) {
                                                " · Offline ✓"
                                            } else {
                                                " · Online only"
                                            },
                                        )
                                        if (localVersion == null) {
                                            append("\nNot downloaded on this device")
                                        }
                                        if (installed.updateAvailable) {
                                            append("\nUpdate available: v${installed.currentVersion}")
                                        }
                                    },
                                    color = GvColors.Muted,
                                    fontSize = 12.5.sp,
                                    lineHeight = 17.sp,
                                )
                            }
                        }
                        Spacer(Modifier.height(12.dp))
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            if (game != null) {
                                GvSmallButton(
                                    if (installed.updateAvailable) "Update" else "Play",
                                    onClick = { state.playGame(game) },
                                )
                            }
                            GvSmallButton(
                                "Uninstall",
                                onClick = { state.deleteInstalled(installed.gameId) },
                                outline = true,
                            )
                        }
                    }
                }
            }
        }
        item {
            Spacer(Modifier.height(14.dp))
            GvCard {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                ) {
                    Text(
                        "Storage Used",
                        color = GvColors.Text,
                        fontWeight = FontWeight.Bold,
                    )
                    Text(
                        "${state.installedGames.size} game(s)",
                        color = GvColors.Muted,
                        fontSize = 12.5.sp,
                    )
                }
                Spacer(Modifier.height(10.dp))
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(10.dp)
                        .clip(RoundedCornerShape(99.dp)),
                ) {
                    androidx.compose.foundation.Canvas(Modifier.fillMaxSize()) {
                        drawRect(color = androidx.compose.ui.graphics.Color(0xFF2A1A5E))
                        drawRect(
                            brush = androidx.compose.ui.graphics.Brush.horizontalGradient(
                                listOf(GvColors.Purple, GvColors.Pink),
                            ),
                            size = size.copy(
                                width = size.width *
                                    (0.04f + state.installedGames.size * 0.04f).coerceAtMost(1f),
                            ),
                        )
                    }
                }
                Spacer(Modifier.height(10.dp))
                Text(
                    text = "Downloaded games are stored on your phone and play locally — " +
                        "offline games work without internet.",
                    color = GvColors.Muted,
                    fontSize = 12.5.sp,
                    lineHeight = 17.sp,
                )
                Spacer(Modifier.height(12.dp))
                GvOutlineButton(
                    "Discover games",
                    onClick = { state.navigate(Destination.DISCOVER) },
                )
            }
        }
    }
}

@Composable
fun SignedOutPrompt(state: AppState, text: String) {
    Column(modifier = Modifier.padding(horizontal = 18.dp)) {
        GvCard(modifier = Modifier.padding(top = 14.dp), padding = 0.dp) {
            EmptyState(text = text, icon = "profile")
        }
        Spacer(Modifier.height(16.dp))
        GvButton("Sign in", onClick = { state.openAuth() })
    }
}
