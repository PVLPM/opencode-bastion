import { describe, expect, it, vi } from "vitest";

import { createFirstUserMessages } from "../../../../src/modules/agent-fleet/tui/first-user";
import { makeUser } from "../fixtures";

describe("createFirstUserMessages", () => {
  it("asks the host once, ascending, for the session's first user message", async () => {
    const list = vi.fn(async () => ({ data: [makeUser(10)], cursor: {} }));
    const first = createFirstUserMessages(list, () => undefined);
    expect(first.waiting("ses-root")).toBe(true);

    await expect(first.resolve("ses-root")).resolves.toBe("msg-user-10");
    expect(first.get("ses-root")).toBe("msg-user-10");
    expect(first.waiting("ses-root")).toBe(false);

    await expect(first.resolve("ses-root")).resolves.toBe("msg-user-10");
    expect(list).toHaveBeenCalledTimes(1);
    expect(list).toHaveBeenCalledWith({
      sessionID: "ses-root",
      limit: 1,
      order: "asc",
      type: "user",
    });
  });

  it("resolves a session with no user message without an id", async () => {
    const first = createFirstUserMessages(
      async () => ({ data: [], cursor: {} }),
      () => undefined,
    );

    await expect(first.resolve("ses-empty")).resolves.toBeUndefined();
    expect(first.waiting("ses-empty")).toBe(false);
    expect(first.get("ses-empty")).toBeUndefined();
  });

  it("keeps waiting after a failed query, logs it, and retries on the next ask", async () => {
    const log = vi.fn();
    const list = vi.fn(async () => {
      throw new Error("offline");
    });
    const first = createFirstUserMessages(list, log);

    await expect(first.resolve("ses-root")).resolves.toBeUndefined();
    expect(first.waiting("ses-root")).toBe(true);
    expect(log).toHaveBeenCalledWith("[bastion] TUI first user message failed", expect.any(Error));

    await first.resolve("ses-root");
    expect(list).toHaveBeenCalledTimes(2);
  });
});
