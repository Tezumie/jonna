// What a copy button shows once it has copied (D523): its icon turns into a check for a
// moment, then back. It replaces a "Copied." notification wherever the button has an icon to
// swap; a menu item or a button with only a label still notifies.
import { icon } from "./Icon";

/** How long the check stays. */
const SHOWN_MS = 1200;

/** The buttons showing a check now, each with what puts its icon back. */
const showing = new WeakMap<Element, { timer: number; restore: () => void }>();

/**
 * Shows the check on `button` (an element whose first `.icon` is its glyph). Pressed again
 * while it shows, the check stays its full time again. A button redrawn or removed meanwhile
 * is left as it is. False when there is no icon to swap (the caller notifies instead).
 */
export function showCopied(button: Element): boolean {
  const again = showing.get(button);
  if (again) {
    clearTimeout(again.timer);
    again.restore();
  }
  const glyph = button.querySelector(":scope > .icon, :scope > * > .icon");
  if (!glyph) return false;
  const check = icon("check");
  check.classList.add("copied-check");
  glyph.replaceWith(check);
  button.classList.add("is-copied");
  const restore = () => {
    showing.delete(button);
    button.classList.remove("is-copied");
    if (check.isConnected) check.replaceWith(glyph);
  };
  // Ends by itself after a moment; nothing to dispose with the button's owner.
  const timer = window.setTimeout(restore, SHOWN_MS);
  showing.set(button, { timer, restore });
  return true;
}
