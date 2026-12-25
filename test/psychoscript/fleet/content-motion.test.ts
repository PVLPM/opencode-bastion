import { createRequire } from "node:module";

import { afterEach, describe, expect, it } from "vitest";

import { beams, frameHarness, type FrameHarness, type FrameLoop } from "./frame-harness";
import { ofKind, recordingUi, texts, type Node, type UiSurface } from "./panel-harness";

const require = createRequire(import.meta.url);

interface Member {
  readonly id: string;
  readonly inView: boolean;
  readonly activity: string | undefined;
  readonly tokens?: string | undefined;
  readonly cost?: string | undefined;
}

interface TickerView {
  readonly leaving: string | undefined;
  readonly inY: number;
  readonly inOpacity: number;
  readonly outY: number;
  readonly outOpacity: number;
}

interface Reel {
  readonly chars: readonly string[];
  readonly at: number;
}

interface ContentMotion {
  readonly sync: (input: {
    readonly family: string;
    readonly reduced: boolean;
    readonly members: readonly Member[];
  }) => void;
  readonly ticker: (id: string) => TickerView | undefined;
  readonly reels: (id: string, field: "tokens" | "cost") => ReadonlyMap<number, Reel>;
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

describe("the rolling figures", () => {
  function figures() {
    const made = setup();
    const show = (
      tokens: string | undefined,
      options: Readonly<{ reduced?: boolean; inView?: boolean }> = {},
    ) => {
      made.content.sync({
        family: "family-a",
        reduced: options.reduced ?? false,
        members: [{ id: "a", inView: options.inView ?? true, activity: undefined, tokens }],
      });
    };
    /** The rolling cells by their place from the end. */
    const rolling = () => Object.fromEntries(made.content.reels("a", "tokens"));
    return { ...made, show, rolling };
  }

  it.each([
    ["only the changed digit", "12.4k tok", "12.8k tok", { 6: ["4", "8"] }],
    ["every changed digit", "$1.29", "$1.34", { 1: ["9", "4"], 2: ["2", "3"] }],
    ["a figure growing a suffix", "999 tok", "1.0k tok", { 6: ["9", "0"] }],
    [
      "a figure growing a digit",
      "$9.99",
      "$10.00",
      { 1: ["9", "0"], 2: ["9", "0"], 4: ["9", "0"] },
    ],
  ])("rolls %s", (_name, from, to, cells) => {
    const { show, rolling } = figures();
    show(from);
    show(to);
    expect(rolling()).toEqual(
      Object.fromEntries(Object.entries(cells).map(([place, chars]) => [place, { chars, at: 0 }])),
    );
  });

  it("rolls over 440 ms and leaves the loop idle", async () => {
    const { host, content, show, rolling } = figures();
    show("12.4k tok");
    show("12.8k tok");
    expect(content.version("a")).not.toBe("");
    await host.run(200);
    const half = rolling()[6]?.at ?? 0;
    expect(half).toBeGreaterThan(0);
    expect(half).toBeLessThan(1);
    await host.run(beams.ROLL_MS - 200);
    expect(rolling()).toEqual({});
    expect(content.version("a")).toBe("");
    expect(host.loop.active()).toBe(false);
    expect(host.pendingFrames()).toBe(0);
  });

  it("continues from where the digit is when the value changes mid-roll", async () => {
    const { host, show, rolling } = figures();
    show("12.4k tok");
    show("12.8k tok");
    await host.run(100);
    const before = rolling()[6]?.at ?? 0;
    show("12.9k tok");
    expect(rolling()[6]).toEqual({ chars: ["4", "8", "9"], at: before });
    await host.run(beams.ROLL_MS);
    expect(rolling()).toEqual({});
  });

  it("never holds more than the two digits in the window and the target", async () => {
    const { host, show, rolling } = figures();
    show("$0.00");
    for (let step = 1; step <= 9; step += 1) {
      show(`$0.0${step}`);
      await host.run(20);
      expect(rolling()[1]?.chars.length).toBeLessThanOrEqual(3);
      expect(rolling()[1]?.chars.at(-1)).toBe(String(step));
    }
  });

  it.each([
    ["first sight", undefined, "12 tok", {}],
    ["a value that appears", "", "12 tok", {}],
    ["an unchanged value", "12 tok", "12 tok", {}],
    ["reduced motion", "12 tok", "13 tok", { reduced: true }],
    ["a row out of view", "12 tok", "13 tok", { inView: false }],
  ])("rolls nothing on %s", (_name, from, to, options) => {
    const { host, content, show, rolling } = figures();
    if (from !== undefined) show(from === "" ? undefined : from);
    show(to, options);
    expect(rolling()).toEqual({});
    expect(content.version("a")).toBe("");
    expect(host.loop.active()).toBe(false);
  });
});

describe("the rolling text", () => {
  // SAFETY: gui/lib/fleet/rolling.js is a plain CommonJS view module.
  const { rollingText } = require("../../../gui/lib/fleet/rolling.js") as {
    readonly rollingText: (
      ui: UiSurface,
      figure: Readonly<{
        key: string;
        text: string;
        reels: ReadonlyMap<number, Reel>;
        color: string;
        help: string;
      }>,
    ) => Node;
  };

  function draw(reels: ReadonlyMap<number, Reel>): Node {
    return rollingText(recordingUi().ui, {
      key: "tokens",
      text: "13 tok",
      reels,
      color: "text-muted",
      help: "Tokens",
    });
  }

  it("is named by its whole text, with one fixed cell per digit", () => {
    const drawn = draw(new Map());
    expect(drawn.props["label"]).toBe("13 tok");
    expect(drawn.props["help"]).toBe("Tokens");
    expect(drawn.children.map((child) => [child.props["key"], texts(child)])).toEqual([
      ["d6", ["1"]],
      ["d5", ["3"]],
      ["s4", ["\u00a0tok"]],
    ]);
    for (const text of ofKind(drawn, "text")) {
      expect(text.props["tabular"]).toBe(true);
      expect(text.props["role"]).toBe("none");
    }
  });

  it("clips the rolling digit to its own box and moves only that reel", () => {
    const drawn = draw(new Map([[5, { chars: ["2", "3"], at: 0.5 }]]));
    const [still, rolled] = drawn.children;
    expect(ofKind(still ?? null, "col")).toEqual([]);
    expect(rolled?.props["clip"]).toBe(true);
    expect(rolled?.props["h"]).toBe(15);
    const [reel] = ofKind(rolled ?? null, "col");
    expect(reel?.props["pin"]).toEqual({ left: 0, top: -7.5 });
    expect(texts(reel ?? null)).toEqual(["2", "3"]);
    // The in-flow digit keeps the cell its width, unseen while the reel covers it.
    expect(rolled?.children[0]?.props["opacity"]).toBe(0);
  });
});
