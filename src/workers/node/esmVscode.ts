// `import … from "vscode"` in an extension written as ES modules (VS Code runs those since
// 1.100). `require("vscode")` is answered by patching Node's CommonJS loader (extension.node.ts);
// an `import` never goes through it, so it is answered with Node's own module hooks
// (`module.registerHooks`, in the thread, Node 22.15 and newer): "vscode" resolves to a module of
// a scheme of the host's, whose source is written here and re-exports the importing extension's
// shim, name by name. On an older Node there is no way in without a loader thread, and such an
// extension fails saying so (`esmNeedsNewerNode`).

/** The scheme of the modules written here: one per extension, its key after the colon. */
export const SHIM_SCHEME = "extension-host-vscode:";

/** Where the written modules find the shims: a map on `globalThis`, by extension key. */
export const SHIMS_GLOBAL = "extensionHost.vscodeShims";

/** The parts of `node:module` used here. */
export interface ModuleHooksApi {
  registerHooks?: (hooks: {
    resolve?: (
      specifier: string,
      context: { parentURL?: string },
      next: (specifier: string, context: unknown) => unknown,
    ) => unknown;
    load?: (
      url: string,
      context: unknown,
      next: (url: string, context: unknown) => unknown,
    ) => unknown;
  }) => unknown;
}

/** Whether an extension's main file is an ES module by its name or its package's `type`. */
export function isEsModuleMain(file: string, packageJSON: { type?: unknown }): boolean {
  if (/\.mjs$/i.test(file)) return true;
  if (/\.cjs$/i.test(file)) return false;
  return packageJSON.type === "module";
}

/** Node's error for an `import "vscode"` nothing answered (or a `require` of an ES module). */
export function isUnansweredVscodeImport(err: unknown): boolean {
  const e = err as { code?: unknown; message?: unknown } | null;
  const message = typeof e?.message === "string" ? e.message : "";
  return (
    (e?.code === "ERR_MODULE_NOT_FOUND" && /['"]vscode['"]/.test(message)) ||
    e?.code === "ERR_REQUIRE_ESM" ||
    // Its top level awaits: only `import()` can load it.
    e?.code === "ERR_REQUIRE_ASYNC_MODULE"
  );
}

/** What an ES-module extension's start says on a Node.js that can't give it `vscode`. */
export function esmNeedsNewerNode(nodeVersion: string): string {
  return `This extension is written as ES modules, which reach the vscode API only on Node.js 22.15 or newer (this is ${nodeVersion}). Install a current Node.js, then reload extensions.`;
}

/**
 * The module an extension's `import "vscode"` gets: every member of its shim as a named export
 * (`import { window } from "vscode"`, `import * as vscode from "vscode"`) and the whole of it as
 * the default one. The names are fixed when it is first imported, as an ES module's are.
 */
export function esmShimSource(key: string, names: readonly string[]): string {
  const lines = [
    `const shim = globalThis[Symbol.for(${JSON.stringify(SHIMS_GLOBAL)})].get(${JSON.stringify(key)});`,
    "export default shim;",
  ];
  const seen = new Set<string>(["default", "shim"]);
  for (const name of names) {
    // Only what can be written as an export's name; nothing of the shim's is anything else.
    if (!/^[A-Za-z_$][\w$]*$/.test(name) || seen.has(name) || RESERVED.has(name)) continue;
    seen.add(name);
    lines.push(`export const ${name} = shim[${JSON.stringify(name)}];`);
  }
  return `${lines.join("\n")}\n`;
}

/** Words that can't name a `const` in a module. */
const RESERVED = new Set(
  "await break case catch class const continue debugger default delete do else enum export extends false finally for function if implements import in instanceof interface let new null package private protected public return static super switch this throw true try typeof var void while with yield arguments eval".split(
    " ",
  ),
);

/**
 * Answers `import "vscode"` with the importing extension's shim. `shimFor` says whose module
 * imports it (its `file:` URL, when Node gives one): the extension's key and its shim. False when
 * this Node.js has no in-thread module hooks.
 */
export function installEsmVscode(
  moduleApi: ModuleHooksApi,
  shimFor: (parentURL: string | undefined) => { key: string; shim: object } | undefined,
): boolean {
  if (typeof moduleApi.registerHooks !== "function") return false;
  const symbol = Symbol.for(SHIMS_GLOBAL);
  const holder = globalThis as unknown as Record<symbol, Map<string, object> | undefined>;
  const shims = holder[symbol] ?? new Map<string, object>();
  holder[symbol] = shims;
  /** A new address for each shim of a key: a module once imported is never read again. */
  const addresses = new WeakMap<object, string>();
  let next = 1;
  moduleApi.registerHooks({
    resolve: (specifier, context, nextResolve) => {
      if (specifier !== "vscode") return nextResolve(specifier, context);
      const found = shimFor(context.parentURL);
      if (!found) return nextResolve(specifier, context);
      let address = addresses.get(found.shim);
      if (!address) {
        address = `${encodeURIComponent(found.key)}?${next++}`;
        addresses.set(found.shim, address);
        shims.set(address, found.shim);
      }
      return { url: `${SHIM_SCHEME}${address}`, format: "module", shortCircuit: true };
    },
    load: (url, context, nextLoad) => {
      if (!url.startsWith(SHIM_SCHEME)) return nextLoad(url, context);
      const address = url.slice(SHIM_SCHEME.length);
      const shim = shims.get(address);
      return {
        format: "module",
        shortCircuit: true,
        source: esmShimSource(address, shim ? Object.keys(shim) : []),
      };
    },
  });
  return true;
}
