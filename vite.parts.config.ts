import solid from "vite-plugin-solid";
import { defineConfig } from "vite";

// The server, RPC and TUI parts are ESM modules the host loads beside the GUI bundle. Solid,
// the OpenCode SDK and OpenTUI stay external because the host provides them; the TUI part's
// JSX compiles to the host's OpenTUI Solid runtime (universal output).
export default defineConfig({
  plugins: [solid({ solid: { generate: "universal", moduleName: "@opentui/solid" } })],
  build: {
    lib: {
      entry: { server: "src/server.ts", rpc: "src/rpc.ts", tui: "src/tui.ts" },
      formats: ["es"],
    },
    rollupOptions: {
      external: [/^@opencode\//, /^@opentui\//, /^solid-js(\/|$)/, /^node:/, /^bun:/],
      output: { entryFileNames: "[name].js", chunkFileNames: "[name].js" },
    },
    emptyOutDir: false,
    sourcemap: false,
  },
});
