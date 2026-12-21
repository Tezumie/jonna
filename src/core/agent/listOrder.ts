// The order of a list the user arranges by dragging (D513: the Chats list's chats and
// folders), and the arithmetic of the drag itself: where the dragged block would land and how
// far each other block moves to make room. DOM-free.

/**
 * `items` (already in their usual order) arranged by `order`: what `order` names comes in its
 * order, and what it doesn't know (new since the user arranged the list) stays first.
 */
export function manualOrder<T>(
  items: readonly T[],
  key: (item: T) => string,
  order: readonly string[],
): T[] {
  if (!order.length) return [...items];
  const place = new Map(order.map((k, i) => [k, i] as const));
  const placed: T[] = [];
  const fresh: T[] = [];
  for (const item of items) (place.has(key(item)) ? placed : fresh).push(item);
  placed.sort((a, b) => (place.get(key(a)) ?? 0) - (place.get(key(b)) ?? 0));
  return [...fresh, ...placed];
}

/** `list` with the item at `from` moved to `to`. */
export function moved<T>(list: readonly T[], from: number, to: number): T[] {
  const out = [...list];
  const [item] = out.splice(from, 1);
  if (item === undefined) return out;
  out.splice(to, 0, item);
  return out;
}

/** Each block's top, from its extent (its top to the next block's top; the last one's height). */
function tops(extents: readonly number[]): number[] {
  const out: number[] = [];
  let at = 0;
  for (const e of extents) {
    out.push(at);
    at += e;
  }
  return out;
}

/**
 * Where the block at `from`, dragged `dy` from its place, would be dropped: past a neighbour
 * once its leading edge is past that neighbour's middle. (By its own middle, a block held
 * against the list's end would never pass the last one.)
 */
export function dropIndex(extents: readonly number[], from: number, dy: number): number {
  const top = tops(extents);
  const head = (top[from] ?? 0) + dy;
  const foot = head + (extents[from] ?? 0);
  const middle = (i: number) => (top[i] ?? 0) + (extents[i] ?? 0) / 2;
  let to = from;
  while (to < extents.length - 1 && foot > middle(to + 1)) to++;
  while (to > 0 && head < middle(to - 1)) to--;
  return to;
}

/** How far each block moves when the one at `from` is dropped at `to` (its own move included). */
export function movedOffsets(extents: readonly number[], from: number, to: number): number[] {
  const before = tops(extents);
  const order = moved(
    extents.map((_, i) => i),
    from,
    to,
  );
  const out = extents.map(() => 0);
  let at = 0;
  for (const i of order) {
    out[i] = at - (before[i] ?? 0);
    at += extents[i] ?? 0;
  }
  return out;
}
