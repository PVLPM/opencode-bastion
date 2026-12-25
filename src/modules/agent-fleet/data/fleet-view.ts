import type { LocationRef, SessionInfo } from "@opencode/client/promise";

import { createEffect, createMemo, createSignal, onCleanup, type Accessor } from "solid-js";

import type { PriceTable } from "../model/pricing";
import type { FleetView, LanesView } from "../model/types";

import {
  type FleetReadData,
  type FleetReadInput,
  type UsageMessages,
  buildFleetRead,
  buildLanesRead,
  needsEstimate,
} from "./read";

/** The user-message ids the host's session.diff accepts as a range. */
export interface SessionDiffRange {
  readonly sessionID: string;
  readonly from?: string;
  readonly to?: string;
}

/** The read seam lives with the assembly that consumes it; the parts take it from here. */
export type { FleetReadData, FleetReadInput, LineMap } from "./read";
export { withLine } from "./read";

/** The write slice each part adds to the read slice. */
export interface FleetSyncData {
  readonly session: {
    sync(sessionID: string): Promise<void>;
    readonly message: {
      sync(sessionID: string): Promise<void>;
    };
    readonly permission: {
      sync(sessionID: string): Promise<void>;
    };
    readonly form: {
      sync(sessionID: string, location?: LocationRef): Promise<void>;
    };
  };
  readonly location: {
    readonly agent: {
      sync(location?: LocationRef): Promise<void>;
    };
    readonly model: {
      sync(location?: LocationRef): Promise<void>;
    };
    readonly provider: {
      sync(location?: LocationRef): Promise<void>;
    };
  };
}

/**
 * models.dev prices, fetched lazily the first time a loaded member carries
 * usage the host left unpriced. A failed or slow fetch simply leaves values
 * unknown.
 */
export function createPriceTable(
  family: Accessor<
    | {
        readonly root: SessionInfo;
        readonly children: readonly SessionInfo[];
        readonly descendants: readonly SessionInfo[];
        readonly data: FleetReadData;
        readonly usage?: UsageMessages | undefined;
      }
    | undefined
  >,
  fetchPrices: () => Promise<PriceTable>,
): Accessor<PriceTable | undefined> {
  const [prices, setPrices] = createSignal<PriceTable | undefined>(undefined);
  let started = false;
  let disposed = false;
  onCleanup(() => {
    disposed = true;
  });
  createEffect(() => {
    if (started) return;
    const current = family();
    if (current === undefined) return;
    const members = [current.root, ...current.children, ...current.descendants];
    if (!needsEstimate(current.data, members, current.usage)) return;
    started = true;
    void fetchPrices().then(
      (table) => {
        if (!disposed) setPrices(table);
      },
      () => undefined,
    );
  });
  return prices;
}

export interface FleetViews {
  readonly fleet: Accessor<FleetView | undefined>;
  readonly lanes: Accessor<LanesView | undefined>;
}

/** Both parts derive the same two views from their own family memo. */
export function createFleetViews<Family extends Omit<FleetReadInput, "prices">>(
  family: Accessor<Family | undefined>,
  prices: Accessor<PriceTable | undefined>,
): FleetViews {
  const fleet = createMemo<FleetView | undefined>(() => {
    const current = family();
    if (current === undefined) return undefined;
    return buildFleetRead({ ...current, prices: prices() });
  });
  const lanes = createMemo<LanesView | undefined>(() => {
    const current = family();
    const view = fleet();
    return current === undefined || view === undefined ? undefined : buildLanesRead(current, view);
  });
  return { fleet, lanes };
}
