import assert from "node:assert/strict";
import { test } from "node:test";
import {
  elementRegion,
  elementRows,
  elementTag,
  elementText,
  isAnnotateShape,
  readAnnotateState,
  readPicked,
} from "./annotate";

const picked = {
  tag: "H1",
  label: "A complete editor.",
  attrs: [
    ["class", 'display "hero"'],
    ["bad", 3],
  ],
  text: "A complete editor.\nBuilt for you.",
  path: "main > section.hero",
  selector: "main > section > h1",
  styles: { display: "block", color: "rgb(1, 2, 3)", odd: 4 },
  spacing: "to neighbors: top 28px, bottom 28px",
  html: "<h1>A complete editor.</h1>",
  siblings: "<ul />\n<!-- SELECTED --><h1 />",
  rect: { x: 100, y: 50, width: 400, height: 80 },
  viewport: { width: 1000, height: 600 },
  url: "http://localhost:5173/",
};

test("a picked element is read field by field (page data)", () => {
  const e = readPicked(picked);
  assert.ok(e);
  assert.equal(e.tag, "h1");
  assert.deepEqual(e.attrs, [["class", 'display "hero"']]);
  assert.deepEqual(e.styles, { display: "block", color: "rgb(1, 2, 3)" });
  assert.equal(readPicked({ ...picked, tag: "<script>" }), null);
  assert.equal(readPicked(null), null);
  assert.equal(readPicked("h1"), null);
  // Missing numbers are zero, never NaN.
  assert.deepEqual(readPicked({ tag: "div" })?.rect, { x: 0, y: 0, width: 0, height: 0 });
  assert.equal(readPicked({ tag: "div" })?.label, "div");
});

test("the lines the chat shows and the text the model reads", () => {
  const e = readPicked(picked);
  assert.ok(e);
  assert.equal(elementTag(e), '<h1 class="display &quot;hero&quot;" />');
  const rows = elementRows(e);
  assert.deepEqual(rows[0], ["Element", '<h1 class="display &quot;hero&quot;" />']);
  assert.deepEqual(rows[1], ["Spacing", "to neighbors: top 28px, bottom 28px"]);
  assert.ok(rows.some(([name, v]) => name === "Size" && v === "400 × 80"));
  const sent = elementText(e);
  assert.match(sent, /^<element tag="h1" class="display &quot;hero&quot;">\n/);
  assert.match(sent, /<text>"A complete editor\.\\nBuilt for you\."<\/text>/);
  assert.match(sent, /<path>main > section\.hero<\/path>/);
  assert.match(sent, /<styles>\{"display":"block","color":"rgb\(1, 2, 3\)"\}<\/styles>/);
  assert.match(sent, /<\/element>$/);
  // Nothing for what the page didn't give.
  const bare = readPicked({ tag: "div" });
  assert.ok(bare);
  assert.equal(
    elementText(bare),
    '<element tag="div">\n  <text>""</text>\n  <styles>{}</styles>\n</element>',
  );
});

test("the part of the screenshot that holds the element", () => {
  // A screenshot at twice the viewport's size (device pixels).
  const shot = { width: 2000, height: 1200 };
  assert.deepEqual(elementRegion(picked.rect, picked.viewport, shot), {
    x: 176,
    y: 76,
    w: 848,
    h: 208,
  });
  // Clipped to the viewport.
  assert.deepEqual(
    elementRegion({ x: -20, y: 580, width: 100, height: 100 }, picked.viewport, shot, 0),
    {
      x: 0,
      y: 1160,
      w: 160,
      h: 40,
    },
  );
  // Scrolled away, or no size, or no viewport: the whole picture.
  assert.equal(elementRegion({ x: 0, y: 900, width: 50, height: 50 }, picked.viewport, shot), null);
  assert.equal(elementRegion(picked.rect, { width: 0, height: 0 }, shot), null);
});

test("the tool's state, and which tools are shapes", () => {
  assert.deepEqual(
    readAnnotateState({ marks: 2, shapes: 1.9, undo: true, selected: { color: "#fff", width: 4 } }),
    {
      marks: 2,
      shapes: 1,
      undo: true,
      redo: false,
      selected: { color: "#fff", width: 4 },
    },
  );
  assert.deepEqual(readAnnotateState("x"), {
    marks: 0,
    shapes: 0,
    undo: false,
    redo: false,
    selected: null,
  });
  assert.ok(isAnnotateShape("arrow"));
  assert.ok(!isAnnotateShape("pen"));
});
