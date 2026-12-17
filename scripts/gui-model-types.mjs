import { spawnSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

// The model bundle's public types, for the half of the view that requires it.
//
// `gui/` cannot hold a declaration file: the host refuses the `.d.ts` name, `gui/lib` ships whole,
// and `scripts/check-gui-folder.mjs` fails on it. So the declarations are emitted here instead, into
// a folder that is git-ignored and outside the package's `files`, and `scripts/check-gui-types.mjs`
// points the view at them for the duration of its typecheck.
//
// Nothing maps the specifier itself: TypeScript resolves a relative `require` from the requiring
// file's own folder before it consults `rootDirs` or `paths` (and `paths` never applies to a
// relative specifier), so no compiler option moves `./model.bundle.js` out of `gui/`. What does
// work is the extension order TypeScript already uses for a `.js` specifier: it tries `.ts`, `.tsx`
// and `.d.ts` in that same folder first. That is why the declaration is emitted with the bundle's
// own entry name and module path, and why the check writes the one-line pointer beside the bundle.

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tsc = path.join(repoRoot, "node_modules", "typescript", "bin", "tsc");
const config = "tsconfig.gui-types.json";
/** Where the view's `require("./model.bundle.js")` must land: a mirror of that path under `gui/`. */
const declarations = "types/generated/gui/lib/model.bundle.d.ts";

/**
 * The emitted entry carries its module's own name (`bundle.d.ts`), so the mirror re-exports it
 * rather than copying it: one declaration tree, one name the view resolves.
 */
const declaration = 'export * from "../../model/modules/agent-fleet/bundle";\n';

function emit() {
  const result = spawnSync(process.execPath, [tsc, "-p", config], {
    cwd: repoRoot,
    stdio: "inherit",
  });
  if (result.status !== 0) {
    throw new Error(`${config}: declaration emit failed`);
  }
}

emit();

await mkdir(path.dirname(path.join(repoRoot, declarations)), { recursive: true });
await writeFile(path.join(repoRoot, declarations), declaration, "utf8");
console.log(`${declarations}: the model bundle's declarations, from ${config}.`);
