// Agent Lanes' native-node region. The bundle owns time geometry; this file owns presentation
// state, host nodes and the arithmetic that turns pointer/key/scroll events into that state.

const {
  DEFAULT_DETAIL_ZOOM,
  DEFAULT_LANES_HEIGHT,
  DETAIL_ZOOMS,
  EDGE_SLACK,
  LANE_AXIS_HEIGHT,
  LANE_BAR_HEIGHT,
  LANE_BLOCK_HEIGHT,
  LANE_BLOCK_INSET,
  LANE_BLOCK_RADIUS,
  LANE_HANDLE_HEIGHT,
  LANE_HEIGHT,
  LANE_KEY_STEP,
  LANE_LABEL_WIDTH,
  LANES_RESERVED,
  MIN_LANES_HEIGHT,
  formatDuration,
  laneGeometry,
  statusLabel,
  stepZoom,
} = require("../model.bundle.js");
const {
  BLOCK_MS,
  CONNECTOR_MS,
  FIT_MS,
  HEIGHT_MS,
  LABEL_DELAY_MS,
  LABEL_MS,
  LIVE_MS,
} = require("./beams.js");
const { connectorLayer, connectorOps, curvePoints } = require("./connectors.js");
const { createVersionGate } = require("../memo-version.js");
const { tipHeightForRows, tipNode, tipPlacement, tipScrolls } = require("./tip.js");

/**
 * One bounded version per host memo key: the host refuses a version over 4,096 units, and this
 * region's aggregate versions carry the whole family's geometry. Shared by every region in the
 * window (one module instance per window), so a memo key two tabs both use can never mistake one
 * tab's drawing for the other's: the gate's counters never repeat.
 */
const versions = createVersionGate();

/** @typedef {string | number | boolean | null | undefined | readonly MemoVersion[]} MemoVersion */
/** @typedef {import("../model.bundle.js").BlockBox} BlockBox */
/** @typedef {import("../model.bundle.js").LaneBox} LaneBox */
/** @typedef {import("../model.bundle.js").LanesGeometry} LanesGeometry */
/** @typedef {Parameters<typeof laneGeometry>[0]} LanesView */
/** @typedef {NonNullable<Parameters<typeof laneGeometry>[3]>} LaneScale */
/** @typedef {import("./tip.js").TipRow} TipRow */
/**
 * @typedef {Readonly<{
 *   value: (key: string, target: number) => number,
 *   cancel: (key: string) => void,
 *   setLanesVisible: (visible: boolean, deferSync?: boolean) => void,
 *   move: (key: string, curve: "linear" | "standard" | "out" | "beam", duration: number, from: number, to: number) => boolean,
 *   start: (key: string, curve: "linear" | "standard" | "out" | "beam", duration: number, delay?: number) => boolean,
 *   clear: () => void,
 *   clearLanes: () => void,
 *   progress: (key: string) => number,
 *   serial: () => number,
 * }>} FrameLoop
 */
/**
 * @typedef {Readonly<{
 *   close: () => void,
 *   state: () => import("./tip.js").TipState,
 *   enter: (placement: import("./tip.js").Placement) => boolean,
 *   focus: (placement: import("./tip.js").Placement) => boolean,
 *   leave: () => void,
 *   place: (placement: import("./tip.js").Placement) => void,
 *   enterTip: () => void,
 * }>} TipController
 */
/** @typedef {Readonly<{ Date: I18nService["Date"], Number: I18nService["Number"] }>} ClockI18n */
/**
 * @typedef {Readonly<{
 *   state: StoreValue<Readonly<{ open: boolean, height: number }>>,
 *   zoom: StoreValue<number>,
 *   announce: (message: string, politeness?: "polite") => void,
 *   focus: (key: string) => void,
 *   invalidate: () => void,
 *   motion: FrameLoop,
 *   tip: TipController,
 *   tipText: (lane: LaneBox, block: BlockBox, i18n: ClockI18n | undefined) => readonly TipRow[],
 * }>} RegionDeps
 */

/**
 * The 0.2.2 hints, one per scale. A segmented item has no hint of its own
 * (`UiSegmentedItem`, opencode.d.ts:3862-3871), so the control's tooltip carries
 * the active one.
 *
 * @type {Readonly<Record<LaneScale, string>>}
 */
const SCALE_HINTS = {
  fit: "Whole session; older time is compressed",
  detail: "True time scale; scroll for earlier work",
};

/** One arrow key's scroll step, as a focused browser scroller moves. */
const SCROLL_KEY_STEP = 40;
/** Room the now label's short text takes, ending 4 pt before its line. */
const NOW_LABEL_WIDTH = 26;
/** Room kept around the visible part of the plot when windowing: two lanes and a few ticks. */
const OVERSCAN_Y = LANE_HEIGHT * 2;
const OVERSCAN_X = 64;

/**
 * The visible part of the track, in track coordinates, grown by the overscan. Everything the
 * track builds is tested against it, so a long session draws only what the plot can show.
 *
 * @typedef {Readonly<{ left: number, right: number, top: number, bottom: number }>} TrackWindow
 */

/**
 * @param {number} start
 * @param {number} size
 * @param {TrackWindow} win
 * @returns {boolean}
 */
function spansX(start, size, win) {
  return start + size > win.left && start < win.right;
}

/**
 * @param {number} top
 * @param {number} size
 * @param {TrackWindow} win
 * @returns {boolean}
 */
function spansY(top, size, win) {
  return top + size > win.top && top < win.bottom;
}

/** One chunk stays well inside the host's canvas caps (2,048 ops, 16,384 units, contract 1.22). */
const CANVAS_CHUNK_OPS = 1_024;
const CANVAS_CHUNK_UNITS = 8_192;

/**
 * The complexity units one canvas op spends, as the contract estimates them: a path
 * `max(8, bytes / 8)`, an arc 32, a polygon or polyline its vertices, a rect 4, a line 2.
 *
 * @param {CanvasOp} op
 * @returns {number}
 */
function canvasOpUnits(op) {
  if (op.kind === "path") return Math.max(8, Math.floor((op.d ?? "").length / 8));
  if (op.kind === "arc") return 32;
  if (op.kind === "polygon" || op.kind === "polyline") return op.points?.length ?? 1;
  if (op.kind === "rect") return 4;
  if (op.kind === "line") return 2;
  return 1;
}

/**
 * Splits one layer's ops into canvases the host draws whole, each carrying the version values
 * of its own entries so an unchanged chunk is not rebuilt. The host truncates a canvas past its
 * caps; a big family in Fit scale can put every block and handoff in view at once.
 *
 * @param {readonly Readonly<{ op: CanvasOp, version: MemoVersion }>[]} entries
 * @returns {readonly Readonly<{ ops: CanvasOp[], version: MemoVersion[] }>[]}
 */
function canvasChunks(entries) {
  /** @type {Array<Readonly<{ ops: CanvasOp[], version: MemoVersion[] }>>} */
  const chunks = [];
  /** @type {CanvasOp[]} */
  let ops = [];
  /** @type {MemoVersion[]} */
  let versions = [];
  let units = 0;
  for (const entry of entries) {
    const cost = canvasOpUnits(entry.op);
    if (ops.length > 0 && (ops.length >= CANVAS_CHUNK_OPS || units + cost > CANVAS_CHUNK_UNITS)) {
      chunks.push({ ops, version: versions });
      ops = [];
      versions = [];
      units = 0;
    }
    ops.push(entry.op);
    versions.push(entry.version);
    units += cost;
  }
  if (ops.length > 0) chunks.push({ ops, version: versions });
  return chunks;
}

/**
 * One lane's row is in the window when its band is.
 *
 * @param {number} index
 * @param {TrackWindow} win
 * @returns {boolean}
 */
function laneInWindow(index, win) {
  return spansY(LANE_AXIS_HEIGHT + index * LANE_HEIGHT, LANE_HEIGHT, win);
}

/**
 * Liang–Barsky: whether any point of the segment from `a` to `b` lies inside the window.
 *
 * @param {readonly number[]} a
 * @param {readonly number[]} b
 * @param {TrackWindow} win
 * @returns {boolean}
 */
function segmentHitsWindow(a, b, win) {
  const x = a[0] ?? 0;
  const y = a[1] ?? 0;
  const dx = (b[0] ?? 0) - x;
  const dy = (b[1] ?? 0) - y;
  let enter = 0;
  let leave = 1;
  const edges = [
    [-dx, x - win.left],
    [dx, win.right - x],
    [-dy, y - win.top],
    [dy, win.bottom - y],
  ];
  for (const edge of edges) {
    const p = edge[0] ?? 0;
    const q = edge[1] ?? 0;
    if (p === 0) {
      if (q < 0) return false;
      continue;
    }
    const t = q / p;
    if (p < 0) {
      if (t > leave) return false;
      if (t > enter) enter = t;
    } else {
      if (t < enter) return false;
      if (t < leave) leave = t;
    }
  }
  return true;
}

/**
 * Whether a connector's path crosses the window. Both its ends can be off screen while the
 * curve between them is not, so every sampled segment is tested, not just the endpoints.
 *
 * @param {string} d the model's `M … C …` path
 * @param {TrackWindow} win
 * @returns {boolean}
 */
function connectorInWindow(d, win) {
  const points = curvePoints(d);
  for (let index = 1; index < points.length; index += 1) {
    const before = points[index - 1];
    const at = points[index];
    if (before === undefined || at === undefined) continue;
    if (segmentHitsWindow(before, at, win)) return true;
  }
  return false;
}

/**
 * @param {number} panelHeight
 * @returns {Readonly<{ min: number, max: number }>}
 */
function heightBounds(panelHeight) {
  return { min: MIN_LANES_HEIGHT, max: Math.max(MIN_LANES_HEIGHT, panelHeight - LANES_RESERVED) };
}

/**
 * @param {number} value
 * @param {number} panelHeight
 * @returns {number}
 */
function clampHeight(value, panelHeight) {
  const bounds = heightBounds(panelHeight);
  return Math.round(Math.min(bounds.max, Math.max(bounds.min, value)));
}

/**
 * @param {string} key
 * @param {number} current
 * @param {number} panelHeight
 * @returns {number | undefined}
 */
function keyboardHeight(key, current, panelHeight) {
  if (key === "ArrowUp") return clampHeight(current + LANE_KEY_STEP, panelHeight);
  if (key === "ArrowDown") return clampHeight(current - LANE_KEY_STEP, panelHeight);
  if (key === "Home") return MIN_LANES_HEIGHT;
  if (key === "End") return heightBounds(panelHeight).max;
  return undefined;
}

/**
 * @param {number} height
 * @param {number} panelHeight
 * @returns {string}
 */
function heightLabel(height, panelHeight) {
  const current = clampHeight(height, panelHeight);
  return `Agent Lanes height, ${current} px (${MIN_LANES_HEIGHT}–${heightBounds(panelHeight).max})`;
}

/**
 * The one owner of the plot's offset is the region's own mirror: the host's
 * scroll offset is only ever a side effect of the wheel, and its own `x` is
 * ignored (the host opens at 0 while the plot opens at the newest end). A
 * delta moves the mirror and reaching the maximum re-pins it.
 *
 * @param {number} current
 * @param {number} maxX
 * @param {number} dx
 * @returns {Readonly<{ x: number, pinned: boolean }>}
 */
function scrollState(current, maxX, dx) {
  const maximum = Number.isFinite(maxX) ? Math.max(0, maxX) : 0;
  const next = Math.min(
    maximum,
    Math.max(0, (Number.isFinite(current) ? current : 0) + (Number.isFinite(dx) ? dx : 0)),
  );
  return { x: next, pinned: next >= maximum - EDGE_SLACK };
}

/**
 * @param {boolean} pinned
 * @param {string} scale
 * @param {number} current
 * @param {number} maxX
 * @returns {number}
 */
function followOffset(pinned, scale, current, maxX) {
  return pinned && scale === "detail" ? maxX : current;
}

/**
 * @param {number} contentWidth
 * @param {number} contentHeight
 * @param {number} viewportWidth
 * @param {number} viewportHeight
 * @returns {Readonly<{ maxX: number, maxY: number }>}
 */
function scrollLimits(contentWidth, contentHeight, viewportWidth, viewportHeight) {
  return {
    maxX: Math.max(0, contentWidth - viewportWidth),
    maxY: Math.max(0, contentHeight - viewportHeight),
  };
}

/**
 * The panel pads its content by 12 pt a side, and the lanes region bleeds over it
 * (`mx: -12`), so its own width is the panel's: the track takes what the label
 * column leaves.
 *
 * @param {number} panelWidth
 * @returns {number}
 */
function regionViewport(panelWidth) {
  return Math.max(1, panelWidth - LANE_LABEL_WIDTH);
}

/**
 * @param {string} key
 * @param {string} current
 * @returns {string | undefined}
 */
function scaleForKey(key, current) {
  const scale = current === "fit" ? "fit" : "detail";
  if (key === "Home" || key === "ArrowLeft" || key === "ArrowUp") {
    return key === "Home" || scale === "detail" ? "fit" : scale;
  }
  if (key === "End" || key === "ArrowRight" || key === "ArrowDown") {
    return key === "End" || scale === "fit" ? "detail" : scale;
  }
  return undefined;
}

/**
 * @param {number} index
 * @returns {Readonly<{ laneTop: number, blockTop: number, centerY: number }>}
 */
function laneMetrics(index) {
  const laneTop = index * LANE_HEIGHT;
  return { laneTop, blockTop: laneTop + LANE_BLOCK_INSET, centerY: laneTop + LANE_HEIGHT / 2 };
}

/**
 * @param {LaneBox} lane
 * @param {BlockBox} block
 * @returns {string | undefined}
 */
function blockText(lane, block) {
  return block.label ?? lane.title;
}

/**
 * @param {LaneBox} lane
 * @param {BlockBox} block
 * @returns {string}
 */
function blockAccessibleLabel(lane, block) {
  return `${lane.agent}: ${blockText(lane, block) ?? "Execution"}, ${statusLabel(block.status)}`;
}

/**
 * @param {View} view
 * @param {string} key
 * @param {MemoVersion} version
 * @param {() => UiNode} build
 * @returns {UiNode}
 */
function memoNode(view, key, version, build) {
  const node = view.Memo(key, versions.version(key, version), build);
  // SAFETY: every builder passed here returns a node; none of the region's builders returns null.
  return /** @type {UiNode} */ (node);
}

/**
 * A memo whose version the gate already bounded (the track's token is also read by the plot), so
 * it is not gated twice.
 *
 * @param {View} view
 * @param {string} key
 * @param {number | undefined} token
 * @param {() => UiNode} build
 * @returns {UiNode}
 */
function tokenNode(view, key, token, build) {
  const node = view.Memo(key, token, build);
  // SAFETY: buildTrack always returns a node.
  return /** @type {UiNode} */ (node);
}

/**
 * @param {number} value
 * @returns {number}
 */
function validZoom(value) {
  return DETAIL_ZOOMS.includes(value) ? value : DEFAULT_DETAIL_ZOOM;
}

/**
 * @param {BlockBox["status"]} status
 * @returns {Readonly<{ fill: Color, border: Color, text: Color }>}
 */
function blockTone(status) {
  if (status === "running") {
    return { fill: "text-interactive", border: "text-interactive", text: "text-strong" };
  }
  if (status === "waiting") {
    return { fill: "status-warning", border: "status-warning", text: "text-strong" };
  }
  if (status === "failed") {
    return { fill: "status-danger", border: "status-danger", text: "text-strong" };
  }
  if (status === "done") return { fill: "surface-2", border: "border-base", text: "text-weak" };
  return { fill: "bg-base", border: "border-strong", text: "text-weak" };
}

/**
 * One canvas layer: a chunk of ops as its own memo, so a big family's drawing is split across
 * canvases instead of truncated by the host's caps. `version` is the exact version of this
 * chunk's entries, so an unchanged chunk is not rebuilt.
 *
 * @param {UiLibrary} ui
 * @param {View} view
 * @param {Readonly<{ key: string, version: MemoVersion, ops: CanvasOp[], width: number, height: number, label?: string, opacity?: number }>} at
 * @returns {UiNode}
 */
function canvasChunk(ui, view, at) {
  return memoNode(view, at.key, at.version, () => {
    /** @type {UiCanvasProps} */
    const props = {
      key: at.key,
      role: at.label === undefined ? "none" : "img",
      w: at.width,
      h: at.height,
      viewBox: [at.width, at.height],
      pin: { left: 0, top: 0 },
    };
    if (at.label !== undefined) props.label = at.label;
    if (at.opacity !== undefined) props.opacity = at.opacity;
    props.shapes = at.ops;
    return ui.canvas(props);
  });
}

/**
 * One region per panel mount. Host data stays in `lanes`; everything held here is presentation
 * state or derived geometry, never a second session/status cache.
 *
 * @param {RegionDeps} deps
 * @returns {Readonly<{
 *   mount: (ui: UiLibrary, view: View, lanes: LanesView, now: number, width: number, height: number, active: boolean, i18n: ClockI18n | undefined) => UiNode | undefined,
 *   isOpen: () => boolean,
 *   hide: () => void,
 *   recover: () => void,
 *   dispose: () => void,
 * }>}
 */
function createLanesRegion(deps) {
  let open = deps.state.Get().open;
  let height = deps.state.Get().height;
  /** @type {LaneScale} */
  let scale = "detail";
  let zoom = validZoom(deps.zoom.Get());
  let panelHeight = 0;
  let panelWidth = 0;
  let pinned = true;
  let scrollX = 0;
  let scrollY = 0;
  /** The height a drag started from. @type {number | undefined} */
  let drag;
  let ready = false;
  let disposed = false;
  /** @type {string | undefined} */
  let inspected;
  /** @type {LanesGeometry | undefined} */
  let activeGeometry;
  /** @type {string | undefined} */
  let familyID;
  /** @type {ClockI18n | undefined} */
  let activeI18n;
  /** The inputs the held geometry was built from; identity is content for the frozen family lists. */
  /** @type {LanesView | undefined} */
  let cachedLanes;
  let cachedViewport = 0;
  /** @type {LaneScale | undefined} */
  let cachedScale;
  let cachedZoom = 0;
  let cachedNow = 0;
  /**
   * Moves only when the geometry is rebuilt. Every version that described the geometry by
   * serializing it names this serial instead, so an unchanged drawing costs one number.
   */
  let geometrySerial = 0;
  /** @type {LanesGeometry | undefined} */
  let cachedGeometry;
  /** @type {Map<string, number>} */
  let positions = new Map();
  /** @type {Set<string>} */
  let seenBlocks = new Set();
  /** @type {Set<string>} */
  let seenConnectors = new Set();
  /** @type {Connection[]} */
  const connections = [];

  // The stores are read with `Get`: the host fires a stored value's `Changed` with null.
  connections.push(
    deps.state.Changed.Connect(() => {
      const next = deps.state.Get();
      if (next.open === open && next.height === height) return;
      open = next.open;
      height = next.height;
      if (!open) {
        inspected = undefined;
        deps.tip.close();
      }
      deps.motion.cancel("height");
      deps.motion.setLanesVisible(open);
      deps.invalidate();
    }),
  );
  connections.push(
    deps.zoom.Changed.Connect(() => {
      const next = validZoom(deps.zoom.Get());
      if (next === zoom) return;
      zoom = next;
      pinned = true;
      deps.invalidate();
    }),
  );

  /** @returns {number} */
  function displayHeight() {
    return deps.motion.value("height", open ? height : 0);
  }

  /** @returns {void} */
  function writeState() {
    deps.state.Set({ open, height });
  }

  /**
   * @param {number} next
   * @param {boolean} announce
   * @param {boolean} instant
   * @returns {boolean}
   */
  function resize(next, announce, instant) {
    const bounded = clampHeight(next, panelHeight);
    if (bounded === height) return false;
    const from = displayHeight();
    height = bounded;
    writeState();
    if (instant) deps.motion.cancel("height");
    else deps.motion.move("height", "out", HEIGHT_MS, from, height);
    if (announce) deps.announce(`Agent Lanes height, ${height} px`, "polite");
    deps.invalidate();
    return true;
  }

  /** @param {boolean} next @returns {void} */
  function setOpen(next) {
    if (next === open) return;
    const from = displayHeight();
    open = next;
    if (!open) {
      inspected = undefined;
      deps.tip.close();
    }
    writeState();
    deps.motion.move("height", "out", HEIGHT_MS, from, open ? height : 0);
    deps.motion.setLanesVisible(open);
    deps.invalidate();
  }

  /**
   * @param {string | undefined} next
   * @param {boolean} moveFocus
   * @returns {void}
   */
  function selectScale(next, moveFocus) {
    if (next !== "fit" && next !== "detail") return;
    pinned = true;
    scale = next;
    if (moveFocus) deps.focus(`lanes-scale-${next}`);
    deps.invalidate();
  }

  /** @param {1 | -1} direction @returns {void} */
  function zoomBy(direction) {
    const next = stepZoom(zoom, direction);
    if (next === zoom) return;
    pinned = true;
    zoom = next;
    deps.zoom.Set(next);
    deps.invalidate();
  }

  /**
   * Whether the geometry of this view reads `now` at all: a live block extends to it, and the now
   * marker is placed at it. Every other block is placed from its own timestamps, so a frame that
   * only advances the clock must not rebuild the geometry.
   *
   * @param {LanesView} lanes
   * @returns {boolean}
   */
  function readsNow(lanes) {
    for (const lane of lanes.lanes) {
      for (const block of lane.blocks) {
        if (block.end === undefined) return true;
      }
    }
    return false;
  }

  /**
   * The geometry for this frame, rebuilt only when one of its real inputs changed. The family
   * view is a frozen value: one identity is one content, so identity is exact here. `now` is
   * compared only when the geometry reads it, and the serial it returns moves only on a rebuild.
   *
   * @param {LanesView} lanes
   * @param {number} now
   * @param {number} viewport
   * @returns {LanesGeometry | undefined}
   */
  function geometryFor(lanes, now, viewport) {
    if (!open) return cachedGeometry;
    if (
      cachedGeometry !== undefined &&
      lanes === cachedLanes &&
      viewport === cachedViewport &&
      scale === cachedScale &&
      zoom === cachedZoom &&
      (!readsNow(lanes) || now === cachedNow)
    ) {
      return cachedGeometry;
    }
    cachedLanes = lanes;
    cachedViewport = viewport;
    cachedScale = scale;
    cachedZoom = zoom;
    cachedNow = now;
    cachedGeometry = laneGeometry(lanes, now, viewport, scale, zoom);
    geometrySerial += 1;
    return cachedGeometry;
  }

  /**
   * @param {string} key
   * @param {number} target
   * @returns {number}
   */
  function position(key, target) {
    return deps.motion.value(key, target);
  }

  /**
   * The visible part of the track in track coordinates, with the overscan: the plot's offset is
   * the region's mirror, and the label column covers nothing of the track it starts after.
   *
   * @param {number} plotHeight
   * @returns {TrackWindow}
   */
  function trackWindow(plotHeight) {
    return {
      left: scrollX - OVERSCAN_X,
      right: scrollX + regionViewport(panelWidth) + OVERSCAN_X,
      top: scrollY - OVERSCAN_Y,
      bottom: scrollY + Math.max(0, plotHeight) + OVERSCAN_Y,
    };
  }

  /**
   * @param {LanesGeometry} geometry
   * @param {boolean} reduced
   * @returns {void}
   */
  function observe(geometry, reduced) {
    /** @type {Set<string>} */
    const blocks = new Set();
    /** @type {Set<string>} */
    const connectors = new Set();
    for (const lane of geometry.lanes) {
      for (const block of lane.blocks) {
        blocks.add(block.id);
        if (ready && !reduced && !seenBlocks.has(block.id)) {
          deps.motion.start(`enter:${block.id}`, "standard", BLOCK_MS);
          deps.motion.start(`label:${block.id}`, "out", LABEL_MS, LABEL_DELAY_MS);
        }
      }
    }
    for (const link of geometry.connectors) {
      connectors.add(link.id);
      if (ready && !reduced && !seenConnectors.has(link.id)) {
        deps.motion.start(`draw:${link.id}`, "out", CONNECTOR_MS);
      }
    }
    seenBlocks = blocks;
    seenConnectors = connectors;

    /** @type {Map<string, number>} */
    const next = new Map();
    /** @type {Set<string>} */
    const live = new Set();
    for (const lane of geometry.lanes) {
      for (const block of lane.blocks) {
        next.set(`x:${block.id}`, block.x);
        next.set(`w:${block.id}`, block.width);
        if (block.live) live.add(`w:${block.id}`);
      }
    }
    for (const tick of geometry.ticks) next.set(`tick:${tick.key}`, tick.x);
    if (geometry.scale !== "fit") {
      for (const key of positions.keys()) deps.motion.cancel(key);
      positions = next;
      return;
    }
    for (const [key, target] of next) {
      const previous = positions.get(key);
      if (!ready || reduced || previous === undefined) continue;
      if (Math.round(previous) === Math.round(target)) continue;
      const from = position(key, previous);
      const isLive = live.has(key);
      deps.motion.move(key, isLive ? "linear" : "out", isLive ? LIVE_MS : FIT_MS, from, target);
    }
    positions = next;
  }

  /**
   * @param {string} id
   * @returns {{ lane: LaneBox, block: BlockBox, index: number, x: number, w: number } | undefined}
   */
  function findBlock(id) {
    if (activeGeometry === undefined) return undefined;
    for (const [index, lane] of activeGeometry.lanes.entries()) {
      for (const block of lane.blocks) {
        if (block.id !== id) continue;
        return {
          lane,
          block,
          index,
          x: position(`x:${id}`, block.x),
          w: position(`w:${id}`, block.width),
        };
      }
    }
    return undefined;
  }

  /**
   * @param {string} id
   * @returns {TipRow[]}
   */
  function tipLines(id) {
    const found = findBlock(id);
    if (found === undefined || activeGeometry === undefined) return [];
    const [task, ...rest] = deps.tipText(found.lane, found.block, activeI18n);
    /** @type {TipRow[]} */
    const lines = task === undefined ? [] : [task];
    const sourceAgent = activeGeometry.sourceAgent;
    const inbound = activeGeometry.inbound.get(id);
    if (sourceAgent !== undefined && inbound?.has("delegate")) {
      lines.push({ label: "Delegated by", value: sourceAgent });
    }
    if (sourceAgent !== undefined && inbound?.has("followup")) {
      lines.push({ label: "Follow-up from", value: sourceAgent });
    }
    lines.push(...rest);
    return lines;
  }

  /**
   * @param {string} id
   * @returns {import("./tip.js").Placement | undefined}
   */
  function placementFor(id) {
    const found = findBlock(id);
    if (found === undefined) return undefined;
    const block = {
      left: LANE_LABEL_WIDTH + found.x,
      top:
        LANE_BAR_HEIGHT + LANE_AXIS_HEIGHT + found.index * LANE_HEIGHT + LANE_BLOCK_INSET - scrollY,
      width: found.w,
      height: LANE_BLOCK_HEIGHT,
    };
    const placement = tipPlacement(
      block,
      {
        width: Math.max(1, panelWidth),
        height: LANE_BAR_HEIGHT + displayHeight(),
        labelRight: LANE_LABEL_WIDTH,
        axisBottom: LANE_BAR_HEIGHT + LANE_AXIS_HEIGHT,
      },
      tipHeightForRows(tipLines(id)),
      scrollX,
    );
    return placement.w > 0 && placement.h > 0 ? placement : undefined;
  }

  /**
   * @param {string} id
   * @param {"hover" | "focus"} owner
   * @returns {void}
   */
  function inspect(id, owner) {
    const placement = placementFor(id);
    if (placement === undefined) return;
    const accepted = owner === "focus" ? deps.tip.focus(placement) : deps.tip.enter(placement);
    if (!accepted) return;
    inspected = id;
    deps.invalidate();
  }

  /** @returns {void} */
  function dismiss() {
    const id = inspected;
    const owner = deps.tip.state().owner;
    inspected = undefined;
    deps.tip.close();
    if (id !== undefined && owner === "focus") deps.focus(`lane-block:${id}`);
    deps.invalidate();
  }

  /** @returns {void} */
  function replaceTip() {
    if (inspected === undefined) return;
    const placement = placementFor(inspected);
    if (placement === undefined) {
      inspected = undefined;
      deps.tip.close();
      deps.invalidate();
      return;
    }
    deps.tip.place(placement);
  }

  /**
   * Moves the region's own offset by deltas and re-pins at the end. The host's
   * scroll offset is never an input: the plot is a canvas, not a scroll
   * container, so this mirror is the only owner.
   *
   * @param {number} dx
   * @param {number} dy
   * @param {number} maxX
   * @param {number} maxY
   * @returns {void}
   */
  function applyScroll(dx, dy, maxX, maxY) {
    const horizontal = scrollState(scrollX, maxX, dx);
    scrollX = horizontal.x;
    pinned = horizontal.pinned;
    scrollY = Math.min(Math.max(0, maxY), Math.max(0, scrollY + dy));
    replaceTip();
    deps.invalidate();
  }

  /**
   * Arrows on the focused plot scroll both ways; Home and End go to the oldest and newest time.
   *
   * @param {string} key
   * @param {number} maxX
   * @param {number} maxY
   * @returns {boolean}
   */
  function scrollByKey(key, maxX, maxY) {
    if (key === "Home") applyScroll(-scrollX, 0, maxX, maxY);
    else if (key === "End") applyScroll(maxX - scrollX, 0, maxX, maxY);
    else if (key === "ArrowLeft") applyScroll(-SCROLL_KEY_STEP, 0, maxX, maxY);
    else if (key === "ArrowRight") applyScroll(SCROLL_KEY_STEP, 0, maxX, maxY);
    else if (key === "ArrowUp") applyScroll(0, -SCROLL_KEY_STEP, maxX, maxY);
    else if (key === "ArrowDown") applyScroll(0, SCROLL_KEY_STEP, maxX, maxY);
    else return false;
    return true;
  }

  /** Full removal, unlike collapse: no old-family work may survive into the next frame. */
  function hide() {
    activeGeometry = undefined;
    cachedGeometry = undefined;
    cachedLanes = undefined;
    cachedScale = undefined;
    positions = new Map();
    seenBlocks = new Set();
    seenConnectors = new Set();
    scrollX = 0;
    scrollY = 0;
    pinned = true;
    drag = undefined;
    inspected = undefined;
    familyID = undefined;
    activeI18n = undefined;
    deps.tip.close();
    deps.motion.clearLanes();
    deps.motion.setLanesVisible(false);
  }

  /**
   * @param {UiLibrary} ui
   * @param {View} view
   * @param {LanesView} lanes
   * @param {number} now
   * @param {number} width
   * @param {number} heightValue
   * @param {boolean} active
   * @param {ClockI18n | undefined} i18n
   * @returns {UiNode | undefined}
   */
  function mount(ui, view, lanes, now, width, heightValue, active, i18n) {
    if (disposed) return undefined;
    if (!active) {
      hide();
      return undefined;
    }
    if (lanes.from === undefined) {
      hide();
      return undefined;
    }
    const nextFamily =
      lanes.lanes.find((lane) => lane.root)?.sessionID ?? lanes.lanes[0]?.sessionID;
    if (familyID !== undefined && familyID !== nextFamily) hide();
    familyID = nextFamily;
    panelHeight = heightValue;
    panelWidth = width;
    activeI18n = i18n;
    const bounded = clampHeight(height, panelHeight);
    if (bounded !== height) {
      const from = displayHeight();
      height = bounded;
      writeState();
      if (drag === undefined) deps.motion.move("height", "out", HEIGHT_MS, from, height);
      else deps.motion.cancel("height");
    }
    // A render may change visibility, but it may never enter task.wait itself.
    deps.motion.setLanesVisible(open && active, true);
    if (view.reducedMotion) deps.motion.clear();
    const geometry = geometryFor(lanes, now, regionViewport(width));
    activeGeometry = geometry;
    if (geometry !== undefined && open) observe(geometry, view.reducedMotion);
    const tipState = deps.tip.state();
    if (!tipState.open && tipState.owner === undefined) inspected = undefined;
    if (inspected !== undefined && findBlock(inspected) === undefined) {
      inspected = undefined;
      deps.tip.close();
    }
    const display = displayHeight();
    const limits =
      geometry === undefined
        ? { maxX: 0, maxY: 0 }
        : scrollLimits(geometry.width, geometry.height, regionViewport(width), display);
    if (geometry !== undefined) {
      scrollX = Math.min(
        limits.maxX,
        Math.max(0, followOffset(pinned, scale, scrollX, limits.maxX)),
      );
      scrollY = Math.min(limits.maxY, Math.max(0, scrollY));
    }

    // Everything the track draws, named one input at a time: the geometry by its serial (it only
    // moves when the geometry is rebuilt), the animated values by the motion's serial, and the
    // region's own state. Nothing here serializes the family, so a frame costs a handful of
    // numbers however long the session is.
    const trackVersion =
      geometry === undefined
        ? undefined
        : versions.version("lanes-track", [
            geometrySerial,
            deps.motion.serial(),
            scrollX,
            scrollY,
            scale,
            inspected,
            open,
            active,
          ]);

    /**
     * @param {LanesGeometry} measured
     * @returns {UiNode}
     */
    function buildTrack(measured) {
      const win = trackWindow(display);
      /** @type {UiNode[]} */
      const grid = [];
      /** @type {UiNode[]} */
      const rows = [];
      /** @type {UiNode[]} */
      const blocks = [];
      /** @type {UiNode[]} */
      const labels = [];
      /** @type {Array<Readonly<{ op: CanvasOp, version: MemoVersion }>>} */
      const edgeOps = [];
      /** @type {Array<Readonly<{ op: CanvasOp, version: MemoVersion }>>} */
      const unknownOps = [];
      for (const tick of measured.ticks) {
        const x = position(`tick:${tick.key}`, tick.x);
        if (!spansX(x, 1, win)) continue;
        grid.push(
          memoNode(view, `lane-grid:${tick.key}`, [x, measured.height], () =>
            ui.box({
              key: `lane-grid:${tick.key}`,
              role: "none",
              w: 1,
              h: Math.max(0, measured.height - 16),
              pin: { left: x, top: 16 },
              fill: "border-weak",
            }),
          ),
        );
      }
      for (const [index, lane] of measured.lanes.entries()) {
        if (!laneInWindow(index, win)) continue;
        const metrics = laneMetrics(index);
        /** @type {UiFrameProps} */
        const rowProps = {
          key: `lane-row:${lane.sessionID}`,
          role: "none",
          w: measured.width,
          h: LANE_HEIGHT,
          pin: { left: 0, top: LANE_AXIS_HEIGHT + metrics.laneTop },
          border: "border-weak",
          borderSides: [0, 0, 1, 0],
        };
        if (lane.root) rowProps.fill = "surface-hover";
        rows.push(ui.frame(rowProps, []));
        for (const block of lane.blocks) {
          const x = position(`x:${block.id}`, block.x);
          const targetWidth = position(`w:${block.id}`, block.width);
          const enter = deps.motion.progress(`enter:${block.id}`);
          const w = Math.max(0, targetWidth);
          const visualWidth = Math.max(0, w * enter);
          const y = LANE_AXIS_HEIGHT + metrics.blockTop;
          // A block outside the window draws nothing the plot can show; its lane is in view, so
          // its vertical band is too.
          if (!spansX(x, w, win)) continue;
          const tone = blockTone(block.status);
          const common = [
            x,
            y,
            w,
            block.status,
            open,
            active,
            blockAccessibleLabel(lane, block),
            lane.agent,
          ];
          const visualCommon = [x, y, visualWidth, block.status, open, active];
          /** @type {UiNode[]} */
          const visuals = [];
          if (block.status !== "unknown") {
            visuals.push(
              memoNode(view, `lane-block-bg:${block.id}`, visualCommon, () => {
                /** @type {UiBoxProps} */
                const props = {
                  key: `lane-block-bg:${block.id}`,
                  role: "none",
                  w: visualWidth,
                  h: LANE_BLOCK_HEIGHT,
                  pin: { left: 0, top: 0 },
                  radius: LANE_BLOCK_RADIUS,
                  clip: LANE_BLOCK_RADIUS,
                  fill: tone.fill,
                };
                if (block.status === "done") {
                  props.border = tone.border;
                  props.borderWidth = 1;
                } else props.opacity = 0.16;
                return ui.box(props, []);
              }),
            );
            if (block.status !== "done") {
              visuals.push(
                memoNode(view, `lane-block-border:${block.id}`, visualCommon, () =>
                  ui.box({
                    key: `lane-block-border:${block.id}`,
                    role: "none",
                    w: visualWidth,
                    h: LANE_BLOCK_HEIGHT,
                    pin: { left: 0, top: 0 },
                    radius: LANE_BLOCK_RADIUS,
                    border: tone.border,
                    borderWidth: 1,
                    opacity: 0.42,
                  }),
                ),
              );
            }
          }
          blocks.push(
            memoNode(view, `lane-block:${block.id}`, [...common, enter], () =>
              ui.box(
                {
                  key: `lane-block:${block.id}`,
                  role: "img",
                  label: blockAccessibleLabel(lane, block),
                  focusable: open && active && w > 0,
                  disabled: !open || !active || w <= 0,
                  w,
                  h: LANE_BLOCK_HEIGHT,
                  pin: { left: x, top: y },
                  radius: LANE_BLOCK_RADIUS,
                  onHover: (event) => {
                    if (event.entered === true) inspect(block.id, "hover");
                    else if (inspected === block.id) deps.tip.leave();
                  },
                  onPress: () => inspect(block.id, "focus"),
                },
                visuals,
              ),
            ),
          );
          const text = blockText(lane, block);
          if (text !== undefined && text !== "" && block.labelWidth > 0 && w > 0) {
            const labelWidth = Math.min(block.labelWidth, w);
            const opacity = deps.motion.progress(`label:${block.id}`);
            labels.push(
              memoNode(
                view,
                `lane-block-label:${block.id}`,
                [x, y, labelWidth, opacity, tone.text, text],
                () =>
                  ui.text(text, {
                    key: `lane-block-label:${block.id}`,
                    role: "none",
                    w: labelWidth,
                    h: LANE_BLOCK_HEIGHT,
                    pin: { left: x, top: y },
                    pl: 6,
                    pr: 2,
                    size: 11,
                    lineHeight: LANE_BLOCK_HEIGHT,
                    noWrap: true,
                    truncate: true,
                    color: tone.text,
                    opacity,
                  }),
              ),
            );
          }
          if (visualWidth <= 0) continue;
          if (block.status === "unknown") {
            unknownOps.push({
              op: {
                kind: "rect",
                rect: [x, y, visualWidth, LANE_BLOCK_HEIGHT],
                radius: LANE_BLOCK_RADIUS,
                stroke: "border-strong",
                strokeWidth: 1,
                dash: [2, 2],
              },
              version: [block.id, x, y, visualWidth],
            });
            continue;
          }
          if (block.status === "done") continue;
          const version = [block.id, x, y, visualWidth, block.status];
          const right = x + visualWidth;
          if (block.status === "running") {
            const edgeWidth = Math.min(2, visualWidth);
            edgeOps.push({
              op: {
                kind: "rect",
                rect: [right - edgeWidth, y, edgeWidth, LANE_BLOCK_HEIGHT],
                fill: tone.fill,
              },
              version,
            });
            continue;
          }
          const waiting = block.status === "waiting";
          const edgeWidth = waiting ? Math.min(4, visualWidth) : Math.min(6, visualWidth);
          const edgeHeight = waiting ? LANE_BLOCK_HEIGHT : 6;
          const left = right - (waiting ? edgeWidth : 1 + edgeWidth);
          const top = waiting ? y : y + 1;
          const normalized = waiting
            ? [
                [0, 0.32],
                [1, 0.5],
                [0, 0.68],
                [0, 1],
                [1, 1],
                [1, 0],
                [0, 0],
              ]
            : [
                [0, 0.14],
                [0.18, 0],
                [0.5, 0.35],
                [0.82, 0],
                [1, 0.14],
                [0.66, 0.5],
                [1, 0.86],
                [0.82, 1],
                [0.5, 0.65],
                [0.18, 1],
                [0, 0.86],
                [0.34, 0.5],
              ];
          edgeOps.push({
            op: {
              kind: "polygon",
              points: normalized.map(([px, py]) => [
                left + (px ?? 0) * edgeWidth,
                top + (py ?? 0) * edgeHeight,
              ]),
              fill: tone.fill,
            },
            version,
          });
        }
      }

      /** @type {UiNode[]} */
      const children = [...grid, ...rows, ...blocks];
      for (const [index, chunk] of canvasChunks(edgeOps).entries()) {
        children.push(
          canvasChunk(ui, view, {
            key: index === 0 ? "lanes-block-edges" : `lanes-block-edges:${index}`,
            version: chunk.version,
            ops: chunk.ops,
            width: measured.width,
            height: measured.height,
          }),
        );
      }
      for (const [index, chunk] of canvasChunks(unknownOps).entries()) {
        children.push(
          canvasChunk(ui, view, {
            key: index === 0 ? "lanes-unknown-blocks" : `lanes-unknown-blocks:${index}`,
            version: chunk.version,
            ops: chunk.ops,
            width: measured.width,
            height: measured.height,
          }),
        );
      }

      /** @type {Map<string, number>} */
      const drawing = new Map();
      const related = open ? inspected : undefined;
      /** The connectors the window can show, plus any the inspected block relates to. */
      const keptLinks = measured.connectors.filter(
        (link) =>
          connectorInWindow(link.d, win) ||
          (related !== undefined && (link.to === related || link.from === related)),
      );
      /** @type {Set<string>} */
      const keptIDs = new Set();
      for (const link of keptLinks) {
        keptIDs.add(link.id);
        drawing.set(link.id, deps.motion.progress(`draw:${link.id}`));
      }
      for (const accent of [false, true]) {
        const layer = connectorLayer(accent);
        const key = accent ? "lanes-connectors-accent" : "lanes-connectors-quiet";
        // The exact inputs of both layers' ops, named one at a time: the links the window keeps,
        // the inspected block, and each draw-on progress. No family-sized string is built.
        const version = [
          keptLinks.map((link) => [link.id, link.from, link.to, link.kind, link.live, link.d]),
          related,
          [...drawing].map(([id, at]) => [id, at]),
        ];
        const ops = connectorOps(measured, accent, related, drawing, (link) =>
          keptIDs.has(link.id),
        );
        for (const [index, chunk] of canvasChunks(
          ops.map((op) => ({ op, version: [op.kind, op.points?.length ?? 0] })),
        ).entries()) {
          children.push(
            canvasChunk(ui, view, {
              key: index === 0 ? key : `${key}:${index}`,
              version: [version, index, chunk.ops.length],
              ops: chunk.ops,
              width: measured.width,
              height: measured.height,
              label: layer.label,
              opacity: layer.opacity,
            }),
          );
        }
      }
      children.push(...labels);
      if (measured.nowX !== undefined) {
        const nowX = measured.nowX;
        children.push(
          ui.box({
            key: "lanes-post-now",
            role: "none",
            w: Math.max(0, measured.width - nowX),
            h: measured.height,
            pin: { left: nowX, top: 0 },
            fill: "bg-base",
            opacity: 0.72,
          }),
          ui.box({
            key: "lanes-now",
            role: "none",
            w: 1,
            h: Math.max(0, measured.height - 16),
            pin: { left: nowX, top: 16 },
            fill: "text-interactive",
            opacity: 0.8,
          }),
        );
      }
      return ui.box(
        {
          key: "lanes-track",
          w: measured.width,
          h: measured.height,
          pin: { left: LANE_LABEL_WIDTH - scrollX, top: -scrollY },
        },
        children,
      );
    }

    const track =
      geometry === undefined
        ? undefined
        : tokenNode(view, "lanes-track", trackVersion, () => buildTrack(geometry));

    /**
     * @param {LanesGeometry} measured
     * @param {TrackWindow} win
     * @returns {UiNode}
     */
    function buildLabels(measured, win) {
      /** @type {UiNode[]} */
      const rows = [];
      for (const [index, lane] of measured.lanes.entries()) {
        if (!laneInWindow(index, win)) continue;
        rows.push(
          ui.text(lane.agent, {
            key: `lane-label:${lane.sessionID}`,
            role: "none",
            w: LANE_LABEL_WIDTH,
            h: LANE_HEIGHT,
            // Pinned by its lane's own offset: a windowed column keeps every row where the
            // whole one would have drawn it.
            pin: { left: 0, top: index * LANE_HEIGHT },
            pl: 12,
            pr: 8,
            size: 11,
            lineHeight: LANE_HEIGHT,
            noWrap: true,
            truncate: true,
            color: lane.root ? "text-chrome" : "text-muted",
            weight: lane.root ? 530 : 400,
            help: lane.title ?? lane.agent,
          }),
        );
      }
      return ui.frame(
        {
          key: "lanes-labels",
          direction: "col",
          w: LANE_LABEL_WIDTH,
          h: measured.lanes.length * LANE_HEIGHT,
          pin: { left: 0, top: LANE_AXIS_HEIGHT - scrollY },
          fill: "bg-base",
          border: "border-weak",
          borderSides: [0, 1, 0, 0],
        },
        rows,
      );
    }

    /**
     * @param {LanesGeometry} measured
     * @param {TrackWindow} win
     * @returns {UiNode}
     */
    function buildAxisTicks(measured, win) {
      /** @type {UiNode[]} */
      const ticks = [];
      for (const tick of measured.ticks) {
        const x = position(`tick:${tick.key}`, tick.x);
        if (!spansX(x, 1, win)) continue;
        ticks.push(
          memoNode(view, `lane-tick:${tick.key}`, [x, tick.label], () =>
            ui.text(tick.label, {
              key: `lane-tick:${tick.key}`,
              role: "none",
              pin: { left: x, top: 3 },
              pl: 4,
              size: 11,
              color: "text-faint",
              tabular: true,
              noWrap: true,
            }),
          ),
        );
      }
      if (measured.nowX !== undefined) {
        const x = measured.nowX;
        // As 0.2.2's now label: content-sized, right edge 4 pt left of the line, so it never
        // covers the newest tick label (the model keeps those 64 pt clear of the line).
        ticks.push(
          ui.box({
            key: "lanes-now-label-bg",
            role: "none",
            w: NOW_LABEL_WIDTH,
            h: LANE_AXIS_HEIGHT,
            pin: { left: x - 4 - NOW_LABEL_WIDTH, top: 0 },
            fill: "bg-base",
          }),
          ui.text("now", {
            key: "lanes-now-label",
            role: "none",
            w: NOW_LABEL_WIDTH,
            pin: { left: x - 4 - NOW_LABEL_WIDTH, top: 3 },
            pl: 4,
            size: 11,
            color: "text-muted",
            tabular: true,
            noWrap: true,
            textAlign: "end",
          }),
        );
      }
      return ui.box(
        {
          key: "lanes-axis-ticks",
          w: measured.width,
          h: LANE_AXIS_HEIGHT,
          pin: { left: LANE_LABEL_WIDTH - scrollX, top: 0 },
          clip: true,
        },
        ticks,
      );
    }

    /**
     * @param {LanesGeometry} measured
     * @param {UiNode} trackNode
     * @param {number} plotHeight
     * @param {Readonly<{ maxX: number, maxY: number }>} plotLimits
     * @returns {UiNode}
     */
    function buildPlot(measured, trackNode, plotHeight, plotLimits) {
      const win = trackWindow(plotHeight);
      const labelsVersion = [
        measured.lanes.map((lane) => [lane.sessionID, lane.agent, lane.title, lane.root]),
        scrollY,
        win.left,
        win.right,
        win.top,
        win.bottom,
      ];
      const labels = memoNode(view, "lanes-labels", labelsVersion, () =>
        buildLabels(measured, win),
      );
      const axisVersion = [
        measured.ticks.map((tick) => [tick.key, tick.x, tick.label]),
        measured.nowX,
        scrollX,
        measured.ticks.map((tick) => position(`tick:${tick.key}`, tick.x)),
      ];
      const axisTicks = memoNode(view, "lanes-axis-ticks", axisVersion, () =>
        buildAxisTicks(measured, win),
      );
      // A canvas, not a scroll container: its `onScroll` is the wheel itself, so the region's
      // mirror stays the only owner of the offset (contract 1.22 has no scroll setter).
      return ui.canvas(
        {
          key: "lanes-plot",
          role: "region",
          label: "Agent lanes",
          w: "full",
          h: plotHeight,
          clip: true,
          focusable: open && active,
          disabled: !open || !active,
          onScroll: (event) => {
            // The host's deltas move the content, as a wheel turned up reads +100; offsets go the
            // other way.
            const dy = -(event.dy ?? 0);
            const shift = event.shift === true;
            // Shift (or a trackpad's own dx) scrolls time; a plain wheel scrolls the lanes,
            // and the timeline when there are no more lanes than the plot shows.
            const dx = -(event.dx ?? 0) + (shift || plotLimits.maxY === 0 ? dy : 0);
            applyScroll(
              dx,
              shift || plotLimits.maxY === 0 ? 0 : dy,
              plotLimits.maxX,
              plotLimits.maxY,
            );
          },
        },
        [
          trackNode,
          labels,
          ui.frame({
            key: "lanes-axis",
            role: "none",
            w: "full",
            h: LANE_AXIS_HEIGHT,
            pin: { left: 0, top: 0 },
            fill: "bg-base",
            border: "border-weak",
            borderSides: [0, 0, 1, 0],
          }),
          axisTicks,
          // Above the ticks, so a label scrolled past the agent names is hidden under it.
          ui.frame({
            key: "lanes-axis-corner",
            role: "none",
            w: LANE_LABEL_WIDTH,
            h: LANE_AXIS_HEIGHT,
            pin: { left: 0, top: 0 },
            fill: "bg-base",
            border: "border-weak",
            borderSides: [0, 1, 1, 0],
          }),
        ],
      );
    }

    const plot =
      geometry === undefined || track === undefined || display <= 0
        ? undefined
        : memoNode(
            view,
            "lanes-plot",
            [display, trackVersion, regionViewport(width), open, active],
            () => buildPlot(geometry, track, display, limits),
          );

    /** @returns {UiNode} */
    function buildHandle() {
      // An overlay straddling the region's top border, as 0.2.2's absolutely positioned
      // handle: it takes no layout height and the bar starts at the region's top.
      return ui.box(
        {
          key: "lanes-height",
          role: "group",
          label: heightLabel(height, panelHeight),
          w: "full",
          h: LANE_HANDLE_HEIGHT,
          pin: { left: 0, top: -5 },
          center: true,
          focusable: true,
          cursor: "row-resize",
          onDrag: (event) => {
            if (event.phase === "down") {
              // The host leaves a drag's button out; it starts one with the left button only.
              if ((event.button ?? "left") !== "left") return;
              drag = height;
              deps.motion.cancel("height");
              deps.invalidate();
              return;
            }
            if (event.cancelled === true || event.phase === "up") {
              drag = undefined;
              deps.invalidate();
              return;
            }
            // Dragging up grows the region. `dy` is the whole distance from the press. `y` is measured from the handle, which moves
            // with the height it sets.
            if (event.phase === "move" && drag !== undefined && event.dy !== undefined) {
              resize(clampHeight(drag - event.dy, panelHeight), false, true);
            }
          },
        },
        [
          ui.box({
            key: "lanes-grip",
            role: "none",
            w: 24,
            h: 3,
            radius: 1.5,
            fill: drag === undefined ? "border-strong" : "text-interactive",
            opacity: drag === undefined ? 0.32 : 0.7,
          }),
        ],
      );
    }

    /**
     * @param {LanesGeometry | undefined} measured
     * @returns {UiNode}
     */
    function buildBar(measured) {
      /** @type {UiNode[]} */
      const children = [
        // 0.2.2 draws the toggle as plain chrome: a chevron and "Lanes", not a button face.
        ui.frame(
          {
            key: "lanes-toggle",
            role: "button",
            // The state is in the name: a frame has no expanded state, and `selected` paints a fill.
            label: `Lanes, details on each block, ${open ? "expanded" : "collapsed"}`,
            direction: "row",
            align: "center",
            gap: 4,
            h: 24,
            pl: 4,
            pr: 6,
            radius: 6,
            focusable: true,
            keys: ["Enter"],
            onPress: () => setOpen(!open),
            onKey: () => setOpen(!open),
          },
          [
            ui.icon(open ? "chevron-down" : "chevron-right", {
              key: "lanes-chevron",
              size: 14,
              color: "icon-weak",
            }),
            ui.text("Lanes", {
              key: "lanes-title",
              size: 11,
              weight: 530,
              color: "text-muted",
              noWrap: true,
            }),
          ],
        ),
      ];
      if (open) {
        children.push(
          ui.frame(
            {
              key: "lanes-scale-frame",
              h: 24,
              keys: ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"],
              onKey: (event) => {
                const next = scaleForKey(event.keyName ?? "", scale);
                if (next !== undefined) selectScale(next, true);
              },
            },
            [
              ui.segmented({
                key: "lanes-scale",
                label: "Time scale",
                help: SCALE_HINTS[scale],
                items: [
                  { id: "fit", key: "lanes-scale-fit", label: "Fit" },
                  { id: "detail", key: "lanes-scale-detail", label: "Detail" },
                ],
                value: scale,
                showLabels: true,
                h: 24,
                onChange: (event) => selectScale(event.value, false),
              }),
            ],
          ),
        );
        if (scale === "detail") {
          children.push(
            ui.iconButton({
              key: "lanes-zoom-out",
              icon: "minus",
              size: "small",
              label: "Zoom out",
              disabled: stepZoom(zoom, -1) === zoom,
              onPress: () => zoomBy(-1),
            }),
            ui.iconButton({
              key: "lanes-zoom-in",
              icon: "plus",
              size: "small",
              label: "Zoom in",
              disabled: stepZoom(zoom, 1) === zoom,
              onPress: () => zoomBy(1),
            }),
          );
        }
      }
      children.push(ui.spacer({ key: "lanes-bar-gap" }));
      if (measured !== undefined) {
        children.push(
          ui.text(formatDuration(measured.span), {
            key: "lanes-span",
            size: 11,
            color: "text-weak",
            tabular: true,
            noWrap: true,
          }),
        );
      }
      return ui.row(
        { key: "lanes-bar", h: LANE_BAR_HEIGHT, gap: 8, align: "center", pl: 4, pr: 14 },
        children,
      );
    }

    const handle = open
      ? memoNode(view, "lanes-height", [height, panelHeight, drag !== undefined], buildHandle)
      : undefined;
    const bar = memoNode(
      view,
      "lanes-bar",
      [open, scale, zoom, geometry?.span, height, panelHeight],
      () => buildBar(geometry),
    );
    /** @type {UiNode[]} */
    const sections = [];
    sections.push(bar);
    if (plot !== undefined) sections.push(plot);
    // The handle overlays the region's top border; the tip stays above it, as 0.2.2's z-order.
    if (handle !== undefined) sections.push(handle);
    if (tipState.open && inspected !== undefined) {
      const placement = placementFor(inspected);
      if (placement === undefined) {
        inspected = undefined;
        deps.tip.close();
      } else {
        sections.push(
          tipNode(ui, placement, tipLines(inspected), {
            scrolls: tipScrolls(tipLines(inspected)),
            onHover: (entered) => {
              if (entered) deps.tip.enterTip();
              else deps.tip.leave();
            },
          }),
        );
      }
    }
    if (active) ready = true;
    return ui.frame(
      {
        key: "lanes",
        direction: "col",
        gap: 0,
        // The panel pads 12 pt a side; the region bleeds back over it, top border included.
        mx: -12,
        border: "border-base",
        borderSides: [1, 0, 0, 0],
        // Escape belongs to the lanes ancestor only while its tip is open: otherwise the host
        // keeps it for closing the panel or leaving.
        keys: tipState.open
          ? ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End", "Escape"]
          : ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End"],
        onKey: (event) => {
          if (event.keyName === "Escape") {
            if (deps.tip.state().open) dismiss();
            return;
          }
          if (!open) return;
          if (event.key === "lanes-plot") {
            scrollByKey(event.keyName ?? "", limits.maxX, limits.maxY);
            return;
          }
          if (event.key !== "lanes-height") return;
          const next = keyboardHeight(event.keyName ?? "", height, panelHeight);
          if (next !== undefined) resize(next, true, false);
        },
      },
      sections,
    );
  }

  return Object.freeze({
    mount,
    /** @returns {boolean} */
    isOpen() {
      return open;
    },
    hide,
    /**
     * Forgets every version this region handed the host: a memo that cached a failed build's
     * empty node is built again on the retry, because its key gets a token it never had.
     *
     * @returns {void}
     */
    recover() {
      versions.forget();
    },
    /** @returns {void} */
    dispose() {
      disposed = true;
      hide();
      for (const connection of connections) connection.Disconnect();
    },
  });
}

module.exports = {
  DEFAULT_LANES_HEIGHT,
  LANES_RESERVED,
  LANE_AXIS_HEIGHT,
  LANE_BAR_HEIGHT,
  LANE_BLOCK_HEIGHT,
  LANE_BLOCK_INSET,
  LANE_BLOCK_RADIUS,
  LANE_HANDLE_HEIGHT,
  LANE_KEY_STEP,
  LANE_LABEL_WIDTH,
  MIN_LANES_HEIGHT,
  blockAccessibleLabel,
  blockText,
  blockTone,
  clampHeight,
  connectorInWindow,
  createLanesRegion,
  followOffset,
  heightBounds,
  heightLabel,
  keyboardHeight,
  laneMetrics,
  regionViewport,
  scaleForKey,
  scrollLimits,
  scrollState,
  segmentHitsWindow,
};
