import assert from "node:assert/strict";
import { test } from "node:test";
import { excalidrawToSvg } from "./excalidraw";

const base = {
  angle: 0,
  strokeColor: "#1e1e1e",
  backgroundColor: "transparent",
  fillStyle: "solid",
  strokeWidth: 2,
  strokeStyle: "solid",
  roughness: 1,
  opacity: 100,
  roundness: null,
  isDeleted: false,
};
const draw = (elements: unknown[], extra: Record<string, unknown> = {}) =>
  excalidrawToSvg(
    JSON.stringify({
      type: "excalidraw",
      version: 2,
      elements,
      appState: { viewBackgroundColor: "#ffffff" },
      files: {},
      ...extra,
    }),
  );

test("shapes: rectangle, ellipse, diamond; deleted ones are skipped", () => {
  const out = draw([
    {
      ...base,
      id: "r",
      type: "rectangle",
      x: 10,
      y: 20,
      width: 200,
      height: 100,
      roundness: { type: 3 },
    },
    {
      ...base,
      id: "e",
      type: "ellipse",
      x: 0,
      y: 200,
      width: 100,
      height: 50,
      strokeStyle: "dashed",
    },
    { ...base, id: "d", type: "diamond", x: 300, y: 0, width: 80, height: 60, angle: Math.PI / 2 },
    {
      ...base,
      id: "x",
      type: "rectangle",
      x: 9000,
      y: 9000,
      width: 10,
      height: 10,
      isDeleted: true,
    },
  ]);
  assert.equal(out.shapes, 3);
  assert.equal(out.connectors, 0);
  // Adaptive roundness: a quarter of the short side, up to 32.
  assert.match(out.svg, /<rect x="10" y="20" width="200" height="100" rx="25"/);
  assert.match(
    out.svg,
    /<ellipse cx="50" cy="225" rx="50" ry="25" style="[^"]*stroke-dasharray:8 10"/,
  );
  assert.match(
    out.svg,
    /<g transform="rotate\(90 340 30\)"><path d="M340 0 L380 30 L340 60 L300 30 Z"/,
  );
  assert.ok(out.width < 1000 && out.height < 1000);
});

test("the default stroke and canvas follow the page; chosen colors stay", () => {
  const themed = draw([
    { ...base, id: "a", type: "rectangle", x: 0, y: 0, width: 50, height: 50 },
    {
      ...base,
      id: "b",
      type: "rectangle",
      x: 100,
      y: 0,
      width: 50,
      height: 50,
      strokeColor: "#e03131",
      backgroundColor: "#ffc9c9",
      fillStyle: "hachure",
    },
  ]);
  assert.match(themed.svg, /stroke:var\(--diagram-ink, currentColor\);stroke-width:2px;fill:none/);
  // Hachure: a light wash of the color.
  assert.match(themed.svg, /stroke:#e03131;stroke-width:2px;fill:#ffc9c9;fill-opacity:0.35/);
  assert.ok(!themed.svg.includes("--diagram-surface:"));
  const canvas = draw(
    [{ ...base, id: "a", type: "rectangle", x: 0, y: 0, width: 50, height: 50 }],
    {
      appState: { viewBackgroundColor: "#fdf8f6" },
    },
  );
  // On a canvas the file chose, its colors are exactly as written.
  assert.match(canvas.svg, /style="--diagram-ink:black;[^"]*--diagram-surface:#fdf8f6"/);
  assert.match(
    canvas.svg,
    /<rect x="-21" y="-21" width="92" height="92" style="fill:#fdf8f6;stroke:none"\/>/,
  );
  assert.match(canvas.svg, /stroke:#1e1e1e;stroke-width:2px/);
});

test("lines and arrows: points, curves, heads", () => {
  const out = draw([
    {
      ...base,
      id: "a",
      type: "arrow",
      x: 100,
      y: 100,
      width: 200,
      height: 0,
      points: [
        [0, 0],
        [200, 0],
      ],
      startArrowhead: null,
      endArrowhead: "triangle",
    },
    {
      ...base,
      id: "c",
      type: "arrow",
      x: 0,
      y: 300,
      width: 200,
      height: 80,
      roundness: { type: 2 },
      points: [
        [0, 0],
        [100, 80],
        [200, 0],
      ],
      startArrowhead: "dot",
      endArrowhead: "arrow",
    },
    {
      ...base,
      id: "l",
      type: "line",
      x: 400,
      y: 0,
      width: 50,
      height: 50,
      backgroundColor: "#a5d8ff",
      points: [
        [0, 0],
        [50, 0],
        [50, 50],
        [0, 0],
      ],
    },
  ]);
  assert.equal(out.connectors, 2);
  assert.equal(out.shapes, 1);
  // The line stops at the back of its filled head; the head's tip is the last point.
  assert.match(
    out.svg,
    /<path d="M100 100 L281 100" style="[^"]*fill:none"\/><path d="M300 100 L281 [\d.]+ L281 [\d.]+ Z"/,
  );
  // Three points with roundness: a curve.
  assert.match(out.svg, /<path d="M[\d.]+ [\d.]+ C[^"]+" style="[^"]*fill:none"\/>/);
  assert.match(
    out.svg,
    /<ellipse cx="[\d.]+" cy="[\d.]+" rx="[\d.]+" ry="[\d.]+" style="fill:var\(--diagram-ink/,
  );
  // A closed line with a background is a filled outline.
  assert.match(out.svg, /<path d="M400 0 L450 0 L450 50 L400 0 Z" style="[^"]*fill:#a5d8ff"/);
});

test("text: lines, size, alignment; bound text sits in its container", () => {
  const out = draw([
    {
      ...base,
      id: "t",
      type: "text",
      x: 10,
      y: 10,
      width: 100,
      height: 50,
      text: "Hello\n<b>World</b> & co",
      fontSize: 20,
      fontFamily: 3,
      textAlign: "right",
      lineHeight: 1.25,
    },
    {
      ...base,
      id: "box",
      type: "rectangle",
      x: 200,
      y: 200,
      width: 200,
      height: 100,
      backgroundColor: "#1971c2",
    },
    {
      ...base,
      id: "label",
      type: "text",
      x: 0,
      y: 0,
      width: 40,
      height: 25,
      text: "Inside",
      fontSize: 16,
      textAlign: "center",
      verticalAlign: "middle",
      containerId: "box",
    },
  ]);
  // Right-aligned at the box's right edge, a line per <text>, in the code font.
  assert.match(
    out.svg,
    /<g text-anchor="end" font-size="20" font-family="monospace" style="fill:var\(--diagram-ink, currentColor\);stroke:none"><text x="110" y="28.9">Hello<\/text>\n<text x="110" y="53.9">&lt;b&gt;World&lt;\/b&gt; &amp; co<\/text>/,
  );
  // Centered in its shape, and white on the dark fill the file chose.
  assert.match(
    out.svg,
    /<g text-anchor="middle" font-size="16" style="fill:white;stroke:none"><text x="300" y="255.12">Inside</,
  );
  // Bound text counts with its shape.
  assert.equal(out.shapes, 2);
});

test("freehand strokes, frames, images", () => {
  const png =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
  const out = draw(
    [
      {
        ...base,
        id: "f",
        type: "freedraw",
        x: 0,
        y: 0,
        width: 20,
        height: 10,
        points: [
          [0, 0],
          [10, 10],
          [20, 0],
        ],
      },
      {
        ...base,
        id: "fr",
        type: "frame",
        x: 100,
        y: 100,
        width: 300,
        height: 200,
        name: "Login <flow>",
      },
      { ...base, id: "i", type: "image", x: 0, y: 100, width: 40, height: 30, fileId: "one" },
      { ...base, id: "j", type: "image", x: 0, y: 200, width: 40, height: 30, fileId: "two" },
      { ...base, id: "k", type: "image", x: 0, y: 300, width: 40, height: 30, fileId: "three" },
    ],
    {
      files: {
        one: { mimeType: "image/png", dataURL: `data:image/png;base64,${png}` },
        two: { mimeType: "image/png", dataURL: "https://example.com/tracker.png" },
        three: { mimeType: "text/html", dataURL: 'data:image/png;base64,AA" onload="x' },
      },
    },
  );
  assert.match(
    out.svg,
    /<path d="M0 0 Q10 10 15 5 L20 0" style="fill:none;stroke:var\(--diagram-ink, currentColor\);stroke-width:4.4px"/,
  );
  assert.match(out.svg, />Login &lt;flow&gt;</);
  // Only a picture embedded in the file is shown; the others are their place, dashed.
  assert.equal(out.svg.match(/<image /g)?.length, 1);
  assert.ok(out.svg.includes(`href="data:image/png;base64,${png}"`));
  assert.ok(!/example\.com|onload/.test(out.svg));
  assert.equal(out.shapes, 5);
});

test("what isn't a drawing says so; odd values don't break the markup", () => {
  assert.throws(() => excalidrawToSvg("{ nope"), /Not valid JSON/);
  assert.throws(() => excalidrawToSvg('{"type":"excalidraw"}'), /Not an Excalidraw file/);
  const empty = draw([]);
  assert.equal(empty.shapes, 0);
  assert.match(empty.svg, /^<svg /);
  const odd = draw([
    null,
    "text",
    {
      ...base,
      id: "r",
      type: "rectangle",
      x: "12",
      y: Number.NaN,
      width: -40,
      height: "1e400",
      strokeColor: 'red" onload="x',
      backgroundColor: "url(#x)",
      opacity: "half",
      strokeWidth: -3,
    },
    {
      ...base,
      id: "a",
      type: "arrow",
      x: 0,
      y: 0,
      points: [[0, 0], ["x", 1], [5]],
      endArrowhead: "arrow",
    },
  ]);
  assert.ok(!/onload|url\(|NaN|Infinity/.test(odd.svg));
  assert.match(odd.svg, /<rect x="12" y="0" width="40" height="0"/);
});
