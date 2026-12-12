import { cpus } from "node:os";

import { createDarwinCollector } from "./darwin";
import { createLinuxCollector } from "./linux";
import type { Collector } from "./types";
import { createWindowsCollector } from "./windows";

/** Imported only by the Bun server entry; each platform loads its own library. */
export function createCollector(): Collector {
  const cores = cpus().length;
  switch (process.platform) {
    case "win32":
      return createWindowsCollector(cores);
    case "darwin":
      return createDarwinCollector(cores);
    default:
      return createLinuxCollector(cores);
  }
}
