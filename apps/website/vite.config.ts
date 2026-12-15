import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const root = fileURLToPath(new URL(".", import.meta.url));

// Multi-page build: the public website (index.html) and the standalone
// admin webpage (admin.html, entry src/admin.tsx) ship side by side.
export default defineConfig({
  plugins: [react()],
  build: {
    rollupOptions: {
      input: {
        main: resolve(root, "index.html"),
        admin: resolve(root, "admin.html"),
        studio: resolve(root, "studio.html"),
      },
    },
  },
});
