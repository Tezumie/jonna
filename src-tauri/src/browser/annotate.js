// The annotate half of the browser bridge (concatenated after input.js by the Rust side, D582):
// pointing things out to the agent. Not DevTools' element picker: its own tool, with its own
// overlay. Select picks elements (each gets a numbered marker and a note box); pencil, box and
// text draw on the page. The IDE's bar under the page chooses the tool and sends what was made
// to the chat. Everything drawn sits in a closed shadow root the page's CSS can't touch, and
// everything reported is page data.
(() => {
  const api = window.__ideBridge?.internal;
  if (!api) return;
  const { methods, send, refFor, clip } = api;
  const SVG = "http://www.w3.org/2000/svg";
  const say = (kind, more) => send({ type: "annotate", kind, ...more });

  /** { host, root, hover, marks, svg, shapes, surface, note } while the tool is on. */
  let ui = null;
  // Typed input meant for the note box or a text shape reaches it (input.js asks): from
  // outside a closed root, the focus reads as the host.
  api.overlayFocus = (el) => (ui && el === ui.host ? ui.root.activeElement : null);
  let tool = "select";
  let color = "#d97757";
  let width = 4;
  /** Picked elements: { n, el, box, badge, note }. */
  let marks = [];
  /** An element clicked and waiting for its number (the IDE takes its picture first). */
  let waiting = null;
  let listeners = [];

  const STYLE = `
    :host{all:initial}
    .hover,.mark{position:fixed;box-sizing:border-box;pointer-events:none;border-radius:2px}
    .hover{border:1.5px solid #4c8dff;background:rgba(76,141,255,.14)}
    .mark{border:1.5px solid #4c8dff;background:rgba(76,141,255,.10)}
    .badge{position:fixed;min-width:20px;height:20px;box-sizing:border-box;padding:0 5px;border-radius:10px;
      background:#2f7df6;color:#fff;font:600 12px/20px system-ui,sans-serif;text-align:center;
      box-shadow:0 0 0 2px #fff;pointer-events:auto;cursor:pointer;white-space:nowrap}
    .badge:hover::after{content:"\\00a0\\00d7"}
    .tag{position:fixed;font:11px/1.4 ui-monospace,Menlo,Consolas,monospace;background:#2f7df6;color:#fff;
      padding:1px 6px;border-radius:3px;white-space:nowrap;pointer-events:none}
    svg{position:fixed;inset:0;width:100%;height:100%;pointer-events:none;overflow:visible}
    .surface{position:fixed;inset:0;pointer-events:auto;cursor:crosshair;touch-action:none}
    .surface.text{cursor:text}
    .note{position:fixed;display:flex;align-items:center;gap:6px;width:300px;max-width:calc(100vw - 16px);
      box-sizing:border-box;padding:8px 10px;border-radius:12px;background:#2b2b2b;color:#eee;
      box-shadow:0 6px 24px rgba(0,0,0,.45);pointer-events:auto}
    .note input,.write{flex:1;min-width:0;border:0;outline:0;background:transparent;color:inherit;
      font:14px/1.4 system-ui,sans-serif}
    .note input::placeholder{color:#9a9a9a}
    .note button{flex:none;width:24px;height:24px;border:0;border-radius:6px;background:transparent;color:#ddd;
      font:16px/24px system-ui,sans-serif;cursor:pointer;padding:0}
    .note button:hover{background:rgba(255,255,255,.12)}
    .write{position:fixed;min-width:40px;padding:0;pointer-events:auto;font-weight:600}
    [hidden]{display:none!important}
  `;

  const isOurs = (n) => n?.nodeType === 1 && n.hasAttribute?.("data-ide-overlay");
  const el = (tag, cls) => {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    return node;
  };
  const place = (box, r) => {
    box.style.left = `${r.left}px`;
    box.style.top = `${r.top}px`;
    box.style.width = `${Math.max(0, r.width)}px`;
    box.style.height = `${Math.max(0, r.height)}px`;
  };

  const ensure = () => {
    if (ui?.host.isConnected) return ui;
    const host = el("div");
    host.setAttribute("data-ide-overlay", "");
    host.style.cssText = "position:fixed;inset:0;pointer-events:none;z-index:2147483647";
    const root = host.attachShadow({ mode: "closed" });
    const style = el("style");
    style.textContent = STYLE;
    const svg = document.createElementNS(SVG, "svg");
    const group = document.createElementNS(SVG, "g");
    svg.append(group);
    const surface = el("div", "surface");
    surface.hidden = true;
    const hover = el("div", "hover");
    hover.hidden = true;
    const tag = el("div", "tag");
    tag.hidden = true;
    const marksBox = el("div");
    const note = el("div", "note");
    note.hidden = true;
    const input = el("input");
    input.type = "text";
    input.placeholder = "Tell the agent what to change";
    input.setAttribute("aria-label", "Note for this element");
    const done = el("button");
    done.type = "button";
    done.textContent = "\u2713";
    done.setAttribute("aria-label", "Done");
    note.append(input, done);
    root.append(style, svg, surface, hover, tag, marksBox, note);
    (document.body || document.documentElement).appendChild(host);
    ui = {
      host,
      root,
      svg,
      shapes: group,
      surface,
      hover,
      tag,
      marks: marksBox,
      note,
      input,
      done,
    };
    // Typing a note is the IDE's, not the page's: its shortcuts never see these keys.
    for (const type of ["keydown", "keyup", "keypress", "input"])
      note.addEventListener(type, (e) => e.stopPropagation());
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        closeNote(true);
      } else if (e.key === "Escape") {
        e.preventDefault();
        closeNote(false);
      }
    });
    done.addEventListener("click", () => closeNote(true));
    wireSurface(surface);
    wireShapes(svg);
    render();
    return ui;
  };

  // ---- What an element is, for the chat -------------------------------------------------------

  const STYLES = [
    "display",
    "position",
    "flex-direction",
    "justify-content",
    "align-items",
    "width",
    "height",
    "padding",
    "margin",
    "background-color",
    "color",
    "font-size",
    "font-weight",
    "border-radius",
    "border-width",
    "border-style",
    "border-color",
  ];
  const short = (node) => {
    const tag = node.tagName.toLowerCase();
    if (node.id) return `${tag}#${node.id}`;
    const cls = Array.from(node.classList).slice(0, 2).join(".");
    return cls ? `${tag}.${cls}` : tag;
  };
  const pathOf = (node) => {
    const parts = [];
    for (
      let n = node.parentElement;
      n && n !== document.body && parts.length < 4;
      n = n.parentElement
    )
      parts.unshift(short(n));
    return parts.join(" > ");
  };
  /** A selector that finds the element again: by id, else tags with their place among siblings. */
  const selectorOf = (node) => {
    const parts = [];
    for (
      let n = node;
      n && n.nodeType === 1 && n !== document.documentElement;
      n = n.parentElement
    ) {
      if (n.id && document.querySelectorAll(`#${CSS.escape(n.id)}`).length === 1) {
        parts.unshift(`#${CSS.escape(n.id)}`);
        break;
      }
      const tag = n.tagName.toLowerCase();
      const same = n.parentElement
        ? Array.from(n.parentElement.children).filter((c) => c.tagName === n.tagName)
        : [];
      parts.unshift(same.length > 1 ? `${tag}:nth-of-type(${same.indexOf(n) + 1})` : tag);
    }
    return parts.join(" > ");
  };
  const opening = (node) => {
    const attrs = Array.from(node.attributes)
      .slice(0, 6)
      .map((a) => ` ${a.name}="${clip(a.value, 80)}"`)
      .join("");
    return `<${node.tagName.toLowerCase()}${attrs} />`;
  };
  const describe = (node) => {
    const r = node.getBoundingClientRect();
    const cs = getComputedStyle(node);
    const styles = {};
    for (const name of STYLES) styles[name] = cs.getPropertyValue(name);
    const text = clip((node.innerText || node.textContent || "").trim(), 500);
    const prev = node.previousElementSibling;
    const next = node.nextElementSibling;
    const gaps = [];
    if (prev && !isOurs(prev))
      gaps.push(`top ${Math.round(r.top - prev.getBoundingClientRect().bottom)}px`);
    if (next && !isOurs(next))
      gaps.push(`bottom ${Math.round(next.getBoundingClientRect().top - r.bottom)}px`);
    const siblings = node.parentElement
      ? Array.from(node.parentElement.children)
          .filter((c) => !isOurs(c))
          .slice(0, 12)
          .map((c) => (c === node ? `<!-- SELECTED -->${opening(c)}` : opening(c)))
          .join("\n")
      : "";
    const label =
      clip(text.split("\n")[0] || "", 60) ||
      node.getAttribute("aria-label") ||
      node.getAttribute("alt") ||
      node.getAttribute("placeholder") ||
      short(node);
    return {
      ref: refFor(node),
      tag: node.tagName.toLowerCase(),
      label: clip(label, 60),
      attrs: Array.from(node.attributes)
        .slice(0, 20)
        .map((a) => [a.name, clip(a.value, 300)]),
      text,
      path: pathOf(node),
      selector: selectorOf(node),
      styles,
      spacing: gaps.length ? `to neighbors: ${gaps.join(", ")}` : "",
      html: clip(node.outerHTML || "", 2000),
      siblings: clip(siblings, 1500),
      rect: { x: r.left, y: r.top, width: r.width, height: r.height },
      viewport: { width: innerWidth, height: innerHeight },
      url: location.href,
    };
  };

  // ---- Markers and the note box ---------------------------------------------------------------

  const layout = () => {
    if (!ui) return;
    for (const m of marks) {
      if (!m.el.isConnected) {
        m.box.hidden = true;
        m.badge.hidden = true;
        continue;
      }
      const r = m.el.getBoundingClientRect();
      m.box.hidden = false;
      m.badge.hidden = false;
      place(m.box, r);
      m.badge.style.left = `${Math.max(2, r.left - 10)}px`;
      m.badge.style.top = `${Math.max(2, r.top - 10)}px`;
    }
    ui.shapes.setAttribute("transform", `translate(${-scrollX} ${-scrollY})`);
    if (!ui.note.hidden && ui.noteFor?.el.isConnected) {
      const r = ui.noteFor.el.getBoundingClientRect();
      const below = r.bottom + 8;
      ui.note.style.left = `${Math.max(8, Math.min(r.left, innerWidth - 308))}px`;
      ui.note.style.top = `${below + 48 < innerHeight ? below : Math.max(8, r.top - 52)}px`;
    }
  };
  let framed = 0;
  const relayout = () => {
    if (framed) return;
    framed = requestAnimationFrame(() => {
      framed = 0;
      layout();
    });
  };

  const openNote = (mark) => {
    const u = ensure();
    u.noteFor = mark;
    u.input.value = mark.note;
    u.note.hidden = false;
    layout();
    u.input.focus({ preventScroll: true });
  };
  const closeNote = (keep) => {
    if (!ui || ui.note.hidden) return;
    const mark = ui.noteFor;
    ui.note.hidden = true;
    ui.noteFor = null;
    if (keep && mark) {
      mark.note = ui.input.value.trim();
      say("note", { n: mark.n, note: clip(mark.note, 2000) });
    }
  };

  // ---- Select ---------------------------------------------------------------------------------

  const under = (e) => {
    const node = document.elementFromPoint(e.clientX, e.clientY);
    return node && !isOurs(node) && node !== document.documentElement ? node : null;
  };
  const swallow = (e) => {
    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();
  };
  const showHover = (node) => {
    if (!ui) return;
    ui.hover.hidden = !node;
    ui.tag.hidden = !node;
    if (!node) return;
    const r = node.getBoundingClientRect();
    place(ui.hover, r);
    ui.tag.textContent = short(node);
    ui.tag.style.left = `${Math.max(2, Math.min(r.left, innerWidth - 160))}px`;
    ui.tag.style.top = `${r.top > 22 ? r.top - 20 : Math.min(innerHeight - 20, r.bottom + 2)}px`;
  };
  // Not while a note is being typed: the page is still until the note is done or clicked away.
  const selecting = () => tool === "select" && !waiting && (!ui || ui.note.hidden);
  const dropMarks = (gone) => {
    if (!gone.length) return;
    if (ui?.noteFor && gone.includes(ui.noteFor)) closeNote(false);
    for (const m of gone) {
      m.box.remove();
      m.badge.remove();
    }
    marks = marks.filter((m) => !gone.includes(m));
    // Markers kept after the tool was closed: with the last one gone, so is the overlay.
    if (tool === "off" && !marks.length) stop(false);
  };
  const SELECT = [
    [
      "mousemove",
      (e) => {
        if (!selecting() || isOurs(e.target)) return showHover(null);
        showHover(under(e));
      },
    ],
    [
      "click",
      (e) => {
        if (tool !== "select" || isOurs(e.target)) return;
        swallow(e);
        if (waiting) return;
        // A click away from an open note only finishes it; the next one picks.
        if (ui && !ui.note.hidden) return closeNote(true);
        if (selected !== null) return select(null);
        const node = under(e);
        if (!node) return;
        const again = marks.find((m) => m.el === node);
        if (again) return openNote(again);
        // Nothing of ours in the picture the IDE takes now; `annotate.mark` shows it all again.
        waiting = node;
        ui.host.style.visibility = "hidden";
        requestAnimationFrame(() => say("picked", { element: describe(node) }));
      },
    ],
    ...["mousedown", "mouseup", "pointerdown", "pointerup", "dblclick", "contextmenu"].map(
      (type) => [
        type,
        (e) => {
          if (tool === "select" && !isOurs(e.target)) swallow(e);
        },
      ],
    ),
    [
      "keydown",
      (e) => {
        if (isOurs(e.target)) return;
        const mod = e.ctrlKey || e.metaKey;
        if (e.key === "Escape") {
          swallow(e);
          if (selected !== null) return select(null);
          return say("closed", {});
        }
        if ((e.key === "Delete" || e.key === "Backspace") && selected !== null) {
          swallow(e);
          removeSelected();
        } else if (mod && e.key.toLowerCase() === "z") {
          swallow(e);
          if (e.shiftKey) redo();
          else undo();
        } else if (mod && e.key.toLowerCase() === "y") {
          swallow(e);
          redo();
        }
      },
    ],
    ["scroll", relayout],
    ["resize", relayout],
  ];

  methods["annotate.mark"] = ({ n }) => {
    const node = waiting;
    waiting = null;
    if (ui) ui.host.style.visibility = "";
    if (!node || !ui || !Number.isFinite(n)) return { marked: false };
    const box = el("div", "mark");
    const badge = el("div", "badge");
    badge.textContent = String(n);
    ui.marks.append(box, badge);
    badge.title = "Remove";
    const mark = { n, el: node, box, badge, note: "" };
    for (const type of ["mousedown", "mouseup", "pointerdown", "pointerup"])
      badge.addEventListener(type, (e) => e.stopPropagation());
    badge.addEventListener("click", (e) => {
      e.stopPropagation();
      dropMarks([mark]);
      say("removed", { n });
      if (ui) report();
    });
    marks.push(mark);
    showHover(null);
    layout();
    openNote(mark);
    report();
    return { marked: true };
  };

  // ---- Drawing: a list of shapes in page coordinates ------------------------------------------

  const KINDS = ["pen", "line", "arrow", "rect", "ellipse", "step", "text"];
  let nextShape = 1;
  /** { id, kind, color, width, a, b, points?, text?, n? } */
  let shapes = [];
  let selected = null;
  /** Undo: the list as it was before each change; redo: what undo took back. */
  let past = [];
  let future = [];
  const copy = () => JSON.parse(JSON.stringify(shapes));
  const changing = () => {
    past.push(copy());
    if (past.length > 100) past.shift();
    future = [];
  };
  const point = (e) => ({ x: e.clientX + scrollX, y: e.clientY + scrollY });
  const node = (name, attrs) => {
    const n = document.createElementNS(SVG, name);
    for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v));
    return n;
  };
  const box = (s) => ({
    x: Math.min(s.a.x, s.b.x),
    y: Math.min(s.a.y, s.b.y),
    w: Math.abs(s.b.x - s.a.x),
    h: Math.abs(s.b.y - s.a.y),
  });
  const fontSize = (s) => 12 + s.width * 2;
  const draw = (s) => {
    const stroke = { fill: "none", stroke: s.color, "stroke-width": s.width };
    const round = { "stroke-linecap": "round", "stroke-linejoin": "round" };
    const r = box(s);
    if (s.kind === "pen")
      return node("path", {
        d: `M${s.points.map((q) => `${q.x} ${q.y}`).join(" L")}`,
        ...stroke,
        ...round,
      });
    if (s.kind === "rect")
      return node("rect", { x: r.x, y: r.y, width: r.w, height: r.h, rx: 3, ...stroke });
    if (s.kind === "ellipse")
      return node("ellipse", {
        cx: r.x + r.w / 2,
        cy: r.y + r.h / 2,
        rx: r.w / 2,
        ry: r.h / 2,
        ...stroke,
      });
    if (s.kind === "line" || s.kind === "arrow") {
      const g = node("g", {});
      g.append(node("line", { x1: s.a.x, y1: s.a.y, x2: s.b.x, y2: s.b.y, ...stroke, ...round }));
      if (s.kind === "arrow") {
        const angle = Math.atan2(s.b.y - s.a.y, s.b.x - s.a.x);
        const head = 8 + s.width * 2.5;
        const wing = (da) =>
          `${s.b.x - head * Math.cos(angle + da)} ${s.b.y - head * Math.sin(angle + da)}`;
        g.append(
          node("path", {
            d: `M${wing(0.45)} L${s.b.x} ${s.b.y} L${wing(-0.45)}`,
            ...stroke,
            ...round,
          }),
        );
      }
      return g;
    }
    if (s.kind === "step") {
      const g = node("g", {});
      const radius = 10 + s.width * 1.5;
      g.append(node("circle", { cx: s.a.x, cy: s.a.y, r: radius, fill: s.color }));
      const t = node("text", {
        x: s.a.x,
        y: s.a.y,
        fill: "#fff",
        "font-size": radius * 1.1,
        "font-weight": 700,
        "font-family": "system-ui, sans-serif",
        "text-anchor": "middle",
        "dominant-baseline": "central",
      });
      t.textContent = String(s.n);
      g.append(t);
      return g;
    }
    const t = node("text", {
      x: s.a.x,
      y: s.a.y,
      fill: s.color,
      "font-size": fontSize(s),
      "font-weight": 600,
      "font-family": "system-ui, sans-serif",
      "paint-order": "stroke",
      stroke: "rgba(0,0,0,.35)",
      "stroke-width": 1,
    });
    t.textContent = s.text;
    return t;
  };
  /** Where a shape's handles are: the two ends of a line, the four corners of a box. */
  const handlesOf = (s) => {
    if (s.kind === "line" || s.kind === "arrow")
      return [
        ["a", s.a],
        ["b", s.b],
      ];
    if (s.kind === "rect" || s.kind === "ellipse")
      return [
        ["a", s.a],
        ["b", s.b],
        ["ab", { x: s.a.x, y: s.b.y }],
        ["ba", { x: s.b.x, y: s.a.y }],
      ];
    return [];
  };
  const render = () => {
    if (!ui) return;
    ui.shapes.replaceChildren();
    for (const s of shapes) {
      const n = draw(s);
      n.setAttribute("data-shape", s.id);
      // Wider than it looks, so a thin line can be caught.
      n.style.pointerEvents = tool === "select" ? "all" : "none";
      n.style.cursor = "move";
      ui.shapes.append(n);
      if (s.id !== selected) continue;
      for (const [which, at] of handlesOf(s)) {
        const h = node("circle", {
          cx: at.x,
          cy: at.y,
          r: 5,
          fill: "#fff",
          stroke: "#2f7df6",
          "stroke-width": 2,
          "data-handle": which,
        });
        h.style.pointerEvents = "all";
        h.style.cursor = "crosshair";
        ui.shapes.append(h);
      }
      if (!handlesOf(s).length) {
        const b = n.getBBox();
        ui.shapes.append(
          node("rect", {
            x: b.x - 4,
            y: b.y - 4,
            width: b.width + 8,
            height: b.height + 8,
            rx: 3,
            fill: "none",
            stroke: "#2f7df6",
            "stroke-width": 1.5,
            "stroke-dasharray": "4 3",
          }),
        );
      }
    }
  };
  const report = () => {
    const s = shapes.find((x) => x.id === selected);
    say("state", {
      marks: marks.length,
      shapes: shapes.length,
      undo: past.length > 0,
      redo: future.length > 0,
      selected: s ? { color: s.color, width: s.width } : null,
    });
  };
  const changed = () => {
    render();
    report();
  };
  const select = (id) => {
    if (selected === id) return;
    selected = id;
    changed();
  };
  const shift = (s, dx, dy) => {
    s.a = { x: s.a.x + dx, y: s.a.y + dy };
    s.b = { x: s.b.x + dx, y: s.b.y + dy };
    if (s.points) s.points = s.points.map((q) => ({ x: q.x + dx, y: q.y + dy }));
  };

  /** Moving a shape or one of its handles (the select tool, on the drawing itself). */
  const wireShapes = (svg) => {
    let drag = null;
    svg.addEventListener("pointerdown", (e) => {
      if (tool !== "select" || e.button !== 0) return;
      const target = e.target.closest?.("[data-handle],[data-shape]");
      if (!target) return;
      e.preventDefault();
      e.stopPropagation();
      closeNote(true);
      const handle = target.getAttribute("data-handle");
      const id = handle ? selected : Number(target.getAttribute("data-shape"));
      const s = shapes.find((x) => x.id === id);
      if (!s) return;
      selected = id;
      drag = { s, handle, from: point(e), before: copy(), moved: false };
      svg.setPointerCapture(e.pointerId);
      changed();
    });
    svg.addEventListener("pointermove", (e) => {
      if (!drag) return;
      const p = point(e);
      const dx = p.x - drag.from.x;
      const dy = p.y - drag.from.y;
      if (!drag.moved && Math.abs(dx) + Math.abs(dy) < 2) return;
      drag.moved = true;
      drag.from = p;
      const s = drag.s;
      if (!drag.handle) shift(s, dx, dy);
      else {
        if (drag.handle[0] === "a") s.a = { ...s.a, x: s.a.x + dx };
        else s.b = { ...s.b, x: s.b.x + dx };
        const vertical = drag.handle.length === 2 ? drag.handle[1] : drag.handle[0];
        if (vertical === "a") s.a = { ...s.a, y: s.a.y + dy };
        else s.b = { ...s.b, y: s.b.y + dy };
      }
      render();
    });
    const end = () => {
      if (!drag) return;
      if (drag.moved) {
        past.push(drag.before);
        future = [];
      }
      drag = null;
      report();
    };
    svg.addEventListener("pointerup", end);
    svg.addEventListener("pointercancel", end);
    for (const type of ["click", "mousedown", "mouseup"])
      svg.addEventListener(type, (e) => e.stopPropagation());
  };

  /** Drawing a new shape (every tool but select), on a layer over the page. */
  const wireSurface = (surface) => {
    let live = null;
    surface.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      commitWrite();
      const at = point(e);
      if (tool === "text") return startWrite(at);
      const base = { id: nextShape++, kind: tool, color, width, a: at, b: at };
      if (tool === "step") {
        changing();
        const n = shapes.filter((s) => s.kind === "step").length + 1;
        shapes.push({ ...base, n });
        return changed();
      }
      surface.setPointerCapture(e.pointerId);
      live = { before: copy(), s: tool === "pen" ? { ...base, points: [at] } : base };
      shapes.push(live.s);
      render();
    });
    surface.addEventListener("pointermove", (e) => {
      if (!live) return;
      const p = point(e);
      live.s.b = p;
      if (live.s.points) live.s.points.push(p);
      render();
    });
    const end = () => {
      if (!live) return;
      const s = live.s;
      const size = Math.abs(s.b.x - s.a.x) + Math.abs(s.b.y - s.a.y);
      if (size > 3 || (s.points && s.points.length > 2)) {
        past.push(live.before);
        future = [];
        if (s.points) {
          // Its box, so it moves and is caught like the others.
          const xs = s.points.map((q) => q.x);
          const ys = s.points.map((q) => q.y);
          s.a = { x: Math.min(...xs), y: Math.min(...ys) };
          s.b = { x: Math.max(...xs), y: Math.max(...ys) };
        }
      } else shapes = shapes.filter((x) => x !== s);
      live = null;
      changed();
    };
    surface.addEventListener("pointerup", end);
    surface.addEventListener("pointercancel", end);
  };

  let writing = null;
  const startWrite = (at) => {
    const input = el("input", "write");
    input.type = "text";
    const size = fontSize({ width });
    input.style.cssText = `left:${at.x - scrollX}px;top:${at.y - scrollY - size * 0.8}px;color:${color};font-size:${size}px;width:${Math.max(120, innerWidth - (at.x - scrollX) - 8)}px`;
    for (const type of ["keydown", "keyup", "keypress", "input"])
      input.addEventListener(type, (e) => e.stopPropagation());
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") commitWrite();
      else if (e.key === "Escape") {
        input.value = "";
        commitWrite();
      }
    });
    input.addEventListener("pointerdown", (e) => e.stopPropagation());
    input.addEventListener("blur", () => commitWrite());
    ui.root.append(input);
    writing = { input, at, color, width };
    // After this press ends: focusing during pointerdown is undone by the press itself.
    setTimeout(() => input.focus({ preventScroll: true }), 0);
  };
  const commitWrite = () => {
    const w = writing;
    if (!w) return;
    writing = null;
    const text = w.input.value.trim();
    w.input.remove();
    if (!text) return;
    changing();
    shapes.push({
      id: nextShape++,
      kind: "text",
      color: w.color,
      width: w.width,
      a: w.at,
      b: w.at,
      text: clip(text, 300),
    });
    changed();
  };

  // ---- Methods --------------------------------------------------------------------------------

  const setTool = (next) => {
    commitWrite();
    tool = next === "select" || KINDS.includes(next) ? next : "select";
    if (!ui) return;
    if (tool !== "select") {
      closeNote(true);
      showHover(null);
      selected = null;
    }
    ui.surface.hidden = tool === "select";
    ui.surface.classList.toggle("text", tool === "text");
    render();
  };
  /** `keep`: the markers stay on the page (and can still be removed) with the tool closed. */
  const stop = (keep) => {
    for (const [type, fn] of listeners) window.removeEventListener(type, fn, true);
    listeners = [];
    if (keep && ui && marks.length) {
      commitWrite();
      closeNote(true);
      showHover(null);
      tool = "off";
      ui.surface.hidden = true;
      shapes = [];
      past = [];
      future = [];
      selected = null;
      render();
      listeners = SELECT.filter(([type]) => type === "scroll" || type === "resize");
      for (const [type, fn] of listeners) window.addEventListener(type, fn, true);
      return;
    }
    cancelAnimationFrame(framed);
    framed = 0;
    writing = null;
    waiting = null;
    ui?.host.remove();
    ui = null;
    marks = [];
    shapes = [];
    past = [];
    future = [];
    selected = null;
  };
  const setStyle = (options) => {
    const okColor = typeof options.color === "string" && /^#[0-9a-f]{3,8}$/i.test(options.color);
    const okWidth = Number.isFinite(options.width);
    if (okColor) color = options.color;
    if (okWidth) width = Math.max(1, Math.min(24, options.width));
    return okColor || okWidth;
  };
  const undo = () => {
    commitWrite();
    const before = past.pop();
    if (!before) return;
    future.push(copy());
    shapes = before;
    if (!shapes.some((s) => s.id === selected)) selected = null;
    changed();
  };
  const redo = () => {
    const next = future.pop();
    if (!next) return;
    past.push(copy());
    shapes = next;
    changed();
  };
  const removeSelected = () => {
    if (!shapes.some((s) => s.id === selected)) return false;
    changing();
    shapes = shapes.filter((s) => s.id !== selected);
    selected = null;
    changed();
    return true;
  };
  methods["annotate.start"] = (options = {}) => {
    if (listeners !== SELECT) {
      for (const [type, fn] of listeners) window.removeEventListener(type, fn, true);
      listeners = SELECT;
      for (const [type, fn] of listeners) window.addEventListener(type, fn, true);
    }
    ensure();
    setStyle(options);
    setTool(options.tool);
    layout();
    report();
    return { on: true, tool };
  };
  methods["annotate.stop"] = ({ keep = false } = {}) => {
    stop(keep);
    return { on: false };
  };
  /** The color and thickness new shapes get; the selected shape takes them too. */
  methods["annotate.style"] = (options = {}) => {
    if (!setStyle(options)) return { ok: false };
    const s = shapes.find((x) => x.id === selected);
    if (s) {
      changing();
      s.color = color;
      s.width = width;
    }
    changed();
    return { ok: true };
  };
  methods["annotate.undo"] = () => {
    undo();
    return { undo: past.length > 0, redo: future.length > 0 };
  };
  methods["annotate.redo"] = () => {
    redo();
    return { undo: past.length > 0, redo: future.length > 0 };
  };
  /**
   * `selected`: the selected shape goes (answers whether there was one). `shapes`: every
   * drawing. `marks`: every marker, or the one numbered `n`.
   */
  methods["annotate.clear"] = ({
    selected: one = false,
    shapes: all = false,
    marks: every = false,
    n,
  } = {}) => {
    commitWrite();
    if (one) return { removed: removeSelected() };
    if (all && shapes.length) {
      changing();
      shapes = [];
      selected = null;
    }
    const gone = every ? marks : marks.filter((m) => m.n === n);
    dropMarks(gone);
    if (!ui) return { marks: 0, shapes: 0 };
    changed();
    return { marks: marks.length, shapes: shapes.length };
  };
  /** For the picture Add to chat takes: the note box, hover and selection out of the way. */
  methods["annotate.focus"] = ({ n } = {}) => {
    const mark = marks.find((m) => m.n === n);
    if (!ui || !mark?.el.isConnected) return { focused: false };
    mark.el.scrollIntoView({ block: "center", inline: "nearest" });
    showHover(null);
    openNote(mark);
    return { focused: true };
  };
  methods["annotate.pose"] = () => {
    if (!ui) return { ok: false };
    commitWrite();
    closeNote(true);
    showHover(null);
    selected = null;
    changed();
    return {
      ok: true,
      shapes: shapes.length,
      viewport: { width: innerWidth, height: innerHeight },
      url: location.href,
    };
  };
})();
