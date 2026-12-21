// Stops webview browser behavior from leaking into the IDE. WebView2 (Windows) handles "browser
// accelerator" keys — Ctrl+P print, Ctrl+F find, Ctrl+R / F5 reload, Ctrl+Shift+I devtools,
// Ctrl+J downloads, Ctrl+H history, Ctrl+U source, Ctrl+G/F3 find next — after the page has seen
// them, unless the page calls preventDefault(). Tauri 2.12 doesn't expose
// `AreBrowserAcceleratorKeysEnabled`, so this bubble-phase listener cancels those keys whenever
// nothing in the IDE (keybindings, Monaco, the terminal) handled them first. Also disables the
// browser's own context menu outside editable fields (we show our own menus).

import { on } from "../core/dom/index";
import { debugSocketIpc } from "../core/ipc/process";
import { clipboardIpc } from "../core/ipc/system";
import { chordFromEvent } from "../core/keybindings/index";
import { type Disposable, DisposableStore } from "../core/lifecycle/index";
import { type MenuItem, showContextMenu } from "../ui/Menu";
import { focusViewSearch } from "./viewSearch";

/** Chords (normalized like keybinding rules) that a browser would act on. */
export const BROWSER_ACCELERATORS: ReadonlySet<string> = new Set([
  "ctrl+p",
  "ctrl+shift+p",
  "ctrl+f",
  "ctrl+g",
  "ctrl+shift+g",
  "f3",
  "shift+f3",
  "ctrl+r",
  "ctrl+shift+r",
  "f5",
  "ctrl+f5",
  "shift+f5",
  "ctrl+shift+i",
  "ctrl+shift+j",
  "ctrl+shift+c",
  "f12",
  // A browser's own full screen: F11 is the IDE's (window.toggleFullscreen) when it's bound.
  "f11",
  "ctrl+j",
  "ctrl+h",
  "ctrl+u",
  "ctrl+s",
  "ctrl+o",
  "ctrl+n",
  "ctrl+shift+n",
  "ctrl+t",
  "ctrl+shift+t",
  "ctrl+d",
  "ctrl+shift+delete",
  "ctrl+shift+o",
  "ctrl+shift+b",
  "ctrl+shift+a",
  "ctrl+shift+e",
  "ctrl+shift+k",
  "ctrl+shift+s",
  "ctrl+shift+y",
  "ctrl+shift+m",
  "f7",
  "alt+left",
  "alt+right",
  "alt+home",
  "browserback",
  "browserforward",
]);

/**
 * Runs the commands of a link's right-click menu (D511). Set once at start: the menu is the
 * window's own, made before any service exists, and its entries are commands like every other.
 */
let runCommand: ((command: string, input: unknown) => void) | null = null;
export function setLinkMenuCommands(run: (command: string, input: unknown) => void): void {
  runCommand = run;
}

/** A web address a rendered link points to (Markdown keeps it in `data-key`), or null. */
export function linkAddress(el: Element | null): string | null {
  const link = el?.closest("a.md-link, a[href]");
  const href = link?.getAttribute("data-key") ?? link?.getAttribute("href") ?? "";
  return /^https?:\/\//i.test(href) ? href : null;
}

export function suppressBrowserDefaults(target: Window = window): Disposable {
  const store = new DisposableStore();
  askBrowserName();
  // Where the pointer last went down: a click on a page that takes no focus (text, a card)
  // leaves the keys with the document, and Ctrl+F still means that page's search field.
  let lastPressed: Element | null = null;
  store.add(
    on(
      target,
      "pointerdown",
      (e) => {
        lastPressed = e.target instanceof Element ? e.target : null;
      },
      { capture: true },
    ),
  );
  store.add(
    on(target, "keydown", (e) => {
      if (e.defaultPrevented) return;
      const chord = chordFromEvent(e)?.replace(/^meta\+/, "ctrl+");
      // Find, where nothing else took it: the view's own search field (D499).
      if (chord === "ctrl+f") {
        const at = e.target instanceof Element ? e.target : null;
        const inView = at && at !== at.ownerDocument.body ? at : lastPressed;
        focusViewSearch(inView?.isConnected ? inView : null);
      }
      if (chord && BROWSER_ACCELERATORS.has(chord)) e.preventDefault();
    }),
  );
  store.add(
    on(target, "contextmenu", (e) => {
      if (e.defaultPrevented) return;
      const el = e.target instanceof Element ? e.target : null;
      // Text fields keep the native cut/copy/paste menu.
      if (el?.closest("input, textarea, [contenteditable='true']")) return;
      e.preventDefault();
      textMenu(target, el, e.clientX, e.clientY);
    }),
  );
  return store;
}

/** Where read-only text gets the Copy menu (D190): rendered Markdown, the agent's chat. */
const TEXT_AREAS = ".md-document, .md, .agent-log, .nb-outputs-body, .help-doc";

/** The browser that opens web links here, by name ("Firefox"), once the system has said. */
let browserName: string | null = null;
let browserAsked = false;
function askBrowserName(): void {
  if (browserAsked) return;
  browserAsked = true;
  void debugSocketIpc
    .defaultBrowser()
    .then((name) => {
      browserName = name;
    })
    .catch(() => {});
}

/** The text menu in three parts, so a view can put entries of its own between them (D514). */
export interface TextMenuParts {
  /** A web link under the pointer: where to open it, and its address. */
  link: MenuItem[];
  /** Copy (the selection). */
  copy: MenuItem[];
  /** Paste into the chat's message box, Select all. */
  rest: MenuItem[];
}

/**
 * Right-click on text that isn't a field: Copy (the selection), Select all, and in the agent's
 * chat Paste into its message box — what VS Code's Markdown preview and chat offer (D190). On
 * a web link (D511): where to open it, and Copy link.
 */
export function textMenuItems(win: Window, el: Element): TextMenuParts {
  const area = el.closest(TEXT_AREAS);
  const selection = win.getSelection();
  const text = selection && !selection.isCollapsed ? selection.toString() : "";
  const url = area && runCommand ? linkAddress(el) : null;
  const run = runCommand;
  const agent = el.closest(".agent-view");
  const box = agent?.querySelector<HTMLTextAreaElement | HTMLInputElement>(".agent-input");
  const link: MenuItem[] =
    url && run
      ? [
          {
            // The system's own browser by name when it is one we know (D514).
            label: browserName ? `Open in ${browserName}` : "Open in your browser",
            icon: "external-link",
            run: () => run("ui.openLink", { url }),
          },
          {
            label: "Open in browser pane",
            icon: "globe",
            run: () => run("browser.open", { url, toSide: true }),
          },
          { label: "Copy link", icon: "link", run: () => run("ui.copyText", { text: url }) },
        ]
      : [];
  const copy: MenuItem[] = [
    {
      label: "Copy",
      icon: "copy",
      separatorBefore: link.length > 0,
      keybinding: /Mac/.test(navigator.platform) ? "Cmd+C" : "Ctrl+C",
      disabled: !text,
      run: () => void clipboardIpc.writeText(text).catch(() => {}),
    },
  ];
  const rest: MenuItem[] = [];
  if (box)
    rest.push({
      label: "Paste",
      icon: "clipboard-paste",
      separatorBefore: true,
      keybinding: /Mac/.test(navigator.platform) ? "Cmd+V" : "Ctrl+V",
      run: () =>
        void clipboardIpc.readText().then((t) => {
          if (!t) return;
          box.focus();
          box.setRangeText(
            t,
            box.selectionStart ?? box.value.length,
            box.selectionEnd ?? box.value.length,
            "end",
          );
          box.dispatchEvent(new Event("input", { bubbles: true }));
        }),
    });
  if (area)
    rest.push({
      label: "Select all",
      icon: "text-select",
      separatorBefore: true,
      run: () => {
        const range = win.document.createRange();
        range.selectNodeContents(area);
        const sel = win.getSelection();
        sel?.removeAllRanges();
        sel?.addRange(range);
      },
    });
  return { link, copy, rest };
}

function textMenu(win: Window, el: Element | null, x: number, y: number): void {
  if (!el) return;
  const selection = win.getSelection();
  if (!el.closest(TEXT_AREAS) && (!selection || selection.isCollapsed)) return;
  const parts = textMenuItems(win, el);
  showContextMenu(x, y, [...parts.link, ...parts.copy, ...parts.rest]);
}
