// The PDF.js worker entry. Bundled by Vite (instead of copying the prebuilt
// file as-is) so the polyfill runs first and the worker's newer syntax
// (class static blocks, Safari 16.4+) is lowered to the build target.
import "./promiseWithResolvers";
import "pdfjs-dist/build/pdf.worker.min.mjs";
