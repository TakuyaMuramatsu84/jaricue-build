import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ScriptDocument } from "../scriptPdf";

interface NormalizedBounds {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

const MAX_ZOOM_RENDER_PX = 2200;
export const SCRIPT_ZOOM_MAX = 4;

const docBoundsCache = new WeakMap<ScriptDocument, Promise<NormalizedBounds | null>>();

function clamp(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n));
}

async function measureDocumentBounds(doc: ScriptDocument): Promise<NormalizedBounds | null> {
  const { getScriptPageContentBounds } = await import("../scriptPdf");
  const scratch = document.createElement("canvas");
  let union: NormalizedBounds | null = null;

  for (let i = 1; i <= doc.pageCount; i++) {
    // Small is enough to find the ink; the frame gets 1.5% padding anyway (P07).
    await doc.renderPage(i, 360, scratch);
    const w = scratch.width;
    const h = scratch.height;
    if (w <= 0 || h <= 0) continue;
    const box = getScriptPageContentBounds(scratch);
    // Blank page keeps full bounds, skip only if completely empty; otherwise take ink bounds.
    if (box.width === w && box.height === h && box.x === 0 && box.y === 0) {
      // Check if page is actually full-bleed or blank; keep full bounds conservatively.
    }
    const vPad = (0.015 * w) / h;
    const frame: NormalizedBounds = {
      left: Math.max(0, box.x / w - 0.015),
      right: Math.min(1, (box.x + box.width) / w + 0.015),
      top: Math.max(0, box.y / h - vPad),
      bottom: Math.min(1, (box.y + box.height) / h + vPad),
    };
    union = union
      ? {
          left: Math.min(union.left, frame.left),
          top: Math.min(union.top, frame.top),
          right: Math.max(union.right, frame.right),
          bottom: Math.max(union.bottom, frame.bottom),
        }
      : frame;
  }

  // Cap zoom at 2x so mostly empty pages do not blow up excessively.
  if (union && union.right - union.left < 0.5) {
    const left = clamp((union.left + union.right) / 2 - 0.25, 0, 0.5);
    union = { ...union, left, right: left + 0.5 };
  }
  return union;
}

function getSharedBounds(doc: ScriptDocument): Promise<NormalizedBounds | null> {
  let cached = docBoundsCache.get(doc);
  if (!cached) {
    cached = measureDocumentBounds(doc).catch((err) => {
      docBoundsCache.delete(doc);
      throw err;
    });
    docBoundsCache.set(doc, cached);
  }
  return cached;
}

/**
 * Loads a `ScriptDocument` from `bytes` and cleans it up on change/unmount.
 */
export function useScriptDocument(bytes: Uint8Array | null): {
  doc: ScriptDocument | null;
  error: boolean;
} {
  const [doc, setDoc] = useState<ScriptDocument | null>(null);
  const [error, setError] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setDoc(null);
    setError(false);

    if (!bytes) return;

    // The document is shared and outlives this pane (see openSharedScriptDocument).
    import("../scriptPdf")
      .then(({ openSharedScriptDocument }) => openSharedScriptDocument(bytes))
      .then((nextDoc) => {
        if (!cancelled) setDoc(nextDoc);
      })
      .catch(() => {
        if (!cancelled) setError(true);
      });

    return () => {
      cancelled = true;
    };
  }, [bytes]);

  return { doc, error };
}

/**
 * Renders all pages of `doc` into crisp HiDPI canvases inside `containerRef`.
 * Debounces width changes and cancels stale renders so rapid resizing never
 * stacks overlapping pdf.js renders.
 */
export function useRenderScriptCanvases(options: {
  doc: ScriptDocument | null;
  trimMargins: boolean;
  containerRef: React.RefObject<HTMLElement | null>;
  targetCssWidth: number;
  maxCssHeight?: number;
  /** Pinch zoom (1 = fit width). Pages are laid out at `targetCssWidth * zoom`. */
  zoom?: number;
  onRendered?: (pageCount: number) => void;
}) {
  const { doc, trimMargins, containerRef, targetCssWidth, maxCssHeight, onRendered } = options;
  const zoom = options.zoom ?? 1;
  const renderTokenRef = useRef(0);
  const lastKeyRef = useRef("");
  const onRenderedRef = useRef(onRendered);
  onRenderedRef.current = onRendered;

  useEffect(() => {
    const container = containerRef.current;
    if (!container || !doc || targetCssWidth <= 10) {
      if (container && !doc) {
        container.replaceChildren();
        lastKeyRef.current = "";
      }
      return;
    }

    const dpr = Math.max(1, window.devicePixelRatio || 1);
    const cssTarget = targetCssWidth * zoom;
    // Zoomed pages are drawn sharper, but never wider than MAX_ZOOM_RENDER_PX
    // (a long script at 4x would otherwise eat gigabytes); unzoomed resolution
    // is never reduced.
    const renderScale = Math.min(zoom * dpr, Math.max(dpr, MAX_ZOOM_RENDER_PX / targetCssWidth));
    const widthPx = Math.max(1, Math.round(targetCssWidth * renderScale));
    const pxPerCss = widthPx / cssTarget;
    const maxHeightKey = maxCssHeight ? Math.round(maxCssHeight) : 0;
    const key = `${doc.pageCount}:${widthPx}:${Math.round(cssTarget)}:${maxHeightKey}:${trimMargins ? 1 : 0}`;
    if (lastKeyRef.current === key && container.childElementCount === doc.pageCount) return;

    const token = ++renderTokenRef.current;
    const delayMs = lastKeyRef.current ? 140 : 0;

    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const bounds = trimMargins ? await getSharedBounds(doc) : null;
          if (token !== renderTokenRef.current) return;

          const { left, top, right, bottom } = bounds ?? { left: 0, top: 0, right: 1, bottom: 1 };
          const cropWFrac = Math.max(0.1, right - left);
          const cropHFrac = Math.max(0.1, bottom - top);

          const scratch = trimMargins ? document.createElement("canvas") : null;
          const nextCanvases: HTMLCanvasElement[] = [];

          for (let pageNo = 1; pageNo <= doc.pageCount; pageNo++) {
            if (token !== renderTokenRef.current) return;
            const canvas = document.createElement("canvas");
            canvas.setAttribute("aria-label", `${pageNo} ページ`);

            if (!trimMargins || !scratch) {
              await doc.renderPage(pageNo, widthPx, canvas);
              if (token !== renderTokenRef.current) return;
              let cssW = cssTarget;
              let cssH = (canvas.height / canvas.width) * cssW;
              if (maxCssHeight && cssH > maxCssHeight) {
                const ratio = maxCssHeight / cssH;
                cssW *= ratio;
                cssH = maxCssHeight;
              }
              canvas.style.width = `${cssW}px`;
              canvas.style.height = `${cssH}px`;
            } else {
              const fullWidthPx = Math.max(1, Math.round(widthPx / cropWFrac));
              await doc.renderPage(pageNo, fullWidthPx, scratch);
              if (token !== renderTokenRef.current) return;

              const sx = Math.floor(left * scratch.width);
              const sy = Math.floor(top * scratch.height);
              const sw = Math.max(1, Math.ceil(cropWFrac * scratch.width));
              const sh = Math.max(1, Math.ceil(cropHFrac * scratch.height));

              let cssW = cssTarget;
              let cssH = (sh / sw) * cssW;
              if (maxCssHeight && cssH > maxCssHeight) {
                const ratio = maxCssHeight / cssH;
                cssW *= ratio;
                cssH = maxCssHeight;
              }
              const outW = Math.max(1, Math.round(cssW * pxPerCss));
              const outH = Math.max(1, Math.round(cssH * pxPerCss));
              canvas.width = outW;
              canvas.height = outH;
              canvas.style.width = `${cssW}px`;
              canvas.style.height = `${cssH}px`;

              const ctx = canvas.getContext("2d");
              if (ctx) {
                ctx.fillStyle = "#fff";
                ctx.fillRect(0, 0, outW, outH);
                ctx.drawImage(scratch, sx, sy, sw, sh, 0, 0, outW, outH);
              }
            }

            nextCanvases.push(canvas);
            // Show each page as soon as it is drawn instead of after the whole
            // document (P07). A re-render swaps pages one by one in place.
            const current = container.children[pageNo - 1];
            if (current) current.replaceWith(canvas);
            else container.append(canvas);
            if (pageNo === 1) onRenderedRef.current?.(doc.pageCount);
          }

          if (token !== renderTokenRef.current) return;
          while (container.childElementCount > nextCanvases.length) container.lastElementChild?.remove();
          lastKeyRef.current = key;
          onRenderedRef.current?.(doc.pageCount);
        } catch (err) {
          console.warn("Failed to render PDF page", err);
        }
      })();
    }, delayMs);

    return () => {
      window.clearTimeout(timer);
    };
  }, [doc, trimMargins, containerRef, targetCssWidth, maxCssHeight, zoom]);
}

/** Measures an element's inner content size via ResizeObserver. */
/**
 * `remeasureWhen`: change it when the element behind `ref` can appear later
 * (a pane that first renders without it), so the new element gets measured.
 */
export function useElementSize(ref: React.RefObject<HTMLElement | null>, remeasureWhen?: unknown): {
  width: number;
  height: number;
} {
  const [size, setSize] = useState({ width: 0, height: 0 });

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    function update() {
      if (!el) return;
      const style = getComputedStyle(el);
      const padX = parseFloat(style.paddingLeft) + parseFloat(style.paddingRight);
      const padY = parseFloat(style.paddingTop) + parseFloat(style.paddingBottom);
      const width = Math.max(0, el.clientWidth - padX);
      const height = Math.max(0, el.clientHeight - padY);
      setSize((prev) =>
        Math.abs(prev.width - width) < 1 && Math.abs(prev.height - height) < 1
          ? prev
          : { width, height },
      );
    }
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref, remeasureWhen]);

  return size;
}

/**
 * Two-finger trackpad pinch (and Ctrl + wheel) arrives as a wheel event with
 * `ctrlKey` in Chromium / WebView2. Returns the next zoom, or null when the
 * event is not a pinch.
 */
export function pinchZoom(e: WheelEvent, current: number): number | null {
  if (!e.ctrlKey) return null;
  const dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
  return clamp(current * Math.exp(-dy * 0.01), 1, SCRIPT_ZOOM_MAX);
}

/**
 * Resizes the drawn pages right away (the sharp re-render follows after the
 * gesture settles) and reports how far the point under the fingers moved, so
 * the caller can scroll by that much and keep the point in place.
 */
export function zoomPagesAround(
  container: HTMLElement,
  ratio: number,
  clientX: number,
  clientY: number,
): { dx: number; dy: number } {
  const canvases = [...container.querySelectorAll<HTMLCanvasElement>("canvas")];
  if (canvases.length === 0) return { dx: 0, dy: 0 };
  // The page under the pointer, or the nearest one vertically.
  let anchor = canvases[canvases.length - 1];
  for (const c of canvases) {
    if (c.getBoundingClientRect().bottom >= clientY) {
      anchor = c;
      break;
    }
  }
  const before = anchor.getBoundingClientRect();
  const fx = before.width > 0 ? (clientX - before.left) / before.width : 0.5;
  const fy = before.height > 0 ? (clientY - before.top) / before.height : 0.5;
  for (const c of canvases) {
    const w = parseFloat(c.style.width);
    const h = parseFloat(c.style.height);
    if (w > 0) c.style.width = `${w * ratio}px`;
    if (h > 0) c.style.height = `${h * ratio}px`;
  }
  const after = anchor.getBoundingClientRect();
  return {
    dx: after.left + fx * after.width - clientX,
    dy: after.top + fy * after.height - clientY,
  };
}
