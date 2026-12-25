import { createRequire } from "node:module";

import { afterEach, describe, expect, it } from "vitest";

import { beams, frameHarness, type FrameHarness, type FrameLoop } from "./frame-harness";

const require = createRequire(import.meta.url);

interface Member {
  readonly id: string;
  readonly inView: boolean;
  readonly activity: string | undefined;
}

interface TickerView {
  readonly leaving: string | undefined;
  readonly inY: number;
  readonly inOpacity: number;
  readonly outY: number;
  readonly outOpacity: number;
}

interface ContentMotion {
  readonly sync: (input: {
    readonly family: string;
    readonly reduced: boolean;
    readonly members: readonly Member[];
  }) => void;
  readonly ticker: (id: string) => TickerView | undefined;
  readonly version: (id: string) => string;
  readonly reset: () => void;
}

// SAFETY: gui/lib/fleet/content-motion.js is a plain CommonJS view module.
const contentModule = require("../../../gui/lib/fleet/content-motion.js") as {
  readonly TICKER_SHIFT: number;
  readonly createContentMotion: (deps: { readonly motion: FrameLoop }) => ContentMotion;
};

let current: FrameHarness | undefined;

afterEach(() => {
  current?.dispose();
  current = undefined;
});

function setup() {
  const host = frameHarness();
  current = host;
  const content = contentModule.createContentMotion({ motion: host.loop });
  const show = (
    activity: string | undefined,
    options: Readonly<{ reduced?: boolean; inView?: boolean; family?: string }> = {},
  ) => {
    content.sync({
      family: options.family ?? "family-a",
      reduced: options.reduced ?? false,
      members: [{ id: "a", inView: options.inView ?? true, activity }],
    });
  };
  return { host, content, show };
}

describe("the activity ticker", () => {
  it("slides the new line in from below and the old one out upward", async () => {
    const { host, content, show } = setup();
    show("Reading file.ts");
    expect(content.ticker("a")).toBeUndefined();
    expect(content.version("a")).toBe("");

    show("Running Shell");
    expect(content.ticker("a")).toEqual({
      leaving: "Reading file.ts",
      inY: contentModule.TICKER_SHIFT,
      inOpacity: 0,
      outY: 0,
      outOpacity: 1,
    });
    expect(content.version("a")).not.toBe("");

    await host.run(100);
    const half = content.ticker("a");
    expect(half?.inY).toBeGreaterThan(0);
    expect(half?.inY).toBeLessThan(contentModule.TICKER_SHIFT);
    expect(half?.outY).toBeLessThan(0);

    // The old line is gone at 180 ms, the new one lands at 220 ms.
    await host.run(90);
    expect(content.ticker("a")?.outOpacity).toBe(0);
    expect(content.ticker("a")?.inOpacity).toBeLessThan(1);
    await host.run(beams.TICKER_MS);
    expect(content.ticker("a")).toBeUndefined();
    expect(content.version("a")).toBe("");
    expect(host.loop.active()).toBe(false);
    expect(host.pendingFrames()).toBe(0);
  });

  it("keeps one leaving line when the words change again mid-slide", async () => {
    const { host, content, show } = setup();
    show("Reading file.ts");
    show("Running Shell");
    await host.run(100);
    const before = content.ticker("a");
    show("Writing response…");
    expect(content.ticker("a")).toEqual(before);
    await host.run(beams.TICKER_MS);
    expect(content.ticker("a")).toBeUndefined();
  });

  it.each([
    ["text that only grew", "Reading", "Reading file.ts"],
    ["text that only shrank", "Reading file.ts", "Reading"],
  ])("updates %s in place", (_name, from, to) => {
    const { host, content, show } = setup();
    show(from);
    show(to);
    expect(content.ticker("a")).toBeUndefined();
    expect(host.loop.active()).toBe(false);
  });

  it.each([
    ["an activity that appears", undefined, "Starting…", undefined],
    ["an activity that ends", "Running Shell", undefined, "Running Shell"],
  ])("slides %s", (_name, from, to, leaving) => {
    const { content, show } = setup();
    show(from);
    show(to);
    expect(content.ticker("a")?.leaving).toBe(leaving);
  });

  it.each([
    ["reduced motion", { reduced: true }],
    ["a row out of view", { inView: false }],
    ["another family", { family: "family-b" }],
  ])("does not slide under %s", (_name, options) => {
    const { host, content, show } = setup();
    show("Reading file.ts");
    show("Running Shell", options);
    expect(content.ticker("a")).toBeUndefined();
    expect(host.loop.active()).toBe(false);
    expect(host.pendingFrames()).toBe(0);
  });

  it("starts from a fresh baseline after a reset", () => {
    const { host, content, show } = setup();
    show("Reading file.ts");
    show("Running Shell");
    content.reset();
    expect(content.ticker("a")).toBeUndefined();
    show("Writing response…");
    expect(content.ticker("a")).toBeUndefined();
    expect(host.loop.active()).toBe(false);
  });
});
