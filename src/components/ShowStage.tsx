import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useAppStore } from "../store";
import { audioEngine } from "../audioEngine";
import { useAllCueProgress, type CueProgressState } from "../hooks/useCueProgress";
import { fireTrigger, type PressResult } from "../hooks/fireTrigger";
import { formatClock } from "../format";
import { KEY_ROWS, padSlotForKeyCode } from "../padLayouts";
import { getPadPages, PAD_COLUMNS, resolveCue, type Cue } from "../types";
import { ShowScriptPane } from "./ShowScriptPane";

/**
 * The show screen (A08 + A09 + A10): pads, right-edge Master / 下げる,
 * bottom recent-3 strip, and optional left script PDF when attached and ready.
 * Shared by the mouse pad screen and keyboard mode; `keyboard` adds key caps
 * and the direct-key handler.
 *
 * Pad states (docs/設計し直し): S1 loading, S2 failed, S3 ready, S5 fading in,
 * S6 playing, S7 fading out (a press starts again from the top), S8 fading
 * toward a pause (a press resumes), S9 paused. There is no S4.
 */
type PadState = 1 | 2 | 3 | 5 | 6 | 7 | 8 | 9;

/** How long the exit control must be held before show mode ends. */
const EXIT_HOLD_MS = 1000;
/** The press feedback stays at least this long, even for a very short tap. */
const MIN_PRESS_MS = 90;
const TOAST_MS = 2200;
const TIP_MS = 1500;
const WAVE_BARS = 48;
const SHOW_SPLIT_KEY = "jc-split63";

const KEYS = KEY_ROWS.flat();

/** Master vertical slider curve (-60..-12 -> 0..0.35, -12..+12 -> 0.35..1.0; 0 dB = 0.675). */
function masterDbToPos(db: number): number {
  const clamped = Math.max(-60, Math.min(12, db));
  return clamped <= -12 ? ((clamped + 60) / 48) * 0.35 : 0.35 + ((clamped + 12) / 24) * 0.65;
}

function posToMasterDb(pos: number): number {
  const clamped = Math.max(0, Math.min(1, pos));
  const db = clamped <= 0.35 ? -60 + (clamped / 0.35) * 48 : -12 + ((clamped - 0.35) / 0.65) * 24;
  return Math.round(db * 2) / 2;
}

function formatShowDb(db: number): string {
  if (db <= -60) return "−∞";
  const rounded = Math.round(db * 10) / 10;
  if (rounded === 0) return "0";
  const abs = Math.abs(rounded);
  const text = Number.isInteger(abs) ? String(abs) : abs.toFixed(1);
  return `${rounded > 0 ? "+" : "−"}${text}`;
}

function rowBarPct(db: number): number {
  return Math.max(0, Math.min(100, ((db + 20) / 30) * 100));
}

function loadShowSplit(): string | null {
  try {
    const saved = localStorage.getItem(SHOW_SPLIT_KEY);
    if (saved && /^\d+(\.\d+)?%$/.test(saved)) return saved;
  } catch {
    // ignore storage errors
  }
  return null;
}

function padState(
  sound: Cue,
  progress: CueProgressState | undefined,
  missingCueIds: string[],
  cueLoadErrors: Record<string, string>,
): PadState {
  if (missingCueIds.includes(sound.id) || sound.id in cueLoadErrors) return 2;
  if (!audioEngine.hasBuffer(sound.id)) return 1;
  if (progress?.status === "playing") return progress.fadingIn ? 5 : progress.fadingOut ? 7 : 6;
  if (progress?.status === "paused") return progress.fadingOut ? 8 : 9;
  return 3;
}

function playRange(sound: Cue): [number, number] {
  const start = sound.trimInSec;
  const end = sound.trimOutSec > 0 ? sound.trimOutSec : sound.duration;
  return [start, Math.max(start, end)];
}

function StateIcon({ state }: { state: PadState }) {
  switch (state) {
    case 1:
      return (
        <svg className="sv sv-spin" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-label="読み込み中">
          <path d="M8 2.4a5.6 5.6 0 1 1-5.6 5.6" />
        </svg>
      );
    case 2:
      return (
        <svg className="sv" viewBox="0 0 16 16" aria-label="読めません">
          <circle cx="8" cy="8" r="6" fill="currentColor" />
          <path d="M5.8 5.8l4.4 4.4M10.2 5.8l-4.4 4.4" stroke="var(--show-errbg)" strokeWidth="1.6" strokeLinecap="round" fill="none" />
        </svg>
      );
    case 5:
      return (
        <svg className="sv" viewBox="0 0 16 16" fill="currentColor" aria-label="フェードイン中">
          <path d="M2.5 12.5h11v-9z" />
        </svg>
      );
    case 6:
      return (
        <svg className="sv" viewBox="0 0 16 16" fill="currentColor" aria-label="再生中">
          <path d="M4.5 3v10l8-5z" />
        </svg>
      );
    case 7:
      return (
        <svg className="sv" viewBox="0 0 16 16" fill="currentColor" aria-label="フェードアウト中">
          <path d="M2.5 3.5v9h11z" />
        </svg>
      );
    case 8:
    case 9:
      return (
        <svg className="sv" viewBox="0 0 16 16" fill="currentColor" aria-label={state === 8 ? "一時停止へフェード中" : "一時停止中"}>
          <rect x="3.5" y="3" width="3" height="10" rx=".6" />
          <rect x="9.5" y="3" width="3" height="10" rx=".6" />
        </svg>
      );
    default:
      return null;
  }
}

function WaveBars({ amps }: { amps: number[] }) {
  return (
    <svg viewBox="0 0 191 40" preserveAspectRatio="none" aria-hidden="true">
      {amps.map((a, i) => (
        <rect key={i} x={i * 4} y={20 - a * 19} width="2.4" height={a * 38} rx="1.2" />
      ))}
    </svg>
  );
}

/** Peak heights for the pad's waveform, normalised to the loudest bar. */
function useWave(sound: Cue | undefined, loaded: boolean): number[] | undefined {
  const id = sound?.id;
  const [start, end] = sound ? playRange(sound) : [0, 0];
  return useMemo(() => {
    if (!id || !loaded || end <= start) return undefined;
    const peaks = audioEngine.getPeaks(id, WAVE_BARS, start, end);
    if (!peaks) return undefined;
    const amps: number[] = [];
    let max = 0;
    for (let i = 0; i < WAVE_BARS; i++) {
      const a = Math.max(Math.abs(peaks[i * 2]), Math.abs(peaks[i * 2 + 1]));
      amps.push(a);
      if (a > max) max = a;
    }
    return amps.map((a) => Math.max(0.06, max > 0 ? a / max : 0));
  }, [id, loaded, start, end]);
}

interface PadProps {
  cue: Cue;
  sound: Cue;
  number: number;
  keyLabel?: string;
  state: PadState;
  progress: CueProgressState | undefined;
  pressed: boolean;
  onPointerDown: (e: React.PointerEvent<HTMLButtonElement>) => void;
  onPointerMove: (e: React.PointerEvent<HTMLButtonElement>) => void;
  onPointerUp: (e: React.PointerEvent<HTMLButtonElement>) => void;
  onPointerLeave: (e: React.PointerEvent<HTMLButtonElement>) => void;
  onPointerCancel: (e: React.PointerEvent<HTMLButtonElement>) => void;
}

function Pad({
  cue,
  sound,
  number,
  keyLabel,
  state,
  progress,
  pressed,
  onPointerDown,
  onPointerMove,
  onPointerUp,
  onPointerLeave,
  onPointerCancel,
}: PadProps) {
  const iconRef = useRef<HTMLSpanElement>(null);
  const prevState = useRef(state);
  const wave = useWave(sound, state !== 1 && state !== 2);

  // A state change gives the symbol one small bounce, so the eye catches it.
  useEffect(() => {
    if (prevState.current === state) return;
    prevState.current = state;
    iconRef.current?.animate(
      [{ transform: "scale(1)" }, { transform: "scale(1.4)", offset: 0.3 }, { transform: "scale(1)" }],
      { duration: 420, easing: "cubic-bezier(.3,1.4,.55,1)" },
    );
  }, [state]);

  const [start, end] = playRange(sound);
  const length = end - start;
  const pos = progress ? Math.min(end, Math.max(start, progress.positionSec)) : start;
  const ratio = length > 0 ? (pos - start) / length : 0;
  const moving = state >= 5;

  let time = "";
  if (state === 3) time = formatClock(length);
  else if (state === 9) time = formatClock(pos - start);
  else if (moving) time = `-${formatClock(end - pos)}`;

  const name = cue.title || sound.title || sound.fileName;

  return (
    <button
      type="button"
      className={`show-pad s${state}${pressed ? " pressed" : ""}`}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerLeave={onPointerLeave}
      onPointerCancel={onPointerCancel}
    >
      <span className="hd">
        {keyLabel !== undefined && <span className="kc num">{keyLabel}</span>}
        <span className="no num">{number}</span>
        <span className="nm">{name}</span>
      </span>
      <span className="wv" style={{ "--pos": ratio.toFixed(4) } as React.CSSProperties}>
        {wave && (
          <>
            <span className="bg">
              <WaveBars amps={wave} />
            </span>
            <span className="fg" style={{ clipPath: `inset(0 ${((1 - (moving ? ratio : 0)) * 100).toFixed(2)}% 0 0)` }}>
              <WaveBars amps={wave} />
            </span>
          </>
        )}
      </span>
      <span className="st">
        <span className="w" ref={iconRef}>
          <StateIcon state={state} />
        </span>
        <span className="t num">{time}</span>
      </span>
    </button>
  );
}

/** Right-edge vertical Master volume slider + white 下げる toggle (A09). */
function ShowMasterColumn() {
  const masterVolumeDb = useAppStore((s) => s.masterVolumeDb);
  const setMasterVolumeDb = useAppStore((s) => s.setMasterVolumeDb);
  const lowered = useAppStore((s) => s.lowered);
  const setLowered = useAppStore((s) => s.setLowered);

  const [gliding, setGliding] = useState(false);
  const [glideSec, setGlideSec] = useState("0.7s");

  const shownDb = lowered ? Math.max(-60, masterVolumeDb - 12) : masterVolumeDb;
  const fillPos = masterDbToPos(shownDb);

  function onTrackPointerDown(e: React.PointerEvent<HTMLDivElement>) {
    if (e.button !== 0 || !e.isPrimary) return;
    e.preventDefault();
    if (useAppStore.getState().lowered) return;
    const track = e.currentTarget;
    setGliding(false);
    track.setPointerCapture(e.pointerId);

    const startY = e.clientY;
    const startPos = masterDbToPos(useAppStore.getState().masterVolumeDb);
    const travel = Math.max(1, track.clientHeight);

    function onMove(ev: PointerEvent) {
      const nextPos = startPos + (startY - ev.clientY) / travel;
      setMasterVolumeDb(posToMasterDb(nextPos));
    }
    function onRelease() {
      track.removeEventListener("pointermove", onMove);
      track.removeEventListener("lostpointercapture", onRelease);
    }
    track.addEventListener("pointermove", onMove);
    track.addEventListener("lostpointercapture", onRelease);
  }

  function onToggleLowered() {
    const next = !lowered;
    setGlideSec(next ? "0.7s" : "0.5s");
    setGliding(true);
    setLowered(next);
  }

  return (
    <div
      className={`show-vol${lowered ? " low" : ""}${gliding ? " glide" : ""}`}
      style={{ "--t": glideSec } as React.CSSProperties}
    >
      <div className="val num">
        <span>{formatShowDb(shownDb)}</span>
        <small>dB</small>
      </div>

      <div
        className="trk"
        role="slider"
        aria-label="全体の音量"
        aria-orientation="vertical"
        aria-valuemin={-60}
        aria-valuemax={12}
        aria-valuenow={shownDb}
        aria-disabled={lowered}
        title={lowered ? "下げ中はつまみを動かせません" : "全体の音量（上下にドラッグ）"}
        style={{ "--f": fillPos.toFixed(4) } as React.CSSProperties}
        onPointerDown={onTrackPointerDown}
      >
        <i className="above-zero" />
        <i className="fill" />
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M3 9.5h3.5L11 5.5v13l-4.5-4H3z" />
          <path d="M14.5 9.5a3.8 3.8 0 0 1 0 5M17.5 7a7.5 7.5 0 0 1 0 10" />
        </svg>
      </div>

      <button
        type="button"
        tabIndex={-1}
        className="duck"
        aria-pressed={lowered}
        aria-label={lowered ? "下げ中（押すと戻す）" : "全体の音量を下げる"}
        title={lowered ? "下げ中（押すと戻す）" : "全体の音量を下げる"}
        onPointerDown={(e) => e.preventDefault()}
        onClick={onToggleLowered}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M2.5 9.5H6L10.5 5.5v13L6 14.5H2.5zM18 6v11M14.5 13.5 18 17l3.5-3.5" />
        </svg>
      </button>
    </div>
  );
}

/** Bottom recent-3 cues volume strip (A09). Pressing never fires playback. */
function ShowRecentStrip({
  cues,
  byCueId,
  states,
}: {
  cues: Cue[];
  byCueId: Map<string, { number: number }>;
  states: Map<string, PadState>;
}) {
  const recentCueIds = useAppStore((s) => s.recentCueIds);
  const nudgeCueVolume = useAppStore((s) => s.nudgeCueVolume);
  const repeatRef = useRef<{ timer: number | undefined; count: number; el: HTMLButtonElement | null }>({
    timer: undefined,
    count: 0,
    el: null,
  });

  function stopRepeat() {
    window.clearTimeout(repeatRef.current.timer);
    repeatRef.current.timer = undefined;
    repeatRef.current.el?.classList.remove("hold");
    repeatRef.current.el = null;
  }

  useEffect(() => {
    const stop = () => stopRepeat();
    window.addEventListener("pointerup", stop);
    window.addEventListener("pointercancel", stop);
    return () => {
      stopRepeat();
      window.removeEventListener("pointerup", stop);
      window.removeEventListener("pointercancel", stop);
    };
  }, []);

  function onNudgePointerDown(e: React.PointerEvent<HTMLButtonElement>, cueId: string, delta: -1 | 1) {
    if (e.button !== 0 || !e.isPrimary) return;
    e.preventDefault();
    nudgeCueVolume(cueId, delta);
    stopRepeat();
    const btn = e.currentTarget;
    btn.classList.add("hold");
    repeatRef.current = { timer: undefined, count: 0, el: btn };
    const loop = () => {
      useAppStore.getState().nudgeCueVolume(cueId, delta);
      repeatRef.current.count++;
      const nextDelay = Math.max(60, 180 - repeatRef.current.count * 15);
      repeatRef.current.timer = window.setTimeout(loop, nextDelay);
    };
    repeatRef.current.timer = window.setTimeout(loop, 400);
  }

  const recentCues = recentCueIds
    .slice(0, 3)
    .map((id) => cues.find((c) => c.id === id))
    .filter((c): c is Cue => c !== undefined);

  return (
    <div className="show-mix" aria-label="最近鳴らした音の音量">
      <div className="show-rows">
        {recentCues.map((cue) => {
          const padNo = byCueId.get(cue.id)?.number ?? cue.no;
          const st = states.get(cue.id) ?? 3;
          const done = st === 3 || st === 1 || st === 2;
          const name = cue.title || cue.fileName;
          const changed = Math.abs(cue.volumeDb) >= 0.05;

          return (
            <div key={cue.id} className={`show-row s${st}${done ? " done" : ""}`}>
              <span className="num pos">{padNo}</span>
              <span className="nm">{name}</span>
              <span className="bar" aria-hidden="true">
                <b>
                  <i style={{ width: `${rowBarPct(cue.volumeDb)}%` }} />
                </b>
              </span>
              <span className={`num db${changed ? " ch" : ""}`}>
                {formatShowDb(cue.volumeDb)}
              </span>
              <div className="vl">
                <button
                  type="button"
                  tabIndex={-1}
                  data-d="-1"
                  aria-label={`${name}の音量を 1 dB 下げる`}
                  title="音量を下げる（1 dB）"
                  onPointerDown={(e) => onNudgePointerDown(e, cue.id, -1)}
                >
                  <svg viewBox="0 0 22 18" aria-hidden="true">
                    <path d="M2 6h4l5-4v14l-5-4H2z" fill="currentColor" />
                    <path d="M14 6.5q2 2.5 0 5" stroke="currentColor" strokeWidth="1.6" fill="none" />
                  </svg>
                </button>
                <button
                  type="button"
                  tabIndex={-1}
                  data-d="1"
                  aria-label={`${name}の音量を 1 dB 上げる`}
                  title="音量を上げる（1 dB）"
                  onPointerDown={(e) => onNudgePointerDown(e, cue.id, 1)}
                >
                  <svg viewBox="0 0 22 18" aria-hidden="true">
                    <path d="M2 6h4l5-4v14l-5-4H2z" fill="currentColor" />
                    <path d="M14 6.5q2 2.5 0 5M16.5 4q4 5 0 10" stroke="currentColor" strokeWidth="1.6" fill="none" />
                  </svg>
                </button>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function pressMessage(result: PressResult | undefined, soundId: string): string | undefined {
  if (result === "loading") return "まだ読み込み中です（あとから鳴りません）";
  if (result === "suspended") return "音を出せません（PC の音の出力が止まっています）";
  if (result !== "failed") return undefined;
  const { cueLoadErrors } = useAppStore.getState();
  return cueLoadErrors[soundId] === "unreadable"
    ? "読めません（読めない形式か、ファイルが壊れている）"
    : "読めません（ファイルが見つからない）";
}

interface ShowStageProps {
  /** Keyboard mode: key caps on the pads and the keys fire them. */
  keyboard?: boolean;
  /** Prep-mode preview only: closes the overlay instead of the long-press exit. */
  onClose: () => void;
  /** Extra prep-only controls next to the close button. */
  previewControls?: ReactNode;
}

export function ShowStage({ keyboard = false, onClose, previewControls }: ShowStageProps) {
  const cues = useAppStore((s) => s.cues);
  const padPage = useAppStore((s) => s.padPage);
  const setPadPage = useAppStore((s) => s.setPadPage);
  const mode = useAppStore((s) => s.mode);
  const setMode = useAppStore((s) => s.setMode);
  const missingCueIds = useAppStore((s) => s.missingCueIds);
  const cueLoadErrors = useAppStore((s) => s.cueLoadErrors);
  const script = useAppStore((s) => s.script);
  const scriptStatus = useAppStore((s) => s.scriptStatus);
  const scriptBytes = useAppStore((s) => s.scriptBytes);
  const progress = useAllCueProgress();
  const live = mode === "show";

  const hasScript = Boolean(script && scriptStatus === "ready" && scriptBytes);

  const stageRef = useRef<HTMLDivElement>(null);
  const [showSplit, setShowSplit] = useState<string | null>(loadShowSplit);
  const [dividerDragging, setDividerDragging] = useState(false);

  const { pages, byCueId } = useMemo(() => getPadPages(cues), [cues]);
  const page = Math.max(0, Math.min(padPage, pages.length - 1));
  // Every page gets the rows of the fullest one, so pads keep their size and
  // place when the page changes.
  const rows = pages.reduce((max, p) => Math.max(max, Math.ceil(p.pads.length / PAD_COLUMNS)), 1);

  // `tick` re-runs the states while something is still loading (hasBuffer is not reactive).
  const tick = useLoadingTick(pages, cues, missingCueIds, cueLoadErrors);

  // State of every pad on every page — the page board and recent strip need them too.
  const states = useMemo(() => {
    const map = new Map<string, PadState>();
    for (const p of pages) {
      for (const { cue } of p.pads) {
        const sound = resolveCue(cues, cue);
        map.set(cue.id, padState(sound, progress[sound.id], missingCueIds, cueLoadErrors));
      }
    }
    return map;
  }, [pages, cues, progress, missingCueIds, cueLoadErrors, tick]);

  // ---- press feedback and the one-line message
  // Pointer press fires on release inside the pad (dragging out cancels).
  // Keyboard-mode direct keys fire immediately on keydown.
  const [pressedId, setPressedId] = useState<string | null>(null);
  const pointerPressRef = useRef<{ cueId: string; pointerId: number; inside: boolean } | null>(null);
  const keyPressedRef = useRef<string | null>(null);
  const pressStarted = useRef(0);
  const releaseTimer = useRef<number | undefined>(undefined);
  const [toast, setToast] = useState({ text: "", on: false });
  const toastTimer = useRef<number | undefined>(undefined);

  function showToast(text: string) {
    window.clearTimeout(toastTimer.current);
    setToast({ text, on: true });
    toastTimer.current = window.setTimeout(() => setToast((t) => ({ ...t, on: false })), TOAST_MS);
  }

  function firePad(cue: Cue, number: number) {
    const allCues = useAppStore.getState().cues;
    const sound = resolveCue(allCues, cue);
    const name = cue.title || sound.title || sound.fileName;
    fireTrigger(cue.id).then((result) => {
      const message = pressMessage(result, sound.id);
      if (message) showToast(`${number} ${name}：${message}`);
    });
  }

  function releaseVisual() {
    const wait = Math.max(0, MIN_PRESS_MS - (performance.now() - pressStarted.current));
    window.clearTimeout(releaseTimer.current);
    releaseTimer.current = window.setTimeout(() => {
      if (!pointerPressRef.current && !keyPressedRef.current) setPressedId(null);
    }, wait);
  }

  function isInsidePad(el: HTMLElement, x: number, y: number): boolean {
    const r = el.getBoundingClientRect();
    return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
  }

  function onPadPointerDown(e: React.PointerEvent<HTMLButtonElement>, cue: Cue) {
    if (e.button !== 0 || !e.isPrimary) return;
    window.clearTimeout(releaseTimer.current);
    pressStarted.current = performance.now();
    pointerPressRef.current = { cueId: cue.id, pointerId: e.pointerId, inside: true };
    setPressedId(cue.id);
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Synthetic pointer events may not be capturable; pointerleave / window pointerup handle fallback.
    }
  }

  function onPadPointerMove(e: React.PointerEvent<HTMLButtonElement>, cue: Cue) {
    const active = pointerPressRef.current;
    if (!active || active.pointerId !== e.pointerId || active.cueId !== cue.id) return;
    const inside = isInsidePad(e.currentTarget, e.clientX, e.clientY);
    if (inside !== active.inside) {
      active.inside = inside;
      setPressedId(inside ? cue.id : null);
    }
  }

  function onPadPointerLeave(e: React.PointerEvent<HTMLButtonElement>, cue: Cue) {
    const active = pointerPressRef.current;
    if (!active || active.pointerId !== e.pointerId || active.cueId !== cue.id) return;
    if (typeof e.currentTarget.hasPointerCapture === "function" && e.currentTarget.hasPointerCapture(e.pointerId)) {
      return;
    }
    active.inside = false;
    setPressedId(null);
  }

  function onPadPointerCancel(e: React.PointerEvent<HTMLButtonElement>, cue: Cue) {
    const active = pointerPressRef.current;
    if (!active || active.pointerId !== e.pointerId || active.cueId !== cue.id) return;
    pointerPressRef.current = null;
    setPressedId(null);
  }

  function onPadPointerUp(e: React.PointerEvent<HTMLButtonElement>, cue: Cue, number: number) {
    const active = pointerPressRef.current;
    if (!active || active.pointerId !== e.pointerId || active.cueId !== cue.id) return;
    const inside = active.inside && isInsidePad(e.currentTarget, e.clientX, e.clientY);
    pointerPressRef.current = null;
    if (inside) {
      firePad(cue, number);
      releaseVisual();
    } else {
      setPressedId(null);
    }
  }

  function pressKeyPad(cue: Cue, number: number) {
    window.clearTimeout(releaseTimer.current);
    pressStarted.current = performance.now();
    keyPressedRef.current = cue.id;
    setPressedId(cue.id);
    firePad(cue, number);
  }

  function releaseKeyPad() {
    if (keyPressedRef.current === null) return;
    keyPressedRef.current = null;
    releaseVisual();
  }

  useEffect(() => {
    function clearPointerPress(e: PointerEvent) {
      if (pointerPressRef.current && pointerPressRef.current.pointerId === e.pointerId) {
        pointerPressRef.current = null;
        setPressedId(null);
      }
    }
    function clearAllOnBlur() {
      pointerPressRef.current = null;
      keyPressedRef.current = null;
      setPressedId(null);
    }
    window.addEventListener("pointerup", clearPointerPress);
    window.addEventListener("pointercancel", clearPointerPress);
    window.addEventListener("blur", clearAllOnBlur);
    return () => {
      window.removeEventListener("pointerup", clearPointerPress);
      window.removeEventListener("pointercancel", clearPointerPress);
      window.removeEventListener("blur", clearAllOnBlur);
      window.clearTimeout(releaseTimer.current);
      window.clearTimeout(toastTimer.current);
    };
  }, []);

  // ---- keyboard mode: a key fires the pad in its slot on the current page immediately on keydown.
  const pressKeyRef = useRef(pressKeyPad);
  pressKeyRef.current = pressKeyPad;
  const releaseKeyRef = useRef(releaseKeyPad);
  releaseKeyRef.current = releaseKeyPad;
  useEffect(() => {
    if (!keyboard) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
      const slot = padSlotForKeyCode(e.code);
      if (slot === undefined) return;
      const { cues: all, padPage: current } = useAppStore.getState();
      const { pages: ps } = getPadPages(all);
      const pad = ps[Math.max(0, Math.min(current, ps.length - 1))]?.pads[slot];
      if (!pad) return;
      e.preventDefault();
      pressKeyRef.current(pad.cue, pad.number);
    }
    function onKeyUp(e: KeyboardEvent) {
      if (padSlotForKeyCode(e.code) !== undefined) releaseKeyRef.current();
    }
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
    };
  }, [keyboard]);

  // ---- ← / → flip the pad page (both pad and keyboard mode). Sound keeps playing.
  const gridWrapRef = useRef<HTMLDivElement>(null);
  const gridRef = useRef<HTMLDivElement>(null);
  const prevPageRef = useRef(page);
  const [keyHit, setKeyHit] = useState<"prev" | "next" | null>(null);
  const keyHitTimer = useRef<number | undefined>(undefined);

  function lightKey(side: "prev" | "next") {
    setKeyHit(side);
    window.clearTimeout(keyHitTimer.current);
    keyHitTimer.current = window.setTimeout(() => setKeyHit(null), 160);
  }

  function bump(dir: -1 | 1) {
    if (reducedMotion()) return;
    gridRef.current?.animate(
      [{ transform: "none" }, { transform: `translateX(${dir * 7}px)` }, { transform: "none" }],
      { duration: 220, easing: "cubic-bezier(.3, 0, .3, 1)" },
    );
  }

  function flipBy(dir: -1 | 1) {
    const { cues: all, padPage: currentPage } = useAppStore.getState();
    const count = getPadPages(all).pages.length;
    const from = Math.max(0, Math.min(currentPage, count - 1));
    const to = from + dir;
    lightKey(dir < 0 ? "prev" : "next");
    if (to < 0 || to >= count) return bump(dir);
    setPadPage(to);
  }

  const flipRef = useRef(flipBy);
  flipRef.current = flipBy;
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.code !== "ArrowLeft" && e.code !== "ArrowRight") return;
      if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
      e.preventDefault();
      if (e.repeat) return;
      flipRef.current(e.code === "ArrowLeft" ? -1 : 1);
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  // Any page change (keys, edges, board) slides the pads in from its side. (The big
  // "1 / 4" that used to flash over the pads was removed: 本人 2026-12-03.)
  useLayoutEffect(() => {
    const from = prevPageRef.current;
    prevPageRef.current = page;
    if (from === page) return;
    if (reducedMotion()) return;
    const dir = page > from ? 1 : -1;
    gridRef.current?.animate(
      [
        { transform: `translateX(${dir * 26}px)`, opacity: 0.35 },
        { transform: "none", opacity: 1 },
      ],
      { duration: 200, easing: "cubic-bezier(.2, .8, .2, 1)" },
    );
  }, [page]);

  useEffect(
    () => () => {
      window.clearTimeout(keyHitTimer.current);
    },
    [],
  );

  // ---- hold to leave show mode; a short press only explains how.
  const [holding, setHolding] = useState(false);
  const [tip, setTip] = useState(false);
  const holdTimer = useRef<number | undefined>(undefined);
  const tipTimer = useRef<number | undefined>(undefined);

  function startHold(e: React.PointerEvent) {
    if (e.button !== 0 || !e.isPrimary) return;
    e.preventDefault();
    window.clearTimeout(holdTimer.current);
    setHolding(true);
    holdTimer.current = window.setTimeout(() => {
      setHolding(false);
      setMode("edit");
    }, EXIT_HOLD_MS);
  }

  function endHold(showTip: boolean) {
    if (!holding) return;
    window.clearTimeout(holdTimer.current);
    setHolding(false);
    if (showTip) {
      setTip(true);
      window.clearTimeout(tipTimer.current);
      tipTimer.current = window.setTimeout(() => setTip(false), TIP_MS);
    }
  }

  useEffect(
    () => () => {
      window.clearTimeout(holdTimer.current);
      window.clearTimeout(tipTimer.current);
    },
    [],
  );

  // ---- divider between script and pads
  function onDividerPointerDown(e: React.PointerEvent<HTMLDivElement>) {
    if (e.button !== 0 || !e.isPrimary) return;
    e.preventDefault();
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    setDividerDragging(true);
    let latest = showSplit;

    function onMove(ev: PointerEvent) {
      const stage = stageRef.current;
      if (!stage) return;
      const r = stage.getBoundingClientRect();
      const pad = parseFloat(getComputedStyle(stage).paddingLeft) || 0;
      const pct = ((ev.clientX - r.left - pad * 1.5) / Math.max(1, r.width - pad * 2)) * 100;
      latest = `${Math.max(35, Math.min(72, pct)).toFixed(1)}%`;
      setShowSplit(latest);
    }
    function onRelease() {
      setDividerDragging(false);
      el.removeEventListener("pointermove", onMove);
      el.removeEventListener("lostpointercapture", onRelease);
      if (latest) {
        try {
          localStorage.setItem(SHOW_SPLIT_KEY, latest);
        } catch {
          // ignore storage errors
        }
      }
    }
    el.addEventListener("pointermove", onMove);
    el.addEventListener("lostpointercapture", onRelease);
  }

  // ---- page board
  const pageRows = Math.ceil(pages.length / 10);
  const pageCols = Math.ceil(pages.length / Math.max(1, pageRows));
  const boardRef = useRef<HTMLDivElement>(null);
  const [thumb, setThumb] = useState<{ x: number; y: number; w: number; h: number } | null>(null);

  useLayoutEffect(() => {
    const board = boardRef.current;
    if (!board) return;
    function measure() {
      const on = board?.querySelector<HTMLElement>(".pg.on");
      if (!on) return setThumb(null);
      setThumb({ x: on.offsetLeft, y: on.offsetTop, w: on.offsetWidth, h: on.offsetHeight });
    }
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(board);
    return () => observer.disconnect();
  }, [page, pages.length, hasScript]);

  const pageMarks = pages.map((p) => {
    let isLive = false;
    let bad = false;
    for (const { cue } of p.pads) {
      const s = states.get(cue.id);
      if (s === 2) bad = true;
      if (s !== undefined && s >= 5 && s <= 8) isLive = true;
    }
    return { live: isLive, bad };
  });

  const exitControl = live ? (
    <span
      className="show-exit-hit"
      onPointerDown={startHold}
      onPointerUp={() => endHold(true)}
      onPointerLeave={() => endHold(false)}
      onPointerCancel={() => endHold(false)}
      title="押し続けると本番モードを終了します（音はすべて止まります）"
    >
      <span className={`show-exit${holding ? " holding" : ""}`}>
        <i />
        <svg className="ico" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M8 3H4.5A1.5 1.5 0 0 0 3 4.5v11A1.5 1.5 0 0 0 4.5 17H8" />
          <path d="M13 6l4 4-4 4M17 10H7.5" />
        </svg>
        <em>終了</em>
      </span>
      <span className={`show-tip${tip ? " on" : ""}`}>押し続けると抜ける</span>
    </span>
  ) : (
    <span className="show-preview">
      {previewControls}
      <button type="button" tabIndex={-1} className="show-close" onPointerDown={(e) => e.preventDefault()} onClick={onClose}>
        閉じる
      </button>
    </span>
  );

  const current = pages[page];
  const padLabel = (cue: Cue) => {
    const sound = resolveCue(cues, cue);
    return cue.title || sound.title || sound.fileName;
  };
  const hideSideTop = hasScript && pages.length < 2;

  return (
    <div
      ref={stageRef}
      className={`show-stage${keyboard ? " kb" : ""}${hasScript ? " has-script" : ""}`}
      style={showSplit ? ({ "--show-split": showSplit } as React.CSSProperties) : undefined}
    >
      {hasScript && (
        <>
          <ShowScriptPane exitControl={exitControl} />
          <div
            className={`show-divider${dividerDragging ? " drag" : ""}`}
            title="ドラッグで幅を変える"
            onPointerDown={onDividerPointerDown}
          />
        </>
      )}

      <div className="show-side">
        {!hideSideTop && (
          <div className="show-top">
            {!hasScript && exitControl}

            {pages.length >= 2 ? (
              <div
                className="show-pages"
                ref={boardRef}
                data-rows={pageRows}
                style={{ "--pn": pageCols } as React.CSSProperties}
              >
                {thumb && (
                  <span
                    className="thumb"
                    style={{ transform: `translate(${thumb.x}px, ${thumb.y}px)`, width: thumb.w, height: thumb.h }}
                  />
                )}
                {pages.map((_, i) => (
                  <button
                    type="button"
                    tabIndex={-1}
                    key={i}
                    className={`pg${i === page ? " on" : ""}${pageMarks[i].live ? " live" : ""}${pageMarks[i].bad ? " bad" : ""}`}
                    onPointerDown={(e) => e.preventDefault()}
                    onClick={() => setPadPage(i)}
                  >
                    <span className="num">{i + 1}</span>
                  </button>
                ))}
              </div>
            ) : (
              <span className="show-pages-none" />
            )}
          </div>
        )}

        <div className={`show-gridwrap${pages.length >= 2 ? " edged" : ""}`} ref={gridWrapRef}>
        {pages.length >= 2 && (
          <PageEdge side="prev" target={page - 1} pages={pages} label={padLabel} lit={keyHit === "prev"} onFlip={() => flipBy(-1)} />
        )}
        <div
          className="show-grid"
          ref={gridRef}
          style={{
            gridTemplateColumns: `repeat(${PAD_COLUMNS}, minmax(0, 1fr))`,
            gridTemplateRows: `repeat(${rows}, minmax(0, 1fr))`,
          }}
        >
          {Array.from({ length: rows * PAD_COLUMNS }, (_, slot) => {
            const pad = current?.pads[slot];
            if (!pad) return <span key={`empty-${slot}`} className="show-pad empty" />;
            const sound = resolveCue(cues, pad.cue);
            return (
              <Pad
                key={pad.cue.id}
                cue={pad.cue}
                sound={sound}
                number={pad.number}
                keyLabel={keyboard ? (KEYS[slot]?.label ?? "") : undefined}
                state={states.get(pad.cue.id) ?? 3}
                progress={progress[sound.id]}
                pressed={pressedId === pad.cue.id}
                onPointerDown={(e) => onPadPointerDown(e, pad.cue)}
                onPointerMove={(e) => onPadPointerMove(e, pad.cue)}
                onPointerUp={(e) => onPadPointerUp(e, pad.cue, pad.number)}
                onPointerLeave={(e) => onPadPointerLeave(e, pad.cue)}
                onPointerCancel={(e) => onPadPointerCancel(e, pad.cue)}
              />
            );
          })}
        </div>
        {pages.length >= 2 && (
          <PageEdge side="next" target={page + 1} pages={pages} label={padLabel} lit={keyHit === "next"} onFlip={() => flipBy(1)} />
        )}
        </div>

        <ShowRecentStrip cues={cues} byCueId={byCueId} states={states} />
        <ShowMasterColumn />
      </div>

      <div className={`show-toast${toast.on ? " on" : ""}`} role="status">
        {toast.text}
      </div>
    </div>
  );
}

function reducedMotion(): boolean {
  return window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
}

/**
 * Left / right strip beside the pads: the neighbouring page's number and its
 * first sound, with the ← / → key that goes there. Clicking it flips too.
 * At either end the strip stays (so the pads keep their width) but is empty.
 */
function PageEdge({
  side,
  target,
  pages,
  label,
  lit,
  onFlip,
}: {
  side: "prev" | "next";
  target: number;
  pages: { pads: { cue: Cue }[] }[];
  label: (cue: Cue) => string;
  lit: boolean;
  onFlip: () => void;
}) {
  const p = pages[target];
  return (
    <button
      type="button"
      tabIndex={-1}
      className={`show-edge ${side}${p ? "" : " off"}${lit ? " lit" : ""}`}
      aria-label={p ? `${target + 1} ページへ` : undefined}
      disabled={!p}
      onPointerDown={(e) => e.preventDefault()}
      onClick={onFlip}
    >
      <span className="kc" aria-hidden="true">{side === "prev" ? "←" : "→"}</span>
      {p && (
        <span className="en">
          <b className="num">{target + 1}</b>
          {p.pads[0] && <span className="nm">{label(p.pads[0].cue)}</span>}
        </span>
      )}
    </button>
  );
}

/**
 * `audioEngine.hasBuffer` does not notify, so while any cue is still loading
 * (not failed, no audio yet) bump a counter a few times a second.
 */
function useLoadingTick(
  pages: { pads: { cue: Cue }[] }[],
  cues: Cue[],
  missingCueIds: string[],
  cueLoadErrors: Record<string, string>,
): number {
  const [tick, setTick] = useState(0);
  const loading = pages.some((p) =>
    p.pads.some(({ cue }) => {
      const sound = resolveCue(cues, cue);
      return !missingCueIds.includes(sound.id) && !(sound.id in cueLoadErrors) && !audioEngine.hasBuffer(sound.id);
    }),
  );
  useEffect(() => {
    if (!loading) return;
    const id = window.setInterval(() => setTick((t) => t + 1), 250);
    return () => window.clearInterval(id);
  }, [loading]);
  return tick;
}
