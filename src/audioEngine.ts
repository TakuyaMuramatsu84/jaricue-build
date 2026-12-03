import { volumeOffsetDbAt, type Cue, type PlaybackStatus } from "./types";

const MUTE_FLOOR_DB = -60;
// AudioParam values are stored as 32-bit floats internally; a dB value large
// enough (e.g. a typo'd 999 in a hand-edited .cuesheet) makes Math.pow overflow
// float32 range, and the browser rejects the resulting Infinity outright,
// throwing out of setValueAtTime and taking the whole engine down with it.
const GAIN_CEILING_DB = 24;

function dbToGain(db: number): number {
  if (!Number.isFinite(db) || db <= MUTE_FLOOR_DB) return 0;
  return Math.pow(10, Math.min(db, GAIN_CEILING_DB) / 20);
}

/** Inverse of dbToGain, floored at MUTE_FLOOR_DB (silence has no finite dB value). */
function gainToDb(gain: number): number {
  if (!Number.isFinite(gain) || gain <= 0) return MUTE_FLOOR_DB;
  return Math.max(MUTE_FLOOR_DB, 20 * Math.log10(gain));
}

/**
 * Ramp a gain param between two dB levels. A ramp built on raw amplitude
 * (linearRampToValueAtTime) sounds back-loaded — hearing is roughly
 * logarithmic, so most of a linear-gain fade's perceived change happens in its
 * last moments, making it seem like nothing happens and then it suddenly drops.
 * Interpolating in dB and converting each step to gain fades evenly instead.
 */
function rampParamDb(ctx: AudioContext, param: AudioParam, fromDb: number, toDb: number, ms: number) {
  const now = ctx.currentTime;
  // Built from short linear segments rather than one setValueCurveAtTime:
  // a value curve can't be re-scheduled while it's still running (the new one
  // "overlaps" the old and throws), which happens whenever a fade is cut short
  // — pausing mid-fade, or tapping the duck button twice quickly. Plain ramps
  // cancel cleanly, and at these step sizes the shape is indistinguishable.
  param.cancelScheduledValues(now);
  if (ms <= 0) {
    param.setValueAtTime(dbToGain(toDb), now);
    return;
  }
  param.setValueAtTime(dbToGain(fromDb), now);

  const steps = Math.min(300, Math.max(2, Math.round(ms / 20)));
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    param.linearRampToValueAtTime(dbToGain(fromDb + (toDb - fromDb) * t), now + (ms / 1000) * t);
  }
}

export interface CueProgress {
  status: PlaybackStatus;
  positionSec: number;
  /** Mid fade-in (a start or a resume): still on its way up. S5. */
  fadingIn: boolean;
  /** Mid fade-out: still audible, but on its way out. With "playing" it is
      S7 (a press restarts it); with "paused" it is S8 (a press resumes it). */
  fadingOut: boolean;
}

/**
 * What one pad press did. The caller needs it because a press on a cue that
 * cannot sound must still be shown as received — and must never be carried
 * out later by itself (05-03).
 * - started / restarted: began from the top (restarted = it was fading out, S7)
 * - ended: ended the way the cue ends (stop, fade out, or pause)
 * - resumed: came back from a pause (S8 or S9)
 * - noBuffer: no decoded audio for it (still loading, or failed to load)
 * - suspended: the audio output could not be woken; nothing was played
 */
export type TriggerResult = "started" | "restarted" | "ended" | "resumed" | "noBuffer" | "suspended";

type ProgressListener = (cueId: string, progress: CueProgress) => void;

/** The show screen's 「下げる」: how far, and how fast down and back up (2026-12-02). */
/** How long a stopped source takes to go silent: short enough to read as
    instant, long enough not to click. */
const RELEASE_MS = 12;

export const LOWER_DB = -12;
const LOWER_DOWN_MS = 700;
const LOWER_UP_MS = 500;

/** How long a duck (and its release) takes to fade, regardless of cue fade settings. */
const DUCK_RAMP_SEC = 0.25;
/** Smoothing for one step of a level ride. Long enough that the 50 ms polling
    reads as a slope rather than a staircase, short enough not to lag it. */
const ENVELOPE_RAMP_MS = 60;

/**
 * Fade length for a pause (and the matching resume). `pauseWithFade` off means
 * a hard pause, whatever fadeOutMs happens to say — that value still belongs to
 * the cue for its fade-out ending.
 */
function pauseFadeMs(cue: Cue): number {
  return cue.pauseWithFade ? cue.fadeOutMs : 0;
}

/**
 * Fade length for resuming from a pause. The "in" direction takes the cue's
 * fade-IN seconds, not fadeOutMs: one checkbox turns the cue's fades on, and
 * each direction then uses its own number. Resuming over fadeOutMs is what
 * made a cue with the default 3 s out-fade crawl back up for three seconds
 * however short its in-fade was set.
 */
function resumeFadeMs(cue: Cue): number {
  return cue.pauseWithFade ? cue.fadeInMs : 0;
}

class CuePlayback {
  private ctx: AudioContext;
  buffer: AudioBuffer;

  private gainNode: GainNode;
  /** Separate multiplier for ducking, so it doesn't fight the fade automation on gainNode. */
  private duckGainNode: GainNode;
  /** The cue's own scripted level ride. Its own stage for the same reason
      ducking has one: it must not share a param with the fade automation. */
  private envelopeGainNode: GainNode;
  /** Last offset actually written, so a steady stretch schedules nothing. */
  private envelopeDb = 0;
  private sourceNode: AudioBufferSourceNode | null = null;
  /** The source's own gain, between it and gainNode, so a stopped source can
      be let go on its own short ramp (see stopSourceOnly). */
  private voiceNode: GainNode | null = null;

  status: PlaybackStatus = "stopped";
  private pausedAtSec = 0;
  private playbackStartCtxTime = 0;
  private playbackStartOffsetSec = 0;
  /** The one gain fade in progress (in, out, pause or resume), if any. Every
      fade goes through beginFade(), which cancels the one before it, so a
      timer left over from an earlier fade can never end a later one (05-09). */
  private fadeTimer: number | null = null;
  fadingIn = false;
  fadingOut = false;

  cue: Cue;

  constructor(ctx: AudioContext, destination: AudioNode, buffer: AudioBuffer, cue: Cue) {
    this.ctx = ctx;
    this.buffer = buffer;
    this.cue = cue;
    this.gainNode = ctx.createGain();
    this.envelopeGainNode = ctx.createGain();
    this.duckGainNode = ctx.createGain();
    this.gainNode.connect(this.envelopeGainNode);
    this.envelopeGainNode.connect(this.duckGainNode);
    this.duckGainNode.connect(destination);
    this.applyStaticSettings();
  }

  /**
   * Follow the cue's level ride for wherever playback actually is.
   *
   * Driven from the position rather than scheduled once at launch, because the
   * position is not a straight line: a vamp loops back over the same seconds,
   * and pausing or seeking jumps it outright. Reading the offset off the clock
   * each tick is right in all of those without a special case for any of them.
   * Nothing is written while the level is steady, so a cue with no ride — or
   * one sitting between points — costs nothing.
   */
  syncVolumeEnvelope(immediate = false) {
    const target = volumeOffsetDbAt(this.cue.volumePoints, this.currentPositionSec());
    if (!immediate && Math.abs(target - this.envelopeDb) < 0.01) return;
    rampParamDb(this.ctx, this.envelopeGainNode.gain, this.envelopeDb, target, immediate ? 0 : ENVELOPE_RAMP_MS);
    this.envelopeDb = target;
  }

  /** Back to a flat level, with no ramp — for a cue that has stopped. */
  private resetVolumeEnvelope() {
    if (this.envelopeDb === 0) return;
    rampParamDb(this.ctx, this.envelopeGainNode.gain, this.envelopeDb, 0, 0);
    this.envelopeDb = 0;
  }

  /** 0 = no ducking (unity). Ramped so the dip isn't audible as a click. */
  setDuckAttenuationDb(db: number, rampMs = DUCK_RAMP_SEC * 1000) {
    rampParamDb(this.ctx, this.duckGainNode.gain, gainToDb(this.duckGainNode.gain.value), db, rampMs);
  }

  updateCue(cue: Cue) {
    this.cue = cue;
    this.applyStaticSettings();
  }

  private applyStaticSettings() {
    // Only snap gain when not mid-fade (fades manage gain themselves while active)
    if (this.fadeTimer === null) {
      this.gainNode.gain.cancelScheduledValues(this.ctx.currentTime);
      this.gainNode.gain.setValueAtTime(dbToGain(this.cue.volumeDb), this.ctx.currentTime);
    }
  }

  private trimBounds() {
    const inSec = Math.max(0, Math.min(this.cue.trimInSec, this.buffer.duration));
    const outSec =
      this.cue.trimOutSec > 0 ? Math.min(this.cue.trimOutSec, this.buffer.duration) : this.buffer.duration;
    return { inSec, outSec: Math.max(outSec, inSec + 0.001) };
  }

  /** Forget the fade in progress. Its gain ramp is left alone: whoever calls
      this either starts a new ramp from the current level or stops the source. */
  private clearFade() {
    if (this.fadeTimer !== null) {
      window.clearTimeout(this.fadeTimer);
      this.fadeTimer = null;
    }
    this.fadingIn = false;
    this.fadingOut = false;
  }

  /**
   * Ramp the main gain and run `done` once the ramp has finished. The finish is
   * checked against the audio clock, not just the JS timer: if the output
   * stalls mid-fade the timer would fire early and cut the audible fade short
   * (05-12), so it waits again for whatever the audio side still has left.
   */
  private beginFade(direction: "in" | "out", fromDb: number, toDb: number, ms: number, done?: () => void) {
    this.clearFade();
    // A 0 s rise is still given RELEASE_MS, like a 0 s stop: jumping the gain
    // mid-waveform (a resume part-way into a pause fade, or a start or resume
    // from a point that isn't silent) clicks. Short enough to read as instant,
    // so it isn't reported as a fade-in either.
    this.rampGainDb(fromDb, toDb, ms <= 0 && direction === "in" ? RELEASE_MS : ms);
    if (ms <= 0) {
      done?.();
      return;
    }
    this.fadingIn = direction === "in";
    this.fadingOut = direction === "out";
    const endsAt = this.ctx.currentTime + ms / 1000;
    const check = () => {
      // Settled by the audio clock alone: a timer that fires a few ms early
      // waits again rather than calling the fade done before the ramp is.
      const leftMs = (endsAt - this.ctx.currentTime) * 1000;
      if (leftMs > 0) {
        this.fadeTimer = window.setTimeout(check, Math.max(leftMs, 4));
        return;
      }
      this.fadeTimer = null;
      this.fadingIn = false;
      this.fadingOut = false;
      done?.();
    };
    this.fadeTimer = window.setTimeout(check, ms);
  }

  private rampGainDb(fromDb: number, toDb: number, ms: number) {
    rampParamDb(this.ctx, this.gainNode.gain, fromDb, toDb, ms);
  }

  /**
   * The window a loop actually repeats within. 0 in either field means "same
   * as the trim bound", so an untouched cue loops the whole trimmed range —
   * a narrower range only takes effect once the operator actually sets one.
   */
  private loopBounds(inSec: number, outSec: number): { loopStart: number; loopEnd: number } {
    const rawStart = this.cue.loopRangeInSec > 0 ? this.cue.loopRangeInSec : inSec;
    const loopStart = Math.max(inSec, Math.min(rawStart, outSec - 0.05));
    const rawEnd = this.cue.loopRangeOutSec > 0 ? this.cue.loopRangeOutSec : outSec;
    const loopEnd = Math.max(loopStart + 0.05, Math.min(rawEnd, outSec));
    return { loopStart, loopEnd };
  }

  private startSource(offsetSec: number, fadeInMs: number) {
    const { inSec, outSec } = this.trimBounds();
    const clampedOffset = Math.max(inSec, Math.min(offsetSec, outSec));

    const source = this.ctx.createBufferSource();
    source.buffer = this.buffer;
    const voice = this.ctx.createGain();
    source.connect(voice);
    voice.connect(this.gainNode);

    if (this.cue.loop) {
      source.loop = true;
      // A native loop always jumps back to the same loopStart, regardless of
      // where playback was actually started (`clampedOffset` above) — so
      // starting at inSec but looping back to a later point plays the intro
      // once and then only repeats the loop range after that, for free.
      const { loopStart, loopEnd } = this.loopBounds(inSec, outSec);
      source.loopStart = loopStart;
      source.loopEnd = loopEnd;
    }

    source.onended = () => {
      if (this.sourceNode !== source) return;
      this.sourceNode = null;
      this.voiceNode = null;
      source.disconnect();
      voice.disconnect();
      this.clearFade();
      // Ran out while fading to a pause (a short SE, 05-08): it is still a
      // paused cue, parked at the end, so the next press resumes it — which
      // from the end means from the top, with the resume fade.
      if (this.status === "paused") this.pausedAtSec = this.trimBounds().outSec;
      else this.status = "stopped";
    };

    const now = this.ctx.currentTime;
    this.beginFade("in", MUTE_FLOOR_DB, this.cue.volumeDb, Math.max(0, fadeInMs));

    if (this.cue.loop) {
      source.start(now, clampedOffset);
    } else {
      source.start(now, clampedOffset, outSec - clampedOffset);
    }

    this.sourceNode = source;
    this.voiceNode = voice;
    this.playbackStartCtxTime = now;
    this.playbackStartOffsetSec = clampedOffset;
    this.status = "playing";
    // Set the ride's level now rather than waiting for the next poll — 50 ms of
    // full level before a dip would be heard as a bump at the top of the cue.
    this.syncVolumeEnvelope(true);
  }

  /** Play from the trim-in point. */
  play(fadeInMs = 0) {
    this.stopSourceOnly();
    const { inSec } = this.trimBounds();
    this.startSource(inSec, fadeInMs);
  }

  /**
   * Where playback can actually be placed. On a looping cue anything at or past
   * the loop end is unreachable — the browser wraps straight back into the loop
   * — so a request out there would sound from somewhere else entirely, leaving
   * the playhead pointing at a spot the audio never visits.
   */
  private reachablePosition(positionSec: number): number {
    const { inSec, outSec } = this.trimBounds();
    let ceiling = outSec;
    if (this.cue.loop) ceiling = this.loopBounds(inSec, outSec).loopEnd;
    return Math.max(inSec, Math.min(positionSec, ceiling - 0.01));
  }

  /**
   * Start at an arbitrary point, whatever the cue was doing before. Used when
   * auditioning from a spot picked on the waveform: no delay, no fade — the
   * sound should begin exactly where it was asked for.
   */
  playFrom(offsetSec: number) {
    this.clearFade();
    this.stopSourceOnly();
    this.startSource(this.reachablePosition(offsetSec), 0);
  }

  /**
   * Jump to a point while playing (or while paused, to resume from there).
   * A buffer source can't be repositioned, so this swaps in a fresh one at the
   * new offset — no fade, since scrubbing to a spot should land on it, not
   * ease in. Paused stays paused: only pausedAtSec moves.
   */
  seekTo(positionSec: number) {
    const target = this.reachablePosition(positionSec);

    if (this.status === "paused") {
      this.clearFade();
      this.stopSourceOnly();
      this.pausedAtSec = target;
      return;
    }
    if (this.status !== "playing") return;

    this.clearFade();
    this.stopSourceOnly();
    this.startSource(target, 0);
  }

  stop() {
    this.clearFade();
    this.stopSourceOnly();
    this.resetVolumeEnvelope();
    this.status = "stopped";
    this.pausedAtSec = 0;
  }

  togglePlayStop(fadeInMs = 0) {
    if (this.status === "stopped") this.play(fadeInMs);
    else this.stop();
  }

/** Freeze in place — unlike stop(), the position is kept for resume(). A
   * non-zero fadeOutMs rides the level down before the source actually stops,
   * rather than cutting it dead; resume() mid-fade catches the same still-live
   * source and ramps it back up instead of restarting, so a quick double-press
   * makes no click. */
  pause(fadeOutMs = 0) {
    if (this.status !== "playing" || !this.sourceNode) return;
    const ms = Math.max(0, fadeOutMs);
    this.status = "paused";

    if (ms === 0) {
      this.clearFade();
      this.pausedAtSec = this.livePositionSec();
      this.stopSourceOnly();
      return;
    }

    const source = this.sourceNode;
    this.beginFade("out", gainToDb(this.gainNode.gain.value), MUTE_FLOOR_DB, ms, () => {
      // Only follow through if nothing (a resume, a fresh play) has since
      // taken this source or moved the cue off "paused".
      if (this.sourceNode === source && this.status === "paused") {
        this.pausedAtSec = this.livePositionSec();
        this.stopSourceOnly();
      }
    });
  }

  resume(fadeInMs = 0) {
    if (this.status !== "paused") return;
    const ms = Math.max(0, fadeInMs);

    // A non-looping source can run out a moment before its ended event is
    // delivered; ramping that one up would report a resume and stay silent.
    if (this.sourceNode && !this.cue.loop && this.livePositionSec() >= this.trimBounds().outSec - 0.01) {
      this.stopSourceOnly();
      this.pausedAtSec = this.trimBounds().outSec;
    }

    if (this.sourceNode) {
      // Still ringing out from an in-progress pause fade (S8): ramp the same
      // source back up from the level it has reached right now, rather than
      // restarting it from pausedAtSec.
      this.beginFade("in", gainToDb(this.gainNode.gain.value), this.cue.volumeDb, ms);
      this.status = "playing";
    } else {
      this.clearFade();
      // A pause that landed on the end has nothing left to resume: starting a
      // zero-length remainder just ends instantly, which reads as the play
      // button doing nothing at all. Short cues hit this constantly — a
      // fade-to-pause keeps advancing the playhead for the whole fade, so any
      // SE shorter than its own fade time ends up parked at the very end.
      const { inSec, outSec } = this.trimBounds();
      const from = this.pausedAtSec >= outSec - 0.05 ? inSec : this.pausedAtSec;
      this.startSource(from, ms);
    }
  }

  togglePlayPause(fadeInMs = 0, fadeOutMs = 0) {
    if (this.status === "stopped") this.play(fadeInMs);
    else if (this.status === "playing") this.pause(fadeOutMs);
    else this.resume(fadeInMs);
  }

  fadeIn(fadeInMs: number) {
    if (this.status === "playing") return;
    if (this.status === "paused") {
      // Restart the held source rather than resume(): resuming ramps up from
      // whatever gain the pause left behind, which for an instant pause is
      // already full volume — no fade would be heard at all.
      this.clearFade();
      this.stopSourceOnly();
      const { inSec, outSec } = this.trimBounds();
      this.startSource(this.pausedAtSec >= outSec - 0.05 ? inSec : this.pausedAtSec, fadeInMs);
      return;
    }
    this.play(fadeInMs);
  }

  /**
   * Silence this cue over `ms` and leave it waiting at the top (the panic stop).
   * Anything still audible fades from the level it is at — including a cue on
   * its way to a pause (S8), which is then forgotten like any other pause. A
   * cue already silent just stops.
   */
  fadeToStop(ms: number) {
    if (ms <= 0 || !this.sourceNode) {
      this.stop();
      return;
    }
    // Mid panic-fade it reads and behaves as S7: a press starts it afresh.
    this.status = "playing";
    this.fadeOut(ms);
  }

  fadeOut(fadeOutMs: number) {
    if (this.status !== "playing" || !this.sourceNode) return;
    const source = this.sourceNode;
    // Starts from the level right now, so a press during a fade-in (S5) fades
    // out from wherever the fade-in had got to.
    this.beginFade("out", gainToDb(this.gainNode.gain.value), MUTE_FLOOR_DB, Math.max(0, fadeOutMs), () => {
      if (this.sourceNode === source) this.stop();
    });
  }

  /**
   * Let go of the current source without a click. It is taken off the shared
   * gain at the level it was sounding and ramped out over a few ms on its own:
   * cut off mid-waveform it clicks, and left on the shared gain it would be
   * cut anyway by whatever comes next — a restart drops that gain to silence
   * at once to fade the new source in.
   */
  private stopSourceOnly() {
    const s = this.sourceNode;
    const voice = this.voiceNode;
    if (!s || !voice) return;
    this.sourceNode = null;
    this.voiceNode = null;
    // The level it was actually sounding at includes the cue's level ride, and
    // it is released past that node: stop() puts the ride back to 0 dB at once,
    // which would otherwise jump a ridden-down cue up for these last ms (C2).
    const levelDb = gainToDb(this.gainNode.gain.value * this.envelopeGainNode.gain.value);
    voice.disconnect();
    voice.connect(this.duckGainNode);
    rampParamDb(this.ctx, voice.gain, levelDb, MUTE_FLOOR_DB, RELEASE_MS);
    s.onended = () => {
      s.disconnect();
      voice.disconnect();
    };
    try {
      s.stop(this.ctx.currentTime + RELEASE_MS / 1000);
    } catch {
      // already stopped
    }
  }

  /**
   * Position derived purely from elapsed context time, ignoring `status`. The
   * source keeps advancing during a pause fade-out even after `status` flips
   * to "paused", so anything capturing where the source *actually* is right
   * now (e.g. pause() freezing pausedAtSec) must not go through
   * currentPositionSec() — that method trusts `status` and would just hand
   * back the stale pausedAtSec instead of the current position.
   */
  private livePositionSec(): number {
    const { inSec, outSec } = this.trimBounds();
    if (this.ctx.currentTime < this.playbackStartCtxTime) return this.playbackStartOffsetSec;
    const elapsed = this.ctx.currentTime - this.playbackStartCtxTime;
    if (this.cue.loop) {
      // A native loop always wraps to the same loopStart regardless of where
      // this particular playback began (see startSource) — so the first pass
      // runs from playbackStartOffsetSec to loopStart (the "intro", possibly
      // zero-length if we started at or past loopStart already, e.g. on
      // resume), and every pass after that is bounded by [loopStart, loopEnd).
      const { loopStart, loopEnd } = this.loopBounds(inSec, outSec);
      const introSpan = loopStart - this.playbackStartOffsetSec;
      if (elapsed < introSpan) return this.playbackStartOffsetSec + elapsed;
      const loopSpan = loopEnd - loopStart;
      return loopStart + ((elapsed - introSpan) % loopSpan);
    }
    return Math.min(outSec, this.playbackStartOffsetSec + elapsed);
  }

  currentPositionSec(): number {
    if (this.status === "playing") return this.livePositionSec();
    // Still sounding on its way to the pause (S8): report where the audio is.
    if (this.status === "paused") return this.sourceNode ? this.livePositionSec() : this.pausedAtSec;
    return this.trimBounds().inSec;
  }

  dispose() {
    this.clearFade();
    this.stopSourceOnly();
    this.gainNode.disconnect();
    this.envelopeGainNode.disconnect();
    this.duckGainNode.disconnect();
  }
}

export class AudioEngine {
  private ctx: AudioContext;
  private masterGain: GainNode;
  /** 「下げる」. Its own stage after the master, so it lowers everything — new
      cues included — by the same 12 dB on top of any ducking, and the master
      knob's value is left as the operator set it. */
  private lowerGain: GainNode;
  private lowered = false;
  private players = new Map<string, CuePlayback>();
  private buffers = new Map<string, AudioBuffer>();
  private progressListeners = new Set<ProgressListener>();
  private tickHandle: number | null = null;

  /** cueId -> its duck amount, for every duck-enabled cue currently playing. */
  private activeDuckers = new Map<string, number>();

  constructor() {
    this.ctx = new AudioContext();
    this.masterGain = this.ctx.createGain();
    this.lowerGain = this.ctx.createGain();
    this.masterGain.connect(this.lowerGain);
    this.lowerGain.connect(this.ctx.destination);
    this.startProgressLoop();
  }

  async resume() {
    if (this.ctx.state === "suspended") await this.ctx.resume();
  }

  /** Whether sound actually comes out right now. */
  isRunning(): boolean {
    return this.ctx.state === "running";
  }

  /**
   * Wake the audio output for a press, but give up after `timeoutMs`: a press
   * the operator made must sound now or not at all, never later by itself
   * once the output finally comes back (05-12).
   */
  async ensureRunning(timeoutMs = 200): Promise<boolean> {
    if (this.isRunning()) return true;
    const deadline = performance.now() + timeoutMs;
    await Promise.race([
      this.ctx.resume().catch(() => undefined),
      new Promise((resolve) => window.setTimeout(resolve, timeoutMs)),
    ]);
    // Judged by the clock, not by which promise won: a busy main thread can
    // deliver the timeout late, after the output has come back.
    return this.isRunning() && performance.now() <= deadline;
  }

  /** 「下げる」 on or off: 12 dB down over 0.7 s, back over 0.5 s, from wherever
      the level is now (so flipping it mid-ramp does not jump). */
  setLowered(on: boolean) {
    if (on === this.lowered) return;
    this.lowered = on;
    const from = gainToDb(this.lowerGain.gain.value);
    rampParamDb(this.ctx, this.lowerGain.gain, from, on ? LOWER_DB : 0, on ? LOWER_DOWN_MS : LOWER_UP_MS);
  }

  isLowered(): boolean {
    return this.lowered;
  }

  setMasterVolumeDb(db: number) {
    this.masterGain.gain.setTargetAtTime(dbToGain(db), this.ctx.currentTime, 0.01);
  }

  /** Browser-mode only: synthesize a tone so the UI can be exercised without real files. */
  registerSynthBuffer(cueId: string, durationSec: number, baseFreq: number): number {
    const sampleRate = this.ctx.sampleRate;
    const length = Math.floor(durationSec * sampleRate);
    const buffer = this.ctx.createBuffer(2, length, sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const data = buffer.getChannelData(ch);
      for (let i = 0; i < length; i++) {
        const t = i / sampleRate;
        const env = Math.min(1, t / 0.05) * Math.min(1, (durationSec - t) / 0.5);
        data[i] =
          0.18 *
          env *
          (Math.sin(2 * Math.PI * baseFreq * t) + 0.4 * Math.sin(2 * Math.PI * baseFreq * 2 * t));
      }
    }
    this.buffers.set(cueId, buffer);
    return durationSec;
  }

  /** Reuse an already-decoded buffer for a new cue id — no need to re-read the file. */
  cloneBuffer(sourceCueId: string, newCueId: string): boolean {
    const buffer = this.buffers.get(sourceCueId);
    if (!buffer) return false;
    this.buffers.set(newCueId, buffer);
    return true;
  }

  /** Decode only. Nothing is attached to a cue until setCueBuffer(), so the
      caller can check the cue still wants this file once the decode is done. */
  async decodeAudio(bytes: Uint8Array): Promise<AudioBuffer> {
    const arrayBuffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
    return this.ctx.decodeAudioData(arrayBuffer);
  }

  /**
   * Attach decoded audio to a cue. A player already built for this cue holds
   * the buffer it was built with, so it is dropped here — otherwise a cue that
   * had been played once would go on sounding its old file after a new one was
   * assigned, until the app was restarted.
   */
  setCueBuffer(cueId: string, buffer: AudioBuffer): number {
    this.buffers.set(cueId, buffer);
    const player = this.players.get(cueId);
    if (player && player.buffer !== buffer) this.dropPlayer(cueId);
    return buffer.duration;
  }

  private dropPlayer(cueId: string) {
    this.players.get(cueId)?.dispose();
    this.players.delete(cueId);
    if (this.activeDuckers.delete(cueId)) this.applyDucking();
  }

  private getOrCreatePlayer(cue: Cue): CuePlayback | undefined {
    const buffer = this.buffers.get(cue.id);
    if (!buffer) return undefined;
    let player = this.players.get(cue.id);
    if (!player) {
      player = new CuePlayback(this.ctx, this.masterGain, buffer, cue);
      this.players.set(cue.id, player);
    } else {
      player.updateCue(cue);
    }
    player.setDuckAttenuationDb(this.duckDbFor(cue.id));
    return player;
  }

  syncCueSettings(cue: Cue) {
    this.players.get(cue.id)?.updateCue(cue);
  }

  getBufferDuration(cueId: string): number | undefined {
    return this.buffers.get(cueId)?.duration;
  }

  hasBuffer(cueId: string): boolean {
    return this.buffers.has(cueId);
  }

  /** Every cue id currently holding decoded audio (used to prune after undo/redo). */
  loadedCueIds(): string[] {
    return [...this.buffers.keys()];
  }

  /**
   * Min/max pairs per horizontal pixel bucket, across all channels, over the
   * time window [startSec, endSec). Narrowing the window is what makes zooming
   * show more detail rather than just stretching the same samples.
   * Returns a flat array of [min, max, min, max, ...] with `buckets` pairs.
   */
  getPeaks(cueId: string, buckets: number, startSec = 0, endSec?: number): Float32Array | undefined {
    const buffer = this.buffers.get(cueId);
    if (!buffer || buckets <= 0) return undefined;

    const sampleRate = buffer.sampleRate;
    const from = Math.max(0, Math.min(buffer.length - 1, Math.floor(startSec * sampleRate)));
    const to = Math.max(from + 1, Math.min(buffer.length, Math.ceil((endSec ?? buffer.duration) * sampleRate)));

    const out = new Float32Array(buckets * 2);
    const channels: Float32Array[] = [];
    for (let ch = 0; ch < buffer.numberOfChannels; ch++) channels.push(buffer.getChannelData(ch));

    const step = (to - from) / buckets;
    for (let b = 0; b < buckets; b++) {
      const start = from + Math.floor(b * step);
      const end = Math.max(start + 1, Math.min(to, from + Math.floor((b + 1) * step)));
      let min = 0;
      let max = 0;
      for (const data of channels) {
        for (let i = start; i < end; i++) {
          const v = data[i];
          if (v < min) min = v;
          if (v > max) max = v;
        }
      }
      out[b * 2] = min;
      out[b * 2 + 1] = max;
    }
    return out;
  }

  /** Run the cue's independent start/end settings from one pad press. */
  triggerCue(cue: Cue): TriggerResult {
    const player = this.getOrCreatePlayer(cue);
    if (!player) return "noBuffer";
    if (player.status === "paused") {
      // Coming back is a switch too: whatever other 切替 cue took over ends.
      this.endOtherSwitchCues(cue);
      // The "in" direction, so it takes the cue's fade-IN seconds — 0 by
      // default, which is why a press brings a held cue straight back.
      player.resume(resumeFadeMs(cue));
      return "resumed";
    }
    if (player.status === "playing") {
      // Already on its way out? Then the press means "play it", not "end it
      // again" — re-fading a dying cue just runs it to silence and reads as a
      // dead button. Common on SEs, which usually end on a fade.
      if (player.fadingOut) {
        this.startCue(cue);
        return "restarted";
      }
      this.endCue(cue);
      return "ended";
    }
    this.startCue(cue);
    return "started";
  }

  /**
   * Swap which "切替" cue is sounding. Only other cues set to 切替 are ended,
   * so a looping ambience on a plain play/stop pad keeps running underneath.
   * Each one ends the way it is set to end — stop, fade out, or pause (2026-12-02,
   * 未決 7) — so 0 s gives a hard cut and a fade gives a crossfade without any
   * extra setting. One already on its way out is left to finish.
   */
  private startCue(cue: Cue) {
    this.endOtherSwitchCues(cue);
    const player = this.getOrCreatePlayer(cue);
    if (cue.startAction === "fade") player?.play(cue.fadeInMs);
    else player?.play();
  }

  private endOtherSwitchCues(cue: Cue) {
    if (cue.startAction !== "switch") return;
    for (const [id, player] of this.players) {
      if (id === cue.id) continue;
      if (player.cue.startAction !== "switch" || player.status !== "playing" || player.fadingOut) continue;
      this.endCue(player.cue);
    }
  }

  /** Press once to start, press again to pause, press again to resume in place. */
  endCue(cue: Cue) {
    const player = this.players.get(cue.id);
    if (!player || player.status !== "playing") return;
    if (cue.endAction === "fade" && cue.fadeOutMs > 0) player.fadeOut(cue.fadeOutMs);
    else if (cue.endAction === "pause") player.pause(pauseFadeMs(cue));
    else player.stop();
  }

  /** End one cue the way that cue is configured to end. */
  stopCue(cue: Cue) {
    this.endCue(cue);
  }

  /**
   * Stop everything. With `fadeMs` (0.5 s on the show screen), whatever is
   * sounding fades from its current level instead of cutting dead. Each fade
   * belongs to the source it started on, so a cue pressed again during it
   * plays normally and is not caught by the stop.
   */
  stopAll(fadeMs = 0) {
    for (const player of this.players.values()) player.fadeToStop(fadeMs);
  }

  removeCue(cueId: string) {
    this.dropPlayer(cueId);
    this.buffers.delete(cueId);
  }

  /** Move a sounding (or paused) cue's playhead. No-op if it isn't loaded. */
  seekCue(cueId: string, positionSec: number) {
    this.players.get(cueId)?.seekTo(positionSec);
  }

  /*
   * Audition controls for the inspector. Unlike triggerCue(), these ignore the
   * cue's configured start/end actions — while editing a sheet you want the
   * button you pressed to do exactly what it says, not what the pad would do.
   */

  /** Start, or resume from where a pause left off. Takes the cue itself since
   *  a never-played cue has no player yet and one must be built for it. */
  playCue(cue: Cue) {
    const player = this.getOrCreatePlayer(cue);
    if (!player) return;
    if (player.status === "paused") player.resume();
    else if (player.status === "stopped") player.play();
  }

  /** Play from a specific point regardless of what the cue was doing. */
  playCueFrom(cue: Cue, positionSec: number) {
    this.getOrCreatePlayer(cue)?.playFrom(positionSec);
  }

  pauseCue(cueId: string) {
    this.players.get(cueId)?.pause();
  }

  stopCueNow(cueId: string) {
    this.players.get(cueId)?.stop();
  }

  fadeOutCue(cueId: string, fadeOutMs: number) {
    this.players.get(cueId)?.fadeOut(fadeOutMs);
  }

  /** Takes the cue itself: fading in may be the first thing that ever plays it. */
  fadeInCue(cue: Cue, fadeInMs: number) {
    this.getOrCreatePlayer(cue)?.fadeIn(fadeInMs);
  }

  getStatus(cueId: string): PlaybackStatus {
    return this.players.get(cueId)?.status ?? "stopped";
  }

  onProgress(listener: ProgressListener): () => void {
    this.progressListeners.add(listener);
    return () => {
      this.progressListeners.delete(listener);
    };
  }

  /**
   * Timer-driven rather than requestAnimationFrame: rAF is suspended whenever the
   * window is hidden or not compositing, which would freeze the remaining-time
   * readout mid-show.
   */
  private startProgressLoop() {
    this.tickHandle = window.setInterval(() => {
      let duckingChanged = false;

      for (const [cueId, player] of this.players) {
        // Ducking follows what each cue is doing now rather than play()/stop()
        // call sites: a cue that finishes on its own (no explicit stop call)
        // still needs to release whatever it was ducking. Comparing against the
        // registered state, not the status edge, is also what lets a duck go
        // when 他を下げる is switched off while the cue is sounding — checking
        // the flag only at the edge left the others ducked for good.
        const shouldDuck = player.cue.duckOthers && player.status === "playing";
        const registered = this.activeDuckers.get(cueId);
        if (shouldDuck && registered !== player.cue.duckAmountDb) {
          this.activeDuckers.set(cueId, player.cue.duckAmountDb);
          duckingChanged = true;
        } else if (!shouldDuck && registered !== undefined) {
          this.activeDuckers.delete(cueId);
          duckingChanged = true;
        }
        player.syncVolumeEnvelope();

        const progress: CueProgress = {
          status: player.status,
          positionSec: player.currentPositionSec(),
          fadingIn: player.fadingIn,
          fadingOut: player.fadingOut,
        };
        for (const listener of this.progressListeners) listener(cueId, progress);
      }

      if (duckingChanged) this.applyDucking();
    }, 50);
  }

  /**
   * How far one cue is currently ducked. The duck spares whichever cue is doing
   * the ducking (it shouldn't dip itself); the strongest active duck wins. The
   * show's "下げる" is a separate stage after the master (setLowered).
   */
  private duckDbFor(cueId: string): number {
    let attenuation = 0;
    for (const amount of this.activeDuckers.values()) attenuation = Math.min(attenuation, amount);
    return this.activeDuckers.has(cueId) ? 0 : attenuation;
  }

  /** The strongest active duck wins; every non-ducking cue dips to match. */
  private applyDucking(rampMs?: number) {
    for (const [cueId, player] of this.players) {
      player.setDuckAttenuationDb(this.duckDbFor(cueId), rampMs);
    }
  }

  dispose() {
    if (this.tickHandle !== null) window.clearInterval(this.tickHandle);
    for (const player of this.players.values()) player.dispose();
    this.players.clear();
  }
}

export const audioEngine = new AudioEngine();
export { dbToGain, MUTE_FLOOR_DB };
