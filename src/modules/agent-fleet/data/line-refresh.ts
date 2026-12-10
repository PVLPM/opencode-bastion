import type { FileDiffInfo, SessionInfo, SessionMessageInfo } from "@opencode/client/promise";
import { createEffect, createSignal, onCleanup, type Accessor } from "solid-js";

import { latestLineRange, sumLines } from "../model/lines";
import type { PriceTable } from "../model/pricing";
import type { LineStats } from "../model/types";
import {
  createFleetViews,
  createPriceTable,
  withLine,
  type FleetReadData,
  type FleetReadInput,
  type FleetViews,
  type LineMap,
  type SessionDiffRange,
} from "./fleet-view";

interface LineRefreshRequest {
  /** The caller's scope and session identity; the cache key. */
  readonly key: string;
  readonly sessionID: string;
  readonly messages: readonly SessionMessageInfo[];
  /** The session's first user message when the loaded page may not hold it. */
  readonly from?: string | undefined;
  /** True while the host still holds older pages; ask again after they load. */
  readonly waitingForHistory: boolean;
}

export interface LineRefresh {
  readonly lines: Accessor<LineMap>;
  /** Drops every cached range and ignores requests still in flight. */
  reset(): void;
  /** Asks for a session's whole-session diff when its completed range is new. */
  refresh(request: LineRefreshRequest): void;
}

/**
 * One session-diff cache shared by the parts: the range is the session's first
 * and newest completed turn, asked once per range and dropped when a newer
 * completed turn or the routed family changes.
 */
export function createLineRefresh(
  diff: (input: SessionDiffRange) => Promise<readonly FileDiffInfo[]>,
): LineRefresh {
  const [lines, setLines] = createSignal<LineMap>(new Map());
  const keys = new Map<string, string>();
  const requests = new Map<string, number>();
  let sequence = 0;
  let activation = 0;
  let disposed = false;

  onCleanup(() => {
    disposed = true;
  });

  function setLine(key: string, value: LineStats | undefined): void {
    setLines((current) => withLine(current, key, value));
  }

  function reset(): void {
    activation += 1;
    keys.clear();
    requests.clear();
    setLines(new Map());
  }

  function refresh(request: LineRefreshRequest): void {
    if (request.waitingForHistory) return;
    const range = latestLineRange(request.messages, request.from);
    if (range === undefined) {
      const hadKey = keys.delete(request.key);
      requests.delete(request.key);
      if (hadKey) setLine(request.key, undefined);
      return;
    }
    const rangeKey = `${range.at}\n${range.from}\n${range.to}`;
    if (keys.get(request.key) === rangeKey) return;
    keys.set(request.key, rangeKey);
    sequence += 1;
    const sequenceAtRequest = sequence;
    requests.set(request.key, sequenceAtRequest);
    const startedAt = activation;
    void diff({ sessionID: request.sessionID, from: range.from, to: range.to }).then(
      (files) => {
        if (
          disposed ||
          activation !== startedAt ||
          requests.get(request.key) !== sequenceAtRequest
        ) {
          return;
        }
        requests.delete(request.key);
        setLine(request.key, sumLines(files));
      },
      () => {
        if (
          disposed ||
          activation !== startedAt ||
          requests.get(request.key) !== sequenceAtRequest
        ) {
          return;
        }
        requests.delete(request.key);
        setLine(request.key, undefined);
      },
    );
  }

  return { lines, reset, refresh };
}

/** The part of a family the line refresh reads. */
interface LineRefreshFamily {
  readonly scope: string;
  readonly root: SessionInfo;
  readonly children: readonly SessionInfo[];
  readonly data: Pick<FleetReadData, "session">;
  readonly waitingForHistory: (sessionID: string) => boolean;
  /** Absent when the part's store already starts at the session's own first prompt. */
  readonly firstUserMessage?: (sessionID: string) => string | undefined;
}

/** One pass over the family: the orchestrator and its direct children. */
function refreshFamilyLines(refresh: LineRefresh, family: LineRefreshFamily): void {
  for (const info of [family.root, ...family.children]) {
    refresh.refresh({
      key: `${family.scope}\n${info.id}`,
      sessionID: info.id,
      messages: family.data.session.message.list(info.id),
      from: family.firstUserMessage?.(info.id),
      waitingForHistory: family.waitingForHistory(info.id),
    });
  }
}

/** The views and the line refresh every part assembles the same way. */
export function createFleetPart<Family extends Omit<FleetReadInput, "prices"> & LineRefreshFamily>(
  family: Accessor<Family | undefined>,
  fetchPrices: () => Promise<PriceTable>,
  refresh: LineRefresh,
): FleetViews {
  const prices = createPriceTable(family, fetchPrices);
  const views = createFleetViews(family, prices);
  createEffect(() => {
    const current = family();
    if (current === undefined) return;
    refreshFamilyLines(refresh, current);
  });
  return views;
}
