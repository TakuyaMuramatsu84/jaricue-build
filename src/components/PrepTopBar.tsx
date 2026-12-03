import { useCallback, useEffect, useRef, useState } from "react";
import { useAppStore } from "../store";
import { isTauri } from "../platform";
import { loadSettings, saveSettings } from "../session";
import { dbToSliderPos, formatDb, sliderPosToDb } from "../format";
import { FeatureShelf, openAudioLogEntry } from "./FeatureShelf";
import { PrepIcon, SPRING_SNAPPY, prefersReducedMotion } from "./prepIcons";

const MASTER_MAX_SLIDER_POS = dbToSliderPos(12);

function masterDbToPct(db: number): number {
  const pos = dbToSliderPos(Math.max(-60, Math.min(12, db)));
  return Math.max(0, Math.min(100, (pos / MASTER_MAX_SLIDER_POS) * 100));
}

function pctToMasterDb(pct: number): number {
  const clamped = Math.max(0, Math.min(1, pct));
  return Math.max(-60, Math.min(12, sliderPosToDb(clamped * MASTER_MAX_SLIDER_POS)));
}

/** Pointer-captured master volume track (no native <input type="range">). */
function MasterVolumeSlider() {
  const masterVolumeDb = useAppStore((s) => s.masterVolumeDb);
  const setMasterVolumeDb = useAppStore((s) => s.setMasterVolumeDb);
  const trackRef = useRef<HTMLSpanElement>(null);
  const draggingIdRef = useRef<number | null>(null);

  const pct = masterDbToPct(masterVolumeDb);

  function updateFromClientX(clientX: number) {
    const el = trackRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) return;
    const p = (clientX - rect.left) / rect.width;
    setMasterVolumeDb(pctToMasterDb(p));
  }

  return (
    <span
      className="prep-vol"
      data-tip={`全体の音量（${formatDb(masterVolumeDb)} dB・ダブルクリックで 0 dB）`}
    >
      <PrepIcon name="spk" />
      <span
        ref={trackRef}
        className="prep-track"
        role="slider"
        tabIndex={0}
        aria-label="全体の音量"
        aria-valuemin={-60}
        aria-valuemax={12}
        aria-valuenow={masterVolumeDb}
        aria-valuetext={`${formatDb(masterVolumeDb)} dB`}
        onPointerDown={(e) => {
          if (e.button !== 0 || !e.isPrimary) return;
          e.preventDefault();
          draggingIdRef.current = e.pointerId;
          e.currentTarget.setPointerCapture(e.pointerId);
          updateFromClientX(e.clientX);
        }}
        onPointerMove={(e) => {
          if (draggingIdRef.current !== e.pointerId) return;
          updateFromClientX(e.clientX);
        }}
        onPointerUp={(e) => {
          if (draggingIdRef.current !== e.pointerId) return;
          draggingIdRef.current = null;
          updateFromClientX(e.clientX);
        }}
        onPointerCancel={(e) => {
          if (draggingIdRef.current === e.pointerId) draggingIdRef.current = null;
        }}
        onDoubleClick={() => setMasterVolumeDb(0)}
        onKeyDown={(e) => {
          if (e.key === "ArrowLeft" || e.key === "ArrowDown") {
            e.preventDefault();
            setMasterVolumeDb(masterVolumeDb - 1);
          } else if (e.key === "ArrowRight" || e.key === "ArrowUp") {
            e.preventDefault();
            setMasterVolumeDb(masterVolumeDb + 1);
          } else if (e.key === "Home") {
            e.preventDefault();
            setMasterVolumeDb(-60);
          } else if (e.key === "End") {
            e.preventDefault();
            setMasterVolumeDb(12);
          }
        }}
      >
        <b />
        <i style={{ width: `${pct}%` }} />
        <u style={{ left: `${pct}%` }} />
      </span>
    </span>
  );
}

function SheetMenuPopover({ open, onClose }: { open: boolean; onClose: () => void }) {
  const cues = useAppStore((s) => s.cues);
  const newSheet = useAppStore((s) => s.newSheet);
  const openSheet = useAppStore((s) => s.openSheet);
  const saveSheet = useAppStore((s) => s.saveSheet);
  const exportSheetWithAudio = useAppStore((s) => s.exportSheetWithAudio);
  const veilRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    if (!prefersReducedMotion()) {
      veilRef.current?.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 180 });
      menuRef.current?.animate(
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

  return (
    <div
      className="prep-veil"
      ref={veilRef}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="prep-menu" ref={menuRef} role="dialog" aria-modal="true" aria-label="公演">
        <button
          type="button"
          onClick={() => {
            newSheet();
            onClose();
          }}
        >
          新しく作る<kbd>Ctrl+N</kbd>
        </button>
        <button
          type="button"
          disabled={!isTauri}
          onClick={() => {
            onClose();
            void openSheet();
          }}
        >
          開く…<kbd>Ctrl+O</kbd>
        </button>
        <hr />
        <button
          type="button"
          onClick={() => {
            onClose();
            void saveSheet(false);
          }}
        >
          保存<kbd>Ctrl+S</kbd>
        </button>
        <button
          type="button"
          onClick={() => {
            onClose();
            void saveSheet(true);
          }}
        >
          別の名前で保存…<kbd>Ctrl+Shift+S</kbd>
        </button>
        <hr />
        <button
          type="button"
          disabled={!isTauri || cues.length === 0}
          onClick={() => {
            onClose();
            void exportSheetWithAudio();
          }}
        >
          音源ごと書き出す…
        </button>
        <button
          type="button"
          disabled={cues.length === 0}
          onClick={() => {
            const all = useAppStore.getState().cues.map((c) => c.id);
            useAppStore.setState({
              selectedCueIds: all,
              selectedCueId: all.length > 0 ? all[all.length - 1] : null,
            });
            onClose();
          }}
        >
          すべて選択<kbd>Ctrl+A</kbd>
        </button>
        <hr />
        <button
          type="button"
          disabled={!isTauri}
          onClick={() => {
            openAudioLogEntry();
            onClose();
          }}
        >
          読み込みの記録を開く
        </button>
      </div>
    </div>
  );
}

function HelpDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const veilRef = useRef<HTMLDivElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    if (!prefersReducedMotion()) {
      veilRef.current?.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 200 });
      dialogRef.current?.animate(
        [
          { opacity: 0, transform: "translate(-50%,-50%) translateY(8px) scale(.98)" },
          { opacity: 1, transform: "translate(-50%,-50%)" },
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

  return (
    <div
      className="prep-veil dim"
      ref={veilRef}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="prep-first"
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="prep-first-title"
      >
        <h1 id="prep-first-title">JariCue の使い方</h1>
        <h3>本番の前に</h3>
        <ul>
          <li className="prep-stp">
            <svg viewBox="0 0 160 90" aria-hidden="true">
              <rect x="18" y="52" width="124" height="28" fill="none" stroke="var(--prep-muted)" strokeWidth="1.5" />
              <rect x="62" y="8" width="36" height="46" rx="2" fill="#3a3a3c" />
              <text x="80" y="38" fontSize="24" fill="#fff" textAnchor="middle">
                ♪
              </text>
              <path d="M80 58v13M74 65l6 6 6-6" stroke="currentColor" strokeWidth="2.5" fill="none" />
            </svg>
            音のファイルを落とす
          </li>
          <li className="prep-stp">
            <svg viewBox="0 0 160 90" aria-hidden="true">
              <rect x="18" y="13" width="104" height="13" rx="2" fill="var(--help-bar)" />
              <circle cx="18" cy="34" r="2.5" fill="var(--prep-on-blue)" />
              <path d="M18 34h104" stroke="var(--prep-on-blue)" strokeWidth="2.4" strokeLinecap="round" />
              <rect x="18" y="42" width="104" height="13" rx="2" fill="var(--help-bar)" />
              <rect x="26" y="61" width="104" height="15" rx="2" fill="#3a3a3c" />
              <path
                d="M33 65.5h8M33 68.5h8M33 71.5h8"
                stroke="#fff"
                strokeWidth="1.4"
                strokeLinecap="round"
              />
              <path
                d="M134 68 C147 68 147 34 129 34"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.2"
                strokeLinecap="round"
              />
              <path
                d="M135 29 L129 34 L135 39"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.2"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
            ドラッグで並べ替える
          </li>
          <li className="prep-stp">
            <svg viewBox="0 0 160 90" aria-hidden="true">
              <rect x="20" y="8" width="120" height="11" rx="2" fill="var(--help-bar)" />
              <rect x="20" y="23" width="120" height="11" rx="2" fill="var(--help-bar)" />
              <path d="M16 45h128" stroke="currentColor" strokeWidth="2" />
              <text x="80" y="56" fontSize="9" fill="currentColor" textAnchor="middle">
                次のページ
              </text>
              <rect x="20" y="62" width="120" height="11" rx="2" fill="var(--help-bar)" />
              <rect x="20" y="76" width="120" height="11" rx="2" fill="var(--help-bar)" />
            </svg>
            場面の切れ目で区切る
          </li>
          <li className="prep-stp">
            <svg viewBox="0 0 160 90" aria-hidden="true">
              <rect x="14" y="14" width="40" height="26" rx="2" fill="var(--help-bar)" />
              <path d="M24 33h20v-13z" fill="currentColor" />
              <rect x="60" y="14" width="40" height="26" rx="2" fill="#3a3a3c" />
              <path d="M72 20v14l13-7z" fill="#fff" />
              <rect x="106" y="14" width="40" height="26" rx="2" fill="var(--help-bar)" />
              <text x="126" y="32" fontSize="16" fill="currentColor" textAnchor="middle">
                ⇄
              </text>
              <path d="M14 72L50 52H104L146 72Z" fill="#8a8a8a" />
            </svg>
            鳴り方を決める
          </li>
          <li className="prep-stp">
            <svg viewBox="0 0 160 90" aria-hidden="true">
              <path d="M20 66 L60 24 H100 L140 66 Z" fill="var(--help-bar)" />
              <path d="M20 66 L60 24 V66 Z" fill="var(--help-cap)" />
              <path d="M100 24 L140 66 H100 Z" fill="var(--help-cap)" />
              <path
                d="M60 24 V66 M100 24 V66"
                stroke="var(--prep-muted)"
                strokeWidth="1.2"
                strokeDasharray="3 3"
              />
              <path d="M14 66 H146" stroke="var(--prep-muted)" strokeWidth="1.5" />
              <path
                d="M20 66 L60 24 H100 L140 66"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.4"
                strokeLinejoin="round"
                strokeLinecap="round"
              />
              <circle cx="60" cy="24" r="4.2" fill="var(--prep-on-blue)" />
              <circle cx="100" cy="24" r="4.2" fill="var(--prep-on-blue)" />
              <path
                d="M22 77 H58 M26 73 L22 77 L26 81 M54 73 L58 77 L54 81"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
              <path
                d="M102 77 H138 M106 73 L102 77 L106 81 M134 73 L138 77 L134 81"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
            フェードの長さを決める
          </li>
          <li className="prep-stp">
            <svg viewBox="0 0 160 90" aria-hidden="true">
              <rect x="24" y="28" width="112" height="36" rx="18" fill="var(--prep-on-blue)" />
              <text x="80" y="51" fontSize="12" fill="#fff" textAnchor="middle">
                本番を始める
              </text>
            </svg>
            保存して始める
          </li>
        </ul>

        <h3>本番の間</h3>
        <ul className="p3">
          <li className="prep-stp">
            <svg viewBox="0 0 160 90" aria-hidden="true">
              {Array.from({ length: 8 }, (_, i) => (
                <rect
                  key={i}
                  x={16 + (i % 4) * 33}
                  y={14 + Math.floor(i / 4) * 33}
                  width="29"
                  height="29"
                  rx="2"
                  fill={i === 5 ? "var(--prep-on-blue)" : "var(--help-bar)"}
                />
              ))}
              <path
                d="M60 56l0 24 6-6 5 10 6-3-5-10 9 0z"
                fill="#fff"
                stroke="#000"
                strokeWidth="1.5"
              />
            </svg>
            パッドを押すと鳴る
          </li>
          <li className="prep-stp">
            <svg viewBox="0 0 160 90" aria-hidden="true">
              <rect x="46" y="20" width="68" height="52" rx="3" fill="var(--help-bar)" />
              <rect x="51" y="23" width="58" height="42" rx="3" fill="var(--help-cap)" />
              <text x="80" y="51" fontSize="20" fill="currentColor" textAnchor="middle">
                Esc
              </text>
            </svg>
            Esc で全部の音が止まる
          </li>
          <li className="prep-stp">
            <svg viewBox="0 0 160 90" aria-hidden="true">
              <rect x="30" y="28" width="100" height="36" rx="3" fill="var(--help-bar)" />
              <rect x="30" y="28" width="58" height="36" rx="3" fill="var(--help-cap)" />
              <path
                d="M52 37h-7v18h7M58 41l6 5-6 5M64 46H50"
                stroke="currentColor"
                strokeWidth="2.4"
                fill="none"
              />
              <text x="95" y="51" fontSize="13" fill="currentColor" textAnchor="middle">
                終了
              </text>
            </svg>
            「終了」は 1 秒押し続ける
          </li>
        </ul>

        <div className="prep-first-foot">
          <button type="button" className="prep-btn begin" onClick={onClose}>
            閉じる
          </button>
          <button
            type="button"
            className="prep-btn reading-log"
            disabled={!isTauri}
            onClick={() => {
              openAudioLogEntry();
              onClose();
            }}
          >
            読み込みの記録を開く
          </button>
        </div>
      </div>
    </div>
  );
}

interface PrepTopBarProps {
  onJumpToCue: (cueId: string) => void;
}

export function PrepTopBar({ onJumpToCue }: PrepTopBarProps) {
  const sheetName = useAppStore((s) => s.sheetName);
  const dirty = useAppStore((s) => s.dirty);
  const undoCount = useAppStore((s) => s.undoStack.length);
  const redoCount = useAppStore((s) => s.redoStack.length);
  const undo = useAppStore((s) => s.undo);
  const redo = useAppStore((s) => s.redo);
  const cues = useAppStore((s) => s.cues);
  const missingCueIds = useAppStore((s) => s.missingCueIds);
  const reloadingCues = useAppStore((s) => s.reloadingCues);
  const reloadFailedCues = useAppStore((s) => s.reloadFailedCues);
  const requestShow = useAppStore((s) => s.requestShow);
  const settingsOpen = useAppStore((s) => s.settingsOpen);
  const setSettingsOpen = useAppStore((s) => s.setSettingsOpen);
  const scriptHidden = useAppStore((s) => s.scriptHidden);
  const setScriptHidden = useAppStore((s) => s.setScriptHidden);

  const [overlay, setOverlay] = useState<"menu" | "shelf" | "help" | null>(() => {
    if (useAppStore.getState().mode !== "edit") return null;
    return loadSettings()?.introSeen === true ? null : "help";
  });

  // Keep store's `settingsOpen` synchronized so legacy triggers also open the shelf.
  useEffect(() => {
    if (settingsOpen) setOverlay("shelf");
  }, [settingsOpen]);

  const closeOverlay = useCallback(() => {
    setOverlay(null);
    if (useAppStore.getState().settingsOpen) setSettingsOpen(false);
  }, [setSettingsOpen]);

  const closeHelp = useCallback(() => {
    if (loadSettings()?.introSeen !== true) {
      saveSettings({ introSeen: true });
    }
    setOverlay(null);
  }, []);

  function toggleShelf() {
    if (overlay === "shelf") {
      closeOverlay();
    } else {
      setOverlay("shelf");
    }
  }

  const badCount = missingCueIds.length;

  function handleJumpToFirstBad() {
    const bad = cues.find((c) => missingCueIds.includes(c.shortcutOf || c.id));
    if (bad) onJumpToCue(bad.id);
  }

  return (
    <>
      <header className="prep-bar">
        <button
          type="button"
          className="prep-btn title"
          aria-expanded={overlay === "menu"}
          onClick={() => setOverlay(overlay === "menu" ? null : "menu")}
        >
          <span className="prep-title-text">{sheetName}</span>
          <PrepIcon name="down2" />
        </button>
        {dirty && <span className="prep-dot" data-tip="保存していない変更があります" />}

        <span className="prep-grp">
          <button
            type="button"
            className="prep-btn"
            disabled={undoCount === 0}
            data-tip="元に戻す（Ctrl+Z）"
            aria-label="元に戻す"
            onClick={undo}
          >
            <PrepIcon name="undo" />
          </button>
          <button
            type="button"
            className="prep-btn"
            disabled={redoCount === 0}
            data-tip="やり直す（Ctrl+Shift+Z）"
            aria-label="やり直す"
            onClick={redo}
          >
            <PrepIcon name="redo" />
          </button>
        </span>

        <span className="prep-sp1" />

        {badCount > 0 && (
          <>
            <button
              type="button"
              className="prep-btn alert"
              data-tip={`鳴らせない音 ${badCount} 件（押すと該当の音へ移動）`}
              aria-label={`鳴らせない音 ${badCount} 件`}
              onClick={handleJumpToFirstBad}
            >
              <PrepIcon name="err" />
              {badCount}
            </button>
            <button
              type="button"
              className="prep-btn ico"
              disabled={reloadingCues}
              data-tip="エラーの音源を再読み込み"
              aria-label="再読み込み"
              onClick={() => void reloadFailedCues()}
            >
              <PrepIcon name="reload" className={reloadingCues ? "prep-spin" : undefined} />
            </button>
          </>
        )}

        <button
          type="button"
          className={`prep-btn scriptbtn${!scriptHidden ? " on" : ""}`}
          aria-pressed={!scriptHidden}
          data-tip={scriptHidden ? "台本の欄を出す" : "台本の欄を閉じる"}
          onClick={() => setScriptHidden(!scriptHidden)}
        >
          <PrepIcon name="doc" />
          <span>台本</span>
        </button>

        <button
          type="button"
          className={`prep-btn ico shelfbtn${overlay === "shelf" ? " on" : ""}`}
          aria-expanded={overlay === "shelf"}
          data-tip="機能"
          aria-label="機能"
          onClick={toggleShelf}
        >
          <PrepIcon name="shelf" />
        </button>

        <MasterVolumeSlider />

        <button
          type="button"
          className="prep-btn helpbtn"
          data-tip="使い方"
          aria-label="使い方"
          onClick={() => {
            if (overlay === "help") closeHelp();
            else setOverlay("help");
          }}
        >
          <PrepIcon name="help" />
        </button>

        <button type="button" className="prep-btn go" onClick={requestShow}>
          <PrepIcon name="play" />
          <span>本番を始める</span>
        </button>
      </header>

      <SheetMenuPopover open={overlay === "menu"} onClose={closeOverlay} />
      <FeatureShelf
        open={overlay === "shelf"}
        onClose={closeOverlay}
        onJumpToCue={onJumpToCue}
      />
      <HelpDialog open={overlay === "help"} onClose={closeHelp} />
    </>
  );
}
