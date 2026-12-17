package com.gameverse.app.data.remote

import com.gameverse.app.core.AppConfig
import com.gameverse.app.data.model.ApiResult
import com.gameverse.app.data.model.AuthSession
import com.gameverse.app.data.model.FriendEntry
import com.gameverse.app.data.model.FriendsState
import com.gameverse.app.data.model.Game
import com.gameverse.app.data.model.InstalledGame
import com.gameverse.app.data.model.PackageManifest
import com.gameverse.app.data.model.optStringOrNull
import com.gameverse.app.data.model.User
import com.gameverse.app.data.model.UserSearchResult
import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedReader
import java.io.InputStreamReader
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder

/**
 * Client for the existing GameVerse backend. Every route below was read from
 * backend/api-worker/src/index.ts (+ economy routes mounted by that Worker
 * from backend/economy-service/src/index.ts); nothing here invents an
 * endpoint. Auth is `Authorization: Bearer <token>`.
 *
 * All functions are blocking — call from Dispatchers.IO. Deliberately uses
 * HttpURLConnection + org.json (both in the Android SDK) so this increment
 * adds no networking dependency; swap behind this interface later if needed.
 */
interface GameVerseApi {
    fun health(): ApiResult<Boolean>

    // Auth / account
    /**
     * [mfaCode] is sent only when non-blank. The current backend has no MFA
     * enrolment/verification yet and ignores the field; this keeps the
     * client ready without claiming MFA is enforced.
     */
    fun login(email: String, password: String, mfaCode: String? = null): ApiResult<AuthSession>
    fun register(email: String, username: String, password: String): ApiResult<AuthSession>
    fun logout(token: String): ApiResult<Unit>
    fun me(token: String): ApiResult<User>
    fun setCharacter(token: String, characterType: String): ApiResult<Unit> // boy|girl
    fun updateProfile(
        token: String,
        displayName: String?,
        bio: String?,
        characterType: String?,
    ): ApiResult<User>
    fun enableDeveloper(token: String): ApiResult<Unit>

    // Discovery / details
    fun games(): ApiResult<List<Game>> // GET /api/games (published only)
    fun game(gameId: String): ApiResult<Game> // GET /api/games/:id
    fun rateGame(token: String, gameId: String, stars: Int): ApiResult<Unit>

    // Packages / downloads / installs
    fun packageManifest(gameId: String): ApiResult<PackageManifest>
    fun createDownloadSession(token: String, gameId: String): ApiResult<PackageManifest>
    fun checkUpdate(gameId: String, installedVersion: String?): ApiResult<Boolean>
    fun recordInstall(token: String, gameId: String, version: String, packageSize: Long): ApiResult<Unit>
    fun installedGames(token: String): ApiResult<List<InstalledGame>>
    fun deleteInstalledRecord(token: String, gameId: String): ApiResult<Unit>

    // Friends
    fun friends(token: String): ApiResult<FriendsState>
    fun searchUsers(token: String, query: String): ApiResult<List<UserSearchResult>>
    fun sendFriendRequest(token: String, userId: String): ApiResult<Unit>
    fun respondFriendRequest(token: String, userId: String, accept: Boolean): ApiResult<Unit>
    fun removeFriend(token: String, userId: String): ApiResult<Unit>

    // Economy (read-only here; purchases/payouts stay disabled platform-wide
    // until explicitly approved with a verified provider)
    fun gvWalletBalance(token: String): ApiResult<Long>

    // Proximity voice signaling (lobby-only; media is peer-to-peer).
    // Routes read from backend/api-worker/src/index.ts /api/voice/*.
    // Presence heartbeat + nearby list; signal relay (offer/answer/ice).
    fun voicePresence(
        token: String,
        gameId: String,
        roomId: String,
        x: Double,
        y: Double,
        z: Double,
        muted: Boolean,
    ): ApiResult<Unit>

    /** Nearby lobby peers with server-computed distance/volume. */
    fun voiceNearby(
        token: String,
        gameId: String,
        roomId: String,
    ): ApiResult<List<VoiceNearbyPeer>>

    fun voiceSignal(
        token: String,
        gameId: String,
        roomId: String,
        toUser: String,
        type: String,
        payload: JSONObject,
    ): ApiResult<Unit>

    /** Delivered-once signals addressed to the signed-in user. */
    fun voicePollSignals(
        token: String,
        gameId: String,
        roomId: String,
    ): ApiResult<List<VoiceSignal>>

    fun voiceLeave(token: String, gameId: String, roomId: String): ApiResult<Unit>
}

/** One nearby lobby peer from GET /api/voice/presence. */
data class VoiceNearbyPeer(
    val userId: String,
    val username: String,
    val distance: Double,
    val volume: Double,
    val muted: Boolean,
    val inRange: Boolean,
)

/** One relayed WebRTC signal from GET /api/voice/signal. */
data class VoiceSignal(
    val id: String,
    val fromUser: String,
    val type: String,
    val payload: JSONObject,
)

class HttpGameVerseApi(
    private val baseUrl: String = AppConfig.API_BASE_URL,
) : GameVerseApi {

    override fun health(): ApiResult<Boolean> =
        request("GET", "/api/health").map { it.optBoolean("ok") }

    override fun login(
        email: String,
        password: String,
        mfaCode: String?,
    ): ApiResult<AuthSession> {
        val body = JSONObject().put("email", email).put("password", password)
        mfaCode?.trim()?.takeIf { it.isNotEmpty() }?.let { body.put("mfaCode", it) }
        return request("POST", "/api/auth/login", body = body).map {
            AuthSession(
                it.optString("token"),
                it.optJSONObject("user")?.let(User::fromJson),
                mfaRequired = it.optBoolean("mfaRequired"),
            )
        }
    }

    override fun register(email: String, username: String, password: String): ApiResult<AuthSession> =
        request(
            "POST", "/api/auth/register",
            body = JSONObject()
                .put("email", email)
                .put("username", username)
                .put("password", password),
        ).map { AuthSession(it.optString("token"), it.optJSONObject("user")?.let(User::fromJson)) }

    override fun logout(token: String): ApiResult<Unit> =
        request("POST", "/api/auth/logout", token).map { Unit }

    override fun me(token: String): ApiResult<User> =
        request("GET", "/api/me", token).map { User.fromJson(it.getJSONObject("user")) }

    override fun setCharacter(token: String, characterType: String): ApiResult<Unit> =
        request(
            "POST", "/api/me/character", token,
            JSONObject().put("characterType", characterType),
        ).map { Unit }

    override fun updateProfile(
        token: String,
        displayName: String?,
        bio: String?,
        characterType: String?,
    ): ApiResult<User> {
        val body = JSONObject()
        displayName?.let { body.put("displayName", it) }
        bio?.let { body.put("bio", it) }
        characterType?.let { body.put("characterType", it) }
        return request("PATCH", "/api/me/profile", token, body)
            .map { User.fromJson(it.getJSONObject("user")) }
    }

    override fun enableDeveloper(token: String): ApiResult<Unit> =
        request("POST", "/api/me/developer", token).map { Unit }

    override fun games(): ApiResult<List<Game>> =
        request("GET", "/api/games").map { json ->
            json.optJSONArray("games").toList { Game.fromJson(it) }
        }

    override fun game(gameId: String): ApiResult<Game> =
        request("GET", "/api/games/${enc(gameId)}")
            .map { Game.fromJson(it.getJSONObject("game")) }

    override fun rateGame(token: String, gameId: String, stars: Int): ApiResult<Unit> =
        request(
            "POST", "/api/games/${enc(gameId)}/rating", token,
            JSONObject().put("stars", stars.coerceIn(1, 5)),
        ).map { Unit }

    override fun packageManifest(gameId: String): ApiResult<PackageManifest> =
        request("GET", "/api/games/${enc(gameId)}/package/manifest")
            .map { PackageManifest.fromJson(it.getJSONObject("manifest")) }

    override fun createDownloadSession(token: String, gameId: String): ApiResult<PackageManifest> =
        request("POST", "/api/games/${enc(gameId)}/download-session", token)
            .map { PackageManifest.fromJson(it.getJSONObject("manifest")) }

    override fun checkUpdate(gameId: String, installedVersion: String?): ApiResult<Boolean> {
        val query = if (installedVersion.isNullOrEmpty()) {
            ""
        } else {
            "?installedVersion=${enc(installedVersion)}"
        }
        return request("GET", "/api/games/${enc(gameId)}/updates$query")
            .map { it.optBoolean("updateAvailable") }
    }

    override fun recordInstall(
        token: String,
        gameId: String,
        version: String,
        packageSize: Long,
    ): ApiResult<Unit> = request(
        "POST", "/api/games/${enc(gameId)}/install-record", token,
        JSONObject().put("version", version).put("packageSize", packageSize),
    ).map { Unit }

    override fun installedGames(token: String): ApiResult<List<InstalledGame>> =
        request("GET", "/api/player/installed-games", token).map { json ->
            json.optJSONArray("installedGames").toList { InstalledGame.fromJson(it) }
        }

    override fun deleteInstalledRecord(token: String, gameId: String): ApiResult<Unit> =
        request("DELETE", "/api/player/installed-games/${enc(gameId)}", token).map { Unit }

    override fun friends(token: String): ApiResult<FriendsState> =
        request("GET", "/api/friends", token).map { json ->
            FriendsState(
                friends = json.optJSONArray("friends").toList { FriendEntry.fromJson(it) },
                incoming = json.optJSONArray("incoming").toList { FriendEntry.fromJson(it) },
                outgoing = json.optJSONArray("outgoing").toList { FriendEntry.fromJson(it) },
            )
        }

    override fun searchUsers(token: String, query: String): ApiResult<List<UserSearchResult>> =
        request("GET", "/api/users/search?q=${enc(query)}", token).map { json ->
            json.optJSONArray("users").toList { UserSearchResult.fromJson(it) }
        }

    override fun sendFriendRequest(token: String, userId: String): ApiResult<Unit> =
        request(
            "POST", "/api/friends/request", token,
            JSONObject().put("userId", userId),
        ).map { Unit }

    override fun respondFriendRequest(token: String, userId: String, accept: Boolean): ApiResult<Unit> =
        request(
            "POST", "/api/friends/respond", token,
            JSONObject()
                .put("userId", userId)
                .put("action", if (accept) "accept" else "decline"),
        ).map { Unit }

    override fun removeFriend(token: String, userId: String): ApiResult<Unit> =
        request(
            "POST", "/api/friends/remove", token,
            JSONObject().put("userId", userId),
        ).map { Unit }

    override fun gvWalletBalance(token: String): ApiResult<Long> =
        request("GET", "/api/economy/gv-wallet", token).map { json ->
            json.optJSONObject("wallet")?.optLong("balance") ?: 0L
        }

    override fun voicePresence(
        token: String,
        gameId: String,
        roomId: String,
        x: Double,
        y: Double,
        z: Double,
        muted: Boolean,
    ): ApiResult<Unit> {
        val body = JSONObject()
            .put("gameId", gameId)
            .put("roomId", roomId)
            .put("x", x).put("y", y).put("z", z)
            .put("muted", muted)
        return request("POST", "/api/voice/presence", token, body).map { }
    }

    override fun voiceNearby(
        token: String,
        gameId: String,
        roomId: String,
    ): ApiResult<List<VoiceNearbyPeer>> =
        request(
            "GET",
            "/api/voice/presence?gameId=${enc(gameId)}&roomId=${enc(roomId)}",
            token,
        ).map { json ->
            json.optJSONArray("nearby").toList { peer ->
                VoiceNearbyPeer(
                    userId = peer.optString("userId"),
                    username = peer.optString("username"),
                    distance = peer.optDouble("distance", 0.0),
                    volume = peer.optDouble("volume", 0.0),
                    muted = peer.optBoolean("muted", true),
                    inRange = peer.optBoolean("inRange", false),
                )
            }
        }

    override fun voiceSignal(
        token: String,
        gameId: String,
        roomId: String,
        toUser: String,
        type: String,
        payload: JSONObject,
    ): ApiResult<Unit> {
        if (type != "offer" && type != "answer" && type != "ice") {
            return ApiResult.Err("voice signal type must be offer, answer or ice")
        }
        val body = JSONObject()
            .put("gameId", gameId)
            .put("roomId", roomId)
            .put("toUser", toUser)
            .put("type", type)
            .put("payload", payload)
        return request("POST", "/api/voice/signal", token, body).map { }
    }

    override fun voicePollSignals(
        token: String,
        gameId: String,
        roomId: String,
    ): ApiResult<List<VoiceSignal>> =
        request(
            "GET",
            "/api/voice/signal?gameId=${enc(gameId)}&roomId=${enc(roomId)}",
            token,
        ).map { json ->
            json.optJSONArray("signals").toList { signal ->
                VoiceSignal(
                    id = signal.optString("id"),
                    fromUser = signal.optString("fromUser"),
                    type = signal.optString("type"),
                    payload = signal.optJSONObject("payload") ?: JSONObject(),
                )
            }
        }

    override fun voiceLeave(
        token: String,
        gameId: String,
        roomId: String,
    ): ApiResult<Unit> =
        request(
            "DELETE",
            "/api/voice/presence?gameId=${enc(gameId)}&roomId=${enc(roomId)}",
            token,
        ).map { }

    // ---- transport -------------------------------------------------------

    private fun request(
        method: String,
        path: String,
        token: String? = null,
        body: JSONObject? = null,
    ): ApiResult<JSONObject> {
        var connection: HttpURLConnection? = null
        return try {
            connection = (URL(baseUrl + path).openConnection() as HttpURLConnection).apply {
                requestMethod = method
                connectTimeout = 15_000
                readTimeout = 30_000
                // JSON API endpoints never legitimately redirect; following
                // one could leak the Bearer token to another host.
                instanceFollowRedirects = false
                setRequestProperty("Accept", "application/json")
                setRequestProperty("User-Agent", "GameVerse-Android/${AppConfig.APP_VERSION}")
                setRequestProperty("X-GameVerse-Client", "android-kotlin")
                setRequestProperty("Cache-Control", "no-store")
                if (token != null) setRequestProperty("Authorization", "Bearer $token")
                if (body != null) {
                    doOutput = true
                    setRequestProperty("Content-Type", "application/json")
                    outputStream.use { it.write(body.toString().toByteArray(Charsets.UTF_8)) }
                }
            }
            val status = connection.responseCode
            val stream = if (status in 200..299) connection.inputStream else connection.errorStream
            val text = stream?.let {
                BufferedReader(InputStreamReader(it, Charsets.UTF_8)).use { reader ->
                    readLimited(reader, MAX_RESPONSE_CHARS)
                }
            } ?: ""
            // A proxy/CDN error page is not JSON; report the HTTP status
            // instead of a JSON parse error.
            val json = try {
                if (text.isBlank()) JSONObject() else JSONObject(text)
            } catch (e: Exception) {
                return ApiResult.Err("Request failed (HTTP $status)", status)
            }
            if (status in 200..299 && json.optBoolean("ok", true)) {
                ApiResult.Ok(json)
            } else {
                ApiResult.Err(
                    json.optStringOrNull("error") ?: "Request failed (HTTP $status)",
                    status,
                    json.optStringOrNull("code"),
                )
            }
        } catch (e: Exception) {
            ApiResult.Err(e.message ?: "Network error")
        } finally {
            connection?.disconnect()
        }
    }

    /** Percent-encode a path/query component (URLEncoder is form encoding:
     *  it emits '+' for space, which is wrong inside a path segment). */
    private fun enc(value: String): String =
        URLEncoder.encode(value, "UTF-8").replace("+", "%20")

    /** Bounded read so a hostile/broken endpoint cannot OOM the shell. */
    private fun readLimited(reader: BufferedReader, maxChars: Int): String {
        val out = StringBuilder()
        val buffer = CharArray(8192)
        while (true) {
            val read = reader.read(buffer)
            if (read < 0) break
            if (out.length + read > maxChars) {
                throw IllegalStateException("Server response too large")
            }
            out.append(buffer, 0, read)
        }
        return out.toString()
    }

    private companion object {
        const val MAX_RESPONSE_CHARS = 4 * 1024 * 1024
    }

    private fun <T> ApiResult<JSONObject>.map(transform: (JSONObject) -> T): ApiResult<T> =
        when (this) {
            is ApiResult.Ok -> try {
                ApiResult.Ok(transform(value))
            } catch (e: Exception) {
                ApiResult.Err("Unexpected server response: ${e.message}")
            }
            is ApiResult.Err -> this
        }

    private fun <T> JSONArray?.toList(transform: (JSONObject) -> T): List<T> {
        if (this == null) return emptyList()
        return List(length()) { index -> transform(getJSONObject(index)) }
    }
}
