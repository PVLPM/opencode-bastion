import { describe, expect, it } from "vitest";

import { checkUiProps } from "./ui-contract";

describe("the fake ui's contract guard", () => {
  it("rejects a property the contract does not declare for the node kind", () => {
    expect(() => checkUiProps("box", { bg: "surface-1" })).toThrow('ui.box: unknown prop "bg"');
    expect(() => checkUiProps("box", { fill: "surface-1" })).not.toThrow();
  });
});
