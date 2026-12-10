import { describe, expect, it } from "vitest";

import type { BreakdownGroup } from "../../../../src/modules/resource-monitor/model/breakdown";
import {
  DETAILS_HINTS,
  DETAILS_MIN_WIDTH,
  DETAILS_WIDTH,
  detailsLines,
  detailsWidth,
  detailsWindow,
  groupLine,
  rowLine,
} from "../../../../src/modules/resource-monitor/model/details-lines";

const opencode: BreakdownGroup = {
  id: "opencode",
  label: "OpenCode",
  cpu: "6.3%",
  memory: "456 MB",
  empty: false,
  rows: [
    { key: "desktop:10", label: "OpenCode.exe · pid 10", depth: 0, cpu: "1%", memory: "300 MB" },
    {
      key: "runtime:20",
      label: "Server + JS plugins (shared runtime)",
      detail: "hindsight",
      depth: 1,
      cpu: "5.3%",
      memory: "156 MB",
    },
  ],
};

const shared: BreakdownGroup = {
  id: "shared",
  label: "Shared services",
  cpu: "—",
  memory: "—",
  empty: true,
  rows: [],
};

const mcp: BreakdownGroup = {
  id: "mcp",
  label: "MCP servers",
  cpu: "0%",
  memory: "0 B",
  empty: false,
  rows: [
    {
      key: "remote:docs",
      label: "docs (remote MCP): no local CPU/RAM",
      depth: 0,
      cpu: "—",
      memory: "—",
    },
  ],
};

describe("details lines", () => {
  it("puts every number in the same fixed columns on every line", () => {
    const lines = [
      groupLine(opencode, false, false),
      groupLine(shared, false, false),
      rowLine("OpenCode.exe · pid 10", "1%", "300 MB", 0),
      rowLine("postgres.exe · pid 4120", "0 B", "456 MB", 1),
    ];
    for (const line of lines) expect(line).toHaveLength(DETAILS_WIDTH);
    const memoryColumn = lines.map((line) => line.slice(-10));
    expect(memoryColumn).toEqual(["    456 MB", "         —", "    300 MB", "    456 MB"]);
  });

  it("puts one marker in the chevron's place and no second one beside it", () => {
    const selected = groupLine(opencode, true, true);
    expect(selected.slice(0, 4)).toBe("  › ");
    expect(selected).not.toContain("▾");
    expect(groupLine(opencode, false, true).slice(0, 4)).toBe("  ▾ ");
    expect(groupLine(opencode, false, false).slice(0, 4)).toBe("  ▸ ");
    expect(rowLine("OpenCode.exe · pid 10", "1%", "300 MB", 0, true)).toMatch(/^› /);
  });

  it("widens the label column with the dialog, never the numbers", () => {
    const terminal = detailsWidth(120);
    expect(terminal).toBeGreaterThan(DETAILS_WIDTH);
    const line = groupLine(opencode, false, true, terminal);
    expect(line).toHaveLength(terminal);
    expect(line.slice(-18)).toBe(groupLine(opencode, false, true).slice(-18));
    // A narrow dialog keeps every line inside its width, at the floor.
    expect(detailsWidth(40)).toBe(DETAILS_MIN_WIDTH);
    expect(
      rowLine("Server + JS plugins (shared runtime)", "5.3%", "156 MB", 1, false, 50),
    ).toHaveLength(50);
  });

  it("keeps the pid when a long label has to be cut", () => {
    const line = rowLine("Hindsight PostgreSQL worker · pid 4120", "0%", "456 MB", 0, false, 50);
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
    const parent = rowLine("desktop", "1%", "300 MB", 0);
    const child = rowLine("runtime", "5.3%", "156 MB", 1);
    expect(child.indexOf("runtime")).toBe(parent.indexOf("desktop") + 2);
  });

  it("expands only the groups the user opened and adds their detail line", () => {
    const lines = detailsLines([opencode, shared, mcp], new Set(["opencode"]), "mcp");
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
      cpu: "0%",
      memory: "1 MB",
    }));
    const big: BreakdownGroup = { ...opencode, rows };
    const groups = [big, shared, mcp];

    const top = detailsWindow(groups, new Set(["opencode"]), "opencode", 14);
    expect(top).toHaveLength(14);
    expect(top[0]).toContain("OpenCode");
    expect(top[13]).toBe("  …");

    const bottom = detailsWindow(groups, new Set(["opencode"]), "shared", 14);
    expect(bottom).toHaveLength(14);
    expect(bottom[0]).toBe("  …");
    expect(bottom.some((line) => line.startsWith("  › ") && line.includes("Shared services"))).toBe(
      true,
    );
  });

  it("falls back to the first non-empty group when nothing is selected", () => {
    const rows = Array.from({ length: 40 }, (_, index) => ({
      key: `row:${index}`,
      label: `row ${index}`,
      depth: 0,
      cpu: "0%",
      memory: "1 MB",
    }));
    const big: BreakdownGroup = { ...opencode, rows };
    const lines = detailsWindow([shared, big, mcp], new Set(["opencode"]), undefined, 14);
    expect(lines[1]).toContain("OpenCode");
    expect(lines[0]).toContain("Shared services");
  });

  it("names the keys in the hints line", () => {
    expect(DETAILS_HINTS).toBe("↑/↓ select · space expand/collapse · a all groups");
  });
});
