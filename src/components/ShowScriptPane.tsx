import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useAppStore } from "../store";
import {
  pinchZoom,
  useElementSize,
  zoomPagesAround,
  useRenderScriptCanvases,
  useScriptDocument,
} from "./ScriptPdfView";

const BRIGHTNESS_MIN = 50;
const BRIGHTNESS_MAX = 100;
const SCROLL_SPACE = 12;
const PAGE_GAP = 14;

interface ShowScriptPaneProps {
  /** Exit hold button (or preview close controls) placed at top-left of the script bar. */
  exitControl: ReactNode;
}

/**
 * Show-screen left script pane (A10).
 * Never takes keyboard focus so Esc and keyboard-mode pad keys work immediately
 * after scrolling, dragging the thumb, stepping pages, or adjusting brightness.
 */
export function ShowScriptPane({ exitControl }: ShowScriptPaneProps) {
  const script = useAppStore((s) => s.script);
  const scriptBytes = useAppStore((s) => s.scriptBytes);
  const scriptBrightness = useAppStore((s) => s.scriptBrightness);
  const setScriptBrightness = useAppStore((s) => s.setScriptBrightness);
  const setScriptTrimMargins = useAppStore((s) => s.setScriptTrimMargins);
  const trimMargins = script?.trimMargins === true;

  const reelRef = useRef<HTMLDivElement>(null);
  const stripRef = useRef<HTMLDivElement>(null);
  const indRef = useRef<HTMLDivElement>(null);
  const sbarRef = useRef<HTMLDivElement>(null);
  const offsetRef = useRef(0);
  const offsetXRef = useRef(0);
  const zoomRef = useRef(1);
  const [zoom, setZoom] = useState(1);
  const movingTimerRef = useRef<number | undefined>(undefined);

  const [pageCount, setPageCount] = useState(0);
  const [currentPage, setCurrentPage] = useState(1);

  const { width: reelW, height: reelH } = useElementSize(reelRef);
  const { doc } = useScriptDocument(scriptBytes);

  const maxScroll = useCallback(() => {
    const reel = reelRef.current;
    const strip = stripRef.current;
    if (!reel || !strip) return 0;
    return Math.max(0, strip.scrollHeight - reel.clientHeight);
  }, []);

  const syncScrollVisuals = useCallback(
    (nextOffset?: number, nextOffsetX?: number) => {
      const reel = reelRef.current;
      const strip = stripRef.current;
      const ind = indRef.current;
      if (!reel || !strip) return;

      const limit = Math.max(0, strip.scrollHeight - reel.clientHeight);
      const clamped = Math.max(0, Math.min(limit, nextOffset ?? offsetRef.current));
      offsetRef.current = clamped;
      // Sideways only while pinch-zoomed wider than the pane.
      const limitX = Math.max(0, strip.scrollWidth - reel.clientWidth);
      const clampedX = Math.max(0, Math.min(limitX, nextOffsetX ?? offsetXRef.current));
      offsetXRef.current = clampedX;
      strip.style.transform = `translate(${-clampedX}px, ${-clamped}px)`;

      // Align top bar horizontal padding with the rendered paper inset when wide enough,
      // but never squeeze the bar narrower than its controls (keep padding-bottom from CSS).
      const firstCanvas = strip.querySelector<HTMLCanvasElement>("canvas");
      if (sbarRef.current && firstCanvas) {
        const paperW = firstCanvas.getBoundingClientRect().width;
        const available = reel.clientWidth - SCROLL_SPACE;
        const barW = Math.min(available, Math.max(paperW, 480));
        const inset = Math.max(0, (available - barW) / 2);
        sbarRef.current.style.paddingLeft = `${inset}px`;
        sbarRef.current.style.paddingRight = `${inset + SCROLL_SPACE}px`;
      }

      if (ind) {
        const tot = strip.scrollHeight;
        const vis = reel.clientHeight;
        if (tot > vis + 1) {
          const h = Math.max(24, (vis * vis) / tot);
          ind.style.display = "";
          ind.style.height = `${h}px`;
          ind.style.top = `${(vis - h) * (limit > 0 ? clamped / limit : 0)}px`;
        } else {
          ind.style.display = "none";
        }
      }

      // Current page indicator based on vertical center of viewport.
      const canvases = strip.querySelectorAll<HTMLCanvasElement>("canvas");
      if (canvases.length > 0) {
        const center = clamped + reel.clientHeight * 0.5;
        let acc = 0;
        let found = canvases.length;
        for (let i = 0; i < canvases.length; i++) {
          const h = canvases[i].offsetHeight;
          if (center <= acc + h + PAGE_GAP * 0.5) {
            found = i + 1;
            break;
          }
          acc += h + PAGE_GAP;
        }
        setCurrentPage(found);
      }
    },
    [],
  );

  const handleRendered = useCallback(
    (count: number) => {
      setPageCount(count);
      window.requestAnimationFrame(() => syncScrollVisuals());
    },
    [syncScrollVisuals],
  );

  useRenderScriptCanvases({
    doc,
    trimMargins: script?.trimMargins === true,
    containerRef: stripRef,
    targetCssWidth: Math.max(0, reelW - SCROLL_SPACE),
    zoom,
    onRendered: handleRendered,
  });

  // Re-sync scroll bounds whenever the reel container resizes.
  useEffect(() => {
    syncScrollVisuals();
  }, [reelW, reelH, syncScrollVisuals]);

  // Wheel scrolling (non-passive so we prevent default scroll).
  useEffect(() => {
    const reel = reelRef.current;
    if (!reel) return;
    function onWheel(e: WheelEvent) {
      e.preventDefault();
      const nextZoom = pinchZoom(e, zoomRef.current);
      if (nextZoom !== null) {
        // Two-finger pinch: zoom around the fingers.
        const ratio = nextZoom / zoomRef.current;
        if (ratio === 1 || !stripRef.current) return;
        zoomRef.current = nextZoom;
        const { dx, dy } = zoomPagesAround(stripRef.current, ratio, e.clientX, e.clientY);
        syncScrollVisuals(offsetRef.current + dy, offsetXRef.current + dx);
        setZoom(nextZoom);
        return;
      }
      if (!e.deltaY && !e.deltaX) return;
      syncScrollVisuals(offsetRef.current + e.deltaY, offsetXRef.current + e.deltaX);
      reel?.classList.add("moving");
      window.clearTimeout(movingTimerRef.current);
      movingTimerRef.current = window.setTimeout(() => reel?.classList.remove("moving"), 700);
    }
    reel.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      reel.removeEventListener("wheel", onWheel);
      window.clearTimeout(movingTimerRef.current);
    };
  }, [syncScrollVisuals]);

  function stepPage(direction: -1 | 1) {
    const strip = stripRef.current;
    const firstCanvas = strip?.querySelector<HTMLCanvasElement>("canvas");
    const step = (firstCanvas?.offsetHeight || reelRef.current?.clientHeight || 400) + PAGE_GAP;
    syncScrollVisuals(offsetRef.current + direction * step);
  }

  // Relative horizontal drag for brightness (pressing alone never jumps).
  function onBrightnessPointerDown(e: React.PointerEvent<HTMLDivElement>) {
    if (e.button !== 0 || !e.isPrimary) return;
    e.preventDefault();
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    const x0 = e.clientX;
    const b0 = useAppStore.getState().scriptBrightness;
    const travel = Math.max(1, el.clientWidth - el.clientHeight);

    function onMove(ev: PointerEvent) {
      const next = b0 + ((ev.clientX - x0) / travel) * (BRIGHTNESS_MAX - BRIGHTNESS_MIN);
      setScriptBrightness(Math.round(Math.max(BRIGHTNESS_MIN, Math.min(BRIGHTNESS_MAX, next))));
    }
    function onRelease() {
      el.removeEventListener("pointermove", onMove);
      el.removeEventListener("lostpointercapture", onRelease);
    }
    el.addEventListener("pointermove", onMove);
    el.addEventListener("lostpointercapture", onRelease);
  }

  // Direct drag on paper to pan vertically.
  function onReelPointerDown(e: React.PointerEvent<HTMLDivElement>) {
    if (e.button !== 0 || !e.isPrimary) return;
    e.preventDefault();
    const reel = e.currentTarget;
    reel.setPointerCapture(e.pointerId);
    reel.classList.add("drag");
    const x0 = e.clientX;
    const y0 = e.clientY;
    const o0 = offsetRef.current;
    const ox0 = offsetXRef.current;

    function onMove(ev: PointerEvent) {
      syncScrollVisuals(o0 - (ev.clientY - y0), ox0 - (ev.clientX - x0));
    }
    function onRelease() {
      reel.classList.remove("drag");
      reel.removeEventListener("pointermove", onMove);
      reel.removeEventListener("lostpointercapture", onRelease);
    }
    reel.addEventListener("pointermove", onMove);
    reel.addEventListener("lostpointercapture", onRelease);
  }

  // Custom vertical scrollbar thumb drag (moves proportionally from press point).
  function onThumbPointerDown(e: React.PointerEvent<HTMLDivElement>) {
    e.stopPropagation();
    if (e.button !== 0 || !e.isPrimary) return;
    e.preventDefault();
    const sbz = e.currentTarget;
    const reel = reelRef.current;
    const ind = indRef.current;
    if (!reel || !ind) return;
    sbz.setPointerCapture(e.pointerId);
    reel.classList.add("bar");
    const y0 = e.clientY;
    const o0 = offsetRef.current;
    const travel = Math.max(1, reel.clientHeight - ind.offsetHeight);

    function onMove(ev: PointerEvent) {
      syncScrollVisuals(o0 + ((ev.clientY - y0) * maxScroll()) / travel);
    }
    function onRelease() {
      reel?.classList.remove("bar");
      sbz.removeEventListener("pointermove", onMove);
      sbz.removeEventListener("lostpointercapture", onRelease);
    }
    sbz.addEventListener("pointermove", onMove);
    sbz.addEventListener("lostpointercapture", onRelease);
  }

  const lumFraction = (scriptBrightness - BRIGHTNESS_MIN) / (BRIGHTNESS_MAX - BRIGHTNESS_MIN);

  return (
    <div className="show-script">
      <div className="show-sbar" ref={sbarRef}>
        <span className="show-sbar-left">
          {exitControl}
          {pageCount > 1 && (
            <span className="show-spage-ctl">
              <button
                type="button"
                tabIndex={-1}
                className="show-spage-btn"
                aria-label="前のページへ"
                onPointerDown={(e) => e.preventDefault()}
                onClick={() => stepPage(-1)}
              >
                <svg viewBox="0 0 16 16" aria-hidden="true">
                  <path d="M3.5 10L8 5.5 12.5 10" />
                </svg>
              </button>
              <span className="show-spage num">
                {currentPage} / {pageCount}
              </span>
              <button
                type="button"
                tabIndex={-1}
                className="show-spage-btn"
                aria-label="次のページへ"
                onPointerDown={(e) => e.preventDefault()}
                onClick={() => stepPage(1)}
              >
                <svg viewBox="0 0 16 16" aria-hidden="true">
                  <path d="M3.5 6L8 10.5 12.5 6" />
                </svg>
              </button>
            </span>
          )}
          {script && (
            <button
              type="button"
              tabIndex={-1}
              className={`show-trim-btn${trimMargins ? " on" : ""}`}
              aria-label="余白を削る"
              aria-pressed={trimMargins}
              title={trimMargins ? "余白を戻す" : "余白を削る"}
              onPointerDown={(e) => e.preventDefault()}
              onClick={() => setScriptTrimMargins(!trimMargins)}
            >
              <svg viewBox="0 0 20 20" aria-hidden="true">
                <path d="M6 2.5V14h11.5M2.5 6H14v11.5" />
              </svg>
            </button>
          )}
        </span>

        <div
          className="show-lum"
          role="slider"
          aria-label="台本の明るさ"
          aria-valuemin={BRIGHTNESS_MIN}
          aria-valuemax={BRIGHTNESS_MAX}
          aria-valuenow={Math.round(scriptBrightness)}
          title="台本の明るさ（左右にドラッグ）"
          style={{ "--f": lumFraction.toFixed(3) } as React.CSSProperties}
          onPointerDown={onBrightnessPointerDown}
        >
          <i />
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <circle cx="12" cy="12" r="4" />
            <path d="M12 2.5V5M12 19v2.5M2.5 12H5M19 12h2.5M5.3 5.3l1.8 1.8M16.9 16.9l1.8 1.8M5.3 18.7l1.8-1.8M16.9 7.1l1.8-1.8" />
          </svg>
        </div>
      </div>

      <div
        className="show-reel"
        ref={reelRef}
        onPointerDown={onReelPointerDown}
      >
        <div
          className="show-script-strip"
          ref={stripRef}
          style={{
            filter: `brightness(${(scriptBrightness / 100).toFixed(3)})`,
            gap: `${PAGE_GAP}px`,
            paddingRight: `${SCROLL_SPACE}px`,
          }}
        />
        <div className="show-sbz" onPointerDown={onThumbPointerDown} />
        <div className="show-ind" ref={indRef} style={{ display: "none" }} />
      </div>
    </div>
  );
}
