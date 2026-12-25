import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// Tests mount a source inside createRoot and rely on effects running, so
// solid-js must resolve to its client development build; Node would otherwise
// pick the server build, where effects never run.
const solidDev = fileURLToPath(new URL("./node_modules/solid-js/dist/dev.js", import.meta.url));

export default defineConfig({
  resolve: {
    conditions: ["browser", "development"],
    alias: [{ find: /^solid-js$/u, replacement: solidDev }],
  },
  test: {
    passWithNoTests: true,
    include: ["test/**/*.test.ts"],
  },
});
