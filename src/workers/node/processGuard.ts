// The Node extension host is one process for every VS Code package (D295): an extension that
// calls `process.exit()` (a CLI's habit, copied into an extension's error path), `process.abort()`
// or `process.kill(process.pid)` would end all of them. As VS Code's host does, those calls are
// turned away and reported; the host itself ends through the function `guardProcess` returns.
// Signals to other processes (a language server the extension started) go through unchanged.

/** The parts of Node's `process` the guard replaces. */
export interface GuardableProcess {
  pid?: number;
  exit: (code?: number) => never;
  abort?: () => never;
  kill?: (pid: number, signal?: string | number) => boolean;
  reallyExit?: (code?: number) => never;
}

/**
 * Replaces `proc`'s ways of ending this process with ones that call `prevented` (what was
 * called, and the stack it was called from, which says whose code it was) and return. Returns
 * the real `exit`, for the host's own end.
 */
export function guardProcess(
  proc: GuardableProcess,
  prevented: (what: string, stack: string | undefined) => void,
): (code?: number) => never {
  const exit = proc.exit.bind(proc);
  const report = (what: string) => {
    try {
      prevented(what, new Error().stack);
    } catch {
      // Reporting must not become the extension's error.
    }
  };
  proc.exit = ((code?: number) => {
    report(`process.exit(${code ?? ""})`);
  }) as GuardableProcess["exit"];
  if (typeof proc.reallyExit === "function")
    proc.reallyExit = ((code?: number) => {
      report(`process.reallyExit(${code ?? ""})`);
    }) as GuardableProcess["reallyExit"];
  if (typeof proc.abort === "function")
    proc.abort = (() => {
      report("process.abort()");
    }) as GuardableProcess["abort"];
  const kill = proc.kill;
  if (typeof kill === "function")
    proc.kill = function (this: unknown, pid: number, signal?: string | number): boolean {
      // Itself, or its whole process group (0, or the group's negative id). Signal 0 only asks
      // whether the process exists.
      const self = pid === proc.pid || pid === 0 || (proc.pid !== undefined && pid === -proc.pid);
      if (self && signal !== 0) {
        report(`process.kill(${pid}${signal === undefined ? "" : `, ${JSON.stringify(signal)}`})`);
        return true;
      }
      return kill.call(proc, pid, signal);
    };
  return exit;
}
