/**
 * Capacitor configuration. Declared here so `npx cap sync android` works once
 * dependencies are installed on a machine with the Android SDK. This file is
 * intentionally not imported by the Node tests (Capacitor is not installed in
 * the current environment) and is excluded from tsconfig for that reason.
 */
const config = {
  appId: "com.gameverse.app",
  appName: "GameVerse",
  webDir: "www",
  server: {
    androidScheme: "https",
  },
  android: {
    // Microphone is requested at runtime only after an explicit user action
    // (see MicrophoneGate in src/index.ts); nothing is granted at install.
    allowMixedContent: false,
  },
};

export default config;
