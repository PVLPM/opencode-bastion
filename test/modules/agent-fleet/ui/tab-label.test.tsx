import { render } from "solid-js/web";
import { afterEach, describe, expect, it } from "vitest";

import { TabLabel } from "../../../../src/modules/agent-fleet/gui/tab-label";

afterEach(() => {
  document.body.innerHTML = "";
});

function mount(name: string): HTMLElement {
  const host = document.createElement("div");
  document.body.append(host);
  render(() => <TabLabel name={name} />, host);
  return host;
}

describe("TabLabel", () => {
  it("inlines the plugin logo at 16px as a decoration", () => {
    const img = mount("Agent Fleet").querySelector("img");
    expect(img?.getAttribute("src")?.startsWith("data:image/png;base64,")).toBe(true);
    expect(img?.getAttribute("width")).toBe("16");
    expect(img?.getAttribute("alt")).toBe("");
  });

  it("gives the logo its own box, because the tab is host chrome outside the panel", () => {
    const style = mount("Agent Fleet").querySelector("img")?.style;
    expect(style?.getPropertyValue("border-radius")).toBe("3px");
    expect(style?.getPropertyValue("margin-inline-end")).toBe("5px");
  });

  it("keeps the tab name as the label's text", () => {
    expect(mount("Agent Fleet").textContent).toBe("Agent Fleet");
  });
});
