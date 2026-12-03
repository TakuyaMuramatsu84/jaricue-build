import { create } from "zustand";
import { audioEngine } from "./audioEngine";
import { fireTrigger } from "./hooks/fireTrigger";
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
  pickScriptPdf,
  pickSheetToOpen,
  pickSheetToSave,
  readAudioFile,
  readScriptPdf,
  readSheetText,
  resolveCueAudioPath,
  writeSheetText,
  type AvailableUpdate,
} from "./platform";
import {
  countLegacyDelays,
  countLegacyHiddenPads,
  countLegacyLoopReleases,
  createCue,
  dedupeCueIds,
  getPadPages,
  normalizeCue,
  normalizeScript,
  type Cue,
  type CueSheet,
  type EndAction,
  type ScriptAttachment,
  type StartAction,
} from "./types";
import { padSlotForKeyCode } from "./padLayouts";
import { clearSession, loadSession, loadSettings, saveSession, saveSettings } from "./session";

export type AppMode = "edit" | "show";

/** Why a cue's audio failed to load. */
export type CueLoadError = "notfound" | "unreadable";

export type ScriptStatus = "none" | "loading" | "ready" | "missing" | "unreadable";

interface AppState {
  cues: Cue[];
  selectedCueId: string | null;
  mode: AppMode;
  masterVolumeDb: number;
  lowered: boolean;
  recentCueIds: string[];
  sheetName: string;
  sheetPath: string | null;
  script: ScriptAttachment | null;
  scriptStatus: ScriptStatus;
  scriptBytes: Uint8Array | null;
  scriptBrightness: number;
  scriptHidden: boolean;
  /** Dark look for the whole app (light is the default). Saved in the app settings. */
  darkMode: boolean;
  setDarkMode: (on: boolean) => void;
  /** Opens the PDF picker; true when a script was attached. */
  pickScript: () => Promise<boolean>;
  /** Attaches a PDF given by path (desktop drop) or by File (browser drop). */
  attachScript: (path: string, file?: File) => Promise<void>;
  /** The "no script yet" question shown before entering show mode. */
  scriptAsk: boolean;
  /** Enters show mode, first asking once about a missing script. */
  requestShow: () => void;
  answerScriptAsk: (answer: "attach" | "skip" | "cancel", dontAskAgain: boolean) => Promise<void>;
  setScriptTrimMargins: (on: boolean) => void;
  setScriptBrightness: (percent: number) => void;
  setScriptHidden: (on: boolean) => void;
  dirty: boolean;
  playheadIndex: number;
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
  /** Currently displayed page in either pad view. */
  padPage: number;
  /** Trigger pads straight from the keyboard instead of clicking them. */
  keyboardMode: boolean;
  /** Whether the per-cue level-ride editor is offered in the inspector. */
  volumeEnvelopeEnabled: boolean;
  refEnabled: boolean;
  /** Cue whose level-ride editor is open, if any. */
  volumePointsCueId: string | null;
  /** Compatibility with the pad views until their old duck controls are removed. */
  manualDucking: false;
  duckHoldEnabled: false;
  duckHoldDb: number;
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
  setStatusNotice: (text: string | null) => void;
  /** Last failure worth showing the operator (save/open errors). */
  lastError: string | null;
  clearError: () => void;

  setMode: (mode: AppMode) => void;
  /** Every selected cue. `selectedCueId` is the one the inspector shows. */
  selectedCueIds: string[];
  selectCue: (cueId: string | null, mode?: "replace" | "toggle" | "range") => void;
  removeSelectedCues: () => void;
  addCuesFromPaths: (paths: string[]) => Promise<void>;
  addCuesFromPathsAt: (paths: string[], insertIndex: number, options?: { newPage?: boolean; after?: boolean }) => Promise<void>;
  assignFileToCue: (cueId: string, path: string) => Promise<void>;
  removeCue: (cueId: string) => void;
  /** Copy a cue right after itself — same file, trims and fades, ready to retune. */
  duplicateCue: (cueId: string) => void;
  duplicateCues: (cueIds: string[]) => void;
  togglePageBreak: (cueId: string) => void;
  /** Add a second button for the same cue, right below it, to be dragged
      wherever in the running order it's needed again. */
  addShortcutCue: (cueId: string) => void;
  /** Move a cue so it lands before the cue currently at `dropIndex`. */
  moveCueToIndex: (cueId: string, dropIndex: number) => void;
  /** `after`: the drop was aimed at the end of the cue before `dropIndex`, so it
      stays on that cue's page instead of taking over the next page's start. */
  moveCuesToIndex: (cueIds: string[], dropIndex: number, options?: { newPage?: boolean; after?: boolean }) => void;
  selectRelative: (delta: -1 | 1) => void;
  updateCue: (cueId: string, patch: Partial<Cue>, markDirty?: boolean) => void;
  setMasterVolumeDb: (db: number) => void;
  setLowered: (on: boolean) => void;
  noteRecentCue: (cueId: string) => void;
  nudgeCueVolume: (cueId: string, deltaDb: number) => void;
  setPadPage: (page: number) => void;
  setKeyboardMode: (on: boolean) => void;
  setVolumeEnvelopeEnabled: (on: boolean) => void;
  setRefEnabled: (on: boolean) => void;
  openVolumePoints: (cueId: string | null) => void;
  toggleKeyboardVisible: () => void;
  triggerByKeyboard: (code: string) => ReturnType<typeof fireTrigger> | undefined;
  newSheet: () => void;
  openSheet: () => Promise<void>;
  saveSheet: (forcePicker?: boolean) => Promise<void>;
  /** Bundles the sheet with copies of its audio into a folder, so it can be
      handed to someone else and opened as-is on their machine. */
  exportSheetWithAudio: () => Promise<void>;

  stepFired: boolean;
  advanceStep: () => void;
  setPlayhead: (index: number) => void;
  stopAll: () => void;
  setManualDucking: (on: boolean) => void;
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
   * Undo/redo covers structural changes (add, remove, duplicate, reorder, page breaks) —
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

function createCuesFromPaths(paths: string[], firstNo: number): Cue[] {
  return paths.map((path, index) => {
    const cue = createCue(firstNo + index);
    cue.filePath = path;
    cue.fileName = fileNameFromPath(path);
    cue.title = cue.fileName.replace(/\.[^.]+$/, "");
    return cue;
  });
}

function setPageBreak(cues: Cue[], index: number, pageBreak: boolean) {
  const cue = cues[index];
  if (cue && Boolean(cue.pageBreak) !== pageBreak) {
    cues[index] = { ...cue, pageBreak };
  }
}

function applyInsertionPageBreaks(cues: Cue[], index: number, nextCueIndex: number, newPage: boolean) {
  if (newPage || cues[nextCueIndex]?.pageBreak) {
    if (index > 0) setPageBreak(cues, index, true);
    setPageBreak(cues, nextCueIndex, newPage);
  }
  setPageBreak(cues, 0, false);
}

const UNDO_LIMIT = 30;

function cuesAfterRemoval(cues: Cue[], doomed: ReadonlySet<string>): Cue[] {
  const remaining: Cue[] = [];
  let moveBreak = false;
  for (const cue of cues) {
    if (doomed.has(cue.id)) {
      moveBreak ||= cue.pageBreak === true;
      continue;
    }
    remaining.push(moveBreak && remaining.length > 0 && !cue.pageBreak
      ? { ...cue, pageBreak: true }
      : cue);
    moveBreak = false;
  }
  return renumber(remaining);
}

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
    get().updateCue(cueId, { duration }, false);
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
  for (const { cueId, path } of pending) {
    if (loadStillWanted(cueId, path, get)) {
      markCueLoadState(cueId, reasons.get(cueId) ?? "notfound", get, set);
    }
  }
}

async function searchAndLoadCueAudio(
  cues: Cue[],
  sheetPath: string | null,
  get: () => AppState,
  set: (partial: Partial<AppState>) => void,
): Promise<void> {
  // Exported sheets can find moved audio beside the sheet or in its 音源 folder.
  const sheetDir = sheetPath ? await dirnamePath(sheetPath).catch(() => null) : null;
  const entries: Array<{ cueId: string; path: string }> = [];
  for (const cue of cues) {
    if (!cue.filePath || !loadStillWanted(cue.id, cue.filePath, get)) continue;
    const path = await resolveCueAudioPath(cue.filePath, cue.fileName, sheetDir);
    if (!loadStillWanted(cue.id, cue.filePath, get)) continue;
    if (path !== cue.filePath) get().updateCue(cue.id, { filePath: path }, false);
    entries.push({ cueId: cue.id, path });
  }
  await loadCueAudioFiles(entries, get, set);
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

function legacyLoopNotice(count: number): string | null {
  return count > 0
    ? `繰り返しの解除（押すまで繰り返す）はなくなりました。該当 ${count} 件は普通のループとして鳴り、押すと終わり方どおりに終わります`
    : null;
}

/** 古いファイルにあった、0.3.0 でなくなった設定を開いたときに一度だけ知らせる。 */
function legacyNotice(cues: Parameters<typeof countLegacyLoopReleases>[0]): string | null {
  const parts: string[] = [];
  const loop = legacyLoopNotice(countLegacyLoopReleases(cues));
  if (loop) parts.push(loop);
  const hidden = countLegacyHiddenPads(cues);
  if (hidden > 0) parts.push(`「パッドに出さない」はなくなりました。該当 ${hidden} 件もパッドに出るので、パッドの番号がずれています`);
  const delayed = countLegacyDelays(cues);
  if (delayed > 0) parts.push(`「遅れて鳴らす」はなくなりました。該当 ${delayed} 件は押してすぐ鳴ります`);
  return parts.length > 0 ? parts.join("。") : null;
}

let statusNoticeTimer: number | undefined;

function expireStatusNotice(notice: string): void {
  window.clearTimeout(statusNoticeTimer);
  statusNoticeTimer = window.setTimeout(() => {
    const state = useAppStore.getState();
    if (state.statusNotice === notice) state.clearStatusNotice();
  }, 8000);
}

let sheetRevision = 0;
let scriptLoadId = 0;

function clampScriptBrightness(percent: number): number {
  return Math.max(50, Math.min(100, percent));
}

async function loadAttachedScript(
  script: ScriptAttachment | null,
  sheetPath: string | null,
  set: (partial: Partial<AppState>) => void,
  file?: File,
): Promise<void> {
  const loadId = ++scriptLoadId;
  if (!script) return;
  let bytes: Uint8Array | null = null;
  let status: ScriptStatus = "missing";
  // Fetch pdf.js while the file is being read (P07).
  const pdfModule = import("./scriptPdf");
  pdfModule.catch(() => undefined);
  try {
    bytes = file ? new Uint8Array(await file.arrayBuffer()) : await readScriptPdf(script.path, sheetPath);
    if (bytes && loadId === scriptLoadId) {
      const { openSharedScriptDocument } = await pdfModule;
      if (loadId !== scriptLoadId) return;
      // Kept open: the script panes reuse this document instead of parsing again (P07).
      await openSharedScriptDocument(bytes);
      status = "ready";
    }
  } catch (error) {
    console.warn("Failed to read script PDF", error);
    bytes = null;
    status = "unreadable";
  }
  if (loadId === scriptLoadId) set({ scriptBytes: bytes, scriptStatus: status });
}

/**
 * Shows whose "no script yet" question was turned off (この公演では聞かない).
 * Kept per sheet path; an unsaved sheet is remembered only until the app closes.
 */
const SKIP_SCRIPT_ASK_KEY = "jaricue.skipScriptAsk";
let skipScriptAskUnsaved = false;
function skipsScriptAsk(sheetPath: string | null): boolean {
  if (!sheetPath) return skipScriptAskUnsaved;
  try {
    const list = JSON.parse(localStorage.getItem(SKIP_SCRIPT_ASK_KEY) ?? "[]");
    return Array.isArray(list) && list.includes(sheetPath);
  } catch {
    return false;
  }
}
function rememberSkipScriptAsk(sheetPath: string | null) {
  if (!sheetPath) {
    skipScriptAskUnsaved = true;
    return;
  }
  try {
    const raw = JSON.parse(localStorage.getItem(SKIP_SCRIPT_ASK_KEY) ?? "[]");
    const list: string[] = Array.isArray(raw) ? raw.filter((x) => typeof x === "string") : [];
    if (!list.includes(sheetPath)) list.push(sheetPath);
    localStorage.setItem(SKIP_SCRIPT_ASK_KEY, JSON.stringify(list.slice(-200)));
  } catch {
    // Storage off: the question simply comes back next time.
  }
}

const settings = loadSettings();
const savedScriptBrightness = settings?.scriptBrightness;

export const useAppStore = create<AppState>((set, get) => ({
  cues: [],
  selectedCueId: null,
  selectedCueIds: [],
  mode: "edit",
  masterVolumeDb: 0,
  lowered: false,
  recentCueIds: [],
  sheetName: "新しいキューシート",
  sheetPath: null,
  script: null,
  scriptStatus: "none",
  scriptBytes: null,
  scriptBrightness: typeof savedScriptBrightness === "number" && Number.isFinite(savedScriptBrightness)
    ? clampScriptBrightness(savedScriptBrightness)
    : 85,
  // 起動時は毎回台本の欄を出す（本人 2026-12-03）。閉じたことは覚えない。
  scriptHidden: false,
  scriptAsk: false,
  darkMode: settings?.darkMode === true,
  dirty: false,
  playheadIndex: -1,
  stepFired: false,
  waveformCueId: null,
  loopRangeCueId: null,
  bulkActionOpen: false,
  availableUpdate: null,
  updateInstalling: false,
  updateDismissed: false,
  padPage: 0,
  keyboardMode: settings?.keyboardMode ?? false,
  volumeEnvelopeEnabled: settings?.volumeEnvelopeEnabled ?? false,
  refEnabled: settings?.refEnabled ?? false,
  volumePointsCueId: null,
  manualDucking: false,
  duckHoldEnabled: false,
  duckHoldDb: 0,
  settingsOpen: false,
  missingCueIds: [],
  cueLoadErrors: {},
  reloadingCues: false,
  statusNotice: null,
  lastError: null,
  undoStack: [],
  redoStack: [],

  setMode: (mode) => {
    if (mode === "show") {
      audioEngine.resume();
      set({ mode, padPage: 0 });
    } else {
      if (get().mode === "show") audioEngine.stopAll();
      if (get().lowered) get().setLowered(false);
      set({ mode });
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
    const remaining = cuesAfterRemoval(cues, doomed);
    set({
      cues: remaining,
      selectedCueId: null,
      selectedCueIds: [],
      recentCueIds: get().recentCueIds.filter((id) => !doomed.has(id)),
      missingCueIds: get().missingCueIds.filter((id) => !doomed.has(id)),
      cueLoadErrors: Object.fromEntries(
        Object.entries(get().cueLoadErrors).filter(([id]) => !doomed.has(id)),
      ),
      dirty: true,
    });
  },

  addCuesFromPaths: async (paths) => {
    pushHistory(get, set);
    const newCues = createCuesFromPaths(paths, get().cues.length + 1);
    set({ cues: [...get().cues, ...newCues], dirty: true });
    if (!get().selectedCueId && newCues.length > 0) set({ selectedCueId: newCues[0].id });
    for (const cue of newCues) {
      await loadCueAudioFile(cue.id, cue.filePath, get, set);
    }
  },

  addCuesFromPathsAt: async (paths, insertIndex, options) => {
    if (paths.length === 0) return;
    const { cues } = get();
    const index = Math.max(0, Math.min(insertIndex, cues.length));
    const added = createCuesFromPaths(paths, index + 1);
    const next = [...cues.slice(0, index), ...added, ...cues.slice(index)];
    const newPage = options?.newPage === true;
    if (newPage || !options?.after) applyInsertionPageBreaks(next, index, index + added.length, newPage);
    else setPageBreak(next, 0, false);

    pushHistory(get, set);
    set({
      cues: renumber(next),
      selectedCueIds: added.map((cue) => cue.id),
      selectedCueId: added[added.length - 1].id,
      dirty: true,
    });
    for (const cue of added) {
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
    const cues = cuesAfterRemoval(get().cues, doomed);
    set({
      cues,
      selectedCueId: doomed.has(get().selectedCueId ?? "") ? null : get().selectedCueId,
      selectedCueIds: get().selectedCueIds.filter((id) => !doomed.has(id)),
      recentCueIds: get().recentCueIds.filter((id) => !doomed.has(id)),
      missingCueIds: get().missingCueIds.filter((id) => !doomed.has(id)),
      cueLoadErrors: Object.fromEntries(
        Object.entries(get().cueLoadErrors).filter(([id]) => !doomed.has(id)),
      ),
      dirty: true,
    });
  },

  duplicateCue: (cueId) => get().duplicateCues([cueId]),

  duplicateCues: (cueIds) => {
    const { cues } = get();
    const chosen = new Set(cueIds);
    const copies: { cue: Cue; sourceId: string }[] = [];
    const next: Cue[] = [];
    for (const cue of cues) {
      next.push(cue);
      if (chosen.has(cue.id)) {
        const copy = { ...cue, id: crypto.randomUUID(), pageBreak: false };
        copies.push({ cue: copy, sourceId: cue.id });
        next.push(copy);
      }
    }
    if (copies.length === 0) return;

    pushHistory(get, set);
    set({
      cues: renumber(next),
      selectedCueId: copies[copies.length - 1].cue.id,
      selectedCueIds: copies.map(({ cue }) => cue.id),
      dirty: true,
    });
    for (const { cue, sourceId } of copies) {
      if (!audioEngine.cloneBuffer(sourceId, cue.id) && cue.filePath) {
        void loadCueAudioFile(cue.id, cue.filePath, get, set);
      }
    }
  },

  togglePageBreak: (cueId) => {
    const { cues, mode } = get();
    if (mode !== "edit") return;
    const pad = getPadPages(cues).byCueId.get(cueId);
    if (!pad || pad.start === "first" || pad.start === "automatic") return;
    pushHistory(get, set);
    set({
      cues: cues.map((cue) => cue.id === cueId ? { ...cue, pageBreak: !cue.pageBreak } : cue),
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
    };

    const next = [...cues.slice(0, index + 1), shortcut, ...cues.slice(index + 1)];
    set({
      cues: renumber(next),
      selectedCueId: shortcut.id,
      selectedCueIds: [shortcut.id],
      dirty: true,
    });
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

  moveCuesToIndex: (cueIds, dropIndex, options) => {
    const { cues, selectedCueIds, selectedCueId } = get();
    const movedIds = new Set(cueIds);
    const moved = cues.filter((cue) => movedIds.has(cue.id));
    if (moved.length === 0) return;

    const slot = Math.max(0, Math.min(dropIndex, cues.length));
    const insertIndex = cues.slice(0, slot).filter((cue) => !movedIds.has(cue.id)).length;
    const newPage = options?.newPage === true;
    if (newPage && moved.length === 1 && cues[insertIndex] === moved[0]) {
      if (!moved[0].pageBreak) get().togglePageBreak(moved[0].id);
      return;
    }

    // A slot normally means "before the next cue". If that cue is moving,
    // the drop can only be anchored after the preceding cue.
    const before = !options?.after && slot < cues.length && !movedIds.has(cues[slot].id);
    const anchor = cues[before ? slot : slot - 1];
    const { pages, byCueId } = getPadPages(cues);
    const destPageIndex = anchor ? byCueId.get(anchor.id)?.pageIndex ?? 0 : 0;
    const next = cues.filter((cue) => !movedIds.has(cue.id));
    next.splice(insertIndex, 0, ...moved);
    const indices = new Map(next.map((cue, index) => [cue.id, index]));

    for (const page of pages.slice(1)) {
      const first = page.pads[0].cue;
      if (first.pageBreak && movedIds.has(first.id)) {
        const survivor = page.pads.find(({ cue }) => !movedIds.has(cue.id));
        const index = survivor ? indices.get(survivor.cue.id) ?? 0 : 0;
        if (index > 0) setPageBreak(next, index, true);
      }
    }

    if (destPageIndex > 0) {
      const survivor = pages[destPageIndex].pads.find(({ cue }) => !movedIds.has(cue.id));
      if (survivor && !getPadPages(next).byCueId.get(survivor.cue.id)?.start) {
        setPageBreak(next, indices.get(survivor.cue.id)!, true);
      }
    }

    for (let index = insertIndex; index < insertIndex + moved.length; index++) {
      setPageBreak(next, index, false);
    }
    const nextCueIndex = before ? insertIndex + moved.length : next.length;
    // Only a break that existed on the anchor before the move is transferred.
    if (newPage || (before && anchor.pageBreak)) {
      applyInsertionPageBreaks(next, insertIndex, nextCueIndex, newPage);
    } else {
      setPageBreak(next, 0, false);
    }

    const ids = moved.map((cue) => cue.id);
    const lastId = ids[ids.length - 1];
    if (next.every((cue, index) =>
      cue.id === cues[index].id && Boolean(cue.pageBreak) === Boolean(cues[index].pageBreak))) {
      if (selectedCueId !== lastId || ids.length !== selectedCueIds.length ||
          ids.some((id, index) => id !== selectedCueIds[index])) {
        set({ selectedCueIds: ids, selectedCueId: lastId });
      }
      return;
    }

    pushHistory(get, set);
    set({ cues: renumber(next), selectedCueIds: ids, selectedCueId: lastId, dirty: true });
  },

  selectRelative: (delta) => {
    const { cues, selectedCueId } = get();
    if (cues.length === 0) return;
    const current = cues.findIndex((c) => c.id === selectedCueId);
    const next = current < 0 ? 0 : Math.max(0, Math.min(cues.length - 1, current + delta));
    set({ selectedCueId: cues[next].id });
  },

  updateCue: (cueId, patch, markDirty = true) => {
    const cues = get().cues.map((c) => (c.id === cueId ? { ...c, ...patch } : c));
    set(markDirty ? { cues, dirty: true } : { cues });
    const updated = cues.find((c) => c.id === cueId);
    if (updated) audioEngine.syncCueSettings(updated);
  },

  setMasterVolumeDb: (db) => {
    if (Number.isNaN(db)) return;
    const clamped = Math.max(-60, Math.min(12, db));
    audioEngine.setMasterVolumeDb(clamped);
    set({ masterVolumeDb: clamped });
  },

  setLowered: (on) => {
    audioEngine.setLowered(on);
    set({ lowered: on });
  },

  noteRecentCue: (cueId) => {
    if (!get().cues.some((cue) => cue.id === cueId)) return;
    set({ recentCueIds: [cueId, ...get().recentCueIds.filter((id) => id !== cueId)].slice(0, 3) });
  },

  nudgeCueVolume: (cueId, deltaDb) => {
    const cue = get().cues.find((c) => c.id === cueId);
    if (!cue || Number.isNaN(deltaDb)) return;
    get().updateCue(cueId, { volumeDb: Math.max(-60, Math.min(24, cue.volumeDb + deltaDb)) });
  },

  setPadPage: (page) => set({ padPage: page }),

  setRefEnabled: (on) => {
    saveSettings({ refEnabled: on });
    set({ refEnabled: on });
  },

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

  toggleKeyboardVisible: () => {},

  triggerByKeyboard: (code) => {
    const slot = padSlotForKeyCode(code);
    if (slot === undefined) return;
    const { cues, padPage } = get();
    const { pages } = getPadPages(cues);
    const cue = pages[Math.min(padPage, pages.length - 1)]?.pads[slot]?.cue;
    if (!cue) return;
    return fireTrigger(cue.id);
  },

  pickScript: async () => {
    const loadId = scriptLoadId;
    let selection: Awaited<ReturnType<typeof pickScriptPdf>>;
    try {
      selection = await pickScriptPdf();
    } catch (error) {
      if (loadId === scriptLoadId) set({ lastError: "台本を選べませんでした: " + String(error) });
      return false;
    }
    if (!selection || loadId !== scriptLoadId) return false;
    await get().attachScript(selection.path, selection.file);
    return true;
  },

  attachScript: async (path, file) => {
    const script = { path, trimMargins: false };
    set({ script, scriptStatus: "loading", scriptBytes: null, scriptHidden: false, dirty: true });
    await loadAttachedScript(script, get().sheetPath, set, file);
  },

  requestShow: () => {
    const { script, cues, sheetPath } = get();
    if (!script && cues.length > 0 && !skipsScriptAsk(sheetPath)) {
      set({ scriptAsk: true });
      return;
    }
    get().setMode("show");
  },

  answerScriptAsk: async (answer, dontAskAgain) => {
    set({ scriptAsk: false });
    if (dontAskAgain) rememberSkipScriptAsk(get().sheetPath);
    if (answer === "cancel") return;
    if (answer === "attach") {
      // Stay in prep when the picker is cancelled.
      if (!(await get().pickScript())) return;
    }
    get().setMode("show");
  },

  setScriptTrimMargins: (on) => {
    const { script } = get();
    if (script && script.trimMargins !== on) set({ script: { ...script, trimMargins: on }, dirty: true });
  },

  setScriptBrightness: (percent) => {
    if (Number.isNaN(percent)) return;
    const scriptBrightness = clampScriptBrightness(percent);
    saveSettings({ scriptBrightness });
    set({ scriptBrightness });
  },

  setScriptHidden: (scriptHidden) => {
    set({ scriptHidden });
  },

  setDarkMode: (darkMode) => {
    saveSettings({ darkMode });
    set({ darkMode });
  },

  newSheet: () => {
    sheetRevision++;
    scriptLoadId++;
    audioEngine.stopAll();
    for (const cue of get().cues) audioEngine.removeCue(cue.id);
    clearSession();
    set({
      cues: [],
      selectedCueId: null,
      selectedCueIds: [],
      padPage: 0,
      recentCueIds: [],
      sheetName: "新しいキューシート",
      sheetPath: null,
      script: null,
      scriptStatus: "none",
      scriptBytes: null,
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
    let notice: string | null;
    let sheetNameFromFile: string | undefined;
    let script: ScriptAttachment | null;
    try {
      const sheet = JSON.parse(await readSheetText(path)) as CueSheet;
      if (!Array.isArray(sheet.cues)) throw new Error("キューの一覧が見つかりません");
      notice = legacyNotice(sheet.cues);
      cues = dedupeCueIds(sheet.cues.map((c, i) => normalizeCue({ ...c, no: c.no ?? i + 1 })));
      sheetNameFromFile = sheet.name;
      script = normalizeScript(sheet.script);
    } catch (e) {
      console.error("Failed to open sheet", e);
      set({ lastError: `キューシートを開けませんでした: ${String(e)}` });
      return;
    }
    sheetRevision++;
    for (const cue of get().cues) audioEngine.removeCue(cue.id);
    set({
      lastError: null,
      statusNotice: notice,
      cues,
      sheetName: sheetNameFromPath(path) ?? sheetNameFromFile ?? "名称未設定",
      sheetPath: path,
      script,
      scriptStatus: script ? "loading" : "none",
      scriptBytes: null,
      selectedCueId: null,
      selectedCueIds: [],
      padPage: 0,
      recentCueIds: [],
      missingCueIds: [],
      cueLoadErrors: {},
      undoStack: [],
      redoStack: [],
      dirty: false,
    });
    if (notice) expireStatusNotice(notice);
    await Promise.all([
      searchAndLoadCueAudio(cues, path, get, set),
      loadAttachedScript(script, path, set),
    ]);
  },

  saveSheet: async (forcePicker = false) => {
    const revision = sheetRevision;
    let state = get();
    let path = state.sheetPath;
    if (!path || forcePicker) {
      path = await pickSheetToSave(`${state.sheetName}.cuesheet`);
      if (!path || revision !== sheetRevision) return;
      state = get();
    }
    const sheetName = sheetNameFromPath(path) ?? state.sheetName;
    const sheet: CueSheet = { version: 2, name: sheetName, cues: state.cues, script: state.script };
    try {
      await writeSheetText(path, JSON.stringify(sheet, null, 2));
    } catch (e) {
      // A save that fails silently is how a whole show's work gets lost.
      console.error("Failed to save sheet", e);
      set({ lastError: `保存できませんでした: ${String(e)}` });
      return;
    }
    if (revision !== sheetRevision) return;
    const current = get();
    set({
      sheetName,
      sheetPath: path,
      dirty: current.cues !== state.cues || current.script !== state.script,
      lastError: null,
    });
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

    const sheet: CueSheet = { version: 2, name: state.sheetName, cues: exportedCues, script: state.script };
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

  advanceStep: () => {},
  setPlayhead: () => {},

  stopAll: () => {
    if (get().mode === "show") audioEngine.stopAll(500);
    else audioEngine.stopAll();
  },

  setManualDucking: () => {},

  setSettingsOpen: (open) => set({ settingsOpen: open }),

  togglePad: () => {},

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
      recentCueIds: get().recentCueIds.filter((id) => prev.some((cue) => cue.id === id)),
      undoStack: undoStack.slice(0, -1),
      redoStack: [...redoStack, cues].slice(-UNDO_LIMIT),
      selectedCueId: null,
      selectedCueIds: [],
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
      recentCueIds: get().recentCueIds.filter((id) => next.some((cue) => cue.id === id)),
      redoStack: redoStack.slice(0, -1),
      undoStack: [...undoStack, cues].slice(-UNDO_LIMIT),
      selectedCueId: null,
      selectedCueIds: [],
      dirty: true,
    });
    reconcileAudioForCues(next, get, set);
  },

  restoreSession: async () => {
    if (!isTauri || get().cues.length > 0 || get().script) return false;
    const saved = loadSession();
    if (!saved) return false;
    const script = normalizeScript(saved.script);
    if (saved.cues.length === 0 && !script) return false;

    const notice = legacyNotice(saved.cues);
    const cues = dedupeCueIds(saved.cues.map((c, i) => normalizeCue({ ...c, no: c.no ?? i + 1 })));
    sheetRevision++;
    set({
      cues,
      statusNotice: notice,
      sheetName: sheetNameFromPath(saved.sheetPath) ?? saved.sheetName,
      sheetPath: saved.sheetPath,
      script,
      scriptStatus: script ? "loading" : "none",
      scriptBytes: null,
      selectedCueId: null,
      selectedCueIds: [],
      padPage: 0,
      recentCueIds: [],
      missingCueIds: [],
      cueLoadErrors: {},
      undoStack: [],
      redoStack: [],
      dirty: true,
    });
    if (notice) expireStatusNotice(notice);

    await Promise.all([
      searchAndLoadCueAudio(cues, saved.sheetPath, get, set),
      loadAttachedScript(script, saved.sheetPath, set),
    ]);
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
    await searchAndLoadCueAudio(targets, sheetPath, get, set);

    const stillFailing = get().missingCueIds.filter((id) => targets.some((c) => c.id === id)).length;
    const recovered = targets.length - stillFailing;
    const notice =
      stillFailing === 0
        ? `${recovered} 件すべて読み込めました`
        : `${recovered} 件直りました / ${stillFailing} 件まだ読み込めません`;
    set({ reloadingCues: false, statusNotice: notice });
    void appendAudioLog(`reload done: ${recovered} recovered, ${stillFailing} still failing`);

    expireStatusNotice(notice);
  },

  clearStatusNotice: () => set({ statusNotice: null }),

  setStatusNotice: (text) => {
    set({ statusNotice: text });
    if (text === null) window.clearTimeout(statusNoticeTimer);
    else expireStatusNotice(text);
  },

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
    set({ cues, sheetName: "春公演 (デモ)", selectedCueId: cues[0].id, selectedCueIds: [cues[0].id] });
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
let recoveryWriteFailed = false;

/** Write the recovery copy immediately before the WebView can be suspended. */
export function flushRecoverySession(): void {
  if (!isTauri) return;
  const state = useAppStore.getState();
  window.clearTimeout(sessionWriteTimer);
  sessionWriteTimer = undefined;
  // Never clear here: an empty state at startup (before restoreSession has
  // finished) must not wipe the recovery copy.
  if (state.cues.length === 0 && !state.script) return;
  const saved = saveSession({
    cues: state.cues,
    sheetName: state.sheetName,
    sheetPath: state.sheetPath,
    script: state.script,
  });
  if (!saved && !recoveryWriteFailed) {
    const notice = "復旧用のコピーを保存できませんでした。ファイルに保存してください";
    state.setStatusNotice(notice);
  }
  recoveryWriteFailed = !saved;
}

useAppStore.subscribe((state, prev) => {
  // Browser mode only ever holds synthesized demo cues, whose file paths don't
  // exist — persisting those would "recover" a sheet of broken references.
  if (!isTauri) return;
  if (state.cues === prev.cues && state.sheetName === prev.sheetName &&
      state.sheetPath === prev.sheetPath && state.script === prev.script) return;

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
