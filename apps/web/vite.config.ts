import { fileURLToPath } from "node:url";

import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [react()],
  // Vite only exposes VITE_* to the browser by default; APP_API_* lets the documented
  // APP_API_BASE_URL reach src/config.ts without leaking the server's other APP_* vars.
  envPrefix: ["VITE_", "APP_API_"],
  resolve: {
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
  },
  optimizeDeps: { include: ["@drivepulse/can-core"] },
  build: {
    // @drivepulse/can-core ships CommonJS; Vite only pre-bundles node_modules by
    // default, so include the linked workspace package in that step as well.
    commonjsOptions: { include: [/node_modules/, /can-core/] },
  },
  test: {
    environment: "jsdom",
    globals: false,
    setupFiles: ["src/test/setup.ts"],
    include: ["src/**/*.test.{ts,tsx}"],
  },
});
