package com.gameverse.app.data.auth

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * Session-token storage boundary. The backend issues an opaque Bearer token
 * (POST /api/auth/login|register -> { token, user }); only its hash is kept
 * server-side, so the client copy must be protected at rest.
 */
interface TokenStore {
    fun save(token: String)
    fun load(): String?
    fun clear()
}

/**
 * AES-256-GCM with a non-exportable Android Keystore key; only IV+ciphertext
 * (Base64) touch SharedPreferences. No plaintext token on disk, no backup
 * (manifest sets allowBackup=false). Swappable behind [TokenStore] if we
 * later move to EncryptedSharedPreferences / DataStore.
 */
class KeyStoreTokenStore(context: Context) : TokenStore {

    private val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    override fun save(token: String) {
        // Keystore can fail on some devices (invalidated key, OEM
        // keystore bug). Persisting the session must never crash
        // sign-in: the in-memory session still works for this run,
        // the user just signs in again next launch.
        try {
            saveEncrypted(token)
        } catch (e: Exception) {
            clear()
        }
    }

    private fun saveEncrypted(token: String) {
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.ENCRYPT_MODE, secretKey())
        val ciphertext = cipher.doFinal(token.toByteArray(Charsets.UTF_8))
        prefs.edit()
            .putString(KEY_IV, Base64.encodeToString(cipher.iv, Base64.NO_WRAP))
            .putString(KEY_CT, Base64.encodeToString(ciphertext, Base64.NO_WRAP))
            .apply()
    }

    override fun load(): String? {
        val iv = prefs.getString(KEY_IV, null) ?: return null
        val ct = prefs.getString(KEY_CT, null) ?: return null
        return try {
            val cipher = Cipher.getInstance(TRANSFORMATION)
            cipher.init(
                Cipher.DECRYPT_MODE,
                secretKey(),
                GCMParameterSpec(GCM_TAG_BITS, Base64.decode(iv, Base64.NO_WRAP)),
            )
            String(cipher.doFinal(Base64.decode(ct, Base64.NO_WRAP)), Charsets.UTF_8)
        } catch (e: Exception) {
            // Key invalidated (lock-screen change, restore, tamper): fail
            // closed to signed-out instead of crashing or trusting bad data.
            clear()
            null
        }
    }

    override fun clear() {
        prefs.edit().remove(KEY_IV).remove(KEY_CT).apply()
    }

    private fun secretKey(): SecretKey {
        val keyStore = KeyStore.getInstance(KEYSTORE).apply { load(null) }
        (keyStore.getEntry(ALIAS, null) as? KeyStore.SecretKeyEntry)?.let { return it.secretKey }
        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE)
        generator.init(
            KeyGenParameterSpec.Builder(
                ALIAS,
                KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
            )
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build(),
        )
        return generator.generateKey()
    }

    private companion object {
        const val PREFS = "gv_auth"
        const val KEY_IV = "token_iv"
        const val KEY_CT = "token_ct"
        const val ALIAS = "gv_session_token"
        const val KEYSTORE = "AndroidKeyStore"
        const val TRANSFORMATION = "AES/GCM/NoPadding"
        const val GCM_TAG_BITS = 128
    }
}
