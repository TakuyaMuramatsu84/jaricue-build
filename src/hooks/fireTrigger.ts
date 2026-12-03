import { useAppStore } from "../store";
import { audioEngine, type TriggerResult } from "../audioEngine";
import { resolveCue } from "../types";

/**
 * What a press did, for the pad to show. "loading" and "failed" split the
 * engine's "noBuffer" using what the store knows about the load (S1 / S2).
 */
export type PressResult = Exclude<TriggerResult, "noBuffer"> | "loading" | "failed";

/**
 * Run one action against a cue. Pads and on-screen buttons both go through here.
 *
 * A press that cannot sound right now — no audio yet, or an output that will not
 * wake — does nothing and says so; it is never queued to go off later (05-03,
 * 05-12). The press is acted on as soon as the output is running, so in the
 * normal case there is no wait at all.
 */
export async function fireTrigger(cueId: string): Promise<PressResult | undefined> {
  const { cues } = useAppStore.getState();
  const cue = cues.find((c) => c.id === cueId);
  if (!cue) return undefined;
  // A shortcut has no audio of its own — it drives the cue it points at.
  const target = resolveCue(cues, cue);
  if (!audioEngine.hasBuffer(target.id)) return loadState(target.id);
  if (!(await audioEngine.ensureRunning())) return "suspended";
  const result = audioEngine.triggerCue(target);
  if (result === "started" || result === "restarted" || result === "resumed") {
    useAppStore.getState().noteRecentCue(target.id);
  }
  return result === "noBuffer" ? loadState(target.id) : result;
}

function loadState(cueId: string): "loading" | "failed" {
  const { missingCueIds, cueLoadErrors } = useAppStore.getState();
  return missingCueIds.includes(cueId) || cueId in cueLoadErrors ? "failed" : "loading";
}
