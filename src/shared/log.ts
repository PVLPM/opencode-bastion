/** The module host's messages already carry the prefix. */
export function log(message: string, cause: unknown): void {
  console.error(message.startsWith("[bastion]") ? message : `[bastion] ${message}`, cause);
}
