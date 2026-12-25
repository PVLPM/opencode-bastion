// The `ui.*` properties the vendored contract declares, per node kind, read from
// types/opencode's declaration files with TypeScript's compiler API. The recording fakes call
// checkUiProps for every node they build: the host stops drawing a whole panel over one property
// it does not know, and TypeScript cannot catch it when a shared frozen style carries the
// property, since excess-property checks do not apply to a variable.
//
// The derivation runs once per contract version: its result is cached in the OS temp folder,
// keyed by the contract files' content hash, so each test file and each later run reads a small
// JSON file instead of starting the compiler again.

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  isIdentifier,
  isIndexSignatureDeclaration,
  isInterfaceDeclaration,
  isMethodSignatureDeclaration,
  isPropertySignatureDeclaration,
  isTypeReferenceNode,
} from "typescript/unstable/ast";
import type { InterfaceDeclaration, Node, SourceFile } from "typescript/unstable/ast";
import { API } from "typescript/unstable/sync";

interface KindContract {
  /** The contract interface the kind's props resolve to, for the error message. */
  readonly type: string;
  /** Every property name it and its base interfaces declare; "*" when an index signature is open. */
  readonly props: ReadonlySet<string>;
}

interface UiContracts {
  readonly kinds: ReadonlyMap<string, KindContract>;
}

interface StoredKind {
  readonly type: string;
  readonly props: ReadonlyArray<string>;
}

interface StoredContracts {
  readonly kinds: Readonly<Record<string, StoredKind>>;
}

const CONTRACT_FILES: ReadonlyArray<string> = [
  "../../types/opencode/opencode.d.ts",
  "../../types/opencode/ui.d.ts",
].map((file) => fileURLToPath(new URL(file, import.meta.url)));

let derived: UiContracts | undefined;

/**
 * Throws when a props object carries a property the contract does not declare for `kind`. Pass
 * each object a fake `ui` received separately (a frozen style, then a node's own props): the host
 * decodes them one by one, so a name is only valid if the kind declares it.
 */
export function checkUiProps<Value, Group extends Readonly<Record<string, Value>>>(
  kind: string,
  ...groups: ReadonlyArray<Group | undefined>
): void {
  const allowed = contract().kinds.get(kind);
  if (allowed === undefined) throw new Error(`ui.${kind}: the contract declares no such node kind`);
  for (const group of groups) {
    if (group === undefined) continue;
    for (const prop of Object.keys(group)) {
      if (allowed.props.has("*") || allowed.props.has(prop)) continue;
      throw new Error(
        `ui.${kind}: unknown prop "${prop}"; ${allowed.type} declares no such property`,
      );
    }
  }
}

function contract(): UiContracts {
  derived ??= stored() ?? derive();
  return derived;
}

/** A cache file keyed by what the contract files say, so an edited contract never reads stale. */
function cacheFile(): string {
  const hash = createHash("sha256");
  for (const file of CONTRACT_FILES) hash.update(readFileSync(file));
  return path.join(tmpdir(), "opencode-bastion-ui-contract", `v1-${hash.digest("hex")}.json`);
}

function stored(): UiContracts | undefined {
  const file = cacheFile();
  if (!existsSync(file)) return undefined;
  try {
    return decode(JSON.parse(readFileSync(file, "utf8")) as StoredContracts);
  } catch {
    // A truncated or hand-edited cache file is derived again, never a test failure.
    return undefined;
  }
}

function persist(contracts: UiContracts): void {
  const file = cacheFile();
  mkdirSync(path.dirname(file), { recursive: true });
  // Concurrent test files may write the same content at once; a reader that sees a partial
  // file derives it again, so no lock is needed.
  writeFileSync(file, JSON.stringify(encode(contracts)), "utf8");
}

function encode(contracts: UiContracts): StoredContracts {
  const kinds: Record<string, StoredKind> = {};
  contracts.kinds.forEach((value, kind) => {
    kinds[kind] = { type: value.type, props: [...value.props] };
  });
  return { kinds };
}

function decode(contracts: StoredContracts): UiContracts {
  const kinds = new Map<string, KindContract>();
  for (const [kind, value] of Object.entries(contracts.kinds)) {
    kinds.set(kind, { type: value.type, props: new Set(value.props) });
  }
  return { kinds };
}

function derive(): UiContracts {
  const api = new API();
  try {
    const snapshot = api.updateSnapshot({ openFiles: [...CONTRACT_FILES] });
    try {
      const sources: SourceFile[] = [];
      for (const file of CONTRACT_FILES) {
        const source = snapshot.getDefaultProjectForFile(file)?.program.getSourceFile(file);
        if (source === undefined) throw new Error(`the contract file ${file} did not load`);
        sources.push(source);
      }
      const contracts = read(sources);
      persist(contracts);
      return contracts;
    } finally {
      snapshot.dispose();
    }
  } finally {
    api.close();
  }
}

function read(sources: ReadonlyArray<SourceFile>): UiContracts {
  const interfaces = new Map<string, InterfaceDeclaration>();
  for (const source of sources) {
    source.forEachChild((node) => {
      if (isInterfaceDeclaration(node)) interfaces.set(node.name.text, node);
    });
  }
  const library = interfaces.get("UiLibrary");
  if (library === undefined) throw new Error("the contract declares no UiLibrary");

  const kinds = new Map<string, KindContract>();
  for (const member of library.members) {
    if (!isMethodSignatureDeclaration(member)) continue;
    const kind = nameOf(member.name);
    if (kind === undefined) continue;
    const types = new Set<string>();
    for (const parameter of member.parameters) propTypes(parameter.type, interfaces, types);
    if (types.size === 0) continue;
    kinds.set(kind, { type: [...types].join(" | "), props: propertiesOf(types, interfaces) });
  }
  return { kinds };
}

/** Collects the `Ui*Props` interfaces a constructor signature names, children types aside. */
function propTypes(
  node: Node | undefined,
  interfaces: ReadonlyMap<string, InterfaceDeclaration>,
  into: Set<string>,
): void {
  if (node === undefined) return;
  if (isTypeReferenceNode(node)) {
    const name = nameOf(node.typeName);
    if (name !== undefined && isPropsInterface(name, interfaces)) into.add(name);
  }
  node.forEachChild((child) => propTypes(child, interfaces, into));
}

function isPropsInterface(
  name: string,
  interfaces: ReadonlyMap<string, InterfaceDeclaration>,
): boolean {
  return name.startsWith("Ui") && name.endsWith("Props") && interfaces.has(name);
}

/** Every property of the named interfaces and, resolved by hand, of the interfaces they extend. */
function propertiesOf(
  types: ReadonlySet<string>,
  interfaces: ReadonlyMap<string, InterfaceDeclaration>,
): ReadonlySet<string> {
  const props = new Set<string>();
  const seen = new Set<string>();
  for (const type of types) collectProps(type, interfaces, props, seen);
  return props;
}

function collectProps(
  name: string,
  interfaces: ReadonlyMap<string, InterfaceDeclaration>,
  into: Set<string>,
  seen: Set<string>,
): void {
  if (seen.has(name)) return;
  seen.add(name);
  const declaration = interfaces.get(name);
  if (declaration === undefined) return;
  for (const member of declaration.members) {
    if (isIndexSignatureDeclaration(member)) {
      into.add("*");
      continue;
    }
    if (!isPropertySignatureDeclaration(member) && !isMethodSignatureDeclaration(member)) continue;
    const prop = nameOf(member.name);
    if (prop !== undefined) into.add(prop);
  }
  for (const clause of declaration.heritageClauses ?? []) {
    for (const parent of clause.types) {
      const parentName = nameOf(parent.expression);
      if (parentName !== undefined) collectProps(parentName, interfaces, into, seen);
    }
  }
}

function nameOf(name: Node): string | undefined {
  return isIdentifier(name) ? name.text : undefined;
}
