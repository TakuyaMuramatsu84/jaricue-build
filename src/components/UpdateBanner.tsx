import { useAppStore } from "../store";

/**
 * The old update notice lived in the status bar's 12px text, easy to miss
 * against everything else crammed in there. This is a full-width banner up
 * top instead — the kind of thing you can't scroll past without noticing.
 */
export function UpdateBanner() {
  const availableUpdate = useAppStore((s) => s.availableUpdate);
  const updateInstalling = useAppStore((s) => s.updateInstalling);
  const updateDismissed = useAppStore((s) => s.updateDismissed);
  const installUpdate = useAppStore((s) => s.installUpdate);
  const dismissUpdate = useAppStore((s) => s.dismissUpdate);

  if (!availableUpdate || updateDismissed) return null;

  return (
    <div className="update-banner">
      <span className="update-banner-icon" aria-hidden="true">
        ⬆
      </span>
      <span className="update-banner-text">
        新しいバージョン <strong>{availableUpdate.version}</strong> が利用できます
        {availableUpdate.notes && <span className="update-banner-notes">　{availableUpdate.notes}</span>}
      </span>
      <button className="update-banner-install" disabled={updateInstalling} onClick={installUpdate}>
        {updateInstalling ? "更新をダウンロード中…" : "今すぐ更新する"}
      </button>
      {!updateInstalling && (
        <button className="update-banner-dismiss" onClick={dismissUpdate} title="あとで通知する">
          あとで
        </button>
      )}
    </div>
  );
}
