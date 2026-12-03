/**
 * Platform abstraction: real Tauri APIs when running in the desktop shell,
 * browser fallbacks when running in a plain browser (used for UI iteration).
 */

export const isTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

export async function readAudioFile(path: string): Promise<Uint8Array> {
  if (isTauri) {
    const { readFile } = await import("@tauri-apps/plugin-fs");
    return readFile(path);
  }
  throw new Error("browser-mode: no filesystem access");
}

export async function pathExists(path: string): Promise<boolean> {
  if (!isTauri) return false;
  const { exists } = await import("@tauri-apps/plugin-fs");
  return exists(path).catch(() => false);
}

export async function joinPath(...parts: string[]): Promise<string> {
  const { join } = await import("@tauri-apps/api/path");
  return join(...parts);
}

export async function dirnamePath(path: string): Promise<string> {
  const { dirname } = await import("@tauri-apps/api/path");
  return dirname(path);
}

export async function ensureDir(path: string): Promise<void> {
  if (!isTauri) return;
  const { mkdir } = await import("@tauri-apps/plugin-fs");
  await mkdir(path, { recursive: true });
}

export async function copyFileTo(from: string, to: string): Promise<void> {
  if (!isTauri) return;
  const { copyFile } = await import("@tauri-apps/plugin-fs");
  await copyFile(from, to);
}

/**
 * A cue sheet only stores where its audio lived on the machine that saved
 * it, so a sheet handed to someone else always points at a path that
 * doesn't exist for them. Before giving up, look for a same-named file
 * next to the sheet itself, or in an "音源" folder beside it — exactly
 * where `exportSheetWithAudio` (below) puts copies when bundling a sheet
 * for sharing.
 */
export const resolveCueAudioPath = resolveSheetAssetPath;

export async function resolveSheetAssetPath(
  originalPath: string,
  fileName: string,
  sheetDir: string | null,
): Promise<string> {
  if (!isTauri || !sheetDir || !fileName) return originalPath;
  if (await pathExists(originalPath)) return originalPath;
  for (const candidate of [await joinPath(sheetDir, fileName), await joinPath(sheetDir, "音源", fileName)]) {
    if (await pathExists(candidate)) return candidate;
  }
  return originalPath;
}

export async function pickExportFolder(): Promise<string | null> {
  if (isTauri) {
    const { open } = await import("@tauri-apps/plugin-dialog");
    const result = await open({ directory: true });
    return typeof result === "string" ? result : null;
  }
  return null;
}

export async function pickAudioFiles(multiple = true): Promise<string[]> {
  if (isTauri) {
    const { open } = await import("@tauri-apps/plugin-dialog");
    const result = await open({
      multiple,
      filters: [{ name: "音源ファイル", extensions: ["mp3", "wav", "ogg", "m4a", "flac", "aac"] }],
    });
    if (!result) return [];
    return Array.isArray(result) ? result : [result];
  }
  return [];
}

export async function pickScriptPdf(): Promise<{ path: string; file?: File } | null> {
  if (isTauri) {
    const { open } = await import("@tauri-apps/plugin-dialog");
    const path = await open({ filters: [{ name: "PDF", extensions: ["pdf"] }] });
    return typeof path === "string" ? { path } : null;
  }
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".pdf,application/pdf";
    input.onchange = () => {
      const file = input.files?.[0];
      resolve(file ? { path: file.name, file } : null);
    };
    input.oncancel = () => resolve(null);
    input.click();
  });
}

export async function readScriptPdf(path: string, sheetPath: string | null): Promise<Uint8Array | null> {
  if (!isTauri) return null;
  const fileName = path.split(/[\\/]/).pop() ?? "";
  const sheetDir = sheetPath ? await dirnamePath(sheetPath) : null;
  const resolved = await resolveSheetAssetPath(path, fileName, sheetDir);
  // Use the filesystem check directly so permission errors reach the caller.
  const { exists, readFile } = await import("@tauri-apps/plugin-fs");
  return await exists(resolved) ? readFile(resolved) : null;
}

export async function pickSheetToOpen(): Promise<string | null> {
  if (isTauri) {
    const { open } = await import("@tauri-apps/plugin-dialog");
    const result = await open({
      filters: [{ name: "キューシート", extensions: ["cuesheet", "json"] }],
    });
    return typeof result === "string" ? result : null;
  }
  return null;
}

export async function pickSheetToSave(defaultName: string): Promise<string | null> {
  if (isTauri) {
    const { save } = await import("@tauri-apps/plugin-dialog");
    return (await save({
      filters: [{ name: "キューシート", extensions: ["cuesheet"] }],
      defaultPath: defaultName,
    })) as string | null;
  }
  return null;
}

export async function readSheetText(path: string): Promise<string> {
  if (isTauri) {
    const { readTextFile } = await import("@tauri-apps/plugin-fs");
    return readTextFile(path);
  }
  throw new Error("browser-mode: no filesystem access");
}

export async function writeSheetText(path: string, text: string): Promise<void> {
  if (isTauri) {
    const { writeTextFile } = await import("@tauri-apps/plugin-fs");
    await writeTextFile(path, text);
    return;
  }
  console.info("browser-mode: would save sheet to", path, text.length, "bytes");
}

// Compatibility for PadGrid until the old preview controls are removed.
export async function setAlwaysOnTop(_value: boolean): Promise<void> {}

/**
 * Blocks the window from closing while `isDirty()` is true, without a confirm
 * dialog first. A crash-recovery copy exists, but it's not the same as the
 * operator's actual .cuesheet file being current.
 */
export function registerCloseGuard(isDirty: () => boolean, onBeforeClose?: () => void): () => void {
  if (isTauri) {
    let unlisten: (() => void) | undefined;
    let disposed = false;

    (async () => {
      const { getCurrentWindow } = await import("@tauri-apps/api/window");
      const { ask } = await import("@tauri-apps/plugin-dialog");
      const win = getCurrentWindow();

      const stop = await win.onCloseRequested(async (event) => {
        if (!isDirty()) return;
        event.preventDefault();
        onBeforeClose?.();
        const confirmed = await ask("保存していない変更があります。保存せずに終了しますか？", {
          title: "JariCue",
          kind: "warning",
        });
        // destroy() skips onCloseRequested, so confirming here can't loop back into this handler.
        if (confirmed) await win.destroy();
      });

      if (disposed) stop();
      else unlisten = stop;
    })();

    return () => {
      disposed = true;
      unlisten?.();
    };
  }

  const handler = (e: BeforeUnloadEvent) => {
    if (!isDirty()) return;
    onBeforeClose?.();
    e.preventDefault();
    e.returnValue = "";
  };
  window.addEventListener("beforeunload", handler);
  return () => window.removeEventListener("beforeunload", handler);
}

export interface AvailableUpdate {
  version: string;
  notes: string | null;
  /** Downloads and installs, then relaunches. Never resolves on success. */
  install: () => Promise<void>;
}

/**
 * One-shot check against the manifest URL baked into tauri.conf.json at build
 * time. Null means "already current" (or browser mode, or the check itself
 * failed — network trouble shouldn't surface as an alarming error to the
 * operator, so this swallows and just reports "nothing found").
 */
export async function checkForUpdate(): Promise<AvailableUpdate | null> {
  if (!isTauri) return null;
  try {
    const { check } = await import("@tauri-apps/plugin-updater");
    const update = await check();
    if (!update) return null;
    return {
      version: update.version,
      notes: update.body ?? null,
      install: async () => {
        await update.downloadAndInstall();
        const { relaunch } = await import("@tauri-apps/plugin-process");
        await relaunch();
      },
    };
  } catch (e) {
    console.error("Update check failed", e);
    return null;
  }
}

/** A point in CSS pixels of the page (the same space as `clientX`/`clientY`). */
export interface DropPoint {
  x: number;
  y: number;
}
/** `at` is where the files were let go, so a drop can land where it was aimed. */
export type DragDropHandler = (paths: string[], at?: DropPoint) => void;
/** `paths` comes with the first "over" of a drag (when the files enter the window); `at` follows the pointer. */
export type DragStateHandler = (over: boolean, paths?: string[], at?: DropPoint) => void;

export async function onFileDrop(
  onDrop: DragDropHandler,
  onDragState: DragStateHandler,
): Promise<() => void> {
  if (isTauri) {
    const { getCurrentWebview } = await import("@tauri-apps/api/webview");
    // Tauri reports physical pixels; the page works in CSS pixels.
    const toCss = (p: { x: number; y: number }): DropPoint => ({
      x: p.x / window.devicePixelRatio,
      y: p.y / window.devicePixelRatio,
    });
    return getCurrentWebview().onDragDropEvent((event) => {
      const e = event.payload;
      if (e.type === "enter") onDragState(true, e.paths, toCss(e.position));
      else if (e.type === "over") onDragState(true, undefined, toCss(e.position));
      else if (e.type === "drop") {
        onDragState(false);
        onDrop(e.paths, toCss(e.position));
      } else onDragState(false);
    });
  }
  return () => {};
}

/* ------------------------------------------------------------------ *
 * Audio-load log
 *
 * Why a file and not the console: the one report that mattered — every cue
 * failing on a machine untouched for two days — could not be diagnosed after
 * the fact, because the webview's console is gone the moment the app closes
 * and the member had already repaired the sheet by hand. A line on disk saying
 * `exists=true` next to the real error narrows that to one or two causes
 * immediately, and can be asked for over chat.
 *
 * Nothing here is allowed to disturb playback: every call swallows its own
 * failure. Logging that breaks loading would be worse than no logging.
 * ------------------------------------------------------------------ */

const AUDIO_LOG_NAME = "audio-load.log";
/** Trimmed back to the newest half when it passes this, once per run. */
const AUDIO_LOG_MAX_CHARS = 256 * 1024;
let audioLogTrimmed = false;

export async function audioLogDir(): Promise<string | null> {
  if (!isTauri) return null;
  try {
    const { appLogDir } = await import("@tauri-apps/api/path");
    return await appLogDir();
  } catch {
    return null;
  }
}

async function audioLogPath(): Promise<string | null> {
  const dir = await audioLogDir();
  if (!dir) return null;
  try {
    return await joinPath(dir, AUDIO_LOG_NAME);
  } catch {
    return null;
  }
}

function stamp(): string {
  const d = new Date();
  const p = (n: number, w = 2) => String(n).padStart(w, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

export async function appendAudioLog(line: string): Promise<void> {
  if (!isTauri) return;
  try {
    const path = await audioLogPath();
    if (!path) return;
    const dir = await audioLogDir();
    if (dir) await ensureDir(dir);
    const { readTextFile, writeTextFile } = await import("@tauri-apps/plugin-fs");

    // Checked once per run rather than per line: the read is the expensive part
    // and the file only grows by a line at a time.
    if (!audioLogTrimmed) {
      audioLogTrimmed = true;
      const existing = await readTextFile(path).catch(() => "");
      if (existing.length > AUDIO_LOG_MAX_CHARS) {
        const kept = existing.slice(-Math.floor(AUDIO_LOG_MAX_CHARS / 2));
        const fromLineStart = kept.slice(kept.indexOf("\n") + 1);
        await writeTextFile(path, `--- 古い記録はここで切り捨てました (${stamp()}) ---\n${fromLineStart}`);
      }
    }

    await writeTextFile(path, `${stamp()}  ${line}\n`, { append: true });
  } catch {
    // Diagnostics are never worth failing a load over.
  }
}

/**
 * Open the folder holding the log, so it can be attached to a message. Returns
 * the folder either way: whether a shell can be launched depends on the
 * bundle's permissions, and a button that silently does nothing is worse than
 * one that tells you where to look.
 */
export async function revealAudioLog(): Promise<{ opened: boolean; dir: string | null }> {
  const dir = await audioLogDir();
  if (!isTauri || !dir) return { opened: false, dir };
  try {
    await ensureDir(dir);
    const { openPath } = await import("@tauri-apps/plugin-opener");
    await openPath(dir);
    return { opened: true, dir };
  } catch {
    return { opened: false, dir };
  }
}
