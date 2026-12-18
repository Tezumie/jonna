// esbuild loaders (build.mjs): SVG files import as text, CSS imports are bundled to main.css.
declare module "*.svg" {
  const content: string;
  export default content;
}
declare module "*.css";
declare module "*?raw" {
  const content: string;
  export default content;
}

/** The Node extension host's script (D255; build.mjs's nodeHostPlugin). */
declare module "virtual:node-host" {
  const text: string;
  export default text;
}

// pdf.js's data files, imported as bytes: build.mjs loads .bcmap, .pfb and .wasm with esbuild's
// binary loader, each as a chunk of its own (pdf.ts asks for them on first use).
declare module "pdfjs-dist/wasm/*.wasm" {
  const bytes: Uint8Array;
  export default bytes;
}
declare module "pdfjs-dist/standard_fonts/*.pfb" {
  const bytes: Uint8Array;
  export default bytes;
}
