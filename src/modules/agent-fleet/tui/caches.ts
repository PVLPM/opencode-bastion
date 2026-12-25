import type {
  FileDiffInfo,
  MessageListInput,
  SessionMessagesResponse,
} from "@opencode/client/promise";

import type { SessionDiffRange } from "../data/fleet-view";
import { createLineRefresh, type LineRefresh } from "../data/line-refresh";
import type { PriceTable } from "../model/pricing";
import { createFirstUserMessages, type FirstUserMessages } from "./first-user";
import { createUsageHistory, type UsageHistory } from "./usage-history";

/** The host calls the TUI panel needs; `ctx.client` satisfies it. */
export interface TuiFleetClient {
  readonly session: {
    readonly diff: (input: SessionDiffRange) => Promise<readonly FileDiffInfo[]>;
  };
  readonly message: {
    readonly list: (input: MessageListInput) => Promise<SessionMessagesResponse>;
  };
}

export interface TuiFleetCaches {
  readonly lineRefresh: LineRefresh;
  readonly firstUser: FirstUserMessages;
  readonly usageHistory: UsageHistory;
  readonly fetchPrices: () => Promise<PriceTable>;
}

/**
 * The queries that outlive a panel mount. Reopening the panel must not refetch
 * a session's diff, its first prompt, its older usage or the price catalog.
 */
export function createTuiFleetCaches(
  client: TuiFleetClient,
  fetchPrices: () => Promise<PriceTable>,
  log: (message: string, cause: unknown) => void,
): TuiFleetCaches {
  let prices: Promise<PriceTable> | undefined;
  return {
    lineRefresh: createLineRefresh((input) => client.session.diff(input)),
    firstUser: createFirstUserMessages((input) => client.message.list(input), log),
    usageHistory: createUsageHistory((input) => client.message.list(input), log),
    fetchPrices() {
      prices ??= fetchPrices().catch((cause) => {
        prices = undefined;
        throw cause;
      });
      return prices;
    },
  };
}
