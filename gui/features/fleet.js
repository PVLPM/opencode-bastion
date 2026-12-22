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
const { createFrameLoop } = require("../lib/fleet/beams");
const { buildCard } = require("../lib/fleet/card");
const { childRow, groupRow, rootRow, wireLayout } = require("../lib/fleet/connections");
const { createFleetData } = require("../lib/fleet/data");
const { createFleetLive } = require("../lib/fleet/live");
const { createFleetPrices } = require("../lib/fleet/prices");
const { DEFAULT_LANES_HEIGHT, createLanesRegion } = require("../lib/fleet/lanes");
const { createTipController } = require("../lib/fleet/tip");
const { createRpc } = require("../lib/rpc");
const {
  DEFAULT_DETAIL_ZOOM,
  buildFleetRead,
  buildLanesRead,
  formatMoney,
  formatTokenMetric,
  latestLineRange,
  sumLines,
} = require("../lib/model.bundle.js");
const { clockWanted, createFleetClock } = require("../lib/fleet-view/clock");
const {
  FAMILY_TOKENS_TIP,
  NO_SESSION,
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
const LIST = Object.freeze({
  gap: 6,
  mx: -LIST_BLEED,
  px: LIST_BLEED,
  py: 2,
  pb: 12,
  grow: 1,
  scrollY: true,
});
const BRANCH = Object.freeze({ gap: 6, pl: BRANCH_INDENT });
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
 * @returns {UiNode}
 */
function header(ui, fleet, width, onWaiting) {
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
      ui.metric({
        key: "tokens",
        value: fleet.totalTokens,
        text: formatTokenMetric(fleet.totalTokens),
        animate: true,
        size: 12,
        color: "text-muted",
        help: FAMILY_TOKENS_TIP,
      }),
    );
  }
  if (fleet.totalCost !== undefined) {
    children.push(
      ui.metric({
        key: "cost",
        value: fleet.totalCost.usd,
        text: formatMoney(fleet.totalCost),
        animate: true,
        size: 12,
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
 * @param {View} view
 * @param {string} key
 * @param {string | number | boolean | null | undefined} version
 * @param {() => UiNode} build
 * @returns {UiNode}
 */
function memoNode(view, key, version, build) {
  const node = view.Memo(key, version, build);
  // SAFETY: the header and card-list builders always return their container node.
  return /** @type {UiNode} */ (node);
}

/**
 * The panel, drawn from one snapshot: the header, the family's cards in their own scroll area,
 * and the lanes seam.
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
 *   versions: ReadonlyMap<string, string>,
 *   i18n: ClockI18n | undefined,
 *   openable: (sessionID: string) => boolean,
 *   open: (sessionID: string) => void,
 *   cycleWaiting: () => void,
 *   detailsOpen: (sessionID: string) => boolean,
 *   detailsRevealed: (sessionID: string) => boolean,
 *   toggleDetails: (sessionID: string) => void,
 * }>} at
 * @returns {UiNode}
 */
function familyPanel(ui, fleet, lanesNode, at) {
  const rows = members(fleet);
  const listVersion = JSON.stringify([
    at.width,
    at.dark,
    fleet.active.length,
    fleet.inactive.length,
    rows.map((member) => [member.sessionID, at.versions.get(member.sessionID) ?? ""]),
    at.motion
      .beams()
      .map((beam) => [beam.id, at.motion.beamProgress(beam.id), at.motion.beamOpacity(beam.id)]),
    at.view.reducedMotion,
  ]);
  const cards = memoNode(at.view, "fleet-card-list", listVersion, () => {
    const nodes = ui.each(
      rows,
      "sessionID",
      (member) => at.versions.get(member.sessionID) ?? "",
      (member, index) =>
        buildCard(ui, member, {
          now: at.now,
          dark: at.dark,
          content: contentWidth(at.width, index === 0),
          openable: at.openable(member.sessionID),
          open: at.open,
          i18n: at.i18n,
          detailsOpen: at.detailsOpen(member.sessionID),
          detailsRevealed: at.detailsRevealed(member.sessionID),
          toggleDetails: at.toggleDetails,
        }),
    );
    const layout = wireLayout(rows, fleet.active.length);
    // Only details that are open make a row taller than the rail's fixed metrics; a card that was
    // opened once and closed again measures as a collapsed one.
    const expanded = rows.some((member) => at.detailsOpen(member.sessionID));
    const list = [];
    if (nodes[0] !== undefined) list.push(rootRow(ui, nodes[0], fleet.active.length > 0));
    const children = nodes.slice(1).map((node, index) => {
      const row = layout.rows[index];
      if (row === undefined) throw new Error("card wire row is missing");
      return childRow(ui, node, layout, row, at.motion, at.view.reducedMotion, expanded);
    });
    if (children.length > 0) {
      const activeCount = fleet.active.length;
      /** @type {UiNode[]} */
      const branchChildren = children.slice(0, activeCount);
      if (fleet.inactive.length > 0) {
        branchChildren.push(
          groupRow(
            ui,
            ui.row(GROUP, { key: "finished" }, [
              ui.text("Finished", GROUP_NAME, { key: "name" }),
              ui.text(String(fleet.inactive.length), GROUP_COUNT, { key: "count" }),
            ]),
          ),
        );
      }
      branchChildren.push(...children.slice(activeCount));
      list.push(ui.col(BRANCH, { key: "branch" }, branchChildren));
    }
    return ui.col(LIST, { key: "cards" }, list);
  });
  const head = memoNode(at.view, "fleet-header", JSON.stringify([fleet, at.width]), () =>
    header(ui, fleet, at.width - PANEL_INSET, at.cycleWaiting),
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
  const rootLive = fleet.root.status === "running" || fleet.root.status === "waiting";
  return fleet.active.length + (rootLive ? 1 : 0);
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
  const I18n = ctx.GetService("I18n");
  // Fired once per tick, once per price settle and once per details toggle: the panel rebuilds,
  // and nothing else in the window does.
  const redraw = ctx.CreateSignal();
  const clock = createFleetClock({
    after: (seconds, run) => task.delay(seconds, run),
    stop: (handle) => {
      task.cancel(handle);
    },
    fire: () => {
      redraw.Fire();
    },
  });
  /** Whether the panel's tab drew the last frame, which is what the clock redraws. */
  let drawing = false;
  let visible = true;
  let reduced = App.ReducedMotion();
  const motion = createFrameLoop({
    wait: () => task.wait(),
    spawn: (run) => {
      task.spawn(run);
    },
    defer: (run) => {
      task.defer(run);
    },
    fire: () => {
      redraw.Fire();
    },
    visible: () => drawing && visible && enabled(),
    reduced: () => reduced,
    after: (seconds, run) => task.delay(seconds, run),
    stop: (handle) => {
      task.cancel(handle);
    },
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
  // once so the next visible frame reads the new table; it is never recomputed per render.
  let pricedVersion = "";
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
      redraw.Fire();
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
    if (moved) redraw.Fire();
  });

  /**
   * Toggles one card's details in the latch, through the store and read back by value.
   *
   * @param {string} sessionID
   * @returns {void}
   */
  function toggleDetails(sessionID) {
    const next = { ...details, [sessionID]: details[sessionID] !== true };
    details = next;
    detailsValue.Set(next);
    redraw.Fire();
  }

  // The lanes tip's controller: created with the panel, driven by T5b's blocks through the seam,
  // and closed outright when the window hides or the panel closes.
  const tip = createTipController({
    after: (seconds, run) => task.delay(seconds, run),
    stop: (handle) => {
      task.cancel(handle);
    },
    onChange: () => {
      redraw.Fire();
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
      redraw.Fire();
    },
    motion,
    tip,
    tipText: blockTip,
  });

  // The visibility latch (carry-over 4): while the window is hidden the live layer still
  // receives its events and the data version still moves, but the memo reads the version last
  // seen while visible. Showing the window again takes the current version once and rebuilds.
  let seenVersion = live.fleet.changed.Version();
  /** The last frame version offered while visible; hidden renders offer this same version back. */
  let seenFrame = "";
  App.VisibilityChanged.Connect((shown) => {
    visible = shown;
    motion.sync();
    if (!shown) {
      lanesRegion.hide();
      tip.close();
      clock.sync(false);
      return;
    }
    seenVersion = live.fleet.changed.Version();
    redraw.Fire();
  });
  App.ReducedMotionChanged.Connect((next) => {
    reduced = next;
    motion.sync();
    redraw.Fire();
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

  /** Cycles keyboard focus through the waiting cards, as 0.2.2's needs-you button did. */
  function cycleWaiting() {
    if (shownFleet === undefined) return;
    const waitingMembers = members(shownFleet).filter((member) => member.status === "waiting");
    if (waitingMembers.length === 0) return;
    const next = waitingMembers[waitingCursor % waitingMembers.length];
    waitingCursor += 1;
    if (next === undefined) return;
    // `ui.each` keys the card itself, so its row takes the focus, which moves to the card inside.
    const root = next.sessionID === shownFleet.root.sessionID;
    Layout.Focus(root ? "card-row-root" : `card-row-${next.sessionID}`);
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
   * @returns {Readonly<{ fleet: FleetView, lanes: LanesView }> | undefined}
   */
  function fleetParts() {
    const family = live.fleet.family();
    if (family === undefined) return undefined;
    const pricedMembers = [family.root, ...family.children, ...family.descendants];
    const version = `${seenVersion}:${pricedMembers
      .map((member) => member.id)
      .sort()
      .join(",")}`;
    if (version !== pricedVersion) {
      pricedVersion = version;
      // SAFETY: the live seam is the adapter's own surface with the transcript typed as the
      // model reads it, and the members are its family records — the shape `prices` takes, apart
      // from fields the model never reads (a member's project, its maybe-absent folder).
      pricedTable = pricesClient.prices(
        /** @type {Parameters<typeof pricesClient.prices>[0]} */ (
          /** @type {unknown} */ (live.fleet)
        ),
        /** @type {Parameters<typeof pricesClient.prices>[1]} */ (
          /** @type {unknown} */ (pricedMembers)
        ),
      );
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
        lines: linesOf,
        prices: pricedTable,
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
   * @param {FleetView | undefined} fleet
   * @returns {void}
   */
  function followClock(fleet) {
    clock.sync(clockWanted({ enabled: enabled(), drawing, visible, live: liveMembers(fleet) }));
  }

  // A withdrawn half keeps no wake and no tip: the next window's clock starts its own.
  ctx.Disposing.Connect(() => {
    clock.dispose();
    lanesRegion.dispose();
    motion.dispose();
    tip.close();
  });

  attachPill(ctx, { enabled, panelId: PANEL_ID, root: () => data.root() });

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
      lanesRegion.hide();
      clock.sync(false);
      motion.sync();
      tip.close();
      live.fleet.panel(false);
    },
    render: (view, props) => {
      drawing = props.active === true;
      reduced = view.reducedMotion;
      live.fleet.panel(drawing && enabled());
      // Without the host's nodes and the shared view the panel has nothing to draw and nothing
      // true to draw it from: no frame, no clock, and no memo to keep.
      if (ui === undefined || shared === undefined) {
        lanesRegion.hide();
        clock.sync(false);
        return null;
      }
      if (!enabled()) {
        lanesRegion.hide();
        clock.sync(false);
        return null;
      }
      if (!visible) {
        // Offer the last visible version back unchanged. Even the build callback is inert, so a
        // cache miss cannot start model, price or lane work while the window is hidden.
        lanesRegion.hide();
        clock.sync(false);
        return seenFrame === "" ? null : view.Memo(MEMO, seenFrame, () => null);
      }
      seenVersion = live.fleet.changed.Version();
      const dark = view.dark === true;
      const width = props.width;
      // Every input the frame reads is either in this version or read inside the build below.
      // Hidden renders never evaluate any of them afresh; showing takes one new version once.
      const version = `${shared.changed.Version()}:${redraw.Version()}:${seenVersion}:${live.fleet.landed()}:${priceSettles}:${drawing}:${dark}:${width}:${props.height}:${reduced}`;
      seenFrame = version;
      return view.Memo(MEMO, version, () => {
        const now = System.Now();
        const parts = fleetParts();
        const fleet = parts?.fleet;
        shownFleet = fleet;
        followClock(fleet);
        if (fleet === undefined || parts === undefined) {
          lanesRegion.hide();
          return emptyPanel(ui);
        }
        const rows = members(fleet);
        /** @type {Map<string, string>} */
        const versions = new Map();
        for (const member of rows) {
          versions.set(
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
          versions,
          i18n: I18n,
          openable,
          open,
          cycleWaiting,
          detailsOpen: (/** @type {string} */ sessionID) => details[sessionID] === true,
          detailsRevealed: (/** @type {string} */ sessionID) => Object.hasOwn(details, sessionID),
          toggleDetails,
        };
        return familyPanel(
          ui,
          fleet,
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
          at,
        );
      });
    },
  });
}

module.exports = { PANEL_ID, register };
