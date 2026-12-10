import { resolve } from "node:path";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  root: resolve(process.cwd(), "frontend"),
  plugins: [react()],
  build: {
    outDir: resolve(process.cwd(), "dist"),
    emptyOutDir: true,
  },
});
