import { describe, expect, it } from "vitest";

import type {
  BreakdownGroup,
  BreakdownRow,
} from "../../../../src/modules/resource-monitor/model/breakdown";
import {
  DETAILS_HINTS,
  DETAILS_MIN_WIDTH,
  DETAILS_WIDTH,
  detailsLines,
  detailsWidth,
  detailsWindow,
  groupLine,
  rowLine,
  stepSelection,
  stops,
} from "../../../../src/modules/resource-monitor/model/details-lines";

const desktop: BreakdownRow = {
  key: "desktop:10",
  label: "OpenCode.exe · pid 10",
  depth: 0,
  guides: [],
  last: true,
  remote: false,
  cpu: "1%",
  memory: "300 MB",
};

const runtime: BreakdownRow = {
  key: "runtime:20",
  label: "Server + JS plugins (shared runtime)",
  detail: "hindsight",
  depth: 1,
  guides: [false],
  last: true,
  remote: false,
  cpu: "5.3%",
  memory: "156 MB",
};

const opencode: BreakdownGroup = {
  id: "opencode",
  label: "OpenCode",
  cpu: "6.3%",
  memory: "456 MB",
  empty: false,
  rows: [desktop, runtime],
};

const shared: BreakdownGroup = {
  id: "shared",
  label: "Shared services",
  cpu: "—",
  memory: "—",
  empty: true,
  rows: [],
};

const remote: BreakdownRow = {
  key: "remote:docs",
  label: "docs",
  depth: 0,
  guides: [],
  last: true,
  remote: true,
  cpu: "—",
  memory: "—",
};

const mcp: BreakdownGroup = {
  id: "mcp",
  label: "MCP servers",
  cpu: "0%",
  memory: "0 B",
  empty: false,
  rows: [remote],
};

describe("details lines", () => {
  it("puts every number in the same fixed columns on every line", () => {
    const postgres: BreakdownRow = {
      key: "postgres:4120",
      label: "postgres.exe · pid 4120",
      depth: 1,
      guides: [false],
      last: true,
      remote: false,
      cpu: "0 B",
      memory: "456 MB",
    };
    const lines = [
      groupLine(opencode, false, false),
      groupLine(shared, false, false),
      rowLine(desktop),
      rowLine(postgres),
    ];
    for (const line of lines) expect(line).toHaveLength(DETAILS_WIDTH);
    const memoryColumn = lines.map((line) => line.slice(-10));
    expect(memoryColumn).toEqual(["    456 MB", "         —", "    300 MB", "    456 MB"]);
  });

  it("keeps the group's disclosure while the selection sits in the mark column", () => {
    expect(groupLine(opencode, true, true).slice(0, 4)).toBe("› ▾ ");
    expect(groupLine(opencode, true, true)).toContain("▾");
    expect(groupLine(opencode, true, false).slice(0, 4)).toBe("› ▸ ");
    expect(groupLine(opencode, false, true).slice(0, 4)).toBe("  ▾ ");
    expect(groupLine(opencode, false, false).slice(0, 4)).toBe("  ▸ ");
    expect(rowLine(desktop, true)).toMatch(/^› /);
  });

  it("draws each disclosure glyph as one cell, so the columns never shift", () => {
    const open = groupLine(opencode, false, true);
    const closed = groupLine(opencode, false, false);
    expect(open).toHaveLength(closed.length);
    expect(open.slice(2, 4)).toBe("▾ ");
    expect(closed.slice(2, 4)).toBe("▸ ");
  });

  it("widens the label column with the dialog, never the numbers", () => {
    const terminal = detailsWidth(120);
    expect(terminal).toBeGreaterThan(DETAILS_WIDTH);
    const line = groupLine(opencode, false, true, terminal);
    expect(line).toHaveLength(terminal);
    expect(line.slice(-18)).toBe(groupLine(opencode, false, true).slice(-18));
    // A narrow dialog keeps every line inside its width, at the floor.
    expect(detailsWidth(40)).toBe(DETAILS_MIN_WIDTH);
    expect(rowLine(runtime, false, 50)).toHaveLength(50);
  });

  it("keeps the pid when a long label has to be cut", () => {
    const worker: BreakdownRow = {
      key: "worker:4120",
      label: "Hindsight PostgreSQL worker · pid 4120",
      depth: 0,
      guides: [],
      last: true,
      remote: false,
      cpu: "0%",
      memory: "456 MB",
    };
    const line = rowLine(worker, false, 50);
    expect(line).toHaveLength(50);
    expect(line).toContain("… · pid 4120");
    expect(line).toContain("456 MB");
  });

  it("gives an empty group no disclosure at all", () => {
    const line = groupLine(shared, false, false);
    expect(line.slice(2, 4)).toBe("  ");
    expect(line).toContain("—");
    expect(line).not.toContain("0 B");
  });

  it("indents a child row under its parent", () => {
    const parent = rowLine(desktop);
    const child = rowLine(runtime);
    expect(child.indexOf(runtime.label)).toBe(parent.indexOf(desktop.label) + 2);
  });

  it("indents a two-level child by four cells under its group", () => {
    const grandchild: BreakdownRow = {
      key: "grandchild",
      label: "grandchild",
      depth: 2,
      guides: [true, false],
      last: false,
      remote: false,
      cpu: "0%",
      memory: "1 MB",
    };
    expect(rowLine(grandchild).indexOf("grandchild")).toBe(
      rowLine(desktop).indexOf(desktop.label) + 4,
    );
  });

  it("puts remote where a remote row's numbers would be", () => {
    const line = rowLine(remote);
    expect(line).toHaveLength(DETAILS_WIDTH);
    expect(line.slice(-18)).toBe(`${" ".repeat(12)}remote`);
    expect(line).not.toContain("—");
  });

  it("caps the indent at six levels", () => {
    const deep: BreakdownRow = {
      key: "deep",
      label: "deep",
      depth: 9,
      guides: [true, true, true, true, true, true, true, true, true],
      last: false,
      remote: false,
      cpu: "0%",
      memory: "1 MB",
    };
    const line = rowLine(deep);
    expect(line.indexOf("deep")).toBe(16);
    expect(line).toHaveLength(DETAILS_WIDTH);
  });

  it("expands only the groups the user opened and adds their detail line", () => {
    const lines = detailsLines([opencode, shared, mcp], new Set(["opencode"]), { group: "mcp" });
    expect(lines).toHaveLength(6);
    expect(lines[0]).toContain("OpenCode");
    expect(lines[1]).toContain("OpenCode.exe · pid 10");
    expect(lines[2]).toContain("Server + JS plugins");
    expect(lines[3]?.trim()).toBe("hindsight");
    expect(lines[4]).toBe(groupLine(shared, false, false));
    expect(lines[5]).toContain("MCP servers");
    expect(detailsLines([opencode, shared, mcp], new Set(), undefined)).toHaveLength(3);
  });

  it("leaves a list that already fits untouched", () => {
    expect(detailsWindow([opencode, shared, mcp], new Set(), undefined, 14)).toEqual(
      detailsLines([opencode, shared, mcp], new Set(), undefined),
    );
  });

  it("keeps the selected group inside a fixed window and marks the cut edges", () => {
    const rows = Array.from({ length: 40 }, (_, index) => ({
      key: `row:${index}`,
      label: `row ${index}`,
      depth: 0,
      guides: [],
      last: true,
      remote: false,
      cpu: "0%",
      memory: "1 MB",
    }));
    const big: BreakdownGroup = { ...opencode, rows };
    const groups = [big, shared, mcp];

    const top = detailsWindow(groups, new Set(["opencode"]), { group: "opencode" }, 14);
    expect(top).toHaveLength(14);
    expect(top[0]).toContain("OpenCode");
    expect(top[13]).toBe("  …");

    const bottom = detailsWindow(groups, new Set(["opencode"]), { group: "shared" }, 14);
    expect(bottom).toHaveLength(14);
    expect(bottom[0]).toBe("  …");
    expect(bottom.some((line) => line.startsWith("› ") && line.includes("Shared services"))).toBe(
      true,
    );
  });

  it("falls back to the first non-empty group when nothing is selected", () => {
    const rows = Array.from({ length: 40 }, (_, index) => ({
      key: `row:${index}`,
      label: `row ${index}`,
      depth: 0,
      guides: [],
      last: true,
      remote: false,
      cpu: "0%",
      memory: "1 MB",
    }));
    const big: BreakdownGroup = { ...opencode, rows };
    const lines = detailsWindow([shared, big, mcp], new Set(["opencode"]), undefined, 14);
    expect(lines[1]).toContain("OpenCode");
    expect(lines[0]).toContain("Shared services");
  });

  it("steps from a group into its rows and on to the next group", () => {
    const list = stops([opencode, shared, mcp], new Set(["opencode"]));
    expect(list.map((stop) => [stop.group, stop.row])).toEqual([
      ["opencode", undefined],
      ["opencode", 0],
      ["opencode", 1],
      ["mcp", undefined],
    ]);
    const first = stepSelection(list, list[0], 1);
    expect(first).toEqual({ group: "opencode", row: 0 });
    const second = stepSelection(list, first, 1);
    expect(second).toEqual({ group: "opencode", row: 1 });
    const third = stepSelection(list, second, 1);
    expect(third).toEqual({ group: "mcp" });
    // Both ends clamp instead of wrapping or leaving the list.
    expect(stepSelection(list, third, 1)).toEqual({ group: "mcp" });
    expect(stepSelection(list, undefined, 1)).toEqual({ group: "opencode" });
  });

  it("marks the selected row, not its group", () => {
    const lines = detailsLines([opencode, shared, mcp], new Set(["opencode"]), {
      group: "opencode",
      row: 1,
    });
    expect(lines[0]?.slice(0, 4)).toBe("  ▾ ");
    expect(lines[1]?.startsWith("  ")).toBe(true);
    expect(lines[2]?.startsWith("› ")).toBe(true);
    expect(lines[2]).toContain("Server + JS plugins");
  });

  it("follows a selected row deep in a long group", () => {
    const rows = Array.from({ length: 40 }, (_, index) => ({
      key: `row:${index}`,
      label: `row ${index}`,
      depth: 0,
      guides: [],
      last: true,
      remote: false,
      cpu: "0%",
      memory: "1 MB",
    }));
    const big: BreakdownGroup = { ...opencode, rows };
    const window = detailsWindow(
      [big, shared, mcp],
      new Set(["opencode"]),
      { group: "opencode", row: 30 },
      14,
    );
    expect(window).toHaveLength(14);
    expect(window[0]).toBe("  …");
    expect(window.some((line) => line.startsWith("› ") && line.includes("row 30"))).toBe(true);
  });

  it("names the keys in the hints line", () => {
    expect(DETAILS_HINTS).toBe("↑/↓ select · space expand/collapse · a all groups");
  });
});
