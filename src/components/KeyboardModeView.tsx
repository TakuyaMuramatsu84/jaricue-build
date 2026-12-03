import { useAppStore } from "../store";
import { ShowStage } from "./ShowStage";

/**
 * Keyboard mode (仕様 §4.6): the same show screen, with each pad's key shown
 * on it and the keys firing the pads on the current page. Space does nothing
 * here (A08 removed Space-advance).
 */
export function KeyboardModeView() {
  const toggleKeyboardVisible = useAppStore((s) => s.toggleKeyboardVisible);
  return <ShowStage keyboard onClose={toggleKeyboardVisible} />;
}
