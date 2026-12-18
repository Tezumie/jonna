// Where the PDF viewer (pdf.ts) gets pdf.js, its worker, its data files and the document's
// bytes from, under the window's content policy:
// - pdf.js (Apache-2.0) loads on first use, as its own chunk. Its `legacy` build is the one
//   bundled: the standard build calls platform functions only the newest engines have (it is
//   written for current Firefox and Chrome), and the IDE also runs in macOS's WKWebView and
//   Linux's WebKitGTK, which follow the system and can be years older than Windows' WebView2.
//   The legacy build carries those functions itself, for about 60 KB more.
// - The parser runs in a worker, `workers/pdf.worker.js` (build.mjs bundles pdf.js's worker as a
//   classic script, like the editor's workers), started by the viewer and handed to pdf.js as a
//   port, so pdf.js never loads a script by URL.
// - Neither the page nor a worker may fetch the app's own files (`connect-src`), so the data
//   pdf.js asks for at run time (character maps for CJK text, the Symbol and Dingbats fonts, the
//   JPEG 2000 and JBIG2 decoders) is imported as bytes, each file a chunk loaded when a document
//   needs it (`BundledBinaryData`).
// - The file is read through IPC: whole when small, else in ranges as pdf.js asks for them, so a
//   500 MB document opens without being loaded.
import { fsIpc } from "../../core/ipc/fs";

export type PdfJs = typeof import("pdfjs-dist/legacy/build/pdf.mjs");

/** Files up to this size are read in one go; larger ones in ranges, as pdf.js asks. */
export const WHOLE_FILE_BYTES = 16 * 1024 * 1024;
/** The unit pdf.js asks for ranges in (it joins neighbours into one read). */
export const RANGE_CHUNK_BYTES = 512 * 1024;
/** Beside the page, like the editor's workers (build.mjs `workerOptions`). */
export const PDF_WORKER_URL = "./workers/pdf.worker.js";

let pdfJsLoading: Promise<PdfJs> | null = null;
export function loadPdfJs(): Promise<PdfJs> {
  pdfJsLoading ??= import("pdfjs-dist/legacy/build/pdf.mjs").catch((err: unknown) => {
    // A failed load (a chunk that didn't arrive) is tried again by the next document.
    pdfJsLoading = null;
    throw err;
  });
  return pdfJsLoading;
}

/**
 * pdf.js's run-time data from the bundle, not from a URL: the worker asks the page (it's told
 * not to fetch), and the page imports the file's bytes as a chunk. Handed out as copies: the
 * bytes go to the worker, and a transferred buffer would leave the module's own one empty.
 */
export class BundledBinaryData {
  async fetch({ kind, filename }: { kind: string; filename: string }): Promise<Uint8Array> {
    const bytes = await this.load(kind, filename);
    if (!bytes) throw new Error(`Not bundled: ${filename}`);
    return bytes.slice();
  }

  private async load(kind: string, filename: string): Promise<Uint8Array | null> {
    if (kind === "cMapUrl") {
      // The name comes from the document: only a plain file name reaches the import.
      const name = /^([\w-]+)\.bcmap$/.exec(filename)?.[1];
      if (!name) return null;
      const loaded = (await import(`../../../node_modules/pdfjs-dist/cmaps/${name}.bcmap`)) as {
        default: Uint8Array;
      };
      return loaded.default;
    }
    if (kind === "standardFontDataUrl") {
      // Other fonts a document doesn't carry are drawn with the system's (pdf.js's default).
      if (filename === "FoxitSymbol.pfb")
        return (await import("pdfjs-dist/standard_fonts/FoxitSymbol.pfb")).default;
      if (filename === "FoxitDingbats.pfb")
        return (await import("pdfjs-dist/standard_fonts/FoxitDingbats.pfb")).default;
      return null;
    }
    if (kind === "wasmUrl") {
      if (filename === "openjpeg.wasm")
        return (await import("pdfjs-dist/wasm/openjpeg.wasm")).default;
      if (filename === "jbig2.wasm") return (await import("pdfjs-dist/wasm/jbig2.wasm")).default;
    }
    return null;
  }
}

/** Reads the ranges pdf.js asks for from the file. */
export function fileRangeTransport(
  pdfjs: PdfJs,
  path: string,
  length: number,
  onError: (err: unknown) => void,
): InstanceType<PdfJs["PDFDataRangeTransport"]> {
  class FileRanges extends pdfjs.PDFDataRangeTransport {
    private aborted = false;
    override requestDataRange(begin: number, end: number): void {
      fsIpc.readRange(path, begin, end - begin).then(
        (chunk) => {
          if (!this.aborted) this.onDataRange(begin, chunk);
        },
        (err: unknown) => {
          if (!this.aborted) onError(err);
        },
      );
    }
    override abort(): void {
      this.aborted = true;
    }
  }
  return new FileRanges(length, null);
}
