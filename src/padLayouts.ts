import type { EndAction, StartAction } from "./types";

export interface PadLayout {
  label: string;
  cols: number;
  rows: number;
}

export const PAD_LAYOUTS: PadLayout[] = [
  { label: "4 × 2", cols: 4, rows: 2 },
  { label: "4 × 4", cols: 4, rows: 4 },
  { label: "6 × 4", cols: 6, rows: 4 },
];

export const BANK_COUNT = 4;

/**
 * Keyboard mode: pads are triggered directly from the keyboard instead of a
 * click, in reading order — number row, then the three letter rows below it.
 * `code` (not `key`) so it's the physical key regardless of IME/layout, same
 * as the rest of the app's shortcuts. 36 keys per page; Tab pages through the
 * rest when there are more pads than that.
 */
export const KEY_SEQUENCE: Array<{ code: string; label: string }> = [
  { code: "Digit1", label: "1" },
  { code: "Digit2", label: "2" },
  { code: "Digit3", label: "3" },
  { code: "Digit4", label: "4" },
  { code: "Digit5", label: "5" },
  { code: "Digit6", label: "6" },
  { code: "Digit7", label: "7" },
  { code: "Digit8", label: "8" },
  { code: "Digit9", label: "9" },
  { code: "Digit0", label: "0" },
  { code: "KeyQ", label: "Q" },
  { code: "KeyW", label: "W" },
  { code: "KeyE", label: "E" },
  { code: "KeyR", label: "R" },
  { code: "KeyT", label: "T" },
  { code: "KeyY", label: "Y" },
  { code: "KeyU", label: "U" },
  { code: "KeyI", label: "I" },
  { code: "KeyO", label: "O" },
  { code: "KeyP", label: "P" },
  { code: "KeyA", label: "A" },
  { code: "KeyS", label: "S" },
  { code: "KeyD", label: "D" },
  { code: "KeyF", label: "F" },
  { code: "KeyG", label: "G" },
  { code: "KeyH", label: "H" },
  { code: "KeyJ", label: "J" },
  { code: "KeyK", label: "K" },
  { code: "KeyL", label: "L" },
  { code: "KeyZ", label: "Z" },
  { code: "KeyX", label: "X" },
  { code: "KeyC", label: "C" },
  { code: "KeyV", label: "V" },
  { code: "KeyB", label: "B" },
  { code: "KeyN", label: "N" },
  { code: "KeyM", label: "M" },
];

export const KEYBOARD_PAGE_SIZE = KEY_SEQUENCE.length;

/** The four physical rows, in order — how the keyboard view lays itself out. */
const KEY_ROW_LENGTHS = [10, 10, 9, 7];
export const KEY_ROWS: Array<Array<{ code: string; label: string }>> = (() => {
  const rows: Array<Array<{ code: string; label: string }>> = [];
  let offset = 0;
  for (const len of KEY_ROW_LENGTHS) {
    rows.push(KEY_SEQUENCE.slice(offset, offset + len));
    offset += len;
  }
  return rows;
})();

const KEY_CODE_INDEX: Record<string, number> = Object.fromEntries(
  KEY_SEQUENCE.map((k, i) => [k.code, i])
);

/** Which pad (absolute index, across all keyboard pages) a physical key maps
    to on the given keyboard page, or undefined if the key isn't mapped. */
export function padIndexForKeyCode(code: string, keyboardPage: number): number | undefined {
  const slot = KEY_CODE_INDEX[code];
  if (slot === undefined) return undefined;
  return keyboardPage * KEYBOARD_PAGE_SIZE + slot;
}

export const START_ACTIONS: Array<{ value: StartAction; label: string }> = [
  { value: "play", label: "再生" },
  { value: "fade", label: "フェードイン" },
  { value: "switch", label: "切替" },
];

export const END_ACTIONS: Array<{ value: EndAction; label: string }> = [
  { value: "stop", label: "停止" },
  { value: "fade", label: "フェードアウト" },
  { value: "pause", label: "一時停止" },
];

const START_ACTION_LABEL: Record<StartAction, string> = {
  play: "再生",
  fade: "フェードイン",
  switch: "切替",
};

const END_ACTION_LABEL: Record<EndAction, string> = {
  stop: "停止",
  fade: "フェードアウト",
  pause: "一時停止",
};

export function actionLabel(startAction: StartAction, endAction: EndAction): string {
  return `${START_ACTION_LABEL[startAction]}/${END_ACTION_LABEL[endAction]}`;
}

export function layoutByLabel(label: string): PadLayout {
  return PAD_LAYOUTS.find((l) => l.label === label) ?? PAD_LAYOUTS[0];
}
