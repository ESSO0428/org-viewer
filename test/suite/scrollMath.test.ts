import * as assert from "assert";

import { lineToY, referenceOffset, scrollToReference, yToLine } from "../../src/scrollMath";

suite("Scroll Math Test Suite", () => {
  test("should keep the reference point in the viewport and reach both ends", () => {
    assert.strictEqual(referenceOffset(0, 100, 900), 0);
    assert.strictEqual(referenceOffset(450, 100, 900), 50);
    assert.strictEqual(referenceOffset(900, 100, 900), 100);
  });

  test("should convert a reference point back to its scroll position", () => {
    for (const [viewport, maxScroll] of [[100, 900], [100, 60], [100, 1]]) {
      for (const fraction of [0, 0.02, 0.1, 0.5, 0.9, 0.98, 1]) {
        const scroll = maxScroll * fraction;
        const target = scroll + referenceOffset(scroll, viewport, maxScroll);
        const result = scrollToReference(target, viewport, maxScroll);
        assert.ok(Math.abs(result - scroll) < 1e-6, `${scroll} -> ${target} -> ${result}`);
      }
    }
  });

  test("should not scroll documents that fit in the viewport", () => {
    assert.strictEqual(referenceOffset(0, 100, 0), 0);
    assert.strictEqual(scrollToReference(80, 100, -20), 0);
  });

  test("should interpolate between lines", () => {
    const anchors = [
      { line: 0, y: 0, collapsed: false },
      { line: 10, y: 100, collapsed: false },
      { line: 20, y: 400, collapsed: false },
    ];
    assert.strictEqual(lineToY(anchors, 5), 50);
    assert.strictEqual(lineToY(anchors, 15), 250);
    assert.strictEqual(yToLine(anchors, 250), 15);
    assert.strictEqual(lineToY(anchors, 99), 400);
  });

  test("should skip over collapsed sections", () => {
    const anchors = [
      { line: 0, y: 0, collapsed: false },
      { line: 10, y: 100, collapsed: true },
      { line: 200, y: 140, collapsed: false },
      { line: 210, y: 240, collapsed: false },
    ];
    // Scrolling the editor through hidden lines stays at their heading
    assert.strictEqual(lineToY(anchors, 10), 100);
    assert.strictEqual(lineToY(anchors, 199), 100);
    assert.strictEqual(lineToY(anchors, 200), 140);
    // Scrolling the preview past the heading jumps to the next visible line
    assert.strictEqual(yToLine(anchors, 139), 10);
    assert.strictEqual(yToLine(anchors, 140), 200);
  });
});
