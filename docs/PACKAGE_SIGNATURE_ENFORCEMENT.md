# Package signature enforcement (Phase 1)

Authenticity is Ed25519 over the lowercase hex SHA-256 content hash,
matching `backend/api-worker/src/package-verify.ts`. Legacy HMAC remains
server-side metadata only; clients never pretend to verify it.

- Backend manifest emits `signatureEd25519` + `signaturePublicKeyHex`
  only when `PACKAGE_ED25519_PRIVATE_KEY_PKCS8_B64` /
  `PACKAGE_ED25519_PUBLIC_KEY_HEX` are provisioned as secrets/config.
  No production key is committed or invented.
- Native policy (`native/engine/include/gv/cloud_download.hpp`):
  `SignaturePolicy::Required` by default, pinned public keys only,
  injected platform Ed25519 verifier, unsigned/malformed/unpinned/
  tampered manifests fail before download/install. Optional mode still
  rejects a presented bad signature.
- Kotlin native host mirrors it in `GameDownloadManager` +
  `AppConfig.PINNED_PACKAGE_PUBLIC_KEYS_HEX` (empty until owner pins a
  release key) with `REQUIRE_PACKAGE_SIGNATURE=true`, so the native host
  fails closed until provisioning. Unsupported Ed25519 on old Android
  also fails closed.
- `.gvpkg` v2 hashes prove integrity; authenticity is the signed
  manifest content hash. Signature section type 5 remains reserved.

Rollout: generate keypair offline -> set backend secrets -> pin public
key in AppConfig/native trust -> publish signed manifests -> verify
tamper/unsigned refusal on device. Until then do not claim live
signature enforcement or native-host downloads.
