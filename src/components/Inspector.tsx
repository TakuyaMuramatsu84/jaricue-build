import { useMemo, useState } from "react";
import { audioEngine } from "../audioEngine";
import { useAppStore } from "../store";
import { isTauri, pickAudioFiles } from "../platform";
import { fireTrigger, type PressResult } from "../hooks/fireTrigger";
import { useCueProgress } from "../hooks/useCueProgress";
import { dbToSliderPos, sliderPosToDb } from "../format";
import { getPadPages, resolveCue, type Cue } from "../types";
import { EdActions } from "./EdActions";
import { EdWaveform } from "./WaveformEditor";
import { PrepIcon, type PrepIconName } from "./prepIcons";
import "./editor.css";

export function Inspector() {
  const cues = useAppStore((s) => s.cues);
  const selectedCueId = useAppStore((s) => s.selectedCueId);
  const selectedCueIds = useAppStore((s) => s.selectedCueIds);
  const applyActions = useAppStore((s) => s.applyActionsToCues);
  const dark = useAppStore((s) => s.darkMode);
  const selected = cues.filter((cue) => selectedCueIds.includes(cue.id));
  const cue = cues.find((cue) => cue.id === selectedCueId);

  if (selected.length > 1) {
    const editable = selected.filter((cue) => !cue.shortcutOf);
    const names = selected.slice(0, 4).map((cue) => {
      const target = resolveCue(cues, cue);
      return target.title || target.fileName || "無題";
    });
    return (
      <aside className="ed-inspector ed-multi" data-dark={dark} aria-label="キューの編集">
        <h2>{selected.length} 個の音を選んでいます</h2>
        <p className="ed-meta">{names.join("、")}{selected.length > names.length ? "、…" : ""}</p>
        {editable.length !== selected.length && <p className="ed-meta">連動したパッドの設定は元のパッドで変更できます。</p>}
        {editable.length > 0 && (
          <EdActions cues={editable} onActions={(patch) => applyActions(editable.map((cue) => cue.id), patch)} />
        )}
      </aside>
    );
  }

  return (
    <aside className={`ed-inspector${cue ? "" : " ed-empty"}`} data-dark={dark} aria-label="キューの編集">
      {cue
        ? <CueEditor key={cue.id} cue={cue} cues={cues} />
        : <p className="ed-meta">キューが選択されていません</p>}
    </aside>
  );
}

function CueEditor({ cue, cues }: { cue: Cue; cues: Cue[] }) {
  const target = resolveCue(cues, cue);
  const failed = useAppStore((s) => s.cueLoadErrors[target.id]);
  const reloading = useAppStore((s) => s.reloadingCues);
  const reload = useAppStore((s) => s.reloadFailedCues);
  const assignFile = useAppStore((s) => s.assignFileToCue);
  const updateCue = useAppStore((s) => s.updateCue);
  const selectCue = useAppStore((s) => s.selectCue);
  const progress = useCueProgress(target.id);
  const [assigning, setAssigning] = useState(false);
  const previousSwitch = useMemo(() => cues.slice(0, cues.indexOf(cue)).reverse().find((item) => (
    resolveCue(cues, item).startAction === "switch"
  )), [cues, cue]);
  const pad = useMemo(() => getPadPages(cues).byCueId.get(cue.id), [cues, cue.id]);

  async function chooseFile() {
    setAssigning(true);
    try {
      const [path] = await pickAudioFiles(false);
      if (path) await assignFile(target.id, path);
    } finally {
      setAssigning(false);
    }
  }

  if (cue.shortcutOf && target === cue) {
    return <p className="ed-meta">連動先の元のパッドは削除されています。</p>;
  }

  return (
    <>
      <section className="ed-stage">
        {failed && (
          <div className="ed-load-error" role="status">
            <div>{failed === "notfound" ? "ファイルが見つかりません" : "音源を読み込めません"}</div>
            <div className="ed-error-buttons">
              <button type="button" disabled={reloading} onClick={() => void reload()}>
                {reloading ? "読み込み中…" : "もう一度読み込む"}
              </button>
              <button type="button" disabled={!isTauri || assigning} onClick={() => void chooseFile()}>
                別のファイルを選ぶ
              </button>
            </div>
          </div>
        )}
        <div className="ed-heading">
          <div className="ed-titles">
            {cue.shortcutOf
              ? <h2 className="ed-title">{target.title || target.fileName || "音源未設定"}</h2>
              : <input className="ed-title" type="text" aria-label="キュー名" placeholder="キュー名"
                  value={cue.title} onChange={(e) => updateCue(cue.id, { title: e.target.value })} />}
            <div className="ed-subtitle">
              <button type="button" className="ed-file" disabled={!isTauri || !!cue.shortcutOf || assigning}
                title={target.filePath || "音源ファイルを選択"} onClick={() => void chooseFile()}>
                {target.fileName || "音源ファイルを選択…"}
              </button>
              {pad && <span className="ed-meta">{(pad.pageIndex + 1)} ページ　パッド {pad.number}</span>}
            </div>
          </div>
        </div>
        {assigning && <p className="ed-meta" role="status">音源を差し替えています…</p>}
        {!failed && !assigning && (
          <EdWaveform key={target.id} cue={target} progress={progress} editable={!cue.shortcutOf}
            extra={<EdPress cue={cue} target={target} progress={progress} />} />
        )}
      </section>
      {cue.shortcutOf ? (
        <button type="button" className="ed-reference" onClick={() => selectCue(target.id, "replace")}>
          参照元へ移動
        </button>
      ) : (
        <>
          <EdActions cues={[cue]} previousSwitch={previousSwitch && resolveCue(cues, previousSwitch)}
            onActions={(patch) => updateCue(cue.id, patch)} onSettings={(patch) => updateCue(cue.id, patch)} />
          <Details cue={cue} />
        </>
      )}
    </>
  );
}

/** What the next press of this cue's pad will do (F: the third round in the transport row). */
function nextPress(target: Cue, progress: ReturnType<typeof useCueProgress>): { icon: PrepIconName; short: string; label: string } {
  if (progress.status === "paused") return { icon: "play", short: "再開", label: "再開する" };
  if (progress.status === "playing" && !progress.fadingOut) {
    switch (target.endAction) {
      case "fade": return { icon: "fadeout", short: "フェードアウト", label: "フェードアウトで止める" };
      case "pause": return { icon: "pause", short: "一時停止", label: "一時停止する" };
      default: return { icon: "stop", short: "停止", label: "止める" };
    }
  }
  switch (target.startAction) {
    case "fade": return { icon: "fadein", short: "フェードイン", label: "フェードインで鳴らす" };
    case "switch": return { icon: "switch", short: "切り替え", label: "切り替えて鳴らす" };
    default: return { icon: "play", short: "再生", label: "鳴らす" };
  }
}

function EdPress({ cue, target, progress }: {
  cue: Cue;
  target: Cue;
  progress: ReturnType<typeof useCueProgress>;
}) {
  const [result, setResult] = useState<PressResult>();
  const loaded = audioEngine.hasBuffer(target.id);
  const next = nextPress(target, progress);
  const feedback = result === "loading" && !loaded ? "読み込み中"
    : result === "failed" ? "読み込み失敗"
    : result === "suspended" ? "音声出力を開始できません" : "";

  return (
    <>
      <span className="ed-press-sep" aria-hidden="true" />
      <button type="button" className="ed-transport ed-press" title="本番のパッドと同じに押す"
        aria-label={`本番どおり：${feedback || next.label}`}
        onClick={async () => setResult(await fireTrigger(cue.id))}>
        <PrepIcon name={next.icon} />
      </button>
      <span className="ed-press-label" aria-live="polite">本番どおり<small>{feedback || next.short}</small></span>
    </>
  );
}

function Details({ cue }: { cue: Cue }) {
  const updateCue = useAppStore((s) => s.updateCue);
  const openLoopRange = useAppStore((s) => s.openLoopRangeEditor);
  const openVolumePoints = useAppStore((s) => s.openVolumePoints);
  const volumeEnvelopeEnabled = useAppStore((s) => s.volumeEnvelopeEnabled);
  const update = (patch: Partial<Cue>) => updateCue(cue.id, patch);
  const volume = `${cue.volumeDb > 0 ? "+" : ""}${cue.volumeDb.toFixed(1)} dB`;

  return (
    <section className="ed-card ed-details" aria-label="音量と詳細">
      <label className="ed-volume-row">
        <span>音量</span>
        <input type="range" min={0} max={1} step={0.001} value={dbToSliderPos(cue.volumeDb)}
          aria-valuetext={volume}
          onChange={(e) => update({ volumeDb: sliderPosToDb(Number(e.target.value)) })} />
        <output>{volume}</output>
      </label>
      <label className="ed-detail-row">
        <span>繰り返す</span>
        <input type="checkbox" role="switch" checked={cue.loop}
          onChange={(e) => update({ loop: e.target.checked })} />
      </label>
      <label className="ed-detail-row">
        <span>重なる音を下げる</span>
        <input type="checkbox" role="switch" checked={cue.duckOthers}
          onChange={(e) => update({ duckOthers: e.target.checked })} />
      </label>
      {cue.duckOthers && (
        <label className="ed-detail-row">
          <span>下げ幅</span>
          <span><input type="number" min={-60} max={0} step={1} value={cue.duckAmountDb}
            onChange={(e) => update({ duckAmountDb: Math.max(-60, Math.min(0, Number(e.target.value))) })} /> dB</span>
        </label>
      )}
      {(cue.loop || volumeEnvelopeEnabled) && <div className="ed-detail-buttons">
        {cue.loop && <button type="button" onClick={() => openLoopRange(cue.id)}>ループ範囲を指定</button>}
        {volumeEnvelopeEnabled && (
          <button type="button" onClick={() => openVolumePoints(cue.id)}>
            {cue.volumePoints.length > 0 ? `音量の変化（${cue.volumePoints.length} 点）` : "音量の変化を指定"}
          </button>
        )}
      </div>}
    </section>
  );
}
