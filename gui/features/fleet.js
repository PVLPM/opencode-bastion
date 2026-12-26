// Agent Fleet's shell in a session: the side panel that draws the routed session's family. The
// data half is `lib/fleet/`'s — `data.js` reads the family from the server, `live.js` projects
// the session events onto it, `prices.js` asks for list prices once per mount — and the bundled
// model (`lib/model.bundle.js`) derives every value the panel shows. This file only mounts those
// halves in their order, keeps the panel's presentation state, and draws the shell: the header,
// the cards, and the seam where the lanes region mounts (T5b's).
//
// Mounting (once per panel mount, in this order):
//   createFleetData(ctx, task.spawn) -> createFleetLive(ctx, data, task.defer, motion.addBeam)
//   -> data.start(), live.start() — then the panel renders from `live.fleet` only.
//
// Three rules the ports of this module have always kept, restated where they are made:
// - The one-second clock runs only while the tab is selected, the window is shown, and a member
//   is live (`lib/fleet-view/clock.js`).
// - A value the host does not report is drawn as nothing at all, never as a zero.
// - While the window is hidden the live layer still receives its events one by one, but the view
//   does not rebuild: the memo version reads the last version seen while visible, and showing the
//   window again rebuilds exactly once.
//
// Presentation state is Store-backed (`fleet.details`, `fleet.lanes`, `fleet.zoom`) with local
// mirrors for immediate rendering. The panel's own `Store` writes are read back by value, never
// awaited — a test (and the host) may or may not deliver a window its own write's `Changed`.

const { splitDeps } = require("../lib/deps");
const { attachPill } = require("../lib/fleet/attach");
const {
  DETAILS_CLOSE_MS,
  DETAILS_OPEN_MS,
  DETAILS_ROTATE_MS,
  createFrameLoop,
  createMarkLoop,
} = require("../lib/fleet/beams");
const { buildCard } = require("../lib/fleet/card");
const { createCardMotion } = require("../lib/fleet/card-motion");
const { createContentMotion } = require("../lib/fleet/content-motion");
const { rollingText } = require("../lib/fleet/rolling");
const { radarPhase } = require("../lib/fleet/radar");
const {
  CARD_GAP,
  CARD_HEIGHT,
  GROUP_HEIGHT,
  childRow,
  groupRow,
  heldRail,
  rootRow,
  wireLayout,
} = require("../lib/fleet/connections");
const { createFleetData } = require("../lib/fleet/data");
const { createFleetLive } = require("../lib/fleet/live");
const { createFleetPrices } = require("../lib/fleet/prices");
const { DEFAULT_LANES_HEIGHT, createLanesRegion } = require("../lib/fleet/lanes");
const { createTipController } = require("../lib/fleet/tip");
const { createRpc } = require("../lib/rpc");
const { createVersionGate } = require("../lib/memo-version");
const { createRecovery } = require("../lib/recover");
const {
  DEFAULT_DETAIL_ZOOM,
  buildFleetRead,
  buildLanesRead,
  formatMoney,
  formatTokenMetric,
  isTicking,
  latestLineRange,
  sumLines,
} = require("../lib/model.bundle.js");
const { clockWanted, createFleetClock } = require("../lib/fleet-view/clock");
const {
  FAMILY_TOKENS_TIP,
  NO_SESSION,
  activityOf,
  blockTip,
  familyCount,
  memberVersion,
  members,
  moneyTip,
  runningCount,
  waitingCount,
  waitingLabel,
} = require("../lib/fleet-view/view");

/**
 * @typedef {import("../lib/settings.js").SettingsView} SettingsView
 * @typedef {ReturnType<typeof buildFleetRead>} FleetView
 * @typedef {NonNullable<FleetView["root"]["lines"]>} LineStats
 * @typedef {ReturnType<typeof buildLanesRead>} LanesView
 * @typedef {import("../lib/fleet-view/view.js").ClockI18n} ClockI18n
 * @typedef {Readonly<{ Version: () => number }>} Changed
 * @typedef {Readonly<{ ui: UiLibrary, settings: SettingsView, changed: Changed }>} FleetDeps
 * @typedef {ReturnType<typeof createLanesRegion>} LanesRegion
 */

const PANEL_ID = "fleet";
const MEMO = "fleet-panel";

/**
 * One bounded version per host memo key (see `lib/memo-version.js`): the header's version carries
 * the whole fleet, and a card list's carries every member and beam. Shared by every panel mount in
 * the window; its counters never repeat, so two mounts never share a token for different content.
 */
const memoVersions = createVersionGate();

/**
 * The price table's stand-in while none is known. An absent table is a state too: every member's
 * price is remembered while the table stays absent and recomputed the build it arrives, so a
 * family with no estimate yet does not re-price itself on every redraw.
 */
const NO_PRICE_TABLE = Object.freeze({});

/** The header's name among the content animations; no session takes it. */
const HEADER = "head";
/** The card list's bleed back to the panel's edges: the panel pads 12, the list re-adds it. */
const LIST_BLEED = 12;
/** What a card's content loses from the pane's width: the panel's padding and the card's own. */
const CARD_INSET = 14;
const PANEL_INSET = 24;
/** The branch's indent, which only a child card's content loses. */
const BRANCH_INDENT = 22;
/** The details latch's one key: session id to open, presence meaning it has ever been opened. */
const DETAILS = "fleet.details";

// Frozen node styles: the host decodes a frozen props object once and copies the node after that
// (api.md UiLayoutProps), so every node that shares a style shares this object.
const PANEL = Object.freeze({ h: "full", gap: 0, px: 12, pt: 6, pb: 0 });
/**
 * The card list's frame. The list must not be the root of its `view.Memo`: the host assigns a
 * memo's root node its own key, and `ui.virtualList` tracks `scrollToIndex` per key, so a list
 * returned as the root never scrolls. The host wraps its own list in a col for the same reason,
 * and this col is what the memo's key lands on. The bleed sits here, not on the list: a list with
 * `w: "full"` and a negative margin only shifts, and its content loses the margin's width twice.
 */
const LIST_FRAME = Object.freeze({
  grow: 1,
  minH: 0,
  shrink: false,
  mx: -LIST_BLEED,
  // An arriving card starts beyond the pane's right edge: cut there, never scrolled to.
  clip: true,
});
const EMPTY = Object.freeze({ size: 12, color: "text-muted", px: 2, pt: 6 });
const HEAD = Object.freeze({
  direction: "row",
  h: 28,
  mb: 4,
  px: 2,
  gap: 8,
  align: "center",
});
const HEAD_STATS = Object.freeze({ gap: 5, align: "center" });
const HEAD_COUNT = Object.freeze({ size: 12, color: "text-muted" });
const NEEDS = Object.freeze({
  direction: "row",
  h: 22,
  mx: -2,
  px: 6,
  gap: 6,
  align: "center",
  radius: 6,
  role: "button",
  focusable: true,
  hover: "surface-hover",
  keys: ["Enter"],
});
const NEEDS_DOT = Object.freeze({ w: 7, h: 7, radius: 3.5, fill: "status-warning" });
const NEEDS_TEXT = Object.freeze({ size: 12, weight: 530, color: "status-warning" });
const GROUP = Object.freeze({ gap: 6, align: "center", h: 18, pt: 2, pl: 2 });
const GROUP_NAME = Object.freeze({ size: 11, weight: 530, color: "text-muted" });
const GROUP_COUNT = Object.freeze({ size: 11, color: "text-muted" });

/**
 * What a card's content has to lay out in: the pane's width less the panel's padding and the
 * card's own, and the branch's indent for a child. Floored so a very narrow pane still gets a
 * usable box.
 *
 * @param {number} width
 * @param {boolean} root
 * @returns {number}
 */
function contentWidth(width, root) {
  const indent = root ? 0 : BRANCH_INDENT;
  return Math.max(80, width - PANEL_INSET - CARD_INSET - indent);
}

/**
 * The header: how many agents, then the ones running and the ones that need you, then the
 * family's token total and its cost at the far end. The running count leaves at 330pt, so the
 * count and the usage pair keep their room; the "·" exists only between stats that rendered.
 *
 * @param {UiLibrary} ui
 * @param {FleetView} fleet
 * @param {number} width the header's own width inside the panel's padding
 * @param {() => void} onWaiting
 * @param {ReturnType<typeof createContentMotion>} contentMotion
 * @returns {UiNode}
 */
function header(ui, fleet, width, onWaiting, contentMotion) {
  const all = members(fleet);
  let running = 0;
  let waiting = 0;
  for (const member of all) {
    if (member.status === "running") running += 1;
    if (member.status === "waiting") waiting += 1;
  }
  const stats = [ui.text(familyCount(all.length), HEAD_COUNT, { key: "count" })];
  if (running > 0 && width > 330) {
    stats.push(ui.text("·", HEAD_COUNT, { key: "sep-running", role: "none" }));
    stats.push(ui.text(runningCount(running), HEAD_COUNT, { key: "running" }));
  }
  const children = [ui.row(HEAD_STATS, { key: "stats" }, stats)];
  if (waiting > 0) {
    children.push(
      ui.frame(
        NEEDS,
        { key: "waiting", label: waitingLabel(waiting), onPress: onWaiting, onKey: onWaiting },
        [
          ui.box(NEEDS_DOT, { key: "dot" }),
          ui.text(waitingCount(waiting), NEEDS_TEXT, { key: "text" }),
        ],
      ),
    );
  }
  children.push(ui.spacer({ key: "gap" }));
  if (fleet.totalTokens !== undefined) {
    children.push(
      rollingText(ui, {
        key: "tokens",
        text: formatTokenMetric(fleet.totalTokens),
        reels: contentMotion.reels(HEADER, "tokens"),
        color: "text-muted",
        help: FAMILY_TOKENS_TIP,
      }),
    );
  }
  if (fleet.totalCost !== undefined) {
    children.push(
      rollingText(ui, {
        key: "cost",
        text: formatMoney(fleet.totalCost),
        reels: contentMotion.reels(HEADER, "cost"),
        color: "text-chrome",
        help: moneyTip(),
      }),
    );
  }
  return ui.frame(HEAD, { key: "head" }, children);
}

/**
 * The one lanes mount seam. The region exists only when the bundle's lanes name a first block.
 *
 * @param {LanesRegion} region
 * @param {UiLibrary} ui
 * @param {View} view
 * @param {LanesView | undefined} lanes
 * @param {number} now
 * @param {number} width
 * @param {number} height
 * @param {boolean} active
 * @param {ClockI18n | undefined} i18n
 * @returns {UiNode | undefined}
 */
function lanesMount(region, ui, view, lanes, now, width, height, active, i18n) {
  if (lanes === undefined || lanes.from === undefined) {
    region.hide();
    return undefined;
  }
  return region.mount(ui, view, lanes, now, width, height, active, i18n);
}

/**
 * A host memo version: one value, or a nested array of them (contract 1.22), compared exactly by
 * the bounded gate.
 *
 * @typedef {string | number | boolean | null | undefined | readonly MemoVersion[]} MemoVersion
 */
/**
 * @param {View} view
 * @param {string} key
 * @param {MemoVersion} version
 * @param {() => UiNode} build
 * @returns {UiNode}
 */
function memoNode(view, key, version, build) {
  const node = view.Memo(key, memoVersions.version(key, version), build);
  // SAFETY: the header and card-list builders always return their container node.
  return /** @type {UiNode} */ (node);
}

/**
 * One card row: its stable key, the version that decides whether it is built again, and what it
 * draws. Rows are what the virtual list windows; the card itself is built only for a row the host
 * asks for.
 *
 * @typedef {Readonly<{
 *   key: string,
 *   version: MemoVersion,
 *   member: FleetView["root"] | undefined,
 *   index: number,
 *   wire: import("../lib/fleet/connections.js").WireRow | undefined,
 *   group: boolean,
 * }>} CardRow
 */

/**
 * Whether a card's details take height now: open, or still closing.
 *
 * @param {Readonly<{
 *   detailsOpen: (sessionID: string) => boolean,
 *   detailsProgress: (sessionID: string) => number,
 * }>} at
 * @param {string} sessionID
 * @returns {boolean}
 */
function detailsTall(at, sessionID) {
  return at.detailsOpen(sessionID) || at.detailsProgress(sessionID) > 0;
}

/**
 * The card list's rows, in draw order: the root, the active children, the finished group and the
 * finished children. Pure: it reads the members' versions and beam markers and builds no node, so
 * a test can ask what a family of any size would list.
 *
 * @param {FleetView} fleet
 * @param {Readonly<{
 *   versions: ReadonlyMap<string, MemoVersion>,
 *   beams: readonly Readonly<{ id: string, sessionID: string, direction: "out" | "in", elapsed: number }>[],
 *   beamProgress: (id: string) => number | undefined,
 *   beamOpacity: (id: string) => number | undefined,
 *   detailsOpen: (sessionID: string) => boolean,
 *   detailsProgress: (sessionID: string) => number,
 *   detailsRotate: (sessionID: string) => number,
 *   rowVersion: (id: string) => string,
 *   contentVersion?: (id: string) => string,
 *   markPhase: number,
 *   openable: (sessionID: string) => boolean,
 *   reducedMotion: boolean,
 * }>} at
 * @returns {Readonly<{ items: readonly CardRow[], layout: import("../lib/fleet/connections.js").WireLayout, expanded: boolean }>}
 */
function cardRows(fleet, at) {
  const rows = members(fleet);
  const activeCount = fleet.active.length;
  const inactiveCount = fleet.inactive.length;
  const layout = wireLayout(rows, activeCount);
  // Only details with height make a row taller than the rail's fixed metrics, a closing block
  // included; a card that was opened once and has closed again measures as a collapsed one.
  const expanded = rows.some((member) => detailsTall(at, member.sessionID));
  /**
   * A running member's mark sweeps on the wall clock, so its row version carries the phase and
   * the host rebuilds that row on each step; a row without a running mark keeps its node.
   *
   * @param {FleetView["root"]} member
   * @returns {string}
   */
  function markVersion(member) {
    return member.status === "running" ? at.markPhase.toFixed(4) : "";
  }
  /**
   * How a member's details block is drawn right now: whether it is revealed, the frame loop's
   * progress and the chevron's angle. It changes every animated frame, so the row rebuilds.
   *
   * @param {string} sessionID
   * @returns {string}
   */
  function detailsVersion(sessionID) {
    return `${at.detailsProgress(sessionID).toFixed(3)}:${at.detailsRotate(sessionID).toFixed(1)}`;
  }
  /**
   * One row's own beam markers, so a beam frame rebuilds only the row it travels on.
   *
   * @param {string} sessionID
   * @returns {string}
   */
  function beamVersion(sessionID) {
    const mine = [];
    for (const beam of at.beams) {
      if (beam.sessionID !== sessionID) continue;
      mine.push(
        `${beam.id}:${beam.direction}:${at.beamProgress(beam.id)}:${at.beamOpacity(beam.id)}`,
      );
    }
    return mine.join("|");
  }
  /**
   * @param {FleetView["root"]} member
   * @param {number} index
   * @param {import("../lib/fleet/connections.js").WireRow | undefined} wire
   * @returns {CardRow}
   */
  function child(member, index, wire) {
    if (wire === undefined) throw new Error("card wire row is missing");
    // Everything childRow and its card read that is not already in the member's version: the
    // wire row's place and tone, the rail's shape, an open details block, the scheme's motion
    // setting, whether the session can open, and this row's beam markers.
    return {
      key: member.sessionID,
      version: `${at.versions.get(member.sessionID) ?? ""}:${wire.index}:${wire.top}:${wire.inactive ? 1 : 0}:${layout.lastActive}:${layout.rows.length}:${expanded ? 1 : 0}:${at.reducedMotion ? 1 : 0}:${at.openable(member.sessionID) ? 1 : 0}:${detailsVersion(member.sessionID)}:${at.rowVersion(member.sessionID)}:${at.contentVersion?.(member.sessionID) ?? ""}:${markVersion(member)}:${beamVersion(member.sessionID)}`,
      member,
      index,
      wire,
      group: false,
    };
  }
  /** @type {CardRow[]} */
  const items = [];
  const root = rows[0];
  if (root !== undefined) {
    items.push({
      key: "root",
      version: `${at.versions.get(root.sessionID) ?? ""}:${activeCount > 0}:${activeCount + inactiveCount > 0}:${at.openable(root.sessionID) ? 1 : 0}:${detailsVersion(root.sessionID)}:${at.contentVersion?.(root.sessionID) ?? ""}:${markVersion(root)}`,
      member: root,
      index: 0,
      wire: undefined,
      group: false,
    });
  }
  for (let index = 0; index < activeCount; index += 1) {
    const member = fleet.active[index];
    if (member === undefined) continue;
    items.push(child(member, index + 1, layout.rows[index]));
  }
  if (inactiveCount > 0) {
    items.push({
      key: "finished",
      version: `${inactiveCount}:${at.rowVersion("finished")}`,
      member: undefined,
      index: -1,
      wire: undefined,
      group: true,
    });
  }
  for (let index = 0; index < inactiveCount; index += 1) {
    const member = fleet.inactive[index];
    if (member === undefined) continue;
    items.push(child(member, activeCount + index + 1, layout.rows[activeCount + index]));
  }
  return { items, layout, expanded };
}

/**
 * Hands the values each card shows to the content animations. A row's place in the list says
 * whether it is in view: the root, the active children, the finished group, the finished children.
 *
 * @param {FleetView} fleet
 * @param {Readonly<{
 *   visibleRows: () => Readonly<{ first: number, last: number }>,
 *   contentMotion: ReturnType<typeof createContentMotion>,
 * }>} at
 * @param {boolean} reduced
 * @returns {void}
 */
function syncContent(fleet, at, reduced) {
  const { first, last } = at.visibleRows();
  const shown = members(fleet).map((member, position) => {
    const row = position > fleet.active.length ? position + 1 : position;
    return {
      id: member.sessionID,
      inView: row >= first && row <= last,
      activity: activityOf(member),
      tokens: member.tokens === undefined ? undefined : formatTokenMetric(member.tokens.total),
      cost: member.cost === undefined ? undefined : formatMoney(member.cost),
    };
  });
  shown.push({
    id: HEADER,
    inView: true,
    activity: undefined,
    tokens: fleet.totalTokens === undefined ? undefined : formatTokenMetric(fleet.totalTokens),
    cost: fleet.totalCost === undefined ? undefined : formatMoney(fleet.totalCost),
  });
  at.contentMotion.sync({ family: fleet.root.sessionID, reduced, members: shown });
}

/**
 * The panel, drawn from one snapshot: the header, the family's cards in their own scroll area,
 * and the lanes seam. The cards are a virtual list: root row, active children, the finished
 * group, finished children, each row built only while it is in view and kept by its key.
 *
 * @param {UiLibrary} ui
 * @param {FleetView} fleet
 * @param {UiNode | undefined} lanesNode
 * @param {Readonly<{
 *   now: number,
 *   dark: boolean,
 *   width: number,
 *   view: View,
 *   motion: ReturnType<typeof createFrameLoop>,
 *   versions: ReadonlyMap<string, MemoVersion>,
 *   i18n: ClockI18n | undefined,
 *   openable: (sessionID: string) => boolean,
 *   open: (sessionID: string) => void,
 *   cycleWaiting: () => void,
 *   detailsOpen: (sessionID: string) => boolean,
 *   detailsRevealed: (sessionID: string) => boolean,
 *   detailsProgress: (sessionID: string) => number,
 *   detailsRotate: (sessionID: string) => number,
 *   cardMotion: ReturnType<typeof createCardMotion>,
 *   contentMotion: ReturnType<typeof createContentMotion>,
 *   visibleRows: () => Readonly<{ first: number, last: number }>,
 *   markPhase: number,
 *   markInk: string,
 *   toggleDetails: (sessionID: string) => void,
 *   scrollTo: number | undefined,
 *   onVisibleRows: (event: UiEvent) => void,
 * }>} at
 * @returns {UiNode}
 */
function familyPanel(ui, fleet, lanesNode, at) {
  const rows = members(fleet);
  const activeCount = fleet.active.length;
  const inactiveCount = fleet.inactive.length;
  const beams = at.motion.beams();
  const reducedMotion = at.view.reducedMotion;
  const rowAt = {
    versions: at.versions,
    beams,
    beamProgress: at.motion.beamProgress,
    beamOpacity: at.motion.beamOpacity,
    detailsOpen: at.detailsOpen,
    detailsProgress: at.detailsProgress,
    detailsRotate: at.detailsRotate,
    rowVersion: at.cardMotion.version,
    contentVersion: at.contentMotion.version,
    markPhase: at.markPhase,
    openable: at.openable,
    reducedMotion,
  };
  syncContent(fleet, at, reducedMotion);
  let built = cardRows(fleet, rowAt);
  const firstInactive = built.layout.rows[activeCount];
  const groupTop =
    inactiveCount > 0 && firstInactive !== undefined
      ? firstInactive.top - GROUP_HEIGHT - CARD_GAP
      : undefined;
  /** @type {Array<Readonly<{ id: string, top: number, index: number }>>} */
  const positions = [];
  for (const [index, item] of built.items.entries()) {
    if (item.group) {
      if (groupTop !== undefined) positions.push({ id: item.key, top: groupTop, index });
    } else if (item.wire !== undefined) {
      positions.push({ id: item.key, top: item.wire.top, index });
    }
  }
  const visible = at.visibleRows();
  const measured = !rows.some((member) => detailsTall(at, member.sessionID));
  const moved = at.cardMotion.sync({
    family: fleet.root.sessionID,
    rows: positions,
    first: visible.first,
    last: visible.last,
    reduced: reducedMotion,
    measured,
    width: at.width,
  });
  if (moved) built = cardRows(fleet, rowAt);
  const { items, layout, expanded } = built;
  // Only while the root's row is built to draw it: scrolled past, the rows keep their own pieces.
  const travelling = at.cardMotion.travelling() && visible.first === 0;
  const rail = travelling ? heldRail(layout, at.cardMotion.move) : undefined;
  const railVersion = rail === undefined ? "" : `${rail.turn}:${rail.to}`;
  /**
   * @param {FleetView["root"]} member
   * @param {number} index the member's index in the family, root first
   * @returns {UiNode}
   */
  function card(member, index) {
    return buildCard(ui, member, {
      now: at.now,
      dark: at.dark,
      content: contentWidth(at.width, index === 0),
      openable: at.openable(member.sessionID),
      open: at.open,
      i18n: at.i18n,
      detailsOpen: at.detailsOpen(member.sessionID),
      detailsRevealed: at.detailsRevealed(member.sessionID),
      detailsProgress: at.detailsProgress(member.sessionID),
      detailsRotate: at.detailsRotate(member.sessionID),
      markPhase: at.markPhase,
      markInk: at.markInk,
      toggleDetails: at.toggleDetails,
      ticker: at.contentMotion.ticker(member.sessionID),
      reels: {
        tokens: at.contentMotion.reels(member.sessionID, "tokens"),
        cost: at.contentMotion.reels(member.sessionID, "cost"),
      },
    });
  }
  const identity = items.map((item) => item.key).join("\n");
  // The exact inputs of the virtual list, named one at a time: a member's bounded version is
  // itself an array, so this stays a walk of short values, never a joined JSON string.
  const listVersion = [
    at.width,
    at.dark,
    activeCount,
    inactiveCount,
    rows.map((member) => [
      member.sessionID,
      at.versions.get(member.sessionID) ?? "",
      at.detailsProgress(member.sessionID),
      at.detailsRotate(member.sessionID),
      member.status === "running" ? at.markPhase.toFixed(4) : "",
      at.cardMotion.move(member.sessionID),
      at.cardMotion.enter(member.sessionID),
      at.contentMotion.version(member.sessionID),
    ]),
    inactiveCount > 0
      ? ["finished", at.cardMotion.move("finished"), at.cardMotion.enter("finished")]
      : undefined,
    beams.map((beam) => [
      beam.id,
      beam.sessionID,
      at.motion.beamProgress(beam.id),
      at.motion.beamOpacity(beam.id),
    ]),
    at.view.reducedMotion,
    at.scrollTo,
    railVersion,
  ];
  const cards = memoNode(at.view, "fleet-card-list", listVersion, () => {
    /** @type {UiVirtualListProps} */
    const listProps = {
      key: "cards",
      w: "full",
      grow: 1,
      // The list is the panel's flexible band: it takes what the header and the lanes leave,
      // never its whole content height.
      shrink: true,
      px: LIST_BLEED,
      py: 2,
      pb: 12,
      gap: 6,
      count: items.length,
      estimatedRowHeight: CARD_HEIGHT,
      version: memoVersions.version("fleet-card-rows", identity),
      rowVersions: items.map((item) =>
        memoVersions.version(`fleet-row:${item.key}`, `${item.version}:${railVersion}`),
      ),
      rowKey: (index) => items[index]?.key ?? String(index),
      onVisibleRows: at.onVisibleRows,
      renderRow: (index) => {
        const item = items[index];
        if (item === undefined) throw new Error("card row is missing");
        if (item.group) {
          return ui.box({ key: "card-slot-finished", w: "full", pl: BRANCH_INDENT }, [
            groupRow(
              ui,
              ui.row(GROUP, { key: "finished" }, [
                ui.text("Finished", GROUP_NAME, { key: "name" }),
                ui.text(String(inactiveCount), GROUP_COUNT, { key: "count" }),
              ]),
              at.cardMotion.transform("finished"),
              travelling,
            ),
          ]);
        }
        const member = item.member;
        if (member === undefined) throw new Error("card row is missing");
        if (item.index === 0)
          return rootRow(
            ui,
            card(member, 0),
            activeCount > 0,
            activeCount + inactiveCount > 0,
            rail,
          );
        const wire = item.wire;
        if (wire === undefined) throw new Error("card wire row is missing");
        return ui.box({ key: `card-slot-${member.sessionID}`, w: "full", pl: BRANCH_INDENT }, [
          childRow(
            ui,
            card(member, item.index),
            layout,
            wire,
            at.motion,
            at.view.reducedMotion,
            expanded,
            at.cardMotion.transform(member.sessionID),
            travelling,
          ),
        ]);
      },
    };
    if (at.scrollTo !== undefined) listProps.scrollToIndex = at.scrollTo;
    return ui.col(LIST_FRAME, [ui.virtualList(listProps)]);
  });
  // What the header draws, and nothing else: the counts come from the members' statuses, the two
  // figures from the fleet's totals. The whole fleet is not a version any more.
  const headVersion = [
    at.width,
    fleet.totalTokens,
    fleet.totalCost?.usd,
    fleet.totalCost?.estimated,
    rows.map((member) => member.status),
    at.contentMotion.version(HEADER),
  ];
  const head = memoNode(at.view, "fleet-header", headVersion, () =>
    header(ui, fleet, at.width - PANEL_INSET, at.cycleWaiting, at.contentMotion),
  );
  const sections = [head, cards];
  if (lanesNode !== undefined) sections.push(lanesNode);
  return ui.col(PANEL, { key: "panel" }, sections);
}

/**
 * @param {UiLibrary} ui
 * @returns {UiNode}
 */
function emptyPanel(ui) {
  return ui.col(PANEL, { key: "panel" }, [ui.text(NO_SESSION, EMPTY, { key: "empty" })]);
}

/**
 * How many members can still change without the host saying so: the live children plus a live
 * root.
 *
 * @param {FleetView | undefined} fleet
 * @returns {number}
 */
function liveMembers(fleet) {
  if (fleet === undefined) return 0;
  // Only a member whose time still runs needs the clock; background-only work does not.
  return [fleet.root, ...fleet.active].filter((agent) => isTicking(agent)).length;
}

/**
 * What the panel draws while a failed frame is retried: one quiet line, never the error's own
 * text, which can name session content.
 *
 * @param {UiLibrary} ui
 * @returns {UiNode}
 */
function recovering(ui) {
  return ui.col(PANEL, { key: "panel" }, [
    ui.text("Agent Fleet could not draw this frame. Retrying…", EMPTY, { key: "recovering" }),
  ]);
}

/**
 * @param {WindowContext} ctx
 * @param {FleetDeps} deps
 * @returns {Contribution}
 */
function register(ctx, deps) {
  const { ui, shared } = splitDeps(deps);
  const Layout = ctx.GetService("Layout");
  const Tabs = ctx.GetService("Tabs");
  const System = ctx.GetService("System");
  const Server = ctx.GetService("Server");
  const Sessions = ctx.GetService("Sessions");
  const Store = ctx.GetService("Store");
  const App = ctx.GetService("App");
  const Theme = ctx.GetService("Theme");
  const I18n = ctx.GetService("I18n");
  const Console = ctx.GetService("Console");
  // Fired once per tick, once per price settle and once per details toggle: the panel rebuilds,
  // and nothing else in the window does.
  const redraw = ctx.CreateSignal();
  // The host's wall clock is a reactive read: read while the panel draws, it subscribes the panel
  // to the host's second, and every second rebuilds it forever, finished family or not. Keep the
  // last reading in a plain value and refresh it only where a redraw is already fired from
  // outside a render (a clock beat, a motion frame, a press, a price settle).
  let nowMs = System.Now();
  /** Fires the panel's redraw with the wall clock read first, outside the render that reads it. */
  function redrawNow() {
    nowMs = System.Now();
    redraw.Fire();
  }
  /** The theme whose resolved colours the panel's marks were read from. */
  function themeIdentity() {
    const info = Theme.Current();
    return `${info.id}:${info.scheme}`;
  }
  let themeKey = themeIdentity();
  Theme.Changed.Connect(() => {
    themeKey = themeIdentity();
    redrawNow();
  });
  const clock = createFleetClock({
    after: (seconds, run) => task.delay(seconds, run),
    stop: (handle) => {
      task.cancel(handle);
    },
    fire: () => {
      redrawNow();
    },
  });
  /** Whether the panel's tab drew the last frame, which is what the clock redraws. */
  let drawing = false;
  let visible = true;
  let reduced = App.ReducedMotion();
  const motion = createFrameLoop({
    wait: () => task.wait(),
    now: () => System.Now(),
    spawn: (run) => {
      task.spawn(run);
    },
    defer: (run) => {
      task.defer(run);
    },
    fire: () => {
      redrawNow();
    },
    visible: () => drawing && visible && enabled(),
    reduced: () => reduced,
    after: (seconds, run) => task.delay(seconds, run),
    stop: (handle) => {
      task.cancel(handle);
    },
  });
  const cardMotion = createCardMotion({ motion });
  const contentMotion = createContentMotion({ motion });
  /** Nothing is drawn: the next frame shown starts from a fresh baseline, so nothing replays. */
  function forgetMotion() {
    cardMotion.reset();
    contentMotion.reset();
  }

  // The running mark's shared wake: one timer chain for every running card, armed only while the
  // panel is drawn, the window is shown, motion is not reduced and a member is running.
  let markWanted = false;
  const marks = createMarkLoop({
    after: (seconds, run) => task.delay(seconds, run),
    stop: (handle) => {
      task.cancel(handle);
    },
    fire: () => {
      redrawNow();
    },
    visible: () => drawing && visible && enabled(),
    reduced: () => reduced,
    marks: () => markWanted,
  });

  /**
   * The module toggle, read from the one settings source. An uncommitted view has no value to
   * offer: the window mounts this half only after an answer, and a contribution mounted from
   * defaults would show a state the server does not have.
   *
   * @returns {boolean}
   */
  function enabled() {
    if (shared === undefined) return false;
    return shared.settings.committed() && shared.settings.values().agentFleet;
  }

  // The mount, in carry-over 1's order: the adapter, the live layer over it, then both started.
  const data = createFleetData(
    ctx,
    (run) => {
      task.spawn(run);
    },
    () => task.wait(),
  );
  const live = createFleetLive(
    ctx,
    data,
    (run) => {
      task.defer(run);
    },
    (beam) => {
      motion.addBeam(beam);
    },
  );
  data.start();
  live.start();

  // The prices walk is memoized by data version and sorted member ids. A settle invalidates it
  // once so the next visible frame reads the new table; it is never recomputed per render. The
  // table the read uses keeps its identity while its content does, because every member's price
  // is remembered by it: a new object of equal content would re-price the whole family.
  let pricedVersion = "";
  let pricedSerial = "";
  /** @type {import("../lib/model.bundle.js").PriceTable | undefined} */
  let pricedTable = undefined;
  const rpc = createRpc(Server);
  /** How many price attempts have settled on this mount: part of the frame's version. */
  let priceSettles = 0;
  const pricesClient = createFleetPrices({
    store: Store,
    transport: { getPrices: rpc.getPrices },
    onChange: () => {
      priceSettles += 1;
      pricedVersion = "";
      redrawNow();
    },
  });

  // The details latch, in the one store value. The local mirror is updated by the toggle itself
  // and by `Changed` when it arrives; neither waits on the other, so a window that never hears
  // its own write still shows the toggle it just made.
  const detailsValue = Store.Memory(DETAILS, {});
  /** @type {Record<string, boolean>} */
  let details = { ...detailsValue.Get() };
  detailsValue.Changed.Connect(() => {
    // Read the value now, not the delivery's payload: a self-Changed can arrive after a later
    // write, and replaying that older payload would undo the newer latch.
    /** @type {Record<string, boolean>} */
    const next = { ...detailsValue.Get() };
    const keys = new Set([...Object.keys(details), ...Object.keys(next)]);
    let moved = false;
    for (const key of keys) {
      if (details[key] !== next[key]) {
        moved = true;
        break;
      }
    }
    details = next;
    if (moved) redrawNow();
  });

  /**
   * A card's details transition key in the frame loop.
   *
   * @param {string} sessionID
   * @returns {string}
   */
  function detailsKey(sessionID) {
    return `details:${sessionID}`;
  }
  /**
   * A card's chevron rotation key in the frame loop.
   *
   * @param {string} sessionID
   * @returns {string}
   */
  function rotateKey(sessionID) {
    return `details-rotate:${sessionID}`;
  }
  /**
   * A card's details progress: 0 closed, 1 open, and the frame loop's value in between.
   *
   * @param {string} sessionID
   * @returns {number}
   */
  function detailsProgress(sessionID) {
    return motion.value(detailsKey(sessionID), details[sessionID] === true ? 1 : 0);
  }
  /**
   * A card's chevron angle in degrees: 0 closed, 180 open, eased on the standard curve.
   *
   * @param {string} sessionID
   * @returns {number}
   */
  function detailsRotate(sessionID) {
    return 180 * motion.value(rotateKey(sessionID), details[sessionID] === true ? 1 : 0);
  }
  /**
   * Toggles one card's details in the latch, through the store and read back by value, and starts
   * its height/fade and chevron transitions from wherever they are (reversible midway).
   *
   * @param {string} sessionID
   * @returns {void}
   */
  function toggleDetails(sessionID) {
    const was = details[sessionID] === true;
    const next = { ...details, [sessionID]: !was };
    details = next;
    detailsValue.Set(next);
    const opening = !was;
    const height = detailsKey(sessionID);
    const spin = rotateKey(sessionID);
    const heightFrom = motion.value(height, was ? 1 : 0);
    const spinFrom = motion.value(spin, was ? 1 : 0);
    const heightMoved = motion.move(
      height,
      "out",
      opening ? DETAILS_OPEN_MS : DETAILS_CLOSE_MS,
      heightFrom,
      opening ? 1 : 0,
    );
    const spinMoved = motion.move(spin, "standard", DETAILS_ROTATE_MS, spinFrom, opening ? 1 : 0);
    if (!heightMoved) motion.cancel(height);
    if (!spinMoved) motion.cancel(spin);
    redrawNow();
  }

  // The lanes tip's controller: created with the panel, driven by T5b's blocks through the seam,
  // and closed outright when the window hides or the panel closes.
  const tip = createTipController({
    after: (seconds, run) => task.delay(seconds, run),
    stop: (handle) => {
      task.cancel(handle);
    },
    onChange: () => {
      redrawNow();
    },
  });

  const lanesRegion = createLanesRegion({
    state: Store.Memory("fleet.lanes", { open: true, height: DEFAULT_LANES_HEIGHT }),
    zoom: Store.Value("fleet.zoom", DEFAULT_DETAIL_ZOOM),
    announce: (message, politeness) => {
      App.Announce(message, politeness);
    },
    focus: (key) => {
      Layout.Focus(key);
    },
    invalidate: () => {
      redrawNow();
    },
    motion,
    tip,
    tipText: blockTip,
  });

  // One boundary per drawn region, so a throw costs that region one frame instead of the host's
  // whole plugin half (see `lib/recover.js`). The retry always moves something the failed memo's
  // version reads: a redraw counter for the panel, and the lanes' forgotten versions for Lanes,
  // because the host caches a failed build's empty node under the version it failed with.
  const panelRecovery = createRecovery({
    log: (error) => Console.Error(error),
    retry: () => redrawNow(),
    after: (seconds, run) => task.delay(seconds, run),
    stop: (handle) => task.cancel(handle),
  });
  const lanesRecovery = createRecovery({
    log: (error) => Console.Error(error),
    retry: () => {
      lanesRegion.recover();
      redrawNow();
    },
    after: (seconds, run) => task.delay(seconds, run),
    stop: (handle) => task.cancel(handle),
  });

  // The visibility latch (carry-over 4): while the window is hidden the live layer still
  // receives its events and the data version still moves, but the memo reads the version last
  // seen while visible. Showing the window again takes the current version once and rebuilds.
  let seenVersion = live.fleet.changed.Version();
  /** The last frame version offered while visible; hidden renders offer this same version back. */
  let seenFrame = "";
  /** Nothing of the panel is drawn: the lanes let go of their frame and every animation ends. */
  function restMotion() {
    lanesRegion.hide();
    motion.clear();
  }

  // A live change can draw a frame before the clock's next beat (an agent starting after a quiet
  // spell): take the wall clock here, outside the render, so that frame is not drawn from an old
  // one. The clock's own beat and every redraw refresh it too (`redrawNow`).
  live.fleet.changed.Connect(() => {
    nowMs = System.Now();
  });
  App.VisibilityChanged.Connect((shown) => {
    visible = shown;
    if (!shown) forgetMotion();
    motion.sync();
    marks.sync();
    if (!shown) {
      restMotion();
      tip.close();
      clock.sync(false);
      return;
    }
    seenVersion = live.fleet.changed.Version();
    redrawNow();
  });
  App.ReducedMotionChanged.Connect((next) => {
    reduced = next;
    motion.sync();
    marks.sync();
    redrawNow();
  });

  /**
   * @param {string} sessionID
   * @returns {void}
   */
  function open(sessionID) {
    Tabs.Open({ sessionId: sessionID });
  }

  /**
   * Whether a member's session can be opened: the window's store holds it. A member the store
   * does not hold is drawn disabled, never as a press that does nothing.
   *
   * @param {string} sessionID
   * @returns {boolean}
   */
  function openable(sessionID) {
    const session = Sessions.Get(sessionID);
    return session !== null && session !== undefined;
  }

  /** The waiting cards' cursor, for the header button's cycle. */
  let waitingCursor = 0;
  /** @type {FleetView | undefined} */
  let shownFleet = undefined;
  /** The rows the virtual list last drew: its first and last index, 0-based. */
  let shownRows = { first: 0, last: 0 };
  /** The row a cycle asked for that is not in view yet: scrolled to, then focused. */
  /** @type {{ index: number, key: string } | undefined} */
  let pendingRow = undefined;

  /**
   * The list index of a member: the root, then active children, the finished group, then finished
   * children.
   *
   * @param {FleetView} fleet
   * @param {string} sessionID
   * @returns {number | undefined}
   */
  function rowIndexOf(fleet, sessionID) {
    if (fleet.root.sessionID === sessionID) return 0;
    const active = fleet.active.findIndex((member) => member.sessionID === sessionID);
    if (active >= 0) return active + 1;
    const finished = fleet.inactive.findIndex((member) => member.sessionID === sessionID);
    if (finished >= 0)
      return fleet.active.length + 1 + (fleet.inactive.length > 0 ? 1 : 0) + finished;
    return undefined;
  }

  /**
   * The row key a member's card takes: the root's own, or the child row `ui.each` used to key.
   *
   * @param {FleetView} fleet
   * @param {string} sessionID
   * @returns {string}
   */
  function rowKeyOf(fleet, sessionID) {
    return fleet.root.sessionID === sessionID ? "card-row-root" : `card-row-${sessionID}`;
  }

  /** Cycles keyboard focus through the waiting cards, as 0.2.2's needs-you button did. */
  function cycleWaiting() {
    if (shownFleet === undefined) return;
    const waitingMembers = members(shownFleet).filter((member) => member.status === "waiting");
    if (waitingMembers.length === 0) return;
    const next = waitingMembers[waitingCursor % waitingMembers.length];
    waitingCursor += 1;
    if (next === undefined) return;
    const index = rowIndexOf(shownFleet, next.sessionID);
    if (index === undefined) return;
    const key = rowKeyOf(shownFleet, next.sessionID);
    if (index >= shownRows.first && index <= shownRows.last) {
      pendingRow = undefined;
      Layout.Focus(key);
      return;
    }
    // Off screen: the list scrolls the row into view first, and its visible-rows event
    // focuses it once it is there.
    pendingRow = { index, key };
    redrawNow();
  }

  /**
   * The list's visible rows: keeps the mirror, and finishes a cycle once its row is in view.
   *
   * @param {UiEvent} event
   * @returns {void}
   */
  function onVisibleRows(event) {
    const first = event.first ?? 0;
    const last = event.last ?? first;
    shownRows = { first, last };
    const pending = pendingRow;
    if (pending === undefined) return;
    if (pending.index < first || pending.index > last) return;
    pendingRow = undefined;
    Layout.Focus(pending.key);
  }

  /**
   * One session's changed lines, read through the adapter for its latest completed turn. A
   * range the server rejects reads as unknown, never as no files.
   *
   * @param {string} sessionID
   * @returns {LineStats | undefined}
   */
  function linesOf(sessionID) {
    const range = latestLineRange(live.fleet.session.message.list(sessionID));
    if (range === undefined) return undefined;
    const files = live.fleet.diff(sessionID, range);
    // SAFETY: the diff route answers `FileDiffInfo`s whole; the adapter's copy names only the
    // fields it reads itself, and `sumLines` reads no field the copy lacks.
    return files === undefined
      ? undefined
      : sumLines(/** @type {Parameters<typeof sumLines>[0]} */ (files));
  }

  /**
   * The fleet and lanes the panel draws, from the live seam only: priced once per data version,
   * then built by the bundle. Undefined until the family's root record has landed.
   *
   * @param {number} landed a catalog that lands after a walk can name a provider to ask for
   * @returns {Readonly<{ fleet: FleetView, lanes: LanesView }> | undefined}
   */
  function fleetPartsRead(landed) {
    const family = live.fleet.family();
    if (family === undefined) return undefined;
    const pricedMembers = [family.root, ...family.children, ...family.descendants];
    const memberIDs = pricedMembers
      .map((member) => member.id)
      .sort()
      .join(",");
    const priceVersion = `${seenVersion}:${landed}:${memberIDs}`;
    if (priceVersion !== pricedVersion) {
      // SAFETY: the live seam is the adapter's own surface with the transcript typed as the
      // model reads it, and the members are its family records — the shape `prices` takes, apart
      // from fields the model never reads (a member's project, its maybe-absent folder).
      const next = pricesClient.prices(
        /** @type {Parameters<typeof pricesClient.prices>[0]} */ (
          /** @type {unknown} */ (live.fleet)
        ),
        /** @type {Parameters<typeof pricesClient.prices>[1]} */ (
          /** @type {unknown} */ (pricedMembers)
        ),
      );
      const serial = next === undefined ? "" : JSON.stringify(next);
      if (serial !== pricedSerial) {
        pricedSerial = serial;
        pricedTable = next;
      }
      pricedVersion = priceVersion;
    }
    // SAFETY: a family record is a `Session.Info` apart from a location it may not carry; the
    // model reads that location only through the catalog reads, which answer nothing for one
    // with no folder, so the absent location is the model's own unknown-name path.
    const readInput = /** @type {import("../lib/model.bundle.js").FleetReadInput} */ (
      /** @type {unknown} */ ({
        data: live.fleet,
        root: family.root,
        children: family.children,
        descendants: family.descendants,
        currentID: family.currentID,
        connected: family.connected,
        complete: family.complete,
        jobs: family.jobs,
        lines: linesOf,
        prices: pricedTable ?? NO_PRICE_TABLE,
      })
    );
    const fleet = buildFleetRead(readInput);
    const lanes = buildLanesRead(
      // SAFETY: as the read input above — the same family records, the same absent location.
      /** @type {Parameters<typeof buildLanesRead>[0]} */ (
        /** @type {unknown} */ ({
          data: live.fleet,
          root: family.root,
          children: family.children,
        })
      ),
      fleet,
    );
    return { fleet, lanes };
  }

  /**
   * The parts held from the last read that could see a change. Its key is exact: `seenVersion` is
   * the store version every read below moves with, `landed` counts the awaited reads that settled
   * (diffs, inboxes, catalogs), and `priceSettles` the price table's answers. A frame that changes
   * none of them - a motion frame, a clock beat - draws the same family again for free.
   */
  let partsKey = "";
  /** @type {Readonly<{ fleet: FleetView, lanes: LanesView }> | undefined} */
  let partsHeld;
  /**
   * @param {number} landed
   * @returns {Readonly<{ fleet: FleetView, lanes: LanesView }> | undefined}
   */
  function fleetParts(landed) {
    const key = `${seenVersion}:${landed}:${priceSettles}`;
    if (key === partsKey) return partsHeld;
    partsHeld = fleetPartsRead(landed);
    // Named only once the read answered: a read that threw is read again on the retry.
    partsKey = key;
    return partsHeld;
  }

  /**
   * @param {FleetView | undefined} fleet
   * @returns {void}
   */
  function followClock(fleet) {
    clock.sync(clockWanted({ enabled: enabled(), drawing, visible, live: liveMembers(fleet) }));
    markWanted =
      fleet !== undefined && members(fleet).some((member) => member.status === "running");
    marks.sync();
  }

  // A withdrawn half keeps no wake and no tip: the next window's clock starts its own.
  ctx.Disposing.Connect(() => {
    clock.dispose();
    lanesRegion.dispose();
    forgetMotion();
    motion.dispose();
    marks.dispose();
    tip.close();
    panelRecovery.dispose();
    lanesRecovery.dispose();
  });

  attachPill(ctx, {
    enabled,
    panelId: PANEL_ID,
    root: () => data.root(),
    background: () => data.background(),
    jobsChanged: data.jobsChanged,
    requests: (sessionID) =>
      (data.session.permission.list(sessionID)?.length ?? 0) +
      (data.session.form.list(sessionID)?.length ?? 0),
    requestsChanged: data.changed,
  });

  return ctx.AddPanel({
    id: PANEL_ID,
    title: "Agent Fleet",
    description: "The routed session's agents, their usage and their lanes",
    // 0.2.2's tab label drew the panel's mark beside its name; the contract's tab takes an icon.
    icon: "agent-fleet",
    // The `session.panel` row is this port's placement, and it carries the command's keybind. A
    // launcher defaults to true, so leaving it set would list the same panel a second time in the +
    // menu and the New tab view.
    launcher: false,
    // The panel is a side pane, and this repository's command and menu row already treat a narrow
    // window as offering no side pane (features/command.js, features/menu-item.js): a `mobile` view
    // here would put a panel where those two deliberately show nothing.
    enabled: () => enabled(),
    // The tab left the strip: nothing draws the clock any more, so its wake and its tip go now
    // rather than when the next frame happens not to arrive.
    onClose: () => {
      drawing = false;
      forgetMotion();
      restMotion();
      clock.sync(false);
      motion.sync();
      marks.sync();
      tip.close();
      live.fleet.panel(false);
    },
    // A tab becoming selected draws at once: take the wall clock before that frame.
    onFocus: () => {
      nowMs = System.Now();
    },
    render: (view, props) => {
      drawing = props.active === true;
      if (!drawing) forgetMotion();
      reduced = view.reducedMotion;
      live.fleet.panel(drawing && enabled());
      // Without the host's nodes and the shared view the panel has nothing to draw and nothing
      // true to draw it from: no frame, no clock, and no memo to keep.
      if (ui === undefined || shared === undefined) {
        restMotion();
        clock.sync(false);
        return null;
      }
      if (!enabled()) {
        restMotion();
        clock.sync(false);
        return null;
      }
      if (!visible) {
        // Offer the last visible version back unchanged. Even the build callback is inert, so a
        // cache miss cannot start model, price or lane work while the window is hidden.
        restMotion();
        clock.sync(false);
        return seenFrame === "" ? null : view.Memo(MEMO, seenFrame, () => null);
      }
      // A failed frame stays cheap until its bounded retry: without this, every clock beat and
      // animation frame would ask the host's memo again, and a lasting failure would retry at
      // frame rate. The retry fires a redraw, whose version change builds the failed memo again.
      if (panelRecovery.blocked()) return recovering(ui);
      return panelRecovery.guard(
        () => {
          seenVersion = live.fleet.changed.Version();
          // Read once: it counts settled reads, so a second call would be the same number anyway,
          // and the parts cache below keys on exactly what the frame version does.
          const landed = live.fleet.landed();
          const dark = view.dark === true;
          const width = props.width;
          // Every input the frame reads is either in this version or read inside the build below.
          // Hidden renders never evaluate any of them afresh; showing takes one new version once.
          const version = `${shared.changed.Version()}:${redraw.Version()}:${seenVersion}:${landed}:${priceSettles}:${drawing}:${dark}:${width}:${props.height}:${reduced}:${themeKey}`;
          seenFrame = version;
          return view.Memo(MEMO, version, () => {
            const now = nowMs;
            const markPhase = reduced ? 0 : radarPhase(now);
            const markInk = dark ? Theme.Resolve("icon-base") : Theme.Resolve("icon-weak");
            const parts = fleetParts(landed);
            const fleet = parts?.fleet;
            shownFleet = fleet;
            followClock(fleet);
            if (fleet === undefined || parts === undefined) {
              restMotion();
              return emptyPanel(ui);
            }
            const rows = members(fleet);
            /** @type {Map<string, MemoVersion>} */
            const memberVersions = new Map();
            for (const member of rows) {
              memberVersions.set(
                member.sessionID,
                memberVersion(
                  member,
                  now,
                  dark,
                  width,
                  details[member.sessionID] === true,
                  Object.hasOwn(details, member.sessionID),
                ),
              );
            }
            const at = {
              now,
              dark,
              width,
              view,
              motion,
              versions: memberVersions,
              i18n: I18n,
              openable,
              open,
              cycleWaiting,
              detailsOpen: (/** @type {string} */ sessionID) => details[sessionID] === true,
              detailsRevealed: (/** @type {string} */ sessionID) =>
                Object.hasOwn(details, sessionID),
              detailsProgress,
              detailsRotate,
              cardMotion,
              contentMotion,
              visibleRows: () => shownRows,
              markPhase,
              markInk,
              toggleDetails,
              scrollTo: pendingRow === undefined ? undefined : pendingRow.index,
              onVisibleRows,
            };
            // Lanes is its own boundary: a throw there costs Lanes this frame, the cards stay,
            // and the back-off keeps a lasting failure from retrying at frame rate.
            const lanes = lanesRecovery.blocked()
              ? undefined
              : lanesRecovery.guard(
                  () =>
                    lanesMount(
                      lanesRegion,
                      ui,
                      view,
                      parts.lanes,
                      now,
                      props.width,
                      props.height,
                      drawing,
                      I18n,
                    ),
                  () => undefined,
                );
            return familyPanel(ui, fleet, lanes, at);
          });
        },
        () => recovering(ui),
      );
    },
  });
}

module.exports = { PANEL_ID, cardRows, register };
