import "./promiseWithResolvers";
import { getDocument, GlobalWorkerOptions } from "pdfjs-dist";
import workerUrl from "./pdfWorker?worker&url";

GlobalWorkerOptions.workerSrc = workerUrl;

const cMaps = import.meta.glob<string>("../node_modules/pdfjs-dist/cmaps/*.bcmap", {
  eager: true,
  exhaustive: true,
  import: "default",
  query: "?url",
});
const standardFonts = import.meta.glob<string>("../node_modules/pdfjs-dist/standard_fonts/*.{pfb,ttf}", {
  eager: true,
  exhaustive: true,
  import: "default",
  query: "?url",
});

async function readBundledAsset(url: string | undefined): Promise<Uint8Array> {
  if (!url) throw new Error("Unknown PDF asset");
  const response = await fetch(url);
  if (!response.ok) throw new Error("Could not read bundled PDF asset");
  return new Uint8Array(await response.arrayBuffer());
}

class BundledCMapReader {
  async fetch({ name }: { name: string }) {
    return {
      cMapData: await readBundledAsset(cMaps[`../node_modules/pdfjs-dist/cmaps/${name}.bcmap`]),
      isCompressed: true,
    };
  }
}

class BundledStandardFontReader {
  fetch({ filename }: { filename: string }) {
    return readBundledAsset(standardFonts[`../node_modules/pdfjs-dist/standard_fonts/${filename}`]);
  }
}

export interface ScriptDocument {
  pageCount: number;
  /** Page numbers start at 1. Width is in canvas pixels. */
  renderPage: (pageNumber: number, width: number, canvas: HTMLCanvasElement) => Promise<void>;
  destroy: () => Promise<void>;
}

export async function loadScriptDocument(bytes: Uint8Array): Promise<ScriptDocument> {
  const task = getDocument({
    // PDF.js can transfer ownership to its worker. Keep the store's bytes usable.
    data: bytes.slice(),
    CMapReaderFactory: BundledCMapReader,
    StandardFontDataFactory: BundledStandardFontReader,
    useWorkerFetch: false,
    isEvalSupported: false,
    stopAtErrors: true,
  });
  try {
    const pdf = await task.promise;
    return {
      pageCount: pdf.numPages,
      async renderPage(pageNumber, width, canvas) {
        if (!Number.isFinite(width) || width <= 0) throw new RangeError("Invalid PDF render width");
        const page = await pdf.getPage(pageNumber);
        const viewport = page.getViewport({ scale: width / page.getViewport({ scale: 1 }).width });
        canvas.width = Math.max(1, Math.ceil(width));
        canvas.height = Math.max(1, Math.ceil(viewport.height));
        const canvasContext = canvas.getContext("2d");
        if (!canvasContext) throw new Error("Could not create a PDF canvas context");
        await page.render({ canvasContext, viewport, background: "#fff" }).promise;
      },
      destroy: () => task.destroy(),
    };
  } catch (error) {
    await task.destroy();
    throw error;
  }
}

/**
 * The one script document that is open, shared by the load check and both
 * script panes, so the PDF is parsed once (P07). Opening different bytes
 * closes the previous document; nothing else destroys it.
 */
let shared: { bytes: Uint8Array; doc: Promise<ScriptDocument> } | null = null;

export function openSharedScriptDocument(bytes: Uint8Array): Promise<ScriptDocument> {
  if (shared?.bytes === bytes) return shared.doc;
  const previous = shared;
  const doc = loadScriptDocument(bytes);
  shared = { bytes, doc };
  doc.catch(() => {
    if (shared?.doc === doc) shared = null;
  });
  if (previous) void previous.doc.then((old) => old.destroy(), () => undefined);
  return doc;
}

export interface ScriptPageBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Bounds in rendered canvas pixels. A blank page keeps its original size. */
export function getScriptPageContentBounds(canvas: HTMLCanvasElement): ScriptPageBounds {
  const { width, height } = canvas;
  const fullPage = { x: 0, y: 0, width, height };
  const context = canvas.getContext("2d");
  if (!context || !width || !height) return fullPage;
  const { data } = context.getImageData(0, 0, width, height);
  let left = width;
  let right = -1;
  let top = height;
  let bottom = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const darkest = Math.min(data[i], data[i + 1], data[i + 2]);
      // Ignore near-white pixels, including transparent pixels over white.
      if ((255 - darkest) * data[i + 3] <= 5 * 255) continue;
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = y;
    }
  }
  return right < 0 ? fullPage : { x: left, y: top, width: right - left + 1, height: bottom - top + 1 };
}
