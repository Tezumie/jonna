# extensions/viewers

Special views for file types, beside the text editor (D78). Each is a dock view taking
`{ path }`, registered in `services.viewers` (`ViewerRegistry`, `src/workbench/services.ts`):

| Viewer | View type | Files | Opens |
|---|---|---|---|
| Image preview | `image` | .png .jpg .jpeg .gif .webp .bmp .ico .avif .apng .jfif; decoded by the backend (D472): .tif .tiff .tga .dds .hdr .qoi .ppm…, .psd .psb, .heic .heif (Windows), camera raw (.cr2 .nef .arw .dng…: the embedded preview) | by default (`editor.openFile` sends images here) |
| Markdown preview | `markdownPreview` | .md .markdown .mdx | from the editor: "Open preview" (in place, Ctrl/Cmd+Shift+V) and "Open preview to the side" (Ctrl/Cmd+K V) tab actions |
| SVG preview | `svgPreview` | .svg | the same |
| Hex viewer | `hexView` | .pyc .class .wasm .exe .dll .so .o .bin … | by default; any file via "Reopen with… → Hex viewer" and the editor's "binary file" notice |
| Media player | `media` | .mp3 .wav .ogg .m4a .flac .weba .aiff … .mp4 .webm .mov .mkv; and what the system's player may not play (.avi .wmv .flv .mpg .wma .mid), which says so | by default |
| Table preview | `csvPreview` | .csv .tsv | from the editor, like Markdown's |
| Font preview | `fontPreview` | .ttf .otf .woff .woff2 | by default |
| Notebook | `notebook` | .ipynb | by default; edited and run there (`editor/notebook`, D188) |
| Archive contents | `archive` | .zip .jar .war .vsix .whl .nupkg .epub .apk …, .tar .tgz .tar.gz .tar.bz2 .tar.xz .gz .bz2 .xz, .7z, .rar | by default; Office files via "Reopen with… → Archive contents" |
| PDF viewer | `pdfView` | .pdf | by default (D472) |
| 3D model viewer | `modelView` | .glb .gltf .obj .stl .ply | by default |
| Diagram preview | `diagramPreview` | .drawio .dio .excalidraw by default; .mmd .mermaid | from the editor, like Markdown's; the drawings' text via "Open source" |
| Database viewer | `databaseView` | .sqlite .sqlite3 .db .db3 .s3db .sl3 | by default |
| Parquet viewer | `parquetView` | .parquet | by default |
| Spreadsheet viewer | `sheetView` | .xlsx .xlsm | by default |
| Document preview | `documentView` | .docx .docm .pptx .pptm .odt .odp | by default |
| JSON tree | `jsonTree` | .json .jsonl .ndjson .geojson .har … | from the editor, like Markdown's |
| Search editor | `searchEditor` | .code-search | by default (registered by the search extension, D196) |

- `more.ts` / `formats.ts` (D118) — the hex dump (virtualised rows, files up to 50 MB), the media
  player (blob: URL; CSP `media-src blob:`) and the CSV table (RFC 4180 quotes, delimiter guessed,
  first 5000 rows, live as you type).
- `rich.ts` (D120) — the font preview and the archive contents.

- `image.ts` — `ImageCanvas`: checkerboard, fit until zoomed, wheel zoom around the pointer, drag
  to move, double-click for fit / actual size (D520; `wheelIntent.ts` tells a wheel from a
  touchpad, DOM-free, tested), size label. Images are read through IPC into blob: URLs (CSP allows `blob:` images only).
- `views.ts` — the three views. Previews read the open document's live text
  (`services.documents`, unsaved edits included) and re-render 150 ms after typing; the Markdown
  preview follows the editor's scroll, opens links (files in the editor, http(s) in the browser,
  `#anchors` in place), highlights code with the editor engine (each block patched in when it's
  colored, not a re-render: long documents have hundreds, D278) in `markdown.preview.fontFamily`,
  `fontSize` and `lineHeight` (D279) and shows workspace images, and
  https:// images (fetched by the backend's `remote_image`, public hosts only, shown as blob: URLs:
  `core/ipc/remoteImage.ts`, D210) unless `markdown.preview.remoteImages` is off (then their alt
  text). Double-click a block to jump to its source line. Scroll sync works both
  ways and the editor's cursor block is marked (D83); `.md` links open in the same preview.
  Raw HTML renders through the sanitizer (`ui/markdown/sanitize.ts`, D210), its images by the same
  rule as Markdown images; an image that can't load shows its alt text. No sticky headings (D210).
- `previewFind.ts` (DOM-free, tested) / `previewFindBar.ts` / `previewFindCommands.ts` — find in
  the Markdown preview (D210), VS Code's preview find: Ctrl/Cmd+F with the preview focused, match
  case / whole word / regex, "n of m", Enter / Shift+Enter and F3 / Shift+F3, Escape; matches are
  CSS highlights (the current one distinct), may span inline markup but not blocks, and a closed
  `<details>` opens to show one. Context keys `markdownPreviewFocus`, `markdownFindVisible`,
  `markdownFindInputFocus`; state `ide://markdownPreview` (the active preview's file and search).

**Commands:** `viewer.open`, `viewer.openPreview` (`toSide`), `viewer.openPreviewToSide`,
`viewer.togglePreview` (Ctrl/Cmd+Shift+V, D134: the file and its preview swap in the same tab; from
a preview whose file is open beside it, focuses the file),
`editor.reopenWith` (text editor or any viewer), `viewer.zoom`, `markdown.find` (`query`,
`caseSensitive`, `wholeWord`, `regex`, `focus`), `markdown.findNext`, `markdown.findPrevious`,
`markdown.closeFind` (each takes `path`, default the active preview). **Tab actions:** zoom out / in /
fit-or-100% on images and SVG previews, "Open source" on previews.

**D472 (more viewers).** All extend `FileView` (views.ts), which gives each: find
(`enableFind(body, scroller)`: the Markdown preview's bar and its `markdown.find*` commands, on
any view that shows text; `prepareFind()` lets a view draw what find should see), `viewerInfo()`
(what `ide://viewer` reports) and `viewerAction(action, value)` (what `viewer.action` runs; the
views' own buttons call `this.act(…)`, which runs that command).
- `more.ts` — media plays from disk: the backend's `media-file` scheme (`viewers/media.rs`)
  answers the player's Range requests, so size doesn't matter; where there's no such scheme (a
  remote window, the web build) it falls back to a blob: URL of at most 50 MB.
- `image.ts` — formats the webview can't draw come as a PNG / JPEG from `viewer_image_preview`.
- `rich.ts` — the archive list comes from `viewer_archive_list` (the file isn't read into the
  page), falling back to the in-page ZIP parser for remote files.
- `pdf.ts`, `pdfSource.ts`, `pdfParts.ts`, `pdfLayout.ts` (DOM-free, tested) — pdf.js (the legacy
  build, its worker at `dist/workers/pdf.worker.js`, its cMaps / fonts / decoders as chunks loaded
  on demand; nothing is fetched). Pages draw as they come into view; text selection, links, the
  outline, find over text layers, rotate, fit modes, a password prompt. Files over 16 MB are read
  in ranges (`fsIpc.readRange`).
- `model.ts`, `modelFormats.ts` (DOM-free, tested) — three.js, loaded when a model opens: orbit,
  wireframe, grid, animations; a .gltf's files are read through IPC; the WebGL context is
  released while the tab is hidden. A compiled `.obj` is sent to the hex viewer.
- `diagrams.ts`, `drawio.ts`, `excalidraw.ts`, `diagramSvg.ts`, `xml.ts` (the parsers DOM-free,
  tested) — Mermaid through the Markdown preview's renderer (`ui/markdown/visuals.ts`), draw.io
  and Excalidraw drawn here as SVG (the common shapes; not their apps' full fidelity), pan and
  zoom, live as the file is edited.
- `database.ts`, `tables.ts` — SQLite, read-only through the backend (`viewers/database.rs`):
  tables and views, rows a page at a time, sort by a column, one read-only query. `tables.ts` is
  the table and pager the data viewers share.
- `sheets.ts` — Parquet (hyparquet, reading only the pages shown, through `fsIpc.readRange`) and
  Excel workbooks (read here from their XML: values, dates, sheets; no formulas' text or styles).
- `documents.ts` — Word, PowerPoint and OpenDocument text as readable text with their structure,
  in the Markdown preview's typography. Not a layout engine, and the view says so.
- `jsonTree.ts` — a folding tree, rows made as their parent opens, live as the file is edited.
- `zipRead.ts` (DOM-free, tested) — reads entries of a ZIP (Office files).

**Commands (D472):** `viewer.action` (`path`, `action`, `value`: each viewer's actions are in its
description), `database.query`, `database.tables`, `archive.list`. **State:** `ide://viewer`.

A new viewer: register a dock view type taking `{ path }` and a `ViewerContribution`
(`kind: "default"` to open such files in it, `"preview"` to offer it from the editor), extend
`FileView`, and give it `viewerInfo` / `viewerAction`.
