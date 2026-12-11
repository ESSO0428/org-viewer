/**
 * Scroll positions are compared at a reference point in the viewport. It sits
 * in the middle, but slides to the top and bottom edges at the ends of the
 * document, so that the first and last lines can be reached too.
 *
 * Units don't matter as long as they match: pixels in the webview, lines in
 * the editor.
 */

/** Distance from the top of the viewport to the reference point. */
export function referenceOffset(scroll: number, viewport: number, maxScroll: number): number {
  if (maxScroll <= 0) return 0;

  const middle = viewport / 2;
  const slide = Math.min(middle, maxScroll / 2);
  const fromBottom = maxScroll - scroll;
  if (scroll < slide) return middle * (scroll / slide);
  if (fromBottom < slide) return viewport - middle * (fromBottom / slide);
  return middle;
}

/** Scroll position that puts the reference point at `target`. */
export function scrollToReference(target: number, viewport: number, maxScroll: number): number {
  if (maxScroll <= 0) return 0;

  const middle = viewport / 2;
  const slide = Math.min(middle, maxScroll / 2);
  const fromEnd = maxScroll + viewport - target;
  const ratio = slide / (slide + middle);
  let scroll = target - middle;
  if (target < slide + middle) scroll = target * ratio;
  else if (fromEnd < slide + middle) scroll = maxScroll - fromEnd * ratio;
  return Math.max(0, Math.min(scroll, maxScroll));
}

/** A source line and its vertical position in the preview. */
export interface LineAnchor {
  line: number;
  y: number;
  /** A collapsed heading: the lines up to the next anchor are hidden. */
  collapsed: boolean;
}

/** Position of a source line, between the anchors around it. */
export function lineToY(anchors: LineAnchor[], line: number): number {
  return interpolate(anchors, line, "line", "y");
}

/** Source line at a position, between the anchors around it. */
export function yToLine(anchors: LineAnchor[], y: number): number {
  return interpolate(anchors, y, "y", "line");
}

function interpolate(
  anchors: LineAnchor[],
  value: number,
  from: "line" | "y",
  to: "line" | "y"
): number {
  let i = anchors.length - 1;
  while (i > 0 && anchors[i][from] > value) i--;

  const anchor = anchors[i];
  const next = anchors[i + 1];
  // Hidden lines map to their heading, so scrolling past it skips them all
  if (!next || anchor.collapsed) return anchor[to];

  const fraction = (value - anchor[from]) / (next[from] - anchor[from]);
  return anchor[to] + Math.max(0, fraction) * (next[to] - anchor[to]);
}
