import assert from "node:assert/strict";
import { test } from "node:test";
import { escapeXml, imageHref, safeColor } from "./diagramSvg";
import { drawioPages, htmlToText, inflateDiagram } from "./drawio";
import { parseXml } from "./xml";

const model = (cells: string, attrs = ""): string =>
  `<mxGraphModel ${attrs}><root><mxCell id="0"/><mxCell id="1" parent="0"/>${cells}</root></mxGraphModel>`;
const file = (...pages: Array<[string, string]>): string =>
  `<?xml version="1.0" encoding="UTF-8"?>\n<mxfile host="app.diagrams.net">${pages
    .map(([name, body]) => `<diagram id="p-${name}" name="${name}">${body}</diagram>`)
    .join("")}</mxfile>`;
const vertex = (id: string, value: string, style: string, geometry: string, parent = "1"): string =>
  `<mxCell id="${id}" value="${value}" style="${style}" vertex="1" parent="${parent}"><mxGeometry ${geometry} as="geometry"/></mxCell>`;
const one = async (cells: string, attrs = "") => {
  const [page] = await drawioPages(file(["Page-1", model(cells, attrs)]));
  assert.ok(page);
  return page;
};
/** The numbers of a path's `d`, in order. */
const pathOf = (svg: string, index = 0): number[] => {
  const d = [...svg.matchAll(/<path d="([^"]+)"/g)][index]?.[1] ?? "";
  return (d.match(/-?\d+(\.\d+)?/g) ?? []).map(Number);
};

/** A page as draw.io stores it compressed: a rounded box and an ellipse joined by one edge. */
const COMPRESSED =
  "vZNBboMwEEVPM3tjV1G6bAhk1VVOMAlTjGQwMkOA21eu3RBEUqWLdoM8f/wH/jMGldbjwWGr321BBqQoRlB7kHIrBEjphSkImyCoDFTqrOWwqseUjPdVRdgWXPmDbhJmtuio4WcMGAwXND0FJcUPSBW8vYK3brBuQe3CE6Q4oQuOjicTHc72TUF+YAJqN+iK6dji2XcHh96ouTaxHd9Hjml8+M3JlUQ9HsjWxG4CKaLhJZKbluVQFayjP6YWmqpS8zfgoGEX6vI6eOYDMo+I7uM6rXDtbUMrImRM1Xb0LzSewLH9Ixp3ghclHWNpHWtb2gZNNqsxsd/3c14pOtu7My1+U0ZXEt8cxZqKI4NcXZbTfxESZD7fvq/ezfVV2Sc=";

test("XML reader: attributes, entities, CDATA, comments, self-closing", () => {
  const root = parseXml(
    `<?xml version="1.0"?><!-- note --><a x="1 &lt; 2" y='q&#65;&#x42;'><b/><c>t&amp;<![CDATA[<raw>]]></c></a>`,
  );
  assert.equal(root.name, "a");
  assert.deepEqual(root.attrs, { x: "1 < 2", y: "qAB" });
  assert.deepEqual(
    root.children.map((c) => c.name),
    ["b", "c"],
  );
  assert.equal(root.children[1]?.text, "t&<raw>");
  assert.throws(() => parseXml("just text"));
});

test("HTML labels become plain lines", () => {
  assert.equal(htmlToText("<b>Total</b><br>42&nbsp;items"), "Total\n42 items");
  assert.equal(htmlToText("<div>One</div><div>Two &amp; three</div>"), "One\nTwo & three");
  assert.equal(htmlToText('<img src=x onerror="alert(1)"><script>bad()</script>ok'), "ok");
});

test("a compressed page inflates and draws", async () => {
  const xml = await inflateDiagram(COMPRESSED);
  assert.ok(xml.startsWith("<mxGraphModel"));
  const pages = await drawioPages(file(["Flow", COMPRESSED]));
  assert.equal(pages.length, 1);
  const page = pages[0];
  assert.ok(page);
  assert.equal(page.name, "Flow");
  assert.equal(page.shapes, 2);
  assert.equal(page.connectors, 1);
  // The HTML label's entity, decoded once more than the XML's, then escaped for the SVG.
  assert.match(page.svg, />Café &amp; bar<\/text>/);
  assert.match(page.svg, /<rect x="40" y="40" width="120" height="60" rx="9"/);
  assert.match(page.svg, /<ellipse cx="280" cy="70" rx="40" ry="30"/);
  // Facing shapes: one straight line, stopping at the back of its arrowhead.
  assert.deepEqual(pathOf(page.svg).slice(0, 2), [160, 70]);
  assert.equal(pathOf(page.svg)[3], 70);
  await assert.rejects(drawioPages(file(["Bad", "%%%not base64%%%"])));
});

test("several pages, and files that aren't diagrams", async () => {
  const pages = await drawioPages(
    file(["First", model(vertex("a", "A", "", 'width="10" height="10"'))], ["Second", model("")]),
  );
  assert.deepEqual(
    pages.map((p) => [p.name, p.shapes]),
    [
      ["First", 1],
      ["Second", 0],
    ],
  );
  // A bare model is a one-page file.
  assert.equal((await drawioPages(model(""))).length, 1);
  await assert.rejects(drawioPages("<html></html>"), /Not a draw\.io file/);
  await assert.rejects(drawioPages("<mxfile></mxfile>"), /no pages/);
});

test("default colors follow the page; the file's colors are used as written", async () => {
  const page = await one(
    vertex("a", "Plain", "", 'x="0" y="0" width="80" height="40"') +
      vertex(
        "b",
        "Blue",
        "fillColor=#dae8fc;strokeColor=#6c8ebf;strokeWidth=2;dashed=1;",
        'x="0" y="60" width="80" height="40"',
      ) +
      vertex(
        "c",
        "Dark",
        "fillColor=#1a1a2e;fontStyle=3;fontSize=16;",
        'x="0" y="120" width="80" height="40"',
      ) +
      vertex(
        "d",
        "Red",
        "fillColor=none;fontColor=#ff0000;",
        'x="0" y="180" width="80" height="40"',
      ),
  );
  assert.match(
    page.svg,
    /fill:var\(--diagram-fill, transparent\);stroke:var\(--diagram-line, currentColor\)/,
  );
  assert.match(
    page.svg,
    /style="fill:var\(--diagram-ink, currentColor\);stroke:none"><text[^>]*>Plain</,
  );
  assert.match(page.svg, /fill:#dae8fc;stroke:#6c8ebf;stroke-width:2px;stroke-dasharray:6 6/);
  // No text color given on a fill the file chose: by contrast with that fill.
  assert.match(page.svg, /style="fill:black;stroke:none"><text[^>]*>Blue</);
  assert.match(
    page.svg,
    /font-size="16" font-weight="bold" font-style="italic" style="fill:white;stroke:none"><text[^>]*>Dark</,
  );
  assert.match(page.svg, /fill:none;stroke:var\(--diagram-line/);
  assert.match(page.svg, /style="fill:#ff0000;stroke:none"><text[^>]*>Red</);
});

test("children are placed inside their container; shapes by style", async () => {
  const page = await one(
    vertex("lane", "Orders", "swimlane;startSize=30;", 'x="100" y="100" width="300" height="200"') +
      vertex("in", "Check", "rhombus;", 'x="20" y="50" width="80" height="80"', "lane") +
      vertex("db", "", "shape=cylinder3;", 'x="150" y="50" width="60" height="80"', "lane") +
      vertex(
        "odd",
        "",
        "shape=mxgraph.aws4.unknown;rotation=90;opacity=50;",
        'x="0" y="0" width="20" height="10"',
      ),
  );
  assert.equal(page.shapes, 4);
  // The lane's header band, and its title in it.
  assert.match(page.svg, /<rect x="100" y="100" width="300" height="30"/);
  assert.match(page.svg, /<text x="250" y="[\d.]+">Orders</);
  // 100 + 20, 100 + 50: the diamond's top corner is at (160, 150).
  assert.match(page.svg, /<polygon points="160,150 200,190 160,230 120,190"/);
  assert.match(page.svg, /<path d="M250 [\d.]+ A30 [\d.]+ 0 0 1 310 /);
  // What we don't draw is a rectangle, turned and faded as its style says.
  assert.match(
    page.svg,
    /<g transform="rotate\(90 10 5\)" opacity="0.5"><rect x="0" y="0" width="20" height="10"/,
  );
  assert.match(page.svg, /^<svg xmlns="http:\/\/www.w3.org\/2000\/svg" viewBox="-18 -23 434 339"/);
});

test("edges: waypoints, fixed points, elbows, arrowheads, labels", async () => {
  const boxes =
    vertex("a", "", "", 'x="0" y="0" width="100" height="40"') +
    vertex("b", "", "", 'x="300" y="200" width="100" height="40"');
  const edge = (id: string, style: string, inner = "", value = ""): string =>
    `<mxCell id="${id}" value="${value}" style="${style}" edge="1" parent="1" source="a" target="b"><mxGeometry relative="1" as="geometry">${inner}</mxGeometry></mxCell>`;
  const straight = await one(boxes + edge("e", "endArrow=none;"));
  // Center to center, cut at each box's edge.
  assert.deepEqual(pathOf(straight.svg), [80, 40, 320, 200]);
  const elbow = await one(boxes + edge("e", "edgeStyle=orthogonalEdgeStyle;endArrow=none;"));
  assert.deepEqual(pathOf(elbow.svg), [100, 20, 200, 20, 200, 220, 300, 220]);
  const fixed = await one(
    boxes +
      edge(
        "e",
        "edgeStyle=orthogonalEdgeStyle;exitX=0.5;exitY=1;entryX=0;entryY=0.5;endArrow=none;startArrow=oval;startFill=0;",
      ),
  );
  // Out of the bottom, into the left side: one corner. The line starts behind the hollow dot.
  assert.deepEqual(pathOf(fixed.svg), [50, 46.67, 50, 220, 300, 220]);
  assert.match(
    fixed.svg,
    /<ellipse cx="50" cy="43.33" rx="3.33" ry="3.33" style="fill:var\(--diagram-surface/,
  );
  const routed = await one(
    boxes +
      edge(
        "e",
        "endArrow=block;dashed=1;strokeColor=#ff0000;",
        '<Array as="points"><mxPoint x="350" y="20"/></Array>',
        "calls",
      ),
  );
  assert.deepEqual(pathOf(routed.svg, 0).slice(0, 4), [100, 20, 350, 20]);
  assert.match(routed.svg, /fill:none;stroke:#ff0000;stroke-width:1px;stroke-dasharray:3 3/);
  // The filled head, and the label on the line with the surface behind its letters.
  assert.match(routed.svg, /<path d="M350 200 L[^"]+Z" style="fill:#ff0000;stroke:#ff0000/);
  assert.match(routed.svg, /stroke:var\(--diagram-surface, transparent\)[^>]*><text[^>]*>calls</);
  assert.equal(routed.connectors, 1);
  // An edge between two points, and one with nothing to join.
  const loose = await one(
    `<mxCell id="e" style="endArrow=none;" edge="1" parent="1"><mxGeometry relative="1" as="geometry"><mxPoint x="10" y="10" as="sourcePoint"/><mxPoint x="60" y="10" as="targetPoint"/></mxGeometry></mxCell>` +
      `<mxCell id="f" edge="1" parent="1" source="gone"><mxGeometry relative="1" as="geometry"/></mxCell>`,
  );
  assert.equal(loose.connectors, 1);
  assert.deepEqual(pathOf(loose.svg), [10, 10, 60, 10]);
});

test("nothing from the file reaches the markup unescaped", async () => {
  const page = await one(
    vertex(
      "a",
      "&lt;script&gt;alert(1)&lt;/script&gt; &quot;q&quot;",
      "fillColor=red&quot; onload=&quot;x;strokeColor=url(#a);fontColor=#fff&quot;&gt;&lt;script&gt;;image=https://example.com/a.png",
      'x="0" y="0" width="80" height="40"',
    ) +
      vertex(
        "i",
        "",
        "shape=image;image=javascript:alert(1);",
        'x="0" y="60" width="40" height="40"',
      ),
    'background="#000&quot;&gt;"',
  );
  assert.ok(!/<script|onload|javascript:|url\(|example\.com/.test(page.svg));
  assert.match(page.svg, /&lt;script&gt;alert\(1\)&lt;\/script&gt; &quot;q&quot;</);
  assert.equal(safeColor("#abc"), "#abc");
  assert.equal(safeColor("rgb(1, 2, 3)"), "rgb(1, 2, 3)");
  assert.equal(safeColor("light-dark(#ffffff, #121212)"), "#ffffff");
  assert.equal(safeColor("light-dark(rgb(1,2,3), #121212)"), "rgb(1,2,3)");
  assert.equal(safeColor("red;x:url(a)"), null);
  assert.equal(safeColor("none"), null);
  assert.equal(escapeXml('a<b>&"\u0000\u0007c'), "a&lt;b&gt;&amp;&quot;c");
  // Embedded pictures only (draw.io leaves ";base64" out of its styles).
  assert.equal(imageHref("data:image/png,iVBORw0KGgo="), "data:image/png;base64,iVBORw0KGgo=");
  assert.equal(
    imageHref("data:image/png;base64,iVBORw0KGgo="),
    "data:image/png;base64,iVBORw0KGgo=",
  );
  assert.equal(imageHref("https://example.com/a.png"), null);
  assert.equal(imageHref('data:image/png,AA"><script>'), null);
  assert.equal(imageHref("data:text/html;base64,AAAA"), null);
});

test("a page background the file chose is drawn, and the defaults contrast with it", async () => {
  const page = await one(
    vertex("a", "A", "", 'x="0" y="0" width="80" height="40"'),
    'background="#1e1e1e"',
  );
  assert.match(
    page.svg,
    /style="--diagram-ink:white;--diagram-line:white;--diagram-fill:#1e1e1e;--diagram-surface:#1e1e1e"/,
  );
  assert.match(
    page.svg,
    /<rect x="-16" y="-16" width="112" height="72" style="fill:#1e1e1e;stroke:none"\/>/,
  );
});

test("hidden cells and layers aren't drawn; edge labels of their own are", async () => {
  const page = await one(
    `<mxCell id="L" parent="0" visible="0"/>` +
      vertex("h", "Hidden", "", 'x="0" y="0" width="80" height="40"', "L") +
      vertex("a", "", "", 'x="0" y="100" width="80" height="40"') +
      vertex("b", "", "", 'x="200" y="100" width="80" height="40"') +
      `<mxCell id="e" edge="1" parent="1" source="a" target="b"><mxGeometry relative="1" as="geometry"/></mxCell>` +
      `<mxCell id="l" value="1..*" style="edgeLabel;html=1;" vertex="1" connectable="0" parent="e"><mxGeometry x="-0.5" relative="1" as="geometry"><mxPoint y="-10" as="offset"/></mxGeometry></mxCell>` +
      `<mxCell id="x" edge="1" parent="1" source="a" target="h"><mxGeometry relative="1" as="geometry"/></mxCell>`,
  );
  assert.ok(!page.svg.includes("Hidden"));
  assert.equal(page.shapes, 2);
  assert.equal(page.connectors, 1);
  // A quarter of the way from (80, 120) to (200, 120), lifted by its offset.
  assert.match(page.svg, /<text x="110" y="[\d.]+">1\.\.\*</);
});
