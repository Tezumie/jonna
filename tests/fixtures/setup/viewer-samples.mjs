// `node viewer-samples.mjs [folder]`: writes one small file of each kind the viewers of D472 open
// (PDF, Word, Excel, PowerPoint, OpenDocument, tar.gz, SQLite, Parquet, TIFF, glTF, STL, OBJ,
// Mermaid, draw.io, Excalidraw, JSON, JSON Lines) into `folder` (default: samples). Nothing here
// needs a package: the ZIPs, the PDF, the TIFF and the GLB are written by hand.
import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateRawSync, gzipSync } from "node:zlib";

const out = process.argv[2] ?? "samples";
mkdirSync(out, { recursive: true });
const here = dirname(fileURLToPath(import.meta.url));
const save = (name, data) => writeFileSync(join(out, name), data);

// ---- ZIP (deflate) ----
const CRC = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(bytes) {
  let c = 0xffffffff;
  for (const b of bytes) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function zip(files) {
  const parts = [];
  const central = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const raw = Buffer.from(text, "utf8");
    const packed = deflateRawSync(raw);
    const nameBytes = Buffer.from(name, "utf8");
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(0x58210000, 10); // 2024-01-01 00:00
    local.writeUInt32LE(crc32(raw), 14);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    parts.push(local, nameBytes, packed);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(20, 4);
    entry.writeUInt16LE(20, 6);
    local.copy(entry, 8, 6, 30);
    entry.writeUInt32LE(offset, 42);
    central.push(entry, nameBytes);
    offset += 30 + nameBytes.length + packed.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, directory, end]);
}

// ---- Word ----
const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
save(
  "report.docx",
  zip({
    "[Content_Types].xml":
      '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>',
    "word/document.xml": `<?xml version="1.0"?><w:document ${W}><w:body>
<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Quarterly report</w:t></w:r></w:p>
<w:p><w:r><w:t xml:space="preserve">Sales rose by </w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t>twelve percent</w:t></w:r><w:r><w:t xml:space="preserve"> in the north region.</w:t></w:r></w:p>
<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/></w:numPr></w:pPr><w:r><w:t>First point</w:t></w:r></w:p>
<w:p><w:pPr><w:numPr><w:ilvl w:val="1"/></w:numPr></w:pPr><w:r><w:t>A nested point</w:t></w:r></w:p>
<w:tbl><w:tr><w:tc><w:p><w:r><w:t>Region</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Total</w:t></w:r></w:p></w:tc></w:tr>
<w:tr><w:tc><w:p><w:r><w:t>North</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>4200</w:t></w:r></w:p></w:tc></w:tr></w:tbl>
</w:body></w:document>`,
  }),
);

// ---- Excel ----
const S = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"';
const R = 'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
let sheetRows =
  '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>2</v></c></row>';
for (let i = 2; i <= 451; i++)
  sheetRows += `<row r="${i}"><c r="A${i}" t="inlineStr"><is><t>Order ${i - 1}</t></is></c><c r="B${i}"><v>${(i * 3.25).toFixed(2)}</v></c><c r="C${i}" s="1"><v>${45000 + i}</v></c></row>`;
save(
  "orders.xlsx",
  zip({
    "[Content_Types].xml":
      '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>',
    "xl/workbook.xml": `<?xml version="1.0"?><workbook ${S} ${R}><sheets><sheet name="Orders" sheetId="1" r:id="rId1"/><sheet name="Notes" sheetId="2" r:id="rId2"/></sheets></workbook>`,
    "xl/_rels/workbook.xml.rels":
      '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="x" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="x" Target="worksheets/sheet2.xml"/></Relationships>',
    "xl/sharedStrings.xml": `<?xml version="1.0"?><sst ${S}><si><t>Order</t></si><si><t>Amount</t></si><si><t>Placed</t></si><si><t>Remember the audit</t></si></sst>`,
    "xl/styles.xml": `<?xml version="1.0"?><styleSheet ${S}><cellXfs count="2"><xf numFmtId="0"/><xf numFmtId="14"/></cellXfs></styleSheet>`,
    "xl/worksheets/sheet1.xml": `<?xml version="1.0"?><worksheet ${S}><sheetData>${sheetRows}</sheetData></worksheet>`,
    "xl/worksheets/sheet2.xml": `<?xml version="1.0"?><worksheet ${S}><sheetData><row r="2"><c r="B2" t="s"><v>3</v></c></row></sheetData></worksheet>`,
  }),
);

// ---- PowerPoint ----
const P =
  'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"';
const slide = (title, lines) =>
  `<?xml version="1.0"?><p:sld ${P}><p:cSld><p:spTree><p:sp><p:nvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>${title}</a:t></a:r></a:p></p:txBody></p:sp><p:sp><p:nvSpPr><p:nvPr><p:ph type="body"/></p:nvPr></p:nvSpPr><p:txBody>${lines.map((l) => `<a:p><a:r><a:t>${l}</a:t></a:r></a:p>`).join("")}</p:txBody></p:sp></p:spTree></p:cSld></p:sld>`;
save(
  "pitch.pptx",
  zip({
    "[Content_Types].xml":
      '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>',
    "ppt/slides/slide1.xml": slide("Launch plan", ["Ship in spring", "Two regions first"]),
    "ppt/slides/slide2.xml": slide("Budget", ["Under the forecast"]),
  }),
);

// ---- OpenDocument text ----
save(
  "letter.odt",
  zip({
    mimetype: "application/vnd.oasis.opendocument.text",
    "content.xml":
      '<?xml version="1.0"?><office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"><office:body><office:text><text:h text:outline-level="1">A letter</text:h><text:p>Dear reader,<text:line-break/>thank you for the lighthouse photos.</text:p><text:list><text:list-item><text:p>One item</text:p></text:list-item></text:list></office:text></office:body></office:document-content>',
  }),
);

// ---- tar.gz ----
function tar(files) {
  const blocks = [];
  for (const [name, text] of Object.entries(files)) {
    const data = Buffer.from(text, "utf8");
    const header = Buffer.alloc(512);
    header.write(name, 0, "utf8");
    header.write("0000644\0", 100);
    header.write("0000000\0", 108);
    header.write("0000000\0", 116);
    header.write(`${data.length.toString(8).padStart(11, "0")}\0`, 124);
    header.write("14542011000\0", 136);
    header.write("        ", 148);
    header.write("0", 156);
    header.write("ustar\0", 257);
    header.write("00", 263);
    let sum = 0;
    for (const b of header) sum += b;
    header.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148);
    blocks.push(header, data, Buffer.alloc((512 - (data.length % 512)) % 512));
  }
  blocks.push(Buffer.alloc(1024));
  return Buffer.concat(blocks);
}
save(
  "bundle.tar.gz",
  gzipSync(
    tar({
      "bundle/readme.txt": "packed text\n",
      "bundle/src/main.c": "int main(void) { return 0; }\n",
    }),
  ),
);

// ---- PDF: three pages of text, with an outline ----
function pdf(pages) {
  const objects = [];
  const add = (body) => objects.push(body) && objects.length;
  const catalog = add("");
  const tree = add("");
  const font = add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  const ids = pages.map((lines) => {
    const stream = `BT /F1 20 Tf 72 720 Td 26 TL ${lines.map((l) => `(${l}) Tj T*`).join(" ")} ET`;
    const content = add(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
    return add(
      `<< /Type /Page /Parent ${tree} 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${font} 0 R >> >> /Contents ${content} 0 R >>`,
    );
  });
  const outlines = add("");
  const item = add(`<< /Title (Second page) /Parent ${outlines} 0 R /Dest [${ids[1]} 0 R /Fit] >>`);
  objects[outlines - 1] = `<< /Type /Outlines /First ${item} 0 R /Last ${item} 0 R /Count 1 >>`;
  objects[tree - 1] =
    `<< /Type /Pages /Kids [${ids.map((i) => `${i} 0 R`).join(" ")}] /Count ${ids.length} >>`;
  objects[catalog - 1] = `<< /Type /Catalog /Pages ${tree} 0 R /Outlines ${outlines} 0 R >>`;
  let text = "%PDF-1.4\n";
  const offsets = objects.map((body, i) => {
    const at = text.length;
    text += `${i + 1} 0 obj\n${body}\nendobj\n`;
    return at;
  });
  const xref = text.length;
  text += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
  text += `trailer\n<< /Size ${objects.length + 1} /Root ${catalog} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(text, "latin1");
}
save(
  "manual.pdf",
  pdf([
    ["The lighthouse manual", "Page one of three"],
    ["Second page", "The lamp turns every ten seconds"],
    ["Third page", "Keep the lens clean"],
  ]),
);

// ---- TIFF: 32 x 32, uncompressed RGB, a color ramp ----
{
  const w = 32;
  const h = 32;
  const pixels = Buffer.alloc(w * h * 3);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) pixels.set([x * 8, y * 8, 128], (y * w + x) * 3);
  const entries = [
    [256, 3, 1, w],
    [257, 3, 1, h],
    [258, 3, 3, 0], // offset set below
    [259, 3, 1, 1],
    [262, 3, 1, 2],
    [273, 4, 1, 0],
    [277, 3, 1, 3],
    [278, 3, 1, h],
    [279, 4, 1, pixels.length],
  ];
  const ifdAt = 8;
  const bitsAt = ifdAt + 2 + entries.length * 12 + 4;
  const dataAt = bitsAt + 6;
  entries[2][3] = bitsAt;
  entries[5][3] = dataAt;
  const head = Buffer.alloc(dataAt);
  head.write("II", 0, "ascii");
  head.writeUInt16LE(42, 2);
  head.writeUInt32LE(ifdAt, 4);
  head.writeUInt16LE(entries.length, ifdAt);
  entries.forEach(([tag, type, count, value], i) => {
    const at = ifdAt + 2 + i * 12;
    head.writeUInt16LE(tag, at);
    head.writeUInt16LE(type, at + 2);
    head.writeUInt32LE(count, at + 4);
    if (type === 3 && count === 1) head.writeUInt16LE(value, at + 8);
    else head.writeUInt32LE(value, at + 8);
  });
  for (let i = 0; i < 3; i++) head.writeUInt16LE(8, bitsAt + i * 2);
  save("ramp.tiff", Buffer.concat([head, pixels]));
}

// ---- 3D: a GLB triangle, an ASCII STL, a Wavefront OBJ ----
{
  const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
  const bin = Buffer.from(positions.buffer);
  let json = JSON.stringify({
    asset: { version: "2.0" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    buffers: [{ byteLength: bin.length }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: bin.length }],
    accessors: [
      {
        bufferView: 0,
        componentType: 5126,
        count: 3,
        type: "VEC3",
        min: [0, 0, 0],
        max: [1, 1, 0],
      },
    ],
  });
  while (json.length % 4) json += " ";
  const head = Buffer.alloc(20);
  head.writeUInt32LE(0x46546c67, 0);
  head.writeUInt32LE(2, 4);
  head.writeUInt32LE(12 + 8 + json.length + 8 + bin.length, 8);
  head.writeUInt32LE(json.length, 12);
  head.writeUInt32LE(0x4e4f534a, 16);
  const binHead = Buffer.alloc(8);
  binHead.writeUInt32LE(bin.length, 0);
  binHead.writeUInt32LE(0x004e4942, 4);
  save("triangle.glb", Buffer.concat([head, Buffer.from(json, "utf8"), binHead, bin]));
}
save(
  "wedge.stl",
  "solid wedge\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 1 0 0\nvertex 0 1 0\nendloop\nendfacet\nfacet normal 0 1 0\nouter loop\nvertex 0 0 0\nvertex 0 0 1\nvertex 1 0 0\nendloop\nendfacet\nendsolid wedge\n",
);
save("square.obj", "# a square\nv 0 0 0\nv 1 0 0\nv 1 1 0\nv 0 1 0\nf 1 2 3 4\n");

// ---- Diagrams ----
save("flow.mmd", "flowchart LR\n  Draft --> Review\n  Review --> Publish\n");
save(
  "plan.drawio",
  '<mxfile><diagram id="a" name="Overview"><mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/><mxCell id="2" value="Harbor" style="rounded=1;whiteSpace=wrap;" vertex="1" parent="1"><mxGeometry x="40" y="40" width="120" height="60" as="geometry"/></mxCell><mxCell id="3" value="Lighthouse" style="ellipse;" vertex="1" parent="1"><mxGeometry x="260" y="40" width="120" height="60" as="geometry"/></mxCell><mxCell id="4" value="signals" edge="1" source="2" target="3" parent="1"><mxGeometry relative="1" as="geometry"/></mxCell></root></mxGraphModel></diagram><diagram id="b" name="Details"><mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/><mxCell id="2" value="Lamp room" vertex="1" parent="1"><mxGeometry x="40" y="40" width="140" height="60" as="geometry"/></mxCell></root></mxGraphModel></diagram></mxfile>\n',
);
save(
  "sketch.excalidraw",
  `${JSON.stringify(
    {
      type: "excalidraw",
      version: 2,
      elements: [
        {
          id: "r",
          type: "rectangle",
          x: 20,
          y: 20,
          width: 180,
          height: 90,
          angle: 0,
          strokeColor: "#1e1e1e",
          backgroundColor: "transparent",
          fillStyle: "solid",
          strokeWidth: 2,
          roughness: 1,
          opacity: 100,
          seed: 7,
          isDeleted: false,
        },
        {
          id: "t",
          type: "text",
          x: 44,
          y: 52,
          width: 130,
          height: 25,
          angle: 0,
          strokeColor: "#1e1e1e",
          backgroundColor: "transparent",
          fillStyle: "solid",
          strokeWidth: 1,
          roughness: 1,
          opacity: 100,
          seed: 8,
          isDeleted: false,
          text: "Tide table",
          fontSize: 20,
          fontFamily: 1,
          textAlign: "left",
          verticalAlign: "top",
        },
      ],
      appState: { viewBackgroundColor: "#ffffff" },
      files: {},
    },
    null,
    2,
  )}\n`,
);

// ---- JSON ----
save(
  "catalog.json",
  `${JSON.stringify(
    {
      shop: "Harbor books",
      open: true,
      items: Array.from({ length: 1200 }, (_, i) => ({
        id: i + 1,
        title: `Book ${i + 1}`,
        price: 5 + (i % 40),
        tags: i === 700 ? ["rare", "needle-in-haystack"] : ["paper"],
      })),
    },
    null,
    2,
  )}\n`,
);
save("events.jsonl", '{"event":"open","at":1}\n{"event":"close","at":2}\nnot json here\n');

// ---- What needs more than this file ----
copyFileSync(join(here, "viewer-samples", "sample.parquet"), join(out, "sample.parquet"));
try {
  // Node 22.5 and later; older ones go without the database sample.
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(join(out, "shop.sqlite"));
  db.exec(
    "CREATE TABLE books (id INTEGER PRIMARY KEY, title TEXT NOT NULL, price REAL, cover BLOB); CREATE TABLE authors (id INTEGER PRIMARY KEY, name TEXT); CREATE VIEW cheap AS SELECT title FROM books WHERE price < 10;",
  );
  const insert = db.prepare("INSERT INTO books (title, price, cover) VALUES (?, ?, ?)");
  db.exec("BEGIN");
  for (let i = 1; i <= 450; i++)
    insert.run(`Book ${i}`, 5 + (i % 40), i === 1 ? new Uint8Array([1, 2, 3]) : null);
  db.exec("COMMIT");
  db.prepare("INSERT INTO authors (name) VALUES (?)").run("Ada Marsh");
  db.close();
  console.log("wrote the database sample");
} catch (err) {
  console.log(`no database sample: ${err instanceof Error ? err.message : err}`);
}
console.log(`wrote the viewer samples to ${out}`);
