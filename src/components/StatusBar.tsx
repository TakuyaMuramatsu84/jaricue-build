import { useAppStore } from "../store";
import { PrepIcon } from "./prepIcons";

/**
 * Unobtrusive bottom notice pill for `statusNotice` and `lastError`.
 * Stays absent when there is nothing to report so the prep screen keeps
 * the mockup's clean bottom edge.
 */
export function StatusBar() {
  const statusNotice = useAppStore((s) => s.statusNotice);
  const clearStatusNotice = useAppStore((s) => s.clearStatusNotice);
  const lastError = useAppStore((s) => s.lastError);
  const clearError = useAppStore((s) => s.clearError);

  if (!statusNotice && !lastError) return null;

  return (
    <div className="prep-notice-stack" role="status" aria-live="polite">
      {lastError && (
        <div className="prep-toast err">
          <PrepIcon name="err" />
          <span className="prep-toast-text">{lastError}</span>
          <button type="button" className="prep-toast-close" onClick={clearError}>
            閉じる
          </button>
        </div>
      )}
      {statusNotice && (
        <div className="prep-toast">
          <span className="prep-toast-text">{statusNotice}</span>
          <button type="button" className="prep-toast-close" onClick={clearStatusNotice}>
            閉じる
          </button>
        </div>
      )}
    </div>
  );
}
