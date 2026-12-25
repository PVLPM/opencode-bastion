import { defineConfig } from "vite";

// The Fleet model as the one CommonJS file the Psychoscript view requires. CJS because the host
// loads plugin folders through `require` only; es2019 because the Rune engine is not a known
// baseline, so newer syntax is lowered here rather than assumed.
export default defineConfig({
  build: {
    lib: {
      entry: "src/modules/agent-fleet/bundle.ts",
      formats: ["cjs"],
      fileName: () => "model.bundle.js",
    },
    outDir: "gui/lib",
    emptyOutDir: false,
    target: "es2019",
    minify: false,
    sourcemap: false,
    rollupOptions: { external: [], output: { exports: "named" } },
  },
});
