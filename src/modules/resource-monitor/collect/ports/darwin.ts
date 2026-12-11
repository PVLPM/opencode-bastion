import { execFileSync } from "node:child_process";

import type { Listeners } from "./types";

export interface LsofListener {
  readonly port: number;
  readonly pid: number;
}

/** `lsof -Fpn` records: `p<pid>` then one `n<address>:<port>` per socket. */
export function parseLsof(text: string): readonly LsofListener[] {
  const listeners: LsofListener[] = [];
  let pid: number | undefined;
  for (const line of text.split("\n")) {
    if (line.startsWith("p")) {
      const value = Number(line.slice(1));
      pid = Number.isInteger(value) && value > 0 ? value : undefined;
      continue;
    }
    if (pid === undefined || !line.startsWith("n")) continue;
    const address = line.slice(1);
    const port = Number(address.slice(address.lastIndexOf(":") + 1));
    if (!Number.isInteger(port) || port <= 0 || port > 65_535) continue;
    listeners.push({ port, pid });
  }
  return listeners;
}

/** Runs only when the environment is read (a subscribe), never per sample tick. */
export function listListeners(): Listeners {
  let output: Buffer | string;
  try {
    output = execFileSync("lsof", ["-nP", "-iTCP", "-sTCP:LISTEN", "-Fpn"], {
      encoding: "utf8",
      timeout: 2_000,
      maxBuffer: 4 * 1024 * 1024,
    });
  } catch {
    // lsof exits non-zero when nothing matches; no listeners then.
    return new Map();
  }
  const listeners = new Map<number, number>();
  for (const pair of parseLsof(output.toString())) listeners.set(pair.port, pair.pid);
  return listeners;
}
