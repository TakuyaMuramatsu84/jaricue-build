import { useEffect, useMemo, useState } from "react";
import { useAppStore } from "../store";
import { END_ACTIONS, START_ACTIONS, actionLabel } from "../padLayouts";
import { tagColorHex } from "../tagColors";
import type { EndAction, StartAction } from "../types";

/** Sentinel for "leave this field as each cue already has it". */
const KEEP = "keep";
type StartChoice = StartAction | typeof KEEP;
type EndChoice = EndAction | typeof KEEP;

/**
 * Set the start/end actions on many cues in one pass.
 *
 * Configuring a sheet a cue at a time means two dropdowns per cue; a show with
 * thirty cues is sixty interactions for what is usually three or four distinct
 * behaviours. Here the behaviour is chosen once and ticked onto whichever cues
 * should have it.
 */
export function BulkActionDialog() {
  const open = useAppStore((s) => s.bulkActionOpen);
  const setOpen = useAppStore((s) => s.setBulkActionOpen);
  const allCues = useAppStore((s) => s.cues);
  const applyActionsToCues = useAppStore((s) => s.applyActionsToCues);

  // Shortcuts take their behaviour from the cue they point at, so setting
  // actions on one would silently do nothing — leave them out of the list.
  const cues = useMemo(() => allCues.filter((c) => !c.shortcutOf), [allCues]);

  const [startChoice, setStartChoice] = useState<StartChoice>(KEEP);
  const [endChoice, setEndChoice] = useState<EndChoice>(KEEP);
  const [checked, setChecked] = useState<string[]>([]);

  /**
   * Cues that already behave the way the dialog is currently set to. They start
   * ticked, so the list reads as "these are the cues that will have this
   * behaviour" rather than "these are the ones about to change".
   */
  const alreadyMatching = useMemo(() => {
    if (startChoice === KEEP && endChoice === KEEP) return [];
    return cues
      .filter(
        (c) =>
          (startChoice === KEEP || c.startAction === startChoice) &&
          (endChoice === KEEP || c.endAction === endChoice),
      )
      .map((c) => c.id);
  }, [cues, startChoice, endChoice]);

  // Re-tick from scratch whenever the chosen behaviour changes: what counts as
  // "already matching" has changed with it, so a stale set would be misleading.
  useEffect(() => {
    setChecked(alreadyMatching);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [startChoice, endChoice]);

  useEffect(() => {
    if (!open) return;
    setStartChoice(KEEP);
    setEndChoice(KEEP);
    setChecked([]);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") setOpen(false);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, setOpen]);

  if (!open) return null;

  const nothingChosen = startChoice === KEEP && endChoice === KEEP;
  // Cues that are ticked but don't already behave this way — the actual work.
  const willChange = checked.filter((id) => {
    const cue = cues.find((c) => c.id === id);
    if (!cue) return false;
    return (
      (startChoice !== KEEP && cue.startAction !== startChoice) ||
      (endChoice !== KEEP && cue.endAction !== endChoice)
    );
  });

  function toggle(cueId: string) {
    setChecked((prev) => (prev.includes(cueId) ? prev.filter((id) => id !== cueId) : [...prev, cueId]));
  }

  function apply() {
    applyActionsToCues(checked, {
      ...(startChoice !== KEEP ? { startAction: startChoice } : {}),
      ...(endChoice !== KEEP ? { endAction: endChoice } : {}),
    });
    setOpen(false);
  }

  return (
    <div className="wave-overlay" onPointerDown={(e) => e.target === e.currentTarget && setOpen(false)}>
      <div className="wave-modal bulk-modal">
        <div className="wave-head">
          <div className="wave-title">
            <span>まとめて動作を変更</span>
          </div>
          <button className="btn btn-ghost" onClick={() => setOpen(false)}>
            閉じる
          </button>
        </div>

        <div className="bulk-choices">
          <label className="bulk-choice">
            <span className="bulk-choice-label">始まり方</span>
            <select
              className="prop-select"
              value={startChoice}
              onChange={(e) => setStartChoice(e.target.value as StartChoice)}
            >
              <option value={KEEP}>変更しない</option>
              {START_ACTIONS.map((a) => (
                <option key={a.value} value={a.value}>
                  {a.label}
                </option>
              ))}
            </select>
          </label>
          <label className="bulk-choice">
            <span className="bulk-choice-label">終わり方</span>
            <select
              className="prop-select"
              value={endChoice}
              onChange={(e) => setEndChoice(e.target.value as EndChoice)}
            >
              <option value={KEEP}>変更しない</option>
              {END_ACTIONS.map((a) => (
                <option key={a.value} value={a.value}>
                  {a.label}
                </option>
              ))}
            </select>
          </label>
        </div>

        {nothingChosen ? (
          <div className="bulk-empty">
            上で始まり方か終わり方を選ぶと、その動作にするキューを選べます。
            <br />
            すでにその動作になっているキューは、最初からチェックが入ります。
          </div>
        ) : (
          <>
            <div className="bulk-listhead">
              <span>この動作にするキュー</span>
              <button className="btn btn-ghost tiny" onClick={() => setChecked(cues.map((c) => c.id))}>
                すべて選択
              </button>
              <button className="btn btn-ghost tiny" onClick={() => setChecked([])}>
                すべて解除
              </button>
            </div>

            <div className="bulk-list">
              {cues.map((cue) => {
                const matches = alreadyMatching.includes(cue.id);
                return (
                  <label key={cue.id} className={`bulk-row${matches ? " matching" : ""}`}>
                    <input
                      type="checkbox"
                      checked={checked.includes(cue.id)}
                      onChange={() => toggle(cue.id)}
                    />
                    <span className="bulk-no">{cue.no}</span>
                    <span className="bulk-tag">
                      {cue.tagColor && (
                        <span className="tag-dot" style={{ background: tagColorHex(cue.tagColor) }} />
                      )}
                    </span>
                    <span className="bulk-title">{cue.title || cue.fileName || "(音源未設定)"}</span>
                    <span className="bulk-current">{actionLabel(cue.startAction, cue.endAction)}</span>
                  </label>
                );
              })}
              {cues.length === 0 && <div className="bulk-empty">キューがありません。</div>}
            </div>
          </>
        )}

        <div className="wave-actions">
          <button className="btn btn-accent" disabled={nothingChosen || willChange.length === 0} onClick={apply}>
            {willChange.length > 0 ? `${willChange.length} 件を変更` : "変更するキューがありません"}
          </button>
        </div>
      </div>
    </div>
  );
}
