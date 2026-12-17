package com.gameverse.app.data.download

import com.gameverse.app.data.model.PackageManifest
import java.io.File

/**
 * Cloud package download client boundary for the native migration.
 *
 * Kotlin mirror of `native/engine/include/gv/cloud_download.hpp`: the
 * policy (resume only on exact Range match, fail closed without a hash,
 * verify before install, atomic versioned install + one rollback) is
 * identical on both sides so the JNI implementation and this Kotlin
 * implementation cannot drift.
 *
 * Backend/portal are unchanged: manifest / download-session / download
 * (Range + x-content-sha256) / install-record already exist. Format
 * negotiation is additive — [acceptedFormatVersions] is declared to the
 * server, which keeps serving v1 scene JSON for a game until it
 * publishes a v2 `.gvpkg` for it (docs/NATIVE_PACKAGE_MIGRATION.md).
 *
 * [HttpGameDownloadManager] is the current v1 implementation of the
 * download half. The v2 store below installs beside it
 * (`games/<id>/versions/<version>/package.gvpkg` + `current.json`), so a
 * native package can never overwrite the playable v1 package.
 */
interface CloudPackageClient {
    /** Package formats this client can install, best first. */
    val acceptedFormatVersions: List<Int> get() = listOf(2, 1)

    /** Blocking; call from Dispatchers.IO. Resumes a partial download. */
    fun ensureInstalled(
        manifest: PackageManifest,
        token: String?,
        onProgress: (DownloadProgress) -> Unit,
    ): DownloadResult

    fun cancel(gameId: String)

    /** Re-verify the installed package before launch; false = re-download. */
    fun verifyInstalled(gameId: String, expectedHash: String?): Boolean

    /** Promote the retained previous version back to current. */
    fun rollback(gameId: String): Boolean
}

data class InstalledNativePackage(
    val gameId: String,
    val version: String,
    val contentHash: String,
    /** 1 = legacy scene JSON (package.json), 2 = native .gvpkg. */
    val formatVersion: Int,
    val file: File,
)

/**
 * Versioned on-device store. Implementations must install atomically
 * (write `.part`, verify, rename, then flip the current pointer) and
 * retain exactly one previous version for [CloudPackageClient.rollback].
 */
interface NativePackageStore {
    fun current(gameId: String): InstalledNativePackage?
    fun partialFile(gameId: String, version: String): File
    fun installVerified(pkg: InstalledNativePackage): Boolean
    fun rollback(gameId: String): Boolean
    fun delete(gameId: String)
}
