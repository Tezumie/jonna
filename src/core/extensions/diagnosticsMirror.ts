// Everyone else's problems for an extension (VS Code's `languages.getDiagnostics()` and
// `onDidChangeDiagnostics`, which give every problem in the window: the TypeScript service's, a
// language server's, another extension's, a task's): what Error Lens draws beside a line. The
// IDE's side keeps what it last sent per file and sends only the files that changed; the
// extension's side keeps the mirror. An extension's own problems are left out: it has them, in
// its own collections. DOM-free and unit-tested.

/** A problem as the IDE keeps it (the editor's Diagnostic, a task's or an extension's). */
export interface MirroredProblem {
  path: string;
  severity: "error" | "warning" | "info" | "hint";
  message: string;
  source?: string | undefined;
  code?: string | undefined;
  line: number;
  column: number;
  endLine: number;
  endColumn: number;
  tags?: readonly ("unnecessary" | "deprecated")[];
  codeTarget?: string;
  /** A notebook cell's (its lines are the cell's): not a file's problem, left out. */
  cell?: unknown;
}

/** A problem as it crosses to the extension (`ide.languages`' Diagnostic). */
export interface SentDiagnostic {
  line: number;
  column: number;
  endLine: number;
  endColumn: number;
  message: string;
  severity: "error" | "warning" | "info" | "hint";
  source?: string;
  code?: string;
  codeTarget?: string;
  tags?: ("unnecessary" | "deprecated")[];
}

/** One file's problems now (none: it has no more). */
export interface DiagnosticsChange {
  path: string;
  items: SentDiagnostic[];
}

/** At most this many files and problems per file are mirrored (a runaway checker's bound). */
export const MAX_MIRRORED_FILES = 2000;
export const MAX_MIRRORED_PER_FILE = 500;

/** One key per file: Windows paths whatever their slashes and case. */
const keyOf = (path: string) =>
  /^[a-zA-Z]:|\\/.test(path) ? path.replace(/\\/g, "/").toLowerCase() : path;

/**
 * The problems an extension doesn't own, by file: the editor's language services' and every
 * owner's in `owners` (tasks, other extensions) except `own`.
 */
export function othersProblems(
  editors: readonly MirroredProblem[],
  owners: ReadonlyMap<string, readonly MirroredProblem[]>,
  own: string,
): Map<string, DiagnosticsChange> {
  const files = new Map<string, DiagnosticsChange>();
  const add = (p: MirroredProblem) => {
    if (p.cell !== undefined || !p.path) return;
    const key = keyOf(p.path);
    let file = files.get(key);
    if (!file) {
      if (files.size >= MAX_MIRRORED_FILES) return;
      file = { path: p.path, items: [] };
      files.set(key, file);
    }
    if (file.items.length >= MAX_MIRRORED_PER_FILE) return;
    file.items.push({
      line: p.line,
      column: p.column,
      endLine: p.endLine,
      endColumn: p.endColumn,
      message: p.message,
      severity: p.severity,
      ...(p.source && { source: p.source }),
      ...(p.code && { code: p.code }),
      ...(p.codeTarget && { codeTarget: p.codeTarget }),
      ...(p.tags?.length && { tags: [...p.tags] }),
    });
  };
  for (const p of editors) add(p);
  for (const [owner, list] of owners) if (owner !== own) for (const p of list) add(p);
  return files;
}

/** What was last sent, so only the files that changed are sent again. */
export class DiagnosticsSender {
  private sent = new Map<string, { path: string; signature: string }>();

  /** Forgets what was sent: the next `changes` sends everything (the extension restarted). */
  reset(): void {
    this.sent.clear();
  }

  /** The files whose problems differ from what was last sent (gone ones with no items). */
  changes(now: ReadonlyMap<string, DiagnosticsChange>): DiagnosticsChange[] {
    const out: DiagnosticsChange[] = [];
    const next = new Map<string, { path: string; signature: string }>();
    for (const [key, file] of now) {
      const signature = JSON.stringify(file.items);
      next.set(key, { path: file.path, signature });
      if (this.sent.get(key)?.signature !== signature) out.push(file);
    }
    for (const [key, file] of this.sent)
      if (!next.has(key)) out.push({ path: file.path, items: [] });
    this.sent = next;
    return out;
  }
}

/** The extension's copy: each file's problems as last sent. */
export class DiagnosticsMirror<T> {
  private readonly files = new Map<string, { path: string; items: T[] }>();

  /** `convert` makes the extension's own kind of diagnostic of each sent one. */
  constructor(private readonly convert: (d: SentDiagnostic) => T) {}

  /** Applies `changes`; the paths that changed. */
  apply(changes: unknown): string[] {
    const paths: string[] = [];
    for (const raw of Array.isArray(changes) ? changes : []) {
      const change = raw as Partial<DiagnosticsChange> | null;
      if (!change || typeof change.path !== "string") continue;
      const items = Array.isArray(change.items) ? change.items : [];
      const key = keyOf(change.path);
      if (items.length)
        this.files.set(key, { path: change.path, items: items.map((d) => this.convert(d)) });
      else this.files.delete(key);
      paths.push(change.path);
    }
    return paths;
  }

  get(path: string): readonly T[] {
    return this.files.get(keyOf(path))?.items ?? [];
  }

  all(): { path: string; items: readonly T[] }[] {
    return [...this.files.values()];
  }

  clear(): void {
    this.files.clear();
  }
}
