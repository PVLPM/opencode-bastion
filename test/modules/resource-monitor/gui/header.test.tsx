import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { afterEach, describe, expect, it } from "vitest";

import type { ResourceSource } from "../../../../src/modules/resource-monitor/client";
import { ResourceHeader } from "../../../../src/modules/resource-monitor/gui/header";
import type {
  ResourceSample,
  ServerLink,
} from "../../../../src/modules/resource-monitor/model/types";

const sample: ResourceSample = {
  time: 0,
  groups: [
    { id: "opencode", cpuPct: 6.25, memory: 512 * 1024 * 1024, processes: 2 },
    { id: "harness", memory: 0, processes: 0 },
    { id: "mcp", memory: 0, processes: 0 },
    { id: "shared", memory: 0, processes: 0 },
    { id: "unattributed", memory: 0, processes: 0 },
  ],
  system: { usedMemory: 1, totalMemory: 2 },
};

interface SourceOptions {
  readonly value: ResourceSample | undefined;
  readonly links?: readonly ServerLink[];
  readonly connected?: boolean;
}

function source(options: SourceOptions): ResourceSource {
  const [sampleValue] = createSignal(options.value);
  const [history] = createSignal(options.value === undefined ? [] : [options.value]);
  const [links] = createSignal<readonly ServerLink[]>(options.links ?? []);
  const [connected] = createSignal(options.connected ?? true);
  return { sample: sampleValue, history, links, connected };
}

let dispose: (() => void) | undefined;
afterEach(() => {
  dispose?.();
  dispose = undefined;
  document.body.innerHTML = "";
});

function mount(options: SourceOptions, compact: boolean) {
  const host = document.createElement("div");
  document.body.append(host);
  dispose = render(() => <ResourceHeader source={source(options)} compact={compact} />, host);
  return host;
}

function open(host: HTMLElement): void {
  host.querySelector("button")?.dispatchEvent(new PointerEvent("pointerenter", { bubbles: true }));
}

describe("ResourceHeader", () => {
  it("renders nothing before the first sample", () => {
    expect(mount({ value: undefined }, false).querySelector(".bn-rm")).toBeNull();
  });

  it("shows CPU and RAM in the full form and only CPU when compact", () => {
    const full = mount({ value: sample }, false);
    expect(full.textContent).toContain("6.3%");
    expect(full.textContent).toContain("512 MB");
    dispose?.();
    dispose = undefined;
    const compact = mount({ value: sample }, true);
    expect(compact.textContent).toContain("6.3%");
    expect(compact.textContent).not.toContain("512 MB");
  });

  it("opens the chart on hover and closes on Escape", async () => {
    const host = mount({ value: sample }, false);
    const button = host.querySelector("button");
    expect(button?.getAttribute("aria-expanded")).toBe("false");
    open(host);
    await Promise.resolve();
    expect(button?.getAttribute("aria-expanded")).toBe("true");
    expect(host.querySelector(".bn-rm__popover")).not.toBeNull();
    expect(host.querySelector(".bn-rm__peak")?.textContent).toBe("peak 6.3%");
    expect(host.querySelector(".bn-rm__chart")?.getAttribute("aria-label")).toBe(
      "CPU over the last 60 seconds, peak 6.3%",
    );
    button?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await Promise.resolve();
    expect(button?.getAttribute("aria-expanded")).toBe("false");
  });

  it("draws the flat baseline and labels a zero peak", async () => {
    const noCpu: ResourceSample = {
      time: 0,
      groups: [{ id: "opencode", memory: 1024, processes: 1 }],
      system: { usedMemory: 1, totalMemory: 2 },
    };
    const host = mount({ value: noCpu }, false);
    open(host);
    await Promise.resolve();
    expect(host.querySelector(".bn-rm__peak")?.textContent).toBe("peak 0%");
    const paths = [...host.querySelectorAll(".bn-rm__chart path")];
    expect(paths).toHaveLength(1);
    expect(paths[0]?.getAttribute("d")).toBe("M 0 48 L 220 48");
  });

  it("marks the shared group and says a remote endpoint has no local CPU or RAM", async () => {
    const host = mount(
      {
        value: sample,
        links: [{ name: "docs", source: "mcp", state: "remote" }],
      },
      false,
    );
    open(host);
    await Promise.resolve();
    expect(host.querySelector(".bn-rm__popover")?.textContent).toContain("Shared services");
    expect(host.querySelector(".bn-rm__popover")?.textContent).toContain("docs: no local CPU/RAM");
  });

  it("renders dashes instead of frozen numbers while the stream is stale", () => {
    const host = mount({ value: sample, connected: false }, false);
    const text = host.textContent ?? "";
    expect(text).toContain("—");
    expect(text).not.toContain("6.3%");
    expect(text).not.toContain("512 MB");
  });
});
