import { useEffect, useRef, useState } from "react";
import { useAppStore } from "../store";
import { useAllCueProgress } from "../hooks/useCueProgress";
import { fireTrigger } from "../hooks/fireTrigger";
import { onFileDrop } from "../platform";
import { formatClock, formatDb } from "../format";
import { actionLabel } from "../padLayouts";
import { tagColorHex } from "../tagColors";
import { padIndexOf, resolveCue, type Cue } from "../types";

const AUDIO_EXT = new Set(["mp3", "wav", "ogg", "m4a", "flac", "aac"]);

function fadeOf(cue: Cue): string {
  if (!cue.fadeInMs && !cue.fadeOutMs) return "";
  const fmt = (ms: number) => (ms ? (ms / 1000).toFixed(1) : "–");
  return `${fmt(cue.fadeInMs)} / ${fmt(cue.fadeOutMs)}`;
}

export function CueGrid() {
  const cues = useAppStore((s) => s.cues);
  const selectedCueId = useAppStore((s) => s.selectedCueId);
  const selectedCueIds = useAppStore((s) => s.selectedCueIds);
  const playheadIndex = useAppStore((s) => s.playheadIndex);
  const selectCue = useAppStore((s) => s.selectCue);
  const setPlayhead = useAppStore((s) => s.setPlayhead);
  const addCuesFromPaths = useAppStore((s) => s.addCuesFromPaths);
  const moveCueToIndex = useAppStore((s) => s.moveCueToIndex);
  const missingCueIds = useAppStore((s) => s.missingCueIds);
  const cueLoadErrors = useAppStore((s) => s.cueLoadErrors);
  const locked = useAppStore((s) => s.mode === "show");
  const progress = useAllCueProgress();
  const [dragOver, setDragOver] = useState(false);

  const bodyRef = useRef<HTMLDivElement>(null);
  const [dragId, setDragId] = useState<string | null>(null);
  const [dropIndex, setDropIndex] = useState<number | null>(null);
  // Kept in refs so the window listeners never read a stale render.
  const pressRef = useRef<{ id: string; y: number; started: boolean } | null>(null);
  const dropRef = useRef<number | null>(null);

  useEffect(() => {
    function rowRects() {
      const rows = bodyRef.current?.querySelectorAll<HTMLElement>(".grid-row");
      return rows ? [...rows].map((el) => el.getBoundingClientRect()) : [];
    }

    function onMove(e: PointerEvent) {
      const press = pressRef.current;
      if (!press) return;
      if (!press.started) {
        if (Math.abs(e.clientY - press.y) < 4) return;
        press.started = true;
        setDragId(press.id);
        document.body.style.cursor = "grabbing";
      }

      const rects = rowRects();
      let index = rects.length;
      for (let i = 0; i < rects.length; i++) {
        if (e.clientY < rects[i].top + rects[i].height / 2) {
          index = i;
          break;
        }
      }
      dropRef.current = index;
      setDropIndex(index);
    }

    function onUp() {
      const press = pressRef.current;
      pressRef.current = null;
      document.body.style.cursor = "";
      if (press?.started && dropRef.current !== null) {
        moveCueToIndex(press.id, dropRef.current);
      }
      dropRef.current = null;
      setDragId(null);
      setDropIndex(null);
    }

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
  }, [moveCueToIndex]);

  function onRowPointerDown(e: React.PointerEvent, cueId: string) {
    // No reordering during a show — this list sits behind the pad panel.
    if (locked) return;
    if ((e.target as HTMLElement).closest("button")) return;
    pressRef.current = { id: cueId, y: e.clientY, started: false };
  }

  useEffect(() => {
    let dispose: (() => void) | undefined;
    onFileDrop((paths) => {
      const audio = paths.filter((p) => AUDIO_EXT.has(p.split(".").pop()?.toLowerCase() ?? ""));
      if (audio.length) addCuesFromPaths(audio);
    }, setDragOver).then((fn) => {
      dispose = fn;
    });
    return () => dispose?.();
  }, [addCuesFromPaths]);

  return (
    <div className={`grid-pane${dragOver ? " drag-over" : ""}`}>
      <div className="grid-header">
        <span className="col-play" />
        <span className="col-tag" />
        <span className="col-no">No.</span>
        <span className="col-title">タイトル</span>
        <span className="col-time">長さ</span>
        <span className="col-fade">フェード</span>
        <span className="col-loop">ループ</span>
        <span className="col-pad">パッド</span>
        <span className="col-action">動作</span>
        <span className="col-db">音量</span>
        <span />
      </div>

      <div className="grid-body" ref={bodyRef}>
        {cues.map((cue, i) => {
          // A shortcut row shows — and controls — the cue it points at.
          const sound = resolveCue(cues, cue);
          const state = progress[sound.id];
          const status = state?.status ?? "stopped";
          const endSec = sound.trimOutSec > 0 ? sound.trimOutSec : sound.duration;
          const span = Math.max(0.001, endSec - sound.trimInSec);
          const pct =
            status === "playing" ? Math.min(100, ((state!.positionSec - sound.trimInSec) / span) * 100) : 0;
          const missing = missingCueIds.includes(sound.id);

          return (
            <div
              key={cue.id}
              className={`grid-row${
                selectedCueIds.includes(cue.id) || cue.id === selectedCueId ? " selected" : ""
              }${
                i === playheadIndex ? " is-next" : ""
              }${status === "playing" ? " playing" : ""}${status === "paused" ? " paused" : ""}${
                missing ? " missing" : ""
              }${cue.id === dragId ? " dragging" : ""}${
                dropIndex === i ? " drop-before" : ""
              }${dropIndex === cues.length && i === cues.length - 1 ? " drop-after" : ""}`}
              onPointerDown={(e) => onRowPointerDown(e, cue.id)}
              onClick={(e) =>
                selectCue(cue.id, e.shiftKey ? "range" : e.ctrlKey || e.metaKey ? "toggle" : "replace")
              }
              onDoubleClick={() => setPlayhead(i)}
              title={
                locked
                  ? "本番モード中は編集できません"
                  : "ドラッグして並び替え / Ctrl+クリックで複数選択 / Shift+クリックで範囲選択"
              }
            >
              <div className="row-progress" style={{ width: `${pct}%` }} />

              <span className="col-play">
                <button
                  className="play-btn"
                  onClick={(e) => {
                    e.stopPropagation();
                    // Select it too: this button stops propagation, so the row's
                    // own click never runs, and the inspector (with its seek bar
                    // and transport) would otherwise stay on some other cue
                    // while this one is the thing actually sounding.
                    selectCue(cue.id, "replace");
                    fireTrigger(cue.id);
                  }}
                  title={status === "playing" ? "停止" : "再生"}
                >
                  {status === "playing" ? "■" : status === "paused" ? "❙❙" : "▶"}
                </button>
              </span>
              <span className="col-tag">
                {sound.tagColor && <span className="tag-dot" style={{ background: tagColorHex(sound.tagColor) }} />}
              </span>
              <span className="col-no">{cue.no}</span>
              <span
                className="col-title"
                title={
                  missing
                    ? cueLoadErrors[sound.id] === "unreadable"
                      ? `音源を読み込めません（ファイルはありますが、壊れているか対応していない形式です）: ${sound.filePath}`
                      : `音源が見つかりません（移動・削除・名前の変更をされた可能性があります）: ${sound.filePath}`
                    : sound.filePath
                }
              >
                {missing && <span className="missing-mark">!</span>}
                {cue.shortcutOf && (
                  <span className="shortcut-mark" title="ショートカット（同じ音源をもう一度出すためのボタン）">
                    ↩
                  </span>
                )}
                {sound.title || sound.fileName || "(音源未設定)"}
              </span>
              <span className="col-time">{formatClock(span)}</span>
              <span className="col-fade dim">{fadeOf(sound)}</span>
              <span className="col-loop">{sound.loop ? "✓" : ""}</span>
              <span className="col-pad">{padIndexOf(cues, cue.id) !== undefined ? padIndexOf(cues, cue.id)! + 1 : "–"}</span>
              <span className="col-action dim">
                {cue.padEnabled ? actionLabel(sound.startAction, sound.endAction) : ""}
              </span>
              <span className={sound.volumeDb !== 0 ? "col-db" : "col-db dim"}>{formatDb(sound.volumeDb)}</span>
              <span />
            </div>
          );
        })}

        {cues.length === 0 && (
          <div className="grid-empty">音源ファイルをドラッグ＆ドロップするか、ツールバーから追加します。</div>
        )}
      </div>
    </div>
  );
}
