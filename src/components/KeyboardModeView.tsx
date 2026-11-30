import { useEffect, useRef, useState } from "react";
import { useAppStore } from "../store";
import { useAllCueProgress } from "../hooks/useCueProgress";
import { fireTrigger } from "../hooks/fireTrigger";
import { formatClock, formatDb, dbToSliderPos, sliderPosToDb, stepLabel } from "../format";
import { actionLabel, KEYBOARD_PAGE_SIZE, KEY_ROWS } from "../padLayouts";
import { tagColorHex } from "../tagColors";
import { cueAtPad, padIndexOf, resolveCue } from "../types";

/** Small monochrome speaker glyph — matches the app's plain-glyph icon style
    (see the pause indicator) rather than a colourful emoji. Same as PadGrid's. */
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

/**
 * The pad grid needs a click; this is the same surface driven entirely from
 * the keyboard instead. Laid out as the keyboard's own four rows so the
 * mapping reads at a glance, with cells that stretch to fill whatever space
 * is available — never a scrollbar, whatever the window size. Also doubles
 * as a prep-mode preview (opened from the toolbar or Ctrl+K), same as the
 * pad grid does, so `live` decides between "long-press to end the show" and
 * a plain close button.
 */
export function KeyboardModeView() {
  const cues = useAppStore((s) => s.cues);
  const keyboardPage = useAppStore((s) => s.keyboardPage);
  const setKeyboardPage = useAppStore((s) => s.setKeyboardPage);
  const triggerByKeyboard = useAppStore((s) => s.triggerByKeyboard);
  const playheadIndex = useAppStore((s) => s.playheadIndex);
  const setPlayhead = useAppStore((s) => s.setPlayhead);
  const stepFired = useAppStore((s) => s.stepFired);
  const advanceStep = useAppStore((s) => s.advanceStep);
  const mode = useAppStore((s) => s.mode);
  const setMode = useAppStore((s) => s.setMode);
  const toggleKeyboardVisible = useAppStore((s) => s.toggleKeyboardVisible);
  const masterVolumeDb = useAppStore((s) => s.masterVolumeDb);
  const setMasterVolumeDb = useAppStore((s) => s.setMasterVolumeDb);
  const manualDucking = useAppStore((s) => s.manualDucking);
  const setManualDucking = useAppStore((s) => s.setManualDucking);
  const duckHoldEnabled = useAppStore((s) => s.duckHoldEnabled);
  const duckHoldDb = useAppStore((s) => s.duckHoldDb);
  const updateCue = useAppStore((s) => s.updateCue);
  const progress = useAllCueProgress();
  const [holding, setHolding] = useState(false);
  const holdTimer = useRef<number | undefined>(undefined);
  const [volumePopoverCueId, setVolumePopoverCueId] = useState<string | null>(null);

  const live = mode === "show";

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

  // Leaving this view while held must not strand the duck either.
  useEffect(() => () => setManualDucking(false), [setManualDucking]);

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;

      if (e.code === "Space") {
        e.preventDefault();
        useAppStore.getState().advanceStep();
        return;
      }

      triggerByKeyboard(e.code);
    }

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [triggerByKeyboard]);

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

  const padCount = cues.filter((c) => c.padEnabled).length;
  const pageCount = Math.max(1, Math.ceil(padCount / KEYBOARD_PAGE_SIZE));
  const rowStart = KEY_ROWS.reduce<number[]>((acc, _row, i) => {
    acc.push(i === 0 ? 0 : acc[i - 1] + KEY_ROWS[i - 1].length);
    return acc;
  }, []);

  // The row is where the operator is in the sheet; the sound is what it fires.
  const nextRow = cues[playheadIndex];
  const nextCue = nextRow ? resolveCue(cues, nextRow) : undefined;
  const nextPad = nextRow ? padIndexOf(cues, nextRow.id) : undefined;
  const nextPlaying = nextCue ? progress[nextCue.id]?.status === "playing" : false;

  function pressCell(cueId: string) {
    const cue = cues.find((c) => c.id === cueId);
    if (!cue) return;
    fireTrigger(cueId);
    setPlayhead(cues.findIndex((c) => c.id === cueId) + 1);
  }

  return (
    <div className="kbd-panel">
      <div className="kbd-head">
        <span className="kbd-title">キーボードモード</span>

        {pageCount > 1 && (
          <div className="bank-row">
            {Array.from({ length: pageCount }, (_, i) => (
              <button
                key={i}
                className={`bank${i === keyboardPage ? " active" : ""}`}
                onClick={() => setKeyboardPage(i)}
              >
                {i + 1}
              </button>
            ))}
          </div>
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
          <button className="btn btn-ghost" onClick={toggleKeyboardVisible}>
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

        <button className="step-btn" onClick={advanceStep} disabled={!nextCue} title="スペースキーでも押せます">
          <span className="step-btn-label">
            {nextCue ? stepLabel(nextCue.endAction, nextCue.fadeOutMs, stepFired, nextPlaying) : "—"}
          </span>
          <span className="step-btn-key">Space</span>
        </button>
      </div>

      <div className="kbd-grid">
        {KEY_ROWS.map((row, rowIndex) => (
          <div className="kbd-row-band" key={rowIndex}>
            {row.map((key, colIndex) => {
              const slot = rowStart[rowIndex] + colIndex;
              const padIndex = keyboardPage * KEYBOARD_PAGE_SIZE + slot;
              const cue = cueAtPad(cues, padIndex);
              // A shortcut shows — and controls — the cue it points at.
              const sound = cue ? resolveCue(cues, cue) : undefined;
              const state = sound ? progress[sound.id] : undefined;
              const status = state?.status ?? "stopped";
              const endSec = sound ? (sound.trimOutSec > 0 ? sound.trimOutSec : sound.duration) : 0;
              const remaining = sound && state ? Math.max(0, endSec - state.positionSec) : 0;

              return (
                <div className="kbd-cell-wrap" key={key.code}>
                  <button
                    className={`pad kbd-cell${cue ? " assigned" : ""} status-${status}${
                      state?.fadingOut ? " fading-out" : ""
                    }`}
                    disabled={!cue}
                    onClick={() => cue && pressCell(cue.id)}
                  >
                    {cue && status === "paused" && (
                      <span className="pad-pause-icon" title="一時停止中">
                        ❙❙
                      </span>
                    )}
                    <span className="pad-num-row">
                      <span className="kbd-key-cap">{key.label}</span>
                      {cue && <span className="pad-num">{padIndex + 1}</span>}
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
                    <div className={`pad-vol-popover${colIndex < row.length / 2 ? " opens-right" : ""}`}>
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
        ))}
      </div>
    </div>
  );
}
