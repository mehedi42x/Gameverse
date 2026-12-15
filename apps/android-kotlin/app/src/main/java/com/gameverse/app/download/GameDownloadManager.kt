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
            val alreadyHave = if (partFile.exists()) partFile.length() else 0L
            val url = if (manifest.downloadUrl.startsWith("http")) {
                manifest.downloadUrl
            } else {
                baseUrl + manifest.downloadUrl
            }
            connection = (URL(url).openConnection() as HttpURLConnection).apply {
                connectTimeout = 15_000
                readTimeout = 60_000
                if (token != null) setRequestProperty("Authorization", "Bearer $token")
                if (alreadyHave > 0) setRequestProperty("Range", "bytes=$alreadyHave-")
            }
            val status = connection.responseCode
            // 206 = resume accepted; 200 = server sent the whole payload.
            val append = status == HttpURLConnection.HTTP_PARTIAL && alreadyHave > 0
            if (status != HttpURLConnection.HTTP_OK && !append) {
                return DownloadResult.Failure("Download failed (HTTP $status)")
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

            val expectedHash = manifest.contentHash
                ?: connection.getHeaderField("x-content-sha256")?.ifEmpty { null }
            if (expectedHash != null && !sha256Hex(partFile).equals(expectedHash, ignoreCase = true)) {
                partFile.delete()
                return DownloadResult.Failure("Package hash mismatch — download discarded")
            }
            if (finalFile.exists()) finalFile.delete()
            if (!partFile.renameTo(finalFile)) {
                return DownloadResult.Failure("Could not finalize downloaded package")
            }
            File(gameDir, "version.txt").writeText(manifest.packageVersion)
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

    /** Game ids are server-issued, but never trust one as a raw path. */
    private fun sanitize(id: String): String =
        id.replace(Regex("[^A-Za-z0-9._-]"), "_").ifEmpty { "unknown" }
}
