// A figure whose changed digits roll like 0.2.2's odometer. Every digit has its own cell, at rest
// too, so nothing shifts when a roll starts or ends: the digit in flow sizes the cell (tabular
// figures are all one width), and while it rolls a pinned strip passes inside the cell's clip.
// Contract 1.22 has no clip-path; the cell clips its own box instead.

const DIGIT = /^[0-9]$/;
/** One 12pt line, the cell's height and the strip's step. */
const LINE = 15;
const FIGURE = Object.freeze({ gap: 0, align: "center", h: LINE });

/**
 * @typedef {Readonly<{
 *   key: string,
 *   text: string,
 *   reels: ReadonlyMap<number, import("./content-motion.js").Reel>,
 *   color: Color,
 *   help: string,
 * }>} RollingFigure
 */

/**
 * @param {UiLibrary} ui
 * @param {RollingFigure} figure
 * @returns {UiNode} named by the whole text; its cells are not read one by one
 */
function rollingText(ui, figure) {
  const { text } = figure;
  /** @type {UiTextProps} */
  const style = { size: 12, lineHeight: LINE, color: figure.color, tabular: true, noWrap: true };
  /**
   * @param {string} words
   * @param {string} key
   * @param {number} [opacity]
   * @returns {UiNode}
   */
  const glyph = (words, key, opacity) => {
    /** @type {UiTextProps} */
    const props = { key, role: "none" };
    if (opacity !== undefined) props.opacity = opacity;
    return ui.text(words, style, props);
  };
  /** @type {UiNode[]} */
  const cells = [];
  let run = "";
  for (let index = 0; index < text.length; index += 1) {
    const char = text.charAt(index);
    const position = text.length - index;
    if (!DIGIT.test(char)) {
      // A plain space at the start of its own text node would collapse.
      run += char === " " ? "\u00a0" : char;
      if (index + 1 < text.length && !DIGIT.test(text.charAt(index + 1))) continue;
      cells.push(glyph(run, `s${text.length - index + run.length - 1}`));
      run = "";
      continue;
    }
    const reel = figure.reels.get(position);
    const inside = [glyph(char, "now", reel === undefined ? undefined : 0)];
    if (reel !== undefined) {
      inside.push(
        ui.col(
          { key: "reel", pin: { left: 0, top: -reel.at * LINE } },
          reel.chars.map((digit, place) => glyph(digit, String(place))),
        ),
      );
    }
    cells.push(ui.box({ key: `d${position}`, h: LINE, clip: true }, inside));
  }
  return ui.row(FIGURE, { key: figure.key, role: "img", label: text, help: figure.help }, cells);
}

module.exports = { rollingText };
