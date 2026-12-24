// Views added to "Open in the floating window" after a user saved their own list (D557). The
// setting is a whole list, so a saved one never gets what later versions add: Storage, then
// the Memory and Instructions pages, opened as plain tabs for anyone who had ever edited it.
// DOM-free.

/** The default list when the first saved lists were written: nothing in it counts as new. */
export const FLOATING_DEFAULTS_AT_FIRST: readonly string[] = [
  "settings",
  "keybindings",
  "keybindingsReference",
  "docs",
  "releaseNotes",
  "agent.customize",
  "agent.usage",
  "sync",
];

/**
 * What to add to the user's saved list: the defaults this installation has not seen before
 * (`seen`: the defaults it last ran with) that the list lacks. Empty without a saved list
 * (the default applies) and for defaults seen before (the user took those out themselves).
 */
export function newFloatingDefaults(
  defaults: readonly string[],
  seen: readonly string[],
  saved: unknown,
): string[] {
  if (!Array.isArray(saved)) return [];
  return defaults.filter((d) => !seen.includes(d) && !saved.includes(d));
}
