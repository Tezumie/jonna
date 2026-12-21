// A tool's output colored when it is JSON (D509): tokens for the step's well in the chat.
// DOM-free and lenient: output cut off mid-value still gets its colors, anything that doesn't
// look like JSON is left as it is.

export type OutputTokenKind = "key" | "string" | "number" | "literal" | "punct" | "plain";

export interface OutputToken {
  kind: OutputTokenKind;
  text: string;
}

/** Past this, coloring costs more than it helps: the output is shown plain. */
const MAX_COLORED = 60_000;

const TOKEN =
  /("(?:[^"\\\n]|\\.)*"?)(\s*:)?|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)|\b(true|false|null)\b|([{}[\],:])/g;

/** `text` as JSON tokens, or null when it isn't JSON (or is too long to color). */
export function jsonTokens(text: string): OutputToken[] | null {
  if (text.length > MAX_COLORED) return null;
  const start = text.trimStart();
  if (!/^[{[]\s*(["{[\]}\d\n-]|true|false|null|$)/.test(start)) return null;
  const out: OutputToken[] = [];
  const push = (kind: OutputTokenKind, piece: string) => {
    if (!piece) return;
    const last = out[out.length - 1];
    if (last && last.kind === kind) last.text += piece;
    else out.push({ kind, text: piece });
  };
  let at = 0;
  let words = 0;
  for (const m of text.matchAll(TOKEN)) {
    const index = m.index;
    const between = text.slice(at, index);
    // Words outside strings: this is a log that merely starts with a bracket, not JSON.
    if (/[A-Za-z_]/.test(between) && ++words > 3) return null;
    push("plain", between);
    if (m[1] !== undefined) {
      push(m[2] ? "key" : "string", m[1]);
      if (m[2]) push("punct", m[2]);
    } else if (m[3] !== undefined) push("number", m[3]);
    else if (m[4] !== undefined) push("literal", m[4]);
    else if (m[5] !== undefined) push("punct", m[5]);
    at = index + m[0].length;
  }
  push("plain", text.slice(at));
  return out;
}
