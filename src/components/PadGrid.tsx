import { useEffect, useRef, useState } from "react";
import { useAppStore } from "../store";
import { useAllCueProgress } from "../hooks/useCueProgress";
import { fireTrigger } from "../hooks/fireTrigger";
import { setAlwaysOnTop } from "../platform";
import { dbToSliderPos, formatClock, formatDb, sliderPosToDb, stepLabel } from "../format";
import { actionLabel, BANK_COUNT, PAD_LAYOUTS, layoutByLabel } from "../padLayouts";
import { tagColorHex } from "../tagColors";
import { cueAtPad, padIndexOf, resolveCue } from "../types";

/** Small monochrome speaker glyph — matches the app's plain-glyph icon style
    (see the pause indicator) rather than a colourful emoji. */
function VolumeIcon() {
  return (
    <svg viewBox="0 0 16 16" width="17" height="17" fill="currentColor" aria-hidden="true">
      <path d="M1 6h2.6L7 3.3v9.4L3.6 10H1z" />
      <path d="M9.2 5.1a3 3 0 0 1 0 5.8v-1.2a1.8 1.8 0 0 0 0-3.4z" />
    </svg>
  );
}

/** How long the exit control must be held before show mode ends. */
const EXIT_HOLD_MS = 1000;

export function PadGrid() {
  const cues = useAppStore((s) => s.cues);
  const togglePad = useAppStore((s) => s.togglePad);
  const layoutLabel = useAppStore((s) => s.padLayoutLabel);
  const bank = useAppStore((s) => s.padBank);
  const setPadLayout = useAppStore((s) => s.setPadLayout);
  const setPadBank = useAppStore((s) => s.setPadBank);
  const playheadIndex = useAppStore((s) => s.playheadIndex);
  const setPlayhead = useAppStore((s) => s.setPlayhead);
  const stepFired = useAppStore((s) => s.stepFired);
  const advanceStep = useAppStore((s) => s.advanceStep);
  const mode = useAppStore((s) => s.mode);
  const setMode = useAppStore((s) => s.setMode);
  const masterVolumeDb = useAppStore((s) => s.masterVolumeDb);
  const setMasterVolumeDb = useAppStore((s) => s.setMasterVolumeDb);
  const progress = useAllCueProgress();
  const [onTop, setOnTop] = useState(true);
  const [cooling, setCooling] = useState(false);
  const [holding, setHolding] = useState(false);
  const holdTimer = useRef<number | undefined>(undefined);
  const updateCue = useAppStore((s) => s.updateCue);
  const manualDucking = useAppStore((s) => s.manualDucking);
  const setManualDucking = useAppStore((s) => s.setManualDucking);
  const duckHoldEnabled = useAppStore((s) => s.duckHoldEnabled);
  const duckHoldDb = useAppStore((s) => s.duckHoldDb);
  const [volumePopoverCueId, setVolumePopoverCueId] = useState<string | null>(null);

  const live = mode === "show";

  // Release on the window, not the button: dragging off the control mid-press
  // would otherwise leave the show ducked with nothing holding it down.
  useEffect(() => {
    if (!manualDucking) return;
    const release = () => setManualDucking(false);
    window.addEventListener("pointerup", release);
    window.addEventListener("pointercancel", release);
    return () => {
      window.removeEventListener("pointerup", release);
      window.removeEventListener("pointercancel", release);
    };
  }, [manualDucking, setManualDucking]);

  // Leaving the pad panel while held must not strand the duck either.
  useEffect(() => () => setManualDucking(false), [setManualDucking]);

  // Any click outside the open popover (or its toggle button) closes it.
  useEffect(() => {
    if (!volumePopoverCueId) return;
    function onPointerDown(e: PointerEvent) {
      const target = e.target as HTMLElement;
      if (target.closest(".pad-vol-popover") || target.closest(".pad-vol-btn")) return;
      setVolumePopoverCueId(null);
    }
    window.addEventListener("pointerdown", onPointerDown);
    return () => window.removeEventListener("pointerdown", onPointerDown);
  }, [volumePopoverCueId]);

  useEffect(() => {
    setAlwaysOnTop(onTop).catch(console.error);
    return () => {
      setAlwaysOnTop(false).catch(console.error);
    };
  }, [onTop]);

  // Hold to leave show mode: a stray tap can't drop the operator out mid-show.
  function startHold() {
    setHolding(true);
    holdTimer.current = window.setTimeout(() => {
      setHolding(false);
      setMode("edit");
    }, EXIT_HOLD_MS);
  }

  function cancelHold() {
    window.clearTimeout(holdTimer.current);
    setHolding(false);
  }

  useEffect(() => () => window.clearTimeout(holdTimer.current), []);

  const layout = layoutByLabel(layoutLabel);
  const perBank = layout.cols * layout.rows;
  const start = bank * perBank;

  // The row is where the operator is in the sheet; the sound is what it fires.
  const nextRow = cues[playheadIndex];
  const nextCue = nextRow ? resolveCue(cues, nextRow) : undefined;
  const nextPad = nextRow ? padIndexOf(cues, nextRow.id) : undefined;
  const nextPlaying = nextCue ? progress[nextCue.id]?.status === "playing" : false;

  function onAdvance() {
    if (cooling) return;
    advanceStep();
    setCooling(true);
    window.setTimeout(() => setCooling(false), 450);
  }

  function pressPad(cueId: string) {
    const cue = cues.find((c) => c.id === cueId);
    if (!cue) return;
    fireTrigger(cueId);
    // Whichever pad was pressed becomes the reference point, so an out-of-order
    // press re-syncs the pointer instead of leaving it stranded.
    setPlayhead(cues.findIndex((c) => c.id === cueId) + 1);
  }

  return (
    <div className="pad-panel">
      {/* Always-on-top and the close button belong to preparation only; the
          grid size stays available so it can be adjusted during a show. */}
      <div className="pad-head">
        <select
          value={layoutLabel}
          onChange={(e) => setPadLayout(e.target.value)}
          title="パッドの配置（マスの数）"
        >
          {PAD_LAYOUTS.map((l) => (
            <option key={l.label} value={l.label}>
              {l.label}
            </option>
          ))}
        </select>

        <div className="bank-row">
          {Array.from({ length: BANK_COUNT }, (_, i) => (
            <button key={i} className={`bank${i === bank ? " active" : ""}`} onClick={() => setPadBank(i)}>
              {i + 1}
            </button>
          ))}
        </div>

        {!live && (
          <label className="ontop">
            <input type="checkbox" checked={onTop} onChange={(e) => setOnTop(e.target.checked)} />
            常に最前面
          </label>
        )}


        {duckHoldEnabled && (
          <button
            className={`duck-hold${manualDucking ? " active" : ""}`}
            onPointerDown={() => setManualDucking(true)}
            title="押している間だけ、鳴っている音がすべて下がります（離すと戻ります）"
          >
            {manualDucking ? `${duckHoldDb} dB 下げています` : "押している間 下げる"}
          </button>
        )}

        {live && (
          <label className="pad-master" title="全体の音量">
            Master
            <input
              type="range"
              min={0}
              max={1}
              step={0.001}
              value={dbToSliderPos(masterVolumeDb)}
              onChange={(e) => setMasterVolumeDb(sliderPosToDb(Number(e.target.value)))}
            />
            <span className="pad-master-value">{formatDb(masterVolumeDb)} dB</span>
          </label>
        )}

        {live ? (
          <button
            className={`exit-hold${holding ? " holding" : ""}`}
            onPointerDown={startHold}
            onPointerUp={cancelHold}
            onPointerLeave={cancelHold}
            onPointerCancel={cancelHold}
            title="押し続けると本番モードを終了します"
          >
            <span className="exit-fill" />
            <span className="exit-label">{holding ? "そのまま長押し…" : "長押しで本番モード終了"}</span>
          </button>
        ) : (
          <button className="btn btn-ghost" onClick={togglePad}>
            閉じる
          </button>
        )}
      </div>

      <div className="next-bar">
        <div className="next-bar-info">
          {nextCue ? (
            <div className="next-bar-main">
              <span className="next-bar-label">{stepFired ? "再生中" : "次に出す"}</span>
              {nextPad !== undefined && <span className="next-bar-pad">{nextPad + 1}</span>}
              <span className="next-bar-title">{nextCue.title || nextCue.fileName}</span>
            </div>
          ) : (
            <div className="next-bar-main">
              <span className="next-bar-label">すべてのキューを出し終えました</span>
            </div>
          )}
        </div>

        <button
          className={`step-btn${cooling ? " cooling" : ""}`}
          onClick={onAdvance}
          disabled={!nextCue || cooling}
          title="スペースキーでも押せます"
        >
          <span className="step-btn-label">
            {nextCue ? stepLabel(nextCue.endAction, nextCue.fadeOutMs, stepFired, nextPlaying) : "—"}
          </span>
          {!live && <span className="step-btn-key">Space</span>}
        </button>
      </div>

      <div
        className="pad-grid"
        style={{
          gridTemplateColumns: `repeat(${layout.cols}, 1fr)`,
          gridTemplateRows: `repeat(${layout.rows}, 1fr)`,
        }}
      >
        {Array.from({ length: perBank }, (_, i) => {
          const padIndex = start + i;
          const cue = cueAtPad(cues, padIndex);
          // A shortcut shows — and controls — the cue it points at.
          const sound = cue ? resolveCue(cues, cue) : undefined;
          const state = sound ? progress[sound.id] : undefined;
          const status = state?.status ?? "stopped";
          const endSec = sound ? (sound.trimOutSec > 0 ? sound.trimOutSec : sound.duration) : 0;
          const remaining = sound && state ? Math.max(0, endSec - state.positionSec) : 0;

          return (
            <div key={padIndex} className="pad-wrap">
              <button
                className={`pad${cue ? " assigned" : ""} status-${status}${
                  state?.fadingOut ? " fading-out" : ""
                }`}
                disabled={!cue}
                onClick={() => cue && pressPad(cue.id)}
              >
                {cue && status === "paused" && (
                  <span className="pad-pause-icon" title="一時停止中">
                    ❙❙
                  </span>
                )}
                <span className="pad-num-row">
                  <span className="pad-num">{padIndex + 1}</span>
                  {cue?.shortcutOf && (
                    <span className="pad-shortcut-mark" title="ショートカット（同じ音源をもう一度出すためのボタン）">
                      ↩
                    </span>
                  )}
                  {sound?.tagColor && (
                    <span className="pad-tag-dot" style={{ background: tagColorHex(sound.tagColor) }} />
                  )}
                </span>
                {sound && <span className="pad-title">{sound.title || sound.fileName}</span>}
                {sound && <span className="pad-kind">{actionLabel(sound.startAction, sound.endAction)}</span>}
                {sound && state?.vamping && (
                  <span className="pad-vamp">
                    繰り返し中 ×{state.loopPass}
                    <span className="pad-vamp-hint">押すと抜ける</span>
                  </span>
                )}
                {sound && status === "playing" && !state?.vamping && (
                  <span className="pad-remaining">-{formatClock(remaining)}</span>
                )}
              </button>

              {cue && (
                <button
                  className="pad-vol-btn"
                  title="このキューの音量を調整"
                  onClick={(e) => {
                    e.stopPropagation();
                    setVolumePopoverCueId((id) => (id === cue.id ? null : cue.id));
                  }}
                >
                  <VolumeIcon />
                </button>
              )}

              {cue && sound && volumePopoverCueId === cue.id && (
                <div className={`pad-vol-popover${i % layout.cols < layout.cols / 2 ? " opens-right" : ""}`}>
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.001}
                    value={dbToSliderPos(sound.volumeDb)}
                    onChange={(e) => updateCue(sound.id, { volumeDb: sliderPosToDb(Number(e.target.value)) })}
                  />
                  <span className="pad-vol-value">{formatDb(sound.volumeDb)} dB</span>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
