import type { MessageListInput, SessionMessagesResponse } from "@opencode/client/promise";
import { describe, expect, it, vi } from "vitest";

import { createUsageHistory } from "../../../../src/modules/agent-fleet/tui/usage-history";
import { makeAssistant, makeTokens, makeUser } from "../fixtures";

const turn = (id: string, at: number) =>
  makeAssistant({ id, created: at, completed: at + 5, tokens: makeTokens({ input: at }) });

const ids = (messages: readonly { readonly id: string }[]) => messages.map((entry) => entry.id);

describe("createUsageHistory", () => {
  it("pages to the start and puts the older usage before the loaded page", async () => {
    const newest: SessionMessagesResponse = {
      data: [turn("d", 40), turn("c", 30)],
      cursor: { next: "second" },
    };
    const oldest: SessionMessagesResponse = {
      data: [turn("b", 20), makeUser(10), turn("a", 5)],
      cursor: { next: null },
    };
    const list = vi.fn(async (input: MessageListInput) =>
      input.cursor === "second" ? oldest : newest,
    );
    const history = createUsageHistory(list, () => undefined);
    const loaded = [turn("d", 40)];
    expect(history.merge("ses", loaded)).toBe(loaded);

    await Promise.all([history.load("ses"), history.load("ses")]);

    expect(ids(history.merge("ses", loaded))).toStrictEqual(["a", "b", "c", "d"]);
    expect(history.merge("ses", loaded).at(-1)).toBe(loaded[0]);
    expect(list.mock.calls.map(([input]) => input)).toStrictEqual([
      { sessionID: "ses", limit: 200, order: "desc" },
      { sessionID: "ses", limit: 200, cursor: "second" },
    ]);
  });

  it("keeps no content and leaves an open turn to the store", async () => {
    const open = makeAssistant({ id: "open", created: 40 });
    const history = createUsageHistory(
      async () => ({ data: [open, turn("a", 5)], cursor: {} }),
      () => undefined,
    );
    await history.load("ses");
    const held = history.merge("ses", []);
    expect(ids(held)).toStrictEqual(["a"]);
    expect(held[0]).toMatchObject({ content: [], tokens: makeTokens({ input: 5 }) });
  });

  it("reads only what is new on the next walk", async () => {
    const answers: SessionMessagesResponse[] = [
      { data: [turn("b", 20), turn("a", 5)], cursor: {} },
      { data: [turn("c", 30), turn("b", 20)], cursor: { next: "older" } },
    ];
    const list = vi.fn(async () => answers.shift() ?? { data: [], cursor: {} });
    const history = createUsageHistory(list, () => undefined);
    await history.load("ses");
    await history.load("ses");
    expect(ids(history.merge("ses", []))).toStrictEqual(["a", "b", "c"]);
    expect(list).toHaveBeenCalledTimes(2);
  });

  it("holds nothing from a walk that failed midway, logs it, and starts over", async () => {
    const log = vi.fn();
    let offline = true;
    const history = createUsageHistory(async (input) => {
      if (input.cursor === undefined) return { data: [turn("b", 20)], cursor: { next: "older" } };
      if (offline) throw new Error("offline");
      return { data: [turn("a", 5)], cursor: {} };
    }, log);
    await history.load("ses");
    expect(history.merge("ses", [])).toStrictEqual([]);
    expect(log).toHaveBeenCalledWith("[bastion] TUI usage history failed", expect.any(Error));

    offline = false;
    await history.load("ses");
    expect(ids(history.merge("ses", []))).toStrictEqual(["a", "b"]);
  });
});
