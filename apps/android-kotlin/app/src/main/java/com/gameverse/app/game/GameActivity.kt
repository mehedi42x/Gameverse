package com.gameverse.app.game

import android.Manifest
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.os.Bundle
import android.view.Choreographer
import android.view.Gravity
import android.view.InputDevice
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.View
import android.view.WindowInsets
import android.view.WindowInsetsController
import android.view.WindowManager
import android.widget.Button
import android.widget.FrameLayout
import android.widget.ImageButton
import android.widget.LinearLayout
import android.widget.TextView
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import com.gameverse.app.core.CrashCapture
import com.gameverse.app.data.settings.AppSettings
import com.gameverse.app.data.settings.GraphicsQuality
import com.gameverse.app.data.settings.SharedPrefsSettingsStore
import com.gameverse.app.nativebridge.NativeRuntime
import org.json.JSONArray
import kotlin.math.hypot

/**
 * Landscape gameplay host activity.
 *
 * Engine HUD (platform-controlled, games cannot restyle/remove it):
 * floating joystick bottom-left, Run on the left, Sit bottom-right
 * corner with Jump above Sit and Lie left of Sit (64dp), contextual
 * action left of Jump / above Lie (label game-declared, hidden when
 * the game declares none), chat top-left, settings top-right,
 * mic/speaker beside chat, declared HUD elements at their anchors.
 * Controls feed the native session (NativeRuntime.setControls);
 * movement/pose/camera rules live in C++ (gv/session.hpp).
 *
 * Scope: the package scene + declared runtime kernel tick
 * natively and the Vulkan renderer presents the textured scene
 * with the GPU/CPU-skinned Boy/Girl character (device verification
 * pending). Room chat transport and WebRTC voice media are not
 * bundled yet. The status line and popups say so; nothing here
 * fakes gameplay, chat, or voice.
 *
 * Lifecycle: surfaceCreated/Destroyed attach/detach Vulkan;
 * onResume starts the frame loop + AAudio, onPause stops both;
 * onDestroy with isFinishing tears the native host down.
 */
class GameActivity : ComponentActivity(), Choreographer.FrameCallback {

    private lateinit var surfaceView: GameSurfaceView
    private lateinit var statusView: TextView
    private lateinit var hudLayer: FrameLayout
    private lateinit var chatPanel: LinearLayout
    private lateinit var errorPanel: LinearLayout
    private lateinit var errorText: TextView
    private lateinit var settingsPanel: LinearLayout
    private lateinit var contextButton: Button
    private var title: String = "GameVerse"
    private var character: String = "boy"
    private var gameId: String = ""
    private var lobbyId: String = ""
    private var running = false
    private var lastFrameNanos = 0L
    private var lastStatusMs = 0L
    private var lastFallbackMs = 0L

    // Engine control state forwarded to native every frame.
    private var joyX = 0f
    private var joyY = 0f
    private var camDX = 0f
    private var camDY = 0f
    private var buttons = 0
    private var speakerMuted = false
    private lateinit var settings: AppSettings

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        CrashCapture.install(this)
        title = intent.getStringExtra(EXTRA_TITLE)?.ifEmpty { null } ?: "GameVerse"
        character = intent.getStringExtra(EXTRA_CHARACTER) ?: "boy"
        gameId = intent.getStringExtra(EXTRA_GAME_ID) ?: ""
        lobbyId = intent.getStringExtra(EXTRA_LOBBY_ID) ?: ""
        // Re-register the launch request from extras so a system
        // recreation (process death) restores native state; the
        // normal path already registered it in AppState.playGame.
        NativeRuntime.launchGame(
            intent.getStringExtra(EXTRA_PACKAGE_PATH) ?: "",
            intent.getStringExtra(EXTRA_ENTRY_SCENE) ?: "",
            character,
        )
        settings = SharedPrefsSettingsStore(this).load()
        applySettingsToNative()
        loadCharacterAsset()
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        hideSystemBars()

        surfaceView = GameSurfaceView(this)
        surfaceView.onCameraDrag = { dx, dy ->
            camDX += dx
            camDY += dy
        }
        statusView = TextView(this).apply {
            setTextColor(Color.rgb(0xF2, 0xF4, 0xFF))
            textSize = 11f
            typeface = Typeface.MONOSPACE
            background = pillBackground()
            setPadding(dp(10), dp(6), dp(10), dp(6))
            text = "Starting native host…"
        }
        hudLayer = FrameLayout(this)
        chatPanel = buildChatPanel()
        settingsPanel = buildSettingsPanel()
        errorText = panelText("")
        errorPanel = panel().apply {
            visibility = View.GONE
            addView(panelTitle("Game could not start"))
            addView(errorText)
            addView(overlayButton("Leave game") { finish() })
        }
        contextButton = overlayButton(NativeRuntime.contextLabel().ifEmpty { "Use" }) {}
        contextButton.visibility =
            if (NativeRuntime.contextLabel().isEmpty()) View.GONE else View.VISIBLE
        bindHoldButton(contextButton, NativeRuntime.BTN_CONTEXT)

        val root = FrameLayout(this).apply {
            setBackgroundColor(Color.rgb(0x0B, 0x10, 0x20))
            addView(surfaceView, matchParent())
            addView(hudLayer, matchParent())
            // Status (top-center, small): honest native state.
            addView(
                statusView,
                FrameLayout.LayoutParams(
                    FrameLayout.LayoutParams.WRAP_CONTENT,
                    FrameLayout.LayoutParams.WRAP_CONTENT,
                    Gravity.TOP or Gravity.CENTER_HORIZONTAL,
                ).apply { setMargins(dp(8), dp(8), dp(8), dp(8)) },
            )
            // Chat top-left; mic + speaker beside it.
            addView(
                iconButton("icons/chat.png", "Chat") { togglePanel(chatPanel) },
                corner(Gravity.TOP or Gravity.START, 12, 12),
            )
            addView(
                iconButton("icons/mic.png", "Voice") { onMicPressed() },
                corner(Gravity.TOP or Gravity.START, 68, 12),
            )
            addView(
                overlayButton("Spk") {
                    speakerMuted = !speakerMuted
                    NativeRuntime.voiceSetSpeakerMuted(speakerMuted)
                    (it as Button).text = if (speakerMuted) "Mute" else "Spk"
                },
                corner(Gravity.TOP or Gravity.START, 124, 12),
            )
            // Settings top-right.
            addView(
                iconButton("icons/settings.png", "Settings") {
                    togglePanel(settingsPanel)
                },
                corner(Gravity.TOP or Gravity.END, 12, 12),
            )
            // Joystick bottom-left (floating, left half).
            addView(
                JoystickView(this@GameActivity) { x, y ->
                    joyX = x
                    joyY = y
                },
                FrameLayout.LayoutParams(dp(150), dp(150), Gravity.BOTTOM or Gravity.START)
                    .apply { setMargins(dp(18), dp(18), dp(18), dp(18)) },
            )
            // Run on the left side, above the joystick.
            val runButton = controlButton("controls/run.webp", "Run")
            bindHoldButton(runButton, NativeRuntime.BTN_RUN)
            addView(
                runButton,
                FrameLayout.LayoutParams(dp(64), dp(64), Gravity.BOTTOM or Gravity.START)
                    .apply { setMargins(dp(28), dp(18), dp(18), dp(184)) },
            )
            // Sit bottom-right corner; Jump above Sit; Lie left of Sit;
            // contextual action left of Jump, above Lie. All 64dp.
            val sitButton = controlButton("controls/sit.webp", "Sit")
            bindHoldButton(sitButton, NativeRuntime.BTN_SIT)
            addView(sitButton, bottomEnd(12, 12))
            val jumpButton = controlButton("controls/jump.webp", "Jump")
            bindHoldButton(jumpButton, NativeRuntime.BTN_JUMP)
            addView(jumpButton, bottomEnd(12, 88))
            val lieButton = controlButton("controls/lie.webp", "Lie")
            bindHoldButton(lieButton, NativeRuntime.BTN_LIE)
            addView(lieButton, bottomEnd(88, 12))
            addView(contextButton, bottomEnd(88, 88))
            // Popups last (above HUD): chat top-left, settings top-right.
            addView(
                chatPanel,
                FrameLayout.LayoutParams(dp(300), FrameLayout.LayoutParams.WRAP_CONTENT,
                    Gravity.TOP or Gravity.START)
                    .apply { setMargins(dp(12), dp(68), dp(12), dp(12)) },
            )
            addView(
                errorPanel,
                FrameLayout.LayoutParams(dp(340), FrameLayout.LayoutParams.WRAP_CONTENT,
                    Gravity.CENTER)
                    .apply { setMargins(dp(12), dp(12), dp(12), dp(12)) },
            )
            addView(
                settingsPanel,
                FrameLayout.LayoutParams(dp(280), FrameLayout.LayoutParams.WRAP_CONTENT,
                    Gravity.TOP or Gravity.END)
                    .apply { setMargins(dp(12), dp(68), dp(12), dp(12)) },
            )
        }
        setContentView(root)
        surfaceView.requestFocus()

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                when {
                    chatPanel.visibility == View.VISIBLE ->
                        chatPanel.visibility = View.GONE
                    settingsPanel.visibility == View.VISIBLE ->
                        settingsPanel.visibility = View.GONE
                    else -> finish()
                }
            }
        })
    }

    override fun onResume() {
        super.onResume()
        hideSystemBars()
        NativeRuntime.onResume()
        NativeRuntime.audioStart() // status overlay reports failure honestly
        running = true
        lastFrameNanos = 0L
        Choreographer.getInstance().postFrameCallback(this)
    }

    override fun onPause() {
        running = false
        Choreographer.getInstance().removeFrameCallback(this)
        buttons = 0
        joyX = 0f
        joyY = 0f
        NativeRuntime.setControls(0f, 0f, 0f, 0f, 0)
        NativeRuntime.audioStop()
        NativeRuntime.onPause()
        super.onPause()
    }

    override fun onDestroy() {
        if (isFinishing) {
            NativeRuntime.voiceLeave()
            NativeRuntime.onDestroy()
        }
        super.onDestroy()
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (hasFocus) hideSystemBars()
    }

    override fun doFrame(frameTimeNanos: Long) {
        if (!running) return
        val dt = if (lastFrameNanos == 0L) {
            0f
        } else {
            (frameTimeNanos - lastFrameNanos) / 1_000_000_000f
        }
        lastFrameNanos = frameTimeNanos

        NativeRuntime.setControls(joyX, joyY, camDX, camDY, buttons)
        camDX = 0f
        camDY = 0f

        if (surfaceView.surfaceAlive) {
            val drawResult = try {
                NativeRuntime.renderFrame(dt)
            } catch (e: Throwable) {
                // A Java-side failure in the frame loop must show its
                // reason in-app, not close the app silently.
                running = false
                showError("Frame error: ${e.message ?: e.javaClass.simpleName}")
                return
            }
            when (drawResult) {
                // CPU fallback only when Vulkan itself is unavailable.
                // On DRAW_ERROR the swapchain still owns the surface;
                // lockCanvas() would fight the Vulkan consumer (and can
                // crash on some drivers) -- the status line shows the
                // error instead.
                NativeRuntime.DRAW_UNAVAILABLE -> {
                    val now = System.currentTimeMillis()
                    if (now - lastFallbackMs > 500) {
                        lastFallbackMs = now
                        surfaceView.drawFallback(title, NativeRuntime.rendererStatus())
                    }
                }
                NativeRuntime.DRAW_ERROR -> {
                    // Swapchain owns the surface, so no lockCanvas;
                    // show the native reason in the HUD instead.
                    showError(NativeRuntime.rendererStatus())
                }
                NativeRuntime.DRAW_OK -> {
                    if (errorPanel.visibility == View.VISIBLE) {
                        errorPanel.visibility = View.GONE
                    }
                }
                else -> Unit // not ready yet (surface settling)
            }
        }

        val nowMs = System.currentTimeMillis()
        if (nowMs - lastStatusMs > 400) {
            lastStatusMs = nowMs
            statusView.text = buildString {
                append(title)
                append(" • ")
                append(NativeRuntime.sessionStatus())
                append('\n')
                append(NativeRuntime.rendererStatus())
                append(" • ")
                append(NativeRuntime.voiceStatus())
            }
            refreshDeclaredHud()
            val label = NativeRuntime.contextLabel()
            contextButton.visibility = if (label.isEmpty()) View.GONE else View.VISIBLE
            if (label.isNotEmpty()) contextButton.text = label
        }
        Choreographer.getInstance().postFrameCallback(this)
    }

    private fun showError(reason: String) {
        if (errorText.text.toString() != reason) errorText.text = reason
        errorPanel.visibility = View.VISIBLE
    }

    // ---- declared HUD (game slots at anchors; engine owns layout) ----

    private fun refreshDeclaredHud() {
        val elements = try {
            JSONArray(NativeRuntime.hudJson())
        } catch (e: Exception) {
            JSONArray()
        }
        hudLayer.removeAllViews()
        // Stack same-anchor elements vertically.
        val perAnchor = mutableMapOf<String, Int>()
        for (i in 0 until elements.length()) {
            val el = elements.optJSONObject(i) ?: continue
            val kind = el.optString("kind")
            val label = el.optString("label")
            val anchor = el.optString("anchor", "top-center")
            val value = el.optDouble("value", 0.0)
            val max = el.optDouble("max", 0.0)
            val text = when (kind) {
                "bar" -> if (max > 0) {
                    "$label ${value.toInt()}/${max.toInt()}"
                } else {
                    "$label ${value.toInt()}"
                }
                "counter", "chip" -> "$label ${value.toInt()}"
                else -> label
            }
            val chip = TextView(this).apply {
                setTextColor(Color.rgb(0xF2, 0xF4, 0xFF))
                textSize = 13f
                background = pillBackground()
                setPadding(dp(10), dp(5), dp(10), dp(5))
                this.text = text
            }
            val index = perAnchor.getOrDefault(anchor, 0)
            perAnchor[anchor] = index + 1
            val gravity = when (anchor) {
                "top-left" -> Gravity.TOP or Gravity.START
                "top-right" -> Gravity.TOP or Gravity.END
                "bottom-left" -> Gravity.BOTTOM or Gravity.START
                "bottom-right" -> Gravity.BOTTOM or Gravity.END
                "bottom-center" -> Gravity.BOTTOM or Gravity.CENTER_HORIZONTAL
                "center" -> Gravity.CENTER
                else -> Gravity.TOP or Gravity.CENTER_HORIZONTAL
            }
            val top = if (gravity and Gravity.TOP != 0) dp(64 + index * 36) else dp(12)
            val bottom = if (gravity and Gravity.BOTTOM != 0) dp(170 + index * 36) else dp(12)
            hudLayer.addView(
                chip,
                FrameLayout.LayoutParams(
                    FrameLayout.LayoutParams.WRAP_CONTENT,
                    FrameLayout.LayoutParams.WRAP_CONTENT,
                    gravity,
                ).apply { setMargins(dp(12), top, dp(12), bottom) },
            )
        }
    }

    // ---- chat / settings popups ----

    private fun buildChatPanel(): LinearLayout = panel().apply {
        visibility = View.GONE
        addView(panelTitle("Room chat"))
        addView(panelText(
            "Room chat connects with the multiplayer session. " +
                "It is not wired in the native host yet, so messages " +
                "cannot be sent from here.",
        ))
        addView(overlayButton("Close") { visibility = View.GONE })
    }

    private fun buildSettingsPanel(): LinearLayout = panel().apply {
        visibility = View.GONE
        addView(panelTitle("Settings"))
        val qualityButton = overlayButton("") {}
        fun refreshQuality() {
            qualityButton.text = "Quality: ${settings.graphicsQuality.name.lowercase()}"
        }
        qualityButton.setOnClickListener {
            val next = when (settings.graphicsQuality) {
                GraphicsQuality.LOW -> GraphicsQuality.MEDIUM
                GraphicsQuality.MEDIUM -> GraphicsQuality.HIGH
                GraphicsQuality.HIGH -> GraphicsQuality.LOW
            }
            settings = settings.copy(graphicsQuality = next)
            saveAndApplySettings()
            refreshQuality()
        }
        refreshQuality()
        addView(qualityButton)

        val cameraButton = overlayButton("") {}
        fun refreshCamera() {
            cameraButton.text = "Camera: ${settings.cameraDistancePercent}%"
        }
        cameraButton.setOnClickListener {
            val next = when {
                settings.cameraDistancePercent < 100 -> 100
                settings.cameraDistancePercent < 150 -> 150
                settings.cameraDistancePercent < 200 -> 200
                else -> 50
            }
            settings = settings.copy(cameraDistancePercent = next)
            saveAndApplySettings()
            refreshCamera()
        }
        refreshCamera()
        addView(cameraButton)

        val followButton = overlayButton("") {}
        fun refreshFollow() {
            followButton.text =
                "Camera follow: ${if (settings.smoothCameraFollow) "on" else "off"}"
        }
        followButton.setOnClickListener {
            settings = settings.copy(smoothCameraFollow = !settings.smoothCameraFollow)
            saveAndApplySettings()
            refreshFollow()
        }
        refreshFollow()
        addView(followButton)

        val voiceButton = overlayButton("") {}
        fun refreshVoice() {
            voiceButton.text = "Voice: ${if (settings.voiceEnabled) "on" else "off"}"
        }
        voiceButton.setOnClickListener {
            settings = settings.copy(voiceEnabled = !settings.voiceEnabled)
            saveAndApplySettings()
            refreshVoice()
        }
        refreshVoice()
        addView(voiceButton)

        addView(overlayButton("Test sound") {
            if (!NativeRuntime.playTone(880f, 350, 0.3f)) {
                NativeRuntime.audioStart()
                NativeRuntime.playTone(880f, 350, 0.3f)
            }
        })
        addView(overlayButton("Leave game") { finish() })
        addView(overlayButton("Close") { visibility = View.GONE })
    }

    private fun togglePanel(panel: View) {
        val show = panel.visibility != View.VISIBLE
        chatPanel.visibility = View.GONE
        settingsPanel.visibility = View.GONE
        if (show) panel.visibility = View.VISIBLE
    }

    private fun panel(): LinearLayout = LinearLayout(this).apply {
        orientation = LinearLayout.VERTICAL
        background = pillBackground()
        setPadding(dp(14), dp(12), dp(14), dp(12))
    }

    private fun panelTitle(text: String): TextView = TextView(this).apply {
        this.text = text
        setTextColor(Color.rgb(0xF2, 0xF4, 0xFF))
        textSize = 16f
        setPadding(0, 0, 0, dp(8))
    }

    private fun panelText(text: String): TextView = TextView(this).apply {
        this.text = text
        setTextColor(Color.rgb(0xB9, 0xC2, 0xE0))
        textSize = 13f
        setPadding(0, 0, 0, dp(10))
    }

    // ---- voice ----

    private fun onMicPressed() {
        if (!settings.voiceEnabled) return
        val granted = checkSelfPermission(Manifest.permission.RECORD_AUDIO) ==
            PackageManager.PERMISSION_GRANTED
        if (!granted) {
            // Ask first; voice never starts without permission.
            requestPermissions(arrayOf(Manifest.permission.RECORD_AUDIO), REQ_MIC)
            return
        }
        joinOrToggleMute()
    }

    override fun onRequestPermissionsResult(
        requestCode: Int,
        permissions: Array<String>,
        grantResults: IntArray,
    ) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode == REQ_MIC &&
            grantResults.firstOrNull() == PackageManager.PERMISSION_GRANTED
        ) {
            joinOrToggleMute()
        }
    }

    private fun joinOrToggleMute() {
        // Fails closed until a WebRTC transport is bundled; the
        // status line shows the native voice state either way.
        val joined = NativeRuntime.voiceJoin(gameId, lobbyId, micPermission = true)
        if (joined) {
            NativeRuntime.voiceSetMuted(false)
        }
    }

    // ---- settings / character asset ----

    private fun applySettingsToNative() {
        val tier = when (settings.graphicsQuality) {
            GraphicsQuality.LOW -> NativeRuntime.QUALITY_LOW
            GraphicsQuality.MEDIUM -> NativeRuntime.QUALITY_MEDIUM
            GraphicsQuality.HIGH -> NativeRuntime.QUALITY_HIGH
        }
        NativeRuntime.setSettings(
            qualityTier = tier,
            cameraPercent = settings.cameraDistancePercent.toFloat(),
            sensitivity = 1f,
            follow = settings.smoothCameraFollow,
            voiceEnabled = settings.voiceEnabled,
        )
    }

    private fun saveAndApplySettings() {
        SharedPrefsSettingsStore(this).save(settings)
        applySettingsToNative()
    }

    private fun loadCharacterAsset() {
        // Protected Boy/Girl asset from APK assets (single source in
        // apps/android/www/assets, bundled via gradle sourceSets).
        val path = if (character == "girl") {
            "girl-rigged.gvchar"
        } else {
            "boy-rigged.gvchar"
        }
        try {
            val bytes = assets.open(path).use { it.readBytes() }
            NativeRuntime.loadCharacter(bytes)
        } catch (e: Exception) {
            // Status line reports the native character state; a
            // missing asset must not crash the host.
        }
        // Decoded atlas texture (RGBA8) for the skinned character.
        try {
            val atlasPath = if (character == "girl") {
                "girl-rigged.webp"
            } else {
                "boy-rigged.webp"
            }
            val bitmap = assets.open(atlasPath).use {
                android.graphics.BitmapFactory.decodeStream(it)
            }
            if (bitmap != null) {
                val pixels = IntArray(bitmap.width * bitmap.height)
                bitmap.getPixels(
                    pixels, 0, bitmap.width, 0, 0,
                    bitmap.width, bitmap.height,
                )
                val rgba = ByteArray(pixels.size * 4)
                for (i in pixels.indices) {
                    val px = pixels[i]
                    rgba[i * 4] = (px shr 16).toByte()
                    rgba[i * 4 + 1] = (px shr 8).toByte()
                    rgba[i * 4 + 2] = px.toByte()
                    rgba[i * 4 + 3] = (px shr 24).toByte()
                }
                NativeRuntime.loadCharacterTexture(
                    rgba, bitmap.width, bitmap.height,
                )
                bitmap.recycle()
            }
        } catch (e: Exception) {
            // Fallback atlas stays in use; native status says so.
        }
    }

    // ---- gamepad / keyboard input -> JNI ----

    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
        val fromGamepad = event.source and InputDevice.SOURCE_GAMEPAD ==
            InputDevice.SOURCE_GAMEPAD ||
            event.source and InputDevice.SOURCE_DPAD == InputDevice.SOURCE_DPAD ||
            event.source and InputDevice.SOURCE_JOYSTICK ==
            InputDevice.SOURCE_JOYSTICK
        if (fromGamepad || isDpadKey(event.keyCode)) {
            val consumed = NativeRuntime.onKey(
                event.keyCode,
                event.action,
                event.repeatCount,
            )
            if (consumed) return true
        }
        return super.dispatchKeyEvent(event)
    }

    override fun onGenericMotionEvent(event: MotionEvent): Boolean {
        if (event.source and InputDevice.SOURCE_JOYSTICK ==
            InputDevice.SOURCE_JOYSTICK &&
            event.action == MotionEvent.ACTION_MOVE
        ) {
            val lx = event.getAxisValue(MotionEvent.AXIS_X)
            val ly = event.getAxisValue(MotionEvent.AXIS_Y)
            NativeRuntime.onAxis(NativeRuntime.AXIS_LEFT_X, lx)
            NativeRuntime.onAxis(NativeRuntime.AXIS_LEFT_Y, ly)
            NativeRuntime.onAxis(NativeRuntime.AXIS_RIGHT_X, event.getAxisValue(MotionEvent.AXIS_Z))
            NativeRuntime.onAxis(NativeRuntime.AXIS_RIGHT_Y, event.getAxisValue(MotionEvent.AXIS_RZ))
            NativeRuntime.onAxis(NativeRuntime.AXIS_HAT_X, event.getAxisValue(MotionEvent.AXIS_HAT_X))
            NativeRuntime.onAxis(NativeRuntime.AXIS_HAT_Y, event.getAxisValue(MotionEvent.AXIS_HAT_Y))
            NativeRuntime.onAxis(
                NativeRuntime.AXIS_TRIGGER_L,
                event.getAxisValue(MotionEvent.AXIS_LTRIGGER),
            )
            NativeRuntime.onAxis(
                NativeRuntime.AXIS_TRIGGER_R,
                event.getAxisValue(MotionEvent.AXIS_RTRIGGER),
            )
            // Left stick drives the same engine joystick when the
            // touch joystick is idle.
            if (hypot(joyX, joyY) < 0.05f) {
                joyX = lx
                joyY = -ly
            }
            return true
        }
        return super.onGenericMotionEvent(event)
    }

    private fun isDpadKey(keyCode: Int): Boolean = keyCode in intArrayOf(
        KeyEvent.KEYCODE_DPAD_UP,
        KeyEvent.KEYCODE_DPAD_DOWN,
        KeyEvent.KEYCODE_DPAD_LEFT,
        KeyEvent.KEYCODE_DPAD_RIGHT,
        KeyEvent.KEYCODE_DPAD_CENTER,
        KeyEvent.KEYCODE_BUTTON_A,
        KeyEvent.KEYCODE_BUTTON_B,
        KeyEvent.KEYCODE_BUTTON_X,
        KeyEvent.KEYCODE_BUTTON_Y,
    )

    // ---- view helpers ----

    private fun matchParent(): FrameLayout.LayoutParams = FrameLayout.LayoutParams(
        FrameLayout.LayoutParams.MATCH_PARENT,
        FrameLayout.LayoutParams.MATCH_PARENT,
    )

    private fun corner(gravity: Int, xDp: Int, yDp: Int): FrameLayout.LayoutParams =
        FrameLayout.LayoutParams(dp(48), dp(48), gravity)
            .apply { setMargins(dp(xDp), dp(yDp), dp(xDp), dp(yDp)) }

    private fun bottomEnd(xDp: Int, yDp: Int): FrameLayout.LayoutParams =
        FrameLayout.LayoutParams(dp(64), dp(64), Gravity.BOTTOM or Gravity.END)
            .apply { setMargins(dp(12), dp(12), dp(xDp), dp(yDp)) }

    private fun overlayButton(label: String, onClick: (View) -> Unit): Button =
        Button(this).apply {
            text = label
            setTextColor(Color.rgb(0xF2, 0xF4, 0xFF))
            textSize = 15f
            background = pillBackground()
            stateListAnimator = null
            setOnClickListener { onClick(it) }
        }

    /** Engine control button with the platform icon asset, text fallback. */
    private fun controlButton(assetPath: String, label: String): Button {
        val button = overlayButton(label) {}
        try {
            val bitmap = assets.open(assetPath).use { BitmapFactory.decodeStream(it) }
            if (bitmap != null) {
                button.text = ""
                button.background = pillBackground()
                val drawable = android.graphics.drawable.BitmapDrawable(resources, bitmap)
                button.setCompoundDrawablesWithIntrinsicBounds(null, drawable, null, null)
            }
        } catch (e: Exception) {
            // Keep the text label.
        }
        button.contentDescription = label
        return button
    }

    private fun iconButton(
        assetPath: String,
        label: String,
        onClick: () -> Unit,
    ): View {
        return try {
            val bitmap = assets.open(assetPath).use { BitmapFactory.decodeStream(it) }
                ?: throw IllegalStateException("no bitmap")
            ImageButton(this).apply {
                setImageBitmap(bitmap)
                scaleType = android.widget.ImageView.ScaleType.CENTER_INSIDE
                background = pillBackground()
                contentDescription = label
                setPadding(dp(10), dp(10), dp(10), dp(10))
                setOnClickListener { onClick() }
            }
        } catch (e: Exception) {
            overlayButton(label) { onClick() }
        }
    }

    /** Hold-to-press engine button: sets/clears its bit in [buttons]. */
    private fun bindHoldButton(button: Button, bit: Int) {
        button.setOnTouchListener { view, event ->
            when (event.actionMasked) {
                MotionEvent.ACTION_DOWN -> {
                    buttons = buttons or bit
                    view.isPressed = true
                    true
                }
                MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
                    buttons = buttons and bit.inv()
                    view.isPressed = false
                    true
                }
                else -> false
            }
        }
    }

    private fun pillBackground(): GradientDrawable = GradientDrawable().apply {
        shape = GradientDrawable.RECTANGLE
        cornerRadius = dp(14).toFloat()
        setColor(Color.argb(0xB8, 0x16, 0x1D, 0x33))
        setStroke(dp(1), Color.rgb(0x7C, 0x5C, 0xFF))
    }

    private fun dp(value: Int): Int =
        (value * resources.displayMetrics.density).toInt()

    private fun hideSystemBars() {
        // DecorView/insets controller may not exist before setContentView
        // on some OEM builds (M12 crash); defer until attached.
        val decor = window.decorView
        if (decor.windowInsetsController == null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            decor.post { hideSystemBars() }
            return
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            decor.windowInsetsController?.let { controller ->
                controller.hide(WindowInsets.Type.statusBars() or WindowInsets.Type.navigationBars())
                controller.systemBarsBehavior =
                    WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
            }
        } else {
            @Suppress("DEPRECATION")
            window.decorView.systemUiVisibility =
                View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY or
                    View.SYSTEM_UI_FLAG_FULLSCREEN or
                    View.SYSTEM_UI_FLAG_HIDE_NAVIGATION or
                    View.SYSTEM_UI_FLAG_LAYOUT_STABLE
        }
    }

    /** Floating joystick: reports -1..1 (Y up = forward), recenters. */
    private inner class JoystickView(
        context: Context,
        private val onMove: (Float, Float) -> Unit,
    ) : View(context) {
        private val paint = Paint(Paint.ANTI_ALIAS_FLAG)
        private var knobX = 0f
        private var knobY = 0f
        private var active = false

        override fun onDraw(canvas: Canvas) {
            val cx = width / 2f
            val cy = height / 2f
            val radius = minOf(width, height) / 2f - dp(6)
            paint.style = Paint.Style.STROKE
            paint.strokeWidth = dp(2).toFloat()
            paint.color = Color.argb(0xAA, 0x7C, 0x5C, 0xFF)
            canvas.drawCircle(cx, cy, radius, paint)
            paint.style = Paint.Style.FILL
            paint.color = Color.argb(0x66, 0x16, 0x1D, 0x33)
            canvas.drawCircle(cx, cy, radius, paint)
            paint.color = Color.argb(0xCC, 0x7C, 0x5C, 0xFF)
            canvas.drawCircle(
                cx + knobX * radius * 0.62f,
                cy - knobY * radius * 0.62f,
                radius * 0.34f,
                paint,
            )
        }

        override fun onTouchEvent(event: MotionEvent): Boolean {
            val cx = width / 2f
            val cy = height / 2f
            val radius = (minOf(width, height) / 2f - dp(6)).coerceAtLeast(1f)
            when (event.actionMasked) {
                MotionEvent.ACTION_DOWN, MotionEvent.ACTION_MOVE -> {
                    active = true
                    var dx = (event.x - cx) / radius
                    var dy = (cy - event.y) / radius
                    val mag = hypot(dx, dy)
                    if (mag > 1f) {
                        dx /= mag
                        dy /= mag
                    }
                    knobX = dx
                    knobY = dy
                    onMove(dx, dy)
                }
                MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
                    active = false
                    knobX = 0f
                    knobY = 0f
                    onMove(0f, 0f)
                }
                else -> return super.onTouchEvent(event)
            }
            invalidate()
            return true
        }
    }

    companion object {
        private const val EXTRA_PACKAGE_PATH = "packagePath"
        private const val EXTRA_ENTRY_SCENE = "entryScene"
        private const val EXTRA_CHARACTER = "character"
        private const val EXTRA_TITLE = "title"
        private const val EXTRA_GAME_ID = "gameId"
        private const val EXTRA_LOBBY_ID = "lobbyId"
        private const val REQ_MIC = 7101

        fun intent(
            context: Context,
            packagePath: String,
            entryScene: String,
            character: String,
            title: String,
            gameId: String = "",
            lobbyId: String = "",
        ): Intent = Intent(context, GameActivity::class.java).apply {
            putExtra(EXTRA_PACKAGE_PATH, packagePath)
            putExtra(EXTRA_ENTRY_SCENE, entryScene)
            putExtra(EXTRA_CHARACTER, character)
            putExtra(EXTRA_TITLE, title)
            putExtra(EXTRA_GAME_ID, gameId)
            putExtra(EXTRA_LOBBY_ID, lobbyId)
        }
    }
}
