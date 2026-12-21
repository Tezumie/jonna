// Ctrl+F in a view that has a search field of its own (Customize, the guide, Settings, the
// keyboard shortcuts, Extensions…) puts the cursor in that field (D499), as it opens Find in an
// editor. Used by the key's fallback (browserDefaults.ts: nothing else took the key) and by
// `workbench.focusViewSearch`.

/** Where a view ends: looking further up would find another view's field. */
const VIEW_EDGE = ".dock-body, .view, .dock-floating-frame";

const visible = (el: HTMLElement) => el.getClientRects().length > 0 && !el.closest("[inert]");

function searchField(root: Element): HTMLInputElement | null {
  for (const input of root.querySelectorAll<HTMLInputElement>('input[type="search"]'))
    if (!input.disabled && visible(input)) return input;
  return null;
}

/**
 * Focuses the search field of the view `from` is in and selects its text. False when the view
 * has none (or `from` is in no view): the key then does nothing, as before.
 */
export function focusViewSearch(from: Element | null): boolean {
  for (let el = from; el && el !== el.ownerDocument.body; el = el.parentElement) {
    const field = searchField(el);
    if (field) {
      field.focus();
      field.select();
      return true;
    }
    if (el.matches(VIEW_EDGE)) return false;
  }
  return false;
}
