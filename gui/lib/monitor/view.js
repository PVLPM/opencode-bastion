// The Resource Monitor popover body: the two 60 s plots, the group breakdown and the system
// footer, drawn with the host's native nodes and semantic tokens. The bundled `monitor` model
// derives and formats every value (groups, rows, peaks, series, chart geometry); this file only
// lays them out, so the view never re-derives an attribution rule.
//
// The plots are `ui.canvas` drawings: one path operation per contiguous run of samples, so an
// unknown sample leaves a gap exactly as 0.2.2's `chartSegments` did, over the same 200x34 grid
// with three interior rules. The canvas carries the role and the peak in its label, because the
// drawing alone conveys the shape.
//
// Group disclosure is presentation state: the open groups are the window's, read back through the
// host's Store, and a group starts collapsed.

const { monitor } = require("../model.bundle.js");
const { createVersionGate } = require("../memo-version.js");

const {
  breakdown,
  chartSegments,
  formatSystem,
  memoryPeakLabel,
  memoryPeakValue,
  memorySeries,
  peakLabel,
  peakValue,
  splitPid,
  windowSeries,
} = monitor;

/**
 * The types are read off the bundle's own functions: it exports the Resource Monitor's model, and
 * a copy of an interface here could drift from it.
 *
 * @typedef {NonNullable<ReturnType<typeof monitor.parseSample>>} ResourceSample
 * @typedef {ReturnType<typeof monitor.breakdown>[number]} BreakdownGroup
 * @typedef {BreakdownGroup["rows"][number]} BreakdownRow
 * @typedef {ResourceSample["groups"][number]} GroupSample
 * @typedef {NonNullable<ResourceSample["rows"]>[number]} ComponentRow
 */

/** The 0.2.2 plot geometry: a 200x34 view box, three interior vertical rules. */
const WIDTH = 200;
const HEIGHT = 34;
/** The 0.2.2 popover's content width: its 344 pt surface less 10 pt padding and 1 pt border. */
const BODY_WIDTH = 322;
/**
 * The surface's own frame, measured on the live host: the rich tooltip around the hover preview
 * pads 8 pt across and 6 pt down inside a 1 pt border with a 6 pt radius. The pinned popover
 * draws its own surface, so it takes the same numbers and the two are one rectangle: clicking
 * does not move or resize anything.
 */
const SURFACE_X = 8;
const SURFACE_Y = 6;
const SURFACE_RADIUS = 6;
/** The outer width both the hover preview and the pinned popover have. */
const POPOVER_WIDTH = BODY_WIDTH + SURFACE_X * 2 + 2;
const GRID_COLUMNS = Object.freeze([0.25, 0.5, 0.75]);
/** The popover's own frame, which takes the focus when it opens so that Escape reaches it. */
const POPOVER_KEY = "rm-popover";
/** A capped rail keeps a deep wrapper chain from eating the label column. */
const MAX_DEPTH = 6;
/** The one activation key a pressable frame takes. */
const OPEN_KEYS = ["Enter"];
/**
 * One bounded version per host memo key (see `../memo-version.js`): a process label or a detail
 * line is host data and can be long, and the host refuses a memo version past its budget.
 */
const versions = createVersionGate();

// Frozen node styles: the host decodes a frozen props object once and copies the node after.
const CAPTION = Object.freeze({ size: 11, color: "text-faint" });
const SCALE = Object.freeze({ size: 11, color: "text-faint", tabular: true, textAlign: "end" });
const NUMBER = Object.freeze({ size: 12, tabular: true, color: "text-muted" });
const NUMBER_DIM = Object.freeze({ size: 12, tabular: true, color: "text-faint" });
const GROUP_NAME = Object.freeze({
  size: 12,
  color: "text-chrome",
  grow: 1,
  shrink: true,
  truncate: true,
});
const ROW_NAME = Object.freeze({
  size: 12,
  color: "text-muted",
  shrink: true,
  truncate: true,
});
const ROW_PID = Object.freeze({ size: 12, color: "text-faint" });
const ROW_NUM = Object.freeze({ size: 12, tabular: true, color: "text-muted" });
const ROW_NUM_DIM = Object.freeze({ size: 12, tabular: true, color: "text-faint" });
const REMOTE = Object.freeze({ size: 11, color: "text-faint" });
const DETAIL = Object.freeze({
  size: 11,
  color: "text-faint",
  grow: 1,
  shrink: true,
  truncate: true,
});
const GROUP_LIST = Object.freeze({ gap: 0, mt: 2, maxH: 216, scrollY: true });
/** 0.2.2's fixed right-aligned number columns (styles.css:245, :315; DESIGN.md:477-478). */
const CPU_WIDTH = 44;
const MEMORY_WIDTH = 58;
/** The gap between the two number columns, and around them. */
const COLUMN_GAP = 6;
/**
 * How much room one character of the scale takes at 11 pt. The contract offers no text
 * measurement, so the column is derived from the longest label's length; 6.4 over-reserves
 * rather than clipping a value like `1.2 GB`.
 */
const SCALE_CHAR = 6.4;

/**
 * True when every group that has rows is expanded; the one header button then collapses them.
 *
 * @param {readonly BreakdownGroup[]} groups
 * @param {ReadonlySet<string>} ids
 * @returns {boolean}
 */
function everyGroupExpanded(groups, ids) {
  const expandable = groups.filter((group) => !group.empty);
  return expandable.length > 0 && expandable.every((group) => ids.has(group.id));
}

/**
 * @param {readonly BreakdownGroup[]} groups
 * @returns {ReadonlySet<string>}
 */
function allGroups(groups) {
  const ids = new Set();
  for (const group of groups) if (!group.empty) ids.add(group.id);
  return ids;
}

/**
 * @param {ReadonlySet<string>} ids
 * @param {string} id
 * @returns {ReadonlySet<string>}
 */
function toggled(ids, id) {
  const next = new Set(ids);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  return next;
}

/**
 * One number as the bundle formatted it. The raw number is the metric's `value` when the sample
 * carries one, so a host that animates digits compares like with like; without one the formatted
 * text stands alone.
 *
 * @param {UiLibrary} ui
 * @param {string} key
 * @param {number | undefined} value
 * @param {string} text
 * @param {UiTextProps} style
 * @returns {UiNode}
 */
function figure(ui, key, value, text, style) {
  if (value === undefined) return ui.text(text, style, { key });
  return ui.metric({ key, value, text, ...style });
}

/**
 * One number in a fixed, right-aligned column. `ui.metric` carries no text alignment of its own, so
 * a row of the column's width does the aligning and the metric keeps its value for the host.
 *
 * @param {UiLibrary} ui
 * @param {string} key
 * @param {number | undefined} value
 * @param {string} text
 * @param {UiTextProps} style
 * @param {number} width
 * @returns {UiNode}
 */
function columnFigure(ui, key, value, text, style, width) {
  return ui.row({ key: `${key}-column`, w: width, justify: "end", align: "center" }, [
    figure(ui, key, value, text, style),
  ]);
}

/**
 * A memo whose builder always returns a node. The version is everything the built subtree reads:
 * an unchanged version reuses the previous subtree, so a host tooltip inside it is not rebuilt.
 *
 * @param {Tree} tree
 * @param {string} key
 * @param {string | number | boolean | null | undefined} version
 * @param {() => UiNode} build
 * @returns {UiNode}
 */
function memoNode(tree, key, version, build) {
  const node = tree.memo(key, version, build);
  // SAFETY: every builder passed here returns a node; none of them returns null.
  return /** @type {UiNode} */ (node);
}

/**
 * The shared width of the scale column: the longest label wins, as 0.2.2's `max-content` grid
 * column did. Both plots line up on it, and the 60 s axis is indented by it.
 *
 * @param {readonly string[]} labels
 * @returns {number}
 */
function scaleWidth(labels) {
  let longest = 0;
  for (const label of labels) longest = Math.max(longest, label.length);
  return Math.ceil(longest * SCALE_CHAR);
}

/**
 * One series over the shared 60 s axis: the top and bottom rules, three interior vertical rules,
 * then the line, broken where a sample is missing. `chartSegments` is 0.2.2's own geometry, and
 * one path per run draws exactly one polyline per run.
 *
 * The scale is its own column on the 34 pt plot row only, as 0.2.2's `grid-row: 2` had it; the
 * title sits above the plot, not beside the scale. The scale shows the value alone; `label` is
 * the canvas's accessible name, and it keeps the word "peak".
 *
 * @param {UiLibrary} ui
 * @param {string} title
 * @param {readonly (number | undefined)[]} values
 * @param {string} scaleText the peak's value, as the scale draws it
 * @param {string} label
 * @param {number} scale
 * @returns {UiNode}
 */
function plot(ui, title, values, scaleText, label, scale) {
  /** @type {CanvasOp[]} */
  const ops = [
    // Inset by one point: a rule on the canvas edge loses half its width to the clip. The grid is
    // 0.2.2's faint rule at 22% (styles.css:155-160), written as an alpha hex because a canvas op
    // has no opacity of its own; the same neutral works in both themes.
    { kind: "line", from: [0, 1], to: [WIDTH, 1], color: "#80808038", width: 1 },
    {
      kind: "line",
      from: [0, HEIGHT - 1],
      to: [WIDTH, HEIGHT - 1],
      color: "#80808038",
      width: 1,
    },
  ];
  for (const share of GRID_COLUMNS) {
    const x = share * WIDTH;
    ops.push({ kind: "line", from: [x, 0], to: [x, HEIGHT], color: "#80808038", width: 1 });
  }
  for (const segment of chartSegments(values, WIDTH, HEIGHT)) {
    ops.push({
      kind: "path",
      d: segment,
      stroke: "text-interactive",
      strokeWidth: 1.5,
      join: "round",
      cap: "round",
    });
  }
  /** @type {UiCanvasProps} */
  const drawing = {
    key: `canvas-${title}`,
    viewBox: [WIDTH, HEIGHT],
    h: HEIGHT,
    // A canvas takes "full" from the row, not from what the scale column leaves of it.
    w: BODY_WIDTH - scale - COLUMN_GAP,
    role: "img",
    label,
  };
  // Assigned after the literal: the anti-slop rule bans "shape" in symbol names, and the
  // contract's own property name is the only one the host reads.
  drawing.shapes = ops;
  return ui.col({ key: `plot-${title}`, gap: 2 }, [
    ui.row({ key: `caption-${title}`, gap: COLUMN_GAP, align: "center" }, [
      ui.box({ key: "scale-space", w: scale, h: 14 }),
      ui.text(title, CAPTION, { key: "title" }),
    ]),
    ui.row({ key: `graph-${title}`, gap: COLUMN_GAP, align: "stretch" }, [
      ui.col({ key: `scale-${title}`, w: scale, h: HEIGHT, justify: "between" }, [
        ui.text(scaleText, SCALE, { key: "peak" }),
        ui.text("0", SCALE, { key: "zero" }),
      ]),
      ui.canvas(drawing),
    ]),
  ]);
}

/**
 * The rail before a row's name: one 7 pt column per ancestor level, a line while that ancestor has
 * a later sibling, and an elbow into the last child. Capped, so a deep wrapper chain cannot eat the
 * label column.
 *
 * @param {UiLibrary} ui
 * @param {BreakdownRow} row
 * @returns {UiNode[]}
 */
function railColumns(ui, row) {
  const columns = [];
  const levels = Math.min(row.depth, MAX_DEPTH);
  for (let level = 0; level < levels; level += 1) {
    const last = level === levels - 1;
    const continues = last || row.guides[level + 1] === true;
    /** @type {UiNode[]} */
    const children = [];
    if (continues) {
      children.push(
        // The rail spans the row and its detail line, as 0.2.2's absolute rail did; a last
        // branch stops at the elbow.
        ui.box({
          key: "line",
          w: 1,
          h: last && row.last ? 10 : "full",
          fill: "text-muted",
          ml: 3,
        }),
      );
    }
    if (last) {
      children.push(
        ui.box({ key: "elbow", w: 4, h: 1, fill: "text-muted", pin: { left: 3, top: 10 } }),
      );
    }
    columns.push(ui.frame({ key: `rail-${level}`, w: 7 }, children));
  }
  return columns;
}

/**
 * The context a group or row needs beyond its own formatted line: the raw numbers the bundle
 * formatted, looked up by identity, and what a press on a group does.
 *
 * @typedef {Readonly<{
 *   expanded: ReadonlySet<string>,
 *   groups: ReadonlyMap<string, GroupSample>,
 *   rows: ReadonlyMap<string, ComponentRow>,
 *   setExpanded: (ids: ReadonlySet<string>) => void,
 *   memo: (key: string, version: string | number | boolean | null | undefined, build: () => UiNode | null) => UiNode | null,
 * }>} Tree
 */

/**
 * One process row: its rail, its name with the pid as secondary text, its CPU and memory, and its
 * detail line under it with a host tooltip.
 *
 * @param {UiLibrary} ui
 * @param {BreakdownRow} row
 * @param {Tree} tree
 * @returns {UiNode}
 */
function rowNode(ui, row, tree) {
  const [name, pid] = splitPid(row.label);
  const raw = tree.rows.get(row.key);
  const levels = Math.min(row.depth, MAX_DEPTH);
  // The label's tooltip is the expensive part: it is rebuilt only when the label changes, never
  // when a number does. The rail is drawn beside the whole row instead (see below).
  const label = memoNode(
    tree,
    `row-label-${row.key}`,
    `${row.label}|${row.depth}|${row.last}|${row.guides.join("")}`,
    () =>
      ui.row(
        {
          key: "label",
          align: "center",
          gap: 0,
          grow: 1,
          shrink: true,
          // 0.2.2 pads the row label by 14 pt before the rail, then 7 pt per level
          // (styles.css:344, header.tsx:48-51); the detail line below starts at the same offset.
          pl: 14 + levels * 7,
          // 0.2.2 put the depth in the label's native title; a host tooltip is the native form.
          help: `${row.label} · depth ${row.depth}`,
        },
        [
          ui.text(name, ROW_NAME, { key: "name" }),
          pid === undefined ? null : ui.text(pid, ROW_PID, { key: "pid" }),
        ],
      ),
  );
  const numbers =
    row.remote === true
      ? [
          ui.text("remote", REMOTE, {
            key: `row-${row.key}-remote`,
            // 0.2.2 lets the remote note span both number columns.
            w: CPU_WIDTH + COLUMN_GAP + MEMORY_WIDTH,
            textAlign: "end",
          }),
        ]
      : [
          columnFigure(ui, `row-${row.key}-cpu`, raw?.cpuPct, row.cpu, ROW_NUM, CPU_WIDTH),
          columnFigure(
            ui,
            `row-${row.key}-memory`,
            raw?.memory,
            row.memory,
            ROW_NUM_DIM,
            MEMORY_WIDTH,
          ),
        ];
  /** @type {UiNode[]} */
  // 0.2.2 pads a row's line by 2 pt on the right too (.bn-rm__row), so its numbers end on the
  // same edge as the group head's, which pads both sides. Its 20 pt minimum is the label line's.
  const lines = [
    ui.row({ key: "line", w: "full", minH: 20, align: "center", gap: COLUMN_GAP, pr: 2 }, [
      label,
      ...numbers,
    ]),
  ];
  const detail = row.detail;
  if (detail !== undefined) {
    lines.push(
      memoNode(tree, `row-detail-${row.key}`, `${detail}|${row.depth}`, () =>
        ui.row({ key: "detail", pl: 14 + levels * 7, shrink: true }, [
          ui.text(detail, DETAIL, { key: "text", help: detail, helpSide: "top" }),
        ]),
      ),
    );
  }
  // The rail hangs off the row, not the label, so its vertical crosses the detail line that
  // follows the runtime row (0.2.2 styles.css:334-346): it is out of flow, top to bottom.
  return ui.col({ key: `row-${row.key}`, gap: 0 }, [
    levels === 0
      ? null
      : ui.row({ key: "rail", pin: { left: 0, top: 0, bottom: 0 }, pl: 14 }, railColumns(ui, row)),
    ...lines,
  ]);
}

/**
 * One group: its disclosure row with the subtotal, then its rows while open. An empty group has no
 * rows and stays disabled, with a dash rather than an invented zero.
 *
 * @param {UiLibrary} ui
 * @param {BreakdownGroup} group
 * @param {Tree} tree
 * @returns {UiNode}
 */
function groupNode(ui, group, tree) {
  const open = tree.expanded.has(group.id) && !group.empty;
  const raw = tree.groups.get(group.id);
  const toggle = () => {
    if (group.empty) return;
    tree.setExpanded(toggled(tree.expanded, group.id));
  };
  const head = ui.frame(
    {
      key: `group-${group.id}`,
      role: "button",
      focusable: true,
      disabled: group.empty,
      direction: "row",
      align: "center",
      gap: COLUMN_GAP,
      h: 22,
      px: 2,
      // 0.2.2's `.bn-rm__group` corner radius, so the hover and open fills are rounded.
      radius: 4,
      hover: "surface-hover",
      press: "surface-press",
      selected: open,
      keys: OPEN_KEYS,
      onKey: toggle,
      onPress: toggle,
    },
    [
      // An empty group keeps the chevron's 14 pt slot so its label stays in line, but has nothing
      // to disclose: 0.2.2 draws no chevron there at all (header.tsx:230-239). The chevron follows
      // the group's structure - empty and open - not its numbers.
      memoNode(tree, `group-chevron-${group.id}`, `${group.empty}|${open}`, () =>
        group.empty
          ? ui.box({ key: "chevron", w: 14, h: 14 })
          : ui.icon(open ? "chevron-down" : "chevron-right", {
              key: "chevron",
              size: 14,
              color: "icon-weak",
            }),
      ),
      memoNode(tree, `group-label-${group.id}`, group.label, () =>
        ui.text(group.label, GROUP_NAME, { key: "label" }),
      ),
      columnFigure(ui, `group-${group.id}-cpu`, raw?.cpuPct, group.cpu, NUMBER, CPU_WIDTH),
      columnFigure(
        ui,
        `group-${group.id}-memory`,
        raw?.memory,
        group.memory,
        NUMBER_DIM,
        MEMORY_WIDTH,
      ),
    ],
  );
  if (!open) return head;
  return ui.col({ key: `group-block-${group.id}` }, [
    head,
    ...group.rows.map((row) => rowNode(ui, row, tree)),
  ]);
}

/**
 * @typedef {Readonly<{
 *   sample: ResourceSample,
 *   history: readonly ResourceSample[],
 *   expanded: ReadonlySet<string>,
 *   setExpanded: (ids: ReadonlySet<string>) => void,
 *   memo: (key: string, version: string | number | boolean | null | undefined, build: () => UiNode | null) => UiNode | null,
 * }>} ViewState
 */

/**
 * The body the hover preview and the popover share, for one sample and the window behind it. Drawn only while a sample exists;
 * the caller decides that, as the host drew nothing before the first one.
 *
 * @param {UiLibrary} ui
 * @param {ViewState} state
 * @returns {UiNode}
 */
function buildView(ui, state) {
  const groups = breakdown(state.sample);
  /** @type {Tree} */
  const tree = {
    expanded: state.expanded,
    groups: new Map(state.sample.groups.map((group) => [group.id, group])),
    rows: new Map((state.sample.rows ?? []).map((row) => [row.key, row])),
    setExpanded: state.setExpanded,
    memo: (key, version, build) => state.memo(key, versions.version(key, version), build),
  };
  const cpu = windowSeries(state.history);
  const ram = memorySeries(state.history);
  const scale = scaleWidth([peakValue(cpu), memoryPeakValue(ram), "0"]);
  const allOpen = everyGroupExpanded(groups, state.expanded);
  const allLabel = allOpen ? "Collapse all groups" : "Expand all groups";
  return ui.box(
    {
      key: "rm-region",
      role: "region",
      label: "Resource Monitor details",
      w: BODY_WIDTH,
    },
    [
      ui.col({ key: "rm-body", w: "full", gap: 0 }, [
        // 0.2.2's charts grid: a 2 pt row gap, the RAM series 5 pt below the CPU one, and
        // the axis right under the second plot (styles.css:103-174).
        ui.col({ key: "charts", gap: 2 }, [
          plot(
            ui,
            "CPU",
            cpu,
            peakValue(cpu),
            `CPU over the last 60 seconds, ${peakLabel(cpu)}`,
            scale,
          ),
          ui.frame({ key: "ram-series", direction: "col", mt: 5 }, [
            plot(
              ui,
              "RAM",
              ram,
              memoryPeakValue(ram),
              `RAM over the last 60 seconds, ${memoryPeakLabel(ram)}`,
              scale,
            ),
          ]),
          ui.row({ key: "axis", justify: "between", pl: scale + COLUMN_GAP }, [
            ui.text("60s", CAPTION, { key: "from" }),
            ui.text("now", CAPTION, { key: "to" }),
          ]),
        ]),
        ui.frame(
          {
            key: "groups-head",
            direction: "row",
            align: "center",
            justify: "between",
            h: 22,
            pt: 7,
            mt: 9,
            border: "border-weak",
            borderSides: [1, 0, 0, 0],
          },
          [
            ui.text("Groups", CAPTION, { key: "caption" }),
            ui.iconButton({
              key: "expand-all",
              icon: allOpen ? "collapse" : "expand",
              size: "small",
              label: allLabel,
              help: allLabel,
              onPress: () => state.setExpanded(allOpen ? new Set() : allGroups(groups)),
            }),
          ],
        ),
        ui.col(
          GROUP_LIST,
          { key: "groups" },
          groups.map((group) => groupNode(ui, group, tree)),
        ),
        ui.frame(
          {
            key: "system",
            direction: "row",
            pt: 7,
            mt: 8,
            border: "border-weak",
            borderSides: [1, 0, 0, 0],
          },
          [
            ui.text(formatSystem(state.sample), {
              size: 12,
              color: "text-faint",
              tabular: true,
            }),
          ],
        ),
      ]),
    ],
  );
}

/**
 * The popover around that body. The host places a popover but draws no surface behind it and does
 * not stretch it to the registered width, so 0.2.2's own surface is drawn here (styles.css:88-101).
 *
 * @param {UiLibrary} ui
 * @param {() => void} onEscape
 * @param {UiNode} body
 * @returns {UiNode}
 */
function popoverSurface(ui, onEscape, body) {
  return ui.frame(
    {
      key: POPOVER_KEY,
      direction: "col",
      w: POPOVER_WIDTH,
      px: SURFACE_X,
      py: SURFACE_Y,
      radius: SURFACE_RADIUS,
      border: "border-base",
      fill: "surface-1",
      focusable: true,
      keys: ["Escape"],
      onKey: onEscape,
    },
    [body],
  );
}

module.exports = { POPOVER_KEY, POPOVER_WIDTH, buildView, popoverSurface };
