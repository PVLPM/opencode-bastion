import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

// `pnpm check:gui`: TypeScript over the plugin folder, with the model bundle's types in reach.
//
// The view requires the bundle (`gui/lib/model.bundle.js`), which is generated and git-ignored, and
// which the host refuses to see as anything but plain JavaScript. Typechecking it as it stands
// reports hundreds of implicit-`any` parameters inside generated code, and typechecking without it
// finds no module at all. Neither is a statement about the view.
//
// TypeScript resolves `require("./model.bundle.js")` to `./model.bundle.ts`, `.tsx` or `.d.ts`
// before the `.js` itself, in the requiring file's own folder. So the declarations this check
// depends on (`scripts/gui-model-types.mjs`, into `types/generated/`) are pointed at from exactly
// that folder, and the pointer is removed again before the command returns: it is never committed,
// never packed, and `scripts/check-gui-folder.mjs` never sees it. What the check reads is the view
// that ships, against the model's real types.

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tsc = path.join(repoRoot, "node_modules", "typescript", "bin", "tsc");
const declarations = "types/generated/gui/lib/model.bundle.d.ts";
/** The one line TypeScript resolves before the bundle's own `.js`. */
const pointer = "gui/lib/model.bundle.d.ts";
const pointerPath = path.join(repoRoot, pointer);
const target = 'export * from "../../types/generated/gui/lib/model.bundle";\n';
/** Names the run that wrote the pointer, so a concurrent run never removes one it does not own. */
const pointerText = `// check-gui-types ${process.pid} ${Date.now()}\n${target}`;
const OWNER = /^\/\/ check-gui-types (\d+) /u;

function run(args) {
  return spawnSync(process.execPath, args, { cwd: repoRoot, stdio: "inherit" });
}

function fail(message) {
  console.error(`check-gui-types: ${message}`);
  process.exit(1);
}

/** Whether a process still exists, so a pointer it left behind is not mistaken for stale. */
function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM is a process that exists and is not ours to signal.
    return error.code === "EPERM";
  }
}

/** Removes the pointer only while it is this run's: a later run may have replaced it. */
function release() {
  if (existsSync(pointerPath) && readFileSync(pointerPath, "utf8") === pointerText) {
    rmSync(pointerPath, { force: true });
  }
}

// An interrupt must not leave the pointer behind: it would be a module the next typecheck reads
// as the bundle's own declaration file.
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    release();
    process.exit(1);
  });
}

if (run(["scripts/gui-model-types.mjs"]).status !== 0) {
  fail("the model bundle's declarations could not be emitted");
}

// A pointer a run that is gone left behind is stale and would shadow the bundle for this one; one
// a live run owns is left alone, since both point at the same declarations.
if (existsSync(pointerPath)) {
  const owner = OWNER.exec(readFileSync(pointerPath, "utf8"))?.[1];
  if (owner === undefined || !alive(Number(owner))) rmSync(pointerPath, { force: true });
}

try {
  await writeFile(pointerPath, pointerText, "utf8");
  const result = run([tsc, "--noEmit", "-p", "gui/tsconfig.json"]);
  if (result.status !== 0) process.exitCode = result.status ?? 1;
} finally {
  release();
}

if (process.exitCode === undefined || process.exitCode === 0) {
  console.log(
    `check-gui: the plugin folder typechecks against ${declarations}; nothing was left behind.`,
  );
}
