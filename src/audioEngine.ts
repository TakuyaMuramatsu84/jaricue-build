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
  /** Mid fade-out: still audible, but on its way out. */
  fadingOut: boolean;
  /** Repeating its loop range and waiting for the press that lets it go on. */
  vamping: boolean;
  /** Which pass of the loop range is sounding, 1-based. 0 before the first. */
  loopPass: number;
}

export interface AudioOutputDevice {
  deviceId: string;
  label: string;
}

export interface AudioDeviceList {
  devices: AudioOutputDevice[];
  /** True when the OS exposed devices but the browser withheld their names. */
  labelsHidden: boolean;
}

type ProgressListener = (cueId: string, progress: CueProgress) => void;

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

  status: PlaybackStatus = "stopped";
  private pausedAtSec = 0;
  private playbackStartCtxTime = 0;
  private playbackStartOffsetSec = 0;
  private pendingDelayTimer: number | null = null;
  private pauseFadeTimer: number | null = null;
  private fading = false;
  fadingOut = false;
  /** Set once a vamp has been let go: the native loop is off and the source is
      running out to the trim-out, so the position math goes linear again. */
  private loopReleased = false;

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

  /**
   * Let a counted vamp go by itself.
   *
   * Called during the pass that should be the last: releasing mid-pass is how
   * the loop ends cleanly, since the source plays the pass out before carrying
   * on. So asking for four passes releases while the fourth is sounding, and
   * four are heard.
   */
  autoReleaseIfCounted() {
    const after = this.cue.loopReleaseAfter;
    if (after <= 0 || !this.isVamping()) return;
    if (this.loopPassCount() >= after) this.releaseLoop();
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
    if (!this.fading) {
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

  private clearPendingDelay() {
    if (this.pendingDelayTimer !== null) {
      window.clearTimeout(this.pendingDelayTimer);
      this.pendingDelayTimer = null;
    }
  }

  private clearPauseFadeTimer() {
    if (this.pauseFadeTimer !== null) {
      window.clearTimeout(this.pauseFadeTimer);
      this.pauseFadeTimer = null;
    }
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
    // A fresh source always starts out looping again, even if the last one was
    // let go — otherwise a vamp could only ever be used once per launch.
    this.loopReleased = false;

    const source = this.ctx.createBufferSource();
    source.buffer = this.buffer;
    source.connect(this.gainNode);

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
      if (this.sourceNode === source) {
        this.sourceNode = null;
        this.status = "stopped";
      }
    };

    const now = this.ctx.currentTime;
    this.fading = fadeInMs > 0;
    this.fadingOut = false;
    if (fadeInMs > 0) {
      this.rampGainDb(MUTE_FLOOR_DB, this.cue.volumeDb, fadeInMs);
      window.setTimeout(() => {
        this.fading = false;
      }, fadeInMs);
    } else {
      this.rampGainDb(MUTE_FLOOR_DB, this.cue.volumeDb, 0);
    }

    if (this.cue.loop) {
      source.start(now, clampedOffset);
    } else {
      source.start(now, clampedOffset, outSec - clampedOffset);
    }

    this.sourceNode = source;
    this.playbackStartCtxTime = now;
    this.playbackStartOffsetSec = clampedOffset;
    this.status = "playing";
    // Set the ride's level now rather than waiting for the next poll — 50 ms of
    // full level before a dip would be heard as a bump at the top of the cue.
    this.syncVolumeEnvelope(true);
  }

  /** Pressed, but its delay has not run out: "playing" with nothing sounding yet. */
  get waitingForDelay(): boolean {
    return this.pendingDelayTimer !== null;
  }

  /** Repeating its loop range, waiting to be let go. */
  isVamping(): boolean {
    return (
      this.status === "playing" &&
      this.cue.loop &&
      this.cue.loopUntilRelease &&
      !this.loopReleased &&
      this.sourceNode !== null
    );
  }

  /** Which pass of the loop range is sounding (1-based; 0 during the intro). */
  loopPassCount(): number {
    if (!this.isVamping()) return 0;
    const { inSec, outSec } = this.trimBounds();
    const { loopStart, loopEnd } = this.loopBounds(inSec, outSec);
    const elapsed = this.ctx.currentTime - this.playbackStartCtxTime;
    const introSpan = loopStart - this.playbackStartOffsetSec;
    if (elapsed < introSpan) return 0;
    const loopSpan = loopEnd - loopStart;
    if (loopSpan <= 0) return 0;
    return Math.floor((elapsed - introSpan) / loopSpan) + 1;
  }

  /**
   * Let a vamp go. Clearing `loop` on a live source doesn't cut anything — the
   * source simply stops wrapping at loopEnd, so the pass that is sounding plays
   * out in full and runs straight on into the rest of the take. That is what
   * makes the join seamless: the source never stops, so there is nothing to
   * click. From here the position is linear again, so the start reference is
   * rebased to now and the end scheduled by hand (a looping source was started
   * without a duration, so nothing would otherwise stop it at the trim-out).
   */
  releaseLoop(): boolean {
    if (!this.isVamping() || !this.sourceNode) return false;
    const { outSec } = this.trimBounds();
    const now = this.ctx.currentTime;
    const pos = this.livePositionSec();

    this.sourceNode.loop = false;
    this.loopReleased = true;
    this.playbackStartCtxTime = now;
    this.playbackStartOffsetSec = pos;
    try {
      this.sourceNode.stop(now + Math.max(0, outSec - pos));
    } catch {
      // already scheduled or stopped
    }
    return true;
  }

  /** Play from the trim-in point. */
  play(fadeInMs = 0) {
    this.clearPendingDelay();
    this.stopSourceOnly();
    const { inSec } = this.trimBounds();
    const delay = Math.max(0, this.cue.delayMs);
    if (delay > 0) {
      this.status = "playing";
      this.pendingDelayTimer = window.setTimeout(() => {
        this.pendingDelayTimer = null;
        this.startSource(inSec, fadeInMs);
      }, delay);
    } else {
      this.startSource(inSec, fadeInMs);
    }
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
    if (this.cue.loop && !this.loopReleased) ceiling = this.loopBounds(inSec, outSec).loopEnd;
    return Math.max(inSec, Math.min(positionSec, ceiling - 0.01));
  }

  /**
   * Start at an arbitrary point, whatever the cue was doing before. Used when
   * auditioning from a spot picked on the waveform: no delay, no fade — the
   * sound should begin exactly where it was asked for.
   */
  playFrom(offsetSec: number) {
    this.clearPendingDelay();
    this.clearPauseFadeTimer();
    this.stopSourceOnly();
    this.fading = false;
    this.fadingOut = false;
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
      this.clearPauseFadeTimer();
      this.stopSourceOnly();
      this.pausedAtSec = target;
      this.fading = false;
      this.fadingOut = false;
      return;
    }
    if (this.status !== "playing") return;

    this.clearPendingDelay();
    this.clearPauseFadeTimer();
    this.stopSourceOnly();
    this.fading = false;
    this.fadingOut = false;
    this.startSource(target, 0);
  }

  stop() {
    this.clearPendingDelay();
    this.clearPauseFadeTimer();
    this.stopSourceOnly();
    this.resetVolumeEnvelope();
    this.status = "stopped";
    this.pausedAtSec = 0;
    this.fading = false;
    this.fadingOut = false;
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
    // Still waiting out its delay: nothing is sounding yet, so ending it means
    // calling the start off. Otherwise the pending start fires later anyway.
    if (this.waitingForDelay) {
      this.stop();
      return;
    }
    if (this.status !== "playing" || !this.sourceNode) return;
    const ms = Math.max(0, fadeOutMs);
    this.status = "paused";
    this.clearPendingDelay();

    if (ms === 0) {
      this.pausedAtSec = this.livePositionSec();
      this.stopSourceOnly();
      this.fading = false;
      this.fadingOut = false;
      return;
    }

    this.fading = true;
    this.fadingOut = true;
    this.rampGainDb(gainToDb(this.gainNode.gain.value), MUTE_FLOOR_DB, ms);

    const source = this.sourceNode;
    this.clearPauseFadeTimer();
    this.pauseFadeTimer = window.setTimeout(() => {
      this.pauseFadeTimer = null;
      this.fading = false;
      this.fadingOut = false;
      // Only follow through if nothing (a resume, a fresh play) has since
      // taken this source or moved the cue off "paused".
      if (this.sourceNode === source && this.status === "paused") {
        this.pausedAtSec = this.livePositionSec();
        this.stopSourceOnly();
      }
    }, ms);
  }

  resume(fadeInMs = 0) {
    if (this.status !== "paused") return;
    this.clearPauseFadeTimer();
    const ms = Math.max(0, fadeInMs);

    if (this.sourceNode) {
      // Still ringing out from an in-progress pause fade: ramp the same
      // source back up rather than restarting it from pausedAtSec.
      const fromDb = gainToDb(this.gainNode.gain.value);
      if (ms > 0) {
        this.fading = true;
        this.rampGainDb(fromDb, this.cue.volumeDb, ms);
        window.setTimeout(() => {
          this.fading = false;
        }, ms);
      } else {
        this.rampGainDb(fromDb, this.cue.volumeDb, 0);
      }
      this.fadingOut = false;
      this.status = "playing";
    } else {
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
      this.clearPauseFadeTimer();
      this.stopSourceOnly();
      this.fading = false;
      this.fadingOut = false;
      const { inSec, outSec } = this.trimBounds();
      this.startSource(this.pausedAtSec >= outSec - 0.05 ? inSec : this.pausedAtSec, fadeInMs);
      return;
    }
    this.play(fadeInMs);
  }

  fadeOut(fadeOutMs: number) {
    // As in pause(): a cue still in its delay has nothing to fade.
    if (this.waitingForDelay) {
      this.stop();
      return;
    }
    if (this.status !== "playing" || !this.sourceNode) return;
    this.fading = true;
    this.fadingOut = true;
    const ms = Math.max(0, fadeOutMs);
    this.rampGainDb(gainToDb(this.gainNode.gain.value), MUTE_FLOOR_DB, ms);
    const source = this.sourceNode;
    window.setTimeout(() => {
      // Bail entirely if this cue has been re-triggered since: the fade belongs
      // to a source that's already gone, and clearing `fading` here would
      // release the guard protecting the new playback's own fade-in.
      if (this.sourceNode !== source) return;
      this.fading = false;
      this.stop();
    }, ms);
  }

  private stopSourceOnly() {
    if (this.sourceNode) {
      const s = this.sourceNode;
      s.onended = null;
      try {
        s.stop();
      } catch {
        // already stopped
      }
      s.disconnect();
      this.sourceNode = null;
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
    if (this.cue.loop && !this.loopReleased) {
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
    if (this.status === "paused") return this.pausedAtSec;
    return this.trimBounds().inSec;
  }

  dispose() {
    this.clearPendingDelay();
    this.clearPauseFadeTimer();
    this.stopSourceOnly();
    this.gainNode.disconnect();
    this.envelopeGainNode.disconnect();
    this.duckGainNode.disconnect();
  }
}

export class AudioEngine {
  private ctx: AudioContext;
  private masterGain: GainNode;
  private players = new Map<string, CuePlayback>();
  private buffers = new Map<string, AudioBuffer>();
  private progressListeners = new Set<ProgressListener>();
  private tickHandle: number | null = null;

  /** cueId -> its duck amount, for every duck-enabled cue currently playing. */
  private activeDuckers = new Map<string, number>();
  /** Operator-held duck over everything; 0 when the button isn't down. */
  private manualDuckDb = 0;

  /**
   * Audition playback for the waveform editor — click anywhere to hear that
   * point. Deliberately isolated from CuePlayback (its own source/gain,
   * ignores trim/loop/fade/duck entirely) so scrubbing around while picking a
   * trim point can never perturb the real per-cue playback state machine.
   */
  private previewGain: GainNode;
  private previewSource: AudioBufferSourceNode | null = null;
  private previewStartCtxTime = 0;
  private previewStartOffsetSec = 0;
  private previewCueId: string | null = null;
  private previewLoop: { start: number; end: number } | null = null;

  constructor() {
    this.ctx = new AudioContext();
    this.masterGain = this.ctx.createGain();
    this.masterGain.connect(this.ctx.destination);
    this.previewGain = this.ctx.createGain();
    this.previewGain.connect(this.masterGain);
    this.startProgressLoop();
  }

  async resume() {
    if (this.ctx.state === "suspended") await this.ctx.resume();
  }

  setMasterVolumeDb(db: number) {
    this.masterGain.gain.setTargetAtTime(dbToGain(db), this.ctx.currentTime, 0.01);
  }

  /** Whether this runtime can route audio to a chosen device. */
  get canSelectOutput(): boolean {
    return typeof (this.ctx as unknown as { setSinkId?: unknown }).setSinkId === "function";
  }

  /**
   * Output devices. The browser hides device names until the page has been
   * granted audio permission; `allowPrompt` opts into asking for it. Never
   * prompt on startup — that surfaces a scary permission dialog unprompted.
   */
  async listOutputDevices(allowPrompt = false): Promise<AudioDeviceList> {
    if (!navigator.mediaDevices?.enumerateDevices) {
      return { devices: [], labelsHidden: false };
    }

    const collect = async () =>
      (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === "audiooutput");

    let outputs = await collect();
    let labelsHidden = outputs.length > 0 && outputs.every((d) => !d.label);

    if (labelsHidden && allowPrompt) {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        for (const track of stream.getTracks()) track.stop();
        outputs = await collect();
        labelsHidden = outputs.length > 0 && outputs.every((d) => !d.label);
      } catch {
        // Permission refused: keep the unlabeled list.
      }
    }

    return {
      devices: outputs.map((d, i) => ({
        deviceId: d.deviceId,
        label: d.label || (d.deviceId === "default" ? "既定のデバイス" : `出力 ${i + 1}`),
      })),
      labelsHidden,
    };
  }

  /** Pass an empty string to follow the system default. */
  async setOutputDevice(deviceId: string): Promise<void> {
    const ctx = this.ctx as unknown as { setSinkId?: (id: string) => Promise<void> };
    if (typeof ctx.setSinkId !== "function") throw new Error("output device selection unsupported");
    await ctx.setSinkId(deviceId === "default" ? "" : deviceId);
  }

  onDeviceChange(listener: () => void): () => void {
    if (!navigator.mediaDevices) return () => {};
    navigator.mediaDevices.addEventListener("devicechange", listener);
    return () => navigator.mediaDevices.removeEventListener("devicechange", listener);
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
  triggerCue(cue: Cue) {
    const player = this.getOrCreatePlayer(cue);
    if (!player) return;
    if (player.status === "paused") {
      // The "in" direction, so it takes the cue's fade-IN seconds — 0 by
      // default, which is why a press brings a held cue straight back.
      player.resume(resumeFadeMs(cue));
      return;
    }
    if (player.status === "playing") {
      // Waiting in a vamp? Then the press is the cue to go on, not to end —
      // the loop plays out the pass it is on and runs into the rest of the
      // take. Ending it is what the *next* press does, as usual.
      if (player.isVamping()) {
        player.releaseLoop();
        return;
      }
      // Already on its way out? Then the press means "play it", not "end it
      // again" — re-fading a dying cue just runs it to silence and reads as a
      // dead button. Common on SEs, which usually end on a fade.
      if (player.fadingOut) this.startCue(cue);
      else this.endCue(cue);
      return;
    }
    this.startCue(cue);
  }

  /**
   * Swap which "切替" cue is sounding. Only other cues set to 切替 are stopped,
   * so a looping ambience on a plain play/stop pad keeps running underneath.
   * Each side uses its own fade time, so 0s gives a hard cut and non-zero
   * values give a crossfade without any extra setting.
   */
  private startCue(cue: Cue) {
    for (const [id, player] of this.players) {
      if (id === cue.id) continue;
      if (cue.startAction !== "switch" || player.cue.startAction !== "switch" || player.status !== "playing") continue;
      this.endCue(player.cue, true);
    }
    const player = this.getOrCreatePlayer(cue);
    if (cue.startAction === "fade") player?.play(cue.fadeInMs);
    else player?.play();
  }

  /** Press once to start, press again to pause, press again to resume in place. */
  endCue(cue: Cue, switching = false) {
    const player = this.players.get(cue.id);
    if (!player || player.status !== "playing") return;
    if (cue.endAction === "fade" && cue.fadeOutMs > 0) player.fadeOut(cue.fadeOutMs);
    else if (cue.endAction === "pause" && !switching) player.pause(pauseFadeMs(cue));
    else player.stop();
  }

  /** End one cue the way that cue is configured to end. */
  stopCue(cue: Cue) {
    this.endCue(cue);
    return;
    /*
    const player = this.players.get(cue.id);
    if (!player || player.status !== "playing") return;
    // Mirror what pressing this cue's pad again would do. A 再生/停止 cue must
    // stop dead even though it carries a fade time for other uses.
    if (cue.endAction === "stop" || cue.fadeOutMs <= 0) player.stop();
    else player.fadeOut(cue.fadeOutMs);
    */
  }

  stopAll() {
    for (const player of this.players.values()) player.stop();
  }

  /**
   * Play a cue's decoded buffer from an arbitrary point, ignoring trim — for
   * scrubbing to find a position, or auditioning a loop range, not the real
   * show. `loopRange`, if given, repeats [start, end) forever instead of
   * playing straight through to the end of the file.
   */
  previewFrom(cueId: string, positionSec: number, volumeDb: number, loopRange?: { start: number; end: number }) {
    const buffer = this.buffers.get(cueId);
    if (!buffer) return;
    this.stopPreview();

    const source = this.ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(this.previewGain);
    if (loopRange) {
      source.loop = true;
      source.loopStart = Math.max(0, Math.min(loopRange.start, buffer.duration - 0.05));
      source.loopEnd = Math.max(source.loopStart + 0.05, Math.min(loopRange.end, buffer.duration));
    }
    source.onended = () => {
      if (this.previewSource === source) {
        this.previewSource = null;
        this.previewCueId = null;
      }
    };

    const now = this.ctx.currentTime;
    this.previewGain.gain.cancelScheduledValues(now);
    this.previewGain.gain.setValueAtTime(dbToGain(volumeDb), now);

    const offset = Math.max(0, Math.min(positionSec, buffer.duration - 0.01));
    source.start(now, offset);

    this.previewSource = source;
    this.previewStartCtxTime = now;
    this.previewStartOffsetSec = offset;
    this.previewCueId = cueId;
    this.previewLoop = loopRange ?? null;
  }

  stopPreview() {
    if (!this.previewSource) return;
    const s = this.previewSource;
    s.onended = null;
    try {
      s.stop();
    } catch {
      // already stopped
    }
    s.disconnect();
    this.previewSource = null;
    this.previewCueId = null;
    this.previewLoop = null;
  }

  /** Null when nothing is previewing, or when the caller asks for a different cue's preview. */
  getPreviewPositionSec(cueId: string): number | null {
    if (!this.previewSource || this.previewCueId !== cueId) return null;
    const elapsed = this.ctx.currentTime - this.previewStartCtxTime;
    if (this.previewLoop) {
      const { start, end } = this.previewLoop;
      const introSpan = start - this.previewStartOffsetSec;
      if (elapsed < introSpan) return this.previewStartOffsetSec + elapsed;
      const span = end - start;
      return start + ((elapsed - introSpan) % span);
    }
    return this.previewStartOffsetSec + elapsed;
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
        const shouldDuck = player.cue.duckOthers && player.status === "playing" && !player.waitingForDelay;
        const registered = this.activeDuckers.get(cueId);
        if (shouldDuck && registered !== player.cue.duckAmountDb) {
          this.activeDuckers.set(cueId, player.cue.duckAmountDb);
          duckingChanged = true;
        } else if (!shouldDuck && registered !== undefined) {
          this.activeDuckers.delete(cueId);
          duckingChanged = true;
        }
        player.autoReleaseIfCounted();
        player.syncVolumeEnvelope();

        const progress: CueProgress = {
          status: player.status,
          positionSec: player.currentPositionSec(),
          fadingOut: player.fadingOut,
          vamping: player.isVamping(),
          loopPass: player.loopPassCount(),
        };
        for (const listener of this.progressListeners) listener(cueId, progress);
      }

      if (duckingChanged) this.applyDucking();
    }, 50);
  }

  /**
   * Hold-to-duck everything that's sounding, for talking over the show without
   * touching any cue's saved volume. Rides the same duck node as the automatic
   * ducking below, so it never fights the fade automation on the main gain.
   */
  setManualDuckDb(db: number, rampMs?: number) {
    this.manualDuckDb = Math.min(0, db);
    this.applyDucking(rampMs);
  }

  /**
   * How far one cue is currently ducked. The automatic duck spares whichever
   * cue is doing the ducking (it shouldn't dip itself), but the manual duck is
   * an operator lowering the room and applies to everything. As everywhere else
   * here, the strongest duck wins rather than the two stacking.
   */
  private duckDbFor(cueId: string): number {
    let attenuation = 0;
    for (const amount of this.activeDuckers.values()) attenuation = Math.min(attenuation, amount);
    const automatic = this.activeDuckers.has(cueId) ? 0 : attenuation;
    return Math.min(automatic, this.manualDuckDb);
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
