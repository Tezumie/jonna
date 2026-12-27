// Extra buttons in the title bar, left of the layout toggles (D585): a feature puts one here
// while it has something to offer (a new chat's effect toggle), and takes it away after.
// Each runs a command, as every button does.
import { signal } from "../core/reactive/index";
import type { IconName } from "../ui/Icon";

export interface TitlebarAction {
  id: string;
  icon: IconName;
  /** The tooltip and the accessible name. */
  label: string;
  command: string;
  /** The command opens a menu: it gets `x` / `y`, the button's bottom left. */
  menu?: boolean;
  /** Shown as switched on. */
  on: boolean;
}

export const titlebarActions = signal<readonly TitlebarAction[]>([]);

/** Puts `action` in the title bar (replacing its earlier self), or takes `id` away with null. */
export function setTitlebarAction(id: string, action: TitlebarAction | null): void {
  const rest = titlebarActions.peek().filter((a) => a.id !== id);
  titlebarActions.value = action ? [...rest, action] : rest;
}
