import { resolve } from "node:path";
import { svelte } from "@sveltejs/vite-plugin-svelte";
import { defineConfig } from "vite";

// scripts/build-shell.mjs runs `vite build` once per target and selects it with
// DOQUET_SHELL_TARGET (artifact | site | standalone) and DOQUET_SHELL_OUT.
const target = process.env.DOQUET_SHELL_TARGET ?? "site";
const outDir = process.env.DOQUET_SHELL_OUT ?? resolve("dist", target);
const standalone = target === "standalone";

export default defineConfig({
  root: resolve("src/shell"),
  base: "./",
  publicDir: resolve("public"),
  plugins: [svelte()],
  build: {
    outDir,
    emptyOutDir: true,
    assetsDir: "assets",
    // Standalone: one JS file (the workbenches are dynamic imports) and fonts as data URIs.
    assetsInlineLimit: standalone ? 100_000_000 : 4096,
    cssCodeSplit: !standalone,
    rollupOptions: {
      input: resolve("src/shell", target === "site" ? "site.html" : "artifact.html"),
      output: standalone ? { codeSplitting: false } : {},
    },
  },
});
