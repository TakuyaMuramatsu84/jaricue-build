import { useEffect, useState } from "react";
import {
  DUCK_HOLD_DEFAULT_DB,
  DUCK_HOLD_DEFAULT_DOWN_MS,
  DUCK_HOLD_DEFAULT_UP_MS,
  useAppStore,
} from "../store";

/**
 * A number input bound straight to `ms / 1000` re-parses the DOM value on
 * every keystroke — typing "0." parses to 0, which round-trips through the
 * store and re-renders the field back to "0", so the decimal point (and
 * anything after it) can never be typed. Keeping the text as local state and
 * only re-syncing it when the committed value actually changes (not on every
 * keystroke) lets "0.", "0.5", etc. stay on screen while they're typed.
 */
function SecondsField({
  ms,
  onChangeMs,
  disabled,
}: {
  ms: number;
  onChangeMs: (ms: number) => void;
  disabled?: boolean;
}) {
  const [text, setText] = useState(String(ms / 1000));

  useEffect(() => {
    setText(String(ms / 1000));
  }, [ms]);

  return (
    <input
      className="settings-num"
      type="number"
      min={0}
      max={10}
      step={0.1}
      disabled={disabled}
      value={text}
      onChange={(e) => {
        setText(e.target.value);
        const n = Number(e.target.value);
        if (e.target.value.trim() !== "" && Number.isFinite(n)) onChangeMs(Math.max(0, n) * 1000);
      }}
      onBlur={() => setText(String(ms / 1000))}
    />
  );
}

/**
 * Optional extras, kept out of the cue sheet: these are preferences for this
 * machine rather than part of the show, so they persist as settings and never
 * mark the sheet dirty.
 */
export function SettingsDialog() {
  const open = useAppStore((s) => s.settingsOpen);
  const setOpen = useAppStore((s) => s.setSettingsOpen);
  const keyboardMode = useAppStore((s) => s.keyboardMode);
  const setKeyboardMode = useAppStore((s) => s.setKeyboardMode);
  const volumeEnvelopeEnabled = useAppStore((s) => s.volumeEnvelopeEnabled);
  const setVolumeEnvelopeEnabled = useAppStore((s) => s.setVolumeEnvelopeEnabled);
  const enabled = useAppStore((s) => s.duckHoldEnabled);
  const setEnabled = useAppStore((s) => s.setDuckHoldEnabled);
  const db = useAppStore((s) => s.duckHoldDb);
  const setDb = useAppStore((s) => s.setDuckHoldDb);
  const downMs = useAppStore((s) => s.duckHoldDownMs);
  const setDownMs = useAppStore((s) => s.setDuckHoldDownMs);
  const upMs = useAppStore((s) => s.duckHoldUpMs);
  const setUpMs = useAppStore((s) => s.setDuckHoldUpMs);

  useEffect(() => {
    if (!open) return;
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") setOpen(false);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, setOpen]);

  if (!open) return null;

  return (
    <div className="wave-overlay" onPointerDown={() => setOpen(false)}>
      <div className="settings-modal" onPointerDown={(e) => e.stopPropagation()}>
        <div className="settings-head">
          <span className="settings-title">カスタム設定</span>
          <button className="btn btn-ghost" onClick={() => setOpen(false)}>
            閉じる
          </button>
        </div>

        <div className="settings-body">
          <section className="settings-group">
            <label className="settings-toggle">
              <input
                type="checkbox"
                checked={keyboardMode}
                onChange={(e) => setKeyboardMode(e.target.checked)}
              />
              <span>
                <span className="settings-toggle-label">キーボードモードで操作する</span>
                <span className="settings-note">
                  本番モードで、パッドのクリックの代わりにキーボードで直接キューを鳴らせます。
                  画面にはキー配置そのままの一覧が表示されます。
                </span>
              </span>
            </label>
          </section>

          <section className="settings-group">
            <label className="settings-toggle">
              <input
                type="checkbox"
                checked={volumeEnvelopeEnabled}
                onChange={(e) => setVolumeEnvelopeEnabled(e.target.checked)}
              />
              <span>
                <span className="settings-toggle-label">曲の途中で音量を変える</span>
                <span className="settings-note">
                  キューごとに「この時刻にこの音量」という変化を置けるようになります。
                  サビの手前まで少し下げておく、といった使い方ができます。
                  インスペクタの「音量」の下に設定ボタンが出ます。
                  なお、オフにしても設定済みの変化はそのまま鳴ります（設定画面を隠すだけです）。
                </span>
              </span>
            </label>
          </section>

          <section className="settings-group">
            <label className="settings-toggle">
              <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
              <span>
                <span className="settings-toggle-label">押している間だけ音量を下げる</span>
                <span className="settings-note">
                  パッド画面に専用のボタンが出ます。押している間だけ、鳴っている音がすべて下がります。
                  キューに保存された音量は変わりません。
                </span>
              </span>
            </label>

            <div className={`settings-rows${enabled ? "" : " disabled"}`}>
              <div className="settings-row">
                <span className="settings-label">下げ幅</span>
                <input
                  type="range"
                  min={-40}
                  max={-1}
                  step={1}
                  disabled={!enabled}
                  value={db}
                  onChange={(e) => setDb(Number(e.target.value))}
                />
                <span className="settings-value">{db} dB</span>
              </div>

              <div className="settings-row">
                <span className="settings-label">下げるときの時間</span>
                <SecondsField ms={downMs} onChangeMs={setDownMs} disabled={!enabled} />
                <span className="settings-unit">秒</span>
              </div>

              <div className="settings-row">
                <span className="settings-label">戻すときの時間</span>
                <SecondsField ms={upMs} onChangeMs={setUpMs} disabled={!enabled} />
                <span className="settings-unit">秒</span>
              </div>

              <div className="settings-row settings-row-end">
                <button
                  className="btn btn-ghost"
                  disabled={!enabled}
                  onClick={() => {
                    setDb(DUCK_HOLD_DEFAULT_DB);
                    setDownMs(DUCK_HOLD_DEFAULT_DOWN_MS);
                    setUpMs(DUCK_HOLD_DEFAULT_UP_MS);
                  }}
                >
                  既定値に戻す
                </button>
              </div>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
