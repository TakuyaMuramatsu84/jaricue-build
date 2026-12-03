import { useEffect, useRef, useState } from "react";
import { useAppStore } from "../store";
import { isTauri, revealAudioLog } from "../platform";
import { formatClock } from "../format";
import { KEY_ROWS } from "../padLayouts";
import { resolveCue, type Cue } from "../types";
import {
  PmIcon,
  PrepIcon,
  SPRING_SNAPPY,
  cueDisplayName,
  prefersReducedMotion,
} from "./prepIcons";

const DUCK_LABEL = "重なる音を下げる";

type FeatKey = "kb" | "env" | "script" | "duck" | "loopr" | "ref" | "pack";

const PICS: Record<FeatKey, string> = {
  kb: Array.from(
    { length: 16 },
    (_, i) =>
      `<rect x="${18 + (i % 4) * 11 + Math.floor(i / 4) * 1.5}" y="${5 + Math.floor(i / 4) * 9}" width="9" height="7" rx="1.6" fill="${i === 5 ? "currentColor" : "var(--pic-dim)"}"/>`,
  ).join(""),
  env: `<path d="M5 14h18c5 0 5 16 10 16h14c5 0 5-16 10-16h18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/><circle cx="23" cy="14" r="2.6" fill="currentColor"/><circle cx="57" cy="14" r="2.6" fill="currentColor"/>`,
  script: `<rect x="16" y="7" width="24" height="30" rx="2.5" fill="none" stroke="currentColor" stroke-width="2.2"/><path d="M22 14h12M22 20h12M22 26h8" stroke="currentColor" stroke-width="2" stroke-linecap="round"/><circle cx="56" cy="22" r="5" fill="none" stroke="currentColor" stroke-width="2"/><path d="M56 12v2.5M56 29.5V32M46 22h2.5M63.5 22H66" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>`,
  duck: `<rect x="27" y="7" width="26" height="9" rx="2.5" fill="currentColor"/><path d="M5 23h18c4 0 3 7 7 7h20c4 0 3-7 7-7h18v14H5z" fill="var(--pic-dim)"/>`,
  loopr: `<rect x="5" y="25" width="22" height="9" rx="2" fill="var(--pic-dim)"/><rect x="29" y="25" width="46" height="9" rx="2" fill="currentColor"/><path d="M66 19c0-11-28-11-28 0M34 15l4 5 5-4" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>`,
  ref: `<rect x="9" y="10" width="24" height="24" rx="6" fill="currentColor"/><rect x="47" y="10" width="24" height="24" rx="6" fill="currentColor"/><path d="M33 22h14" stroke="currentColor" stroke-width="2.4"/>`,
  pack: `<rect x="8" y="12" width="22" height="22" rx="4" fill="var(--pic-dim)"/><path d="M34 23h13M42 18l6 5-6 5" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/><rect x="53" y="12" width="21" height="17" rx="2.5" fill="none" stroke="currentColor" stroke-width="2.2"/><path d="M50 34h27" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/>`,
};

const FEATS: Array<{ key: FeatKey; name: string; hasToggle?: boolean }> = [
  { key: "kb", name: "キーボードで鳴らす", hasToggle: true },
  { key: "env", name: "曲の途中で音量を変える", hasToggle: true },
  { key: "script", name: "台本の表示", hasToggle: true },
  { key: "duck", name: DUCK_LABEL },
  { key: "loopr", name: "繰り返す範囲を決める" },
  { key: "ref", name: "同じパッドをもう一か所に置く", hasToggle: true },
  { key: "pack", name: "ほかの人の PC に渡す" },
];

function SwitchControl({
  checked,
  label,
  onToggle,
}: {
  checked: boolean;
  label: string;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      className={`prep-sw${checked ? " on" : ""}`}
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={(e) => {
        e.stopPropagation();
        onToggle();
      }}
    >
      <i aria-hidden="true" />
    </button>
  );
}

export function openAudioLogEntry() {
  void revealAudioLog().then(({ opened, dir }) => {
    if (!opened) {
      useAppStore
        .getState()
        .setStatusNotice(dir ? `読み込みの記録: ${dir}` : "読み込みの記録はまだありません");
    }
  });
}

interface FeatureShelfProps {
  open: boolean;
  onClose: () => void;
  onJumpToCue: (cueId: string) => void;
}

export function FeatureShelf({ open, onClose, onJumpToCue }: FeatureShelfProps) {
  const darkMode = useAppStore((s) => s.darkMode);
  const setDarkMode = useAppStore((s) => s.setDarkMode);
  const keyboardMode = useAppStore((s) => s.keyboardMode);
  const setKeyboardMode = useAppStore((s) => s.setKeyboardMode);
  const volumeEnvelopeEnabled = useAppStore((s) => s.volumeEnvelopeEnabled);
  const setVolumeEnvelopeEnabled = useAppStore((s) => s.setVolumeEnvelopeEnabled);
  const refEnabled = useAppStore((s) => s.refEnabled);
  const setRefEnabled = useAppStore((s) => s.setRefEnabled);
  const scriptBrightness = useAppStore((s) => s.scriptBrightness);
  const setScriptBrightness = useAppStore((s) => s.setScriptBrightness);
  const scriptHidden = useAppStore((s) => s.scriptHidden);
  const setScriptHidden = useAppStore((s) => s.setScriptHidden);
  const cues = useAppStore((s) => s.cues);
  const selectedCueId = useAppStore((s) => s.selectedCueId);
  const missingCueIds = useAppStore((s) => s.missingCueIds);
  const updateCue = useAppStore((s) => s.updateCue);
  const openLoopRangeEditor = useAppStore((s) => s.openLoopRangeEditor);
  const openVolumePoints = useAppStore((s) => s.openVolumePoints);
  const addShortcutCue = useAppStore((s) => s.addShortcutCue);
  const exportSheetWithAudio = useAppStore((s) => s.exportSheetWithAudio);
  const availableUpdate = useAppStore((s) => s.availableUpdate);
  const updateInstalling = useAppStore((s) => s.updateInstalling);
  const checkForUpdates = useAppStore((s) => s.checkForUpdates);
  const installUpdate = useAppStore((s) => s.installUpdate);
  const setStatusNotice = useAppStore((s) => s.setStatusNotice);

  const [expanded, setExpanded] = useState<FeatKey | null>(null);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const veilRef = useRef<HTMLDivElement>(null);
  const sheetRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    if (!prefersReducedMotion()) {
      veilRef.current?.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 200 });
      sheetRef.current?.animate(
        [
          { opacity: 0, transform: "translateY(8px) scale(.98)" },
          { opacity: 1, transform: "none" },
        ],
        { duration: SPRING_SNAPPY.duration, easing: SPRING_SNAPPY.easing },
      );
    }
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    }
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [open, onClose]);

  if (!open) return null;

  const selectedCue = cues.find((c) => c.id === selectedCueId) ?? null;
  const selectedSound = selectedCue ? resolveCue(cues, selectedCue) : null;
  const duckCues = cues.filter((c) => !c.shortcutOf && c.duckOthers);
  const loopCues = cues.filter((c) => !c.shortcutOf && c.loop);
  const failedCues = cues.filter((c) => {
    const sound = resolveCue(cues, c);
    return missingCueIds.includes(sound.id);
  });

  function toggleValue(key: FeatKey): boolean {
    if (key === "kb") return keyboardMode;
    if (key === "env") return volumeEnvelopeEnabled;
    if (key === "ref") return refEnabled;
    if (key === "script") return !scriptHidden;
    return false;
  }

  function handleToggle(key: FeatKey) {
    if (key === "kb") setKeyboardMode(!keyboardMode);
    else if (key === "env") setVolumeEnvelopeEnabled(!volumeEnvelopeEnabled);
    else if (key === "ref") setRefEnabled(!refEnabled);
    else if (key === "script") setScriptHidden(!scriptHidden);
  }

  function adjustDuckDb(cue: Cue, delta: number) {
    const next = Math.max(-60, Math.min(0, Math.round(cue.duckAmountDb + delta)));
    if (next !== cue.duckAmountDb) updateCue(cue.id, { duckAmountDb: next });
  }

  async function handleCheckUpdates() {
    if (!isTauri || checkingUpdate) return;
    setCheckingUpdate(true);
    try {
      await checkForUpdates();
      if (!useAppStore.getState().availableUpdate) {
        setStatusNotice("最新バージョンを使用しています");
      }
    } finally {
      setCheckingUpdate(false);
    }
  }

  function renderBody(key: FeatKey) {
    if (key === "kb") {
      return (
        <>
          <p className="prep-feat-note">
            本番モードで、パッドのクリックの代わりにキーボードで直接キューを鳴らせます。画面にはキー配置そのままの一覧が表示されます。
          </p>
          <div className="prep-keys-rows" aria-label="割り当てキーの配列">
            {KEY_ROWS.map((row, ri) => (
              <div className="prep-keys-row" key={ri}>
                {row.map((k) => (
                  <i key={k.code}>{k.label}</i>
                ))}
              </div>
            ))}
          </div>
        </>
      );
    }

    if (key === "env") {
      return (
        <>
          <p className="prep-feat-note">
            キューごとに「この時刻にこの音量」という変化を置けるようになります。オフにしても設定済みの変化はそのまま鳴ります。
          </p>
          <svg
            className="prep-demo"
            viewBox="0 0 216 40"
            role="img"
            aria-label="波形の上に点を置いて音量を下げる"
          >
            <path d="M0 6h62l26 24h128" fill="none" stroke="currentColor" strokeWidth="2" />
            <circle cx="62" cy="6" r="3" fill="currentColor" />
            <circle cx="88" cy="30" r="3" fill="currentColor" />
          </svg>
          {volumeEnvelopeEnabled && selectedCue && !selectedCue.shortcutOf && (
            <div className="prep-pack-actions">
              <button
                type="button"
                className="prep-btn fill"
                onClick={() => {
                  openVolumePoints(selectedCue.id);
                  onClose();
                }}
              >
                {selectedCue.volumePoints.length > 0
                  ? `「${cueDisplayName(selectedCue, selectedCue)}」の音量変化（${selectedCue.volumePoints.length} 点）`
                  : `「${cueDisplayName(selectedCue, selectedCue)}」の音量変化を指定`}
              </button>
            </div>
          )}
        </>
      );
    }

    if (key === "script") {
      const pct = Math.max(0, Math.min(100, ((scriptBrightness - 50) / 50) * 100));
      const updateBrightness = (el: HTMLSpanElement, clientX: number) => {
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0) return;
        const p = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
        setScriptBrightness(Math.round(50 + p * 50));
      };
      return (
        <>
          <div className="prep-li">
            <span className="prep-li-name">本番の台本の明るさ</span>
            <span
              className="prep-track prep-shelf-track"
              role="slider"
              tabIndex={0}
              aria-label="本番の台本の明るさ"
              aria-valuemin={50}
              aria-valuemax={100}
              aria-valuenow={Math.round(scriptBrightness)}
              onPointerDown={(e) => {
                if (e.button !== 0 || !e.isPrimary) return;
                e.preventDefault();
                const el = e.currentTarget;
                el.setPointerCapture(e.pointerId);
                updateBrightness(el, e.clientX);
                const onMove = (ev: PointerEvent) => updateBrightness(el, ev.clientX);
                const onEnd = () => {
                  el.removeEventListener("pointermove", onMove);
                  el.removeEventListener("lostpointercapture", onEnd);
                };
                el.addEventListener("pointermove", onMove);
                el.addEventListener("lostpointercapture", onEnd);
              }}
              onKeyDown={(e) => {
                if (e.key === "ArrowLeft" || e.key === "ArrowDown") {
                  e.preventDefault();
                  setScriptBrightness(scriptBrightness - 5);
                } else if (e.key === "ArrowRight" || e.key === "ArrowUp") {
                  e.preventDefault();
                  setScriptBrightness(scriptBrightness + 5);
                }
              }}
            >
              <b />
              <i style={{ width: `${pct}%` }} />
              <u style={{ left: `${pct}%` }} />
            </span>
            <span className="prep-li-v num">{Math.round(scriptBrightness)}%</span>
          </div>
          <p className="prep-feat-note">
            本番の台本の明るさ（50〜100%）と、準備画面で台本を閉じた状態はこの PC の設定に保存されます。
          </p>
        </>
      );
    }

    if (key === "duck") {
      return (
        <>
          {duckCues.map((c) => (
            <div className="prep-li" key={c.id}>
              <span className="prep-li-name">{cueDisplayName(c, c)}</span>
              <span className="prep-li-v">
                <span className="prep-step">
                  <span>{c.duckAmountDb === 0 ? "0" : `−${Math.abs(c.duckAmountDb)}`} dB</span>
                  <span className="prep-step-keys">
                    <button
                      type="button"
                      aria-label="下げ幅を強める"
                      disabled={c.duckAmountDb <= -60}
                      onClick={() => adjustDuckDb(c, -1)}
                    >
                      <PmIcon name="minus" />
                    </button>
                    <button
                      type="button"
                      aria-label="下げ幅を弱める"
                      disabled={c.duckAmountDb >= 0}
                      onClick={() => adjustDuckDb(c, 1)}
                    >
                      <PmIcon name="plus" />
                    </button>
                  </span>
                </span>
              </span>
            </div>
          ))}
          {duckCues.length === 0 && (
            <p className="prep-feat-note">
              音を選んで右の編集欄で「{DUCK_LABEL}」をオンにすると、ここで下げ幅を調整できます。
            </p>
          )}
        </>
      );
    }

    if (key === "loopr") {
      if (loopCues.length === 0) {
        return (
          <p className="prep-feat-note">
            「繰り返す」がオンの音はまだありません。右の編集欄で「繰り返す」をオンにすると一覧に出ます。
          </p>
        );
      }
      return (
        <>
          {loopCues.map((c) => {
            const hasSub = c.loopRangeInSec > 0 || c.loopRangeOutSec > 0;
            const rangeText = hasSub
              ? `${formatClock(c.loopRangeInSec)} – ${formatClock(c.loopRangeOutSec || c.duration)}`
              : "全体";
            return (
              <button
                type="button"
                className="prep-li prep-li-btn"
                key={c.id}
                onClick={() => {
                  openLoopRangeEditor(c.id);
                  onClose();
                }}
              >
                <span className="prep-li-name">{cueDisplayName(c, c)}</span>
                <span className="prep-li-v">
                  {rangeText} <PrepIcon name="chev" />
                </span>
              </button>
            );
          })}
        </>
      );
    }

    if (key === "ref") {
      return (
        <div className="prep-li">
          <span className="prep-li-name">
            {selectedCue && selectedSound ? cueDisplayName(selectedCue, selectedSound) : "音を選んでください"}
          </span>
          <span className="prep-li-v">
            <button
              type="button"
              className="prep-btn fill"
              disabled={!selectedCue}
              onClick={() => {
                if (!selectedCue) return;
                addShortcutCue(selectedCue.id);
                onClose();
              }}
            >
              下にもう一度置く
            </button>
          </span>
        </div>
      );
    }

    // pack: export sheet with audio + list failing cues
    return (
      <>
        {failedCues.map((c) => {
          const sound = resolveCue(cues, c);
          return (
            <div className="prep-li" key={c.id}>
              <span className="prep-error-mark" aria-label="鳴らせない音">
                <PrepIcon name="err" />
              </span>
              <span className="prep-li-name">{cueDisplayName(c, sound)}</span>
              <span className="prep-li-v">
                <button
                  type="button"
                  className="prep-btn fill"
                  onClick={() => {
                    onJumpToCue(c.id);
                    onClose();
                  }}
                >
                  その音へ
                </button>
              </span>
            </div>
          );
        })}
        <div className="prep-pack-actions">
          <button
            type="button"
            className="prep-btn fill"
            disabled={!isTauri || cues.length === 0}
            data-tip={!isTauri ? "デスクトップ版で書き出せます" : "キューシートと音源をまとめてフォルダへ書き出す"}
            onClick={() => {
              onClose();
              void exportSheetWithAudio();
            }}
          >
            書き出し先を選ぶ…
          </button>
        </div>
      </>
    );
  }

  return (
    <div
      className="prep-veil"
      ref={veilRef}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="prep-sheet"
        ref={sheetRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="shelf-title"
      >
        <h2 id="shelf-title">
          機能
          <button type="button" className="prep-btn" onClick={onClose}>
            閉じる
          </button>
        </h2>

        <div className="prep-look-row">
          <span>ダークモード</span>
          <SwitchControl
            checked={darkMode}
            label="ダークモード"
            onToggle={() => setDarkMode(!darkMode)}
          />
        </div>

        <div className="prep-featgroup">
          {FEATS.map(({ key, name, hasToggle }) => {
            const isOpen = expanded === key;
            return (
              <div className="prep-feat" key={key}>
                <div className="prep-f1">
                  <button
                    type="button"
                    className={`prep-feat-toggle${hasToggle ? " has-switch" : ""}`}
                    aria-expanded={isOpen}
                    aria-controls={`prep-feat-${key}`}
                    onClick={() => setExpanded(isOpen ? null : key)}
                  >
                    <svg
                      className="prep-pic"
                      viewBox="0 0 80 44"
                      aria-hidden="true"
                      dangerouslySetInnerHTML={{ __html: PICS[key] }}
                    />
                    <span className="prep-tx2">{name}</span>
                    <PrepIcon name="chev" className="prep-chv" />
                  </button>
                  {hasToggle && (
                    <SwitchControl
                      checked={toggleValue(key)}
                      label={name}
                      onToggle={() => handleToggle(key)}
                    />
                  )}
                </div>
                {isOpen && (
                  <div className="prep-feat-body" id={`prep-feat-${key}`}>
                    {renderBody(key)}
                  </div>
                )}
              </div>
            );
          })}
        </div>

        <div className="prep-shelf-foot">
          <div className="prep-shelf-links">
            <button
              type="button"
              className="prep-shelf-row-btn"
              disabled={!isTauri}
              onClick={() => {
                openAudioLogEntry();
                onClose();
              }}
            >
              <span>読み込みの記録を開く</span>
              <PrepIcon name="chev" />
            </button>
            {availableUpdate ? (
              <button
                type="button"
                className="prep-shelf-row-btn accent"
                disabled={updateInstalling}
                onClick={() => {
                  onClose();
                  void installUpdate();
                }}
              >
                <span>
                  {updateInstalling
                    ? "更新をダウンロード中…"
                    : `新しいバージョン ${availableUpdate.version} を適用`}
                </span>
                <PrepIcon name="chev" />
              </button>
            ) : (
              <button
                type="button"
                className="prep-shelf-row-btn"
                disabled={!isTauri || checkingUpdate}
                onClick={() => void handleCheckUpdates()}
              >
                <span>{checkingUpdate ? "更新を確認中…" : "アプリの更新を確認"}</span>
                <PrepIcon name="chev" />
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
