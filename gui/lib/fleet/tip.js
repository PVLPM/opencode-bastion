// The lanes tip's own arithmetic and its one timer. The tip is a pinned node of ours — never the
// host's tooltip, whose card is inert and cannot be travelled into — so its placement is ours too:
// from the block's own geometry and the plot's scroll offset, kept inside the lanes region, with
// no measuring at runtime and no drag fraction ever read.
//
// The grace is 0.2.2's single timer: entering a block opens the tip, leaving starts 250 ms,
// re-entering cancels, entering the tip itself cancels, and keyboard focus owns the tip outright
// — hover neither steals it nor starts its timer while focus holds it. Collapsing the region or
// losing the family closes it at once, with no timer. T5b drives this from the lane blocks; this
// slice proves the arithmetic and the timer on synthetic geometry.

/**
 * @typedef {Readonly<{ label: string, value: string }>} TipRow
 * @typedef {Readonly<{ left: number, top: number, width: number, height: number }>} BlockGeom
 * @typedef {Readonly<{ width: number, height: number, labelRight?: number, axisBottom?: number }>} RegionGeom
 * @typedef {Readonly<{ left: number, top: number, above: boolean, w: number, h: number }>} Placement
 * @typedef {Readonly<{
 *   after: (seconds: number, run: () => void) => TaskHandle,
 *   stop: (handle: TaskHandle) => void,
 *   onChange: () => void,
 * }>} TipDeps
 * @typedef {Readonly<{
 *   open: boolean,
 *   placement: Placement | undefined,
 *   owner: "hover" | "focus" | undefined,
 * }>} TipState
 */

/** The tip's fixed width, as 0.2.2 drew it. */
const TIP_WIDTH = 340;
/** The leave grace, in the host scheduler's seconds: 250 ms. */
const GRACE_SECONDS = 0.25;
const EDGE = 8;
const GAP = 6;
const LINE_HEIGHT = 17;
const TEXT_MAX_HEIGHT = 144;
// shortcut: contract 1.22 has no content measurement; replace this 48-column estimate when measurement exists.
const TIP_VALUE_COLUMNS = 48;

/**
 * @param {number} value
 * @param {number} min
 * @param {number} max
 * @returns {number}
 */
function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

/**
 * @param {string} text
 * @returns {number}
 */
function textLines(text) {
  let lines = 0;
  for (const line of text.split("\n")) {
    lines += Math.max(1, Math.ceil(line.length / TIP_VALUE_COLUMNS));
  }
  return lines;
}

/**
 * @param {readonly TipRow[]} rows
 * @returns {boolean}
 */
function tipScrolls(rows) {
  const task = rows[0];
  return task !== undefined && textLines(task.value) * LINE_HEIGHT > TEXT_MAX_HEIGHT;
}

/**
 * The tip's height from its structured rows. Only the task row is capped and scrolls; the other
 * rows keep their natural height. The first row carries the reference's 12pt separation.
 *
 * @param {readonly TipRow[]} rows
 * @returns {number}
 */
function tipHeightForRows(rows) {
  let height = 18 + Math.max(0, rows.length - 1) * 3;
  for (const [index, row] of rows.entries()) {
    const contentHeight = textLines(row.value) * LINE_HEIGHT;
    height += index === 0 ? Math.min(TEXT_MAX_HEIGHT, contentHeight) : contentHeight;
  }
  return rows.length === 0 ? height : height + 12;
}

/**
 * Where the tip pins for one block. `scrollX` is the plot's own scroll offset — its `onScroll.x`,
 * kept within its `maxX` by the caller and advanced by its deltas — so the block's left edge is
 * read where it sits on screen, then kept inside the region. Above the block when there is room,
 * else below it, and always inside the region at both edges.
 *
 * @param {BlockGeom} block
 * @param {RegionGeom} region
 * @param {number} tipHeight
 * @param {number} scrollX
 * @returns {Placement}
 */
function tipPlacement(block, region, tipHeight, scrollX) {
  const blockLeft = block.left - scrollX;
  const visibleLeft = Math.max(blockLeft, region.labelRight ?? 0);
  const visibleRight = Math.min(blockLeft + block.width, region.width);
  const visibleTop = Math.max(block.top, region.axisBottom ?? 0);
  const visibleBottom = Math.min(block.top + block.height, region.height);
  const paneLeft = EDGE;
  const paneRight = Math.max(EDGE, region.width - EDGE);
  const w = Math.max(0, Math.min(TIP_WIDTH, paneRight - paneLeft));
  const h = Math.max(0, Math.min(tipHeight, region.height - 2 * EDGE));
  if (w === 0 || h === 0 || visibleRight <= visibleLeft || visibleBottom <= visibleTop) {
    return { left: paneLeft, top: EDGE, above: false, w: 0, h: 0 };
  }

  const center = (visibleLeft + visibleRight) / 2;
  const left = clamp(center - w / 2, paneLeft, Math.max(paneLeft, paneRight - w));
  const aboveTop = visibleTop - GAP - h;
  const below = visibleBottom + GAP;
  const above = aboveTop >= EDGE || visibleTop > region.height - visibleBottom;
  const top = clamp(above ? aboveTop : below, EDGE, Math.max(EDGE, region.height - EDGE - h));
  return { left, top, above, w, h };
}

/**
 * The tip's owner and its one grace timer. `enter`/`focus` open it at a placement, `leave` starts
 * the grace (hover only — focus owns the tip), `enterTip` cancels a running grace, and `close`
 * ends it now.
 *
 * @param {TipDeps} deps
 * @returns {Readonly<{
 *   enter: (placement: Placement) => boolean,
 *   leave: () => void,
 *   enterTip: () => void,
 *   focus: (placement: Placement) => boolean,
 *   releaseFocus: () => void,
 *   place: (placement: Placement) => void,
 *   close: () => void,
 *   state: () => TipState,
 * }>}
 */
function createTipController(deps) {
  /** @type {Placement | undefined} */
  let placement = undefined;
  /** @type {"hover" | "focus" | undefined} */
  let owner = undefined;
  /** @type {TaskHandle | null} */
  let handle = null;

  /** @returns {void} */
  function cancel() {
    if (handle !== null) deps.stop(handle);
    handle = null;
  }

  /**
   * @param {Placement} next
   * @param {"hover" | "focus"} by
   * @returns {boolean}
   */
  function open(next, by) {
    cancel();
    owner = by;
    placement = next;
    deps.onChange();
    return true;
  }

  return {
    /**
     * @param {Placement} next
     * @returns {boolean}
     */
    enter(next) {
      // Focus owns the tip: a pointer entering another block neither steals it nor moves it.
      if (owner === "focus") return false;
      return open(next, "hover");
    },
    /**
     * @returns {void}
     */
    leave() {
      if (owner !== "hover" || placement === undefined) return;
      cancel();
      handle = deps.after(GRACE_SECONDS, () => {
        handle = null;
        owner = undefined;
        placement = undefined;
        deps.onChange();
      });
    },
    /**
     * @returns {void}
     */
    enterTip() {
      cancel();
    },
    /**
     * @param {Placement} next
     * @returns {boolean}
     */
    focus(next) {
      return open(next, "focus");
    },
    /**
     * @returns {void}
     */
    releaseFocus() {
      if (owner !== "focus") return;
      cancel();
      owner = undefined;
      placement = undefined;
      deps.onChange();
    },
    /**
     * Re-place the open tip — a scroll or a resize moved the block under it.
     *
     * @param {Placement} next
     * @returns {void}
     */
    place(next) {
      if (placement === undefined) return;
      placement = next;
      deps.onChange();
    },
    /**
     * Collapsing the region or losing the family: closed outright, no timer.
     *
     * @returns {void}
     */
    close() {
      const was = placement !== undefined;
      cancel();
      owner = undefined;
      placement = undefined;
      if (was) deps.onChange();
    },
    /**
     * @returns {TipState}
     */
    state() {
      return { open: placement !== undefined, placement, owner };
    },
  };
}

const TIP_BOX = Object.freeze({
  w: TIP_WIDTH,
  pad: 0,
  gap: 0,
  radius: 8,
  border: "border-base",
  fill: "surface-1",
  shadow: "raised",
});
const TIP_LABEL = Object.freeze({
  size: 12,
  color: "text-muted",
  lineHeight: 17,
  noWrap: true,
});
const TIP_VALUE = Object.freeze({
  size: 12,
  color: "text-base",
  lineHeight: 17,
  wrap: true,
  tabular: true,
  grow: 1,
  shrink: true,
});

/**
 * The pinned tip node itself: a named region a sibling of the plot draws, out of flow at its
 * placement. Only overflowing task text scrolls and takes keyboard focus; the lanes ancestor owns
 * Escape. T5b mounts it; the node is spelled here so its shape has one home.
 *
 * @param {UiLibrary} ui
 * @param {Placement} placement
 * @param {readonly TipRow[]} lines
 * @param {Readonly<{ scrolls: boolean, onHover: (entered: boolean) => void }>} at
 * @returns {UiNode}
 */
function tipNode(ui, placement, lines, at) {
  const rows = lines.map((row, index) => {
    /** @type {UiBoxProps} */
    const props = { key: `tip-row-${index}`, gap: 14, align: "start" };
    const value =
      index === 0
        ? ui.box(
            {
              key: `tip-value-scroll-${index}`,
              maxH: TEXT_MAX_HEIGHT,
              scrollY: at.scrolls,
              focusable: at.scrolls,
              grow: 1,
              shrink: true,
            },
            [ui.text(row.value, TIP_VALUE, { key: `tip-value-${index}` })],
          )
        : ui.text(row.value, TIP_VALUE, { key: `tip-value-${index}` });
    const children = [ui.text(row.label, TIP_LABEL, { key: `tip-label-${index}` }), value];
    // Only a frame carries a border, so the first row (the one separated by a rule) is one.
    return index === 0
      ? ui.frame(
          {
            ...props,
            direction: "row",
            pb: 7,
            mb: 4,
            border: "border-weak",
            borderSides: [0, 0, 1, 0],
          },
          children,
        )
      : ui.row(props, children);
  });
  return ui.frame(
    TIP_BOX,
    {
      key: "tip",
      role: "region",
      label: "Execution details",
      pin: { left: placement.left, top: placement.top },
      w: placement.w,
      h: placement.h,
      onHover: (event) => {
        at.onHover(event.entered === true);
      },
    },
    [ui.frame({ key: "tip-content", direction: "col", gap: 3, px: 12, py: 9 }, rows)],
  );
}

module.exports = {
  GRACE_SECONDS,
  TIP_WIDTH,
  createTipController,
  tipHeightForRows,
  tipNode,
  tipPlacement,
  tipScrolls,
};
