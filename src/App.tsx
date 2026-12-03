import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { PrepTopBar } from "./components/PrepTopBar";
import { PrepTooltip } from "./components/PrepTooltip";
import { PrepScriptPane } from "./components/PrepScriptPane";
import { StatusBar } from "./components/StatusBar";
import { CueGrid } from "./components/CueGrid";
import { Inspector } from "./components/Inspector";
import { PadGrid } from "./components/PadGrid";
import { KeyboardModeView } from "./components/KeyboardModeView";
import { WaveformEditor } from "./components/WaveformEditor";
import { LoopRangeEditor } from "./components/LoopRangeEditor";
import { VolumePointsEditor } from "./components/VolumePointsEditor";
import { UpdateBanner } from "./components/UpdateBanner";
import { flushRecoverySession, useAppStore } from "./store";
import { isTauri, onFileDrop, registerCloseGuard } from "./platform";
import { ScriptAskDialog } from "./components/ScriptAskDialog";
import "./App.css";

const DEFAULT_SPLIT_A = 55;
const DEFAULT_SPLIT_C = 40;
const SPLIT_A_KEY = "jaricue-prep-split-a";
const SPLIT_C_KEY = "jaricue-prep-split-c";

function loadSplit(key: string, min: number, max: number, fallback: number): number {
  try {
    const raw = Number(localStorage.getItem(key));
    if (Number.isFinite(raw) && raw >= min && raw <= max) return raw;
  } catch {
    // ignore storage errors
  }
  return fallback;
}

function saveSplit(key: string, pct: number): void {
  try {
    localStorage.setItem(key, String(pct));
  } catch {
    // ignore storage errors
  }
}

function App() {
  const mode = useAppStore((s) => s.mode);
  const darkMode = useAppStore((s) => s.darkMode);
  const keyboardMode = useAppStore((s) => s.keyboardMode);
  const scriptHidden = useAppStore((s) => s.scriptHidden);
  const waveformCueId = useAppStore((s) => s.waveformCueId);
  const openWaveform = useAppStore((s) => s.openWaveform);
  const loopRangeCueId = useAppStore((s) => s.loopRangeCueId);
  const openLoopRangeEditor = useAppStore((s) => s.openLoopRangeEditor);
  const volumePointsCueId = useAppStore((s) => s.volumePointsCueId);
  const openVolumePoints = useAppStore((s) => s.openVolumePoints);
  const selectedCueId = useAppStore((s) => s.selectedCueId);
  const selectedCueIds = useAppStore((s) => s.selectedCueIds);
  const selectCue = useAppStore((s) => s.selectCue);
  const duplicateCues = useAppStore((s) => s.duplicateCues);
  const removeSelectedCues = useAppStore((s) => s.removeSelectedCues);
  const seedDemoData = useAppStore((s) => s.seedDemoData);
  const restoreSession = useAppStore((s) => s.restoreSession);

  const [splitA, setSplitA] = useState<number>(() => loadSplit(SPLIT_A_KEY, 30, 68, DEFAULT_SPLIT_A));
  const [splitC, setSplitC] = useState<number>(() => loadSplit(SPLIT_C_KEY, 25, 60, DEFAULT_SPLIT_C));
  const [revealRequest, setRevealRequest] = useState<{ cueId: string; nonce: number } | null>(null);
  const splitDragIdRef = useRef<number | null>(null);
  const mainRef = useRef<HTMLDivElement>(null);

  // Sync theme attribute on <html> for both prep and show screens.
  useLayoutEffect(() => {
    document.documentElement.dataset.theme = darkMode ? "dark" : "light";
  }, [darkMode]);

  useEffect(() => {
    // Recover an interrupted session first; only fall back to demo content.
    restoreSession().then((restored) => {
      if (!restored) seedDemoData();
    });
  }, [restoreSession, seedDemoData]);

  useEffect(() => registerCloseGuard(() => useAppStore.getState().dirty, flushRecoverySession), []);

  // Once per launch, quietly — a failed check (no network, host unreachable)
  // should never interrupt getting the sheet ready.
  useEffect(() => {
    useAppStore.getState().checkForUpdates();
  }, []);

  // A PDF dropped anywhere on the prep screen becomes the script (desktop: native
  // paths; browser dev mode: the File itself). Audio drops stay with the cue list.
  const [pdfOver, setPdfOver] = useState(false);
  useEffect(() => {
    const isPdf = (p: string) => p.toLowerCase().endsWith(".pdf");
    let dispose: (() => void) | undefined;
    let alive = true;
    if (isTauri) {
      void onFileDrop(
        (paths) => {
          setPdfOver(false);
          const pdf = paths.find(isPdf);
          if (pdf && useAppStore.getState().mode === "edit") void useAppStore.getState().attachScript(pdf);
        },
        (over, paths) => {
          if (!over) setPdfOver(false);
          else if (paths) setPdfOver(paths.some(isPdf));
        },
      ).then((fn) => {
        if (alive) dispose = fn;
        else fn();
      });
      return () => {
        alive = false;
        dispose?.();
      };
    }
    const hasPdf = (e: DragEvent) =>
      Array.from(e.dataTransfer?.items ?? []).some((item) => item.kind === "file" && item.type === "application/pdf");
    function onDragOver(e: DragEvent) {
      if (useAppStore.getState().mode !== "edit" || !hasPdf(e)) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
      setPdfOver(true);
    }
    function onDragLeave(e: DragEvent) {
      if (!e.relatedTarget) setPdfOver(false);
    }
    function onDrop(e: DragEvent) {
      setPdfOver(false);
      const file = Array.from(e.dataTransfer?.files ?? []).find((f) => isPdf(f.name));
      if (!file || useAppStore.getState().mode !== "edit") return;
      e.preventDefault();
      e.stopPropagation();
      void useAppStore.getState().attachScript(file.name, file);
    }
    window.addEventListener("dragover", onDragOver);
    window.addEventListener("dragleave", onDragLeave);
    window.addEventListener("drop", onDrop, true);
    return () => {
      window.removeEventListener("dragover", onDragOver);
      window.removeEventListener("dragleave", onDragLeave);
      window.removeEventListener("drop", onDrop, true);
    };
  }, []);

  const handleJumpToCue = useCallback(
    (cueId: string) => {
      selectCue(cueId, "replace");
      setRevealRequest((prev) => ({ cueId, nonce: (prev?.nonce ?? 0) + 1 }));
    },
    [selectCue],
  );

  function handleDuplicateSelected() {
    const { selectedCueIds: ids, selectedCueId: current } = useAppStore.getState();
    const chosen = ids.length > 0 ? ids : current ? [current] : [];
    duplicateCues(chosen);
  }

  function updateSplitFromClientX(clientX: number, withScript: boolean) {
    const rect = mainRef.current?.getBoundingClientRect();
    const width = rect?.width || window.innerWidth;
    const left = rect?.left ?? 0;
    const raw = ((clientX - left) / width) * 100;
    if (withScript) {
      const pct = Math.max(25, Math.min(60, raw));
      setSplitC(pct);
      return pct;
    }
    const pct = Math.max(30, Math.min(68, raw));
    setSplitA(pct);
    return pct;
  }

  // デスクトップ版はタッチパッドのつまみを台本に届けるため WebView2 の拡大を有効にしている
  // （tauri.conf.json の zoomHotkeysEnabled。切るとつまみがページに届かない）。
  // そのぶん画面全体が拡大しないよう、Ctrl＋ホイール／つまみと Ctrl＋＋／－／0 をここで止める。
  // 台本の欄は自分の wheel で先に受けて台本だけを拡大する。
  useEffect(() => {
    function onWheel(e: WheelEvent) {
      if (e.ctrlKey) e.preventDefault();
    }
    function onZoomKey(e: KeyboardEvent) {
      if (!(e.ctrlKey || e.metaKey)) return;
      if (["Equal", "Minus", "Semicolon", "Digit0", "NumpadAdd", "NumpadSubtract", "Numpad0"].includes(e.code)) {
        e.preventDefault();
      }
    }
    window.addEventListener("wheel", onWheel, { passive: false });
    window.addEventListener("keydown", onZoomKey);
    return () => {
      window.removeEventListener("wheel", onWheel);
      window.removeEventListener("keydown", onZoomKey);
    };
  }, []);

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      const state = useAppStore.getState();
      const target = e.target as HTMLElement | null;
      const typing = target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA");

      if (e.ctrlKey || e.metaKey) {
        switch (e.code) {
          case "Enter":
            if (e.ctrlKey && !e.repeat && !e.isComposing && state.mode === "edit" && state.selectedCueIds.length === 1) {
              e.preventDefault();
              state.togglePageBreak(state.selectedCueIds[0]);
            }
            return;
          case "KeyO":
            e.preventDefault();
            state.openSheet();
            return;
          case "KeyS":
            e.preventDefault();
            state.saveSheet(e.shiftKey);
            return;
          case "KeyN":
            e.preventDefault();
            state.newSheet();
            return;
          case "KeyA":
            if (state.mode === "edit" && !typing) {
              e.preventDefault();
              const all = state.cues.map((c) => c.id);
              useAppStore.setState({
                selectedCueIds: all,
                selectedCueId: all.length > 0 ? all[all.length - 1] : null,
              });
            }
            return;
          case "KeyD":
            if (state.mode === "edit" && !typing && state.selectedCueId) {
              e.preventDefault();
              state.duplicateCue(state.selectedCueId);
            }
            return;
          case "KeyZ":
            if (state.mode === "edit" && !typing) {
              e.preventDefault();
              if (e.shiftKey) state.redo();
              else state.undo();
            }
            return;
        }
      }

      // Delete only — Backspace is far too easy to hit by reflex (it's "go
      // back" everywhere else), and losing cues to a stray keypress is not a
      // mistake worth risking on a show file.
      if (state.mode === "edit" && !typing && e.code === "Delete") {
        e.preventDefault();
        state.removeSelectedCues();
        return;
      }

      if (e.code === "Escape") {
        if (state.waveformCueId) {
          e.preventDefault();
          state.openWaveform(null);
          return;
        }
        if (state.loopRangeCueId) {
          e.preventDefault();
          state.openLoopRangeEditor(null);
          return;
        }
      }

      if (typing) return;

      if (state.mode === "edit" && !e.altKey && (e.code === "ArrowUp" || e.code === "ArrowDown")) {
        e.preventDefault();
        state.selectRelative(e.code === "ArrowUp" ? -1 : 1);
        return;
      }

      if (e.code === "Escape") {
        // A panic-stop, not just a show-mode thing — a cue left paused during
        // rehearsal is just as stuck as one paused mid-show.
        e.preventDefault();
        if (!e.repeat) state.stopAll();
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  // Show mode is the pad and nothing else: no menu bar to wander into, no
  // sheet behind it, and no way to close the pad by accident.
  if (mode === "show") {
    return (
      <div className="app mode-show">
        {keyboardMode ? <KeyboardModeView /> : <PadGrid />}
        {waveformCueId && <WaveformEditor cueId={waveformCueId} onClose={() => openWaveform(null)} />}
        {loopRangeCueId && <LoopRangeEditor cueId={loopRangeCueId} onClose={() => openLoopRangeEditor(null)} />}
      </div>
    );
  }

  const hasSelection = selectedCueIds.length > 0 || selectedCueId !== null;
  // The script column is there by default, even before a PDF is in (it then
  // invites one). 「台本なしで使う」 hides it; a dropped PDF brings it back.
  const scriptOpen = !scriptHidden || pdfOver;

  const inspectorFrame = (
    <div className="prep-insp-frame">
      <div className="prep-insp-body">
        <Inspector />
      </div>
      {hasSelection && (
        <div className="prep-insp-actions">
          <button type="button" className="prep-btn" onClick={handleDuplicateSelected}>
            複製
          </button>
          <button type="button" className="prep-btn del" onClick={removeSelectedCues}>
            削除
          </button>
        </div>
      )}
    </div>
  );

  return (
    <div
      className={`app prep-app ${scriptOpen ? "v-c" : "v-a"} mode-${mode}`}
      style={
        {
          "--split-a": `${splitA}%`,
          "--split-c": `${splitC}%`,
        } as React.CSSProperties
      }
    >
      <PrepTopBar onJumpToCue={handleJumpToCue} />
      <UpdateBanner />

      <div className="prep-main" ref={mainRef}>
        {scriptOpen ? (
          <>
            <PrepScriptPane dropping={pdfOver} />
            <div
              className="prep-divider"
              role="separator"
              aria-orientation="vertical"
              aria-label="台本と操作欄の幅を調整"
              onPointerDown={(e) => {
                if (e.button !== 0 || !e.isPrimary) return;
                e.preventDefault();
                splitDragIdRef.current = e.pointerId;
                e.currentTarget.setPointerCapture(e.pointerId);
                document.body.style.cursor = "col-resize";
              }}
              onPointerMove={(e) => {
                if (splitDragIdRef.current !== e.pointerId) return;
                updateSplitFromClientX(e.clientX, true);
              }}
              onPointerUp={(e) => {
                if (splitDragIdRef.current !== e.pointerId) return;
                splitDragIdRef.current = null;
                document.body.style.cursor = "";
                saveSplit(SPLIT_C_KEY, updateSplitFromClientX(e.clientX, true));
              }}
              onPointerCancel={(e) => {
                if (splitDragIdRef.current !== e.pointerId) return;
                splitDragIdRef.current = null;
                document.body.style.cursor = "";
              }}
              onDoubleClick={() => {
                setSplitC(DEFAULT_SPLIT_C);
                saveSplit(SPLIT_C_KEY, DEFAULT_SPLIT_C);
              }}
            />
            <div className="prep-rcol">
              <CueGrid revealRequest={revealRequest} />
              {inspectorFrame}
            </div>
          </>
        ) : (
          <>
            <CueGrid revealRequest={revealRequest} />
            <div
              className="prep-divider"
              role="separator"
              aria-orientation="vertical"
              aria-label="一覧と編集欄の幅を調整"
              onPointerDown={(e) => {
                if (e.button !== 0 || !e.isPrimary) return;
                e.preventDefault();
                splitDragIdRef.current = e.pointerId;
                e.currentTarget.setPointerCapture(e.pointerId);
                document.body.style.cursor = "col-resize";
              }}
              onPointerMove={(e) => {
                if (splitDragIdRef.current !== e.pointerId) return;
                updateSplitFromClientX(e.clientX, false);
              }}
              onPointerUp={(e) => {
                if (splitDragIdRef.current !== e.pointerId) return;
                splitDragIdRef.current = null;
                document.body.style.cursor = "";
                saveSplit(SPLIT_A_KEY, updateSplitFromClientX(e.clientX, false));
              }}
              onPointerCancel={(e) => {
                if (splitDragIdRef.current !== e.pointerId) return;
                splitDragIdRef.current = null;
                document.body.style.cursor = "";
              }}
              onDoubleClick={() => {
                setSplitA(DEFAULT_SPLIT_A);
                saveSplit(SPLIT_A_KEY, DEFAULT_SPLIT_A);
              }}
            />
            {inspectorFrame}
          </>
        )}
      </div>

      <StatusBar />
      <PrepTooltip />
      <ScriptAskDialog />

      {waveformCueId && <WaveformEditor cueId={waveformCueId} onClose={() => openWaveform(null)} />}
      {loopRangeCueId && <LoopRangeEditor cueId={loopRangeCueId} onClose={() => openLoopRangeEditor(null)} />}
      {volumePointsCueId && (
        <VolumePointsEditor cueId={volumePointsCueId} onClose={() => openVolumePoints(null)} />
      )}
    </div>
  );
}

export default App;
