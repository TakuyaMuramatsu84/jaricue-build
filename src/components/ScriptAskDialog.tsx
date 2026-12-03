import { useEffect, useRef, useState } from "react";
import { useAppStore } from "../store";

/**
 * Asked once when a show is started without a script (macOS alert style):
 * a small centred panel, stacked buttons, the default one in blue, and a
 * "don't ask again" box kept per show. Esc cancels, Enter takes the default.
 */
export function ScriptAskDialog() {
  const open = useAppStore((s) => s.scriptAsk);
  const answer = useAppStore((s) => s.answerScriptAsk);
  const [dontAsk, setDontAsk] = useState(false);
  const primaryRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    setDontAsk(false);
    primaryRef.current?.focus();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        void answer("cancel", false);
      }
    }
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [open, answer]);

  if (!open) return null;

  return (
    <div className="prep-veil dim script-ask-veil">
      <div className="script-ask" role="alertdialog" aria-modal="true" aria-labelledby="script-ask-title" aria-describedby="script-ask-text">
        <svg className="art" viewBox="0 0 64 64" fill="none" aria-hidden="true">
          <rect x="4" y="4" width="56" height="56" rx="14" fill="var(--prep-on-blue)" />
          <path d="M24 16h12l8 8v20a3 3 0 0 1-3 3H24a3 3 0 0 1-3-3V19a3 3 0 0 1 3-3Z" fill="#fff" />
          <path d="M36 16v6a2 2 0 0 0 2 2h6" stroke="var(--prep-on-blue)" strokeWidth="1.6" strokeLinejoin="round" />
          <path d="M26 31h12M26 36h12M26 41h7" stroke="var(--prep-on-blue)" strokeWidth="1.8" strokeLinecap="round" />
        </svg>
        <h2 id="script-ask-title">台本なしで本番を始めますか？</h2>
        <p id="script-ask-text">
          台本を入れると、本番中に
          <br />
          台本を見ながらパッドを押せます。
        </p>
        <label className="dont">
          <input type="checkbox" checked={dontAsk} onChange={(e) => setDontAsk(e.target.checked)} />
          この公演では今後たずねない
        </label>
        <div className="acts">
          <button ref={primaryRef} type="button" className="def" onClick={() => void answer("attach", dontAsk)}>
            台本を入れる…
          </button>
          <button type="button" onClick={() => void answer("skip", dontAsk)}>
            台本なしで始める
          </button>
          <button type="button" onClick={() => void answer("cancel", false)}>
            キャンセル
          </button>
        </div>
      </div>
    </div>
  );
}
