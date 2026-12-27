// The docs of the open workspace: one signal the views and commands share. A change names who
// made it (`origin`), so the view that typed it doesn't redraw under its own caret.
import type { Doc } from "../../core/docs/model";
import { restoreDocs } from "../../core/docs/model";
import { type Signal, signal } from "../../core/reactive/index";

export class DocsStore {
  readonly docs: Signal<readonly Doc[]> = signal([]);
  /** Who made the last change (a view, for its own typing), or null. */
  origin: unknown = null;

  get(id: string): Doc | undefined {
    return this.docs.peek().find((d) => d.id === id);
  }

  /** The doc with this id, or the one whose title this is. */
  find(idOrTitle: string): Doc {
    const all = this.docs.peek();
    const doc = all.find((d) => d.id === idOrTitle) ?? all.find((d) => d.title === idOrTitle);
    if (!doc) throw new Error(`No doc "${idOrTitle}" (docs.list shows the docs here).`);
    return doc;
  }

  add(doc: Doc): void {
    this.origin = null;
    this.docs.value = [...this.docs.peek(), doc];
  }

  update(id: string, change: (doc: Doc) => Doc, origin: unknown = null): Doc {
    const current = this.find(id);
    const next = change(current);
    if (next === current) return current;
    this.origin = origin;
    this.docs.value = this.docs.peek().map((d) => (d.id === current.id ? next : d));
    return next;
  }

  remove(id: string): void {
    this.origin = null;
    this.docs.value = this.docs.peek().filter((d) => d.id !== id);
  }

  /** Who is writing is of the moment: it is not saved. */
  save(): unknown {
    return this.docs.peek().map(({ writing: _writing, ...doc }) => doc);
  }

  restore(data: unknown): void {
    this.origin = null;
    this.docs.value = restoreDocs(data);
  }
}
