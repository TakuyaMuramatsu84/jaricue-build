import { create } from "zustand";
import { audioEngine, type AudioOutputDevice } from "./audioEngine";
import {
  appendAudioLog,
  checkForUpdate,
  copyFileTo,
  dirnamePath,
  ensureDir,
  isTauri,
  joinPath,
  pathExists,
  pickExportFolder,
  pickSheetToOpen,
  pickSheetToSave,
  readAudioFile,
  readSheetText,
  resolveCueAudioPath,
  writeSheetText,
  type AvailableUpdate,
} from "./platform";
import {
  createCue,
  cueAtPad,
  normalizeCue,
  resolveCue,
  type Cue,
  type CueSheet,
  type EndAction,
  type StartAction,
} from "./types";
import { PAD_LAYOUTS, padIndexForKeyCode } from "./padLayouts";
import { clearSession, loadSession, loadSettings, saveSession, saveSettings } from "./session";

export type AppMode = "edit" | "show";

/** Why a cue's audio failed to load. */
export type CueLoadError = "notfound" | "unreadable";

/** Ignore a second press this soon after the last one (mis-tap guard). */
const STEP_COOLDOWN_MS = 450;

/**
 * Hold-to-duck defaults. -12 dB is deep enough to talk over comfortably but
 * shallow enough that the audience still hears the cue running rather than
 * thinking it cut out. The dip is dB-linear (see rampParamDb in
 * audioEngine.ts), so it's evenly graded rather than back-loaded — but a
 * 12 dB change is still perceived as a snap if it happens too quickly; 700 ms
 * is roughly where it reads as a deliberate "pull down" instead of a cut
 * (2026-08-14, tightened from 250ms after exactly that complaint). All
 * adjustable from カスタム設定, and the feature ships off so the pad screen is
 * unchanged for anyone who doesn't want it.
 */
export const DUCK_HOLD_DEFAULT_DB = -12;
export const DUCK_HOLD_DEFAULT_DOWN_MS = 700;
export const DUCK_HOLD_DEFAULT_UP_MS = 500;

interface AppState {
  cues: Cue[];
  selectedCueId: string | null;
  mode: AppMode;
  masterVolumeDb: number;
  sheetName: string;
  sheetPath: string | null;
  dirty: boolean;
  /** Index of the cue that the GO button will fire next. */
  playheadIndex: number;
  padVisible: boolean;
  /** True while the keyboard-mode view is open as a preview during prep. */
  keyboardVisible: boolean;
  /** Cue whose waveform editor is open, if any. */
  waveformCueId: string | null;
  /** Cue whose loop-range picker is open, if any. */
  loopRangeCueId: string | null;
  /** True while the bulk start/end action dialog is open. */
  bulkActionOpen: boolean;
  /** Set once a startup check finds a newer build; null means none found (yet). */
  availableUpdate: AvailableUpdate | null;
  /** True from the moment "今すぐ更新" is pressed until the app relaunches. */
  updateInstalling: boolean;
  updateDismissed: boolean;
  /** Pad grid layout and bank. */
  padLayoutLabel: string;
  padBank: number;
  /** Trigger pads straight from the keyboard instead of clicking them. */
  keyboardMode: boolean;
  /** Whether the per-cue level-ride editor is offered in the inspector. */
  volumeEnvelopeEnabled: boolean;
  /** Cue whose level-ride editor is open, if any. */
  volumePointsCueId: string | null;
  /** Which block of 36 pads the keyboard is currently mapped to. Not persisted. */
  keyboardPage: number;
  /** True while the duck button is held down. Not persisted — it's a gesture. */
  manualDucking: boolean;
  /** Hold-to-duck preferences, persisted across restarts. */
  duckHoldEnabled: boolean;
  duckHoldDb: number;
  duckHoldDownMs: number;
  duckHoldUpMs: number;
  /** Open state of the カスタム設定 dialog. */
  settingsOpen: boolean;

  /** Cue ids whose audio file could not be read. */
  missingCueIds: string[];
  /**
   * Why each of those failed. "ファイルが無い" and "ファイルはあるが読めない"
   * need opposite fixes — put the file back versus export it again — so the
   * two are told apart rather than both reported as missing.
   */
  cueLoadErrors: Record<string, CueLoadError>;
  /** True while a reload is in flight, so the button cannot be double-fired. */
  reloadingCues: boolean;
  /** Short neutral message beside the error indicator (reload result, a path). */
  statusNotice: string | null;
  /**
   * Re-run the search and the load for every cue currently in error. Pressing
   * one button beats re-picking fourteen files by hand, which is what a member
   * actually had to do.
   */
  reloadFailedCues: () => Promise<void>;
  clearStatusNotice: () => void;
  setStatusNotice: (text: string) => void;
  /** Last failure worth showing the operator (save/open errors). */
  lastError: string | null;
  clearError: () => void;

  outputDevices: AudioOutputDevice[];
  outputDeviceId: string;
  canSelectOutput: boolean;
  /** Device names are withheld until audio permission is granted. */
  outputLabelsHidden: boolean;

  setMode: (mode: AppMode) => void;
  /** Every selected cue. `selectedCueId` is the one the inspector shows. */
  selectedCueIds: string[];
  selectCue: (cueId: string | null, mode?: "replace" | "toggle" | "range") => void;
  removeSelectedCues: () => void;
  addCuesFromPaths: (paths: string[]) => Promise<void>;
  assignFileToCue: (cueId: string, path: string) => Promise<void>;
  removeCue: (cueId: string) => void;
  /** Copy a cue right after itself — same file, trims and fades, ready to retune. */
  duplicateCue: (cueId: string) => void;
  /** Add a second button for the same cue, right below it, to be dragged
      wherever in the running order it's needed again. */
  addShortcutCue: (cueId: string) => void;
  moveCue: (cueId: string, direction: -1 | 1) => void;
  /** Move a cue so it lands before the cue currently at `dropIndex`. */
  moveCueToIndex: (cueId: string, dropIndex: number) => void;
  selectRelative: (delta: -1 | 1) => void;
  updateCue: (cueId: string, patch: Partial<Cue>) => void;
  setMasterVolumeDb: (db: number) => void;
  setPadLayout: (label: string) => void;
  setPadBank: (bank: number) => void;
  setKeyboardMode: (on: boolean) => void;
  setVolumeEnvelopeEnabled: (on: boolean) => void;
  openVolumePoints: (cueId: string | null) => void;
  toggleKeyboardVisible: () => void;
  setKeyboardPage: (page: number) => void;
  triggerByKeyboard: (code: string) => void;
  refreshOutputDevices: (allowPrompt?: boolean) => Promise<void>;
  selectOutputDevice: (deviceId: string) => Promise<void>;
  newSheet: () => void;
  openSheet: () => Promise<void>;
  saveSheet: (forcePicker?: boolean) => Promise<void>;
  /** Bundles the sheet with copies of its audio into a folder, so it can be
      handed to someone else and opened as-is on their machine. */
  exportSheetWithAudio: () => Promise<void>;

  /** True once the playhead's cue has been started by the advance button. */
  stepFired: boolean;
  lastStepAt: number;
  advanceStep: () => void;
  autoAdvance: () => void;
  setPlayhead: (index: number) => void;
  stopAll: () => void;
  setManualDucking: (on: boolean) => void;
  setDuckHoldEnabled: (on: boolean) => void;
  setDuckHoldDb: (db: number) => void;
  setDuckHoldDownMs: (ms: number) => void;
  setDuckHoldUpMs: (ms: number) => void;
  setSettingsOpen: (open: boolean) => void;
  togglePad: () => void;
  openWaveform: (cueId: string | null) => void;
  openLoopRangeEditor: (cueId: string | null) => void;
  setBulkActionOpen: (open: boolean) => void;
  checkForUpdates: () => Promise<void>;
  installUpdate: () => Promise<void>;
  dismissUpdate: () => void;
  /** Set start/end actions on many cues at once. Undoable, unlike field edits. */
  applyActionsToCues: (cueIds: string[], patch: { startAction?: StartAction; endAction?: EndAction }) => void;
  seedDemoData: () => void;
  /** Reload the working copy left behind by a previous run, if any. */
  restoreSession: () => Promise<boolean>;

  /**
   * Undo/redo covers structural changes (add, remove, duplicate, reorder) —
   * not field edits, so dragging a volume slider doesn't create thirty steps.
   */
  undoStack: Cue[][];
  redoStack: Cue[][];
  undo: () => void;
  redo: () => void;
}

function fileNameFromPath(path: string): string {
  const parts = path.split(/[\\/]/);
  return parts[parts.length - 1] ?? path;
}

/** The file name is the sheet's visible name; there is no separate title field. */
function sheetNameFromPath(path: string | null): string | null {
  if (!path) return null;
  const fileName = fileNameFromPath(path);
  const withoutExtension = fileName.replace(/\.cuesheet$/i, "");
  return withoutExtension || null;
}

function renumber(cues: Cue[]): Cue[] {
  return cues.map((c, i) => ({ ...c, no: i + 1 }));
}

const UNDO_LIMIT = 30;

/** Snapshot the cue list before a structural change. Clears redo, as any new edit should. */
function pushHistory(get: () => AppState, set: (partial: Partial<AppState>) => void) {
  set({ undoStack: [...get().undoStack, get().cues].slice(-UNDO_LIMIT), redoStack: [] });
}

/**
 * Bring the audio engine's loaded buffers in line with a cue list that just
 * came from undo/redo: cues removed by the change had their buffers freed
 * (need re-reading from disk to come back), and cues no longer present should
 * stop holding memory.
 */
function reconcileAudioForCues(cues: Cue[], get: () => AppState, set: (partial: Partial<AppState>) => void) {
  const ids = new Set(cues.map((c) => c.id));
  for (const id of audioEngine.loadedCueIds()) {
    if (!ids.has(id)) audioEngine.removeCue(id);
  }
  for (const cue of cues) {
    if (cue.filePath && !audioEngine.hasBuffer(cue.id)) {
      void loadCueAudioFile(cue.id, cue.filePath, get, set);
    }
  }
}

/**
 * Waits between load attempts. A sheet opened minutes after the machine woke
 * has been seen to fail every read for a moment and then succeed — the same
 * function, the same path, only a later clock — so a single failure is not
 * evidence that the file is unusable. Everything we have seen recover does so
 * within a few seconds: a cold-started OneDrive still bringing its filter
 * driver up, a virus scanner working through files it has not seen since its
 * last definition update, an audio stack that is not ready at launch.
 */
const LOAD_RETRY_DELAYS_MS = [300, 1000, 3000];

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function markCueLoadState(
  cueId: string,
  reason: CueLoadError | null,
  get: () => AppState,
  set: (partial: Partial<AppState>) => void,
) {
  const current = get().missingCueIds;
  const listed = current.includes(cueId);
  const errors = { ...get().cueLoadErrors };
  if (reason) {
    errors[cueId] = reason;
    set({ missingCueIds: listed ? current : [...current, cueId], cueLoadErrors: errors });
  } else {
    delete errors[cueId];
    set({ missingCueIds: listed ? current.filter((id) => id !== cueId) : current, cueLoadErrors: errors });
  }
}

/**
 * Whether a load that began for `path` still belongs to the cue. Reading and
 * decoding take a while, and retries wait seconds: by the time a result is in,
 * the cue may have been deleted or given another file. Writing it anyway put
 * the old audio (or a "not found" mark) on top of the file now assigned.
 */
function loadStillWanted(cueId: string, path: string, get: () => AppState): boolean {
  return get().cues.some((c) => c.id === cueId && c.filePath === path);
}

/**
 * One attempt at one cue. Returns null once the audio is in memory, why it
 * could not be read, or "stale" when the cue no longer wants this file (see
 * loadStillWanted). Deliberately does not touch the error marks: the caller
 * decides, after the last attempt, what the operator gets told — a cue that
 * recovers on the second try should never have flashed a red mark at them.
 */
async function attemptCueLoad(
  cueId: string,
  path: string,
  attempt: number,
  get: () => AppState,
  set: (partial: Partial<AppState>) => void,
): Promise<CueLoadError | null | "stale"> {
  try {
    const bytes = await readAudioFile(path);
    const buffer = await audioEngine.decodeAudio(bytes);
    if (!loadStillWanted(cueId, path, get)) return "stale";
    const duration = audioEngine.setCueBuffer(cueId, buffer);
    get().updateCue(cueId, { duration });
    markCueLoadState(cueId, null, get, set);
    if (attempt > 0) {
      void appendAudioLog(`recovered on attempt ${attempt + 1}  path=${path}`);
    }
    return null;
  } catch (e) {
    console.error("Failed to load audio for", path, e);
    // Reaching the file but failing to decode it is a different fault from the
    // file being gone, and the operator fixes it a different way, so ask the
    // disk which of the two happened rather than reporting both as missing.
    // A failure here is also retried: when the filesystem itself is not ready,
    // exists() is just as unreliable as the read was, so "not found" at this
    // moment is not proof the file is gone.
    const exists = await pathExists(path).catch(() => false);
    if (!loadStillWanted(cueId, path, get)) return "stale";
    const reason: CueLoadError = exists ? "unreadable" : "notfound";
    void appendAudioLog(
      `load failed (attempt ${attempt + 1}/${LOAD_RETRY_DELAYS_MS.length + 1})  exists=${exists}  ${String(e)}  path=${path}`,
    );
    return reason;
  }
}

/**
 * Load a whole batch, retrying the batch rather than each cue in turn.
 *
 * The failure this exists for is not per-file — it takes out every read for a
 * moment — so retrying cue by cue would multiply the wait by the number of
 * cues (fourteen cues against a folder that really is gone would hold the
 * window for a minute) while buying nothing. Retrying what is still failing,
 * together, costs the same few seconds whether one cue is broken or forty.
 */
async function loadCueAudioFiles(
  entries: Array<{ cueId: string; path: string }>,
  get: () => AppState,
  set: (partial: Partial<AppState>) => void,
): Promise<void> {
  // A cue with no file assigned is not an error, just empty.
  for (const { cueId } of entries.filter((e) => !e.path)) {
    markCueLoadState(cueId, null, get, set);
  }

  let pending = entries.filter((e) => e.path);
  const reasons = new Map<string, CueLoadError>();

  for (let attempt = 0; pending.length > 0; attempt++) {
    if (attempt > 0) await delay(LOAD_RETRY_DELAYS_MS[attempt - 1]);

    const stillFailing: typeof pending = [];
    for (const entry of pending) {
      const reason = await attemptCueLoad(entry.cueId, entry.path, attempt, get, set);
      // Overtaken by a delete or a new assignment: whoever made that change
      // owns the cue's audio and its marks now, so this batch lets it go.
      if (reason === "stale") {
        reasons.delete(entry.cueId);
      } else if (reason) {
        reasons.set(entry.cueId, reason);
        stillFailing.push(entry);
      } else {
        reasons.delete(entry.cueId);
      }
    }

    pending = stillFailing;
    if (attempt >= LOAD_RETRY_DELAYS_MS.length) break;
  }

  // Only now, with every attempt spent, does the operator see a problem.
  for (const { cueId } of pending) {
    markCueLoadState(cueId, reasons.get(cueId) ?? "notfound", get, set);
  }
}

/** One cue, through the same retries as a batch of one. */
async function loadCueAudioFile(
  cueId: string,
  path: string,
  get: () => AppState,
  set: (partial: Partial<AppState>) => void,
): Promise<void> {
  await loadCueAudioFiles([{ cueId, path }], get, set);
}

export const useAppStore = create<AppState>((set, get) => ({
  cues: [],
  selectedCueId: null,
  selectedCueIds: [],
  mode: "edit",
  masterVolumeDb: 0,
  sheetName: "新しいキューシート",
  sheetPath: null,
  dirty: false,
  playheadIndex: 0,
  stepFired: false,
  lastStepAt: 0,
  padVisible: false,
  keyboardVisible: false,
  waveformCueId: null,
  loopRangeCueId: null,
  bulkActionOpen: false,
  availableUpdate: null,
  updateInstalling: false,
  updateDismissed: false,
  // Restored from the last run: re-picking the grid size every launch is a chore.
  padLayoutLabel: loadSettings()?.padLayoutLabel ?? PAD_LAYOUTS[0].label,
  padBank: 0,
  keyboardMode: loadSettings()?.keyboardMode ?? false,
  volumeEnvelopeEnabled: loadSettings()?.volumeEnvelopeEnabled ?? false,
  volumePointsCueId: null,
  keyboardPage: 0,
  manualDucking: false,
  duckHoldEnabled: loadSettings()?.duckHoldEnabled ?? false,
  duckHoldDb: loadSettings()?.duckHoldDb ?? DUCK_HOLD_DEFAULT_DB,
  duckHoldDownMs: loadSettings()?.duckHoldDownMs ?? DUCK_HOLD_DEFAULT_DOWN_MS,
  duckHoldUpMs: loadSettings()?.duckHoldUpMs ?? DUCK_HOLD_DEFAULT_UP_MS,
  settingsOpen: false,
  missingCueIds: [],
  cueLoadErrors: {},
  reloadingCues: false,
  statusNotice: null,
  lastError: null,
  outputDevices: [],
  outputDeviceId: "default",
  canSelectOutput: audioEngine.canSelectOutput,
  outputLabelsHidden: false,
  undoStack: [],
  redoStack: [],

  setMode: (mode) => {
    // The pad panel is the surface used during a show, so switching modes
    // brings it up (and puts it away again) instead of a separate Ctrl+P.
    if (mode === "show") {
      audioEngine.resume();
      set({ mode, playheadIndex: 0, stepFired: false, padVisible: true, keyboardPage: 0 });
    } else {
      set({ mode, padVisible: false });
    }
  },

  selectCue: (cueId, mode = "replace") => {
    if (!cueId) {
      set({ selectedCueId: null, selectedCueIds: [] });
      return;
    }
    const { cues, selectedCueId, selectedCueIds } = get();

    if (mode === "toggle") {
      const next = selectedCueIds.includes(cueId)
        ? selectedCueIds.filter((id) => id !== cueId)
        : [...selectedCueIds, cueId];
      set({
        selectedCueIds: next,
        selectedCueId: next.includes(cueId) ? cueId : next.length > 0 ? next[next.length - 1] : null,
      });
      return;
    }

    if (mode === "range" && selectedCueId) {
      const from = cues.findIndex((c) => c.id === selectedCueId);
      const to = cues.findIndex((c) => c.id === cueId);
      if (from >= 0 && to >= 0) {
        const [lo, hi] = from <= to ? [from, to] : [to, from];
        set({ selectedCueIds: cues.slice(lo, hi + 1).map((c) => c.id), selectedCueId: cueId });
        return;
      }
    }

    set({ selectedCueId: cueId, selectedCueIds: [cueId] });
  },

  removeSelectedCues: () => {
    const { cues, selectedCueIds, selectedCueId } = get();
    const doomed = new Set(selectedCueIds.length > 0 ? selectedCueIds : selectedCueId ? [selectedCueId] : []);
    if (doomed.size === 0) return;
    // A shortcut outliving its target would be a button that does nothing.
    for (const cue of cues) if (cue.shortcutOf && doomed.has(cue.shortcutOf)) doomed.add(cue.id);
    pushHistory(get, set);

    for (const id of doomed) audioEngine.removeCue(id);
    const remaining = renumber(cues.filter((c) => !doomed.has(c.id)));
    set({
      cues: remaining,
      selectedCueId: null,
      selectedCueIds: [],
      playheadIndex: Math.min(get().playheadIndex, Math.max(0, remaining.length - 1)),
      missingCueIds: get().missingCueIds.filter((id) => !doomed.has(id)),
      cueLoadErrors: Object.fromEntries(
        Object.entries(get().cueLoadErrors).filter(([id]) => !doomed.has(id)),
      ),
      dirty: true,
    });
  },

  addCuesFromPaths: async (paths) => {
    pushHistory(get, set);
    const newCues: Cue[] = [];
    let no = get().cues.length + 1;
    for (const path of paths) {
      const cue = createCue(no++);
      cue.filePath = path;
      cue.fileName = fileNameFromPath(path);
      cue.title = cue.fileName.replace(/\.[^.]+$/, "");
      newCues.push(cue);
    }
    set({ cues: [...get().cues, ...newCues], dirty: true });
    if (!get().selectedCueId && newCues.length > 0) set({ selectedCueId: newCues[0].id });
    for (const cue of newCues) {
      await loadCueAudioFile(cue.id, cue.filePath, get, set);
    }
  },

  assignFileToCue: async (cueId, path) => {
    const cue = get().cues.find((c) => c.id === cueId);
    if (!cue) return;
    const fileName = fileNameFromPath(path);
    get().updateCue(cueId, {
      filePath: path,
      fileName,
      title: cue.title || fileName.replace(/\.[^.]+$/, ""),
      // Points set against the old file mean nothing in a new one, and one
      // past the new file's end leaves the pad silent (decided 2026-11-30).
      trimInSec: 0,
      trimOutSec: 0,
      loopRangeInSec: 0,
      loopRangeOutSec: 0,
    });
    await loadCueAudioFile(cueId, path, get, set);
  },

  removeCue: (cueId) => {
    pushHistory(get, set);
    audioEngine.removeCue(cueId);
    // A shortcut outliving its target would be a button that does nothing.
    const doomed = new Set([cueId]);
    for (const c of get().cues) if (c.shortcutOf === cueId) doomed.add(c.id);
    const cues = renumber(get().cues.filter((c) => !doomed.has(c.id)));
    set({
      cues,
      selectedCueId: doomed.has(get().selectedCueId ?? "") ? null : get().selectedCueId,
      playheadIndex: Math.min(get().playheadIndex, Math.max(0, cues.length - 1)),
      missingCueIds: get().missingCueIds.filter((id) => !doomed.has(id)),
      cueLoadErrors: Object.fromEntries(
        Object.entries(get().cueLoadErrors).filter(([id]) => !doomed.has(id)),
      ),
      dirty: true,
    });
  },

  duplicateCue: (cueId) => {
    const { cues } = get();
    const index = cues.findIndex((c) => c.id === cueId);
    if (index < 0) return;
    pushHistory(get, set);

    const copy: Cue = { ...cues[index], id: crypto.randomUUID() };
    audioEngine.cloneBuffer(cues[index].id, copy.id);

    const next = [...cues.slice(0, index + 1), copy, ...cues.slice(index + 1)];
    set({
      cues: renumber(next),
      selectedCueId: copy.id,
      selectedCueIds: [copy.id],
      dirty: true,
    });
  },

  addShortcutCue: (cueId) => {
    const { cues } = get();
    const index = cues.findIndex((c) => c.id === cueId);
    if (index < 0) return;
    // Chaining shortcuts would make the target ambiguous; point every
    // shortcut straight at the cue that actually holds the audio.
    const targetId = cues[index].shortcutOf || cueId;
    if (!cues.some((c) => c.id === targetId)) return;
    pushHistory(get, set);

    // No file of its own: the shortcut never decodes or owns audio, it just
    // drives the target's player (see resolveCue).
    const shortcut: Cue = {
      ...createCue(0),
      id: crypto.randomUUID(),
      shortcutOf: targetId,
      padEnabled: cues[index].padEnabled,
    };

    const next = [...cues.slice(0, index + 1), shortcut, ...cues.slice(index + 1)];
    set({
      cues: renumber(next),
      selectedCueId: shortcut.id,
      selectedCueIds: [shortcut.id],
      dirty: true,
    });
  },

  moveCue: (cueId, direction) => {
    const cues = [...get().cues];
    const index = cues.findIndex((c) => c.id === cueId);
    const target = index + direction;
    if (index < 0 || target < 0 || target >= cues.length) return;
    pushHistory(get, set);
    [cues[index], cues[target]] = [cues[target], cues[index]];
    set({ cues: renumber(cues), dirty: true });
  },

  moveCueToIndex: (cueId, dropIndex) => {
    const cues = [...get().cues];
    const from = cues.findIndex((c) => c.id === cueId);
    if (from < 0) return;

    // dropIndex counts positions in the original list; removing the dragged
    // cue first shifts every later slot down by one.
    let to = dropIndex > from ? dropIndex - 1 : dropIndex;
    to = Math.max(0, Math.min(to, cues.length - 1));
    if (to === from) return;
    pushHistory(get, set);

    const [moved] = cues.splice(from, 1);
    cues.splice(to, 0, moved);
    set({ cues: renumber(cues), dirty: true });
  },

  selectRelative: (delta) => {
    const { cues, selectedCueId } = get();
    if (cues.length === 0) return;
    const current = cues.findIndex((c) => c.id === selectedCueId);
    const next = current < 0 ? 0 : Math.max(0, Math.min(cues.length - 1, current + delta));
    set({ selectedCueId: cues[next].id });
  },

  updateCue: (cueId, patch) => {
    const cues = get().cues.map((c) => (c.id === cueId ? { ...c, ...patch } : c));
    set({ cues, dirty: true });
    const updated = cues.find((c) => c.id === cueId);
    if (updated) audioEngine.syncCueSettings(updated);
  },

  setMasterVolumeDb: (db) => {
    audioEngine.setMasterVolumeDb(db);
    set({ masterVolumeDb: db });
  },

  setPadLayout: (label) => {
    saveSettings({ padLayoutLabel: label });
    set({ padLayoutLabel: label, padBank: 0 });
  },

  setPadBank: (bank) => set({ padBank: bank }),

  setVolumeEnvelopeEnabled: (on) => {
    saveSettings({ volumeEnvelopeEnabled: on });
    // Only the editor is put away. A ride already written into a cue keeps
    // playing — switching a preference off the night before a show must not
    // quietly change how the show sounds.
    set({ volumeEnvelopeEnabled: on, volumePointsCueId: on ? get().volumePointsCueId : null });
  },

  openVolumePoints: (cueId) => set({ volumePointsCueId: cueId }),

  setKeyboardMode: (on) => {
    saveSettings({ keyboardMode: on });
    set({ keyboardMode: on });
  },

  toggleKeyboardVisible: () => set({ keyboardVisible: !get().keyboardVisible }),

  setKeyboardPage: (page) => set({ keyboardPage: page }),

  triggerByKeyboard: (code) => {
    const { cues, keyboardPage } = get();
    const padIndex = padIndexForKeyCode(code, keyboardPage);
    if (padIndex === undefined) return;
    const cue = cueAtPad(cues, padIndex);
    if (!cue) return;
    audioEngine.resume();
    // A shortcut drives its target's playback, but still advances the running
    // order past its OWN row — that is where the operator is in the sheet.
    audioEngine.triggerCue(resolveCue(cues, cue));
    set({ playheadIndex: cues.findIndex((c) => c.id === cue.id) + 1 });
  },

  refreshOutputDevices: async (allowPrompt = false) => {
    try {
      const { devices, labelsHidden } = await audioEngine.listOutputDevices(allowPrompt);
      set({
        outputDevices: devices,
        outputLabelsHidden: labelsHidden,
        canSelectOutput: audioEngine.canSelectOutput,
      });
    } catch (e) {
      console.error("Failed to list output devices", e);
    }
  },

  selectOutputDevice: async (deviceId) => {
    try {
      await audioEngine.setOutputDevice(deviceId);
      set({ outputDeviceId: deviceId });
    } catch (e) {
      console.error("Failed to switch output device", e);
    }
  },

  newSheet: () => {
    audioEngine.stopAll();
    for (const cue of get().cues) audioEngine.removeCue(cue.id);
    clearSession();
    set({
      cues: [],
      selectedCueId: null,
      sheetName: "新しいキューシート",
      sheetPath: null,
      playheadIndex: 0,
      missingCueIds: [],
      cueLoadErrors: {},
      undoStack: [],
      redoStack: [],
      dirty: false,
    });
  },

  clearError: () => set({ lastError: null }),

  openSheet: async () => {
    const path = await pickSheetToOpen();
    if (!path) return;
    let cues: Cue[];
    let sheetNameFromFile: string | undefined;
    try {
      const sheet = JSON.parse(await readSheetText(path)) as CueSheet;
      if (!Array.isArray(sheet.cues)) throw new Error("キューの一覧が見つかりません");
      cues = sheet.cues.map((c, i) => normalizeCue({ ...c, no: c.no ?? i + 1 }));
      sheetNameFromFile = sheet.name;
    } catch (e) {
      console.error("Failed to open sheet", e);
      set({ lastError: `キューシートを開けませんでした: ${String(e)}` });
      return;
    }
    for (const cue of get().cues) audioEngine.removeCue(cue.id);
    set({
      lastError: null,
      cues,
      sheetName: sheetNameFromPath(path) ?? sheetNameFromFile ?? "名称未設定",
      sheetPath: path,
      selectedCueId: null,
      playheadIndex: 0,
      missingCueIds: [],
      cueLoadErrors: {},
      undoStack: [],
      redoStack: [],
      dirty: false,
    });
    // A sheet only records where its audio lived on the machine that saved
    // it, so a sheet from someone else always misses on that path. Before
    // loading, look for the same filename beside the sheet (or its 音源
    // folder) — where a bundle made by exportSheetWithAudio puts copies.
    const sheetDir = await dirnamePath(path).catch(() => null);
    const entries: Array<{ cueId: string; path: string }> = [];
    for (const cue of cues) {
      const resolvedPath = await resolveCueAudioPath(cue.filePath, cue.fileName, sheetDir);
      if (resolvedPath !== cue.filePath) get().updateCue(cue.id, { filePath: resolvedPath });
      entries.push({ cueId: cue.id, path: resolvedPath });
    }
    await loadCueAudioFiles(entries, get, set);
    set({ dirty: false });
  },

  saveSheet: async (forcePicker = false) => {
    const state = get();
    let path = state.sheetPath;
    if (!path || forcePicker) {
      path = await pickSheetToSave(`${state.sheetName}.cuesheet`);
      if (!path) return;
    }
    const sheetName = sheetNameFromPath(path) ?? state.sheetName;
    const sheet: CueSheet = { version: 2, name: sheetName, cues: state.cues };
    try {
      await writeSheetText(path, JSON.stringify(sheet, null, 2));
    } catch (e) {
      // A save that fails silently is how a whole show's work gets lost.
      console.error("Failed to save sheet", e);
      set({ lastError: `保存できませんでした: ${String(e)}` });
      return;
    }
    set({ sheetName, sheetPath: path, dirty: false, lastError: null });
  },

  exportSheetWithAudio: async () => {
    const state = get();
    const destDir = await pickExportFolder();
    if (!destDir) return;

    const audioDir = await joinPath(destDir, "音源");
    await ensureDir(audioDir);

    let skipped = 0;
    const exportedCues: Cue[] = [];
    for (const cue of state.cues) {
      if (!cue.filePath || !(await pathExists(cue.filePath))) {
        if (cue.filePath) skipped++;
        exportedCues.push(cue);
        continue;
      }
      const dest = await joinPath(audioDir, cue.fileName || cue.title || cue.id);
      try {
        await copyFileTo(cue.filePath, dest);
        exportedCues.push({ ...cue, filePath: dest });
      } catch (e) {
        console.error("Failed to copy audio for export", cue.fileName, e);
        skipped++;
        exportedCues.push(cue);
      }
    }

    const sheet: CueSheet = { version: 2, name: state.sheetName, cues: exportedCues };
    const sheetPath = await joinPath(destDir, `${state.sheetName}.cuesheet`);
    try {
      await writeSheetText(sheetPath, JSON.stringify(sheet, null, 2));
    } catch (e) {
      console.error("Failed to export sheet", e);
      set({ lastError: `書き出せませんでした: ${String(e)}` });
      return;
    }

    set({
      lastError:
        skipped > 0 ? `${skipped}件は音源ファイルが見つからず、キューシートのみ書き出しました` : null,
    });
  },

  /**
   * One press = one step. First press starts the cue at the playhead, the next
   * ends it and moves on. A cue that finishes on its own advances by itself
   * (see autoAdvance), so short effects only need the one press.
   */
  advanceStep: () => {
    const { cues, playheadIndex, stepFired, lastStepAt } = get();
    const cue = cues[playheadIndex];
    if (!cue) return;

    // Guard against a double-tap instantly undoing the press that started a cue.
    const now = Date.now();
    if (now - lastStepAt < STEP_COOLDOWN_MS) return;
    set({ lastStepAt: now });

    if (!stepFired) {
      audioEngine.resume();
      audioEngine.triggerCue(resolveCue(cues, cue));
      set({ stepFired: true });
      return;
    }

    audioEngine.stopCue(resolveCue(cues, cue));
    set({ playheadIndex: Math.min(playheadIndex + 1, cues.length), stepFired: false });
  },

  autoAdvance: () => {
    const { cues, playheadIndex, stepFired } = get();
    if (!stepFired) return;
    set({ playheadIndex: Math.min(playheadIndex + 1, cues.length), stepFired: false });
  },

  setPlayhead: (index) =>
    set({ playheadIndex: Math.max(0, Math.min(index, get().cues.length)), stepFired: false }),

  stopAll: () => audioEngine.stopAll(),

  setManualDucking: (on) => {
    const { duckHoldEnabled, duckHoldDb, duckHoldDownMs, duckHoldUpMs } = get();
    if (on && !duckHoldEnabled) return;
    audioEngine.setManualDuckDb(on ? duckHoldDb : 0, on ? duckHoldDownMs : duckHoldUpMs);
    set({ manualDucking: on });
  },

  setDuckHoldEnabled: (on) => {
    saveSettings({ duckHoldEnabled: on });
    // Turning it off mid-hold would otherwise strand the show ducked.
    if (!on && get().manualDucking) {
      audioEngine.setManualDuckDb(0, get().duckHoldUpMs);
      set({ manualDucking: false });
    }
    set({ duckHoldEnabled: on });
  },

  setDuckHoldDb: (db) => {
    const clamped = Math.max(-60, Math.min(0, db));
    saveSettings({ duckHoldDb: clamped });
    set({ duckHoldDb: clamped });
    // Audition the new depth immediately if the button happens to be held.
    if (get().manualDucking) audioEngine.setManualDuckDb(clamped, get().duckHoldDownMs);
  },

  setDuckHoldDownMs: (ms) => {
    const clamped = Math.max(0, Math.min(10000, Math.round(ms)));
    saveSettings({ duckHoldDownMs: clamped });
    set({ duckHoldDownMs: clamped });
  },

  setDuckHoldUpMs: (ms) => {
    const clamped = Math.max(0, Math.min(10000, Math.round(ms)));
    saveSettings({ duckHoldUpMs: clamped });
    set({ duckHoldUpMs: clamped });
  },

  setSettingsOpen: (open) => set({ settingsOpen: open }),

  togglePad: () => set({ padVisible: !get().padVisible }),

  openWaveform: (cueId) => set({ waveformCueId: cueId }),
  openLoopRangeEditor: (cueId) => set({ loopRangeCueId: cueId }),

  setBulkActionOpen: (open) => set({ bulkActionOpen: open }),

  checkForUpdates: async () => {
    const update = await checkForUpdate();
    if (update) set({ availableUpdate: update, updateDismissed: false });
  },

  installUpdate: async () => {
    const update = get().availableUpdate;
    if (!update) return;
    set({ updateInstalling: true });
    try {
      await update.install(); // relaunches the app on success; this only returns on failure
    } catch (e) {
      console.error("Update install failed", e);
      set({ updateInstalling: false, lastError: "更新の適用に失敗しました。しばらくしてからもう一度お試しください。" });
    }
  },

  dismissUpdate: () => set({ updateDismissed: true }),

  applyActionsToCues: (cueIds, patch) => {
    const ids = new Set(cueIds);
    if (ids.size === 0 || (patch.startAction === undefined && patch.endAction === undefined)) return;
    // Undoable on purpose: ordinary field edits aren't (they'd flood the
    // history), but changing dozens of cues in one press is exactly the kind
    // of mistake that needs taking back.
    pushHistory(get, set);
    const cues = get().cues.map((c) => (ids.has(c.id) ? { ...c, ...patch } : c));
    set({ cues, dirty: true });
    for (const cue of cues) if (ids.has(cue.id)) audioEngine.syncCueSettings(cue);
  },

  undo: () => {
    const { undoStack, redoStack, cues } = get();
    if (undoStack.length === 0) return;
    const prev = undoStack[undoStack.length - 1];
    set({
      cues: prev,
      undoStack: undoStack.slice(0, -1),
      redoStack: [...redoStack, cues].slice(-UNDO_LIMIT),
      selectedCueId: null,
      selectedCueIds: [],
      playheadIndex: Math.min(get().playheadIndex, Math.max(0, prev.length - 1)),
      dirty: true,
    });
    reconcileAudioForCues(prev, get, set);
  },

  redo: () => {
    const { undoStack, redoStack, cues } = get();
    if (redoStack.length === 0) return;
    const next = redoStack[redoStack.length - 1];
    set({
      cues: next,
      redoStack: redoStack.slice(0, -1),
      undoStack: [...undoStack, cues].slice(-UNDO_LIMIT),
      selectedCueId: null,
      selectedCueIds: [],
      playheadIndex: Math.min(get().playheadIndex, Math.max(0, next.length - 1)),
      dirty: true,
    });
    reconcileAudioForCues(next, get, set);
  },

  restoreSession: async () => {
    if (!isTauri || get().cues.length > 0) return false;
    const saved = loadSession();
    if (!saved || saved.cues.length === 0) return false;

    const cues = saved.cues.map((c, i) => normalizeCue({ ...c, no: c.no ?? i + 1 }));
    set({
      cues,
      sheetName: sheetNameFromPath(saved.sheetPath) ?? saved.sheetName,
      sheetPath: saved.sheetPath,
      selectedCueId: null,
      playheadIndex: 0,
      missingCueIds: [],
      cueLoadErrors: {},
      undoStack: [],
      redoStack: [],
      dirty: true,
    });

    // One batch, so a filesystem that is briefly unready costs a few seconds
    // for the whole sheet instead of a few seconds per cue.
    await loadCueAudioFiles(
      cues.map((cue) => ({ cueId: cue.id, path: cue.filePath })),
      get,
      set,
    );
    return true;
  },

  reloadFailedCues: async () => {
    if (get().reloadingCues) return;
    const { cues, missingCueIds, sheetPath } = get();
    const targets = cues.filter((c) => missingCueIds.includes(c.id) && c.filePath);
    if (targets.length === 0) return;

    set({ reloadingCues: true, statusNotice: null });
    void appendAudioLog(`reload requested for ${targets.length} cue(s)`);

    // Look for the file again before reading it, so this one button covers both
    // faults that land the same way: a read that failed for a moment, and a
    // folder that has actually been moved next to the sheet.
    const sheetDir = sheetPath ? await dirnamePath(sheetPath).catch(() => null) : null;
    const entries: Array<{ cueId: string; path: string }> = [];
    for (const cue of targets) {
      const resolved = await resolveCueAudioPath(cue.filePath, cue.fileName, sheetDir);
      if (resolved !== cue.filePath) get().updateCue(cue.id, { filePath: resolved });
      entries.push({ cueId: cue.id, path: resolved });
    }

    await loadCueAudioFiles(entries, get, set);

    const stillFailing = get().missingCueIds.filter((id) => targets.some((c) => c.id === id)).length;
    const recovered = targets.length - stillFailing;
    const notice =
      stillFailing === 0
        ? `${recovered} 件すべて読み込めました`
        : `${recovered} 件直りました / ${stillFailing} 件まだ読み込めません`;
    set({ reloadingCues: false, statusNotice: notice });
    void appendAudioLog(`reload done: ${recovered} recovered, ${stillFailing} still failing`);

    window.setTimeout(() => {
      if (get().statusNotice === notice) set({ statusNotice: null });
    }, 8000);
  },

  clearStatusNotice: () => set({ statusNotice: null }),

  setStatusNotice: (text) => set({ statusNotice: text }),

  seedDemoData: () => {
    if (isTauri || get().cues.length > 0) return;
    const demos: Array<{ title: string; dur: number; freq: number }> = [
      { title: "BGM（魔王魂 民族16）", dur: 6, freq: 220 },
      { title: "SE 街の雑踏", dur: 30, freq: 130 },
      { title: "BGM 回想シーン", dur: 45, freq: 174 },
      { title: "SE 雷鳴", dur: 8, freq: 90 },
      { title: "BGM 手紙を読む", dur: 60, freq: 196 },
      { title: "BGM（魔王魂 民族16）", dur: 90, freq: 262 },
    ];
    const cues: Cue[] = demos.map((d, i) => {
      const cue = createCue(i + 1);
      cue.title = d.title;
      cue.fileName = `${d.title}.mp3`;
      cue.filePath = `C:/公演/mp3/${d.title}.mp3`;
      cue.duration = audioEngine.registerSynthBuffer(cue.id, d.dur, d.freq);
      cue.fadeInMs = i % 3 === 1 ? 2000 : 0;
      // Cues 3 and 5 are 切替 so the exclusive behaviour can be tried out; the
      // looping ambience (cue 2) stays on a plain play/stop pad.
      cue.startAction = i === 2 || i === 4 ? "switch" : "play";
      cue.endAction = i % 2 === 0 ? "stop" : "fade";
      cue.loop = i === 1;
      cue.volumeDb = i === 1 ? -6 : 0;
      return cue;
    });
    set({ cues, sheetName: "春公演 (デモ)", selectedCueId: cues[0].id });
  },
}));

/**
 * Keep the recovery copy current. Debounced so a slider drag doesn't write on
 * every frame, and skipped while the sheet is empty so a fresh start doesn't
 * erase a copy the operator may still need.
 */
if (!isTauri) {
  // Handles for poking at state from the browser console during UI work.
  (window as unknown as Record<string, unknown>).__store = useAppStore;
  (window as unknown as Record<string, unknown>).__engine = audioEngine;
}

let sessionWriteTimer: number | undefined;

/** Write the recovery copy immediately before the WebView can be suspended. */
export function flushRecoverySession(): void {
  if (!isTauri) return;
  const state = useAppStore.getState();
  if (state.cues.length === 0) return;

  window.clearTimeout(sessionWriteTimer);
  sessionWriteTimer = undefined;
  saveSession({
    cues: state.cues,
    sheetName: state.sheetName,
    sheetPath: state.sheetPath,
  });
}

useAppStore.subscribe((state, prev) => {
  // Browser mode only ever holds synthesized demo cues, whose file paths don't
  // exist — persisting those would "recover" a sheet of broken references.
  if (!isTauri) return;
  if (state.cues === prev.cues && state.sheetName === prev.sheetName && state.sheetPath === prev.sheetPath) return;
  if (state.cues.length === 0) return;

  window.clearTimeout(sessionWriteTimer);
  sessionWriteTimer = window.setTimeout(flushRecoverySession, 500);
});

// A 500 ms debounce is fine during normal editing, but is too late when the
// OS sleeps or disposes the WebView immediately after a change.
if (isTauri) {
  window.addEventListener("pagehide", flushRecoverySession);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") flushRecoverySession();
  });
}
