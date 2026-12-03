import { useEffect, useRef, useState } from "react";
import { useAppStore } from "../store";
import { PrepIcon } from "./prepIcons";
import {
  pinchZoom,
  useElementSize,
  zoomPagesAround,
  useRenderScriptCanvases,
  useScriptDocument,
} from "./ScriptPdfView";

function fileNameFromPath(path: string): string {
  const parts = path.split(/[\\/]/);
  return parts[parts.length - 1] || path;
}

/**
 * Prep-screen left script pane (A10).
 * Displays PDF pages vertically, or missing/unreadable prompt with [探す],
 * or empty pane shell while loading. Bottom strip holds filename,
 * 「別の PDF にする」, and 「余白を削る」 (no remove/drop entry per 2026-12-02 decision).
 */
export function PrepScriptPane({ dropping = false }: { dropping?: boolean }) {
  const script = useAppStore((s) => s.script);
  const scriptStatus = useAppStore((s) => s.scriptStatus);
  const scriptBytes = useAppStore((s) => s.scriptBytes);
  const pickScript = useAppStore((s) => s.pickScript);
  const setScriptTrimMargins = useAppStore((s) => s.setScriptTrimMargins);
  const setScriptHidden = useAppStore((s) => s.setScriptHidden);

  const reelRef = useRef<HTMLDivElement>(null);
  const innerRef = useRef<HTMLDivElement>(null);
  const pagesRef = useRef<HTMLDivElement>(null);
  // The pages area only exists once a script is attached; measure it then, or
  // a PDF added to the empty pane stays blank until the pane is reopened.
  const { width } = useElementSize(innerRef, script !== null);
  const [zoom, setZoom] = useState(1);
  const zoomRef = useRef(1);

  // Two-finger pinch zooms the pages around the fingers; the pane then
  // scrolls both ways while zoomed.
  useEffect(() => {
    const reel = reelRef.current;
    if (!reel) return;
    function onWheel(e: WheelEvent) {
      const next = pinchZoom(e, zoomRef.current);
      if (next === null || !reel) return;
      e.preventDefault();
      const ratio = next / zoomRef.current;
      if (ratio === 1 || !pagesRef.current) return;
      zoomRef.current = next;
      const { dx, dy } = zoomPagesAround(pagesRef.current, ratio, e.clientX, e.clientY);
      reel.scrollLeft += dx;
      reel.scrollTop += dy;
      setZoom(next);
    }
    reel.addEventListener("wheel", onWheel, { passive: false });
    return () => reel.removeEventListener("wheel", onWheel);
  }, [script !== null]);

  const { doc, error: renderError } = useScriptDocument(
    scriptStatus === "ready" ? scriptBytes : null,
  );

  useRenderScriptCanvases({
    doc,
    trimMargins: script?.trimMargins === true,
    containerRef: pagesRef,
    targetCssWidth: width,
    zoom,
  });

  if (!script) {
    return (
      <section className={`prep-script none${dropping ? " dropping" : ""}`} aria-label="台本">
        <div className="prep-script-intro">
          <svg className="art" viewBox="0 0 64 64" fill="none" aria-hidden="true">
            <path
              d="M18 6h20l14 14v34a4 4 0 0 1-4 4H18a4 4 0 0 1-4-4V10a4 4 0 0 1 4-4Z"
              stroke="currentColor"
              strokeWidth="2.4"
              strokeLinejoin="round"
            />
            <path d="M38 6v10a4 4 0 0 0 4 4h10" stroke="currentColor" strokeWidth="2.4" strokeLinejoin="round" />
            <path d="M23 31h18M23 38h18M23 45h11" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" />
          </svg>
          <h2>{dropping ? "ここで離すと台本になります" : "台本を入れる"}</h2>
          <p>
            台本の PDF をここにドラッグしてください。
            <br />
            本番では、台本を見ながらパッドを押せます。
          </p>
          <button type="button" className="prep-btn primary" onClick={() => void pickScript()}>
            PDF を選ぶ…
          </button>
        </div>
        <button type="button" className="prep-script-skip" onClick={() => setScriptHidden(true)}>
          台本なしで使う
        </button>
      </section>
    );
  }

  const fileName = fileNameFromPath(script.path);
  const isError = scriptStatus === "missing" || scriptStatus === "unreadable" || renderError;
  const errorText =
    scriptStatus === "missing" ? "PDF が見つかりません" : "PDF を読めません";

  return (
    <section className="prep-script" aria-label="台本">
      <div className={`prep-script-reel${zoom > 1 ? " zoomed" : ""}`} ref={reelRef}>
        <div className="prep-script-inner" ref={innerRef}>
          {isError ? (
            <div className="prep-script-empty" role="status">
              <p>{errorText}</p>
              <button
                type="button"
                className="prep-btn fill"
                onClick={() => void pickScript()}
              >
                探す
              </button>
            </div>
          ) : (
            <div className="prep-script-pages" ref={pagesRef} />
          )}
        </div>
      </div>

      <div className="prep-sfoot">
        <PrepIcon name="doc" />
        <span className="docname" data-tip={script.path}>
          {fileName}
        </span>
        <button
          type="button"
          className="prep-btn"
          onClick={() => void pickScript()}
        >
          別の PDF にする
        </button>
        <button
          type="button"
          className={`prep-btn${script.trimMargins ? " on" : ""}`}
          aria-pressed={script.trimMargins}
          onClick={() => setScriptTrimMargins(!script.trimMargins)}
        >
          余白を削る
        </button>
      </div>
    </section>
  );
}
