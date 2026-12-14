import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// The relay (packages/relay) runs on :8797; the dev server proxies /api to it.
// VITE_API_URL points a static build at a hosted relay instead.
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5397,
    proxy: { "/api": `http://localhost:${process.env.MEMPIRE_RELAY_PORT ?? 8797}` },
    fs: { allow: [".."] },
  },
  optimizeDeps: { exclude: ["@zama-fhe/sdk", "@fhevm/sdk"] },
  build: { target: "es2022", chunkSizeWarningLimit: 6000 },
});
