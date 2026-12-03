import { useLayoutEffect, useMemo, useRef, useState, type PointerEvent, type ReactNode } from "react";
import { useAppStore } from "../store";
import { audioEngine } from "../audioEngine";
import { useCueProgress, type CueProgressState } from "../hooks/useCueProgress";
import { formatClockPrecise } from "../format";
import type { Cue } from "../types";
import { PmIcon, PrepIcon } from "./prepIcons";

type Handle = "start" | "end" | "loopStart" | "loopEnd" | "playhead" | "seek";
const CLICK_MOVE_PX = 4;
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

export function WaveformEditor({ cueId, onClose }: { cueId: string; onClose: () => void }) {
  const cue = useAppStore((s) => s.cues.find((item) => item.id === cueId));
  const progress = useCueProgress(cueId);
  if (!cue) return null;

  return (
    <div className="wave-overlay" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <section className="wave-modal ed-wave-dialog" role="dialog" aria-label="波形で範囲を指定">
        <div className="ed-wave-footer">
          <strong>{cue.title || cue.fileName}</strong>
          <button type="button" onClick={onClose}>閉じる</button>
        </div>
        <EdWaveform key={cueId} cue={cue} progress={progress} />
      </section>
    </div>
  );
}

export function EdWaveform({ cue, progress, editable = true, extra }: {
  cue: Cue;
  progress: CueProgressState;
  editable?: boolean;
  /** Placed after ▶ ■ in the transport row (the inspector's 本番どおり). */
  extra?: ReactNode;
}) {
  const updateCue = useAppStore((s) => s.updateCue);
  const darkMode = useAppStore((s) => s.darkMode);
  const canvas = useRef<HTMLCanvasElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const gesture = useRef<{ id: number; handle: Handle; x: number; y: number; moved: boolean; offset: number } | null>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [zoom, setZoom] = useState(0);
  const [viewStart, setViewStart] = useState(0);
  const [scrub, setScrub] = useState<number | null>(null);
  const duration = Math.max(0, cue.duration);
  const loaded = audioEngine.hasBuffer(cue.id);
  const end = clamp(cue.trimOutSec || duration, 0, duration);
  const start = clamp(cue.trimInSec, 0, end);
  const shortest = Math.min(1, duration);
  const span = zoom === 0 || !duration ? duration : duration * (shortest / duration) ** zoom;
  const scrollEnd = Math.max(0, duration - span);
  const from = clamp(viewStart, 0, scrollEnd);
  const to = from + span;
  const playing = progress.status === "playing";
  const playhead = scrub ?? (progress.status === "stopped" ? null : progress.positionSec);
  const loopEnd = clamp(cue.loopRangeOutSec || end, start, end);
  const loopStart = clamp(cue.loopRangeInSec || start, start, loopEnd);
  const cut = start > 0 || end < duration;
  const peaks = useMemo(() => loaded && duration > 0
    ? audioEngine.getPeaks(cue.id, size.width, from, to)
    : undefined, [loaded, cue.id, cue.filePath, duration, size.width, from, to]);

  useLayoutEffect(() => {
    const element = box.current;
    if (!element) return;
    const measure = () => setSize({ width: element.clientWidth, height: element.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    const element = canvas.current;
    const { width, height } = size;
    if (!element || !width || !height) return;
    const dpr = window.devicePixelRatio || 1;
    element.width = Math.round(width * dpr);
    element.height = Math.round(height * dpr);
    const ctx = element.getContext("2d");
    if (!ctx || !peaks) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    // 色は枠の CSS（--ed-wave-ink）から。明るい編集欄と暗い窓で違う。
    ctx.fillStyle = getComputedStyle(element).getPropertyValue("--ed-wave-ink").trim() || "#d1d5df";
    const mid = height / 2;
    for (let x = 0; x < width; x++) {
      const top = mid - peaks[2 * x + 1] * mid * 0.94;
      const bottom = mid - peaks[2 * x] * mid * 0.94;
      ctx.fillRect(x, top, 1, Math.max(1, bottom - top));
    }
  }, [size, peaks, darkMode]);

  function seek(time: number) {
    audioEngine.resume();
    audioEngine.playCueFrom(cue, clamp(time, start, end));
  }

  function timeAt(x: number) {
    const rect = box.current!.getBoundingClientRect();
    return from + clamp((x - rect.left) / Math.max(1, rect.width), 0, 1) * span;
  }

  function begin(e: PointerEvent<HTMLDivElement>) {
    if (e.button !== 0 || !loaded || !duration || gesture.current) return;
    const target = (e.target as HTMLElement).closest<HTMLElement>("[data-ed-handle]");
    const handle = (target?.dataset.edHandle as Handle | undefined) ?? "seek";
    const markers = { start, end, loopStart, loopEnd, playhead, seek: null };
    const marker = markers[handle];
    gesture.current = {
      id: e.pointerId, handle, x: e.clientX, y: e.clientY, moved: false,
      offset: marker === null ? 0 : marker - timeAt(e.clientX),
    };
    e.currentTarget.setPointerCapture(e.pointerId);
  }

  function changeHandle(handle: Handle, time: number) {
    const t = Math.round(time * 1000) / 1000;
    switch (handle) {
      case "start":
        updateCue(cue.id, { trimInSec: clamp(t, 0, Math.max(0, end - 0.01)) });
        break;
      case "end":
        updateCue(cue.id, { trimOutSec: clamp(t, Math.min(start + 0.01, duration), duration) });
        break;
      case "loopStart":
        updateCue(cue.id, { loopRangeInSec: clamp(t, start, Math.max(start, loopEnd - 0.05)) });
        break;
      case "loopEnd":
        updateCue(cue.id, { loopRangeOutSec: clamp(t, Math.min(end, loopStart + 0.05), end) });
        break;
      case "playhead":
        setScrub(clamp(t, start, end));
        break;
    }
  }

  function move(e: PointerEvent<HTMLDivElement>) {
    const drag = gesture.current;
    if (!drag || drag.id !== e.pointerId) return;
    if (!drag.moved) {
      const movement = drag.handle === "seek" ? Math.hypot(e.clientX - drag.x, e.clientY - drag.y) : Math.abs(e.clientX - drag.x);
      if (movement < CLICK_MOVE_PX) return;
      drag.moved = true;
      if (drag.handle === "playhead" && playing) audioEngine.pauseCue(cue.id);
    }
    changeHandle(drag.handle, timeAt(e.clientX) + drag.offset);
  }

  function endGesture(e: PointerEvent<HTMLDivElement>, cancelled = false) {
    const drag = gesture.current;
    if (!drag || drag.id !== e.pointerId) return;
    gesture.current = null;
    setScrub(null);
    if (cancelled) return;
    if (drag.handle === "seek") {
      if (!drag.moved && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < CLICK_MOVE_PX) seek(timeAt(e.clientX));
    } else if (drag.handle === "playhead") {
      seek(timeAt(e.clientX) + drag.offset);
    } else if (drag.moved || Math.abs(e.clientX - drag.x) >= CLICK_MOVE_PX) {
      changeHandle(drag.handle, timeAt(e.clientX) + drag.offset);
    }
  }

  const ratio = (time: number) => (time - from) / (span || 1);
  const percent = (time: number) => `${100 * clamp(ratio(time), 0, 1)}%`;
  const visible = (time: number) => time >= from - 1e-7 && time <= to + 1e-7;
  const close = (end - start) * size.width < span * 32;
  const loopRangeSet = cue.loop && (loopStart > start || loopEnd < end);

  function handle(kind: Handle, time: number, label: string) {
    if (!visible(time)) return null;
    return (
      <span className="ed-handle" data-ed-handle={kind} style={{ left: percent(time) }}
        role="slider" tabIndex={0} aria-label={label} aria-valuemin={0} aria-valuemax={duration}
        aria-valuenow={time} aria-valuetext={formatClockPrecise(time)}
        onKeyDown={(e) => {
          if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
          e.preventDefault();
          e.stopPropagation();
          const next = time + (e.key === "ArrowRight" ? 0.1 : -0.1);
          if (kind === "playhead") seek(next);
          else changeHandle(kind, next);
        }} />
    );
  }

  return (
    <div className="ed-wave-panel">
      <div ref={box} className="ed-wavebox" data-cut={cut} data-close={close}
        onPointerDown={begin} onPointerMove={move} onPointerUp={(e) => endGesture(e)}
        onLostPointerCapture={(e) => endGesture(e, true)}>
        <canvas ref={canvas} aria-hidden="true" />
        {loaded && duration ? (
          <>
            <span className="ed-wave-mask" style={{ left: 0, width: percent(start) }} />
            <span className="ed-wave-mask" style={{ left: percent(end), right: 0 }} />
            {to >= start && from <= end && (
              <span className="ed-trim-frame" style={{ left: percent(start), right: `${100 - 100 * clamp(ratio(end), 0, 1)}%` }} />
            )}
            {playhead !== null && handle("playhead", playhead, "再生位置")}
            {editable && loopRangeSet && handle("loopStart", loopStart, "ループ開始")}
            {editable && loopRangeSet && handle("loopEnd", loopEnd, "ループ終了")}
            {editable && handle("start", start, "トリム開始")}
            {editable && handle("end", end, "トリム終了")}
          </>
        ) : <span className="ed-wave-missing">音源が読み込まれていません</span>}
      </div>
      {scrollEnd > 0 && (
        <EdWaveTrack label="波形の表示位置" className="ed-wave-scroll"
          value={from / scrollEnd} fraction={span / duration} onChange={(value) => setViewStart(value * scrollEnd)} />
      )}
      <div className="ed-trim-times" data-cut={cut}>
        <span>ここから <b>{formatClockPrecise(start)}</b></span>
        <span>ここまで <b>{formatClockPrecise(end)}</b></span>
      </div>
      <div className="ed-wave-footer">
        <button type="button" className="ed-transport" aria-label={playing ? "一時停止" : "再生"}
          disabled={!loaded || !duration} onClick={() => {
            audioEngine.resume();
            if (playing) audioEngine.pauseCue(cue.id);
            else audioEngine.playCue(cue);
          }}><PrepIcon name={playing ? "pause" : "play"} /></button>
        <button type="button" className="ed-transport" aria-label="停止" disabled={progress.status === "stopped"}
          onClick={() => audioEngine.stopCueNow(cue.id)}><PrepIcon name="stop" /></button>
        {extra}
        <span className="ed-wave-time">{formatClockPrecise(playhead ?? start)} <small>/ {formatClockPrecise(duration)}</small></span>
        <div className="ed-zoom">
          <button type="button" aria-label="波形全体を表示" disabled={zoom === 0}
            onClick={() => { setZoom(0); setViewStart(0); }}><PmIcon name="minus" /></button>
          <EdWaveTrack label="波形の拡大" value={zoom} disabled={duration <= shortest}
            onChange={(value) => { setViewStart(from); setZoom(value); }} />
          <button type="button" aria-label="波形を拡大" disabled={duration <= shortest || zoom >= 1}
            onClick={() => { setViewStart(from); setZoom((value) => Math.min(1, value + 0.2)); }}><PmIcon name="plus" /></button>
        </div>
      </div>
    </div>
  );
}

function EdWaveTrack({ label, className = "", value, fraction = 0, disabled = false, onChange }: {
  label: string;
  className?: string;
  value: number;
  fraction?: number;
  disabled?: boolean;
  onChange: (value: number) => void;
}) {
  function move(e: PointerEvent<HTMLDivElement>) {
    const rect = e.currentTarget.getBoundingClientRect();
    const ratio = (e.clientX - rect.left) / Math.max(1, rect.width);
    onChange(clamp((ratio - fraction / 2) / (1 - fraction), 0, 1));
  }

  return (
    <div className={`ed-wave-track ${className}`} role="slider" tabIndex={disabled ? -1 : 0}
      aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(value * 100)}
      aria-disabled={disabled}
      onPointerDown={(e) => {
        if (disabled || e.button !== 0) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        move(e);
      }}
      onPointerMove={(e) => {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) move(e);
      }}
      onKeyDown={(e) => {
        if (disabled || (e.key !== "ArrowLeft" && e.key !== "ArrowRight")) return;
        e.preventDefault();
        e.stopPropagation();
        onChange(clamp(value + (e.key === "ArrowRight" ? 0.05 : -0.05), 0, 1));
      }}>
      <i style={{ left: `${(1 - fraction) * value * 100}%`, width: fraction ? `${fraction * 100}%` : undefined }} />
    </div>
  );
}
