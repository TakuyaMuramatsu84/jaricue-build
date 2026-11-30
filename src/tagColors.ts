/**
 * Optional organizational colour for a cue — QLab's signature convention for
 * grouping cues at a glance (by act, by type, by anything the operator wants)
 * independent of playback state. Deliberately a short fixed palette rather
 * than a colour picker: QLab's own set is small and fast to assign from
 * memory during a tech rehearsal, not chosen precisely once per cue.
 *
 * Hues are picked to stay clear of the app's state colours (accent blue,
 * success green, caution yellow, critical red) so a tag is never mistaken
 * for "this cue is selected / playing / paused / broken".
 */
export interface CueTagColor {
  value: string;
  label: string;
  hex: string;
}

export const CUE_TAG_COLORS: CueTagColor[] = [
  { value: "orange", label: "オレンジ", hex: "#f0883e" },
  { value: "purple", label: "紫", hex: "#b98cf0" },
  { value: "cyan", label: "シアン", hex: "#22d3ee" },
  { value: "pink", label: "ピンク", hex: "#f472b6" },
  { value: "gray", label: "グレー", hex: "#9aa4b2" },
];

export function tagColorHex(value: string): string | undefined {
  return CUE_TAG_COLORS.find((c) => c.value === value)?.hex;
}
