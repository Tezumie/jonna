// The Node extension host's guards: an extension can't end the process the others run in
// (processGuard.ts), and one written as ES modules reaches its own `vscode` (esmVscode.ts).
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import {
  esmNeedsNewerNode,
  esmShimSource,
  installEsmVscode,
  isEsModuleMain,
  isUnansweredVscodeImport,
  type ModuleHooksApi,
} from "./esmVscode";
import { type GuardableProcess, guardProcess } from "./processGuard";

test("process.exit, abort and a kill of itself are turned away and reported", () => {
  const ended: string[] = [];
  const killed: [number, unknown][] = [];
  const proc: GuardableProcess = {
    pid: 4242,
    exit: ((code?: number) => {
      ended.push(`exit ${code}`);
    }) as GuardableProcess["exit"],
    abort: (() => {
      ended.push("abort");
    }) as GuardableProcess["abort"],
    kill: (pid, signal) => {
      killed.push([pid, signal]);
      return true;
    },
  };
  const prevented: string[] = [];
  const stacks: (string | undefined)[] = [];
  const exitHost = guardProcess(proc, (what, stack) => {
    prevented.push(what);
    stacks.push(stack);
  });
  // An extension's calls: nothing ends, each is reported with the stack it came from.
  assert.equal(proc.exit(1), undefined);
  proc.exit();
  proc.abort?.();
  assert.equal(proc.kill?.(4242), true);
  assert.equal(proc.kill?.(4242, "SIGTERM"), true);
  assert.equal(proc.kill?.(0, "SIGINT"), true);
  assert.equal(proc.kill?.(-4242), true);
  assert.deepEqual(ended, []);
  assert.deepEqual(prevented, [
    "process.exit(1)",
    "process.exit()",
    "process.abort()",
    "process.kill(4242)",
    'process.kill(4242, "SIGTERM")',
    'process.kill(0, "SIGINT")',
    "process.kill(-4242)",
  ]);
  assert.ok(stacks.every((s) => typeof s === "string" && s.includes("hostGuards")));
  // Another process (a language server it started) and "does it exist" go through.
  proc.kill?.(77, "SIGTERM");
  proc.kill?.(4242, 0);
  assert.deepEqual(killed, [
    [77, "SIGTERM"],
    [4242, 0],
  ]);
  // The host's own end still ends it.
  exitHost(0);
  assert.deepEqual(ended, ["exit 0"]);
});

test("a reporter that throws doesn't become the extension's error", () => {
  const proc: GuardableProcess = { exit: (() => {}) as GuardableProcess["exit"] };
  guardProcess(proc, () => {
    throw new Error("log is gone");
  });
  assert.doesNotThrow(() => proc.exit(2));
});

test("which main files are ES modules, and the errors that mean one", () => {
  assert.equal(isEsModuleMain("/x/out/main.mjs", {}), true);
  assert.equal(isEsModuleMain("/x/out/main.js", { type: "module" }), true);
  assert.equal(isEsModuleMain("/x/out/main.cjs", { type: "module" }), false);
  assert.equal(isEsModuleMain("/x/out/main.js", {}), false);
  assert.equal(isEsModuleMain("/x/out/main.js", { type: "commonjs" }), false);
  assert.equal(
    isUnansweredVscodeImport({
      code: "ERR_MODULE_NOT_FOUND",
      message: "Cannot find package 'vscode' imported from /x/out/main.js",
    }),
    true,
  );
  assert.equal(
    isUnansweredVscodeImport({
      code: "ERR_MODULE_NOT_FOUND",
      message: "Cannot find package 'left-pad' imported from /x/out/main.js",
    }),
    false,
  );
  assert.equal(isUnansweredVscodeImport({ code: "ERR_REQUIRE_ESM", message: "" }), true);
  assert.equal(isUnansweredVscodeImport(new Error("boom")), false);
  assert.match(esmNeedsNewerNode("18.19.0"), /22\.15 or newer \(this is 18\.19\.0\)/);
});

test('the module written for import "vscode" exports each member by name', () => {
  const source = esmShimSource("acme.x?1", ["window", "Uri", "version", "class", "a-b", "window"]);
  assert.match(source, /export default shim;/);
  assert.match(source, /export const window = shim\["window"\];/);
  assert.match(source, /export const Uri = shim\["Uri"\];/);
  // Not a name an export can have, or twice: left out (still on the default export).
  assert.doesNotMatch(source, /export const class/);
  assert.doesNotMatch(source, /a-b/);
  assert.equal(source.match(/export const window/g)?.length, 1);
});

test("without module hooks nothing is installed", () => {
  assert.equal(
    installEsmVscode({}, () => undefined),
    false,
  );
});

test("an ES-module extension imports its own vscode shim", async (t) => {
  const moduleApi = createRequire(import.meta.url)("node:module") as ModuleHooksApi;
  if (typeof moduleApi.registerHooks !== "function") {
    t.skip("this Node.js has no module.registerHooks (22.15 and newer)");
    return;
  }
  const root = mkdtempSync(join(tmpdir(), "esm-ext-"));
  try {
    const shims = new Map<string, object>();
    for (const name of ["one", "two"]) {
      mkdirSync(join(root, name));
      writeFileSync(join(root, name, "package.json"), JSON.stringify({ type: "module" }));
      writeFileSync(join(root, name, "helper.js"), 'export { version as seen } from "vscode";\n');
      writeFileSync(
        join(root, name, "main.js"),
        [
          'import * as vscode from "vscode";',
          'import whole, { window, version } from "vscode";',
          'import { seen } from "./helper.js";',
          "export function activate() {",
          "  return [vscode.version, version, seen, window.title, whole === vscode.default].join();",
          "}",
          "",
        ].join("\n"),
      );
      shims.set(name, { version: `1.0-${name}`, window: { title: `window of ${name}` } });
    }
    const installed = installEsmVscode(moduleApi, (parentURL) => {
      const key = [...shims.keys()].find((k) =>
        parentURL?.startsWith(pathToFileURL(join(root, k)).href),
      );
      const shim = key ? shims.get(key) : undefined;
      return key && shim ? { key, shim } : undefined;
    });
    assert.equal(installed, true);
    for (const name of ["one", "two"]) {
      const main = (await import(pathToFileURL(join(root, name, "main.js")).href)) as {
        activate(): string;
      };
      // Each extension gets its own shim, in every one of its modules.
      assert.equal(main.activate(), `1.0-${name},1.0-${name},1.0-${name},window of ${name},true`);
    }
    // Nobody's module: Node's own answer (there is no such package here).
    writeFileSync(join(root, "stray.mjs"), 'import "vscode";\n');
    await assert.rejects(import(pathToFileURL(join(root, "stray.mjs")).href), (err) =>
      isUnansweredVscodeImport(err),
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
