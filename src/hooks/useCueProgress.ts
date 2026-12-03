import { useEffect, useState } from "react";
import { audioEngine } from "../audioEngine";
import type { PlaybackStatus } from "../types";

export interface CueProgressState {
  status: PlaybackStatus;
  positionSec: number;
  /** S5 when playing. */
  fadingIn: boolean;
  /** S7 when playing, S8 when paused. */
  fadingOut: boolean;
}

const IDLE: CueProgressState = {
  status: "stopped",
  positionSec: 0,
  fadingIn: false,
  fadingOut: false,
};

/** Subscribe to one cue's playback progress. */
export function useCueProgress(cueId: string | undefined): CueProgressState {
  const [state, setState] = useState<CueProgressState>(IDLE);

  useEffect(() => {
    // Reset first: the previous cue's progress would otherwise linger until the
    // new one emits, and a cue that isn't loaded never emits at all — leaving
    // the transport and scrubber showing the last cue's playback forever.
    setState(IDLE);
    if (!cueId) return;
    return audioEngine.onProgress((id, progress) => {
      if (id !== cueId) return;
      setState((prev) =>
        prev.status === progress.status &&
        prev.fadingIn === progress.fadingIn &&
        prev.fadingOut === progress.fadingOut &&
        Math.abs(prev.positionSec - progress.positionSec) < 0.02
          ? prev
          : { ...progress },
      );
    });
  }, [cueId]);

  return state;
}

/** Subscribe to progress for every cue at once. */
export function useAllCueProgress(): Record<string, CueProgressState> {
  const [map, setMap] = useState<Record<string, CueProgressState>>({});

  useEffect(() => {
    return audioEngine.onProgress((id, progress) => {
      setMap((prev) => {
        const existing = prev[id];
        if (
          existing &&
          existing.status === progress.status &&
          existing.fadingIn === progress.fadingIn &&
          existing.fadingOut === progress.fadingOut &&
          Math.abs(existing.positionSec - progress.positionSec) < 0.05
        ) {
          return prev;
        }
        return { ...prev, [id]: { ...progress } };
      });
    });
  }, []);

  return map;
}
