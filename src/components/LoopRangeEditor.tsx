import { useEffect, useRef, useState } from "react";
import { useAppStore } from "../store";
import { audioEngine } from "../audioEngine";
import { useCueProgress } from "../hooks/useCueProgress";
import { formatClockPrecise } from "../format";

type DragTarget = "loopIn" | "loopOut" | "playhead" | null;

const HANDLE_GRAB_PX = 10;

/**
 * A plain bar for picking the loop's repeat range, deliberately without a
 * waveform — this only needs two positions within the already-trimmed
 * selection, and decoding/drawing peaks for that is unwarranted weight
 * (2026-08-14, explicit user preference over reusing WaveformEditor's canvas).
 *
 * Transport behaves exactly like the waveform editor's: tap to play from a
 * point, drag the white line to reposition, play/pause/stop. It drives the
 * cue's own playback rather than a separate audition path, which is also what
 * makes the loop audible — the range being edited here *is* the range that
 * playback loops over.
 */
export function LoopRangeEditor({ cueId, onClose }: { cueId: string; onClose: () => void }) {
  const cue = useAppStore((s) => s.cues.find((c) => c.id === cueId));
  const updateCue = useAppStore((s) => s.updateCue);
  const progress = useCueProgress(cueId);

  const wrapRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<DragTarget>(null);
  const [scrubSec, setScrubSec] = useState<number | null>(null);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  if (!cue) return null;

  const trimIn = cue.trimInSec;
  const trimOut = cue.trimOutSec > 0 ? cue.trimOutSec : cue.duration;
  const span = Math.max(0.001, trimOut - trimIn);
  const loopIn = Math.max(trimIn, cue.loopRangeInSec);
  const loopOut = Math.min(trimOut, cue.loopRangeOutSec > 0 ? cue.loopRangeOutSec : trimOut);

  /** Shown while paused too — where you stopped is what you want to see. */
  const playheadSec = scrubSec ?? (progress.status === "stopped" ? null : progress.positionSec);

  const pctOf = (t: number) => Math.max(0, Math.min(100, ((t - trimIn) / span) * 100));
  const timeOfX = (clientX: number): number => {
    const rect = wrapRef.current!.getBoundingClientRect();
    if (rect.width <= 0) return trimIn;
    const ratio = (clientX - rect.left) / rect.width;
    const t = trimIn + Math.max(0, Math.min(1, ratio)) * span;
    return Number.isFinite(t) ? t : trimIn;
  };

  function onPointerDown(e: React.PointerEvent) {
    const rect = wrapRef.current!.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const xOf = (t: number) => ((t - trimIn) / span) * rect.width;

    let target: DragTarget = null;
    if (Math.abs(x - xOf(loopIn)) <= HANDLE_GRAB_PX) target = "loopIn";
    else if (Math.abs(x - xOf(loopOut)) <= HANDLE_GRAB_PX) target = "loopOut";
    else if (playheadSec !== null && Math.abs(x - xOf(playheadSec)) <= HANDLE_GRAB_PX) target = "playhead";

    dragRef.current = target;
    try {
      (e.target as HTMLElement).setPointerCapture(e.pointerId);
    } catch {
      // capture is a nicety; dragging still works without it
    }

    if (target === "playhead") {
      if (progress.status === "playing") audioEngine.pauseCue(cueId);
      setScrubSec(playheadSec);
    }
  }

  function onPointerMove(e: React.PointerEvent) {
    const drag = dragRef.current;
    if (!drag) return;
    const t = round3(timeOfX(e.clientX));
    if (drag === "loopIn") {
      updateCue(cueId, { loopRangeInSec: Math.max(trimIn, Math.min(t, loopOut - 0.05)) });
    } else if (drag === "loopOut") {
      updateCue(cueId, { loopRangeOutSec: Math.max(loopIn + 0.05, Math.min(t, trimOut)) });
    } else {
      setScrubSec(Math.max(trimIn, Math.min(t, trimOut)));
    }
  }

  function onPointerUp(e: React.PointerEvent) {
    try {
      (e.target as HTMLElement).releasePointerCapture(e.pointerId);
    } catch {
      // nothing captured
    }
    // Position read from the release event, not from scrub state: a quick
    // flick releases before the last move has re-rendered.
    const at = Math.max(trimIn, Math.min(round3(timeOfX(e.clientX)), trimOut));
    if (dragRef.current === "playhead" && cue) {
      setScrubSec(null);
      audioEngine.resume();
      audioEngine.playCueFrom(cue, at);
    } else if (dragRef.current === null && cue) {
      // Tap on the bar: move the playhead there and play from it.
      audioEngine.resume();
      audioEngine.playCueFrom(cue, at);
    }
    dragRef.current = null;
  }

  return (
    <div className="wave-overlay" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="wave-modal loop-range-modal">
        <div className="wave-head">
          <div className="wave-title">
            <span className="wave-no">CUE {cue.no}</span>
            <span>ループ範囲を指定 — {cue.title || cue.fileName}</span>
          </div>
          <button className="btn btn-ghost" onClick={onClose}>
            閉じる
          </button>
        </div>

        <div
          className="loop-range-bar-wrap"
          ref={wrapRef}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
        >
          <div className="loop-range-bar" />
          <div
            className="loop-range-fill"
            style={{ left: `${pctOf(loopIn)}%`, width: `${Math.max(0, pctOf(loopOut) - pctOf(loopIn))}%` }}
          />
          {playheadSec !== null && (
            <div className="loop-range-playhead" style={{ left: `${pctOf(playheadSec)}%` }} />
          )}
          <div className="loop-range-handle loop-range-handle-in" style={{ left: `${pctOf(loopIn)}%` }} />
          <div className="loop-range-handle loop-range-handle-out" style={{ left: `${pctOf(loopOut)}%` }} />
        </div>

        <div className="wave-readout">
          <div className="wave-field">
            <span className="dot dot-in" />
            <span className="wave-field-label">開始</span>
            <input
              type="number"
              min={trimIn}
              max={loopOut}
              step={0.1}
              value={round3(loopIn)}
              onChange={(e) =>
                updateCue(cueId, { loopRangeInSec: clamp(Number(e.target.value), trimIn, loopOut - 0.05) })
              }
            />
            <span className="unit">秒</span>
          </div>
          <div className="wave-field">
            <span className="dot dot-out" />
            <span className="wave-field-label">終了</span>
            <input
              type="number"
              min={loopIn}
              max={trimOut}
              step={0.1}
              value={round3(loopOut)}
              onChange={(e) =>
                updateCue(cueId, { loopRangeOutSec: clamp(Number(e.target.value), loopIn + 0.05, trimOut) })
              }
            />
            <span className="unit">秒</span>
          </div>
          <div className="wave-len">
            ループの長さ <strong>{formatClockPrecise(loopOut - loopIn)}</strong>
          </div>
        </div>

        <div className="wave-actions">
          <button
            className="btn btn-accent wave-transport"
            title={progress.status === "playing" ? "一時停止" : "ループ範囲を再生"}
            onClick={() => {
              audioEngine.resume();
              if (progress.status === "playing") audioEngine.pauseCue(cueId);
              else if (progress.status === "paused") audioEngine.playCue(cue);
              else audioEngine.playCueFrom(cue, loopIn);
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
          <button className="btn btn-ghost" onClick={() => updateCue(cueId, { loopRangeInSec: 0, loopRangeOutSec: 0 })}>
            全範囲に戻す
          </button>
          <span className="wave-hint">
            クリックまたは白い線をつまんで動かすとその位置から再生／緑・黄のハンドルをドラッグでループ範囲を調整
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
