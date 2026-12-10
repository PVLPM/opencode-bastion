import { defineConfig } from "vite";

// The server, RPC and TUI parts are ESM modules the host loads beside the GUI bundle. Solid,
// the OpenCode SDK and Node builtins stay external because the host provides them.
export default defineConfig({
  build: {
    lib: {
      entry: { server: "src/server.ts", rpc: "src/rpc.ts", tui: "src/tui.ts" },
      formats: ["es"],
    },
    rollupOptions: {
      external: [/^@opencode\//, /^solid-js(\/|$)/, /^node:/, /^bun:/],
      output: { entryFileNames: "[name].js", chunkFileNames: "[name].js" },
    },
    emptyOutDir: false,
    sourcemap: false,
  },
});
