import { useEffect } from "react";
import { useAppStore } from "../store";
import { formatClock } from "../format";
import { volumeOffsetDbAt, type VolumePoint } from "../types";

/**
 * The level ride for one cue, as a plain list of "by this time, be this much
 * quieter". Deliberately numbers only, like the loop-range picker: the times
 * come off the waveform editor, and typing them is quicker to get exact than
 * dragging. Points are kept in time order so the list always reads as the
 * running order of the cue.
 */
export function VolumePointsEditor({ cueId, onClose }: { cueId: string; onClose: () => void }) {
  const cue = useAppStore((s) => s.cues.find((c) => c.id === cueId));
  const updateCue = useAppStore((s) => s.updateCue);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  if (!cue) return null;

  const points = cue.volumePoints;
  const endSec = cue.trimOutSec > 0 ? cue.trimOutSec : cue.duration;

  function write(next: VolumePoint[]) {
    if (!cue) return;
    updateCue(cue.id, { volumePoints: [...next].sort((a, b) => a.atSec - b.atSec) });
  }

  function patch(index: number, change: Partial<VolumePoint>) {
    write(points.map((p, i) => (i === index ? { ...p, ...change } : p)));
  }

  function add() {
    // A new point starts where the last one left off, so adding a second row
    // and only changing its time gives a hold rather than a surprise jump.
    const last = points[points.length - 1];
    write([...points, { atSec: last ? Math.min(endSec, last.atSec + 5) : 0, db: last ? 0 : -4, rampMs: 1000 }]);
  }

  return (
    <div className="wave-overlay" onPointerDown={onClose}>
      <div className="settings-modal vol-modal" onPointerDown={(e) => e.stopPropagation()}>
        <div className="settings-head">
          <span className="settings-title">音量の変化 — {cue.title || cue.fileName || "キュー"}</span>
          <button className="btn btn-ghost" onClick={onClose}>
            閉じる
          </button>
        </div>

        <div className="settings-body">
          <p className="vol-note">
            キューの音量からの増減を指定します。0 が通常、−4 なら 4 dB 下げます。
            時刻は音源の先頭からの秒数で、「変化」の時間をかけて<strong>その時刻ちょうど</strong>に指定の音量になります。
            最初の行より前は通常音量です。
          </p>

          {points.length === 0 ? (
            <div className="vol-empty">変化なし（最初から最後まで同じ音量です）</div>
          ) : (
            <div className="vol-list">
              <div className="vol-row vol-row-head">
                <span>時刻</span>
                <span>音量</span>
                <span>変化</span>
                <span />
              </div>
              {points.map((point, i) => (
                <div className="vol-row" key={i}>
                  <span className="vol-field">
                    <input
                      className="settings-num"
                      type="number"
                      min={0}
                      max={Math.max(0, cue.duration)}
                      step={0.1}
                      value={point.atSec}
                      onChange={(e) => patch(i, { atSec: Math.max(0, Number(e.target.value) || 0) })}
                    />
                    <span className="prop-unit">秒</span>
                  </span>
                  <span className="vol-field">
                    <input
                      className="settings-num"
                      type="number"
                      min={-60}
                      max={24}
                      step={0.5}
                      value={point.db}
                      onChange={(e) => patch(i, { db: Math.max(-60, Math.min(24, Number(e.target.value) || 0)) })}
                    />
                    <span className="prop-unit">dB</span>
                  </span>
                  <span className="vol-field">
                    <input
                      className="settings-num"
                      type="number"
                      min={0}
                      max={60}
                      step={0.1}
                      value={point.rampMs / 1000}
                      onChange={(e) =>
                        patch(i, { rampMs: Math.max(0, Number(e.target.value) || 0) * 1000 })
                      }
                    />
                    <span className="prop-unit">秒</span>
                  </span>
                  <button
                    className="vol-remove"
                    title="この行を削除"
                    onClick={() => write(points.filter((_, j) => j !== i))}
                  >
                    ×
                  </button>
                </div>
              ))}
            </div>
          )}

          <div className="settings-row settings-row-end">
            <button className="btn btn-ghost" onClick={add}>
              変化を追加
            </button>
          </div>

          {points.length > 0 && (
            <div className="vol-preview">
              <span className="vol-preview-label">確認</span>
              <span className="vol-preview-body">
                再生開始（{formatClock(cue.trimInSec)}）で {fmtDb(volumeOffsetDbAt(points, cue.trimInSec))}、
                終了（{formatClock(endSec)}）で {fmtDb(volumeOffsetDbAt(points, endSec))}
              </span>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function fmtDb(db: number): string {
  if (Math.abs(db) < 0.05) return "通常音量";
  return `${db > 0 ? "+" : ""}${db.toFixed(1)} dB`;
}
