// Card-tree connections. The rail is layout-driven: stretched gutters keep their elbows at each
// row's midpoint, including expanded details. Beam paths use the fixed collapsed-card metrics
// because contract 1.22 has no layout measurement API.

const { positionOn } = require("./connectors.js");
const { COLLAPSED_HEIGHT: CARD_HEIGHT } = require("./card.js");

/**
 * @typedef {Readonly<{ sessionID: string }>} WireMember
 * @typedef {Readonly<{ sessionID: string, top: number, centerY: number, inactive: boolean, index: number }>} WireRow
 * @typedef {Readonly<{ nodeY: number, lastActive: number, rows: readonly WireRow[] }>} WireLayout
 * @typedef {Readonly<{ id: string, sessionID: string, direction: "out" | "in" }>} Beam
 * @typedef {Readonly<{ offset: Required<UiPoint>, opacity: number }>} RowMotion
 * @typedef {Readonly<{ from: number, turn: number, to: number }>} HeldRail
 * @typedef {Readonly<{
 *   beams: () => readonly (Beam & { elapsed: number })[],
 *   beamProgress: (id: string) => number | undefined,
 *   beamOpacity: (id: string) => number | undefined,
 * }>} BeamClock
 */

const SPINE_X = 10.5;
const CORNER = 8;
const NODE_RADIUS = 3;
const WIRE = 1.5;
const BRANCH_INDENT = 22;
const CARD_GAP = 6;
/** The root dot's radius: its 3-point circle plus half the 1.5 stroke, the old ring's outer edge. */
const DOT_RADIUS = NODE_RADIUS + WIRE / 2;
/**
 * How far below a row's top the rail pieces meet. The first piece starts at the root dot's lower
 * edge instead of its centre, and each later piece starts where the previous one ends, so no
 * stroke enters the dot and no two pieces overlap.
 */
const SEAM = CARD_GAP - DOT_RADIUS;
const GROUP_HEIGHT = 20;
const LIST_TOP = 2;
/** The tallest canvas the host takes; a taller one, or one under 1 pt, fails the whole frame. */
const CANVAS_MAX = 4096;
const CURVE_SAMPLES = 16;
/** At rest a row carries no visual transform. */
const STILL = Object.freeze({
  offset: Object.freeze({ x: 0, y: 0 }),
  opacity: 1,
});

/**
 * Collapsed-card offsets for beam travel. The native rail itself does not use these heights.
 * shortcut: expanded details need measured row offsets; upgrade when the contract exposes layout measurement.
 *
 * @param {readonly WireMember[]} members
 * @param {number} activeCount
 * @returns {WireLayout}
 */
function wireLayout(members, activeCount) {
  /** @type {WireRow[]} */
  const rows = [];
  let top = LIST_TOP;
  const nodeY = Math.round(top + CARD_HEIGHT);
  top += CARD_HEIGHT + CARD_GAP;
  const childCount = Math.max(0, members.length - 1);
  const inactiveCount = Math.max(0, childCount - activeCount);
  for (let index = 0; index < childCount; index += 1) {
    if (index === activeCount && inactiveCount > 0) top += GROUP_HEIGHT + CARD_GAP;
    const member = members[index + 1];
    if (member === undefined) throw new Error("card wire member is missing");
    rows.push({
      sessionID: member.sessionID,
      top,
      centerY: Math.round(top + CARD_HEIGHT / 2) + 0.5,
      inactive: index >= activeCount,
      index,
    });
    top += CARD_HEIGHT + CARD_GAP;
  }
  return { nodeY, lastActive: activeCount - 1, rows };
}

/**
 * Append a sampled quadratic, excluding its already-present start point.
 *
 * @param {number[][]} points
 * @param {readonly number[]} start
 * @param {readonly number[]} control
 * @param {readonly number[]} end
 * @returns {void}
 */
function quadratic(points, start, control, end) {
  for (let index = 1; index <= CURVE_SAMPLES; index += 1) {
    const t = index / CURVE_SAMPLES;
    const rest = 1 - t;
    points.push([
      rest * rest * (start[0] ?? 0) + 2 * rest * t * (control[0] ?? 0) + t * t * (end[0] ?? 0),
      rest * rest * (start[1] ?? 0) + 2 * rest * t * (control[1] ?? 0) + t * t * (end[1] ?? 0),
    ]);
  }
}

/**
 * One session's root→card or card→root wire, sampled for the shared arc-length clock.
 *
 * @param {WireLayout} layout
 * @param {string} sessionID
 * @param {Beam["direction"]} direction
 * @returns {number[][]}
 */
function wirePoints(layout, sessionID, direction) {
  const row = layout.rows.find((candidate) => candidate.sessionID === sessionID);
  if (row === undefined) return [];
  const from = layout.nodeY;
  const to = row.centerY;
  const reach = BRANCH_INDENT;
  if (direction === "out") {
    if (to - from < CORNER)
      return [
        [SPINE_X, from],
        [SPINE_X, to],
        [reach, to],
      ];
    /** @type {number[][]} */
    const points = [
      [SPINE_X, from],
      [SPINE_X, to - CORNER],
    ];
    quadratic(points, [SPINE_X, to - CORNER], [SPINE_X, to], [SPINE_X + CORNER, to]);
    points.push([reach, to]);
    return points;
  }
  if (to - from < CORNER)
    return [
      [reach, to],
      [SPINE_X, to],
      [SPINE_X, from],
    ];
  /** @type {number[][]} */
  const points = [
    [reach, to],
    [SPINE_X + CORNER, to],
  ];
  quadratic(points, [SPINE_X + CORNER, to], [SPINE_X, to], [SPINE_X, to - CORNER]);
  points.push([SPINE_X, from]);
  return points;
}

/**
 * One elbow, from the spine to the card's left edge. The vertical run through the canvas's top
 * half keeps the spine unbroken when it continues below; it is the same stroke operation as the
 * curve, so the overlapping start never draws twice.
 *
 * @param {boolean} continues whether the spine goes on below this elbow
 * @returns {number[][]}
 */
function elbowPoints(continues) {
  /** @type {number[][]} */
  const points = continues
    ? [
        [SPINE_X, CORNER],
        [SPINE_X, 0],
      ]
    : [[SPINE_X, 0]];
  quadratic(points, [SPINE_X, 0], [SPINE_X, CORNER], [SPINE_X + CORNER, CORNER]);
  points.push([BRANCH_INDENT, CORNER]);
  return points;
}

/**
 * @param {boolean} quiet
 * @returns {Readonly<{ color: Color, opacity: number }>}
 */
function wireTone(quiet) {
  // The contract's text-interactive token is the host accent text (#a2bcff dark, #3b5cf6 light,
  // as 0.2.2 drew it); its accent token is the button fill and differs in dark.
  return quiet
    ? { color: "icon-weaker", opacity: 1 }
    : { color: "text-interactive", opacity: 0.85 };
}

/**
 * The rail is drawn entirely on canvases, never on snapped boxes: every piece is antialiased from
 * the same SPINE_X, so the dot, the spine and the elbows land on the same subpixel at every
 * display scale. Pieces abut with butt caps, so no translucent stroke is drawn twice.
 *
 * @param {UiLibrary} ui
 * @param {string} key
 * @param {boolean} quiet
 * @param {UiPin} pin
 * @param {number} [height] a fixed height, when the pin does not stretch the canvas
 * @returns {UiNode}
 */
function spineLine(ui, key, quiet, pin, height) {
  const tone = wireTone(quiet);
  /** @type {UiCanvasProps} */
  const props = {
    key,
    role: "none",
    w: BRANCH_INDENT,
    viewBox: [BRANCH_INDENT, 1],
    pin,
    opacity: tone.opacity,
  };
  if (height !== undefined) props.h = height;
  props.shapes = [
    {
      kind: "polyline",
      points: [
        [SPINE_X, 0],
        [SPINE_X, 1],
      ],
      color: tone.color,
      width: WIRE,
      cap: "butt",
      join: "bevel",
    },
  ];
  return ui.canvas(props);
}

/**
 * The rail while rows travel to new places. The host moves whole rows, by offsets nothing here can
 * read, so no piece that travels with a row would meet its neighbour. The root's row never moves:
 * it draws one line, from its dot to the lowest elbow's resting place, and the other rows draw
 * only their elbows, which meet that line wherever their rows are.
 *
 * @param {WireLayout} layout
 * @param {(sessionID: string) => number} offsetOf this window's own move of a row, still to run
 * @returns {HeldRail}
 */
function heldRail(layout, offsetOf) {
  const from = layout.nodeY + DOT_RADIUS;
  let turn = from;
  let to = from;
  for (const row of layout.rows) {
    const rest = row.centerY - CORNER;
    const end = Math.max(rest, rest + offsetOf(row.sessionID));
    to = Math.max(to, end);
    if (!row.inactive) turn = Math.max(turn, end);
  }
  // A long family's rail ends far below the list's viewport: the root's row is on screen, so
  // nothing past the tallest canvas is.
  const lowest = from + CANVAS_MAX;
  return { from, turn: Math.min(turn, lowest), to: Math.min(to, lowest) };
}

/**
 * The held line, in accent down to the lowest running agent's elbow.
 *
 * @param {UiLibrary} ui
 * @param {HeldRail} rail
 * @returns {UiNode[]}
 */
function heldLines(ui, rail) {
  const { from, turn, to } = rail;
  /** @type {UiNode[]} */
  const lines = [];
  if (turn - from >= 1) {
    const pin = { left: 0, top: from - LIST_TOP };
    lines.push(spineLine(ui, "wire-held-live", false, pin, turn - from));
  }
  if (to - turn >= 1) {
    const pin = { left: 0, top: turn - LIST_TOP };
    lines.push(spineLine(ui, "wire-held-quiet", true, pin, to - turn));
  }
  return lines;
}

/**
 * The main agent's row. The dot hangs half below the card's bottom edge, and the paint order is
 * gutter, backing, card: the card covers the dot's upper half, so only the part joined to the wire
 * below shows, and the card's own border stays clean. The backing is the opaque base a finished
 * card's translucent fill composites over, so the dot cannot show through it in either theme.
 *
 * @param {UiLibrary} ui
 * @param {UiNode} card
 * @param {boolean} live
 * @param {boolean} hasChildren whether the main agent has any subagent, finished ones included
 * @param {HeldRail} [rail] set while rows travel
 * @returns {UiNode}
 */
function rootRow(ui, card, live, hasChildren, rail = undefined) {
  const tone = wireTone(!live);
  // The dot is 7.5 across; an 8-point box keeps its antialiased edge unclipped, and spans the
  // gutter at left 0 like every spine canvas, so all their boxes snap alike.
  const size = 8;
  /**
   * @param {string} key
   * @param {Color} fill
   * @param {number} [opacity]
   * @returns {UiNode}
   */
  function disc(key, fill, opacity) {
    /** @type {UiCanvasProps} */
    const props = {
      key,
      role: "none",
      w: BRANCH_INDENT,
      h: size,
      viewBox: [BRANCH_INDENT, size],
      pin: { left: 0, top: 0 },
    };
    if (opacity !== undefined) props.opacity = opacity;
    props.shapes = [{ kind: "circle", center: [SPINE_X, size / 2], radius: DOT_RADIUS, fill }];
    return ui.canvas(props);
  }
  /** @type {UiNode[]} */
  const children = [];
  // No subagent, no wire: the dot and its stub are the wire's start, so neither is drawn alone.
  if (hasChildren) {
    children.push(
      ui.frame(
        {
          key: "wire-root",
          role: "none",
          w: BRANCH_INDENT,
          h: size,
          pin: { left: 0, bottom: -size / 2 },
        },
        [disc("wire-node", tone.color, tone.opacity)],
      ),
    );
  }
  // The backing takes exactly the card's box, its border included, and paints after the dot.
  children.push(
    ui.frame(
      {
        key: "card-backing",
        role: "none",
        w: "full",
        radius: 8,
        fill: "bg-base",
        pin: { left: 0, top: 0, bottom: 0 },
      },
      [],
    ),
  );
  children.push(card);
  // Behind nothing that matters: every card below starts right of the gutter.
  if (rail !== undefined) children.push(...heldLines(ui, rail));
  return ui.box({ key: "card-row-root", w: "full" }, children);
}

/**
 * @param {UiLibrary} ui
 * @param {UiNode} node
 * @param {RowMotion} [rowMotion]
 * @param {boolean} [travelling] the root's row is drawing the rail
 * @returns {UiNode}
 */
function groupRow(ui, node, rowMotion = STILL, travelling = false) {
  const gutter = ui.frame(
    {
      key: "wire-group",
      role: "none",
      w: BRANCH_INDENT,
      // The group row sits inside the branch's left indent, so the gutter is pulled back by it:
      // the spine then lines up with the root's at SPINE_X instead of running under the cards.
      pin: { left: -BRANCH_INDENT, top: 0, bottom: 0 },
    },
    travelling
      ? []
      : [spineLine(ui, "wire-group-line", true, { left: 0, top: -SEAM, bottom: -DOT_RADIUS })],
  );
  return ui.box(
    {
      key: "finished-row",
      w: "full",
      offset: { x: 0, y: rowMotion.offset.y },
      opacity: rowMotion.opacity,
    },
    [gutter, node],
  );
}

/**
 * @param {UiLibrary} ui
 * @param {UiNode} card
 * @param {WireLayout} layout
 * @param {WireRow} row
 * @param {BeamClock} motion
 * @param {boolean} reduced
 * @param {boolean} [expanded] whether any card's details are open: beam dots then pause, because
 *   the rail cannot measure expanded rows and would land them on the wrong card
 * @param {RowMotion} [rowMotion]
 * @param {boolean} [travelling] the root's row is drawing the rail: this row keeps its elbow alone
 * @returns {UiNode}
 */
function childRow(
  ui,
  card,
  layout,
  row,
  motion,
  reduced,
  expanded = false,
  rowMotion = STILL,
  travelling = false,
) {
  const id = row.sessionID;
  const hasNext = row.index < layout.rows.length - 1;
  const lastActive = row.index === layout.lastActive;
  /** @type {UiNode[]} */
  const topChildren = [
    spineLine(ui, `wire-spine-top-line-${id}`, row.index > layout.lastActive, {
      left: 0,
      top: -SEAM,
      bottom: 0,
    }),
  ];
  // The last active card's quiet tail: from this elbow's top edge down to its centre line. It
  // sits in the same frame before the elbow, so the accent curve draws over it, never cut by it.
  if (lastActive && hasNext) {
    topChildren.push(
      spineLine(ui, `wire-spine-tail-${id}`, true, { left: 0, bottom: -CORNER }, CORNER),
    );
  }
  const top = ui.frame(
    { key: `wire-spine-top-${id}`, role: "none", w: BRANCH_INDENT, grow: 1 },
    topChildren,
  );
  const elbowTone = wireTone(row.inactive);
  /** @type {UiCanvasProps} */
  const elbowProps = {
    key: `wire-elbow-${id}`,
    role: "none",
    w: BRANCH_INDENT,
    h: CORNER * 2,
    viewBox: [BRANCH_INDENT, CORNER * 2],
    opacity: elbowTone.opacity,
  };
  elbowProps.shapes = [
    {
      kind: "polyline",
      // The last active card's elbow leaves the vertical to the quiet tail above it, as 0.2.2's
      // separate spine tail did, so the accent stroke never runs on into finished agents.
      points: elbowPoints(!travelling && hasNext && !lastActive),
      color: elbowTone.color,
      width: WIRE,
      cap: "butt",
      join: "bevel",
    },
  ];
  if (travelling) elbowProps.pin = { left: 0, top: row.centerY - CORNER - row.top };
  const elbow = ui.canvas(elbowProps);
  const bottom = ui.frame(
    { key: `wire-spine-bottom-${id}`, role: "none", w: BRANCH_INDENT, grow: 1 },
    hasNext
      ? [
          spineLine(ui, `wire-spine-bottom-line-${id}`, row.index >= layout.lastActive, {
            left: 0,
            top: -CORNER,
            bottom: -DOT_RADIUS,
          }),
        ]
      : [],
  );
  /** @type {UiNode[]} */
  const children = travelling ? [elbow] : [top, elbow, bottom];
  if (!reduced && !expanded) {
    for (const beam of motion.beams()) {
      if (beam.sessionID !== id) continue;
      const opacity = motion.beamOpacity(beam.id) ?? 0;
      if (opacity <= 0) continue;
      const point = positionOn(
        wirePoints(layout, id, beam.direction),
        motion.beamProgress(beam.id) ?? 1,
      );
      if (point === undefined) continue;
      const x = point[0] ?? 0;
      const y = (point[1] ?? 0) - row.top;
      children.push(
        ui.box({
          key: `card-beam-glow:${beam.id}`,
          role: "none",
          w: 9,
          h: 9,
          pin: { left: x - 4.5, top: y - 4.5 },
          radial: 4.5,
          gradient: ["text-interactive", "bg-base"],
          opacity: 0.22 * opacity,
        }),
        ui.box({
          key: `card-beam:${beam.id}`,
          role: "none",
          w: 5,
          h: 5,
          radius: 3,
          pin: { left: x - 2.5, top: y - 2.5 },
          fill: "text-interactive",
          shadow: "raised",
          opacity,
        }),
      );
    }
  }
  const gutter = ui.frame(
    {
      key: `wire-${id}`,
      role: "none",
      w: BRANCH_INDENT,
      direction: "col",
      // A child row is inside the branch's left indent, so the gutter is pulled back by it: the
      // spine lines up with the root's at SPINE_X instead of running under the cards.
      pin: { left: -BRANCH_INDENT, top: 0, bottom: 0 },
      opacity: rowMotion.opacity,
    },
    children,
  );
  // An arriving card slides in sideways on its own; its wire stays on the rail and fades in as
  // the card lands.
  const slide = ui.box(
    {
      key: "card-slide",
      w: "full",
      offset: { x: rowMotion.offset.x, y: 0 },
      opacity: rowMotion.opacity,
    },
    [card],
  );
  return ui.box({ key: `card-row-${id}`, w: "full", offset: { x: 0, y: rowMotion.offset.y } }, [
    gutter,
    slide,
  ]);
}

module.exports = {
  SPINE_X,
  CORNER,
  NODE_RADIUS,
  BRANCH_INDENT,
  CARD_HEIGHT,
  CARD_GAP,
  GROUP_HEIGHT,
  LIST_TOP,
  wireLayout,
  wirePoints,
  rootRow,
  groupRow,
  heldRail,
  childRow,
};
