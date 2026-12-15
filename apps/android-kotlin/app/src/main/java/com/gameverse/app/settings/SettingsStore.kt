package com.gameverse.app.data.settings

import android.content.Context

enum class GraphicsQuality { LOW, MEDIUM, HIGH }

/**
 * Local-only app/gameplay settings (not account data; never sent to the
 * backend). Defaults mirror the Capacitor app: High quality kept (no
 * auto-Low), camera distance 100% (= 5 units), smooth follow off.
 */
data class AppSettings(
    val graphicsQuality: GraphicsQuality = GraphicsQuality.HIGH,
    val cameraDistancePercent: Int = 100,
    val smoothCameraFollow: Boolean = false,
    val musicEnabled: Boolean = true,
    val soundEffectsEnabled: Boolean = true,
    val voiceEnabled: Boolean = true,
    val notificationsEnabled: Boolean = true,
)

interface SettingsStore {
    fun load(): AppSettings
    fun save(settings: AppSettings)
}

class SharedPrefsSettingsStore(context: Context) : SettingsStore {

    private val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    override fun load(): AppSettings = AppSettings(
        graphicsQuality = runCatching {
            GraphicsQuality.valueOf(prefs.getString("quality", null) ?: "HIGH")
        }.getOrDefault(GraphicsQuality.HIGH),
        cameraDistancePercent = prefs.getInt("camera_percent", 100).coerceIn(50, 200),
        smoothCameraFollow = prefs.getBoolean("smooth_follow", false),
        musicEnabled = prefs.getBoolean("music", true),
        soundEffectsEnabled = prefs.getBoolean("sfx", true),
        voiceEnabled = prefs.getBoolean("voice", true),
        notificationsEnabled = prefs.getBoolean("notifications", true),
    )

    override fun save(settings: AppSettings) {
        prefs.edit()
            .putString("quality", settings.graphicsQuality.name)
            .putInt("camera_percent", settings.cameraDistancePercent.coerceIn(50, 200))
            .putBoolean("smooth_follow", settings.smoothCameraFollow)
            .putBoolean("music", settings.musicEnabled)
            .putBoolean("sfx", settings.soundEffectsEnabled)
            .putBoolean("voice", settings.voiceEnabled)
            .putBoolean("notifications", settings.notificationsEnabled)
            .apply()
    }

    private companion object {
        const val PREFS = "gv_settings"
    }
}
