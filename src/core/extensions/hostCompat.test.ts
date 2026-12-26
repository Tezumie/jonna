// What VS Code extensions need of the host, beside the `vscode` module itself: context keys under
// VS Code's names, lists as context values, activation events the IDE never fires, packages
// without `contributes` or with code for the browser only, the oldest Node.js, binary data in
// webview messages, everyone's problems, an extension's own colors, and one list of commands.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  allCommandIds,
  CodeCommandOwners,
  type LoadedExtension,
} from "../../extensions/extensions/crossExtension";
import { contextData, noAuthProviderMessage } from "../../extensions/extensions/workbenchChecks";
import { resourceContext } from "../../workbench/extensionFeatures";
import { ContextKeyService, VSCODE_CONTEXT_ALIASES } from "../context/index";
import {
  ActivationMemory,
  debugActivationEvents,
  isFiredActivationEvent,
  startsWhenSettled,
} from "./activation";
import { decodeBinary, encodeBinary } from "./binaryMessage";
import {
  DiagnosticsMirror,
  DiagnosticsSender,
  type MirroredProblem,
  othersProblems,
} from "./diagnosticsMirror";
import { nodeMajor, nodeTooOld, tooOldNodeMessage } from "./nodeVersion";
import { parseManifest } from "./thirdParty";
import { contextKeyValue } from "./vscode/commands";
import { parseContributedColors, resolveContributedColor } from "./vscode/contributedColors";
import { decorationOptions } from "./vscode/editors";

test("VS Code's names for the IDE's context keys read and change with them", () => {
  const ctx = new ContextKeyService();
  for (const [name, key] of Object.entries(VSCODE_CONTEXT_ALIASES)) ctx.alias(name, key);
  assert.equal(ctx.matches("isWorkspaceTrusted"), false);
  const fired: string[] = [];
  ctx.onDidChange((keys) => fired.push(...keys));
  ctx.set("workspaceTrusted", true);
  // What listens for the keys a `when` clause names is told about the alias too.
  assert.deepEqual(fired, ["workspaceTrusted", "isWorkspaceTrusted"]);
  assert.equal(ctx.matches("isWorkspaceTrusted && workspaceTrusted"), true);
  ctx.setMany({ inputFocus: true, sidebarVisible: false });
  assert.equal(ctx.matches("textInputFocus && !sideBarVisible"), true);
  assert.ok(fired.includes("textInputFocus") && fired.includes("sideBarVisible"));
  // A key of that name set for itself is its own.
  ctx.set("textInputFocus", false);
  assert.equal(ctx.get("textInputFocus"), false);
  assert.equal(ctx.get("inputFocus"), true);
});

test("a list or an object as a context value answers `in`, and every operator parses", () => {
  const ctx = new ContextKeyService();
  ctx.set("ext.supported", contextData(["a.ts", "b.ts", { no: 1 }, 3]));
  ctx.set("ext.byName", contextData({ "a.ts": true, "c.ts": { deep: 1 } }));
  ctx.setMany({ resourceFilename: "a.ts", resourceExtname: ".ts", count: 3, isWindows: true });
  assert.deepEqual(ctx.get("ext.supported"), ["a.ts", "b.ts", 3]);
  assert.equal(ctx.matches("resourceFilename in ext.supported"), true);
  assert.equal(ctx.matches("resourceFilename not in ext.supported"), false);
  assert.equal(ctx.matches("resourceFilename in ext.byName"), true);
  assert.equal(ctx.matches("resourceExtname in ext.byName"), false);
  assert.equal(
    ctx.matches(
      "(resourceExtname == .ts || resourceExtname == '.tsx') && resourceFilename =~ /^a\\./ && count >= 3 && count < 4 && !(count != 3) && isWindows",
    ),
    true,
  );
  // Clauses nobody can read never hold, and never throw.
  for (const bad of ["a &&", "(a", "a == ", "a =~ b", "a in", "a not b", "=== x", "a || || b"])
    assert.equal(ctx.matches(bad), false, bad);
  // What setContext turns a value into before it crosses.
  assert.deepEqual(contextKeyValue(["x", 1, null, () => 1]), ["x", 1, null]);
  assert.deepEqual(contextKeyValue({ a: 1, b: { c: 2 } }), { a: 1, b: true });
  assert.equal(contextKeyValue(new Map()), true);
  assert.equal(contextKeyValue("x"), "x");
  assert.equal(contextKeyValue(undefined), undefined);
  assert.equal(contextData("x"), undefined);
});

test("a file's context keys say its scheme and folder", () => {
  const file = resourceContext("C:\\w\\src\\main.ts", false, "typescript");
  assert.equal(file.resourceScheme, "file");
  assert.equal(file.resourceDirname, "C:\\w\\src");
  assert.equal(file.resourceExtname, ".ts");
  assert.equal(resourceContext("/w/src/a.md", false).resourceScheme, "file");
  assert.equal(resourceContext("/w/src/a.md", false).resourceDirname, "/w/src");
  assert.equal(resourceContext("untitled:Untitled-1", false).resourceScheme, "untitled");
  assert.equal(resourceContext("memfs:/a/b.txt", false).resourceScheme, "memfs");
});

test("an extension whose events the IDE never fires starts once it has settled", () => {
  for (const fired of [
    "*",
    "onStartupFinished",
    "onCommand:x.y",
    "onView:x",
    "onLanguage",
    "onLanguage:python",
    "workspaceContains:**/*.csproj",
    "onDebugResolve:node",
    "onDebugAdapterProtocolTracker:node",
    "onAuthenticationRequest:github",
    "onCustomEditor:x.editor",
    "onWebviewPanel:x",
    "onTaskType:npm",
    "onTerminalProfile:x",
    "onFileSystem:memfs",
    "onNotebook:jupyter-notebook",
    "onUri",
  ])
    assert.equal(isFiredActivationEvent(fired), true, fired);
  for (const never of [
    "onChatParticipant:x",
    "onTerminalShellIntegration:bash",
    "onRenderer:x",
    "onWalkthrough:x",
    "onOpenExternalUri:http",
    "onSomethingNew",
  ])
    assert.equal(isFiredActivationEvent(never), false, never);
  assert.equal(startsWhenSettled(["onStartupFinished"]), true);
  assert.equal(startsWhenSettled(["onChatParticipant:x", "onRenderer:y"]), true);
  // One event that does fire is enough to wait for.
  assert.equal(startsWhenSettled(["onChatParticipant:x", "onLanguage:python"]), false);
  assert.equal(startsWhenSettled(["onCommand"]), false);
  assert.equal(startsWhenSettled([]), false);
  assert.deepEqual(debugActivationEvents("onDebugResolve:node"), [
    "onDebugResolve:node",
    "onDebugAdapterProtocolTracker:node",
  ]);
  assert.deepEqual(debugActivationEvents("onDebugResolve"), [
    "onDebugResolve",
    "onDebugAdapterProtocolTracker",
  ]);
  assert.deepEqual(debugActivationEvents("onDebug"), ["onDebug"]);
  const memory = new ActivationMemory();
  assert.equal(memory.matches(["onLanguage"]), false);
  memory.record("onLanguage:rust");
  assert.equal(memory.matches(["onLanguage"]), true);
  assert.equal(
    noAuthProviderMessage("github"),
    "No authentication provider 'github' is currently registered.",
  );
});

test("a package without contributes, with sign-ins, or with code for the browser only", () => {
  // An extension pack: nothing but the ids of others.
  const pack = parseManifest(
    {
      name: "pack",
      publisher: "acme",
      version: "1.0.0",
      engines: { vscode: "^1.80.0" },
      extensionPack: ["acme.one"],
    },
    "package.json",
  );
  assert.equal(pack.id, "acme.pack");
  assert.equal(pack.main, undefined);
  // Code and no contributes: activated by its events alone.
  const code = parseManifest(
    {
      name: "code",
      publisher: "acme",
      version: "1.0.0",
      engines: { vscode: "^1.80.0" },
      main: "./out/main.js",
      activationEvents: ["onStartupFinished"],
    },
    "package.json",
  );
  assert.deepEqual(code.activation, ["onStartupFinished"]);
  assert.equal(
    code.contributes.commands.filter((c) => !c.id.endsWith("runVscodeCommand")).length,
    0,
  );
  // A sign-in provider: asking for a session of it starts the extension.
  const auth = parseManifest(
    {
      name: "auth",
      publisher: "acme",
      version: "1.0.0",
      main: "./main.js",
      contributes: { authentication: [{ id: "acme-cloud", label: "Acme" }] },
    },
    "package.json",
  );
  assert.deepEqual(auth.activation, ["onAuthenticationRequest:acme-cloud"]);
  const web = parseManifest(
    { name: "web", publisher: "acme", version: "1.0.0", browser: "./dist/web.js" },
    "package.json",
  );
  assert.equal(web.main, undefined);
  assert.match((web.warnings ?? []).join("\n"), /only has code for VS Code in the browser/);
  assert.equal(pack.warnings, undefined);
});

test("which Node.js is too old for extensions", () => {
  assert.equal(nodeMajor("v16.20.2\n"), 16);
  assert.equal(nodeMajor("v22.11.0"), 22);
  assert.equal(nodeMajor("not a version"), null);
  assert.equal(nodeTooOld("v16.20.2"), true);
  assert.equal(nodeTooOld("v18.0.0"), false);
  assert.equal(nodeTooOld("v24.1.0\r\n"), false);
  // Unreadable: not called too old (the host's own check has the last word).
  assert.equal(nodeTooOld(""), false);
  assert.match(tooOldNodeMessage("v14.21.3\n"), /is 14\.21\.3, too old .* Node\.js 18 or newer/);
});

test("binary data in a webview message survives JSON", () => {
  const bytes = new Uint8Array(70_000).map((_, i) => i % 251);
  const message = {
    type: "file",
    data: bytes,
    buffer: new Uint8Array([1, 2, 3]).buffer,
    floats: new Float32Array([1.5, -2.25]),
    nested: [{ part: new Uint8Array([9, 8]).subarray(1) }],
    text: "plain",
    n: 3,
  };
  const wire = JSON.parse(JSON.stringify(encodeBinary(message))) as unknown;
  const back = decodeBinary(wire) as typeof message;
  assert.ok(back.data instanceof Uint8Array);
  assert.deepEqual([...back.data.subarray(0, 4)], [0, 1, 2, 3]);
  assert.equal(back.data.length, 70_000);
  assert.equal(back.data[69_999], 69_999 % 251);
  assert.ok(back.buffer instanceof ArrayBuffer);
  assert.deepEqual([...new Uint8Array(back.buffer)], [1, 2, 3]);
  assert.ok(back.floats instanceof Float32Array);
  assert.deepEqual([...back.floats], [1.5, -2.25]);
  // A view of part of a buffer carries only its own bytes.
  assert.deepEqual([...(back.nested[0]?.part ?? [])], [8]);
  assert.equal(back.text, "plain");
  assert.equal(back.n, 3);
  // Nothing binary: the very same object, untouched.
  const plain = { a: [1, { b: "x" }], c: null };
  assert.equal(encodeBinary(plain), plain);
  assert.equal(decodeBinary(plain), plain);
  // Something that only looks like a wrapped one stays as it is.
  const lookalike = { $binary: "Uint8Array", base64: "AQID", extra: 1 };
  assert.equal(decodeBinary(lookalike), lookalike);
  assert.equal(encodeBinary("text"), "text");
  assert.equal(decodeBinary(undefined), undefined);
});

const problem = (path: string, message: string, more: Partial<MirroredProblem> = {}) => ({
  path,
  severity: "error" as const,
  message,
  source: "ts",
  code: undefined,
  line: 1,
  column: 1,
  endLine: 1,
  endColumn: 5,
  ...more,
});

test("everyone else's problems: only the files that changed are sent", () => {
  const editors = [problem("/w/a.ts", "a1"), problem("/w/b.ts", "b1", { severity: "hint" })];
  const owners = new Map<string, MirroredProblem[]>([
    ["ext:acme.lens", [problem("/w/a.ts", "its own")]],
    ["ext:other.linter", [problem("/w/a.ts", "lint", { tags: ["unnecessary"] })]],
    ["task:build", [problem("/w/c.ts", "c1"), problem("/w/nb.ipynb", "cell", { cell: {} })]],
  ]);
  const sender = new DiagnosticsSender();
  const first = sender.changes(othersProblems(editors, owners, "ext:acme.lens"));
  assert.deepEqual(
    first.map((c) => [c.path, c.items.map((i) => i.message)]),
    [
      ["/w/a.ts", ["a1", "lint"]],
      ["/w/b.ts", ["b1"]],
      ["/w/c.ts", ["c1"]],
    ],
  );
  assert.deepEqual(first[0]?.items[1]?.tags, ["unnecessary"]);
  // Nothing changed: nothing to send.
  assert.deepEqual(sender.changes(othersProblems(editors, owners, "ext:acme.lens")), []);
  // One file fixed, one changed.
  owners.delete("task:build");
  const second = sender.changes(
    othersProblems(
      [problem("/w/a.ts", "a2"), editors[1] as MirroredProblem],
      owners,
      "ext:acme.lens",
    ),
  );
  assert.deepEqual(
    second.map((c) => [c.path, c.items.length]),
    [
      ["/w/a.ts", 2],
      ["/w/c.ts", 0],
    ],
  );
  // The extension's side keeps the copy.
  const mirror = new DiagnosticsMirror((d) => d.message);
  assert.deepEqual(mirror.apply(first), ["/w/a.ts", "/w/b.ts", "/w/c.ts"]);
  assert.deepEqual(mirror.apply(second), ["/w/a.ts", "/w/c.ts"]);
  assert.deepEqual(mirror.get("/w/a.ts"), ["a2", "lint"]);
  assert.deepEqual(mirror.get("/w/c.ts"), []);
  assert.deepEqual(
    mirror.all().map((f) => f.path),
    ["/w/a.ts", "/w/b.ts"],
  );
  assert.deepEqual(mirror.apply("nonsense"), []);
  // A restarted extension gets everything again.
  sender.reset();
  assert.equal(sender.changes(othersProblems(editors, owners, "ext:acme.lens")).length, 2);
  // Windows paths are one file whatever their slashes and case.
  const win = new DiagnosticsMirror((d) => d.message);
  win.apply([{ path: "C:\\w\\A.ts", items: [{ ...problem("", "x") }] }]);
  assert.deepEqual(win.get("c:/w/a.ts"), ["x"]);
});

test("an extension's own colors resolve to its defaults for the theme", () => {
  const colors = parseContributedColors({
    contributes: {
      colors: [
        { id: "lens.errorForeground", defaults: { dark: "#ff6464", light: "#e45454" } },
        { id: "lens.errorBackground", defaults: { dark: "#ff646420", highContrast: "#000" } },
        {
          id: "lens.alias",
          defaults: { dark: "lens.errorForeground", light: "editorError.foreground" },
        },
        { id: "lens.loop", defaults: { dark: "lens.loop", light: "lens.loop" } },
        { id: "lens.bad", defaults: { dark: "url(x)", light: "red; }" } },
        { id: "not an id", defaults: { dark: "#fff" } },
      ],
    },
  });
  assert.equal(resolveContributedColor(colors, "lens.errorForeground", "dark"), "#ff6464");
  assert.equal(resolveContributedColor(colors, "lens.errorForeground", "light"), "#e45454");
  assert.equal(resolveContributedColor(colors, "lens.alias", "dark"), "#ff6464");
  // A default naming one of VS Code's colors: the IDE's to answer.
  assert.deepEqual(resolveContributedColor(colors, "lens.alias", "light"), {
    id: "editorError.foreground",
  });
  assert.equal(resolveContributedColor(colors, "lens.errorBackground", "light"), undefined);
  assert.equal(resolveContributedColor(colors, "lens.loop", "dark"), undefined);
  assert.equal(resolveContributedColor(colors, "lens.bad", "dark"), undefined);
  assert.deepEqual(resolveContributedColor(colors, "editor.background", "dark"), {
    id: "editor.background",
  });
  assert.equal(parseContributedColors({}).size, 0);
  assert.equal(parseContributedColors(null).size, 0);

  const options = decorationOptions(
    {
      isWholeLine: true,
      backgroundColor: { id: "lens.errorBackground" },
      color: { id: "lens.errorForeground" },
      borderColor: { id: "editorError.foreground" },
      light: { color: "#111111" },
      after: { color: { id: "lens.errorForeground" }, contentText: "x" },
    },
    (id, kind) => resolveContributedColor(colors, id, kind ?? "dark"),
  ) as Record<string, unknown>;
  assert.equal(options.color, "#ff6464");
  assert.equal(options.backgroundColor, "#ff646420");
  assert.deepEqual(options.borderColor, { id: "editorError.foreground" });
  // Each kind of theme has its default; what the extension wrote for one wins.
  assert.deepEqual(options.dark, { backgroundColor: "#ff646420", color: "#ff6464" });
  assert.deepEqual(options.light, { color: "#111111" });
  assert.deepEqual(options.after, { color: "#ff6464", contentText: "x" });
  // Without contributed colors, as before: the id goes to the IDE.
  assert.deepEqual(decorationOptions({ color: { id: "errorForeground" } }), {
    color: { id: "errorForeground" },
  });
});

test("one list of commands for every extension", () => {
  const ext = (id: string, commands: { id: string; vscodeId?: string; vscodeTool?: string }[]) =>
    ({
      manifest: { id, format: "vscode", contributes: { commands } },
      root: `/ext/${id}`,
      runCodeCommand: async () => undefined,
    }) as unknown as LoadedExtension;
  const loaded = new Map<string, LoadedExtension>([
    [
      "acme.git",
      ext("acme.git", [
        { id: "acmeGit.showGraph", vscodeId: "acme-git.showGraph" },
        { id: "acmeGit.runVscodeCommand" },
        { id: "acmeGit.tool.search", vscodeTool: "search" },
      ]),
    ],
    ["acme.same", ext("acme.same", [{ id: "same.run" }])],
  ]);
  const owners = new CodeCommandOwners();
  owners.announce("acme.git", "acme-git.internal", () => true);
  const ids = allCommandIds(loaded, owners, [
    "editor.save",
    "acmeGit.showGraph",
    "acmeGit.runVscodeCommand",
    "acmeGit.tool.search",
    "same.run",
  ]);
  assert.deepEqual(
    [...ids].sort(),
    ["acme-git.internal", "acme-git.showGraph", "editor.save", "same.run"].sort(),
  );
});
