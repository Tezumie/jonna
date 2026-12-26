// Context keys: named facts about the IDE's current state ("editorFocus", "workspaceOpen",
// "activeEditorDirty", …) that `when` clauses on commands and keybindings test.
import { Emitter } from "../events/index";
import type { Disposable } from "../lifecycle/index";
import { type ContextLookup, matchesWhen, WhenParseError } from "./when";

export { evaluateWhen, matchesWhen, parseWhen, type WhenExpr, WhenParseError } from "./when";

/**
 * A list or an object is what `key in listKey` tests (VS Code's: an extension sets
 * "ext.supportedFiles" to a list of names, or to an object whose keys are the names).
 */
export type ContextValue =
  | string
  | number
  | boolean
  | null
  | undefined
  | readonly unknown[]
  | Readonly<Record<string, unknown>>;

/**
 * VS Code's context keys that are one of the IDE's under another name (`ContextKeyService.alias`).
 * The rest of VS Code's are set under their own names where they're known (the editor's, the
 * debugger's, a file's in its menus).
 */
export const VSCODE_CONTEXT_ALIASES: Readonly<Record<string, string>> = {
  isWorkspaceTrusted: "workspaceTrusted",
  textInputFocus: "inputFocus",
  sideBarVisible: "sidebarVisible",
  inQuickOpen: "quickInputVisible",
  inQuickInput: "quickInputVisible",
  filesExplorerFocus: "explorerFocus",
  explorerViewletFocus: "explorerFocus",
  inZenMode: "zenMode",
  activeEditorIsDirty: "activeEditorDirty",
};

export class ContextKeyService implements Disposable {
  private readonly values = new Map<string, ContextValue>();
  private readonly changed = new Emitter<readonly string[]>();
  /** Fires with the keys whose value changed. */
  readonly onDidChange = this.changed.event;
  readonly lookup: ContextLookup = (key) => this.get(key);
  /** VS Code's name for one of the IDE's keys → that key (`alias`). */
  private readonly aliases = new Map<string, string>();
  private readonly aliasesOf = new Map<string, string[]>();

  /**
   * `fallback` answers keys nothing set: VS Code's `config.<setting>` reads the setting (D262:
   * an extension's menu items can test its settings that way).
   */
  constructor(private readonly fallback: (key: string) => ContextValue = () => undefined) {}

  get(key: string): ContextValue {
    if (this.values.has(key)) return this.values.get(key);
    const target = this.aliases.get(key);
    if (target !== undefined && this.values.has(target)) return this.values.get(target);
    return this.fallback(key);
  }

  /**
   * `name` reads as `key` does while nothing set `name` itself, and changes with it: the names
   * VS Code's extensions test in their `when` clauses ("isWorkspaceTrusted", "textInputFocus")
   * for keys the IDE calls something else.
   */
  alias(name: string, key: string): void {
    if (name === key || this.aliases.has(name)) return;
    this.aliases.set(name, key);
    this.aliasesOf.set(key, [...(this.aliasesOf.get(key) ?? []), name]);
  }

  /** `keys` and the aliases that changed with them. */
  private withAliases(keys: readonly string[]): readonly string[] {
    if (!this.aliasesOf.size) return keys;
    return keys.flatMap((k) => [
      k,
      ...(this.aliasesOf.get(k) ?? []).filter((a) => !this.values.has(a)),
    ]);
  }

  /** Tells listeners that keys answered by the fallback changed (a setting did). */
  changedOutside(keys: readonly string[]): void {
    if (keys.length) this.changed.fire(keys);
  }

  set(key: string, value: ContextValue): void {
    if (Object.is(this.values.get(key), value)) return;
    if (value === undefined) this.values.delete(key);
    else this.values.set(key, value);
    this.changed.fire(this.withAliases([key]));
  }

  /** Sets several keys and fires once. */
  setMany(entries: Record<string, ContextValue>): void {
    const changedKeys: string[] = [];
    for (const [key, value] of Object.entries(entries)) {
      if (Object.is(this.values.get(key), value)) continue;
      if (value === undefined) this.values.delete(key);
      else this.values.set(key, value);
      changedKeys.push(key);
    }
    if (changedKeys.length > 0) this.changed.fire(this.withAliases(changedKeys));
  }

  /**
   * Whether `when` holds. A clause that can't be read (a typo in keybindings.json, an
   * extension's) never holds: throwing would break every key press, menu and command list that
   * meets it.
   */
  matches(when: string | undefined): boolean {
    try {
      return matchesWhen(when, this.lookup);
    } catch (err) {
      if (err instanceof WhenParseError) return false;
      throw err;
    }
  }

  snapshot(): Record<string, ContextValue> {
    return Object.fromEntries(this.values);
  }

  dispose(): void {
    this.changed.dispose();
  }
}
