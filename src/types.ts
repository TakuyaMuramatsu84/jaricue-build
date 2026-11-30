/** How a cue begins when its pad is pressed while stopped. */
export type StartAction = "play" | "fade" | "switch";
/** How a cue ends when its pad is pressed while playing. */
export type EndAction = "stop" | "fade" | "pause";
/** Stored by older .cuesheet files. Kept only for one-time migration. */
type LegacyPadAction = "ss" | "sf" | "sw" | "pp" | "fi" | "fo";

/**
 * One scripted level change inside a cue — "by here, be this much quieter".
 * `db` is an offset from the cue's own volume rather than an absolute level,
 * so re-balancing the cue against the rest of the show keeps the shape of the
 * ride intact instead of flattening it.
 */
export interface VolumePoint {
  /** Seconds from the start of the file, the same reference as the trim and
      loop fields — so a number read off the waveform editor can be typed in. */
  atSec: number;
  /** Offset from the cue's volume. 0 is normal, -4 is four dB down. */
  db: number;
  /** How long the move takes. It *finishes* at `atSec`, so a point placed on a
      lyric is already at its level when that lyric lands. */
  rampMs: number;
}

export interface Cue {
  id: string;
  no: number;
  title: string;
  filePath: string;
  fileName: string;
  duration: number; // seconds, decoded full duration

  volumeDb: number; // -60 .. +12
  delayMs: number; // wait before playback starts after the pad is pressed
  trimInSec: number;
  trimOutSec: number; // 0 means "end of file"
  loop: boolean;
  /** Loop only a sub-range of the trimmed audio, rather than the whole thing.
      0 means "same as the trim start/end" — i.e. no narrower range set. */
  loopRangeInSec: number;
  loopRangeOutSec: number;
  /** Only meaningful when loop is on: instead of repeating forever, the loop
      waits for a second press, finishes the pass it is on, then plays straight
      through to the trim-out. A vamp — "repeat this bar until I say go". */
  loopUntilRelease: boolean;
  /** Only meaningful alongside loopUntilRelease: let go by itself once this
      many passes have been heard, so a rehearsed count needs no live timing.
      0 waits for the press. A press still cuts it short either way. */
  loopReleaseAfter: number;

  fadeInMs: number;
  fadeOutMs: number;

  /** Whether this cue occupies a pad. Pads are laid out in cue order. */
  padEnabled: boolean;
  startAction: StartAction;
  endAction: EndAction;
  /** Only meaningful when endAction is "pause": fade out into the pause using
      fadeOutMs, rather than stopping dead. On by default. */
  pauseWithFade: boolean;

  /** Scripted level changes inside this cue. Empty means a flat level. */
  volumePoints: VolumePoint[];

  /** Duck other playing cues while this one sounds — an SE cutting under a BGM. */
  duckOthers: boolean;
  duckAmountDb: number;

  /** Optional organizational colour (a CUE_TAG_COLORS value, or "" for none). */
  tagColor: string;

  /**
   * When set, this cue is a SHORTCUT to the cue with this id rather than a
   * sound of its own: it occupies its own slot in the running order (and so
   * its own pad/key) but pressing it drives the target's playback. Lets a cue
   * that gets paused early be resumed later without scrolling back up the
   * sheet past everything fired in between. "" for an ordinary cue.
   */
  shortcutOf: string;
}

export interface CueSheet {
  version: 2;
  name: string;
  cues: Cue[];
}

export type PlaybackStatus = "stopped" | "playing" | "paused";

export function createCue(no: number): Cue {
  return {
    id: crypto.randomUUID(),
    no,
    title: "",
    filePath: "",
    fileName: "",
    duration: 0,
    volumeDb: 0,
    delayMs: 0,
    trimInSec: 0,
    trimOutSec: 0,
    loop: false,
    loopRangeInSec: 0,
    loopRangeOutSec: 0,
    loopUntilRelease: false,
    loopReleaseAfter: 0,
    fadeInMs: 0,
    fadeOutMs: 3000,
    padEnabled: true,
    startAction: "play",
    endAction: "stop",
    pauseWithFade: true,
    volumePoints: [],
    duckOthers: false,
    duckAmountDb: -10,
    tagColor: "",
    shortcutOf: "",
  };
}

/**
 * Fills in defaults for any field a cue is missing — the schema has grown
 * several times, and a .cuesheet saved by an older build won't have padAction,
 * duckOthers, loopRangeInSec, etc. A field that's merely absent from parsed JSON,
 * as opposed to explicitly null, is left alone by the spread below, so the
 * default from createCue() wins for exactly the fields the file didn't save.
 */
export function normalizeCue(raw: Partial<Cue> & { no: number; padAction?: LegacyPadAction }): Cue {
  const cue = { ...createCue(raw.no), ...raw };
  // Sheets are handed between machines and occasionally hand-edited, so the one
  // field that playback iterates over gets checked rather than trusted.
  if (!Array.isArray(cue.volumePoints)) cue.volumePoints = [];
  if (raw.startAction && raw.endAction) return cue;

  switch (raw.padAction) {
    case "sf":
      return { ...cue, startAction: "play", endAction: "fade" };
    case "sw":
      return { ...cue, startAction: "switch", endAction: (raw.fadeOutMs ?? 0) > 0 ? "fade" : "stop" };
    case "pp":
      return { ...cue, startAction: "play", endAction: "pause" };
    case "fi":
      return { ...cue, startAction: "fade", endAction: "stop" };
    case "fo":
      return { ...cue, startAction: "play", endAction: "fade" };
    default:
      return { ...cue, startAction: "play", endAction: "stop" };
  }
}

/**
 * The level offset a cue's ride asks for at one position, in dB.
 *
 * Each point's move *lands* on its own time, so the ramp is read backwards
 * from it: a point at 48.5s with a 1s ramp is still at the previous level at
 * 47.5s and fully arrived at 48.5s. Before the first point the offset is 0 —
 * so a lone point reads as "drop to this here", which is what writing one
 * down looks like it should mean.
 */
export function volumeOffsetDbAt(points: VolumePoint[], positionSec: number): number {
  if (!points.length) return 0;
  const sorted = [...points].sort((a, b) => a.atSec - b.atSec);

  let prevDb = 0;
  for (const point of sorted) {
    if (positionSec >= point.atSec) {
      prevDb = point.db;
      continue;
    }
    const ramp = Math.max(0, point.rampMs) / 1000;
    const rampStart = point.atSec - ramp;
    if (ramp <= 0 || positionSec <= rampStart) return prevDb;
    const t = (positionSec - rampStart) / ramp;
    return prevDb + (point.db - prevDb) * t;
  }
  return prevDb;
}

/**
 * Pads follow the cue order: the Nth pad-enabled cue owns pad N.
 * Nothing is assigned by hand, so inserting a cue reflows every pad after it.
 */
export function padIndexOf(cues: Cue[], cueId: string): number | undefined {
  let index = 0;
  for (const cue of cues) {
    if (!cue.padEnabled) continue;
    if (cue.id === cueId) return index;
    index++;
  }
  return undefined;
}

export function cueAtPad(cues: Cue[], padIndex: number): Cue | undefined {
  let index = 0;
  for (const cue of cues) {
    if (!cue.padEnabled) continue;
    if (index === padIndex) return cue;
    index++;
  }
  return undefined;
}

/**
 * The cue that actually sounds: a shortcut resolves to its target, anything
 * else is itself. Everything about playback — triggering, progress, volume,
 * the audio engine's per-cue player — keys off THIS cue rather than the
 * shortcut's own row, which is what makes a shortcut drive the original
 * instead of starting a second copy of the same sound. A shortcut whose
 * target has since been deleted resolves to itself (and so has no audio),
 * rather than throwing.
 */
export function resolveCue(cues: Cue[], cue: Cue): Cue {
  if (!cue.shortcutOf) return cue;
  return cues.find((c) => c.id === cue.shortcutOf) ?? cue;
}
