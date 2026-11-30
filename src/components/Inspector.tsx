import { useEffect, useRef, useState } from "react";
import { useAppStore } from "../store";
import { audioEngine } from "../audioEngine";
import { useCueProgress } from "../hooks/useCueProgress";
import { pickAudioFiles, isTauri } from "../platform";
import { dbToSliderPos, formatClock, formatClockPrecise, formatDb, sliderPosToDb } from "../format";
import { END_ACTIONS, START_ACTIONS } from "../padLayouts";
import { CUE_TAG_COLORS } from "../tagColors";
import { padIndexOf, type Cue, type EndAction, type StartAction } from "../types";

/**
 * Cue properties, laid out along the bottom of the window.
 *
 * The panel is wide and short here, so the groups run as columns rather than
 * one long scrolling list.
 */
export function Inspector() {
  const cues = useAppStore((s) => s.cues);
  const selectedCueId = useAppStore((s) => s.selectedCueId);
  const updateCue = useAppStore((s) => s.updateCue);
  const assignFileToCue = useAppStore((s) => s.assignFileToCue);
  const openWaveform = useAppStore((s) => s.openWaveform);
  const openLoopRangeEditor = useAppStore((s) => s.openLoopRangeEditor);
  const volumeEnvelopeEnabled = useAppStore((s) => s.volumeEnvelopeEnabled);
  const openVolumePoints = useAppStore((s) => s.openVolumePoints);
  const addShortcutCue = useAppStore((s) => s.addShortcutCue);

  const cue = cues.find((c) => c.id === selectedCueId);

  if (!cue) {
    return (
      <aside className="inspector">
        <div className="inspector-empty">キューが選択されていません</div>
      </aside>
    );
  }

  // A shortcut has no settings of its own — everything it plays belongs to the
  // cue it points at, so editing fields here would silently do nothing.
  if (cue.shortcutOf) return <ShortcutInspector shortcut={cue} />;

  const endSec = cue.trimOutSec > 0 ? cue.trimOutSec : cue.duration;
  const padIndex = padIndexOf(cues, cue.id);

  async function chooseFile() {
    if (!cue) return;
    const paths = await pickAudioFiles(false);
    if (paths[0]) await assignFileToCue(cue.id, paths[0]);
  }

  return (
    <aside className="inspector">
      <div className="inspector-head">
        <span className="inspector-no">キュー {cue.no}</span>
        <input
          className="inspector-title"
          type="text"
          value={cue.title}
          placeholder="キュー名"
          onChange={(e) => updateCue(cue.id, { title: e.target.value })}
        />
        <Transport cue={cue} />
        <SeekBar cueId={cue.id} startSec={cue.trimInSec} endSec={endSec} />
        <div className="tag-swatches" title="色タグ（幕や種類でキューをグループ分けする目印。再生状態とは無関係）">
          <button
            className={`tag-swatch tag-swatch-none${cue.tagColor === "" ? " active" : ""}`}
            onClick={() => updateCue(cue.id, { tagColor: "" })}
            title="タグなし"
          />
          {CUE_TAG_COLORS.map((t) => (
            <button
              key={t.value}
              className={`tag-swatch${cue.tagColor === t.value ? " active" : ""}`}
              style={{ background: t.hex }}
              onClick={() => updateCue(cue.id, { tagColor: t.value })}
              title={t.label}
            />
          ))}
        </div>
      </div>

      <div className="prop-cols">
        <section className="prop-col">
          <div className="prop-category">音源</div>
          <div className="prop-row">
            <span className="prop-label">ファイル</span>
            <div className="prop-value prop-file">
              <span className="prop-filename" title={cue.filePath}>
                {cue.fileName || "未設定"}
              </span>
              <button className="prop-browse" onClick={chooseFile} disabled={!isTauri} title="音源ファイルを選択">
                ...
              </button>
            </div>
          </div>
          <div className="prop-row">
            <span className="prop-label">長さ</span>
            <span className="prop-value prop-static">{formatClock(cue.duration)}</span>
          </div>
          <div className="prop-row">
            <span className="prop-label">実尺</span>
            <span className="prop-value prop-static">{formatClock(Math.max(0, endSec - cue.trimInSec))}</span>
          </div>
          <div className="prop-row prop-row-full">
            <button
              className="prop-wide"
              onClick={() => addShortcutCue(cue.id)}
              title="この音源をもう一度出すためのボタンを、すぐ下に追加します（ドラッグで好きな位置へ動かせます）"
            >
              ショートカットを追加
            </button>
          </div>
        </section>

        <section className="prop-col">
          <div className="prop-category">再生</div>
          <div className="prop-row">
            <span className="prop-label">音量</span>
            <div className="prop-value prop-slider">
              <input
                type="range"
                min={0}
                max={1}
                step={0.001}
                value={dbToSliderPos(cue.volumeDb)}
                onChange={(e) => updateCue(cue.id, { volumeDb: sliderPosToDb(Number(e.target.value)) })}
              />
              <span className="prop-num">{formatDb(cue.volumeDb)}</span>
            </div>
          </div>
          {volumeEnvelopeEnabled && (
            <div className="prop-row prop-row-full">
              <button
                className="prop-wide"
                onClick={() => openVolumePoints(cue.id)}
                title="曲の途中で音量を上げ下げする時点を指定します"
              >
                {cue.volumePoints.length > 0
                  ? `音量の変化 (${cue.volumePoints.length}点)`
                  : "音量の変化を指定..."}
              </button>
            </div>
          )}
          <div className="prop-row">
            <span className="prop-label">遅延</span>
            <div className="prop-value">
              <input
                type="number"
                min={0}
                step={100}
                value={cue.delayMs}
                onChange={(e) => updateCue(cue.id, { delayMs: Number(e.target.value) })}
                title="パッドを押してから鳴り始めるまでの待ち時間"
              />
              <span className="prop-unit">ms</span>
            </div>
          </div>
          <div className="prop-row">
            <span className="prop-label">ループ</span>
            <div className="prop-value">
              <input
                type="checkbox"
                checked={cue.loop}
                onChange={(e) => updateCue(cue.id, { loop: e.target.checked })}
              />
            </div>
          </div>
          {cue.loop && (
            <div className="prop-row">
              <span className="prop-label">合図まで繰り返す</span>
              <div className="prop-value">
                <input
                  type="checkbox"
                  checked={cue.loopUntilRelease}
                  onChange={(e) => updateCue(cue.id, { loopUntilRelease: e.target.checked })}
                  title="ループ範囲を繰り返したまま待ち、もう一度押すと、今鳴っている一周を鳴らしきってから先へ進みます"
                />
              </div>
            </div>
          )}
          {cue.loop && cue.loopUntilRelease && (
            <div className="prop-row">
              <span className="prop-label">自動で抜ける</span>
              <div className="prop-value">
                <input
                  type="number"
                  min={0}
                  max={99}
                  step={1}
                  value={cue.loopReleaseAfter}
                  onChange={(e) =>
                    updateCue(cue.id, {
                      loopReleaseAfter: Math.max(0, Math.min(99, Math.round(Number(e.target.value) || 0))),
                    })
                  }
                  title="この回数だけ繰り返したら、押さなくても自動で先へ進みます。0 なら押すまで待ち続けます。設定していても、途中で押せばそこで抜けられます"
                />
                <span className="prop-unit">{cue.loopReleaseAfter > 0 ? "回" : "回（押すまで待つ）"}</span>
              </div>
            </div>
          )}
          <div className="prop-row prop-row-full">
            <button
              className="prop-wide"
              disabled={!cue.loop}
              onClick={() => openLoopRangeEditor(cue.id)}
              title="全範囲を指定していなければ、そのままループ全体を繰り返します（1周目はイントロとして最初から再生されます）"
            >
              ループ範囲を指定...
            </button>
          </div>
        </section>

        <section className="prop-col">
          <div className="prop-category">再生範囲</div>
          <div className="prop-row">
            <span className="prop-label">開始</span>
            <div className="prop-value">
              <input
                type="number"
                min={0}
                step={0.1}
                value={cue.trimInSec}
                onChange={(e) => updateCue(cue.id, { trimInSec: Number(e.target.value) })}
              />
              <span className="prop-unit">秒</span>
            </div>
          </div>
          <div className="prop-row">
            <span className="prop-label">終了</span>
            <div className="prop-value">
              <input
                type="number"
                min={0}
                step={0.1}
                value={cue.trimOutSec}
                placeholder="最後まで"
                onChange={(e) => updateCue(cue.id, { trimOutSec: Number(e.target.value) })}
              />
              <span className="prop-unit">秒</span>
            </div>
          </div>
          <div className="prop-row prop-row-full">
            <button className="prop-wide" onClick={() => openWaveform(cue.id)} disabled={cue.duration <= 0}>
              波形で範囲を指定
            </button>
          </div>
        </section>

        <section className="prop-col">
          <div className="prop-category">フェード</div>
          <div className="prop-row">
            <span className="prop-label">イン</span>
            <div className="prop-value">
              <input
                type="number"
                min={0}
                step={0.5}
                value={cue.fadeInMs / 1000}
                disabled={cue.startAction !== "fade"}
                onChange={(e) => updateCue(cue.id, { fadeInMs: Math.max(0, Number(e.target.value) * 1000) })}
              />
              <span className="prop-unit">秒</span>
            </div>
          </div>
          <div className="prop-row">
            <span className="prop-label">アウト</span>
            <div className="prop-value">
              <input
                type="number"
                min={0}
                step={0.5}
                value={cue.fadeOutMs / 1000}
                disabled={cue.endAction === "stop"}
                onChange={(e) => updateCue(cue.id, { fadeOutMs: Math.max(0, Number(e.target.value) * 1000) })}
              />
              <span className="prop-unit">秒</span>
            </div>
          </div>
        </section>

        <section className="prop-col">
          <div className="prop-category">パッド</div>
          <div className="prop-row">
            <span className="prop-label">パッドに出す</span>
            <div className="prop-value">
              <input
                type="checkbox"
                checked={cue.padEnabled}
                onChange={(e) => updateCue(cue.id, { padEnabled: e.target.checked })}
                title="外すと、このキューはパッドに並びません"
              />
              {padIndex !== undefined && <span className="prop-padno">パッド {padIndex + 1}</span>}
            </div>
          </div>
          <div className="prop-row">
            <span className="prop-label">始まり方</span>
            <div className="prop-value">
              <select
                className="prop-select"
                value={cue.startAction}
                disabled={!cue.padEnabled}
                onChange={(e) => updateCue(cue.id, { startAction: e.target.value as StartAction })}
              >
                {START_ACTIONS.map((a) => (
                  <option key={a.value} value={a.value}>
                    {a.label}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div className="prop-row">
            <span className="prop-label">終わり方</span>
            <div className="prop-value">
              <select
                className="prop-select"
                value={cue.endAction}
                disabled={!cue.padEnabled}
                onChange={(e) => updateCue(cue.id, { endAction: e.target.value as EndAction })}
              >
                {END_ACTIONS.map((a) => (
                  <option key={a.value} value={a.value}>
                    {a.label}
                  </option>
                ))}
              </select>
            </div>
          </div>
          {/* Only meaningful for a pause ending, so it appears with one. */}
          {cue.endAction === "pause" && (
            <div className="prop-row">
              <span className="prop-label">フェードを使う</span>
              <div className="prop-value">
                <input
                  type="checkbox"
                  checked={cue.pauseWithFade}
                  disabled={!cue.padEnabled}
                  onChange={(e) => updateCue(cue.id, { pauseWithFade: e.target.checked })}
                  title="下の「フェード」の秒数を一時停止にも使います。止まるときは「アウト」、押して戻るときは「イン」の秒数。どちらも0秒ならその方向はすぐに切り替わります。外すと両方向ともすぐに切り替わります。"
                />
                <span className="prop-unit">
                  イン {(cue.fadeInMs / 1000).toFixed(1)} / アウト {(cue.fadeOutMs / 1000).toFixed(1)} 秒
                </span>
              </div>
            </div>
          )}
        </section>

        <section className="prop-col">
          <div className="prop-category">ダッキング</div>
          <div className="prop-row">
            <span className="prop-label">他を下げる</span>
            <div className="prop-value">
              <input
                type="checkbox"
                checked={cue.duckOthers}
                onChange={(e) => updateCue(cue.id, { duckOthers: e.target.checked })}
                title="このキューが鳴っている間、他の再生中のキューを一時的に下げます（BGMの下でSEを聞かせたいときに）"
              />
            </div>
          </div>
          <div className="prop-row">
            <span className="prop-label">下げ幅</span>
            <div className="prop-value">
              <input
                type="number"
                min={-60}
                max={0}
                step={1}
                value={cue.duckAmountDb}
                disabled={!cue.duckOthers}
                onChange={(e) => updateCue(cue.id, { duckAmountDb: Number(e.target.value) })}
              />
              <span className="prop-unit">dB</span>
            </div>
          </div>
        </section>
      </div>
    </aside>
  );
}

/**
 * A shortcut owns no sound and no settings — it is a second button for a cue
 * that already exists further up the sheet. So rather than a property grid of
 * fields that would edit nothing, this shows what it points at, lets it be
 * auditioned, and offers a way back to the real cue to change anything.
 */
function ShortcutInspector({ shortcut }: { shortcut: Cue }) {
  const cues = useAppStore((s) => s.cues);
  const selectCue = useAppStore((s) => s.selectCue);
  const target = cues.find((c) => c.id === shortcut.shortcutOf);

  if (!target) {
    return (
      <aside className="inspector">
        <div className="inspector-empty">
          このショートカットが指していた音源は削除されています。この行も削除してください。
        </div>
      </aside>
    );
  }

  const endSec = target.trimOutSec > 0 ? target.trimOutSec : target.duration;

  return (
    <aside className="inspector">
      <div className="inspector-head">
        <span className="inspector-no">キュー {shortcut.no}</span>
        <span className="inspector-shortcut-title" title="ショートカット">
          ↩ {target.title || target.fileName || "(音源未設定)"}
        </span>
        <Transport cue={target} />
        <SeekBar cueId={target.id} startSec={target.trimInSec} endSec={endSec} />
      </div>
      <div className="inspector-shortcut-note">
        これは「{target.title || target.fileName}」をもう一度出すためのボタンです。音量や動作などの設定は元のキューと共通で、
        ここでは変更できません。
        <button className="btn btn-ghost" onClick={() => selectCue(target.id, "replace")}>
          元のキュー（{target.no}）を編集
        </button>
      </div>
    </aside>
  );
}

/**
 * Audition controls for the selected cue, independent of its pad's configured
 * start/end actions — this is for checking the sound while building the sheet,
 * so play always plays, stop always stops dead, and fade always fades.
 */
function Transport({ cue }: { cue: Cue }) {
  const progress = useCueProgress(cue.id);
  const playing = progress.status === "playing";
  const live = progress.status !== "stopped";

  return (
    <div className="inspector-transport">
      <button
        className="transport-btn"
        onClick={() => {
          audioEngine.resume();
          if (playing) audioEngine.pauseCue(cue.id);
          else audioEngine.playCue(cue);
        }}
        title={playing ? "一時停止" : "再生"}
      >
        {playing ? "❙❙" : "▶"}
      </button>
      <button
        className="transport-btn"
        disabled={!live}
        onClick={() => audioEngine.stopCueNow(cue.id)}
        title="停止"
      >
        ■
      </button>
      {/* One button for both directions: whichever fade makes sense from the
          current state is the one you'd be reaching for. */}
      <button
        className="transport-btn transport-btn-wide"
        onClick={() => {
          audioEngine.resume();
          if (playing) audioEngine.fadeOutCue(cue.id, cue.fadeOutMs);
          else audioEngine.fadeInCue(cue, cue.fadeInMs);
        }}
        title={
          playing
            ? `フェードアウト（${(cue.fadeOutMs / 1000).toFixed(1)}秒）`
            : `フェードイン（${(cue.fadeInMs / 1000).toFixed(1)}秒）`
        }
      >
        フェード
      </button>
    </div>
  );
}

/**
 * Scrub the playhead of a cue that's already sounding.
 *
 * Built on pointer capture over a plain div rather than <input type="range">.
 * A native range here is a controlled input whose value is also being driven by
 * the playhead every 50ms, and the re-render that causes lands in the middle of
 * the browser's own drag gesture — which knocks the thumb back to where the
 * drag started and leaves the control stuck. Capturing the pointer ourselves
 * makes the drag entirely ours, the same approach the waveform and loop-range
 * editors already use.
 */
function SeekBar({ cueId, startSec, endSec }: { cueId: string; startSec: number; endSec: number }) {
  const progress = useCueProgress(cueId);
  const barRef = useRef<HTMLDivElement>(null);
  const [scrubSec, setScrubSec] = useState<number | null>(null);
  const draggingRef = useRef(false);

  const live = progress.status !== "stopped";
  const span = Math.max(0.001, endSec - startSec);
  const position = scrubSec ?? progress.positionSec;
  const pct = Math.max(0, Math.min(100, ((position - startSec) / span) * 100));

  // A cue that stops, or a switch to a different cue, leaves nothing to seek.
  useEffect(() => {
    if (progress.status === "stopped") {
      draggingRef.current = false;
      setScrubSec(null);
    }
  }, [progress.status]);

  useEffect(() => {
    draggingRef.current = false;
    setScrubSec(null);
  }, [cueId]);

  function timeAt(clientX: number): number {
    const rect = barRef.current!.getBoundingClientRect();
    if (rect.width <= 0) return startSec;
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    return startSec + ratio * span;
  }

  function onPointerDown(e: React.PointerEvent) {
    if (!live) return;
    draggingRef.current = true;
    setScrubSec(timeAt(e.clientX));
    try {
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    } catch {
      // capture is a nicety; the move/up handlers below still fire
    }
  }

  function onPointerMove(e: React.PointerEvent) {
    if (!draggingRef.current) return;
    setScrubSec(timeAt(e.clientX));
  }

  function onPointerUp(e: React.PointerEvent) {
    if (!draggingRef.current) return;
    draggingRef.current = false;
    const target = timeAt(e.clientX);
    setScrubSec(null);
    audioEngine.seekCue(cueId, target);
    try {
      (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId);
    } catch {
      // nothing captured
    }
  }

  return (
    <div className="inspector-seek" title={live ? "ドラッグまたはクリックで再生位置を変更できます" : "再生中に位置を変更できます"}>
      <span className="inspector-seek-time">{formatClockPrecise(Math.max(0, position - startSec))}</span>
      <div
        className={`seek-bar${live ? "" : " disabled"}`}
        ref={barRef}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
      >
        <div className="seek-bar-track" />
        <div className="seek-bar-fill" style={{ width: `${pct}%` }} />
        <div className="seek-bar-thumb" style={{ left: `${pct}%` }} />
      </div>
      <span className="inspector-seek-time inspector-seek-total">
        {formatClockPrecise(span)}
      </span>
    </div>
  );
}
