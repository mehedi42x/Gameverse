package com.gameverse.app.ui.components

import android.graphics.BitmapFactory
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Image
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
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.gameverse.app.data.model.Game
import com.gameverse.app.ui.theme.GvColors
import java.net.HttpURLConnection
import java.net.URL
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/**
 * Shared GameVerse design components. Every value here mirrors the
 * shipping Capacitor app (apps/android/www/index.html): navy/purple
 * radial background, gradient pill buttons, 1.5dp line borders,
 * 20-24dp cards, generated icon assets (never emoji/glyph icons).
 * Assets are the single source in apps/android/www/assets, bundled
 * into the native APK via the sourceSets assets dir in build.gradle.
 */

/** Radial-glow navy background, same stops as the Capacitor body. */
@Composable
fun GvBackground(content: @Composable () -> Unit) {
    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(GvColors.Bg)
            .background(
                Brush.radialGradient(
                    colors = listOf(Color(0xFF3B1470), Color.Transparent),
                    center = androidx.compose.ui.geometry.Offset(900f, -120f),
                    radius = 900f,
                ),
            )
            .background(
                Brush.radialGradient(
                    colors = listOf(Color(0xFF2A0F5E), Color.Transparent),
                    center = androidx.compose.ui.geometry.Offset(-120f, 700f),
                    radius = 760f,
                ),
            ),
    ) {
        content()
    }
}

/** Decodes a bundled asset (logo.webp, icons/home.png, ...) once. */
@Composable
fun rememberAssetBitmap(path: String): ImageBitmap? {
    val context = LocalContext.current
    return produceState<ImageBitmap?>(initialValue = null, path) {
        value = withContext(Dispatchers.IO) {
            runCatching {
                context.assets.open(path).use { input ->
                    BitmapFactory.decodeStream(input)?.asImageBitmap()
                }
            }.getOrNull()
        }
    }.value
}

@Composable
fun AssetImage(
    path: String,
    contentDescription: String?,
    modifier: Modifier = Modifier,
    contentScale: ContentScale = ContentScale.Crop,
) {
    val bitmap = rememberAssetBitmap(path)
    if (bitmap != null) {
        Image(
            bitmap = bitmap,
            contentDescription = contentDescription,
            modifier = modifier,
            contentScale = contentScale,
        )
    } else {
        Spacer(modifier = modifier)
    }
}

/** Generated 3D icon from assets/icons, transparent, drop-shadowed. */
@Composable
fun GvIcon(name: String, size: Dp = 22.dp, modifier: Modifier = Modifier) {
    val ext = if (name == "back" || name == "leave" || name == "sit" || name == "lie") {
        "webp"
    } else {
        "png"
    }
    AssetImage(
        path = "icons/$name.$ext",
        contentDescription = null,
        modifier = modifier.size(size),
        contentScale = ContentScale.Fit,
    )
}

/** Remote thumbnail (game thumbnail_url) with in-memory cache. */
private val remoteCache = mutableMapOf<String, ImageBitmap>()

@Composable
fun RemoteImage(
    url: String,
    contentDescription: String?,
    modifier: Modifier = Modifier,
    contentScale: ContentScale = ContentScale.Crop,
    fallback: (@Composable () -> Unit)? = null,
) {
    var bitmap by remember(url) { mutableStateOf(remoteCache[url]) }
    LaunchedEffect(url) {
        if (bitmap == null) {
            val loaded = withContext(Dispatchers.IO) {
                runCatching {
                    val connection = URL(url).openConnection() as HttpURLConnection
                    connection.connectTimeout = 8000
                    connection.readTimeout = 8000
                    connection.inputStream.use { input ->
                        BitmapFactory.decodeStream(input)?.asImageBitmap()
                    }
                }.getOrNull()
            }
            if (loaded != null) {
                remoteCache[url] = loaded
                bitmap = loaded
            }
        }
    }
    val current = bitmap
    if (current != null) {
        Image(
            bitmap = current,
            contentDescription = contentDescription,
            modifier = modifier,
            contentScale = contentScale,
        )
    } else if (fallback != null) {
        // Loading or failed: never leave a blank gradient hero.
        Box(modifier = modifier, contentAlignment = Alignment.Center) { fallback() }
    } else {
        Spacer(modifier = modifier)
    }
}

/** Logo image with the purple glow + rounded corners of .logoImg. */
@Composable
fun LogoImage(size: Dp = 150.dp, corner: Dp = 38.dp, modifier: Modifier = Modifier) {
    AssetImage(
        path = "logo.webp",
        contentDescription = "GameVerse logo",
        modifier = modifier
            .size(size)
            .shadow(28.dp, RoundedCornerShape(corner), ambientColor = GvColors.Violet, spotColor = GvColors.Magenta)
            .clip(RoundedCornerShape(corner))
            .border(1.5.dp, Color(0x8CC4B5FD), RoundedCornerShape(corner)),
    )
}

/** Gradient pill primary button (.btn), full width by default. */
@Composable
fun GvButton(
    text: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    fillWidth: Boolean = true,
) {
    Box(
        modifier = modifier
            .then(if (fillWidth) Modifier.fillMaxWidth() else Modifier)
            .shadow(
                if (enabled) 14.dp else 0.dp,
                RoundedCornerShape(999.dp),
                ambientColor = GvColors.Purple,
                spotColor = GvColors.Violet,
            )
            .clip(RoundedCornerShape(999.dp))
            .background(
                if (enabled) GvColors.PrimaryGradient
                else Brush.horizontalGradient(listOf(Color(0xFF4C2A8A), Color(0xFF5B3EA8))),
            )
            .clickable(enabled = enabled) { onClick() }
            .padding(horizontal = 30.dp, vertical = 16.dp),
        contentAlignment = Alignment.Center,
    ) {
        Text(
            text = text,
            color = Color.White,
            fontSize = 16.5.sp,
            fontWeight = FontWeight.ExtraBold,
            textAlign = TextAlign.Center,
        )
    }
}

/** Outline pill button (.btn.outline). */
@Composable
fun GvOutlineButton(
    text: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    fillWidth: Boolean = true,
) {
    Box(
        modifier = modifier
            .then(if (fillWidth) Modifier.fillMaxWidth() else Modifier)
            .clip(RoundedCornerShape(999.dp))
            .background(Color(0x99171038))
            .border(1.5.dp, GvColors.Outline, RoundedCornerShape(999.dp))
            .clickable(enabled = enabled) { onClick() }
            .padding(horizontal = 30.dp, vertical = 16.dp),
        contentAlignment = Alignment.Center,
    ) {
        Text(
            text = text,
            color = GvColors.Text,
            fontSize = 16.5.sp,
            fontWeight = FontWeight.ExtraBold,
            textAlign = TextAlign.Center,
        )
    }
}

/** Small pill button (.btn.smallBtn) for card rows. */
@Composable
fun GvSmallButton(text: String, onClick: () -> Unit, outline: Boolean = false) {
    Box(
        modifier = Modifier
            .clip(RoundedCornerShape(999.dp))
            .background(
                if (outline) Brush.horizontalGradient(listOf(Color(0x99171038), Color(0x99171038)))
                else GvColors.PrimaryGradient,
            )
            .then(
                if (outline) Modifier.border(1.5.dp, GvColors.Outline, RoundedCornerShape(999.dp))
                else Modifier,
            )
            .clickable { onClick() }
            .padding(horizontal = 22.dp, vertical = 10.dp),
        contentAlignment = Alignment.Center,
    ) {
        Text(text, color = Color.White, fontSize = 14.sp, fontWeight = FontWeight.ExtraBold)
    }
}

/** Circular icon button (.iconBtn) with a generated icon asset. */
@Composable
fun GvIconButton(icon: String, description: String, onClick: () -> Unit) {
    Box(
        modifier = Modifier
            .size(42.dp)
            .clip(CircleShape)
            .background(Color(0xB31E1450))
            .border(1.5.dp, GvColors.Line, CircleShape)
            .clickable { onClick() },
        contentAlignment = Alignment.Center,
    ) {
        GvIcon(icon, size = 27.dp)
    }
}

/** Gradient initial avatar (.avatar / .bigAvatar). */
@Composable
fun GvAvatar(initial: String, size: Dp = 42.dp, onClick: (() -> Unit)? = null) {
    Box(
        modifier = Modifier
            .size(size)
            .shadow(12.dp, CircleShape, ambientColor = GvColors.Violet, spotColor = GvColors.Magenta)
            .clip(CircleShape)
            .background(GvColors.AvatarGradient)
            .border(if (size > 60.dp) 3.5.dp else 2.dp, GvColors.Violet, CircleShape)
            .then(if (onClick != null) Modifier.clickable { onClick() } else Modifier),
        contentAlignment = Alignment.Center,
    ) {
        Text(
            text = initial.take(1).uppercase().ifEmpty { "P" },
            color = Color.White,
            fontWeight = FontWeight.Black,
            fontSize = if (size > 60.dp) 46.sp else 17.sp,
        )
    }
}

/**
 * Top bar (.topbar): brand logo + GAMEVERSE, optional icon buttons
 * and avatar. Screens that use a plain title pass [title] instead.
 */
@Composable
fun GvTopBar(
    title: String? = null,
    onBack: (() -> Unit)? = null,
    trailing: @Composable () -> Unit = {},
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(top = 6.dp, bottom = 14.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        if (onBack != null) {
            GvIconButton("back", "Back", onBack)
        }
        if (title != null) {
            Text(
                text = title,
                style = MaterialTheme.typography.headlineLarge,
                modifier = Modifier.weight(1f),
            )
        } else {
            Row(
                modifier = Modifier.weight(1f),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(9.dp),
            ) {
                AssetImage(
                    path = "logo.webp",
                    contentDescription = null,
                    modifier = Modifier
                        .size(38.dp)
                        .shadow(10.dp, RoundedCornerShape(12.dp), spotColor = GvColors.Violet)
                        .clip(RoundedCornerShape(12.dp))
                        .border(1.dp, Color(0x80C4B5FD), RoundedCornerShape(12.dp)),
                )
                Text(
                    text = "GAMEVERSE",
                    fontSize = 19.sp,
                    fontWeight = FontWeight.Black,
                    letterSpacing = 1.5.sp,
                    color = GvColors.Text,
                )
            }
        }
        trailing()
    }
}

/** GV Coin balance pill (.gvPill) with coin art and + button. */
@Composable
fun GvBalancePill(balance: Long, onClick: () -> Unit) {
    Row(
        modifier = Modifier
            .shadow(12.dp, RoundedCornerShape(999.dp), spotColor = GvColors.Purple)
            .clip(RoundedCornerShape(999.dp))
            .background(Brush.horizontalGradient(listOf(Color(0xFF2A1060), Color(0xFF3B1470))))
            .border(1.5.dp, Color(0xFF6D28D9), RoundedCornerShape(999.dp))
            .clickable { onClick() }
            .padding(start = 16.dp, end = 8.dp, top = 8.dp, bottom = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(9.dp),
    ) {
        AssetImage(
            path = "gv-coin.webp",
            contentDescription = "GV Coin",
            modifier = Modifier
                .size(30.dp)
                .clip(CircleShape)
                .border(1.5.dp, Color(0xBFFDE047), CircleShape),
        )
        Text(
            text = "$balance GV",
            color = GvColors.Text,
            fontWeight = FontWeight.Black,
            fontSize = 15.sp,
        )
        Box(
            modifier = Modifier
                .size(28.dp)
                .clip(CircleShape)
                .background(GvColors.PrimaryGradient),
            contentAlignment = Alignment.Center,
        ) {
            Text("+", color = Color.White, fontSize = 18.sp, fontWeight = FontWeight.Bold)
        }
    }
}

/** Pill search field with compass icon (.search). */
@Composable
fun GvSearchField(
    value: String,
    onValueChange: (String) -> Unit,
    placeholder: String,
    modifier: Modifier = Modifier,
) {
    Box(modifier = modifier.fillMaxWidth()) {
        OutlinedTextField(
            value = value,
            onValueChange = onValueChange,
            placeholder = { Text(placeholder, color = GvColors.Muted) },
            singleLine = true,
            shape = RoundedCornerShape(999.dp),
            colors = gvFieldColors(),
            modifier = Modifier.fillMaxWidth(),
            leadingIcon = { GvIcon("compass", size = 30.dp) },
        )
    }
}

@Composable
fun gvFieldColors() = OutlinedTextFieldDefaults.colors(
    focusedTextColor = Color.White,
    unfocusedTextColor = Color.White,
    focusedContainerColor = Color(0xD9171038),
    unfocusedContainerColor = Color(0xD9171038),
    focusedBorderColor = GvColors.Violet,
    unfocusedBorderColor = GvColors.Line,
    cursorColor = GvColors.Violet,
    focusedLabelColor = GvColors.Muted,
    unfocusedLabelColor = GvColors.Muted,
)

/** Labelled form field, exactly the Capacitor label + input pair. */
@Composable
fun GvTextField(
    label: String,
    value: String,
    onValueChange: (String) -> Unit,
    placeholder: String,
    modifier: Modifier = Modifier,
    password: Boolean = false,
    keyboardOptions: KeyboardOptions = KeyboardOptions.Default,
) {
    Column(modifier = modifier.fillMaxWidth()) {
        Text(
            text = label,
            color = GvColors.Muted,
            fontSize = 13.sp,
            fontWeight = FontWeight.SemiBold,
            modifier = Modifier.padding(top = 16.dp, bottom = 7.dp),
        )
        OutlinedTextField(
            value = value,
            onValueChange = onValueChange,
            placeholder = { Text(placeholder, color = GvColors.Muted) },
            singleLine = true,
            shape = RoundedCornerShape(16.dp),
            colors = gvFieldColors(),
            visualTransformation = if (password) {
                PasswordVisualTransformation()
            } else {
                VisualTransformation.None
            },
            keyboardOptions = keyboardOptions,
            modifier = Modifier.fillMaxWidth(),
        )
    }
}

/** Filter/detail chip (.chip / .chip.on). Detail chips pass the
 * compact .detailChips values (12sp, 4dp side padding) so the full
 * text fits one line instead of ellipsizing. */
@Composable
fun GvChip(
    text: String,
    selected: Boolean,
    onClick: (() -> Unit)? = null,
    modifier: Modifier = Modifier,
    fontSize: androidx.compose.ui.unit.TextUnit = 14.sp,
    horizontalPadding: Dp = 20.dp,
    verticalPadding: Dp = 10.dp,
) {
    Box(
        modifier = modifier
            .then(
                if (selected) {
                    Modifier.shadow(10.dp, RoundedCornerShape(999.dp), spotColor = GvColors.Violet)
                } else {
                    Modifier
                },
            )
            .clip(RoundedCornerShape(999.dp))
            .background(
                if (selected) GvColors.PrimaryGradient
                else Brush.horizontalGradient(listOf(GvColors.Card, GvColors.Card)),
            )
            .then(
                if (selected) Modifier
                else Modifier.border(1.5.dp, GvColors.Line, RoundedCornerShape(999.dp)),
            )
            .then(if (onClick != null) Modifier.clickable { onClick() } else Modifier)
            .padding(horizontal = horizontalPadding, vertical = verticalPadding),
        contentAlignment = Alignment.Center,
    ) {
        Text(
            text = text,
            color = if (selected) Color.White else GvColors.ChipText,
            fontSize = fontSize,
            fontWeight = FontWeight.Bold,
            maxLines = 1,
            softWrap = false,
            overflow = TextOverflow.Ellipsis,
        )
    }
}

/** Gradient card surface (.card). */
@Composable
fun GvCard(
    modifier: Modifier = Modifier,
    padding: Dp = 18.dp,
    content: @Composable () -> Unit,
) {
    Column(
        modifier = modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(22.dp))
            .background(GvColors.CardGradient)
            .border(1.5.dp, GvColors.Line, RoundedCornerShape(22.dp))
            .padding(padding),
    ) {
        content()
    }
}

@Composable
fun SectionTitle(text: String, icon: String? = null) {
    Row(
        modifier = Modifier.padding(top = 22.dp, bottom = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Text(
            text = text,
            style = MaterialTheme.typography.titleLarge,
            color = GvColors.Text,
        )
        if (icon != null) GvIcon(icon, size = 20.dp)
    }
}

@Composable
fun EmptyState(text: String, icon: String = "controller", subText: String? = null) {
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .padding(vertical = 38.dp, horizontal = 20.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        GvIcon(icon, size = 76.dp)
        Spacer(Modifier.height(12.dp))
        Text(
            text = text,
            color = GvColors.Muted,
            fontSize = 14.sp,
            textAlign = TextAlign.Center,
        )
        if (subText != null) {
            Text(
                text = subText,
                color = GvColors.Muted,
                fontSize = 12.5.sp,
                textAlign = TextAlign.Center,
                modifier = Modifier.padding(top = 4.dp),
            )
        }
    }
}

@Composable
fun LoadingRow() {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(vertical = 24.dp),
        horizontalArrangement = Arrangement.Center,
    ) {
        CircularProgressIndicator(color = GvColors.Violet)
    }
}

/** Deterministic card gradient + icon, same hash as the Capacitor app. */
private val cardGradients = listOf(
    listOf(Color(0xFF38BDF8), Color(0xFF7C3AED)),
    listOf(Color(0xFFF59E0B), Color(0xFFEF4444)),
    listOf(Color(0xFF22C55E), Color(0xFF0EA5E9)),
    listOf(Color(0xFFEC4899), Color(0xFF7C3AED)),
    listOf(Color(0xFFA3E635), Color(0xFF059669)),
    listOf(Color(0xFFF97316), Color(0xFFDB2777)),
)
private val cardIcons = listOf(
    "controller", "compass", "trophy", "home", "friends", "profile", "store", "bag",
)

fun gameGradient(game: Game): Brush {
    var hash = 0L
    for (ch in game.id) hash = (hash * 31 + ch.code) and 0xFFFFFFFFL
    val colors = cardGradients[(hash % cardGradients.size).toInt()]
    return Brush.linearGradient(colors)
}

fun gameIcon(game: Game): String {
    var hash = 0L
    for (ch in game.title) hash = (hash * 17 + ch.code) and 0xFFFFFFFFL
    return cardIcons[(hash % cardIcons.size).toInt()]
}

/** Game thumbnail: remote art, else gradient + generated icon.
 * The icon stays as fallback while the remote art loads or if it
 * fails, so a card/hero is never a blank gradient. */
@Composable
fun GameThumb(game: Game, modifier: Modifier = Modifier, iconSize: Dp = 74.dp) {
    Box(
        modifier = modifier.background(gameGradient(game)),
        contentAlignment = Alignment.Center,
    ) {
        val url = game.thumbnailUrl
        if (!url.isNullOrBlank()) {
            RemoteImage(
                url,
                game.title,
                Modifier.fillMaxSize(),
                fallback = { GvIcon(gameIcon(game), size = iconSize) },
            )
        } else {
            GvIcon(gameIcon(game), size = iconSize)
        }
    }
}

/** Detail/featured hero art: the game's thumbnail when it has one,
 * otherwise the bundled welcome art with the game's generated icon,
 * so the hero is never a blank gradient (e.g. FarmVerse and Egg
 * Heist currently publish no thumbnail_url). */
@Composable
fun GameHeroArt(game: Game, modifier: Modifier = Modifier) {
    Box(
        modifier = modifier.background(gameGradient(game)),
        contentAlignment = Alignment.Center,
    ) {
        val fallbackArt: @Composable () -> Unit = {
            AssetImage("welcome.webp", game.title, Modifier.fillMaxSize())
            Box(
                modifier = Modifier
                    .fillMaxSize()
                    .background(Color(0x330B0620)),
                contentAlignment = Alignment.Center,
            ) {
                GvIcon(gameIcon(game), size = 74.dp)
            }
        }
        val url = game.thumbnailUrl
        if (!url.isNullOrBlank()) {
            RemoteImage(
                url,
                game.title,
                Modifier.fillMaxSize(),
                fallback = fallbackArt,
            )
        } else {
            fallbackArt()
        }
    }
}

/** Vertical game card (.gcard) for rails and the discover grid. */
@Composable
fun GameCard(game: Game, onClick: () -> Unit, modifier: Modifier = Modifier) {
    Column(
        modifier = modifier
            .clip(RoundedCornerShape(20.dp))
            .background(GvColors.Card)
            .border(1.5.dp, GvColors.Line, RoundedCornerShape(20.dp))
            .clickable { onClick() },
    ) {
        GameThumb(
            game,
            modifier = Modifier
                .fillMaxWidth()
                .height(104.dp),
        )
        Column(modifier = Modifier.padding(horizontal = 13.dp, vertical = 11.dp)) {
            Text(
                text = game.title,
                color = GvColors.Text,
                fontSize = 15.sp,
                fontWeight = FontWeight.ExtraBold,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            Text(
                text = "▶ ${game.playCount} plays · ${game.category}",
                color = GvColors.Muted,
                fontSize = 12.5.sp,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
    }
}

/** Featured hero (.hero/.thumb) with shade, title and Play pill. */
@Composable
fun GameHero(game: Game?, onPlay: () -> Unit) {
    Box(
        modifier = Modifier
            .fillMaxWidth()
            .height(190.dp)
            .shadow(20.dp, RoundedCornerShape(24.dp), ambientColor = Color.Black)
            .clip(RoundedCornerShape(24.dp))
            .background(
                if (game != null) gameGradient(game)
                else Brush.linearGradient(listOf(Color(0xFF38BDF8), Color(0xFF2563EB), GvColors.Purple)),
            )
            .border(1.5.dp, GvColors.Line, RoundedCornerShape(24.dp)),
    ) {
        if (game != null) {
            GameHeroArt(game, Modifier.fillMaxSize())
        } else {
            AssetImage("welcome.webp", null, Modifier.fillMaxSize())
        }
        Box(
            modifier = Modifier
                .fillMaxSize()
                .background(
                    Brush.verticalGradient(
                        listOf(Color(0x140B0620), Color(0xE00B0620)),
                        startY = 120f,
                    ),
                ),
        )
        Column(
            modifier = Modifier
                .align(Alignment.BottomStart)
                .padding(18.dp),
        ) {
            Text(
                text = game?.title ?: "No games published yet",
                color = Color.White,
                fontSize = 26.sp,
                fontWeight = FontWeight.Black,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            Text(
                text = if (game != null) {
                    "by ${game.developerUsername} · ▶ ${game.playCount} plays"
                } else {
                    "Developers deploy games from the website."
                },
                color = Color(0xFFE0E7FF),
                fontSize = 12.5.sp,
            )
            if (game != null) {
                Spacer(Modifier.height(10.dp))
                Box(
                    modifier = Modifier
                        .shadow(12.dp, RoundedCornerShape(999.dp), spotColor = GvColors.Violet)
                        .clip(RoundedCornerShape(999.dp))
                        .background(GvColors.PrimaryGradient)
                        .clickable { onPlay() }
                        .padding(horizontal = 30.dp, vertical = 12.dp),
                ) {
                    Text(
                        "Play Now",
                        color = Color.White,
                        fontSize = 15.sp,
                        fontWeight = FontWeight.ExtraBold,
                    )
                }
            }
        }
    }
}

/** Detail chips in one line: category / mode / online / version.
 * Compact .detailChips sizing (12sp, 4dp side padding) with flex
 * weight proportional to text length, so long labels like
 * "Simulator" / "Multiplayer" show in full on one line instead of
 * ellipsizing to "simu…" / "Multi…" at equal weights. */
@Composable
fun GameChips(game: Game) {
    val category = game.category.replaceFirstChar { it.uppercase() }
    val mode = if (game.maxPlayers <= 1) "Single-player" else "Multiplayer"
    val online = if (game.offlineSupported) "Offline" else "Online"
    val version = game.currentVersion?.let { "v$it" }
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(top = 14.dp),
        horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        fun chipWeight(text: String) = text.length.toFloat().coerceAtLeast(5f)
        GvChip(
            category,
            selected = true,
            modifier = Modifier.weight(chipWeight(category)),
            fontSize = 12.sp,
            horizontalPadding = 4.dp,
            verticalPadding = 8.dp,
        )
        GvChip(
            mode,
            selected = false,
            modifier = Modifier.weight(chipWeight(mode)),
            fontSize = 12.sp,
            horizontalPadding = 4.dp,
            verticalPadding = 8.dp,
        )
        GvChip(
            online,
            selected = false,
            modifier = Modifier.weight(chipWeight(online)),
            fontSize = 12.sp,
            horizontalPadding = 4.dp,
            verticalPadding = 8.dp,
        )
        version?.let {
            GvChip(
                it,
                selected = false,
                modifier = Modifier.weight(chipWeight(it)),
                fontSize = 12.sp,
                horizontalPadding = 4.dp,
                verticalPadding = 8.dp,
            )
        }
    }
}

/** Settings/profile list row (.row) with icon tile and chevron. */
@Composable
fun GvRow(
    icon: String?,
    title: String,
    subtitle: String? = null,
    onClick: (() -> Unit)? = null,
    trailing: @Composable () -> Unit = {
        Text("›", color = GvColors.Muted, fontSize = 20.sp)
    },
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .then(if (onClick != null) Modifier.clickable { onClick() } else Modifier)
            .padding(vertical = 15.dp, horizontal = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(14.dp),
    ) {
        if (icon != null) {
            Box(
                modifier = Modifier
                    .size(46.dp)
                    .clip(RoundedCornerShape(15.dp))
                    .background(
                        Brush.linearGradient(listOf(Color(0xFF3B1470), Color(0xFF5B21B6))),
                    ),
                contentAlignment = Alignment.Center,
            ) {
                GvIcon(icon, size = 36.dp)
            }
        }
        Column(modifier = Modifier.weight(1f)) {
            Text(
                title,
                color = GvColors.Text,
                fontSize = 15.5.sp,
                fontWeight = FontWeight.Bold,
            )
            if (subtitle != null) {
                Text(subtitle, color = GvColors.Muted, fontSize = 12.5.sp)
            }
        }
        trailing()
    }
}

/** Purple switch matching .switch. */
@Composable
fun GvSwitch(checked: Boolean, enabled: Boolean = true, onCheckedChange: (Boolean) -> Unit) {
    Switch(
        checked = checked,
        onCheckedChange = onCheckedChange,
        enabled = enabled,
        colors = SwitchDefaults.colors(
            checkedThumbColor = Color.White,
            checkedTrackColor = GvColors.Violet,
            checkedBorderColor = Color.Transparent,
            uncheckedThumbColor = Color(0xFFCFC6F5),
            uncheckedTrackColor = GvColors.Line,
            uncheckedBorderColor = Color.Transparent,
        ),
    )
}

/** Boy/Girl protected character card (.char) with preview art. */
@Composable
fun CharacterCard(
    label: String,
    assetPath: String,
    selected: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    Column(
        modifier = modifier
            .then(
                if (selected) {
                    Modifier.shadow(18.dp, RoundedCornerShape(22.dp), spotColor = GvColors.Violet)
                } else {
                    Modifier
                },
            )
            .clip(RoundedCornerShape(22.dp))
            .background(if (selected) Color(0xFF2A1660) else GvColors.Card)
            .border(
                2.5.dp,
                if (selected) GvColors.Violet else GvColors.Line,
                RoundedCornerShape(22.dp),
            )
            .clickable { onClick() }
            .padding(horizontal = 12.dp, vertical = 12.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        AssetImage(
            path = assetPath,
            contentDescription = "$label character",
            modifier = Modifier
                .fillMaxWidth()
                .height(196.dp)
                .clip(RoundedCornerShape(16.dp))
                .border(1.5.dp, Color(0x73C4B5FD), RoundedCornerShape(16.dp)),
        )
        Text(
            text = label,
            color = GvColors.Text,
            fontSize = 18.sp,
            fontWeight = FontWeight.ExtraBold,
            modifier = Modifier.padding(top = 8.dp, bottom = 4.dp),
        )
    }
}

/** Animated splash ring + loading bar pieces (Capacitor splash). */
@Composable
fun SplashRing() {
    val transition = rememberInfiniteTransition(label = "splash")
    val rotation by transition.animateFloat(
        initialValue = 0f,
        targetValue = 360f,
        animationSpec = infiniteRepeatable(
            animation = tween(1100, easing = LinearEasing),
            repeatMode = RepeatMode.Restart,
        ),
        label = "ring",
    )
    val pulse by transition.animateFloat(
        initialValue = 1f,
        targetValue = 1.06f,
        animationSpec = infiniteRepeatable(
            animation = tween(800, easing = LinearEasing),
            repeatMode = RepeatMode.Reverse,
        ),
        label = "pulse",
    )
    Box(
        modifier = Modifier.size(186.dp),
        contentAlignment = Alignment.Center,
    ) {
        Box(
            modifier = Modifier
                .fillMaxSize()
                .graphicsLayer { rotationZ = rotation }
                .border(
                    width = 4.dp,
                    brush = Brush.sweepGradient(
                        listOf(
                            Color(0x387C3AED),
                            GvColors.Pink,
                            GvColors.Violet,
                            Color(0x387C3AED),
                        ),
                    ),
                    shape = CircleShape,
                ),
        )
        LogoImage(
            size = 150.dp,
            modifier = Modifier.graphicsLayer {
                scaleX = pulse
                scaleY = pulse
            },
        )
    }
}

@Composable
fun SplashLoadBar() {
    val transition = rememberInfiniteTransition(label = "loadbar")
    val offset by transition.animateFloat(
        initialValue = -0.4f,
        targetValue = 1f,
        animationSpec = infiniteRepeatable(
            animation = tween(1400, easing = LinearEasing),
            repeatMode = RepeatMode.Restart,
        ),
        label = "bar",
    )
    Box(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 30.dp)
            .height(6.dp)
            .clip(RoundedCornerShape(99.dp))
            .background(Color(0xFF2A1A5E)),
    ) {
        BoxWithConstraintsFill(offset)
    }
}

@Composable
private fun BoxWithConstraintsFill(offset: Float) {
    androidx.compose.foundation.layout.BoxWithConstraints(Modifier.fillMaxSize()) {
        Box(
            modifier = Modifier
                .width(maxWidth * 0.4f)
                .height(6.dp)
                .offset(x = maxWidth * offset)
                .clip(RoundedCornerShape(99.dp))
                .background(
                    Brush.horizontalGradient(
                        listOf(GvColors.Purple, GvColors.Pink, GvColors.Gold, GvColors.Purple),
                    ),
                ),
        )
    }
}
