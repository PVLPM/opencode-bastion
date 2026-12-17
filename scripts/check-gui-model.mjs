import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Two roots, two rules. The model bundle is host-agnostic by construction, so everything that
// needs a host, a browser or a locale is refused there. The hand-written view is the window half:
// it requires the host's own modules by name, so those requires are allowed by the same allowlist
// AGENTS.md gives it, and only what the Rune engine itself lacks is refused.

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const bundlePath = "gui/lib/model.bundle.js";

/**
 * The JavaScript the view still carries from 0.2.2. Each is deleted, with the Solid GUI, once the
 * port has replaced its subject; three of them offend a rule today, so the scan skips them until
 * then. Nothing that ships is skipped afterwards.
 */
const LEGACY_JS = new Set([
  "gui/lib/fleet/collect.js",
  "gui/lib/fleet/model.js",
  "gui/lib/fleet/pill.js",
  "gui/lib/fleet/geometry.js",
  "gui/lib/fleet/format.js",
  "gui/lib/monitor/format.js",
  "gui/lib/monitor/parse.js",
]);

/** The three host modules a window half may require by name (AGENTS.md, "Architecture rules"). */
const VIEW_REQUIRES = new Set(["@opencode/plugin", "@opencode/ui", "@rune/signal"]);

const ES_MODULE_STATEMENT = /^\s*(?:import|export)\s/u;

/** What the bundle may not contain: a host, a browser, a locale or a newer built-in. */
const BUNDLE_RULES = [
  { pattern: /require\(/u, reason: "a bare require means an import was not bundled" },
  { pattern: /\bprocess\./u, reason: "Node's process" },
  { pattern: /\bglobalThis\b/u, reason: "globalThis" },
  { pattern: /\bwindow\./u, reason: "the DOM's window" },
  { pattern: /\bdocument\./u, reason: "the DOM's document" },
  { pattern: /\blocalStorage\b/u, reason: "localStorage" },
  { pattern: /\bfetch\(/u, reason: "fetch" },
  { pattern: /XMLHttpRequest/u, reason: "XMLHttpRequest" },
  { pattern: /WebSocket/u, reason: "WebSocket" },
  { pattern: /\bIntl\b/u, reason: "Intl: the model takes a formatter from its host" },
  { pattern: /toLocaleString\(/u, reason: "toLocaleString: behaviour not established on Rune" },
  { pattern: /\.at\(/u, reason: ".at: behaviour not established on Rune" },
  {
    pattern: /Object\.fromEntries/u,
    reason: "Object.fromEntries: behaviour not established on Rune",
  },
  { pattern: /\bflatMap\b/u, reason: "flatMap: behaviour not established on Rune" },
  { pattern: ES_MODULE_STATEMENT, reason: "an ES module statement in a CommonJS file" },
];

/** What the hand-written view may not contain: the same doubts, minus the host module names. */
const VIEW_RULES = [
  { pattern: /\bIntl\b/u, reason: "Intl: use the host's formatter" },
  { pattern: /toLocaleString\(/u, reason: "toLocaleString: behaviour not established on Rune" },
  { pattern: /\bfetch\(/u, reason: "fetch: the view opens no request" },
  { pattern: /\bprocess\./u, reason: "Node's process in a view" },
  { pattern: /require\(\s*["']node:/u, reason: "a Node built-in in a view" },
  { pattern: /XMLHttpRequest/u, reason: "XMLHttpRequest" },
  { pattern: /WebSocket/u, reason: "WebSocket" },
  { pattern: ES_MODULE_STATEMENT, reason: "an ES module statement in a CommonJS folder" },
];

const REQUIRE_CALL = /require\(/gu;
const REQUIRE_SPECIFIER = /^\s*(["'])([^"']*)\1/u;

async function listJavaScript(directory, relativeTo) {
  const files = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const relative = path.posix.join(relativeTo, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
      files.push(...(await listJavaScript(path.join(directory, entry.name), relative)));
    } else if (entry.isFile() && entry.name.endsWith(".js")) {
      files.push(relative);
    }
  }
  return files;
}

function offences(relative, text, rules) {
  const found = [];
  const lines = text.split("\n");
  for (const [index, line] of lines.entries()) {
    for (const rule of rules) {
      if (rule.pattern.test(line)) {
        found.push({ line: index + 1, text: line.trim(), reason: rule.reason });
      }
    }
  }
  return found;
}

/** Every `require` in the view must name a relative file or one of the three host modules. */
function requireOffences(relative, text) {
  const found = [];
  const lines = text.split("\n");
  for (const [index, line] of lines.entries()) {
    for (const match of line.matchAll(REQUIRE_CALL)) {
      const rest = line.slice(match.index + match[0].length);
      const specifier = REQUIRE_SPECIFIER.exec(rest)?.[2];
      if (specifier === undefined) {
        found.push({ line: index + 1, text: line.trim(), reason: "a require with no specifier" });
        continue;
      }
      if (specifier.startsWith(".") || VIEW_REQUIRES.has(specifier)) continue;
      found.push({
        line: index + 1,
        text: line.trim(),
        reason: `require("${specifier}") is neither relative nor one of the three host modules`,
      });
    }
  }
  return found;
}

const problems = [];

const bundleText = await readFile(path.join(repoRoot, bundlePath), "utf8").catch(() => undefined);
if (bundleText === undefined) {
  problems.push(`${bundlePath}: missing; run the model bundle build (vite.gui-model.config.ts)`);
} else {
  for (const offence of offences(bundlePath, bundleText, BUNDLE_RULES)) {
    problems.push(`${bundlePath}:${offence.line}: ${offence.reason}\n    ${offence.text}`);
  }
}

const viewFiles = (await listJavaScript(path.join(repoRoot, "gui"), "gui")).filter(
  (relative) => relative !== bundlePath && !LEGACY_JS.has(relative),
);

for (const relative of viewFiles) {
  const text = await readFile(path.join(repoRoot, relative), "utf8");
  const found = [...offences(relative, text, VIEW_RULES), ...requireOffences(relative, text)];
  for (const offence of found) {
    problems.push(`${relative}:${offence.line}: ${offence.reason}\n    ${offence.text}`);
  }
}

if (problems.length > 0) {
  console.error("check-gui-model: the plugin folder is not Rune-safe:");
  for (const problem of problems) console.error(`- ${problem}`);
  process.exit(1);
}

console.log(
  `check-gui-model: ${bundlePath} and ${viewFiles.length} hand-written view files are Rune-safe.`,
);
