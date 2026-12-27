// Attaching files to agent messages (D131): the + button's "Upload from computer…" (system
// picker, any folder), files dropped onto the chat from the OS, pasted images and files, and
// big pastes. Files inside the open folder stay project files (paths, read when sending); the
// rest is read now and carried as text or as an image, or, when it is neither (a song, a video,
// a PDF: D485), by where it is. Every file from outside gets a copy kept with the chat.
import {
  decodeText,
  fileUpload,
  imageMime,
  imageUpload,
  isImageName,
  MAX_UPLOADS,
  mediaKind,
  textUpload,
  type Upload,
  uploadBytes,
  uploadFileName,
} from "../../core/agent/attachments";
import { isZipName, looksLikeZip, zipAsText } from "../../core/agent/zip";
import { toBase64 } from "../../core/extensions/rpcAuthFs";
import { attachIpc, chatFilesIpc, type OutsideFile } from "../../core/ipc/agent";
import { fsIpc } from "../../core/ipc/fs";
import { openerIpc } from "../../core/ipc/system";
import type { DisposableStore } from "../../core/lifecycle/index";
import { effect } from "../../core/reactive/index";
import { s } from "../../core/schema/index";
import type { WorkbenchServices } from "../../workbench/services";
import { mediaReachChanged, NOT_ON_THIS_COMPUTER } from "./mediaReach";
import type { AgentSession } from "./session";
import type { SessionManager } from "./sessions";

/**
 * An image as base64 PNG, at most 1568 px on its longer side (what vision models use anyway; a
 * bigger image costs more tokens for nothing). Null if it can't be read.
 */
export async function pngBase64(file: Blob): Promise<string | null> {
  try {
    // No canvas to redraw it on (a run without a window): a PNG goes as it is, at its own size;
    // other formats can't be turned into one here.
    if (typeof document === "undefined") {
      if (file.type !== "image/png") return null;
      return toBase64(new Uint8Array(await file.arrayBuffer())) || null;
    }
    const image = await decodeImage(file);
    if (!image) return null;
    const scale = Math.min(1, 1568 / Math.max(image.width, image.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(image.width * scale));
    canvas.height = Math.max(1, Math.round(image.height * scale));
    canvas.getContext("2d")?.drawImage(image.source, 0, 0, canvas.width, canvas.height);
    image.close();
    const url = canvas.toDataURL("image/png");
    return url.slice(url.indexOf(",") + 1) || null;
  } catch {
    return null;
  }
}

/**
 * Decodes an image blob. WebView2 refuses some blobs in createImageBitmap that an <img> shows
 * (seen with a small PNG read from disk), so that's the fallback.
 */
async function decodeImage(file: Blob): Promise<{
  source: CanvasImageSource;
  width: number;
  height: number;
  close: () => void;
} | null> {
  try {
    const bitmap = await createImageBitmap(file);
    return {
      source: bitmap,
      width: bitmap.width,
      height: bitmap.height,
      close: () => bitmap.close(),
    };
  } catch {
    const url = URL.createObjectURL(file);
    try {
      const img = new Image();
      img.src = url;
      await img.decode();
      if (!img.naturalWidth) return null;
      return { source: img, width: img.naturalWidth, height: img.naturalHeight, close: () => {} };
    } catch {
      return null;
    } finally {
      URL.revokeObjectURL(url);
    }
  }
}

/** The most of a file that is read into the page (as text, a picture or a zip's list). */
const READ_MAX = 20 * 1024 * 1024;
/** The biggest pasted file: it passes through the page's memory (a dropped one doesn't). */
const PASTE_MAX = 200 * 1024 * 1024;

/**
 * One file's bytes → an upload: a picture, a text, a zip as its file list and text files (with
 * `path`, when it has one, so the agent can extract it), and anything else (or what couldn't be
 * read as what its name says) as a file that goes by where it is (D485).
 */
async function toUpload(
  name: string,
  bytes: Uint8Array,
  mime = "",
  path?: string,
): Promise<Upload> {
  if (isZipName(name) && looksLikeZip(bytes)) {
    try {
      return textUpload(name, (await zipAsText(name, bytes, path)).text);
    } catch {
      return fileUpload(name, bytes.length, path);
    }
  }
  if (mime.startsWith("image/") || isImageName(name)) {
    const png = await pngBase64(
      new Blob([bytes as BlobPart], { type: mime || imageMime(name) || "image/png" }),
    );
    return png ? imageUpload(name, png) : fileUpload(name, bytes.length, path);
  }
  const text = decodeText(bytes);
  return text === null ? fileUpload(name, bytes.length, path) : textUpload(name, text);
}

/** An id for a kept file's folder: unlike an upload's id, never used twice in a chat. */
const keepId = () => `k${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;

/**
 * Keeps a copy of an upload's file with its chat (D485), so the chat can play, open and hand it
 * over after the original moved. Without one (the web build, a full disk, a file past the size
 * that is copied) the upload goes on as it is.
 */
async function keepWithChat(
  session: AgentSession,
  upload: Upload,
  source: { index: number } | { bytes: Uint8Array },
): Promise<void> {
  try {
    const kept =
      "index" in source
        ? await chatFilesIpc.keep(session.id, keepId(), source.index)
        : await chatFilesIpc.put(session.id, keepId(), upload.name, source.bytes);
    if (kept.key) {
      upload.kept = kept.key;
      upload.keptPath = kept.path;
    }
  } catch {
    // Not kept.
  }
}

/** Forgets the kept copy of an upload that won't be sent (its card was removed). */
/** Page notes that left the message box (removed, or sent): their markers leave the page. */
export function pageNotesGone(session: AgentSession, uploads: readonly Upload[]): void {
  const keys = uploads.flatMap((u) => (u.page ? [u.page.key] : []));
  const { dispatcher } = session.services;
  if (keys.length && dispatcher.has("browser.annotateForget"))
    void dispatcher.execute("browser.annotateForget", { keys }).catch(() => {});
}

export function forgetUpload(session: AgentSession, upload: Upload): void {
  pageNotesGone(session, [upload]);
  const id = upload.kept?.split("/")[0];
  if (id) void chatFilesIpc.forget(session.id, id).catch(() => {});
}

/**
 * A sent attachment as a file (D211): its name (the extension matching the bytes: a saved preview
 * is WebP or JPEG, not the PNG the name says) and bytes.
 */
export function attachmentFile(a: {
  name: string;
  kind: "image" | "text" | "file";
  data: string;
}): {
  name: string;
  bytes: Uint8Array;
} {
  const name = uploadFileName({ kind: a.kind, name: a.name, data: a.data });
  if (a.kind === "image") {
    const mime = /^data:image\/([a-z0-9+.-]+)[;,]/i.exec(a.data)?.[1]?.toLowerCase();
    const ext = mime === "jpeg" ? "jpg" : mime === "svg+xml" ? "svg" : mime;
    const fixed =
      ext && !new RegExp(`\\.${ext}$`, "i").test(name)
        ? name.replace(/(\.[^.]+)?$/, `.${ext}`)
        : name;
    return { name: fixed, bytes: uploadBytes({ kind: "image", data: a.data }) };
  }
  return { name, bytes: uploadBytes({ kind: "text", data: a.data }) };
}

/** Adds uploads to a session, at most MAX_UPLOADS in all; returns what was refused. */
export function addUploads(session: AgentSession, added: Upload[]): string[] {
  const room = MAX_UPLOADS - session.uploads.peek().length;
  session.uploads.value = [...session.uploads.peek(), ...added.slice(0, Math.max(0, room))];
  return added.length > room ? [`At most ${MAX_UPLOADS} attachments per message.`] : [];
}

/**
 * Files from the browser (pasted or dragged in by the webview itself): any kind. The page has
 * their bytes and not where they are, so the chat's own copy is the only place the agent gets.
 */
export async function uploadsFromFiles(
  files: readonly File[],
  session: AgentSession,
): Promise<{
  uploads: Upload[];
  problems: string[];
}> {
  const uploads: Upload[] = [];
  const problems: string[] = [];
  for (const f of files) {
    if (f.size > PASTE_MAX) {
      problems.push(
        `"${f.name}" is too large to paste (${PASTE_MAX / 1024 / 1024} MB at most): drag it onto the chat, or use Upload from computer.`,
      );
      continue;
    }
    const name = f.name || "image.png";
    const bytes = new Uint8Array(await f.arrayBuffer());
    const u =
      mediaKind(name) || bytes.length > READ_MAX
        ? fileUpload(name, bytes.length)
        : await toUpload(name, bytes, f.type);
    u.size = bytes.length;
    await keepWithChat(session, u, { bytes });
    // A file with no place at all (not kept either) is nothing the agent could use.
    if (u.kind === "file" && !u.kept) problems.push(`"${name}" couldn't be kept with the chat.`);
    else uploads.push(u);
  }
  return { uploads, problems };
}

export function registerUploadCommands(
  sub: DisposableStore,
  services: WorkbenchServices,
  sessions: SessionManager,
): void {
  const { dispatcher, notifications, workspace } = services;
  // A folder opened or closed: the chats' players ask again where their files are (D487).
  let first = true;
  sub.add(
    effect(() => {
      workspace.folders.value;
      workspace.root.value;
      if (!first) mediaReachChanged();
      first = false;
      return undefined;
    }),
  );
  const sessionInput = s.string().describe("Session id (default: the active session)").optional();
  const attachmentInput = s.object({
    name: s.string(),
    kind: s.enum(["image", "text", "file"] as const),
    data: s.string().describe("Base64 PNG, an image data: URL, or the text; empty for a file"),
    kept: s
      .string()
      .describe("The copy the chat keeps (D485), as the message's attachment names it")
      .optional(),
  });
  const target = (id: string | undefined) =>
    id ? sessions.get(id) : (sessions.find(undefined) ?? sessions.get());

  /** Project files become paths; the rest is read through Rust (dropped / picked list). */
  const attach = async (session: AgentSession, files: OutsideFile[]) => {
    const root = workspace.root.peek();
    const inside: string[] = [];
    const uploads: Upload[] = [];
    const problems: string[] = [];
    for (const [index, f] of files.entries()) {
      if (f.isDir) {
        problems.push(`"${f.name}" is a folder: attach the files in it.`);
        continue;
      }
      // Project files stay paths (read when sending); images and zips are always read.
      // D251: a file of any folder of the workspace is a project file.
      if (root && workspace.contains(f.path) && !isImageName(f.name) && !isZipName(f.name)) {
        inside.push(f.path);
        continue;
      }
      try {
        // Sound, video and anything large isn't read into the page: it goes by where it is.
        const u =
          mediaKind(f.name) || f.size > READ_MAX
            ? fileUpload(f.name, f.size, f.path)
            : await toUpload(f.name, await attachIpc.read(index), "", f.path);
        u.path = f.path;
        u.size = f.size;
        await keepWithChat(session, u, { index });
        uploads.push(u);
      } catch (err) {
        problems.push(err instanceof Error ? err.message : String(err));
      }
    }
    if (inside.length)
      await dispatcher.execute("agent.addContext", { paths: inside, session: session.id });
    const refused = addUploads(session, uploads);
    // What didn't fit isn't kept either.
    for (const u of uploads) if (!session.uploads.peek().includes(u)) forgetUpload(session, u);
    problems.push(...refused);
    if (problems.length) notifications.show("warning", problems.slice(0, 3).join(" "));
    return { session: session.id, files: inside.length + uploads.length };
  };

  sub.add(
    dispatcher.register({
      id: "agent.attachFiles",
      title: "Attach files to chat…",
      category: "Agent",
      description:
        "Picks files anywhere on the computer with the system dialog and attaches them to the next agent message: text and code files as text, images as images, and any other file (audio, video, a PDF, an archive…) by where it is, with a copy kept with the chat (D485). Files in the open folder are attached as project files.",
      input: s.object({
        session: sessionInput,
        paths: s
          .array(s.string())
          .describe("Debug builds only: the files (relative to the folder)")
          .optional(),
      }),
      effects: [],
      agent: "hidden",
      run: async ({ session, paths }) => {
        const t = target(session);
        const files = await attachIpc.pick(paths?.map((p) => workspace.resolve(p)));
        if (!files) return { session: t.id, files: 0 };
        return attach(t, files);
      },
    }),
  );
  // Things pointed out on a page in the browser tab (D582): the tab's annotate tool attaches
  // each as a picture with what it shows, changes its note, and takes back what wasn't sent.
  sub.add(
    dispatcher.register({
      id: "agent.attachPageNote",
      title: "Attach a page note to chat",
      category: "Agent",
      description:
        "Attaches something pointed out on a page in the browser tab to the next agent message (the tab's annotate tool calls it): `png` is the picture (the element, or the page with a drawing on it), `key` names it for agent.setPageNote and agent.removePageNotes, `n` is its marker's number on the page, `label` what it is, `url` the page, `rows` the lines shown in the chat and `sent` the element as text for the model. Shown as a card above the message box with the note on it.",
      input: s.object({
        session: sessionInput,
        key: s.string({ maxLength: 80 }),
        png: s.string().describe("Base64 PNG"),
        n: s.number().optional(),
        note: s.string({ maxLength: 2000 }).optional(),
        label: s.string({ maxLength: 200 }),
        url: s.string({ maxLength: 2000 }),
        rows: s.array(s.array(s.string())).optional(),
        sent: s.string({ maxLength: 20000 }).optional(),
      }),
      effects: [],
      agent: "hidden",
      run: ({ session, key, png, n, note, label, url, rows, sent }) => {
        const t = target(session);
        const upload: Upload = {
          ...imageUpload(n !== undefined ? `Page element ${n}.png` : "Page drawing.png", png),
          page: {
            key,
            ...(n !== undefined && { n }),
            note: note ?? "",
            label,
            url,
            rows: (rows ?? []).flatMap((r): [string, string][] =>
              r.length === 2 ? [[r[0] ?? "", r[1] ?? ""]] : [],
            ),
            sent: sent ?? "",
          },
        };
        const refused = addUploads(t, [upload]);
        if (refused.length) notifications.show("warning", refused.join(" "));
        return { session: t.id, attached: refused.length === 0 };
      },
    }),
  );
  sub.add(
    dispatcher.register({
      id: "agent.setPageNote",
      title: "Change a page note",
      category: "Agent",
      description:
        "Changes the note of a page note that is attached to the next message and not sent yet (`key` from agent.attachPageNote).",
      input: s.object({ key: s.string(), note: s.string({ maxLength: 2000 }) }),
      effects: [],
      agent: "hidden",
      run: ({ key, note }) => {
        let changed = 0;
        for (const session of sessions.all()) {
          const uploads = session.uploads.peek();
          if (!uploads.some((u) => u.page?.key === key)) continue;
          session.uploads.value = uploads.map((u) =>
            u.page?.key === key ? { ...u, page: { ...u.page, note } } : u,
          );
          changed++;
        }
        return { changed };
      },
    }),
  );
  sub.add(
    dispatcher.register({
      id: "agent.removePageNotes",
      title: "Remove page notes",
      category: "Agent",
      description:
        "Takes page notes that weren't sent yet off the message box (`keys` from agent.attachPageNote).",
      input: s.object({ keys: s.array(s.string()) }),
      effects: [],
      agent: "hidden",
      run: ({ keys }) => {
        let removed = 0;
        for (const session of sessions.all()) {
          const uploads = session.uploads.peek();
          const left = uploads.filter((u) => !(u.page && keys.includes(u.page.key)));
          if (left.length === uploads.length) continue;
          removed += uploads.length - left.length;
          session.uploads.value = left;
        }
        return { removed };
      },
    }),
  );
  sub.add(
    dispatcher.register({
      id: "agent.addAttachmentToProject",
      title: "Add attachment to project…",
      category: "Agent",
      description:
        "Saves an attachment of the chat's next message (an image, a file from outside the folder, a big paste) as a file in the open folder, at `path` (relative to the folder; asked when omitted, default its own name), and opens it. `id`: the attachment's id (ide://agent/session uploads). A file the chat keeps a copy of (D485: a song, a video, the original of a picture) is copied from that copy. Refuses to overwrite a file.",
      input: s.object({
        id: s.string().describe("A message-box attachment's id").optional(),
        attachment: attachmentInput
          .describe(
            "Or a sent one (D211): its name, kind and data (base64 PNG, a data: URL or the text)",
          )
          .optional(),
        path: s.string().describe("Where, relative to the open folder").optional(),
        session: sessionInput,
      }),
      effects: ["write"],
      agent: "hidden",
      run: async ({ id, attachment, path, session }, ctx) => {
        const t = target(session);
        const root = workspace.root.peek();
        if (!root) throw new Error("Open a folder first: attachments are saved into it.");
        const pending = id ? t.uploads.peek().find((u) => u.id === id) : undefined;
        if (id && !pending) throw new Error(`No attachment ${id} in this chat's message box.`);
        if (!pending && !attachment) throw new Error("Give an attachment's id or the attachment.");
        const upload = { kind: pending?.kind ?? attachment?.kind ?? "text" };
        // The chat's own copy is the file as it was (a picture's `data` is a resized PNG).
        const kept = pending?.kept ?? attachment?.kept;
        if (upload.kind === "file" && !kept)
          throw new Error(
            "The chat has no copy of this file (it was too large to keep): drag it into the Explorer instead.",
          );
        const file = kept
          ? { name: kept.split("/").pop() ?? "file", bytes: new Uint8Array() }
          : pending
            ? { name: uploadFileName(pending), bytes: uploadBytes(pending) }
            : attachmentFile(attachment as { name: string; kind: "image" | "text"; data: string });
        // Relative to the folder; in a multi-root workspace a folder's name in front picks it.
        const exists = (rel: string) =>
          fsIpc.stat(workspace.resolve(rel)).then(
            () => true,
            () => false,
          );
        let rel = path?.trim();
        if (!rel) {
          let suggested = file.name;
          // A free name: "shot (2).png" when "shot.png" is taken.
          for (let n = 2; (await exists(suggested)) && n < 100; n++)
            suggested = file.name.replace(/(\.[^.]+)?$/, ` (${n})$1`);
          const typed = await services.quickInput.prompt({
            prompt: "Save the attachment in the project as (relative to the folder)",
            value: suggested,
            selection: [
              0,
              suggested.lastIndexOf(".") > 0 ? suggested.lastIndexOf(".") : suggested.length,
            ],
          });
          if (!typed?.trim()) return null;
          rel = typed.trim();
        }
        const full = workspace.resolve(rel);
        if (!workspace.contains(full))
          throw new Error(
            workspace.folders.peek().length > 1
              ? "The file must be inside one of the workspace's folders."
              : "The file must be inside the open folder.",
          );
        if (await exists(rel)) throw new Error(`${rel} already exists.`);
        if (kept) await chatFilesIpc.toProject(t.id, kept, full);
        else await fsIpc.write(full, file.bytes, "agent");
        if (upload.kind !== "text")
          await ctx.execute("explorer.reveal", { path: full }).catch(() => {});
        else await ctx.execute("editor.openFile", { path: full }).catch(() => {});
        return { path: full };
      },
    }),
  );
  sub.add(
    dispatcher.register({
      id: "agent.saveAttachmentAs",
      title: "Download attachment…",
      category: "Agent",
      description:
        "Saves an attachment (an image or a text the user attached or pasted, D211) anywhere on the computer, through the system's save dialog.",
      input: s.object({
        attachment: attachmentInput,
        path: s.string().describe("Debug builds only: where, without the dialog").optional(),
        session: sessionInput,
      }),
      effects: ["write"],
      agent: "hidden",
      run: async ({ attachment, path, session }) => {
        // The chat's own copy (D485) is saved as it is, without passing through the page.
        const kept = attachment.kept;
        if (attachment.kind === "file" && !kept)
          throw new Error("The chat has no copy of this file (it was too large to keep).");
        const file = kept
          ? { name: kept.split("/").pop() ?? "file", bytes: new Uint8Array() }
          : attachmentFile(attachment as { name: string; kind: "image" | "text"; data: string });
        const saved = kept
          ? await chatFilesIpc.export(target(session).id, kept, path)
          : await attachIpc.saveAs(file.name, file.bytes, path);
        if (!saved) return null;
        notifications.show("info", `Saved ${file.name}.`, {
          actions: [{ label: "Show in folder", run: () => void openerIpc.revealInOs(saved) }],
        });
        return { path: saved };
      },
    }),
  );
  sub.add(
    dispatcher.register({
      id: "agent.openAttachment",
      title: "Open attachment",
      category: "Agent",
      description:
        "Opens a file attached to a chat (D485) in the editor or the viewer for its kind (the media player, the PDF viewer…): the copy the chat keeps (`kept`, as the message's attachment names it), else the file where it was attached from (`path`).",
      input: s.object({
        kept: s.string().describe("The chat's copy: `<id>/<name>`").optional(),
        path: s.string().describe("Where the file was attached from").optional(),
        session: sessionInput,
      }),
      effects: [],
      agent: "hidden",
      palette: false,
      run: async ({ kept, path, session }, ctx) => {
        const own = kept
          ? await chatFilesIpc.path(target(session).id, kept).catch(() => null)
          : null;
        const file = own ?? path;
        if (!file) throw new Error("That file is no longer kept with the chat.");
        // The chat's copy is gone and so is the original (a chat synced from another computer):
        // said plainly, instead of an editor's "file not found".
        if (kept && !own && !(await fsIpc.stat(file).catch(() => null)))
          throw new Error(NOT_ON_THIS_COMPUTER);
        await ctx.execute("editor.openFile", { path: file });
        return { path: file };
      },
    }),
  );
  sub.add(
    dispatcher.register({
      id: "agent.attachDropped",
      title: "Attach dropped files",
      category: "Agent",
      description: "Attaches the files just dropped onto the chat from the system's file manager.",
      input: s.object({ session: sessionInput }),
      effects: [],
      agent: "hidden",
      palette: false,
      run: async ({ session }) => attach(target(session), await attachIpc.dropped()),
    }),
  );
}
