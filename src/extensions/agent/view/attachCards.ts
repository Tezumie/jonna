// Attachment cards (D131): images as thumbnails, files and big pastes as a text preview with a
// type badge and line count. Above the message box (removable) and above sent messages.
import {
  badgeOf,
  fileSizeLabel,
  mediaKind,
  type PageNote,
  pageNoteContext,
  previewOf,
} from "../../../core/agent/attachments";
import { h } from "../../../core/dom/index";
import { type IconName, icon } from "../../../ui/Icon";
import { setTooltip } from "../../../ui/Tooltip";
import { imageSrc, openViewer, type ViewerItem, viewerSource } from "./shots";

export interface CardData {
  kind: "image" | "text" | "file" | "mention";
  name: string;
  /** Text to preview (the start is shown). */
  preview?: string;
  lines?: number;
  pasted?: boolean;
  /** Base64 PNG for image cards. */
  image?: string;
  /** Mentions: their icon. */
  icon?: IconName;
  /** Bytes, for a file that isn't text (D485): shown where a text shows its lines. */
  size?: number;
  /** What a click does when the viewer has nothing to show (a file opens in its own viewer). */
  run?: () => void;
  /** An image that points something out on a page (D582): the card shows its note. */
  page?: PageNote;
  /** Tried first on a click; true when it took the click (the viewer then stays closed). */
  first?: () => Promise<boolean>;
}

/** What a page note's card says under its note: what it is. */
const pageNoteKind = (page: PageNote): string =>
  page.n !== undefined ? "Page element" : "Drawing on the page";

/**
 * A page note's card (D582): its picture with the marker's number, the note, and what it is.
 * Wider than the others, since its words are the point.
 */
function pageNoteCard(
  a: CardData,
  page: PageNote,
  actions: HTMLElement | null,
  onOpen?: () => void,
): HTMLElement {
  const card = h(
    "div",
    {
      class: { "agent-card": true, "is-page": true, "is-openable": !!onOpen },
      "data-kind": "page",
      ...(onOpen && { role: "button", tabindex: "0" }),
    },
    h(
      "div",
      { class: "agent-page-thumb" },
      a.image ? h("img", { src: imageSrc(a.image), alt: "" }) : icon("image"),
      page.n !== undefined ? h("span", { class: "agent-page-n" }, String(page.n)) : null,
    ),
    h(
      "div",
      { class: "agent-page-text" },
      h("div", { class: "agent-page-note" }, page.note || page.label),
      h("div", { class: "agent-page-label" }, page.note ? page.label : pageNoteKind(page)),
    ),
    actions,
  );
  setTooltip(card, `${pageNoteKind(page)}: ${page.label}`);
  return card;
}

/**
 * What a sent page note carried (D582), folded under its card: the lines the page gave, then
 * the exact text the model was sent.
 */
export function pageNoteDetails(page: PageNote): HTMLElement {
  const title =
    page.n !== undefined ? `${page.n} · ${page.note || page.label}` : page.note || page.label;
  return h(
    "details",
    { class: "agent-page-details" },
    h("summary", null, title),
    h(
      "dl",
      { class: "agent-page-rows" },
      ...page.rows.flatMap(([name, value]) => [h("dt", null, name), h("dd", null, value)]),
    ),
    h("div", { class: "agent-page-sent-title" }, "Exact text sent"),
    h("pre", { class: "agent-page-sent" }, pageNoteContext(page)),
  );
}

/**
 * One card; `onRemove` adds the × (composer cards), `onOpen` makes it open the viewer (D158).
 * Mentions are small chips.
 */
export function attachmentCard(
  a: CardData,
  onRemove?: () => void,
  onOpen?: () => void,
  onSave?: () => void,
  onDownload?: () => void,
): HTMLElement {
  // Download (D211): a sent attachment saved anywhere through the system dialog.
  const download = onDownload
    ? (() => {
        const b = h(
          "button",
          {
            class: "agent-card-remove agent-card-save",
            type: "button",
            "aria-label": `Download ${a.name}`,
          },
          icon("download"),
        );
        setTooltip(b, "Download…");
        b.addEventListener("click", (e) => {
          e.stopPropagation();
          onDownload();
        });
        return b;
      })()
    : null;
  // "Add to project" beside the × (D196): an image or an outside file saved into the folder.
  const save = onSave
    ? (() => {
        const b = h(
          "button",
          {
            class: "agent-card-remove agent-card-save",
            type: "button",
            "aria-label": `Add ${a.name} to the project`,
          },
          icon("file-down"),
        );
        setTooltip(b, "Add to project…");
        b.addEventListener("click", (e) => {
          e.stopPropagation();
          onSave();
        });
        return b;
      })()
    : null;
  const remove = onRemove
    ? (() => {
        const b = h(
          "button",
          { class: "agent-card-remove", type: "button", "aria-label": `Remove ${a.name}` },
          icon("x"),
        );
        setTooltip(b, "Remove");
        b.addEventListener("click", (e) => {
          e.stopPropagation();
          onRemove();
        });
        return b;
      })()
    : null;
  if (a.kind === "mention") {
    const chip = h(
      "span",
      { class: "agent-chip" },
      icon(a.icon ?? "at-sign"),
      h("span", null, a.name),
      remove,
    );
    setTooltip(chip, a.name);
    return chip;
  }
  if (a.page && a.kind === "image") {
    const card = pageNoteCard(
      a,
      a.page,
      save || remove || download
        ? h("div", { class: "agent-card-actions" }, download, save, remove)
        : null,
      onOpen,
    );
    if (onOpen) openOnKey(card, onOpen);
    return card;
  }
  const isImage = a.kind === "image";
  const lines = a.lines ?? 0;
  const meta =
    !isImage && !a.pasted && lines
      ? `${lines} line${lines === 1 ? "" : "s"}`
      : !isImage && a.size !== undefined
        ? fileSizeLabel(a.size)
        : "";
  // A file with no text to preview shows what it is instead (D485).
  const media = !isImage && !a.preview ? mediaKind(a.name) : null;
  const glyph: IconName | null =
    isImage || a.preview || a.size === undefined
      ? null
      : media === "audio"
        ? "file-audio"
        : media === "video"
          ? "file-video"
          : "file";
  const preview = !isImage && a.preview ? previewOf(a.preview, 300) : "";
  const shortName = a.name.split(/[\\/]/).pop() ?? a.name;
  const card = h(
    "div",
    {
      class: {
        "agent-card": true,
        "is-pasted": !!a.pasted,
        "is-image": isImage,
        "is-openable": !!onOpen,
      },
      "data-kind": isImage ? "image" : "file",
      ...(onOpen && { role: "button", tabindex: "0" }),
    },
    isImage && a.image
      ? h("div", { class: "agent-card-thumb" }, h("img", { src: imageSrc(a.image), alt: "" }))
      : null,
    isImage && !a.image ? h("span", { class: "agent-card-gone" }, icon("image")) : null,
    save || remove || download
      ? h("div", { class: "agent-card-actions" }, download, save, remove)
      : null,
    preview ? h("div", { class: "agent-card-preview" }, preview) : null,
    glyph ? h("div", { class: "agent-card-glyph" }, icon(glyph)) : null,
    h(
      "div",
      { class: "agent-card-foot" },
      a.pasted ? null : h("div", { class: "agent-card-name" }, shortName),
      h(
        "div",
        { class: "agent-card-row" },
        h("span", { class: "agent-card-badge" }, badgeOf(a)),
        meta ? h("span", { class: "agent-card-meta" }, meta) : null,
      ),
    ),
  );
  if (onOpen) openOnKey(card, onOpen);
  setTooltip(
    card,
    a.pasted
      ? `Pasted text${lines ? ` · ${lines} lines` : ""}`
      : isImage && !a.image
        ? `${a.name} (images aren't kept with saved chats)`
        : a.name,
  );
  return card;
}

/** A card that opens on a click, or on Enter / Space when it has the focus. */
function openOnKey(card: HTMLElement, onOpen: () => void): void {
  card.addEventListener("click", onOpen);
  card.addEventListener("keydown", (e) => {
    // Enter on its own buttons (Remove, Download…) is theirs: this used to cancel their click
    // and open the viewer instead.
    if (e.target !== card) return;
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      onOpen();
    }
  });
}

/** What the viewer shows for an attachment (null: nothing to show, e.g. an image not kept). */
export function viewerItem(a: CardData & { text?: string }): ViewerItem | null {
  if (a.kind === "mention") return null;
  if (a.kind === "image")
    return a.image
      ? {
          kind: "image",
          image: a.image,
          caption: a.page ? a.page.note || a.page.label : a.name,
          name: a.name,
        }
      : null;
  const text = a.text ?? a.preview;
  if (!text) return null;
  const lines = a.lines ?? 0;
  return {
    kind: "text",
    text,
    caption: a.pasted ? "Pasted text" : a.name,
    name: a.pasted ? "pasted.txt" : a.name,
    ...(lines && { detail: `${lines} line${lines === 1 ? "" : "s"}` }),
  };
}

/** Cards for `list`, each opening the viewer on its own item and paging through the others. */
export function openableCards(
  list: readonly (CardData & { text?: string })[],
  onRemove?: (index: number) => void,
  open: (items: ViewerItem[], index: number) => void = openViewer,
  onSave?: (index: number) => void,
  onDownload?: (index: number) => void,
): HTMLElement[] {
  const items = list.map(viewerItem);
  const shown = items.filter((x): x is ViewerItem => x !== null);
  return list.map((a, i) => {
    const item = items[i];
    const at = item ? shown.indexOf(item) : -1;
    const card = attachmentCard(
      a,
      onRemove ? () => onRemove(i) : undefined,
      at >= 0
        ? () => {
            const first = a.first;
            if (!first) return open(shown, at);
            void first().then(
              (took) => took || open(shown, at),
              () => open(shown, at),
            );
          }
        : a.run,
      onSave ? () => onSave(i) : undefined,
      onDownload ? () => onDownload(i) : undefined,
    );
    // In a chat's log the viewer pages on to the chat's other pictures (D579).
    return item ? viewerSource(card, [item]) : card;
  });
}
