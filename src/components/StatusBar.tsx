import { useEffect } from "react";
import { useAppStore } from "../store";
import { useAllCueProgress } from "../hooks/useCueProgress";
import { audioEngine } from "../audioEngine";
import { dbToSliderPos, formatDb, sliderPosToDb } from "../format";
import { isTauri } from "../platform";

export function StatusBar() {
  const cues = useAppStore((s) => s.cues);
  const mode = useAppStore((s) => s.mode);
  const masterVolumeDb = useAppStore((s) => s.masterVolumeDb);
  const setMasterVolumeDb = useAppStore((s) => s.setMasterVolumeDb);
  const missingCueIds = useAppStore((s) => s.missingCueIds);
  const cueLoadErrors = useAppStore((s) => s.cueLoadErrors);
  const reloadFailedCues = useAppStore((s) => s.reloadFailedCues);
  const reloadingCues = useAppStore((s) => s.reloadingCues);
  const statusNotice = useAppStore((s) => s.statusNotice);
  const clearStatusNotice = useAppStore((s) => s.clearStatusNotice);
  const lastError = useAppStore((s) => s.lastError);
  const clearError = useAppStore((s) => s.clearError);
  const outputDevices = useAppStore((s) => s.outputDevices);
  const outputDeviceId = useAppStore((s) => s.outputDeviceId);
  const canSelectOutput = useAppStore((s) => s.canSelectOutput);
  const outputLabelsHidden = useAppStore((s) => s.outputLabelsHidden);
  const refreshOutputDevices = useAppStore((s) => s.refreshOutputDevices);
  const selectOutputDevice = useAppStore((s) => s.selectOutputDevice);
  const progress = useAllCueProgress();

  useEffect(() => {
    // Never prompt for permission on startup — only when the user asks.
    refreshOutputDevices(false);
    return audioEngine.onDeviceChange(() => refreshOutputDevices(false));
  }, [refreshOutputDevices]);

  const playingCount = cues.filter((c) => progress[c.id]?.status === "playing").length;

  // The message has to name the cause: "not found" sends the operator looking
  // for a moved file, which is useless when the file is sitting right there
  // but no longer decodable (re-exported, overwritten while open, renamed
  // extension). Re-linking fixes the first, re-encoding the second.
  const unreadableCount = missingCueIds.filter((id) => cueLoadErrors[id] === "unreadable").length;
  const notFoundCount = missingCueIds.length - unreadableCount;
  const loadAlert =
    unreadableCount === 0
      ? { text: `音源が見つかりません ${notFoundCount} 件`, hint: "ファイルが移動・削除・名前変更された可能性があります。インスペクタの「音源」でファイルを選び直してください。" }
      : notFoundCount === 0
        ? { text: `音源を読み込めません ${unreadableCount} 件`, hint: "ファイルはありますが、壊れているか対応していない形式です。音源を作り直すか、別の形式（mp3/wav）で書き出してください。" }
        : { text: `音源に問題があります ${missingCueIds.length} 件`, hint: `見つかりません ${notFoundCount} 件 / 読み込めません ${unreadableCount} 件` };

  return (
    <div className="statusbar">
      <span>{mode === "show" ? "本番モード" : "準備モード"}</span>
      <span className="status-sep" />
      <span>{cues.length} キュー</span>
      <span className="status-sep" />
      <span>{playingCount > 0 ? `再生中 ${playingCount}` : "停止中"}</span>

      {lastError && (
        <>
          <span className="status-sep" />
          <span className="status-alert" title={lastError}>
            ! {lastError}
          </span>
          <button className="status-detect" onClick={clearError}>
            閉じる
          </button>
        </>
      )}

      {missingCueIds.length > 0 && (
        <>
          <span className="status-sep" />
          <span className="status-alert" title={loadAlert.hint}>
            ! {loadAlert.text}
          </span>
          <button
            className="status-detect"
            onClick={() => void reloadFailedCues()}
            disabled={reloadingCues}
            title="エラーになっているキューだけ、もう一度読み込みます。音源がキューシートの隣や「音源」フォルダに移っていれば探し直します。"
          >
            {reloadingCues ? "読み込み中..." : "再読み込み"}
          </button>
        </>
      )}

      {statusNotice && (
        <>
          <span className="status-sep" />
          <span className="status-dim">{statusNotice}</span>
          <button className="status-detect" onClick={clearStatusNotice}>
            閉じる
          </button>
        </>
      )}

      {!isTauri && (
        <>
          <span className="status-sep" />
          <span className="status-dim">ブラウザ表示（UI確認用）</span>
        </>
      )}

      <div className="status-right">
        <label className="status-output" title="音を出力する装置">
          出力
          <select
            value={outputDeviceId}
            disabled={!canSelectOutput || outputDevices.length === 0}
            onChange={(e) => selectOutputDevice(e.target.value)}
          >
            {outputDevices.length === 0 && <option value="default">既定のデバイス</option>}
            {outputDevices.map((d) => (
              <option key={d.deviceId} value={d.deviceId}>
                {d.label}
              </option>
            ))}
          </select>
          {outputLabelsHidden && (
            <button
              className="status-detect"
              onClick={() => refreshOutputDevices(true)}
              title="装置の名前を表示するには、Windowsのオーディオ機器へのアクセス許可が必要です。押すと許可を求めます。"
            >
              名前を表示
            </button>
          )}
        </label>

        <span className="status-sep" />
        <label className="status-master">
          Master
          <input
            type="range"
            min={0}
            max={1}
            step={0.001}
            value={dbToSliderPos(masterVolumeDb)}
            onChange={(e) => setMasterVolumeDb(sliderPosToDb(Number(e.target.value)))}
          />
          <span className="status-db">{formatDb(masterVolumeDb)} dB</span>
        </label>
      </div>
    </div>
  );
}
