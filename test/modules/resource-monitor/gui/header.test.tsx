import { readFileSync } from "node:fs";

import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { ResourceSource } from "../../../../src/modules/resource-monitor/client";
import { ResourceHeader } from "../../../../src/modules/resource-monitor/gui/header";
import type {
  ComponentRow,
  ResourceSample,
} from "../../../../src/modules/resource-monitor/model/types";
import { uiStub } from "./ui-stub";

const styles = readFileSync("src/modules/resource-monitor/gui/styles.css", "utf8");

const MB = 1024 * 1024;

const rows: readonly ComponentRow[] = [
  {
    key: "desktop:10",
    group: "opencode",
    label: "OpenCode.exe · pid 10",
    depth: 0,
    cpuPct: 1,
    memory: 300 * MB,
  },
  {
    key: "runtime:20",
    group: "opencode",
    label: "Server + JS plugins (shared runtime)",
    detail: "opencode-bastion, superpowers, oh-my-opencode-slim",
    depth: 1,
    cpuPct: 2,
    memory: 100 * MB,
  },
  {
    key: "calls:30",
    group: "mcp",
    label: "postgres.exe · pid 30",
    depth: 0,
    cpuPct: 0.5,
    memory: 50 * MB,
  },
  {
    key: "remote:calls",
    group: "mcp",
    label: "calls",
    remote: true,
    depth: 0,
  },
];

const sample: ResourceSample = {
  time: 0,
  groups: [
    { id: "opencode", cpuPct: 3, memory: 400 * MB, processes: 2 },
    { id: "harness", memory: 0, processes: 0 },
    { id: "mcp", cpuPct: 0.5, memory: 50 * MB, processes: 2 },
    { id: "shared", memory: 0, processes: 0 },
    { id: "unattributed", memory: 0, processes: 0 },
  ],
  system: { usedMemory: 1, totalMemory: 2 },
  rows,
};

interface SourceOptions {
  readonly value: ResourceSample | undefined;
  readonly connected?: boolean;
  readonly history?: readonly ResourceSample[];
}

function source(options: SourceOptions): ResourceSource {
  const [sampleValue] = createSignal(options.value);
  const [history] = createSignal(
    options.history ?? (options.value === undefined ? [] : [options.value]),
  );
  const [connected] = createSignal(options.connected ?? true);
  return { sample: sampleValue, history, connected };
}

let dispose: (() => void) | undefined;
beforeEach(() => {
  window.localStorage.clear();
});
afterEach(() => {
  dispose?.();
  dispose = undefined;
  document.body.innerHTML = "";
});

function liveSource(initial: ResourceSample) {
  const [value, setSample] = createSignal<ResourceSample | undefined>(initial);
  const [connected] = createSignal(true);
  const history = (): readonly ResourceSample[] => {
    const current = value();
    return current === undefined ? [] : [current];
  };
  return {
    source: { sample: value, history, connected } satisfies ResourceSource,
    setSample,
  };
}

function mount(options: SourceOptions, compact = false) {
  const host = document.createElement("div");
  document.body.append(host);
  dispose = render(
    () => <ResourceHeader source={source(options)} compact={compact} ui={uiStub} />,
    host,
  );
  return host;
}

function open(host: HTMLElement): void {
  host
    .querySelector(".bn-rm__button")
    ?.dispatchEvent(new PointerEvent("pointerenter", { bubbles: true }));
}

function click(element: Element | null | undefined): void {
  if (!(element instanceof HTMLElement)) throw new Error("missing element");
  element.click();
}

function popover(host: HTMLElement): HTMLElement {
  const element = host.querySelector<HTMLElement>(".bn-rm__popover");
  if (element === null) throw new Error("popover is closed");
  return element;
}

describe("ResourceHeader", () => {
  it("renders nothing before the first sample", () => {
    expect(mount({ value: undefined }).querySelector(".bn-rm")).toBeNull();
  });

  it("pairs an icon with each value and shows only CPU when compact", () => {
    const full = mount({ value: sample });
    expect(full.textContent).toContain("3.5%");
    expect(full.textContent).toContain("450 MB");
    expect(full.querySelectorAll(".bn-rm__icon")).toHaveLength(2);
    dispose?.();
    dispose = undefined;
    const compact = mount({ value: sample }, true);
    expect(compact.querySelectorAll(".bn-rm__icon")).toHaveLength(1);
    expect(compact.textContent).toContain("3.5%");
    expect(compact.textContent).not.toContain("450 MB");
  });

  it("stacks two labelled charts over one shared 60 s axis", async () => {
    const host = mount({ value: sample });
    open(host);
    await Promise.resolve();
    const charts = [...popover(host).querySelectorAll(".bn-rm__chart")];
    expect(charts.map((chart) => chart.getAttribute("aria-label"))).toEqual([
      "CPU over the last 60 seconds, peak 3.5%",
      "RAM over the last 60 seconds, peak 450 MB",
    ]);
    const scales = [...popover(host).querySelectorAll(".bn-rm__scale")].map((scale) =>
      [...scale.querySelectorAll("span")].map((span) => span.textContent),
    );
    expect(scales).toEqual([
      ["peak 3.5%", "0"],
      ["peak 450 MB", "0"],
    ]);
    const axis = [...popover(host).querySelectorAll(".bn-rm__axis span")].map(
      (span) => span.textContent,
    );
    expect(axis).toEqual(["60s", "now"]);
  });

  it("draws a flat baseline and a zero peak when no sample has CPU", async () => {
    const flat: ResourceSample = {
      time: 0,
      groups: [{ id: "opencode", memory: 1024, processes: 1 }],
      system: { usedMemory: 1, totalMemory: 2 },
    };
    const host = mount({ value: flat });
    open(host);
    await Promise.resolve();
    expect(popover(host).querySelector(".bn-rm__scale span")?.textContent).toBe("peak 0%");
    const cpuChart = popover(host).querySelectorAll(".bn-rm__chart")[0];
    const paths = [...(cpuChart?.querySelectorAll("path.bn-rm__line") ?? [])];
    expect(paths).toHaveLength(1);
    expect(paths[0]?.getAttribute("d")).toBe("M 0 34 L 200 34");
  });

  it("keeps every group collapsed with its subtotal until its chevron is used", async () => {
    const host = mount({ value: sample });
    open(host);
    await Promise.resolve();
    const [opencode, harness] = [...popover(host).querySelectorAll(".bn-rm__group")];
    expect(popover(host).querySelector(".bn-rm__rows")).toBeNull();
    expect(opencode?.getAttribute("aria-expanded")).toBe("false");
    expect(opencode?.textContent).toContain("OpenCode");
    expect(opencode?.textContent).toContain("400 MB");
    expect(harness?.textContent).toContain("—");
    expect(harness?.hasAttribute("disabled")).toBe(true);

    click(opencode);
    await Promise.resolve();
    expect(opencode?.getAttribute("aria-expanded")).toBe("true");
    const labels = [...popover(host).querySelectorAll(".bn-rm__row-label")].map(
      (label) => label.textContent,
    );
    expect(labels).toEqual(["OpenCode.exe · pid 10", "Server + JS plugins (shared runtime)"]);
    expect(popover(host).querySelector(".bn-rm__row-detail")?.textContent).toBe(
      "opencode-bastion, superpowers, oh-my-opencode-slim",
    );
    expect(window.localStorage.getItem("bn.resource-monitor.groups")).toBe("opencode");
  });

  it("draws the pid of a process row as secondary text", async () => {
    const host = mount({ value: sample });
    open(host);
    await Promise.resolve();
    click(popover(host).querySelectorAll(".bn-rm__group")[0]);
    await Promise.resolve();
    const [process, runtime] = [...popover(host).querySelectorAll(".bn-rm__row-label")];
    expect(process?.querySelector(".bn-rm__pid")?.textContent).toBe(" · pid 10");
    expect(process?.textContent).toBe("OpenCode.exe · pid 10");
    expect(runtime?.querySelector(".bn-rm__pid")).toBeNull();
  });

  it("keeps group, row and tooltip-trigger elements mounted across samples", async () => {
    const live = liveSource(sample);
    const host = document.createElement("div");
    document.body.append(host);
    dispose = render(
      () => <ResourceHeader source={live.source} compact={false} ui={uiStub} />,
      host,
    );
    open(host);
    await Promise.resolve();
    const group = popover(host).querySelectorAll(".bn-rm__group")[0];
    click(group);
    await Promise.resolve();
    const row = popover(host).querySelector(".bn-rm__row");
    // The host tooltip wraps the detail in a trigger element and keeps its open
    // state there; remounting that element on every sample closes it again.
    const trigger = popover(host).querySelector(".bn-rm__row-detail")?.parentElement;

    const next: ResourceSample = {
      ...sample,
      time: 1,
      groups: sample.groups.map((entry) => ({
        ...entry,
        cpuPct: (entry.cpuPct ?? 0) + 0.1,
      })),
      rows: rows.map((entry) => {
        const line = { ...entry, cpuPct: (entry.cpuPct ?? 0) + 0.1 };
        return entry.memory === undefined ? line : { ...line, memory: entry.memory + MB };
      }),
    };
    live.setSample(next);
    await Promise.resolve();

    expect(popover(host).querySelectorAll(".bn-rm__group")[0]).toBe(group);
    expect(popover(host).querySelector(".bn-rm__row")).toBe(row);
    expect(popover(host).querySelector(".bn-rm__row-detail")?.parentElement).toBe(trigger);
  });

  it("wraps the whole plugin list in a viewport-bounded tooltip", async () => {
    const host = mount({ value: sample });
    open(host);
    await Promise.resolve();
    click(popover(host).querySelectorAll(".bn-rm__group")[0]);
    await Promise.resolve();
    const detail = popover(host).querySelector(".bn-rm__row-detail");
    const tip = detail?.parentElement?.querySelector(".bn-rm__tip");
    expect(tip?.textContent).toBe("opencode-bastion, superpowers, oh-my-opencode-slim");
    expect(styles).toMatch(
      /\.bn-rm__tip\s*\{[^}]*max-width:\s*min\(320px,\s*calc\(100vw - 24px\)\)/u,
    );
    expect(styles).toMatch(/\.bn-rm__tip\s*\{[^}]*white-space:\s*normal/u);
    expect(styles).toMatch(/\.bn-rm__tip\s*\{[^}]*overflow-wrap:\s*anywhere/u);
  });

  it("opens a group that has only remote rows, with its subtotal still a dash", async () => {
    const remoteOnly: ResourceSample = {
      time: 0,
      groups: [
        { id: "opencode", memory: 0, processes: 0 },
        { id: "harness", memory: 0, processes: 0 },
        { id: "mcp", memory: 0, processes: 0 },
        { id: "shared", memory: 0, processes: 0 },
        { id: "unattributed", memory: 0, processes: 0 },
      ],
      system: { usedMemory: 1, totalMemory: 2 },
      rows: [
        {
          key: "remote:docs",
          group: "mcp",
          label: "docs",
          remote: true,
          depth: 0,
        },
      ],
    };
    const host = mount({ value: remoteOnly });
    open(host);
    await Promise.resolve();
    const groups = [...popover(host).querySelectorAll(".bn-rm__group")];
    const mcp = groups[2];
    expect(mcp?.hasAttribute("disabled")).toBe(false);
    expect(mcp?.textContent).toContain("—");
    click(mcp);
    await Promise.resolve();
    expect(mcp?.getAttribute("aria-expanded")).toBe("true");
    expect(popover(host).querySelector(".bn-rm__row-label")?.textContent).toBe("docs");
    const row = popover(host).querySelector(".bn-rm__row");
    expect(row?.querySelector(".bn-rm__remote")?.textContent).toBe("remote");
    expect(row?.querySelectorAll(".bn-rm__num")).toHaveLength(0);
  });

  it("draws a rail column per level with a branch at the last child", async () => {
    const tree: ResourceSample = {
      ...sample,
      rows: [
        { key: "a", group: "opencode", label: "a.exe · pid 1", depth: 0, memory: 400 * MB },
        { key: "b", group: "opencode", label: "b.exe · pid 2", depth: 1, memory: 300 * MB },
        { key: "c", group: "opencode", label: "c.exe · pid 3", depth: 2, memory: 200 * MB },
        { key: "d", group: "opencode", label: "d.exe · pid 4", depth: 2, memory: 100 * MB },
        { key: "e", group: "opencode", label: "e.exe · pid 5", depth: 1, memory: 50 * MB },
        { key: "f", group: "opencode", label: "f.exe · pid 6", depth: 0, memory: 20 * MB },
      ],
    };
    const host = mount({ value: tree });
    open(host);
    await Promise.resolve();
    click(popover(host).querySelectorAll(".bn-rm__group")[0]);
    await Promise.resolve();
    const rows = [...popover(host).querySelectorAll<HTMLElement>(".bn-rm__row")];
    expect(rows.map((row) => row.querySelectorAll(".bn-rm__rail-col").length)).toEqual([
      0, 1, 2, 2, 1, 0,
    ]);
    const [, first, middle, last, only] = rows;
    expect(first?.querySelector(".bn-rm__rail-branch--last")).toBeNull();
    expect(first?.querySelector(".bn-rm__rail-branch")).not.toBeNull();
    expect(middle?.querySelectorAll(".bn-rm__rail-line")).toHaveLength(1);
    expect(middle?.querySelector(".bn-rm__rail-branch--last")).toBeNull();
    expect(last?.querySelectorAll(".bn-rm__rail-line")).toHaveLength(1);
    expect(last?.querySelector(".bn-rm__rail-branch--last")).not.toBeNull();
    expect(only?.querySelector(".bn-rm__rail-branch--last")).not.toBeNull();
  });

  it("does not continue the root's sibling rail under a child", async () => {
    const roots: ResourceSample = {
      ...sample,
      rows: [
        { key: "a", group: "opencode", label: "a.exe · pid 1", depth: 0, memory: 400 * MB },
        { key: "b", group: "opencode", label: "b.exe · pid 2", depth: 1, memory: 300 * MB },
        { key: "c", group: "opencode", label: "c.exe · pid 3", depth: 2, memory: 200 * MB },
        { key: "d", group: "opencode", label: "d.exe · pid 4", depth: 0, memory: 100 * MB },
      ],
    };
    const host = mount({ value: roots });
    open(host);
    await Promise.resolve();
    click(popover(host).querySelectorAll(".bn-rm__group")[0]);
    await Promise.resolve();
    const rows = [...popover(host).querySelectorAll<HTMLElement>(".bn-rm__row")];
    const child = rows[2];
    expect(child?.querySelectorAll(".bn-rm__rail-col")).toHaveLength(2);
    expect(child?.querySelectorAll(".bn-rm__rail-line")).toHaveLength(0);
    expect(child?.querySelector(".bn-rm__rail-branch--last")).not.toBeNull();
  });

  it("caps the rail at six columns and names the depth in the title", async () => {
    const deep: ResourceSample = {
      ...sample,
      rows: [
        {
          key: "deep:1",
          group: "opencode",
          label: "deep.exe · pid 1",
          depth: 9,
          cpuPct: 0,
          memory: 1024,
        },
      ],
    };
    const host = mount({ value: deep });
    open(host);
    await Promise.resolve();
    click(popover(host).querySelectorAll(".bn-rm__group")[0]);
    await Promise.resolve();
    const row = popover(host).querySelector<HTMLElement>(".bn-rm__row");
    expect(row?.querySelectorAll(".bn-rm__rail-col")).toHaveLength(6);
    expect(row?.style.paddingLeft).toBe("");
    expect(row?.querySelector(".bn-rm__row-label")?.getAttribute("title")).toBe(
      "deep.exe · pid 1 · depth 9",
    );
  });

  it("hides the Unattributed group while it has no rows", async () => {
    const host = mount({ value: sample });
    open(host);
    await Promise.resolve();
    const labels = [...popover(host).querySelectorAll(".bn-rm__group-label")].map(
      (label) => label.textContent,
    );
    expect(labels).toEqual(["OpenCode", "Agent harnesses", "MCP servers", "Shared services"]);
  });

  it("lists the Unattributed group once it has rows", async () => {
    const withStray: ResourceSample = {
      ...sample,
      groups: sample.groups.map((group) =>
        group.id === "unattributed" ? { id: group.id, memory: MB, processes: 1 } : group,
      ),
      rows: [
        ...rows,
        {
          key: "stray:99",
          group: "unattributed",
          label: "stray.exe · pid 99",
          depth: 0,
          memory: MB,
        },
      ],
    };
    const host = mount({ value: withStray });
    open(host);
    await Promise.resolve();
    const groups = [...popover(host).querySelectorAll(".bn-rm__group")];
    expect(groups).toHaveLength(5);
    const unattributed = groups[4];
    expect(unattributed?.textContent).toContain("Unattributed");
    expect(unattributed?.hasAttribute("disabled")).toBe(false);
    click(unattributed);
    await Promise.resolve();
    expect(popover(host).querySelector(".bn-rm__row-label")?.textContent).toBe(
      "stray.exe · pid 99",
    );
  });

  it("points no aria-controls at a row list that is closed", async () => {
    const host = mount({ value: sample });
    open(host);
    await Promise.resolve();
    const groups = [...popover(host).querySelectorAll(".bn-rm__group")];
    expect(groups.length).toBeGreaterThan(0);
    for (const button of groups) expect(button.hasAttribute("aria-controls")).toBe(false);
  });

  it("remembers the expanded groups on this device", async () => {
    window.localStorage.setItem("bn.resource-monitor.groups", "mcp");
    const host = mount({ value: sample });
    open(host);
    await Promise.resolve();
    const labels = [...popover(host).querySelectorAll(".bn-rm__row-label")].map(
      (label) => label.textContent,
    );
    expect(labels).toContain("calls");
    expect(popover(host).querySelectorAll(".bn-rm__rows")).toHaveLength(1);
  });

  it("expands and collapses every group from one header button", async () => {
    const host = mount({ value: sample });
    open(host);
    await Promise.resolve();
    const button = popover(host).querySelector(".bn-rm__icon-button");
    expect(button?.getAttribute("aria-label")).toBe("Expand all groups");

    click(button);
    await Promise.resolve();
    expect(popover(host).querySelectorAll(".bn-rm__rows")).toHaveLength(2);
    expect(button?.getAttribute("aria-label")).toBe("Collapse all groups");
    expect(window.localStorage.getItem("bn.resource-monitor.groups")).toBe("opencode,mcp");

    click(button);
    await Promise.resolve();
    expect(popover(host).querySelectorAll(".bn-rm__rows")).toHaveLength(0);
    expect(window.localStorage.getItem("bn.resource-monitor.groups")).toBe("");
  });

  it("renders dashes instead of frozen numbers while the stream is stale", () => {
    const host = mount({ value: sample, connected: false });
    const text = host.textContent ?? "";
    expect(text).toContain("—");
    expect(text).not.toContain("3.5%");
    expect(text).not.toContain("450 MB");
  });
});
