import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";

import { resolvePackageManagerInvocation } from "./lib/release-artifact.mjs";

// What a registry install receives is the tarball `pnpm pack` writes, so this reads that file's
// member list instead of a hand-built list or `pnpm pack`'s own report: the generated model bundle
// is git-ignored, and only the tarball proves the `files` entry really packed it.

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDir, "..");
const tarballArg = process.argv[2];

const shippedFiles = [
  "LICENSE",
  "README.md",
  "THIRD_PARTY_NOTICES.md",
  "dist/rpc.js",
  "dist/server.js",
  "dist/shared.js",
  "dist/tui.js",
  "gui/init.js",
  "gui/lib/model.bundle.js",
  "gui/plugin.toml",
];
const shippedDirectories = ["gui/features", "gui/icons", "gui/lib"];
const unshipped = [
  "gui/package.json",
  "gui/tsconfig.json",
  "scripts/verify-package-contents.mjs",
  "src/server.ts",
  "test/psychoscript/rpc.test.ts",
  "types/opencode/opencode.d.ts",
];

function cString(header, start, end) {
  const text = header.toString("utf8", start, end);
  const nul = text.indexOf("\u0000");
  return nul === -1 ? text : text.slice(0, nul);
}

/** The members of a `.tgz`, in order: ustar headers, plus the two ways a long name travels. */
async function readTarballMembers(tarballPath) {
  const archive = gunzipSync(await readFile(tarballPath));
  const members = [];
  let offset = 0;
  let pendingName;
  while (offset + 512 <= archive.length) {
    const header = archive.subarray(offset, offset + 512);
    const rawName = cString(header, 0, 100);
    if (rawName === "") break;
    const size = Number.parseInt(cString(header, 124, 136).trim() || "0", 8);
    const type = cString(header, 156, 157) || "0";
    const body = archive.subarray(offset + 512, offset + 512 + size);
    const prefix = cString(header, 345, 500);
    offset += 512 + Math.ceil(size / 512) * 512;

    if (type === "L") {
      pendingName = cString(body, 0, body.length);
      continue;
    }
    if (type === "x" || type === "g") {
      const record = /\bpath=([^\n]*)\n/u.exec(body.toString("utf8"));
      if (type === "x" && record !== null) pendingName = record[1];
      continue;
    }
    if (type === "5" || (type !== "0" && type !== "\u0000")) continue;
    members.push(pendingName ?? (prefix === "" ? rawName : `${prefix}/${rawName}`));
    pendingName = undefined;
  }
  return members;
}

/** Packs the package as a registry install would, `prepack` included, so the bundle is there. */
async function packTarball() {
  const workspace = await mkdtemp(path.join(tmpdir(), "opencode-bastion-pack-"));
  const pnpm = resolvePackageManagerInvocation("pnpm");
  const result = spawnSync(pnpm.command, [...pnpm.args, "pack", "--pack-destination", workspace], {
    cwd: repoRoot,
    encoding: "utf8",
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    if (result.stdout) process.stdout.write(result.stdout);
    if (result.stderr) process.stderr.write(result.stderr);
    throw new Error(`pnpm pack exited with code ${result.status ?? 1}.`);
  }
  const tarballs = (await readdir(workspace)).filter((file) => file.endsWith(".tgz"));
  if (tarballs.length !== 1) {
    throw new Error(`Expected exactly one packed tarball; found ${tarballs.length}.`);
  }
  return { workspace, tarballPath: path.join(workspace, tarballs[0]) };
}

// npm always packs the manifest, so `files` neither names it nor needs to.
const implicitMembers = new Set(["package.json"]);

function ships(relative, files) {
  return (
    implicitMembers.has(relative) ||
    files.some((entry) => relative === entry || relative.startsWith(`${entry}/`))
  );
}

const packageJson = JSON.parse(await readFile(path.join(repoRoot, "package.json"), "utf8"));
const problems = [];
const packed = tarballArg === undefined ? await packTarball() : undefined;
const tarballPath = packed ? packed.tarballPath : path.resolve(repoRoot, tarballArg);

try {
  const members = (await readTarballMembers(tarballPath)).map((member) =>
    member.replace(/^package\//u, ""),
  );

  for (const file of shippedFiles) {
    if (!members.includes(file)) problems.push(`missing from the tarball: ${file}`);
  }
  for (const directory of shippedDirectories) {
    if (!members.some((member) => member.startsWith(`${directory}/`))) {
      problems.push(`missing from the tarball: ${directory}/`);
    }
  }
  for (const file of unshipped) {
    if (members.includes(file)) problems.push(`must not be in the tarball: ${file}`);
  }
  for (const member of members) {
    if (member.endsWith(".map")) problems.push(`source map in the tarball: ${member}`);
    if (!ships(member, packageJson.files ?? [])) {
      problems.push(`in the tarball but not in package.json files: ${member}`);
    }
  }
  for (const entry of packageJson.files ?? []) {
    if (!members.some((member) => member === entry || member.startsWith(`${entry}/`))) {
      problems.push(`package.json files names nothing that packed: ${entry}`);
    }
  }

  const expectedExports = {
    ".": "./dist/server.js",
    "./rpc": "./dist/rpc.js",
    "./tui": "./dist/tui.js",
    "./gui-experimental": "./gui/plugin.toml",
  };
  for (const [subpath, target] of Object.entries(expectedExports)) {
    if (packageJson.exports?.[subpath] !== target) {
      problems.push(`exports["${subpath}"] must be "${target}"`);
    }
  }
  if (packageJson.peerDependencies?.["@opencode/plugin"] !== ">=2.6.0") {
    problems.push('peerDependencies["@opencode/plugin"] must be ">=2.6.0"');
  }
  if (packageJson.engines?.node !== ">=22.18.0") {
    problems.push('engines.node must be ">=22.18.0"');
  }

  const readme = await readFile(path.join(repoRoot, "README.md"), "utf8");
  // The demo animation is a 7.18 MB WebP served from raw.githubusercontent.com; it must never be
  // pulled into the package by a local image reference.
  if (!readme.includes("agent-fleet.webp"))
    problems.push("README.md must reference agent-fleet.webp");
  if (readme.includes("agent-fleet.gif"))
    problems.push("README.md must not reference agent-fleet.gif");

  const limit = 1024 * 1024;
  const tarballSize = (await stat(tarballPath)).size;
  if (tarballSize >= limit) {
    problems.push(`the tarball is ${tarballSize} bytes; the limit is ${limit} bytes (1 MiB)`);
  }

  if (problems.length > 0) {
    console.error("npm package does not match what it ships:");
    for (const problem of problems) console.error(`- ${problem}`);
    process.exit(1);
  }

  console.log(
    `npm contents verified: ${members.length} files, ${tarballSize} bytes; the bundle, the plugin folder and the four dist/*.js packed, no sources or dev files.`,
  );
} finally {
  if (packed) await rm(packed.workspace, { recursive: true, force: true });
}
