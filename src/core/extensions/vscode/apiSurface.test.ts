// The shim against VS Code's stable API by name (apiSurface.fixture.ts): every namespace member,
// class and enum member is there, events give a Disposable, and what VS Code doesn't have (a
// newer release's, a proposed API's) reads as something an extension can use without an error.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createWorkerApi, type ToWorker } from "../rpc";
import { CLASSES, ENUMS, NAMESPACES } from "./apiSurface.fixture";
import { createVscodeShim, type ShimFileSystem } from "./index";

/** A shim over a host that answers every request (`answer`, else null); `failed` rejects one. */
export function compatHarness(
  options: {
    answer?: (method: string, params: Record<string, unknown>) => unknown;
    fail?: (method: string, params: Record<string, unknown>) => string | undefined;
    folders?: { path: string; name: string; index: number }[];
  } = {},
) {
  let deliver: (m: ToWorker) => void = () => {};
  const requests: { method: string; params: Record<string, unknown> }[] = [];
  const { api } = createWorkerApi(
    {
      post: (m) => {
        if (m.t !== "req") return;
        const params = (m.params ?? {}) as Record<string, unknown>;
        requests.push({ method: m.method, params });
        const error = options.fail?.(m.method, params);
        queueMicrotask(() =>
          deliver(
            error
              ? { t: "res", id: m.id, ok: false, error }
              : { t: "res", id: m.id, ok: true, value: options.answer?.(m.method, params) ?? null },
          ),
        );
      },
      onMessage: (h) => (deliver = h),
    },
    {
      id: "acme.tools",
      version: "1.0.0",
      path: "/ext",
      appName: "Studio",
      workspace: {
        folders: options.folders ?? [{ path: "/ws", name: "ws", index: 0 }],
        name: "ws",
        file: null,
      },
    },
  );
  const fs: ShimFileSystem = {
    readFile: async () => new TextEncoder().encode("from disk"),
    writeFile: async () => {},
    stat: async () => ({ type: 1, ctime: 0, mtime: 0, size: 0 }),
    readDirectory: async () => [],
    createDirectory: async () => {},
    delete: async () => {},
    rename: async () => {},
    copy: async () => {},
  };
  const logs: string[] = [];
  const shim = createVscodeShim({
    ide: api,
    init: { commands: [], shimCommand: "tools.runVscodeCommand", settings: [] },
    packageJSON: { publisher: "Acme", name: "tools" },
    extensionPath: "/ext",
    globalStoragePath: "/data/global",
    logPath: "/data/logs",
    fs,
    shell: "/bin/sh",
    log: (_level, text) => logs.push(text),
  });
  return {
    shim,
    vscode: shim.vscode as unknown as Record<string, Record<string, unknown>>,
    requests,
    logs,
    /** Calls the worker as the host would (a command the extension registered). */
    call: (target: string, args: unknown) =>
      deliver({ t: "call", id: 9000, kind: "command", target, args }),
  };
}

const hasDispose = (v: unknown): v is { dispose(): void } =>
  !!v && typeof v === "object" && typeof (v as { dispose?: unknown }).dispose === "function";

test("every stable namespace member of VS Code is in the shim", () => {
  const { vscode } = compatHarness();
  const problems: string[] = [];
  for (const [namespace, members] of Object.entries(NAMESPACES)) {
    const target = vscode[namespace];
    assert.ok(target, `vscode.${namespace}`);
    for (const entry of members.split(" ")) {
      const name = entry.replace(/[()!]+$/, "");
      if (!(name in target)) {
        problems.push(`${namespace}.${name} is missing`);
        continue;
      }
      const value = target[name];
      if (entry.endsWith("()") && typeof value !== "function")
        problems.push(`${namespace}.${name} isn't a function`);
      if (entry.endsWith("!")) {
        const listening =
          typeof value === "function" ? (value as (l: () => void) => unknown)(() => {}) : undefined;
        if (hasDispose(listening)) listening.dispose();
        else problems.push(`${namespace}.${name} isn't an event`);
      }
    }
  }
  assert.deepEqual(problems, []);
});

test("every stable class and enum member of VS Code is in the shim", () => {
  const vscode = compatHarness().vscode as unknown as Record<string, unknown>;
  const problems: string[] = [];
  for (const name of CLASSES.split(" "))
    if (typeof vscode[name] !== "function") problems.push(`class ${name}`);
  for (const [name, members] of Object.entries(ENUMS)) {
    const actual = vscode[name] as Record<string, unknown> | undefined;
    if (!actual) {
      problems.push(`enum ${name}`);
      continue;
    }
    for (const member of members.split(" ")) {
      const [key = "", value = ""] = member.split("=");
      if (String(actual[key]) !== value)
        problems.push(`${name}.${key} is ${String(actual[key])}, not ${value}`);
    }
  }
  assert.deepEqual(problems, []);
});

test("what VS Code has and the shim doesn't is usable, and logged once", () => {
  const { vscode, shim, logs } = compatHarness();
  const top = vscode as unknown as Record<string, unknown>;
  // A registration: a Disposable. An event: listening works.
  const register = vscode.window?.registerSomethingNew as (...a: unknown[]) => unknown;
  assert.ok(hasDispose(register("id", {})));
  const event = vscode.workspace?.onDidChangeSomethingNew as (l: () => void) => unknown;
  assert.ok(hasDispose(event(() => {})));
  const willEvent = vscode.languages?.onWillDoSomething as typeof event;
  assert.ok(hasDispose(willEvent(() => {})));
  // Anything else of a namespace: undefined, as in a VS Code older than the member.
  assert.equal(vscode.window?.somethingNew, undefined);
  assert.equal(vscode.window?.createSomethingNew, undefined);
  // A class: can be made, extended and tested against; the same one each time.
  const Unknown = top.SomethingNewPart as new (...a: unknown[]) => object;
  assert.equal(typeof Unknown, "function");
  assert.equal(Unknown.name, "SomethingNewPart");
  assert.ok(new Unknown("a", 1) instanceof Unknown);
  assert.equal(top.SomethingNewPart, Unknown);
  class Mine extends Unknown {}
  assert.ok(new Mine() instanceof Unknown);
  // An enum's member: undefined, not an error.
  assert.equal((top.SomethingNewKind as Record<string, unknown>).First, undefined);
  // A namespace: its registrations and events work too.
  const speech = top.speechNew as Record<string, (...a: unknown[]) => unknown>;
  assert.ok(hasDispose(speech.registerProvider?.("id", {})));
  assert.equal(speech.other, undefined);
  // What module loaders ask of any module stays undefined (and isn't logged).
  for (const name of ["then", "default", "__esModule"]) assert.equal(top[name], undefined);
  const names = shim.unsupportedCalls().map(([name]) => name);
  assert.deepEqual(names, [
    "window.registerSomethingNew",
    "workspace.onDidChangeSomethingNew",
    "languages.onWillDoSomething",
    "window.somethingNew",
    "window.createSomethingNew",
    "SomethingNewPart",
    "SomethingNewKind",
    "speechNew",
    "speechNew.registerProvider",
    "speechNew.other",
  ]);
  assert.equal(logs.filter((l) => l.includes("SomethingNewPart")).length, 1);
});
