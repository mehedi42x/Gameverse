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
}
