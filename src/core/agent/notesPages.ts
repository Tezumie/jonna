// What the Memory and Instructions pages work out without the DOM (D553): a note's title from
// its file name, which file holds a project's instructions, a short "about" line. Tested.

/** A memory file's name as a title: "build-commands.md" → "Build commands". */
export function noteTitle(name: string): string {
  const words = name.replace(/\.md$/i, "").replace(/[-_]+/g, " ").trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : name;
}

/** The first line of a note that says something: no heading marks, no list dash, no front matter. */
export function noteAbout(text: string): string {
  let inFrontMatter = false;
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = (lines[i] ?? "").trim();
    if (i === 0 && line === "---") {
      inFrontMatter = true;
      continue;
    }
    if (inFrontMatter) {
      if (line === "---") inFrontMatter = false;
      continue;
    }
    const plain = line.replace(/^#+\s*/, "").replace(/^[-*]\s+/, "");
    if (plain) return plain.slice(0, 160);
  }
  return "";
}

/**
 * The file a project's instructions are edited in, from the names at its root: AGENTS.md when
 * it is there, else an existing CLAUDE.md (a project set up for Claude Code), else a new
 * AGENTS.md.
 */
export function instructionsFile(rootNames: readonly string[]): string {
  const find = (name: string) => rootNames.find((n) => n.toLowerCase() === name.toLowerCase());
  return find("AGENTS.md") ?? find("CLAUDE.md") ?? "AGENTS.md";
}

/** "2 min ago", "3 h ago", "5 d ago", or the date for older ones; "" without a time. */
export function savedAgo(mtimeMs: number | null, now = Date.now()): string {
  if (!mtimeMs) return "";
  const s = Math.max(0, Math.round((now - mtimeMs) / 1000));
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  if (s < 30 * 86400) return `${Math.floor(s / 86400)} d ago`;
  return new Date(mtimeMs).toISOString().slice(0, 10);
}
