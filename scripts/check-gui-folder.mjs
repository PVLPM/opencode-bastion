import { readFile, readdir, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

// The plugin folder is what the host walks, so this check walks it the same way and refuses
// anything the host would drop or reject. It also compares the tree with the package's `files` in
// both directions: `gui/` holds the shipped folder and two dev files, nothing else, so a new file
// there is either shipped on purpose or a mistake the host would silently discard.

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const guiDir = path.join(repoRoot, "gui");
const schemaPath = "types/opencode/plugin.schema.json";
const bundlePath = "gui/lib/model.bundle.js";
// `gui/icons/` ships third-party MIT artwork (models.dev, OpenCode), and the folder the host walks
// refuses prose, so the notice has to travel from the package root.
const thirdPartyNotices = "THIRD_PARTY_NOTICES.md";
const CONTRACT = "1.22";
// The one capability the manifest declares: settings and the price table come from the server
// over `Server.RpcAsync`, which contract 1.22 gates behind `server-rpc`.
const CAPABILITIES = ["server-rpc"];

/** The host keeps scripts, the manifest, any `*.json` and `icons/*.svg`, nothing else. */
const unshipped = new Set(["gui/package.json", "gui/tsconfig.json"]);
const skippedDirectories = new Set(["node_modules", "target"]);
const maxDepth = 16;
const maxFiles = 512;
const maxFileBytes = 2 * 1024 * 1024;
const maxTotalBytes = 16 * 1024 * 1024;
// The host's icon sanitizer counts a document's SMIL animation elements and refuses a document with
// more than sixteen of them: Desktop 2.6.1 logs `icons/<name>.svg ignored: SVG exceeds animation
// limit (16)` and draws its default icon in their place. The cap is empirical, read off that log,
// not a published contract value. The elements counted are the contract's own list of animation
// elements — `animate`, `animateTransform` and `set` (`IconName` in types/opencode/opencode.d.ts) —
// with `animateMotion` and a namespaced spelling like `svg:animate` counted too: the first is
// refused outright, so a document carrying it is never drawn, and the second is the same element to
// the host's parser. A document is counted per element, not per animated attribute.
const maxSvgAnimations = 16;

const problems = [];

function fail(message) {
  problems.push(message);
}

async function walk(directory, relativeTo) {
  const files = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const relative = relativeTo === "" ? entry.name : `${relativeTo}/${entry.name}`;
    if (entry.isDirectory()) {
      if (entry.name.startsWith(".") || skippedDirectories.has(entry.name)) continue;
      files.push(...(await walk(path.join(directory, entry.name), relative)));
    } else if (entry.isFile()) {
      files.push(relative);
    }
  }
  return files;
}

/**
 * A `files` entry that names a directory packs only the files beneath it, so it needs at least
 * one, at any depth: an empty directory is a `files` entry that ships nothing.
 */
async function holdsFile(directory) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (entry.isFile()) return true;
    if (entry.isDirectory() && (await holdsFile(path.join(directory, entry.name)))) return true;
  }
  return false;
}

/** An svg under `icons/`: the one file kind the host draws rather than runs. */
function isIcon(relative) {
  return /^icons\/[^/]+\.svg$/u.test(relative);
}

/**
 * The host's own rule, spelled once: `is_script` (never a `.d.ts`), `plugin.toml`, any `*.json`,
 * and an svg under `icons/`.
 */
function hostKeeps(relative) {
  const base = path.posix.basename(relative);
  if (base.endsWith(".d.ts")) return false;
  if (/\.(?:js|jsx|ts|tsx)$/u.test(base)) return true;
  if (base === "plugin.toml") return true;
  if (base.endsWith(".json")) return true;
  return isIcon(relative);
}

/**
 * How many animation elements the host may find: one per animation tag, with any namespace prefix
 * and `animateMotion` included (see the cap's comment above), and no prose in a comment, so
 * comments go first.
 */
function countSvgAnimations(svg) {
  const tags = svg
    .replace(/<!--[\s\S]*?-->/gu, "")
    .match(/<(?:[A-Za-z][\w.-]*:)?(?:animate|animateMotion|animateTransform|set)\b/gu);
  return tags?.length ?? 0;
}

/**
 * A flat manifest, reduced at this one boundary to its two shapes: a string, or an array of them.
 * Everything downstream branches on `kind`, so nothing re-reads the file's representation.
 */
function parseToml(text) {
  const values = new Map();
  const lines = text.split("\n");
  for (const [index, raw] of lines.entries()) {
    const line = raw.trim();
    if (line === "" || line.startsWith("#")) continue;
    const assignment = /^([A-Za-z0-9_-]+)\s*=\s*(.+)$/u.exec(line);
    if (assignment === null) {
      fail(`gui/plugin.toml:${index + 1}: not a "key = value" line: ${line}`);
      continue;
    }
    const [, key, rawValue] = assignment;
    const value = rawValue.trim();
    const quoted = /^"([^"]*)"$/u.exec(value);
    if (quoted !== null) {
      values.set(key, { kind: "string", text: quoted[1] });
      continue;
    }
    const array = /^\[(.*)\]$/u.exec(value);
    if (array !== null) {
      const items = array[1]
        .split(",")
        .map((item) => item.trim())
        .filter((item) => item !== "");
      const unquoted = items.map((item) => /^"([^"]*)"$/u.exec(item)?.[1]);
      const badItem = unquoted.find((item) => item === undefined);
      if (badItem !== undefined) {
        fail(`gui/plugin.toml:${index + 1}: an array item is not a quoted string: ${line}`);
        continue;
      }
      values.set(key, { kind: "array", items: unquoted });
      continue;
    }
    fail(`gui/plugin.toml:${index + 1}: unreadable value: ${line}`);
  }
  return values;
}

/** The manifest schema is data: required keys, no extra keys, string patterns, array enums. */
function checkAgainstSchema(manifest, schema) {
  for (const key of schema.required) {
    if (!manifest.has(key)) fail(`gui/plugin.toml: the schema requires "${key}"`);
  }
  for (const [key, field] of manifest) {
    const property = schema.properties[key];
    if (property === undefined) {
      fail(`gui/plugin.toml: "${key}" is not a manifest field (additionalProperties: false)`);
      continue;
    }
    if (property.type === "array") {
      if (field.kind !== "array") {
        fail(`gui/plugin.toml: "${key}" must be an array`);
        continue;
      }
      const allowed = property.items?.enum;
      if (Array.isArray(allowed)) {
        for (const item of field.items) {
          if (!allowed.includes(item))
            fail(`gui/plugin.toml: "${key}" has an unknown item: ${item}`);
        }
      }
      if (property.uniqueItems === true && new Set(field.items).size !== field.items.length) {
        fail(`gui/plugin.toml: "${key}" repeats an item`);
      }
      continue;
    }
    if (field.kind !== "string") {
      fail(`gui/plugin.toml: "${key}" must be a string`);
      continue;
    }
    if (property.pattern !== undefined && !new RegExp(property.pattern, "u").test(field.text)) {
      fail(`gui/plugin.toml: "${key}" does not match ${property.pattern}: ${field.text}`);
    }
  }
}

/** A `files` entry matches itself and everything beneath it when it names a directory. */
function ships(relative, files) {
  return files.some((entry) => relative === entry || relative.startsWith(`${entry}/`));
}

const packageJson = JSON.parse(await readFile(path.join(repoRoot, "package.json"), "utf8"));
const schema = JSON.parse(await readFile(path.join(repoRoot, schemaPath), "utf8"));
const guiFiles = await walk(guiDir, "");

if (guiFiles.length > maxFiles)
  fail(`gui/: ${guiFiles.length} files; the host's limit is ${maxFiles}`);

let totalBytes = 0;
for (const relative of guiFiles) {
  const repoRelative = `gui/${relative}`;
  const depth = relative.split("/").length;
  if (depth > maxDepth)
    fail(`${repoRelative}: ${depth} levels deep; the host's limit is ${maxDepth}`);
  const size = (await stat(path.join(guiDir, relative))).size;
  if (size > maxFileBytes)
    fail(`${repoRelative}: ${size} bytes; the host's limit is ${maxFileBytes}`);
  totalBytes += size;
  if (isIcon(relative)) {
    const animations = countSvgAnimations(await readFile(path.join(guiDir, relative), "utf8"));
    if (animations > maxSvgAnimations)
      fail(`${repoRelative}: ${animations} animations; the host's limit is ${maxSvgAnimations}`);
  }
  if (!hostKeeps(relative)) {
    fail(`${repoRelative}: the host refuses this name, so it would never load`);
  }
  if (relative.endsWith(".d.ts") || /\.(?:md|txt)$/u.test(relative)) {
    fail(`${repoRelative}: declarations and prose belong outside the plugin folder`);
  }
  if (path.posix.basename(relative) === "plugin.schema.json") {
    fail(`${repoRelative}: the schema is dev-only and belongs in ${schemaPath}`);
  }
}
if (totalBytes > maxTotalBytes) {
  fail(`gui/: ${totalBytes} bytes; the host's limit is ${maxTotalBytes}`);
}

const manifestText = await readFile(path.join(guiDir, "plugin.toml"), "utf8").catch(
  () => undefined,
);
const manifest = manifestText === undefined ? undefined : parseToml(manifestText);
if (manifest === undefined) {
  fail("gui/plugin.toml: missing");
} else {
  checkAgainstSchema(manifest, schema);
  const text = (key) => {
    const field = manifest.get(key);
    return field?.kind === "string" ? field.text : undefined;
  };
  if (text("contract") !== CONTRACT) {
    fail(`gui/plugin.toml: contract must be "${CONTRACT}"; found "${text("contract")}"`);
  }
  const capabilities = manifest.get("capabilities");
  if (
    capabilities?.kind !== "array" ||
    JSON.stringify(capabilities.items) !== JSON.stringify(CAPABILITIES)
  ) {
    fail(
      `gui/plugin.toml: capabilities must be exactly ${JSON.stringify(CAPABILITIES)}; found ${JSON.stringify(capabilities?.kind === "array" ? capabilities.items : capabilities)}`,
    );
  }
  if (text("id") !== packageJson.name) {
    fail(`gui/plugin.toml: id must equal package.json name "${packageJson.name}"`);
  }
  if (text("version") !== packageJson.version) {
    fail(`gui/plugin.toml: version must equal package.json version "${packageJson.version}"`);
  }
  const entry = text("entry");
  if (entry === undefined) {
    fail("gui/plugin.toml: entry is required");
  } else if (path.isAbsolute(entry) || entry.split("/").includes("..")) {
    fail(`gui/plugin.toml: entry must be a relative path inside the folder: ${entry}`);
  } else {
    const exists = await stat(path.join(guiDir, entry)).then(
      () => true,
      () => false,
    );
    if (!exists) fail(`gui/plugin.toml: entry "${entry}" does not exist in the folder`);
  }
}

const packageJsonOfGui = await readFile(path.join(guiDir, "package.json"), "utf8").catch(
  () => undefined,
);
if (packageJsonOfGui === undefined) {
  fail('gui/package.json: missing; it is what keeps gui/lib/*.js CommonJS ({"type":"commonjs"})');
} else if (packageJsonOfGui.trim() !== '{\n  "type": "commonjs"\n}') {
  fail('gui/package.json: must be exactly {"type": "commonjs"} and nothing else');
}

const bundleText = await readFile(path.join(repoRoot, bundlePath), "utf8").catch(() => undefined);
if (bundleText === undefined) {
  fail(`${bundlePath}: missing; run the model bundle build (vite.gui-model.config.ts)`);
} else if (/^\s*(?:import|export)\s/mu.test(bundleText)) {
  fail(`${bundlePath}: must be CommonJS; it carries an ES module statement`);
}

const files = packageJson.files ?? [];
for (const entry of files) {
  const target = path.join(repoRoot, entry);
  const info = await stat(target).catch(() => undefined);
  if (info === undefined) {
    fail(`package.json files: "${entry}" names no file in the package`);
  } else if (info.isDirectory() && !(await holdsFile(target))) {
    fail(`package.json files: "${entry}" is a directory holding no file, so it would pack nothing`);
  }
}
if (!files.includes(thirdPartyNotices)) {
  fail(
    `package.json files: must name "${thirdPartyNotices}" for the third-party marks in gui/icons`,
  );
}

const guiPackageFiles = guiFiles.map((relative) => `gui/${relative}`);
const uncounted = guiPackageFiles.filter((file) => !unshipped.has(file) && !ships(file, files));
for (const file of uncounted) {
  fail(`${file}: not in package.json files, so the tarball would drop it`);
}
for (const file of unshipped) {
  if (!guiPackageFiles.includes(file)) fail(`${file}: listed as unshipped but missing from gui/`);
  if (ships(file, files)) fail(`${file}: must stay out of package.json files`);
}

if (problems.length > 0) {
  console.error("check-gui-folder: the plugin folder does not match what the host loads:");
  for (const problem of problems) console.error(`- ${problem}`);
  process.exit(1);
}

console.log(
  `check-gui-folder: ${guiFiles.length} files, ${totalBytes} bytes; every ${files.length} package.json files entry names a shipped file, and ${thirdPartyNotices} travels with them.`,
);
