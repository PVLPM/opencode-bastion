export function parseCmdline(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("utf8").replace(/\0+$/u, "").split("\0").join(" ");
}
