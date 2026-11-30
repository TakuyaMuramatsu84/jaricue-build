import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useAppStore } from "../store";
import { audioEngine } from "../audioEngine";
import { useCueProgress } from "../hooks/useCueProgress";
import { formatClockPrecise } from "../format";

type DragTarget = "in" | "out" | "loopIn" | "loopOut" | "playhead" | "new" | null;

const HANDLE_GRAB_PX = 10;
/** Below this many pixels of movement, a press-release is a click (seek/preview), not a drag. */
const CLICK_MOVE_PX = 4;
/** Don't let a zoom step take the view below this, or peaks turn into noise. */
const MIN_VIEW_SEC = 0.05;

export function WaveformEditor({ cueId, onClose }: { cueId: string; onClose: () => void }) {
  const cue = useAppStore((s) => s.cues.find((c) => c.id === cueId));
  const updateCue = useAppStore((s) => s.updateCue);
  const progress = useCueProgress(cueId);

  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);

  const dragRef = useRef<DragTarget>(null);
  const anchorRef = useRef(0);
  const panningRef = useRef(false);
  const downXRef = useRef(0);
  const movedRef = useRef(false);

  // While the playhead is being dragged its position comes from the pointer,
  // not from playback — the transport is paused for the duration of the grab,
  // so the two can't fight.
  const [scrubSec, setScrubSec] = useState<number | null>(null);

  const duration = cue?.duration ?? 0;
  const inSec = cue?.trimInSec ?? 0;
  const outSec = cue && cue.trimOutSec > 0 ? cue.trimOutSec : duration;
  // Only draw loop markers once a range narrower than the trim selection is
  // actually set — sitting exactly on top of the green/yellow trim flags
  // would just be confusing.
  const loopRangeSet =
    !!cue?.loop &&
    !!cue &&
    (cue.loopRangeInSec > inSec + 0.001 || (cue.loopRangeOutSec > 0 && cue.loopRangeOutSec < outSec - 0.001));
  const loopInSec = loopRangeSet ? Math.max(inSec, cue!.loopRangeInSec) : null;
  const loopOutSec = loopRangeSet
    ? Math.min(outSec, cue!.loopRangeOutSec > 0 ? cue!.loopRangeOutSec : outSec)
    : null;

  /** Where the white line sits: the drag if there is one, else the transport. */
  const playheadSec =
    scrubSec ?? (progress.status === "stopped" ? null : progress.positionSec);

  // Visible time window. Starts as the whole file.
  const [view, setView] = useState({ start: 0, end: 0 });
  useEffect(() => {
    setView({ start: 0, end: duration });
  }, [cueId, duration]);

  const viewStart = view.start;
  const viewEnd = view.end > view.start ? view.end : duration;
  const viewSpan = Math.max(MIN_VIEW_SEC, viewEnd - viewStart);
  const zoomedIn = viewSpan < duration - 0.001;

  const clampView = useCallback(
    (start: number, span: number) => {
      const s = Math.max(0, Math.min(start, Math.max(0, duration - span)));
      return { start: s, end: Math.min(duration, s + span) };
    },
    [duration],
  );

  // Zoom keeps the left edge pinned rather than the centre: the start point is
  // lined up against the left edge, and that's what must not drift.
  // Functional updates so rapid clicks each build on the previous step.
  function zoom(factor: number) {
    setView((prev) => {
      const span = Math.max(MIN_VIEW_SEC, prev.end - prev.start || duration);
      const next = Math.max(MIN_VIEW_SEC, Math.min(duration, span * factor));
      return clampView(prev.start, next);
    });
  }

  function zoomToSelection() {
    const span = Math.max(MIN_VIEW_SEC, outSec - inSec);
    const pad = span * 0.05;
    setView(clampView(inSec - pad, Math.min(duration, span + pad * 2)));
  }

  useLayoutEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const update = () => setWidth(el.clientWidth);
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Draw waveform, selection and playhead for the visible window.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || width <= 0 || duration <= 0) return;

    const dpr = window.devicePixelRatio || 1;
    const height = canvas.clientHeight;
    canvas.width = Math.floor(width * dpr);
    canvas.height = Math.floor(height * dpr);

    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);

    const peaks = audioEngine.getPeaks(cueId, width, viewStart, viewEnd);
    if (!peaks) return;

    const mid = height / 2;
    const xOfTime = (t: number) => ((t - viewStart) / viewSpan) * width;
    const inX = xOfTime(inSec);
    const outX = xOfTime(outSec);

    ctx.fillStyle = "oklch(78% 0.135 224 / 0.08)";
    const selLeft = Math.max(0, inX);
    const selRight = Math.min(width, outX);
    if (selRight > selLeft) ctx.fillRect(selLeft, 0, selRight - selLeft, height);

    for (let x = 0; x < width; x++) {
      const min = peaks[x * 2];
      const max = peaks[x * 2 + 1];
      const inside = x >= inX && x <= outX;
      ctx.fillStyle = inside ? "oklch(78% 0.135 224)" : "oklch(40% 0.012 250)";
      const y1 = mid - max * mid * 0.94;
      const y2 = mid - min * mid * 0.94;
      ctx.fillRect(x, y1, 1, Math.max(1, y2 - y1));
    }

    ctx.fillStyle = "oklch(97% 0.004 250 / 0.06)";
    ctx.fillRect(0, mid, width, 1);

    // Kept on screen while paused too, not just while playing: after stopping
    // to look at a spot, where you stopped is exactly what you want to see.
    if (playheadSec !== null) {
      const px = xOfTime(playheadSec);
      if (px >= -8 && px <= width + 8) {
        ctx.fillStyle = "oklch(97% 0.004 250)";
        ctx.fillRect(px - 1, 0, 2, height);
        // Grip caps, so it reads as something you can take hold of.
        ctx.fillRect(px - 4, 0, 8, 6);
        ctx.fillRect(px - 4, height - 6, 8, 6);
      }
    }

    for (const [x, color] of [
      [inX, "oklch(78% 0.135 152)"],
      [outX, "oklch(80% 0.135 92)"],
    ] as Array<[number, string]>) {
      if (x < -8 || x > width + 8) continue;
      ctx.fillStyle = color;
      ctx.fillRect(x - 1, 0, 2, height);
      ctx.fillRect(x - 6, 0, 12, 5);
      ctx.fillRect(x - 6, height - 5, 12, 5);
    }

    // The sub-range a loop actually repeats within, if narrower than the trim
    // range — reuses the same in/out colours as the trim markers (same role,
    // just for a sub-range), with diamond caps instead of flags so the two
    // pairs of lines stay tellable apart without introducing a new colour.
    for (const [t, color] of [
      [loopInSec, "oklch(78% 0.135 152)"],
      [loopOutSec, "oklch(80% 0.135 92)"],
    ] as Array<[number | null, string]>) {
      if (t === null) continue;
      const lx = xOfTime(t);
      if (lx < -8 || lx > width + 8) continue;
      ctx.fillStyle = color;
      ctx.fillRect(lx - 1, 0, 2, height);
      ctx.beginPath();
      ctx.moveTo(lx, 2);
      ctx.lineTo(lx + 5, 7);
      ctx.lineTo(lx, 12);
      ctx.lineTo(lx - 5, 7);
      ctx.closePath();
      ctx.fill();
    }
  }, [
    cueId,
    width,
    duration,
    inSec,
    outSec,
    loopInSec,
    loopOutSec,
    viewStart,
    viewEnd,
    viewSpan,
    playheadSec,
  ]);

  // Pan by dragging the scrollbar.
  useEffect(() => {
    function onMove(e: PointerEvent) {
      if (!panningRef.current || !scrollRef.current) return;
      const rect = scrollRef.current.getBoundingClientRect();
      const ratio = (e.clientX - rect.left) / rect.width;
      setView((prev) => {
        const span = Math.max(MIN_VIEW_SEC, prev.end - prev.start);
        return clampView(ratio * duration - span / 2, span);
      });
    }
    function onUp() {
      panningRef.current = false;
    }
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
  }, [clampView, duration]);

  if (!cue) return null;

  const timeOfX = (clientX: number): number => {
    const rect = wrapRef.current!.getBoundingClientRect();
    if (rect.width <= 0) return viewStart;
    const ratio = (clientX - rect.left) / rect.width;
    const t = viewStart + ratio * viewSpan;
    // A non-finite trim point would silently break playback, so never emit one.
    return Number.isFinite(t) ? Math.max(0, Math.min(duration, t)) : viewStart;
  };

  function onPointerDown(e: React.PointerEvent) {
    if (duration <= 0) return;
    const rect = wrapRef.current!.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const xOf = (t: number) => ((t - viewStart) / viewSpan) * rect.width;

    let target: DragTarget;
    if (Math.abs(x - xOf(inSec)) <= HANDLE_GRAB_PX) target = "in";
    else if (Math.abs(x - xOf(outSec)) <= HANDLE_GRAB_PX) target = "out";
    else if (loopInSec !== null && Math.abs(x - xOf(loopInSec)) <= HANDLE_GRAB_PX) target = "loopIn";
    else if (loopOutSec !== null && Math.abs(x - xOf(loopOutSec)) <= HANDLE_GRAB_PX) target = "loopOut";
    else if (playheadSec !== null && Math.abs(x - xOf(playheadSec)) <= HANDLE_GRAB_PX) target = "playhead";
    else target = "new";

    try {
      (e.target as HTMLElement).setPointerCapture(e.pointerId);
    } catch {
      // capture is a nicety; dragging still works without it
    }
    dragRef.current = target;
    downXRef.current = e.clientX;
    movedRef.current = false;

    if (target === "new") anchorRef.current = round3(timeOfX(e.clientX));
    if (target === "playhead") {
      // Hold the sound while it's being positioned; release restarts from
      // wherever it was let go.
      if (progress.status === "playing") audioEngine.pauseCue(cueId);
      setScrubSec(playheadSec);
    }
  }

  function onPointerMove(e: React.PointerEvent) {
    const drag = dragRef.current;
    if (!drag || duration <= 0) return;
    const t = round3(timeOfX(e.clientX));

    if (drag === "in") {
      updateCue(cueId, { trimInSec: Math.min(t, outSec - 0.01) });
      return;
    }
    if (drag === "out") {
      updateCue(cueId, { trimOutSec: Math.max(t, inSec + 0.01) });
      return;
    }
    if (drag === "loopIn") {
      const maxIn = (loopOutSec ?? outSec) - 0.05;
      updateCue(cueId, { loopRangeInSec: Math.max(inSec, Math.min(t, maxIn)) });
      return;
    }
    if (drag === "loopOut") {
      const minOut = (loopInSec ?? inSec) + 0.05;
      updateCue(cueId, { loopRangeOutSec: Math.max(minOut, Math.min(t, outSec)) });
      return;
    }
    if (drag === "playhead") {
      setScrubSec(Math.max(inSec, Math.min(t, outSec)));
      return;
    }

    // drag === "new": stay a no-op until the press actually moves, so a plain
    // click doesn't get treated as a (zero-length) drag.
    if (!movedRef.current && Math.abs(e.clientX - downXRef.current) < CLICK_MOVE_PX) return;
    movedRef.current = true;
    const anchor = anchorRef.current;
    updateCue(cueId, { trimInSec: Math.min(anchor, t), trimOutSec: Math.max(anchor, t) });
  }

  function onPointerUp(e: React.PointerEvent) {
    try {
      (e.target as HTMLElement).releasePointerCapture(e.pointerId);
    } catch {
      // nothing captured
    }
    // A tap on the waveform (pressed and released without dragging out a
    // selection) moves the playhead there and plays from it — the same result
    // as dragging the white line, without having to hit the line first.
    if (dragRef.current === "new" && !movedRef.current && cue) {
      const target = Math.max(inSec, Math.min(round3(timeOfX(e.clientX)), outSec));
      audioEngine.resume();
      audioEngine.playCueFrom(cue, target);
    }
    if (dragRef.current === "new" && movedRef.current && Math.abs(outSec - inSec) < 0.02) {
      updateCue(cueId, { trimOutSec: 0 });
    }
    if (dragRef.current === "playhead" && cue) {
      // Taken from the release event itself rather than from scrub state: a
      // quick flick releases before React has re-rendered the last move, and
      // reading state here would seek to where the drag *was*, not where it
      // ended.
      const target = Math.max(inSec, Math.min(round3(timeOfX(e.clientX)), outSec));
      setScrubSec(null);
      audioEngine.resume();
      audioEngine.seekCue(cueId, target);
      audioEngine.playCue(cue);
    }
    dragRef.current = null;
  }

  function onScrollPointerDown(e: React.PointerEvent) {
    if (!zoomedIn || !scrollRef.current) return;
    panningRef.current = true;
    const rect = scrollRef.current.getBoundingClientRect();
    const ratio = (e.clientX - rect.left) / rect.width;
    setView((prev) => {
      const span = Math.max(MIN_VIEW_SEC, prev.end - prev.start);
      return clampView(ratio * duration - span / 2, span);
    });
  }

  const selectedLen = Math.max(0, outSec - inSec);
  const zoomLabel = duration > 0 ? `${(duration / viewSpan).toFixed(1)}×` : "1.0×";

  return (
    <div className="wave-overlay" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="wave-modal">
        <div className="wave-head">
          <div className="wave-title">
            <span className="wave-no">CUE {cue.no}</span>
            <span>{cue.title || cue.fileName}</span>
          </div>
          <button className="btn btn-ghost" onClick={onClose}>
            閉じる
          </button>
        </div>

        <div
          className="wave-canvas-wrap"
          ref={wrapRef}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
        >
          <canvas ref={canvasRef} className="wave-canvas" />
          {duration <= 0 && <div className="wave-missing">音源が読み込まれていません</div>}
        </div>

        <div className="wave-zoom">
          <button
            className="zoom-btn"
            onClick={() => zoom(2)}
            disabled={!zoomedIn}
            title="縮小"
          >
            −
          </button>
          <span className="zoom-level">{zoomLabel}</span>
          <button
            className="zoom-btn"
            onClick={() => zoom(0.5)}
            disabled={viewSpan <= MIN_VIEW_SEC}
            title="拡大"
          >
            ＋
          </button>

          <button className="btn btn-ghost tiny" onClick={() => setView({ start: 0, end: duration })} disabled={!zoomedIn}>
            全体表示
          </button>
          <button className="btn btn-ghost tiny" onClick={zoomToSelection} disabled={selectedLen <= 0}>
            選択範囲を拡大
          </button>

          <div
            className={`wave-scroll${zoomedIn ? "" : " disabled"}`}
            ref={scrollRef}
            onPointerDown={onScrollPointerDown}
          >
            <div
              className="wave-thumb"
              style={{
                left: `${duration > 0 ? (viewStart / duration) * 100 : 0}%`,
                width: `${duration > 0 ? Math.min(100, (viewSpan / duration) * 100) : 100}%`,
              }}
            />
          </div>
        </div>

        <div className="wave-readout">
          <div className="wave-field">
            <span className="dot dot-in" />
            <span className="wave-field-label">開始</span>
            <input
              type="number"
              min={0}
              max={duration}
              step={0.1}
              value={inSec}
              onChange={(e) => updateCue(cueId, { trimInSec: clamp(Number(e.target.value), 0, outSec - 0.01) })}
            />
            <span className="unit">秒</span>
          </div>
          <div className="wave-field">
            <span className="dot dot-out" />
            <span className="wave-field-label">終了</span>
            <input
              type="number"
              min={0}
              max={duration}
              step={0.1}
              value={round3(outSec)}
              onChange={(e) =>
                updateCue(cueId, { trimOutSec: clamp(Number(e.target.value), inSec + 0.01, duration) })
              }
            />
            <span className="unit">秒</span>
          </div>
          <div className="wave-len">
            鳴る長さ <strong>{formatClockPrecise(selectedLen)}</strong>
          </div>
        </div>

        <div className="wave-actions">
          {/* Transport symbols rather than words: these are the standard shapes
              for these three actions, and they stay compact next to the trim
              readout. Deliberately not the cue's configured start/end actions —
              while trimming you want plain play/pause/stop. */}
          <button
            className="btn btn-accent wave-transport"
            title={progress.status === "playing" ? "一時停止" : "選択範囲を試聴"}
            onClick={() => {
              audioEngine.resume();
              if (progress.status === "playing") audioEngine.pauseCue(cueId);
              else audioEngine.playCue(cue);
            }}
          >
            {progress.status === "playing" ? "❙❙" : "▶"}
          </button>
          <button
            className="btn btn-ghost wave-transport"
            title="停止"
            disabled={progress.status === "stopped"}
            onClick={() => audioEngine.stopCueNow(cueId)}
          >
            ■
          </button>
          <button className="btn btn-ghost" onClick={() => updateCue(cueId, { trimInSec: 0, trimOutSec: 0 })}>
            範囲をリセット
          </button>
          <span className="wave-hint">
            クリックまたは白い線をつまんで動かすとその位置から再生／ドラッグで範囲選択／緑・橙のライン、またはひし形のループ範囲マーカーをつまんで微調整
          </span>
        </div>
      </div>
    </div>
  );
}

function round3(v: number): number {
  return Math.round(v * 1000) / 1000;
}

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  return Math.max(lo, Math.min(hi, v));
}
