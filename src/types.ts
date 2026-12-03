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

  volumeDb: number; // -60 .. +24
  trimInSec: number;
  trimOutSec: number; // 0 means "end of file"
  loop: boolean;
  /** Loop only a sub-range of the trimmed audio, rather than the whole thing.
      0 means "same as the trim start/end" — i.e. no narrower range set. */
  loopRangeInSec: number;
  loopRangeOutSec: number;

  fadeInMs: number;
  fadeOutMs: number;

  /** Starts a new page at this cue. */
  pageBreak?: boolean;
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

  /**
   * When set, this cue is a SHORTCUT to the cue with this id rather than a
   * sound of its own: it occupies its own slot in the running order (and so
   * its own pad/key) but pressing it drives the target's playback. Lets a cue
   * that gets paused early be resumed later without scrolling back up the
   * sheet past everything fired in between. "" for an ordinary cue.
   */
  shortcutOf: string;
}

export interface ScriptAttachment {
  path: string;
  trimMargins: boolean;
}

export function normalizeScript(value: unknown): ScriptAttachment | null {
  if (!value || typeof value !== "object" || !("path" in value)) return null;
  if (typeof value.path !== "string" || !value.path.trim()) return null;
  return { path: value.path, trimMargins: "trimMargins" in value && value.trimMargins === true };
}

export interface CueSheet {
  version: 2;
  name: string;
  cues: Cue[];
  script?: ScriptAttachment | null;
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
    trimInSec: 0,
    trimOutSec: 0,
    loop: false,
    loopRangeInSec: 0,
    loopRangeOutSec: 0,
    fadeInMs: 0,
    fadeOutMs: 3000,
    pageBreak: false,
    startAction: "play",
    endAction: "stop",
    pauseWithFade: true,
    volumePoints: [],
    duckOthers: false,
    duckAmountDb: -10,
    shortcutOf: "",
  };
}

type RawCue = Partial<Cue> & {
  padAction?: LegacyPadAction;
  tagColor?: string;
  padEnabled?: boolean;
  delayMs?: number;
  loopUntilRelease?: boolean;
  loopReleaseAfter?: number;
};

export function countLegacyLoopReleases(cues: RawCue[]): number {
  return cues.filter((cue) => cue?.loop === true && cue.loopUntilRelease === true).length;
}

/** 0.3.0 で読み捨てる「パッドに出さない」（padEnabled: false）のキューの数。 */
export function countLegacyHiddenPads(cues: RawCue[]): number {
  return cues.filter((cue) => cue?.padEnabled === false).length;
}

/** 0.3.0 で読み捨てる「遅れて鳴らす」（delayMs > 0）のキューの数。 */
export function countLegacyDelays(cues: RawCue[]): number {
  return cues.filter((cue) => typeof cue?.delayMs === "number" && cue.delayMs > 0).length;
}

/**
 * 同じ id のキューが 2 つ以上あると、別のパッドが同じ音を共有してしまう。
 * 2 つめ以降に新しい id を振る（連動の参照は最初のキューを指したまま）。
 */
export function dedupeCueIds(cues: Cue[]): Cue[] {
  const seen = new Set<string>();
  return cues.map((cue) => {
    if (!seen.has(cue.id)) {
      seen.add(cue.id);
      return cue;
    }
    let id = crypto.randomUUID();
    while (seen.has(id)) id = crypto.randomUUID();
    seen.add(id);
    return { ...cue, id };
  });
}

const START_ACTION_VALUES: readonly StartAction[] = ["play", "fade", "switch"];
const END_ACTION_VALUES: readonly EndAction[] = ["stop", "fade", "pause"];

function finiteIn(value: unknown, min: number, max: number): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= min && value <= max;
}

function validPoint(point: unknown): point is VolumePoint {
  if (!point || typeof point !== "object" || Array.isArray(point)) return false;
  const p = point as Partial<VolumePoint>;
  return finiteIn(p.atSec, 0, Infinity) && finiteIn(p.db, -60, 24) && finiteIn(p.rampMs, 0, Infinity);
}

/**
 * Values that are present but unusable — a hand-edited sheet with "三秒" for a
 * trim, a null in the ride, an unknown action — go back to their defaults
 * (05-16, 09-付録 表 D). Left as they were, they reached the audio source as
 * NaN or threw inside the progress loop, which stalls every cue's progress
 * and ducking, not just the broken one.
 */
function repairValues(cue: Cue): Cue {
  const d = createCue(1);
  const fix = <K extends keyof Cue>(key: K, ok: boolean) => {
    if (!ok) cue[key] = d[key];
  };
  fix("duration", finiteIn(cue.duration, 0, Infinity));
  fix("volumeDb", finiteIn(cue.volumeDb, -60, 24));
  fix("trimInSec", finiteIn(cue.trimInSec, 0, Infinity));
  fix("trimOutSec", finiteIn(cue.trimOutSec, 0, Infinity));
  fix("loopRangeInSec", finiteIn(cue.loopRangeInSec, 0, Infinity));
  fix("loopRangeOutSec", finiteIn(cue.loopRangeOutSec, 0, Infinity));
  fix("fadeInMs", finiteIn(cue.fadeInMs, 0, Infinity));
  fix("fadeOutMs", finiteIn(cue.fadeOutMs, 0, Infinity));
  fix("duckAmountDb", finiteIn(cue.duckAmountDb, -60, 0));
  fix("startAction", START_ACTION_VALUES.includes(cue.startAction));
  fix("endAction", END_ACTION_VALUES.includes(cue.endAction));
  fix("loop", typeof cue.loop === "boolean");
  fix("pauseWithFade", typeof cue.pauseWithFade === "boolean");
  fix("duckOthers", typeof cue.duckOthers === "boolean");
  for (const key of ["title", "filePath", "fileName", "shortcutOf"] as const) fix(key, typeof cue[key] === "string");
  fix("id", typeof cue.id === "string" && cue.id !== "");
  cue.volumePoints = Array.isArray(cue.volumePoints) ? cue.volumePoints.filter(validPoint) : [];
  return cue;
}

/** Fill in missing defaults, discard retired fields, and repair broken values. */
export function normalizeCue(raw: RawCue & { no: number }): Cue {
  const { padAction, tagColor, padEnabled, delayMs, loopUntilRelease, loopReleaseAfter, ...fields } = raw;
  const cue: Cue = { ...createCue(raw.no), ...fields, pageBreak: raw.pageBreak === true };
  if (raw.startAction && raw.endAction) return repairValues(cue);

  switch (padAction) {
    case "sf":
      return repairValues({ ...cue, startAction: "play", endAction: "fade" });
    case "sw":
      return repairValues({ ...cue, startAction: "switch", endAction: (raw.fadeOutMs ?? 0) > 0 ? "fade" : "stop" });
    case "pp":
      return repairValues({ ...cue, startAction: "play", endAction: "pause" });
    case "fi":
      return repairValues({ ...cue, startAction: "fade", endAction: "stop" });
    case "fo":
      return repairValues({ ...cue, startAction: "play", endAction: "fade" });
    default:
      return repairValues({ ...cue, startAction: "play", endAction: "stop" });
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

export const PAD_COLUMNS = 4;
export const PAD_PAGE_SIZE = 16;

type PageStart = "first" | "automatic" | "manual";

export interface PadPosition {
  number: number;
  pageIndex: number;
  start: PageStart | null;
}

/** Pad numbers run across pages in cue order. */
export function getPadPages(cues: Cue[]) {
  type Pad = { cue: Cue; number: number };
  const pages: { pads: Pad[] }[] = [];
  const byCueId = new Map<string, PadPosition>();
  let page: (typeof pages)[number] | undefined;
  let number = 0;
  for (const cue of cues) {
    let start: PageStart | null = null;
    if (!page) start = "first";
    else if (page.pads.length === PAD_PAGE_SIZE) start = "automatic";
    else if (cue.pageBreak) start = "manual";

    if (!page || start) {
      page = { pads: [] };
      pages.push(page);
    }
    page.pads.push({ cue, number: ++number });
    byCueId.set(cue.id, { number, pageIndex: pages.length - 1, start });
  }
  return { pages, byCueId };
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
