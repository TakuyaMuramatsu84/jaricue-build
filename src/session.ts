import type { Cue, ScriptAttachment } from "./types";

const KEY = "sound-cue-player:session";

export interface SavedSession {
  cues: Cue[];
  sheetName: string;
  sheetPath: string | null;
  savedAt: number;
  script?: ScriptAttachment | null;
}

/**
 * Working copy of the sheet, kept outside React state.
 *
 * The webview can be torn down and reloaded without warning — after the machine
 * sleeps, for instance — which previously wiped an unsaved sheet. This is a
 * recovery copy, not a substitute for saving to a .cuesheet file.
 */
export function saveSession(session: Omit<SavedSession, "savedAt">): boolean {
  try {
    localStorage.setItem(KEY, JSON.stringify({ ...session, savedAt: Date.now() }));
    return true;
  } catch (e) {
    console.error("Failed to store session", e);
    return false;
  }
}

export function loadSession(): SavedSession | null {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as SavedSession;
    if (!Array.isArray(parsed.cues)) return null;
    // A hand-edited or damaged copy can hold null (or other non-objects) in the
    // list; reading c.no off one would throw out of the restore at start-up (C2).
    parsed.cues = parsed.cues.filter((c) => c !== null && typeof c === "object");
    return parsed;
  } catch (e) {
    console.error("Failed to read session", e);
    return null;
  }
}

const SETTINGS_KEY = "sound-cue-player:settings";

export interface SavedSettings {
  /** Trigger pads straight from the keyboard instead of clicking them. */
  keyboardMode?: boolean;
  /** Shows the per-cue level-ride editor. Off by default; the rides
      themselves still play whether or not the editor is on show. */
  volumeEnvelopeEnabled?: boolean;
  refEnabled?: boolean;
  scriptBrightness?: number;
  darkMode?: boolean;
  introSeen?: boolean;
}

/** Preferences that should survive a restart, unlike the sheet itself. */
export function saveSettings(patch: SavedSettings): void {
  try {
    const current = loadSettings() ?? {};
    localStorage.setItem(SETTINGS_KEY, JSON.stringify({ ...current, ...patch }));
  } catch (e) {
    console.error("Failed to store settings", e);
  }
}

export function loadSettings(): SavedSettings | null {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return null;
    const settings = JSON.parse(raw) as SavedSettings | null;
    if (!settings) return null;
    const { keyboardMode, volumeEnvelopeEnabled, refEnabled, scriptBrightness, darkMode, introSeen } = settings;
    return { keyboardMode, volumeEnvelopeEnabled, refEnabled, scriptBrightness, darkMode, introSeen };
  } catch {
    return null;
  }
}

export function clearSession(): void {
  try {
    localStorage.removeItem(KEY);
  } catch {
    // nothing to clear
  }
}
