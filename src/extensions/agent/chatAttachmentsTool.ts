// chat_attachments (D211): the images and files the user attached earlier in this chat. After a
// restart the model has no copy of earlier images (only previews are saved), and older text may
// have left the context; the user asking "what was in that screenshot?" no longer works blind.

import { fileSizeLabel } from "../../core/agent/attachments";
import { type ChatAttachment, listChatAttachments } from "../../core/agent/chatAttachments";
import type { Item } from "../../core/agent/conversation";
import { chatFilesIpc } from "../../core/ipc/agent";
import { type AgentTool, toolWriteTarget } from "./tools";
import { pngBase64 } from "./uploads";

const MAX_TEXT = 20_000;

/** A data: URL's image as base64 PNG (what the model takes), or null. Decoded here: the
 * window's CSP doesn't allow fetching data: URLs. */
async function previewPng(dataUrl: string): Promise<string | null> {
  const m = /^data:([^;,]+);base64,(.*)$/s.exec(dataUrl);
  if (!m) return null;
  try {
    const bytes = Uint8Array.from(atob(m[2] ?? ""), (c) => c.charCodeAt(0));
    return await pngBase64(new Blob([bytes], { type: m[1] }));
  } catch {
    return null;
  }
}

/**
 * Where an attachment's file is (D485), in words: the chat's own copy when it is still there,
 * and where it was attached from.
 */
async function whereIs(chat: string, a: ChatAttachment): Promise<string> {
  const own = a.kept ? await chatFilesIpc.path(chat, a.kept).catch(() => null) : null;
  return [
    a.size !== undefined ? fileSizeLabel(a.size) : "",
    own ? `kept with this chat at ${own}` : "",
    a.path ? `attached from ${a.path}` : "",
  ]
    .filter(Boolean)
    .join("; ");
}

export function chatAttachmentsTool(items: () => readonly Item[]): AgentTool {
  return {
    spec: {
      name: "chat_attachments",
      description:
        "The images and files the user attached earlier in this chat. Earlier images may not be in your context (after a restart only small previews are kept), so when the user refers to an attachment you can't see, look here. {} lists them (id, message number, name, kind, what's available, and for a file where it is on this computer: the copy this chat keeps and where it was attached from); { id } returns one: an image as an image, a text file or paste as text, any other file (audio, video, a PDF…) as where it is. To put one in the project, call save_attachment.",
      parameters: {
        type: "object",
        properties: {
          id: {
            type: "string",
            description: "An id from the list (m3-1: message 3, attachment 1)",
          },
        },
        required: [],
      },
    },
    readOnly: true,
    verb: "Looked at",
    target: (a) => (typeof a.id === "string" && a.id ? a.id : "attachments"),
    async run(args, host) {
      const all = listChatAttachments(items());
      const id = typeof args.id === "string" ? args.id.trim() : "";
      if (!id) {
        if (!all.length) return { result: "No attachments in this chat.", summary: "none" };
        const lines = await Promise.all(
          all.map(async (a) => {
            const where = await whereIs(host.session, a);
            const state =
              a.content === "none" && !where
                ? " (not kept)"
                : a.content === "preview"
                  ? " (preview copy)"
                  : "";
            return `${a.id} — message ${a.message}, ${a.kind}: ${a.name}${state}${where ? ` (${where})` : ""}`;
          }),
        );
        return { result: lines.join("\n"), summary: `${all.length} attachment(s)` };
      }
      const a = all.find((x) => x.id === id);
      if (!a)
        return { result: `No attachment ${id}. Call with {} for the list.`, summary: "not found" };
      if (a.content === "none" || !a.data) {
        // A file that isn't text or a picture (D485): where it is, for the tools that take a path.
        const where = await whereIs(host.session, a);
        return {
          result: where
            ? `${a.name} isn't text, so there is nothing to read here: ${where}. save_attachment copies it into the project.`
            : `${a.name} wasn't kept with the chat.`,
          summary: a.name,
        };
      }
      if (a.content === "text") {
        const cut = a.data.length > MAX_TEXT;
        return {
          result: `${a.name}:\n${cut ? `${a.data.slice(0, MAX_TEXT)}\n… (cut)` : a.data}`,
          summary: a.name,
        };
      }
      const png = a.content === "image" ? a.data : await previewPng(a.data);
      if (!png) return { result: `${a.name} couldn't be read.`, summary: a.name };
      return {
        result: `${a.name} (message ${a.message})${a.content === "preview" ? ", a reduced copy saved with the chat" : ""}. The image is attached; if you can't see images, say so.`,
        summary: a.name,
        images: [png],
      };
    },
  };
}

/**
 * save_attachment (D485): a file the user attached, copied into the project from the copy the
 * chat keeps: a song, a video, a document, a picture as it was (save_image converts pictures).
 */
export function saveAttachmentTool(items: () => readonly Item[]): AgentTool {
  return {
    spec: {
      name: "save_attachment",
      description:
        'Copy a file the user attached to this chat into the project, as it was: audio, video, a PDF, an archive, a picture or a text file (ids like "m2-1", see chat_attachments). The copy comes from what this chat keeps of it, so it works after the original moved. Won\'t replace an existing file.',
      parameters: {
        type: "object",
        properties: {
          attachment: { type: "string", description: 'The attachment\'s id ("m2-1")' },
          path: {
            type: "string",
            description: "Where, relative to the project (assets/song.mp3)",
          },
        },
        required: ["attachment", "path"],
      },
    },
    readOnly: false,
    verb: "Saved attachment",
    target: (a) => String(a.path ?? ""),
    async run(args, host) {
      const id = typeof args.attachment === "string" ? args.attachment.trim() : "";
      const a = listChatAttachments(items()).find((x) => x.id === id);
      if (!a)
        return {
          result: `No attachment ${id || "(none given)"} in this chat. chat_attachments lists them.`,
          isError: true,
          summary: "not found",
        };
      if (!a.kept)
        return {
          result: a.path
            ? `This chat has no copy of ${a.name}. It was attached from ${a.path}: copy it from there with a command, if it is still there.`
            : `This chat has no copy of ${a.name} as a file${a.kind === "image" ? " (save_image saves a picture)" : a.data ? " (write its text with write_file)" : ""}.`,
          isError: true,
          summary: "not kept",
        };
      const target = toolWriteTarget(host, args.path);
      if ("refusal" in target) return { result: target.refusal, isError: true, summary: "refused" };
      try {
        await chatFilesIpc.toProject(host.session, a.kept, target.abs);
      } catch (err) {
        return {
          result: `${target.name} wasn't saved: ${err instanceof Error ? err.message : String(err)}`,
          isError: true,
          summary: "failed",
        };
      }
      const size = a.size !== undefined ? `, ${fileSizeLabel(a.size)}` : "";
      return { result: `Saved ${target.name}${size}.`, summary: target.name };
    },
  };
}
