// Reading answers aloud (D502), DOM-free: what of an answer is said, in which pieces, and with
// what (this computer's voices, a speech service, or a program of the person's own). Dictation's
// own-program and replacement choices sit here too: the same kind of plumbing.

export interface SpeakProvider {
  id: string;
  kind: string;
  baseUrl: string;
}

/**
 * Text-to-speech defaults of the services known to have one (OpenAI-compatible /audio/speech).
 * None since D578: OpenAI's were the only ones, and its speech models end on 2027-01-06, so a
 * model named here would be a default that stops working. Every service's model and voice are
 * the person's to name.
 */
const KNOWN: { host: RegExp; model: string; voice: string }[] = [];

function hostOf(url: string): string {
  try {
    return new URL(url).host.toLowerCase();
  } catch {
    return "";
  }
}

/** agent.readAloud.provider / agent.voice.provider: a program of the person's own. */
export const OWN_COMMAND = "command";
/** agent.readAloud.provider: this computer's own voices (also what empty means). */
export const SYSTEM_VOICE = "system";

/** An address on this computer: nothing said leaves it. */
const LOCAL_ADDRESS = /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?(\/|$)/i;

export type SpeakRoute<P> =
  | { kind: "system"; voice: string }
  | { kind: "provider"; provider: P; model: string; voice: string }
  | { kind: "command"; command: string }
  /** Chosen but not usable as set: `why` says what is missing. */
  | { kind: "setup"; why: string };

/**
 * What reads aloud. `chosen` is agent.readAloud.provider: "" or "system" this computer's voices
 * (nothing to set up), "command" the program in agent.readAloud.command, the address of a
 * server on this computer (http://127.0.0.1:8880/v1: no provider entry needed, D506), else a
 * provider's id
 * (any server with an OpenAI-compatible /audio/speech: its `model` and `voice` are required
 * unless the service is one whose defaults are known).
 */
export function speakRoute<P extends SpeakProvider>(opts: {
  chosen: string;
  providers: readonly P[];
  model: string;
  voice: string;
  command: string;
  /** A provider for a server on this computer, from its address. */
  local?: (baseUrl: string) => P;
}): SpeakRoute<P> {
  const chosen = opts.chosen.trim();
  if (!chosen || chosen === SYSTEM_VOICE) return { kind: "system", voice: opts.voice.trim() };
  if (chosen === OWN_COMMAND) {
    const command = opts.command.trim();
    return command
      ? { kind: "command", command }
      : { kind: "setup", why: "agent.readAloud.command is empty: name the program that speaks." };
  }
  if (/^https?:\/\//i.test(chosen)) {
    if (!LOCAL_ADDRESS.test(chosen) || !opts.local)
      return {
        kind: "setup",
        why: "Only a server on this computer can be named by its address (http://127.0.0.1:<port>/v1); another one goes in agent.providers.",
      };
    const voice = opts.voice.trim();
    if (!voice)
      return { kind: "setup", why: "Set agent.readAloud.voice: one of the server's voices." };
    return {
      kind: "provider",
      provider: opts.local(chosen.replace(/\/+$/, "")),
      // Local servers mostly have one model and ignore the name.
      model: opts.model.trim() || "tts-1",
      voice,
    };
  }
  const provider = opts.providers.find((p) => p.id === chosen);
  if (!provider) return { kind: "setup", why: `There is no provider "${chosen}".` };
  if (provider.kind === "anthropic" || provider.kind === "ollama")
    return { kind: "setup", why: `${chosen} has no text-to-speech endpoint.` };
  const known = KNOWN.find((k) => k.host.test(hostOf(provider.baseUrl)));
  const model = opts.model.trim() || known?.model || "";
  const voice = opts.voice.trim() || known?.voice || "";
  if (!model)
    return { kind: "setup", why: `Set agent.readAloud.model: ${chosen}'s text-to-speech model.` };
  if (!voice)
    return { kind: "setup", why: `Set agent.readAloud.voice: one of ${chosen}'s voices.` };
  return { kind: "provider", provider, model, voice };
}

/**
 * An answer as it is said: the words without their Markdown. Code blocks are named, not read
 * (nobody wants forty lines of braces); links keep their text, tables their cells.
 */
export function speechText(markdown: string): string {
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  const out: string[] = [];
  let fence: string | null = null;
  for (const raw of lines) {
    const open = /^\s*(`{3,}|~{3,})/.exec(raw);
    if (fence) {
      if (open?.[1]?.startsWith(fence)) fence = null;
      continue;
    }
    if (open?.[1]) {
      fence = open[1];
      out.push("(code block)", "");
      continue;
    }
    let line = raw;
    // A table's rule, a horizontal rule.
    if (
      /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/.test(line) ||
      /^\s*([-*_]\s*){3,}$/.test(line)
    ) {
      out.push("");
      continue;
    }
    line = line
      .replace(/^\s{0,3}#{1,6}\s+/, "")
      .replace(/^\s*>+\s?/, "")
      .replace(/^\s*([-*+]|\d+[.)])\s+(\[[ xX]\]\s+)?/, "")
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
      .replace(/<https?:\/\/[^>\s]+>/g, "link")
      .replace(/https?:\/\/\S+/g, "link")
      .replace(/<\/?[a-zA-Z][^>]*>/g, "")
      .replace(/`([^`]+)`/g, "$1")
      .replace(/(\*\*|__)(.+?)\1/g, "$2")
      .replace(/(^|[\s(])([*_])(?=\S)(.+?)\2(?=[\s).,;:!?]|$)/g, "$1$3")
      .replace(/~~(.+?)~~/g, "$1");
    if (/^\s*\|.*\|\s*$/.test(line))
      line = line
        .trim()
        .replace(/^\||\|$/g, "")
        .split("|")
        .map((cell) => cell.trim())
        .filter(Boolean)
        .join(", ");
    const text = line.replace(/\s+/g, " ").trim();
    // A heading or a list item is a sentence of its own to the voice.
    const ends =
      text &&
      raw !== line &&
      !/[.!?:;,…]$/.test(text) &&
      /^\s*(#{1,6}\s|[-*+]\s|\d+[.)]\s)/.test(raw);
    out.push(ends ? `${text}.` : text);
  }
  return out
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * The text in pieces of at most `max` characters, cut at paragraphs, then sentences, then
 * commas, then words: a voice starts sooner on a short piece, and services cap a request.
 */
export function speechChunks(text: string, max: number): string[] {
  const limit = Math.max(40, Math.floor(max));
  const chunks: string[] = [];
  let current = "";
  const push = (piece: string) => {
    const part = piece.trim();
    if (!part) return;
    if (!current) current = part;
    else if (current.length + 1 + part.length <= limit) current = `${current} ${part}`;
    else {
      chunks.push(current);
      current = part;
    }
  };
  const split = (piece: string, level: number) => {
    if (piece.length <= limit) {
      push(piece);
      return;
    }
    const cuts = [/(?<=[.!?…])\s+/u, /(?<=[,;:])\s+/u, /\s+/u];
    const cut = cuts[level];
    if (!cut) {
      // One unbroken run longer than a piece: by length.
      for (let i = 0; i < piece.length; i += limit) push(piece.slice(i, i + limit));
      return;
    }
    for (const part of piece.split(cut)) split(part, level + 1);
  };
  for (const paragraph of text.split(/\n{2,}/)) {
    split(paragraph.replace(/\n/g, " "), 0);
    // A paragraph ends a piece once it is half full: the pause falls where one belongs.
    if (current.length >= limit / 2) {
      chunks.push(current);
      current = "";
    }
  }
  if (current) chunks.push(current);
  return chunks;
}

/**
 * The text in pieces for a voice that takes a moment per request (D505): a short first piece,
 * a sentence or two of at most `first` characters, so speaking starts soon; the rest in pieces
 * of at most `rest`, made while the first ones play.
 */
export function speechPieces(text: string, first: number, rest: number): string[] {
  const small = speechChunks(text, first);
  const head = small[0];
  if (head === undefined) return [];
  return [head, ...speechChunks(small.slice(1).join(" "), rest)];
}

/**
 * A command line with `{file}` replaced by the quoted path (appended when the template has no
 * `{file}`), for the shell commands run in (PowerShell on Windows, sh elsewhere).
 */
export function commandWithFile(template: string, file: string, windows: boolean): string {
  const quoted = windows ? `'${file.replace(/'/g, "''")}'` : `'${file.replace(/'/g, "'\\''")}'`;
  return template.includes("{file}")
    ? template.split("{file}").join(quoted)
    : `${template.trim()} ${quoted}`;
}

/**
 * Dictation's replacements (agent.voice.replacements): what was heard → what is written
 * ("jason" → "JSON"), whole words, case ignored, longest first.
 */
export function applyReplacements(text: string, replacements: unknown): string {
  if (!replacements || typeof replacements !== "object" || Array.isArray(replacements)) return text;
  const pairs = Object.entries(replacements as Record<string, unknown>)
    .filter((e): e is [string, string] => typeof e[1] === "string" && e[0].trim().length > 0)
    .sort((a, b) => b[0].length - a[0].length);
  let out = text;
  for (const [heard, written] of pairs) {
    const escaped = heard
      .trim()
      .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
      .replace(/\s+/g, "\\s+");
    out = out.replace(
      new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, "giu"),
      () => written,
    );
  }
  return out;
}
