package com.gameverse.app.core

/**
 * Single-backend GameVerse API (same base URL the Capacitor app and the
 * website use). Economy routes are served by this same Worker.
 * Source of truth for routes: backend/api-worker/src/index.ts and
 * backend/economy-service/src/index.ts (mounted by the api worker).
 */
object AppConfig {
    const val API_BASE_URL = "https://gameverse-api.vid0.workers.dev"
    const val APP_VERSION = "0.2.0-phase7-vulkan-host"
    const val DEEP_LINK_SCHEME = "gameverse"

    /**
     * Package authenticity trust anchor. Production Ed25519 public keys
     * (raw 32-byte keys, 64 hex chars) are pinned here at release time.
     * Empty is intentional until the owner provisions the signing key:
     * with [REQUIRE_PACKAGE_SIGNATURE] true, downloads fail closed rather
     * than trusting a server-advertised key. Never put a private key here.
     */
    val PINNED_PACKAGE_PUBLIC_KEYS_HEX: Set<String> = setOf("d26e5f0a74b6807405be16b385252c5d78fedf5fbb6bc9d562fc2c8a8934365e")
    const val REQUIRE_PACKAGE_SIGNATURE = true
}
