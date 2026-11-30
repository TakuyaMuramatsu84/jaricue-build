import { useAppStore } from "../store";
import { audioEngine } from "../audioEngine";
import { resolveCue } from "../types";

/** Run one action against a cue. Pads and on-screen buttons both go through here. */
export function fireTrigger(cueId: string) {
  const { cues } = useAppStore.getState();
  const cue = cues.find((c) => c.id === cueId);
  if (!cue) return;
  audioEngine.resume();
  // A shortcut has no audio of its own — it drives the cue it points at.
  audioEngine.triggerCue(resolveCue(cues, cue));
}
