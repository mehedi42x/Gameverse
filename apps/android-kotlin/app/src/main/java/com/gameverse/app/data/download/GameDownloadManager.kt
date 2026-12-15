package com.gameverse.app.data.download

import android.content.Context
import com.gameverse.app.core.AppConfig
import com.gameverse.app.data.model.PackageManifest
import java.io.File
import java.io.FileOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicBoolean

data class DownloadProgress(
    val gameId: String,
    val bytesDownloaded: Long,
    val totalBytes: Long,
) {
    val fraction: Float
        get() = if (totalBytes > 0) {
            (bytesDownloaded.toFloat() / totalBytes.toFloat()).coerceIn(0f, 1f)
        } else {
            0f
        }
}

sealed interface DownloadResult {
    data class Success(val file: File, val version: String, val sizeBytes: Long) : DownloadResult
    data class Failure(val message: String) : DownloadResult
    data object Cancelled : DownloadResult
}

/**
 * Game-package download boundary. Packages are the published scene payload
 * served by GET /api/games/:id/package/download, which supports HTTP Range
 * (pause/resume) and returns x-content-sha256 / x-package-version headers.
 * The manifest's contentHash is verified before a package is playable —
 * a hash mismatch is never installed.
 */
interface GameDownloadManager {
    /** Blocking; call from Dispatchers.IO. Resumes a partial .part file. */
    fun download(
        manifest: PackageManifest,
        token: String?,
        onProgress: (DownloadProgress) -> Unit,
    ): DownloadResult

    fun cancel(gameId: String)

    /**
     * Re-verify an already-downloaded package against the manifest hash
     * before launch (a cached file could have been tampered with or
     * truncated after install). False when missing or unverifiable.
     */
    fun verifyLocalPackage(gameId: String, expectedHash: String?): Boolean
    fun localPackageFile(gameId: String): File?
    fun localVersion(gameId: String): String?
    fun deleteLocalPackage(gameId: String)
}

class HttpGameDownloadManager(
    context: Context,
    private val baseUrl: String = AppConfig.API_BASE_URL,
) : GameDownloadManager {

    private val rootDir = File(context.filesDir, "games")
    private val cancelFlags = ConcurrentHashMap<String, AtomicBoolean>()

    override fun download(
        manifest: PackageManifest,
        token: String?,
        onProgress: (DownloadProgress) -> Unit,
    ): DownloadResult {
        val gameDir = File(rootDir, sanitize(manifest.gameId)).apply { mkdirs() }
        val partFile = File(gameDir, "package.part")
        val finalFile = File(gameDir, "package.json")
        val cancelled = cancelFlags.getOrPut(manifest.gameId) { AtomicBoolean(false) }
        cancelled.set(false)

        var connection: HttpURLConnection? = null
        return try {
            // A malformed signature means the manifest itself is not the
            // shape the backend signs; fail closed rather than install.
            // (Format only — the HMAC secret is server-side, see Models.kt.)
            val signature = manifest.signature
            if (signature != null && !HEX_64.matches(signature)) {
                return DownloadResult.Failure("Package signature malformed — download refused")
            }
            val alreadyHave = if (partFile.exists()) partFile.length() else 0L
            val url = resolveDownloadUrl(manifest.downloadUrl)
                ?: return DownloadResult.Failure("Package download URL is not trusted")
            connection = (URL(url).openConnection() as HttpURLConnection).apply {
                connectTimeout = 15_000
                readTimeout = 60_000
                instanceFollowRedirects = false
                setRequestProperty("User-Agent", "GameVerse-Android/${AppConfig.APP_VERSION}")
                setRequestProperty("X-GameVerse-Client", "android-kotlin")
                // Never send the session token to a different host than the API.
                if (token != null && sameHost(url, baseUrl)) {
                    setRequestProperty("Authorization", "Bearer $token")
                }
                if (alreadyHave > 0) setRequestProperty("Range", "bytes=$alreadyHave-")
            }
            val status = connection.responseCode
            // 206 = resume accepted; 200 = server sent the whole payload.
            val append = status == HttpURLConnection.HTTP_PARTIAL && alreadyHave > 0
            if (status != HttpURLConnection.HTTP_OK && !append) {
                return DownloadResult.Failure("Download failed (HTTP $status)")
            }
            if (append) {
                // The resumed slice must start exactly where the .part ends,
                // otherwise appending would silently corrupt the package.
                val range = connection.getHeaderField("Content-Range") ?: ""
                if (!range.startsWith("bytes $alreadyHave-")) {
                    partFile.delete()
                    return DownloadResult.Failure(
                        "Server resumed at the wrong offset — partial download discarded",
                    )
                }
            }
            val headerVersion = connection.getHeaderField("x-package-version")
                ?.ifEmpty { null }
            if (headerVersion != null && headerVersion != manifest.packageVersion) {
                return DownloadResult.Failure(
                    "Package version mismatch ($headerVersion != ${manifest.packageVersion})",
                )
            }
            val total = when {
                manifest.packageSize > 0 -> manifest.packageSize
                connection.contentLengthLong > 0 ->
                    connection.contentLengthLong + if (append) alreadyHave else 0L
                else -> 0L
            }
            var downloaded = if (append) alreadyHave else 0L
            onProgress(DownloadProgress(manifest.gameId, downloaded, total))

            connection.inputStream.use { input ->
                FileOutputStream(partFile, append).use { output ->
                    val buffer = ByteArray(64 * 1024)
                    while (true) {
                        if (cancelled.get()) return DownloadResult.Cancelled
                        val read = input.read(buffer)
                        if (read < 0) break
                        output.write(buffer, 0, read)
                        downloaded += read
                        onProgress(DownloadProgress(manifest.gameId, downloaded, total))
                    }
                }
            }

            if (manifest.packageSize > 0 && partFile.length() != manifest.packageSize) {
                // Truncated/overlong payload: keep a short .part for Range
                // resume, discard an overlong one (it can never become valid).
                if (partFile.length() > manifest.packageSize) partFile.delete()
                return DownloadResult.Failure(
                    "Package size mismatch (${partFile.length()} != ${manifest.packageSize} bytes)",
                )
            }
            val expectedHash = manifest.contentHash
                ?: connection.getHeaderField("x-content-sha256")?.ifEmpty { null }
            // Fail closed: with no hash from manifest or header there is no
            // integrity check at all, so the package is never installed.
            if (expectedHash == null || !HEX_64.matches(expectedHash)) {
                partFile.delete()
                return DownloadResult.Failure(
                    "Package has no verifiable content hash — download discarded",
                )
            }
            if (!sha256Hex(partFile).equals(expectedHash, ignoreCase = true)) {
                partFile.delete()
                return DownloadResult.Failure("Package hash mismatch — download discarded")
            }
            if (finalFile.exists()) finalFile.delete()
            if (!partFile.renameTo(finalFile)) {
                return DownloadResult.Failure("Could not finalize downloaded package")
            }
            File(gameDir, "version.txt").writeText(manifest.packageVersion)
            // Persist hash + signature so a later launch can re-verify the
            // cached file and support can compare against the manifest.
            File(gameDir, "content-hash.txt").writeText(expectedHash.lowercase())
            val signatureFile = File(gameDir, "signature.txt")
            if (signature != null) {
                signatureFile.writeText(signature.lowercase())
            } else {
                signatureFile.delete()
            }
            DownloadResult.Success(finalFile, manifest.packageVersion, finalFile.length())
        } catch (e: Exception) {
            // .part file is kept so the next attempt resumes via Range.
            DownloadResult.Failure(e.message ?: "Download failed")
        } finally {
            connection?.disconnect()
            cancelFlags.remove(manifest.gameId)
        }
    }

    override fun cancel(gameId: String) {
        cancelFlags[gameId]?.set(true)
    }

    override fun verifyLocalPackage(gameId: String, expectedHash: String?): Boolean {
        val file = localPackageFile(gameId) ?: return false
        val expected = expectedHash?.takeIf { HEX_64.matches(it) } ?: return false
        return try {
            sha256Hex(file).equals(expected, ignoreCase = true)
        } catch (e: Exception) {
            false
        }
    }

    override fun localPackageFile(gameId: String): File? =
        File(File(rootDir, sanitize(gameId)), "package.json").takeIf { it.exists() }

    override fun localVersion(gameId: String): String? =
        File(File(rootDir, sanitize(gameId)), "version.txt")
            .takeIf { it.exists() }
            ?.readText()?.trim()?.ifEmpty { null }

    override fun deleteLocalPackage(gameId: String) {
        File(rootDir, sanitize(gameId)).deleteRecursively()
    }

    private fun sha256Hex(file: File): String {
        val digest = MessageDigest.getInstance("SHA-256")
        file.inputStream().use { input ->
            val buffer = ByteArray(64 * 1024)
            while (true) {
                val read = input.read(buffer)
                if (read < 0) break
                digest.update(buffer, 0, read)
            }
        }
        return digest.digest().joinToString("") { "%02x".format(it) }
    }

    /**
     * Game ids are server-issued, but never trust one as a raw path.
     * ".." / "." must not survive sanitising (path traversal out of the
     * games directory), so dot-only and dot-leading ids are neutralised.
     */
    private fun sanitize(id: String): String {
        val cleaned = id.replace(Regex("[^A-Za-z0-9._-]"), "_")
            .trimStart('.')
        return cleaned.ifEmpty { "unknown" }
    }

    /**
     * Relative download paths resolve against the API base. Absolute URLs
     * are accepted only over HTTPS (cleartext is already blocked by the
     * manifest); the caller additionally withholds the session token from
     * any host other than the API host.
     */
    private fun resolveDownloadUrl(downloadUrl: String): String? {
        if (downloadUrl.startsWith("/")) return baseUrl.trimEnd('/') + downloadUrl
        val parsed = try { URL(downloadUrl) } catch (e: Exception) { return null }
        return if (parsed.protocol == "https") downloadUrl else null
    }

    private fun sameHost(a: String, b: String): Boolean = try {
        URL(a).host.equals(URL(b).host, ignoreCase = true)
    } catch (e: Exception) {
        false
    }

    private companion object {
        val HEX_64 = Regex("[0-9a-fA-F]{64}")
    }
}
