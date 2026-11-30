import { useEffect, useRef, useState } from "react";
import { MenuBar } from "./components/MenuBar";
import { Toolbar } from "./components/Toolbar";
import { StatusBar } from "./components/StatusBar";
import { CueGrid } from "./components/CueGrid";
import { Inspector } from "./components/Inspector";
import { PadGrid } from "./components/PadGrid";
import { KeyboardModeView } from "./components/KeyboardModeView";
import { WaveformEditor } from "./components/WaveformEditor";
import { LoopRangeEditor } from "./components/LoopRangeEditor";
import { VolumePointsEditor } from "./components/VolumePointsEditor";
import { BulkActionDialog } from "./components/BulkActionDialog";
import { UpdateBanner } from "./components/UpdateBanner";
import { AutoAdvance } from "./components/AutoAdvance";
import { SettingsDialog } from "./components/SettingsDialog";
import { flushRecoverySession, useAppStore } from "./store";
import { registerCloseGuard } from "./platform";
import "./App.css";

const MIN_INSPECTOR = 150;
const MAX_INSPECTOR = 460;
/** The cue list never gets squeezed below this, however short the window is. */
const MIN_GRID = 120;

/** Keeps the inspector within its own bounds *and* leaves the cue list room. */
function clampInspector(height: number, workspace: HTMLElement | null): number {
  const available = workspace?.getBoundingClientRect().height ?? window.innerHeight;
  const ceiling = Math.max(MIN_INSPECTOR, Math.min(MAX_INSPECTOR, available - MIN_GRID));
  return Math.max(MIN_INSPECTOR, Math.min(ceiling, height));
}

function App() {
  const mode = useAppStore((s) => s.mode);
  const padVisible = useAppStore((s) => s.padVisible);
  const keyboardMode = useAppStore((s) => s.keyboardMode);
  const keyboardVisible = useAppStore((s) => s.keyboardVisible);
  const waveformCueId = useAppStore((s) => s.waveformCueId);
  const openWaveform = useAppStore((s) => s.openWaveform);
  const loopRangeCueId = useAppStore((s) => s.loopRangeCueId);
  const openLoopRangeEditor = useAppStore((s) => s.openLoopRangeEditor);
  const volumePointsCueId = useAppStore((s) => s.volumePointsCueId);
  const openVolumePoints = useAppStore((s) => s.openVolumePoints);
  const seedDemoData = useAppStore((s) => s.seedDemoData);
  const restoreSession = useAppStore((s) => s.restoreSession);

  const [inspectorHeight, setInspectorHeight] = useState(230);
  const draggingRef = useRef(false);
  const workspaceRef = useRef<HTMLDivElement>(null);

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

  useEffect(() => {
    function onMove(e: PointerEvent) {
      if (!draggingRef.current) return;
      const bottom = workspaceRef.current?.getBoundingClientRect().bottom ?? window.innerHeight;
      const next = bottom - e.clientY;
      setInspectorHeight(clampInspector(next, workspaceRef.current));
    }
    function onUp() {
      draggingRef.current = false;
      document.body.style.cursor = "";
    }
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
  }, []);

  // The inspector is a fixed pixel height that refuses to shrink, so on a short
  // window it would eat the whole workspace and leave the cue list zero pixels
  // tall — the list then looks empty and can't be scrolled at all. Re-clamp it
  // against the space actually available whenever the window changes size.
  useEffect(() => {
    function fit() {
      setInspectorHeight((h) => clampInspector(h, workspaceRef.current));
    }
    fit();
    window.addEventListener("resize", fit);
    return () => window.removeEventListener("resize", fit);
  }, [mode]);

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      const state = useAppStore.getState();
      const target = e.target as HTMLElement | null;
      const typing = target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA");

      if (e.ctrlKey || e.metaKey) {
        switch (e.code) {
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
          case "KeyP":
            e.preventDefault();
            state.togglePad();
            return;
          case "KeyK":
            if (state.keyboardMode) {
              e.preventDefault();
              state.toggleKeyboardVisible();
            }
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

      // Space only advances while the pad panel is open — that is the surface
      // being watched. Bound to the show screen as well, it fired unseen.
      if (e.code === "Space" && state.mode === "edit" && state.padVisible) {
        e.preventDefault();
        state.advanceStep();
      } else if (e.code === "Escape") {
        // A panic-stop, not just a show-mode thing — a cue left paused during
        // rehearsal is just as stuck as one paused mid-show.
        e.preventDefault();
        state.stopAll();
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
        <AutoAdvance />
        {keyboardMode ? <KeyboardModeView /> : <PadGrid />}
        {waveformCueId && <WaveformEditor cueId={waveformCueId} onClose={() => openWaveform(null)} />}
        {loopRangeCueId && <LoopRangeEditor cueId={loopRangeCueId} onClose={() => openLoopRangeEditor(null)} />}
      </div>
    );
  }

  return (
    <div className={`app mode-${mode}`}>
      <AutoAdvance />
      <MenuBar />
      <UpdateBanner />
      {mode === "edit" && <Toolbar />}

      {/* The inspector sits under the list rather than beside it: the sheet is
          the wide thing, and the properties lay out fine in columns. */}
      <div className="workspace" ref={workspaceRef}>
        <CueGrid />
        <div
          className="splitter"
          onPointerDown={() => {
            draggingRef.current = true;
            document.body.style.cursor = "row-resize";
          }}
        />
        <div className="inspector-host" style={{ height: inspectorHeight }}>
          <Inspector />
        </div>
      </div>

      <StatusBar />

      {padVisible && <PadGrid />}
      {keyboardVisible && <KeyboardModeView />}
      {waveformCueId && <WaveformEditor cueId={waveformCueId} onClose={() => openWaveform(null)} />}
      {loopRangeCueId && <LoopRangeEditor cueId={loopRangeCueId} onClose={() => openLoopRangeEditor(null)} />}
      {volumePointsCueId && (
        <VolumePointsEditor cueId={volumePointsCueId} onClose={() => openVolumePoints(null)} />
      )}
      <BulkActionDialog />
      <SettingsDialog />
    </div>
  );
}

export default App;
