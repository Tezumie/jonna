// Inline widgets (D334), like Claude Code's show_widget: the agent draws an SVG picture or a small
// HTML page (a chart, a diagram, a calculator, a form) in the chat. The code is the model's: it
// runs in a sandboxed frame on a local origin of its own with no network, gets the IDE's theme as
// CSS variables, and can only post its size, a clicked link and sendPrompt(text). This module is
// the DOM-free part: reading the call, the mode, the frame's size messages, the sendPrompt rate
// limit, the file a widget saves as, and the design guide the model reads. Tested.

export const WIDGET_TOOL = "show_widget";
export const WIDGET_GUIDE_TOOL = "widget_guide";

export type WidgetMode = "svg" | "html";

export interface Widget {
  /** snake_case id; also the file name it saves as. */
  title: string;
  code: string;
  mode: WidgetMode;
  /** Shown while it renders (1–4 short lines). */
  loading: string[];
}

/** The most code a widget may have (a page this size is already more than a chat card). */
export const MAX_WIDGET_CHARS = 200_000;
const MAX_LOADING = 4;
const LOADING_CHARS = 80;
const TITLE_CHARS = 60;

/**
 * SVG when the code starts with `<svg` (after blank space, an XML declaration, a doctype or
 * comments), else HTML: Claude Code's rule.
 */
export function widgetMode(code: string): WidgetMode {
  const start = code.replace(
    /^(?:\s+|<\?xml[\s\S]*?\?>|<!--[\s\S]*?-->|<!doctype svg[^>]*>)*/i,
    "",
  );
  return /^<svg[\s>]/i.test(start) ? "svg" : "html";
}

/** A title as a snake_case id: lower case, letters, digits and underscores ("widget" if none). */
export function widgetId(title: string): string {
  const id = title
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, TITLE_CHARS)
    .replace(/_+$/, "");
  return id || "widget";
}

/** The id as people read it: "sales_by_month" → "Sales by month". */
export function widgetLabel(title: string): string {
  const words = widgetId(title).replace(/_/g, " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** The call's widget, or why it can't be drawn. */
export function parseWidget(args: unknown): Widget | { error: string } {
  const a = (args && typeof args === "object" ? args : {}) as Record<string, unknown>;
  // A model that wrapped the code in a Markdown fence.
  const code = (typeof a.widget_code === "string" ? a.widget_code.trim() : "")
    .replace(/^```[\w-]*\n([\s\S]*?)\n?```$/, "$1")
    .trim();
  if (!code) return { error: "widget_code is empty: give the SVG or HTML to draw" };
  if (code.length > MAX_WIDGET_CHARS)
    return {
      error: `widget_code is ${code.length} characters; at most ${MAX_WIDGET_CHARS}: draw less, or write a file instead`,
    };
  const loading = (Array.isArray(a.loading_messages) ? a.loading_messages : [])
    .filter((m): m is string => typeof m === "string")
    .map((m) => m.replace(/\s+/g, " ").trim().slice(0, LOADING_CHARS))
    .filter(Boolean)
    .slice(0, MAX_LOADING);
  const content = widgetContent(code);
  return {
    title: widgetId(typeof a.title === "string" ? a.title : ""),
    code: content,
    mode: widgetMode(content),
    loading,
  };
}

/**
 * A whole page sent anyway (a DOCTYPE, <html>, <head>, <body>): its head's tags (styles,
 * scripts) and its body's content, which is what the frame draws. Anything else as it is.
 */
export function widgetContent(code: string): string {
  if (
    !/^\s*(?:<!doctype html[^>]*>\s*)?(?:<!--[\s\S]*?-->\s*)*<html[\s>]|^\s*<!doctype html/i.test(
      code,
    )
  )
    return code;
  const head = /<head[^>]*>([\s\S]*?)<\/head>/i.exec(code)?.[1] ?? "";
  const body = /<body[^>]*>([\s\S]*?)(?:<\/body>|$)/i.exec(code)?.[1];
  const rest =
    body ??
    code
      .replace(/^\s*<!doctype[^>]*>/i, "")
      .replace(/<head[^>]*>[\s\S]*?<\/head>/i, "")
      .replace(/<\/?html[^>]*>/gi, "");
  // <meta>, <title> and <link> do nothing in a frame without network.
  const keep = head.replace(/<(?:meta|title|link|base)\b[^>]*>(?:[^<]*<\/title>)?/gi, "").trim();
  return `${keep ? `${keep}\n` : ""}${rest.trim()}`;
}

/** The file a widget saves as: its id with .svg or .html. */
export function widgetFileName(w: Pick<Widget, "title" | "mode">): string {
  return `${widgetId(w.title)}.${w.mode}`;
}

/** The smallest and the tallest a widget's frame is in the chat (taller ones scroll inside). */
export const MIN_WIDGET_HEIGHT = 24;
export const MAX_WIDGET_HEIGHT = 900;

/**
 * The frame's height from its size message: a finite number of pixels, clamped to
 * [MIN_WIDGET_HEIGHT, max]; null when the message isn't one.
 */
export function widgetHeight(raw: unknown, max = MAX_WIDGET_HEIGHT): number | null {
  if (typeof raw !== "number" || !Number.isFinite(raw) || raw < 0) return null;
  return Math.min(Math.max(Math.ceil(raw), MIN_WIDGET_HEIGHT), max);
}

/** What a widget's sendPrompt may send: text, at most this long. */
export const MAX_PROMPT_CHARS = 4000;

/** sendPrompt's text, trimmed; null when it isn't text or is empty. */
export function promptText(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const text = raw.trim();
  return text ? text.slice(0, MAX_PROMPT_CHARS) : null;
}

/**
 * sendPrompt's rate limit: a widget is model-written code, so it can't flood the chat. At most
 * one message per `gapMs`, and `perMinute` in any minute.
 */
export class PromptLimiter {
  private sent: number[] = [];

  constructor(
    private readonly gapMs = 1500,
    private readonly perMinute = 6,
  ) {}

  /** Whether a message may go now; counts it when it may. */
  allow(now: number): boolean {
    this.sent = this.sent.filter((t) => now - t < 60_000);
    const last = this.sent[this.sent.length - 1];
    if (last !== undefined && now - last < this.gapMs) return false;
    if (this.sent.length >= this.perMinute) return false;
    this.sent.push(now);
    return true;
  }
}

/** The CSS a saved page gets: the theme's values now on :root, and the frame's base look. */
function rootCss(vars: Readonly<Record<string, string>>, scheme: "dark" | "light"): string {
  const decls = Object.entries(vars)
    .filter(([k, v]) => /^--[\w-]+$/.test(k) && !/[<>{};]/.test(v))
    .map(([k, v]) => `  ${k}: ${v};`)
    .join("\n");
  return `:root {\n  color-scheme: ${scheme};\n${decls}\n}\nbody { margin: 0; padding: 8px; background: var(--bg-surface); color: var(--fg-default); font-family: var(--font-ui, system-ui, sans-serif); font-size: var(--text-md, 13px); }`;
}

/**
 * A widget as a file to keep: an SVG as it is (with its namespace, so it opens on its own); an
 * HTML widget as a whole page with the theme's colors as they are now, and a sendPrompt that
 * only logs (there is no chat to send to).
 */
export function widgetDocument(
  w: Pick<Widget, "title" | "code" | "mode">,
  vars: Readonly<Record<string, string>> = {},
  scheme: "dark" | "light" = "dark",
): string {
  if (w.mode === "svg") {
    const code = w.code;
    return /<svg\b[^>]*\bxmlns=/i.test(code)
      ? `${code}\n`
      : `${code.replace(/<svg\b/i, '<svg xmlns="http://www.w3.org/2000/svg"')}\n`;
  }
  const title = widgetLabel(w.title).replace(/[<&]/g, "");
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${title}</title>
<style>
${rootCss(vars, scheme)}
</style>
<script>
  window.sendPrompt = (text) => console.log("sendPrompt:", text);
</script>
</head>
<body>
${w.code}
</body>
</html>
`;
}

/** The theme variables a widget gets (what the guide lists). */
export const WIDGET_VARIABLES = {
  surfaces: ["--bg-surface", "--bg-surface-raised", "--bg-surface-sunken", "--bg-hover"],
  controls: ["--bg-input", "--bg-chip", "--bg-selected"],
  text: ["--fg-default", "--fg-muted", "--fg-subtle", "--accent-text"],
  accent: ["--accent", "--accent-hover", "--fg-on-accent"],
  borders: ["--border-subtle", "--border-default", "--border-strong"],
  status: ["--status-success-fg", "--status-warning-fg", "--status-danger-fg"],
  series: ["--label-1", "--label-2", "--label-3", "--label-4", "--label-5", "--label-6"],
  type: [
    "--font-ui",
    "--font-mono",
    "--text-xs",
    "--text-sm",
    "--text-md",
    "--text-lg",
    "--text-xl",
    "--text-2xl",
  ],
  shape: [
    "--radius-sm",
    "--radius-md",
    "--space-2",
    "--space-3",
    "--space-4",
    "--space-5",
    "--space-6",
  ],
} as const;

/**
 * The IDE's icons a widget can use as `<i data-icon="name"></i>` (D529): there is no network
 * to load an icon font from, so the frame is handed these drawings.
 */
export const WIDGET_ICONS = [
  "play",
  "pause",
  "square",
  "refresh-cw",
  "rotate-ccw",
  "check",
  "x",
  "plus",
  "minus",
  "search",
  "settings",
  "sliders-horizontal",
  "copy",
  "download",
  "upload",
  "trash-2",
  "pencil",
  "chevron-right",
  "chevron-down",
  "arrow-right",
  "arrow-left",
  "arrow-up",
  "arrow-down",
  "clock",
  "calendar",
  "file",
  "folder",
  "star",
  "bell",
  "info",
  "circle-alert",
  "triangle-alert",
  "external-link",
  "link",
  "globe",
  "terminal",
  "git-branch",
  "zap",
  "eye",
  "lock",
  "sparkles",
  "list",
  "message-square",
  "bookmark",
  "sun",
  "moon",
] as const;

/** What widget_guide can add to its core rules: one section per kind of widget. */
export const WIDGET_GUIDE_MODULES = ["interactive", "chart", "diagram", "mockup", "art"] as const;
export type WidgetGuideModule = (typeof WIDGET_GUIDE_MODULES)[number];

/** The modules a call asked for (unknown names dropped, each once). None asked: all of them. */
export function guideModules(input: unknown): WidgetGuideModule[] {
  const asked = Array.isArray(input) ? input : typeof input === "string" ? [input] : [];
  const known = WIDGET_GUIDE_MODULES.filter((m) => asked.includes(m));
  return known.length ? known : [...WIDGET_GUIDE_MODULES];
}

const MODULE_TEXT: Record<WidgetGuideModule, string> = {
  interactive: `## Interactive (a timer, a calculator, sliders that drive a result)
- No card around the whole thing: controls and results sit on the chat's background, with space between them. Use .panel for the one readout that matters.
- One row per control: a label, the control (flex: 1), and its current value beside it. Update the value on every input event.
- Do the arithmetic in the script; sendPrompt only where the next step needs the agent to think.
- A form that acts on input checks it first: an empty or invalid field gets a short message beside it (color: var(--status-danger-fg)) and nothing else happens until it's fixed.
- A timer counts from Date.now(), not from how many ticks ran (ticks are late in a background tab).
Example:
<h2 class="sr-only">Compound interest: a slider sets the years, the total updates.</h2>
<div style="display:flex;align-items:center;gap:12px;margin-bottom:16px">
  <label for="years">Years</label>
  <input type="range" id="years" min="1" max="40" step="1" value="20" style="flex:1">
  <strong id="years-out" style="min-width:24px;text-align:right">20</strong>
</div>
<div class="panel" style="text-align:center">
  <div class="muted">1,000 grows to</div>
  <div id="total" style="font-size:var(--text-2xl);font-weight:600">3,870</div>
</div>
<script>
  const years = document.getElementById("years");
  const draw = () => {
    document.getElementById("years-out").textContent = years.value;
    const total = 1000 * 1.07 ** Number(years.value);
    document.getElementById("total").textContent = Math.round(total).toLocaleString();
  };
  years.addEventListener("input", draw);
  draw();
</script>`,
  chart: `## Charts
- There is no chart library and no network: draw with SVG (bars, lines, areas) or a <canvas>. SVG is sharper and takes the theme's variables directly.
- Give the SVG a viewBox and width="100%"; leave room for the axis labels inside it.
- Series take --label-1 to --label-6 in order; one series alone takes --accent. Grid lines and axes --border-subtle, their text --fg-muted at --text-sm.
- Label both axes, start a bar chart's value axis at zero, and add a legend when there is more than one series. Put the number on hover in a <title> inside each mark.
- A canvas doesn't read CSS variables: take them with getComputedStyle(document.documentElement).getPropertyValue("--label-1") and draw again on window "resize".
- Summary numbers go above the chart as .metric tiles (a .label and a .value each), in a grid of two to four.
Example (bars):
<svg viewBox="0 0 320 160" width="100%" role="img">
  <title>Sales by month</title>
  <line x1="32" y1="130" x2="312" y2="130" style="stroke:var(--border-subtle)"/>
  <rect x="48" y="70" width="40" height="60" rx="2" style="fill:var(--accent)"><title>Jan: 60</title></rect>
  <rect x="112" y="40" width="40" height="90" rx="2" style="fill:var(--accent)"><title>Feb: 90</title></rect>
  <text x="68" y="146" text-anchor="middle" style="fill:var(--fg-muted);font-size:11px">Jan</text>
  <text x="132" y="146" text-anchor="middle" style="fill:var(--fg-muted);font-size:11px">Feb</text>
</svg>`,
  diagram: `## Diagrams (a flow, an architecture, how parts relate)
- An SVG with a viewBox, width="100%". Boxes: a rect with rx="4", fill var(--bg-surface-raised), a 1px var(--border-default) stroke; the label centered in var(--fg-default), a second line in var(--fg-muted).
- At most four boxes across; more go on a second row or into a second widget. A box's second line is five words at most: the detail belongs in the answer's text.
- Color means a kind, not an order: the same kind of thing gets the same --label-N everywhere, at most three of them in one diagram; neutral boxes stay uncolored.
- Arrows: a line or path in var(--border-strong) with a <marker> arrowhead; label an arrow only when the relation isn't obvious.
- Text is never under 11px, and never placed over a line.
- A plain flowchart is quicker as a \`\`\`mermaid block in the answer; draw a widget when the layout matters.`,
  mockup: `## Mockups (a screen, a form, a card, a dashboard)
- A bounded thing (a contact, a receipt, a settings group) sits in one .card. A whole screen or dashboard fills the width with no extra wrapper.
- Use the plain elements: they already look like the IDE's own controls. One button.primary at most; the rest stay plain.
- Rows in a list are separated by 1px var(--border-subtle) lines, not put in boxes of their own.
- A person or thing with no picture gets a round initials mark on var(--bg-chip).
- A dialog or popup is drawn in the flow: a .panel as the dimmed page with the .card centered in it (never position: fixed).`,
  art: `## Illustration
- An SVG with a viewBox and width="100%". Flat fills, no gradients, no filters.
- Take colors from the theme where the picture allows (var(--label-1) to --label-6, --fg-default, --border-strong) so it reads on a light and a dark theme; a picture that needs its own colors keeps them mid-toned.
- Give it a <title> and a <desc>, and role="img".`,
};

/**
 * widget_guide's text: the rules every widget follows, then the sections asked for (D529; all
 * of them when none is named). Read once before the first widget.
 */
export function widgetGuide(modules: readonly WidgetGuideModule[] = WIDGET_GUIDE_MODULES): string {
  const vars = Object.entries(WIDGET_VARIABLES)
    .map(([group, names]) => `- ${group}: ${names.join(", ")}`)
    .join("\n");
  const core = `How widgets look and work in the IDE's chat. The aim: it reads as part of the chat, not as a page put into it.

Where it draws
- In a bordered card in the chat, as wide as the chat column (often 360 to 700px): design for 320px and up. No fixed widths over 320px: use %, flex, or grid with repeat(auto-fit, minmax(140px, 1fr)).
- The frame grows to the content's height (up to 900px, then it scrolls). Don't set a height on html or body, and don't use position: fixed.
- The background is transparent: the card's own color shows through. Never paint the whole widget.
- The user can open it full size in a tab, copy its code or save it as a file.

What goes in it
- Only the visual. Explanations, introductions and summaries are the answer's text, written around the call; no title or paragraph of prose inside the widget.
- Start an HTML widget with <h2 class="sr-only"> and one sentence saying what it shows (for screen readers). An SVG gets role="img" with a <title> and <desc> first.

Theme: these CSS variables are the IDE's current theme, light or dark, and follow it when it changes. Never write a color yourself: one that reads on a dark theme vanishes on a light one.
${vars}

Already styled (write the bare element, no class, no CSS)
- button (button.primary for the one main action), input, select, textarea, input type="range" (a thin track, a round thumb), checkbox, radio, progress, label (muted), a, table, hr, code, h1 to h3.
- Shapes: .card (a raised, bordered box for one bounded thing), .panel (a tinted box for the readout that matters), .metric with a .label and a .value (a summary number), .badge (plus .success, .warning or .danger), .muted.
- Icons: <i data-icon="NAME"></i>, sized by font-size and colored by color. Names: ${WIDGET_ICONS.join(", ")}. No emoji, and don't draw icon paths by hand.

Typography
- Inherit the font (--font-ui, 13px). Sentence case for every label, button and heading; no all caps.
- Two weights: normal and 600. At most three sizes in one widget, none under 11px.
- Numbers that change (a timer, a total) use var(--font-mono) or font-variant-numeric: tabular-nums so they don't shift.

Style
- Quiet and flat: hairline borders, no gradients, shadows, blur or glow. Color only where it means something (--status-…-fg for state, --label-N for kinds, --accent for the thing to act on).
- Space, not boxes, separates things: 12 to 16px between groups, 6 to 8px inside one.
- Round every number that reaches the screen (Math.round, toFixed, toLocaleString), and give a slider a step.

Code
- No DOCTYPE, <html>, <head> or <body>: just the content (<style> and <script> tags are fine). No comments.
- No network: fetch, remote images, fonts and scripts are blocked. Put the data in the code; inline images as data: URLs.
- It's drawn while you write it: a short <style> first (or inline styles), then the structure, scripts last. Don't hide content that a script reveals later (it streams in unseen). Scripts run once the call is complete; keep state in variables (no storage).
- Text from the user or from a file goes in with textContent, never innerHTML.
- sendPrompt(text) sends text to the chat as the user's message (only from a click or key press, at most one every 1.5s): for choices, follow-ups, "explain this". Mark such a button with an arrow-right icon.
- No nested frames, popups or forms that submit; links open in the user's browser.`;
  return [core, ...modules.map((m) => MODULE_TEXT[m])].join("\n\n");
}
