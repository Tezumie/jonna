import assert from "node:assert/strict";
import { test } from "node:test";
import type { WorkbenchServices } from "../../workbench/services";
import { PATH_WRITERS, readOnlyTarget } from "./riskyGuard";

/** Only what `readOnlyTarget` reads for a file tool's call in a one-folder workspace. */
function servicesFor(root: string): WorkbenchServices {
  const join = (p: string) => (p.startsWith("/") ? p : `${root}/${p}`);
  return {
    workspace: {
      root: { peek: () => root },
      resolve: join,
      folderOf: (abs: string) => (abs.startsWith(`${root}/`) ? { path: root, name: "w" } : null),
      contains: (abs: string) => abs.startsWith(`${root}/`),
      relative: (abs: string) => abs.slice(root.length + 1),
    },
    settings: { peek: () => undefined },
  } as unknown as WorkbenchServices;
}

test("readOnlyTarget: every tool that writes its path meets the read-only paths", () => {
  const services = servicesFor("/w");
  for (const name of ["edit_file", "write_file", "save_attachment", "save_image", "generate_image"])
    assert.equal(
      readOnlyTarget(services, name, { path: ".git/hooks/pre-commit" }, null)?.path,
      ".git/hooks/pre-commit",
      name,
    );
  assert.equal(readOnlyTarget(services, "save_attachment", { path: "docs/a.pdf" }, null), null);
  // Reading stays allowed.
  assert.equal(readOnlyTarget(services, "read_file", { path: ".git/config" }, null), null);
  assert.equal(PATH_WRITERS.has("read_file"), false);
});
