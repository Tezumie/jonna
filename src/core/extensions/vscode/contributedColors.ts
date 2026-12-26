// An extension's own colors (VS Code's `contributes.colors`): an id (`errorLens.errorForeground`)
// with a default per kind of theme, which the extension then uses as `new ThemeColor(id)` in its
// decorations. The IDE's themes don't know such an id, so it is answered here, from the
// extension's manifest: the default for the theme's kind, a hex color or another color's id
// (followed while it is one of the extension's own; VS Code's own ids go on to the IDE, which
// knows the common ones). The hex values are the extension's data. DOM-free and unit-tested.

/** A contributed color's defaults by theme kind: a hex color, another color's id, or none. */
export interface ContributedColor {
  dark?: string;
  light?: string;
}

export type ContributedColors = ReadonlyMap<string, ContributedColor>;

const HEX = /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const COLOR_ID = /^[A-Za-z][\w.-]{0,120}$/;
const MAX_COLORS = 500;

const text = (v: unknown): string | undefined => {
  const s = typeof v === "string" ? v.trim() : "";
  return HEX.test(s) || COLOR_ID.test(s) ? s : undefined;
};

/** `contributes.colors` of a package.json: `[{ id, defaults: { dark, light, highContrast } }]`. */
export function parseContributedColors(packageJSON: unknown): ContributedColors {
  const colors = new Map<string, ContributedColor>();
  const contributes = (packageJSON as { contributes?: { colors?: unknown } } | null)?.contributes;
  const list = Array.isArray(contributes?.colors) ? contributes.colors : [];
  for (const raw of list.slice(0, MAX_COLORS)) {
    const c = raw as { id?: unknown; defaults?: unknown } | null;
    if (!c || typeof c.id !== "string" || !COLOR_ID.test(c.id)) continue;
    const d = (c.defaults && typeof c.defaults === "object" ? c.defaults : {}) as Record<
      string,
      unknown
    >;
    // The IDE's themes are light or dark: a high-contrast default only stands in for a missing one.
    const dark = text(d.dark) ?? text(d.highContrast);
    const light = text(d.light) ?? text(d.highContrastLight);
    colors.set(c.id, { ...(dark && { dark }), ...(light && { light }) });
  }
  return colors;
}

/**
 * What a color id is in a `kind` of theme: a hex color (one of the extension's own, resolved),
 * `{ id }` (not the extension's: the IDE's to answer), or undefined (the extension's own, with no
 * default for this kind: VS Code draws nothing then).
 */
export function resolveContributedColor(
  colors: ContributedColors,
  id: string,
  kind: "light" | "dark",
): string | { id: string } | undefined {
  let current = id;
  // A default may name another color; a loop of those ends here.
  for (let hops = 0; hops < 8; hops++) {
    const own = colors.get(current);
    if (!own) return { id: current };
    const value = own[kind];
    if (!value) return undefined;
    if (HEX.test(value)) return value;
    current = value;
  }
  return undefined;
}
