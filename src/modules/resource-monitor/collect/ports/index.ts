import { listListeners as listDarwin } from "./darwin";
import { listListeners as listLinux } from "./linux";
import type { Listeners } from "./types";
import { listListeners as listWindows } from "./windows";

export function listListeners(): Listeners {
  switch (process.platform) {
    case "win32":
      return listWindows();
    case "darwin":
      return listDarwin();
    default:
      return listLinux();
  }
}
