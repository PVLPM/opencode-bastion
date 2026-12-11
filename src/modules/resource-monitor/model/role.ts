function flagValue(command: string, name: string): string | undefined {
  const prefix = `--${name}=`;
  for (const token of command.split(/\s+/u)) {
    if (token.startsWith(prefix)) return token.slice(prefix.length);
  }
  return undefined;
}

/** A utility's own service, or `Utility` when its sub-type names none of these. */
function utilityRole(subType: string | undefined): string {
  switch (subType) {
    case "network.mojom.NetworkService":
      return "Network service";
    case "audio.mojom.AudioService":
      return "Audio service";
    case "storage.mojom.StorageService":
      return "Storage service";
    default:
      return "Utility";
  }
}

/**
 * The role of an Electron or Chromium child from the flags in its own command
 * line, so unnamed OpenCode windows read as what they do instead of repeating
 * the executable name. A process without a known flag keeps its exe name: the
 * role is never guessed from the image or the tree.
 */
export function processRole(command: string | undefined): string | undefined {
  if (command === undefined) return undefined;
  switch (flagValue(command, "type")) {
    case "renderer":
      return "Window";
    case "gpu-process":
      return "GPU";
    case "crashpad-handler":
      return "Crash reporter";
    case "utility":
      return utilityRole(flagValue(command, "utility-sub-type"));
    default:
      return undefined;
  }
}
