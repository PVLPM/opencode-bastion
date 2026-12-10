import { cpus } from "node:os";

import type { Collector } from "./types";
import { createWindowsCollector } from "./windows";

/** Imported only by the Bun server entry; each platform's collector is added with it. */
export function createCollector(): Collector {
  const cores = cpus().length;
  switch (process.platform) {
    case "win32":
      return createWindowsCollector(cores);
    default:
      throw new Error(`No process collector for ${process.platform}`);
  }
}
