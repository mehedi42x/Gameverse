package com.gameverse.app.data.model

import org.json.JSONObject

/**
 * Nullable string field, or null when absent / JSON null / empty.
 *
 * Never use `optString(name).ifEmpty { null }` for nullable backend
 * fields: Android's org.json coerces a JSON null value to the literal
 * string "null", so e.g. a manifest with `"signature": null` parsed as
 * signature="null" and failed the 64-hex format gate with "Package
 * signature malformed" even though the Ed25519 signature was valid.
 */
fun JSONObject.optStringOrNull(name: String): String? =
    if (!has(name) || isNull(name)) null else optString(name).ifEmpty { null }

/** Result wrapper: backend errors are `{ ok:false, error:"..." }`. */
sealed interface ApiResult<out T> {
    data class Ok<T>(val value: T) : ApiResult<T>
    data class Err(
        val message: String,
        val httpStatus: Int = 0,
        /** Machine-readable server code when present (e.g. "mfa_required"). */
        val code: String? = null,
    ) : ApiResult<Nothing>
}

/** `publicUser()` in backend/api-worker/src/index.ts (camelCase). */
data class User(
    val id: String,
    val username: String,
    val email: String,
    val avatarUrl: String?,
    val characterType: String, // "boy" | "girl" — the two protected defaults
    val developerEnabled: Boolean,
    val isAdmin: Boolean,
    val displayName: String?,
    val bio: String?,
) {
    companion object {
        fun fromJson(o: JSONObject): User = User(
            id = o.optString("id"),
            username = o.optString("username"),
            email = o.optString("email"),
            avatarUrl = o.optStringOrNull("avatarUrl"),
            characterType = o.optString("characterType").takeIf { it == "boy" || it == "girl" } ?: "boy",
            developerEnabled = o.optBoolean("developerEnabled"),
            isAdmin = o.optBoolean("isAdmin"),
            displayName = o.optStringOrNull("displayName"),
            bio = o.optStringOrNull("bio"),
        )
    }
}

/** Row from GET /api/games and GET /api/games/:id (snake_case columns). */
data class Game(
    val id: String,
    val developerId: String,
    val developerUsername: String,
    val title: String,
    val description: String,
    val category: String,
    val thumbnailUrl: String?,
    val status: String,
    val maxPlayers: Int,
    val playCount: Long,
    val currentVersion: String?,
    val offlineSupported: Boolean,
    val ratingAvg: Double?,
    val ratingCount: Int,
) {
    companion object {
        fun fromJson(o: JSONObject): Game = Game(
            id = o.optString("id"),
            developerId = o.optString("developer_id"),
            developerUsername = o.optString("developer_username"),
            title = o.optString("title"),
            description = o.optString("description"),
            category = o.optString("category", "adventure"),
            thumbnailUrl = o.optStringOrNull("thumbnail_url"),
            status = o.optString("status"),
            maxPlayers = o.optInt("max_players", 1),
            playCount = o.optLong("play_count"),
            currentVersion = o.optStringOrNull("current_version"),
            offlineSupported = o.optInt("offline_supported", 0) != 0,
            // optDouble() returns NaN for a missing key; never surface NaN.
            ratingAvg = if (!o.has("rating_avg") || o.isNull("rating_avg")) null
                else o.optDouble("rating_avg").takeIf { it.isFinite() },
            ratingCount = o.optInt("rating_count"),
        )
    }
}

/** `buildPackageManifest()` in backend/api-worker/src/index.ts. */
data class PackageManifest(
    val gameId: String,
    val name: String,
    val packageVersion: String,
    val engineVersion: String,
    val minimumRuntimeVersion: String,
    val entryScene: String,
    val packageSize: Long,
    val contentHash: String?,
    /**
     * HMAC-SHA256 of [contentHash] under a server-only secret
     * (signPackageHash in the backend), present on the manifest endpoint
     * when signing is configured, null otherwise. The client cannot verify
     * an HMAC without the secret and must not pretend to: it validates the
     * format, persists it with the package, and relies on the SHA-256
     * content-hash check for integrity.
     */
    val signature: String? = null,
    /** Ed25519 signature (128 hex) over lowercase [contentHash] hex. */
    val signatureEd25519: String? = null,
    /** Server-advertised raw Ed25519 public key (64 hex); trusted only if pinned. */
    val signaturePublicKeyHex: String? = null,
    val offlineSupported: Boolean,
    val downloadUrl: String, // relative path, e.g. /api/games/<id>/package/download
    /**
     * Package container format: 1 = legacy scene JSON (what the backend
     * serves today), 2 = native .gvpkg. Absent on today's backend, so it
     * defaults to 1 — additive negotiation, no backend change required
     * until v2 publishing lands (docs/NATIVE_PACKAGE_MIGRATION.md).
     */
    val formatVersion: Int = 1,
) {
    companion object {
        fun fromJson(o: JSONObject): PackageManifest = PackageManifest(
            gameId = o.optString("gameId"),
            name = o.optString("name"),
            packageVersion = o.optString("packageVersion"),
            engineVersion = o.optString("engineVersion"),
            minimumRuntimeVersion = o.optString("minimumRuntimeVersion"),
            entryScene = o.optString("entryScene", "scenes/main.scene"),
            packageSize = o.optLong("packageSize"),
            contentHash = o.optStringOrNull("contentHash"),
            signature = o.optStringOrNull("signature"),
            signatureEd25519 = o.optStringOrNull("signatureEd25519"),
            signaturePublicKeyHex = o.optStringOrNull("signaturePublicKeyHex"),
            offlineSupported = o.optBoolean("offlineSupported"),
            downloadUrl = o.optString("downloadUrl"),
            formatVersion = o.optInt("formatVersion", 1),
        )
    }
}

/** Entry from GET /api/friends (friends / incoming / outgoing). */
data class FriendEntry(
    val id: String,
    val username: String,
    val character: String,
    val online: Boolean,
    val inGameTitle: String?,
) {
    companion object {
        fun fromJson(o: JSONObject): FriendEntry = FriendEntry(
            id = o.optString("id"),
            username = o.optString("username"),
            character = o.optString("character").takeIf { it == "boy" || it == "girl" } ?: "boy",
            online = o.optBoolean("online"),
            inGameTitle = o.optJSONObject("inGame")?.optStringOrNull("title"),
        )
    }
}

data class FriendsState(
    val friends: List<FriendEntry>,
    val incoming: List<FriendEntry>,
    val outgoing: List<FriendEntry>,
)

/** Entry from GET /api/users/search?q= . */
data class UserSearchResult(
    val id: String,
    val username: String,
    val character: String,
    val relation: String, // none | friends | blocked | outgoing | incoming
) {
    companion object {
        fun fromJson(o: JSONObject): UserSearchResult = UserSearchResult(
            id = o.optString("id"),
            username = o.optString("username"),
            character = o.optString("character").takeIf { it == "boy" || it == "girl" } ?: "boy",
            relation = o.optString("relation", "none"),
        )
    }
}

/** Entry from GET /api/player/installed-games (camelCase). */
data class InstalledGame(
    val gameId: String,
    val title: String,
    val gameStatus: String,
    val version: String,
    val currentVersion: String?,
    val updateAvailable: Boolean,
    val packageSize: Long?,
) {
    companion object {
        fun fromJson(o: JSONObject): InstalledGame = InstalledGame(
            gameId = o.optString("gameId"),
            title = o.optString("title"),
            gameStatus = o.optString("gameStatus"),
            version = o.optString("version"),
            currentVersion = o.optStringOrNull("currentVersion"),
            updateAvailable = o.optBoolean("updateAvailable"),
            packageSize = if (o.isNull("packageSize")) null else o.optLong("packageSize"),
        )
    }
}

data class AuthSession(
    val token: String,
    val user: User?,
    /** True only if a future backend asks for an MFA code instead of a token. */
    val mfaRequired: Boolean = false,
)
