package com.gameverse.app

import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import android.app.AlertDialog
import com.gameverse.app.core.AppConfig
import com.gameverse.app.core.CrashCapture
import com.gameverse.app.data.auth.KeyStoreTokenStore
import com.gameverse.app.data.download.HttpGameDownloadManager
import com.gameverse.app.data.remote.HttpGameVerseApi
import com.gameverse.app.data.settings.SharedPrefsSettingsStore
import com.gameverse.app.game.GameActivity
import com.gameverse.app.nativebridge.NativeRuntime
import com.gameverse.app.ui.AppState
import com.gameverse.app.ui.GameVerseApp
import com.gameverse.app.ui.theme.GameVerseTheme

/**
 * Portrait app shell; gameplay opens landscape in GameActivity
 * (native Vulkan host). Manual wiring for this increment — no DI framework.
 *
 * Lifecycle: AppState.start() loads the stored session + catalog;
 * onPause/onResume forward to the native runtime bridge; onDestroy
 * cancels in-flight shell work. Downloads keep their .part file, so an
 * interrupted download resumes via HTTP Range on the next Play.
 */
class MainActivity : ComponentActivity() {

    private lateinit var state: AppState

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        // Read the previous run's crash record before arming the
        // capture for this run (arming/breadcrumbs reuse the file).
        val lastCrash = CrashCapture.consumeLastCrash(this)
        CrashCapture.install(this)
        state = AppState(
            api = HttpGameVerseApi(),
            tokenStore = KeyStoreTokenStore(applicationContext),
            downloads = HttpGameDownloadManager(applicationContext),
            settingsStore = SharedPrefsSettingsStore(applicationContext),
        )
        state.onLaunchGame = { packagePath, entryScene, character, title ->
            startActivity(
                GameActivity.intent(this, packagePath, entryScene, character, title),
            )
        }
        state.start(deepLinkGameId(intent))
        setContent {
            GameVerseTheme {
                GameVerseApp(state)
            }
        }
        // If the previous run crashed (Java or native), show the
        // recorded reason instead of pretending nothing happened.
        lastCrash?.let { reason ->
            AlertDialog.Builder(this)
                .setTitle("Last launch crashed")
                .setMessage(reason)
                .setPositiveButton("OK", null)
                .setNeutralButton("Copy") { _, _ ->
                    val clipboard = getSystemService(android.content.ClipboardManager::class.java)
                    clipboard?.setPrimaryClip(android.content.ClipData.newPlainText("GameVerse crash", reason))
                }
                .show()
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        deepLinkGameId(intent)?.let { gameId ->
            // Reuse the catalog if the game is already loaded; AppState
            // fetches details otherwise via start()-style lookup.
            val known = state.games.firstOrNull { it.id == gameId }
            if (known != null) state.openGame(known) else state.start(gameId)
        }
    }

    override fun onPause() {
        super.onPause()
        NativeRuntime.onPause()
    }

    override fun onResume() {
        super.onResume()
        NativeRuntime.onResume()
    }

    override fun onDestroy() {
        // Native host teardown is owned by GameActivity (it holds the
        // surface/audio); destroying it here would kill a running game
        // if the shell activity is recreated underneath it.
        if (::state.isInitialized) state.close()
        super.onDestroy()
    }

    /** gameverse://game/<id> — same share scheme as the Capacitor app. */
    private fun deepLinkGameId(intent: Intent?): String? {
        val data = intent?.data ?: return null
        if (data.scheme != AppConfig.DEEP_LINK_SCHEME || data.host != "game") return null
        return data.pathSegments.firstOrNull()?.ifEmpty { null }
    }
}
