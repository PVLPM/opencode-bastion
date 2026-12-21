// A recording stand-in for `require("@opencode/ui")`. It keeps every node a render built, in
// creation order, so a test asserts what a page drew from a settings state without a DOM and
// without mocking a module: the real render runs against this instead of the host's nodes.

import { checkUiProps } from "./ui-contract";

type Handler = (...args: never[]) => void;

type PropValue = string | number | boolean | undefined | Handler;

/** What a render passed as a node's props: the host's style and own fields, as they arrived. */
export type Props = Readonly<Record<string, PropValue>>;

export interface Node {
  readonly kind: string;
  readonly props: Props;
  readonly children: ReadonlyArray<Node>;
  /** A `text` node's words; undefined for every other node. */
  readonly content: string | undefined;
}

/** The slice of the host's `ui` module `gui/features/settings-page.js` draws with. */
export interface UiSurface {
  readonly col: (props: Props, children?: ReadonlyArray<Node>) => Node;
  readonly settingsList: (props: Props, rows: ReadonlyArray<Node>) => Node;
  readonly settingsRow: (props: Props, control?: Node) => Node;
  readonly switch: (props: Props) => Node;
  readonly text: (content: string, props?: Props) => Node;
}

interface RecordedUi {
  readonly ui: UiSurface;
  readonly tree: () => ReadonlyArray<Node>;
}

export function recordingUi(): RecordedUi {
  const created: Node[] = [];
  const held = new Set<Node>();

  function record(
    kind: string,
    props: Props,
    children: ReadonlyArray<Node>,
    content?: string,
  ): Node {
    checkUiProps(kind, props);
    for (const child of children) held.add(child);
    const made: Node = { kind, props, children, content };
    created.push(made);
    return made;
  }

  return {
    // The roots: every other node is held by one of them.
    tree: () => created.filter((node) => !held.has(node)),
    ui: {
      col: (props, children = []) => record("col", props, children),
      settingsList: (props, rows = []) => record("settingsList", props, rows),
      settingsRow: (props, control) =>
        record("settingsRow", props, control === undefined ? [] : [control]),
      switch: (props) => record("switch", props, []),
      text: (content, props = {}) => record("text", props, [], content),
    },
  };
}

/** Every node of one kind in a recorded tree, in creation order. */
export function nodesOfKind(tree: ReadonlyArray<Node>, kind: string): Node[] {
  const found: Node[] = [];
  for (const node of tree) {
    if (node.kind === kind) found.push(node);
    found.push(...nodesOfKind(node.children, kind));
  }
  return found;
}
