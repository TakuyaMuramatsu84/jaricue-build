export function formatClock(sec: number): string {
  if (!isFinite(sec) || sec < 0) sec = 0;
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${s.toString().padStart(2, "0")}`;
}

export function formatClockPrecise(sec: number): string {
  if (!isFinite(sec) || sec < 0) sec = 0;
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}:${s.toFixed(1).padStart(4, "0")}`;
}

import type { EndAction } from "./types";

/** What the advance button will do on its next press. */
export function stepLabel(
  endAction: EndAction,
  fadeOutMs: number,
  fired: boolean,
  playing: boolean,
): string {
  if (!fired) return "開始";
  if (playing) return endAction === "fade" && fadeOutMs > 0 ? "フェードアウト" : endAction === "pause" ? "一時停止" : "停止";
  return "次へ";
}

export function formatDb(db: number): string {
  if (db <= -60) return "-∞";
  return `${db > 0 ? "+" : ""}${db.toFixed(1)}`;
}

/**
 * Volume sliders map dB linearly by default, which spends most of the track on
 * -60..-12 (a region where the exact value barely matters) and squeezes the
 * -12..+24 range that actually gets fine-tuned into a sliver. This curve gives
 * that useful range most of the track instead.
 */
const VOL_MIN_DB = -60;
const VOL_KNEE_DB = -12;
const VOL_MAX_DB = 24;
/** Fraction of the track spent on the -60..-12 (rarely fine-tuned) range. */
const VOL_KNEE_POS = 0.35;

export function dbToSliderPos(db: number): number {
  const clamped = Math.max(VOL_MIN_DB, Math.min(VOL_MAX_DB, db));
  if (clamped <= VOL_KNEE_DB) {
    return ((clamped - VOL_MIN_DB) / (VOL_KNEE_DB - VOL_MIN_DB)) * VOL_KNEE_POS;
  }
  return VOL_KNEE_POS + ((clamped - VOL_KNEE_DB) / (VOL_MAX_DB - VOL_KNEE_DB)) * (1 - VOL_KNEE_POS);
}

export function sliderPosToDb(pos: number): number {
  const clamped = Math.max(0, Math.min(1, pos));
  const db =
    clamped <= VOL_KNEE_POS
      ? VOL_MIN_DB + (clamped / VOL_KNEE_POS) * (VOL_KNEE_DB - VOL_MIN_DB)
      : VOL_KNEE_DB + ((clamped - VOL_KNEE_POS) / (1 - VOL_KNEE_POS)) * (VOL_MAX_DB - VOL_KNEE_DB);
  return Math.round(db * 10) / 10;
}
