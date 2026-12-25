// Putting an element somewhere else in the page takes it out of the document for a moment, and
// that ends what runs in it: an iframe loads its address again (a browser tab's page blinked
// white and started over whenever the dock's tree was rebuilt), the focused field loses the
// keyboard, a running transition stops. Where the engine can move an element in one step
// (`moveBefore`: Chromium 133 on, and so WebView2), it is moved that way and all of that carries
// on; elsewhere, and for an element that isn't in the page yet, it is appended as before.
// DOM-free in its types, so the choice is unit-tested.

/** What `moveInto` reads of an element. */
export interface Movable {
  readonly isConnected: boolean;
  readonly ownerDocument: unknown;
}

/** What `moveInto` needs of the element it moves into. */
export interface MoveTarget<N> extends Movable {
  appendChild(node: N): unknown;
  moveBefore?: (node: N, before: null) => void;
}

/**
 * Makes `node` the last child of `parent`, keeping what runs in it where that is possible: both
 * in the same page already and the engine has the one-step move. True when it was moved that way.
 */
export function moveInto<N extends Movable>(parent: MoveTarget<N>, node: N): boolean {
  if (
    typeof parent.moveBefore === "function" &&
    parent.isConnected &&
    node.isConnected &&
    parent.ownerDocument === node.ownerDocument
  ) {
    try {
      parent.moveBefore(node, null);
      return true;
    } catch {
      // Refused (a case the engine doesn't move in one step): the ordinary way below.
    }
  }
  parent.appendChild(node);
  return false;
}
