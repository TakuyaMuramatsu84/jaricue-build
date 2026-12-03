import type { EndAction, StartAction } from "./types";

/**
 * Keyboard mode: pads are triggered directly from the keyboard instead of a
 * click, in reading order — number row, then the first six letter keys.
 * `code` (not `key`) so it's the physical key regardless of IME/layout, same
 * as the rest of the app's shortcuts.
 */
const KEY_SEQUENCE: Array<{ code: string; label: string }> = [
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
];

export const KEY_ROWS = [KEY_SEQUENCE.slice(0, 10), KEY_SEQUENCE.slice(10)];

/** A physical key's slot on the current page. */
export function padSlotForKeyCode(code: string): number | undefined {
  const slot = KEY_SEQUENCE.findIndex((key) => key.code === code);
  return slot < 0 ? undefined : slot;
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
