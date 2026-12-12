import { describe, expect, it } from "vitest";

import { latestLineRange } from "../../../../src/modules/agent-fleet/model/lines";
import { makeAssistant, makeUser } from "../fixtures";

describe("latestLineRange", () => {
  it("starts at the oldest loaded prompt when the host gave no anchor", () => {
    const messages = [
      makeUser(10),
      makeAssistant({ created: 20, completed: 30 }),
      makeUser(40),
      makeAssistant({ created: 50, completed: 60 }),
    ];
    expect(latestLineRange(messages)).toStrictEqual({
      from: "msg-user-10",
      to: "msg-user-40",
      at: 60,
    });
  });

  it("uses the session's first prompt when the loaded page starts mid-history", () => {
    const messages = [makeUser(40), makeAssistant({ created: 50, completed: 60 })];
    expect(latestLineRange(messages, "msg-user-10")).toStrictEqual({
      from: "msg-user-10",
      to: "msg-user-40",
      at: 60,
    });
  });

  it("still needs a completed turn for the end of the range", () => {
    expect(latestLineRange([makeUser(40)], "msg-user-10")).toBeUndefined();
  });
});
