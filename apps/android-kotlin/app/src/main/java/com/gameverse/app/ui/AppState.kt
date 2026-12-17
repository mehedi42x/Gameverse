package com.gameverse.app.ui

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.gameverse.app.data.auth.TokenStore
import com.gameverse.app.data.download.DownloadProgress
import com.gameverse.app.data.download.DownloadResult
import com.gameverse.app.data.download.GameDownloadManager
import com.gameverse.app.data.model.ApiResult
import com.gameverse.app.data.model.FriendsState
import com.gameverse.app.data.model.Game
import com.gameverse.app.data.model.InstalledGame
import com.gameverse.app.data.model.User
import com.gameverse.app.data.model.UserSearchResult
import com.gameverse.app.data.remote.GameVerseApi
import com.gameverse.app.data.settings.AppSettings
import com.gameverse.app.data.settings.SettingsStore
import com.gameverse.app.nativebridge.NativeRuntime
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

enum class Destination(val label: String) {
    HOME("Home"),
    DISCOVER("Discover"),
    GAMES("Games"),
    FRIENDS("Friends"),
    PROFILE("Profile"),
}

/**
 * Single state holder for the shell (kept dependency-light instead of a
 * ViewModel + navigation library for this increment). MainActivity owns its
 * lifecycle: [start] on create, [close] on destroy. Rotation is handled via
 * manifest configChanges, matching the portrait shell.
 */
class AppState(
    private val api: GameVerseApi,
    private val tokenStore: TokenStore,
    private val downloads: GameDownloadManager,
    private val settingsStore: SettingsStore,
) {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)

    var destination by mutableStateOf(Destination.HOME)
        private set
    var user by mutableStateOf<User?>(null)
        private set
    var games by mutableStateOf<List<Game>>(emptyList())
        private set
    var installedGames by mutableStateOf<List<InstalledGame>>(emptyList())
        private set
    var friends by mutableStateOf<FriendsState?>(null)
        private set
    var searchResults by mutableStateOf<List<UserSearchResult>>(emptyList())
        private set
    var gvBalance by mutableStateOf<Long?>(null)
        private set
    var settings by mutableStateOf(settingsStore.load())
        private set

    var selectedGame by mutableStateOf<Game?>(null)
        private set
    var showAuth by mutableStateOf(false)
        private set
    var showSettings by mutableStateOf(false)
        private set
    var loading by mutableStateOf(false)
        private set
    var message by mutableStateOf<String?>(null)
    var downloadProgress by mutableStateOf<DownloadProgress?>(null)
        private set

    private var token: String? = null
    val isSignedIn: Boolean get() = token != null && user != null

    /**
     * Set by MainActivity: opens the landscape native host
     * (GameActivity) after a launch request is accepted natively.
     * (packagePath, entryScene, character, title)
     */
    var onLaunchGame: ((String, String, String, String) -> Unit)? = null

    fun start(deepLinkGameId: String? = null) {
        token = tokenStore.load()
        refreshGames()
        if (token != null) refreshAccount()
        if (deepLinkGameId != null) openGameById(deepLinkGameId)
    }

    fun close() {
        scope.cancel()
    }

    fun navigate(to: Destination) {
        destination = to
        selectedGame = null
        showSettings = false
        when (to) {
            Destination.HOME, Destination.DISCOVER -> refreshGames()
            Destination.GAMES -> if (isSignedIn) refreshInstalled()
            Destination.FRIENDS -> if (isSignedIn) refreshFriends()
            Destination.PROFILE -> if (isSignedIn) refreshAccount()
        }
    }

    fun openAuth() {
        showAuth = true
    }

    fun closeAuth() {
        showAuth = false
    }

    fun openSettings() {
        showSettings = true
        selectedGame = null
    }

    fun closeSettings() {
        showSettings = false
    }

    fun openGame(game: Game) {
        selectedGame = game
        showSettings = false
    }

    fun closeGame() {
        selectedGame = null
    }

    private fun openGameById(gameId: String) {
        scope.launch {
            when (val result = io { api.game(gameId) }) {
                is ApiResult.Ok -> openGame(result.value)
                is ApiResult.Err -> message = result.message
            }
        }
    }

    fun refreshGames() {
        scope.launch {
            loading = true
            when (val result = io { api.games() }) {
                is ApiResult.Ok -> games = result.value
                is ApiResult.Err -> message = result.message
            }
            loading = false
        }
    }

    private fun refreshAccount() {
        val current = token ?: return
        scope.launch {
            when (val result = io { api.me(current) }) {
                is ApiResult.Ok -> {
                    user = result.value
                    refreshInstalled()
                    refreshFriends()
                    when (val wallet = io { api.gvWalletBalance(current) }) {
                        is ApiResult.Ok -> gvBalance = wallet.value
                        is ApiResult.Err -> gvBalance = null
                    }
                }
                is ApiResult.Err -> {
                    // Stored token no longer valid: fail closed to signed-out.
                    if (result.httpStatus == 401) signOutLocally()
                    message = result.message
                }
            }
        }
    }

    fun refreshInstalled() {
        val current = token ?: return
        scope.launch {
            when (val result = io { api.installedGames(current) }) {
                is ApiResult.Ok -> installedGames = result.value
                is ApiResult.Err -> message = result.message
            }
        }
    }

    fun refreshFriends() {
        val current = token ?: return
        scope.launch {
            when (val result = io { api.friends(current) }) {
                is ApiResult.Ok -> friends = result.value
                is ApiResult.Err -> message = result.message
            }
        }
    }

    fun login(email: String, password: String, mfaCode: String? = null) {
        scope.launch {
            loading = true
            when (val result = io { api.login(email.trim(), password, mfaCode) }) {
                is ApiResult.Ok -> {
                    if (result.value.mfaRequired && result.value.token.isEmpty()) {
                        // Future MFA-enforcing backend: stay on the auth
                        // screen and ask for the authenticator code.
                        message = "Enter your authenticator code to finish signing in"
                    } else {
                        onSignedIn(result.value.token, result.value.user)
                    }
                }
                is ApiResult.Err -> message =
                    if (result.code == "mfa_required") {
                        "Enter your authenticator code to finish signing in"
                    } else {
                        result.message
                    }
            }
            loading = false
        }
    }

    fun register(email: String, username: String, password: String) {
        scope.launch {
            loading = true
            when (val result = io { api.register(email.trim(), username.trim(), password) }) {
                is ApiResult.Ok -> onSignedIn(result.value.token, result.value.user)
                is ApiResult.Err -> message = result.message
            }
            loading = false
        }
    }

    private fun onSignedIn(newToken: String, newUser: User?) {
        if (newToken.isEmpty()) {
            message = "Sign-in failed: server returned no token"
            return
        }
        token = newToken
        tokenStore.save(newToken)
        user = newUser
        showAuth = false
        message = "Welcome${newUser?.let { ", ${it.username}" } ?: ""}"
        refreshAccount()
    }

    fun logout() {
        val current = token
        scope.launch {
            if (current != null) io { api.logout(current) }
            signOutLocally()
            message = "Signed out"
        }
    }

    private fun signOutLocally() {
        token = null
        user = null
        gvBalance = null
        friends = null
        installedGames = emptyList()
        searchResults = emptyList()
        tokenStore.clear()
    }

    fun setCharacter(characterType: String) {
        val current = token ?: return
        scope.launch {
            when (val result = io { api.setCharacter(current, characterType) }) {
                is ApiResult.Ok -> user = user?.copy(characterType = characterType)
                is ApiResult.Err -> message = result.message
            }
        }
    }

    fun saveProfile(displayName: String, bio: String) {
        val current = token ?: return
        scope.launch {
            when (val result = io { api.updateProfile(current, displayName, bio, null) }) {
                is ApiResult.Ok -> {
                    user = result.value
                    message = "Profile saved"
                }
                is ApiResult.Err -> message = result.message
            }
        }
    }

    fun rateGame(game: Game, stars: Int) {
        val current = token ?: run { openAuth(); return }
        scope.launch {
            when (val result = io { api.rateGame(current, game.id, stars) }) {
                is ApiResult.Ok -> {
                    message = "Rated $stars star${if (stars == 1) "" else "s"}"
                    refreshGames()
                }
                is ApiResult.Err -> message = result.message
            }
        }
    }

    fun searchUsers(query: String) {
        val current = token ?: return
        if (query.trim().length < 2) {
            searchResults = emptyList()
            return
        }
        scope.launch {
            when (val result = io { api.searchUsers(current, query.trim()) }) {
                is ApiResult.Ok -> searchResults = result.value
                is ApiResult.Err -> message = result.message
            }
        }
    }

    fun sendFriendRequest(userId: String) {
        val current = token ?: return
        scope.launch {
            when (val result = io { api.sendFriendRequest(current, userId) }) {
                is ApiResult.Ok -> {
                    message = "Friend request sent"
                    refreshFriends()
                }
                is ApiResult.Err -> message = result.message
            }
        }
    }

    fun respondFriendRequest(userId: String, accept: Boolean) {
        val current = token ?: return
        scope.launch {
            when (val result = io { api.respondFriendRequest(current, userId, accept) }) {
                is ApiResult.Ok -> refreshFriends()
                is ApiResult.Err -> message = result.message
            }
        }
    }

    fun removeFriend(userId: String) {
        val current = token ?: return
        scope.launch {
            when (val result = io { api.removeFriend(current, userId) }) {
                is ApiResult.Ok -> refreshFriends()
                is ApiResult.Err -> message = result.message
            }
        }
    }

    fun updateSettings(newSettings: AppSettings) {
        settings = newSettings
        settingsStore.save(newSettings)
    }

    /**
     * Play flow, mirroring the Capacitor app: check for an update on
     * (re-)entry, download the published package with progress, verify its
     * hash, record the install, then hand off to the native host
     * (GameActivity). Package scene loading is not wired yet, so the
     * host shows its MVP scene and says so.
     */
    fun playGame(game: Game) {
        val current = token ?: run { openAuth(); return }
        if (downloadProgress != null) return
        scope.launch {
            val localVersion = downloads.localVersion(game.id)
            val manifestResult = io { api.createDownloadSession(current, game.id) }
            val manifest = when (manifestResult) {
                is ApiResult.Ok -> manifestResult.value
                is ApiResult.Err -> {
                    message = manifestResult.message
                    return@launch
                }
            }
            // The download-session manifest carries no signature; the
            // package manifest endpoint adds it (when signing is configured).
            // Merge it in for the same version so it is format-checked and
            // persisted with the package. Failure here is not fatal: the
            // SHA-256 content-hash check still gates installation.
            val signedManifest = when (val m = io { api.packageManifest(game.id) }) {
                is ApiResult.Ok ->
                    if (m.value.packageVersion == manifest.packageVersion) {
                        manifest.copy(signature = m.value.signature)
                    } else {
                        manifest
                    }
                is ApiResult.Err -> manifest
            }
            val localFile = downloads.localPackageFile(game.id)
            if (localFile != null && localVersion == signedManifest.packageVersion) {
                // Re-verify the cached package before every launch; a
                // tampered/truncated file is discarded and re-downloaded.
                val verified = io {
                    downloads.verifyLocalPackage(game.id, signedManifest.contentHash)
                }
                if (verified) {
                    launchNative(game, localFile.absolutePath, signedManifest.entryScene)
                    return@launch
                }
                downloads.deleteLocalPackage(game.id)
                message = "Cached package failed verification — downloading again"
            }
            downloadProgress = DownloadProgress(game.id, 0, signedManifest.packageSize)
            val result = io {
                downloads.download(signedManifest, current) { progress ->
                    scope.launch { downloadProgress = progress }
                }
            }
            downloadProgress = null
            when (result) {
                is DownloadResult.Success -> {
                    io { api.recordInstall(current, game.id, result.version, result.sizeBytes) }
                    refreshInstalled()
                    launchNative(game, result.file.absolutePath, signedManifest.entryScene)
                }
                is DownloadResult.Failure -> message = result.message
                DownloadResult.Cancelled -> message = "Download cancelled"
            }
        }
    }

    fun cancelDownload(gameId: String) {
        downloads.cancel(gameId)
    }

    fun deleteInstalled(gameId: String) {
        val current = token ?: return
        scope.launch {
            downloads.deleteLocalPackage(gameId)
            io { api.deleteInstalledRecord(current, gameId) }
            refreshInstalled()
        }
    }

    fun localVersion(gameId: String): String? = downloads.localVersion(gameId)

    private fun launchNative(game: Game, packagePath: String, entryScene: String) {
        val character = user?.characterType ?: "boy"
        val launched = NativeRuntime.launchGame(packagePath, entryScene, character)
        val opener = onLaunchGame
        message = when {
            launched && opener != null -> {
                opener(packagePath, entryScene, character, game.title)
                // Honest: the host opens, but package scene loading is
                // not wired yet, so the MVP scene renders for now.
                "Opening native host for ${game.title} — package scene " +
                    "loading is not wired yet, MVP scene will show."
            }
            launched ->
                "${game.title} verified, but no host opener is wired."
            else ->
                "${game.title} downloaded and verified. Native host " +
                    "rejected the launch (${NativeRuntime.version()})."
        }
    }

    /**
     * Settings entry to verify the native host (Vulkan surface, input,
     * AAudio) without a downloaded game. Same honest MVP scene.
     */
    fun openNativeHostTest() {
        val character = user?.characterType ?: "boy"
        if (!NativeRuntime.launchGame("", "", character)) {
            message = "Native host unavailable (${NativeRuntime.version()})"
            return
        }
        val opener = onLaunchGame
        if (opener == null) {
            message = "Native host opener is not wired."
            return
        }
        opener("", "", character, "Native host test")
    }

    private suspend fun <T> io(block: () -> T): T = withContext(Dispatchers.IO) { block() }
}
