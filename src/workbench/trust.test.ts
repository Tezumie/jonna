import assert from "node:assert/strict";
import { test } from "node:test";
import { ContextKeyService } from "../core/context/index";
import { Emitter } from "../core/events/index";
import { batch, signal } from "../core/reactive/index";
import type { PersistenceService } from "./persistence";
import { type TrustPrompts, WorkspaceTrust } from "./trust";
import type { WorkspaceFolder, WorkspaceService } from "./workspace";

/** The parts of the workspace the trust service reads, opened by hand. */
function fakeWorkspace() {
  const root = signal<string | null>(null);
  const folders = signal<readonly WorkspaceFolder[]>([]);
  const file = signal<string | null>(null);
  const opened = new Emitter<string>();
  const closed = new Emitter<void>();
  const changed = new Emitter<unknown>();
  const none = () => ({ dispose() {} });
  const service = {
    root,
    folders,
    file,
    location: root,
    name: root,
    onDidOpen: opened.event,
    onDidClose: closed.event,
    onDidChangeFolders: changed.event,
    setTrustGuard: none,
    setAddConfirm: none,
    folderPaths: () => folders.peek().map((f) => f.path),
  };
  return {
    service: service as unknown as WorkspaceService,
    /** As `openFolder` does: the folder is set, and `onDidOpen` only fires after the restore. */
    setFolder(path: string) {
      batch(() => {
        folders.value = [{ path, name: path, index: 0 }];
        root.value = path;
      });
    },
    fireOpened: (path: string) => opened.fire(path),
  };
}

function fakePersistence(trust: Record<string, boolean>): PersistenceService {
  const global = { trust };
  return {
    globalState: () => global,
    saveGlobal: async () => {},
  } as unknown as PersistenceService;
}

test("trust: a trusted folder isn't asked about while its saved state is restored (D549)", async () => {
  const workspace = fakeWorkspace();
  let asked = 0;
  const prompts: TrustPrompts = {
    addFolders: async () => "cancel",
    confirmAdd: async () => false,
    folder: async () => {
      asked++;
      return { answer: "cancel", trustParent: false };
    },
  };
  const trust = new WorkspaceTrust(
    workspace.service,
    fakePersistence({ "/home/me/projects": true }),
    new ContextKeyService(),
    prompts,
  );
  try {
    // The folder is set; a restored editor starts an extension's code before `onDidOpen`.
    workspace.setFolder("/home/me/projects/demo");
    assert.equal(trust.state.peek(), "trusted");
    assert.equal(trust.inheritedFrom.peek(), "/home/me/projects");
    await trust.require("An extension (runs in Node.js)");
    assert.equal(asked, 0);
    workspace.fireOpened("/home/me/projects/demo");
    assert.equal(trust.state.peek(), "trusted");

    // A folder nobody decided about is known as that at once too (not the last folder's state).
    workspace.setFolder("/srv/other");
    assert.equal(trust.state.peek(), "unknown");
    await assert.rejects(trust.require("A task"), /restricted mode/);
    assert.equal(asked, 1);
  } finally {
    trust.dispose();
  }
});
