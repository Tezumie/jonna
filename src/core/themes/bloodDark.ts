// Blood Dark (D546): a built-in color theme with the colors of the Blood language's website
// (blood-lang.org), where its code samples set the look: near-black surfaces, red keywords and
// accent, white function names, warm gray types, sand strings and numbers, dim punctuation.
// It is Claude Dark with its palette swapped, so every part of the IDE that theme colors has a
// color here too; what the swap can't say (the terminal's colors, `true` and `false` in red)
// is set below.
import { CLAUDE_DARK } from "./claudeDark";

const red = "#dc1f3a";
const redBright = "#ff4258";
const sand = "#d1bc8c";
const text = "#e3e1dd";
const warmGray = "#a8a195";
const dim = "#686868";

/** Claude Dark's colors → this theme's. Keys are lower case, without an alpha part. */
const SWAP: Record<string, string> = {
  // Surfaces, borders.
  // Pages are the darker of the two, the side bar a step lighter, as in Claude Dark.
  "#191919": "#090909",
  "#1f1f1f": "#0c0c0c",
  "#252525": "#141414",
  "#262626": "#161616",
  "#2a2a2a": "#1a1a1a",
  "#2c2c2c": "#1a1a1a",
  "#303030": "#1f1f1f",
  "#333333": "#242424",
  "#353535": "#222222",
  "#3b3b3b": "#2a2a2a",
  "#3c3c3c": "#2a2a2a",
  "#404040": "#333333",
  "#454545": "#383838",
  // Text.
  "#e5e5e5": text,
  "#e5ecee": text,
  // Dimmed text in the IDE's own parts stays a plain gray: the warm gray is for code.
  "#a1a1a1": "#9c9c9c",
  "#7a7a7a": "#767676",
  "#6e6e6e": "#5c5c5c",
  // The accent, links, selection, find matches.
  "#257de0": red,
  "#1f6cc4": "#b81930",
  "#57a4e9": redBright,
  "#7ab8f0": "#ff7a8a",
  "#3e4a5c": "#4a1a22",
  "#2f3640": "#2a1418",
  "#d97757": sand,
  // Syntax.
  "#cb7bf3": red,
  "#6cb8fe": "#ffffff",
  "#f9ad5e": warmGray,
  "#f5ab5b": text,
  "#9ae960": sand,
  "#4fe8e8": sand,
  "#f37b80": text,
  "#808898": "#6f6b64",
  "#d1d7d9": dim,
  "#eaeced": warmGray,
  // Brackets by depth.
  "#fad015": sand,
  "#d36fd8": redBright,
  "#3aa0ff": warmGray,
};

/** `value` with each color SWAP names replaced; an alpha part (#rrggbbaa) is kept. */
function swapped<T>(value: T): T {
  const json = JSON.stringify(value).replace(/#[0-9a-fA-F]{6}/g, (hex) => {
    return SWAP[hex.toLowerCase()] ?? hex;
  });
  return JSON.parse(json) as T;
}

const base = swapped(CLAUDE_DARK);

export const BLOOD_DARK = {
  ...base,
  name: "Blood Dark",
  colors: {
    ...base.colors,
    // Braces are dim on the website: the first depth is, deeper ones take sand and red.
    "editorBracketHighlight.foreground1": "#8a857c",
    "editorBracketHighlight.foreground2": sand,
    "editorBracketHighlight.foreground3": redBright,
    // A terminal's colors keep their meaning (green stays green), muted to sit with the rest.
    "terminal.ansiBlack": "#141414",
    "terminal.ansiRed": red,
    "terminal.ansiGreen": "#9bb47f",
    "terminal.ansiYellow": sand,
    "terminal.ansiBlue": "#7f9fc4",
    "terminal.ansiMagenta": "#c48aa8",
    "terminal.ansiCyan": "#7fb4ae",
    "terminal.ansiWhite": "#cfccc6",
    "terminal.ansiBrightBlack": "#767676",
    "terminal.ansiBrightRed": redBright,
    "terminal.ansiBrightGreen": "#b9d19c",
    "terminal.ansiBrightYellow": "#e6d5ad",
    "terminal.ansiBrightBlue": "#a3bedd",
    "terminal.ansiBrightMagenta": "#dba9c3",
    "terminal.ansiBrightCyan": "#a3d1cb",
    "terminal.ansiBrightWhite": "#f2f0ec",
  },
  tokenColors: [
    ...base.tokenColors,
    // As the website draws them: `true`, `false` and `self` in the keywords' red, a doc
    // comment a little brighter than a comment, an attribute (`@derive`) in warm gray.
    {
      scope: ["constant.language", "variable.language"],
      settings: { foreground: red },
    },
    { scope: ["comment.line.documentation"], settings: { foreground: "#8a857c" } },
    {
      scope: ["entity.name.attribute", "punctuation.definition.annotation"],
      settings: { foreground: warmGray },
    },
    { scope: ["constant.character.escape"], settings: { foreground: redBright } },
  ],
};
