const BUNDLE = ".app/";

function separatorOf(path: string): string {
  return path.includes("\\") ? "\\" : "/";
}

/** The directory a Desktop app installs into, or the executable's own directory. */
export function installRootOf(execPath: string): string {
  const bundle = execPath.indexOf(BUNDLE);
  if (bundle !== -1) return execPath.slice(0, bundle + BUNDLE.length - 1);
  const separator = separatorOf(execPath);
  const cut = execPath.lastIndexOf(separator);
  if (cut === -1) return execPath;
  let root = execPath.slice(0, cut);
  const resources = `${separator}resources`;
  if (root.endsWith(resources)) root = root.slice(0, -resources.length);
  return root;
}

export function isUnder(path: string, root: string, caseInsensitive: boolean): boolean {
  const left = caseInsensitive ? path.toLowerCase() : path;
  const right = caseInsensitive ? root.toLowerCase() : root;
  if (!left.startsWith(right)) return false;
  const rest = left.slice(right.length);
  return rest === "" || rest.startsWith("/") || rest.startsWith("\\");
}
