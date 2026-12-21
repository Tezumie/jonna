// Dragging a row of the Chats list to another place (D513): the row follows the pointer and
// the others glide out of its way; dropped, the list takes that order. The arithmetic is
// core/agent/listOrder.ts; this is the pointer and the elements.

import { dropIndex, moved, movedOffsets } from "../../core/agent/listOrder";
import { on } from "../../core/dom/index";
import { type Disposable, DisposableStore } from "../../core/lifecycle/index";

/** What moves as one: a chat with its forks under it, or a folder's whole section. */
export interface ReorderBlock {
  key: string;
  els: HTMLElement[];
}

export interface ReorderDrag {
  blocks: ReorderBlock[];
  /** The block the pointer went down on. */
  from: number;
  /** The list's scrolling element. */
  scroller: HTMLElement;
  /** Dropped somewhere else: the keys in their new order. */
  onDrop(order: string[]): void;
  /** The pointer left the list while dragging (onto the dock): the reorder is over. */
  onLeave?(e: PointerEvent): void;
  /** Always, last; `dragged` when the pointer moved far enough to count as a drag. */
  onEnd(dragged: boolean): void;
}

const THRESHOLD = 4;
/** How near the list's edge the pointer scrolls it, and how fast (px a frame). */
const EDGE = 28;
const SCROLL_STEP = 8;
/** How far outside the list still counts as in it. */
const OUTSIDE = 24;
/** The glide into place before the list is drawn in its new order (ms; --motion-base). */
const SETTLE_MS = 150;

export function startReorder(down: PointerEvent, drag: ReorderDrag): Disposable {
  const store = new DisposableStore();
  const { blocks, from, scroller } = drag;
  const dragged = blocks[from];
  const startY = down.clientY;
  const startX = down.clientX;
  const startScroll = scroller.scrollTop;
  let started = false;
  let done = false;
  let extents: number[] = [];
  let top = 0;
  let to = from;
  let last = { x: startX, y: startY };
  let frame = 0;
  let settle: ReturnType<typeof setTimeout> | undefined;

  const all = () => blocks.flatMap((b) => b.els);
  const clear = () => {
    for (const el of all()) {
      el.style.transform = "";
      el.classList.remove("ch-shift", "is-lifted");
    }
    scroller.classList.remove("is-reordering");
  };
  const end = (wasDrag: boolean) => {
    if (done) return;
    done = true;
    cancelAnimationFrame(frame);
    clearTimeout(settle);
    store.dispose();
    drag.onEnd(wasDrag);
  };
  store.add({
    dispose: () => {
      if (done) return;
      done = true;
      cancelAnimationFrame(frame);
      clearTimeout(settle);
      clear();
    },
  });

  const begin = () => {
    started = true;
    const at = scroller.scrollTop;
    const tops = blocks.map((b) => (b.els[0]?.getBoundingClientRect().top ?? 0) + at);
    const lastBlock = blocks[blocks.length - 1];
    const bottom =
      (lastBlock?.els[lastBlock.els.length - 1]?.getBoundingClientRect().bottom ?? 0) + at;
    extents = tops.map((t, i) => (tops[i + 1] ?? bottom) - t);
    top = tops[from] ?? 0;
    scroller.classList.add("is-reordering");
    for (const [i, b] of blocks.entries())
      for (const el of b.els) el.classList.add(i === from ? "is-lifted" : "ch-shift");
    // A drag ends in a click on the row under the pointer: that one doesn't open anything.
    store.add(
      on(
        window,
        "click",
        (e) => {
          e.stopPropagation();
          e.preventDefault();
        },
        { capture: true },
      ),
    );
  };

  const place = () => {
    const total = extents.reduce((a, b) => a + b, 0);
    const first = (top - extents.slice(0, from).reduce((a, b) => a + b, 0)) | 0;
    const raw = last.y - startY + scroller.scrollTop - startScroll;
    // The dragged block stays within the blocks' own stretch of the list.
    const dy = Math.max(first - top, Math.min(first + total - (extents[from] ?? 0) - top, raw));
    to = dropIndex(extents, from, dy);
    const offsets = movedOffsets(extents, from, to);
    for (const [i, b] of blocks.entries()) {
      const y = i === from ? dy : (offsets[i] ?? 0);
      for (const el of b.els) el.style.transform = y ? `translateY(${Math.round(y)}px)` : "";
    }
  };

  const scroll = () => {
    frame = requestAnimationFrame(scroll);
    const box = scroller.getBoundingClientRect();
    const before = scroller.scrollTop;
    if (last.y < box.top + EDGE) scroller.scrollTop = before - SCROLL_STEP;
    else if (last.y > box.bottom - EDGE) scroller.scrollTop = before + SCROLL_STEP;
    if (scroller.scrollTop !== before) place();
  };

  store.add(
    on(window, "pointermove", (e) => {
      if (done || !dragged) return;
      last = { x: e.clientX, y: e.clientY };
      if (!started) {
        if (Math.hypot(e.clientX - startX, e.clientY - startY) < THRESHOLD) return;
        begin();
        frame = requestAnimationFrame(scroll);
      }
      const box = scroller.getBoundingClientRect();
      if (e.clientX < box.left - OUTSIDE || e.clientX > box.right + OUTSIDE) {
        clear();
        // The click that ends the drag elsewhere isn't this list's to swallow.
        end(true);
        drag.onLeave?.(e);
        return;
      }
      place();
    }),
  );
  store.add(
    on(window, "pointerup", () => {
      if (done) return;
      if (!started || !dragged) return end(false);
      cancelAnimationFrame(frame);
      const changed = to !== from;
      // It glides into its place, then the list is drawn in the new order.
      const rest = movedOffsets(extents, from, to)[from] ?? 0;
      for (const el of dragged.els) {
        el.classList.add("ch-shift");
        el.style.transform = rest ? `translateY(${Math.round(rest)}px)` : "";
      }
      settle = setTimeout(() => {
        if (changed)
          drag.onDrop(
            moved(
              blocks.map((b) => b.key),
              from,
              to,
            ),
          );
        clear();
        end(true);
      }, SETTLE_MS);
    }),
  );
  const cancel = () => {
    if (done) return;
    clear();
    end(started);
  };
  store.add(on(window, "pointercancel", cancel));
  // The window lost the pointer (another app came to the front): no release will arrive.
  store.add(on(window, "blur", cancel));
  store.add(
    on(
      window,
      "keydown",
      (e) => {
        if (e.key !== "Escape" || !started) return;
        e.preventDefault();
        e.stopPropagation();
        cancel();
      },
      { capture: true },
    ),
  );
  return store;
}
