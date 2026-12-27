// A doc as a web page of its own (Export): plain HTML that reads well anywhere, with no script
// and no color of its own, so the reader's browser decides light or dark.
import { parseInline } from "./markdown";
import { type Block, type Doc, type DocTab, itemNumber } from "./model";

const esc = (text: string): string =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Only links a page may follow: no script addresses. */
const safeHref = (href: string): string =>
  /^(https?:|mailto:|#|\.{0,2}\/)/i.test(href) ? href : "#";

function inlineHtml(text: string): string {
  return parseInline(text)
    .map((t) => {
      switch (t.type) {
        case "bold":
          return `<strong>${esc(t.text)}</strong>`;
        case "italic":
          return `<em>${esc(t.text)}</em>`;
        case "strike":
          return `<s>${esc(t.text)}</s>`;
        case "code":
          return `<code>${esc(t.text)}</code>`;
        case "link":
          return `<a href="${esc(safeHref(t.href))}">${esc(t.text)}</a>`;
        case "date":
          return `<time>${esc(t.value)}</time>`;
        case "choice":
          return `<span>${esc(t.value)}</span>`;
        case "note":
          return `<sup><a href="#note-${t.number}">${t.number}</a></sup>`;
        default:
          return esc(t.text);
      }
    })
    .join("");
}

function blockHtml(b: Block, blocks: readonly Block[], index: number): string {
  const pad = b.indent ? ` style="margin-left:${b.indent * 1.5}em"` : "";
  switch (b.kind) {
    case "heading": {
      const level = Math.min(4, (b.level ?? 1) + 1);
      return `<h${level}>${inlineHtml(b.text)}</h${level}>`;
    }
    case "bullet":
      return `<p${pad}>&bull; ${inlineHtml(b.text)}</p>`;
    case "numbered":
      return `<p${pad}>${itemNumber(blocks, index)}. ${inlineHtml(b.text)}</p>`;
    case "check":
      return `<p${pad}><input type="checkbox" disabled${b.checked ? " checked" : ""}> ${inlineHtml(b.text)}</p>`;
    case "toggle":
      return `<details${b.open ? " open" : ""}><summary>${inlineHtml(b.text)}</summary><p>${esc(b.body ?? "")}</p></details>`;
    case "quote":
      return `<blockquote>${inlineHtml(b.text)}</blockquote>`;
    case "code":
      return `<pre><code>${esc(b.text)}</code></pre>`;
    case "divider":
      return "<hr>";
    case "toc":
      return "";
    case "image":
      return `<figure><img src="${esc(b.src ?? "")}" alt="${esc(b.text)}" style="max-width:100%"><figcaption>${esc(b.text)}</figcaption></figure>`;
    case "video":
      return `<figure><video src="${esc(b.src ?? "")}" controls style="max-width:100%"></video><figcaption>${esc(b.text)}</figcaption></figure>`;
    case "footnote":
      return `<p id="note-${b.note ?? 1}"><small>${b.note ?? 1}. ${inlineHtml(b.text)}</small></p>`;
    case "pending":
      return "";
    case "table": {
      const rows = (b.rows ?? []).map(
        (cells, r) =>
          `<tr>${cells.map((c) => (r === 0 ? `<th>${esc(c)}</th>` : `<td>${esc(c)}</td>`)).join("")}</tr>`,
      );
      return `<table border="1" cellpadding="6" style="border-collapse:collapse">${rows.join("")}</table>`;
    }
    default:
      return `<p>${inlineHtml(b.text)}</p>`;
  }
}

function tabHtml(tab: DocTab): string {
  // The doc as accepted so far: what is only suggested to be added stays out.
  const blocks = tab.blocks.filter((b) => b.suggestion?.kind !== "insert");
  return blocks
    .map((b, i) => blockHtml(b, blocks, i))
    .filter(Boolean)
    .join("\n");
}

export function docHtml(doc: Doc): string {
  const many = doc.tabs.length > 1;
  const body = doc.tabs
    .map((t) => (many ? `<h2>${esc(t.title)}</h2>\n` : "") + tabHtml(t))
    .join("\n");
  const font = doc.font === "serif" ? "Georgia, serif" : "system-ui, sans-serif";
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>${esc(doc.title)}</title>
<style>body{font:17px/1.6 ${font};max-width:720px;margin:48px auto;padding:0 20px}pre{overflow:auto}</style>
</head>
<body>
<h1>${esc(doc.title)}</h1>
${body}
</body>
</html>
`;
}
