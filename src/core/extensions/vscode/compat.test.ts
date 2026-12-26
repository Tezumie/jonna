// Places where real VS Code extensions got an error from a member the shim has: a modal message
// without buttons, VS Code's own commands the IDE has nothing for, the `type` override, a
// cancelled token, SymbolInformation's forms, free-text status bar ids, the secrets' names.
import assert from "node:assert/strict";
import { test } from "node:test";
import { compatHarness } from "./apiSurface.test";
import { isVscodeOwnCommand } from "./builtinCommands";
import { statusItemId } from "./window";

const tick = () => new Promise((r) => setTimeout(r, 0));

test("a modal message without buttons opens with one to close it", async () => {
  const h = compatHarness({ answer: (method) => (method === "ui.showDialog" ? "OK" : null) });
  const show = h.vscode.window?.showInformationMessage as (...a: unknown[]) => Promise<unknown>;
  assert.equal(await show("Done.", { modal: true }), undefined);
  const dialog = h.requests.find((r) => r.method === "ui.showDialog");
  assert.deepEqual(dialog?.params.actions, [{ label: "OK", variant: "primary" }]);
  // With buttons, they are the dialog's own.
  await show("Sure?", { modal: true }, "Yes", "No");
  const second = h.requests.filter((r) => r.method === "ui.showDialog")[1];
  assert.deepEqual(second?.params.actions, [{ label: "Yes", variant: "primary" }, { label: "No" }]);
});

test("VS Code's own commands the IDE lacks resolve; another extension's missing one rejects", async () => {
  const h = compatHarness({
    fail: (method, p) =>
      method === "commands.execute" && String(p.id).startsWith("vscode:run:")
        ? `command '${String(p.id).slice("vscode:run:".length)}' not found`
        : undefined,
  });
  const exec = h.vscode.commands?.executeCommand as (
    id: string,
    ...a: unknown[]
  ) => Promise<unknown>;
  assert.equal(await exec("workbench.action.focusActiveEditorGroup"), undefined);
  assert.equal(await exec("closeReferenceSearchEditor"), undefined);
  assert.equal(await exec("typescript.restartTsServer"), undefined);
  await assert.rejects(exec("otherExtension.doIt"), /command 'otherExtension.doIt' not found/);
  assert.deepEqual(
    h.shim.unsupportedCalls().map(([name]) => name),
    [
      'commands.executeCommand("workbench.action.focusActiveEditorGroup")',
      'commands.executeCommand("closeReferenceSearchEditor")',
      'commands.executeCommand("typescript.restartTsServer")',
    ],
  );
  assert.equal(isVscodeOwnCommand("git.openChange"), true);
  assert.equal(isVscodeOwnCommand("gitlens.showGraph"), false);
});

test("another failure of a VS Code command is the extension's to see", async () => {
  const h = compatHarness({
    fail: (method) => (method === "commands.execute" ? "The folder isn't trusted." : undefined),
  });
  const exec = h.vscode.commands?.executeCommand as (id: string) => Promise<unknown>;
  await assert.rejects(exec("workbench.action.somethingElse"), /isn't trusted/);
});

test("the `type` override is the IDE's, and default:type types as the editor would", async () => {
  const h = compatHarness();
  const typed: unknown[] = [];
  const register = h.vscode.commands?.registerCommand as (
    id: string,
    fn: (...a: unknown[]) => unknown,
  ) => { dispose(): void };
  const registration = register("type", (arg) => typed.push(arg));
  await tick();
  // Claimed as the IDE's override (not announced as a command other extensions may run).
  assert.ok(h.requests.some((r) => r.method === "commands.register" && r.params.id === "type"));
  assert.ok(!h.requests.some((r) => String(r.params.id).startsWith("vscode:announce:")));
  h.call("type", { text: "x" });
  await tick();
  assert.deepEqual(typed, [{ text: "x" }]);
  const exec = h.vscode.commands?.executeCommand as (
    id: string,
    ...a: unknown[]
  ) => Promise<unknown>;
  await exec("default:type", { text: "x" });
  const passed = h.requests.find(
    (r) => r.method === "commands.execute" && r.params.id === "default:type",
  );
  assert.deepEqual(passed?.params.input, { text: "x" });
  registration.dispose();
  await tick();
  assert.ok(h.requests.some((r) => r.method === "commands.unregister" && r.params.id === "type"));
});

test("a cancelled token calls a new listener on the next turn", async () => {
  const { vscode } = compatHarness();
  const Source = (vscode as unknown as Record<string, unknown>)
    .CancellationTokenSource as new () => {
    token: { onCancellationRequested(l: () => void): { dispose(): void } };
    cancel(): void;
  };
  const source = new Source();
  source.cancel();
  let calls = 0;
  // The usual pattern: the listener uses its own registration.
  const d = source.token.onCancellationRequested(() => {
    calls++;
    d.dispose();
  });
  assert.equal(calls, 0);
  await tick();
  assert.equal(calls, 1);
  // Disposed before its turn: never called.
  let late = 0;
  source.token.onCancellationRequested(() => late++).dispose();
  await tick();
  assert.equal(late, 0);
});

test("SymbolInformation takes VS Code's forms", () => {
  const v = compatHarness().vscode as unknown as Record<string, new (...a: unknown[]) => object>;
  const Uri = v.Uri as unknown as { file(p: string): unknown };
  const range = new (v.Range as new (...a: number[]) => object)(1, 0, 1, 5);
  const location = new (v.Location as new (...a: unknown[]) => object)(Uri.file("/ws/a.ts"), range);
  type Info = { containerName: string; location: { uri: unknown; range: unknown } };
  const SymbolInfo = v.SymbolInformation as new (...a: unknown[]) => Info;
  const named = new SymbolInfo("f", 11, "Container", location);
  assert.equal(named.containerName, "Container");
  assert.equal(named.location, location);
  // No container name: the location is the fourth argument all the same.
  const bare = new SymbolInfo("f", 11, undefined, location);
  assert.equal(bare.containerName, "");
  assert.equal(bare.location, location);
  // The older form: (name, kind, range, uri, containerName).
  const old = new SymbolInfo("f", 11, range, Uri.file("/ws/a.ts"), "Old");
  assert.equal(old.containerName, "Old");
  assert.equal(old.location.range, range);
});

test("a status bar item's id is one the IDE takes", () => {
  assert.equal(statusItemId("acme.status"), "acme.status");
  const spaced = statusItemId("My Extension: status");
  assert.match(spaced, /^[\w.-]{1,40}$/);
  assert.match(spaced, /^My-Extension-status-/);
  const long = "x".repeat(80);
  assert.match(statusItemId(long), /^[\w.-]{1,40}$/);
  assert.notEqual(statusItemId(`${long}a`), statusItemId(`${long}b`));
  assert.match(statusItemId("日本語"), /^item-[\w]+$/);
});

test("secrets.keys names what was stored; findFiles without a folder is empty", async () => {
  const stored = new Map<string, unknown>();
  const h = compatHarness({
    folders: [],
    answer: (method, p) => {
      if (method === "storage.set") stored.set(String(p.key), p.value);
      if (method === "storage.get") return stored.get(String(p.key)) ?? null;
      return null;
    },
  });
  const secrets = h.shim.context.secrets;
  assert.deepEqual(await secrets.keys(), []);
  await secrets.store("token", "a");
  await secrets.store("other", "b");
  await secrets.store("token", "c");
  assert.deepEqual(await secrets.keys(), ["other", "token"]);
  await secrets.delete("other");
  assert.deepEqual(await secrets.keys(), ["token"]);
  const findFiles = h.vscode.workspace?.findFiles as (glob: string) => Promise<unknown[]>;
  assert.deepEqual(await findFiles("**/*.ts"), []);
  assert.ok(!h.requests.some((r) => r.method === "workspace.findFiles"));
});
