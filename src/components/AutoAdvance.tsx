import { useEffect, useRef } from "react";
import { useAppStore } from "../store";
import { useAllCueProgress } from "../hooks/useCueProgress";

/**
 * Moves the playhead on when the cue started by the advance button finishes by
 * itself, so a short effect costs one press instead of two.
 *
 * Renders nothing and lives at the app root: mounting it inside both the pad
 * panel and the show screen would advance twice whenever both are visible.
 */
export function AutoAdvance() {
  const cues = useAppStore((s) => s.cues);
  const playheadIndex = useAppStore((s) => s.playheadIndex);
  const stepFired = useAppStore((s) => s.stepFired);
  const autoAdvance = useAppStore((s) => s.autoAdvance);
  const progress = useAllCueProgress();
  const wasPlaying = useRef(false);

  const cue = cues[playheadIndex];
  const status = cue ? progress[cue.id]?.status : undefined;
  const playing = status === "playing";
  // A pause must not read as "finished" — only a real stop should advance.
  const stopped = status === "stopped";

  useEffect(() => {
    if (!stepFired || !cue) {
      wasPlaying.current = false;
      return;
    }
    if (wasPlaying.current && stopped) autoAdvance();
    wasPlaying.current = playing;
  }, [playing, stopped, stepFired, cue, autoAdvance]);

  return null;
}
