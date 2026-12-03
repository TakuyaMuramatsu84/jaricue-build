import { useEffect, useRef, useState } from "react";
import { useAppStore } from "../store";
import { audioEngine } from "../audioEngine";
import { useCueProgress } from "../hooks/useCueProgress";
import { formatClockPrecise } from "../format";
import { PmIcon } from "./prepIcons";

type DragTarget = "loopIn" | "loopOut" | "playhead" | null;

const HANDLE_GRAB_PX = 12;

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
  const pointerRef = useRef<number | null>(null);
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

  function onPointerDown(e: React.PointerEvent<HTMLDivElement>) {
    if (e.button !== 0 || !e.isPrimary || pointerRef.current !== null) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const distance = (t: number) => Math.abs(x - pctOf(t) * rect.width / 100);
    const handle = (e.target as HTMLElement).dataset.handle;
    if (handle === "loopIn" || handle === "loopOut") {
      dragRef.current = handle;
    } else if (playheadSec !== null && distance(playheadSec) <= HANDLE_GRAB_PX) {
      dragRef.current = "playhead";
      if (progress.status === "playing") audioEngine.pauseCue(cueId);
      setScrubSec(playheadSec);
    }
    e.currentTarget.setPointerCapture(e.pointerId);
    pointerRef.current = e.pointerId;
  }

  function onPointerMove(e: React.PointerEvent) {
    const drag = dragRef.current;
    if (!drag || pointerRef.current !== e.pointerId) return;
    const t = round3(timeOfX(e.clientX));
    if (drag === "loopIn") {
      setBoundary("loopIn", t);
    } else if (drag === "loopOut") {
      setBoundary("loopOut", t);
    } else {
      setScrubSec(Math.max(trimIn, Math.min(t, trimOut)));
    }
  }

  function clearPointer(e: React.PointerEvent) {
    if (pointerRef.current !== e.pointerId) return;
    pointerRef.current = null;
    dragRef.current = null;
    setScrubSec(null);
  }

  function onPointerUp(e: React.PointerEvent) {
    if (pointerRef.current !== e.pointerId) return;
    if (dragRef.current === "playhead" || dragRef.current === null) {
      const at = clamp(round3(timeOfX(e.clientX)), trimIn, trimOut);
      audioEngine.resume();
      audioEngine.playCueFrom(cue!, at);
    }
    clearPointer(e);
  }

  function setBoundary(target: "loopIn" | "loopOut", at: number) {
    if (target === "loopIn") {
      updateCue(cueId, { loopRangeInSec: clamp(at, trimIn, loopOut - .05) });
    } else {
      updateCue(cueId, { loopRangeOutSec: clamp(at, Math.min(trimOut, loopIn + .05), trimOut) });
    }
  }

  return (
    <div className="wave-overlay loop-range-overlay" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="loop-range-modal" role="dialog" aria-modal="true" aria-labelledby="loop-range-title">
        <div className="loop-range-title" id="loop-range-title">繰り返す範囲</div>
        <div className="loop-range-name">{cue.title || cue.fileName}</div>

        <div
          className="loop-range-bar-wrap"
          ref={wrapRef}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={clearPointer}
          onLostPointerCapture={clearPointer}
        >
          <div className="loop-range-bar" />
          <div
            className="loop-range-fill"
            style={{ left: `${pctOf(loopIn)}%`, width: `${Math.max(0, pctOf(loopOut) - pctOf(loopIn))}%` }}
          />
          {playheadSec !== null && (
            <div className="loop-range-playhead" style={{ left: `${pctOf(playheadSec)}%` }} />
          )}
          <div className="loop-range-handle" data-handle="loopIn" style={{ left: `${pctOf(loopIn)}%` }} />
          <div className="loop-range-handle" data-handle="loopOut" style={{ left: `${pctOf(loopOut)}%` }} />
        </div>

        <div className="loop-range-length">長さ <span>{formatClockPrecise(loopOut - loopIn)}</span></div>

        <div className="loop-range-times">
          {([
            ["loopIn", "始め", loopIn],
            ["loopOut", "終わり", loopOut],
          ] as const).map(([target, label, at]) => (
            <div key={target}>
              <span>{label}</span>
              <span className="loop-range-step">
                <button type="button" aria-label={label + "を0.1秒戻す"} onClick={() => setBoundary(target, round3(at - .1))}><PmIcon name="minus" /></button>
                <span>{formatClockPrecise(at)}</span>
                <button type="button" aria-label={label + "を0.1秒進める"} onClick={() => setBoundary(target, round3(at + .1))}><PmIcon name="plus" /></button>
              </span>
            </div>
          ))}
        </div>

        <div className="loop-range-foot">
          <div className="loop-range-transport">
            <button
              type="button"
              className="loop-range-round primary"
              aria-label={progress.status === "playing" ? "一時停止" : "ループ範囲を再生"}
              onClick={() => {
                audioEngine.resume();
                if (progress.status === "playing") audioEngine.pauseCue(cueId);
                else if (progress.status === "paused") audioEngine.playCue(cue);
                else audioEngine.playCueFrom(cue, loopIn);
              }}
            >
              <svg viewBox="0 0 16 16" aria-hidden="true">
                <path d={progress.status === "playing" ? "M4 3h3v10H4zM9 3h3v10H9z" : "M4 2.5v11l9.5-5.5z"} />
              </svg>
            </button>
            <button
              type="button"
              className="loop-range-round"
              aria-label="停止"
              disabled={progress.status === "stopped"}
              onClick={() => audioEngine.stopCueNow(cueId)}
            >
              <svg viewBox="0 0 16 16" aria-hidden="true">
                <rect x="3.5" y="3.5" width="9" height="9" rx="1.5" />
              </svg>
            </button>
            <button type="button" className="loop-range-reset" onClick={() => updateCue(cueId, { loopRangeInSec: 0, loopRangeOutSec: 0 })}>
              全体に戻す
            </button>
          </div>
          <button type="button" className="loop-range-done" onClick={onClose}>完了</button>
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
