package com.gameverse.app.data.voice

import com.gameverse.app.data.model.ApiResult
import com.gameverse.app.data.remote.GameVerseApi
import com.gameverse.app.data.remote.VoiceNearbyPeer
import com.gameverse.app.data.remote.VoiceSignal
import org.json.JSONObject

/**
 * Proximity-voice media transport boundary for the native host.
 *
 * Policy/state (lobby-only, 18 m subscribe / 22 m unsubscribe
 * hysteresis, proximity volume, mic starts muted, permission first)
 * lives in native gv::session::VoiceSession and is unit-tested
 * headlessly. Signaling/presence go through the existing backend
 * /api/voice/* routes (see [VoiceSignaling]). Media itself is
 * WebRTC peer-to-peer mesh today (STUN only; TURN/SFU is a separate
 * platform increment).
 *
 * Honest state: no WebRTC stack is bundled in the Kotlin/NDK host
 * yet, so [UnavailableVoiceTransport] is the only implementation
 * and voice join fails closed. Bundling org.webrtc (or an SFU
 * client) implements this interface without touching policy, HUD,
 * or signaling.
 */
interface VoiceTransport {
    /** True only when a real media stack is bundled and usable. */
    val available: Boolean

    /** Start media for exactly this game+lobby. False = not joined. */
    fun join(gameId: String, lobbyId: String): Boolean

    fun leave()
    fun setMicMuted(muted: Boolean)
    fun setPeerVolume(userId: String, volume: Float)
    fun dropPeer(userId: String)
}

/** Fail-closed transport until a WebRTC stack is bundled. */
object UnavailableVoiceTransport : VoiceTransport {
    override val available: Boolean = false
    override fun join(gameId: String, lobbyId: String): Boolean = false
    override fun leave() {}
    override fun setMicMuted(muted: Boolean) {}
    override fun setPeerVolume(userId: String, volume: Float) {}
    override fun dropPeer(userId: String) {}
}

/**
 * Signaling + presence over the existing single backend. All calls
 * are blocking; call from Dispatchers.IO. The backend enforces
 * lobby-only signaling (both peers need fresh presence in the same
 * game+room), so a client cannot voice-chat across lobbies even if
 * it tries.
 */
class VoiceSignaling(
    private val api: GameVerseApi,
    private val token: String,
) {
    fun heartbeat(
        gameId: String,
        lobbyId: String,
        x: Double,
        y: Double,
        z: Double,
        muted: Boolean,
    ): ApiResult<Unit> = api.voicePresence(token, gameId, lobbyId, x, y, z, muted)

    fun nearby(gameId: String, lobbyId: String): ApiResult<List<VoiceNearbyPeer>> =
        api.voiceNearby(token, gameId, lobbyId)

    fun signal(
        gameId: String,
        lobbyId: String,
        toUser: String,
        type: String,
        payload: JSONObject,
    ): ApiResult<Unit> = api.voiceSignal(token, gameId, lobbyId, toUser, type, payload)

    fun pollSignals(gameId: String, lobbyId: String): ApiResult<List<VoiceSignal>> =
        api.voicePollSignals(token, gameId, lobbyId)

    fun leave(gameId: String, lobbyId: String): ApiResult<Unit> =
        api.voiceLeave(token, gameId, lobbyId)
}
