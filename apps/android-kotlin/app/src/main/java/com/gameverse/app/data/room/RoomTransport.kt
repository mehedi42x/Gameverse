package com.gameverse.app.data.room

/**
 * Room replication/chat transport boundary for the native host.
 *
 * Policy/state (protocol-v1 binary codec, snapshot interpolation,
 * member table, chat validation/rate limit, ping RTT) lives in
 * native gv::room::RoomClient (native/engine/include/gv/
 * room_client.hpp) and is unit-tested headlessly
 * (native/tests/room_client_test.cpp). The server is the existing
 * RoomServer Durable Object: WS /api/games/<id>/room/ws?lobbyId=<id>,
 * binary movement/snapshots, JSON welcome/join/leave/chat/correction.
 * Auth + lobby membership are verified server-side; the session token
 * rides the `token` query parameter on this route only and must never
 * be logged.
 *
 * Honest state: no WebSocket client library is bundled in the
 * Kotlin/NDK host yet (no OkHttp dependency), so
 * [UnavailableRoomTransport] is the only implementation and room join
 * fails closed. Bundling a WS client implements this interface
 * (forwarding binary frames and decoded JSON events to the native
 * RoomClient via JNI) without touching replication/chat policy.
 * The shipping Capacitor app has its own room client and is
 * unaffected.
 */
interface RoomTransport {
    /** True only when a real WebSocket stack is bundled and usable. */
    val available: Boolean

    /** Open the room socket for exactly this game+lobby. False = not connected. */
    fun connect(gameId: String, lobbyId: String): Boolean

    fun disconnect()
    fun sendBinary(frame: ByteArray): Boolean
    fun sendText(text: String): Boolean
}

/** Events the platform forwards to native gv::room::RoomClient. */
sealed interface RoomEvent {
    data class Welcome(val slot: Int, val capacity: Int) : RoomEvent
    data class MemberJoined(val userId: String, val slot: Int) : RoomEvent
    data class MemberLeft(val userId: String, val slot: Int) : RoomEvent
    data class Chat(val userId: String, val username: String, val text: String) : RoomEvent
    data class Snapshot(val frame: ByteArray) : RoomEvent
    data object Closed : RoomEvent
}

/** Fail-closed transport until a WebSocket stack is bundled. */
object UnavailableRoomTransport : RoomTransport {
    override val available: Boolean = false
    override fun connect(gameId: String, lobbyId: String): Boolean = false
    override fun disconnect() {}
    override fun sendBinary(frame: ByteArray): Boolean = false
    override fun sendText(text: String): Boolean = false
}
